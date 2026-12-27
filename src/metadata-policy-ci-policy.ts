import {
  ciModeTransition,
  ciPolicyOutcome,
  effectiveCiMode,
  type CiModeEndpoints,
  type CiModeTransition,
} from "./ci-policy-mode.js";
import type {
  MetadataPolicyDiff,
  MetadataPolicyRequiredFieldChange,
} from "./metadata-policy-diff.js";
import type { MetadataCiPolicyMode } from "./types/configuration.js";

export const METADATA_POLICY_CI_POLICY_SCHEMA_VERSION =
  "renma.metadata-policy-ci-policy.v1" as const;

export const METADATA_POLICY_CI_MATCH_IDS = {
  CI_POLICY_RELAXED: "metadata_policy_ci.ci_policy_relaxed",
  REQUIRED_FIELD_REMOVED: "metadata_policy_ci.required_field_removed",
} as const;

export type MetadataPolicyCiConfiguration = CiModeEndpoints;
export type MetadataPolicyCiModeTransitionDirection =
  CiModeTransition["direction"];
export type MetadataPolicyCiModeTransition = CiModeTransition;

export type MetadataPolicyCiMatch =
  | {
      id: typeof METADATA_POLICY_CI_MATCH_IDS.CI_POLICY_RELAXED;
      summary: string;
      transition: MetadataPolicyCiModeTransition & { direction: "weakening" };
    }
  | {
      id: typeof METADATA_POLICY_CI_MATCH_IDS.REQUIRED_FIELD_REMOVED;
      summary: string;
      change: MetadataPolicyRequiredFieldChange & { direction: "weakening" };
    };

export interface MetadataPolicyCiEvaluation {
  schemaVersion: typeof METADATA_POLICY_CI_POLICY_SCHEMA_VERSION;
  configured: MetadataPolicyCiConfiguration & {
    effective: MetadataCiPolicyMode;
  };
  modeTransition: MetadataPolicyCiModeTransition;
  requiredFieldChanges: {
    weakenings: number;
    tightenings: number;
  };
  outcome: "pass" | "warn" | "fail";
  matchCount: number;
  matches: MetadataPolicyCiMatch[];
}

export {
  effectiveCiMode as effectiveMetadataPolicyCiPolicy,
  ciModeTransition as metadataPolicyCiModeTransition,
};

/** Gate required-field removal and CI-mode weakening as independent evidence. */
export function evaluateMetadataPolicyCiPolicy(
  diff: Pick<MetadataPolicyDiff, "changes">,
  configured: MetadataPolicyCiConfiguration,
): MetadataPolicyCiEvaluation {
  const effective = effectiveCiMode(configured);
  const modeTransition = ciModeTransition(configured);
  const modeMatches: MetadataPolicyCiMatch[] =
    modeTransition.direction === "weakening"
      ? [
          {
            id: METADATA_POLICY_CI_MATCH_IDS.CI_POLICY_RELAXED,
            summary: "The metadata-policy CI review mode was weakened.",
            transition: { ...modeTransition, direction: "weakening" },
          },
        ]
      : [];
  const fieldMatches: MetadataPolicyCiMatch[] = diff.changes
    .filter(
      (
        change,
      ): change is MetadataPolicyRequiredFieldChange & {
        direction: "weakening";
      } => change.direction === "weakening",
    )
    .map((change) => ({
      id: METADATA_POLICY_CI_MATCH_IDS.REQUIRED_FIELD_REMOVED,
      summary: "A repository-required metadata field was removed.",
      change,
    }));
  const matches = [...modeMatches, ...fieldMatches];
  const weakenings = fieldMatches.length;

  return {
    schemaVersion: METADATA_POLICY_CI_POLICY_SCHEMA_VERSION,
    configured: { ...configured, effective },
    modeTransition,
    requiredFieldChanges: {
      weakenings,
      tightenings: diff.changes.length - weakenings,
    },
    outcome: ciPolicyOutcome(effective, matches.length),
    matchCount: matches.length,
    matches,
  };
}
