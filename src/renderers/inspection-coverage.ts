import type {
  InspectionCoverageChange,
  InspectionCoverageDiff,
} from "../inspection-coverage.js";
import { formatMarkdownInlineCode } from "./markdown-inline-code.js";

export function formatInspectionCoverageChange(
  change: InspectionCoverageChange,
): string {
  const subtree =
    change.scope === "subtree"
      ? ` (subtree; ${change.affectedBoundary ?? "agent-facing"} boundary)`
      : "";
  const prior =
    change.previouslyInspectedPaths.length > 0
      ? `; previously inspected ${change.previouslyInspectedPaths
          .map(formatMarkdownInlineCode)
          .join(", ")}`
      : "";
  return `${formatMarkdownInlineCode(change.path)}: ${change.fromState} -> ${change.toState}${subtree}${prior}`;
}

export function formatInspectionCoverage(
  coverage: InspectionCoverageDiff,
): string[] {
  return [
    "## Inspection Coverage",
    "",
    `- Expected paths: ${coverage.from.expectedPathCount} -> ${coverage.to.expectedPathCount}`,
    `- Inspected paths: ${coverage.from.inspectedPathCount} -> ${coverage.to.inspectedPathCount}`,
    `- Blocking issues: ${coverage.from.blockingIssueCount} -> ${coverage.to.blockingIssueCount}`,
    `- Regressions: ${coverage.regressions.length}`,
    `- Resolved issues: ${coverage.resolvedIssues.length}`,
    ...(coverage.regressions.length > 0
      ? [
          "",
          "### Inspection coverage regressions",
          "",
          ...coverage.regressions.map(
            (change) => `- ${formatInspectionCoverageChange(change)}`,
          ),
        ]
      : []),
  ];
}
