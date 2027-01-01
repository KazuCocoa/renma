import type {
  SkillDiscoveryCycleDiff,
  SkillDiscoveryDiff,
  SkillDiscoveryDiffSkill,
  SkillDiscoveryRouteChange,
  SkillDiscoveryRouteDiffIdentity,
  SkillDiscoveryRouteDiffState,
} from "../skill-discovery-diff.js";
import { formatMarkdownInlineCode } from "./markdown-inline-code.js";
import { DIFF_DETAIL_LIMIT, formatPolicyOverflow } from "./diff-format.js";

export function formatDiscoveryChanges(
  discovery: SkillDiscoveryDiff,
): string[] {
  const lines = [
    `- Adoption: ${discovery.adoption.from} -> ${discovery.adoption.to}`,
    `- Coverage: ${discovery.coverage.from} -> ${discovery.coverage.to}`,
    `- Published entrypoints: +${discovery.publishedEntrypoints.added.length} / -${discovery.publishedEntrypoints.removed.length}`,
    `- Reachability: +${discovery.reachability.newlyReachable.length} reachable / +${discovery.reachability.newlyNotReached.length} not-reached`,
    `- Unrouted Skills: +${discovery.unroutedSkills.newlyUnrouted.length} / -${discovery.unroutedSkills.resolvedUnrouted.length}`,
    `- Routes: +${discovery.routes.added.length} / -${discovery.routes.removed.length} / ${discovery.routes.changed.length} changed`,
    `- Cyclic components: +${discovery.cycles.added.length} / -${discovery.cycles.resolved.length}`,
  ];
  for (const [heading, skills] of [
    ["Added published entrypoints", discovery.publishedEntrypoints.added],
    ["Removed published entrypoints", discovery.publishedEntrypoints.removed],
    ["Newly reachable Skills", discovery.reachability.newlyReachable],
    ["Newly not-reached Skills", discovery.reachability.newlyNotReached],
    ["Newly unrouted Skills", discovery.unroutedSkills.newlyUnrouted],
    ["Resolved unrouted Skills", discovery.unroutedSkills.resolvedUnrouted],
  ] as const) {
    appendDiscoveryDetails(lines, heading, skills, formatDiscoverySkill);
  }
  appendDiscoveryDetails(
    lines,
    "Added routes",
    discovery.routes.added,
    formatDiscoveryRoute,
  );
  appendDiscoveryDetails(
    lines,
    "Removed routes",
    discovery.routes.removed,
    formatDiscoveryRoute,
  );
  appendDiscoveryDetails(
    lines,
    "Changed routes",
    discovery.routes.changed,
    formatDiscoveryRouteChange,
  );
  appendDiscoveryDetails(
    lines,
    "Added cyclic components",
    discovery.cycles.added,
    formatDiscoveryCycle,
  );
  appendDiscoveryDetails(
    lines,
    "Resolved cyclic components",
    discovery.cycles.resolved,
    formatDiscoveryCycle,
  );
  return lines;
}

export function appendDiscoveryDetails<T>(
  lines: string[],
  heading: string,
  items: readonly T[],
  render: (item: T) => string,
): void {
  if (items.length === 0) return;
  lines.push("", `### ${heading}`, "");
  lines.push(
    ...items.slice(0, DIFF_DETAIL_LIMIT).map((item) => `- ${render(item)}`),
  );
  lines.push(...formatPolicyOverflow(items.length, 0));
}

export function formatDiscoverySkill(skill: SkillDiscoveryDiffSkill): string {
  return `${skill.id} (${formatMarkdownInlineCode(skill.path)})`;
}

export function formatDiscoveryRouteIdentity(
  route: SkillDiscoveryRouteDiffIdentity,
): string {
  return `${formatMarkdownInlineCode(route.sourcePath)} -> ${formatMarkdownInlineCode(route.normalizedTarget)}`;
}

function formatDiscoveryRoute(route: SkillDiscoveryRouteDiffState): string {
  return `${formatDiscoveryRouteIdentity(route)} (${route.resolution}, ${route.usable ? "usable" : "unusable"}, ${route.declarationCount} declaration${route.declarationCount === 1 ? "" : "s"})`;
}

function formatDiscoveryRouteChange(change: SkillDiscoveryRouteChange): string {
  return `${formatDiscoveryRouteIdentity(change.identity)}: ${change.changedFields.join(", ")}`;
}

function formatDiscoveryCycle(cycle: SkillDiscoveryCycleDiff): string {
  return `${cycle.skillIds.join(", ")}${cycle.selfLoop ? " (self-loop)" : ""}`;
}
