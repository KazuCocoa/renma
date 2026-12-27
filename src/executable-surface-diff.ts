import { compareUtf16CodeUnits } from "./canonical-json.js";
import type {
  ExecutableSurfaceDependency,
  ExecutableSurfaceDependencyResolution,
} from "./executable-dependency-resolution.js";
import type {
  ExecutableInvocationGovernance,
  ExecutableInvocationOwningSkillResolution,
  ExecutableSurfaceEntry,
  ExecutableSurfaceInventory,
  ExecutableSurfaceInventorySummary,
  ExecutableSurfaceInvocation,
  StaticInvocationReachability,
} from "./executable-surface-inventory.js";
import { canonicalExecutableDependencyGraphEdges } from "./executable-dependency-resolution.js";

export type ExecutableSurfaceChangeReason =
  | "content"
  | "scope"
  | "interpreter"
  | "reachability"
  | "references"
  | "invocations"
  | "invocation-governance"
  | "dependency-graph"
  | "invocation-reachability"
  | "security-policy";

export interface ExecutableSurfaceChange {
  path: string;
  reasons: ExecutableSurfaceChangeReason[];
  fromFingerprint: string;
  toFingerprint: string;
}

export interface ExecutableSurfaceInvocationDelta {
  sourcePath: string;
  launcher: string;
  target: string;
  occurrenceOrdinal: number;
  resolution: ExecutableSurfaceInvocation["resolution"];
  line: number;
}

export interface ExecutableSurfaceInvocationResolutionChange {
  sourcePath: string;
  launcher: string;
  target: string;
  occurrenceOrdinal: number;
  fromResolution: ExecutableSurfaceInvocation["resolution"];
  toResolution: ExecutableSurfaceInvocation["resolution"];
  fromLine: number;
  toLine: number;
}

export interface ExecutableSurfaceDependencyDelta {
  sourcePath: string;
  analyzer: ExecutableSurfaceDependency["analyzer"];
  relation: ExecutableSurfaceDependency["relation"];
  target: string;
  occurrenceOrdinal: number;
  resolution: ExecutableSurfaceDependencyResolution;
  line: number;
}

export interface ExecutableSurfaceDependencyResolutionChange {
  sourcePath: string;
  analyzer: ExecutableSurfaceDependency["analyzer"];
  relation: ExecutableSurfaceDependency["relation"];
  target: string;
  occurrenceOrdinal: number;
  fromResolution: ExecutableSurfaceDependencyResolution;
  toResolution: ExecutableSurfaceDependencyResolution;
  fromLine: number;
  toLine: number;
}

export interface ExecutableSurfaceInvocationDepthChange {
  path: string;
  fromReachability: StaticInvocationReachability;
  toReachability: StaticInvocationReachability;
  fromDepth?: number;
  toDepth?: number;
}

export interface ExecutableInvocationGovernanceDelta {
  sourcePath: string;
  launcher: string;
  target: string;
  occurrenceOrdinal: number;
  hasEffectivePolicyEvidence: boolean;
  distinctEffectivePolicyFingerprints: string[];
  owningSkillResolution: ExecutableInvocationOwningSkillResolution;
  resolution: ExecutableSurfaceInvocation["resolution"];
  line: number;
}

export interface ExecutableInvocationGovernanceChange {
  sourcePath: string;
  launcher: string;
  target: string;
  occurrenceOrdinal: number;
  fromHasEffectivePolicyEvidence: boolean;
  toHasEffectivePolicyEvidence: boolean;
  fromDistinctEffectivePolicyFingerprints: string[];
  toDistinctEffectivePolicyFingerprints: string[];
  fromOwningSkillResolution: ExecutableInvocationOwningSkillResolution;
  toOwningSkillResolution: ExecutableInvocationOwningSkillResolution;
  fromGovernanceFingerprint: string;
  toGovernanceFingerprint: string;
  fromLine: number;
  toLine: number;
}

export interface ExecutableSurfaceDiff {
  summary: {
    totalSurfacesDelta: number;
    skillLocalSurfacesDelta: number;
    repositoryToolSurfacesDelta: number;
    repositoryScriptSurfacesDelta: number;
    noncanonicalSurfacesDelta: number;
    reachableSkillLocalSurfacesDelta: number;
    unreachableSkillLocalSurfacesDelta: number;
    referencedSurfacesDelta: number;
    invokedSurfacesDelta: number;
    surfacesWithEffectivePolicyDelta: number;
    surfacesWithoutEffectivePolicyDelta: number;
    totalInvocationsDelta: number;
    resolvedInvocationsDelta: number;
    missingInvocationsDelta: number;
    unsafeInvocationsDelta: number;
    unscopedInvocationsDelta: number;
    noncanonicalInvocationsDelta: number;
    unavailableInvocationsDelta: number;
    invocationsWithEffectivePolicyEvidenceDelta: number;
    invocationsWithoutEffectivePolicyEvidenceDelta: number;
    resolvedInvocationsWithEffectivePolicyEvidenceDelta: number;
    resolvedInvocationsWithoutEffectivePolicyEvidenceDelta: number;
    invocationsWithMultipleEffectivePolicyFingerprintsDelta: number;
    sourceArtifactPolicyEvidenceRelationsDelta: number;
    owningSkillPolicyEvidenceRelationsDelta: number;
    effectivePolicyCoverageDelta: number;
    totalDependenciesDelta: number;
    resolvedDependenciesDelta: number;
    missingDependenciesDelta: number;
    unsafeDependenciesDelta: number;
    ambiguousDependenciesDelta: number;
    noncanonicalDependenciesDelta: number;
    notInventoryDependenciesDelta: number;
    unavailableDependenciesDelta: number;
    directlyInvokedSurfacesDelta: number;
    transitivelyReachableSurfacesDelta: number;
    unreachedFromInvocationSurfacesDelta: number;
  };
  fromSummary: ExecutableSurfaceInventorySummary;
  toSummary: ExecutableSurfaceInventorySummary;
  addedSurfacePaths: string[];
  removedSurfacePaths: string[];
  changedSurfaces: ExecutableSurfaceChange[];
  invocationResolutionChanges: ExecutableSurfaceInvocationResolutionChange[];
  invocationGovernanceChanges: ExecutableInvocationGovernanceChange[];
  newInvocationsWithoutEffectivePolicyEvidence: ExecutableInvocationGovernanceDelta[];
  newInvocationsWithMultipleEffectivePolicyFingerprints: ExecutableInvocationGovernanceDelta[];
  invocationsGainedEffectivePolicyEvidence: ExecutableInvocationGovernanceChange[];
  invocationsLostEffectivePolicyEvidence: ExecutableInvocationGovernanceChange[];
  invocationGovernanceChangesWithMultipleEffectivePolicyFingerprints: ExecutableInvocationGovernanceChange[];
  newProblematicInvocations: ExecutableSurfaceInvocationDelta[];
  addedDependencies: ExecutableSurfaceDependencyDelta[];
  removedDependencies: ExecutableSurfaceDependencyDelta[];
  dependencyResolutionChanges: ExecutableSurfaceDependencyResolutionChange[];
  newProblematicDependencies: ExecutableSurfaceDependencyDelta[];
  newlyTransitivelyReachableSurfacePaths: string[];
  surfacesLostStaticInvocationReachability: string[];
  invocationDependencyDepthChanges: ExecutableSurfaceInvocationDepthChange[];
  newlyReachableSkillLocalPaths: string[];
  newlyUnreachableSkillLocalPaths: string[];
}

/** Compare semantic surface identity and line-insensitive invocation identity. */
export function buildExecutableSurfaceDiff(
  from: ExecutableSurfaceInventory,
  to: ExecutableSurfaceInventory,
): ExecutableSurfaceDiff {
  const fromSurfaces = new Map(
    from.surfaces.map((surface) => [surface.path, surface]),
  );
  const toSurfaces = new Map(
    to.surfaces.map((surface) => [surface.path, surface]),
  );
  const fromDependencyGraphSignatures = dependencyGraphSignatures(from);
  const toDependencyGraphSignatures = dependencyGraphSignatures(to);

  const addedSurfacePaths: string[] = [];
  const removedSurfacePaths: string[] = [];
  const changedSurfaces: ExecutableSurfaceChange[] = [];
  const newlyTransitivelyReachableSurfacePaths: string[] = [];
  const surfacesLostStaticInvocationReachability: string[] = [];
  const invocationDependencyDepthChanges: ExecutableSurfaceInvocationDepthChange[] =
    [];
  const newlyReachableSkillLocalPaths: string[] = [];
  const newlyUnreachableSkillLocalPaths: string[] = [];

  const paths = new Set([...fromSurfaces.keys(), ...toSurfaces.keys()]);
  for (const path of [...paths].sort(compareUtf16CodeUnits)) {
    const before = fromSurfaces.get(path);
    const after = toSurfaces.get(path);
    const previous = before?.dependencyEvidence.staticInvocationReachability;
    const current = after?.dependencyEvidence.staticInvocationReachability;
    if (
      previous !== undefined &&
      previous !== "unreached" &&
      (current === undefined || current === "unreached")
    ) {
      surfacesLostStaticInvocationReachability.push(path);
    }
    if (!after) {
      removedSurfacePaths.push(path);
      continue;
    }
    if (current === "transitive" && previous !== current)
      newlyTransitivelyReachableSurfacePaths.push(path);
    if (after.scope === "skill-local") {
      const reachable = after.reachableFromOwningSkill === true;
      if (!before || reachable !== (before.reachableFromOwningSkill === true)) {
        const changed = reachable
          ? newlyReachableSkillLocalPaths
          : newlyUnreachableSkillLocalPaths;
        changed.push(path);
      }
    }
    if (!before) {
      addedSurfacePaths.push(path);
      continue;
    }
    const depth = depthChange(
      path,
      before.dependencyEvidence,
      after.dependencyEvidence,
    );
    if (depth) invocationDependencyDepthChanges.push(depth);
    if (before.fingerprint !== after.fingerprint) {
      changedSurfaces.push({
        path,
        reasons: surfaceChangeReasons(
          before,
          after,
          fromDependencyGraphSignatures.get(path) ?? "",
          toDependencyGraphSignatures.get(path) ?? "",
        ),
        fromFingerprint: before.fingerprint,
        toFingerprint: after.fingerprint,
      });
    }
  }
  return {
    summary: summaryDelta(from.summary, to.summary),
    fromSummary: from.summary,
    toSummary: to.summary,
    addedSurfacePaths,
    removedSurfacePaths,
    changedSurfaces,
    ...invocationChanges(from.invocations, to.invocations),
    ...dependencyChanges(from.dependencies, to.dependencies),
    newlyTransitivelyReachableSurfacePaths,
    surfacesLostStaticInvocationReachability,
    invocationDependencyDepthChanges,
    newlyReachableSkillLocalPaths,
    newlyUnreachableSkillLocalPaths,
  };
}

function invocationChanges(
  from: ExecutableSurfaceInvocation[],
  to: ExecutableSurfaceInvocation[],
) {
  const previous = semanticInvocationMap(from);
  const current = semanticInvocationMap(to);
  const resolutions: ExecutableSurfaceInvocationResolutionChange[] = [];
  const invocationGovernanceChanges: ExecutableInvocationGovernanceChange[] =
    [];
  const withoutEvidence: ExecutableInvocationGovernanceDelta[] = [];
  const multipleFingerprints: ExecutableInvocationGovernanceDelta[] = [];
  const problematic: ExecutableSurfaceInvocationDelta[] = [];
  for (const [key, row] of current) {
    const before = previous.get(key);
    if (row.resolution !== "resolved" && row.resolution !== before?.resolution)
      problematic.push(row);
    if (!before) {
      if (!row.governance.hasEffectivePolicyEvidence)
        withoutEvidence.push(governanceDelta(row));
      if (row.governance.distinctEffectivePolicyFingerprints.length > 1)
        multipleFingerprints.push(governanceDelta(row));
      continue;
    }
    if (before.governance.fingerprint !== row.governance.fingerprint)
      invocationGovernanceChanges.push(governanceChange(before, row));
    if (before.resolution !== row.resolution) {
      const { sourcePath, launcher, target, occurrenceOrdinal } = row;
      resolutions.push({
        sourcePath,
        launcher,
        target,
        occurrenceOrdinal,
        fromResolution: before.resolution,
        toResolution: row.resolution,
        fromLine: before.line,
        toLine: row.line,
      });
    }
  }
  invocationGovernanceChanges.sort(compareInvocationIdentity);
  const invocationsGainedEffectivePolicyEvidence =
    invocationGovernanceChanges.filter(
      (change) =>
        !change.fromHasEffectivePolicyEvidence &&
        change.toHasEffectivePolicyEvidence,
    );
  const invocationsLostEffectivePolicyEvidence =
    invocationGovernanceChanges.filter(
      (change) =>
        change.fromHasEffectivePolicyEvidence &&
        !change.toHasEffectivePolicyEvidence,
    );
  const invocationGovernanceChangesWithMultipleEffectivePolicyFingerprints =
    invocationGovernanceChanges.filter(
      (change) =>
        change.fromDistinctEffectivePolicyFingerprints.length > 1 ||
        change.toDistinctEffectivePolicyFingerprints.length > 1,
    );
  return {
    invocationResolutionChanges: resolutions.sort(compareInvocationIdentity),
    invocationGovernanceChanges,
    newInvocationsWithoutEffectivePolicyEvidence: withoutEvidence.sort(
      compareInvocationIdentity,
    ),
    newInvocationsWithMultipleEffectivePolicyFingerprints:
      multipleFingerprints.sort(compareInvocationIdentity),
    invocationsGainedEffectivePolicyEvidence,
    invocationsLostEffectivePolicyEvidence,
    invocationGovernanceChangesWithMultipleEffectivePolicyFingerprints,
    newProblematicInvocations: problematic.sort(compareInvocationIdentity),
  };
}

function dependencyChanges(
  from: ExecutableSurfaceDependency[],
  to: ExecutableSurfaceDependency[],
) {
  const previous = semanticDependencyMap(from);
  const current = semanticDependencyMap(to);
  const addedDependencies: ExecutableSurfaceDependencyDelta[] = [];
  const removedDependencies: ExecutableSurfaceDependencyDelta[] = [];
  const resolutions: ExecutableSurfaceDependencyResolutionChange[] = [];
  const problematicDependencies: ExecutableSurfaceDependencyDelta[] = [];
  for (const [key, row] of previous) {
    if (!current.has(key)) removedDependencies.push(row);
  }
  for (const [key, row] of current) {
    const before = previous.get(key);
    if (!before) addedDependencies.push(row);
    if (before?.resolution === row.resolution) continue;
    if (row.resolution !== "resolved") problematicDependencies.push({ ...row });
    if (before) {
      const { sourcePath, analyzer, relation, target, occurrenceOrdinal } = row;
      resolutions.push({
        sourcePath,
        analyzer,
        relation,
        target,
        occurrenceOrdinal,
        fromResolution: before.resolution,
        toResolution: row.resolution,
        fromLine: before.line,
        toLine: row.line,
      });
    }
  }
  return {
    addedDependencies: addedDependencies.sort(compareDependencyIdentity),
    removedDependencies: removedDependencies.sort(compareDependencyIdentity),
    dependencyResolutionChanges: resolutions.sort(compareDependencyIdentity),
    newProblematicDependencies: problematicDependencies.sort(
      compareDependencyIdentity,
    ),
  };
}

function summaryDelta(
  from: ExecutableSurfaceInventorySummary,
  to: ExecutableSurfaceInventorySummary,
): ExecutableSurfaceDiff["summary"] {
  return {
    totalSurfacesDelta: to.totalSurfaces - from.totalSurfaces,
    skillLocalSurfacesDelta: to.skillLocalSurfaces - from.skillLocalSurfaces,
    repositoryToolSurfacesDelta:
      to.repositoryToolSurfaces - from.repositoryToolSurfaces,
    repositoryScriptSurfacesDelta:
      to.repositoryScriptSurfaces - from.repositoryScriptSurfaces,
    noncanonicalSurfacesDelta:
      to.noncanonicalSurfaces - from.noncanonicalSurfaces,
    reachableSkillLocalSurfacesDelta:
      to.reachableSkillLocalSurfaces - from.reachableSkillLocalSurfaces,
    unreachableSkillLocalSurfacesDelta:
      to.unreachableSkillLocalSurfaces - from.unreachableSkillLocalSurfaces,
    referencedSurfacesDelta: to.referencedSurfaces - from.referencedSurfaces,
    invokedSurfacesDelta: to.invokedSurfaces - from.invokedSurfaces,
    surfacesWithEffectivePolicyDelta:
      to.surfacesWithEffectivePolicy - from.surfacesWithEffectivePolicy,
    surfacesWithoutEffectivePolicyDelta:
      to.surfacesWithoutEffectivePolicy - from.surfacesWithoutEffectivePolicy,
    totalInvocationsDelta: to.totalInvocations - from.totalInvocations,
    resolvedInvocationsDelta: to.resolvedInvocations - from.resolvedInvocations,
    missingInvocationsDelta: to.missingInvocations - from.missingInvocations,
    unsafeInvocationsDelta: to.unsafeInvocations - from.unsafeInvocations,
    unscopedInvocationsDelta: to.unscopedInvocations - from.unscopedInvocations,
    noncanonicalInvocationsDelta:
      to.noncanonicalInvocations - from.noncanonicalInvocations,
    unavailableInvocationsDelta:
      to.unavailableInvocations - from.unavailableInvocations,
    invocationsWithEffectivePolicyEvidenceDelta:
      to.invocationsWithEffectivePolicyEvidence -
      from.invocationsWithEffectivePolicyEvidence,
    invocationsWithoutEffectivePolicyEvidenceDelta:
      to.invocationsWithoutEffectivePolicyEvidence -
      from.invocationsWithoutEffectivePolicyEvidence,
    resolvedInvocationsWithEffectivePolicyEvidenceDelta:
      to.resolvedInvocationsWithEffectivePolicyEvidence -
      from.resolvedInvocationsWithEffectivePolicyEvidence,
    resolvedInvocationsWithoutEffectivePolicyEvidenceDelta:
      to.resolvedInvocationsWithoutEffectivePolicyEvidence -
      from.resolvedInvocationsWithoutEffectivePolicyEvidence,
    invocationsWithMultipleEffectivePolicyFingerprintsDelta:
      to.invocationsWithMultipleEffectivePolicyFingerprints -
      from.invocationsWithMultipleEffectivePolicyFingerprints,
    sourceArtifactPolicyEvidenceRelationsDelta:
      to.invocationPolicyEvidenceRelations.sourceArtifact -
      from.invocationPolicyEvidenceRelations.sourceArtifact,
    owningSkillPolicyEvidenceRelationsDelta:
      to.invocationPolicyEvidenceRelations.owningSkill -
      from.invocationPolicyEvidenceRelations.owningSkill,
    effectivePolicyCoverageDelta: coveragePercent(to) - coveragePercent(from),
    totalDependenciesDelta: to.totalDependencies - from.totalDependencies,
    resolvedDependenciesDelta:
      to.resolvedDependencies - from.resolvedDependencies,
    missingDependenciesDelta: to.missingDependencies - from.missingDependencies,
    unsafeDependenciesDelta: to.unsafeDependencies - from.unsafeDependencies,
    ambiguousDependenciesDelta:
      to.ambiguousDependencies - from.ambiguousDependencies,
    noncanonicalDependenciesDelta:
      to.noncanonicalDependencies - from.noncanonicalDependencies,
    notInventoryDependenciesDelta:
      to.notInventoryDependencies - from.notInventoryDependencies,
    unavailableDependenciesDelta:
      to.unavailableDependencies - from.unavailableDependencies,
    directlyInvokedSurfacesDelta:
      to.directlyInvokedSurfaces - from.directlyInvokedSurfaces,
    transitivelyReachableSurfacesDelta:
      to.transitivelyReachableSurfaces - from.transitivelyReachableSurfaces,
    unreachedFromInvocationSurfacesDelta:
      to.unreachedFromInvocationSurfaces - from.unreachedFromInvocationSurfaces,
  };
}

function surfaceChangeReasons(
  from: ExecutableSurfaceEntry,
  to: ExecutableSurfaceEntry,
  fromDependencyGraphSignature: string,
  toDependencyGraphSignature: string,
): ExecutableSurfaceChangeReason[] {
  const reasons: ExecutableSurfaceChangeReason[] = [];
  if (
    from.contentHash !== to.contentHash ||
    from.contentClassification !== to.contentClassification ||
    from.artifactKind !== to.artifactKind
  ) {
    reasons.push("content");
  }
  if (from.scope !== to.scope) reasons.push("scope");
  if (
    !sameStrings(from.interpreterHints, to.interpreterHints) ||
    from.shebang !== to.shebang
  ) {
    reasons.push("interpreter");
  }
  if (
    from.reachableFromOwningSkill !== to.reachableFromOwningSkill ||
    from.reachabilityDepth !== to.reachabilityDepth ||
    JSON.stringify(from.owningSkill) !== JSON.stringify(to.owningSkill) ||
    JSON.stringify(from.owningAsset) !== JSON.stringify(to.owningAsset) ||
    from.parentResolution !== to.parentResolution ||
    from.parentAssetCandidatePath !== to.parentAssetCandidatePath ||
    JSON.stringify(from.parentAssetCandidates) !==
      JSON.stringify(to.parentAssetCandidates) ||
    from.reachableFromOwningAsset !== to.reachableFromOwningAsset ||
    from.owningAssetReferenceDepth !== to.owningAssetReferenceDepth
  ) {
    reasons.push("reachability");
  }
  if (
    from.staticallyReferenced !== to.staticallyReferenced ||
    from.referenceCount !== to.referenceCount ||
    !sameStrings(from.origins, to.origins)
  ) {
    reasons.push("references");
  }
  if (
    from.staticallyInvoked !== to.staticallyInvoked ||
    from.invocationCount !== to.invocationCount
  ) {
    reasons.push("invocations");
  }
  if (
    from.invocationGovernance.invocationsWithEffectivePolicyEvidence !==
      to.invocationGovernance.invocationsWithEffectivePolicyEvidence ||
    from.invocationGovernance.invocationsWithoutEffectivePolicyEvidence !==
      to.invocationGovernance.invocationsWithoutEffectivePolicyEvidence ||
    !sameStrings(
      from.invocationGovernance.distinctEffectivePolicyFingerprints,
      to.invocationGovernance.distinctEffectivePolicyFingerprints,
    )
  ) {
    reasons.push("invocation-governance");
  }
  if (
    fromDependencyGraphSignature !== toDependencyGraphSignature ||
    from.dependencyEvidence.incomingResolvedDependencyCount !==
      to.dependencyEvidence.incomingResolvedDependencyCount ||
    from.dependencyEvidence.outgoingResolvedDependencyCount !==
      to.dependencyEvidence.outgoingResolvedDependencyCount
  ) {
    reasons.push("dependency-graph");
  }
  if (
    from.dependencyEvidence.staticInvocationReachability !==
      to.dependencyEvidence.staticInvocationReachability ||
    from.dependencyEvidence.minimumInvocationDependencyDepth !==
      to.dependencyEvidence.minimumInvocationDependencyDepth
  ) {
    reasons.push("invocation-reachability");
  }
  if (
    from.securityPolicy.hasEffectivePolicy !==
      to.securityPolicy.hasEffectivePolicy ||
    from.securityPolicy.fingerprint !== to.securityPolicy.fingerprint ||
    !sameStrings(
      from.securityPolicy.policySources,
      to.securityPolicy.policySources,
    )
  ) {
    reasons.push("security-policy");
  }
  return reasons;
}

function dependencyGraphSignatures(
  inventory: ExecutableSurfaceInventory,
): ReadonlyMap<string, string> {
  const evidence = new Map<string, { incoming: string[]; outgoing: string[] }>(
    inventory.surfaces.map((surface) => [
      surface.path,
      { incoming: [], outgoing: [] },
    ]),
  );
  for (const dependency of canonicalExecutableDependencyGraphEdges(
    inventory.dependencies,
  )) {
    evidence
      .get(dependency.sourcePath)
      ?.outgoing.push(dependency.normalizedTarget);
    evidence
      .get(dependency.normalizedTarget)
      ?.incoming.push(dependency.sourcePath);
  }
  return new Map(
    [...evidence].map(([surfacePath, graph]) => [
      surfacePath,
      JSON.stringify({
        incoming: graph.incoming.sort(compareUtf16CodeUnits),
        outgoing: graph.outgoing.sort(compareUtf16CodeUnits),
      }),
    ]),
  );
}

interface SemanticInvocation extends ExecutableSurfaceInvocationDelta {
  governance: ExecutableInvocationGovernance;
}

function semanticInvocationMap(
  invocations: readonly ExecutableSurfaceInvocation[],
): Map<string, SemanticInvocation> {
  const ordinals = new Map<string, number>();
  return new Map(
    [...invocations]
      .sort(
        (left, right) =>
          compareUtf16CodeUnits(left.sourcePath, right.sourcePath) ||
          left.line - right.line ||
          compareUtf16CodeUnits(left.launcher, right.launcher) ||
          compareUtf16CodeUnits(
            invocationTarget(left),
            invocationTarget(right),
          ),
      )
      .map((invocation) => {
        const target = invocationTarget(invocation);
        const base = [invocation.sourcePath, invocation.launcher, target].join(
          "\0",
        );
        const occurrenceOrdinal = (ordinals.get(base) ?? 0) + 1;
        ordinals.set(base, occurrenceOrdinal);
        const row = {
          sourcePath: invocation.sourcePath,
          launcher: invocation.launcher,
          target,
          occurrenceOrdinal,
          resolution: invocation.resolution,
          governance: invocation.governance,
          line: invocation.line,
        };
        return [`${base}\0${occurrenceOrdinal}`, row] as const;
      }),
  );
}

function semanticDependencyMap(
  dependencies: readonly ExecutableSurfaceDependency[],
): Map<string, ExecutableSurfaceDependencyDelta> {
  const ordinals = new Map<string, number>();
  return new Map(
    [...dependencies]
      .sort(
        (left, right) =>
          compareUtf16CodeUnits(left.sourcePath, right.sourcePath) ||
          left.line - right.line ||
          compareUtf16CodeUnits(left.analyzer, right.analyzer) ||
          compareUtf16CodeUnits(left.relation, right.relation) ||
          compareUtf16CodeUnits(
            dependencyTarget(left),
            dependencyTarget(right),
          ) ||
          compareUtf16CodeUnits(left.rawSpecifier, right.rawSpecifier),
      )
      .map((dependency) => {
        const target = dependencyTarget(dependency);
        const base = [
          dependency.sourcePath,
          dependency.analyzer,
          dependency.relation,
          target,
          dependency.rawSpecifier,
        ].join("\0");
        const occurrenceOrdinal = (ordinals.get(base) ?? 0) + 1;
        ordinals.set(base, occurrenceOrdinal);
        const row = {
          sourcePath: dependency.sourcePath,
          analyzer: dependency.analyzer,
          relation: dependency.relation,
          target,
          occurrenceOrdinal,
          resolution: dependency.resolution,
          line: dependency.line,
        };
        return [`${base}\0${occurrenceOrdinal}`, row] as const;
      }),
  );
}

function governanceChange(
  from: SemanticInvocation,
  to: SemanticInvocation,
): ExecutableInvocationGovernanceChange {
  return {
    sourcePath: to.sourcePath,
    launcher: to.launcher,
    target: to.target,
    occurrenceOrdinal: to.occurrenceOrdinal,
    fromHasEffectivePolicyEvidence: from.governance.hasEffectivePolicyEvidence,
    toHasEffectivePolicyEvidence: to.governance.hasEffectivePolicyEvidence,
    fromDistinctEffectivePolicyFingerprints: [
      ...from.governance.distinctEffectivePolicyFingerprints,
    ],
    toDistinctEffectivePolicyFingerprints: [
      ...to.governance.distinctEffectivePolicyFingerprints,
    ],
    fromOwningSkillResolution: from.governance.owningSkillResolution,
    toOwningSkillResolution: to.governance.owningSkillResolution,
    fromGovernanceFingerprint: from.governance.fingerprint,
    toGovernanceFingerprint: to.governance.fingerprint,
    fromLine: from.line,
    toLine: to.line,
  };
}

function governanceDelta(
  invocation: SemanticInvocation,
): ExecutableInvocationGovernanceDelta {
  return {
    sourcePath: invocation.sourcePath,
    launcher: invocation.launcher,
    target: invocation.target,
    occurrenceOrdinal: invocation.occurrenceOrdinal,
    hasEffectivePolicyEvidence:
      invocation.governance.hasEffectivePolicyEvidence,
    distinctEffectivePolicyFingerprints: [
      ...invocation.governance.distinctEffectivePolicyFingerprints,
    ],
    owningSkillResolution: invocation.governance.owningSkillResolution,
    resolution: invocation.resolution,
    line: invocation.line,
  };
}

function depthChange(
  path: string,
  before: ExecutableSurfaceEntry["dependencyEvidence"],
  after: ExecutableSurfaceEntry["dependencyEvidence"],
): ExecutableSurfaceInvocationDepthChange | undefined {
  const {
    minimumInvocationDependencyDepth: fromDepth,
    staticInvocationReachability: fromReachability,
  } = before;
  const {
    minimumInvocationDependencyDepth: toDepth,
    staticInvocationReachability: toReachability,
  } = after;
  if (fromDepth === undefined && toDepth === undefined) return;
  if (fromDepth === toDepth && fromReachability === toReachability) return;
  return {
    path,
    fromReachability,
    toReachability,
    ...(fromDepth !== undefined ? { fromDepth } : {}),
    ...(toDepth !== undefined ? { toDepth } : {}),
  };
}

function invocationTarget(invocation: ExecutableSurfaceInvocation): string {
  return invocation.normalizedTarget ?? invocation.rawTarget;
}

function dependencyTarget(
  dependency: Pick<
    ExecutableSurfaceDependency,
    "normalizedTarget" | "normalizedTargetCandidates" | "rawSpecifier"
  >,
): string {
  const candidates = dependency.normalizedTargetCandidates.join("|");
  return dependency.normalizedTarget ?? (candidates || dependency.rawSpecifier);
}

function coveragePercent(summary: ExecutableSurfaceInventorySummary): number {
  if (summary.totalSurfaces === 0) return 100;
  return Math.round(
    (summary.surfacesWithEffectivePolicy / summary.totalSurfaces) * 100,
  );
}

function sameStrings(
  left: readonly string[],
  right: readonly string[],
): boolean {
  return (
    [...left].sort(compareUtf16CodeUnits).join("\0") ===
    [...right].sort(compareUtf16CodeUnits).join("\0")
  );
}

type InvocationSortKey = Pick<
  ExecutableSurfaceInvocationDelta,
  "sourcePath" | "launcher" | "target" | "occurrenceOrdinal"
>;

type DependencySortKey = Pick<
  ExecutableSurfaceDependencyDelta,
  "sourcePath" | "analyzer" | "relation" | "target" | "occurrenceOrdinal"
>;

function compareInvocationIdentity(
  left: InvocationSortKey,
  right: InvocationSortKey,
): number {
  return (
    compareUtf16CodeUnits(left.sourcePath, right.sourcePath) ||
    compareUtf16CodeUnits(left.launcher, right.launcher) ||
    compareUtf16CodeUnits(left.target, right.target) ||
    left.occurrenceOrdinal - right.occurrenceOrdinal
  );
}

function compareDependencyIdentity(
  left: DependencySortKey,
  right: DependencySortKey,
): number {
  return (
    compareUtf16CodeUnits(left.sourcePath, right.sourcePath) ||
    compareUtf16CodeUnits(left.analyzer, right.analyzer) ||
    compareUtf16CodeUnits(left.relation, right.relation) ||
    compareUtf16CodeUnits(left.target, right.target) ||
    left.occurrenceOrdinal - right.occurrenceOrdinal
  );
}
