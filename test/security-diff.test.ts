import assert from "node:assert/strict";
import test from "node:test";

import { buildSecurityDiffSummary } from "../src/security-diff.js";
import { zeroSecurityPolicyInventorySummary } from "../src/security-policy-inventory.js";
import { zeroSecurityPostureSummary } from "../src/security-posture.js";
import type { SecurityPolicyInventorySummary } from "../src/security-policy-inventory.js";

const emptyBooleanCounts = { true: 0, false: 0, unspecified: 0 };
const emptyPolicyDelta = {
  totalPolicyAssets: 0,
  assetsWithLocalPolicyMetadata: 0,
  assetsWithInheritedPolicy: 0,
  assetsWithEffectivePolicy: 0,
  assetsWithoutEffectivePolicy: 0,
  policySources: {
    local: 0,
    security_profile: 0,
    repository_config: 0,
    owning_skill: 0,
    owning_asset: 0,
  },
  networkAllowed: emptyBooleanCounts,
  externalUploadAllowed: emptyBooleanCounts,
  externalUploadGovernance: {
    denied: 0,
    allowedApprovalRequired: 0,
    allowedNoApprovalRequired: 0,
    allowedApprovalUnspecified: 0,
    unspecified: 0,
  },
  secretsAllowed: emptyBooleanCounts,
  humanApprovalRequired: emptyBooleanCounts,
  approvedNetworkDestinationCount: 0,
  approvedUploadDestinationCount: 0,
  forbiddenInputCount: 0,
  disallowedCommandCount: 0,
  securityProfiles: {
    referenced: 0,
    resolved: 0,
    missing: 0,
    cyclic: 0,
    none: 0,
  },
};

test("empty security diff returns zero posture and policy deltas", () => {
  const summary = buildSecurityDiffSummary({
    addedFindings: [],
    removedFindings: [],
  });

  assert.deepEqual(summary.posture.added, zeroSecurityPostureSummary());
  assert.deepEqual(summary.posture.resolved, zeroSecurityPostureSummary());
  assert.deepEqual(summary.policyInventory, emptyPolicyDelta);
});

test("added and removed findings are summarized separately", () => {
  const summary = buildSecurityDiffSummary({
    addedFindings: [
      finding("SEC-LITERAL-SECRET", "high", "violation"),
      finding("CUSTOM-SUSPICIOUS", "medium", "suspicious"),
      finding("QUAL-MISSING-EXAMPLES", "high"),
    ],
    removedFindings: [
      finding("SEC-MISSING-POLICY-METADATA", "medium", "advisory"),
    ],
  });

  assert.equal(summary.posture.added.totalSecurityFindings, 2);
  assert.equal(summary.posture.added.riskClasses.violation, 1);
  assert.equal(summary.posture.added.riskClasses.suspicious, 1);
  assert.equal(summary.posture.added.highOrCritical, 1);
  assert.equal(summary.posture.resolved.totalSecurityFindings, 1);
  assert.equal(summary.posture.resolved.riskClasses.advisory, 1);
});

test("policy inventory deltas compute target minus base", () => {
  const from = inventory((summary) => {
    summary.totalPolicyAssets = 5;
    summary.assetsWithLocalPolicyMetadata = 3;
    summary.assetsWithoutEffectivePolicy = 2;
    summary.approvedNetworkDestinationCount = 4;
    summary.approvedUploadDestinationCount = 2;
    summary.forbiddenInputCount = 1;
    summary.disallowedCommandCount = 3;
  });
  const to = inventory((summary) => {
    summary.totalPolicyAssets = 7;
    summary.assetsWithLocalPolicyMetadata = 6;
    summary.assetsWithoutEffectivePolicy = 1;
    summary.approvedNetworkDestinationCount = 5;
    summary.approvedUploadDestinationCount = 1;
    summary.forbiddenInputCount = 4;
    summary.disallowedCommandCount = 5;
  });

  const summary = buildSecurityDiffSummary({
    addedFindings: [],
    removedFindings: [],
    fromPolicyInventory: from,
    toPolicyInventory: to,
  });

  assert.equal(summary.policyInventory.totalPolicyAssets, 2);
  assert.equal(summary.policyInventory.assetsWithLocalPolicyMetadata, 3);
  assert.equal(summary.policyInventory.assetsWithoutEffectivePolicy, -1);
  assert.equal(summary.policyInventory.approvedNetworkDestinationCount, 1);
  assert.equal(summary.policyInventory.approvedUploadDestinationCount, -1);
  assert.equal(summary.policyInventory.forbiddenInputCount, 3);
  assert.equal(summary.policyInventory.disallowedCommandCount, 2);
});

test("missing inventories are treated as zero", () => {
  const target = inventory((summary) => {
    summary.totalPolicyAssets = 2;
    summary.assetsWithLocalPolicyMetadata = 1;
    summary.securityProfiles.missing = 1;
  });

  assert.deepEqual(
    buildSecurityDiffSummary({
      addedFindings: [],
      removedFindings: [],
      toPolicyInventory: target,
    }).policyInventory,
    {
      ...emptyPolicyDelta,
      totalPolicyAssets: 2,
      assetsWithLocalPolicyMetadata: 1,
      securityProfiles: {
        referenced: 0,
        resolved: 0,
        missing: 1,
        cyclic: 0,
        none: 0,
      },
    },
  );
  assert.equal(
    buildSecurityDiffSummary({
      addedFindings: [],
      removedFindings: [],
      fromPolicyInventory: target,
    }).policyInventory.totalPolicyAssets,
    -2,
  );
});

test("policy boolean deltas are computed per bucket", () => {
  const from = inventory((summary) => {
    summary.networkAllowed.true = 1;
    summary.networkAllowed.false = 2;
    summary.networkAllowed.unspecified = 3;
    summary.externalUploadAllowed.true = 2;
    summary.externalUploadAllowed.false = 1;
    summary.externalUploadAllowed.unspecified = 0;
    summary.externalUploadGovernance.denied = 1;
    summary.externalUploadGovernance.allowedApprovalRequired = 1;
    summary.externalUploadGovernance.allowedNoApprovalRequired = 1;
    summary.externalUploadGovernance.allowedApprovalUnspecified = 0;
    summary.externalUploadGovernance.unspecified = 0;
  });
  const to = inventory((summary) => {
    summary.networkAllowed.true = 3;
    summary.networkAllowed.false = 1;
    summary.networkAllowed.unspecified = 1;
    summary.externalUploadAllowed.true = 1;
    summary.externalUploadAllowed.false = 4;
    summary.externalUploadAllowed.unspecified = 2;
    summary.externalUploadGovernance.denied = 4;
    summary.externalUploadGovernance.allowedApprovalRequired = 0;
    summary.externalUploadGovernance.allowedNoApprovalRequired = 1;
    summary.externalUploadGovernance.allowedApprovalUnspecified = 0;
    summary.externalUploadGovernance.unspecified = 2;
  });

  const summary = buildSecurityDiffSummary({
    addedFindings: [],
    removedFindings: [],
    fromPolicyInventory: from,
    toPolicyInventory: to,
  });

  assert.deepEqual(summary.policyInventory.networkAllowed, {
    true: 2,
    false: -1,
    unspecified: -2,
  });
  assert.deepEqual(summary.policyInventory.externalUploadAllowed, {
    true: -1,
    false: 3,
    unspecified: 2,
  });
  assert.deepEqual(summary.policyInventory.externalUploadGovernance, {
    denied: 3,
    allowedApprovalRequired: -1,
    allowedNoApprovalRequired: 0,
    allowedApprovalUnspecified: 0,
    unspecified: 2,
  });
});

test("security profile resolution deltas are computed per bucket", () => {
  const from = inventory((summary) => {
    summary.securityProfiles.referenced = 1;
    summary.securityProfiles.resolved = 1;
    summary.securityProfiles.missing = 0;
    summary.securityProfiles.cyclic = 0;
    summary.securityProfiles.none = 4;
  });
  const to = inventory((summary) => {
    summary.securityProfiles.referenced = 3;
    summary.securityProfiles.resolved = 1;
    summary.securityProfiles.missing = 1;
    summary.securityProfiles.cyclic = 1;
    summary.securityProfiles.none = 2;
  });

  const summary = buildSecurityDiffSummary({
    addedFindings: [],
    removedFindings: [],
    fromPolicyInventory: from,
    toPolicyInventory: to,
  });

  assert.deepEqual(summary.policyInventory.securityProfiles, {
    referenced: 2,
    resolved: 0,
    missing: 1,
    cyclic: 1,
    none: -2,
  });
});

function finding(id: string, severity: string, riskClass?: string) {
  return {
    id,
    severity,
    ...(riskClass ? { riskClass } : {}),
  };
}

function inventory(
  update: (summary: SecurityPolicyInventorySummary) => void,
): SecurityPolicyInventorySummary {
  const summary = zeroSecurityPolicyInventorySummary();
  update(summary);
  return summary;
}
