import {
  zeroExecutableSurfaceInventory,
  type ExecutableSurfaceInventory,
} from "../src/executable-surface-inventory.js";
import type { SkillDiscoveryDiff } from "../src/skill-discovery-diff.js";

export function inventoryWithInvocation(
  resolution: "resolved" | "noncanonical",
  policyFingerprints: string[] = [],
): ExecutableSurfaceInventory {
  const inventory = zeroExecutableSurfaceInventory();
  const hasEffectivePolicyEvidence = policyFingerprints.length > 0;
  const policyEvidence = policyFingerprints.map((fingerprint, index) => ({
    relation:
      index === 0 ? ("source-artifact" as const) : ("owning-skill" as const),
    path:
      index === 0 ? "skills/demo/SKILL.md" : "skills/demo/references/owner.md",
    hasEffectivePolicy: true,
    policySources: ["local" as const],
    fingerprint,
  }));
  inventory.invocations = [
    {
      sourcePath: "skills/demo/SKILL.md",
      line: 7,
      snippet: "node skills/orphan/scripts/run.mjs",
      launcher: "node",
      rawTarget: "skills/orphan/scripts/run.mjs",
      normalizedTarget: "skills/orphan/scripts/run.mjs",
      sourceSkillDirectory: "skills/demo",
      resolution,
      targetPathState: "parsed",
      occurrenceOrdinal: 1,
      governance: {
        owningSkillResolution: hasEffectivePolicyEvidence
          ? "resolved"
          : "missing",
        policyEvidence,
        hasEffectivePolicyEvidence,
        distinctEffectivePolicyFingerprints: [...policyFingerprints].sort(),
        fingerprint: hasEffectivePolicyEvidence
          ? `sha256:${"f".repeat(64)}`
          : `sha256:${"0".repeat(64)}`,
      },
    },
  ];
  inventory.summary.totalInvocations = 1;
  inventory.summary.resolvedInvocations = resolution === "resolved" ? 1 : 0;
  inventory.summary.noncanonicalInvocations =
    resolution === "noncanonical" ? 1 : 0;
  inventory.summary.invocationsWithEffectivePolicyEvidence =
    hasEffectivePolicyEvidence ? 1 : 0;
  inventory.summary.invocationsWithoutEffectivePolicyEvidence =
    hasEffectivePolicyEvidence ? 0 : 1;
  inventory.summary.resolvedInvocationsWithEffectivePolicyEvidence =
    resolution === "resolved" && hasEffectivePolicyEvidence ? 1 : 0;
  inventory.summary.resolvedInvocationsWithoutEffectivePolicyEvidence =
    resolution === "resolved" && !hasEffectivePolicyEvidence ? 1 : 0;
  inventory.summary.invocationsWithMultipleEffectivePolicyFingerprints =
    policyFingerprints.length > 1 ? 1 : 0;
  inventory.summary.invocationPolicyEvidenceRelations = {
    sourceArtifact: policyEvidence.filter(
      (evidence) => evidence.relation === "source-artifact",
    ).length,
    owningSkill: policyEvidence.filter(
      (evidence) => evidence.relation === "owning-skill",
    ).length,
  };
  return inventory;
}

export function neutralSkillDiscoveryDiff(): SkillDiscoveryDiff {
  return {
    schemaVersion: "renma.skill-discovery-diff.v1",
    adoption: {
      from: "not-adopted",
      to: "not-adopted",
      changed: false,
    },
    coverage: {
      from: "not-evaluated",
      to: "not-evaluated",
      changed: false,
    },
    summary: {
      publishedEntrypointCountDelta: 0,
      routeEligibleSkillCountDelta: 0,
      reachableSkillCountDelta: 0,
      notReachedSkillCountDelta: 0,
      unroutedSkillCountDelta: 0,
      usableRouteCountDelta: 0,
      unusableRouteCountDelta: 0,
      unresolvedRouteCountDelta: 0,
      cycleComponentCountDelta: 0,
    },
    publishedEntrypoints: {
      added: [],
      removed: [],
    },
    reachability: {
      newlyReachable: [],
      newlyNotReached: [],
    },
    unroutedSkills: {
      newlyUnrouted: [],
      resolvedUnrouted: [],
    },
    routes: {
      added: [],
      removed: [],
      changed: [],
    },
    cycles: {
      added: [],
      resolved: [],
    },
  };
}

interface InstrumentationCounts {
  discovery: number;
  parsedPaths: string[];
  projections: Map<string, number>;
}

export function instrumentationCounts(): InstrumentationCounts {
  return {
    discovery: 0,
    parsedPaths: [],
    projections: new Map(),
  };
}

export function instrumentation(counts: InstrumentationCounts) {
  return {
    onDiscovery() {
      counts.discovery += 1;
    },
    onDocumentParse(path: string) {
      counts.parsedPaths.push(path);
    },
    onProjection(name: string) {
      counts.projections.set(name, (counts.projections.get(name) ?? 0) + 1);
    },
  };
}
