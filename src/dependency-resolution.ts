import type { Asset, CatalogEntry, Dependency } from "./model.js";

/** Normalize the supported repository-relative form used by dependency targets. */
export function normalizeDependencyReference(reference: string): string {
  return reference
    .replace(/\\/g, "/")
    .replace(/\/+/g, "/")
    .replace(/^\.\//, "");
}

/** Catalog declarations prefer exact IDs and accept repository-relative paths. */
export function createCatalogReferenceResolver(
  entries: readonly CatalogEntry[],
) {
  const byId = new Map<string, CatalogEntry>();
  const byPath = new Map<string, CatalogEntry>();
  for (const entry of entries) {
    if (!byId.has(entry.id)) byId.set(entry.id, entry);
    const path = normalizeDependencyReference(entry.sourcePath);
    if (!byPath.has(path)) byPath.set(path, entry);
  }
  return (reference: string) =>
    byId.get(reference) ?? byPath.get(normalizeDependencyReference(reference));
}

/** Resolve a declared dependency by asset ID or normalized repository-relative path. */
export function resolveDependencyTarget(
  dependency: Dependency,
  assets: Asset[],
): Asset | undefined {
  if (
    dependency.declaration === "requires_skill" ||
    dependency.declaration === "optional_skill"
  ) {
    return resolveUniqueDependencyTarget(dependency, assets);
  }
  const target = normalizeDependencyReference(dependency.to);
  return assets.find(
    (asset) =>
      asset.id === dependency.to ||
      normalizeDependencyReference(asset.sourcePath) === target,
  );
}

/**
 * Resolve only when exact ID/path evidence identifies one asset. This is used
 * by lifecycle gates, which must not select from duplicate or ambiguous input.
 */
export function resolveUniqueDependencyTarget(
  dependency: Dependency,
  assets: Asset[],
): Asset | undefined {
  const target = normalizeDependencyReference(dependency.to);
  const matches = assets.filter(
    (asset) =>
      asset.id === dependency.to ||
      normalizeDependencyReference(asset.sourcePath) === target,
  );
  const uniquePaths = new Map(
    matches.map((asset) => [
      normalizeDependencyReference(asset.sourcePath),
      asset,
    ]),
  );
  return uniquePaths.size === 1 ? [...uniquePaths.values()][0] : undefined;
}

interface IndexedAssetMatch<T extends Asset> {
  first: { asset: T; position: number };
  last: { asset: T; position: number };
  normalizedPath: string;
  ambiguous: boolean;
}

/** Prepare repeated lookups over one fixed asset list, preserving source order. */
export function prepareDependencyTargetResolver<T extends Asset>(
  assets: readonly T[],
  options: { unique?: boolean; onAssetIndexed?: (asset: T) => void } = {},
): (dependency: Dependency) => T | undefined {
  const byId = new Map<string, IndexedAssetMatch<T>>();
  const byPath = new Map<string, IndexedAssetMatch<T>>();
  assets.forEach((asset, position) => {
    options.onAssetIndexed?.(asset);
    const normalizedPath = normalizeDependencyReference(asset.sourcePath);
    addIndexedAssetMatch(byId, asset.id, asset, position, normalizedPath);
    addIndexedAssetMatch(
      byPath,
      normalizedPath,
      asset,
      position,
      normalizedPath,
    );
  });

  return (dependency) => {
    const idMatch = byId.get(dependency.to);
    const pathMatch = byPath.get(normalizeDependencyReference(dependency.to));
    if (
      options.unique ||
      dependency.declaration === "requires_skill" ||
      dependency.declaration === "optional_skill"
    ) {
      if (
        idMatch?.ambiguous ||
        (idMatch &&
          pathMatch &&
          idMatch.normalizedPath !== pathMatch.normalizedPath)
      )
        return undefined;

      // Unique resolution keeps the last matching asset for the one path.
      const latest =
        !idMatch ||
        (pathMatch && pathMatch.last.position > idMatch.last.position)
          ? pathMatch
          : idMatch;
      return latest?.last.asset;
    }

    // Ordinary resolution keeps the first match across both ID and path.
    const earliest =
      !idMatch ||
      (pathMatch && pathMatch.first.position < idMatch.first.position)
        ? pathMatch
        : idMatch;
    return earliest?.first.asset;
  };
}

function addIndexedAssetMatch<T extends Asset>(
  index: Map<string, IndexedAssetMatch<T>>,
  key: string,
  asset: T,
  position: number,
  normalizedPath: string,
): void {
  const match = index.get(key);
  if (match) {
    match.last = { asset, position };
    match.ambiguous ||= match.normalizedPath !== normalizedPath;
  } else {
    const entry = { asset, position };
    index.set(key, {
      first: entry,
      last: entry,
      normalizedPath,
      ambiguous: false,
    });
  }
}
