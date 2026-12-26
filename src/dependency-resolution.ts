import type { Asset, CatalogEntry, Dependency } from "./model.js";

/** Normalize the supported repository-relative form used by dependency targets. */
export function normalizeDependencyReference(reference: string): string {
  return reference
    .replace(/\\/g, "/")
    .replace(/\/+/g, "/")
    .replace(/^\.\//, "");
}

/** A declaration cannot choose between distinct files with the same reference. */
export function createCatalogReferenceResolver(
  entries: readonly CatalogEntry[],
) {
  const resolve = prepareDependencyTargetResolver(entries);
  return (to: string) => resolve({ to });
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
  return singleTarget(dependency, assets, false);
}

export function resolveUniqueDependencyTarget(
  dependency: Dependency,
  assets: Asset[],
): Asset | undefined {
  return singleTarget(dependency, assets, true);
}

function singleTarget(
  dependency: Dependency,
  assets: Asset[],
  keepLast: boolean,
): Asset | undefined {
  const target = normalizeDependencyReference(dependency.to);
  let match: Asset | undefined;
  for (const asset of assets) {
    const path = normalizeDependencyReference(asset.sourcePath);
    if (asset.id !== dependency.to && path !== target) continue;
    if (match && normalizeDependencyReference(match.sourcePath) !== path)
      return undefined;
    if (!match || keepLast) match = asset;
  }
  return match;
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
): (dependency: Pick<Dependency, "to" | "declaration">) => T | undefined {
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
      idMatch?.ambiguous ||
      (idMatch &&
        pathMatch &&
        idMatch.normalizedPath !== pathMatch.normalizedPath)
    )
      return undefined;

    if (
      options.unique ||
      dependency.declaration === "requires_skill" ||
      dependency.declaration === "optional_skill"
    ) {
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
