import { isCompositionRelationship } from "../declared-composition.js";
import {
  normalizeDependencyReference,
  prepareDependencyTargetResolver,
} from "../dependency-resolution.js";
import { compareUtf16CodeUnits } from "../canonical-json.js";
import { CliUserError } from "../cli-errors.js";
import { isUtf8 } from "node:buffer";
import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  zeroContextLensSummary,
  type ContextLensSummary,
} from "../context-lens.js";
import type {
  InspectAssetSummary,
  InspectOutline,
  InspectRelationship,
  InspectRelationshipChain,
  InspectSlice,
} from "../evidence/inspect.js";
import {
  collectTargetDocumentEvidence,
  collectTargetRepositoryEvidence,
  type TargetDocumentEvidence,
  type TargetRepositoryEvidence,
} from "../evidence/target.js";
import type { CatalogEntry, Dependency } from "../model.js";
import { formatVersionedJsonDocument } from "../report.js";
import { renderTextOutline } from "../renderers/inspect.js";
import type { KnownAssetClassificationEvidence } from "../types/known-classification.js";
import type { AssetGovernanceEvidence } from "../types/governance.js";
import type { ParsedDocument } from "../types/metadata.js";
import {
  ensureMarkdownSyntaxForDocument,
  markdownCodeLineNumbers,
} from "../markdown-syntax.js";
import { frontmatterRangeForArtifact } from "../frontmatter-envelope.js";

const DEFAULT_SECTION_PREVIEW_LINES = 3;

type InspectFormat = "json" | "text";
export const INSPECT_OUTLINE_JSON_SCHEMA_VERSION =
  "renma.inspect-outline.v1" as const;
export const INSPECT_SLICE_JSON_SCHEMA_VERSION =
  "renma.inspect-slice.v1" as const;

interface InspectOptions {
  format?: InspectFormat;
  lines?: string;
}

export async function runInspectCommand(
  target: string,
  options: InspectOptions = {},
): Promise<number> {
  if (options.lines) {
    const slice = await buildInspectSlice(target, options.lines);
    process.stdout.write(
      options.format === "text"
        ? `${slice.text}\n`
        : formatVersionedJsonDocument(INSPECT_SLICE_JSON_SCHEMA_VERSION, slice),
    );
    return 0;
  }

  const outline = await buildInspectOutline(target);
  process.stdout.write(
    options.format === "text"
      ? renderTextOutline(outline)
      : formatVersionedJsonDocument(
          INSPECT_OUTLINE_JSON_SCHEMA_VERSION,
          outline,
        ),
  );
  return 0;
}

export async function buildInspectOutline(
  target: string,
  options: {
    repositoryMarkerSearchBoundary?: string;
    source?: { bytes: Buffer; truncated: boolean };
  } = {},
): Promise<InspectOutline> {
  const targetEvidence = await collectTargetDocumentEvidence(target, {
    unresolvedArtifactPath: "absolute",
    ...(options.source && { bytes: options.source.bytes }),
    ...(options.repositoryMarkerSearchBoundary === undefined
      ? {}
      : {
          repositoryMarkerSearchBoundary:
            options.repositoryMarkerSearchBoundary,
        }),
  });
  // A full repository snapshot would reintroduce metadata beyond the source limit.
  const repositoryEvidence = options.source?.truncated
    ? undefined
    : await collectTargetRepositoryEvidence(targetEvidence);
  const { absolutePath, document } = targetEvidence;
  const lineCount = document.lines.length;
  const repository = inspectRepositoryForTarget(
    targetEvidence,
    repositoryEvidence,
  );

  return {
    bytes: document.artifact.sizeBytes,
    asset: repository.asset,
    codeFences: document.codeFences.map((fence) => ({
      endLine: fence.endLine,
      language: fence.language,
      range: formatRange(fence.startLine, fence.endLine),
      startLine: fence.startLine,
    })),
    contextLens: repository.contextLens,
    classification: repository.classification,
    governance: repository.governance,
    frontmatterRange: frontmatterRange(document),
    headings: document.headings.map((heading, index) => {
      const nextHeading = document.headings
        .slice(index + 1)
        .find((candidate) => candidate.depth <= heading.depth);
      const endLine = nextHeading ? nextHeading.line - 1 : lineCount;
      return {
        depth: heading.depth,
        line: heading.line,
        preview: sectionPreview(document, heading.line + 1, endLine),
        range: formatRange(heading.line, endLine),
        text: heading.text,
      };
    }),
    lineCount,
    links: document.links.map((link) => ({
      line: link.line,
      target: link.target,
    })),
    path: absolutePath,
    repositoryBoundary: targetEvidence.repositoryBoundary,
  };
}

function inspectRepositoryForTarget(
  target: TargetDocumentEvidence,
  repository: TargetRepositoryEvidence | undefined,
): {
  asset: InspectAssetSummary | null;
  contextLens: ContextLensSummary;
  governance: AssetGovernanceEvidence | null;
  classification: KnownAssetClassificationEvidence;
} {
  if (!repository || repository.state === "unavailable") {
    return {
      asset: null,
      contextLens: zeroContextLensSummary(),
      governance: null,
      classification: target.classification,
    };
  }
  const { snapshot, entry } = repository;
  if (!entry) {
    return {
      asset: null,
      contextLens: snapshot.contextLens,
      governance: repository.governance,
      classification: repository.classification,
    };
  }

  const entries = snapshot.catalog.entries;
  const sources = new Map(
    entries.map((asset) => [
      normalizeDependencyReference(asset.sourcePath),
      asset,
    ]),
  );
  const resolveTarget = prepareDependencyTargetResolver(entries);
  const inboundDependents: InspectRelationship[] = [];
  const outboundDependencies: InspectRelationship[] = [];
  for (const dependency of snapshot.catalog.dependencies) {
    const source = sources.get(
      normalizeDependencyReference(dependency.sourcePath),
    );
    const target = resolveTarget(dependency);
    if (source !== entry && target !== entry) continue;
    const relationship = inspectRelationship(dependency, source, target);
    if (source === entry) outboundDependencies.push(relationship);
    if (target === entry) inboundDependents.push(relationship);
  }
  inboundDependents.sort(compareInspectRelationships);
  outboundDependencies.sort(compareInspectRelationships);

  return {
    asset: {
      id: entry.id,
      kind: entry.kind,
      ...(entry.metadata.owner ? { owner: entry.metadata.owner } : {}),
      ...(entry.metadata.writableBy
        ? { writableBy: entry.metadata.writableBy }
        : {}),
      ...(entry.metadata.status ? { status: entry.metadata.status } : {}),
      ...(entry.metadata.statusReason
        ? { statusReason: entry.metadata.statusReason }
        : {}),
      ...(entry.metadata.statusChangedAt
        ? { statusChangedAt: entry.metadata.statusChangedAt }
        : {}),
      ...(entry.metadata.purpose ? { purpose: entry.metadata.purpose } : {}),
      appliesTo: entry.metadata.appliesTo ?? [],
      focus: entry.metadata.focus ?? [],
      expectedOutputs: entry.metadata.expectedOutputs ?? [],
      inboundDependents,
      outboundDependencies,
      relationshipChains: relationshipChains(
        entry,
        inboundDependents.filter(
          (relationship) =>
            sources.get(normalizeDependencyReference(relationship.sourcePath))
              ?.kind === "skill",
        ),
        outboundDependencies,
      ),
      tags: entry.metadata.tags,
    },
    contextLens: snapshot.contextLens,
    governance: repository.governance,
    classification: repository.classification,
  };
}

function inspectRelationship(
  dependency: Dependency,
  source: CatalogEntry | undefined,
  target: CatalogEntry | undefined,
): InspectRelationship {
  return {
    from: dependency.from,
    kind: inspectRelationshipKind(dependency, source, target),
    resolved: target !== undefined,
    sourcePath: dependency.sourcePath,
    to: dependency.to,
    ...(target ? { targetId: target.id } : {}),
    ...(target ? { targetKind: target.kind } : {}),
    ...(target ? { targetPath: target.sourcePath } : {}),
  };
}

function inspectRelationshipKind(
  dependency: Dependency,
  source: CatalogEntry | undefined,
  target: CatalogEntry | undefined,
): string {
  if (isCompositionRelationship(dependency.declaration))
    return dependency.declaration;
  if (
    source?.kind === "skill" &&
    (target?.kind === "context_lens" || dependency.to.startsWith("lens."))
  ) {
    if (dependency.kind === "requires") return "requires_lens";
    if (dependency.kind === "optional") return "optional_lens";
  }

  if (
    source?.kind === "skill" &&
    (target?.kind === "context" || dependency.to.startsWith("context."))
  ) {
    if (dependency.kind === "requires") return "requires_context";
    if (dependency.kind === "optional") return "optional_context";
  }

  return dependency.kind;
}

function relationshipChains(
  entry: CatalogEntry,
  inboundDependents: InspectRelationship[],
  outboundDependencies: InspectRelationship[],
): InspectRelationshipChain[] {
  if (entry.kind !== "context_lens") return [];

  const skillDependents = inboundDependents.filter(
    (relationship) =>
      relationship.kind === "requires_lens" ||
      relationship.kind === "optional_lens",
  );
  const appliedContexts = outboundDependencies.flatMap(
    ({ kind, targetKind, targetId }) =>
      kind === "applies_to" &&
      targetKind === "context" &&
      targetId !== undefined
        ? [targetId]
        : [],
  );

  return skillDependents.flatMap((dependent) =>
    appliedContexts.map((context) => ({
      context,
      lens: entry.id,
      skill: dependent.from,
    })),
  );
}

function compareInspectRelationships(
  left: InspectRelationship,
  right: InspectRelationship,
): number {
  const byFrom = compareUtf16CodeUnits(left.from, right.from);
  if (byFrom !== 0) return byFrom;
  const byKind = compareUtf16CodeUnits(left.kind, right.kind);
  if (byKind !== 0) return byKind;
  return compareUtf16CodeUnits(left.to, right.to);
}

async function buildInspectSlice(
  target: string,
  requestedRange: string,
): Promise<InspectSlice> {
  const absolutePath = path.resolve(target);
  const bytes = await readFile(absolutePath);
  if (!isUtf8(bytes)) {
    throw new CliUserError("--lines requires a valid UTF-8 file.");
  }
  const content = bytes.toString("utf8");
  const lines = content.split(/\r\n|[\r\n]/);
  const { end, start } = parseLineRange(requestedRange, lines.length);
  const slicedText = lines
    .slice(start - 1, end)
    .map((line, index) => `L${String(start + index).padStart(4, "0")}: ${line}`)
    .join("\n");

  return {
    path: absolutePath,
    range: formatRange(start, end),
    text: slicedText,
  };
}

function frontmatterRange(document: ParsedDocument): null | string {
  const range = frontmatterRangeForArtifact(document.artifact, document.lines);
  return range === undefined
    ? null
    : formatRange(range.startLine, range.endLine);
}

function sectionPreview(
  document: ParsedDocument,
  start: number,
  end: number,
): string[] {
  const preview: string[] = [];
  const syntax = ensureMarkdownSyntaxForDocument(document);
  const codeLines =
    syntax === undefined ? new Set<number>() : markdownCodeLineNumbers(syntax);

  for (let lineNumber = start; lineNumber <= end; lineNumber += 1) {
    const line = document.lines[lineNumber - 1] ?? "";
    if (codeLines.has(lineNumber) || line.trim() === "") {
      continue;
    }
    preview.push(`L${String(lineNumber).padStart(4, "0")}: ${line.trim()}`);
    if (preview.length >= DEFAULT_SECTION_PREVIEW_LINES) {
      break;
    }
  }

  return preview;
}

function parseLineRange(
  value: string,
  lineCount: number,
): { end: number; start: number } {
  const match = /^L?(\d+)(?:-L?(\d+))?$/i.exec(value.trim());
  if (!match) {
    throw new Error("--lines must look like L10-L42 or 10-42.");
  }

  const start = Number.parseInt(match[1] ?? "", 10);
  const end = Number.parseInt(match[2] ?? match[1] ?? "", 10);
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 1 ||
    end < start ||
    end > lineCount
  ) {
    throw new Error(
      `--lines ${value} is outside the file's 1-${lineCount} range.`,
    );
  }

  return { end, start };
}

function formatRange(start: number, end: number): string {
  return start === end ? `L${start}` : `L${start}-L${end}`;
}
