import { compareUtf16CodeUnits } from "./canonical-json.js";
import type { GraphEdge, GraphNode } from "./graph-report.js";
import type { Asset } from "./model.js";

type NodeKey = Pick<GraphNode, "sourcePath" | "id">;
type EdgeKey = Pick<GraphEdge, "from" | "kind" | "to">;
type SourcedEdge = EdgeKey & Pick<GraphEdge, "sourcePath">;

export function stableAssets(assets: readonly Asset[]): Asset[] {
  return assets.toSorted(
    (left, right) =>
      compareUtf16CodeUnits(left.kind, right.kind) ||
      compareGraphNodes(left, right),
  );
}

export function compareGraphNodes(a: NodeKey, b: NodeKey): number {
  return (
    compareUtf16CodeUnits(a.sourcePath, b.sourcePath) ||
    compareUtf16CodeUnits(a.id, b.id)
  );
}

export function compareGraphEdges(a: EdgeKey, b: EdgeKey): number {
  return (
    compareUtf16CodeUnits(a.from, b.from) ||
    compareUtf16CodeUnits(a.kind, b.kind) ||
    compareUtf16CodeUnits(a.to, b.to)
  );
}

export function compareEdgesWithSource(
  left: SourcedEdge,
  right: SourcedEdge,
): number {
  return (
    compareGraphEdges(left, right) ||
    compareUtf16CodeUnits(left.sourcePath, right.sourcePath)
  );
}
