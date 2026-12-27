import type { Asset } from "./model.js";
import type { Evidence } from "./types/diagnostics.js";
import type {
  MetadataFieldEvidence,
  ParsedDocument,
} from "./types/metadata.js";

type LineRange = Pick<MetadataFieldEvidence, "startLine" | "endLine">;

/** YAML ranges are one-based and inclusive for both fields and sequence items. */
export function metadataFieldFromLines(
  path: string,
  lines: readonly string[],
  key: string,
  range: LineRange,
): MetadataFieldEvidence {
  const { startLine, endLine, snippet: raw } = lineRangeEvidence(lines, range);
  return { path, key, startLine, endLine, raw };
}

export function lineRangeEvidence(
  lines: readonly string[],
  { startLine, endLine }: LineRange,
) {
  return {
    startLine,
    endLine,
    snippet: lines.slice(startLine - 1, endLine).join("\n"),
  };
}

export function yamlFieldEvidence(
  document: ParsedDocument,
  field: LineRange | undefined,
): Evidence {
  if (!field) return documentLineEvidence(document, 1);
  return {
    path: document.artifact.path,
    ...lineRangeEvidence(document.lines, field),
  };
}

export function documentLineEvidence(
  document: ParsedDocument,
  requestedLine: number,
): Evidence {
  const line = Math.min(Math.max(requestedLine, 1), document.lines.length || 1);
  return {
    path: document.artifact.path,
    startLine: line,
    endLine: line,
    snippet: document.lines[line - 1] ?? "",
  };
}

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
