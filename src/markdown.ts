import { splitSourceLines } from "./source-lines.js";
import { metadataFieldFromLines } from "./metadata-evidence.js";
import {
  attachMarkdownSyntax,
  parseMarkdownSyntax,
} from "./markdown-syntax.js";
import {
  attachYamlFrontmatter,
  normalizeMetadataScalar,
  parseFrontmatterForArtifact,
  type ParsedYamlFrontmatter,
  type YamlFrontmatterField,
} from "./yaml-frontmatter.js";
import { NON_SKILL_LIST_METADATA_KEYS } from "./metadata-definitions.js";
import type { Artifact } from "./types/artifact.js";
import type {
  MetadataFieldEvidence,
  MetadataValue,
  ParsedMetadata,
  ParsedDocument,
} from "./types/metadata.js";

/** Parse a markdown artifact into headings, links, code fences, and frontmatter metadata. */
export function parseDocument(artifact: Artifact): ParsedDocument {
  const lines =
    artifact.contentClassification === "binary"
      ? []
      : splitSourceLines(artifact.content);
  if (
    artifact.contentClassification === "binary" ||
    artifact.markdownParserEligible !== true
  ) {
    return {
      artifact,
      lines,
      headings: [],
      codeFences: [],
      links: [],
      metadata: {},
      metadataFields: {},
      metadataListItems: {},
    };
  }
  const frontmatter = parseFrontmatterForArtifact(artifact, lines);
  const syntax = parseMarkdownSyntax(
    lines,
    frontmatter.closed ? frontmatter.bodyStartLine : 1,
  );
  const metadata = projectFrontmatterMetadata(
    artifact.path,
    lines,
    frontmatter,
  );
  const document: ParsedDocument = {
    artifact,
    lines,
    headings: syntax.headings.map((heading) => ({
      depth: heading.depth,
      text: heading.text,
      line: heading.startLine,
    })),
    // Keep the established projection fenced-only. Indented code remains
    // available through the internal shared syntax representation.
    codeFences: syntax.codeBlocks
      .filter((block) => block.kind === "fenced")
      .map((block) => ({
        language: block.language,
        content: block.content,
        startLine: block.startLine,
        endLine: block.endLine,
      })),
    links: syntax.linkTargets.map((target) => ({
      text: target.text,
      target: target.target,
      line: target.startLine,
    })),
    metadata: metadata.values,
    metadataFields: metadata.fields,
    metadataListItems: metadata.listItems,
  };
  attachYamlFrontmatter(document, frontmatter);
  attachMarkdownSyntax(document, syntax);
  return document;
}

const LIST_METADATA_KEYS = new Set<string>(NON_SKILL_LIST_METADATA_KEYS);

function projectFrontmatterMetadata(
  path: string,
  lines: string[],
  frontmatter: ParsedYamlFrontmatter,
): ParsedMetadata {
  const values: Record<string, MetadataValue> = {};
  const fields: Record<string, MetadataFieldEvidence> = {};
  const listItems: Record<string, MetadataFieldEvidence[]> = {};
  if (
    !frontmatter.present ||
    !frontmatter.closed ||
    !frontmatter.mapping ||
    frontmatter.errors.length > 0
  ) {
    return { values, fields, listItems };
  }

  const duplicateKeys = new Set(
    frontmatter.duplicateFields.map((field) => field.key),
  );
  for (const field of frontmatter.fields) {
    if (duplicateKeys.has(field.key)) continue;
    const normalized = normalizeMetadataField(field);
    if (normalized === undefined) continue;
    // Keep projected list values and their evidence in the same order after
    // dropping blank entries. The YAML frontmatter retains the authored list.
    values[field.key] = Array.isArray(normalized)
      ? normalized.filter((value) => value.trim())
      : normalized;
    fields[field.key] = metadataFieldFromLines(path, lines, field.key, field);
    if (field.sequenceItems !== undefined && Array.isArray(normalized)) {
      listItems[field.key] = field.sequenceItems
        .filter((_, index) => normalized[index]?.trim())
        .map((item) => metadataFieldFromLines(path, lines, field.key, item));
    }
  }
  return { values, fields, listItems };
}

function normalizeMetadataField(
  field: YamlFrontmatterField,
): MetadataValue | undefined {
  if (Array.isArray(field.value)) {
    if (!LIST_METADATA_KEYS.has(field.key)) return undefined;
    const values = field.value.map(normalizeMetadataScalar);
    return values.some((value) => value === undefined)
      ? undefined
      : (values as string[]);
  }
  return normalizeMetadataScalar(field.value);
}
