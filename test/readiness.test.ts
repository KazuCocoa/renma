import { captureProcessOutput as withCapturedConsole } from "./process-output.js";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { main } from "../src/cli.js";
import type { GraphReport } from "../src/graph-report.js";
import {
  type ReadinessReport,
  type ReadinessCheckStatus,
} from "../src/readiness-report.js";
import {
  formatReadinessJson,
  formatReadinessMarkdown,
} from "../src/renderers/readiness.js";
import {
  buildReadinessReport,
  readiness,
  readinessFromRepositorySnapshot,
} from "../src/commands/readiness.js";
import { CONTEXT_LENS_DIAGNOSTIC_CODES } from "../src/context-lens.js";
import { collectRepositorySnapshot } from "../src/repository-evidence.js";
import type { Finding } from "../src/types/diagnostics.js";

test("workflow checks follow exact paths regardless of duplicate ID order", () => {
  const graph = securityGraphReport();
  const context = (
    id: string,
    sourcePath: string,
    status: "stable" | "deprecated" | "archived",
  ): GraphReport["nodes"][number] => ({
    id,
    sourcePath,
    status,
    kind: "context",
    tags: [],
    ownership: {
      declaredOwner: "platform",
      effectiveOwner: "platform",
      source: "declared",
    },
  });
  graph.nodes.push(
    context("chosen", "contexts/stable.md", "stable"),
    context("chosen", "contexts/archived.md", "archived"),
    context("path-last", "contexts\\shared.md", "deprecated"),
  );
  graph.edges = (["requires", "optional"] as const).flatMap((kind) => [
    {
      from: "security",
      to: "by-id",
      kind,
      sourcePath: "skills/security/SKILL.md",
      resolved: true,
      targetId: "chosen",
      targetPath: "contexts/stable.md",
    },
    {
      from: "security",
      to: "by-path",
      kind,
      sourcePath: "skills/security/SKILL.md",
      resolved: true,
      targetId: "missing",
      targetPath: "contexts/shared.md",
    },
  ]);
  graph.nodeCount = graph.nodes.length;
  graph.edgeCount = graph.edges.length;
  const report = buildReadinessReport(graph);
  assertCheckStatuses(report, {
    "workflow.context_closure": "fail",
    "workflow.optional_context": "warn",
  });
  for (const [id, label] of [
    ["workflow.context_closure", "Required"],
    ["workflow.optional_context", "Optional"],
  ]) {
    assert.deepEqual(
      report.checks
        .find((check) => check.id === id)
        ?.evidence?.map((item) => item.message),
      [
        `${label} context "by-path" resolves to deprecated asset contexts\\shared.md.`,
      ],
    );
  }
  graph.nodes.reverse();
  assertCheckStatuses(buildReadinessReport(graph), {
    "workflow.context_closure": "fail",
    "workflow.optional_context": "warn",
  });
});

test("readiness collects one repository snapshot for graph and scan evidence", async () => {
  const root = await fixture();
  await writeSkill(root, "demo", { owner: "platform", status: "stable" });
  const configPath = path.join(root, "renma.config.json");
  await writeFile(configPath, "{}\n");
  let snapshotLoadCount = 0;
  // Each snapshot collection starts by resolving this override. A second read
  // means graph and scan initiated independent repository collections.
  const overrides = {
    get configPath(): string {
      snapshotLoadCount += 1;
      return configPath;
    },
  };

  const report = await readiness(root, overrides);

  assert.equal(report.summary.totalAssets, 1);
  assert.equal(snapshotLoadCount, 1);
});

test("readiness snapshot derivation does not rediscover repository files", async () => {
  const root = await fixture();
  await writeSkill(root, "demo", { owner: "platform", status: "stable" });
  const snapshot = await collectRepositorySnapshot(root);
  const report = readinessFromRepositorySnapshot(snapshot);

  await writeContext(root, "testing", "added-later", {
    owner: "docs",
    status: "stable",
  });

  assert.deepEqual(readinessFromRepositorySnapshot(snapshot), report);
  assert.equal(report.summary.totalAssets, 1);
  assert.equal((await readiness(root)).summary.totalAssets, 2);
});

test("readiness report marks fully owned resolved inventory ready", async () => {
  const root = await fixture();
  await writeSkill(root, "demo", {
    owner: "platform",
    status: "stable",
    requiresContext: ["testing.boundary"],
  });
  await writeContext(root, "testing", "boundary", {
    owner: "docs",
    status: "stable",
  });

  const report = await readiness(root);

  assert.equal(report.score, 100);
  assert.equal(report.level, "ready");
  assert.equal(report.summary.totalAssets, 2);
  assert.equal(report.summary.ownedAssets, 2);
  assert.equal(report.summary.unownedAssets, 0);
  assert.equal(report.summary.ownershipCoveragePercent, 100);
  assert.equal(report.summary.edgeCount, 1);
  assert.equal(report.summary.resolvedEdges, 1);
  assert.equal(report.summary.unresolvedEdges, 0);
  assert.equal(report.summary.graphResolutionPercent, 100);
  assert.deepEqual(report.summary.workflow, {
    skillEntrypoints: 1,
    checks: 6,
    pass: 6,
    warn: 0,
    fail: 0,
    readinessPercent: 100,
  });
  const workflowCheckIds = report.checks
    .filter((check) => check.id.startsWith("workflow."))
    .map((check) => check.id);
  assert.deepEqual(workflowCheckIds, [
    "workflow.context_closure",
    "workflow.optional_context",
    "workflow.clarity",
    "workflow.required_inputs",
    "workflow.completion_criteria",
    "workflow.skills_focused",
  ]);
  assertCheckStatuses(report, {
    "diagnostics.errors": "pass",
    "ownership.coverage": "pass",
    "graph.unresolved_edges": "pass",
    "workflow.context_closure": "pass",
    "workflow.optional_context": "pass",
    "workflow.clarity": "pass",
    "workflow.required_inputs": "pass",
    "workflow.completion_criteria": "pass",
    "assets.lifecycle": "pass",
    "assets.minimum_inventory": "pass",
    "workflow.skills_focused": "pass",
    "skills.support_integrity": "pass",
    "paths.helper_commands": "pass",
  });
});

test("Agent Skills specification failures remain blocking", async () => {
  const root = await fixture();
  await mkdir(path.join(root, "skills", "invalid"), { recursive: true });
  await writeFile(
    path.join(root, "skills", "invalid", "SKILL.md"),
    "---\nname: invalid\n---\n# Invalid\n",
  );

  const report = await readiness(root);
  const check = report.checks.find(
    (candidate) => candidate.id === "specification.agent_skills",
  );
  assert.equal(report.level, "not_ready");
  assert.equal(check?.status, "fail");
  assert.equal(check?.evidence?.[0]?.path, "skills/invalid/SKILL.md");
  assert.equal(check?.evidence?.[0]?.message, "1 specification error.");
});

test("required Agent Skill name uniqueness is reported as governance validation", async () => {
  const root = await fixture();
  await writeFile(
    path.join(root, "renma.config.json"),
    `${JSON.stringify({ agent_skills: { name_uniqueness: "required" } })}\n`,
  );
  for (const group of ["alpha", "beta"]) {
    const directory = path.join(root, "skills", group, "review");
    await mkdir(directory, { recursive: true });
    await writeFile(
      path.join(directory, "SKILL.md"),
      "---\nname: review\ndescription: Review inputs. Use when inputs need review.\n---\n# Review\n",
    );
  }

  const report = await readiness(root);
  const check = report.checks.find(
    (candidate) => candidate.id === "specification.agent_skills",
  );
  assert.equal(report.level, "not_ready");
  assert.equal(check?.title, "Agent Skills validation");
  assert.equal(check?.status, "fail");
  assert.deepEqual(
    check?.evidence?.map((evidence) => [evidence.path, evidence.message]),
    [
      ["skills/alpha/review/SKILL.md", "1 governance policy error."],
      ["skills/beta/review/SKILL.md", "1 governance policy error."],
    ],
  );
});

test("high security findings remain blocking", () => {
  const report = buildReadinessReport(securityGraphReport(), [
    readinessFinding("SEC-UNAPPROVED-NETWORK-DESTINATION", "high", "violation"),
  ]);
  assert.equal(report.level, "not_ready");
  assert.equal(
    report.checks.find((check) => check.id === "security.blocking")?.status,
    "fail",
  );
});

test("Skill support integrity finding evidence fails without a legacy layout score penalty", () => {
  const report = buildReadinessReport(securityGraphReport(), [
    readinessFinding("SUPPORT-MISSING-PATH", "high"),
    readinessFinding("SUPPORT-SYMLINK-PATH", "high"),
  ]);
  const check = report.checks.find(
    (candidate) => candidate.id === "skills.support_integrity",
  );

  assert.equal(report.level, "not_ready");
  assert.equal(report.score, 100);
  assert.equal(check?.title, "Skill support integrity");
  assert.equal(check?.status, "fail");
  assert.deepEqual(
    check?.evidence?.map((item) => item.id),
    ["SUPPORT-MISSING-PATH", "SUPPORT-SYMLINK-PATH"],
  );
});

test("readiness report scores unresolved and unowned assets deterministically", async () => {
  const root = await fixture();
  await writeSkill(root, "demo", {
    status: "archived",
    requiresContext: ["missing.context"],
  });

  const report = await readiness(root);

  assert.equal(report.score, 50);
  assert.equal(report.level, "not_ready");
  assert.equal(report.summary.totalAssets, 1);
  assert.equal(report.summary.ownedAssets, 0);
  assert.equal(report.summary.unownedAssets, 1);
  assert.equal(report.summary.unresolvedEdges, 1);
  assert.equal(report.summary.diagnosticCounts.error, 0);
  assert.deepEqual(report.summary.workflow, {
    skillEntrypoints: 1,
    checks: 6,
    pass: 5,
    warn: 0,
    fail: 1,
    readinessPercent: 83,
  });
  assertCheckStatuses(report, {
    "diagnostics.errors": "pass",
    "ownership.coverage": "warn",
    "graph.unresolved_edges": "fail",
    "workflow.context_closure": "fail",
    "workflow.optional_context": "pass",
    "workflow.clarity": "pass",
    "workflow.required_inputs": "pass",
    "workflow.completion_criteria": "pass",
    "assets.lifecycle": "pass",
    "assets.minimum_inventory": "pass",
    "workflow.skills_focused": "pass",
    "skills.support_integrity": "pass",
    "paths.helper_commands": "pass",
  });
});

test("readiness fails workflow context closure for missing required context", async () => {
  const root = await fixture();
  await writeSkill(root, "demo", {
    owner: "platform",
    status: "stable",
    requiresContext: ["missing.context"],
  });

  const report = await readiness(root);
  const check = report.checks.find(
    (candidate) => candidate.id === "workflow.context_closure",
  );

  assert.equal(report.level, "not_ready");
  assert.equal(check?.status, "fail");
  assert.match(check?.evidence?.[0]?.message ?? "", /missing\.context/);
});

test("readiness fails workflow context closure for deprecated required context", async () => {
  const root = await fixture();
  await writeSkill(root, "demo", {
    owner: "platform",
    status: "stable",
    requiresContext: ["testing.boundary"],
  });
  await writeContext(root, "testing", "boundary", {
    owner: "docs",
    status: "deprecated",
  });

  const report = await readiness(root);
  const check = report.checks.find(
    (candidate) => candidate.id === "workflow.context_closure",
  );

  assert.equal(report.level, "not_ready");
  assert.equal(check?.status, "fail");
  assert.match(check?.evidence?.[0]?.message ?? "", /deprecated/);
});

test("readiness fails workflow context closure for archived required context", async () => {
  const root = await fixture();
  await writeSkill(root, "demo", {
    owner: "platform",
    status: "stable",
    requiresContext: ["testing.legacy"],
  });
  await writeContext(root, "testing", "legacy", {
    owner: "docs",
    status: "archived",
  });

  const report = await readiness(root);
  const check = report.checks.find(
    (candidate) => candidate.id === "workflow.context_closure",
  );

  assert.equal(report.level, "not_ready");
  assert.equal(check?.status, "fail");
  assert.match(check?.evidence?.[0]?.message ?? "", /archived/);
});

test("readiness passes workflow context closure for skill without requires edges", async () => {
  const root = await fixture();
  await writeSkill(root, "demo", {
    owner: "platform",
    status: "stable",
  });

  const report = await readiness(root);
  const check = report.checks.find(
    (candidate) => candidate.id === "workflow.context_closure",
  );

  assert.equal(check?.status, "pass");
});

test("readiness warns on freshness findings without failing readiness", async () => {
  const root = await fixture();
  await mkdir(path.join(root, "contexts", "testing"), { recursive: true });
  await writeFile(
    path.join(root, "contexts", "testing", "workflow.md"),
    `---
id: testing.workflow
owner: docs
expires_at: 2000-01-01
---

# Workflow Context
`,
  );

  const report = await readiness(root);
  const check = report.checks.find(
    (candidate) => candidate.id === "assets.freshness",
  );

  assert.equal(check?.status, "warn");
  assert.match(check?.summary ?? "", /freshness finding/);
  assert.equal(
    report.findings?.some((finding) => finding.id === "MAINT-ASSET-EXPIRED"),
    true,
  );
  assert.notEqual(report.level, "not_ready");
});

test("readiness passes workflow optional context when none is declared", async () => {
  const root = await fixture();
  await writeSkill(root, "demo", {
    owner: "platform",
    status: "stable",
  });

  const report = await readiness(root);
  const check = report.checks.find(
    (candidate) => candidate.id === "workflow.optional_context",
  );

  assert.equal(report.score, 100);
  assert.equal(report.level, "ready");
  assert.deepEqual(report.summary.workflow, {
    skillEntrypoints: 1,
    checks: 6,
    pass: 6,
    warn: 0,
    fail: 0,
    readinessPercent: 100,
  });
  assert.equal(check?.status, "pass");
  assert.equal(
    check?.summary,
    "No optional workflow context references were declared.",
  );
});

test("readiness passes workflow optional context for usable optional assets", async () => {
  const root = await fixture();
  await writeSkill(root, "demo", {
    owner: "platform",
    status: "stable",
    optionalContext: ["testing.boundary"],
  });
  await writeContext(root, "testing", "boundary", {
    owner: "docs",
    status: "stable",
  });

  const report = await readiness(root);
  const check = report.checks.find(
    (candidate) => candidate.id === "workflow.optional_context",
  );

  assert.equal(report.score, 100);
  assert.equal(report.level, "ready");
  assert.equal(check?.status, "pass");
  assert.equal(
    check?.summary,
    "All declared optional workflow context references are usable.",
  );
});

test("readiness warns for missing workflow optional context", async () => {
  const root = await fixture();
  await writeSkill(root, "demo", {
    owner: "platform",
    status: "stable",
    optionalContext: ["missing.context"],
  });

  const report = await readiness(root);
  const optionalCheck = report.checks.find(
    (candidate) => candidate.id === "workflow.optional_context",
  );
  const graphCheck = report.checks.find(
    (candidate) => candidate.id === "graph.unresolved_edges",
  );

  assert.equal(report.score, 95);
  assert.equal(report.level, "ready");
  assert.equal(optionalCheck?.status, "warn");
  assert.equal(optionalCheck?.severity, "warning");
  assert.equal(
    optionalCheck?.summary,
    "1 optional workflow context reference(s) need attention.",
  );
  assert.equal(optionalCheck?.evidence?.[0]?.id, "demo");
  assert.equal(optionalCheck?.evidence?.[0]?.path, "skills/demo/SKILL.md");
  assert.match(optionalCheck?.evidence?.[0]?.message ?? "", /missing\.context/);
  assert.equal(graphCheck?.status, "pass");
});

test("readiness warns for deprecated workflow optional context", async () => {
  const root = await fixture();
  await writeSkill(root, "demo", {
    owner: "platform",
    status: "stable",
    optionalContext: ["testing.boundary"],
  });
  await writeContext(root, "testing", "boundary", {
    owner: "docs",
    status: "deprecated",
  });

  const report = await readiness(root);
  const check = report.checks.find(
    (candidate) => candidate.id === "workflow.optional_context",
  );

  // Optional-context and lifecycle warnings each apply a 5-point penalty.
  assert.equal(report.score, 95);
  assert.equal(report.level, "ready");
  assert.equal(check?.status, "warn");
  assert.equal(check?.severity, "warning");
  assert.match(check?.evidence?.[0]?.message ?? "", /deprecated/);
  assert.match(
    check?.evidence?.[0]?.message ?? "",
    /contexts\/testing\/boundary\.md/,
  );
});

test("readiness warns for archived workflow optional context", async () => {
  const root = await fixture();
  await writeSkill(root, "demo", {
    owner: "platform",
    status: "stable",
    optionalContext: ["testing.legacy"],
  });
  await writeContext(root, "testing", "legacy", {
    owner: "docs",
    status: "archived",
  });

  const report = await readiness(root);
  const check = report.checks.find(
    (candidate) => candidate.id === "workflow.optional_context",
  );

  // Optional-context and lifecycle warnings each apply a 5-point penalty.
  assert.equal(report.score, 95);
  assert.equal(report.level, "ready");
  assert.equal(check?.status, "warn");
  assert.equal(check?.severity, "warning");
  assert.match(check?.evidence?.[0]?.message ?? "", /archived/);
  assert.match(
    check?.evidence?.[0]?.message ?? "",
    /contexts\/testing\/legacy\.md/,
  );
});

test("readiness warns for unclear skill workflow entrypoint", async () => {
  const root = await fixture();
  await writeSkill(root, "demo", {
    owner: "platform",
    status: "stable",
    description: "Too short.",
    body: "# demo\nUse for readiness report tests.\n\n## Completion criteria\nThe workflow is complete when readiness output is deterministic.\n",
  });

  const report = await readiness(root);
  const check = report.checks.find(
    (candidate) => candidate.id === "workflow.clarity",
  );

  assert.equal(report.score, 85);
  assert.equal(report.level, "needs_attention");
  assert.equal(check?.status, "warn");
  assert.equal(check?.severity, "warning");
  assert.equal(check?.evidence?.[0]?.path, "skills/demo/SKILL.md");
  assert.match(check?.summary ?? "", /workflow clarity finding/);
});

test("readiness warns and applies penalty for missing workflow required inputs", async () => {
  const root = await fixture();
  await writeSkill(root, "demo", {
    owner: "platform",
    status: "stable",
    body: workflowReadySkillBodyWithoutRequiredInputs("demo"),
  });

  const report = await readiness(root);
  const check = report.checks.find(
    (candidate) => candidate.id === "workflow.required_inputs",
  );

  assert.equal(report.score, 95);
  assert.equal(report.level, "ready");
  assert.equal(check?.status, "warn");
  assert.equal(check?.severity, "warning");
  assert.equal(check?.evidence?.[0]?.id, "QUAL-MISSING-REQUIRED-INPUTS");
  assert.equal(check?.evidence?.[0]?.path, "skills/demo/SKILL.md");
});

test("readiness warns and applies penalty for missing workflow completion criteria", async () => {
  const root = await fixture();
  await writeSkill(root, "demo", {
    owner: "platform",
    status: "stable",
    body: workflowReadySkillBodyWithoutCompletionCriteria("demo"),
  });

  const report = await readiness(root);
  const check = report.checks.find(
    (candidate) => candidate.id === "workflow.completion_criteria",
  );

  assert.equal(report.score, 90);
  assert.deepEqual(report.summary.workflow, {
    skillEntrypoints: 1,
    checks: 6,
    pass: 5,
    warn: 1,
    fail: 0,
    readinessPercent: 83,
  });
  assert.equal(report.level, "ready");
  assert.equal(check?.status, "warn");
  assert.equal(check?.severity, "warning");
  assert.equal(check?.evidence?.[0]?.id, "QUAL-MISSING-COMPLETION-CRITERIA");
  assert.equal(check?.evidence?.[0]?.path, "skills/demo/SKILL.md");
});

test("readiness applies stable score contract for workflow warnings", async () => {
  const root = await fixture();
  await writeSkill(root, "demo", {
    owner: "platform",
    status: "stable",
    optionalContext: ["missing.context"],
    body: workflowReadySkillBodyWithoutCompletionCriteria("demo"),
  });

  const report = await readiness(root);

  assert.deepEqual(report.summary.workflow, {
    skillEntrypoints: 1,
    checks: 6,
    pass: 4,
    warn: 2,
    fail: 0,
    readinessPercent: 67,
  });
  assertCheckStatuses(report, {
    "graph.unresolved_edges": "pass",
    "workflow.optional_context": "warn",
    "workflow.completion_criteria": "warn",
  });
  assert.equal(report.score, 85);
  assert.equal(report.level, "needs_attention");
});

test("readiness JSON includes security posture summary", () => {
  const parsed = JSON.parse(
    formatReadinessJson(securityPostureReadinessReport()),
  ) as ReadinessReport;

  assert.deepEqual(parsed.summary.securityPosture.riskClasses, {
    violation: 1,
    suspicious: 1,
    advisory: 1,
    unclassified: 0,
  });
  assert.equal(parsed.summary.securityPosture.totalSecurityFindings, 3);
  assert.equal(parsed.summary.securityPosture.highOrCritical, 1);
  assert.deepEqual(
    parsed.summary.securityPosture.topFindingIds.map((finding) => finding.id),
    [
      "SEC-UNAPPROVED-NETWORK-DESTINATION",
      "SEC-EXTERNAL-UPLOAD-INSTRUCTION",
      "SEC-MISSING-POLICY-METADATA",
    ],
  );
});

test("readiness keeps multiline diagnostics in a single Markdown item", () => {
  const report = securityPostureReadinessReport();
  report.diagnostics = [
    { severity: "warning", path: "demo.md", message: "First\r\n## Second" },
  ];
  assert.match(
    formatReadinessMarkdown(report),
    /^- warning: demo\.md: First ## Second$/m,
  );
});

test("readiness markdown includes security posture counts", () => {
  const markdown = formatReadinessMarkdown(securityPostureReadinessReport());

  assert.match(markdown, /^## Security Posture$/m);
  assert.match(markdown, /\| Security findings \| 3 \|/);
  assert.match(markdown, /\| Violations \| 1 \|/);
  assert.match(markdown, /\| Suspicious \| 1 \|/);
  assert.match(markdown, /\| Advisory \| 1 \|/);
  assert.match(markdown, /\| High\/critical security findings \| 1 \|/);
  assert.match(
    markdown,
    /- SEC-UNAPPROVED-NETWORK-DESTINATION: 1 \[violation, high\]/,
  );
});

test("readiness JSON includes security policy inventory summary", async () => {
  const root = await fixture();
  await writePolicySkill(root);
  await writeContext(root, "testing", "boundary", {
    owner: "docs",
    status: "stable",
  });

  const report = await readiness(root);
  const inventory = report.summary.securityPolicyInventory;

  assert.equal(inventory.totalPolicyAssets, 2);
  assert.equal(inventory.assetsWithLocalPolicyMetadata, 1);
  assert.equal(inventory.assetsWithoutEffectivePolicy, 1);
  assert.deepEqual(inventory.networkAllowed, {
    true: 1,
    false: 0,
    unspecified: 1,
  });
  assert.equal(inventory.approvedNetworkDestinationCount, 1);
  assert.equal(inventory.forbiddenInputCount, 1);
  assert.deepEqual(inventory.topApprovedNetworkDestinations, [
    { destination: "api.example.com", count: 1 },
  ]);
  assert.deepEqual(inventory.topForbiddenInputs, [
    { input: "credentials", count: 1 },
  ]);

  const parsed = JSON.parse(formatReadinessJson(report)) as ReadinessReport;
  assert.equal(
    parsed.summary.securityPolicyInventory.assetsWithoutEffectivePolicy,
    1,
  );
});

test("readiness markdown includes security policy inventory", async () => {
  const root = await fixture();
  await writePolicySkill(root);
  await writeContext(root, "testing", "boundary", {
    owner: "docs",
    status: "stable",
  });

  const markdown = formatReadinessMarkdown(await readiness(root));

  assert.match(markdown, /^## Security Policy Inventory$/m);
  assert.match(markdown, /\| Policy assets \| 2 \|/);
  assert.match(markdown, /\| Assets with local policy metadata \| 1 \|/);
  assert.match(markdown, /\| Assets without effective policy \| 1 \|/);
  assert.match(markdown, /\| Network allowed \| 1 \|/);
  assert.match(markdown, /\| Forbidden inputs \| 1 \|/);
  assert.match(markdown, /^### Top approved network destinations$/m);
  assert.match(markdown, /- api\.example\.com: 1/);
  assert.match(markdown, /^### Top forbidden inputs$/m);
  assert.match(markdown, /- credentials: 1/);
});

test("readiness reports combined external upload governance states", async () => {
  const root = await fixture();
  await writeUploadPolicySkill(root, "upload-denied", false, true);
  await writeUploadPolicySkill(root, "upload-approved", true, true);
  await writeUploadPolicySkill(root, "upload-direct", true, false);

  const report = await readiness(root);
  const markdown = formatReadinessMarkdown(report);
  const parsed = JSON.parse(formatReadinessJson(report)) as ReadinessReport;

  assert.match(markdown, /\| Upload denied \| 1 \|/);
  assert.match(markdown, /\| Upload allowed; approval required \| 1 \|/);
  assert.match(markdown, /\| Upload allowed; approval not required \| 1 \|/);
  assert.deepEqual(
    parsed.summary.securityPolicyInventory.externalUploadGovernance,
    {
      denied: 1,
      allowedApprovalRequired: 1,
      allowedNoApprovalRequired: 1,
      allowedApprovalUnspecified: 0,
      unspecified: 0,
    },
  );
  assert.deepEqual(
    parsed.summary.securityPolicyInventory.externalUploadAllowed,
    { true: 2, false: 1, unspecified: 0 },
  );
  assert.deepEqual(
    parsed.summary.securityPolicyInventory.humanApprovalRequired,
    { true: 2, false: 1, unspecified: 0 },
  );
});

test("readiness markdown prints a compact reviewable report", async () => {
  const root = await fixture();
  await writeSkill(root, "demo", { owner: "platform" });

  const markdown = formatReadinessMarkdown(await readiness(root));

  assert.match(markdown, /^# Agent Readiness/m);
  assert.match(markdown, /^- Status: Ready$/m);
  assert.match(markdown, /^- Level: ready$/m);
  assert.match(markdown, /^- Score: 100$/m);
  assert.match(markdown, /^- Failing checks: 0$/m);
  assert.match(markdown, /^- Warning checks: 0$/m);
  assert.match(markdown, /^- Findings: 0$/m);
  assert.match(markdown, /\| Total assets \| 1 \|/);
  assert.match(markdown, /^## Workflow Readiness$/m);
  assert.match(markdown, /\| Skill entrypoints \| 1 \|/);
  assert.match(markdown, /\| Workflow readiness \| 100% \|/);
  assert.ok(
    markdown.includes(
      "- Workflow readiness: 100% (6/6 workflow checks passing)",
    ),
  );
  assert.ok(markdown.includes("- Graph resolution: 100% (0/0 edges resolved)"));
  assert.ok(markdown.includes("- Ownership coverage: 100% (1/1 assets owned)"));
  assert.match(markdown, /\| ownership\.coverage \| pass \| info \|/);
  assert.match(markdown, /\| workflow\.optional_context \| pass \| info \|/);
  assert.match(markdown, /\| workflow\.clarity \| pass \| info \|/);
  assert.match(markdown, /\| workflow\.required_inputs \| pass \| info \|/);
  assert.match(markdown, /\| workflow\.completion_criteria \| pass \| info \|/);
});

test("readiness markdown presents a completely clean ready report as Ready", () => {
  const report = buildReadinessReport(securityGraphReport());
  const markdown = formatReadinessMarkdown(report);

  assert.equal(report.score, 100);
  assert.equal(report.level, "ready");
  assert.equal(report.findings, undefined);
  assert.equal(report.diagnostics, undefined);
  assert.equal(
    report.checks.some((check) => check.status === "warn"),
    false,
  );
  assert.match(markdown, /^- Status: Ready$/m);
  assert.match(markdown, /^- Level: ready$/m);
  assert.match(markdown, /^- Score: 100$/m);
  assert.match(markdown, /^- Failing checks: 0$/m);
  assert.match(markdown, /^- Warning checks: 0$/m);
  assert.match(markdown, /^- Findings: 0$/m);
  assert.doesNotMatch(markdown, /Ready with advisories/);
});

test("readiness markdown presents ready score 100 findings as non-blocking advisories", () => {
  const report = buildReadinessReport(securityGraphReport(), [
    readinessFinding("QUAL-SKILL-TOKEN-BUDGET", "medium"),
  ]);
  const markdown = formatReadinessMarkdown(report);
  const json = JSON.parse(formatReadinessJson(report)) as Record<
    string,
    unknown
  >;

  assert.equal(report.score, 100);
  assert.equal(json.schemaVersion, "renma.readiness.v2");
  assert.equal(report.level, "ready");
  assert.equal(
    report.checks.some((check) => check.status === "fail"),
    false,
  );
  assert.match(markdown, /^- Status: Ready with advisories$/m);
  assert.match(markdown, /^- Level: ready$/m);
  assert.match(markdown, /^- Score: 100$/m);
  assert.match(markdown, /^- Failing checks: 0$/m);
  assert.match(markdown, /^- Warning checks: 0$/m);
  assert.match(markdown, /^- Findings: 1 \(non-blocking for Readiness\)$/m);
  assert.match(markdown, /^## Non-blocking Findings$/m);
  assert.match(
    markdown,
    /These findings remain actionable, but they do not currently make this repository Not Ready\./,
  );
  assert.doesNotMatch(markdown, /^- Status: (?:Needs attention|Not ready)$/m);
  assert.doesNotMatch(markdown, /^## Findings$/m);
  assert.equal("displayStatus" in json, false);
  assert.equal("advisoryCount" in json, false);
  assert.equal("readyWithAdvisories" in json, false);
});

test("readiness markdown derives ready advisories from warning checks", () => {
  const report = buildReadinessReport(securityGraphReport(), [
    readinessFinding("MAINT-ASSET-EXPIRED", "medium"),
  ]);
  const markdown = formatReadinessMarkdown(report);

  assert.equal(report.score, 100);
  assert.equal(report.level, "ready");
  assert.equal(
    report.checks.find((check) => check.id === "assets.freshness")?.status,
    "warn",
  );
  assert.match(markdown, /^- Status: Ready with advisories$/m);
  assert.match(markdown, /^- Warning checks: 1$/m);
});

test("readiness markdown derives ready advisories from warning diagnostics only", () => {
  const warningReport = buildReadinessReport(
    securityGraphReport(),
    [],
    [{ severity: "warning", message: "Review this repository warning." }],
  );
  const infoReport = buildReadinessReport(
    securityGraphReport(),
    [],
    [{ severity: "info", message: "Informational repository evidence." }],
  );

  assert.equal(warningReport.score, 100);
  assert.equal(warningReport.level, "ready");
  assert.match(
    formatReadinessMarkdown(warningReport),
    /^- Status: Ready with advisories$/m,
  );
  assert.match(formatReadinessMarkdown(infoReport), /^- Status: Ready$/m);
});

test("readiness markdown keeps needs_attention distinct from ready advisories", async () => {
  const root = await fixture();
  await writeSkill(root, "demo", {});

  const report = await readiness(root);
  const markdown = formatReadinessMarkdown(report);

  assert.equal(report.level, "needs_attention");
  assert.match(markdown, /^- Status: Needs attention$/m);
  assert.match(markdown, /^- Level: needs_attention$/m);
  assert.doesNotMatch(markdown, /^- Status: Ready with advisories$/m);
});

test("readiness markdown exposes failing checks for not_ready reports", () => {
  const report = buildReadinessReport(securityGraphReport(), [
    readinessFinding("SEC-UNAPPROVED-NETWORK-DESTINATION", "high", "violation"),
  ]);
  const markdown = formatReadinessMarkdown(report);

  assert.equal(report.score, 100);
  assert.equal(report.level, "not_ready");
  assert.match(markdown, /^- Status: Not ready$/m);
  assert.match(markdown, /^- Level: not_ready$/m);
  assert.match(markdown, /^- Failing checks: [1-9]\d*$/m);
  assert.match(markdown, /^## Findings$/m);
  assert.doesNotMatch(markdown, /^## Non-blocking Findings$/m);
});

test("readiness includes Context Lens diagnostics and fails blocking issues", async () => {
  const root = await fixture();
  await writeContext(root, "testing", "boundary", {
    owner: "docs",
    status: "stable",
  });
  await writeLens(root, "testing", "spec-review", {
    owner: "qa-platform",
    appliesTo: ["testing.boundary"],
  });

  const report = await readiness(root);
  const check = report.checks.find(
    (candidate) => candidate.id === "context_lens.governance",
  );

  assert.equal(report.level, "not_ready");
  assert.equal(report.summary.contextLens.totalLensCount, 1);
  assert.equal(report.summary.contextLens.invalidLensCount, 1);
  assert.equal(report.summary.contextLens.diagnosticCounts.error, 1);
  assert.equal(
    report.diagnostics?.[0]?.code,
    CONTEXT_LENS_DIAGNOSTIC_CODES.MISSING_REQUIRED_FIELD,
  );
  assert.equal(check?.status, "fail");
  assert.equal(check?.evidence?.[0]?.id, "CONTEXT-LENS-MISSING-REQUIRED-FIELD");

  const result = await withCapturedConsole(() =>
    main(["readiness", root, "--json"]),
  );
  const parsed = JSON.parse(result.stdout);

  assert.equal(result.code, 1);
  assert.equal(parsed.summary.contextLens.invalidLensCount, 1);
  assert.equal(
    parsed.diagnostics[0].code,
    CONTEXT_LENS_DIAGNOSTIC_CODES.MISSING_REQUIRED_FIELD,
  );
});

test("readiness CLI supports --json", async () => {
  const root = await fixture();
  await writeSkill(root, "demo", { owner: "platform" });

  const result = await withCapturedConsole(() =>
    main(["readiness", root, "--json"]),
  );
  const parsed = JSON.parse(result.stdout);

  assert.equal(result.code, 0);
  assert.equal(result.stderr, "");
  assert.equal(parsed.level, "ready");
  assert.deepEqual(parsed.summary.workflow, {
    skillEntrypoints: 1,
    checks: 6,
    pass: 6,
    warn: 0,
    fail: 0,
    readinessPercent: 100,
  });
  assert.equal(parsed.summary.totalAssets, 1);
  assert.equal(
    parsed.checks.find(
      (check: { id: string; status: string }) =>
        check.id === "workflow.optional_context",
    )?.status,
    "pass",
  );
  assert.equal(
    parsed.checks.find(
      (check: { id: string; status: string }) =>
        check.id === "workflow.clarity",
    )?.status,
    "pass",
  );
  assert.equal(
    parsed.checks.find(
      (check: { id: string; status: string }) =>
        check.id === "workflow.required_inputs",
    )?.status,
    "pass",
  );
  assert.equal(
    parsed.checks.find(
      (check: { id: string; status: string }) =>
        check.id === "workflow.completion_criteria",
    )?.status,
    "pass",
  );
});

test("readiness CLI exits 0 for ready with advisories", async () => {
  const root = await fixture();
  await mkdir(path.join(root, "contexts", "testing"), { recursive: true });
  await writeFile(
    path.join(root, "contexts", "testing", "workflow.md"),
    [
      "---",
      "id: testing.workflow",
      "owner: docs",
      "expires_at: 2000-01-01",
      "---",
      "",
      "# Workflow Context",
      "",
    ].join("\n"),
  );

  const result = await withCapturedConsole(() =>
    main(["readiness", root, "--format", "markdown"]),
  );

  assert.equal(result.code, 0);
  assert.equal(result.stderr, "");
  assert.match(result.stdout, /^- Status: Ready with advisories$/m);
  assert.match(result.stdout, /^- Level: ready$/m);
});

test("readiness CLI exits 1 for needs_attention", async () => {
  const root = await fixture();
  await writeSkill(root, "demo", {});

  const result = await withCapturedConsole(() =>
    main(["readiness", root, "--json"]),
  );
  const parsed = JSON.parse(result.stdout);

  assert.equal(result.code, 1);
  assert.equal(result.stderr, "");
  assert.equal(parsed.level, "needs_attention");
  assert.equal(parsed.summary.unownedAssets, 1);
});

test("readiness CLI exits 1 for not_ready unresolved graph edges", async () => {
  const root = await fixture();
  await writeSkill(root, "demo", {
    owner: "platform",
    requiresContext: ["missing.context"],
  });

  const result = await withCapturedConsole(() =>
    main(["readiness", root, "--json"]),
  );
  const parsed = JSON.parse(result.stdout);

  assert.equal(result.code, 1);
  assert.equal(result.stderr, "");
  assert.equal(parsed.level, "not_ready");
  assert.equal(parsed.summary.unresolvedEdges, 1);
});

test("readiness CLI exits 1 for zero assets", async () => {
  const root = await fixture();

  const result = await withCapturedConsole(() =>
    main(["readiness", root, "--json"]),
  );
  const parsed = JSON.parse(result.stdout);

  assert.equal(result.code, 1);
  assert.equal(result.stderr, "");
  assert.equal(parsed.level, "not_ready");
  assert.equal(parsed.summary.totalAssets, 0);
});

test("readiness CLI exits 2 for unsupported format", async () => {
  const root = await fixture();

  const result = await withCapturedConsole(() =>
    main(["readiness", root, "--format", "text"]),
  );

  assert.equal(result.code, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /--format must be either json or markdown/);
});

async function fixture(): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), "renma-"));
}

async function writeSkill(
  root: string,
  id: string,
  metadata: {
    owner?: string;
    description?: string;
    status?: string;
    tags?: string[];
    requiresContext?: string[];
    optionalContext?: string[];
    body?: string;
  },
): Promise<void> {
  await mkdir(path.join(root, "skills", id), { recursive: true });
  await writeFile(
    path.join(root, "skills", id, "SKILL.md"),
    markdown({
      skillName: id,
      id,
      ...metadata,
      title: `# ${id}`,
      body: metadata.body ?? workflowReadySkillBody(id),
    }),
  );
}

async function writeContext(
  root: string,
  group: string,
  id: string,
  metadata: { owner?: string; status?: string; tags?: string[] },
): Promise<void> {
  await mkdir(path.join(root, "contexts", group), { recursive: true });
  await writeFile(
    path.join(root, "contexts", group, `${id}.md`),
    markdown({
      id: `${group}.${id}`,
      ...metadata,
      title: `# ${id}`,
    }),
  );
}

async function writeLens(
  root: string,
  group: string,
  id: string,
  metadata: {
    owner?: string;
    purpose?: string;
    appliesTo?: string[];
    status?: string;
  },
): Promise<void> {
  await mkdir(path.join(root, "lenses", group), { recursive: true });
  await writeFile(
    path.join(root, "lenses", group, `${id}.md`),
    [
      "---",
      `id: lens.${group}.${id}`,
      ...(metadata.owner ? [`owner: ${metadata.owner}`] : []),
      ...(metadata.status ? [`status: ${metadata.status}`] : []),
      ...(metadata.purpose ? [`purpose: ${metadata.purpose}`] : []),
      ...(metadata.appliesTo
        ? [
            "applies_to:",
            ...metadata.appliesTo.map((target) => `  - ${target}`),
          ]
        : []),
      "---",
      `# ${id}`,
      "",
      "Review declared context for deterministic governance coverage.",
      "",
    ].join("\n"),
  );
}

async function writePolicySkill(root: string): Promise<void> {
  await mkdir(path.join(root, "skills", "policy"), { recursive: true });
  await writeFile(
    path.join(root, "skills", "policy", "SKILL.md"),
    [
      "---",
      "name: policy",
      "description: Clear workflow routing for readiness report tests with deterministic security policy metadata and verification expectations.",
      "metadata:",
      "  renma.id: policy",
      "  renma.owner: platform",
      "  renma.status: stable",
      '  renma.network-allowed: "true"',
      `  renma.approved-network-destinations: '["api.example.com"]'`,
      `  renma.forbidden-inputs: '["credentials"]'`,
      "---",
      workflowReadySkillBody("policy"),
    ].join("\n"),
  );
}

async function writeUploadPolicySkill(
  root: string,
  id: string,
  externalUploadAllowed: boolean,
  humanApprovalRequired: boolean,
): Promise<void> {
  await mkdir(path.join(root, "skills", id), { recursive: true });
  await writeFile(
    path.join(root, "skills", id, "SKILL.md"),
    [
      "---",
      `name: ${id}`,
      "description: Review a deterministic upload-governance fixture. Use when reporting combined static policy evidence.",
      "metadata:",
      `  renma.id: ${id}`,
      "  renma.owner: platform",
      "  renma.status: stable",
      `  renma.external-upload-allowed: "${externalUploadAllowed}"`,
      `  renma.requires-human-approval: "${humanApprovalRequired}"`,
      "---",
      workflowReadySkillBody(id),
    ].join("\n"),
  );
}

function markdown(metadata: {
  skillName?: string;
  id: string;
  owner?: string;
  description?: string;
  status?: string;
  tags?: string[];
  requiresContext?: string[];
  optionalContext?: string[];
  title: string;
  body?: string;
}): string {
  if (metadata.skillName) {
    return [
      "---",
      `name: ${metadata.skillName}`,
      `description: ${
        metadata.description ??
        "Clear workflow routing for readiness report tests with deterministic usage guidance, non-goals, preflight checks, examples, and verification expectations for agent consumers."
      }`,
      "metadata:",
      `  renma.id: ${metadata.id}`,
      ...(metadata.owner ? [`  renma.owner: ${metadata.owner}`] : []),
      ...(metadata.status ? [`  renma.status: ${metadata.status}`] : []),
      ...(metadata.tags
        ? [`  renma.tags: '${JSON.stringify(metadata.tags)}'`]
        : []),
      ...(metadata.requiresContext
        ? [
            `  renma.requires-context: '${JSON.stringify(metadata.requiresContext)}'`,
          ]
        : []),
      ...(metadata.optionalContext
        ? [
            `  renma.optional-context: '${JSON.stringify(metadata.optionalContext)}'`,
          ]
        : []),
      "---",
      metadata.body ??
        [metadata.title, "Use for readiness report tests."].join("\n"),
      "",
    ].join("\n");
  }
  return [
    "---",
    `id: ${metadata.id}`,
    `description: ${
      metadata.description ??
      "Clear workflow routing for readiness report tests with deterministic usage guidance, non-goals, preflight checks, examples, and verification expectations for agent consumers."
    }`,
    ...(metadata.owner ? [`owner: ${metadata.owner}`] : []),
    ...(metadata.status ? [`status: ${metadata.status}`] : []),
    ...(metadata.tags ? [`tags: ${metadata.tags.join(", ")}`] : []),
    ...(metadata.requiresContext
      ? [`requires_context: ${metadata.requiresContext.join(", ")}`]
      : []),
    ...(metadata.optionalContext
      ? [`optional_context: ${metadata.optionalContext.join(", ")}`]
      : []),
    "---",
    metadata.body ??
      [metadata.title, "Use for readiness report tests."].join("\n"),
    "",
  ].join("\n");
}

function workflowReadySkillBody(id: string): string {
  return [
    `# ${id}`,
    "",
    "## When to use",
    "Use this workflow for deterministic readiness report tests.",
    "",
    "## Required inputs",
    "Required inputs: repository root, target report format, and permission to read local fixture files.",
    "",
    "## DO NOT USE FOR",
    "Do not use this workflow for runtime task context selection or prompt assembly.",
    "",
    "## Preflight",
    "Before you begin, confirm the repository fixture exists and inputs are static.",
    "",
    "## Example",
    "Input: readiness report fixture. Output: deterministic check evidence.",
    "",
    "## Completion criteria",
    "The workflow is complete when the readiness command reports deterministic JSON or Markdown evidence and the final response summarizes the result.",
    "",
    "## Verification",
    "Verify by running the readiness command and checking the JSON or Markdown output.",
  ].join("\n");
}

function workflowReadySkillBodyWithoutRequiredInputs(id: string): string {
  return [
    `# ${id}`,
    "",
    "## When to use",
    "Use this workflow for deterministic readiness report tests.",
    "",
    "## DO NOT USE FOR",
    "Do not use this workflow for runtime task context selection or prompt assembly.",
    "",
    "## Preflight",
    "Before you begin, confirm the repository fixture exists and static context paths are readable.",
    "",
    "## Example",
    "Input: readiness report fixture. Output: deterministic check evidence.",
    "",
    "## Completion criteria",
    "The workflow is complete when the readiness command reports deterministic JSON or Markdown evidence and the final response summarizes the result.",
    "",
    "## Verification",
    "Verify by running the readiness command and checking the JSON or Markdown output.",
  ].join("\n");
}

function workflowReadySkillBodyWithoutCompletionCriteria(id: string): string {
  return [
    `# ${id}`,
    "",
    "## When to use",
    "Use this workflow for deterministic readiness report tests.",
    "",
    "## Required inputs",
    "Required inputs: repository root, target report format, and permission to read local fixture files.",
    "",
    "## DO NOT USE FOR",
    "Do not use this workflow for runtime task context selection or prompt assembly.",
    "",
    "## Preflight",
    "Before you begin, confirm the repository fixture exists and inputs are static.",
    "",
    "## Example",
    "Input: readiness report fixture. Output: deterministic check evidence.",
    "",
    "## Verification",
    "Verify by running the readiness command and checking the JSON or Markdown output.",
  ].join("\n");
}

function assertCheckStatuses(
  report: ReadinessReport,
  expected: Record<string, ReadinessCheckStatus>,
): void {
  const statuses = new Map(
    report.checks.map((check) => [check.id, check.status]),
  );
  for (const [id, status] of Object.entries(expected)) {
    assert.equal(statuses.get(id), status, id);
  }
}

function securityPostureReadinessReport(): ReadinessReport {
  return buildReadinessReport(securityGraphReport(), [
    readinessFinding("SEC-MISSING-POLICY-METADATA", "medium", "advisory"),
    readinessFinding("SEC-UNAPPROVED-NETWORK-DESTINATION", "high", "violation"),
    readinessFinding("SEC-EXTERNAL-UPLOAD-INSTRUCTION", "medium", "suspicious"),
  ]);
}

function securityGraphReport(): GraphReport {
  return {
    root: "/repo",
    scannedFileCount: 1,
    view: "full",
    nodeCount: 1,
    edgeCount: 0,
    nodes: [
      {
        id: "security",
        kind: "skill",
        sourcePath: "skills/security/SKILL.md",
        ownership: {
          declaredOwner: "platform",
          effectiveOwner: "platform",
          source: "declared",
        },
        status: "stable",
        tags: [],
      },
    ],
    edges: [],
  };
}

function readinessFinding(
  id: string,
  severity: Finding["severity"],
  riskClass?: Finding["riskClass"],
): Finding {
  return {
    id,
    title: id,
    category: "safety",
    severity,
    confidence: "high",
    ...(riskClass ? { riskClass } : {}),
    evidence: {
      path: "skills/security/SKILL.md",
      startLine: 1,
      endLine: 1,
      snippet: id,
    },
    whyItMatters: "Security posture test fixture.",
    remediation: "Review the fixture finding.",
  };
}

test("workflow checks reject resolved targets of the wrong declared kind", async () => {
  const root = await fixture();
  await writeSkill(root, "demo", {
    owner: "qa",
    status: "stable",
    requiresContext: ["skills/other/SKILL.md"],
    optionalContext: ["skills/other/SKILL.md"],
  });
  await writeSkill(root, "other", { owner: "qa", status: "stable" });
  const report = await readiness(root);
  assertCheckStatuses(report, {
    "workflow.context_closure": "fail",
    "workflow.optional_context": "warn",
  });
  assert.equal(report.level, "not_ready");
  assert.match(
    report.checks.find((c) => c.id === "workflow.context_closure")!
      .evidence![0]!.message ?? "",
    /expects context but resolves to skill/,
  );
});

test("workflow checks distinguish required Lens and Skill declarations from Context", () => {
  const graph = securityGraphReport();
  graph.nodes.push({
    ...graph.nodes[0]!,
    id: "ctx",
    kind: "context",
    sourcePath: "contexts/a.md",
  });
  for (const [declaration, status] of [
    ["requires_lens", "fail"],
    ["requires_skill", "fail"],
    ["requires_context", "pass"],
  ] as const) {
    graph.edges = [
      {
        from: "security",
        sourcePath: "skills/security/SKILL.md",
        kind: "requires",
        to: "ctx",
        targetPath: "contexts/a.md",
        targetId: "ctx",
        resolved: true,
        declaration,
      },
    ];
    graph.edgeCount = 1;
    graph.nodeCount = 2;
    assertCheckStatuses(buildReadinessReport(graph), {
      "workflow.context_closure": status,
    });
  }
});
