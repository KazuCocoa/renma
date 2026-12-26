import { createCatalogReferenceResolver } from "./dependency-resolution.js";
import { compareUtf16CodeUnits } from "./canonical-json.js";
import type { CatalogEntry } from "./model.js";
import { DIAGNOSTIC_IDS } from "./diagnostic-ids.js";
import type { Diagnostic, Evidence } from "./types/diagnostics.js";

export function conflictDiagnostics(entries: CatalogEntry[]): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const resolve = createCatalogReferenceResolver(entries);
  const conflictPairs = new Set<string>();

  for (const entry of entries) {
    for (const [index, targetId] of entry.metadata.conflicts.entries()) {
      const target = resolve(targetId);
      if (target?.sourcePath === entry.sourcePath) {
        diagnostics.push({
          severity: "warning",
          path: entry.sourcePath,
          message: `Asset conflicts metadata references itself: "${targetId}".`,
          evidence: metadataListEvidence(entry, "conflicts", index),
        });
        continue;
      }

      if (!target) {
        diagnostics.push({
          severity: "warning",
          path: entry.sourcePath,
          message: `Asset conflicts target "${targetId}" does not match a catalog entry.`,
          evidence: metadataListEvidence(entry, "conflicts", index),
        });
        continue;
      }

      conflictPairs.add(pairKey(entry.sourcePath, target.sourcePath));
    }
  }

  diagnostics.push(
    ...requiredConflictDiagnostics(entries, conflictPairs, resolve),
  );
  return diagnostics;
}

function requiredConflictDiagnostics(
  entries: CatalogEntry[],
  conflictPairs: Set<string>,
  resolve: ReturnType<typeof createCatalogReferenceResolver>,
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];

  for (const entry of entries) {
    if (entry.kind !== "skill") continue;

    const required = entry.requiredContext.map(resolve);
    for (
      let leftIndex = 0;
      leftIndex < entry.requiredContext.length;
      leftIndex += 1
    ) {
      const left = required[leftIndex];
      if (left === undefined) continue;

      for (
        let rightIndex = leftIndex + 1;
        rightIndex < entry.requiredContext.length;
        rightIndex += 1
      ) {
        const right = required[rightIndex];
        if (right === undefined) continue;
        if (!conflictPairs.has(pairKey(left.sourcePath, right.sourcePath)))
          continue;

        diagnostics.push({
          code: DIAGNOSTIC_IDS.COMPOSITION_DECLARED_CONFLICT,
          severity: "warning",
          path: entry.sourcePath,
          message: `Skill requires conflicting context assets "${left.id}" and "${right.id}".`,
          evidence: metadataListEvidence(entry, "requires_context", rightIndex),
        });
      }
    }
  }

  return diagnostics;
}

function pairKey(left: string, right: string): string {
  return [left, right].sort(compareUtf16CodeUnits).join("\u0000");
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

  return {
    path: entry.sourcePath,
    startLine: 1,
    endLine: 1,
    snippet: `${fieldKey} metadata`,
  };
}
