import { errorMessage } from "./error-details.js";
import { compareUtf16CodeUnits } from "./canonical-json.js";
import type { Stats } from "node:fs";
import { lstat, opendir } from "node:fs/promises";
import path from "node:path";

export type SafeRepositoryPathResult =
  | { state: "present"; path: string; absolutePath: string; stats: Stats }
  | { state: "symlink"; path: string; boundaryPath: string }
  | { state: "absent" | "unreadable" | "outside"; path: string };

export interface RepositoryWalkResult {
  files: string[];
  excludedFiles: string[];
  excludedDirectories: string[];
  traversedDirectories: string[];
  symlinks: string[];
  depthLimited: Array<{
    path: string;
    kind: "directory" | "file" | "symlink" | "other";
  }>;
  unreadable: Array<{ path: string; error: string }>;
}

/** Walk repository files without ever following a symbolic link. */
export async function walkRepositoryFiles(
  root: string,
  options: {
    maxDepth: number;
    excluded: (relativePath: string) => boolean;
  },
): Promise<RepositoryWalkResult> {
  const result: RepositoryWalkResult = {
    files: [],
    excludedFiles: [],
    excludedDirectories: [],
    traversedDirectories: [],
    symlinks: [],
    depthLimited: [],
    unreadable: [],
  };
  const absoluteRoot = path.resolve(root);

  async function walk(relativeDirectory: string, depth: number): Promise<void> {
    let directory;
    try {
      directory = await opendir(
        relativeDirectory
          ? path.join(absoluteRoot, relativeDirectory)
          : absoluteRoot,
      );
    } catch (error) {
      result.unreadable.push({
        path: relativeDirectory || ".",
        error: errorMessage(error),
      });
      return;
    }
    if (relativeDirectory) {
      result.traversedDirectories.push(relativeDirectory);
    }

    const entries: Array<{
      name: string;
      isSymbolicLink: boolean;
      isDirectory: boolean;
      isFile: boolean;
    }> = [];
    for await (const entry of directory) {
      entries.push({
        name: entry.name,
        isSymbolicLink: entry.isSymbolicLink(),
        isDirectory: entry.isDirectory(),
        isFile: entry.isFile(),
      });
    }
    entries.sort((left, right) => compareUtf16CodeUnits(left.name, right.name));
    for (const entry of entries) {
      const relativePath = relativeDirectory
        ? `${relativeDirectory}/${entry.name}`
        : entry.name;
      if (options.excluded(relativePath)) {
        // Retain entry identity without crossing the exclusion boundary.
        // Excluded symlinks never become path candidates.
        if (entry.isFile) result.excludedFiles.push(relativePath);
        if (entry.isDirectory) result.excludedDirectories.push(relativePath);
        continue;
      }
      const entryDepth = depth + 1;
      if (entryDepth > options.maxDepth) {
        result.depthLimited.push({
          path: relativePath,
          kind: entry.isDirectory
            ? "directory"
            : entry.isFile
              ? "file"
              : entry.isSymbolicLink
                ? "symlink"
                : "other",
        });
        continue;
      }
      if (entry.isSymbolicLink) {
        result.symlinks.push(relativePath);
      } else if (entry.isDirectory) {
        await walk(relativePath, entryDepth);
      } else if (entry.isFile) {
        result.files.push(relativePath);
      }
    }
  }

  await walk("", 0);
  return result;
}

/** Inspect every component with lstat, never following a repository symlink. */
export async function safeRepositoryPath(
  root: string,
  candidate: string,
): Promise<SafeRepositoryPathResult> {
  const normalized = normalizeCandidate(candidate);
  if (!normalized) return { state: "outside", path: candidate };
  const absoluteRoot = path.resolve(root);
  const absolutePath = path.resolve(absoluteRoot, normalized);
  if (
    absolutePath === absoluteRoot ||
    !absolutePath.startsWith(`${absoluteRoot}${path.sep}`)
  ) {
    return { state: "outside", path: normalized };
  }

  let current = absoluteRoot;
  const segments = normalized.split("/");
  for (const [index, segment] of segments.entries()) {
    current = path.join(current, segment);
    try {
      const stats = await lstat(current);
      if (stats.isSymbolicLink()) {
        return {
          state: "symlink",
          path: normalized,
          boundaryPath: segments.slice(0, index + 1).join("/"),
        };
      }
      if (index === segments.length - 1) {
        return {
          state: "present",
          path: normalized,
          absolutePath,
          stats,
        };
      }
      if (!stats.isDirectory()) {
        return { state: "absent", path: normalized };
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      return {
        state:
          code === "ENOENT" || code === "ENOTDIR" ? "absent" : "unreadable",
        path: normalized,
      };
    }
  }
  return { state: "absent", path: normalized };
}

/** Normalize separators without collapsing the original repository path segments. */
export function normalizeRepositoryPath(value: string): string | undefined {
  const normalized = value.replace(/\\/g, "/").replace(/^\.\//, "");

  if (
    !normalized ||
    path.posix.isAbsolute(normalized) ||
    normalized === ".." ||
    normalized.startsWith("../") ||
    normalized.split("/").includes("..")
  ) {
    return undefined;
  }

  return normalized;
}

function normalizeCandidate(candidate: string): string | undefined {
  const posix = candidate.replaceAll("\\", "/");
  if (path.posix.isAbsolute(posix)) return undefined;
  const rawSegments = posix.split("/");
  if (rawSegments.includes("..")) return undefined;
  const normalized = path.posix.normalize(posix).replace(/^\.\//, "");
  if (!normalized || normalized === "." || normalized.startsWith("../"))
    return undefined;
  return normalized;
}
