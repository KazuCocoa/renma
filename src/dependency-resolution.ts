import type { Asset, CatalogEntry, Dependency } from "./model.js";

/** Normalize the supported repository-relative form used by dependency targets. */
export function normalizeDependencyReference(reference: string): string {
  return reference
    .replace(/\\/g, "/")
    .replace(/\/+/g, "/")
    .replace(/^\.\//, "");
}

/** An ID and path pointing at different files cannot select one target. */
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
  return prepareDependencyTargetResolver(assets)(dependency);
}

export function resolveUniqueDependencyTarget(
  dependency: Dependency,
  assets: Asset[],
): Asset | undefined {
  return prepareDependencyTargetResolver(assets, { unique: true })(dependency);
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
      idMatch &&
      pathMatch &&
      (idMatch.ambiguous || idMatch.normalizedPath !== pathMatch.normalizedPath)
    )
      return undefined;

    if (
      options.unique ||
      dependency.declaration === "requires_skill" ||
      dependency.declaration === "optional_skill"
    ) {
      if (idMatch?.ambiguous) return undefined;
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
