import { captureProcessOutput as withCapturedConsole } from "./process-output.js";
import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { main } from "../src/cli.js";
import { RepositoryFixture } from "./repository-fixture.js";
import { buildInspectOutline } from "../src/commands/inspect.js";
import { buildMetadataSuggestion } from "../src/commands/suggest-metadata.js";

test("metadata verification uses the target repository even from a different workspace", async () => {
  const root = await realpath(await fixture());
  const nested = path.join(root, "target repo");
  await mkdir(path.join(nested, ".git"), { recursive: true });
  for (const [name, content] of [
    ["contexts/demo.md", "# Example"],
    ["skills/demo/SKILL.md", canonicalSkill("demo")],
  ] as const) {
    const target = path.join(nested, name);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
    const result = await withCapturedConsole(() =>
      main(["suggest-metadata", target, "--owner", "team"]),
    );
    assert.equal(result.code, 0, result.stderr);
    assert.ok(
      result.stdout.includes("renma scan '" + nested + "' --fail-on high"),
    );
    if (name.startsWith("contexts"))
      assert.ok(result.stdout.includes("renma ownership '" + nested + "'"));
    assert.doesNotMatch(result.stdout, /renma (scan|ownership) \./);
  }
});

test("suggest-metadata prompt reports blocked legacy Skill migration", async () => {
  const root = await fixture();
  const target = path.join(
    root,
    "skills",
    "testing",
    "spec-review",
    "SKILL.md",
  );
  await mkdir(path.dirname(target), { recursive: true });
  const original = [
    "---",
    "status: experimental",
    "---",
    "# Spec Review",
    "",
    "Keep this body intact.",
    "",
  ].join("\n");
  await writeFile(target, original);

  const result = await withCapturedConsole(() =>
    main(["suggest-metadata", target, "--format", "prompt"]),
  );
  const after = await readFile(target, "utf8");

  assert.equal(result.code, 0);
  assert.equal(after, original);
  assert.match(result.stdout, /Review One-Way Agent Skills Migration/);
  assert.match(result.stdout, /Preserve the Markdown body/);
  assert.match(
    result.stdout,
    /If present, move only recognized pre-0\.16 Renma Skill fields/,
  );
  assert.match(result.stdout, /Source format: `renma-legacy`/);
  assert.match(result.stdout, /renma\.status: `experimental`/);
  assert.match(result.stdout, /description: No unambiguous, usable/);
  assert.match(result.stdout, /not generated while migration is blocked/);
  assert.doesNotMatch(result.stdout, /renma guide skill/);
  assert.match(
    result.stdout,
    /confirm the Skill's intent using platform-native Skill authoring guidance/,
  );
  assert.match(
    result.stdout,
    /Do not apply a candidate while Renma cannot generate it safely/,
  );
  assert.match(result.stdout, /Correct the source evidence/);
  assert.match(result.stdout, /renma suggest-metadata <SKILL\.md>/);
  assert.match(result.stdout, /renma scan [^`\n]+ --fail-on high/);
  assert.doesNotMatch(
    result.stdout,
    /Apply only the intended metadata or migration changes/,
  );
});

test("suggest-metadata does not invent a migration source from owner input", async () => {
  const root = await fixture();
  const target = path.join(
    root,
    "skills",
    "testing",
    "spec-review",
    "SKILL.md",
  );
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, "# Spec Review\n\nKeep this body intact.\n");

  const result = await withCapturedConsole(() =>
    main([
      "suggest-metadata",
      target,
      "--owner",
      "qa-platform",
      "--format",
      "prompt",
    ]),
  );

  assert.equal(result.code, 0);
  assert.match(result.stdout, /Source format: `unknown`/);
  assert.match(result.stdout, /Direction: `none`/);
  assert.match(result.stdout, /frontmatter: Migration is unsafe/);
  assert.doesNotMatch(result.stdout, /renma\.owner: `qa-platform`/);
});

test("suggest-metadata JSON exposes the Skill migration contract", async () => {
  const root = await fixture();
  const target = path.join(
    root,
    "skills",
    "testing",
    "spec-review",
    "SKILL.md",
  );
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, "# Spec Review\n\nKeep this body intact.\n");

  const result = await withCapturedConsole(() =>
    main(["suggest-metadata", target, "--format", "json"]),
  );
  const suggestion = JSON.parse(result.stdout) as {
    schemaVersion: string;
    kind: string;
    ownerProvided: boolean;
    suggestedMode: string;
    candidateMetadata: Record<string, string>;
    blockedMetadata: Array<{ field: string; reason: string }>;
    instructions: string[];
    agentSkills: { sourceFormat: string; direction: string };
  };

  assert.equal(result.code, 0);
  assert.equal(suggestion.schemaVersion, "renma.metadata-suggestion.v1");
  assert.equal(suggestion.kind, "skill");
  assert.equal(suggestion.suggestedMode, "agent-skills-migration");
  assert.equal(suggestion.ownerProvided, false);
  assert.deepEqual(suggestion.candidateMetadata, {});
  assert.equal(suggestion.agentSkills.sourceFormat, "unknown");
  assert.equal(suggestion.agentSkills.direction, "none");
  assert.equal(suggestion.blockedMetadata[0]?.field, "frontmatter");
  assert.ok(
    suggestion.instructions.includes(
      "Preserve the Markdown body and existing standard Agent Skills fields.",
    ),
  );
  assert.deepEqual(Object.keys(suggestion), [
    "schemaVersion",
    "path",
    "kind",
    "suggestedMode",
    "decisionStatus",
    "decision",
    "classification",
    "ownerProvided",
    "instructions",
    "candidateMetadata",
    "blockedMetadata",
    "nextActions",
    "agentSkills",
  ]);
  assert.equal("nextSteps" in suggestion, false);
});

test("suggest-metadata proposes no migration or rewrite for canonical release-prep", async () => {
  const target = "skills/release-prep/SKILL.md";
  const original = await readFile(target, "utf8");
  const result = await withCapturedConsole(() =>
    main(["suggest-metadata", target, "--format", "json"]),
  );
  const suggestion = JSON.parse(result.stdout) as {
    schemaVersion: string;
    instructions: string[];
    blockedMetadata: Array<{ field: string; reason: string }>;
    agentSkills: {
      sourceFormat: string;
      direction: string;
      proposalKind: string;
      canonicalFrontmatter?: string;
      candidateRenmaMetadata: Record<string, string>;
    };
  };
  const after = await readFile(target, "utf8");

  assert.equal(result.code, 0);
  assert.equal(suggestion.agentSkills.sourceFormat, "agent-skills");
  assert.equal(suggestion.agentSkills.direction, "none");
  assert.equal(suggestion.agentSkills.proposalKind, "none");
  assert.deepEqual(Object.keys(suggestion), [
    "schemaVersion",
    "path",
    "kind",
    "suggestedMode",
    "decisionStatus",
    "decision",
    "classification",
    "ownerProvided",
    "instructions",
    "candidateMetadata",
    "blockedMetadata",
    "nextActions",
    "agentSkills",
  ]);
  assert.deepEqual(suggestion.blockedMetadata, []);
  assert.equal(
    Object.hasOwn(suggestion.agentSkills, "canonicalFrontmatter"),
    false,
  );
  assert.deepEqual(suggestion.agentSkills.candidateRenmaMetadata, {});
  assert.equal(after, original);
  assert.ok(
    suggestion.instructions.includes(
      "Do not propose reverse migration or an unnecessary frontmatter rewrite.",
    ),
  );

  const promptResult = await withCapturedConsole(() =>
    main(["suggest-metadata", target, "--format", "prompt"]),
  );

  assert.equal(promptResult.code, 0);
  assert.match(
    promptResult.stdout,
    /Inspect Canonical Agent Skill \(No Migration Proposed\)/,
  );
  assert.doesNotMatch(promptResult.stdout, /renma guide skill/);
  assert.match(
    promptResult.stdout,
    /No metadata or migration change is proposed; this result alone does not justify changing the source/,
  );
  assert.match(
    promptResult.stdout,
    /If a separate authoring change is intended/,
  );
  assert.match(
    promptResult.stdout,
    /Only if a separate, intentional authoring change is made: run `renma scan [^`\n]+ --fail-on high` and repository-required checks for that change and stage/,
  );
  assert.match(promptResult.stdout, /rerun affected checks after corrections/);
  assert.match(
    promptResult.stdout,
    /If no separate change is intended, stop without manufacturing work/,
  );
  assert.match(
    promptResult.stdout,
    /Do not return or apply a frontmatter patch from this result/,
  );
  assert.match(
    promptResult.stdout,
    /Continue any separately requested Skill-body improvement within its authorized scope/,
  );
  assert.match(
    promptResult.stdout,
    /stop only when no other intended work remains/,
  );
  assert.doesNotMatch(promptResult.stdout, /- Run `renma scan \.`\./);
  assert.doesNotMatch(
    promptResult.stdout,
    /Apply only the intended metadata or migration changes/,
  );
  assert.doesNotMatch(
    promptResult.stdout,
    /Return (?:a|one) small reviewed (?:frontmatter )?patch/,
  );
  assert.equal(await readFile(target, "utf8"), original);
});

test("suggest-metadata keeps candidate application guidance for a real owner retrofit", async () => {
  const root = await fixture();
  const target = path.join(root, "skills", "spec-review", "SKILL.md");
  await mkdir(path.dirname(target), { recursive: true });
  const original = [
    "---",
    "name: spec-review",
    "description: Review specifications. Use when requirements need evidence-backed review.",
    "metadata:",
    "  renma.id: skill.spec-review",
    "---",
    "",
    "# Spec Review",
    "",
  ].join("\n");
  await writeFile(target, original);

  const result = await withCapturedConsole(() =>
    main([
      "suggest-metadata",
      target,
      "--owner",
      "qa-platform",
      "--format",
      "prompt",
    ]),
  );

  assert.equal(result.code, 0);
  assert.equal(result.stderr, "");
  assert.match(
    result.stdout,
    /Review Canonical Agent Skills Metadata Retrofit/,
  );
  assert.match(
    result.stdout,
    /Apply only the intended metadata or migration changes/,
  );
  assert.match(result.stdout, /Run `renma scan [^`\n]+ --fail-on high`/);
  assert.match(result.stdout, /Return a small reviewed frontmatter patch/);
  assert.doesNotMatch(result.stdout, /renma guide skill/);
  assert.doesNotMatch(
    result.stdout,
    /No metadata or migration change is proposed/,
  );
  assert.equal(await readFile(target, "utf8"), original);
});

test("suggest-metadata JSON records explicit owner without unsafe output", async () => {
  const root = await fixture();
  const target = path.join(
    root,
    "skills",
    "testing",
    "spec-review",
    "SKILL.md",
  );
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, "# Spec Review\n\nKeep this body intact.\n");

  const result = await withCapturedConsole(() =>
    main(["suggest-metadata", target, "--owner", "qa-platform", "--json"]),
  );
  const suggestion = JSON.parse(result.stdout) as {
    ownerProvided: boolean;
    candidateMetadata: Record<string, string>;
    blockedMetadata: Array<{ field: string; reason: string }>;
    agentSkills: {
      direction: string;
      candidateRenmaMetadata: Record<string, string>;
    };
  };

  assert.equal(result.code, 0);
  assert.equal(suggestion.ownerProvided, true);
  assert.deepEqual(suggestion.candidateMetadata, {});
  assert.equal(suggestion.agentSkills.direction, "none");
  assert.deepEqual(suggestion.agentSkills.candidateRenmaMetadata, {});
  assert.equal(suggestion.blockedMetadata[0]?.field, "frontmatter");
});

test("suggest-metadata preserves an existing owner in prompt", async () => {
  const root = await fixture();
  const target = path.join(root, "skills", "docs", "foo", "SKILL.md");
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(
    target,
    [
      "---",
      "id: skill.docs.foo",
      "title: Foo",
      "owner: docs",
      "---",
      "# Foo",
      "",
    ].join("\n"),
  );

  const result = await withCapturedConsole(() =>
    main(["suggest-metadata", target, "--format", "prompt"]),
  );

  assert.equal(result.code, 0);
  assert.match(result.stdout, /renma\.owner: `docs`/);
  assert.match(result.stdout, /description: No unambiguous, usable/);
  assert.doesNotMatch(
    result.stdout,
    /Canonical Frontmatter Candidate:\n\n```yaml/,
  );
});

test("suggest-metadata does not create owner candidate for same existing owner", async () => {
  const root = await fixture();
  const target = path.join(root, "skills", "qa", "foo", "SKILL.md");
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, canonicalSkill("foo", "qa-platform"));

  const result = await withCapturedConsole(() =>
    main(["suggest-metadata", target, "--owner", "qa-platform", "--json"]),
  );
  const suggestion = JSON.parse(result.stdout) as {
    candidateMetadata: Record<string, string>;
    suggestedMode: string;
    decisionStatus: string;
    decision: { reasonCode: string };
    blockedMetadata: Array<{ field: string; reason: string }>;
    instructions: string[];
    agentSkills: {
      candidateRenmaMetadata: Record<string, string>;
      canonicalFrontmatter?: string;
    };
  };

  assert.equal(result.code, 0);
  assert.equal(suggestion.suggestedMode, "no-proposal");
  assert.equal(suggestion.decisionStatus, "no-change-recommended");
  assert.equal(
    suggestion.decision.reasonCode,
    "canonical-agent-skill-no-change",
  );
  assert.deepEqual(suggestion.candidateMetadata, {});
  assert.deepEqual(suggestion.agentSkills.candidateRenmaMetadata, {});
  assert.equal("canonicalFrontmatter" in suggestion.agentSkills, false);
  assert.deepEqual(suggestion.blockedMetadata, []);
});

test("suggest-metadata blocks different explicit owner from replacing existing owner", async () => {
  const root = await fixture();
  const target = path.join(root, "skills", "docs", "foo", "SKILL.md");
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, canonicalSkill("foo", "docs"));

  const result = await withCapturedConsole(() =>
    main([
      "suggest-metadata",
      target,
      "--owner",
      "qa-platform",
      "--format",
      "prompt",
    ]),
  );

  assert.equal(result.code, 0);
  assert.match(
    result.stdout,
    /owner: Existing owner "docs" differs from explicitly provided owner "qa-platform"\. Human review is required before changing canonical Agent Skills metadata\./,
  );
  assert.match(
    result.stdout,
    /Do not return or apply a frontmatter patch while the decision is blocked\./,
  );
  assert.doesNotMatch(result.stdout, /renma\.owner: `qa-platform`/);
});

test("suggest-metadata JSON represents blocked owner replacement", async () => {
  const root = await fixture();
  const target = path.join(root, "skills", "docs", "foo", "SKILL.md");
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, canonicalSkill("foo", "docs"));

  const result = await withCapturedConsole(() =>
    main(["suggest-metadata", target, "--owner", "qa-platform", "--json"]),
  );
  const suggestion = JSON.parse(result.stdout) as {
    candidateMetadata: Record<string, string>;
    blockedMetadata: Array<{ field: string; reason: string }>;
    instructions: string[];
    decisionStatus: string;
    agentSkills: {
      candidateRenmaMetadata: Record<string, string>;
      canonicalFrontmatter?: string;
    };
  };

  assert.equal(result.code, 0);
  assert.equal("owner" in suggestion.candidateMetadata, false);
  assert.equal(suggestion.decisionStatus, "blocked");
  assert.deepEqual(
    suggestion.blockedMetadata.map((item) => item.field),
    ["owner"],
  );
  assert.deepEqual(suggestion.agentSkills.candidateRenmaMetadata, {});
  assert.equal("canonicalFrontmatter" in suggestion.agentSkills, false);
});

test("suggest-metadata rejects unsupported format", async () => {
  const result = await withCapturedConsole(() =>
    main(["suggest-metadata", "skills/demo/SKILL.md", "--format", "markdown"]),
  );

  assert.equal(result.code, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /--format must be either prompt or json\./);
});

test("suggest-metadata requires a target file", async () => {
  const result = await withCapturedConsole(() => main(["suggest-metadata"]));

  assert.equal(result.code, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /suggest-metadata requires a target file\./);
});

test("suggest-metadata reports missing file concisely", async () => {
  const root = await fixture();
  const target = path.join(root, "missing.md");

  const result = await withCapturedConsole(() =>
    main(["suggest-metadata", target]),
  );

  assert.equal(result.code, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /Could not read metadata target .*missing\.md/);
  assert.match(result.stderr, /file does not exist/);
  assert.doesNotMatch(result.stderr, /\n\s+at\s+/);
});

test("suggest-metadata reports directory target concisely", async () => {
  const root = await fixture();

  const result = await withCapturedConsole(() =>
    main(["suggest-metadata", root]),
  );

  assert.equal(result.code, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /Could not read metadata target/);
  assert.match(result.stderr, /target is a directory/);
  assert.doesNotMatch(result.stderr, /\n\s+at\s+/);
});

test("suggest-metadata preserves Unicode filenames and skips unusable ID leaves", async () => {
  const root = await fixture();
  for (const [relative, expected] of [
    ["contexts/dev/contexts/topic.md", "context.dev.contexts.topic"],
    ["contexts/contexts.md", "context.contexts"],
    ["lenses/dev/lenses/topic.md", "lens.dev.lenses.topic"],
    ["contexts/team/開発.md", "context.team.開発"],
    ["contexts/team/翻訳.md", "context.team.翻訳"],
    ["contexts/テスト/Cafe\u0301.md", "context.テスト.café"],
    ["lenses/team/確認.md", "lens.team.確認"],
    ["contexts/team/---.md", undefined],
  ] as const) {
    const target = path.join(root, relative);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, "# Example\n");
    const suggestion = await buildMetadataSuggestion(target);
    assert.equal(suggestion.candidateMetadata.id, expected, relative);
  }
});

test("suggest-metadata works for context assets", async () => {
  const root = await fixture();
  const target = path.join(
    root,
    "contexts",
    "testing",
    "boundary-value-analysis.md",
  );
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, "# Boundary Value Analysis\n\nReusable context.\n");

  const result = await withCapturedConsole(() =>
    main(["suggest-metadata", target, "--format", "json"]),
  );
  const suggestion = JSON.parse(result.stdout) as {
    kind: string;
    candidateMetadata: Record<string, string>;
  };

  assert.equal(result.code, 0);
  assert.equal(suggestion.kind, "context");
  assert.deepEqual(suggestion.candidateMetadata, {
    id: "context.testing.boundary-value-analysis",
    title: "Boundary Value Analysis",
  });

  const promptResult = await withCapturedConsole(() =>
    main(["suggest-metadata", target, "--format", "prompt"]),
  );
  assert.doesNotMatch(
    promptResult.stdout,
    /platform's standard Skill authoring guidance/,
  );
  assert.doesNotMatch(promptResult.stdout, /renma guide skill/);
  assert.match(promptResult.stdout, /renma scan [^`\n]+ --fail-on high/);
});

test("explicit suggest-metadata migrates historical Skill entrypoints without operational discovery", async () => {
  const root = await fixture();
  const fixtures = [
    {
      source: "skills/demo/skill.md",
      target: "skills/demo/SKILL.md",
      name: "demo",
      migration: "rename",
    },
    {
      source: "skills/testing/spec-review.skill.md",
      target: "skills/testing/spec-review/SKILL.md",
      name: "spec-review",
      migration: "move-and-rename",
    },
    {
      source: ".agents/skills/demo/skill.md",
      target: ".agents/skills/demo/SKILL.md",
      name: "demo",
      migration: "rename",
    },
    {
      source: ".agents/skills/testing/spec-review.skill.md",
      target: ".agents/skills/testing/spec-review/SKILL.md",
      name: "spec-review",
      migration: "move-and-rename",
    },
  ] as const;
  const original =
    "---\nid: skill.legacy\n---\n# Legacy\n\nUse this skill when reviewing legacy inputs.\n";

  for (const entry of fixtures) {
    const absolute = path.join(root, ...entry.source.split("/"));
    await mkdir(path.dirname(absolute), { recursive: true });
    await writeFile(absolute, original);
  }

  const textScan = await withCapturedConsole(() =>
    main(["scan", root, "--format", "text"]),
  );
  const jsonScan = await withCapturedConsole(() =>
    main(["scan", root, "--format", "json"]),
  );
  const report = JSON.parse(jsonScan.stdout) as {
    agentSkills: { results: Array<{ path: string }> };
    diagnostics: Array<{
      code: string;
      location?: { path?: string };
      message: string;
    }>;
  };

  for (const entry of fixtures) {
    assert.match(
      textScan.stdout,
      new RegExp(
        `renma suggest-metadata ${entry.source.replaceAll(".", "\\.")}`,
      ),
      entry.source,
    );
    assert.equal(
      report.agentSkills.results.some((item) => item.path === entry.source),
      false,
      entry.source,
    );
    assert.ok(
      report.diagnostics.some(
        (diagnostic) =>
          diagnostic.code === "LAYOUT-HISTORICAL-SKILL-ENTRYPOINT" &&
          diagnostic.location?.path === entry.source,
      ),
      entry.source,
    );

    const absoluteSource = path.join(root, ...entry.source.split("/"));
    const result = await withCapturedConsole(() =>
      main(["suggest-metadata", absoluteSource, "--format", "json"]),
    );
    const suggestion = JSON.parse(result.stdout) as {
      kind: string;
      suggestedMode: string;
      agentSkills: {
        sourcePath: string;
        targetPath: string;
        entrypointMigration: string;
        candidateAgentSkillsFields: Record<string, string>;
      };
    };

    assert.equal(suggestion.kind, "skill", entry.source);
    assert.equal(
      suggestion.suggestedMode,
      "agent-skills-migration",
      entry.source,
    );
    assert.equal(suggestion.agentSkills.sourcePath, entry.source, entry.source);
    assert.equal(suggestion.agentSkills.targetPath, entry.target, entry.source);
    assert.equal(
      suggestion.agentSkills.entrypointMigration,
      entry.migration,
      entry.source,
    );
    assert.equal(
      suggestion.agentSkills.candidateAgentSkillsFields.name,
      entry.name,
      entry.source,
    );
    assert.equal(
      await readFile(absoluteSource, "utf8"),
      original,
      entry.source,
    );
  }
});

test("historical Agent Skills filenames remain migration-only", async () => {
  const root = await fixture();
  const fixtures = [
    ["skills/demo/skill.md", "demo"],
    ["skills/testing/spec-review.skill.md", "spec-review"],
    [".agents/skills/demo/skill.md", "demo"],
    [".agents/skills/testing/spec-review.skill.md", "spec-review"],
  ] as const;

  for (const [source, name] of fixtures) {
    const target = path.join(root, ...source.split("/"));
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(
      target,
      `---
name: ${name}
description: Review ${name} inputs. Use when ${name} inputs need review.
---
# ${name}
`,
    );
  }

  const jsonResult = await withCapturedConsole(() =>
    main(["scan", root, "--format", "json"]),
  );
  const report = JSON.parse(jsonResult.stdout) as {
    agentSkills: { results: Array<{ path: string }> };
    diagnostics: Array<{ code: string; location?: { path?: string } }>;
  };

  for (const [source] of fixtures) {
    assert.equal(
      report.agentSkills.results.some((item) => item.path === source),
      false,
      source,
    );
    assert.ok(
      report.diagnostics.some(
        (diagnostic) =>
          diagnostic.code === "LAYOUT-HISTORICAL-SKILL-ENTRYPOINT" &&
          diagnostic.location?.path === source,
      ),
      source,
    );

    const suggestionResult = await withCapturedConsole(() =>
      main([
        "suggest-metadata",
        path.join(root, ...source.split("/")),
        "--format",
        "json",
      ]),
    );
    const suggestion = JSON.parse(suggestionResult.stdout) as {
      agentSkills: {
        direction: string;
        canonicalFrontmatter?: string;
      };
    };
    assert.equal(
      suggestion.agentSkills.direction,
      "legacy-to-agent-skills",
      source,
    );
    assert.ok(suggestion.agentSkills.canonicalFrontmatter, source);
  }
});

test("suggest-metadata does not infer a Skill from ambiguous absolute roots", async () => {
  const root = await fixture();
  const target = path.join(
    root,
    "skills",
    "demo",
    "references",
    "skills",
    "example",
    "SKILL.md",
  );
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(
    target,
    "---\nname: example\ndescription: Review examples. Use when examples need review.\n---\n",
  );

  const suggestion = await buildMetadataSuggestion(target);
  assert.notEqual(suggestion.kind, "skill");
  assert.equal(suggestion.agentSkills, undefined);
});

test("suggest-metadata uses one repository-relative Skill path from a nested repository parent", async () => {
  const workspace = await fixture();
  const repository = path.join(workspace, "repo");
  await mkdir(path.join(repository, ".git"), { recursive: true });

  const canonical = path.join(repository, "skills", "foo", "SKILL.md");
  await mkdir(path.dirname(canonical), { recursive: true });
  await writeFile(canonical, canonicalSkill("foo"));

  const previousDirectory = process.cwd();
  try {
    process.chdir(workspace);
    const ownerRetrofit = await jsonSuggestion([
      "repo/skills/foo/SKILL.md",
      "--owner",
      "qa-platform",
    ]);
    assert.equal(ownerRetrofit.kind, "skill");
    assert.equal(ownerRetrofit.suggestedMode, "agent-skills-metadata-retrofit");
    assert.equal(ownerRetrofit.decisionStatus, "deterministic");
    assert.equal(ownerRetrofit.agentSkills.sourcePath, "skills/foo/SKILL.md");
    assert.equal(ownerRetrofit.agentSkills.targetPath, "skills/foo/SKILL.md");
    assert.equal(
      ownerRetrofit.agentSkills.candidateRenmaMetadata["renma.owner"],
      "qa-platform",
    );
    const inspectResult = await withCapturedConsole(() =>
      main(["inspect", "repo/skills/foo/SKILL.md", "--format", "json"]),
    );
    const inspected = JSON.parse(inspectResult.stdout) as {
      classification: { kind: string; matchedRule: string };
      repositoryBoundary: {
        state: string;
        root: string;
        relativePath: string;
      };
    };
    assert.equal(inspectResult.code, 0);
    assert.equal(
      inspected.classification.kind,
      ownerRetrofit.classification.kind,
    );
    assert.equal(
      inspected.classification.matchedRule,
      ownerRetrofit.classification.matchedRule,
    );
    assert.equal(inspected.repositoryBoundary.state, "resolved");
    assert.equal(inspected.repositoryBoundary.root, await realpath(repository));
    assert.equal(
      inspected.repositoryBoundary.relativePath,
      "skills/foo/SKILL.md",
    );

    await writeFile(canonical, canonicalSkill("foo", "qa-platform"));
    const sameOwner = await jsonSuggestion([
      "repo/skills/foo/SKILL.md",
      "--owner",
      "qa-platform",
    ]);
    assert.equal(sameOwner.suggestedMode, "no-proposal");
    assert.equal(sameOwner.decisionStatus, "no-change-recommended");
    assert.equal(
      sameOwner.decision.reasonCode,
      "canonical-agent-skill-no-change",
    );
    assert.deepEqual(sameOwner.candidateMetadata, {});
    assert.deepEqual(sameOwner.agentSkills.candidateRenmaMetadata, {});
    assert.equal("canonicalFrontmatter" in sameOwner.agentSkills, false);
    const sameOwnerPrompt = await withCapturedConsole(() =>
      main([
        "suggest-metadata",
        "repo/skills/foo/SKILL.md",
        "--owner",
        "qa-platform",
        "--format",
        "prompt",
      ]),
    );
    assert.doesNotMatch(
      sameOwnerPrompt.stdout,
      /Return (?:a|one) small reviewed/,
    );

    await rm(canonical);
    const lowercase = path.join(repository, "skills", "foo", "skill.md");
    await writeFile(lowercase, canonicalSkill("foo"));
    const unrelatedParentCollision = path.join(
      workspace,
      "skills",
      "foo",
      "SKILL.md",
    );
    await mkdir(path.dirname(unrelatedParentCollision), { recursive: true });
    await writeFile(unrelatedParentCollision, canonicalSkill("foo"));
    const rename = await jsonSuggestion(["repo/skills/foo/skill.md"]);
    assert.equal(rename.agentSkills.entrypointMigration, "rename");
    assert.equal(rename.agentSkills.direction, "legacy-to-agent-skills");
    assert.equal(rename.agentSkills.sourcePath, "skills/foo/skill.md");
    assert.equal(rename.agentSkills.targetPath, "skills/foo/SKILL.md");
    assert.equal(
      rename.blockedMetadata.some(
        (item: { field: string }) => item.field === "targetPath",
      ),
      false,
    );

    const flat = path.join(
      repository,
      "skills",
      "testing",
      "spec-review.skill.md",
    );
    await mkdir(path.dirname(flat), { recursive: true });
    await writeFile(flat, canonicalSkill("spec-review"));
    const unrelatedFlatCollision = path.join(
      workspace,
      "skills",
      "testing",
      "spec-review",
      "SKILL.md",
    );
    await mkdir(path.dirname(unrelatedFlatCollision), { recursive: true });
    await writeFile(unrelatedFlatCollision, canonicalSkill("spec-review"));
    const move = await jsonSuggestion([
      "repo/skills/testing/spec-review.skill.md",
    ]);
    assert.equal(move.agentSkills.entrypointMigration, "move-and-rename");
    assert.equal(
      move.agentSkills.sourcePath,
      "skills/testing/spec-review.skill.md",
    );
    assert.equal(
      move.agentSkills.targetPath,
      "skills/testing/spec-review/SKILL.md",
    );
    assert.equal(
      move.blockedMetadata.some(
        (item: { field: string }) => item.field === "targetPath",
      ),
      false,
    );

    const agentCanonical = path.join(
      repository,
      ".agents",
      "skills",
      "foo",
      "SKILL.md",
    );
    await mkdir(path.dirname(agentCanonical), { recursive: true });
    await writeFile(agentCanonical, canonicalSkill("foo", "qa-platform"));
    const agentNoChange = await jsonSuggestion([
      "repo/.agents/skills/foo/SKILL.md",
    ]);
    assert.equal(agentNoChange.kind, "skill");
    assert.equal(agentNoChange.suggestedMode, "no-proposal");
    assert.equal(
      agentNoChange.agentSkills.sourcePath,
      ".agents/skills/foo/SKILL.md",
    );

    await rm(agentCanonical);
    const agentLowercase = path.join(
      repository,
      ".agents",
      "skills",
      "foo",
      "skill.md",
    );
    await writeFile(agentLowercase, canonicalSkill("foo"));
    const agentRename = await jsonSuggestion([
      "repo/.agents/skills/foo/skill.md",
    ]);
    assert.equal(agentRename.agentSkills.entrypointMigration, "rename");
    assert.equal(
      agentRename.agentSkills.sourcePath,
      ".agents/skills/foo/skill.md",
    );
    assert.equal(
      agentRename.agentSkills.targetPath,
      ".agents/skills/foo/SKILL.md",
    );
  } finally {
    process.chdir(previousDirectory);
  }
});

test("suggest-metadata safely normalizes repository-relative dot segments", async () => {
  const root = await fixture();
  const source = path.join(root, "skills", "demo", "skill.md");
  const docsTarget = path.join(root, "docs", "SKILL.md");
  await mkdir(path.dirname(source), { recursive: true });
  await mkdir(path.dirname(docsTarget), { recursive: true });
  const original = `---
name: demo
description: Review demo inputs. Use when demo inputs need review.
---
# Demo
`;
  await writeFile(source, original);
  await writeFile(docsTarget, "# Documentation\n");

  const previousDirectory = process.cwd();
  try {
    process.chdir(root);
    const result = await withCapturedConsole(() =>
      main(["suggest-metadata", "./skills/demo/skill.md", "--format", "json"]),
    );
    const suggestion = JSON.parse(result.stdout) as {
      kind: string;
      suggestedMode: string;
      agentSkills: {
        sourcePath: string;
        targetPath: string;
        entrypointMigration: string;
      };
    };

    assert.equal(suggestion.kind, "skill");
    assert.equal(suggestion.suggestedMode, "agent-skills-migration");
    assert.equal(suggestion.agentSkills.sourcePath, "skills/demo/skill.md");
    assert.equal(suggestion.agentSkills.targetPath, "skills/demo/SKILL.md");
    assert.equal(suggestion.agentSkills.entrypointMigration, "rename");
    assert.equal(await readFile(source, "utf8"), original);

    for (const escaped of [
      "skills/../docs/SKILL.md",
      "skills/demo/../../docs/SKILL.md",
      ".agents/skills/../../docs/SKILL.md",
    ]) {
      const escapedSuggestion = await buildMetadataSuggestion(escaped);
      assert.notEqual(escapedSuggestion.kind, "skill", escaped);
      assert.equal(escapedSuggestion.agentSkills, undefined, escaped);
    }
  } finally {
    process.chdir(previousDirectory);
  }
});

async function fixture(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "renma-suggest-metadata-"));
  await mkdir(path.join(root, ".git"));
  return root;
}

function canonicalSkill(name: string, owner?: string): string {
  return [
    "---",
    `name: ${name}`,
    `description: Review ${name}. Use when ${name} review is needed.`,
    ...(owner ? ["metadata:", `  renma.owner: ${owner}`] : []),
    "---",
    `# ${name}`,
    "",
  ].join("\n");
}

interface JsonMetadataSuggestion {
  kind: string;
  suggestedMode: string;
  decisionStatus: string;
  decision: { reasonCode: string };
  classification: { kind: string; matchedRule: string };
  candidateMetadata: Record<string, string>;
  blockedMetadata: Array<{ field: string; reason: string }>;
  agentSkills: {
    sourcePath: string;
    targetPath: string;
    direction: string;
    entrypointMigration: string;
    candidateRenmaMetadata: Record<string, string>;
    canonicalFrontmatter?: string;
  };
}

async function jsonSuggestion(args: string[]): Promise<JsonMetadataSuggestion> {
  const result = await withCapturedConsole(() =>
    main(["suggest-metadata", ...args, "--format", "json"]),
  );
  assert.equal(result.code, 0);
  assert.equal(result.stderr, "");
  return JSON.parse(result.stdout);
}

test("raw support files never receive Markdown metadata overrides", async () => {
  const root = await fixture();
  await mkdir(path.join(root, "skills/demo"), { recursive: true });
  await writeFile(
    path.join(root, "skills/demo/SKILL.md"),
    canonicalSkill("demo"),
  );
  for (const name of [
    "contexts/scripts/demo.py",
    "contexts/assets/settings.json",
    "skills/demo/scripts/demo.py",
    "skills/demo/assets/picture.png",
  ]) {
    const target = path.join(root, name);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, "raw");
    const result = await buildMetadataSuggestion(target, { owner: "team" });
    assert.equal(result.suggestedMode, "no-proposal", name);
    assert.deepEqual(result.candidateMetadata, {});
    if (name.startsWith("skills/"))
      assert.equal(result.classification.parentResolution, "resolved");
  }
});
test("invalid or ambiguous frontmatter suppresses all candidates", async () => {
  const root = await fixture();
  await mkdir(path.join(root, "contexts"));
  const target = path.join(root, "contexts/demo.md");
  for (const content of [
    "owner: a\nowner: b",
    "owner: [team]",
    "id: [",
    "title: a\ntitle: b",
  ]) {
    await writeFile(target, "---\n" + content + "\n---\n# Demo");
    const result = await buildMetadataSuggestion(target, { owner: "team" });
    assert.equal(result.decisionStatus, "blocked", content);
    assert.deepEqual(result.candidateMetadata, {});
    assert.equal(result.blockedMetadata[0]?.field, "frontmatter");
  }
});

test("binary Markdown targets preserve byte counts and receive no metadata edits", async (t) => {
  const repo = await RepositoryFixture.create({ testContext: t });
  await repo.skill("demo");
  for (const file of [
    "contexts/test.md",
    "skills/demo/assets/notes.md",
    "skills/binary/SKILL.md",
  ]) {
    for (const bytes of [
      Buffer.from("# Test\n", "utf16le"),
      Buffer.from([0xff, 0xde, 0xff]),
    ]) {
      const target = await repo.write(file, bytes);
      const outline = await buildInspectOutline(target);
      assert.equal(outline.bytes, bytes.length);
      assert.equal(outline.lineCount, 0);
      const result = await buildMetadataSuggestion(target, { owner: "team" });
      assert.equal(result.suggestedMode, "no-proposal", file);
      assert.deepEqual(result.candidateMetadata, {});
    }
  }
});

test("metadata prompts preserve backticks in paths, owners and verification commands", async (t) => {
  const repo = await RepositoryFixture.create({ testContext: t });
  await repo.write("repo`dir/.git/HEAD", "ref: refs/heads/main\n");
  const file = await repo.write("repo`dir/contexts/a`b.md", "# Test\n");
  const result = await withCapturedConsole(() =>
    main(["suggest-metadata", file, "--owner", "qa`team"]),
  );
  assert.equal(result.code, 0, result.stderr);
  assert.ok(
    result.stdout.includes(
      "- Path: ``" + file.split(path.sep).join("/") + "``",
    ),
  );
  assert.ok(result.stdout.includes("- owner: ``qa`team``"));
  assert.match(
    result.stdout,
    /- Run ``renma scan .*repo`dir.* --format json``\./,
  );
});
