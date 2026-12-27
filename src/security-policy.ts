import { lineRangeEvidence } from "./metadata-evidence.js";
import { inspectAgentSkill } from "./agent-skills.js";
import {
  parseFloatingDependencyAllowance,
  type FloatingDependencyAllowance,
} from "./dependency-selectors.js";
import { parseDocument } from "./markdown.js";
import { splitSourceLines } from "./source-lines.js";
import {
  frontmatterOpenerIntegrityInput,
  isFrontmatterOpener,
  normalizeFrontmatterOpener,
  type FrontmatterContract,
  YAML_FRONTMATTER_MARKER,
} from "./frontmatter-envelope.js";
import type { Artifact } from "./types/artifact.js";
import type { ParsedDocument } from "./types/metadata.js";
import type { SecurityConfig } from "./types/configuration.js";
import {
  ensureYamlFrontmatterForDocument,
  normalizeMetadataScalar,
  parseRenmaFrontmatter,
  recognizedMalformedTopLevelKeys,
  type ParsedYamlFrontmatter,
  type YamlFrontmatterField,
} from "./yaml-frontmatter.js";
import {
  SECURITY_METADATA_FIELD_DEFINITIONS,
  type CanonicalSecurityOperationalField,
  type SecurityMetadataFieldDefinition,
} from "./metadata-definitions.js";
import {
  corruptedSecurityIdentifier,
  reviewedDefaultIgnorableProjection,
  type SecurityIdentifierAuthority,
} from "./security-identifier-integrity.js";

export const PERMISSION_FIELDS = [
  "networkAllowed",
  "externalUploadAllowed",
  "secretsAllowed",
] as const;
const BOOLEAN_FIELDS = [...PERMISSION_FIELDS, "humanApprovalRequired"] as const;

interface SecurityPolicyFieldEvidence {
  startLine: number;
  endLine: number;
  snippet: string;
}

export interface SecurityPolicy {
  networkAllowed?: boolean;
  externalUploadAllowed?: boolean;
  secretsAllowed?: boolean;
  humanApprovalRequired?: boolean;
  securityProfile?: string;
  allowedDataClass?: string;
  allowedData: string[];
  forbiddenInputs: string[];
  approvedNetworkDestinations: string[];
  approvedUploadDestinations: string[];
  allowedFloatingDependencies: FloatingDependencyAllowance[];
  disallowedCommands: string[];
  declared: Set<string>;
  invalidDeclared: Set<string>;
  evidenceByField: Map<string, SecurityPolicyFieldEvidence>;
}

type EffectivePolicySource = "local" | "security_profile" | "repository_config";

interface ResolvedSecurityPolicy {
  chain: SecurityProfileChain;
  policy: SecurityPolicy;
  policySources: EffectivePolicySource[];
}

export interface CanonicalSecurityMetadataIssue {
  key: string;
  operationalField?: CanonicalSecurityOperationalField;
  invalidOperationalFields?: readonly CanonicalSecurityOperationalField[];
  reason: string;
  startLine: number;
  endLine: number;
  snippet: string;
  identifierAuthority?: SecurityIdentifierAuthority;
}

interface CanonicalSecurityMetadataResult {
  policy: SecurityPolicy;
  issues: CanonicalSecurityMetadataIssue[];
}

interface SecurityProfileChainItem {
  name: string;
  profile: NonNullable<SecurityConfig["profiles"]>[string];
}

export interface SecurityProfileChain {
  profiles: SecurityProfileChainItem[];
  missingProfile?: string;
  cycle?: string[];
}

const BOOLEAN_POLICY_FIELDS = new Map<string, keyof SecurityPolicy>(
  SECURITY_METADATA_FIELD_DEFINITIONS.filter(
    (definition) => definition.encoding === "boolean",
  ).map((definition) => [definition.nonSkillKey, definition.operationalField]),
);

const DESTINATION_POLICY_FIELDS = nonSkillSecurityFields(
  "approvedNetworkDestinations",
);
const UPLOAD_DESTINATION_POLICY_FIELDS = nonSkillSecurityFields(
  "approvedUploadDestinations",
);
const ALLOWED_DATA_POLICY_FIELDS = nonSkillSecurityFields("allowedData");
const FORBIDDEN_INPUT_POLICY_FIELDS = nonSkillSecurityFields("forbiddenInputs");
const ALLOWED_FLOATING_DEPENDENCY_POLICY_FIELDS = nonSkillSecurityFields(
  "allowedFloatingDependencies",
);
const SECURITY_PROFILE_POLICY_FIELDS =
  nonSkillSecurityFields("securityProfile");

const CANONICAL_SECURITY_FIELDS: ReadonlyMap<
  string,
  SecurityMetadataFieldDefinition
> = new Map(
  SECURITY_METADATA_FIELD_DEFINITIONS.map((definition) => [
    definition.skillKey,
    definition,
  ]),
);

const ALL_SECURITY_OPERATIONAL_FIELDS = [
  ...new Set(
    SECURITY_METADATA_FIELD_DEFINITIONS.map(
      (definition) => definition.operationalField,
    ),
  ),
] as CanonicalSecurityOperationalField[];

function nonSkillSecurityFields(
  operationalField: CanonicalSecurityOperationalField,
): Set<string> {
  return new Set(
    SECURITY_METADATA_FIELD_DEFINITIONS.filter(
      (definition) => definition.operationalField === operationalField,
    ).map((definition) => definition.nonSkillKey),
  );
}

export function parseSecurityPolicy(content: string): SecurityPolicy {
  const lines = splitSourceLines(content);
  return parseRenmaSecurityMetadata(lines, parseRenmaFrontmatter(lines)).policy;
}

function parseRenmaSecurityMetadata(
  lines: string[],
  frontmatter: ParsedYamlFrontmatter,
): CanonicalSecurityMetadataResult {
  const policy = emptySecurityPolicy();
  const issues: CanonicalSecurityMetadataIssue[] = [];
  const openerCorruption = corruptedFrontmatterAuthorityOpener(
    lines[0] ?? "",
    "non-skill",
  );
  if (openerCorruption !== undefined) {
    recordSecurityAuthorityIssue(policy, issues, {
      key: lines[0] ?? "",
      reason: openerCorruption,
      startLine: 1,
      endLine: 1,
      snippet: lines[0] ?? "",
      identifierAuthority: "non-skill",
    });
    return { policy, issues };
  }
  if (!frontmatter.present) return { policy, issues };

  if (
    !frontmatter.closed ||
    !frontmatter.mapping ||
    frontmatter.errors.length > 0
  ) {
    const reason = !frontmatter.closed
      ? "frontmatter envelope is not closed"
      : frontmatter.errors[0] === undefined
        ? "frontmatter root must be a YAML mapping"
        : `frontmatter YAML is invalid (${frontmatter.errors[0].code})`;
    for (const declaration of recognizedRenmaSecurityDeclarations(
      frontmatter,
      lines,
    )) {
      recordRenmaSecurityIssue(
        policy,
        issues,
        declaration.definition,
        declaration.evidence,
        `${reason}; no raw value was interpreted`,
      );
    }
    return { policy, issues };
  }

  for (const field of frontmatter.fields) {
    const corruption = corruptedSecurityIdentifier(field.key, "non-skill");
    if (corruption === undefined) continue;
    recordRenmaSecurityIssue(
      policy,
      issues,
      corruption.definition,
      lineRangeEvidence(lines, field),
      corruptedIdentifierReason(corruption),
      field.key,
      corruption.authority,
    );
  }

  for (const definition of SECURITY_METADATA_FIELD_DEFINITIONS) {
    const fields = frontmatter.fields.filter(
      (field) => field.key === definition.nonSkillKey,
    );
    if (fields.length === 0) continue;
    if (fields.length > 1) {
      recordRenmaSecurityIssue(
        policy,
        issues,
        definition,
        lineRangeEvidence(lines, fields[1]!),
        "field is declared more than once and is operationally ambiguous",
      );
      continue;
    }

    const field = fields[0]!;
    const evidence = lineRangeEvidence(lines, field);
    if (definition.encoding === "boolean") {
      const scalar = normalizeMetadataScalar(field.value);
      const parsed = scalar === undefined ? undefined : parseBoolean(scalar);
      if (parsed === undefined) {
        recordRenmaSecurityIssue(
          policy,
          issues,
          definition,
          evidence,
          `expected a compatible boolean scalar; rejected ${describeRejectedValue(field.value)}`,
        );
        continue;
      }
      policy[definition.operationalField] = parsed;
      recordPolicyField(policy, definition.operationalField, evidence);
      continue;
    }

    if (definition.encoding === "list") {
      const parsed = renmaListValue(field.value);
      if (!parsed.valid) {
        recordRenmaSecurityIssue(
          policy,
          issues,
          definition,
          evidence,
          parsed.reason,
        );
        continue;
      }
      if (!appendPolicyList(policy, definition, parsed.values)) {
        recordRenmaSecurityIssue(
          policy,
          issues,
          definition,
          evidence,
          "expected selector-specific npm: or pypi: floating dependency entries",
        );
        continue;
      }
      recordPolicyField(policy, definition.operationalField, evidence);
      continue;
    }

    const profile = normalizeMetadataScalar(field.value)?.trim();
    if (profile === undefined) {
      recordRenmaSecurityIssue(
        policy,
        issues,
        definition,
        evidence,
        `expected a scalar security profile; rejected ${describeRejectedValue(field.value)}`,
      );
      continue;
    }
    policy.securityProfile = profile;
    recordPolicyField(policy, definition.operationalField, evidence);
  }

  return { policy, issues };
}

function recognizedRenmaSecurityDeclarations(
  frontmatter: ParsedYamlFrontmatter,
  lines: string[],
): Array<{
  definition: SecurityMetadataFieldDefinition;
  evidence: SecurityPolicyFieldEvidence;
}> {
  const declarations = new Map<
    string,
    {
      definition: SecurityMetadataFieldDefinition;
      evidence: SecurityPolicyFieldEvidence;
    }
  >();
  const definitions = new Map<string, SecurityMetadataFieldDefinition>(
    SECURITY_METADATA_FIELD_DEFINITIONS.map((definition) => [
      definition.nonSkillKey,
      definition,
    ]),
  );

  for (const declaration of recognizedMalformedTopLevelKeys(
    lines,
    frontmatter,
    new Set(definitions.keys()),
  )) {
    const definition = definitions.get(declaration.key);
    if (definition === undefined || declarations.has(definition.nonSkillKey)) {
      continue;
    }
    declarations.set(definition.nonSkillKey, {
      definition,
      evidence: {
        startLine: declaration.startLine,
        endLine: declaration.endLine,
        snippet: lines
          .slice(declaration.startLine - 1, declaration.endLine)
          .join("\n"),
      },
    });
  }

  return SECURITY_METADATA_FIELD_DEFINITIONS.flatMap((definition) => {
    const declaration = declarations.get(definition.nonSkillKey);
    return declaration === undefined ? [] : [declaration];
  });
}

function recordRenmaSecurityIssue(
  policy: SecurityPolicy,
  issues: CanonicalSecurityMetadataIssue[],
  definition: SecurityMetadataFieldDefinition,
  evidence: SecurityPolicyFieldEvidence,
  reason: string,
  key = definition.nonSkillKey,
  identifierAuthority?: SecurityIdentifierAuthority,
): void {
  issues.push({
    key,
    operationalField: definition.operationalField,
    reason,
    ...evidence,
    ...(identifierAuthority === undefined ? {} : { identifierAuthority }),
  });
  recordInvalidCanonicalPolicyField(
    policy,
    definition.operationalField,
    evidence,
  );
}

function recordPolicyField(
  policy: SecurityPolicy,
  operationalField: CanonicalSecurityOperationalField,
  evidence: SecurityPolicyFieldEvidence,
): void {
  policy.declared.add(operationalField);
  policy.evidenceByField.set(operationalField, evidence);
}

type RenmaListParseResult =
  { valid: true; values: string[] } | { valid: false; reason: string };

function renmaListValue(value: unknown): RenmaListParseResult {
  if (!Array.isArray(value)) {
    const scalar = normalizeMetadataScalar(value);
    return scalar === undefined
      ? {
          valid: false,
          reason: `expected a YAML sequence or compatible scalar; rejected ${describeRejectedValue(value)}`,
        }
      : { valid: true, values: parseList(scalar) };
  }

  const normalized = value.map(normalizeMetadataScalar);
  if (normalized.some((item) => item === undefined)) {
    return {
      valid: false,
      reason: "expected a YAML sequence containing scalar values only",
    };
  }
  return {
    valid: true,
    values: (normalized as string[]).map((item) => item.trim()).filter(Boolean),
  };
}

/** Resolve the operational security source for one repository artifact. */
export function parseOperationalSecurityPolicy(
  input: Artifact | ParsedDocument,
): SecurityPolicy {
  return resolveOperationalSecurityPolicy(input).policy;
}

/** Resolve operational policy together with canonical semantic issues. */
export function resolveOperationalSecurityPolicy(
  input: Artifact | ParsedDocument,
): CanonicalSecurityMetadataResult {
  const document = isParsedDocument(input) ? input : parseDocument(input);
  if (document.artifact.kind !== "skill") {
    return parseRenmaSecurityMetadata(
      document.lines,
      ensureYamlFrontmatterForDocument(document),
    );
  }

  const inspection = inspectAgentSkill(document);
  const semantic = validateCanonicalSecurityMetadata(document);
  if (inspection.validation.valid) return semantic;

  const policy = emptySecurityPolicy();
  for (const issue of semantic.issues) {
    for (const operationalField of invalidOperationalFieldsForIssue(issue)) {
      recordInvalidCanonicalPolicyField(policy, operationalField, issue);
    }
  }
  return { policy, issues: semantic.issues };
}

/** Parse and validate every recognized metadata.renma.* security field. */
export function validateCanonicalSecurityMetadata(
  document: ParsedDocument,
): CanonicalSecurityMetadataResult {
  const inspection = inspectAgentSkill(document);
  const policy = emptySecurityPolicy();
  const issues: CanonicalSecurityMetadataIssue[] = [];
  const firstLine = document.lines[0] ?? "";
  const openerCorruption = corruptedFrontmatterAuthorityOpener(
    firstLine,
    "canonical",
  );
  if (openerCorruption !== undefined) {
    recordSecurityAuthorityIssue(policy, issues, {
      key: firstLine,
      reason: openerCorruption,
      startLine: 1,
      endLine: 1,
      snippet: firstLine,
      identifierAuthority: "canonical",
    });
  }
  for (const field of inspection.frontmatter.fields) {
    const projection = reviewedDefaultIgnorableProjection(field.key);
    if (
      projection.removedCodePoints.length === 0 ||
      projection.sanitized !== "metadata"
    ) {
      continue;
    }
    recordSecurityAuthorityIssue(policy, issues, {
      key: field.key,
      reason: `canonical security metadata container contains reviewed invisible/default-ignorable code point${
        projection.removedCodePoints.length === 1 ? "" : "s"
      } ${projection.removedCodePoints.join(", ")}; it resembles exact Agent Skills key "metadata", but its contents and values were not interpreted`,
      ...lineRangeEvidence(document.lines, field),
      identifierAuthority: "canonical",
    });
  }
  for (const field of inspection.frontmatter.metadataFields) {
    const corruption = corruptedSecurityIdentifier(field.key, "canonical");
    if (corruption === undefined) continue;
    const evidence = lineRangeEvidence(document.lines, field);
    issues.push({
      key: field.key,
      operationalField: corruption.definition.operationalField,
      reason: corruptedIdentifierReason(corruption),
      ...evidence,
      identifierAuthority: corruption.authority,
    });
    recordInvalidCanonicalPolicyField(
      policy,
      corruption.definition.operationalField,
      evidence,
    );
  }
  for (const field of inspection.frontmatter.metadataFields) {
    const definition = CANONICAL_SECURITY_FIELDS.get(field.key);
    if (definition === undefined) continue;

    if (definition.encoding === "boolean") {
      if (field.value !== "true" && field.value !== "false") {
        recordCanonicalSecurityIssue(
          document,
          policy,
          issues,
          definition,
          field,
          'expected the exact string "true" or "false"',
        );
        continue;
      }
      policy[definition.operationalField] = field.value === "true";
    } else if (definition.encoding === "list") {
      const values = canonicalStringArray(field.value);
      if (!values || !appendPolicyList(policy, definition, values)) {
        recordCanonicalSecurityIssue(
          document,
          policy,
          issues,
          definition,
          field,
          definition.operationalField === "allowedFloatingDependencies"
            ? 'expected a JSON-array string of selector-specific "npm:" or "pypi:" floating dependency entries'
            : "expected a JSON-array string containing strings only",
        );
        continue;
      }
    } else {
      if (typeof field.value !== "string" || !field.value.trim()) {
        recordCanonicalSecurityIssue(
          document,
          policy,
          issues,
          definition,
          field,
          "expected a trimmed non-empty string",
        );
        continue;
      }
      policy.securityProfile = field.value.trim();
    }
    recordPolicyField(
      policy,
      definition.operationalField,
      lineRangeEvidence(document.lines, field),
    );
  }

  return { policy, issues };
}

function corruptedIdentifierReason(corruption: {
  sanitizedKey: string;
  removedCodePoints: readonly string[];
}): string {
  return `security identifier contains reviewed invisible/default-ignorable code point${
    corruption.removedCodePoints.length === 1 ? "" : "s"
  } ${corruption.removedCodePoints.join(", ")}; it resembles exact registered key ${JSON.stringify(
    corruption.sanitizedKey,
  )}, but its value was not interpreted`;
}

function corruptedFrontmatterAuthorityOpener(
  firstLine: string,
  authority: SecurityIdentifierAuthority,
): string | undefined {
  const contract: FrontmatterContract =
    authority === "canonical" ? "agent-skill" : "renma";
  if (isFrontmatterOpener(firstLine, contract)) return undefined;

  const projection = reviewedDefaultIgnorableProjection(
    frontmatterOpenerIntegrityInput(firstLine, contract),
  );
  if (projection.removedCodePoints.length === 0) return undefined;
  const sanitized = normalizeFrontmatterOpener(projection.sanitized, contract);
  if (sanitized !== YAML_FRONTMATTER_MARKER) return undefined;
  return `security-bearing frontmatter opener contains reviewed invisible/default-ignorable code point${
    projection.removedCodePoints.length === 1 ? "" : "s"
  } ${projection.removedCodePoints.join(", ")}; it resembles the artifact's frontmatter delimiter, but no frontmatter or values were interpreted`;
}

function recordSecurityAuthorityIssue(
  policy: SecurityPolicy,
  issues: CanonicalSecurityMetadataIssue[],
  issue: Omit<CanonicalSecurityMetadataIssue, "invalidOperationalFields">,
): void {
  const recorded = {
    ...issue,
    invalidOperationalFields: ALL_SECURITY_OPERATIONAL_FIELDS,
  };
  issues.push(recorded);
  for (const operationalField of ALL_SECURITY_OPERATIONAL_FIELDS) {
    recordInvalidCanonicalPolicyField(policy, operationalField, recorded);
  }
}

function invalidOperationalFieldsForIssue(
  issue: CanonicalSecurityMetadataIssue,
): readonly CanonicalSecurityOperationalField[] {
  if (issue.invalidOperationalFields !== undefined) {
    return issue.invalidOperationalFields;
  }
  return issue.operationalField === undefined ? [] : [issue.operationalField];
}

export function applySecurityConfig(
  policy: SecurityPolicy,
  config?: SecurityConfig,
): SecurityPolicy {
  return resolveSecurityConfig(policy, config).policy;
}

/** Resolve effective policy and deterministic provenance with one merge pass. */
export function resolveSecurityConfig(
  policy: SecurityPolicy,
  config?: SecurityConfig,
): ResolvedSecurityPolicy {
  const sources = new Set<EffectivePolicySource>();
  recordLocalPolicyContributions(policy, sources);
  const chain = securityProfileChain(policy.securityProfile, config);
  if (config === undefined) {
    return { policy, chain, policySources: orderedPolicySources(sources) };
  }

  const resolved: SecurityPolicy = {
    ...policy,
    allowedData: [...policy.allowedData],
    forbiddenInputs: [...policy.forbiddenInputs],
    approvedNetworkDestinations: [...policy.approvedNetworkDestinations],
    approvedUploadDestinations: [...policy.approvedUploadDestinations],
    allowedFloatingDependencies: [...policy.allowedFloatingDependencies],
    disallowedCommands: [...policy.disallowedCommands],
    declared: new Set(policy.declared),
    invalidDeclared: new Set(policy.invalidDeclared),
    evidenceByField: new Map(policy.evidenceByField),
  };

  const invalidProfile = policy.invalidDeclared.has("securityProfile");
  for (const field of BOOLEAN_FIELDS) {
    const inherited = inheritedProfileBoolean(chain, field);
    const resolve =
      field === "humanApprovalRequired"
        ? resolveRequiredBoolean
        : resolvePermissionBoolean;
    const value = resolve(
      policy[field],
      inherited,
      invalidProfile || policy.invalidDeclared.has(field),
    );
    if (value === undefined) delete resolved[field];
    else {
      resolved[field] = value;
      if (policy[field] === undefined) sources.add("security_profile");
    }
  }

  for (const item of chain.profiles) {
    const profile = item.profile;
    if (mayInheritAllowedData(policy)) {
      if (profile.allowedDataClass !== undefined) {
        resolved.allowedDataClass = profile.allowedDataClass;
        sources.add("security_profile");
      }
      resolved.allowedData.push(...profile.allowedData);
      if (profile.allowedData.length > 0) sources.add("security_profile");
    }
    if (mayInheritForbiddenInputs(policy)) {
      resolved.forbiddenInputs.push(...profile.forbiddenInputs);
      if (profile.forbiddenInputs.length > 0) sources.add("security_profile");
    }
    if (mayAccumulate(policy, "approvedNetworkDestinations")) {
      resolved.approvedNetworkDestinations.push(...profile.approvedDomains);
      if (profile.approvedDomains.length > 0) sources.add("security_profile");
    }
    if (mayAccumulate(policy, "approvedUploadDestinations")) {
      resolved.approvedUploadDestinations.push(
        ...profile.approvedUploadDomains,
      );
      if (profile.approvedUploadDomains.length > 0)
        sources.add("security_profile");
    }
    resolved.disallowedCommands.push(...profile.disallowedCommands);
    if (profile.disallowedCommands.length > 0) sources.add("security_profile");
  }

  if (mayAccumulate(policy, "approvedNetworkDestinations")) {
    resolved.approvedNetworkDestinations.push(...config.approvedDomains);
    if (config.approvedDomains.length > 0) sources.add("repository_config");
  }
  if (mayAccumulate(policy, "approvedUploadDestinations")) {
    resolved.approvedUploadDestinations.push(...config.approvedUploadDomains);
    if (config.approvedUploadDomains.length > 0)
      sources.add("repository_config");
  }
  resolved.disallowedCommands.push(...config.disallowedCommands);
  if (config.disallowedCommands.length > 0) sources.add("repository_config");
  resolved.allowedData = uniqueStrings(resolved.allowedData);
  resolved.forbiddenInputs = uniqueStrings(resolved.forbiddenInputs);
  resolved.approvedNetworkDestinations = uniqueStrings(
    resolved.approvedNetworkDestinations,
  );
  resolved.approvedUploadDestinations = uniqueStrings(
    resolved.approvedUploadDestinations,
  );
  resolved.disallowedCommands = uniqueStrings(resolved.disallowedCommands);

  return {
    policy: resolved,
    chain,
    policySources: orderedPolicySources(sources),
  };
}

function recordLocalPolicyContributions(
  policy: SecurityPolicy,
  sources: Set<EffectivePolicySource>,
): void {
  const hasLocalScalar =
    policy.networkAllowed !== undefined ||
    policy.externalUploadAllowed !== undefined ||
    policy.secretsAllowed !== undefined ||
    policy.humanApprovalRequired !== undefined ||
    policy.allowedDataClass !== undefined;
  const hasLocalReplacedList =
    policy.declared.has("allowedData") ||
    policy.declared.has("forbiddenInputs");
  const hasLocalAccumulatedValue =
    policy.approvedNetworkDestinations.length > 0 ||
    policy.approvedUploadDestinations.length > 0 ||
    policy.disallowedCommands.length > 0;
  if (
    hasLocalScalar ||
    hasLocalReplacedList ||
    hasLocalAccumulatedValue ||
    policy.invalidDeclared.size > 0
  ) {
    sources.add("local");
  }
}

function orderedPolicySources(
  sources: ReadonlySet<EffectivePolicySource>,
): EffectivePolicySource[] {
  return (["local", "security_profile", "repository_config"] as const).filter(
    (source) => sources.has(source),
  );
}

export function emptySecurityPolicy(): SecurityPolicy {
  return {
    allowedData: [],
    forbiddenInputs: [],
    approvedNetworkDestinations: [],
    approvedUploadDestinations: [],
    allowedFloatingDependencies: [],
    disallowedCommands: [],
    declared: new Set(),
    invalidDeclared: new Set(),
    evidenceByField: new Map(),
  };
}

function isParsedDocument(
  input: Artifact | ParsedDocument,
): input is ParsedDocument {
  return "artifact" in input;
}

function canonicalStringArray(value: unknown): string[] | undefined {
  if (typeof value !== "string") return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== "string"))
    return undefined;
  return parsed.map((item) => item.trim());
}

function appendPolicyList(
  policy: SecurityPolicy,
  {
    operationalField,
  }: Extract<SecurityMetadataFieldDefinition, { encoding: "list" }>,
  values: string[],
): boolean {
  if (operationalField !== "allowedFloatingDependencies") {
    policy[operationalField].push(...values.filter(Boolean));
    return true;
  }
  // Validate every selector, including empty entries, before adding any.
  const allowances: FloatingDependencyAllowance[] = [];
  for (const value of values) {
    const allowance = parseFloatingDependencyAllowance(value);
    if (!allowance) return false;
    allowances.push(allowance);
  }
  policy.allowedFloatingDependencies.push(...allowances);
  return true;
}

function recordCanonicalSecurityIssue(
  document: ParsedDocument,
  policy: SecurityPolicy,
  issues: CanonicalSecurityMetadataIssue[],
  definition: SecurityMetadataFieldDefinition,
  field: YamlFrontmatterField,
  expectation: string,
): void {
  const evidence = lineRangeEvidence(document.lines, field);
  const issue: CanonicalSecurityMetadataIssue = {
    key: definition.skillKey,
    operationalField: definition.operationalField,
    reason: `${expectation}; rejected ${describeRejectedValue(field.value)}`,
    ...evidence,
  };
  issues.push(issue);
  recordInvalidCanonicalPolicyField(policy, definition.operationalField, issue);
}

function recordInvalidCanonicalPolicyField(
  policy: SecurityPolicy,
  operationalField: CanonicalSecurityOperationalField,
  evidence: SecurityPolicyFieldEvidence,
): void {
  policy.invalidDeclared.add(operationalField);
  policy.evidenceByField.set(operationalField, evidence);
}

function describeRejectedValue(value: unknown): string {
  if (typeof value === "string") return JSON.stringify(value);
  const serialized = JSON.stringify(value);
  return serialized === undefined ? String(value) : serialized;
}

function resolvePermissionBoolean(
  local: boolean | undefined,
  inherited: boolean | undefined,
  invalid: boolean,
): boolean | undefined {
  if (local !== undefined) return local;
  if (invalid) return inherited === false ? false : undefined;
  return inherited;
}

function resolveRequiredBoolean(
  local: boolean | undefined,
  inherited: boolean | undefined,
  invalid: boolean,
): boolean | undefined {
  if (local !== undefined) return local;
  if (invalid) return inherited === true ? true : undefined;
  return inherited;
}

export function inheritedProfileBoolean(
  chain: SecurityProfileChain,
  field: (typeof BOOLEAN_FIELDS)[number],
): boolean | undefined {
  let inherited: boolean | undefined;
  for (const item of chain.profiles) {
    if (item.profile[field] !== undefined) inherited = item.profile[field];
  }
  return inherited;
}

function mayInheritAllowedData(policy: SecurityPolicy): boolean {
  return (
    !policy.declared.has("allowedData") &&
    !policy.invalidDeclared.has("allowedData") &&
    !policy.invalidDeclared.has("securityProfile")
  );
}

function mayInheritForbiddenInputs(policy: SecurityPolicy): boolean {
  return (
    !policy.declared.has("forbiddenInputs") &&
    !policy.invalidDeclared.has("securityProfile")
  );
}

function mayAccumulate(
  policy: SecurityPolicy,
  field: "approvedNetworkDestinations" | "approvedUploadDestinations",
): boolean {
  return (
    !policy.invalidDeclared.has(field) &&
    !policy.invalidDeclared.has("networkAllowed") &&
    (field !== "approvedUploadDestinations" ||
      !policy.invalidDeclared.has("externalUploadAllowed")) &&
    !policy.invalidDeclared.has("securityProfile")
  );
}

export function securityProfileChain(
  name: string | undefined,
  config: SecurityConfig | undefined,
): SecurityProfileChain {
  if (name === undefined) return { profiles: [] };
  if (config === undefined) return { profiles: [], missingProfile: name };

  const profiles: SecurityProfileChainItem[] = [];
  const seen = new Set<string>();
  const path: string[] = [];
  let current: string | undefined = name;

  while (current !== undefined) {
    if (seen.has(current)) {
      return {
        profiles: [],
        cycle: [...path.slice(path.indexOf(current)), current],
      };
    }
    seen.add(current);
    path.push(current);

    const configuredProfiles = config.profiles;
    const profile: NonNullable<SecurityConfig["profiles"]>[string] | undefined =
      configuredProfiles !== undefined &&
      Object.hasOwn(configuredProfiles, current)
        ? configuredProfiles[current]
        : undefined;
    if (profile === undefined) {
      return { profiles: [], missingProfile: current };
    }
    profiles.push({ name: current, profile });
    current = profile.securityProfile;
  }

  return { profiles: profiles.reverse() };
}

export function effectiveAllowedDataClass(
  policy: SecurityPolicy,
): string | undefined {
  return policy.allowedDataClass ?? policy.allowedData[0];
}

export function effectiveAllowedDataList(policy: SecurityPolicy): string[] {
  return policy.allowedData;
}

export function isSecurityPolicyLine(line: string): boolean {
  // A shell continuation cannot be standalone policy metadata. Treat it as
  // instruction text so downstream logical-command analysis can remain intact.
  if (/\\\s*$/u.test(line)) return false;
  const key = line.match(/^\s*([A-Za-z_][A-Za-z0-9_.-]*):/)?.[1];
  return (
    key !== undefined &&
    (CANONICAL_SECURITY_FIELDS.has(key) ||
      BOOLEAN_POLICY_FIELDS.has(key) ||
      DESTINATION_POLICY_FIELDS.has(key) ||
      UPLOAD_DESTINATION_POLICY_FIELDS.has(key) ||
      ALLOWED_DATA_POLICY_FIELDS.has(key) ||
      FORBIDDEN_INPUT_POLICY_FIELDS.has(key) ||
      ALLOWED_FLOATING_DEPENDENCY_POLICY_FIELDS.has(key) ||
      SECURITY_PROFILE_POLICY_FIELDS.has(key))
  );
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values)];
}

function parseBoolean(value: string): boolean | undefined {
  const normalized = value.toLowerCase();
  if (["true", "yes", "allowed", "allow", "1"].includes(normalized)) {
    return true;
  }
  if (["false", "no", "denied", "deny", "0"].includes(normalized)) {
    return false;
  }
  return undefined;
}

function parseList(value: string): string[] {
  return value
    .replace(/^\[/, "")
    .replace(/\]$/, "")
    .split(",")
    .map((item) => item.trim().replace(/^["']|["']$/g, ""))
    .filter((item) => item.length > 0);
}
