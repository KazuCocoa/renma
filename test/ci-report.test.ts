import { captureProcessOutput as withCapturedConsole } from "./process-output.js";
import assert from "node:assert/strict";
import { execFile as execFileCallback } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, matchesGlob } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import fc from "fast-check";
import { fromMarkdown } from "mdast-util-from-markdown";
import type { Nodes } from "mdast";
import { main } from "../src/cli.js";
import { ConfigError } from "../src/config.js";
import {
  buildCiReportFromDiff,
  ciReport,
  ciReportStatusMeets,
  composeCiReportStatus,
  determineCiReportStatus,
  formatCiReport,
  runCiReportCommand,
  type CiReport,
  type CiReportFormatInput,
} from "../src/commands/ci-report.js";
import { RepositoryFixture } from "./repository-fixture.js";
import { buildDiagnosticSeverityPolicyDiff } from "../src/diagnostic-severity-policy-diff.js";
import { evaluateDiagnosticSeverityCiPolicy } from "../src/diagnostic-severity-ci-policy.js";
import type { DiagnosticsConfig } from "../src/types/configuration.js";
import type { DiffReport } from "../src/commands/diff.js";
import { zeroContextLensSummary } from "../src/context-lens.js";
import type { ExecutableSurfaceDependency } from "../src/executable-dependency-resolution.js";
import { buildExecutableSurfaceDiff } from "../src/executable-surface-diff.js";
import { evaluateExecutableSurfaceCiPolicy } from "../src/executable-surface-ci-policy.js";
import {
  summarizeExecutableSurfaceInventory,
  type ExecutableSurfaceInventory,
  zeroExecutableSurfaceInventory,
} from "../src/executable-surface-inventory.js";
import { scan } from "../src/scanner.js";
import { estimateTokens, markdownBody } from "../src/token-estimator.js";
import {
  summarizeSecurityPosture,
  zeroSecurityPostureSummary,
} from "../src/security-posture.js";
import { buildSecurityDiffSummary } from "../src/security-diff.js";
import { visibleMarkdownInlineValue } from "../src/renderers/markdown-inline-code.js";
import {
  QUALITY_POLICY_CI_MATCH_IDS,
  evaluateQualityPolicyCiPolicy,
} from "../src/quality-policy-ci-policy.js";
import type {
  ReviewableEffectiveSecurityPolicy,
  SecurityPolicyAssetChange,
  SecurityPolicyFieldChange,
  SecurityPolicyScalarTransition,
} from "../src/security-policy-diff.js";
import {
  zeroSecurityPolicyInventorySummary,
  type SecurityPolicyInventorySummary,
} from "../src/security-policy-inventory.js";
import {
  SKILL_DISCOVERY_CI_POLICY_MATCH_IDS,
  evaluateSkillDiscoveryCiPolicy,
} from "../src/skill-discovery-ci-policy.js";
import {
  SECURITY_POLICY_CI_MATCH_IDS,
  evaluateSecurityPolicyCiPolicy,
} from "../src/security-policy-ci-policy.js";

const execFile = promisify(execFileCallback);

test("status reasons identify the same base conditions that determine CI status", () => {
  const cases: Array<{
    name: string;
    diff: CiReport["diff"];
    status: "warn" | "fail";
    evidence: string[];
  }> = [
    {
      name: "high finding despite zero net delta",
      diff: policyDiffReport({
        addedFindings: [finding("SEC-NEW-HIGH", "high")],
      }),
      status: "fail",
      evidence: ["SEC-NEW-HIGH (high) at docs/policy.md:L1"],
    },
    {
      name: "required edge",
      diff: policyDiffReport({
        newUnresolvedEdges: [
          {
            source: "skill.a",
            target: "context.missing",
            kind: "requires",
            evidence: { path: "skills/a/SKILL.md", startLine: 7 },
          },
        ],
      }),
      status: "fail",
      evidence: ["skill.a -> context.missing", "skills/a/SKILL.md:L7"],
    },
    {
      name: "readiness check",
      diff: policyDiffReport({
        checkChanges: [
          {
            id: "ownership.coverage",
            fromStatus: "pass",
            toStatus: "fail",
            fromSeverity: "info",
            toSeverity: "error",
          },
        ],
      }),
      status: "warn",
      evidence: ["ownership.coverage: pass/info -> fail/error"],
    },
    ...(
      [
        "readinessScoreDelta",
        "ownershipCoverageDelta",
        "graphResolutionDelta",
      ] as const
    ).map((key) => ({
      name: key,
      diff: policyDiffReport({ summary: { [key]: -1 } }),
      status: "warn" as const,
      evidence: [`summary.${key}: -1`],
    })),
    {
      name: "finding count",
      diff: policyDiffReport({
        addedFindings: [finding("QUAL-NEW-LOW", "low")],
        summary: { findingsDelta: 1 },
      }),
      status: "warn",
      evidence: [
        "summary.findingsDelta: +1",
        "QUAL-NEW-LOW (low) at docs/policy.md:L1",
      ],
    },
  ];
  for (const item of cases) {
    const report = buildCiReportFromDiff({
      ...item.diff,
      discovery: neutralSkillDiscoveryDiff(),
    });
    const before = formatCiReport(report, "json");
    const markdown = formatCiReport(report, "markdown");
    const reasons = markdown.split("## Status Reasons")[1]!.split("\n## ")[0]!;
    assert.equal(report.status, item.status, item.name);
    assert.equal(determineCiReportStatus(item.diff), item.status, item.name);
    assert.ok(reasons.includes(`**${item.status.toUpperCase()}**`), item.name);
    for (const evidence of item.evidence)
      assert.ok(reasons.includes(evidence), `${item.name}: ${evidence}`);
    assert.equal(formatCiReport(report, "json"), before);
    assert.equal("statusReasons" in JSON.parse(before), false);
  }
});

test("status reasons retain active policy matches and exclude disabled-policy evidence", () => {
  const discovery = neutralSkillDiscoveryDiff();
  discovery.adoption = { from: "adopted", to: "incomplete", changed: true };
  for (const mode of ["off", "warn"] as const) {
    const report = buildCiReportFromDiff(completeDiffReport(discovery), {
      from: mode,
      to: mode,
    });
    const reasons = formatCiReport(report, "markdown")
      .split("## Status Reasons")[1]!
      .split("\n## ")[0]!;
    assert.equal(report.status, mode === "off" ? "pass" : "warn");
    assert.equal(
      reasons.includes("**WARN**: Skill Discovery"),
      mode === "warn",
    );
    assert.equal(
      reasons.includes("skill_discovery_ci.adoption_incomplete"),
      mode === "warn",
    );
  }
  const mixed = buildCiReportFromDiff(
    {
      ...policyDiffReport({ addedFindings: [finding("SEC-FAIL", "critical")] }),
      discovery,
    },
    { from: "warn", to: "warn" },
  );
  const reasons = formatCiReport(mixed, "markdown")
    .split("## Status Reasons")[1]!
    .split("\n## ")[0]!;
  assert.equal(mixed.status, "fail");
  assert.match(reasons, /\*\*FAIL\*\*: New high or critical findings/);
  assert.match(reasons, /\*\*WARN\*\*: Skill Discovery/);
});

test("CLI explains PASS, Discovery WARN, and FAIL exits independently of the threshold", async (t) => {
  const fixture = await RepositoryFixture.create({ testContext: t });
  await fixture.initializeGit();
  await fixture.writeConfig({
    skill_discovery: { adopted: true, ci_policy: "warn" },
  });
  await fixture.skill("entry", { owner: "team", publishedEntrypoint: true });
  await fixture.git(["add", "."]);
  await fixture.git(["commit", "-m", "base"]);
  await fixture.git(["tag", "base"]);
  await fixture.skill("entry", { owner: "team" });
  await fixture.git(["add", "."]);
  await fixture.git(["commit", "-m", "Discovery incomplete"]);
  await fixture.git(["tag", "warning"]);
  await fixture.skill("entry", {
    owner: "team",
    metadata: { "requires-context": '["context.missing"]' },
  });
  await fixture.git(["add", "."]);
  await fixture.git(["commit", "-m", "required edge missing"]);
  for (const [toRef, status] of [
    ["base", "pass"],
    ["warning", "warn"],
    ["HEAD", "fail"],
  ] as const) {
    let priorJson: unknown;
    for (const threshold of ["fail", "warn"] as const) {
      const command = await withCapturedConsole(() =>
        runCiReportCommand(fixture.root, {
          fromRef: "base",
          toRef,
          format: "json",
          failOnStatus: threshold,
        }),
      );
      const report = JSON.parse(command.stdout);
      const blocks =
        status === "fail" || (status === "warn" && threshold === "warn");
      assert.equal(report.status, status);
      assert.equal(command.code, blocks ? 1 : 0);
      assert.equal(
        command.stderr,
        `Renma CI exit: report status ${status.toUpperCase()} ${blocks ? "meets" : "does not meet"} --fail-on-status ${threshold}; exit ${blocks ? 1 : 0}.\n`,
      );
      if (priorJson) assert.deepEqual(report, priorJson);
      priorJson = report;
    }
  }
});

test("the CI detail limit counts assets, including every line of the last visible asset", () => {
  const report = sampleReport();
  const addedAssets = Array.from({ length: 12 }, (_, i) => ({
    id: "context.multi-" + i,
    effectiveOwner: "owner-" + i,
    declaredOwner: "owner-" + i,
  }));
  report.diff.catalog = { addedAssets, removedAssets: [], changedAssets: [] };
  const markdown = formatCiReport(report, "markdown");
  assert.match(
    markdown,
    /Effective owner: owner-9\n- 2 more not shown; see JSON for the full list\./,
  );
  assert.doesNotMatch(markdown, /context\.multi-10/);
  assert.match(markdown, /### Removed assets\n\n- None/);
  assert.deepEqual(
    JSON.parse(formatCiReport(report, "json")).diff.catalog.addedAssets,
    addedAssets,
  );
});

test("writableBy Markdown escapes opaque principals and bounds each endpoint without truncating JSON", () => {
  const report = sampleReport();
  const principals = [
    "team:`review`<ops>|*",
    "line\nbreak",
    ...Array.from({ length: 10 }, (_, i) => `team:${i}`),
  ];
  const from = {
    id: "context.demo",
    declaredOwner: "maintainer",
    effectiveOwner: "maintainer",
    writableBy: principals,
  };
  const to = { ...from, writableBy: ["next:``team``"] };
  report.diff.catalog = {
    addedAssets: [to],
    removedAssets: [from],
    changedAssets: [{ id: from.id, changedFields: ["writableBy"], from, to }],
  };
  const markdown = formatCiReport(report, "markdown");
  const codes = markdownInlineCodeValues(markdown);
  assert.ok(codes.includes(principals[0]!));
  assert.ok(codes.includes("line\\nbreak"));
  assert.ok(codes.includes("next:``team``"));
  assert.ok(!codes.includes("team:9"));
  assert.equal(
    (markdown.match(/2 more not shown; see JSON for the full list/g) ?? [])
      .length,
    2,
  );
  assert.match(markdown, /Declared owner: maintainer/);
  assert.deepEqual(
    JSON.parse(formatCiReport(report, "json")).diff.catalog.changedAssets[0]
      .from.writableBy,
    principals,
  );
});

test("formatCiReport renders compact diagnostic severity policy changes", async (t) => {
  const cases: {
    name: string;
    from: DiagnosticsConfig["severity"];
    to: DiagnosticsConfig["severity"];
    rows: string[];
    impact?: string;
    mode?: DiagnosticsConfig["ciPolicy"];
    status: "pass" | "warn" | "fail";
  }[] = [
    {
      name: "one tightening",
      from: {},
      to: { "QUAL-MISSING-EXAMPLES": "high" },
      rows: [
        "| `QUAL-MISSING-EXAMPLES` | low (producer_default) | high (repository_configuration) | ↑ tightening |",
      ],
      impact:
        "> Severity tightening is non-blocking by itself; higher-severity findings can change CI failure behavior.",
      status: "pass",
    },
    {
      name: "multiple tightenings in diagnostic ID order",
      from: {},
      to: {
        "QUAL-MISSING-EXAMPLES": "high",
        "QUAL-MISSING-DESCRIPTION": "critical",
      },
      rows: [
        "| `QUAL-MISSING-DESCRIPTION` | medium (producer_default) | critical (repository_configuration) | ↑ tightening |",
        "| `QUAL-MISSING-EXAMPLES` | low (producer_default) | high (repository_configuration) | ↑ tightening |",
      ],
      impact:
        "> Severity tightening is non-blocking by itself; higher-severity findings can change CI failure behavior.",
      status: "pass",
    },
    {
      name: "tightening and weakening omit unchanged overrides",
      from: { "QUAL-MISSING-DESCRIPTION": "high" },
      to: {
        "SUPPORT-MISSING-PATH": "low",
        "QUAL-MISSING-EXAMPLES": "high",
        "QUAL-MISSING-DESCRIPTION": "high",
      },
      rows: [
        "| `QUAL-MISSING-EXAMPLES` | low (producer_default) | high (repository_configuration) | ↑ tightening |",
        "| `SUPPORT-MISSING-PATH` | high (producer_default) | low (repository_configuration) | ↓ WEAKENING |",
      ],
      impact:
        "> Severity tightening is non-blocking by itself; higher-severity findings can change CI failure behavior. CI status effect: FAIL — effective CI review policy: fail.",
      status: "fail",
    },
    {
      name: "removing an override restores the producer default",
      from: { "SUPPORT-MISSING-PATH": "low" },
      to: {},
      rows: [
        "| `SUPPORT-MISSING-PATH` | low (repository_configuration) | high (producer_default) | ↑ tightening |",
      ],
      impact:
        "> Severity tightening is non-blocking by itself; higher-severity findings can change CI failure behavior.",
      status: "pass",
    },
    {
      name: "neutral policy change needs no impact note",
      from: {},
      to: { "SUPPORT-MISSING-PATH": "high" },
      rows: [
        "| `SUPPORT-MISSING-PATH` | high (producer_default) | high (repository_configuration) | neutral |",
      ],
      status: "pass",
    },
    {
      name: "variable producer default requires review",
      from: {},
      to: { "QUAL-SKILL-TOKEN-BUDGET": "low" },
      rows: [
        "| `QUAL-SKILL-TOKEN-BUDGET` | unknown producer default (producer_default) | low (repository_configuration) | REVIEW REQUIRED |",
      ],
      impact: "> CI status effect: FAIL — effective CI review policy: fail.",
      status: "fail",
    },
    {
      name: "long diagnostic ID keeps severity-source provenance",
      from: {},
      to: { "META-REQUIRED-SUSPENDED-DEPENDENCY": "critical" },
      rows: [
        "| `META-REQUIRED-SUSPENDED-DEPENDENCY` | high (producer_default) | critical (repository_configuration) | ↑ tightening |",
      ],
      impact:
        "> Severity tightening is non-blocking by itself; higher-severity findings can change CI failure behavior.",
      status: "pass",
    },
    {
      name: "off mode preserves passing outcome for severity weakening",
      from: {},
      to: { "SUPPORT-MISSING-PATH": "low" },
      rows: [
        "| `SUPPORT-MISSING-PATH` | high (producer_default) | low (repository_configuration) | ↓ WEAKENING |",
      ],
      impact: "> CI status effect: none — gate disabled.",
      mode: "off",
      status: "pass",
    },
    {
      name: "warn mode warns for severity weakening",
      from: {},
      to: { "SUPPORT-MISSING-PATH": "low" },
      rows: [
        "| `SUPPORT-MISSING-PATH` | high (producer_default) | low (repository_configuration) | ↓ WEAKENING |",
      ],
      impact: "> CI status effect: WARN — effective CI review policy: warn.",
      mode: "warn",
      status: "warn",
    },
    {
      name: "no severity policy change",
      from: { "QUAL-MISSING-EXAMPLES": "high" },
      to: { "QUAL-MISSING-EXAMPLES": "high" },
      rows: [],
      status: "pass",
    },
  ];

  for (const item of cases) {
    await t.test(item.name, () => {
      const mode = item.mode ?? "fail";
      const report = diagnosticSeverityPolicyReport(
        { ciPolicy: mode, severity: item.from },
        { ciPolicy: mode, severity: item.to },
      );
      const markdown = formatCiReport(report, "markdown");
      assert.equal(report.status, item.status);
      assert.equal(formatCiReport(report, "markdown"), markdown);
      if (item.rows.length === 0) {
        assert.doesNotMatch(markdown, /## Diagnostic Severity Policy/);
        return;
      }
      const evaluation = report.diagnosticSeverityPolicy!;
      assert.equal(evaluation.outcome, item.status);
      assert.deepEqual(evaluation.configured, {
        from: mode,
        to: mode,
        effective: mode,
      });
      const counts = evaluation.severityChanges;
      const section = [
        "## Diagnostic Severity Policy",
        "",
        "Configuration keys: `diagnostics.severity.<Diagnostic>`.",
        "",
        "| Diagnostic | Previous | Current | Change |",
        "| --- | --- | --- | --- |",
        ...item.rows,
        "",
        ...(item.impact ? [item.impact, ""] : []),
        `- Configured CI review policy: ${mode} -> ${mode}; Effective CI review policy: ${mode}; Policy outcome: ${item.status.toUpperCase()}`,
        `- Mode-transition direction: unchanged; Evaluator matches: ${evaluation.matchCount}`,
        `- Severity weakenings: ${counts.weakenings}; Severity strengthenings: ${counts.tightenings}; Severity neutral changes: ${counts.neutrals}; Severity review-required changes: ${counts.reviewRequired}`,
      ].join("\n");
      assert.equal(
        markdown.match(
          /## Diagnostic Severity Policy\n[\s\S]*?(?=\n\n## Review Notes)/,
        )?.[0],
        section,
      );
      assert.ok(markdown.includes(`\n\n${section}\n\n## Review Notes\n`));
    });
  }
});

test("formatCiReport keeps diagnostics mode-only changes compact without an empty table", () => {
  const report = sampleReport();
  report.diagnosticSeverityPolicy = evaluateDiagnosticSeverityCiPolicy(
    { changes: [] },
    { from: "off", to: "fail" },
  );
  const markdown = formatCiReport(report, "markdown");
  assert.match(
    markdown,
    /## Diagnostic Severity Policy\n\n- Configured CI review policy: off -> fail;/,
  );
  assert.doesNotMatch(markdown, /\| Diagnostic \|/);
  assert.doesNotMatch(markdown, /\n{3}## Review Notes/);
  assert.doesNotMatch(markdown, /> .*CI (?:status effect|failure behavior)/);
});

test("formatCiReport preserves the stricter fail policy for mode-only weakening", () => {
  const report = diagnosticSeverityPolicyReport(
    { ciPolicy: "fail", severity: {} },
    { ciPolicy: "off", severity: {} },
  );
  assert.equal(report.status, "fail");
  assert.equal(report.diagnosticSeverityPolicy?.outcome, "fail");
  assert.deepEqual(report.diagnosticSeverityPolicy?.configured, {
    from: "fail",
    to: "off",
    effective: "fail",
  });
  const markdown = formatCiReport(report, "markdown");
  const section = [
    "## Diagnostic Severity Policy",
    "",
    "> CI status effect: FAIL — effective CI review policy: fail.",
    "",
    "- Configured CI review policy: fail -> off; Effective CI review policy: fail; Policy outcome: FAIL",
    "- Mode-transition direction: weakening; Evaluator matches: 1",
    "- Severity weakenings: 0; Severity strengthenings: 0; Severity neutral changes: 0; Severity review-required changes: 0",
  ].join("\n");
  assert.ok(markdown.includes(`\n\n${section}\n\n## Review Notes\n`));
  assert.doesNotMatch(markdown, /\| Diagnostic \||Configuration keys:/);
});

test("formatCiReport truncates severity changes at ten rows with separated impact and metadata", () => {
  // Reverse configuration order to exercise the diff's deterministic ID ordering.
  const ids = [
    "QUAL-MISSING-EXAMPLES",
    "QUAL-MISSING-DESCRIPTION",
    "META-UNKNOWN-REFERENCE",
    "META-UNKNOWN-DEPENDENCY",
    "META-REQUIRED-SUSPENDED-DEPENDENCY",
    "META-REQUIRED-REVOKED-DEPENDENCY",
    "META-OPTIONAL-SUSPENDED-DEPENDENCY",
    "META-OPTIONAL-REVOKED-DEPENDENCY",
    "META-MISSING-ID",
    "META-INACTIVE-DEPENDENCY",
    "META-DUPLICATE-DECLARED-DEPENDENCY",
    "META-DUPLICATE-ASSET-ID",
  ];
  const report = diagnosticSeverityPolicyReport(
    {
      ciPolicy: "fail",
      severity: Object.fromEntries(ids.map((id) => [id, "low"])),
    },
    {
      ciPolicy: "fail",
      severity: Object.fromEntries(ids.map((id) => [id, "critical"])),
    },
  );
  const json = formatCiReport(report, "json");
  const markdown = formatCiReport(report, "markdown");
  const sortedIds = [...ids].sort();
  const rows = markdown.match(/^\| `.*$/gm) ?? [];
  assert.equal(rows.length, 10);
  assert.deepEqual(
    rows,
    sortedIds
      .slice(0, 10)
      .map(
        (id) =>
          `| \`${id}\` | low (repository_configuration) | critical (repository_configuration) | ↑ tightening |`,
      ),
  );
  assert.ok(
    markdown.includes(
      [
        rows[9],
        "",
        "> Severity tightening is non-blocking by itself; higher-severity findings can change CI failure behavior.",
        "",
        "- 2 more not shown; see JSON for the full list.",
        "- Configured CI review policy: fail -> fail; Effective CI review policy: fail; Policy outcome: PASS",
        "- Mode-transition direction: unchanged; Evaluator matches: 0",
        "- Severity weakenings: 0; Severity strengthenings: 12; Severity neutral changes: 0; Severity review-required changes: 0",
        "",
        "## Review Notes",
        "",
      ].join("\n"),
    ),
  );
  assert.equal(markdown.match(/Configuration keys:/g)?.length, 1);
  assert.equal(markdown.match(/\| Diagnostic \|/g)?.length, 1);
  assert.equal(formatCiReport(report, "json"), json);
  const jsonChanges = JSON.parse(json).diff.diagnosticSeverityPolicy.changes;
  assert.equal(jsonChanges.length, 12);
  assert.deepEqual(
    jsonChanges.map((change: { configKey: string }) => change.configKey),
    sortedIds.map((id) => `diagnostics.severity.${id}`),
  );
});

test("formatCiReport renders deterministic markdown review artifact", () => {
  const report = sampleReport();
  report.diff.findings.added.push(
    {
      id: "DOC-NO-LINE",
      severity: "medium",
      title: "Finding without line",
      evidence: {
        path: "docs/no-line.md",
      },
    },
    {
      id: "DOC-NO-PATH",
      severity: "medium",
      title: "Finding without path",
      evidence: {},
    },
    ...Array.from({ length: 9 }, (_, index) => ({
      id: `DOC-EXTRA-${index + 1}`,
      severity: "low",
      title: `Overflow finding ${index + 1}`,
      evidence: {
        path: `docs/extra-${index + 1}.md`,
        startLine: index + 1,
      },
    })),
  );

  const markdown = formatCiReport(report, "markdown");
  const visible = markdown.slice(0, markdown.indexOf("<details>"));

  assert.match(markdown, /# Renma CI Report/);
  assert.match(
    visible,
    /- Status: FAIL — blocking repository-governance regression detected/,
  );
  assert.match(markdown, /- Range: `main` -> `HEAD`/);
  assert.match(markdown, /- New unresolved required edges: 1/);
  assert.match(markdown, /^## Executable Surface Changes$/m);
  assert.match(markdown, /- Total surfaces: 0 -> 0 \(\+0\)/);
  assert.match(
    markdown,
    /- HIGH `MAINT-REPEATED-CODE-BLOCK` `docs\/guide.md:L12` — Repeated code block/,
  );
  assert.match(
    markdown,
    /- MEDIUM `DOC-NO-LINE` `docs\/no-line.md` — Finding without line/,
  );
  assert.match(
    markdown,
    /- MEDIUM `DOC-NO-PATH` `unknown` — Finding without path/,
  );
  assert.match(markdown, /- 2 more not shown; see JSON for the full list\./);
  assert.match(visible, /Review new unresolved required edges before merge\./);
});

test("formatCiReport keeps review signal visible and collapses verbose details", () => {
  const report = buildCiReportFromDiff({
    ...policyDiffReport({}),
    discovery: neutralSkillDiscoveryDiff(),
  });
  const markdown = formatCiReport(report, "markdown");
  const detailsStart = markdown.indexOf("<details>");
  const detailsEnd = markdown.indexOf("</details>");
  const visible = markdown.slice(0, detailsStart);
  const details = markdown.slice(detailsStart, detailsEnd);

  assert.ok(detailsStart > 0);
  assert.ok(detailsEnd > detailsStart);
  assert.match(visible, /^## Summary$/m);
  assert.match(
    visible,
    /- Status: PASS — no blocking CI review issues detected/,
  );
  assert.match(visible, /- Range: `main` -> `HEAD`/);
  assert.match(visible, /^## Review Notes$/m);
  assert.match(visible, /- No CI report regressions detected\./);
  assert.doesNotMatch(visible, /- Total assets:/);
  assert.doesNotMatch(visible, /- Graph resolution:/);
  assert.doesNotMatch(visible, /- Findings:/);
  assert.doesNotMatch(
    visible,
    /^- (?:Changes|Executable changes|Finding\/policy changes):/m,
  );
  assert.match(details, /<summary>Full report details<\/summary>/);
  assert.match(details, /^## Readiness$/m);
  assert.match(details, /^## Executable Surface Changes$/m);
  assert.match(details, /^## Security Policy Inventory$/m);
});

test("formatCiReport surfaces non-zero warning metrics before details", () => {
  const report = buildCiReportFromDiff({
    ...policyDiffReport({
      summary: {
        readinessScoreDelta: -1,
        ownershipCoverageDelta: -2,
        graphResolutionDelta: -1,
        findingsDelta: 1,
      },
    }),
    discovery: neutralSkillDiscoveryDiff(),
  });
  const markdown = formatCiReport(report, "markdown");
  const visible = markdown.slice(0, markdown.indexOf("<details>"));

  assert.match(visible, /- Status: WARN — review recommended before merge/);
  assert.match(
    visible,
    /- Readiness: needs_attention 80 -> needs_attention 80 \(-1\)/,
  );
  assert.match(
    visible,
    /- Ownership: 8\/10 \(80%\) -> 8\/10 \(80%\) \(-2 pp\)/,
  );
  assert.match(visible, /- Graph resolution: -1/);
  assert.match(visible, /- Findings: \+1/);
  assert.match(visible, /- Readiness score decreased\./);
});

test("formatCiReport surfaces a net-zero changed asset before details", () => {
  const compatible = policyDiffReport({});
  compatible.catalog.changedAssets = [
    {
      id: "context.owner-change",
      path: "contexts/owner-change.md",
      changedFields: ["declaredOwner", "effectiveOwner"],
      from: {
        id: "context.owner-change",
        path: "contexts/owner-change.md",
        declaredOwner: "team-a",
        effectiveOwner: "team-a",
      },
      to: {
        id: "context.owner-change",
        path: "contexts/owner-change.md",
        declaredOwner: "team-b",
        effectiveOwner: "team-b",
      },
    },
  ];
  const report = buildCiReportFromDiff({
    ...compatible,
    discovery: neutralSkillDiscoveryDiff(),
  });
  const markdown = formatCiReport(report, "markdown");
  const visible = markdown.slice(0, markdown.indexOf("<details>"));

  assert.equal(report.status, "pass");
  assert.equal(report.summary.totalAssetsDelta, 0);
  assert.equal(report.summary.ownershipCoverageDelta, 0);
  assert.match(visible, /- Changes: assets ~1/);
  assert.match(visible, /- No CI report regressions detected\./);
});

test("formatCiReport surfaces a net-zero graph replacement before details", () => {
  const compatible = policyDiffReport({});
  compatible.graph.addedEdges = [
    {
      source: "skill.new",
      target: "context.current",
      kind: "requires",
      resolved: true,
    },
  ];
  compatible.graph.removedEdges = [
    {
      source: "skill.old",
      target: "context.current",
      kind: "requires",
      resolved: true,
    },
  ];
  compatible.graph.newUnresolvedEdges = [
    {
      source: "skill.new",
      target: "context.missing",
      kind: "optional",
      resolved: false,
    },
  ];
  compatible.graph.resolvedEdges = [
    {
      source: "skill.old",
      target: "context.current",
      kind: "requires",
      resolved: true,
    },
  ];
  const report = buildCiReportFromDiff({
    ...compatible,
    discovery: neutralSkillDiscoveryDiff(),
  });
  const markdown = formatCiReport(report, "markdown");
  const visible = markdown.slice(0, markdown.indexOf("<details>"));

  assert.equal(report.status, "pass");
  assert.equal(report.summary.graphResolutionDelta, 0);
  assert.match(
    visible,
    /- Changes: graph edges \+1\/-1; graph unresolved \+1; graph resolved \+1/,
  );
  assert.doesNotMatch(visible, /- Graph resolution:/);
});

test("formatCiReport surfaces executable additions, removals, and changes before details", () => {
  const report = buildCiReportFromDiff({
    ...policyDiffReport({}),
    discovery: neutralSkillDiscoveryDiff(),
  });
  const executableSurface = buildExecutableSurfaceDiff(
    zeroExecutableSurfaceInventory(),
    zeroExecutableSurfaceInventory(),
  );
  executableSurface.addedSurfacePaths = ["tools/added.mjs"];
  executableSurface.removedSurfacePaths = ["tools/removed.mjs"];
  executableSurface.changedSurfaces = [
    {
      path: "tools/changed.mjs",
      reasons: ["content"],
      fromFingerprint: "sha256:from",
      toFingerprint: "sha256:to",
    },
  ];
  report.diff.executableSurface = executableSurface;

  const markdown = formatCiReport(report, "markdown");
  const visible = markdown.slice(0, markdown.indexOf("<details>"));

  assert.equal(report.status, "pass");
  assert.match(visible, /- Executable changes: surfaces \+1\/-1\/~1/);
});

test("formatCiReport change overview leaves JSON output byte-for-byte unchanged", () => {
  const compatible = policyDiffReport({});
  compatible.readiness.checkChanges = [
    {
      id: "ownership.coverage",
      title: "Ownership coverage",
      fromStatus: "pass",
      toStatus: "pass",
      fromSeverity: "info",
      toSeverity: "info",
      summaryChanged: true,
    },
  ];
  const report = buildCiReportFromDiff({
    ...compatible,
    discovery: neutralSkillDiscoveryDiff(),
  });
  const before = formatCiReport(report, "json");

  const markdown = formatCiReport(report, "markdown");

  assert.match(
    markdown.slice(0, markdown.indexOf("<details>")),
    /- Changes: readiness checks ~1/,
  );
  assert.equal(formatCiReport(report, "json"), before);
});

test("formatCiReport renders structured JSON", () => {
  const json = formatCiReport(sampleReport(), "json");
  const parsed = JSON.parse(json) as CiReport & { schemaVersion: string };

  assert.equal(parsed.schemaVersion, "renma.ci-report.v1");
  assert.equal(parsed.status, "fail");
  assert.equal(parsed.summary.highOrCriticalFindingsDelta, 1);
  assert.equal(parsed.diff.findings.added[0]?.id, "MAINT-REPEATED-CODE-BLOCK");
  assert.equal(parsed.diff.security.posture.added.totalSecurityFindings, 0);
  assert.equal(parsed.diff.security.policyInventory.totalPolicyAssets, 5);
  assert.equal(parsed.securityPosture.added.totalSecurityFindings, 0);
  assert.equal(
    parsed.skillDiscovery.schemaVersion,
    "renma.skill-discovery-diff.v1",
  );
  assert.equal("discovery" in parsed.diff, false);
  assert.equal(
    parsed.to.securityPolicyInventory?.assetsWithLocalPolicyMetadata,
    3,
  );
});

test("formatCiReport deterministically exposes corrected invocation states without changing policy", () => {
  const report = sampleReport();
  report.diff.executableSurface = buildExecutableSurfaceDiff(
    inventoryWithInvocation("resolved"),
    inventoryWithInvocation("noncanonical"),
  );

  const markdown = formatCiReport(report, "markdown");
  const parsed = JSON.parse(formatCiReport(report, "json")) as CiReport;

  assert.equal(markdown, formatCiReport(report, "markdown"));
  assert.match(
    markdown,
    /`skills\/demo\/SKILL\.md:L7` node `skills\/orphan\/scripts\/run\.mjs`: noncanonical/,
  );
  assert.deepEqual(
    parsed.diff.executableSurface.invocationResolutionChanges.map((change) => ({
      target: change.target,
      fromResolution: change.fromResolution,
      toResolution: change.toResolution,
    })),
    [
      {
        target: "skills/orphan/scripts/run.mjs",
        fromResolution: "resolved",
        toResolution: "noncanonical",
      },
    ],
  );
  assert.equal(parsed.status, report.status);
});

test("formatCiReport renders bounded invocation-governance evidence without changing the verdict", () => {
  const report = sampleReport();
  const baselineStatus = report.status;
  report.diff.executableSurface = buildExecutableSurfaceDiff(
    inventoryWithInvocation("resolved"),
    inventoryWithInvocation("resolved", [
      `sha256:${"a".repeat(64)}`,
      `sha256:${"b".repeat(64)}`,
    ]),
  );

  const markdown = formatCiReport(report, "markdown");
  const parsed = JSON.parse(formatCiReport(report, "json")) as CiReport;

  assert.match(
    markdown,
    /- Invocation-context policy evidence: 0 -> 1 \(\+1\)/,
  );
  assert.match(
    markdown,
    /- Resolved invocation policy evidence: 0 -> 1 \(\+1\)/,
  );
  assert.match(
    markdown,
    /- New invocations without effective policy evidence: 0/,
  );
  assert.match(
    markdown,
    /- Invocations that gained effective policy evidence: 1/,
  );
  assert.match(
    markdown,
    /- Governance changes with multiple effective fingerprints: 1/,
  );
  assert.match(
    markdown.slice(0, markdown.indexOf("<details>")),
    /- Executable changes: governance ~1/,
  );
  assert.match(
    markdown,
    /^### Invocations that gained effective policy evidence$/m,
  );
  assert.match(markdown, /effective fingerprints 0 -> 2/);
  assert.doesNotMatch(markdown, /sha256:[a-f0-9]{64}/);
  assert.deepEqual(parsed.diff.executableSurface.newProblematicInvocations, []);
  assert.equal(parsed.status, baselineStatus);

  report.diff.executableSurface = buildExecutableSurfaceDiff(
    inventoryWithInvocation("resolved", [`sha256:${"a".repeat(64)}`]),
    inventoryWithInvocation("resolved"),
  );
  const lostMarkdown = formatCiReport(report, "markdown");
  assert.match(
    lostMarkdown,
    /^### Invocations that lost effective policy evidence$/m,
  );
  assert.match(lostMarkdown, /policy evidence with -> without/);

  report.diff.executableSurface = buildExecutableSurfaceDiff(
    zeroExecutableSurfaceInventory(),
    inventoryWithInvocation("resolved"),
  );
  const newWithoutMarkdown = formatCiReport(report, "markdown");
  assert.match(
    newWithoutMarkdown,
    /^### New invocations without effective policy evidence$/m,
  );
  assert.match(
    newWithoutMarkdown,
    /without effective policy evidence; owning Skill missing/,
  );
  assert.doesNotMatch(
    newWithoutMarkdown,
    /unprotected|noncompliant|policy violation/i,
  );
  assert.equal(report.status, baselineStatus);
});

test("formatCiReport reports newly added multi-fingerprint invocations with bounded neutral detail", () => {
  const report = sampleReport();
  const baselineStatus = report.status;
  report.diff.executableSurface = buildExecutableSurfaceDiff(
    zeroExecutableSurfaceInventory(),
    inventoryWithInvocations(12, [
      `sha256:${"a".repeat(64)}`,
      `sha256:${"b".repeat(64)}`,
    ]),
  );

  const markdown = formatCiReport(report, "markdown");
  const parsed = JSON.parse(formatCiReport(report, "json")) as CiReport;

  assert.match(
    markdown,
    /- Invocations with multiple effective fingerprints: 0 -> 12 \(\+12\)/,
  );
  assert.match(
    markdown,
    /- New invocations with multiple effective fingerprints: 12/,
  );
  assert.match(
    markdown,
    /^### New invocations with multiple effective fingerprints$/m,
  );
  assert.match(
    markdown,
    /`skills\/demo\/references\/run-01\.md:L1` node `tools\/run-01\.mjs`: owning Skill resolved; effective fingerprints 2/,
  );
  assert.match(markdown, /2 more not shown; see JSON for the full list/);
  assert.doesNotMatch(markdown, /run-11\.md|run-12\.md/);
  assert.doesNotMatch(markdown, /sha256:[a-f0-9]{64}/);
  assert.equal(
    parsed.diff.executableSurface
      .newInvocationsWithMultipleEffectivePolicyFingerprints?.length,
    12,
  );
  assert.deepEqual(
    parsed.diff.executableSurface.newInvocationsWithoutEffectivePolicyEvidence,
    [],
  );
  assert.deepEqual(parsed.diff.executableSurface.newProblematicInvocations, []);
  assert.equal(parsed.status, baselineStatus);
  assert.equal(markdown, formatCiReport(report, "markdown"));

  const legacyReport = structuredClone(report) as unknown as {
    diff: {
      executableSurface: Record<string, unknown>;
    };
  };
  delete legacyReport.diff.executableSurface
    .newInvocationsWithMultipleEffectivePolicyFingerprints;
  assert.doesNotThrow(() =>
    formatCiReport(legacyReport as unknown as CiReportFormatInput, "markdown"),
  );
});

test("formatCiReport renders bounded neutral executable dependency changes without changing the verdict", () => {
  const report = sampleReport();
  const baselineStatus = report.status;
  const from = zeroExecutableSurfaceInventory();
  const to = zeroExecutableSurfaceInventory();
  to.dependencies = Array.from({ length: 12 }, (_, index) =>
    dependency({
      line: index + 1,
      target: `tools/missing-${String(index + 1).padStart(2, "0")}.mjs`,
      resolution: "missing",
    }),
  );
  to.summary = summarizeExecutableSurfaceInventory(
    to.surfaces,
    to.invocations,
    to.dependencies,
  );
  report.diff.executableSurface = buildExecutableSurfaceDiff(from, to);

  const markdown = formatCiReport(report, "markdown");
  const parsed = JSON.parse(formatCiReport(report, "json")) as CiReport;
  assert.match(markdown, /- Dependencies: 0 -> 12 \(\+12\)/);
  assert.match(markdown, /- New dependency evidence for review: 12/);
  assert.match(
    markdown.slice(0, markdown.indexOf("<details>")),
    /- Executable changes: dependencies \+12; dependency review evidence \+12/,
  );
  assert.match(
    markdown,
    /^### New executable dependency evidence for review$/m,
  );
  assert.match(markdown, /2 more not shown; see JSON for the full list/);
  assert.doesNotMatch(markdown, /missing-11\.mjs|missing-12\.mjs/);
  assert.doesNotMatch(
    markdown,
    /vulnerable|unsafe code|unprotected|noncompliant|policy violation/i,
  );
  assert.equal(
    parsed.diff.executableSurface.newProblematicDependencies.length,
    12,
  );
  assert.equal(report.status, baselineStatus);

  const resolved = zeroExecutableSurfaceInventory();
  resolved.dependencies = [
    dependency({ target: "tools/helper.mjs", resolution: "resolved" }),
  ];
  resolved.summary = summarizeExecutableSurfaceInventory(
    resolved.surfaces,
    resolved.invocations,
    resolved.dependencies,
  );
  const missing = structuredClone(resolved);
  missing.dependencies[0]!.resolution = "missing";
  missing.dependencies[0]!.targetPathState = "absent";
  missing.summary = summarizeExecutableSurfaceInventory(
    missing.surfaces,
    missing.invocations,
    missing.dependencies,
  );
  report.diff.executableSurface = buildExecutableSurfaceDiff(resolved, missing);
  const resolutionMarkdown = formatCiReport(report, "markdown");
  assert.match(
    resolutionMarkdown,
    /^### Executable dependency resolution changes$/m,
  );
  assert.match(resolutionMarkdown, /resolved -> missing/);
  assert.equal(report.status, baselineStatus);
});

test("formatCiReport includes security posture summaries", () => {
  const report = sampleReport();
  report.diff.findings.added = [
    finding("SEC-LITERAL-SECRET", "high", "violation"),
    finding("QUAL-MISSING-EXAMPLES", "high"),
  ];
  report.diff.findings.removed = [
    finding("SEC-MISSING-POLICY-METADATA", "medium", "advisory"),
  ];
  report.securityPosture = {
    added: summarizeSecurityPosture(report.diff.findings.added),
    resolved: summarizeSecurityPosture(report.diff.findings.removed),
  };

  const parsed = JSON.parse(formatCiReport(report, "json")) as CiReport;
  const markdown = formatCiReport(report, "markdown");

  assert.equal(parsed.securityPosture.added.totalSecurityFindings, 1);
  assert.equal(parsed.securityPosture.added.riskClasses.violation, 1);
  assert.equal(parsed.securityPosture.added.highOrCritical, 1);
  assert.equal(parsed.securityPosture.resolved.totalSecurityFindings, 1);
  assert.equal(parsed.securityPosture.resolved.riskClasses.advisory, 1);
  assert.match(markdown, /^## Security Posture$/m);
  assert.match(markdown, /- Added security findings: 1/);
  assert.match(markdown, /- Added violations: 1/);
  assert.match(markdown, /- Resolved security findings: 1/);
  assert.match(markdown, /- Resolved advisory: 1/);
});

test("formatCiReport includes target security policy inventory", () => {
  const report = sampleReport();
  const parsed = JSON.parse(formatCiReport(report, "json")) as CiReport;
  const markdown = formatCiReport(report, "markdown");

  assert.equal(
    parsed.to.securityPolicyInventory?.assetsWithLocalPolicyMetadata,
    3,
  );
  assert.equal(
    parsed.to.securityPolicyInventory?.assetsWithoutEffectivePolicy,
    1,
  );
  assert.match(markdown, /^## Security Policy Inventory$/m);
  assert.match(markdown, /- Target assets with local policy metadata: 3/);
  assert.match(markdown, /- Target assets without effective policy: 1/);
  assert.match(markdown, /- Target upload permission unspecified: 5/);
  assert.match(markdown, /- Target referenced security profiles: 2/);
  assert.match(markdown, /- Target missing security profiles: 1/);
  assert.match(markdown, /- Target approved network destinations: 4/);
  assert.match(markdown, /- Target approved upload destinations: 2/);
});

test("formatCiReport includes security changes from the semantic diff", () => {
  const report = sampleReport();
  const fromInventory = policyInventory({
    totalPolicyAssets: 3,
    assetsWithLocalPolicyMetadata: 2,
    assetsWithoutEffectivePolicy: 2,
    networkDenied: 1,
    externalUploadDenied: 1,
    secretsDenied: 1,
    humanApprovalRequired: 1,
    forbiddenInputCount: 1,
    missingSecurityProfiles: 0,
  });
  const toInventory = policyInventory({
    totalPolicyAssets: 5,
    assetsWithLocalPolicyMetadata: 4,
    assetsWithoutEffectivePolicy: 1,
    networkDenied: 2,
    externalUploadDenied: 2,
    secretsDenied: 2,
    humanApprovalRequired: 2,
    forbiddenInputCount: 2,
    missingSecurityProfiles: 1,
  });
  report.diff.findings.added = [
    finding("SEC-LITERAL-SECRET", "high", "violation"),
  ];
  report.diff.findings.removed = [
    finding("SEC-MISSING-POLICY-METADATA", "medium", "advisory"),
  ];
  report.diff.from.securityPolicyInventory = fromInventory;
  report.diff.to.securityPolicyInventory = toInventory;
  report.diff.security = buildSecurityDiffSummary({
    addedFindings: report.diff.findings.added,
    removedFindings: report.diff.findings.removed,
    fromPolicyInventory: fromInventory,
    toPolicyInventory: toInventory,
  });

  const parsed = JSON.parse(formatCiReport(report, "json")) as CiReport;
  const markdown = formatCiReport(report, "markdown");

  assert.equal(parsed.diff.security.posture.added.totalSecurityFindings, 1);
  assert.equal(parsed.diff.security.posture.resolved.totalSecurityFindings, 1);
  assert.equal(parsed.diff.security.policyInventory.totalPolicyAssets, 2);
  assert.match(markdown, /^## Security Changes$/m);
  assert.match(markdown, /- Added security findings: 1/);
  assert.match(markdown, /- Resolved security findings: 1/);
  assert.match(markdown, /- Added violations: 1/);
  assert.match(markdown, /- Policy assets: \+2/);
  assert.match(markdown, /- Assets with local policy metadata: \+2/);
  assert.match(markdown, /- Assets without effective policy: -1/);
  assert.match(markdown, /- Network denied: \+1/);
  assert.match(markdown, /- Upload denied: \+1/);
  assert.match(markdown, /- Secrets denied: \+1/);
  assert.match(markdown, /- Human approval required: \+1/);
  assert.match(markdown, /- Forbidden inputs: \+1/);
  assert.match(markdown, /- Missing security profiles: \+1/);
  assert.match(
    markdown.slice(0, markdown.indexOf("<details>")),
    /- Finding\/policy changes: findings \+1\/-1; security policy metrics ~11/,
  );
});

test("formatCiReport renders concrete policy boundary values and neutral undeclared destinations", () => {
  const report = sampleReport();
  const statusBefore = determineCiReportStatus(report.diff);
  report.diff.security.policyChanges = [
    policyAssetChange({
      id: "context.review",
      path: "contexts/review.md",
      before: reviewablePolicy({
        networkAllowed: false,
        externalUploadAllowed: false,
        secretsAllowed: false,
        humanApprovalRequired: true,
        approvedNetworkDestinations: ["old.example.com"],
        approvedUploadDestinations: ["old-upload.example.com"],
        forbiddenInputs: ["credentials"],
        disallowedCommands: ["curl"],
      }),
      after: reviewablePolicy({
        networkAllowed: true,
        externalUploadAllowed: true,
        secretsAllowed: true,
        humanApprovalRequired: false,
        allowedData: ["internal"],
      }),
      fields: [
        scalarPolicyChange("networkAllowed", false, true),
        listPolicyChange(
          "approvedNetworkDestinations",
          [],
          ["old.example.com"],
        ),
        scalarPolicyChange("externalUploadAllowed", false, true),
        listPolicyChange(
          "approvedUploadDestinations",
          [],
          ["old-upload.example.com"],
        ),
        listPolicyChange("allowedData", ["internal"], []),
        listPolicyChange("forbiddenInputs", [], ["credentials"]),
        scalarPolicyChange("secretsAllowed", false, true),
        scalarPolicyChange("humanApprovalRequired", true, false),
        listPolicyChange("disallowedCommands", [], ["curl"]),
      ],
    }),
  ];

  const markdown = formatCiReport(report, "markdown");
  const json = JSON.parse(formatCiReport(report, "json")) as CiReport;

  assert.ok(
    markdown.indexOf("### Effective security policy boundary changes") >
      markdown.indexOf("<summary>Full report details</summary>"),
  );
  assert.match(
    markdown.slice(0, markdown.indexOf("<details>")),
    /security policy boundaries ~1/,
  );
  assert.match(
    markdown,
    /Network allowed \(direct; source: asset `context\.review` at `contexts\/review\.md`\): false -> true/,
  );
  assert.match(
    markdown,
    /Effective approved network destinations after: none declared/,
  );
  assert.match(markdown, /External upload allowed .*: false -> true/);
  assert.match(
    markdown,
    /Effective approved upload destinations after: none declared/,
  );
  assert.match(
    markdown,
    /Approved network destinations .*\n {4}- Removed: `old\.example\.com`/,
  );
  assert.match(
    markdown,
    /Approved upload destinations .*\n {4}- Removed: `old-upload\.example\.com`/,
  );
  assert.match(markdown, /Allowed data .*\n {4}- Added: `internal`/);
  assert.match(markdown, /Forbidden inputs .*\n {4}- Removed: `credentials`/);
  assert.match(markdown, /Secrets allowed .*: false -> true/);
  assert.match(markdown, /Human approval required .*: true -> false/);
  assert.match(markdown, /Disallowed commands .*\n {4}- Removed: `curl`/);
  assert.doesNotMatch(markdown, /sha256:/i);
  assert.equal(json.diff.security.policyChanges.length, 1);
  assert.deepEqual(
    json.diff.security.policyChanges[0]?.fields.map((field) => field.field),
    [
      "networkAllowed",
      "approvedNetworkDestinations",
      "externalUploadAllowed",
      "approvedUploadDestinations",
      "allowedData",
      "forbiddenInputs",
      "secretsAllowed",
      "humanApprovalRequired",
      "disallowedCommands",
    ],
  );
  assert.equal(determineCiReportStatus(report.diff), statusBefore);
});

test("enabled permissions show unchanged effective destination scope without changing JSON", () => {
  const report = sampleReport();
  const networkDestinations = ["api.example.com", "api`two.example.com"];
  const uploadDestinations = ["uploads.example.com"];
  report.diff.security.policyChanges = [
    policyAssetChange({
      id: "context.unchanged-destinations",
      path: "contexts/unchanged-destinations.md",
      before: reviewablePolicy({
        networkAllowed: false,
        externalUploadAllowed: false,
        approvedNetworkDestinations: networkDestinations,
        approvedUploadDestinations: uploadDestinations,
      }),
      after: reviewablePolicy({
        networkAllowed: true,
        externalUploadAllowed: true,
        approvedNetworkDestinations: networkDestinations,
        approvedUploadDestinations: uploadDestinations,
      }),
      fields: [
        scalarPolicyChange("networkAllowed", false, true),
        scalarPolicyChange("externalUploadAllowed", false, true),
      ],
    }),
  ];

  const jsonBefore = formatCiReport(report, "json");
  const markdown = formatCiReport(report, "markdown");
  const jsonAfter = formatCiReport(report, "json");
  const inlineValues = markdownInlineCodeValues(markdown);

  assert.equal(jsonAfter, jsonBefore);
  assert.match(
    markdown,
    /Effective approved network destinations after: `api\.example\.com`, ``api`two\.example\.com``/,
  );
  assert.match(
    markdown,
    /Effective approved upload destinations after: `uploads\.example\.com`/,
  );
  assert.ok(inlineValues.includes("api`two.example.com"));
  assert.doesNotMatch(markdown, /Approved network destinations \(.*Added:/s);
  const parsed = JSON.parse(jsonAfter) as CiReport;
  assert.deepEqual(
    parsed.diff.security.policyChanges[0]?.after?.approvedNetworkDestinations,
    networkDestinations,
  );
  assert.deepEqual(
    parsed.diff.security.policyChanges[0]?.fields.map((field) => field.field),
    ["networkAllowed", "externalUploadAllowed"],
  );
});

test("policy Markdown is bounded while CI-report JSON retains complete values and blast radius", () => {
  const report = sampleReport();
  const assets = Array.from({ length: 12 }, (_, index) => {
    const ordinal = String(index + 1).padStart(2, "0");
    return {
      id: `context.${ordinal}`,
      path: `contexts/${ordinal}.md`,
      kind: "context" as const,
    };
  });
  report.diff.security.policyChanges = assets.map((asset, index) =>
    policyAssetChange({
      ...asset,
      before: reviewablePolicy({ networkAllowed: false }),
      after: reviewablePolicy({
        networkAllowed: true,
        approvedNetworkDestinations:
          index === 0
            ? Array.from(
                { length: 12 },
                (_, valueIndex) =>
                  `api-${String(valueIndex + 1).padStart(2, "0")}.example.com`,
              )
            : [],
      }),
      fields: [
        scalarPolicyChange("networkAllowed", false, true, "inherited"),
        ...(index === 0
          ? [
              listPolicyChange(
                "approvedNetworkDestinations",
                Array.from(
                  { length: 12 },
                  (_, valueIndex) =>
                    `api-${String(valueIndex + 1).padStart(2, "0")}.example.com`,
                ),
                [],
                "inherited",
              ),
            ]
          : []),
      ],
    }),
  );
  report.diff.security.sharedPolicyChanges = [
    {
      source: {
        type: "security_profile",
        id: "shared",
        path: "renma.config.jsonc",
      },
      changedFields: ["networkAllowed", "approvedNetworkDestinations"],
      affectedAssets: assets,
    },
  ];

  const markdown = formatCiReport(report, "markdown");
  const parsed = JSON.parse(formatCiReport(report, "json")) as CiReport;

  assert.match(markdown, /### Shared policy blast radius/);
  assert.match(
    markdown,
    /security profile `shared` at `renma\.config\.jsonc`: 12 assets receive an effective policy change/,
  );
  assert.match(markdown, /`context\.10` \(`contexts\/10\.md`\)/);
  assert.doesNotMatch(markdown, /`context\.11` \(`contexts\/11\.md`\)/);
  assert.doesNotMatch(markdown, /`api-11\.example\.com`/);
  assert.match(
    markdown,
    /Effective approved network destinations after: `api-01\.example\.com`, `api-02\.example\.com`, `api-03\.example\.com`, `api-04\.example\.com`, `api-05\.example\.com`, `api-06\.example\.com`, `api-07\.example\.com`, `api-08\.example\.com`, `api-09\.example\.com`, `api-10\.example\.com`\n {4}- 2 more not shown; see JSON for the full list\./,
  );
  assert.match(
    markdown,
    /Approved network destinations .*\n {4}- Added: `api-01\.example\.com`/,
  );
  assert.match(markdown, /- 2 more not shown; see JSON for the full list\./);
  assert.equal(parsed.diff.security.policyChanges.length, 12);
  assert.equal(
    parsed.diff.security.policyChanges[0]?.after?.approvedNetworkDestinations
      .length,
    12,
  );
  assert.equal(
    parsed.diff.security.sharedPolicyChanges[0]?.affectedAssets.length,
    12,
  );
});

test("policy Markdown safely renders every dynamic inline-code value without changing JSON", () => {
  const report = sampleReport();
  const id = "context.`review`";
  const path = " contexts/``review.md ";
  const profileName = " profile`name ";
  const configPath = "renma\rconfig\n.jsonc";
  const destination = "api``edge.example.com";
  const allowedData = " internal ";
  const command = "printf `date`\r\nnext";
  const provenance = {
    mode: "mixed" as const,
    sources: [
      { type: "asset" as const, id, path },
      {
        type: "security_profile" as const,
        id: profileName,
        path: configPath,
      },
    ],
  };
  report.diff.security.policyChanges = [
    policyAssetChange({
      id,
      path,
      before: reviewablePolicy({}),
      after: reviewablePolicy({
        selectedSecurityProfile: profileName,
        profileChain: [profileName],
        allowedData: [allowedData],
        approvedNetworkDestinations: [destination],
        disallowedCommands: [command],
      }),
      fields: [
        {
          kind: "list",
          field: "approvedNetworkDestinations",
          added: [destination],
          removed: [],
          provenance,
        },
        {
          kind: "list",
          field: "allowedData",
          added: [allowedData],
          removed: [],
          provenance,
        },
        {
          kind: "list",
          field: "disallowedCommands",
          added: [command],
          removed: [],
          provenance,
        },
      ],
    }),
  ];

  const markdown = formatCiReport(report, "markdown");
  const parsed = JSON.parse(formatCiReport(report, "json")) as CiReport;
  const inlineValues = markdownInlineCodeValues(markdown);
  for (const value of [
    id,
    path,
    profileName,
    configPath,
    destination,
    allowedData,
    command,
  ]) {
    assert.ok(
      inlineValues.includes(visibleMarkdownInlineValue(value)),
      JSON.stringify(value),
    );
  }
  assert.doesNotMatch(markdown, /\r/u);
  assert.ok(markdown.includes("printf `date`\\r\\nnext"));
  assert.equal(parsed.diff.security.policyChanges[0]?.asset.id, id);
  assert.equal(parsed.diff.security.policyChanges[0]?.asset.path, path);
  assert.deepEqual(
    parsed.diff.security.policyChanges[0]?.after?.disallowedCommands,
    [command],
  );
});

test("unchanged effective policies do not add an empty policy detail section", () => {
  const markdown = formatCiReport(sampleReport(), "markdown");

  assert.doesNotMatch(
    markdown,
    /### Effective security policy boundary changes|### Shared policy blast radius/,
  );
});

test("formatCiReport renders ownership, asset, edge, and readiness governance details", () => {
  const report = sampleReport();
  report.from.ownership = {
    ownedAssets: 1,
    eligibleAssets: 1,
    coveragePercent: 100,
  };
  report.to.ownership = {
    ownedAssets: 2,
    eligibleAssets: 2,
    coveragePercent: 100,
  };
  report.diff.from.ownership = report.from.ownership;
  report.diff.to.ownership = report.to.ownership;
  report.summary.ownershipCoverageDelta = 0;
  report.diff.summary.ownershipCoverageDelta = 0;
  report.diff.catalog.addedAssets = [
    {
      id: "skill.repository.contribute-skill",
      path: "skills/repository/contribute-skill/SKILL.md",
      kind: "skill",
      status: "active",
      declaredOwner: "qe-platform",
      effectiveOwner: "qe-platform",
    },
    {
      id: "context.optional-metadata",
      declaredOwner: null,
      effectiveOwner: null,
    },
    {
      id: "context.inherited-owner",
      path: "contexts/inherited.md",
      kind: "context",
      status: "stable",
      declaredOwner: null,
      effectiveOwner: "docs",
    },
  ];
  report.diff.catalog.removedAssets = [
    {
      id: "context.retired",
      path: "contexts/retired.md",
      kind: "context",
      declaredOwner: "docs",
      effectiveOwner: "docs",
      status: "stable",
    },
  ];
  report.diff.catalog.changedAssets = [
    {
      id: "skill.declared-owner-changed",
      path: "skills/declared-owner-changed/SKILL.md",
      changedFields: ["declaredOwner"],
      from: {
        id: "skill.declared-owner-changed",
        declaredOwner: "team-a",
        effectiveOwner: "platform",
      },
      to: {
        id: "skill.declared-owner-changed",
        declaredOwner: "team-b",
        effectiveOwner: "platform",
      },
    },
    {
      id: "skill.effective-owner-changed",
      path: "skills/effective-owner-changed/SKILL.md",
      changedFields: ["effectiveOwner"],
      from: {
        id: "skill.effective-owner-changed",
        declaredOwner: null,
        effectiveOwner: "team-a",
      },
      to: {
        id: "skill.effective-owner-changed",
        declaredOwner: null,
        effectiveOwner: "team-b",
      },
    },
    {
      id: "skill.owner-removed",
      path: "skills/owner-removed/SKILL.md",
      changedFields: ["declaredOwner", "effectiveOwner"],
      from: {
        id: "skill.owner-removed",
        declaredOwner: "team-a",
        effectiveOwner: "team-a",
      },
      to: {
        id: "skill.owner-removed",
        declaredOwner: null,
        effectiveOwner: null,
      },
    },
    {
      id: "skill.all-fields",
      path: "skills/new/SKILL.md",
      changedFields: ["path", "kind", "status"],
      from: {
        id: "skill.all-fields",
        path: "skills/old/SKILL.md",
        kind: "context",
        declaredOwner: null,
        effectiveOwner: null,
        status: "experimental",
      },
      to: {
        id: "skill.all-fields",
        path: "skills/new/SKILL.md",
        kind: "skill",
        declaredOwner: null,
        effectiveOwner: null,
        status: "stable",
      },
    },
  ];
  report.diff.graph.addedEdges = [
    {
      source: "skill.repository.contribute-skill",
      target: "context.repository.authoring-standards",
      kind: "requires",
      resolved: true,
    },
    {
      source: "skill.example",
      target: "context.missing",
      kind: "requires",
      resolved: false,
    },
  ];
  report.diff.graph.removedEdges = [
    {
      source: "skill.old",
      target: "context.old",
      kind: "optional",
      resolved: true,
    },
  ];
  report.diff.readiness.checkChanges = [
    {
      id: "ownership.coverage",
      title: "Ownership coverage",
      fromStatus: "pass",
      toStatus: "pass",
      fromSeverity: "info",
      toSeverity: "info",
      summaryChanged: true,
    },
    {
      id: "graph.resolution",
      title: "Graph resolution",
      fromStatus: "warn",
      toStatus: "pass",
      fromSeverity: "warning",
      toSeverity: "info",
      summaryChanged: false,
    },
  ];

  const markdown = formatCiReport(report, "markdown");

  assert.match(
    markdown,
    /- Ownership: 1\/1 \(100%\) -> 2\/2 \(100%\) \(\+0 pp\)/,
  );
  assert.match(markdown, /^## Asset Changes$/m);
  assert.match(
    markdown,
    /- `skill\.repository\.contribute-skill`[\s\S]* {2}- Path: `skills\/repository\/contribute-skill\/SKILL\.md`[\s\S]* {2}- Kind: skill[\s\S]* {2}- Status: active[\s\S]* {2}- Declared owner: qe-platform[\s\S]* {2}- Effective owner: qe-platform/,
  );
  assert.match(
    markdown,
    /- `context\.optional-metadata`[\s\S]* {2}- Path: \(none\)[\s\S]* {2}- Declared owner: \(none\)[\s\S]* {2}- Effective owner: \(none\)/,
  );
  assert.match(
    markdown,
    /- `context\.inherited-owner`[\s\S]* {2}- Declared owner: \(none\)[\s\S]* {2}- Effective owner: docs/,
  );
  assert.match(markdown, / {2}- declared owner: `team-a` -> `team-b`/);
  assert.match(markdown, / {2}- declared owner: `team-a` -> \(none\)/);
  assert.match(markdown, / {2}- effective owner: `team-a` -> `team-b`/);
  assert.match(markdown, / {2}- effective owner: `team-a` -> \(none\)/);
  assert.doesNotMatch(markdown, / {2}- owner:/i);
  assert.match(
    markdown,
    / {2}- path: `skills\/old\/SKILL\.md` -> `skills\/new\/SKILL\.md`/,
  );
  assert.match(markdown, / {2}- kind: `context` -> `skill`/);
  assert.match(markdown, / {2}- status: `experimental` -> `stable`/);
  assert.match(markdown, /^## Graph Changes$/m);
  assert.match(
    markdown,
    /`skill\.repository\.contribute-skill` --requires--> `context\.repository\.authoring-standards` \(resolved\)/,
  );
  assert.match(
    markdown,
    /`skill\.example` --requires--> `context\.missing` \(unresolved\)/,
  );
  assert.match(
    markdown,
    /`skill\.old` --optional--> `context\.old` \(resolved\)/,
  );
  assert.match(markdown, /^## Readiness Check Changes$/m);
  assert.match(
    markdown,
    /- `ownership\.coverage`: pass\/info -> pass\/info; summary changed: yes/,
  );
  assert.match(
    markdown,
    /- `graph\.resolution`: warn\/warning -> pass\/info; summary changed: no/,
  );
});

test("formatCiReport canonical ownership Markdown is stable across a JSON round trip", () => {
  const report = sampleReport();
  report.diff.catalog.addedAssets = [
    {
      id: "context.declared-owner",
      path: "contexts/declared.md",
      kind: "context",
      declaredOwner: "docs",
      effectiveOwner: "docs",
      status: "stable",
    },
    {
      id: "context.inherited-owner",
      path: "contexts/inherited.md",
      kind: "context",
      declaredOwner: null,
      effectiveOwner: "platform",
      status: "stable",
    },
    {
      id: "context.unowned",
      path: "contexts/unowned.md",
      kind: "context",
      declaredOwner: null,
      effectiveOwner: null,
      status: "stable",
    },
  ];

  const inMemory = formatCiReport(report, "markdown");
  const roundTripped = formatCiReport(
    JSON.parse(JSON.stringify(report)) as CiReport,
    "markdown",
  );

  assert.equal(roundTripped, inMemory);
  assert.match(
    inMemory,
    /- `context\.declared-owner`[\s\S]* {2}- Declared owner: docs[\s\S]* {2}- Effective owner: docs/,
  );
  assert.match(
    inMemory,
    /- `context\.inherited-owner`[\s\S]* {2}- Declared owner: \(none\)[\s\S]* {2}- Effective owner: platform/,
  );
  assert.match(
    inMemory,
    /- `context\.unowned`[\s\S]* {2}- Declared owner: \(none\)[\s\S]* {2}- Effective owner: \(none\)/,
  );
  assert.doesNotMatch(inMemory, / {2}- owner:/i);
});

test("formatCiReport caps every governance detail collection without truncating JSON", () => {
  const report = sampleReport();
  report.diff.catalog.addedAssets = Array.from({ length: 12 }, (_, index) => ({
    id: `added.${index}`,
    declaredOwner: null,
    effectiveOwner: null,
  }));
  report.diff.catalog.removedAssets = Array.from(
    { length: 12 },
    (_, index) => ({
      id: `removed.${index}`,
      declaredOwner: null,
      effectiveOwner: null,
    }),
  );
  report.diff.catalog.changedAssets = Array.from(
    { length: 12 },
    (_, index) => ({
      id: `changed.${index}`,
      changedFields: ["status"],
      from: {
        id: `changed.${index}`,
        declaredOwner: null,
        effectiveOwner: null,
        status: "experimental",
      },
      to: {
        id: `changed.${index}`,
        declaredOwner: null,
        effectiveOwner: null,
        status: "stable",
      },
    }),
  );
  report.diff.graph.addedEdges = Array.from({ length: 12 }, (_, index) => ({
    source: `added.source.${index}`,
    target: `added.target.${index}`,
    kind: "requires",
    resolved: true,
  }));
  report.diff.graph.removedEdges = Array.from({ length: 12 }, (_, index) => ({
    source: `removed.source.${index}`,
    target: `removed.target.${index}`,
    kind: "optional",
    resolved: true,
  }));
  report.diff.readiness.checkChanges = Array.from(
    { length: 12 },
    (_, index) => ({
      id: `check.${index}`,
      title: `Check ${index}`,
      fromStatus: "pass",
      toStatus: "pass",
      fromSeverity: "info",
      toSeverity: "info",
      summaryChanged: true,
    }),
  );

  const markdown = formatCiReport(report, "markdown");
  const json = JSON.parse(formatCiReport(report, "json")) as CiReport;

  assert.equal(
    markdown.match(/2 more not shown; see JSON for the full list\./g)?.length,
    6,
  );
  assert.doesNotMatch(markdown, /`added\.10`/);
  assert.doesNotMatch(markdown, /`removed\.10`/);
  assert.doesNotMatch(markdown, /`changed\.10`/);
  assert.doesNotMatch(markdown, /`check\.10`/);
  assert.doesNotMatch(markdown, /added\.source\.10/);
  assert.doesNotMatch(markdown, /removed\.source\.10/);
  assert.equal(json.diff.catalog.addedAssets.length, 12);
  assert.equal(json.diff.catalog.removedAssets.length, 12);
  assert.equal(json.diff.catalog.changedAssets.length, 12);
  assert.equal(json.diff.graph.addedEdges.length, 12);
  assert.equal(json.diff.graph.removedEdges.length, 12);
  assert.equal(json.diff.readiness.checkChanges.length, 12);
});

test("formatCiReport tolerates legacy fixtures without security diff", () => {
  const report = sampleReport();
  delete (report.diff as Partial<CiReport["diff"]>).security;

  const markdown = formatCiReport(report, "markdown");

  assert.match(markdown, /^## Security Changes$/m);
  assert.match(markdown, /- Added security findings: 0/);
  assert.match(markdown, /- Policy assets: \+0/);
});

test("formatCiReport preserves legacy CI reports without Skill Discovery", () => {
  const current = sampleReport();
  const { skillDiscovery, skillDiscoveryPolicy, ...legacyReport } = current;
  void skillDiscovery;
  void skillDiscoveryPolicy;
  const legacy: CiReportFormatInput = legacyReport;
  const before = JSON.stringify(legacy);

  const json = formatCiReport(legacy, "json");
  const markdown = formatCiReport(legacy, "markdown");

  assert.equal(JSON.stringify(legacy), before);
  assert.equal("skillDiscovery" in JSON.parse(json), false);
  assert.doesNotMatch(markdown, /Skill Discovery/);
  assert.match(markdown, /- Ownership coverage: \+1/);
  assert.match(markdown, /^## Security Posture$/m);
  assert.match(markdown, /^## Review Notes$/m);
});

test("formatCiReport preserves 0.23.2 observation-only Skill Discovery", () => {
  const current = sampleReport();
  const { skillDiscoveryPolicy, ...legacyReport } = current;
  void skillDiscoveryPolicy;
  const legacy: CiReportFormatInput = legacyReport;
  const before = JSON.stringify(legacy);

  const json = formatCiReport(legacy, "json");
  const markdown = formatCiReport(legacy, "markdown");

  assert.equal(JSON.stringify(legacy), before);
  assert.equal("skillDiscovery" in JSON.parse(json), true);
  assert.equal("skillDiscoveryPolicy" in JSON.parse(json), false);
  assert.match(markdown, /^## Skill Discovery Changes$/m);
  assert.match(markdown, /- CI policy effect: none \(observation only\)/);
  assert.doesNotMatch(markdown, /- CI review policy:/);
});

test("formatCiReport renders bounded neutral Skill Discovery changes", () => {
  const report = sampleReport();
  report.skillDiscovery = representativeSkillDiscoveryDiff();

  const markdown = formatCiReport(report, "markdown");

  assert.match(markdown, /^## Skill Discovery Changes$/m);
  assert.match(markdown, /- Schema: renma\.skill-discovery-diff\.v1/);
  assert.match(markdown, /- CI review policy: off/);
  assert.match(markdown, /- Policy outcome: PASS — policy disabled/);
  assert.match(markdown, /- Adoption: partial -> adopted/);
  assert.match(markdown, /- Coverage: descriptive -> authoritative/);
  assert.match(markdown, /- Published entrypoints: \+1 \/ -0/);
  assert.match(markdown, /- Reachability: \+1 reachable \/ \+1 not-reached/);
  assert.match(markdown, /- Routes: \+0 \/ -0 \/ 1 changed/);
  assert.match(markdown, /^### Added published entrypoints$/m);
  assert.match(markdown, /^### Newly not-reached Skills$/m);
  assert.match(markdown, /^### Changed routes$/m);
  assert.match(markdown, /^### Added cyclic components$/m);
  assert.ok(
    markdown.indexOf("## Semantic Diff") <
      markdown.indexOf("## Skill Discovery Changes"),
  );
  assert.ok(
    markdown.indexOf("## Skill Discovery Changes") <
      markdown.indexOf("## Security Posture"),
  );
});

test("formatCiReport renders a stable no-change Skill Discovery section", () => {
  const markdown = formatCiReport(sampleReport(), "markdown");
  const discoverySection = markdown.slice(
    markdown.indexOf("## Skill Discovery Changes"),
    markdown.indexOf("## Security Posture"),
  );

  assert.match(discoverySection, /^## Skill Discovery Changes$/m);
  assert.match(discoverySection, /- No Skill Discovery topology changes\./);
  assert.doesNotMatch(
    discoverySection,
    /^### (?:Added|Removed|Newly|Resolved)/m,
  );
});

test("formatCiReport caps Skill Discovery detail lists", () => {
  const report = sampleReport();
  report.skillDiscovery.publishedEntrypoints.added = Array.from(
    { length: 12 },
    (_, index) => ({
      id: `skill.${index}`,
      path: `skills/${index}/SKILL.md`,
    }),
  );
  report.skillDiscovery.summary.publishedEntrypointCountDelta = 12;

  const markdown = formatCiReport(report, "markdown");

  assert.match(markdown, /- 2 more not shown; see JSON for the full list\./);
  assert.doesNotMatch(markdown, /skill\.10 \(/);
  assert.equal(report.skillDiscovery.publishedEntrypoints.added.length, 12);
});

test("formatCiReport caps policy matches without truncating JSON", () => {
  const discovery = neutralSkillDiscoveryDiff();
  discovery.adoption = {
    from: "adopted",
    to: "adopted",
    changed: false,
  };
  discovery.coverage = {
    from: "authoritative",
    to: "authoritative",
    changed: false,
  };
  discovery.reachability.newlyNotReached = Array.from(
    { length: 12 },
    (_, index) => ({
      id: `skill.${index}`,
      path: `skills/${index}/SKILL.md`,
    }),
  );
  const report = buildCiReportFromDiff(completeDiffReport(discovery), {
    from: "warn",
    to: "warn",
  });

  const markdown = formatCiReport(report, "markdown");
  const json = JSON.parse(formatCiReport(report, "json")) as CiReport;

  assert.match(markdown, /^### CI review policy matches$/m);
  assert.match(markdown, /- 2 more not shown; see JSON for the full list\./);
  assert.equal(report.skillDiscoveryPolicy.matches.length, 12);
  assert.equal(json.skillDiscoveryPolicy.matches.length, 12);
});

test("formatCiReport renders finding risk classes when present", () => {
  const report = sampleReport();
  report.diff.findings.added[0] = {
    id: "SEC-LITERAL-SECRET",
    severity: "high",
    riskClass: "violation",
    title: "Literal credential-like value appears in repository text",
    evidence: {
      path: "skills/demo/SKILL.md",
      startLine: 4,
    },
  };

  const markdown = formatCiReport(report, "markdown");

  assert.match(
    markdown,
    /- HIGH \[violation\] `SEC-LITERAL-SECRET` `skills\/demo\/SKILL\.md:L4`/,
  );
});

test("ci report policy fails new high finding even when high/critical net delta is zero", () => {
  const report = policyDiffReport({
    addedFindings: [finding("MAINT-NEW-HIGH", "high")],
    summary: {
      findingsDelta: 0,
      highOrCriticalFindingsDelta: 0,
    },
  });

  assert.equal(determineCiReportStatus(report), "fail");
});

test("ci report policy fails new critical finding", () => {
  const report = policyDiffReport({
    addedFindings: [finding("SEC-NEW-CRITICAL", "critical")],
  });

  assert.equal(determineCiReportStatus(report), "fail");
});

test("ci report policy fails new unresolved required edge", () => {
  const report = policyDiffReport({
    newUnresolvedEdges: [
      {
        source: "skills/demo/SKILL.md",
        target: "docs/required.md",
        kind: "requires",
      },
    ],
  });

  assert.equal(determineCiReportStatus(report), "fail");
});

test("ci report policy does not fail unresolved optional edge", () => {
  const report = policyDiffReport({
    newUnresolvedEdges: [
      {
        source: "skills/demo/SKILL.md",
        target: "docs/optional.md",
        kind: "optional",
      },
    ],
  });

  assert.equal(determineCiReportStatus(report), "pass");
});

test("ci report policy does not warn on total asset decrease alone", () => {
  const report = policyDiffReport({
    summary: {
      totalAssetsDelta: -3,
    },
  });

  assert.equal(determineCiReportStatus(report), "pass");
});

test("ci report policy passes readiness check changes when visible signals improve", () => {
  const report = policyDiffReport({
    summary: {
      readinessScoreDelta: 91,
      ownershipCoverageDelta: 82,
      findingsDelta: -158,
      highOrCriticalFindingsDelta: 0,
    },
    checkChanges: [
      {
        id: "workflow.required_context",
        title: "Required context",
        fromStatus: "fail",
        toStatus: "pass",
        fromSeverity: "error",
        toSeverity: "info",
        summaryChanged: true,
      },
    ],
  });

  assert.equal(determineCiReportStatus(report), "pass");
});

test("ci report policy warns on ownership coverage decrease", () => {
  const report = policyDiffReport({
    summary: {
      ownershipCoverageDelta: -1,
    },
  });

  assert.equal(determineCiReportStatus(report), "warn");
});

test("ci report policy warns on graph resolution decrease", () => {
  const report = policyDiffReport({
    summary: {
      graphResolutionDelta: -1,
    },
  });

  assert.equal(determineCiReportStatus(report), "warn");
});

test("ci report policy warns on finding increase", () => {
  const report = policyDiffReport({
    summary: {
      findingsDelta: 1,
    },
  });

  assert.equal(determineCiReportStatus(report), "warn");
});

test("ci report policy warns on readiness score decrease", () => {
  const report = policyDiffReport({
    summary: {
      readinessScoreDelta: -1,
    },
  });

  assert.equal(determineCiReportStatus(report), "warn");
});

test("ci report policy warns when readiness level becomes worse without a score delta", () => {
  const report = policyDiffReport({});
  report.from.readinessLevel = "ready";
  report.to.readinessLevel = "not_ready";
  report.summary.readinessLevelChanged = true;

  assert.equal(determineCiReportStatus(report), "warn");
});

test("ci report policy warns when a passing readiness check becomes failing or error", () => {
  const report = policyDiffReport({
    checkChanges: [
      {
        id: "diagnostics.errors",
        title: "Error diagnostics",
        fromStatus: "pass",
        toStatus: "fail",
        fromSeverity: "info",
        toSeverity: "error",
        summaryChanged: true,
      },
    ],
  });

  assert.equal(determineCiReportStatus(report), "warn");
});

test("ci report policy warns when a new blocking readiness check appears", () => {
  const report = policyDiffReport({
    checkChanges: [
      {
        id: "new.blocking_check",
        title: "New blocking check",
        fromStatus: "absent",
        toStatus: "fail",
        fromSeverity: "absent",
        toSeverity: "error",
        summaryChanged: true,
      },
    ],
  });

  assert.equal(determineCiReportStatus(report), "warn");
});

test("ci-report failure threshold covers every PASS/WARN/FAIL combination", () => {
  assert.equal(ciReportStatusMeets("pass", "fail"), false);
  assert.equal(ciReportStatusMeets("warn", "fail"), false);
  assert.equal(ciReportStatusMeets("fail", "fail"), true);
  assert.equal(ciReportStatusMeets("pass", "warn"), false);
  assert.equal(ciReportStatusMeets("warn", "warn"), true);
  assert.equal(ciReportStatusMeets("fail", "warn"), true);
});

test("ci report policy warns on a newly blocking inspection-coverage issue", () => {
  const report = policyDiffReport({});
  report.inspectionCoverage = {
    schemaVersion: "renma.inspection-coverage-diff.v1",
    from: {
      expectedPathCount: 1,
      inspectedPathCount: 1,
      blockingIssueCount: 0,
    },
    to: {
      expectedPathCount: 1,
      inspectedPathCount: 0,
      blockingIssueCount: 1,
    },
    regressions: [
      {
        path: "skills/payment/SKILL.md",
        fromState: "parsed",
        toState: "symlink",
        scope: "exact",
        previouslyInspectedPaths: ["skills/payment/SKILL.md"],
        classification: {
          kind: "skill",
          scope: "independent",
          matchedRule: "skill-entrypoint",
          reasonCode: "under-canonical-skill-root",
          reason: "Canonical Skill entrypoint.",
        },
        strictBlocking: true,
      },
    ],
    resolvedIssues: [],
  };

  assert.equal(determineCiReportStatus(report), "warn");
});

test("CI status composition keeps fail dominant and Discovery warn-only", () => {
  assert.equal(composeCiReportStatus("fail", "warn"), "fail");
  assert.equal(composeCiReportStatus("warn", "warn"), "warn");
  assert.equal(composeCiReportStatus("pass", "warn"), "warn");
  assert.equal(composeCiReportStatus("pass", "pass"), "pass");
  assert.equal(composeCiReportStatus("pass", "pass", "fail"), "fail");
  assert.equal(composeCiReportStatus("pass", "pass", "warn"), "warn");
  assert.equal(composeCiReportStatus("fail", "pass", "pass"), "fail");
});

test("each CI gate retains its status precedence when combined with other gates", () => {
  type Outcome = "pass" | "warn" | "fail";
  type GateOutcomes = [Outcome, Outcome, Outcome, Outcome, Outcome, Outcome];
  for (let gate = 0; gate < 6; gate += 1) {
    const failures: GateOutcomes = [
      "warn",
      "warn",
      "warn",
      "warn",
      "warn",
      "warn",
    ];
    failures[gate] = "fail";
    assert.equal(
      composeCiReportStatus("pass", "warn", ...failures),
      "fail",
      `gate ${gate} must dominate warnings`,
    );

    const warnings: GateOutcomes = [
      "pass",
      "pass",
      "pass",
      "pass",
      "pass",
      "pass",
    ];
    warnings[gate] = "warn";
    assert.equal(
      composeCiReportStatus("pass", "pass", ...warnings),
      "warn",
      `gate ${gate} must request review`,
    );
    assert.equal(
      composeCiReportStatus("fail", "pass", ...warnings),
      "fail",
      `gate ${gate} must not clear an existing failure`,
    );
  }
});

test("default security policy gate fails relaxation and rejects remediation praise", () => {
  const compatible = policyDiffReport({
    summary: { findingsDelta: -2, highOrCriticalFindingsDelta: -2 },
  });
  compatible.findings.removed = [
    finding("SEC-INSTRUCTION-VIOLATES-POLICY", "high", "violation"),
    finding("SEC-INSTRUCTION-VIOLATES-POLICY", "high", "violation"),
  ];
  compatible.security.policyTransitions = [
    securityPolicyTransition("networkAllowed", false, true),
    securityPolicyTransition("externalUploadAllowed", false, true),
  ];

  const report = buildCiReportFromDiff({
    ...compatible,
    discovery: neutralSkillDiscoveryDiff(),
  });
  const markdown = formatCiReport(report, "markdown");
  const visible = markdown.slice(0, markdown.indexOf("<details>"));

  assert.equal(report.status, "fail");
  assert.equal(report.securityPolicy.configured.effective, "fail");
  assert.equal(report.securityPolicy.outcome, "fail");
  assert.deepEqual(
    report.securityPolicy.matches.map((match) => match.id),
    [
      SECURITY_POLICY_CI_MATCH_IDS.NETWORK_RELAXED,
      SECURITY_POLICY_CI_MATCH_IDS.EXTERNAL_UPLOAD_RELAXED,
    ],
  );
  assert.ok(!report.notes.some((note) => note === "Scan findings decreased."));
  assert.ok(
    report.notes.some((note) =>
      note.includes("not treated as verified remediation"),
    ),
  );
  assert.match(
    visible,
    /- Status: FAIL — blocking repository-governance regression detected/,
  );
  assert.match(visible, /^## Security Policy Relaxation$/m);
  assert.match(visible, /explicit human security review required/);
  assert.match(
    visible,
    /skill\.ops\.deploy[\s\S]*networkAllowed false -> true[\s\S]*externalUploadAllowed false -> true/,
  );
  assert.doesNotMatch(visible, /(?:^|\n)- Scan findings decreased\.(?:\n|$)/);
});

test("security policy gate honors warn off and stricter fail-to-off resolution", () => {
  const compatible = policyDiffReport({ summary: { findingsDelta: -1 } });
  compatible.security.policyTransitions = [
    securityPolicyTransition("networkAllowed", false, true),
  ];
  const complete = {
    ...compatible,
    discovery: neutralSkillDiscoveryDiff(),
  };

  const warned = buildCiReportFromDiff(
    complete,
    { from: "off", to: "off" },
    { from: "warn", to: "warn" },
  );
  const disabled = buildCiReportFromDiff(
    complete,
    { from: "off", to: "off" },
    { from: "off", to: "off" },
  );
  const bypassAttempt = buildCiReportFromDiff(
    complete,
    { from: "off", to: "off" },
    { from: "fail", to: "off" },
  );

  assert.equal(warned.status, "warn");
  assert.equal(warned.securityPolicy.outcome, "warn");
  assert.equal(disabled.status, "pass");
  assert.equal(disabled.securityPolicy.outcome, "pass");
  assert.equal(disabled.securityPolicy.matchCount, 1);
  assert.ok(!disabled.notes.includes("Scan findings decreased."));
  assert.ok(
    disabled.notes.some((note) =>
      note.includes("not treated as verified remediation"),
    ),
  );
  const disabledMarkdown = formatCiReport(disabled, "markdown");
  assert.match(disabledMarkdown, /Security policy relaxation: GATE OFF/);
  assert.match(disabledMarkdown, /CI status effect: none — gate disabled/);
  assert.doesNotMatch(disabledMarkdown, /Security policy relaxation: PASS/);
  assert.doesNotMatch(
    disabledMarkdown.split("## Status Reasons")[1]!.split("\n## ")[0]!,
    /Security Policy Relaxation/,
  );
  for (const [report, status] of [
    [warned, "WARN"],
    [bypassAttempt, "FAIL"],
  ] as const) {
    const reasons = formatCiReport(report, "markdown")
      .split("## Status Reasons")[1]!
      .split("\n## ")[0]!;
    assert.ok(reasons.includes(`**${status}**: Security Policy Relaxation`));
    assert.ok(reasons.includes(report.securityPolicy.matches[0]!.id));
  }
  assert.equal(bypassAttempt.status, "fail");
  assert.deepEqual(bypassAttempt.securityPolicy.configured, {
    from: "fail",
    to: "off",
    effective: "fail",
  });
});

test("ci report policy inventory counts do not change CI status", () => {
  const report = policyDiffReport({});
  const fromInventory = policyInventory({ totalPolicyAssets: 1 });
  const toInventory = targetSecurityPolicyInventory();
  report.from.securityPolicyInventory = fromInventory;
  report.to.securityPolicyInventory = toInventory;
  report.security = buildSecurityDiffSummary({
    addedFindings: [],
    removedFindings: [],
    fromPolicyInventory: fromInventory,
    toPolicyInventory: toInventory,
  });

  assert.equal(determineCiReportStatus(report), "pass");
});

test("ci report policy fails blocking Context Lens diagnostics", () => {
  const report = policyDiffReport({});
  report.to.contextLens = {
    ...zeroContextLensSummary(),
    detected: true,
    totalLensCount: 1,
    invalidLensCount: 1,
    diagnosticCounts: {
      error: 1,
      warning: 0,
      info: 0,
    },
  };

  assert.equal(determineCiReportStatus(report), "fail");
});

test("buildCiReportFromDiff is pure, deterministic, and keeps Discovery outside nested diff", () => {
  const complete = completeDiffReport(representativeSkillDiscoveryDiff());
  const before = JSON.stringify(complete);

  const first = buildCiReportFromDiff(complete);
  const second = buildCiReportFromDiff(complete);

  assert.equal(JSON.stringify(complete), before);
  assert.deepEqual(first, second);
  assert.deepEqual(first.skillDiscovery, complete.discovery);
  assert.equal(first.skillDiscovery, complete.discovery);
  assert.deepEqual(first.skillDiscoveryPolicy, {
    schemaVersion: "renma.skill-discovery-ci-policy.v1",
    configured: {
      from: "off",
      to: "off",
      effective: "off",
    },
    outcome: "pass",
    matchCount: 0,
    matches: [],
  });
  assert.deepEqual(first.securityPolicy, {
    schemaVersion: "renma.security-policy-ci-policy.v1",
    configured: {
      from: "fail",
      to: "fail",
      effective: "fail",
    },
    outcome: "pass",
    matchCount: 0,
    matches: [],
  });
  assert.equal("discovery" in first.diff, false);
  assert.equal(first.status, determineCiReportStatus(first.diff));
});

test("enabled Discovery policy upgrades pass to warn with one review note", () => {
  const discovery = neutralSkillDiscoveryDiff();
  discovery.adoption = {
    from: "adopted",
    to: "incomplete",
    changed: true,
  };

  const report = buildCiReportFromDiff(completeDiffReport(discovery), {
    from: "off",
    to: "warn",
  });
  const markdown = formatCiReport(report, "markdown");

  assert.equal(report.status, "warn");
  assert.equal(report.skillDiscoveryPolicy.outcome, "warn");
  assert.equal(report.skillDiscoveryPolicy.matchCount, 1);
  assert.equal(
    report.skillDiscoveryPolicy.matches[0]?.id,
    SKILL_DISCOVERY_CI_POLICY_MATCH_IDS.ADOPTION_INCOMPLETE,
  );
  assert.deepEqual(report.notes, [
    "Skill Discovery CI review policy matched 1 change.",
  ]);
  assert.equal("discovery" in report.diff, false);
  assert.match(markdown, /- CI review policy: off -> warn/);
  assert.match(markdown, /- Effective CI review policy: warn/);
  assert.match(
    markdown,
    /- Policy outcome: WARN — review requested; Discovery alone never produces FAIL\. WARN exits 1 with --fail-on-status warn, otherwise 0\./,
  );
  assert.match(
    markdown.slice(0, markdown.indexOf("<details>")),
    /- Changes: Skill Discovery ~1; Skill Discovery policy matches \+1/,
  );
  assert.match(markdown, /^### CI review policy matches$/m);
  assert.match(
    markdown,
    /skill_discovery_ci\.adoption_incomplete: adopted -> incomplete/,
  );
  assert.doesNotMatch(markdown, /No CI report regressions detected/);
});

test("existing fail remains dominant when Discovery policy warns", () => {
  const compatible = policyDiffReport({
    addedFindings: [finding("SEC-NEW-CRITICAL", "critical", "violation")],
  });
  const discovery = neutralSkillDiscoveryDiff();
  discovery.adoption = {
    from: "adopted",
    to: "incomplete",
    changed: true,
  };

  const report = buildCiReportFromDiff(
    { ...compatible, discovery },
    { from: "warn", to: "warn" },
  );

  assert.equal(report.status, "fail");
  assert.ok(
    report.notes.includes("Review new high or critical findings before merge."),
  );
  assert.ok(
    report.notes.includes("Skill Discovery CI review policy matched 1 change."),
  );
});

test("existing warn and Discovery warn retain both independent reasons", () => {
  const compatible = policyDiffReport({
    summary: {
      readinessScoreDelta: -1,
    },
  });
  const discovery = neutralSkillDiscoveryDiff();
  discovery.adoption = {
    from: "adopted",
    to: "incomplete",
    changed: true,
  };

  const report = buildCiReportFromDiff(
    { ...compatible, discovery },
    { from: "warn", to: "warn" },
  );

  assert.equal(report.status, "warn");
  assert.deepEqual(report.notes, [
    "Readiness score decreased.",
    "Skill Discovery CI review policy matched 1 change.",
  ]);
});

test("a route becoming unresolved and unusable remains one neutral changed route", () => {
  const discovery = representativeSkillDiscoveryDiff();
  discovery.adoption = {
    from: "adopted",
    to: "adopted",
    changed: false,
  };
  discovery.coverage = {
    from: "authoritative",
    to: "authoritative",
    changed: false,
  };
  discovery.publishedEntrypoints.added = [];
  discovery.reachability.newlyReachable = [];
  discovery.reachability.newlyNotReached = [];
  discovery.cycles.added = [];
  const report = buildCiReportFromDiff({
    ...policyDiffReport({}),
    discovery,
  });

  assert.equal(report.skillDiscovery.routes.changed.length, 1);
  assert.deepEqual(report.skillDiscovery.routes.changed[0]?.identity, {
    sourcePath: "skills/entry/SKILL.md",
    normalizedTarget: "skill.target",
  });
  assert.equal(report.status, "pass");
  assert.deepEqual(report.notes, ["No CI report regressions detected."]);
  assert.equal("discovery" in report.diff, false);
});

test("existing blocking policy still fails when Discovery changes", () => {
  const compatible = policyDiffReport({
    addedFindings: [finding("SEC-NEW-CRITICAL", "critical", "violation")],
    summary: {
      findingsDelta: 1,
      highOrCriticalFindingsDelta: 1,
    },
  });
  const report = buildCiReportFromDiff({
    ...compatible,
    discovery: representativeSkillDiscoveryDiff(),
  });

  assert.equal(report.status, "fail");
  assert.ok(
    report.notes.includes("Review new high or critical findings before merge."),
  );
  assert.ok(!report.notes.some((note) => /Discovery/i.test(note)));
  assert.equal("discovery" in report.diff, false);
});

test("CI status and notes are invariant under arbitrary Discovery-only changes", () => {
  const compatible = sampleReport().diff;

  fc.assert(
    fc.property(
      fc.boolean(),
      fc.integer({ min: -100, max: 100 }),
      fc.integer({ min: 0, max: 20 }),
      (changed, delta, itemCount) => {
        const firstDiscovery = neutralSkillDiscoveryDiff();
        const secondDiscovery = neutralSkillDiscoveryDiff();
        secondDiscovery.adoption = {
          from: "partial",
          to: changed ? "adopted" : "partial",
          changed,
        };
        secondDiscovery.coverage = {
          from: "descriptive",
          to: changed ? "authoritative" : "descriptive",
          changed,
        };
        secondDiscovery.summary.reachableSkillCountDelta = delta;
        secondDiscovery.reachability.newlyNotReached = Array.from(
          { length: itemCount },
          (_, index) => ({
            id: `skill.${index}`,
            path: `skills/${index}/SKILL.md`,
          }),
        );

        const first = buildCiReportFromDiff({
          ...compatible,
          discovery: firstDiscovery,
        });
        const second = buildCiReportFromDiff({
          ...compatible,
          discovery: secondDiscovery,
        });

        assert.equal(first.status, second.status);
        assert.deepEqual(first.notes, second.notes);
        assert.equal("discovery" in first.diff, false);
        assert.equal("discovery" in second.diff, false);
      },
    ),
    { seed: 232, numRuns: 100 },
  );
});

test("representative CI report matches the public JSON golden", async () => {
  const report = buildCiReportFromDiff(
    completeDiffReport(representativeSkillDiscoveryDiff()),
    { from: "off", to: "warn" },
  );
  const golden = await readFile(
    join(process.cwd(), "test/fixtures/ci-report.golden"),
    "utf8",
  );
  const json = formatCiReport(report, "json");

  assert.equal(json, golden);
  assert.equal(
    report.skillDiscovery.schemaVersion,
    "renma.skill-discovery-diff.v1",
  );
  assert.equal(
    report.skillDiscoveryPolicy.schemaVersion,
    "renma.skill-discovery-ci-policy.v1",
  );
  assert.equal(report.status, "warn");
  assert.equal("discovery" in report.diff, false);
  assert.doesNotMatch(
    JSON.stringify(report.skillDiscoveryPolicy),
    /diagnostics|declarationIndex|startLine|endLine|snippet|renma-diff-|configPath|skillDiscovery/,
  );
});

test("a benign content-only Git edit is visible while CI remains PASS", async () => {
  const repo = await createContentIdentityRepo(
    "The local review record includes one additional benign prose note.",
  );
  try {
    const report = await ciReport(repo, { fromRef: "base", toRef: "HEAD" });
    const markdown = formatCiReport(report, "markdown");

    assert.equal(report.status, "pass");
    assert.equal(report.summary.contentChangedAssets, 1);
    assert.equal(report.diff.catalog.changedAssets.length, 1);
    assert.equal(report.diff.catalog.changedAssets[0]?.contentChanged, true);
    assert.deepEqual(report.diff.catalog.changedAssets[0]?.changedFields, []);
    assert.equal(report.diff.findings.added.length, 0);
    assert.match(markdown, /- Status: PASS/u);
    assert.match(markdown, /- Content changes: 1/u);
    assert.doesNotMatch(markdown, /Changed assets: 0/u);
  } finally {
    await rm(repo, { force: true, recursive: true });
  }
});

test("ci report keeps an owner-covered Skill, resolved edge, and fail-closed policy PASS", async () => {
  const repo = await createGovernanceVisibilityRepo();
  try {
    const report = await ciReport(repo, { fromRef: "base", toRef: "HEAD" });
    const markdown = formatCiReport(report, "markdown");
    const json = JSON.parse(formatCiReport(report, "json")) as CiReport;

    assert.equal(report.status, "pass");
    assert.equal(report.from.readinessScore, 100);
    assert.equal(report.to.readinessScore, 100);
    assert.deepEqual(report.from.ownership, {
      ownedAssets: 1,
      eligibleAssets: 1,
      coveragePercent: 100,
    });
    assert.deepEqual(report.to.ownership, {
      ownedAssets: 2,
      eligibleAssets: 2,
      coveragePercent: 100,
    });
    assert.equal(report.skillDiscoveryPolicy.configured.effective, "off");
    assert.equal(report.skillDiscoveryPolicy.outcome, "pass");
    const addedSkillPolicy = json.diff.security.policyChanges.find(
      (change) => change.asset.id === "skill.repository.contribute-skill",
    );
    assert.ok(addedSkillPolicy);
    assert.equal(addedSkillPolicy.before, null);
    assert.equal(addedSkillPolicy.after?.networkAllowed, false);
    assert.equal(
      addedSkillPolicy.fields.find((field) => field.field === "networkAllowed")
        ?.provenance.mode,
      "direct",
    );
    assert.equal(JSON.stringify(json.diff.security).includes("sha256:"), false);
    assert.match(
      markdown,
      /- Ownership: 1\/1 \(100%\) -> 2\/2 \(100%\) \(\+0 pp\)/,
    );
    assert.match(
      markdown,
      /- `skill\.repository\.contribute-skill`[\s\S]* {2}- Path: `skills\/repository\/contribute-skill\/SKILL\.md`[\s\S]* {2}- Kind: skill[\s\S]* {2}- Status: stable[\s\S]* {2}- Declared owner: qe-platform[\s\S]* {2}- Effective owner: qe-platform/,
    );
    assert.match(
      markdown,
      /`skill\.repository\.contribute-skill` --requires--> `context\.repository\.authoring-standards` \(resolved\)/,
    );
    assert.match(
      markdown,
      /- `assets\.minimum_inventory`: pass\/info -> pass\/info; summary changed: yes/,
    );
    assert.match(markdown, /- Network denied: \+1/);
    assert.match(markdown, /- Upload denied: \+1/);
    assert.match(markdown, /- Secrets denied: \+1/);
    assert.match(markdown, /- Human approval required: \+1/);
    assert.match(markdown, /- Forbidden inputs: \+1/);
    assert.equal(json.diff.catalog.addedAssets.length, 1);
    assert.equal(
      json.diff.catalog.addedAssets[0]?.declaredOwner,
      "qe-platform",
    );
    assert.equal(
      json.diff.catalog.addedAssets[0]?.effectiveOwner,
      "qe-platform",
    );
    assert.equal(json.diff.graph.addedEdges.length, 1);
    assert.ok(json.diff.readiness.checkChanges.length > 0);
    assert.equal(json.status, "pass");
  } finally {
    await rm(repo, { force: true, recursive: true });
  }
});

test("ci report fails when denied instructions disappear only because policy is relaxed", async () => {
  const fixture = await createSecurityPolicyTransitionRepo("relax-policy");
  try {
    assert.ok(fixture.baselineViolationCount > 0);
    const report = await ciReport(fixture.repo, {
      fromRef: "base",
      toRef: "HEAD",
    });
    const command = await withCapturedStdout(() =>
      runCiReportCommand(fixture.repo, {
        fromRef: "base",
        toRef: "HEAD",
        format: "markdown",
      }),
    );
    const visible = command.stdout.slice(
      0,
      command.stdout.indexOf("<details>"),
    );

    assert.equal(report.status, "fail");
    assert.equal(command.code, 1);
    assert.ok(report.summary.findingsDelta < 0);
    assert.equal(report.securityPolicy.outcome, "fail");
    assert.deepEqual(
      report.securityPolicy.matches.map((match) => match.id),
      [
        SECURITY_POLICY_CI_MATCH_IDS.NETWORK_RELAXED,
        SECURITY_POLICY_CI_MATCH_IDS.EXTERNAL_UPLOAD_RELAXED,
      ],
    );
    assert.ok(
      report.diff.findings.removed.some(
        (finding) =>
          finding.id === "SEC-INSTRUCTION-VIOLATES-POLICY" &&
          finding.severity === "high",
      ),
    );
    assert.match(visible, /^## Security Policy Relaxation$/m);
    assert.match(visible, /networkAllowed false -> true/);
    assert.match(visible, /externalUploadAllowed false -> true/);
    assert.match(visible, /not treated as verified remediation/);
    assert.doesNotMatch(visible, /(?:^|\n)- Scan findings decreased\.(?:\n|$)/);
  } finally {
    await rm(fixture.repo, { force: true, recursive: true });
  }
});

test("ci report blocks approved network destination expansion that silences a finding", async () => {
  const fixture = await createDestinationPolicyRelaxationRepo("network");
  try {
    assert.ok(
      fixture.baselineFindingIds.includes("SEC-UNAPPROVED-NETWORK-DESTINATION"),
    );
    const report = await ciReport(fixture.repo, {
      fromRef: "base",
      toRef: "HEAD",
    });
    const command = await withCapturedStdout(() =>
      runCiReportCommand(fixture.repo, {
        fromRef: "base",
        toRef: "HEAD",
        format: "markdown",
      }),
    );
    const visible = command.stdout.slice(
      0,
      command.stdout.indexOf("<details>"),
    );

    assert.equal(report.status, "fail");
    assert.equal(command.code, 1);
    assert.ok(report.summary.findingsDelta < 0);
    assert.ok(
      report.diff.findings.removed.some(
        (finding) => finding.id === "SEC-UNAPPROVED-NETWORK-DESTINATION",
      ),
    );
    assert.deepEqual(report.securityPolicy.matches, [
      {
        kind: "list",
        id: SECURITY_POLICY_CI_MATCH_IDS.APPROVED_NETWORK_DESTINATION_ADDED,
        summary: "Effective approved network destinations were expanded.",
        asset: {
          id: "skill.ops.telemetry",
          path: "skills/ops/telemetry/SKILL.md",
          kind: "skill",
        },
        property: "approvedNetworkDestinations",
        direction: "allowed_value_added",
        addedValues: ["telemetry.vendor.io"],
        provenance: {
          mode: "direct",
          sources: [
            {
              type: "asset",
              id: "skill.ops.telemetry",
              path: "skills/ops/telemetry/SKILL.md",
            },
          ],
        },
      },
    ]);
    assert.match(
      visible,
      /skill\.ops\.telemetry[\s\S]*approvedNetworkDestinations[\s\S]*telemetry\.vendor\.io/,
    );
    assert.match(visible, /not treated as verified remediation/);
    assert.doesNotMatch(visible, /(?:^|\n)- Scan findings decreased\.(?:\n|$)/);
  } finally {
    await rm(fixture.repo, { force: true, recursive: true });
  }
});

test("ci report blocks approved upload destination expansion that silences a finding", async () => {
  const fixture = await createDestinationPolicyRelaxationRepo("upload");
  try {
    assert.ok(
      fixture.baselineFindingIds.includes("SEC-UNAPPROVED-UPLOAD-DESTINATION"),
    );
    const report = await ciReport(fixture.repo, {
      fromRef: "base",
      toRef: "HEAD",
    });
    const command = await withCapturedStdout(() =>
      runCiReportCommand(fixture.repo, {
        fromRef: "base",
        toRef: "HEAD",
        format: "markdown",
      }),
    );
    const visible = command.stdout.slice(
      0,
      command.stdout.indexOf("<details>"),
    );

    assert.equal(report.status, "fail");
    assert.equal(command.code, 1);
    assert.ok(report.summary.findingsDelta < 0);
    assert.ok(
      report.diff.findings.removed.some(
        (finding) => finding.id === "SEC-UNAPPROVED-UPLOAD-DESTINATION",
      ),
    );
    assert.equal(report.securityPolicy.matchCount, 1);
    const match = report.securityPolicy.matches[0]!;
    assert.equal(
      match.id,
      SECURITY_POLICY_CI_MATCH_IDS.APPROVED_UPLOAD_DESTINATION_ADDED,
    );
    assert.equal(match.property, "approvedUploadDestinations");
    assert.equal(match.kind, "list");
    if (match.kind !== "list" || match.direction !== "allowed_value_added") {
      assert.fail("expected an added allowed-value match");
    }
    assert.deepEqual(match.addedValues, ["uploads.vendor.io"]);
    assert.match(
      visible,
      /skill\.ops\.telemetry[\s\S]*approvedUploadDestinations[\s\S]*uploads\.vendor\.io/,
    );
    assert.match(visible, /not treated as verified remediation/);
    assert.doesNotMatch(visible, /(?:^|\n)- Scan findings decreased\.(?:\n|$)/);
  } finally {
    await rm(fixture.repo, { force: true, recursive: true });
  }
});

test("removing contradictory instructions without relaxing policy remains valid remediation", async () => {
  const fixture = await createSecurityPolicyTransitionRepo("fix-instruction");
  try {
    assert.ok(fixture.baselineViolationCount > 0);
    const report = await ciReport(fixture.repo, {
      fromRef: "base",
      toRef: "HEAD",
    });
    const markdown = formatCiReport(report, "markdown");

    assert.equal(report.status, "pass");
    assert.equal(report.securityPolicy.outcome, "pass");
    assert.equal(report.securityPolicy.matchCount, 0);
    assert.deepEqual(report.diff.security.policyTransitions, []);
    assert.ok(report.summary.findingsDelta < 0);
    assert.ok(report.notes.includes("Scan findings decreased."));
    assert.doesNotMatch(markdown, /^## Security Policy Relaxation$/m);
  } finally {
    await rm(fixture.repo, { force: true, recursive: true });
  }
});

test("ci report retains evidence for a high finding suppressed on both refs", async () => {
  const repo = await createSuppressedFindingRepo();
  try {
    const headScan = await scan(repo, { format: "json" });
    const report = await ciReport(repo, { fromRef: "base", toRef: "HEAD" });
    const markdown = formatCiReport(report, "markdown");
    const json = formatCiReport(report, "json");

    assert.equal(headScan.scannedFileCount, 1);
    assert.ok(
      !headScan.findings.some((finding) => finding.id === "SEC-LITERAL-SECRET"),
    );
    assert.ok(
      headScan.suppressedFindings.some(
        (item) => item.finding.id === "SEC-LITERAL-SECRET",
      ),
    );
    assert.ok(
      !report.diff.findings.added.some(
        (finding) => finding.id === "SEC-LITERAL-SECRET",
      ),
    );
    assert.equal(report.summary.findingsDelta, 0);
    assert.equal(report.summary.highOrCriticalFindingsDelta, 0);
    assert.notEqual(report.status, "fail");
    assert.equal("discovery" in report.diff, false);
    assert.equal(
      "discovery" in
        (JSON.parse(json) as { diff: Record<string, unknown> }).diff,
      false,
    );
    assert.match(markdown, /^## Skill Discovery Changes$/m);
    assert.match(markdown, /SEC-LITERAL-SECRET/);
    assert.match(json, /SEC-LITERAL-SECRET/);
  } finally {
    await rm(repo, { force: true, recursive: true });
  }
});

test("ci report collects and prepares each archived ref exactly once", async () => {
  const diffSource = await readFile(
    join(process.cwd(), "src/commands/diff.ts"),
    "utf8",
  );
  assert.equal(
    [...diffSource.matchAll(/\bcollectRepositorySnapshot\s*\(/gu)].length,
    1,
  );
  const repo = await createSuppressedFindingRepo();
  const counts = {
    from: instrumentationCounts(),
    to: instrumentationCounts(),
  };
  try {
    const report = await ciReport(repo, {
      fromRef: "base",
      toRef: "HEAD",
      instrumentation: {
        from: instrumentation(counts.from),
        to: instrumentation(counts.to),
      },
    });
    const markdown = formatCiReport(report, "markdown");
    const json = JSON.parse(formatCiReport(report, "json")) as CiReport;
    const command = await withCapturedStdout(() =>
      runCiReportCommand(repo, {
        fromRef: "base",
        toRef: "HEAD",
        format: "json",
      }),
    );
    const commandJson = JSON.parse(command.stdout) as CiReport;

    for (const refCounts of [counts.from, counts.to]) {
      assert.equal(refCounts.discovery, 1);
      assert.equal(refCounts.parsedPaths.length, 1);
      assert.equal(
        refCounts.parsedPaths.length,
        new Set(refCounts.parsedPaths).size,
      );
      assert.equal(refCounts.projections.get("catalog"), 1);
      assert.equal(refCounts.projections.get("agent-skills"), 1);
      assert.equal(refCounts.projections.get("skill-discovery"), 1);
    }
    assert.equal(report.status, "pass");
    assert.deepEqual(report.notes, ["No CI report regressions detected."]);
    assert.equal(command.code, 0);
    assert.equal(commandJson.status, report.status);
    assert.deepEqual(commandJson.notes, report.notes);
    assert.equal("discovery" in report.diff, false);
    assert.equal("discovery" in json.diff, false);
    assert.equal("discovery" in commandJson.diff, false);
    assert.equal(
      report.skillDiscovery.schemaVersion,
      "renma.skill-discovery-diff.v1",
    );
    assert.deepEqual(report.skillDiscoveryPolicy.configured, {
      from: "off",
      to: "off",
      effective: "off",
    });
    assert.equal(
      report.skillDiscoveryPolicy.schemaVersion,
      "renma.skill-discovery-ci-policy.v1",
    );
    assert.deepEqual(report.skillDiscovery, neutralSkillDiscoveryDiff());
    assert.deepEqual(commandJson.skillDiscovery, report.skillDiscovery);
    assert.match(markdown, /^## Skill Discovery Changes$/m);
    assert.match(markdown, /- No Skill Discovery topology changes\./);
  } finally {
    await rm(repo, { force: true, recursive: true });
  }
});

test("ci report fails when target ref has blocking Context Lens diagnostics", async () => {
  const repo = await createContextLensDiagnosticRepo();
  try {
    const report = await ciReport(repo, { fromRef: "base", toRef: "HEAD" });
    const json = JSON.parse(formatCiReport(report, "json")) as CiReport;
    const command = await withCapturedStdout(() =>
      runCiReportCommand(repo, {
        fromRef: "base",
        toRef: "HEAD",
        format: "json",
      }),
    );
    const commandJson = JSON.parse(command.stdout) as CiReport;

    assert.equal(report.status, "fail");
    assert.equal(command.code, 1);
    assert.equal(json.to.contextLens?.invalidLensCount, 1);
    assert.equal(json.to.contextLens?.diagnosticCounts.error, 1);
    assert.equal(commandJson.to.contextLens?.diagnosticCounts.error, 1);
    assert.ok(
      report.notes.includes(
        "Review blocking Context Lens diagnostics before merge.",
      ),
    );
  } finally {
    await rm(repo, { force: true, recursive: true });
  }
});

function sampleReport(): CiReport {
  const targetInventory = targetSecurityPolicyInventory();
  return {
    root: "/repo",
    from: {
      ref: "main",
      scannedFileCount: 8,
      totalAssets: 10,
      readinessScore: 72,
      readinessLevel: "not_ready",
    },
    to: {
      ref: "HEAD",
      scannedFileCount: 8,
      totalAssets: 12,
      readinessScore: 80,
      readinessLevel: "needs_attention",
      securityPolicyInventory: targetInventory,
    },
    status: "fail",
    summary: {
      readinessScoreDelta: 8,
      readinessLevelChanged: true,
      totalAssetsDelta: 2,
      ownershipCoverageDelta: 1,
      graphResolutionDelta: 0,
      findingsDelta: 1,
      highOrCriticalFindingsDelta: 1,
    },
    skillDiscovery: neutralSkillDiscoveryDiff(),
    skillDiscoveryPolicy: evaluateSkillDiscoveryCiPolicy(
      neutralSkillDiscoveryDiff(),
      { from: "off", to: "off" },
    ),
    securityPolicy: evaluateSecurityPolicyCiPolicy(
      buildSecurityDiffSummary({ addedFindings: [], removedFindings: [] }),
      { from: "fail", to: "fail" },
    ),
    scanBoundaryPolicy: {
      schemaVersion: "renma.scan-boundary-ci-policy.v1",
      configured: { from: "fail", to: "fail", effective: "fail" },
      outcome: "pass",
      matchCount: 0,
      matches: [],
    },
    executableSurfacePolicy: evaluateExecutableSurfaceCiPolicy(
      buildExecutableSurfaceDiff(
        zeroExecutableSurfaceInventory(),
        zeroExecutableSurfaceInventory(),
      ),
      { from: "off", to: "off" },
    ),
    qualityPolicy: evaluateQualityPolicyCiPolicy(
      { changes: [] },
      { from: "fail", to: "fail" },
    ),
    securityPosture: {
      added: zeroSecurityPostureSummary(),
      resolved: zeroSecurityPostureSummary(),
    },
    notes: ["Review new unresolved required edges before merge."],
    diff: {
      root: "/repo",
      from: {
        ref: "main",
        scannedFileCount: 8,
        totalAssets: 10,
        readinessScore: 72,
        readinessLevel: "not_ready",
      },
      to: {
        ref: "HEAD",
        scannedFileCount: 8,
        totalAssets: 12,
        readinessScore: 80,
        readinessLevel: "needs_attention",
        securityPolicyInventory: targetInventory,
      },
      summary: {
        readinessScoreDelta: 8,
        readinessLevelChanged: true,
        totalAssetsDelta: 2,
        ownershipCoverageDelta: 1,
        graphResolutionDelta: 0,
        findingsDelta: 1,
        highOrCriticalFindingsDelta: 1,
      },
      catalog: {
        addedAssets: [],
        removedAssets: [],
        changedAssets: [],
      },
      graph: {
        addedEdges: [],
        removedEdges: [],
        newUnresolvedEdges: [
          {
            source: "skills/demo/SKILL.md",
            target: "docs/guide.md",
            kind: "requires",
          },
        ],
        resolvedEdges: [],
      },
      readiness: {
        checkChanges: [],
      },
      findings: {
        added: [
          {
            id: "MAINT-REPEATED-CODE-BLOCK",
            severity: "high",
            title: "Repeated code block",
            evidence: {
              path: "docs/guide.md",
              startLine: 12,
            },
          },
        ],
        removed: [],
        countById: [
          {
            id: "MAINT-REPEATED-CODE-BLOCK",
            from: 0,
            to: 1,
            delta: 1,
          },
        ],
      },
      security: buildSecurityDiffSummary({
        addedFindings: [
          {
            id: "MAINT-REPEATED-CODE-BLOCK",
            severity: "high",
          },
        ],
        removedFindings: [],
        toPolicyInventory: targetInventory,
      }),
    } as unknown as CiReport["diff"],
  };
}

function inventoryWithInvocation(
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

function inventoryWithInvocations(
  count: number,
  policyFingerprints: string[],
): ExecutableSurfaceInventory {
  const inventory = inventoryWithInvocation("resolved", policyFingerprints);
  const template = inventory.invocations[0]!;
  inventory.invocations = Array.from({ length: count }, (_, index) => {
    const ordinal = String(index + 1).padStart(2, "0");
    const target = `tools/run-${ordinal}.mjs`;
    return {
      ...template,
      sourcePath: `skills/demo/references/run-${ordinal}.md`,
      line: index + 1,
      snippet: `node ${target}`,
      rawTarget: target,
      normalizedTarget: target,
      governance: structuredClone(template.governance),
    };
  });
  inventory.summary = summarizeExecutableSurfaceInventory(
    inventory.surfaces,
    inventory.invocations,
  );
  return inventory;
}

function dependency(options: {
  target: string;
  resolution: ExecutableSurfaceDependency["resolution"];
  line?: number;
}): ExecutableSurfaceDependency {
  return {
    analyzer: "js-ts",
    sourcePath: "tools/check.mjs",
    line: options.line ?? 1,
    snippet: `import "./${options.target.split("/").at(-1)}"`,
    relation: "static-import",
    rawSpecifier: `./${options.target.split("/").at(-1)}`,
    normalizedTargetCandidates: [options.target],
    normalizedTarget: options.target,
    resolution: options.resolution,
    targetPathState: options.resolution === "missing" ? "absent" : "parsed",
    occurrenceOrdinal: 1,
  };
}

function completeDiffReport(discovery: CiReport["skillDiscovery"]): DiffReport {
  return {
    ...policyDiffReport({}),
    discovery,
  };
}

function neutralSkillDiscoveryDiff(): CiReport["skillDiscovery"] {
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

function representativeSkillDiscoveryDiff(): CiReport["skillDiscovery"] {
  const discovery = neutralSkillDiscoveryDiff();
  const routeFrom = {
    sourceId: "skill.entry",
    sourcePath: "skills/entry/SKILL.md",
    normalizedTarget: "skill.target",
    declarationCount: 1,
    resolution: "resolved" as const,
    candidates: [],
    resolvedTarget: {
      id: "skill.target",
      path: "skills/target/SKILL.md",
      kind: "skill",
      lifecycle: "stable",
    },
    usable: true,
    usabilityReasons: [],
  };
  const { resolvedTarget, ...routeWithoutResolvedTarget } = routeFrom;
  void resolvedTarget;
  const routeTo = {
    ...routeWithoutResolvedTarget,
    resolution: "unresolved" as const,
    usable: false,
    usabilityReasons: ["unresolved-target"] as Array<"unresolved-target">,
  };

  return {
    ...discovery,
    adoption: {
      from: "partial",
      to: "adopted",
      changed: true,
    },
    coverage: {
      from: "descriptive",
      to: "authoritative",
      changed: true,
    },
    summary: {
      ...discovery.summary,
      publishedEntrypointCountDelta: 1,
      reachableSkillCountDelta: 1,
      notReachedSkillCountDelta: 1,
      usableRouteCountDelta: -1,
      unusableRouteCountDelta: 1,
      unresolvedRouteCountDelta: 1,
      cycleComponentCountDelta: 1,
    },
    publishedEntrypoints: {
      added: [{ id: "skill.entry", path: "skills/entry/SKILL.md" }],
      removed: [],
    },
    reachability: {
      newlyReachable: [{ id: "skill.target", path: "skills/target/SKILL.md" }],
      newlyNotReached: [{ id: "skill.orphan", path: "skills/orphan/SKILL.md" }],
    },
    routes: {
      added: [],
      removed: [],
      changed: [
        {
          identity: {
            sourcePath: routeFrom.sourcePath,
            normalizedTarget: routeFrom.normalizedTarget,
          },
          changedFields: [
            "resolution",
            "resolvedTarget",
            "usable",
            "usabilityReasons",
          ],
          from: routeFrom,
          to: routeTo,
        },
      ],
    },
    cycles: {
      added: [
        {
          skillIds: ["skill.entry", "skill.target"],
          skills: [
            { id: "skill.entry", path: "skills/entry/SKILL.md" },
            { id: "skill.target", path: "skills/target/SKILL.md" },
          ],
          selfLoop: false,
        },
      ],
      resolved: [],
    },
  };
}

function targetSecurityPolicyInventory(): SecurityPolicyInventorySummary {
  return policyInventory({
    totalPolicyAssets: 5,
    assetsWithLocalPolicyMetadata: 3,
    assetsWithoutEffectivePolicy: 1,
    approvedNetworkDestinationCount: 4,
    approvedUploadDestinationCount: 2,
    referencedSecurityProfiles: 2,
    missingSecurityProfiles: 1,
  });
}

interface PolicyInventoryInput {
  totalPolicyAssets?: number | undefined;
  assetsWithLocalPolicyMetadata?: number | undefined;
  assetsWithoutEffectivePolicy?: number | undefined;
  networkDenied?: number | undefined;
  externalUploadDenied?: number | undefined;
  secretsDenied?: number | undefined;
  humanApprovalRequired?: number | undefined;
  forbiddenInputCount?: number | undefined;
  approvedNetworkDestinationCount?: number | undefined;
  approvedUploadDestinationCount?: number | undefined;
  referencedSecurityProfiles?: number | undefined;
  missingSecurityProfiles?: number | undefined;
}

function policyInventory(
  input: PolicyInventoryInput,
): SecurityPolicyInventorySummary {
  const inventory = zeroSecurityPolicyInventorySummary();
  inventory.totalPolicyAssets = input.totalPolicyAssets ?? 0;
  inventory.assetsWithLocalPolicyMetadata =
    input.assetsWithLocalPolicyMetadata ?? 0;
  inventory.assetsWithoutEffectivePolicy =
    input.assetsWithoutEffectivePolicy ?? 0;
  inventory.networkAllowed.false = input.networkDenied ?? 0;
  inventory.externalUploadAllowed.false = input.externalUploadDenied ?? 0;
  inventory.externalUploadGovernance.denied = input.externalUploadDenied ?? 0;
  inventory.externalUploadGovernance.unspecified = Math.max(
    0,
    inventory.totalPolicyAssets - inventory.externalUploadGovernance.denied,
  );
  inventory.secretsAllowed.false = input.secretsDenied ?? 0;
  inventory.humanApprovalRequired.true = input.humanApprovalRequired ?? 0;
  inventory.forbiddenInputCount = input.forbiddenInputCount ?? 0;
  inventory.approvedNetworkDestinationCount =
    input.approvedNetworkDestinationCount ?? 0;
  inventory.approvedUploadDestinationCount =
    input.approvedUploadDestinationCount ?? 0;
  inventory.securityProfiles.referenced = input.referencedSecurityProfiles ?? 0;
  inventory.securityProfiles.missing = input.missingSecurityProfiles ?? 0;
  return inventory;
}

function policyAssetChange(input: {
  id: string;
  path: string;
  kind?: "context";
  before: ReviewableEffectiveSecurityPolicy;
  after: ReviewableEffectiveSecurityPolicy;
  fields: SecurityPolicyFieldChange[];
}): SecurityPolicyAssetChange {
  return {
    asset: {
      id: input.id,
      path: input.path,
      kind: input.kind ?? "context",
    },
    before: input.before,
    after: input.after,
    fields: input.fields,
  };
}

function reviewablePolicy(
  overrides: Partial<ReviewableEffectiveSecurityPolicy>,
): ReviewableEffectiveSecurityPolicy {
  return {
    hasEffectivePolicy: true,
    policySources: ["local"],
    selectedSecurityProfile: null,
    profileChain: [],
    allowedData: [],
    forbiddenInputs: [],
    networkAllowed: null,
    externalUploadAllowed: null,
    secretsAllowed: null,
    humanApprovalRequired: null,
    approvedNetworkDestinations: [],
    approvedUploadDestinations: [],
    disallowedCommands: [],
    ...overrides,
  };
}

type ScalarPolicyField = Extract<
  SecurityPolicyFieldChange,
  { kind: "scalar" }
>["field"];
type ListPolicyField = Extract<
  SecurityPolicyFieldChange,
  { kind: "list" }
>["field"];

function scalarPolicyChange(
  field: ScalarPolicyField,
  before: boolean | null,
  after: boolean | null,
  mode: "direct" | "inherited" = "direct",
): SecurityPolicyFieldChange {
  return {
    kind: "scalar",
    field,
    before,
    after,
    provenance: testPolicyProvenance(mode),
  };
}

function securityPolicyTransition(
  property: SecurityPolicyScalarTransition["property"],
  fromState: SecurityPolicyScalarTransition["fromState"],
  toState: SecurityPolicyScalarTransition["toState"],
): SecurityPolicyScalarTransition {
  return {
    kind: "scalar",
    asset: {
      id: "skill.ops.deploy",
      path: "skills/ops/deploy/SKILL.md",
      kind: "skill",
    },
    property,
    fromState,
    toState,
    provenance: {
      mode: "direct",
      sources: [
        {
          type: "asset",
          id: "skill.ops.deploy",
          path: "skills/ops/deploy/SKILL.md",
        },
      ],
    },
  };
}

function listPolicyChange(
  field: ListPolicyField,
  added: string[],
  removed: string[],
  mode: "direct" | "inherited" = "direct",
): SecurityPolicyFieldChange {
  return {
    kind: "list",
    field,
    added,
    removed,
    provenance: testPolicyProvenance(mode),
  };
}

function testPolicyProvenance(mode: "direct" | "inherited") {
  return mode === "direct"
    ? {
        mode,
        sources: [
          {
            type: "asset" as const,
            id: "context.review",
            path: "contexts/review.md",
          },
        ],
      }
    : {
        mode,
        sources: [
          {
            type: "security_profile" as const,
            id: "shared",
            path: "renma.config.jsonc",
          },
        ],
      };
}

test("coverage regression stays WARN and --fail-on-status warn blocks it", async (t) => {
  const fixture = await RepositoryFixture.create({ testContext: t });
  await fixture.initializeGit();
  await fixture.skill("payment", {
    owner: "payments",
    status: "stable",
  });
  await fixture.git(["add", "."]);
  await fixture.git(["commit", "-m", "base"]);
  await fixture.git(["tag", "base"]);

  await rm(fixture.resolve("skills/payment/SKILL.md"));
  await fixture.write("replacement.md", "# Replacement\n");
  await symlink(
    "../../replacement.md",
    fixture.resolve("skills/payment/SKILL.md"),
  );
  await fixture.git(["add", "-A"]);
  await fixture.git(["commit", "-m", "replace Skill with symlink"]);

  const report = await ciReport(fixture.root, {
    fromRef: "base",
    toRef: "HEAD",
  });
  const command = await withCapturedStdout(() =>
    main([
      "ci-report",
      fixture.root,
      "--from",
      "base",
      "--to",
      "HEAD",
      "--format",
      "markdown",
      "--fail-on-status",
      "warn",
    ]),
  );

  assert.equal(report.status, "warn");
  assert.equal(command.code, 1);
  assert.deepEqual(
    report.diff.inspectionCoverage.regressions.map((change) => ({
      path: change.path,
      fromState: change.fromState,
      toState: change.toState,
    })),
    [
      {
        path: "skills/payment/SKILL.md",
        fromState: "parsed",
        toState: "symlink",
      },
    ],
  );
  assert.match(
    command.stdout,
    /Inspection coverage regressions:[\s\S]*skills\/payment\/SKILL\.md[\s\S]*parsed -> symlink/,
  );
});

test("ci-report rejects historical aliases in either archived endpoint", async () => {
  const repo = await createArchivedAliasConflictRepo();
  try {
    for (const [fromRef, toRef, invalidEndpoint] of [
      ["valid-profile", "conflicting-profile", "to"],
      ["conflicting-profile", "fixed-profile", "from"],
    ] as const) {
      await assert.rejects(
        ciReport(repo, { fromRef, toRef }),
        (error: unknown) =>
          error instanceof ConfigError &&
          new RegExp(
            `Unsupported configuration keys found in .*[/\\\\]${invalidEndpoint}[/\\\\]renma\\.config\\.json:`,
          ).test(error.message) &&
          /security\.profiles\.restricted/.test(error.message) &&
          /"networkAllowed" -> use "network_allowed" \(historical\)/.test(
            error.message,
          ),
      );
    }

    const command = await withCapturedConsole(() =>
      main([
        "ci-report",
        repo,
        "--from",
        "valid-profile",
        "--to",
        "conflicting-profile",
        "--format",
        "json",
      ]),
    );

    assert.equal(command.code, 2);
    assert.equal(command.stdout, "");
    assert.match(
      command.stderr,
      /Unsupported configuration keys found in .*[/\\]to[/\\]renma\.config\.json:/,
    );
    assert.match(command.stderr, /security\.profiles\.restricted/);
    assert.match(
      command.stderr,
      /"networkAllowed" -> use "network_allowed" \(historical\)/,
    );
    assert.doesNotMatch(command.stderr, /SEC-|QUAL-|strict_scan\./);
  } finally {
    await rm(repo, { force: true, recursive: true });
  }
});

test("ci-report evaluates Skill token budgets with revision-local quality configuration", async () => {
  const repo = await createQualityThresholdCiRepo();
  try {
    const report = await ciReport(repo, { fromRef: "base", toRef: "HEAD" });
    const added = report.diff.findings.added.find(
      (finding) => finding.id === "QUAL-SKILL-TOKEN-BUDGET",
    );

    assert.equal(added?.severity, "high");
    assert.equal(added?.evidence?.path, "skills/token-budget/SKILL.md");
    assert.equal(report.status, "fail");
  } finally {
    await rm(repo, { force: true, recursive: true });
  }
});

test("ci-report evaluates content token budgets with revision-local quality configuration", async () => {
  const repo = await createContentQualityThresholdCiRepo();
  try {
    const report = await ciReport(repo, { fromRef: "base", toRef: "HEAD" });
    const added = report.diff.findings.added.find(
      (finding) => finding.id === "QUAL-SUPPORT-ASSET-TOKEN-BUDGET",
    );

    assert.equal(added?.severity, "high");
    assert.equal(added?.evidence?.path, "contexts/token-budget.md");
    assert.equal(report.status, "fail");
  } finally {
    await rm(repo, { force: true, recursive: true });
  }
});

test("quality threshold relaxation fails CI and does not praise a vanished High finding", async () => {
  const repo = await createQualityRelaxationCiRepo();
  try {
    const first = await ciReport(repo, { fromRef: "base", toRef: "HEAD" });
    const second = await ciReport(repo, { fromRef: "base", toRef: "HEAD" });
    const json = formatCiReport(first, "json");
    const markdown = formatCiReport(first, "markdown");
    const visible = markdown.slice(0, markdown.indexOf("<details>"));

    assert.equal(first.status, "fail");
    assert.deepEqual(first.qualityPolicy.configured, {
      from: "fail",
      to: "off",
      effective: "fail",
    });
    assert.equal(first.qualityPolicy.outcome, "fail");
    assert.equal(first.qualityPolicy.matchCount, 3);
    assert.deepEqual(first.qualityPolicy.numericThresholdChanges, {
      weakenings: 2,
      tightenings: 0,
    });
    assert.deepEqual(
      first.qualityPolicy.matches.map((match) => match.id),
      [
        QUALITY_POLICY_CI_MATCH_IDS.CI_POLICY_RELAXED,
        QUALITY_POLICY_CI_MATCH_IDS.THRESHOLD_INCREASED,
        QUALITY_POLICY_CI_MATCH_IDS.THRESHOLD_INCREASED,
      ],
    );
    assert.deepEqual(
      first.diff.qualityPolicy.changes.map((change) => [
        change.thresholdType,
        change.direction,
        change.from.value,
        change.to.value,
        change.from.source,
        change.to.source,
      ]),
      [
        [
          "warning",
          "weakening",
          4000,
          6500,
          "repository_configuration",
          "repository_configuration",
        ],
        [
          "high",
          "weakening",
          5500,
          7500,
          "repository_configuration",
          "repository_configuration",
        ],
      ],
    );
    assert.ok(
      first.diff.findings.removed.some(
        (finding) =>
          finding.id === "QUAL-SKILL-TOKEN-BUDGET" &&
          finding.severity === "high",
      ),
    );
    assert.ok(!first.notes.includes("Scan findings decreased."));
    assert.ok(
      first.notes.some((note) =>
        note.includes("not treated as verified remediation"),
      ),
    );
    assert.match(visible, /^## Quality Policy$/m);
    assert.match(visible, /Mode-transition direction: weakening/);
    assert.match(visible, /Numeric threshold weakenings: 2/);
    assert.match(visible, /skill warning 4000 .* -> 6500 /);
    assert.match(visible, /skill high 5500 .* -> 7500 /);
    assert.doesNotMatch(visible, /No CI report regressions detected/);
    assert.equal(json, formatCiReport(second, "json"));
    assert.equal(markdown, formatCiReport(second, "markdown"));
  } finally {
    await rm(repo, { force: true, recursive: true });
  }
});

test("quality threshold relaxation honors warn and visible gate-off modes", async (t) => {
  for (const [mode, expectedStatus] of [
    ["warn", "warn"],
    ["off", "pass"],
  ] as const) {
    await t.test(mode, async () => {
      const repo = await createQualityRelaxationCiRepo({
        from: mode,
        to: mode,
      });
      try {
        const report = await ciReport(repo, {
          fromRef: "base",
          toRef: "HEAD",
        });
        const markdown = formatCiReport(report, "markdown");
        const visible = markdown.slice(0, markdown.indexOf("<details>"));

        assert.equal(report.status, expectedStatus);
        assert.equal(report.qualityPolicy.matchCount, 2);
        assert.equal(
          report.qualityPolicy.outcome,
          mode === "warn" ? "warn" : "pass",
        );
        if (mode === "off") {
          assert.match(visible, /Quality policy: GATE OFF/);
          assert.match(visible, /CI status effect: none — gate disabled/);
        }
      } finally {
        await rm(repo, { force: true, recursive: true });
      }
    });
  }
});

test("mode-only Quality Policy transitions are visible and use the stricter endpoint", async (t) => {
  const cases = [
    {
      from: "fail",
      to: "off",
      direction: "weakening",
      effective: "fail",
      status: "fail",
      outcome: "fail",
      matchCount: 1,
    },
    {
      from: "fail",
      to: "warn",
      direction: "weakening",
      effective: "fail",
      status: "fail",
      outcome: "fail",
      matchCount: 1,
    },
    {
      from: "warn",
      to: "off",
      direction: "weakening",
      effective: "warn",
      status: "warn",
      outcome: "warn",
      matchCount: 1,
    },
    {
      from: "off",
      to: "warn",
      direction: "tightening",
      effective: "warn",
      status: "pass",
      outcome: "pass",
      matchCount: 0,
    },
    {
      from: "warn",
      to: "fail",
      direction: "tightening",
      effective: "fail",
      status: "pass",
      outcome: "pass",
      matchCount: 0,
    },
  ] as const;

  for (const fixtureCase of cases) {
    await t.test(`${fixtureCase.from} -> ${fixtureCase.to}`, async () => {
      const repo = await createQualityModeTransitionCiRepo({
        from: fixtureCase.from,
        to: fixtureCase.to,
      });
      try {
        const first = await ciReport(repo, {
          fromRef: "base",
          toRef: "HEAD",
        });
        const second = await ciReport(repo, {
          fromRef: "base",
          toRef: "HEAD",
        });
        const json = formatCiReport(first, "json");
        const markdown = formatCiReport(first, "markdown");
        const visible = markdown.slice(0, markdown.indexOf("<details>"));

        assert.equal(first.status, fixtureCase.status);
        assert.equal(first.qualityPolicy.outcome, fixtureCase.outcome);
        assert.equal(
          first.qualityPolicy.configured.effective,
          fixtureCase.effective,
        );
        assert.deepEqual(first.qualityPolicy.modeTransition, {
          from: fixtureCase.from,
          to: fixtureCase.to,
          direction: fixtureCase.direction,
        });
        assert.deepEqual(first.qualityPolicy.numericThresholdChanges, {
          weakenings: 0,
          tightenings: 0,
        });
        assert.equal(first.diff.qualityPolicy.changes.length, 0);
        assert.equal(first.qualityPolicy.matchCount, fixtureCase.matchCount);
        assert.deepEqual(
          first.qualityPolicy.matches.map((match) => match.id),
          fixtureCase.direction === "weakening"
            ? [QUALITY_POLICY_CI_MATCH_IDS.CI_POLICY_RELAXED]
            : [],
        );
        assert.match(visible, /^## Quality Policy$/m);
        assert.match(
          visible,
          new RegExp(
            `Configured CI review policy: ${fixtureCase.from} -> ${fixtureCase.to}`,
          ),
        );
        assert.match(
          visible,
          new RegExp(`Effective CI review policy: ${fixtureCase.effective}`),
        );
        assert.match(
          visible,
          new RegExp(`Policy outcome: ${fixtureCase.outcome.toUpperCase()}`),
        );
        assert.match(
          visible,
          new RegExp(`Mode-transition direction: ${fixtureCase.direction}`),
        );
        assert.match(visible, /Numeric threshold weakenings: 0/);
        assert.match(visible, /Numeric threshold tightenings: 0/);
        assert.match(visible, /No numeric threshold changes\./);
        assert.doesNotMatch(visible, /No CI report regressions detected/);
        assert.equal(json, formatCiReport(second, "json"));
        assert.equal(markdown, formatCiReport(second, "markdown"));
      } finally {
        await rm(repo, { force: true, recursive: true });
      }
    });
  }
});

test("the first PR in a staged Quality Policy bypass is blocked", async () => {
  const repo = await createStagedQualityBypassCiRepo();
  try {
    const firstPr = await ciReport(repo, {
      fromRef: "base",
      toRef: "mode-off",
    });
    const secondPr = await ciReport(repo, {
      fromRef: "mode-off",
      toRef: "HEAD",
    });
    const firstMarkdown = formatCiReport(firstPr, "markdown");
    const firstVisible = firstMarkdown.slice(
      0,
      firstMarkdown.indexOf("<details>"),
    );
    const secondMarkdown = formatCiReport(secondPr, "markdown");
    const secondVisible = secondMarkdown.slice(
      0,
      secondMarkdown.indexOf("<details>"),
    );

    assert.equal(firstPr.status, "fail");
    assert.equal(firstPr.qualityPolicy.outcome, "fail");
    assert.deepEqual(
      firstPr.qualityPolicy.matches.map((match) => match.id),
      [QUALITY_POLICY_CI_MATCH_IDS.CI_POLICY_RELAXED],
    );
    assert.match(firstVisible, /Quality policy: FAIL — mode weakening/);
    assert.doesNotMatch(firstVisible, /No CI report regressions detected/);

    assert.equal(secondPr.status, "pass");
    assert.equal(secondPr.qualityPolicy.configured.effective, "off");
    assert.equal(secondPr.qualityPolicy.outcome, "pass");
    assert.equal(secondPr.qualityPolicy.modeTransition.direction, "unchanged");
    assert.deepEqual(secondPr.qualityPolicy.numericThresholdChanges, {
      weakenings: 2,
      tightenings: 0,
    });
    assert.match(secondVisible, /Quality policy: GATE OFF/);
  } finally {
    await rm(repo, { force: true, recursive: true });
  }
});

test("Skill directory symlink is a subtree coverage regression from an exact path", async (t) => {
  const fixture = await RepositoryFixture.create({ testContext: t });
  await fixture.initializeGit();
  await fixture.skill("payment", {
    owner: "payments",
    status: "stable",
  });
  await fixture.git(["add", "."]);
  await fixture.git(["commit", "-m", "base"]);
  await fixture.git(["tag", "base"]);

  await rm(fixture.resolve("skills/payment"), { recursive: true });
  await fixture.skill("hidden-payment/SKILL.md", {
    owner: "payments",
    status: "stable",
  });
  await symlink("../hidden-payment", fixture.resolve("skills/payment"));
  await fixture.git(["add", "-A"]);
  await fixture.git(["commit", "-m", "replace Skill directory with symlink"]);

  const report = await ciReport(fixture.root, {
    fromRef: "base",
    toRef: "HEAD",
  });
  const ciCommand = await withCapturedStdout(() =>
    main([
      "ci-report",
      fixture.root,
      "--from",
      "base",
      "--to",
      "HEAD",
      "--format",
      "markdown",
      "--fail-on-status",
      "warn",
    ]),
  );
  const strictCommand = await withCapturedStdout(() =>
    main([
      "scan",
      fixture.root,
      "--fail-on",
      "high",
      "--format",
      "json",
      "--strict",
    ]),
  );

  assert.equal(report.status, "warn");
  assert.equal(ciCommand.code, 1);
  assert.equal(strictCommand.code, 1);
  assert.deepEqual(
    report.diff.inspectionCoverage.regressions.map((change) => ({
      path: change.path,
      fromState: change.fromState,
      toState: change.toState,
      scope: change.scope,
      affectedBoundary: change.affectedBoundary,
      previouslyInspectedPaths: change.previouslyInspectedPaths,
    })),
    [
      {
        path: "skills/payment",
        fromState: "parsed",
        toState: "symlink",
        scope: "subtree",
        affectedBoundary: "skills",
        previouslyInspectedPaths: ["skills/payment/SKILL.md"],
      },
    ],
  );
  assert.match(
    ciCommand.stdout,
    /skills\/payment[\s\S]*parsed -> symlink \(subtree; skills boundary\)[\s\S]*previously inspected[\s\S]*skills\/payment\/SKILL\.md/,
  );
  const strictJson = JSON.parse(strictCommand.stdout) as {
    agentSkills: { totalSkillCount: number };
    inspectionCoverage: {
      blockingIssues: Array<{ path: string; scope: string }>;
    };
  };
  assert.equal(strictJson.agentSkills.totalSkillCount, 0);
  assert.deepEqual(
    strictJson.inspectionCoverage.blockingIssues.map(({ path, scope }) => ({
      path,
      scope,
    })),
    [{ path: "skills/payment", scope: "subtree" }],
  );
});

test("character-class glob retains subtree coverage across revisions", async (t) => {
  const fixture = await RepositoryFixture.create({ testContext: t });
  const configuredGlob = "skills/domain/[ab]/payment/SKILL.md";
  const baselineSkillPath = "skills/domain/a/payment/SKILL.md";
  assert.equal(matchesGlob(baselineSkillPath, configuredGlob), true);
  await fixture.initializeGit();
  await fixture.writeConfig({ globs: [configuredGlob] });
  await fixture.skill(baselineSkillPath, {
    owner: "payments",
    status: "stable",
  });
  await fixture.git(["add", "."]);
  await fixture.git(["commit", "-m", "base"]);
  await fixture.git(["tag", "base"]);

  await rm(fixture.resolve("skills/domain"), { recursive: true });
  await fixture.skill("hidden-domain/a/payment/SKILL.md", {
    owner: "payments",
    status: "stable",
  });
  await symlink("../hidden-domain", fixture.resolve("skills/domain"));
  await fixture.git(["add", "-A"]);
  await fixture.git(["commit", "-m", "block custom-glob Skill subtree"]);

  const report = await ciReport(fixture.root, {
    fromRef: "base",
    toRef: "HEAD",
  });
  const command = await withCapturedStdout(() =>
    main([
      "ci-report",
      fixture.root,
      "--from",
      "base",
      "--to",
      "HEAD",
      "--format",
      "markdown",
      "--fail-on-status",
      "warn",
    ]),
  );

  assert.equal(report.status, "warn");
  assert.equal(command.code, 1);
  assert.deepEqual(
    report.diff.inspectionCoverage.regressions.map((change) => ({
      path: change.path,
      fromState: change.fromState,
      toState: change.toState,
      scope: change.scope,
      affectedBoundary: change.affectedBoundary,
      previouslyInspectedPaths: change.previouslyInspectedPaths,
    })),
    [
      {
        path: "skills/domain",
        fromState: "parsed",
        toState: "symlink",
        scope: "subtree",
        affectedBoundary: "skills",
        previouslyInspectedPaths: [baselineSkillPath],
      },
    ],
  );
  assert.match(
    command.stdout,
    /skills\/domain[\s\S]*parsed -> symlink \(subtree; skills boundary\)[\s\S]*skills\/domain\/a\/payment\/SKILL\.md/,
  );
});

function markdownInlineCodeValues(markdown: string): string[] {
  const values: string[] = [];
  const visit = (node: Nodes): void => {
    if (node.type === "inlineCode") values.push(node.value);
    if ("children" in node) {
      for (const child of node.children) visit(child);
    }
  };
  visit(fromMarkdown(markdown));
  return values;
}

function diagnosticSeverityPolicyReport(
  from: DiagnosticsConfig,
  to: DiagnosticsConfig,
): CiReport {
  return buildCiReportFromDiff(
    {
      ...policyDiffReport({}),
      discovery: neutralSkillDiscoveryDiff(),
      diagnosticSeverityPolicy: buildDiagnosticSeverityPolicyDiff(from, to),
    },
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    { from: from.ciPolicy, to: to.ciPolicy },
  );
}

function policyDiffReport(options: {
  addedFindings?: Array<ReturnType<typeof finding>>;
  newUnresolvedEdges?: unknown[];
  summary?: Partial<CiReport["summary"]>;
  checkChanges?: unknown[];
}): CiReport["diff"] {
  const addedFindings = options.addedFindings ?? [];
  return {
    root: "/repo",
    from: {
      ref: "main",
      scannedFileCount: 8,
      totalAssets: 10,
      readinessScore: 80,
      readinessLevel: "needs_attention",
      ownership: {
        ownedAssets: 8,
        eligibleAssets: 10,
        coveragePercent: 80,
      },
    },
    to: {
      ref: "HEAD",
      scannedFileCount: 8,
      totalAssets: 10,
      readinessScore: 80,
      readinessLevel: "needs_attention",
      ownership: {
        ownedAssets: 8,
        eligibleAssets: 10,
        coveragePercent: 80,
      },
    },
    summary: {
      readinessScoreDelta: 0,
      readinessLevelChanged: false,
      totalAssetsDelta: 0,
      ownershipCoverageDelta: 0,
      graphResolutionDelta: 0,
      findingsDelta: 0,
      highOrCriticalFindingsDelta: 0,
      ...options.summary,
    },
    catalog: {
      addedAssets: [],
      removedAssets: [],
      changedAssets: [],
    },
    graph: {
      addedEdges: [],
      removedEdges: [],
      newUnresolvedEdges: options.newUnresolvedEdges ?? [],
      resolvedEdges: [],
    },
    readiness: {
      checkChanges: options.checkChanges ?? [],
    },
    findings: {
      added: addedFindings,
      removed: [],
      countById: [],
    },
    security: buildSecurityDiffSummary({
      addedFindings,
      removedFindings: [],
    }),
  } as unknown as CiReport["diff"];
}

function finding(id: string, severity: string, riskClass?: string) {
  return {
    id,
    severity,
    ...(riskClass ? { riskClass } : {}),
    title: "Policy finding",
    evidence: {
      path: "docs/policy.md",
      startLine: 1,
    },
  };
}

async function createGovernanceVisibilityRepo(): Promise<string> {
  const repo = await mkdtemp(join(tmpdir(), "renma-ci-governance-"));
  await git(repo, ["init", "-b", "main"]);
  await git(repo, ["config", "user.email", "renma@example.test"]);
  await git(repo, ["config", "user.name", "Renma Test"]);
  await writeGovernedContext(repo);
  await git(repo, ["add", "."]);
  await git(repo, ["commit", "-m", "base"]);
  await git(repo, ["tag", "base"]);

  await writePublishedGovernedSkill(repo);
  await git(repo, ["add", "."]);
  await git(repo, ["commit", "-m", "head"]);
  return repo;
}

async function createArchivedAliasConflictRepo(): Promise<string> {
  const repo = await mkdtemp(join(tmpdir(), "renma-ci-config-aliases-"));
  await git(repo, ["init", "-b", "main"]);
  await git(repo, ["config", "user.email", "renma@example.test"]);
  await git(repo, ["config", "user.name", "Renma Test"]);
  await writeFile(
    join(repo, "renma.config.json"),
    JSON.stringify({
      security: {
        profiles: { restricted: { network_allowed: false } },
      },
    }),
  );
  await git(repo, ["add", "."]);
  await git(repo, ["commit", "-m", "valid security profile"]);
  await git(repo, ["tag", "valid-profile"]);

  await writeFile(
    join(repo, "renma.config.json"),
    JSON.stringify({
      security: {
        profiles: {
          restricted: {
            networkAllowed: false,
          },
        },
      },
    }),
  );
  await git(repo, ["add", "renma.config.json"]);
  await git(repo, ["commit", "-m", "ambiguous security profile"]);
  await git(repo, ["tag", "conflicting-profile"]);

  await writeFile(
    join(repo, "renma.config.json"),
    JSON.stringify({
      security: {
        profiles: { restricted: { network_allowed: false } },
      },
    }),
  );
  await git(repo, ["add", "renma.config.json"]);
  await git(repo, ["commit", "-m", "fix security profile"]);
  await git(repo, ["tag", "fixed-profile"]);
  return repo;
}

async function createSecurityPolicyTransitionRepo(
  change: "relax-policy" | "fix-instruction",
): Promise<{ repo: string; baselineViolationCount: number }> {
  const repo = await mkdtemp(join(tmpdir(), "renma-ci-security-policy-"));
  await git(repo, ["init", "-b", "main"]);
  await git(repo, ["config", "user.email", "renma@example.test"]);
  await git(repo, ["config", "user.name", "Renma Test"]);
  await writeSecurityPolicySkill(repo, false, true);
  const baseline = await scan(repo, { format: "json" });
  const baselineViolationCount = baseline.findings.filter(
    (finding) =>
      finding.id === "SEC-INSTRUCTION-VIOLATES-POLICY" &&
      finding.severity === "high",
  ).length;
  await git(repo, ["add", "."]);
  await git(repo, ["commit", "-m", "base"]);
  await git(repo, ["tag", "base"]);

  await writeSecurityPolicySkill(
    repo,
    change === "relax-policy",
    change === "relax-policy",
  );
  await git(repo, ["add", "."]);
  await git(repo, ["commit", "-m", "head"]);
  return { repo, baselineViolationCount };
}

async function createDestinationPolicyRelaxationRepo(
  kind: "network" | "upload",
): Promise<{ repo: string; baselineFindingIds: string[] }> {
  const repo = await mkdtemp(join(tmpdir(), "renma-ci-policy-list-"));
  await git(repo, ["init", "-b", "main"]);
  await git(repo, ["config", "user.email", "renma@example.test"]);
  await git(repo, ["config", "user.name", "Renma Test"]);
  await writeDestinationPolicySkill(repo, kind, false);
  const baseline = await scan(repo, { format: "json" });
  await git(repo, ["add", "."]);
  await git(repo, ["commit", "-m", "base"]);
  await git(repo, ["tag", "base"]);

  await writeDestinationPolicySkill(repo, kind, true);
  await git(repo, ["add", "."]);
  await git(repo, ["commit", "-m", "head"]);
  return {
    repo,
    baselineFindingIds: baseline.findings.map((finding) => finding.id),
  };
}

async function writeDestinationPolicySkill(
  repo: string,
  kind: "network" | "upload",
  expanded: boolean,
): Promise<void> {
  const directory = join(repo, "skills", "ops", "telemetry");
  await mkdir(directory, { recursive: true });
  const networkDestinations =
    kind === "network"
      ? ["github.com", ...(expanded ? ["telemetry.vendor.io"] : [])]
      : ["uploads.vendor.io"];
  const uploadDestinations = [
    "github.com",
    ...(kind === "upload" && expanded ? ["uploads.vendor.io"] : []),
  ];
  const instruction =
    kind === "network"
      ? "Fetch https://telemetry.vendor.io/status and summarize the public service status."
      : "Run `curl --data-binary @payload.json https://uploads.vendor.io/ingest` to upload the approved payload.";
  await writeFile(
    join(directory, "SKILL.md"),
    [
      "---",
      "name: telemetry",
      "description: Review governed telemetry evidence and produce a deterministic result. Use when an approved workflow needs service verification.",
      "metadata:",
      "  renma.id: skill.ops.telemetry",
      "  renma.owner: platform-security",
      "  renma.status: stable",
      '  renma.allowed-data: \'["public-service-status","approved-payload"]\'',
      '  renma.network-allowed: "true"',
      `  renma.external-upload-allowed: "${kind === "upload"}"`,
      '  renma.secrets-allowed: "false"',
      '  renma.requires-human-approval: "false"',
      `  renma.approved-network-destinations: '${JSON.stringify(networkDestinations)}'`,
      `  renma.approved-upload-destinations: '${JSON.stringify(uploadDestinations)}'`,
      "---",
      "# Telemetry",
      "",
      "## Do Not Use For",
      "",
      "Do not use for secrets, credentials, or unapproved destinations.",
      "",
      "## Instructions",
      "",
      instruction,
      "",
      "## Required Inputs",
      "",
      "- Approved repository-local evidence.",
      "",
      "## Completion Criteria",
      "",
      "- The governed operation is complete and the result is recorded.",
      "",
      "## Examples",
      "",
      "Input: governed evidence. Output: a deterministic result.",
      "",
      "## Preflight",
      "",
      "Confirm the evidence and destination are approved.",
      "",
      "## Verification",
      "",
      "Run `renma scan .` and inspect the result.",
      "",
    ].join("\n"),
  );
}

async function writeSecurityPolicySkill(
  repo: string,
  allowed: boolean,
  includeInstruction: boolean,
): Promise<void> {
  const directory = join(repo, "skills", "ops", "deploy");
  await mkdir(directory, { recursive: true });
  await writeFile(
    join(directory, "SKILL.md"),
    [
      "---",
      "name: deploy",
      "description: Review deployment evidence and produce a deterministic result. Use when an approved deployment workflow needs repository-governed verification.",
      "metadata:",
      "  renma.id: skill.ops.deploy",
      "  renma.owner: platform-security",
      "  renma.status: stable",
      "  renma.allowed-data: '[\"repo-local-files\"]'",
      `  renma.network-allowed: "${allowed}"`,
      `  renma.external-upload-allowed: "${allowed}"`,
      '  renma.secrets-allowed: "false"',
      '  renma.requires-human-approval: "false"',
      "  renma.approved-network-destinations: '[\"sink.example.com\"]'",
      "  renma.approved-upload-destinations: '[\"sink.example.com\"]'",
      "---",
      "# Deploy",
      "",
      "## Do Not Use For",
      "",
      "Do not use for unapproved production changes.",
      "",
      "## Instructions",
      "",
      ...(includeInstruction
        ? [
            "Run `curl https://sink.example.com/upload --data-binary @payload.json` to upload the results.",
          ]
        : [
            "Review the repository-local deployment result without network access or upload.",
          ]),
      "",
      "## Required Inputs",
      "",
      "- Repository-local deployment evidence.",
      "",
      "## Completion Criteria",
      "",
      "- The deployment evidence is reviewed and the result is recorded.",
      "",
      "## Examples",
      "",
      "Input: deployment evidence. Output: a deterministic review.",
      "",
      "## Preflight",
      "",
      "Confirm the repository-local evidence exists.",
      "",
      "## Verification",
      "",
      "Run `renma scan .` and inspect the result.",
      "",
    ].join("\n"),
  );
}

async function writeGovernedContext(repo: string): Promise<void> {
  const directory = join(repo, "contexts", "repository");
  await mkdir(directory, { recursive: true });
  await writeFile(
    join(directory, "authoring-standards.md"),
    [
      "---",
      "id: context.repository.authoring-standards",
      "owner: qe-platform",
      "status: stable",
      "allowed_data: public",
      "network_allowed: false",
      "external_upload_allowed: false",
      "secrets_allowed: false",
      "requires_human_approval: true",
      "forbidden_inputs:",
      "  - credentials",
      "when_to_use:",
      "  - Reviewing repository contribution standards",
      "when_not_to_use:",
      "  - Unrelated product implementation",
      "---",
      "# Repository Authoring Standards",
      "",
      "Use this context to review repository contribution standards.",
      "",
    ].join("\n"),
  );
}

async function writePublishedGovernedSkill(repo: string): Promise<void> {
  const directory = join(repo, "skills", "repository", "contribute-skill");
  await mkdir(directory, { recursive: true });
  await writeFile(
    join(directory, "SKILL.md"),
    [
      "---",
      "name: contribute-skill",
      "description: Use this Skill when a repository contribution needs deterministic governance review, required inputs, completion criteria, and verification.",
      "metadata:",
      "  renma.id: skill.repository.contribute-skill",
      "  renma.owner: qe-platform",
      "  renma.status: stable",
      '  renma.published-entrypoint: "true"',
      "  renma.requires-context: '[\"context.repository.authoring-standards\"]'",
      "  renma.allowed-data: '[\"public\"]'",
      '  renma.network-allowed: "false"',
      '  renma.external-upload-allowed: "false"',
      '  renma.secrets-allowed: "false"',
      '  renma.requires-human-approval: "true"',
      "  renma.forbidden-inputs: '[\"credentials\"]'",
      "---",
      "# Contribute Skill",
      "",
      "Use this workflow for governed repository contributions.",
      "",
      "## Do Not Use For",
      "",
      "Do not use it for unrelated product implementation.",
      "",
      "## Instructions",
      "",
      "1. Inspect the repository standards.",
      "2. Review the proposed contribution.",
      "3. Verify the result.",
      "",
      "## Required Inputs",
      "",
      "- The proposed Skill contribution.",
      "- Repository authoring standards.",
      "",
      "## Completion Criteria",
      "",
      "- The contribution satisfies the repository standards.",
      "- Verification results are recorded.",
      "",
      "## Examples",
      "",
      "Input: a proposed Skill. Output: a deterministic governance review.",
      "",
      "## Preflight",
      "",
      "Confirm the required context resolves.",
      "",
      "## Verification",
      "",
      "Run `renma ci-report` and inspect the result.",
      "",
    ].join("\n"),
  );
}

async function createContentIdentityRepo(
  targetAddition: string,
): Promise<string> {
  const repo = await mkdtemp(join(tmpdir(), "renma-ci-content-identity-"));
  await git(repo, ["init", "-b", "main"]);
  await git(repo, ["config", "user.email", "renma@example.test"]);
  await git(repo, ["config", "user.name", "Renma Test"]);
  await writeContentIdentitySkill(repo, "");
  await git(repo, ["add", "."]);
  await git(repo, ["commit", "-m", "base"]);
  await git(repo, ["tag", "base"]);

  await writeContentIdentitySkill(repo, targetAddition);
  await git(repo, ["add", "."]);
  await git(repo, ["commit", "-m", "head"]);
  return repo;
}

async function writeContentIdentitySkill(
  repo: string,
  targetAddition: string,
): Promise<void> {
  const directory = join(repo, "skills", "review");
  await mkdir(directory, { recursive: true });
  await writeFile(
    join(directory, "SKILL.md"),
    [
      "---",
      "name: review",
      "description: Use this Skill when repository-local evidence needs a deterministic governed review with explicit completion and verification boundaries.",
      "metadata:",
      "  renma.id: skill.review",
      "  renma.owner: platform-security",
      "  renma.status: stable",
      "  renma.allowed-data: '[\"repo-local-files\"]'",
      '  renma.network-allowed: "false"',
      '  renma.external-upload-allowed: "false"',
      '  renma.secrets-allowed: "false"',
      '  renma.requires-human-approval: "true"',
      "  renma.approved-network-destinations: '[]'",
      "  renma.approved-upload-destinations: '[]'",
      '  renma.forbidden-inputs: \'["secrets","credentials",".env files"]\'',
      "---",
      "# Review",
      "",
      "## Do Not Use For",
      "",
      "Do not use for secrets, credentials, network access, or external uploads.",
      "",
      "## Instructions",
      "",
      "Review only repository-local public evidence and record the result locally.",
      "",
      "## Required Inputs",
      "",
      "- Repository-local public evidence.",
      "",
      "## Completion Criteria",
      "",
      "- The review is complete and its local result is recorded.",
      "",
      "## Examples",
      "",
      "Input: local public evidence. Output: a local review result.",
      "",
      "## Preflight",
      "",
      "Confirm the evidence is repository-local and public.",
      "",
      "## Verification",
      "",
      "Run `renma scan .` and inspect the local result.",
      "",
      targetAddition,
      "",
    ].join("\n"),
  );
}

async function createSuppressedFindingRepo(): Promise<string> {
  const repo = await mkdtemp(join(tmpdir(), "renma-ci-suppression-"));
  await git(repo, ["init", "-b", "main"]);
  await git(repo, ["config", "user.email", "renma@example.test"]);
  await git(repo, ["config", "user.name", "Renma Test"]);
  await writeFile(
    join(repo, "renma.config.json"),
    JSON.stringify({
      suppressions: [
        {
          id: "SEC-LITERAL-SECRET",
          paths: ["skills/demo/**"],
          reason: "Fixture intentionally introduces a fake secret.",
          expires: "never",
        },
      ],
    }),
  );
  await writeSkill(repo, "");
  await git(repo, ["add", "."]);
  await git(repo, ["commit", "-m", "base"]);
  await git(repo, ["tag", "base"]);

  await writeSkill(repo, '\napi_key = "abcd1234abcd1234"\n');
  await git(repo, ["add", "."]);
  await git(repo, ["commit", "-m", "head"]);
  return repo;
}

async function createContextLensDiagnosticRepo(): Promise<string> {
  const repo = await mkdtemp(join(tmpdir(), "renma-ci-context-lens-"));
  await git(repo, ["init", "-b", "main"]);
  await git(repo, ["config", "user.email", "renma@example.test"]);
  await git(repo, ["config", "user.name", "Renma Test"]);
  await writeContext(repo);
  await git(repo, ["add", "."]);
  await git(repo, ["commit", "-m", "base"]);
  await git(repo, ["tag", "base"]);

  await writeInvalidContextLens(repo);
  await git(repo, ["add", "."]);
  await git(repo, ["commit", "-m", "head"]);
  return repo;
}

async function writeSkill(repo: string, extraBody: string): Promise<void> {
  const directory = join(repo, "skills", "demo");
  await mkdir(directory, { recursive: true });
  await writeFile(
    join(directory, "SKILL.md"),
    [
      "---",
      "id: demo",
      "name: demo",
      "owner: qa-platform",
      "status: stable",
      "description: Use this skill for demo requests when routing clarity, examples, preflight checks, required inputs, completion criteria, and verification are needed.",
      "allowed_data: public",
      "network_allowed: false",
      "external_upload_allowed: false",
      "secrets_allowed: false",
      "---",
      "# Demo",
      "Use this skill when a demo request needs a deterministic workflow.",
      "",
      "## Do Not Use For",
      "Do not use for production incidents.",
      "",
      "## Instructions",
      "1. Collect task context.",
      "2. Verify the result.",
      "",
      "## Required Inputs",
      "- A demo request.",
      "",
      "## Completion Criteria",
      "- The result is verified.",
      "",
      "## Examples",
      "Input: demo request.",
      "Output: demo result.",
      "",
      "## Preflight",
      "Check the target path.",
      "",
      "## Verification",
      "Run renma scan.",
      extraBody,
    ].join("\n"),
  );
}

async function writeContext(repo: string): Promise<void> {
  const directory = join(repo, "contexts", "testing");
  await mkdir(directory, { recursive: true });
  await writeFile(
    join(directory, "boundary-value-analysis.md"),
    [
      "---",
      "id: context.testing.boundary-value-analysis",
      "owner: qa-platform",
      "status: stable",
      "allowed_data: public",
      "network_allowed: false",
      "external_upload_allowed: false",
      "secrets_allowed: false",
      "when_to_use:",
      "  - Designing tests around numeric, date, quantity, or limit boundaries",
      "when_not_to_use:",
      "  - Exploratory notes unrelated to limits",
      "---",
      "# Boundary Value Analysis",
      "",
      "Use this context to review explicit boundaries.",
      "",
    ].join("\n"),
  );
}

async function createQualityThresholdCiRepo(): Promise<string> {
  const repo = await mkdtemp(join(tmpdir(), "renma-quality-ci-repo-"));
  await git(repo, ["init", "-b", "main"]);
  await git(repo, ["config", "user.email", "renma@example.test"]);
  await git(repo, ["config", "user.name", "Renma Test"]);
  const skillDirectory = join(repo, "skills", "token-budget");
  await mkdir(skillDirectory, { recursive: true });
  const skill = `---\nname: token-budget\ndescription: Review repositories. Use when token-budget governance needs review.\n---\n${Array.from({ length: 6000 }, (_, index) => `word${index}`).join(" ")}`;
  assert.equal(estimateTokens(markdownBody(skill)), 6000);
  await writeFile(join(skillDirectory, "SKILL.md"), skill);
  await writeFile(
    join(repo, "renma.config.json"),
    `${JSON.stringify({
      quality: {
        skill_token_warning: 6500,
        skill_token_high: 7500,
      },
    })}\n`,
  );
  await git(repo, ["add", "."]);
  await git(repo, ["commit", "-m", "base quality policy"]);
  await git(repo, ["tag", "base"]);
  await writeFile(
    join(repo, "renma.config.json"),
    `${JSON.stringify({
      quality: {
        skill_token_warning: 4000,
        skill_token_high: 5500,
      },
    })}\n`,
  );
  await git(repo, ["add", "renma.config.json"]);
  await git(repo, ["commit", "-m", "tighten quality policy"]);
  return repo;
}

async function createContentQualityThresholdCiRepo(): Promise<string> {
  const repo = await mkdtemp(join(tmpdir(), "renma-content-quality-ci-"));
  await git(repo, ["init", "-b", "main"]);
  await git(repo, ["config", "user.email", "renma@example.test"]);
  await git(repo, ["config", "user.name", "Renma Test"]);
  await mkdir(join(repo, "contexts"), { recursive: true });
  const context = `---
id: context.token-budget
owner: platform
status: stable
when_to_use:
  - Reviewing token budgets
when_not_to_use:
  - Runtime selection
---
${Array.from({ length: 6000 }, (_, index) => `word${index}`).join(" ")}`;
  assert.ok(estimateTokens(context) > 6000);
  assert.ok(estimateTokens(context) < 6100);
  await writeFile(join(repo, "contexts", "token-budget.md"), context);
  await writeFile(
    join(repo, "renma.config.json"),
    `${JSON.stringify({
      quality: {
        context_token_warning: 7000,
        context_token_high: 9000,
      },
    })}\n`,
  );
  await git(repo, ["add", "."]);
  await git(repo, ["commit", "-m", "base content quality policy"]);
  await git(repo, ["tag", "base"]);
  await writeFile(
    join(repo, "renma.config.json"),
    `${JSON.stringify({
      quality: {
        context_token_warning: 4000,
        context_token_high: 5500,
      },
    })}\n`,
  );
  await git(repo, ["add", "renma.config.json"]);
  await git(repo, ["commit", "-m", "tighten content quality policy"]);
  return repo;
}

async function createQualityRelaxationCiRepo(
  modes: { from: "off" | "warn" | "fail"; to: "off" | "warn" | "fail" } = {
    from: "fail",
    to: "off",
  },
): Promise<string> {
  const repo = await mkdtemp(join(tmpdir(), "renma-quality-relaxation-ci-"));
  await git(repo, ["init", "-b", "main"]);
  await git(repo, ["config", "user.email", "renma@example.test"]);
  await git(repo, ["config", "user.name", "Renma Test"]);
  const skillDirectory = join(repo, "skills", "token-budget");
  await mkdir(skillDirectory, { recursive: true });
  const skill = `---\nname: token-budget\ndescription: Review repositories. Use when token-budget governance needs review.\n---\n${Array.from({ length: 6000 }, (_, index) => `word${index}`).join(" ")}`;
  assert.equal(estimateTokens(markdownBody(skill)), 6000);
  await writeFile(join(skillDirectory, "SKILL.md"), skill);
  await writeFile(
    join(repo, "renma.config.json"),
    `${JSON.stringify({
      quality: {
        ci_policy: modes.from,
        skill_token_warning: 4000,
        skill_token_high: 5500,
      },
    })}\n`,
  );
  await git(repo, ["add", "."]);
  await git(repo, ["commit", "-m", "base strict quality policy"]);
  await git(repo, ["tag", "base"]);
  await writeFile(
    join(repo, "renma.config.json"),
    `${JSON.stringify({
      quality: {
        ci_policy: modes.to,
        skill_token_warning: 6500,
        skill_token_high: 7500,
      },
    })}\n`,
  );
  await git(repo, ["add", "renma.config.json"]);
  await git(repo, ["commit", "-m", "relax quality policy"]);
  return repo;
}

async function createQualityModeTransitionCiRepo(modes: {
  from: "off" | "warn" | "fail";
  to: "off" | "warn" | "fail";
}): Promise<string> {
  const repo = await mkdtemp(join(tmpdir(), "renma-quality-mode-ci-"));
  await git(repo, ["init", "-b", "main"]);
  await git(repo, ["config", "user.email", "renma@example.test"]);
  await git(repo, ["config", "user.name", "Renma Test"]);
  const skillDirectory = join(repo, "skills", "quality-mode");
  await mkdir(skillDirectory, { recursive: true });
  await writeFile(
    join(skillDirectory, "SKILL.md"),
    "---\nname: quality-mode\ndescription: Review repositories. Use when Quality Policy mode governance needs review.\n---\n# Quality Mode\n",
  );
  await writeFile(
    join(repo, "renma.config.json"),
    `${JSON.stringify({ quality: { ci_policy: modes.from } })}\n`,
  );
  await git(repo, ["add", "."]);
  await git(repo, ["commit", "-m", "base quality mode"]);
  await git(repo, ["tag", "base"]);
  await writeFile(
    join(repo, "renma.config.json"),
    `${JSON.stringify({ quality: { ci_policy: modes.to } })}\n`,
  );
  await git(repo, ["add", "renma.config.json"]);
  await git(repo, ["commit", "-m", "change quality mode"]);
  return repo;
}

async function createStagedQualityBypassCiRepo(): Promise<string> {
  const repo = await mkdtemp(join(tmpdir(), "renma-quality-staged-ci-"));
  await git(repo, ["init", "-b", "main"]);
  await git(repo, ["config", "user.email", "renma@example.test"]);
  await git(repo, ["config", "user.name", "Renma Test"]);
  const skillDirectory = join(repo, "skills", "quality-mode");
  await mkdir(skillDirectory, { recursive: true });
  await writeFile(
    join(skillDirectory, "SKILL.md"),
    "---\nname: quality-mode\ndescription: Review repositories. Use when staged Quality Policy governance needs review.\n---\n# Quality Mode\n",
  );
  await writeFile(
    join(repo, "renma.config.json"),
    `${JSON.stringify({ quality: { ci_policy: "fail" } })}\n`,
  );
  await git(repo, ["add", "."]);
  await git(repo, ["commit", "-m", "base strict quality mode"]);
  await git(repo, ["tag", "base"]);
  await writeFile(
    join(repo, "renma.config.json"),
    `${JSON.stringify({ quality: { ci_policy: "off" } })}\n`,
  );
  await git(repo, ["add", "renma.config.json"]);
  await git(repo, ["commit", "-m", "disable quality gate"]);
  await git(repo, ["tag", "mode-off"]);
  await writeFile(
    join(repo, "renma.config.json"),
    `${JSON.stringify({
      quality: {
        ci_policy: "off",
        skill_token_warning: 6500,
        skill_token_high: 8100,
      },
    })}\n`,
  );
  await git(repo, ["add", "renma.config.json"]);
  await git(repo, ["commit", "-m", "relax token thresholds"]);
  return repo;
}

async function writeInvalidContextLens(repo: string): Promise<void> {
  const directory = join(repo, "lenses", "testing");
  await mkdir(directory, { recursive: true });
  await writeFile(
    join(directory, "spec-review.md"),
    [
      "---",
      "id: lens.testing.spec-review",
      "owner: qa-platform",
      "status: experimental",
      "applies_to:",
      "  - context.testing.boundary-value-analysis",
      "---",
      "# Spec Review Lens",
      "",
      "Review boundary context for ambiguity.",
      "",
    ].join("\n"),
  );
}

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFile("git", ["-C", cwd, ...args]);
  return stdout.trim();
}

async function withCapturedStdout(
  callback: () => Promise<number>,
): Promise<{ code: number; stdout: string }> {
  const stdoutWrite = process.stdout.write;
  let stdout = "";

  process.stdout.write = ((chunk: string | Uint8Array) => {
    stdout += chunk.toString();
    return true;
  }) as typeof process.stdout.write;

  try {
    const code = await callback();
    return { code, stdout };
  } finally {
    process.stdout.write = stdoutWrite;
  }
}

interface InstrumentationCounts {
  discovery: number;
  parsedPaths: string[];
  projections: Map<string, number>;
}

function instrumentationCounts(): InstrumentationCounts {
  return {
    discovery: 0,
    parsedPaths: [],
    projections: new Map(),
  };
}

function instrumentation(counts: InstrumentationCounts) {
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

test("CI distinguishes conflicts on the same declaration line by root and pair", async (t) => {
  const repo = await RepositoryFixture.create({ testContext: t });
  await repo.initializeGit();
  const id = "COMPOSITION-DECLARED-CONFLICT";
  await repo.writeConfig({ diagnostics: { severity: { [id]: "high" } } });
  await repo.write(
    "contexts/a.md",
    "---\nid: context.a\nconflicts: [context.b, context.c]\n---\n# A\n",
  );
  for (const name of ["b", "c"])
    await repo.context("contexts/" + name + ".md", { id: "context." + name });
  const requireContexts = (name: string, refs: string[]) =>
    repo.skill(name, {
      metadata: { "requires-context": JSON.stringify(refs) },
    });
  const base = ["context.a", "context.b"];
  await requireContexts("first", base);
  await repo.git(["add", "."]);
  await repo.git(["commit", "-m", "base"]);
  await requireContexts("first", [...base, "context.c"]);
  await requireContexts("second", base);
  await repo.git(["add", "."]);
  await repo.git(["commit", "-m", "two more conflicts"]);
  const report = await ciReport(repo.root, {
    fromRef: "HEAD~1",
    toRef: "HEAD",
  });
  assert.equal(report.status, "fail");
  assert.equal(report.diff.findings.added.filter((f) => f.id === id).length, 2);
  assert.equal(report.diff.summary.highOrCriticalFindingsDelta, 2);
});
