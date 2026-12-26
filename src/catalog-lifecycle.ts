import { createCatalogReferenceResolver } from "./dependency-resolution.js";
import { stronglyConnectedComponents } from "./graph-components.js";
import type { AssetStatus, CatalogEntry } from "./model.js";
import {
  isDeclaredActiveLifecycleStatus,
  isInactiveLifecycleStatus,
} from "./lifecycle.js";
import type { Diagnostic, Evidence } from "./types/diagnostics.js";

const MISSING_SUPERSEDED_BY_MESSAGE =
  "Deprecated shared context asset is missing superseded_by metadata.";

export function lifecycleDiagnostics(entries: CatalogEntry[]): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const resolve = createCatalogReferenceResolver(entries);
  const entriesByPath = new Map(
    entries.map((entry) => [entry.sourcePath, entry]),
  );

  for (const entry of entries) {
    if (!isGovernedContext(entry)) continue;

    if (
      entry.metadata.status === "deprecated" &&
      entry.metadata.supersededBy.length === 0
    ) {
      diagnostics.push({
        severity: "warning",
        path: entry.sourcePath,
        message: MISSING_SUPERSEDED_BY_MESSAGE,
        evidence: defaultMetadataEvidence(
          entry,
          "missing superseded_by metadata",
        ),
      });
    }

    for (const [index, targetId] of entry.metadata.supersededBy.entries()) {
      const target = resolve(targetId);
      if (target?.sourcePath === entry.sourcePath) {
        diagnostics.push({
          severity: "warning",
          path: entry.sourcePath,
          message: selfReferenceMessage(targetId),
          evidence: metadataListEvidence(entry, "superseded_by", index),
        });
        continue;
      }

      if (!target) {
        diagnostics.push({
          severity: "warning",
          path: entry.sourcePath,
          message: missingTargetMessage(targetId),
          evidence: metadataListEvidence(entry, "superseded_by", index),
        });
        continue;
      }

      if (isInactiveLifecycleStatus(target.metadata.status)) {
        diagnostics.push({
          severity: "warning",
          path: entry.sourcePath,
          message: inactiveTargetMessage(targetId, target.metadata.status),
          evidence: metadataListEvidence(entry, "superseded_by", index),
        });
      }
    }
  }

  diagnostics.push(...supersessionCycleDiagnostics(entriesByPath, resolve));
  return diagnostics;
}

function supersessionCycleDiagnostics(
  entriesByPath: Map<string, CatalogEntry>,
  resolve: ReturnType<typeof createCatalogReferenceResolver>,
): Diagnostic[] {
  const edges: { from: string; to: string }[] = [];
  for (const entry of entriesByPath.values()) {
    if (
      !isGovernedContext(entry) ||
      isDeclaredActiveLifecycleStatus(entry.metadata.status)
    )
      continue;
    for (const to of entry.metadata.supersededBy) {
      const target = resolve(to);
      if (!target || !isGovernedContext(target)) continue;
      if (isDeclaredActiveLifecycleStatus(target.metadata.status)) continue;
      edges.push({ from: entry.sourcePath, to: target.sourcePath });
    }
  }

  const diagnostics: Diagnostic[] = [];
  for (const component of stronglyConnectedComponents(edges)) {
    // Report one actual cycle edge per component, never a path leading into it.
    const entry = entriesByPath.get(component[0]!)!;
    const members = new Set(component);
    const index = entry.metadata.supersededBy.findIndex((ref) => {
      const path = resolve(ref)?.sourcePath;
      return (
        path !== undefined &&
        members.has(path) &&
        (members.size === 1 || path !== entry.sourcePath)
      );
    });
    if (index < 0) continue;
    diagnostics.push({
      severity: "warning",
      path: entry.sourcePath,
      message: cycleMessage(entry.id),
      evidence: metadataListEvidence(entry, "superseded_by", index),
    });
  }
  return diagnostics;
}

function isGovernedContext(entry: CatalogEntry): boolean {
  return (
    entry.kind === "context" &&
    entry.id.startsWith("context.") &&
    Boolean(entry.metadata.owner) &&
    entry.metadata.whenToUse.length > 0 &&
    entry.metadata.whenNotToUse.length > 0
  );
}

function selfReferenceMessage(targetId: string): string {
  return `Shared context asset superseded_by references itself: "${targetId}".`;
}

function missingTargetMessage(targetId: string): string {
  return `Shared context asset superseded_by target "${targetId}" does not match a catalog entry.`;
}

function inactiveTargetMessage(
  targetId: string,
  status: AssetStatus | undefined,
): string {
  return `Shared context asset superseded_by target "${targetId}" resolves to an inactive asset with status "${status}".`;
}

function cycleMessage(entryId: string): string {
  return `Shared context asset superseded_by chain forms a cycle involving "${entryId}".`;
}

function metadataListEvidence(
  entry: CatalogEntry,
  fieldKey: string,
  index: number,
): Evidence {
  const item = entry.metadataListItems[fieldKey]?.[index];
  if (item) {
    return {
      path: item.path,
      startLine: item.startLine,
      endLine: item.endLine,
      snippet: item.raw,
    };
  }

  const field = entry.metadataFields[fieldKey];
  if (field) {
    return {
      path: field.path,
      startLine: field.startLine,
      endLine: field.endLine,
      snippet: field.raw,
    };
  }

  return defaultMetadataEvidence(entry, `missing ${fieldKey} metadata`);
}

function defaultMetadataEvidence(
  entry: CatalogEntry,
  snippet: string,
): Evidence {
  return {
    path: entry.sourcePath,
    startLine: 1,
    endLine: 1,
    snippet,
  };
}
