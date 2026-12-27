import { captureProcessOutput as capture } from "./process-output.js";
import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fromMarkdown } from "mdast-util-from-markdown";

import {
  parseRenmaFrontmatter,
  parseAgentSkillFrontmatter,
} from "../src/yaml-frontmatter.js";
import { main } from "../src/cli.js";
import { readiness } from "../src/commands/readiness.js";
import { buildScaffoldBundle } from "../src/commands/scaffold.js";
import { DEFAULT_CONFIG } from "../src/config.js";
import { DIAGNOSTIC_IDS } from "../src/diagnostic-ids.js";
import { parseDocument } from "../src/markdown.js";
import { runRules } from "../src/rules.js";
import {
  RENMA_SCAFFOLD_PLACEHOLDER_MARKERS,
  RENMA_SCAFFOLD_PLACEHOLDERS,
  type RenmaScaffoldPlaceholderKind,
  type RenmaScaffoldPlaceholderName,
} from "../src/scaffold-placeholders.js";
import { scan } from "../src/scanner.js";

const PLACEHOLDER_ID = DIAGNOSTIC_IDS.QUAL_RENMA_SCAFFOLD_PLACEHOLDER;

test("scaffold evidence belongs to each document, even when paths repeat", () => {
  const parseSkill = (body: string) => {
    const content = `---\nname: demo\ndescription: Use when reviewing repository files.\n---\n# Demo\n${body}\n`;
    return parseDocument({
      path: "skills/demo/SKILL.md",
      absolutePath: "/skills/demo/SKILL.md",
      kind: "skill",
      sizeBytes: Buffer.byteLength(content),
      contentClassification: "text",
      markdownParserEligible: true,
      content,
    });
  };
  const starter = parseSkill(
    RENMA_SCAFFOLD_PLACEHOLDERS.skill.reviewInstruction,
  );
  const authored = parseSkill("Verify changes with npm test.");
  const placeholders = (documents: Parameters<typeof runRules>[0]) =>
    runRules(documents, DEFAULT_CONFIG).filter(
      (finding) => finding.id === PLACEHOLDER_ID,
    );

  const expected = placeholders([starter]);
  assert.equal(expected.length, 1);
  assert.equal(expected[0]?.details?.placeholder, "reviewInstruction");
  assert.deepEqual(placeholders([authored]), []);
  assert.deepEqual(placeholders([starter, authored]), expected);
  assert.deepEqual(placeholders([authored, starter]), expected);
});

test("untouched Skill and Context scaffolds retain precise High placeholder evidence", async (t) => {
  const skillRoot = await repositoryFixture(t);
  const skillPath = await writeScaffold(skillRoot, "skill");
  const skillResult = await scan(skillRoot);
  const skillFindings = skillResult.findings.filter(
    (finding) => finding.id === PLACEHOLDER_ID,
  );

  assert.equal(skillFindings.length, 6);
  assert.ok(skillFindings.every((finding) => finding.severity === "high"));
  assert.deepEqual(
    skillFindings.map((finding) => finding.details?.placeholder),
    [
      "description",
      "purpose",
      "requiredInput",
      "inspectInstruction",
      "reviewInstruction",
      "expectedOutput",
    ],
  );
  const description = skillFindings.find(
    (finding) => finding.details?.placeholder === "description",
  );
  assert.equal(description?.evidence.path, "skills/demo/SKILL.md");
  assert.equal(description?.evidence.startLine, 3);
  assert.equal(
    description?.evidence.snippet,
    `description: ${RENMA_SCAFFOLD_PLACEHOLDERS.skill.description}`,
  );
  assert.match(await readFile(skillPath, "utf8"), /## Required Inputs/);

  const contextRoot = await repositoryFixture(t);
  await writeScaffold(contextRoot, "context");
  const contextFindings = (await scan(contextRoot)).findings.filter(
    (finding) => finding.id === PLACEHOLDER_ID,
  );
  assert.deepEqual(
    contextFindings.map((finding) => [
      finding.details?.placeholder,
      finding.severity,
      finding.evidence.snippet,
    ]),
    [
      ["summary", "high", RENMA_SCAFFOLD_PLACEHOLDERS.context.summary],
      ["appliesWhen", "high", RENMA_SCAFFOLD_PLACEHOLDERS.context.appliesWhen],
      [
        "doesNotApplyWhen",
        "high",
        RENMA_SCAFFOLD_PLACEHOLDERS.context.doesNotApplyWhen,
      ],
    ],
  );
});

test("partially edited scaffolds report the one exact marker that remains", async (t) => {
  for (const fixture of [
    { kind: "skill" as const, remaining: "purpose" as const },
    { kind: "context" as const, remaining: "doesNotApplyWhen" as const },
  ]) {
    const root = await repositoryFixture(t);
    const target = await writeScaffold(root, fixture.kind);
    const content = await readFile(target, "utf8");
    await writeFile(
      target,
      replaceScaffoldMarkers(content, fixture.kind, fixture.remaining),
    );

    const findings = (await scan(root)).findings.filter(
      (finding) => finding.id === PLACEHOLDER_ID,
    );
    assert.equal(findings.length, 1, fixture.kind);
    assert.equal(findings[0]?.details?.placeholder, fixture.remaining);
    assert.equal(findings[0]?.evidence.snippet, markerText(fixture.remaining));
  }
});

test("completed scaffolds and near-neighbor prose do not match Renma residue", async (t) => {
  for (const kind of ["skill", "context"] as const) {
    const completedRoot = await repositoryFixture(t);
    const completedTarget = await writeScaffold(completedRoot, kind);
    const generated = await readFile(completedTarget, "utf8");
    await writeFile(completedTarget, replaceScaffoldMarkers(generated, kind));
    assert.equal(
      (await scan(completedRoot)).findings.some(
        (finding) => finding.id === PLACEHOLDER_ID,
      ),
      false,
      `${kind} completed`,
    );

    const neighborRoot = await repositoryFixture(t);
    const neighborTarget = await writeScaffold(neighborRoot, kind);
    let neighbor = await readFile(neighborTarget, "utf8");
    for (const marker of RENMA_SCAFFOLD_PLACEHOLDER_MARKERS.filter(
      (candidate) => candidate.kind === kind,
    )) {
      neighbor = neighbor.replace(
        marker.text,
        `${marker.text} This adjacent author-owned sentence changes the exact marker.`,
      );
    }
    await writeFile(neighborTarget, neighbor);
    assert.equal(
      (await scan(neighborRoot)).findings.some(
        (finding) => finding.id === PLACEHOLDER_ID,
      ),
      false,
      `${kind} near neighbor`,
    );
  }
});

test("scaffold resource conflicts leave the skill retryable and preserve existing content", async (t) => {
  const root = await repositoryFixture(t);
  const parent = path.join(root, "skills", "demo");
  const target = path.join(parent, "SKILL.md");
  const scripts = path.join(parent, "scripts");
  const asset = path.join(parent, "assets", "keep.txt");
  await mkdir(path.dirname(asset), { recursive: true });
  await writeFile(asset, "keep");
  await writeFile(scripts, "conflict");
  const scaffold = (resources: string) =>
    capture(() =>
      main([
        "scaffold",
        "skill",
        target,
        "--owner",
        "team",
        "--resources",
        resources,
      ]),
    );
  const failed = await scaffold("assets,references,scripts");
  assert.equal(failed.code, 2);
  assert.equal(failed.stdout, "");
  assert.deepEqual((await readdir(parent)).sort(), ["assets", "scripts"]);
  assert.equal(await readFile(scripts, "utf8"), "conflict");
  await rm(scripts);
  assert.equal((await scaffold("assets,scripts")).code, 0);
  const original = await readFile(target, "utf8");
  assert.equal((await scaffold("scripts,references")).code, 2);
  assert.deepEqual((await readdir(parent)).sort(), [
    "SKILL.md",
    "assets",
    "scripts",
  ]);
  assert.equal(await readFile(target, "utf8"), original);
  assert.equal(await readFile(asset, "utf8"), "keep");
});

test("strict High scan fails in JSON and text for an untouched scaffold", async (t) => {
  const root = await repositoryFixture(t);
  await capture(() => main(["init", root]));
  await capture(() =>
    main([
      "scaffold",
      "skill",
      path.join(root, "skills", "demo", "SKILL.md"),
      "--owner",
      "maintainers",
    ]),
  );

  const json = await capture(() =>
    main(["scan", root, "--fail-on", "high", "--strict", "--format", "json"]),
  );
  assert.equal(json.code, 1);
  const parsed = JSON.parse(json.stdout) as {
    diagnostics: Array<{
      code: string;
      location?: { path: string; startLine?: number; snippet?: string };
    }>;
  };
  const diagnostic = parsed.diagnostics.find(
    ({ code }) => code === PLACEHOLDER_ID,
  );
  assert.equal(diagnostic?.location?.path, "skills/demo/SKILL.md");
  assert.ok((diagnostic?.location?.startLine ?? 0) > 0);
  assert.match(diagnostic?.location?.snippet ?? "", /^description:/);

  const text = await capture(() =>
    main(["scan", root, "--fail-on", "high", "--strict", "--format", "text"]),
  );
  assert.equal(text.code, 1);
  assert.match(text.stdout, /HIGH QUAL-RENMA-SCAFFOLD-PLACEHOLDER/);
  assert.match(text.stdout, /skills\/demo\/SKILL\.md:3/);
  assert.match(text.stdout, /evidence: description:/);
});

test("Readiness blocks untouched Skill and Context scaffolds and projects workflow residue", async (t) => {
  const skillRoot = await repositoryFixture(t);
  await writeScaffold(skillRoot, "skill");
  const skill = await readiness(skillRoot);
  assert.ok(skill.score < 100);
  assert.equal(skill.level, "not_ready");
  assert.equal(
    skill.checks.find((check) => check.id === "assets.scaffold_completeness")
      ?.status,
    "fail",
  );
  for (const id of [
    "workflow.clarity",
    "workflow.required_inputs",
    "workflow.completion_criteria",
  ]) {
    assert.equal(
      skill.checks.find((check) => check.id === id)?.status,
      "warn",
      id,
    );
  }

  const contextRoot = await repositoryFixture(t);
  await writeScaffold(contextRoot, "context");
  const context = await readiness(contextRoot);
  assert.equal(context.score, 80);
  assert.equal(context.level, "not_ready");
  const check = context.checks.find(
    (candidate) => candidate.id === "assets.scaffold_completeness",
  );
  assert.equal(check?.status, "fail");
  assert.equal(check?.evidence?.length, 3);
});

async function repositoryFixture(t: test.TestContext): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "renma-scaffold-marker-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, ".git"));
  return root;
}

async function writeScaffold(
  root: string,
  kind: RenmaScaffoldPlaceholderKind,
): Promise<string> {
  const target =
    kind === "skill"
      ? path.join(root, "skills", "demo", "SKILL.md")
      : path.join(root, "contexts", "demo.md");
  const bundle = buildScaffoldBundle({
    kind,
    targetPath: target,
    format: "file",
    owner: "maintainers",
  });
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, bundle.content);
  return target;
}

function replaceScaffoldMarkers(
  content: string,
  kind: RenmaScaffoldPlaceholderKind,
  remaining?: RenmaScaffoldPlaceholderName,
): string {
  const replacements: Record<string, string> = {
    description:
      "Review release evidence and produce a bounded report. Use when maintainers validate a release candidate; do not use for unrelated implementation work.",
    purpose:
      "Review the requested release evidence and prepare a deterministic maintainer handoff.",
    requiredInput:
      "- The target version, comparison tag, and repository checkout.",
    inspectInstruction:
      "1. Inspect the target version, comparison tag, and repository checkout.",
    reviewInstruction:
      "2. Run the documented checks and compare their observable results.",
    expectedOutput:
      "3. Return the changed artifacts, check results, and remaining blockers; completion requires every named check to pass.",
    summary:
      "This asset records the maintained release-validation boundaries for Renma consumers.",
    appliesWhen:
      "- Release preparation or consumer installation examples are under review.",
    doesNotApplyWhen:
      "- Runtime package selection or unrelated dependency maintenance is requested.",
  };
  let result = content;
  for (const marker of RENMA_SCAFFOLD_PLACEHOLDER_MARKERS.filter(
    (candidate) => candidate.kind === kind && candidate.name !== remaining,
  )) {
    result = result.replace(marker.text, replacements[marker.name] ?? "");
  }
  return result;
}

function markerText(name: RenmaScaffoldPlaceholderName): string {
  const marker = RENMA_SCAFFOLD_PLACEHOLDER_MARKERS.find(
    (candidate) => candidate.name === name,
  );
  assert.ok(marker);
  return marker.text;
}

test("scaffold YAML preserves string metadata and Unicode identities", () => {
  for (const name of ["true", "123", "翻訳"]) {
    const bundle = buildScaffoldBundle({
      kind: "skill",
      targetPath: `skills/${name}/SKILL.md`,
      format: "json",
      owner: "@qa",
    });
    const parsed = parseAgentSkillFrontmatter(bundle.content);
    assert.deepEqual(parsed.errors, []);
    assert.equal(parsed.values.name, name);
    assert.equal(bundle.id, name);
    assert.equal(
      (parsed.values.metadata as Record<string, unknown>)["renma.id"],
      name,
    );
  }
  for (const [kind, targetPath, id] of [
    ["context", "contexts/翻訳.md", "context.翻訳"],
    ["context", "contexts/開発.md", "context.開発"],
    ["context_lens", "lenses/確認.md", "lens.確認"],
  ] as const) {
    const metadata = {
      owner: "@qa",
      title: "Setup: iOS",
      tags: ["true", "123", "a # b", "@test"],
    };
    const bundle = buildScaffoldBundle({
      kind,
      targetPath,
      format: "json",
      ...metadata,
    });
    const parsed = parseRenmaFrontmatter(bundle.content);
    assert.deepEqual(parsed.errors, []);
    assert.equal(parsed.values.id, id);
    assert.equal(parsed.values.owner, metadata.owner);
    assert.equal(parsed.values.title, metadata.title);
    assert.deepEqual(parsed.values.tags, metadata.tags);
  }
});

test("punctuation-only filenames require an explicit scaffold ID", () => {
  const options = {
    kind: "context",
    targetPath: "contexts/---.md",
    format: "json",
  } as const;
  assert.throws(() => buildScaffoldBundle(options), /--id/);
  assert.throws(
    () => buildScaffoldBundle({ ...options, targetPath: "contexts/.md" }),
    /--id/,
  );
  const explicit = buildScaffoldBundle({ ...options, id: "true" });
  assert.equal(parseRenmaFrontmatter(explicit.content).values.id, "true");
});

test("absolute scaffold paths infer IDs inside the nearest repository", async (t) => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "renma-ids-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const root = path.join(workspace, "skills", "contexts", "lenses", "project");
  await mkdir(path.join(root, ".git"), { recursive: true });
  for (const [kind, file, id] of [
    ["skill", "skills/翻訳/SKILL.md", "翻訳"],
    ["context", "contexts/翻訳.md", "context.翻訳"],
    ["context_lens", "lenses/翻訳.md", "lens.翻訳"],
  ] as const) {
    const bundle = buildScaffoldBundle({
      kind,
      targetPath: path.join(root, file),
      format: "json",
    });
    assert.equal(bundle.id, id);
  }
});

test("scaffold prompts keep literal paths and embedded fences intact", () => {
  const targetPath = "contexts/review`notes.md";
  const bundle = buildScaffoldBundle({
    kind: "context",
    targetPath,
    format: "prompt",
    title: "Review\n```\nNotes",
  });
  const nodes = fromMarkdown(bundle.prompt).children;
  const blocks = nodes.filter((node) => node.type === "code");
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0]?.value + "\n", bundle.content);
  assert.ok(
    nodes[0]?.type === "paragraph" &&
      nodes[0].children.some(
        (node) => node.type === "inlineCode" && node.value === targetPath,
      ),
  );
});
