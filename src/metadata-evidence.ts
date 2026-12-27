import type { Asset } from "./model.js";
import type { Evidence } from "./types/diagnostics.js";
import type { MetadataFieldEvidence } from "./types/metadata.js";

/** Preserve the exact source text, including indentation and line breaks. */
export function toMetadataEvidence(field: MetadataFieldEvidence): Evidence {
  return {
    path: field.path,
    startLine: field.startLine,
    endLine: field.endLine,
    snippet: field.raw,
  };
}

export function firstLineEvidence(path: string, snippet: string): Evidence {
  return { path, startLine: 1, endLine: 1, snippet };
}

/** Inline lists may have only field-level evidence. */
export function metadataValueEvidence(
  source: Pick<Asset, "metadataFields" | "metadataListItems">,
  key: string,
  index?: number,
): Evidence | undefined {
  const item =
    index === undefined ? undefined : source.metadataListItems[key]?.[index];
  const field = item ?? source.metadataFields[key];
  return field && toMetadataEvidence(field);
}

export function metadataListEvidence(
  entry: Asset,
  key: string,
  index: number,
  fallback = `${key} metadata`,
): Evidence {
  return (
    metadataValueEvidence(entry, key, index) ??
    firstLineEvidence(entry.sourcePath, fallback)
  );
}
