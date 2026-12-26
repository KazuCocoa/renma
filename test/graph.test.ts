import { captureProcessOutput as withCapturedConsole } from "./process-output.js";
import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { bom } from "../src/commands/bom.js";
import { main } from "../src/cli.js";
import {
  formatGraphMarkdown,
  formatGraphMermaid,
  graph,
} from "../src/commands/graph.js";

test("graph JSON includes nodes and metadata dependency edges", async () => {
  const root = await fixture();
  await writeSkill(root, "demo", {
    owner: "platform",
    status: "stable",
    tags: ["mobile"],
    requiresContext: [
      "testing.boundary",
      "contexts/testing/checklist.md",
      "missing.asset",
    ],
  });
  await writeContext(root, "testing", "boundary", { owner: "qa" });
  await writeContext(root, "testing", "checklist", { owner: "qa" });

  const report = await graph(root);

  assert.equal(report.nodeCount, 3);
  assert.equal(report.edgeCount, 3);
  assert.deepEqual(
    report.nodes.map((node) => [node.id, node.kind, node.sourcePath]),
    [
      ["testing.boundary", "context", "contexts/testing/boundary.md"],
      ["testing.checklist", "context", "contexts/testing/checklist.md"],
      ["demo", "skill", "skills/demo/SKILL.md"],
    ],
  );
  assert.deepEqual(
    report.edges.map((edge) => [
      edge.from,
      edge.kind,
      edge.to,
      edge.resolved,
      edge.targetId,
      edge.targetPath,
    ]),
    [
      [
        "demo",
        "requires",
        "contexts/testing/checklist.md",
        true,
        "testing.checklist",
        "contexts/testing/checklist.md",
      ],
      ["demo", "requires", "missing.asset", false, undefined, undefined],
      [
        "demo",
        "requires",
        "testing.boundary",
        true,
        "testing.boundary",
        "contexts/testing/boundary.md",
      ],
    ],
  );
});

test("asset dependency views traverse composition and referenced support, excluding unused inventory", async () => {
  const root = await fixture();
  await writeSkill(root, "demo", {
    requiresContext: ["testing.policy"],
    optionalContext: ["testing.optional"],
  });
  await writeSkill(root, "helper", {});
  await mkdir(path.join(root, "skills/helper/references"), { recursive: true });
  await mkdir(path.join(root, "skills/helper/scripts"), { recursive: true });
  await writeContext(root, "testing", "policy", {});
  await writeContext(root, "testing", "optional", {});
  await appendFile(
    path.join(root, "contexts/testing/policy.md"),
    "\nRead [the helper](../../skills/helper/references/run.md#usage).\n",
  );
  await writeFile(
    path.join(root, "skills/helper/references/run.md"),
    "# Helper\nRun `scripts/run.mjs`.\n",
  );
  await writeFile(
    path.join(root, "skills/helper/scripts/run.mjs"),
    "console.log('ok');\n",
  );
  await writeFile(
    path.join(root, "skills/helper/scripts/unused.mjs"),
    "console.log('unused');\n",
  );
  const forward = await withCapturedConsole(() =>
    main([
      "graph",
      root,
      "--view",
      "dependencies",
      "--focus",
      "demo",
      "--format",
      "json",
    ]),
  );
  assert.equal(forward.code, 0, forward.stderr);
  const dependencyReport = JSON.parse(forward.stdout);
  assert.equal(dependencyReport.schemaVersion, "renma.graph.v1");
  assert.deepEqual(dependencyReport.dependencyTraversal, {
    focusPath: "skills/demo/SKILL.md",
    direction: "forward",
  });
  assert.deepEqual(
    dependencyReport.nodes
      .map((node: { sourcePath: string }) => node.sourcePath)
      .sort(),
    [
      "contexts/testing/optional.md",
      "contexts/testing/policy.md",
      "skills/demo/SKILL.md",
      "skills/helper/references/run.md",
      "skills/helper/scripts/run.mjs",
    ],
  );
  assert.deepEqual(
    dependencyReport.edges.map((edge: { kind: string }) => edge.kind).sort(),
    ["optional", "requires", "statically_references", "statically_references"],
  );
  const reference = dependencyReport.edges.find(
    (edge: { sourcePath: string }) =>
      edge.sourcePath === "contexts/testing/policy.md",
  );
  assert.equal(reference.targetPath, "skills/helper/references/run.md");
  assert.match(reference.evidence.snippet, /the helper/);
  assert.ok(reference.evidence.startLine > 1);

  const reverse = await withCapturedConsole(() =>
    main([
      "graph",
      root,
      "--view",
      "asset-impact",
      "--focus",
      "skills/helper/scripts/run.mjs",
      "--format",
      "json",
    ]),
  );
  assert.equal(reverse.code, 0, reverse.stderr);
  const impact = JSON.parse(reverse.stdout);
  assert.deepEqual(
    impact.nodes.map((node: { sourcePath: string }) => node.sourcePath).sort(),
    [
      "contexts/testing/policy.md",
      "skills/demo/SKILL.md",
      "skills/helper/references/run.md",
      "skills/helper/scripts/run.mjs",
    ],
  );
  assert.equal(impact.dependencyTraversal.direction, "reverse");
  // Distribution ownership is not evidence that the helper Skill uses run.mjs.
  assert.equal(
    impact.nodes.some((node: { id: string }) => node.id === "helper"),
    false,
  );

  for (const format of ["markdown", "mermaid"]) {
    const rendered = await withCapturedConsole(() =>
      main([
        "graph",
        root,
        "--view",
        "dependencies",
        "--focus",
        "demo",
        "--format",
        format,
      ]),
    );
    assert.equal(rendered.code, 0, rendered.stderr);
    assert.match(rendered.stdout, /statically_references/);
    assert.match(rendered.stdout, /run\.mjs/);
    assert.doesNotMatch(
      rendered.stdout,
      /unused\.mjs|inherits_policy|owns_local_resource/,
    );
  }
  const declared = await withCapturedConsole(() =>
    main([
      "graph",
      root,
      "--view",
      "impact",
      "--focus",
      "skills/helper/scripts/run.mjs",
      "--format",
      "json",
    ]),
  );
  assert.deepEqual(JSON.parse(declared.stdout).impact.requiredDependents, []);
});

test("asset dependency closures stop on cycles and retain unresolved composition", async () => {
  const root = await fixture();
  await writeSkill(root, "demo", { requiresContext: ["missing.context"] });
  await mkdir(path.join(root, "skills/demo/references"), { recursive: true });
  await appendFile(
    path.join(root, "skills/demo/SKILL.md"),
    "Read references/a.md.\n",
  );
  await writeFile(
    path.join(root, "skills/demo/references/a.md"),
    "Read references/b.md.\n",
  );
  await writeFile(
    path.join(root, "skills/demo/references/b.md"),
    "Read references/a.md.\n",
  );
  const result = await withCapturedConsole(() =>
    main([
      "graph",
      root,
      "--view",
      "dependencies",
      "--focus",
      "demo",
      "--format",
      "json",
    ]),
  );
  assert.equal(result.code, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.nodeCount, 3);
  assert.equal(report.edgeCount, 4);
  assert.equal(
    report.edges.find((edge: { to: string }) => edge.to === "missing.context")
      .resolved,
    false,
  );
  for (const view of ["dependencies", "asset-impact"]) {
    const missingFocus = await withCapturedConsole(() =>
      main(["graph", root, "--view", view]),
    );
    assert.equal(missingFocus.code, 2);
    assert.match(missingFocus.stderr, /requires --focus/);
  }
});

test("declared Skill dependencies reach helper assets without requiring file metadata", async () => {
  const root = await fixture();
  await writeSkill(root, "release", {});
  await writeSkill(root, "helper", {});
  await writeFile(
    path.join(root, "skills/release/SKILL.md"),
    "---\nname: release\ndescription: Prepare a release.\nmetadata:\n  renma.id: release\n  renma.requires-skill: '[\"helper\"]'\n---\n# Release\n",
  );
  await mkdir(path.join(root, "skills/helper/scripts"), { recursive: true });
  await appendFile(
    path.join(root, "skills/helper/SKILL.md"),
    "Run `scripts/run.mjs`.\n",
  );
  await writeFile(
    path.join(root, "skills/helper/scripts/run.mjs"),
    "// helper\n",
  );
  const result = await withCapturedConsole(() =>
    main([
      "graph",
      root,
      "--view",
      "dependencies",
      "--focus",
      "release",
      "--format",
      "json",
    ]),
  );
  assert.equal(result.code, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.nodeCount, 3);
  assert.equal(
    report.edges.find((edge: { from: string }) => edge.from === "release")
      .declaration,
    "requires_skill",
  );
  assert.equal(
    report.edges.find((edge: { from: string }) => edge.from === "helper")
      .targetPath,
    "skills/helper/scripts/run.mjs",
  );
});

test("repository support references use exact paths and reject external, escaping and basename guesses", async () => {
  const root = await fixture();
  await writeSkill(root, "helper", {});
  await mkdir(path.join(root, "skills/helper/scripts"), { recursive: true });
  await writeFile(
    path.join(root, "skills/helper/scripts/run.mjs"),
    "// helper\n",
  );
  await writeContext(root, "testing", "policy", {});
  await appendFile(
    path.join(root, "contexts/testing/policy.md"),
    [
      "",
      "Use `run.mjs`.",
      "[External](https://example.com/skills/helper/scripts/run.mjs)",
      "[Escape](../../../skills/helper/scripts/run.mjs)",
      "[Absolute](/skills/helper/scripts/run.mjs)",
      "[Directory](../../skills/helper/scripts/)",
      "Use `skills/helper/scripts/*.mjs`.",
      "Use `skills/helper/scripts/run.mjs`.",
      "[Duplicate](../../skills/helper/scripts/run.mjs)",
      "",
    ].join("\n"),
  );
  const report = await graph(root);
  const refs = report.edges.filter(
    (edge) =>
      edge.from === "testing.policy" && edge.kind === "statically_references",
  );
  assert.equal(refs.length, 1);
  assert.equal(refs[0]?.targetPath, "skills/helper/scripts/run.mjs");
  const script = report.nodes.find(
    (node) => node.sourcePath === "skills/helper/scripts/run.mjs",
  );
  assert.equal(script?.ownership.effectiveOwner, null);
});

test("asset dependency focus rejects duplicate IDs and path focus does not traverse the other source", async () => {
  const root = await fixture();
  await writeContext(root, "testing", "one", {});
  await mkdir(path.join(root, "contexts/other"), { recursive: true });
  await writeFile(
    path.join(root, "contexts/other/two.md"),
    markdown({
      id: "testing.one",
      requiresContext: ["missing.from-other"],
      title: "# Other",
    }),
  );
  const ambiguous = await withCapturedConsole(() =>
    main([
      "graph",
      root,
      "--view",
      "dependencies",
      "--focus",
      "testing.one",
      "--format",
      "json",
    ]),
  );
  assert.equal(ambiguous.code, 2);
  assert.match(ambiguous.stderr, /ambiguous/);
  const exact = await withCapturedConsole(() =>
    main([
      "graph",
      root,
      "--view",
      "dependencies",
      "--focus",
      "contexts/testing/one.md",
      "--format",
      "json",
    ]),
  );
  const report = JSON.parse(exact.stdout);
  assert.equal(report.nodeCount, 1);
  assert.equal(report.edgeCount, 0);
});

test("Mermaid keeps asset IDs separate from source paths when their strings collide", async () => {
  const root = await fixture();
  await writeSkill(root, "demo", {
    id: "contexts/testing/policy.md",
    requiresContext: ["testing.policy"],
  });
  await mkdir(path.join(root, "skills/demo/scripts"), { recursive: true });
  await writeFile(
    path.join(root, "skills/demo/scripts/run.mjs"),
    "// helper\n",
  );
  await writeContext(root, "testing", "policy", {});
  await appendFile(
    path.join(root, "contexts/testing/policy.md"),
    "Use `skills/demo/scripts/run.mjs`.\n",
  );
  const report = await graph(root);
  const mermaid = formatGraphMermaid(report, "full");
  const context = mermaidNodeId(mermaid, "context: testing.policy");
  const skill = mermaidNodeId(mermaid, "skill: contexts/testing/policy.md");
  const script = mermaidNodeId(mermaid, "script: skills/demo/scripts/run.mjs");
  assert.ok(mermaid.includes(`${skill} -->|requires| ${context}`));
  assert.ok(
    mermaid.includes(`${context} -->|statically_references| ${script}`),
  );
  assert.ok(!mermaid.includes(`${skill} -->|statically_references| ${script}`));
});

test("cross-distribution references reject bracket globs even if an exact filename exists", async () => {
  const root = await fixture();
  await writeSkill(root, "helper", {});
  await mkdir(path.join(root, "skills/helper/scripts"), { recursive: true });
  await writeFile(
    path.join(root, "skills/helper/scripts/[ab].mjs"),
    "// fixture\n",
  );
  await writeContext(root, "testing", "policy", {});
  await appendFile(
    path.join(root, "contexts/testing/policy.md"),
    "Use `skills/helper/scripts/[ab].mjs`.\n",
  );
  const report = await graph(root);
  assert.equal(
    report.edges.some(
      (edge) =>
        edge.from === "testing.policy" && edge.kind === "statically_references",
    ),
    false,
  );
});

test("graph composition view resolves required and optional closure with provenance", async () => {
  const root = await fixture();
  await writeSkill(root, "demo", {
    requiresLens: ["lens.testing.review"],
    optionalContext: ["testing.optional"],
  });
  await writeContextLens(root, "testing", "review", {
    id: "lens.testing.review",
    appliesTo: ["testing.required"],
  });
  await writeContext(root, "testing", "required", {
    requiresContext: ["testing.child"],
  });
  await writeContext(root, "testing", "child", {});
  await writeContext(root, "testing", "optional", {});

  const result = await withCapturedConsole(() =>
    main([
      "graph",
      root,
      "--view",
      "composition",
      "--focus",
      "demo",
      "--format",
      "json",
    ]),
  );

  assert.equal(result.code, 0);
  assert.equal(result.stderr, "");
  const output = JSON.parse(result.stdout) as {
    schemaVersion: string;
    view: string;
    composition: {
      root: { id: string };
      requiredAssets: Array<{ id: string }>;
      optionalAssets: Array<{ id: string }>;
      provenanceEdges: Array<{
        relationship: string;
        evidence?: { path: string; startLine: number; snippet: string };
      }>;
      requiredComplete: boolean;
      optionalComplete: boolean;
      cycleFree: boolean;
    };
  };
  assert.equal(output.schemaVersion, "renma.graph.v1");
  assert.equal(output.view, "composition");
  assert.equal(output.composition.root.id, "demo");
  assert.deepEqual(
    output.composition.requiredAssets.map((asset) => asset.id),
    ["lens.testing.review", "testing.child", "testing.required"],
  );
  assert.deepEqual(
    output.composition.optionalAssets.map((asset) => asset.id),
    ["testing.optional"],
  );
  assert.ok(
    output.composition.provenanceEdges.every(
      (edge) =>
        edge.evidence?.path &&
        edge.evidence.startLine > 0 &&
        edge.evidence.snippet.length > 0,
    ),
  );
  assert.deepEqual(
    output.composition.provenanceEdges.map((edge) => edge.relationship),
    ["requires_lens", "optional_context", "applies_to", "requires_context"],
  );
  assert.equal(output.composition.requiredComplete, true);
  assert.equal(output.composition.optionalComplete, true);
  assert.equal(output.composition.cycleFree, true);
});

test("graph composition Markdown and Mermaid focus by repository-relative path", async () => {
  const root = await fixture();
  await writeSkill(root, "demo", {
    requiresContext: ["testing.required"],
    optionalContext: ["testing.optional"],
  });
  await writeContext(root, "testing", "required", {});
  await writeContext(root, "testing", "optional", {});

  const markdown = await withCapturedConsole(() =>
    main([
      "graph",
      root,
      "--view",
      "composition",
      "--focus",
      "skills/demo/SKILL.md",
      "--format",
      "markdown",
    ]),
  );
  const mermaid = await withCapturedConsole(() =>
    main([
      "graph",
      root,
      "--view",
      "composition",
      "--focus",
      "skills/demo/SKILL.md",
      "--format",
      "mermaid",
    ]),
  );

  assert.equal(markdown.code, 0);
  assert.match(markdown.stdout, /^# Renma Declared Composition/);
  assert.match(markdown.stdout, /## Declaration provenance/);
  assert.match(markdown.stdout, /Required complete: yes/);
  assert.match(markdown.stdout, /optional_context/);
  assert.equal(mermaid.code, 0);
  assert.match(mermaid.stdout, /^graph TD/);
  assert.match(mermaid.stdout, /requires_context required/);
  assert.match(mermaid.stdout, /optional_context optional/);
  assert.match(
    mermaid.stdout,
    /Solid edges are required; dotted edges are optional/,
  );
});

test("composition Markdown renders SCC members and actual edges without fabricating a cycle path", async () => {
  const root = await fixture();
  await writeContext(root, "cycle", "a", {
    requiresContext: ["cycle.c"],
  });
  await writeContext(root, "cycle", "b", {
    requiresContext: ["cycle.a"],
  });
  await writeContext(root, "cycle", "c", {
    requiresContext: ["cycle.b"],
  });

  const markdown = await withCapturedConsole(() =>
    main([
      "graph",
      root,
      "--view",
      "composition",
      "--focus",
      "cycle.a",
      "--format",
      "markdown",
    ]),
  );
  const json = await withCapturedConsole(() =>
    main([
      "graph",
      root,
      "--view",
      "composition",
      "--focus",
      "cycle.a",
      "--format",
      "json",
    ]),
  );

  assert.equal(markdown.code, 0);
  assert.match(
    markdown.stdout,
    /Strongly connected assets: cycle\.a, cycle\.b, cycle\.c\./,
  );
  assert.match(markdown.stdout, /cycle\.a requires_context cycle\.c/);
  assert.match(markdown.stdout, /cycle\.b requires_context cycle\.a/);
  assert.match(markdown.stdout, /cycle\.c requires_context cycle\.b/);
  assert.doesNotMatch(markdown.stdout, /cycle\.a -> cycle\.b/);

  assert.equal(json.code, 0);
  const report = JSON.parse(json.stdout) as {
    composition: {
      requiredCycles: Array<{
        assetIds: string[];
        edges: Array<{ from: string; to: string }>;
      }>;
    };
  };
  assert.deepEqual(
    report.composition.requiredCycles.map((cycle) => ({
      assetIds: cycle.assetIds,
      edges: cycle.edges.map((edge) => [edge.from, edge.to]),
    })),
    [
      {
        assetIds: ["cycle.a", "cycle.b", "cycle.c"],
        edges: [
          ["cycle.a", "cycle.c"],
          ["cycle.b", "cycle.a"],
          ["cycle.c", "cycle.b"],
        ],
      },
    ],
  );
});

test("graph composition view requires a focus target", async () => {
  const root = await fixture();
  const result = await withCapturedConsole(() =>
    main(["graph", root, "--view", "composition", "--format", "json"]),
  );

  assert.equal(result.code, 2);
  assert.equal(result.stdout, "");
  assert.match(
    result.stderr,
    /graph --view composition requires --focus <asset-id-or-path>/,
  );
});

test("graph impact JSON resolves required and optional reverse composition with Skill summaries", async () => {
  const root = await fixture();
  await writeContext(root, "shared", "api", {});
  await writeContext(root, "shared", "optional-parent", {
    optionalContext: ["shared.api"],
  });
  await writeContextLens(root, "shared", "review", {
    id: "lens.shared.review",
    appliesTo: ["shared.api"],
  });
  await writeSkill(root, "required-review", {
    requiresLens: ["lens.shared.review"],
  });
  await writeSkill(root, "optional-review", {
    requiresContext: ["shared.optional-parent"],
  });

  const result = await withCapturedConsole(() =>
    main([
      "graph",
      root,
      "--view",
      "impact",
      "--focus",
      "shared.api",
      "--format",
      "json",
    ]),
  );

  assert.equal(result.code, 0);
  assert.equal(result.stderr, "");
  const output = JSON.parse(result.stdout) as {
    view: string;
    nodeCount: number;
    edgeCount: number;
    composition?: unknown;
    impact: {
      focus: { id: string };
      requiredDependents: Array<{ id: string; direct: boolean }>;
      optionalDependents: Array<{ id: string; direct: boolean }>;
      requiredSkills: Array<{ id: string }>;
      optionalSkills: Array<{ id: string }>;
      provenanceEdges: Array<{
        from: string;
        to: string;
        dependentMembership: string;
        evidence?: { path: string; startLine: number; snippet: string };
      }>;
    };
  };
  assert.equal(output.view, "impact");
  assert.equal(output.composition, undefined);
  assert.equal(output.impact.focus.id, "shared.api");
  assert.deepEqual(
    output.impact.requiredDependents.map((asset) => [asset.id, asset.direct]),
    [
      ["lens.shared.review", true],
      ["required-review", false],
    ],
  );
  assert.deepEqual(
    output.impact.optionalDependents.map((asset) => [asset.id, asset.direct]),
    [
      ["optional-review", false],
      ["shared.optional-parent", true],
    ],
  );
  assert.deepEqual(
    output.impact.requiredSkills.map((asset) => asset.id),
    ["required-review"],
  );
  assert.deepEqual(
    output.impact.optionalSkills.map((asset) => asset.id),
    ["optional-review"],
  );
  assert.ok(
    output.impact.provenanceEdges.every(
      (edge) =>
        edge.evidence?.path &&
        edge.evidence.startLine > 0 &&
        edge.evidence.snippet.length > 0,
    ),
  );
  assert.equal(output.nodeCount, 5);
  assert.equal(output.edgeCount, output.impact.provenanceEdges.length);
});

test("graph impact Markdown and Mermaid preserve declaration direction and focus by path", async () => {
  const root = await fixture();
  await writeContext(root, "shared", "api", {});
  await writeContextLens(root, "shared", "review", {
    id: "lens.shared.review",
    appliesTo: ["shared.api"],
  });
  await writeSkill(root, "review", {
    optionalLens: ["lens.shared.review"],
  });

  const markdown = await withCapturedConsole(() =>
    main([
      "graph",
      root,
      "--view",
      "impact",
      "--focus",
      "contexts/shared/api.md",
      "--format",
      "markdown",
    ]),
  );
  const mermaid = await withCapturedConsole(() =>
    main([
      "graph",
      root,
      "--view",
      "impact",
      "--focus",
      path.join(root, "contexts/shared/api.md"),
      "--format",
      "mermaid",
    ]),
  );

  assert.equal(markdown.code, 0);
  assert.match(markdown.stdout, /^# Renma Declared Impact/);
  assert.match(markdown.stdout, /## Skills with optional declared impact/);
  assert.match(markdown.stdout, /review.*optional_lens lens\.shared\.review/s);
  assert.match(
    markdown.stdout,
    /This is declared repository impact, not runtime usage or breakage prediction/,
  );
  assert.equal(mermaid.code, 0);
  const skill = mermaidNodeId(mermaid.stdout, "skill: review");
  const lens = mermaidNodeId(
    mermaid.stdout,
    "context_lens: lens.shared.review",
  );
  const focus = mermaidNodeId(mermaid.stdout, "focus context: shared.api");
  assert.match(
    mermaid.stdout,
    new RegExp(`${skill} -\\.->\\|optional_lens optional\\| ${lens}`),
  );
  assert.match(
    mermaid.stdout,
    new RegExp(`${lens} -->\\|applies_to required\\| ${focus}`),
  );
  assert.doesNotMatch(mermaid.stdout, new RegExp(`${focus} .* ${lens}`));
});

test("impact Mermaid reuses one synthetic node for repeated invalid source declarations", async () => {
  const root = await fixture();
  await writeContext(root, "shared", "api", {});
  await writeContext(root, "shared", "invalid", {
    appliesTo: ["shared.api", "shared.api"],
  });
  await writeContextLens(root, "shared", "valid", {
    id: "lens.shared.valid",
    appliesTo: ["shared.api"],
  });

  const result = await withCapturedConsole(() =>
    main([
      "graph",
      root,
      "--view",
      "impact",
      "--focus",
      "shared.api",
      "--format",
      "mermaid",
    ]),
  );

  const focus = mermaidNodeId(result.stdout, "focus context: shared.api");
  const valid = mermaidNodeId(result.stdout, "context_lens: lens.shared.valid");
  assert.equal(
    result.stdout.match(
      /invalid_source_0\["invalid source: shared\.invalid"\]/g,
    )?.length,
    1,
  );
  assert.doesNotMatch(result.stdout, /invalid_source_1\[/);
  assert.equal(
    result.stdout.match(
      new RegExp(
        `invalid_source_0 -\\.->\\|applies_to invalid kind\\| ${focus}`,
        "g",
      ),
    )?.length,
    2,
  );
  assert.match(
    result.stdout,
    new RegExp(`${valid} -->\\|applies_to required\\| ${focus}`),
  );
});

test("graph impact requires focus and accepts an empty reverse closure", async () => {
  const root = await fixture();
  await writeSkill(root, "demo", {});

  const missingFocus = await withCapturedConsole(() =>
    main(["graph", root, "--view", "impact", "--format", "json"]),
  );
  const empty = await withCapturedConsole(() =>
    main([
      "graph",
      root,
      "--view",
      "impact",
      "--focus",
      "demo",
      "--format",
      "json",
    ]),
  );

  assert.equal(missingFocus.code, 2);
  assert.equal(missingFocus.stdout, "");
  assert.match(
    missingFocus.stderr,
    /graph --view impact requires --focus <asset-id-or-path>/,
  );
  assert.equal(empty.code, 0);
  const report = JSON.parse(empty.stdout) as {
    nodeCount: number;
    edgeCount: number;
    impact: {
      requiredDependents: unknown[];
      optionalDependents: unknown[];
    };
  };
  assert.equal(report.nodeCount, 1);
  assert.equal(report.edgeCount, 0);
  assert.deepEqual(report.impact.requiredDependents, []);
  assert.deepEqual(report.impact.optionalDependents, []);
});

test("graph resolves requires_context by asset id", async () => {
  const root = await fixture();
  await writeSkill(root, "demo", { requiresContext: ["testing.boundary"] });
  await writeContext(root, "testing", "boundary", {});

  const edge = (await graph(root)).edges.at(0);

  assert.equal(edge?.resolved, true);
  assert.equal(edge?.targetId, "testing.boundary");
  assert.equal(edge?.targetKind, "context");
  assert.equal(edge?.targetPath, "contexts/testing/boundary.md");
});

test("graph resolves dependency edge by repository-relative path", async () => {
  const root = await fixture();
  await writeSkill(root, "demo", {
    requiresContext: ["./contexts/testing/boundary.md"],
  });
  await writeContext(root, "testing", "boundary", {});

  const edge = (await graph(root)).edges.at(0);

  assert.equal(edge?.resolved, true);
  assert.equal(edge?.targetId, "testing.boundary");
  assert.equal(edge?.targetPath, "contexts/testing/boundary.md");
});

test("graph keeps unknown dependencies as unresolved edges", async () => {
  const root = await fixture();
  await writeSkill(root, "demo", { requiresContext: ["missing.asset"] });

  const edge = (await graph(root)).edges.at(0);

  assert.deepEqual(edge, {
    from: "demo",
    to: "missing.asset",
    kind: "requires",
    declaration: "requires_context",
    declarationIndex: 0,
    sourcePath: "skills/demo/SKILL.md",
    evidence: {
      path: "skills/demo/SKILL.md",
      startLine: 6,
      endLine: 6,
      snippet: `  renma.requires-context: '["missing.asset"]'`,
    },
    resolved: false,
  });
});

test("graph markdown output includes node and edge tables", async () => {
  const root = await fixture();
  await writeSkill(root, "demo", {
    owner: "platform",
    requiresContext: ["testing.boundary"],
  });
  await writeContext(root, "testing", "boundary", { owner: "qa" });

  const markdown = formatGraphMarkdown(await graph(root), "full");

  assert.match(markdown, /^# Renma Graph/);
  assert.match(markdown, /## Nodes/);
  assert.match(
    markdown,
    /\| ID \| Kind \| Source \| Owner \| Status \| Tags \|/,
  );
  assert.match(
    markdown,
    /\| demo \| skill \| skills\/demo\/SKILL\.md \| platform \(declared\) \| {2}\| {2}\|/,
  );
  assert.match(markdown, /## Edges/);
  assert.match(markdown, /\| From \| Kind \| To \| Resolved \| Target \|/);
  assert.match(
    markdown,
    /\| demo \| requires \| testing\.boundary \| yes \| testing\.boundary context contexts\/testing\/boundary\.md \|/,
  );
});

test("graph report uses deterministic ordering of nodes and edges", async () => {
  const root = await fixture();
  await writeSkill(root, "zeta", { requiresContext: ["testing.zeta"] });
  await writeSkill(root, "alpha", { requiresContext: ["testing.alpha"] });
  await writeContext(root, "testing", "zeta", {});
  await writeContext(root, "testing", "alpha", {});

  const report = await graph(root);

  assert.deepEqual(
    report.nodes.map((node) => [node.kind, node.sourcePath, node.id]),
    [
      ["context", "contexts/testing/alpha.md", "testing.alpha"],
      ["context", "contexts/testing/zeta.md", "testing.zeta"],
      ["skill", "skills/alpha/SKILL.md", "alpha"],
      ["skill", "skills/zeta/SKILL.md", "zeta"],
    ],
  );
  assert.deepEqual(
    report.edges.map((edge) => [edge.from, edge.kind, edge.to]),
    [
      ["alpha", "requires", "testing.alpha"],
      ["zeta", "requires", "testing.zeta"],
    ],
  );
});

test("graph mermaid output includes nodes and resolved edges", async () => {
  const root = await fixture();
  await writeSkill(root, "demo", {
    owner: "platform",
    status: "stable",
    requiresContext: ["testing.boundary"],
  });
  await writeContext(root, "testing", "boundary", { owner: "qa" });

  const mermaid = formatGraphMermaid(await graph(root), "full");

  assert.equal(
    mermaid,
    [
      "graph TD",
      '  node_0["context: testing.boundary"]',
      '  node_1["skill: demo (stable)"]',
      "  node_1 -->|requires| node_0",
      "",
    ].join("\n"),
  );
});

test("graph mermaid default view remains unlayered", async () => {
  const root = await fixture();
  await writeSkill(root, "demo", {
    requiresContext: ["testing.boundary"],
  });
  await writeContext(root, "testing", "boundary", { owner: "qa" });

  const mermaid = formatGraphMermaid(await graph(root));

  assert.equal(
    mermaid,
    [
      "graph TD",
      '  node_0["contexts/testing/* (1)"]',
      '  node_1["skill: demo"]',
      "  node_1 -->|requires| node_0",
      "",
    ].join("\n"),
  );
  assert.doesNotMatch(mermaid, /subgraph/);
});

test("summary and workflow Mermaid emit one connected node for each missing target", async () => {
  const root = await fixture();
  await writeSkill(root, "demo", { requiresContext: ["missing.asset"] });
  const report = await graph(root);
  for (const view of ["summary", "workflow"] as const) {
    const mermaid = formatGraphMermaid(report, view);
    assert.equal(mermaid.match(/\["[^"]*missing\.asset/g)?.length, 1);
    assert.match(mermaid, /unresolved\| missing_0/);
  }
});

test("graph mermaid output creates synthetic missing nodes for unresolved edges", async () => {
  const root = await fixture();
  await writeSkill(root, "demo", {
    requiresContext: ["missing.asset", "missing.other"],
  });

  const mermaid = formatGraphMermaid(await graph(root), "full");

  assert.match(mermaid, /missing_0\["missing: missing.asset"\]/);
  assert.match(mermaid, /missing_1\["missing: missing.other"\]/);
  assert.match(mermaid, /node_0 -\.->\|requires unresolved\| missing_0/);
  assert.match(mermaid, /node_0 -\.->\|requires unresolved\| missing_1/);
});

test("graph mermaid output uses deterministic ids and ordering", async () => {
  const root = await fixture();
  await writeSkill(root, "zeta", {
    owner: "platform",
    requiresContext: ["testing.zeta"],
  });
  await writeSkill(root, "alpha", {
    owner: "platform",
    requiresContext: ["missing.alpha"],
  });
  await writeContext(root, "testing", "zeta", { owner: "qa" });

  const mermaid = formatGraphMermaid(await graph(root), "full");

  assert.deepEqual(mermaid.trimEnd().split("\n"), [
    "graph TD",
    '  node_0["context: testing.zeta"]',
    '  node_1["skill: alpha"]',
    '  node_2["skill: zeta"]',
    '  missing_0["missing: missing.alpha"]',
    "  node_1 -.->|requires unresolved| missing_0",
    "  node_2 -->|requires| node_0",
  ]);
});

test("graph mermaid output escapes labels and keeps diagnostics as comments", () => {
  const mermaid = formatGraphMermaid(
    {
      root: "/repo",
      scannedFileCount: 1,
      view: "full",
      nodeCount: 1,
      edgeCount: 0,
      nodes: [
        {
          id: 'quote-"node"\nnext',
          kind: "context",
          sourcePath: "contexts/quote.md",
          ownership: {
            declaredOwner: null,
            effectiveOwner: null,
            source: "unowned",
          },
          tags: [],
        },
      ],
      edges: [],
      diagnostics: [
        {
          severity: "warning",
          message: "Line one\nLine two",
          path: "contexts/quote.md",
        },
      ],
    },
    "full",
  );

  assert.match(mermaid, /node_0\["context: quote-#quot;node#quot; next"\]/);
  assert.match(mermaid, /%% Diagnostics:/);
  assert.match(mermaid, /%% warning: contexts\/quote\.md: Line one Line two/);
});

test("graph layered mermaid groups nodes by asset kind", async () => {
  const root = await fixture();
  await writeSkill(root, "setup", {
    requiresContext: ["contexts/setup/routing.md"],
    requiresLens: ["lens.setup.diagnosis"],
  });
  await writeContextLens(root, "setup", "diagnosis", {
    id: "lens.setup.diagnosis",
    appliesTo: ["contexts/setup/routing.md"],
  });
  await writeMarkdownAsset(root, "contexts/setup/routing.md", "setup.routing");

  const mermaid = formatGraphMermaid(await graph(root), "layered");

  assert.match(mermaid, /subgraph Skills\["Skills"\]/);
  assert.match(mermaid, /subgraph Context_Lenses\["Context Lenses"\]/);
  assert.match(mermaid, /subgraph Contexts\["Contexts"\]/);
  assert.match(mermaid, /skill: setup/);
  assert.match(mermaid, /lens: lens\.setup\.diagnosis/);
  assert.match(mermaid, /context: setup\.routing/);
});

test("graph full view preserves individual node and edge detail", async () => {
  const root = await graphViewFixture();
  const markdown = formatGraphMarkdown(await graph(root), "full");

  assert.match(markdown, /contexts\/setup\/references\/node\/http-health\.md/);
  assert.match(markdown, /contexts\/setup\/references\/node\/cache-health\.md/);
  assert.match(markdown, /contexts\/setup\/examples\/basic\.md/);
  assert.match(
    markdown,
    /\| setup \| requires \| tools\/setup\/scripts\/check-node-env\.mjs \| no \| {2}\|/,
  );
  assert.match(markdown, /requires/);
});

test("graph summary view collapses leaf paths", async () => {
  const root = await graphViewFixture();
  const mermaid = formatGraphMermaid(await graph(root), "summary");

  assert.match(mermaid, /contexts\/setup\/references\/\* \(2\)/);
  assert.match(mermaid, /contexts\/setup\/examples\/\* \(1\)/);
  assert.match(mermaid, /tools\/setup\/scripts\/\* \(1\)/);
  assert.doesNotMatch(mermaid, /http-health\.md/);
  assert.doesNotMatch(mermaid, /cache-health\.md/);
  assert.doesNotMatch(mermaid, /basic\.md/);
  assert.doesNotMatch(mermaid, /check-node-env\.mjs/);
});

test("graph summary view deduplicates repeated group edges", async () => {
  const root = await graphViewFixture();
  const markdown = formatGraphMarkdown(await graph(root), "summary");
  const referenceGroupEdges = markdown.match(
    /\| setup \| requires \| contexts\/setup\/references\/\* \| yes \|/g,
  );

  assert.equal(referenceGroupEdges?.length, 1);
});

test("graph workflow view keeps router files and collapses deep support assets", async () => {
  const root = await graphViewFixture();
  const mermaid = formatGraphMermaid(await graph(root), "workflow");

  assert.match(mermaid, /contexts\.setup\.routing/);
  assert.match(mermaid, /contexts\.setup\.node-environment/);
  assert.match(mermaid, /contexts\/setup\/references\/\* \(2\)/);
  assert.doesNotMatch(mermaid, /http-health\.md/);
});

test("graph CLI supports mermaid format", async () => {
  const root = await fixture();
  await writeSkill(root, "demo", {});

  const result = await withCapturedConsole(() =>
    main(["graph", root, "--format", "mermaid"]),
  );

  assert.equal(result.code, 0);
  assert.match(result.stdout, /^graph TD/);
  assert.match(result.stdout, /node_0\["skill: demo"\]/);
});

test("graph CLI supports summary view", async () => {
  const root = await graphViewFixture();

  const result = await withCapturedConsole(() =>
    main(["graph", root, "--format", "mermaid", "--view", "summary"]),
  );

  assert.equal(result.code, 0);
  assert.match(result.stdout, /contexts\/setup\/references\/\* \(2\)/);
  assert.doesNotMatch(result.stdout, /http-health\.md/);
});

test("graph CLI supports layered lens view alias", async () => {
  const root = await graphViewFixture();

  const result = await withCapturedConsole(() =>
    main(["graph", root, "--format", "mermaid", "--view", "lens"]),
  );

  assert.equal(result.code, 0);
  assert.match(result.stdout, /subgraph Skills\["Skills"\]/);
});

test("graph CLI rejects unsupported format", async () => {
  const root = await fixture();
  await writeSkill(root, "demo", {});

  const result = await withCapturedConsole(() =>
    main(["graph", root, "--format", "text"]),
  );

  assert.equal(result.code, 2);
  assert.equal(result.stdout, "");
  assert.match(
    result.stderr,
    /--format must be one of: json, markdown, mermaid\./,
  );
});

test("graph CLI rejects unsupported view", async () => {
  const root = await fixture();
  await writeSkill(root, "demo", {});

  const result = await withCapturedConsole(() =>
    main(["graph", root, "--format", "mermaid", "--view", "invalid"]),
  );

  assert.equal(result.code, 2);
  assert.equal(result.stdout, "");
  assert.match(
    result.stderr,
    /--view must be one of: summary, workflow, full, layered, lens, composition, impact, dependencies, asset-impact, discovery, executable\./,
  );
});

test("graph layered mermaid shows skill lens context paths", async () => {
  const root = await appiumLensFixture();

  const mermaid = formatGraphMermaid(await graph(root), "layered");
  const skill = mermaidNodeId(mermaid, "skill: skill.tools.appium.setup");
  const lens = mermaidNodeId(
    mermaid,
    "lens: lens.tools.appium.setup-diagnosis",
  );
  const context = mermaidNodeId(
    mermaid,
    "context: context.tools.appium.setup.routing",
  );

  assert.match(mermaid, /subgraph Skills\["Skills"\]/);
  assert.match(mermaid, /subgraph Context_Lenses\["Context Lenses"\]/);
  assert.match(mermaid, /subgraph Contexts\["Contexts"\]/);
  assert.match(mermaid, new RegExp(`${skill} -->\\|requires_lens\\| ${lens}`));
  assert.match(mermaid, new RegExp(`${lens} -->\\|applies_to\\| ${context}`));
  assert.match(
    mermaid,
    new RegExp(`${skill} -->\\|requires_context\\| ${context}`),
  );
});

test("focused layered lens graph includes inbound skills and applied contexts", async () => {
  const root = await appiumLensFixture();

  const result = await withCapturedConsole(() =>
    main([
      "graph",
      root,
      "--focus",
      "lens.tools.appium.setup-diagnosis",
      "--view",
      "layered",
      "--format",
      "mermaid",
    ]),
  );

  assert.equal(result.code, 0);
  const skill = mermaidNodeId(result.stdout, "skill: skill.tools.appium.setup");
  const lens = mermaidNodeId(
    result.stdout,
    "lens: lens.tools.appium.setup-diagnosis",
  );
  const context = mermaidNodeId(
    result.stdout,
    "context: context.tools.appium.setup.routing",
  );

  assert.match(
    result.stdout,
    new RegExp(`${skill} -->\\|requires_lens\\| ${lens}`),
  );
  assert.match(
    result.stdout,
    new RegExp(`${lens} -->\\|applies_to\\| ${context}`),
  );
});

async function graphViewFixture(): Promise<string> {
  const root = await fixture();
  await writeSkill(root, "setup", {
    owner: "platform",
    requiresContext: [
      "contexts/setup/routing.md",
      "contexts/setup/node-environment.md",
      "contexts/setup/references/node/http-health.md",
      "contexts/setup/references/node/cache-health.md",
      "contexts/setup/examples/basic.md",
      "tools/setup/scripts/check-node-env.mjs",
    ],
  });
  await writeMarkdownAsset(
    root,
    "contexts/setup/routing.md",
    "contexts.setup.routing",
  );
  await writeMarkdownAsset(
    root,
    "contexts/setup/node-environment.md",
    "contexts.setup.node-environment",
  );
  await writeMarkdownAsset(
    root,
    "contexts/setup/references/node/http-health.md",
    "contexts.setup.references.node.npm-health",
  );
  await writeMarkdownAsset(
    root,
    "contexts/setup/references/node/cache-health.md",
    "contexts.setup.references.node.cache-health",
  );
  await writeMarkdownAsset(
    root,
    "contexts/setup/examples/basic.md",
    "contexts.setup.examples.basic",
  );
  await mkdir(path.join(root, "tools", "setup", "scripts"), {
    recursive: true,
  });
  await writeFile(
    path.join(root, "tools", "setup", "scripts", "check-node-env.mjs"),
    "console.log('ok');\n",
  );
  return root;
}

async function appiumLensFixture(): Promise<string> {
  const root = await fixture();
  await writeSkill(root, "setup", {
    id: "skill.tools.appium.setup",
    owner: "platform",
    requiresContext: ["contexts/tools/appium/setup/routing.md"],
    requiresLens: ["lens.tools.appium.setup-diagnosis"],
    optionalLens: ["lens.tools.appium.driver-selection"],
  });
  await writeMarkdownAsset(
    root,
    "contexts/tools/appium/setup/routing.md",
    "context.tools.appium.setup.routing",
  );
  await writeContextLens(root, "tools/appium", "setup-diagnosis", {
    id: "lens.tools.appium.setup-diagnosis",
    appliesTo: ["contexts/tools/appium/setup/routing.md"],
  });
  return root;
}

async function writeMarkdownAsset(
  root: string,
  relativePath: string,
  id: string,
): Promise<void> {
  const filePath = path.join(root, relativePath);
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(
    filePath,
    markdown({
      id,
      owner: "platform",
      title: `# ${id}`,
    }),
  );
}

test("graph CLI can focus on a node id", async () => {
  const root = await fixture();
  await writeContext(root, "testing", "checklist", {
    owner: "qa",
    status: "stable",
    tags: ["qa"],
  });
  await writeSkill(root, "demo", {
    owner: "platform",
    status: "experimental",
    requiresContext: ["contexts/testing/checklist.md"],
  });
  await writeSkill(root, "unrelated", {
    owner: "platform",
    status: "experimental",
  });

  const result = await withCapturedConsole(() =>
    main(["graph", root, "--focus", "demo"]),
  );

  assert.equal(result.code, 0);
  const report = JSON.parse(result.stdout) as {
    nodeCount: number;
    edgeCount: number;
    nodes: Array<{ id: string }>;
    edges: Array<{ from: string; to: string }>;
  };
  assert.equal(report.nodeCount, 2);
  assert.equal(report.edgeCount, 1);
  assert.deepEqual(report.nodes.map((node) => node.id).sort(), [
    "demo",
    "testing.checklist",
  ]);
  assert.deepEqual(
    report.edges.map((edge) => [edge.from, edge.to]),
    [["demo", "contexts/testing/checklist.md"]],
  );
});

test("graph CLI fails clearly when focus does not match", async () => {
  const root = await fixture();
  await writeSkill(root, "demo", {
    owner: "platform",
    status: "experimental",
  });

  const result = await withCapturedConsole(() =>
    main(["graph", root, "--focus", "does.not.exist"]),
  );

  assert.equal(result.code, 2);
  assert.match(
    result.stderr,
    /graph --focus did not match any asset id or source path: does\.not\.exist/,
  );
});

async function fixture(): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), "renma-graph-"));
}

async function writeSkill(
  root: string,
  id: string,
  metadata: {
    id?: string;
    owner?: string;
    status?: string;
    tags?: string[];
    requiresContext?: string[];
    optionalContext?: string[];
    requiresLens?: string[];
    optionalLens?: string[];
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
    }),
  );
}

async function writeContext(
  root: string,
  group: string,
  id: string,
  metadata: {
    owner?: string;
    status?: string;
    tags?: string[];
    requiresContext?: string[];
    optionalContext?: string[];
    requiresLens?: string[];
    optionalLens?: string[];
    appliesTo?: string[];
  },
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

async function writeContextLens(
  root: string,
  group: string,
  name: string,
  metadata: {
    id: string;
    owner?: string;
    status?: string;
    tags?: string[];
    appliesTo: string[];
  },
): Promise<void> {
  await mkdir(path.join(root, "lenses", group), { recursive: true });
  await writeFile(
    path.join(root, "lenses", group, `${name}.md`),
    markdown({
      ...metadata,
      type: "context_lens",
      owner: metadata.owner ?? "platform",
      purpose: "Make setup context easier to review.",
      title: `# ${metadata.id}`,
    }),
  );
}

function markdown(metadata: {
  skillName?: string;
  id: string;
  type?: string;
  owner?: string;
  status?: string;
  purpose?: string;
  tags?: string[];
  requiresContext?: string[];
  optionalContext?: string[];
  requiresLens?: string[];
  optionalLens?: string[];
  appliesTo?: string[];
  title: string;
}): string {
  if (metadata.skillName) {
    return [
      "---",
      `name: ${metadata.skillName}`,
      "description: Use this skill for deterministic graph report tests. Use when repository relationships need review.",
      "metadata:",
      `  renma.id: ${metadata.id}`,
      ...(metadata.owner ? [`  renma.owner: ${metadata.owner}`] : []),
      ...(metadata.status ? [`  renma.status: ${metadata.status}`] : []),
      ...(metadata.purpose ? [`  renma.purpose: ${metadata.purpose}`] : []),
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
      ...(metadata.requiresLens
        ? [`  renma.requires-lens: '${JSON.stringify(metadata.requiresLens)}'`]
        : []),
      ...(metadata.optionalLens
        ? [`  renma.optional-lens: '${JSON.stringify(metadata.optionalLens)}'`]
        : []),
      "---",
      metadata.title,
      "Use for graph report tests.",
      "",
    ].join("\n");
  }
  return [
    "---",
    `id: ${metadata.id}`,
    ...(metadata.type ? [`type: ${metadata.type}`] : []),
    ...(metadata.owner ? [`owner: ${metadata.owner}`] : []),
    ...(metadata.status ? [`status: ${metadata.status}`] : []),
    ...(metadata.purpose ? [`purpose: ${metadata.purpose}`] : []),
    ...(metadata.tags ? [`tags: ${metadata.tags.join(", ")}`] : []),
    ...(metadata.requiresContext
      ? [`requires_context: ${metadata.requiresContext.join(", ")}`]
      : []),
    ...(metadata.optionalContext
      ? [`optional_context: ${metadata.optionalContext.join(", ")}`]
      : []),
    ...(metadata.requiresLens
      ? [`requires_lens: ${metadata.requiresLens.join(", ")}`]
      : []),
    ...(metadata.optionalLens
      ? [`optional_lens: ${metadata.optionalLens.join(", ")}`]
      : []),
    ...(metadata.appliesTo
      ? [`applies_to: ${metadata.appliesTo.join(", ")}`]
      : []),
    "---",
    metadata.title,
    "Use for graph report tests.",
    "",
  ].join("\n");
}

function mermaidNodeId(mermaid: string, label: string): string {
  const match = mermaid.match(
    new RegExp(`(node_\\d+)\\["${escapeRegExp(label)}"\\]`),
  );
  assert.ok(match, `Expected Mermaid node with label ${label}`);
  return match[1] as string;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

test("exact references discover Context and Lens data transitively in both graph directions", async () => {
  const root = await fixture();
  await writeContext(root, "testing", "policy", { owner: "qa" });
  const policy = "contexts/testing/policy.md";
  const manifest = "contexts/testing/assets/data.json";
  const guide = "lenses/guide.txt";
  await mkdir(path.join(root, "contexts/testing/assets"));
  await mkdir(path.join(root, "lenses"));
  await appendFile(path.join(root, policy), "\n[Manifest](assets/data.json)\n");
  await writeFile(
    path.join(root, manifest),
    '{\n  "guide": "../../../lenses/guide.txt"\n}',
  );
  await writeFile(
    path.join(root, guide),
    "See contexts/testing/assets/data.json\nhttps://example.com/lenses/unused.csv\n",
  );
  await writeFile(path.join(root, "lenses/unused.csv"), "ignored");
  const report = await graph(root);
  assert.deepEqual(
    report.nodes.map((node) => [node.sourcePath, node.kind]).sort(),
    [
      [manifest, "asset"],
      [policy, "context"],
      [guide, "asset"],
    ],
  );
  assert.deepEqual(
    report.edges
      .map((edge) => [edge.sourcePath, edge.targetPath, edge.kind])
      .sort(),
    [
      [manifest, guide, "statically_references"],
      [policy, manifest, "statically_references"],
      [guide, manifest, "statically_references"],
    ],
  );
  assert.equal(
    report.edges.find((edge) => edge.sourcePath === manifest)?.evidence
      ?.startLine,
    2,
  );
  for (const [view, focus] of [
    ["dependencies", "testing.policy"],
    ["asset-impact", guide],
  ] as const) {
    const result = await withCapturedConsole(() =>
      main([
        "graph",
        root,
        "--view",
        view,
        "--focus",
        focus,
        "--format",
        "json",
      ]),
    );
    assert.equal(result.code, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).nodes.length, 3);
  }
  await writeFile(
    path.join(root, "renma.config.json"),
    JSON.stringify({ exclude: ["lenses"] }),
  );
  const excluded = await graph(root);
  assert.deepEqual(excluded.nodes.map((node) => node.sourcePath).sort(), [
    manifest,
    policy,
  ]);
});

test("Skill data references cross into Lens assets and stop at opaque files", async () => {
  const root = await fixture();
  await writeSkill(root, "demo", {});
  await mkdir(path.join(root, "skills/demo/assets"));
  await mkdir(path.join(root, "lenses"));
  await appendFile(
    path.join(root, "skills/demo/SKILL.md"),
    "\nRead `assets/settings.json`.\n",
  );
  const settings = "skills/demo/assets/settings.json";
  await writeFile(
    path.join(root, settings),
    '{"lenses/unused.txt":"lenses/config.JSON"}',
  );
  await writeFile(
    path.join(root, "lenses/config.JSON"),
    '{"file":"guide.txt","image":"logo.png"}',
  );
  await writeFile(path.join(root, "lenses/guide.txt"), "\0lenses/unused.txt");
  await writeFile(path.join(root, "lenses/logo.png"), "lenses/unused.txt");
  await writeFile(path.join(root, "lenses/unused.txt"), "unused");
  const report = await graph(root);
  assert.deepEqual(
    report.edges
      .filter((edge) => edge.kind === "statically_references")
      .map((edge) => edge.targetPath)
      .sort(),
    ["lenses/config.JSON", "lenses/guide.txt", "lenses/logo.png", settings],
  );
  assert.ok(
    !report.nodes.some((node) => node.sourcePath === "lenses/unused.txt"),
  );
});

test("full graph and BOM keep the two ends of duplicate IDs separate", async () => {
  const root = await fixture();
  for (const name of ["a", "b"]) {
    await writeSkill(root, name, {
      id: "same",
      requiresContext: [`contexts/test/${name}.md`],
    });
    await writeContext(root, "test", name, {});
    await writeFile(
      path.join(root, `contexts/test/${name}.md`),
      markdown({ id: "context.same", title: "# Same" }),
    );
  }
  const report = await bom(root);
  for (const name of ["a", "b"]) {
    const skill = `skills/${name}/SKILL.md`;
    const context = `contexts/test/${name}.md`;
    assert.deepEqual(
      report.assets
        .find((a) => a.sourcePath === skill)
        ?.dependencies.map((d) => d.targetPath),
      [context],
    );
    assert.deepEqual(
      report.assets
        .find((a) => a.sourcePath === context)
        ?.dependents.map((d) => d.sourcePath),
      [skill],
    );
    const result = await withCapturedConsole(() =>
      main([
        "graph",
        root,
        "--view",
        "full",
        "--focus",
        skill,
        "--format",
        "json",
      ]),
    );
    const focused = JSON.parse(result.stdout);
    assert.equal(focused.nodeCount, 2);
    assert.equal(focused.edgeCount, 1);
    assert.equal(focused.edges[0].targetPath, context);
  }
});

test("ambiguous context references are visible but do not expand in either direction", async () => {
  const root = await fixture();
  await writeSkill(root, "demo", { requiresContext: ["test.a"] });
  await writeContext(root, "test", "a", {});
  await writeFile(
    path.join(root, "contexts/test/b.md"),
    markdown({ id: "test.a", title: "# B" }),
  );
  for (const [view, focus] of [
    ["dependencies", "demo"],
    ["asset-impact", "contexts/test/a.md"],
    ["asset-impact", "contexts/test/b.md"],
  ] as const) {
    const result = await withCapturedConsole(() =>
      main([
        "graph",
        root,
        "--view",
        view,
        "--focus",
        focus,
        "--format",
        "json",
      ]),
    );
    const report = JSON.parse(result.stdout);
    assert.equal(report.nodeCount, 1);
    assert.deepEqual(
      report.edges.map((edge: { resolved: boolean }) => edge.resolved),
      view === "dependencies" ? [false] : [],
    );
  }
});

test("composition and impact keep exact path focus when an ID equals the path", async () => {
  const root = await fixture();
  const focus = "contexts/test/main.md";
  await writeSkill(root, "demo", { id: focus });
  await writeContext(root, "test", "main", {});
  for (const view of ["composition", "impact"]) {
    const result = await withCapturedConsole(() =>
      main([
        "graph",
        root,
        "--view",
        view,
        "--focus",
        focus,
        "--format",
        "json",
      ]),
    );
    assert.equal(result.code, 0);
    assert.deepEqual(
      JSON.parse(result.stdout).nodes.map(
        (n: { sourcePath: string }) => n.sourcePath,
      ),
      [focus],
    );
  }
});

test("graph projections keep distinct nodes for duplicate Skill IDs", async () => {
  const root = await fixture();
  for (const name of ["a", "b"]) {
    await writeSkill(root, name, {
      id: "same",
      requiresContext: [`${name}.test`],
    });
    await writeContext(root, name, "test", {});
  }
  const report = await graph(root);
  for (const view of ["summary", "workflow", "layered"] as const) {
    const mermaid = formatGraphMermaid(report, view);
    const id = (file: string) =>
      "node_" + report.nodes.findIndex((n) => n.sourcePath === file);
    for (const name of ["a", "b"]) {
      const from = id(`skills/${name}/SKILL.md`);
      const to = id(`contexts/${name}/test.md`);
      const label = view === "layered" ? "requires_context" : "requires";
      assert.ok(mermaid.includes(`${from} -->|${label}| ${to}`), mermaid);
    }
  }
});

test("inspect and layered edges retain declared Lens kinds for incorrect and missing targets", async () => {
  const root = await fixture();
  await mkdir(path.join(root, ".git"));
  await writeSkill(root, "demo", { requiresLens: ["context.real", "unknown"] });
  await writeContext(root, "context", "real", {});
  const result = await withCapturedConsole(() =>
    main([
      "inspect",
      path.join(root, "skills/demo/SKILL.md"),
      "--format",
      "json",
    ]),
  );
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(
    JSON.parse(result.stdout).asset.outboundDependencies.map(
      (edge: { kind: string }) => edge.kind,
    ),
    ["requires_lens", "requires_lens"],
  );
  const mermaid = formatGraphMermaid(await graph(root), "layered");
  assert.match(mermaid, /\|requires_lens\|/);
  assert.match(mermaid, /\|requires_lens unresolved\|/);
});

test("graph focus accepts the same relative path spellings as declared dependencies", async () => {
  const root = await fixture();
  await writeSkill(root, "demo", { requiresContext: ["test.a"] });
  await writeContext(root, "test", "a", {});
  for (const view of [
    "full",
    "composition",
    "impact",
    "dependencies",
    "asset-impact",
    "executable",
  ]) {
    const run = (focus: string) =>
      withCapturedConsole(() =>
        main([
          "graph",
          root,
          "--view",
          view,
          "--focus",
          focus,
          "--format",
          "json",
        ]),
      );
    const exact = await run("skills/demo/SKILL.md");
    assert.equal(exact.code, 0, view);
    for (const ref of [
      "./skills//demo/SKILL.md",
      "skills\\demo\\SKILL.md",
      path.join(root, "skills/demo/SKILL.md"),
    ]) {
      const result = await run(ref);
      assert.equal(result.code, 0, view + " " + ref);
      assert.deepEqual(JSON.parse(result.stdout), JSON.parse(exact.stdout));
    }
  }
});

test("derived support edges retain exact paths when local IDs repeat", async () => {
  const root = await fixture();
  await writeSkill(root, "demo", {});
  const dir = "skills/demo/references";
  await mkdir(path.join(root, dir), { recursive: true });
  await appendFile(
    path.join(root, "skills/demo/SKILL.md"),
    "\nRead [B](references/b.md).\n",
  );
  for (const name of ["a", "b"]) {
    await writeFile(
      path.join(root, dir, name + ".md"),
      "---\nid: ref.shared\n---\n" + (name === "b" ? "[A](./a.md)" : "# A"),
    );
  }
  const report = await graph(root);
  const a = dir + "/a.md";
  const b = dir + "/b.md";
  assert.deepEqual(
    report.edges
      .filter((e) => e.kind === "owns_local_resource")
      .map((e) => e.targetPath)
      .sort(),
    [a, b],
  );
  const result = await withCapturedConsole(() =>
    main([
      "graph",
      root,
      "--view",
      "dependencies",
      "--focus",
      "skills/demo/SKILL.md",
      "--format",
      "json",
    ]),
  );
  const { edges } = JSON.parse(result.stdout) as typeof report;
  assert.deepEqual(edges.map((e) => [e.sourcePath, e.targetPath]).sort(), [
    ["skills/demo/SKILL.md", b],
    [b, a],
  ]);
});
