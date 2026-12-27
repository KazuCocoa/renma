import {
  compareUtf16CodeUnits,
  sortedUniqueStrings,
} from "./canonical-json.js";
import path from "node:path";
import { logicalSkillDirectory } from "./discovery.js";
import {
  guidanceStatements,
  hasScopedTask,
  isTaskExclusion,
} from "./skill-guidance.js";

import {
  AGENT_SKILL_DIAGNOSTIC_IDS as IDS,
  type AgentSkillDiagnosticId,
} from "./diagnostic-ids.js";
import { classifyRepositorySkillEntrypointPath } from "./discovery.js";
import type { CommandInvocation } from "./types/decision.js";
import type { ParsedDocument } from "./types/metadata.js";
import type { AgentSkillsConfig } from "./types/configuration.js";
import { renmaCommand } from "./command-invocation.js";
import {
  ensureYamlFrontmatterForDocument,
  type ParsedYamlFrontmatter,
  type YamlFrontmatterField,
} from "./yaml-frontmatter.js";
import { DEFAULT_QUALITY_PROFILE } from "./quality-profile.js";
import {
  AGENT_SKILLS_TOP_LEVEL_FIELDS,
  AGENT_SKILL_TOP_LEVEL_KEYS,
  RENMA_METADATA_NAMESPACE_PREFIX,
} from "./metadata-definitions.js";
import {
  ensureMarkdownSyntaxForDocument,
  markdownCodeLineNumbers,
} from "./markdown-syntax.js";

export const AGENT_SKILLS_SPECIFICATION =
  "https://agentskills.io/specification";
/** External specification snapshot used by validation, independent of Renma's version. */
const AGENT_SKILLS_VALIDATION_PROFILE =
  "agentskills.io/specification@2026-07-12";

export const LEGACY_RENMA_SKILL_FIELDS = [
  "id",
  "title",
  "version",
  "owner",
  "status",
  "status_reason",
  "status_changed_at",
  "purpose",
  "last_reviewed_at",
  "review_cycle",
  "expires_at",
  "tags",
  "when_to_use",
  "when_not_to_use",
  "requires_context",
  "optional_context",
  "requires_lens",
  "optional_lens",
  "requires_skill",
  "optional_skill",
  "conflicts",
  "superseded_by",
  "allowed_data",
  "network_allowed",
  "external_upload_allowed",
  "secrets_allowed",
  "requires_human_approval",
  "forbidden_inputs",
  "approved_network_destinations",
  "approved_upload_destinations",
  "security_profile",
] as const;

const ALLOWED_TOP_LEVEL_FIELDS = new Set<string>(AGENT_SKILLS_TOP_LEVEL_FIELDS);
const LEGACY_FIELDS = new Set<string>(LEGACY_RENMA_SKILL_FIELDS);
const AGENT_SKILLS_LIMITS = DEFAULT_QUALITY_PROFILE.agentSkills;
const MAX_NAME_LENGTH = AGENT_SKILLS_LIMITS.nameMaxChars;
const MAX_DESCRIPTION_LENGTH = AGENT_SKILLS_LIMITS.descriptionMaxChars;
const MAX_COMPATIBILITY_LENGTH = AGENT_SKILLS_LIMITS.compatibilityMaxChars;
const UNSUPPORTED_ROUTING_METADATA = new Set([
  "renma.when-to-use",
  "renma.when-not-to-use",
]);

export type AgentSkillFormat =
  "agent-skills" | "renma-legacy" | "hybrid" | "unknown";

export interface AgentSkillValidationIssue {
  code: AgentSkillDiagnosticId;
  severity: "error" | "warning" | "info";
  category: "specification" | "renma-authoring";
  path: string;
  startLine: number;
  endLine: number;
  message: string;
  field?: string;
  details?: Record<string, unknown>;
}

export interface AgentSkillValidationResult {
  path: string;
  format: AgentSkillFormat;
  valid: boolean;
  name?: string;
  description?: string;
  migrationRecommended: boolean;
  migrationDirection?: "legacy-to-agent-skills";
  migrationCommand?: AgentSkillMigrationCommand;
  legacyFields: string[];
  canonicalRenmaFields: string[];
  errorCount: number;
  warningCount: number;
  issues: AgentSkillValidationIssue[];
}

export interface AgentSkillInspection {
  frontmatter: ParsedYamlFrontmatter;
  validation: AgentSkillValidationResult;
}

export type AgentSkillMigrationCommand = CommandInvocation<
  ["suggest-metadata", string]
>;

export interface AgentSkillsValidationSummary {
  specification: string;
  profile: string;
  totalSkillCount: number;
  validSkillCount: number;
  invalidSkillCount: number;
  canonicalSkillCount: number;
  legacySkillCount: number;
  hybridSkillCount: number;
  warningCount: number;
  results: AgentSkillValidationResult[];
}

export interface AgentSkillNameValidation {
  normalized: string | undefined;
  problems: string[];
}

/** Validate every discovered Skill and repository-wide runtime name identity. */
export function validateAgentSkills(
  documents: ParsedDocument[],
  policy: AgentSkillsConfig = { nameUniqueness: "optional" },
): AgentSkillsValidationSummary {
  const skills = documents
    .filter((document) => document.artifact.kind === "skill")
    .sort((left, right) =>
      compareUtf16CodeUnits(left.artifact.path, right.artifact.path),
    );
  const results = skills.map(validateAgentSkill);
  const skillsByName = new Map<
    string,
    { document: ParsedDocument; result: AgentSkillValidationResult }[]
  >();
  for (const [index, document] of skills.entries()) {
    const result = results[index]!;
    // Use the same normalization as name/directory validation, without case folding.
    const name = normalizeAgentSkillNameField(result.name).normalized;
    if (!name) continue;
    const group = skillsByName.get(name) ?? [];
    group.push({ document, result });
    skillsByName.set(name, group);
  }
  for (const [name, duplicates] of skillsByName) {
    if (duplicates.length < 2) continue;
    const duplicatePaths = duplicates.map(({ result }) => result.path);
    const required = policy.nameUniqueness === "required";
    for (const { document, result } of duplicates) {
      const field = firstField(
        ensureYamlFrontmatterForDocument(document),
        AGENT_SKILL_TOP_LEVEL_KEYS.name,
      );
      result.issues.push({
        ...createIssue(
          document,
          IDS.RN_DUPLICATE_NAME,
          required ? "error" : "info",
          "renma-authoring",
          duplicateSkillNameMessage(name, duplicatePaths, required),
          field?.startLine ?? 1,
          AGENT_SKILL_TOP_LEVEL_KEYS.name,
          field?.endLine ?? 1,
        ),
        details: { name, duplicatePaths },
      });
      result.issues.sort(
        (left, right) =>
          left.startLine - right.startLine ||
          compareUtf16CodeUnits(left.code, right.code),
      );
      if (required) {
        result.errorCount += 1;
        result.valid = false;
      }
    }
  }

  return {
    specification: AGENT_SKILLS_SPECIFICATION,
    profile: AGENT_SKILLS_VALIDATION_PROFILE,
    totalSkillCount: results.length,
    validSkillCount: results.filter((result) => result.valid).length,
    invalidSkillCount: results.filter((result) => !result.valid).length,
    canonicalSkillCount: results.filter(
      (result) => result.format === "agent-skills",
    ).length,
    legacySkillCount: results.filter(
      (result) => result.format === "renma-legacy",
    ).length,
    hybridSkillCount: results.filter((result) => result.format === "hybrid")
      .length,
    warningCount: results.reduce(
      (count, result) => count + result.warningCount,
      0,
    ),
    results,
  };
}

function duplicateSkillNameMessage(
  name: string,
  duplicatePaths: readonly string[],
  required: boolean,
): string {
  const policyExplanation = required
    ? "The repository's configured Skill-name uniqueness policy requires distinct names."
    : "Repository-wide uniqueness can be required when Skill names are used for unambiguous runtime attribution.";
  return `Duplicate Skill name ${JSON.stringify(name)}. Multiple Skills share this runtime-observable identity. ${policyExplanation} Found in: ${duplicatePaths.join(", ")}. Give each distinct Skill a unique name and matching immediate parent directory, update affected path references, and preserve its renma.id.`;
}

/** Validate one discovered Skill without changing any operational metadata reader. */
export function validateAgentSkill(
  document: ParsedDocument,
): AgentSkillValidationResult {
  const frontmatter = ensureYamlFrontmatterForDocument(document);
  return validateAgentSkillFrontmatter(document, frontmatter);
}

/** Parse and validate a Skill once for canonical operational consumers. */
export function inspectAgentSkill(
  document: ParsedDocument,
): AgentSkillInspection {
  const frontmatter = ensureYamlFrontmatterForDocument(document);
  return {
    frontmatter,
    validation: validateAgentSkillFrontmatter(document, frontmatter),
  };
}

/** Resolve the YAML description value used by Skill quality rules. */
export function resolvedAgentSkillDescription(
  document: ParsedDocument,
): string | undefined {
  if (document.artifact.kind !== "skill") return undefined;
  return nonEmptyString(
    ensureYamlFrontmatterForDocument(document).values[
      AGENT_SKILL_TOP_LEVEL_KEYS.description
    ],
  );
}

function validateAgentSkillFrontmatter(
  document: ParsedDocument,
  frontmatter: ParsedYamlFrontmatter,
): AgentSkillValidationResult {
  const issues: AgentSkillValidationIssue[] = [];
  const name = nonEmptyString(
    frontmatter.values[AGENT_SKILL_TOP_LEVEL_KEYS.name],
  );
  const description = nonEmptyString(
    frontmatter.values[AGENT_SKILL_TOP_LEVEL_KEYS.description],
  );
  const legacyFields = sortedUniqueStrings(
    frontmatter.fields
      .map((field) => field.key)
      .filter((field) => LEGACY_FIELDS.has(field)),
  );
  const canonicalRenmaFields = sortedUniqueStrings(
    frontmatter.metadataFields
      .map((field) => field.key)
      .filter((field) => field.startsWith(RENMA_METADATA_NAMESPACE_PREFIX)),
  );
  const hasAgentSkillsIdentity = Boolean(name && description);
  const format = classifyAgentSkillFormat(
    hasAgentSkillsIdentity,
    legacyFields.length > 0,
  );

  if (path.posix.basename(document.artifact.path) !== "SKILL.md") {
    issues.push(
      createIssue(
        document,
        IDS.AS_NONCANONICAL_FILENAME,
        "error",
        "specification",
        "Agent Skills requires the skill entrypoint filename to be exactly SKILL.md.",
        1,
      ),
    );
  }

  if (!frontmatter.present) {
    issues.push(
      createIssue(
        document,
        IDS.AS_MISSING_FRONTMATTER,
        "error",
        "specification",
        "SKILL.md must start with YAML frontmatter delimited by ---.",
        1,
      ),
    );
  } else if (!frontmatter.closed) {
    issues.push(
      createIssue(
        document,
        IDS.AS_UNCLOSED_FRONTMATTER,
        "error",
        "specification",
        "SKILL.md frontmatter must be closed with --- before the Markdown body.",
        1,
      ),
    );
  }

  for (const error of frontmatter.errors) {
    issues.push({
      ...createIssue(
        document,
        IDS.AS_INVALID_YAML,
        "error",
        "specification",
        `Invalid Agent Skills YAML frontmatter: ${error.message}`,
        error.line,
      ),
      details: { yamlCode: error.code },
    });
  }

  if (
    frontmatter.present &&
    frontmatter.closed &&
    frontmatter.errors.length === 0 &&
    !frontmatter.mapping
  ) {
    issues.push(
      createIssue(
        document,
        IDS.AS_FRONTMATTER_NOT_MAPPING,
        "error",
        "specification",
        "Agent Skills frontmatter must parse to a YAML mapping.",
        2,
      ),
    );
  }

  for (const duplicate of frontmatter.duplicateFields) {
    issues.push(
      fieldIssue(
        document,
        duplicate,
        IDS.AS_DUPLICATE_FIELD,
        `Agent Skills frontmatter field "${duplicate.key}" is declared more than once.`,
      ),
    );
  }
  for (const duplicate of frontmatter.duplicateMetadataKeys) {
    issues.push(
      fieldIssue(
        document,
        duplicate,
        IDS.AS_DUPLICATE_METADATA_KEY,
        `Agent Skills metadata key "${duplicate.key}" is declared more than once.`,
        `metadata.${duplicate.key}`,
      ),
    );
  }
  for (const unexpected of frontmatter.fields.filter(
    (field) => !ALLOWED_TOP_LEVEL_FIELDS.has(field.key),
  )) {
    const legacyField = LEGACY_FIELDS.has(unexpected.key);
    issues.push(
      fieldIssue(
        document,
        unexpected,
        IDS.AS_UNEXPECTED_TOP_LEVEL_FIELD,
        legacyField
          ? `Pre-0.16 top-level Skill field "${unexpected.key}" is not operationally supported in Renma 0.16.0. Migrate the Skill to Agent Skills metadata.renma.* before catalog, ownership, graph, or security consumers trust this metadata.`
          : `Unexpected top-level Agent Skills field "${unexpected.key}". Renma extensions belong under metadata using renma.* string keys.`,
      ),
    );
  }

  validateName(document, frontmatter, issues);
  validateDescription(document, frontmatter, issues);
  validateOptionalFields(document, frontmatter, issues);
  validateMetadata(document, frontmatter, issues);
  issues.push(...authoringIssues(document, frontmatter, description));

  issues.sort((left, right) => {
    const lineOrder = left.startLine - right.startLine;
    return lineOrder || compareUtf16CodeUnits(left.code, right.code);
  });
  const errorCount = issues.filter(
    (issue) => issue.severity === "error",
  ).length;
  const warningCount = issues.length - errorCount;
  const entrypointPath = classifyRepositorySkillEntrypointPath(
    document.artifact.path,
  );
  const migrationRecommended =
    legacyFields.length > 0 ||
    (entrypointPath !== undefined && entrypointPath.kind !== "canonical");

  return {
    path: document.artifact.path,
    format,
    valid: errorCount === 0,
    ...(name ? { name } : {}),
    ...(description ? { description } : {}),
    migrationRecommended,
    ...(migrationRecommended
      ? {
          migrationDirection: "legacy-to-agent-skills" as const,
          migrationCommand: migrationCommand(document.artifact.path),
        }
      : {}),
    legacyFields,
    canonicalRenmaFields,
    errorCount,
    warningCount,
    issues,
  };
}

function migrationCommand(skillPath: string): AgentSkillMigrationCommand {
  return renmaCommand(["suggest-metadata", skillPath]);
}

/** Normalize and validate an Agent Skills YAML name field. */
export function normalizeAgentSkillNameField(
  value: unknown,
): AgentSkillNameValidation {
  return normalizeAndValidateAgentSkillName(value, true);
}

/** Normalize and validate a Skill directory name without changing filesystem identity. */
export function normalizeAgentSkillDirectoryName(
  value: unknown,
): AgentSkillNameValidation {
  return normalizeAndValidateAgentSkillName(value, false);
}

function normalizeAndValidateAgentSkillName(
  value: unknown,
  trim: boolean,
): AgentSkillNameValidation {
  if (typeof value !== "string") {
    return {
      normalized: undefined,
      problems: ["must be a non-empty string"],
    };
  }

  const normalized = (trim ? value.trim() : value).normalize("NFKC");
  const problems: string[] = [];
  const length = characterLength(normalized);
  if (length < 1 || length > MAX_NAME_LENGTH)
    problems.push(`must contain 1-${MAX_NAME_LENGTH} Unicode code points`);
  if (normalized !== normalized.toLowerCase())
    problems.push("must equal its lowercase form after NFKC normalization");
  if (!/^[\p{L}\p{N}-]+$/u.test(normalized))
    problems.push(
      "must contain only Unicode letters, Unicode digits, and hyphens",
    );
  if (normalized.startsWith("-") || normalized.endsWith("-"))
    problems.push("must not start or end with a hyphen");
  if (normalized.includes("--"))
    problems.push("must not contain consecutive hyphens");
  return { normalized, problems };
}

export function legacyRenmaMetadataKey(field: string): string | undefined {
  if (field === "when_to_use" || field === "when_not_to_use") return undefined;
  return LEGACY_FIELDS.has(field)
    ? `renma.${field.replaceAll("_", "-")}`
    : undefined;
}

function validateName(
  document: ParsedDocument,
  frontmatter: ParsedYamlFrontmatter,
  issues: AgentSkillValidationIssue[],
): void {
  const rawName = frontmatter.values[AGENT_SKILL_TOP_LEVEL_KEYS.name];
  const field = firstField(frontmatter, AGENT_SKILL_TOP_LEVEL_KEYS.name);
  if (
    rawName === undefined ||
    (typeof rawName === "string" && !rawName.trim())
  ) {
    issues.push(
      createIssue(
        document,
        IDS.AS_MISSING_NAME,
        "error",
        "specification",
        "Agent Skills requires a non-empty string name.",
        field?.startLine ?? 1,
        AGENT_SKILL_TOP_LEVEL_KEYS.name,
      ),
    );
    return;
  }
  if (typeof rawName !== "string") {
    issues.push(
      createIssue(
        document,
        IDS.AS_INVALID_NAME,
        "error",
        "specification",
        "Agent Skills name must be a non-empty string.",
        field?.startLine ?? 1,
        AGENT_SKILL_TOP_LEVEL_KEYS.name,
      ),
    );
    return;
  }

  const nameValidation = normalizeAgentSkillNameField(rawName);
  if (nameValidation.problems.length > 0) {
    issues.push(
      createIssue(
        document,
        IDS.AS_INVALID_NAME,
        "error",
        "specification",
        `Invalid Agent Skills name "${rawName}": ${nameValidation.problems.join("; ")}.`,
        field?.startLine ?? 1,
        AGENT_SKILL_TOP_LEVEL_KEYS.name,
      ),
    );
  }

  const logicalDirectory = logicalSkillDirectory(document.artifact.path);
  const parent = logicalDirectory
    ? path.posix.basename(logicalDirectory)
    : undefined;
  const parentValidation = parent
    ? normalizeAgentSkillDirectoryName(parent)
    : undefined;
  if (
    parent !== undefined &&
    nameValidation.normalized !== undefined &&
    parentValidation?.normalized !== nameValidation.normalized
  ) {
    issues.push({
      ...createIssue(
        document,
        IDS.AS_NAME_DIRECTORY_MISMATCH,
        "error",
        "specification",
        `Agent Skills name "${rawName}" must match parent directory "${parent}".`,
        field?.startLine ?? 1,
        AGENT_SKILL_TOP_LEVEL_KEYS.name,
      ),
      details: { name: rawName, parentDirectory: parent },
    });
  }
}

function validateDescription(
  document: ParsedDocument,
  frontmatter: ParsedYamlFrontmatter,
  issues: AgentSkillValidationIssue[],
): void {
  const raw = frontmatter.values[AGENT_SKILL_TOP_LEVEL_KEYS.description];
  const field = firstField(frontmatter, AGENT_SKILL_TOP_LEVEL_KEYS.description);
  if (raw === undefined || (typeof raw === "string" && !raw.trim())) {
    issues.push(
      createIssue(
        document,
        IDS.AS_MISSING_DESCRIPTION,
        "error",
        "specification",
        "Agent Skills requires a non-empty description describing what the skill does and when to use it.",
        field?.startLine ?? 1,
        AGENT_SKILL_TOP_LEVEL_KEYS.description,
      ),
    );
    return;
  }
  if (typeof raw !== "string") {
    issues.push(
      createIssue(
        document,
        IDS.AS_INVALID_DESCRIPTION,
        "error",
        "specification",
        "Agent Skills description must be a non-empty string.",
        field?.startLine ?? 1,
        AGENT_SKILL_TOP_LEVEL_KEYS.description,
      ),
    );
    return;
  }
  if (characterLength(raw) > MAX_DESCRIPTION_LENGTH) {
    issues.push(
      createIssue(
        document,
        IDS.AS_DESCRIPTION_TOO_LONG,
        "error",
        "specification",
        `Agent Skills description exceeds ${MAX_DESCRIPTION_LENGTH} characters.`,
        field?.startLine ?? 1,
        AGENT_SKILL_TOP_LEVEL_KEYS.description,
      ),
    );
  }
}

function validateOptionalFields(
  document: ParsedDocument,
  frontmatter: ParsedYamlFrontmatter,
  issues: AgentSkillValidationIssue[],
): void {
  validateOptionalString(
    document,
    frontmatter,
    issues,
    AGENT_SKILL_TOP_LEVEL_KEYS.license,
  );
  validateOptionalString(
    document,
    frontmatter,
    issues,
    AGENT_SKILL_TOP_LEVEL_KEYS.allowedTools,
  );

  const compatibility =
    frontmatter.values[AGENT_SKILL_TOP_LEVEL_KEYS.compatibility];
  if (compatibility === undefined) return;
  const field = firstField(
    frontmatter,
    AGENT_SKILL_TOP_LEVEL_KEYS.compatibility,
  );
  if (typeof compatibility !== "string" || !compatibility.trim()) {
    issues.push(
      createIssue(
        document,
        IDS.AS_INVALID_COMPATIBILITY,
        "error",
        "specification",
        "Agent Skills compatibility must be a non-empty string when provided.",
        field?.startLine ?? 1,
        AGENT_SKILL_TOP_LEVEL_KEYS.compatibility,
      ),
    );
  } else if (characterLength(compatibility) > MAX_COMPATIBILITY_LENGTH) {
    issues.push(
      createIssue(
        document,
        IDS.AS_COMPATIBILITY_TOO_LONG,
        "error",
        "specification",
        `Agent Skills compatibility exceeds ${MAX_COMPATIBILITY_LENGTH} characters.`,
        field?.startLine ?? 1,
        AGENT_SKILL_TOP_LEVEL_KEYS.compatibility,
      ),
    );
  }
}

function validateOptionalString(
  document: ParsedDocument,
  frontmatter: ParsedYamlFrontmatter,
  issues: AgentSkillValidationIssue[],
  fieldName:
    | typeof AGENT_SKILL_TOP_LEVEL_KEYS.license
    | typeof AGENT_SKILL_TOP_LEVEL_KEYS.allowedTools,
): void {
  const value = frontmatter.values[fieldName];
  if (value === undefined || typeof value === "string") return;
  const code =
    fieldName === AGENT_SKILL_TOP_LEVEL_KEYS.license
      ? IDS.AS_INVALID_LICENSE
      : IDS.AS_INVALID_ALLOWED_TOOLS;
  issues.push(
    createIssue(
      document,
      code,
      "error",
      "specification",
      `Agent Skills ${fieldName} must be a string when provided.`,
      firstField(frontmatter, fieldName)?.startLine ?? 1,
      fieldName,
    ),
  );
}

function validateMetadata(
  document: ParsedDocument,
  frontmatter: ParsedYamlFrontmatter,
  issues: AgentSkillValidationIssue[],
): void {
  const metadata = frontmatter.values[AGENT_SKILL_TOP_LEVEL_KEYS.metadata];
  if (metadata === undefined) return;
  if (
    !isRecord(metadata) ||
    Object.entries(metadata).some(
      ([key, value]) => typeof key !== "string" || typeof value !== "string",
    )
  ) {
    issues.push(
      createIssue(
        document,
        IDS.AS_INVALID_METADATA,
        "error",
        "specification",
        "Agent Skills metadata must be a mapping from string keys to string values.",
        firstField(frontmatter, AGENT_SKILL_TOP_LEVEL_KEYS.metadata)
          ?.startLine ?? 1,
        AGENT_SKILL_TOP_LEVEL_KEYS.metadata,
      ),
    );
  }
  for (const field of frontmatter.metadataFields.filter((candidate) =>
    UNSUPPORTED_ROUTING_METADATA.has(candidate.key),
  )) {
    issues.push(
      createIssue(
        document,
        IDS.RN_UNSUPPORTED_ROUTING_METADATA,
        "warning",
        "renma-authoring",
        `Skill metadata key "${field.key}" is not supported in Renma v1. Put portable discovery and selection boundaries in the Agent Skills description.`,
        field.startLine,
        `metadata.${field.key}`,
        field.endLine,
      ),
    );
  }
}

interface BodyLine {
  line: number;
  text: string;
  ancestry: string[];
}

function authoringIssues(
  document: ParsedDocument,
  frontmatter: ParsedYamlFrontmatter,
  description: string | undefined,
): AgentSkillValidationIssue[] {
  if (!description) return [];
  const issues: AgentSkillValidationIssue[] = [];
  const bodyLines = collectBodyLines(document, frontmatter);
  const descriptionLine =
    firstField(frontmatter, AGENT_SKILL_TOP_LEVEL_KEYS.description)
      ?.startLine ?? 1;
  const hasMultilingualLetterEvidence =
    descriptionHasMultilingualLetterEvidence(description);

  if (
    !hasMultilingualLetterEvidence &&
    !descriptionCapabilityPattern().test(description)
  ) {
    issues.push(
      createIssue(
        document,
        IDS.RN_DESCRIPTION_MISSING_CAPABILITY,
        "warning",
        "renma-authoring",
        "Description should state what the skill does, not only that it should be used.",
        descriptionLine,
        "description",
      ),
    );
  }

  if (
    !hasMultilingualLetterEvidence &&
    !usageBoundaryPattern().test(description) &&
    !hasScopedTask(description)
  ) {
    issues.push(
      createIssue(
        document,
        IDS.RN_DESCRIPTION_MISSING_USAGE_BOUNDARY,
        "warning",
        "renma-authoring",
        "Description should state when the agent should use this skill.",
        descriptionLine,
        "description",
      ),
    );
  }

  const bodySelectionBoundary = bodyLines.find(
    (line) =>
      explicitSelectionBoundaryPattern().test(line.text) ||
      line.ancestry.some((heading) => selectionHeadingPattern().test(heading)),
  );
  if (
    bodySelectionBoundary &&
    !hasMultilingualLetterEvidence &&
    !descriptionSelectionBoundaryPattern().test(description) &&
    !guidanceStatements(description).some(isTaskExclusion)
  ) {
    issues.push(
      createIssue(
        document,
        IDS.RN_DESCRIPTION_OMITS_SELECTION_BOUNDARY,
        "warning",
        "renma-authoring",
        "The body declares a skill-selection exclusion that is absent from the Agent Skills description.",
        bodySelectionBoundary.line,
        "description",
      ),
    );
  }

  const constraints = bodyLines.filter(
    (line) =>
      executionConstraintPattern().test(line.text) &&
      !explicitSelectionBoundaryPattern().test(line.text) &&
      !line.ancestry.some((heading) => selectionHeadingPattern().test(heading)),
  );
  const buried = constraints.filter(
    (line) =>
      !line.ancestry.some((heading) =>
        prominentConstraintHeading().test(heading),
      ),
  );
  for (const constraint of buried) {
    issues.push(
      createIssue(
        document,
        IDS.RN_EXECUTION_CONSTRAINT_NOT_PROMINENT,
        "warning",
        "renma-authoring",
        "Execution constraints should appear under a prominent Hard Constraints, Prohibited Actions, Safety Constraints, or equivalent heading.",
        constraint.line,
      ),
    );
  }

  const sections = new Set(
    constraints.map((line) => line.ancestry.join(" > ")),
  );
  if (constraints.length > 1 && sections.size > 1 && buried.length > 0) {
    issues.push(
      createIssue(
        document,
        IDS.RN_EXECUTION_CONSTRAINT_SCATTERED,
        "warning",
        "renma-authoring",
        "Execution constraints are scattered across sections; centralize them without changing their meaning.",
        constraints[0]?.line ?? 1,
      ),
    );
  }

  for (const constraint of constraints) {
    if (hasNearbyAlternative(constraint, bodyLines)) continue;
    issues.push(
      createIssue(
        document,
        IDS.RN_EXECUTION_CONSTRAINT_MISSING_ALTERNATIVE,
        "warning",
        "renma-authoring",
        "No nearby supported alternative or stop behavior was detected for this execution constraint. Inspect applicable Skill, Context, and user-provided evidence; request human clarification only if required behavior remains unresolved. Preserve the constraint and do not invent an alternative.",
        constraint.line,
      ),
    );
  }

  return issues;
}

function collectBodyLines(
  document: ParsedDocument,
  frontmatter: ParsedYamlFrontmatter,
): BodyLine[] {
  const fenceLines = agentSkillFenceLines(document);
  const headings = document.headings
    .filter(
      (heading) =>
        heading.line >= frontmatter.bodyStartLine &&
        !fenceLines.has(heading.line),
    )
    .sort((left, right) => left.line - right.line);
  const ancestry: Array<{ depth: number; text: string }> = [];
  const result: BodyLine[] = [];
  let headingIndex = 0;

  for (
    let lineNumber = frontmatter.bodyStartLine;
    lineNumber <= document.lines.length;
    lineNumber += 1
  ) {
    while (headings[headingIndex]?.line === lineNumber) {
      const heading = headings[headingIndex];
      if (!heading) break;
      while (ancestry.at(-1) && ancestry.at(-1)!.depth >= heading.depth) {
        ancestry.pop();
      }
      ancestry.push({ depth: heading.depth, text: heading.text });
      headingIndex += 1;
    }
    const text = document.lines[lineNumber - 1]?.trim() ?? "";
    if (!text || text.startsWith("#") || fenceLines.has(lineNumber)) continue;
    result.push({
      line: lineNumber,
      text,
      ancestry: ancestry.map((heading) => heading.text),
    });
  }
  return result;
}

/** Return all original-file line numbers occupied by fenced code blocks. */
export function agentSkillFenceLines(document: ParsedDocument): Set<number> {
  const syntax = ensureMarkdownSyntaxForDocument(document);
  if (syntax === undefined) return new Set<number>();
  return markdownCodeLineNumbers(syntax, "fenced");
}

function hasNearbyAlternative(
  constraint: BodyLine,
  lines: BodyLine[],
): boolean {
  const sameLineAlternative = textAfterProhibition(constraint.text);
  if (
    sameLineAlternative !== undefined &&
    alternativeClausePattern().test(sameLineAlternative)
  ) {
    return true;
  }

  const index = lines.indexOf(constraint);
  // A substitute for one prohibition cannot cover another on the same line.
  if (
    !executionConstraintPattern().test(sameLineAlternative ?? "") &&
    hasAdjacentSubstitute(constraint, lines, index)
  )
    return true;
  return lines.slice(index + 1, index + 3).some((line) => {
    if (line.ancestry.join(" > ") !== constraint.ancestry.join(" > ")) {
      return false;
    }
    if (executionConstraintPattern().test(line.text)) return false;
    return alternativeClausePattern().test(line.text);
  });
}

// A substitute can be stated first, or follow a wrapped prohibition. Only
// join consecutive source lines. Skipped headings, fences and blank lines
// break the window even when both paragraphs have the same heading ancestry.
function hasAdjacentSubstitute(
  constraint: BodyLine,
  lines: BodyLine[],
  index: number,
): boolean {
  const listMarker = /^(?:[-*+]|\d+[.)])\s+/u;
  const at = (offset: number) => {
    const line = lines[index + offset];
    return line?.line === constraint.line + offset
      ? line.text.replace(listMarker, "")
      : "";
  };
  const marker = constraint.text.search(executionConstraintPattern());
  const prefix = [
    at(-2),
    at(-1),
    constraint.text.slice(0, marker).replace(listMarker, ""),
  ]
    .join(" ")
    .trim();
  const tail = [constraint.text.slice(marker), at(1), at(2), at(3)]
    .join(" ")
    .trim();
  const [action = "", followup = ""] = tail.split(/[.!?;]\s+/u, 2);
  const previous =
    prefix
      .split(/[.!?;]\s+/u)
      .at(-1)
      ?.replace(/[.!?;]$/u, "") ?? "";

  if (
    /^treat\s+.+\bas\s+.+,$/iu.test(previous) &&
    /^never as\s+\S/iu.test(action)
  )
    return true;
  if (
    /^keep\s+.+\s+private$/iu.test(previous) &&
    /\b(?:upload|share|publish|send) (?:it|them)\b/iu.test(action)
  )
    return true;
  if (
    /^work\b.*\bread-only$/iu.test(previous) &&
    /\b(?:install|modify|write|delete|upload)\b/iu.test(action)
  )
    return true;
  if (
    /^(?:if\s+[^,]+,\s+)?flag (?:the )?missing\b.+\band request\s+\S/iu.test(
      previous,
    ) &&
    !executionConstraintPattern().test(previous) &&
    /\b(?:invent|guess|fabricate)\b/iu.test(action)
  )
    return true;

  if (executionConstraintPattern().test(followup)) return false;
  return (
    (/\buncertain\b/iu.test(action) &&
      /^report\b.*\buncertainty\b/iu.test(followup)) ||
    (/\b(?:fetch|infer|guess|retrieve|identify|deduce)\b/iu.test(action) &&
      /^if\s+[^,]+,\s+(?:try|use|perform) (?:a |an )?(?:scoped |targeted |local )?lookup\b/iu.test(
        followup,
      )) ||
    (/\b(?:fix|repair|modify|change|rerun|execute|deploy)\b/iu.test(action) &&
      /^if\s+[^,]+,\s+hand\s+.+\s+to\s+`?[^\s`]+\/SKILL\.md\b/iu.test(followup))
  );
}

function textAfterProhibition(text: string): string | undefined {
  const prohibition = executionConstraintPattern().exec(text);
  if (!prohibition) return undefined;
  const remainder = text.slice(prohibition.index + prohibition[0].length);
  const delimiterIndex = remainder.search(/[.;\n]/);
  return delimiterIndex < 0
    ? undefined
    : remainder.slice(delimiterIndex + 1).trim();
}

function classifyAgentSkillFormat(
  hasAgentSkillsIdentity: boolean,
  hasLegacyFields: boolean,
): AgentSkillFormat {
  if (hasAgentSkillsIdentity && hasLegacyFields) return "hybrid";
  if (hasAgentSkillsIdentity) return "agent-skills";
  if (hasLegacyFields) return "renma-legacy";
  return "unknown";
}

function firstField(
  frontmatter: ParsedYamlFrontmatter,
  key: string,
): YamlFrontmatterField | undefined {
  return frontmatter.fields.find((field) => field.key === key);
}

function fieldIssue(
  document: ParsedDocument,
  field: YamlFrontmatterField,
  code: AgentSkillDiagnosticId,
  message: string,
  fieldName = field.key,
): AgentSkillValidationIssue {
  return createIssue(
    document,
    code,
    "error",
    "specification",
    message,
    field.startLine,
    fieldName,
    field.endLine,
  );
}

function createIssue(
  document: ParsedDocument,
  code: AgentSkillDiagnosticId,
  severity: "error" | "warning" | "info",
  category: "specification" | "renma-authoring",
  message: string,
  startLine: number,
  field?: string,
  endLine = startLine,
): AgentSkillValidationIssue {
  return {
    code,
    severity,
    category,
    path: document.artifact.path,
    startLine,
    endLine,
    message,
    ...(field ? { field } : {}),
  };
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function characterLength(value: string): number {
  return Array.from(value).length;
}

function usageBoundaryPattern(): RegExp {
  return /\b(?:use(?: this skill)? (?:when|for|to)|when (?:a|an|the|you|reviewing|working|handling))\b/i;
}

/**
 * Conservative English capability evidence for the Agent Skills "what" clause.
 */
function descriptionCapabilityPattern(): RegExp {
  return /\b(?:address(?:es|ing)?|analy[sz](?:e|es|ing)|analysis|automat(?:e|es|ing|ion)|build(?:s|ing)?|calculat(?:e|es|ing|ion)|compar(?:e|es|ing|ison)|configur(?:e|es|ing|ation)|convert(?:s|ing)?|creat(?:e|es|ing|ion)|debug(?:s|ging)?|deploy(?:s|ing|ment)?|design(?:s|ing)?|diagnos(?:e|es|ing|is)|document(?:s|ing|ation)?|edit(?:s|ing)?|evaluat(?:e|es|ing|ion)|extract(?:s|ing|ion)?|find(?:s|ing)?|fix(?:es|ing)?|generat(?:e|es|ing|ion)|guid(?:e|es|ing|ance)|implement(?:s|ing|ation)?|inspect(?:s|ing|ion)?|install(?:s|ing|ation)?|manage(?:s|ment|ing)?|migrat(?:e|es|ing|ion)|monitor(?:s|ing)?|organiz(?:e|es|ing|ation)|plan(?:s|ning)?|prepar(?:e|es|ing|ation)|produc(?:e|es|ing|tion)|publish(?:es|ing)?|read(?:s|ing)?|releas(?:e|es|ing)|render(?:s|ing)?|review(?:s|ing)?|rout(?:e|es|ing)|scaffold(?:s|ing)?|search(?:es|ing)?|summari[sz](?:e|es|ing|ation)|test(?:s|ing)?|transform(?:s|ing|ation)|triag(?:e|es|ing)|updat(?:e|es|ing)|validat(?:e|es|ing|ion)|verif(?:y|ies|ying|ication)|writ(?:e|es|ing))\b/iu;
}

function explicitSelectionBoundaryPattern(): RegExp {
  return /\b(?:do not use (?:this|the) skill|do not select (?:this|the) skill|use another skill|when not to use (?:this|the) skill)\b/i;
}

function descriptionSelectionBoundaryPattern(): RegExp {
  return /\b(?:do not use|not for|when not to use|use another skill)\b/i;
}

/**
 * Letter/mark evidence is a conservative reason not to apply English-only
 * vocabulary warnings. Unicode punctuation and symbols are intentionally not
 * evidence that otherwise-English prose is multilingual.
 */
function descriptionHasMultilingualLetterEvidence(value: string): boolean {
  let previousWasLetter = false;
  for (const character of value) {
    const nonAscii = (character.codePointAt(0) ?? 0) > 0x7f;
    const letter = /\p{Letter}/u.test(character);
    const mark = /\p{Mark}/u.test(character);
    if (nonAscii && (letter || (mark && previousWasLetter))) return true;
    if (!mark) previousWasLetter = letter;
  }
  return false;
}

function selectionHeadingPattern(): RegExp {
  return /^(?:do not use(?: this skill)?(?: for| when)?|when not to use(?: this skill)?|selection boundaries?)$/i;
}

function executionConstraintPattern(): RegExp {
  // A status statement such as "warnings do not block setup" is descriptive.
  return /\b(?!(?<=\b(?:warnings|notices|advisories) )do not block\b)(?:do not|never|must not|may not|prohibited)\b/i;
}

function prominentConstraintHeading(): RegExp {
  return /^(?:(?:hard |safety |execution )?constraints?|prohibited actions?|safety(?: and approvals?)?|(?:required )?inputs and safety)$/i;
}

function alternativeClausePattern(): RegExp {
  return /(?:\binstead\b|\bthen\b|(?:^|[-*+.;]\s+)(?:stop|ask|skip|end when)\b|\brequest human (?:review|approval)\b|\bescalate\b|\bleave\b.+\bunchanged\b)/i;
}
