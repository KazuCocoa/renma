import type { SkillDiscoveryDiff } from "../skill-discovery-diff.js";
import {
  appendDiscoveryDetails,
  formatDiscoveryChanges,
  formatDiscoveryRouteIdentity,
  formatDiscoverySkill,
} from "./discovery-diff.js";
import type {
  SkillDiscoveryCiPolicyEvaluation,
  SkillDiscoveryCiPolicyMatch,
} from "../skill-discovery-ci-policy.js";

export function formatSkillDiscoverySection(
  discovery: SkillDiscoveryDiff,
  policy?: SkillDiscoveryCiPolicyEvaluation,
): string[] {
  const lines = [
    "## Skill Discovery Changes",
    "",
    `- Schema: ${discovery.schemaVersion}`,
  ];
  lines.push(
    ...(policy
      ? formatSkillDiscoveryPolicySummary(policy)
      : ["- CI policy effect: none (observation only)"]),
  );

  if (skillDiscoveryChangeCount(discovery) === 0) {
    lines.push("- No Skill Discovery topology changes.");
  } else {
    lines.push(...formatDiscoveryChanges(discovery));
  }

  if (policy?.outcome === "warn") {
    appendDiscoveryDetails(
      lines,
      "CI review policy matches",
      policy.matches,
      formatSkillDiscoveryPolicyMatch,
    );
  }
  return lines;
}

function formatSkillDiscoveryPolicySummary(
  policy: SkillDiscoveryCiPolicyEvaluation,
): string[] {
  const { from, to, effective } = policy.configured;
  const configured =
    from === to
      ? [`- CI review policy: ${from}`]
      : [
          `- CI review policy: ${from} -> ${to}`,
          `- Effective CI review policy: ${effective}`,
        ];
  if (effective === "off") {
    return [...configured, "- Policy outcome: PASS — policy disabled"];
  }
  if (policy.outcome === "pass") {
    return [
      ...configured,
      "- Policy outcome: PASS — no configured review conditions matched",
    ];
  }
  return [
    ...configured,
    "- Policy outcome: WARN — review requested; Discovery alone never produces FAIL. WARN exits 1 with --fail-on-status warn, otherwise 0.",
  ];
}

function formatSkillDiscoveryPolicyMatch(
  match: SkillDiscoveryCiPolicyMatch,
): string {
  if (match.skill) {
    return `${match.id}: ${formatDiscoverySkill(match.skill)}`;
  }
  if (match.route) {
    return `${match.id}: ${formatDiscoveryRouteIdentity(match.route)}`;
  }
  if (match.fromState !== undefined && match.toState !== undefined) {
    return `${match.id}: ${match.fromState} -> ${match.toState}`;
  }
  return `${match.id}: ${match.summary}`;
}

export function skillDiscoveryChangeCount(
  discovery: SkillDiscoveryDiff,
): number {
  const detailedChangeCount =
    Number(discovery.adoption.changed) +
    Number(discovery.coverage.changed) +
    discovery.publishedEntrypoints.added.length +
    discovery.publishedEntrypoints.removed.length +
    discovery.reachability.newlyReachable.length +
    discovery.reachability.newlyNotReached.length +
    discovery.unroutedSkills.newlyUnrouted.length +
    discovery.unroutedSkills.resolvedUnrouted.length +
    discovery.routes.added.length +
    discovery.routes.removed.length +
    discovery.routes.changed.length +
    discovery.cycles.added.length +
    discovery.cycles.resolved.length;
  if (detailedChangeCount > 0) return detailedChangeCount;
  return Object.values(discovery.summary).some((value) => value !== 0) ? 1 : 0;
}
