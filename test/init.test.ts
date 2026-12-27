import { captureProcessOutput as withCapturedConsole } from "./process-output.js";
import assert from "node:assert/strict";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { main } from "../src/cli.js";
import {
  INITIAL_CONFIG_CONTENT,
  initializeRepository,
} from "../src/commands/init.js";

test("init with no root initializes the current directory", async () => {
  const root = await fixture();
  const previousCwd = process.cwd();

  try {
    process.chdir(root);
    const result = await withCapturedConsole(() => main(["init"]));

    assert.equal(result.code, 0);
    assert.equal(result.stderr, "");
    assert.match(result.stdout, /^Created renma\.config\.jsonc$/m);
    assert.match(result.stdout, /^ {2}renma scan \.$/m);
    assert.equal(
      await readFile(path.join(root, "renma.config.jsonc"), "utf8"),
      INITIAL_CONFIG_CONTENT,
    );
  } finally {
    process.chdir(previousCwd);
  }
});

test("init with an explicit root creates the config under that root", async () => {
  const root = await fixture();
  const result = await withCapturedConsole(() => main(["init", root]));

  assert.equal(result.code, 0);
  assert.equal(result.stderr, "");
  assert.match(
    result.stdout,
    new RegExp(`^Created ${escapeRegExp(root)}/renma\\.config\\.jsonc$`, "m"),
  );
  assert.match(
    result.stdout,
    new RegExp(`^ {2}renma scan ${escapeRegExp(root)}$`, "m"),
  );
});

test("initialized config is concise deterministic JSONC with rationale", async () => {
  const root = await fixture();
  const result = await initializeRepository(root);
  const raw = await readFile(path.join(root, "renma.config.jsonc"), "utf8");

  assert.equal(result.state, "created");
  assert.equal(raw, INITIAL_CONFIG_CONTENT);
  assert.ok(raw.endsWith("\n"));
  assert.match(raw, /rationale.*(?:temporary exception|disabled policy)/);
});

test("re-running init leaves the generated config unchanged", async () => {
  const root = await fixture();
  const first = await withCapturedConsole(() => main(["init", root]));
  const configPath = path.join(root, "renma.config.jsonc");
  const before = await stat(configPath);
  const content = await readFile(configPath, "utf8");
  const second = await withCapturedConsole(() => main(["init", root]));
  const after = await stat(configPath);

  assert.equal(first.code, 0);
  assert.equal(second.code, 0);
  assert.match(second.stdout, /Renma is already initialized with/);
  assert.match(second.stdout, /No files were changed\./);
  assert.equal(await readFile(configPath, "utf8"), content);
  assert.equal(after.mtimeMs, before.mtimeMs);
});

test("existing customized, empty, and malformed primary configs are preserved", async (t) => {
  const cases = [
    '{"fail_on":"critical","custom-spacing":true}\n',
    "",
    "{ malformed\n",
  ];

  for (const content of cases) {
    await t.test(JSON.stringify(content), async () => {
      const root = await fixture();
      const configPath = path.join(root, "renma.config.jsonc");
      await writeFile(configPath, content);

      const result = await withCapturedConsole(() => main(["init", root]));

      assert.equal(result.code, 0);
      assert.equal(result.stderr, "");
      assert.match(result.stdout, /Renma is already initialized with/);
      assert.match(result.stdout, /No files were changed\./);
      assert.equal(await readFile(configPath, "utf8"), content);
    });
  }
});

test("every existing supported config prevents JSONC creation", async (t) => {
  for (const filename of ["renma.config.jsonc", "renma.config.json"] as const) {
    await t.test(filename, async () => {
      const root = await fixture();
      const existingPath = path.join(root, filename);
      const content = '{"format":"json"}\n';
      await writeFile(existingPath, content);

      const result = await withCapturedConsole(() => main(["init", root]));

      assert.equal(result.code, 0);
      assert.equal(result.stderr, "");
      assert.match(result.stdout, /already initialized with/);
      assert.match(result.stdout, /No files were changed\./);
      assert.equal(await readFile(existingPath, "utf8"), content);
      if (filename !== "renma.config.jsonc") {
        await assert.rejects(access(path.join(root, "renma.config.jsonc")));
      }
    });
  }
});

test("legacy .renma.json prevents creation and reports the rename", async () => {
  const root = await fixture();
  const legacyPath = path.join(root, ".renma.json");
  await writeFile(legacyPath, '{"format":"json"}\n');

  const result = await withCapturedConsole(() => main(["init", root]));

  assert.equal(result.code, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /\.renma\.json is not supported in v1/);
  assert.match(result.stderr, /Rename it to renma\.config\.json/);
  await assert.rejects(access(path.join(root, "renma.config.jsonc")));
  assert.equal(await readFile(legacyPath, "utf8"), '{"format":"json"}\n');
});

test("multiple conventional configs produce an ambiguity error without changes", async () => {
  const root = await fixture();
  const primaryPath = path.join(root, "renma.config.jsonc");
  const jsonPath = path.join(root, "renma.config.json");
  const legacyPath = path.join(root, ".renma.json");
  await writeFile(primaryPath, "primary\n");
  await writeFile(jsonPath, "json\n");
  await writeFile(legacyPath, "legacy\n");

  const result = await withCapturedConsole(() => main(["init", root]));

  assert.equal(result.code, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /renma\.config\.jsonc, .*renma\.config\.json/);
  assert.doesNotMatch(result.stderr, /\.renma\.json/);
  assert.match(result.stderr, /one unambiguous repository configuration/);
  assert.match(result.stderr, /Keep .*renma\.config\.jsonc/);
  assert.match(result.stderr, /No files were changed\./);
  assert.equal(await readFile(primaryPath, "utf8"), "primary\n");
  assert.equal(await readFile(jsonPath, "utf8"), "json\n");
  assert.equal(await readFile(legacyPath, "utf8"), "legacy\n");
});

test("concurrent initialization uses exclusive creation", async () => {
  const root = await fixture();
  const results = await Promise.all([
    initializeRepository(root),
    initializeRepository(root),
  ]);

  assert.deepEqual(results.map((result) => result.state).sort(), [
    "created",
    "primary-existing",
  ]);
  assert.equal(
    await readFile(path.join(root, "renma.config.jsonc"), "utf8"),
    INITIAL_CONFIG_CONTENT,
  );
});

test("init does not create a missing target root", async () => {
  const parent = await fixture();
  const root = path.join(parent, "missing", "repository");
  const result = await withCapturedConsole(() => main(["init", root]));

  assert.equal(result.code, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /Could not initialize Renma/);
  await assert.rejects(access(root));
});

test("an explicitly supplied empty root cannot initialize the current directory", async () => {
  const root = await fixture();
  const previousCwd = process.cwd();

  try {
    process.chdir(root);
    const result = await withCapturedConsole(() => main(["init", ""]));

    assert.equal(result.code, 2);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /Could not initialize Renma/);
    await assert.rejects(access(path.join(root, "renma.config.jsonc")));
  } finally {
    process.chdir(previousCwd);
  }
});

test("an unresolved parent-segment root cannot initialize its lexical parent", async () => {
  const parent = await fixture();
  const root = `${parent}${path.sep}missing${path.sep}..`;
  const result = await withCapturedConsole(() => main(["init", root]));

  assert.equal(result.code, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /Could not initialize Renma/);
  await assert.rejects(access(path.join(parent, "renma.config.jsonc")));
});

test("an existing regular file cannot be used as an initialization root", async () => {
  const parent = await fixture();
  const root = path.join(parent, "repository");
  const content = "repository marker\n";
  await writeFile(root, content);

  const result = await withCapturedConsole(() => main(["init", root]));

  assert.equal(result.code, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /is not a directory/);
  assert.equal(await readFile(root, "utf8"), content);
  await assert.rejects(access(path.join(parent, "renma.config.jsonc")));
  await assert.rejects(access(path.join(root, "renma.config.jsonc")));
});

test("dash-prefixed roots use option separators in rendered next steps", async () => {
  const parent = await fixture();
  const root = path.join(parent, "-repo");
  const previousCwd = process.cwd();
  await mkdir(root);

  try {
    process.chdir(parent);
    const result = await withCapturedConsole(() =>
      main(["init", "--", "-repo"]),
    );

    assert.equal(result.code, 0);
    assert.equal(result.stderr, "");
    assert.equal(
      await readFile(path.join(root, "renma.config.jsonc"), "utf8"),
      INITIAL_CONFIG_CONTENT,
    );
    assert.match(result.stdout, /^ {2}renma scan -- -repo$/m);
    assert.match(
      result.stdout,
      /^ {2}renma catalog --format markdown -- -repo$/m,
    );
  } finally {
    process.chdir(previousCwd);
  }
});

async function fixture(): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), "renma-init-"));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

test("init rejects directories at config paths without creating or replacing files", async () => {
  for (const name of [
    "renma.config.jsonc",
    "renma.config.json",
    ".renma.json",
  ]) {
    const root = await fixture();
    const target = path.join(root, name);
    await mkdir(target);
    const result = await withCapturedConsole(() => main(["init", root]));
    assert.equal(result.code, 2);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /must be a regular file/);
    assert.ok((await stat(target)).isDirectory());
    if (name !== "renma.config.jsonc")
      await assert.rejects(access(path.join(root, "renma.config.jsonc")));
  }
});

test(
  "init does not report success for a linked config",
  { skip: process.platform === "win32" },
  async () => {
    const root = await fixture();
    await writeFile(path.join(root, "other.json"), "{}");
    await symlink("other.json", path.join(root, "renma.config.json"));
    const result = await withCapturedConsole(() => main(["init", root]));
    assert.equal(result.code, 2);
    assert.match(result.stderr, /must be a regular file/);
    await assert.rejects(access(path.join(root, "renma.config.jsonc")));
    assert.equal(await readFile(path.join(root, "other.json"), "utf8"), "{}");
  },
);
