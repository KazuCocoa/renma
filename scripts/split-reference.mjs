#!/usr/bin/env node
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { Buffer, isUtf8 } from "node:buffer";

const DEFAULT_MAX_BYTES = 8 * 1024;

try {
  const options = parseArgs(process.argv.slice(2));
  const input = await readFile(options.inputPath);
  if (!isUtf8(input)) throw new Error("The input must be valid UTF-8.");
  const content = input.toString("utf8");
  const parts = splitByLineBoundary(content, options.maxBytes);
  const outputDir = options.outputDir ?? path.dirname(options.inputPath);
  const prefix =
    options.prefix ??
    path.basename(options.inputPath, path.extname(options.inputPath));
  const extension = path.extname(options.inputPath) || ".md";

  const partPrefix = path.join(outputDir, `${prefix}-`);
  const writtenPaths = parts.map(
    (_, index) =>
      `${partPrefix}${String(index + 1).padStart(2, "0")}${extension}`,
  );
  const existingParts = await findExistingParts(partPrefix, extension);
  if (options.force) {
    await checkForcedOutputs(options.inputPath, writtenPaths);
    const planned = new Set(writtenPaths.map((file) => path.basename(file)));
    const surplus = existingParts.filter((name) => !planned.has(name));
    if (surplus.length) {
      throw new Error(
        `Move or remove surplus part files before retrying: ${surplus.join(", ")}`,
      );
    }
  } else {
    ensureNoExistingParts(existingParts);
  }
  await mkdir(outputDir, { recursive: true });
  for (const [index, part] of parts.entries()) {
    await writeFile(writtenPaths[index], part, {
      flag: options.force ? "w" : "wx",
    });
  }

  const reconstructed = Buffer.concat(
    await Promise.all(writtenPaths.map((partPath) => readFile(partPath))),
  );
  if (!reconstructed.equals(input)) {
    throw new Error(
      "Reconstruction verification failed. Refusing to accept lossy split.",
    );
  }

  process.stdout.write(
    [
      `Wrote ${writtenPaths.length} ordered part file(s).`,
      "Verified reconstruction byte-for-byte against the original.",
      ...writtenPaths.map((partPath) => `- ${partPath}`),
      "",
    ].join("\n"),
  );
} catch (error) {
  process.stderr.write(
    `${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
}

function parseArgs(args) {
  const options = {
    maxBytes: DEFAULT_MAX_BYTES,
    force: false,
  };

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--help" || arg === "-h") {
      printHelp();
      process.exit(0);
    }
    if (arg === "--out-dir") {
      options.outputDir = requiredValue(args, ++index, "--out-dir");
      continue;
    }
    if (arg === "--part-size-bytes") {
      options.maxBytes = positiveInteger(
        requiredValue(args, ++index, "--part-size-bytes"),
        "--part-size-bytes",
      );
      continue;
    }
    if (arg === "--prefix") {
      options.prefix = requiredValue(args, ++index, "--prefix");
      continue;
    }
    if (arg === "--force") {
      options.force = true;
      continue;
    }
    if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    }
    if (options.inputPath) {
      throw new Error(`Unexpected extra input path: ${arg}`);
    }
    options.inputPath = arg;
  }

  if (!options.inputPath) {
    throw new Error("Missing input file. Run with --help for usage.");
  }

  return options;
}

function splitByLineBoundary(content, maxBytes) {
  if (Buffer.byteLength(content) <= maxBytes) return [content];

  const parts = [];
  let current = "";
  let currentBytes = 0;
  for (const [line] of content.matchAll(/[^\r\n]*(?:\r\n?|\n|$)/gu)) {
    if (!line) break;
    const bytes = Buffer.byteLength(line);
    if (currentBytes && currentBytes + bytes > maxBytes) {
      parts.push(current);
      current = "";
      currentBytes = 0;
    }
    current += line;
    currentBytes += bytes;
  }
  if (current) parts.push(current);
  return parts;
}

// Check all destinations before the first write, including links to the input.
async function checkForcedOutputs(inputPath, paths) {
  const source = await stat(inputPath, { bigint: true });
  const seen = new Set([source.dev + ":" + source.ino]);
  for (const file of paths) {
    let existing;
    try {
      existing = await stat(file, { bigint: true });
    } catch (error) {
      if (error.code === "ENOENT") continue;
      throw error;
    }
    if (!existing.isFile()) throw new Error("Not a regular part file: " + file);
    const key = existing.dev + ":" + existing.ino;
    if (seen.has(key))
      throw new Error(
        "Refusing to overwrite the input or another part: " + file,
      );
    seen.add(key);
  }
}

async function findExistingParts(partPrefix, extension) {
  const existing = await readdir(path.dirname(partPrefix)).catch((error) => {
    if (error && error.code === "ENOENT") return [];
    throw error;
  });
  const prefix = path.basename(partPrefix);
  const pattern = new RegExp(
    `^${escapeRegExp(prefix.normalize("NFC"))}(\\d{2,})${escapeRegExp(extension.normalize("NFC"))}$`,
    "iu",
  );
  const matches = new Set();
  for (const name of existing) {
    const match = pattern.exec(name.normalize("NFC"));
    if (!match) continue;
    const expected = prefix + match[1] + extension;
    // Let the filesystem decide whether a different spelling names a part.
    if (name !== expected) {
      try {
        await lstat(path.join(path.dirname(partPrefix), expected));
      } catch (error) {
        if (error.code === "ENOENT") continue;
        throw error;
      }
    }
    matches.add(expected);
  }
  return [...matches].sort();
}

function ensureNoExistingParts(collisions) {
  if (collisions.length) {
    throw new Error(
      `Refusing to overwrite existing part files without --force: ${collisions.join(", ")}`,
    );
  }
}

function requiredValue(args, index, option) {
  const value = args[index];
  if (!value) throw new Error(`${option} requires a value.`);
  return value;
}

function positiveInteger(value, option) {
  const parsed = Number(value);
  if (!/^\d+$/u.test(value) || !Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`${option} must be a positive integer.`);
  }
  return parsed;
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function printHelp() {
  process.stdout.write(`Usage: node scripts/split-reference.mjs <file> [options]

Split a reference file into ordered part files such as android-01.md without losing content.
The script verifies reconstruction byte-for-byte before succeeding.

Options:
  --out-dir <path>           Directory for part files. Defaults to input file directory.
  --part-size-bytes <bytes>  Approximate max bytes per part. Defaults to ${DEFAULT_MAX_BYTES}.
  --prefix <name>            Output file prefix. Defaults to input basename.
  --force                    Overwrite planned parts only. Surplus parts must be moved or removed first.
  -h, --help                 Show help.
`);
}
