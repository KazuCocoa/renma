import type { AssetBindingDiagnostic } from "./types/asset-bindings.js";
import { compareUtf16CodeUnits } from "./canonical-json.js";
import type {
  CompositionKindMismatch,
  CompositionMembership,
  CompositionRelationship,
  DeclaredCompositionIndex,
  ResolvedCompositionDeclaration,
} from "./declared-composition.js";
import {
  compositionAsset,
  compositionAssetIdentity,
  prepareDeclaredCompositionIndex,
  propagatedMembership,
  resolveCompositionDeclaration,
  resolveTraversalStart,
  startCompositionTraversal,
  summarizeBindings,
} from "./declared-composition.js";
import type {
  AssetKind,
  AssetStatus,
  Catalog,
  DependencyKind,
  DependencyBinding,
} from "./model.js";
import type { Evidence } from "./types/diagnostics.js";

export interface ImpactAsset {
  releaseVersion?: string;
  id: string;
  kind: AssetKind;
  sourcePath: string;
  status?: AssetStatus;
  statusReason?: string;
  statusChangedAt?: string;
  direct: boolean;
}

export interface ImpactProvenanceEdge {
  bindings?: DependencyBinding[];
  bindingDiagnostics?: AssetBindingDiagnostic[];
  from: string;
  to: string;
  declaredTarget: string;
  kind: DependencyKind;
  relationship: CompositionRelationship;
  declarationIndex?: number;
  dependentMembership: CompositionMembership;
  direct: boolean;
  sourcePath: string;
  evidence?: Evidence;
}

export interface DeclaredImpactReport {
  bindingSatisfaction?: {
    requiredSatisfied: boolean;
    optionalSatisfied: boolean;
  };
  focus: ImpactAsset;
  requiredDependents: ImpactAsset[];
  optionalDependents: ImpactAsset[];
  requiredSkills: ImpactAsset[];
  optionalSkills: ImpactAsset[];
  provenanceEdges: ImpactProvenanceEdge[];
  invalidIncomingDeclarations: ImpactInvalidIncomingDeclaration[];
}

export interface ImpactInvalidIncomingDeclaration extends CompositionKindMismatch {
  resolvedTargetId: string;
  resolvedTargetPath: string;
  dependentMembership: CompositionMembership;
}

export interface DeclaredImpactIndex extends DeclaredCompositionIndex {
  incomingByTargetId: ReadonlyMap<
    string,
    readonly ResolvedCompositionDeclaration[]
  >;
}

/** Resolve reverse explicit composition without scanning or rendering. */
export function resolveDeclaredImpact(
  catalog: Catalog,
  focusReference: string,
): DeclaredImpactReport {
  return resolveDeclaredImpactFromIndex(
    prepareDeclaredImpactIndex(catalog),
    focusReference,
  );
}

/** Build forward composition lookups plus incoming declarations for impact. */
export function prepareDeclaredImpactIndex(
  catalog: Catalog,
): DeclaredImpactIndex {
  const compositionIndex = prepareDeclaredCompositionIndex(catalog);
  return {
    ...compositionIndex,
    incomingByTargetId: incomingCompositionDeclarations(compositionIndex),
  };
}

/** Resolve one reverse closure while reusing a prepared composition index. */
export function resolveDeclaredImpactFromIndex(
  index: DeclaredImpactIndex,
  focusReference: string,
): DeclaredImpactReport {
  const focus = resolveTraversalStart(index, focusReference, "impact focus");
  const traversal = startCompositionTraversal(focus);
  const recordedTransitions = new Set<string>();
  const provenanceEdges: ImpactProvenanceEdge[] = [];
  const invalidIncomingDeclarations: ImpactInvalidIncomingDeclaration[] = [];

  for (const state of traversal.states) {
    for (const declaration of index.incomingByTargetId.get(state.asset.id) ??
      []) {
      if (compositionAssetIdentity(declaration.target) !== state.identity)
        continue;
      const membership = propagatedMembership(
        state.membership,
        declaration.dependency,
        declaration.relationship,
      );
      const transitionKey = impactTransitionKey(declaration, membership);
      if (recordedTransitions.has(transitionKey)) continue;
      recordedTransitions.add(transitionKey);

      if (declaration.kindMismatch) {
        invalidIncomingDeclarations.push({
          ...declaration.kindMismatch,
          membership,
          resolvedTargetId: declaration.target.id,
          resolvedTargetPath: declaration.target.sourcePath,
          dependentMembership: membership,
        });
        continue;
      }

      const direct = state.identity === traversal.rootId;
      provenanceEdges.push({
        ...(declaration.dependency.bindings
          ? { bindings: declaration.dependency.bindings }
          : {}),
        ...(declaration.dependency.bindingDiagnostics
          ? { bindingDiagnostics: declaration.dependency.bindingDiagnostics }
          : {}),
        from: declaration.source.id,
        to: declaration.target.id,
        declaredTarget: declaration.dependency.to,
        kind: declaration.dependency.kind,
        relationship: declaration.relationship,
        ...(declaration.declarationIndex !== undefined
          ? { declarationIndex: declaration.declarationIndex }
          : {}),
        dependentMembership: membership,
        direct,
        sourcePath: declaration.sourcePath,
        ...(declaration.evidence ? { evidence: declaration.evidence } : {}),
      });

      traversal.visit(declaration.source, membership, direct);
    }
  }

  const stableProvenance = provenanceEdges.sort(compareImpactEdges);
  const { required: requiredDependents, optional: optionalDependents } =
    traversal.results();

  return {
    ...summarizeBindings(
      [...stableProvenance, ...invalidIncomingDeclarations],
      (edge) => edge.dependentMembership,
    ),
    focus: compositionAsset(focus, false),
    requiredDependents,
    optionalDependents,
    requiredSkills: requiredDependents.filter(
      (asset) => asset.kind === "skill",
    ),
    optionalSkills: optionalDependents.filter(
      (asset) => asset.kind === "skill",
    ),
    provenanceEdges: stableProvenance,
    invalidIncomingDeclarations: invalidIncomingDeclarations.sort(
      compareImpactMismatches,
    ),
  };
}

function incomingCompositionDeclarations(
  index: DeclaredCompositionIndex,
): ReadonlyMap<string, readonly ResolvedCompositionDeclaration[]> {
  const result = new Map<string, ResolvedCompositionDeclaration[]>();
  for (const dependency of index.sortedDependencies) {
    const declaration = resolveCompositionDeclaration(index, dependency);
    if (!declaration) continue;
    const declarations = result.get(declaration.target.id);
    if (declarations) {
      declarations.push(declaration);
    } else {
      result.set(declaration.target.id, [declaration]);
    }
  }
  for (const declarations of result.values()) {
    declarations.sort(compareIncomingDeclarations);
  }
  return result;
}

function impactTransitionKey(
  declaration: ResolvedCompositionDeclaration,
  membership: CompositionMembership,
): string {
  return JSON.stringify([
    declaration.source.id,
    declaration.target.id,
    declaration.sourcePath,
    declaration.declarationForm,
    declaration.declarationIndex ?? null,
    declaration.dependency.to,
    declaration.relationship,
    membership,
  ]);
}

function compareIncomingDeclarations(
  left: ResolvedCompositionDeclaration,
  right: ResolvedCompositionDeclaration,
): number {
  const leftDependency = left.dependency;
  const rightDependency = right.dependency;
  return (
    compareUtf16CodeUnits(left.source.id, right.source.id) ||
    compareUtf16CodeUnits(left.target.id, right.target.id) ||
    compareUtf16CodeUnits(
      leftDependency.declaration ?? leftDependency.kind,
      rightDependency.declaration ?? rightDependency.kind,
    ) ||
    compareUtf16CodeUnits(leftDependency.to, rightDependency.to) ||
    compareUtf16CodeUnits(
      leftDependency.sourcePath,
      rightDependency.sourcePath,
    ) ||
    (leftDependency.evidence?.startLine ?? 0) -
      (rightDependency.evidence?.startLine ?? 0) ||
    (leftDependency.declarationIndex ?? -1) -
      (rightDependency.declarationIndex ?? -1)
  );
}

function compareImpactEdges(
  left: ImpactProvenanceEdge,
  right: ImpactProvenanceEdge,
): number {
  return (
    compareUtf16CodeUnits(left.from, right.from) ||
    compareUtf16CodeUnits(left.to, right.to) ||
    compareUtf16CodeUnits(left.relationship, right.relationship) ||
    compareUtf16CodeUnits(
      left.dependentMembership,
      right.dependentMembership,
    ) ||
    compareUtf16CodeUnits(left.sourcePath, right.sourcePath) ||
    (left.evidence?.startLine ?? 0) - (right.evidence?.startLine ?? 0) ||
    (left.declarationIndex ?? -1) - (right.declarationIndex ?? -1)
  );
}

function compareImpactMismatches(
  left: ImpactInvalidIncomingDeclaration,
  right: ImpactInvalidIncomingDeclaration,
): number {
  return (
    compareUtf16CodeUnits(left.sourceId, right.sourceId) ||
    compareUtf16CodeUnits(left.declaredTarget, right.declaredTarget) ||
    compareUtf16CodeUnits(left.relationship, right.relationship) ||
    compareUtf16CodeUnits(left.membership, right.membership) ||
    compareUtf16CodeUnits(left.sourcePath, right.sourcePath) ||
    (left.evidence?.startLine ?? 0) - (right.evidence?.startLine ?? 0) ||
    (left.declarationIndex ?? -1) - (right.declarationIndex ?? -1)
  );
}
