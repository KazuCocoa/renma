import { mustNotChange, requiresHumanDecision } from "./finding-guidance.js";
import {
  documentLineEvidence,
  yamlFieldEvidence,
} from "./metadata-evidence.js";
import { LEGACY_RENMA_SKILL_FIELDS } from "./agent-skills.js";
import { isIsoDate, isValidReviewCycle } from "./freshness.js";
import { DIAGNOSTIC_IDS, withDiagnosticId } from "./diagnostic-ids.js";
import { parseCanonicalCatalogListValue } from "./metadata.js";
import type { AssetMetadata, CatalogEntry } from "./model.js";
import {
  AGENT_SKILL_TOP_LEVEL_KEYS,
  CANONICAL_SKILL_METADATA_KEYS,
  CONTEXT_LENS_SUPPORTED_VERSIONS,
  RENMA_REQUIRED_METADATA_DEFINITIONS,
  REQUIRED_METADATA_CONFIGURATION_KEY,
  type RequiredMetadataPolicyDefinition,
  type RequiredMetadataPolicyField,
} from "./metadata-definitions.js";
import type { MetadataConfig } from "./types/configuration.js";
import type { Diagnostic, Evidence } from "./types/diagnostics.js";
import type { ParsedDocument } from "./types/metadata.js";
import {
  ensureYamlFrontmatterForDocument,
  type ParsedYamlFrontmatter,
} from "./yaml-frontmatter.js";

const LEGACY_SKILL_FIELDS = new Set<string>(LEGACY_RENMA_SKILL_FIELDS);

export type RequiredMetadataPresenceState =
  "absent" | "empty" | "invalid" | "ambiguous";

export interface RequiredMetadataPolicyOptions {
  policy: MetadataConfig;
  configPath?: string;
}

interface RequiredMetadataPresence {
  state: "valid" | RequiredMetadataPresenceState;
  evidence?: Evidence;
}

/** Enforce repository-required metadata only on cataloged Markdown assets. */
export function requiredMetadataPolicyDiagnostics(
  document: ParsedDocument,
  metadata: AssetMetadata,
  kind: CatalogEntry["kind"],
  options: RequiredMetadataPolicyOptions,
): Diagnostic[] {
  if (
    options.policy.required.length === 0 ||
    document.artifact.markdownParserEligible !== true ||
    document.artifact.contentClassification !== "text"
  ) {
    return [];
  }

  const required = new Set<RequiredMetadataPolicyField>(
    options.policy.required,
  );
  return RENMA_REQUIRED_METADATA_DEFINITIONS.flatMap((definition) => {
    if (!required.has(definition.policyKey)) return [];
    const skill = kind === "skill";
    if (skill && !("skillKey" in definition)) return [];
    const presence = skill
      ? canonicalSkillPresence(document, definition)
      : nonSkillPresence(document, metadata, definition, kind);
    if (presence.state === "valid") return [];
    const serializedKey =
      skill && "skillKey" in definition
        ? `${AGENT_SKILL_TOP_LEVEL_KEYS.metadata}.${definition.skillKey}`
        : definition.nonSkillKey;
    const valueGuidance =
      definition.policyValueKind === "list"
        ? skill
          ? "a non-empty JSON-array string"
          : "a non-empty YAML list or comma-separated list"
        : "a valid non-empty value";
    return [
      withDiagnosticId(DIAGNOSTIC_IDS.META_POLICY_REQUIRED_FIELD_MISSING, {
        severity: "error",
        path: document.artifact.path,
        message: `Repository metadata policy requires ${definition.policyKey}, but ${serializedKey} is ${presence.state}. Add ${serializedKey} as ${valueGuidance}.`,
        evidence: presence.evidence ?? documentLineEvidence(document, 1),
        repairConstraints: [
          mustNotChange(
            "Do not invent a value, infer it from Git, filesystem ownership, CODEOWNERS, nearby files, or inherited metadata, or rewrite the asset automatically.",
          ),
          requiresHumanDecision(
            `Obtain a reviewed value for repository-required field ${definition.policyKey}.`,
          ),
        ],
        verificationSteps: [
          {
            text: `Declare valid ${serializedKey} metadata and rerun the repository scan.`,
            command: "renma scan . --format json",
            expected: `No ${DIAGNOSTIC_IDS.META_POLICY_REQUIRED_FIELD_MISSING} finding remains for ${definition.policyKey} on this asset.`,
          },
        ],
        llmHint: `Add only a human-reviewed ${serializedKey} declaration. Repository policy requires an explicit declared value; effective or inherited values do not satisfy it.`,
        details: {
          requiredField: definition.policyKey,
          assetPath: document.artifact.path,
          assetKind: kind,
          expectedSerializedKey: serializedKey,
          presenceState: presence.state,
          policySource: "repository_configuration",
          configurationKey: REQUIRED_METADATA_CONFIGURATION_KEY,
          configurationPath: options.configPath ?? null,
          declarationRequirement: "explicit",
        },
      }),
    ];
  });
}

function canonicalSkillPresence(
  document: ParsedDocument,
  definition: RequiredMetadataPolicyDefinition,
): RequiredMetadataPresence {
  if (!("skillKey" in definition)) return { state: "absent" };
  const frontmatter = ensureYamlFrontmatterForDocument(document);
  const metadataMappings = frontmatter.fields.filter(
    (field) => field.key === AGENT_SKILL_TOP_LEVEL_KEYS.metadata,
  );
  const fields = frontmatter.metadataFields.filter(
    (field) => field.key === definition.skillKey,
  );
  const first = fields[0];
  const evidence = first ? yamlFieldEvidence(document, first) : undefined;
  if (
    frontmatter.duplicateFields.some(
      (field) => field.key === AGENT_SKILL_TOP_LEVEL_KEYS.metadata,
    ) ||
    fields.length > 1
  ) {
    return { state: "ambiguous", ...(evidence ? { evidence } : {}) };
  }
  if (malformedEnvelope(frontmatter)) {
    return {
      state: "invalid",
      evidence: evidence ?? documentLineEvidence(document, 1),
    };
  }
  const [mapping] = metadataMappings;
  if (mapping && metadataMappings.length === 1 && !isRecord(mapping.value)) {
    return {
      state: "invalid",
      evidence: evidence ?? yamlFieldEvidence(document, mapping),
    };
  }
  if (!first) {
    return { state: "absent" };
  }
  if (frontmatter.fields.some((field) => LEGACY_SKILL_FIELDS.has(field.key))) {
    return { state: "invalid", ...(evidence ? { evidence } : {}) };
  }
  const dates =
    definition.policyKey === "review_cycle"
      ? frontmatter.metadataFields.filter(
          (field) =>
            field.key === CANONICAL_SKILL_METADATA_KEYS.last_reviewed_at,
        )
      : [];
  const date = dates.length === 1 ? dates[0]?.value : undefined;
  return {
    state: canonicalSkillValueState(
      definition,
      first.value,
      typeof date === "string" ? date.trim() : undefined,
    ),
    ...(evidence ? { evidence } : {}),
  };
}

function canonicalSkillValueState(
  definition: RequiredMetadataPolicyDefinition,
  rawValue: unknown,
  lastReviewedAt?: string,
): RequiredMetadataPresence["state"] {
  if (typeof rawValue === "string" && !rawValue.trim()) return "empty";
  if (definition.policyValueKind === "list") {
    const parsed = parseCanonicalCatalogListValue(rawValue);
    if (!parsed.valid) return "invalid";
    return parsed.values.length > 0 ? "valid" : "empty";
  }
  if (rawValue === null || rawValue === undefined) return "empty";
  return typeof rawValue === "string" &&
    validTextSemantics(definition.policyKey, rawValue.trim(), lastReviewedAt)
    ? "valid"
    : "invalid";
}

function nonSkillPresence(
  document: ParsedDocument,
  metadata: AssetMetadata,
  definition: RequiredMetadataPolicyDefinition,
  kind: CatalogEntry["kind"],
): RequiredMetadataPresence {
  const frontmatter = ensureYamlFrontmatterForDocument(document);
  const [first, duplicate] = frontmatter.fields.filter(
    (field) => field.key === definition.nonSkillKey,
  );
  if (!first) {
    return malformedEnvelope(frontmatter)
      ? { state: "invalid", evidence: documentLineEvidence(document, 1) }
      : { state: "absent" };
  }
  const evidence = yamlFieldEvidence(document, first);
  if (duplicate) return { state: "ambiguous", evidence };
  if (malformedEnvelope(frontmatter)) return { state: "invalid", evidence };
  return {
    state: nonSkillValueState(metadata, definition, first.value, kind),
    evidence,
  };
}

function nonSkillValueState(
  metadata: AssetMetadata,
  definition: RequiredMetadataPolicyDefinition,
  rawValue: unknown,
  kind: CatalogEntry["kind"],
): RequiredMetadataPresence["state"] {
  if (
    rawValue === null ||
    rawValue === undefined ||
    (typeof rawValue === "string" && !rawValue.trim())
  )
    return "empty";
  const normalized =
    metadata[definition.operationalField as keyof AssetMetadata];
  if (definition.policyValueKind === "list") {
    if (
      (Array.isArray(rawValue) && rawValue.length === 0) ||
      (typeof rawValue === "string" && rawJsonArrayIsEmpty(rawValue))
    )
      return "empty";
    if (Array.isArray(rawValue)) {
      if (rawValue.some((item) => typeof item !== "string" || !item.trim()))
        return "invalid";
    } else if (typeof rawValue === "object") return "invalid";
    return Array.isArray(normalized) && normalized.length > 0
      ? "valid"
      : "invalid";
  }

  if (
    typeof rawValue === "object" ||
    typeof normalized !== "string" ||
    !normalized.trim() ||
    !validTextSemantics(
      definition.policyKey,
      normalized,
      metadata.lastReviewedAt,
    )
  )
    return "invalid";
  if (
    kind === "context_lens" &&
    definition.policyKey === "version" &&
    !CONTEXT_LENS_SUPPORTED_VERSIONS.some(
      (version) => version === metadata.version,
    )
  )
    return "invalid";
  return "valid";
}

function validTextSemantics(
  field: RequiredMetadataPolicyField,
  value: string,
  lastReviewedAt?: string,
): boolean {
  switch (field) {
    case "status":
      return [
        "experimental",
        "stable",
        "suspended",
        "revoked",
        "deprecated",
        "archived",
      ].includes(value);
    case "status_changed_at":
    case "last_reviewed_at":
    case "expires_at":
      return isIsoDate(value);
    case "review_cycle":
      return isValidReviewCycle(value, lastReviewedAt);
    default:
      return true;
  }
}

function malformedEnvelope(frontmatter: ParsedYamlFrontmatter): boolean {
  return (
    frontmatter.present &&
    (!frontmatter.closed ||
      !frontmatter.mapping ||
      frontmatter.errors.length > 0)
  );
}

function rawJsonArrayIsEmpty(value: string): boolean {
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) && parsed.length === 0;
  } catch {
    return false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
