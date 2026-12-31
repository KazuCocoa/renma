import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import {
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";

import { RepositoryFixture } from "./repository-fixture.js";

const execFileAsync = promisify(execFile);

test("split-reference writes ordered parts and verifies reconstruction", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "renma-split-"));
  const source = path.join(root, "large.md");
  const outputDir = path.join(root, "parts");
  const original = [
    "# Large Reference\n",
    "Step 1: preserve this exact procedure.\n",
    "Step 2: do not summarize this line.\n",
    "Step 3: keep ordered details reachable.\n",
  ].join("");
  await mkdir(outputDir, { recursive: true });
  await writeFile(source, original);

  const { stdout } = await execFileAsync(process.execPath, [
    "scripts/split-reference.mjs",
    source,
    "--out-dir",
    outputDir,
    "--part-size-bytes",
    "80",
  ]);

  const partNames = (await readdir(outputDir)).sort();
  const reconstructed = Buffer.concat(
    await Promise.all(
      partNames.map((partName) => readFile(path.join(outputDir, partName))),
    ),
  ).toString("utf8");

  assert.deepEqual(partNames, ["large-01.md", "large-02.md"]);
  assert.equal(reconstructed, original);
  assert.match(stdout, /Verified reconstruction byte-for-byte/);
});

test("suggest-semantic-split builds a platform-neutral prompt that asks for inferred categories", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "renma-semantic-split-"));
  const skillDir = path.join(root, "skills", "setup");
  const referencesDir = path.join(skillDir, "references");
  await mkdir(referencesDir, { recursive: true });
  await writeFile(
    path.join(skillDir, "SKILL.md"),
    [
      "---\n",
      'name: "setup"\n',
      "---\n",
      "# Setup\n",
      "Reference environment setup guidance for relevant requests.\n",
    ].join(""),
  );
  await writeFile(
    path.join(referencesDir, "index.md"),
    "# References\n\n- Android setup\n",
  );

  const source = path.join(referencesDir, "environment-setup-android.md");
  await writeFile(
    source,
    [
      "# Android setup\n",
      "\n",
      "macOS/Linux users should export ANDROID_HOME from a shell.\n",
      "\n",
      "Windows users should set persistent environment variables in PowerShell.\n",
    ].join(""),
  );

  const { stdout: prompt } = await execFileAsync(process.execPath, [
    "dist-test/src/index.js",
    "suggest-semantic-split",
    source,
  ]);

  assert.match(prompt, /# Renma Task: Suggest Semantic Reference Split/);
  assert.match(prompt, /Infer the best split direction as a human maintainer/);
  assert.match(prompt, /Name files by meaning, not by part number/);
  assert.match(prompt, /Return JSON only/);
  assert.match(prompt, /L0003: macOS\/Linux users/);
  assert.match(prompt, /Reference environment setup/);
  assert.match(
    prompt,
    /"usageHint": "when SKILL\.md should reference this file"/,
  );
  assert.match(
    prompt,
    /"skillGuidanceUpdate": "brief SKILL\.md usage and reference guidance"/,
  );
  assert.doesNotMatch(prompt, /routingHint|routingUpdate/);

  const { stdout } = await execFileAsync(process.execPath, [
    "dist-test/src/index.js",
    "suggest-semantic-split",
    source,
    "--format",
    "json",
  ]);
  const semanticSplitReviewBundle = JSON.parse(stdout) as {
    mutatesFiles: boolean;
    source: {
      outline: {
        headings: Array<{ preview: string[] }>;
      };
    };
    context: {
      skill: {
        text: string;
      };
      siblingFiles: Array<{
        path: string;
        preview: string;
      }>;
    };
  };

  assert.equal(semanticSplitReviewBundle.mutatesFiles, false);
  assert.match(
    semanticSplitReviewBundle.source.outline.headings[0]?.preview.join("\n") ??
      "",
    /L0003: macOS\/Linux users/,
  );
  assert.match(
    semanticSplitReviewBundle.context.skill.text,
    /Reference environment setup/,
  );
  assert.ok(
    semanticSplitReviewBundle.context.siblingFiles.some((file) =>
      file.path.endsWith(path.join("references", "index.md")),
    ),
  );
});

test("split-reference checks three-digit parts before writing and respects --force", async (t) => {
  const repo = await RepositoryFixture.create({ testContext: t });
  const source = await repo.write("guide.md", "x\n".repeat(100));
  await repo.write("guide-100.md", "existing");
  const args = [
    "scripts/split-reference.mjs",
    source,
    "--part-size-bytes",
    "2",
  ];
  await assert.rejects(
    execFileAsync(process.execPath, args),
    /Refusing to overwrite.*guide-100/,
  );
  assert.deepEqual(
    (await readdir(repo.root)).filter((name) => name.endsWith(".md")).sort(),
    ["guide-100.md", "guide.md"],
  );
  assert.equal(await repo.read("guide-100.md"), "existing");
  await execFileAsync(process.execPath, [...args, "--force"]);
  assert.equal(await repo.read("guide-100.md"), "x\n");
});

test("split-reference checks normalized output names before writing part one", async (t) => {
  const repo = await RepositoryFixture.create({ testContext: t });
  const source = await repo.write("guide.md", "a\nb\n");
  await repo.write("guide-02.md", "preserve");
  await assert.rejects(
    execFileAsync(process.execPath, [
      "scripts/split-reference.mjs",
      source,
      "--prefix",
      "./guide",
      "--part-size-bytes",
      "2",
    ]),
    /Refusing to overwrite.*guide-02/,
  );
  await assert.rejects(repo.read("guide-01.md"), { code: "ENOENT" });
  assert.equal(await repo.read("guide-02.md"), "preserve");
});

test("split-reference respects the output filesystem's case sensitivity", async (t) => {
  const repo = await RepositoryFixture.create({ testContext: t });
  const source = await repo.write("guide.md", "a\nb\n");
  await repo.write("GUIDE-02.md", "preserve");
  const aliases = existsSync(repo.resolve("guide-02.md"));
  const split = execFileAsync(process.execPath, [
    "scripts/split-reference.mjs",
    source,
    "--part-size-bytes",
    "2",
  ]);
  if (aliases) {
    await assert.rejects(split, /Refusing to overwrite/);
    await assert.rejects(repo.read("guide-01.md"), { code: "ENOENT" });
  } else {
    await split;
    assert.equal(await repo.read("guide-02.md"), "b\n");
  }
  assert.equal(await repo.read("GUIDE-02.md"), "preserve");
});

test("forced splits reject surplus parts before changing any output", async (t) => {
  const repo = await RepositoryFixture.create({ testContext: t });
  const source = await repo.write("guide.md", "a\nb\nc\n");
  const args = [
    "scripts/split-reference.mjs",
    source,
    "--prefix",
    "./guide",
    "--part-size-bytes",
    "2",
  ];
  await execFileAsync(process.execPath, args);
  await repo.write("guide.md", "z\n");
  await assert.rejects(
    execFileAsync(process.execPath, [...args, "--force"]),
    /surplus part files.*guide-02.md, guide-03.md/,
  );
  assert.equal(await repo.read("guide-01.md"), "a\n");
  assert.equal(await repo.read("guide-02.md"), "b\n");
  assert.equal(await repo.read("guide-03.md"), "c\n");
});

test("forced splits respect filesystem aliases for surplus parts", async (t) => {
  const repo = await RepositoryFixture.create({ testContext: t });
  const source = await repo.write("guide.md", "new");
  await repo.write("GUIDE-100.md", "preserve");
  const aliases = existsSync(repo.resolve("guide-100.md"));
  const split = execFileAsync(process.execPath, [
    "scripts/split-reference.mjs",
    source,
    "--force",
  ]);
  if (aliases) {
    await assert.rejects(split, /surplus part files.*guide-100.md/);
    await assert.rejects(repo.read("guide-01.md"), { code: "ENOENT" });
  } else {
    await split;
    assert.equal(await repo.read("guide-01.md"), "new");
  }
  assert.equal(await repo.read("GUIDE-100.md"), "preserve");
});

test("forced splits preflight every part before replacing any file", async (t) => {
  const repo = await RepositoryFixture.create({ testContext: t });
  const source = await repo.write("guide-02.md", "a\nb\n");
  await repo.write("guide-01.md", "keep");
  await link(source, repo.resolve("alias-02.md"));
  for (const prefix of ["guide", "alias"]) {
    await assert.rejects(
      execFileAsync(process.execPath, [
        "scripts/split-reference.mjs",
        source,
        "--prefix",
        prefix,
        "--part-size-bytes",
        "2",
        "--force",
      ]),
      /Refusing to overwrite the input/,
    );
  }
  assert.equal(await repo.read("guide-02.md"), "a\nb\n");
  assert.equal(await repo.read("guide-01.md"), "keep");
  await assert.rejects(repo.read("alias-01.md"), { code: "ENOENT" });
});
test("split-reference rejects invalid bytes and malformed sizes without partial output", async (t) => {
  const repo = await RepositoryFixture.create({ testContext: t });
  const source = await repo.write("guide.md", Buffer.from([0xff]));
  const args = ["scripts/split-reference.mjs", source];
  await assert.rejects(execFileAsync(process.execPath, args), /valid UTF-8/);
  for (const size of ["3k", "1.5", "9007199254740992"])
    await assert.rejects(
      execFileAsync(process.execPath, [...args, "--part-size-bytes", size]),
      /positive integer/,
    );
  await assert.rejects(repo.read("guide-01.md"), { code: "ENOENT" });
});

test("semantic split keeps binary prefixes out of source outlines and nearby context", async (t) => {
  const repo = await RepositoryFixture.create({ testContext: t });
  const malformed = Buffer.concat([
    Buffer.from("# Heading\n"),
    Buffer.from([0xff, 0xfe]),
  ]);
  const file = await repo.write("skills/demo/references/source.md", malformed);
  await repo.write("skills/demo/SKILL.md", Buffer.from("# Demo", "utf16le"));
  await repo.write("skills/demo/references/binary.md", malformed);
  await repo.write("skills/demo/references/valid.md", "# Related\n");
  for (const limit of [malformed.length, malformed.length - 1]) {
    const { stdout } = await execFileAsync(process.execPath, [
      "dist-test/src/index.js",
      "suggest-semantic-split",
      file,
      "--format",
      "json",
      "--max-source-bytes",
      String(limit),
    ]);
    const { context, source } = JSON.parse(stdout);
    assert.equal(source.outline.bytes, limit);
    assert.equal(source.outline.lineCount, 0);
    assert.deepEqual(source.outline.headings, []);
    assert.equal(context.skill, null);
    assert.equal(context.siblingFiles.length, 1);
    assert.match(context.siblingFiles[0].preview, /Related/);
  }
});

test("semantic split prompt contains a parseable JSON example for native paths", async (t) => {
  const repo = await RepositoryFixture.create({ testContext: t });
  const filename = process.platform === "win32" ? "a`b.md" : 'a`"b".md';
  const source = await repo.write(
    "skills/demo/references/" + filename,
    "# Overview\n",
  );
  await repo.write("skills/demo/SKILL.md", "# Demo\n");
  await repo.write(
    "skills/demo/references/extra.md",
    "Intro\r# First\rDetails\r## Second\r\nMore",
  );
  const args = ["dist-test/src/index.js", "suggest-semantic-split", source];
  const { stdout } = await execFileAsync(process.execPath, args);
  const example = stdout.match(/```text\n(\{.*?\})\n```/su);
  assert.ok(example?.[1]);
  assert.equal(JSON.parse(example[1]).source, source);
  assert.match(stdout, /- Outline: ``renma inspect .* --format json``/);
  const bundle = await execFileAsync(process.execPath, [
    ...args,
    "--format",
    "json",
  ]);
  assert.equal(
    JSON.parse(bundle.stdout).context.siblingFiles[0].preview,
    "# First\n## Second",
  );
});

test("split-reference preserves CR, CRLF and LF boundaries when counting UTF-8 bytes", async (t) => {
  const repo = await RepositoryFixture.create({ testContext: t });
  const parts = ["あ\r", "ab\r\n", "c\rd\n", "end"];
  const source = await repo.write("mixed.md", parts.join(""));
  await execFileAsync(process.execPath, [
    "scripts/split-reference.mjs",
    source,
    "--part-size-bytes",
    "4",
  ]);
  for (const [i, part] of parts.entries()) {
    assert.equal(await repo.read("mixed-0" + (i + 1) + ".md"), part);
  }
});
