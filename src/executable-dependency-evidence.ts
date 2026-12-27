import path from "node:path";

/** Resolve a relative path after the language parser has accepted its syntax. */
export function normalizeRelativeTarget(
  sourcePath: string,
  rawSpecifier: string,
): { path?: string; unsafe: boolean } {
  const normalized = path.posix.join(
    path.posix.dirname(sourcePath),
    rawSpecifier,
  );
  if (
    normalized === ".." ||
    normalized.startsWith("../") ||
    path.posix.isAbsolute(normalized)
  ) {
    return { unsafe: true };
  }
  return { path: normalized, unsafe: false };
}

export function boundedSnippet(value: string): string {
  const normalized = value.replace(/\s+/gu, " ").trim();
  return normalized.length <= 240 ? normalized : `${normalized.slice(0, 239)}…`;
}
