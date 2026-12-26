import assert from "node:assert/strict";
import test from "node:test";
import { lifecycleDiagnostics } from "../src/catalog-lifecycle.js";
import type { CatalogEntry } from "../src/model.js";

test("lifecycleDiagnostics warns when deprecated governed context lacks superseded_by", () => {
  const diagnostics = lifecycleDiagnostics([
    contextEntry({
      id: "context.testing.old-boundary-analysis",
      status: "deprecated",
    }),
  ]);

  assert.ok(
    diagnostics.some(
      (diagnostic) =>
        diagnostic.message ===
        "Deprecated shared context asset is missing superseded_by metadata.",
    ),
  );
});

test("lifecycleDiagnostics warns when superseded_by points to itself", () => {
  const diagnostics = lifecycleDiagnostics([
    contextEntry({
      id: "context.testing.boundary-analysis",
      status: "deprecated",
      supersededBy: ["context.testing.boundary-analysis"],
    }),
  ]);

  assert.ok(
    diagnostics.some((diagnostic) =>
      diagnostic.message.includes("superseded_by references itself"),
    ),
  );
});

test("lifecycleDiagnostics warns when superseded_by target is inactive", () => {
  const diagnostics = lifecycleDiagnostics([
    contextEntry({
      id: "context.testing.old-boundary-analysis",
      status: "deprecated",
      supersededBy: ["context.testing.new-boundary-analysis"],
    }),
    contextEntry({
      id: "context.testing.new-boundary-analysis",
      status: "archived",
    }),
  ]);

  assert.ok(
    diagnostics.some((diagnostic) =>
      diagnostic.message.includes(
        'resolves to an inactive asset with status "archived"',
      ),
    ),
  );
});

test("lifecycleDiagnostics warns when superseded_by chain forms a cycle", () => {
  const diagnostics = lifecycleDiagnostics([
    contextEntry({
      id: "context.testing.old-a",
      status: "deprecated",
      supersededBy: ["context.testing.old-b"],
    }),
    contextEntry({
      id: "context.testing.old-b",
      status: "deprecated",
      supersededBy: ["context.testing.old-a"],
    }),
  ]);

  assert.ok(
    diagnostics.some((diagnostic) =>
      diagnostic.message.includes("superseded_by chain forms a cycle"),
    ),
  );
});

function contextEntry(options: {
  id: string;
  status:
    | "experimental"
    | "stable"
    | "suspended"
    | "revoked"
    | "deprecated"
    | "archived";
  supersededBy?: string[];
}): CatalogEntry {
  return {
    id: options.id,
    kind: "context",
    sourcePath: `${options.id.replaceAll(".", "/")}.md`,
    contentHash: "sha256:test",
    sizeBytes: 0,
    contentClassification: "text",
    markdownParserEligible: true,
    ownership: {
      declaredOwner: "qa-platform",
      effectiveOwner: "qa-platform",
      source: "declared",
    },
    metadata: {
      id: options.id,
      owner: "qa-platform",
      status: options.status,
      tags: [],
      whenToUse: ["Reviewing test design knowledge"],
      whenNotToUse: ["Non-test-design guidance"],
      requiresContext: [],
      optionalContext: [],
      conflicts: [],
      supersededBy: options.supersededBy ?? [],
    },
    metadataFields: {},
    metadataListItems: {},
  };
}

test("cycle evidence names the actual superseded_by item, independent of input order", () => {
  const archived = (id: string, ...supersededBy: string[]) =>
    contextEntry({ id, status: "archived", supersededBy });
  const a = archived("context.a", "context.b", "context.c");
  a.metadataListItems.superseded_by = a.metadata.supersededBy.map(
    (id, index) => ({
      key: "superseded_by",
      path: a.sourcePath,
      startLine: 5 + index,
      endLine: 5 + index,
      raw: `- ${id}`,
    }),
  );
  const entries = [
    archived("context.feeder", "context.a"),
    a,
    archived("context.b"),
    archived("context.c", "context.a"),
  ];
  for (const order of [entries, [...entries].reverse()]) {
    const cycles = lifecycleDiagnostics(order).filter((d) =>
      d.message.includes("chain forms a cycle"),
    );
    assert.deepEqual(
      cycles.map((d) => d.evidence),
      [
        {
          path: a.sourcePath,
          startLine: 6,
          endLine: 6,
          snippet: "- context.c",
        },
      ],
    );
  }
});

test("converging supersession paths remain acyclic", () => {
  const entries = Array.from({ length: 100 }, (_, i) =>
    contextEntry({
      id: `context.${i}`,
      status: "deprecated",
      supersededBy: [i + 1, i + 2]
        .filter((j) => j < 100)
        .map((j) => `context.${j}`),
    }),
  );
  assert.equal(
    lifecycleDiagnostics(entries).some((d) =>
      d.message.includes("chain forms a cycle"),
    ),
    false,
  );
});

test("supersession paths retain inactive targets and cycles", () => {
  const diagnostics = lifecycleDiagnostics([
    contextEntry({
      id: "context.a",
      status: "deprecated",
      supersededBy: ["./context//b.md"],
    }),
    contextEntry({
      id: "context.b",
      status: "deprecated",
      supersededBy: ["context.a"],
    }),
  ]);
  assert.equal(
    diagnostics.filter((d) => d.message.includes("inactive asset")).length,
    2,
  );
  assert.equal(
    diagnostics.filter((d) => d.message.includes("forms a cycle")).length,
    1,
  );
});

test("supersession follows paths across duplicate IDs without inventing a self reference", () => {
  const a = {
    ...contextEntry({
      id: "same",
      status: "deprecated",
      supersededBy: ["contexts/b.md"],
    }),
    sourcePath: "contexts/a.md",
  };
  const b = {
    ...contextEntry({ id: "same", status: "stable" }),
    sourcePath: "contexts/b.md",
  };
  assert.deepEqual(lifecycleDiagnostics([a, b]), []);
});
