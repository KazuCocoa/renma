import type { SecurityPostureSummary } from "../security-posture.js";
import type { SecurityPolicyInventorySummary } from "../security-policy-inventory.js";

type ReportKind = "bom" | "readiness";

export function securitySummaryLines(
  summary: {
    securityPosture: SecurityPostureSummary;
    securityPolicyInventory: SecurityPolicyInventorySummary;
  },
  report: ReportKind,
): string[] {
  return [
    "## Security Posture",
    "",
    ...formatSecurityPostureMarkdown(summary.securityPosture, report),
    "",
    "## Security Policy Inventory",
    "",
    ...formatSecurityPolicyInventoryMarkdown(
      summary.securityPolicyInventory,
      report,
    ),
  ];
}

function formatSecurityPostureMarkdown(
  securityPosture: SecurityPostureSummary,
  report: ReportKind,
): string[] {
  const lines = [
    "| Metric | Value |",
    "| --- | ---: |",
    `| Security findings | ${securityPosture.totalSecurityFindings} |`,
    `| Violations | ${securityPosture.riskClasses.violation} |`,
    `| Suspicious | ${securityPosture.riskClasses.suspicious} |`,
    `| Advisory | ${securityPosture.riskClasses.advisory} |`,
    `| Unclassified security findings | ${securityPosture.riskClasses.unclassified} |`,
    `| High/critical security findings | ${securityPosture.highOrCritical} |`,
  ];

  if (report === "bom" && securityPosture.totalSecurityFindings === 0) {
    lines.push("", "No security findings were reported by readiness evidence.");
    return lines;
  }

  if (securityPosture.topFindingIds.length > 0) {
    lines.push(
      "",
      "### Top security findings",
      "",
      ...securityPosture.topFindingIds.map(
        (finding) =>
          `- ${finding.id}: ${finding.count} [${finding.riskClass ?? "unclassified"}, ${finding.maxSeverity}]`,
      ),
    );
  }

  return lines;
}

function formatSecurityPolicyInventoryMarkdown(
  inventory: SecurityPolicyInventorySummary,
  report: ReportKind,
): string[] {
  const destinations = [
    `| Approved network destinations | ${inventory.approvedNetworkDestinationCount} |`,
    `| Approved upload destinations | ${inventory.approvedUploadDestinationCount} |`,
    `| Forbidden inputs | ${inventory.forbiddenInputCount} |`,
  ];
  const profiles = [
    `| Referenced security profiles | ${inventory.securityProfiles.referenced} |`,
    `| Missing security profiles | ${inventory.securityProfiles.missing} |`,
    `| Cyclic security profiles | ${inventory.securityProfiles.cyclic} |`,
  ];
  const lines = [
    "| Metric | Value |",
    "| --- | ---: |",
    `| Policy assets | ${inventory.totalPolicyAssets} |`,
    `| Assets with local policy metadata | ${inventory.assetsWithLocalPolicyMetadata} |`,
    `| Assets with inherited policy | ${inventory.assetsWithInheritedPolicy} |`,
    `| Assets with effective policy | ${inventory.assetsWithEffectivePolicy} |`,
    `| Assets without effective policy | ${inventory.assetsWithoutEffectivePolicy} |`,
    `| Effective policy from local metadata | ${inventory.policySources.local} |`,
    `| Effective policy from security profiles | ${inventory.policySources.security_profile} |`,
    `| Effective policy from repository config | ${inventory.policySources.repository_config} |`,
    `| Effective policy from owning Skills | ${inventory.policySources.owning_skill} |`,
    `| Effective policy from owning Contexts/Lenses | ${inventory.policySources.owning_asset} |`,
    `| Network allowed | ${inventory.networkAllowed.true} |`,
    `| Network denied | ${inventory.networkAllowed.false} |`,
    `| Network unspecified | ${inventory.networkAllowed.unspecified} |`,
    ...(inventory.externalUploadGovernance
      ? [
          `| Upload denied | ${inventory.externalUploadGovernance.denied} |`,
          `| Upload allowed; approval required | ${inventory.externalUploadGovernance.allowedApprovalRequired} |`,
          `| Upload allowed; approval not required | ${inventory.externalUploadGovernance.allowedNoApprovalRequired} |`,
          `| Upload allowed; approval requirement unspecified | ${inventory.externalUploadGovernance.allowedApprovalUnspecified} |`,
          `| Upload permission unspecified | ${inventory.externalUploadGovernance.unspecified} |`,
        ]
      : [
          `| Upload allowed | ${inventory.externalUploadAllowed.true} |`,
          `| Upload denied | ${inventory.externalUploadAllowed.false} |`,
          `| Upload unspecified | ${inventory.externalUploadAllowed.unspecified} |`,
        ]),
    `| Secrets allowed | ${inventory.secretsAllowed.true} |`,
    `| Secrets denied | ${inventory.secretsAllowed.false} |`,
    `| Secrets unspecified | ${inventory.secretsAllowed.unspecified} |`,
    `| Human approval required | ${inventory.humanApprovalRequired.true} |`,
  ];

  // Preserve each report's row order and readiness-only detail lists.
  if (report === "bom") return [...lines, ...profiles, ...destinations];
  lines.push(...destinations, ...profiles);

  function appendList(title: string, items: string[]) {
    if (items.length > 0) lines.push("", "### " + title, "", ...items);
  }

  appendList(
    "Top approved network destinations",
    inventory.topApprovedNetworkDestinations.map(
      (item) => `- ${item.destination}: ${item.count}`,
    ),
  );
  appendList(
    "Top approved upload destinations",
    inventory.topApprovedUploadDestinations.map(
      (item) => `- ${item.destination}: ${item.count}`,
    ),
  );
  appendList(
    "Top forbidden inputs",
    inventory.topForbiddenInputs.map(
      (item) => `- ${item.input}: ${item.count}`,
    ),
  );
  return lines;
}
