import { prepareDependencyTargetResolver } from "./dependency-resolution.js";
import { compareUtf16CodeUnits } from "./canonical-json.js";
import path from "node:path";
import { createScanner } from "jsonc-parser";
import { isGovernedRepositoryScriptPath } from "./executable-path-contract.js";

import {
  classifyRepositorySkillPath,
  logicalSkillDirectory,
  isDataAssetPath,
  isOpaqueArtifactPath,
  isRepositoryAssetPath,
} from "./discovery.js";
import { markdownBodyStartLineForArtifact } from "./frontmatter-envelope.js";
import {
  ensureMarkdownSyntaxForDocument,
  type MarkdownLinkTargetRecord,
  maskMarkdownStructuralEvidence,
} from "./markdown-syntax.js";
import { collectHelperCommandEvidence } from "./helper-command-evidence.js";
import type { SkillParentIndex } from "./catalog.js";
import type { CatalogEntry, Dependency } from "./model.js";
import type { ParsedDocument } from "./types/metadata.js";

export type StaticSkillPackageContentKind =
  "canonical-support" | "explicit-noncanonical";

export interface StaticSupportReference {
  sourcePath: string;
  targetPath: string;
  relativePath: string;
  line: number;
  raw: string;
}

export interface PlainTextSupportSecurityReachability {
  owningSkillPath: string;
  depth: number;
}

export interface StaticSupportReachabilityEvidence {
  targetPath: string;
  packageContentKind: StaticSkillPackageContentKind;
  owningSkillPath: string;
  sourcePath: string;
  sourceLine: number;
  sourceRaw: string;
  depth: number;
}

export interface StaticSupportBoundaryReachabilityEvidence {
  boundaryPath: string;
  owningSkillPath: string;
  sourcePath: string;
  sourceLine: number;
  sourceRaw: string;
  depth: number;
}

export interface StaticSupportInspectionExpectations {
  paths: StaticSupportReachabilityEvidence[];
  incompleteBoundaries: StaticSupportBoundaryReachabilityEvidence[];
}

interface IncompleteStaticSupportBasenameReference {
  sourcePath: string;
  basename: string;
  line: number;
  raw: string;
}

interface BasenameReferenceToken {
  basename: string;
  raw: string;
}

interface StaticSupportReferenceAnalysis {
  references: StaticSupportReference[];
  incompleteBasenameReferences: IncompleteStaticSupportBasenameReference[];
}

/** Parse exact, repository-local support references once for rules and graphs. */
export function staticSupportReferences(
  document: ParsedDocument,
  skillDirectory: string,
  localCandidatePaths: readonly string[],
  incompleteCandidateDirectories: readonly string[] = [],
): StaticSupportReference[] {
  return analyzeStaticSupportReferences(
    document,
    skillDirectory,
    localCandidatePaths,
    incompleteCandidateDirectories,
  ).references;
}

function analyzeStaticSupportReferences(
  document: ParsedDocument,
  skillDirectory: string,
  localCandidatePaths: readonly string[],
  incompleteCandidateDirectories: readonly string[],
): StaticSupportReferenceAnalysis {
  const candidatesByBasename = new Map<string, string[]>();
  for (const candidate of new Set(localCandidatePaths)) {
    const basename = path.posix.basename(candidate);
    const values = candidatesByBasename.get(basename) ?? [];
    values.push(candidate);
    candidatesByBasename.set(basename, values);
  }

  const references: StaticSupportReference[] = [];
  const incompleteBasenameReferences: IncompleteStaticSupportBasenameReference[] =
    [];
  const seenReferences = new Set<string>();
  const seenIncomplete = new Set<string>();
  const candidateSetIncomplete = incompleteCandidateDirectories.length > 0;
  const markdownSyntax = ensureMarkdownSyntaxForDocument(document);
  const markdownStructuralRanges = [
    ...(markdownSyntax?.linkSyntax ?? []),
    ...(markdownSyntax?.definitions ?? []),
  ];
  const bodyStartIndex =
    markdownBodyStartLineForArtifact(document.artifact, document.lines) - 1;
  for (const field of localSupportLines(document)) {
    const { raw: line, line: lineNumber } = field;
    if ("value" in field && line.startsWith('"')) {
      // A quoted CSV cell or JSON string is one literal, including embedded prose.
      const value = field.value;
      if (!isStaticSupportBasename(value)) {
        if (isLocalFieldPath(value)) {
          const normalized = normalizeStaticSupportReference(
            value,
            skillDirectory,
          );
          if (normalized) addReference(normalized, line, lineNumber);
        }
        continue;
      }
    }
    const index = lineNumber - 1;
    const explicitValues: Array<{
      raw: string;
      value: string;
      structural: boolean;
    }> =
      markdownSyntax?.linkTargets
        .filter((target) => target.startLine === index + 1)
        .map((target) => ({
          raw: target.source,
          value: target.target,
          structural: true,
        })) ?? [];

    let unquotedLine = maskMarkdownStructuralEvidence(
      line,
      index + 1,
      markdownStructuralRanges,
    );
    const quotedMatches: string[] = [];
    for (const match of unquotedLine.matchAll(
      /([`'"])(\.\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_. -]+)*|[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_. -]+)+)\1/g,
    )) {
      if (match[2] && hasExplicitProsePathSignal(match[2])) {
        explicitValues.push({
          raw: match[0],
          value: match[2],
          structural: false,
        });
      }
      quotedMatches.push(match[0]);
    }
    unquotedLine = maskRawMatches(unquotedLine, quotedMatches);
    for (const match of unquotedLine.matchAll(
      /(?:^|[\s([])(\.\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*[^\s)`'"\],;:]*|[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+[^\s)`'"\],;:]*)/g,
    )) {
      if (match[1] && hasExplicitProsePathSignal(match[1])) {
        explicitValues.push({
          raw: match[0].trim(),
          value: match[1],
          structural: false,
        });
      }
    }

    const explicitBasenames = new Set<string>();
    for (const value of explicitValues) {
      const normalized = value.structural
        ? normalizeMarkdownStaticSupportReference(
            value.value,
            document.artifact.path,
            skillDirectory,
            candidatesByBasename,
            candidateSetIncomplete,
          )
        : normalizeStaticSupportReference(value.value, skillDirectory);
      if (!normalized) continue;
      explicitBasenames.add(path.posix.basename(normalized.targetPath));
      addReference(normalized, value.raw, index + 1);
    }

    if (index < bodyStartIndex) continue;
    const basenameTokens = [
      ...markdownBasenameReferenceTokens(
        markdownSyntax?.linkTargets ?? [],
        index + 1,
      ),
      ...("value" in field && field.raw.startsWith('"')
        ? [{ basename: field.value, raw: field.raw }]
        : basenameReferenceTokens(unquotedLine)),
    ];
    for (const token of basenameTokens) {
      if (explicitBasenames.has(token.basename)) continue;
      const paths = candidatesByBasename.get(token.basename) ?? [];
      if (paths.length > 1) continue;
      if (candidateSetIncomplete) {
        addIncompleteBasename(token, index + 1);
        continue;
      }
      if (paths.length !== 1) continue;
      const normalized = normalizeStaticSupportReference(
        paths[0]!,
        skillDirectory,
      );
      if (normalized) addReference(normalized, token.raw, index + 1);
    }
  }

  for (const evidence of collectHelperCommandEvidence([document])) {
    if (
      evidence.pathResolution.kind !== "candidate" ||
      !isWithinSkillPackage(evidence.pathResolution.path, skillDirectory)
    ) {
      continue;
    }
    addReference(
      {
        targetPath: evidence.pathResolution.path,
        relativePath: path.posix.relative(
          skillDirectory,
          evidence.pathResolution.path,
        ),
      },
      evidence.snippet,
      evidence.line,
    );
  }

  function addReference(
    normalized: { targetPath: string; relativePath: string },
    raw: string,
    line: number,
  ): void {
    const key = `${line}:${normalized.targetPath}`;
    if (seenReferences.has(key)) return;
    seenReferences.add(key);
    references.push({
      sourcePath: document.artifact.path,
      targetPath: normalized.targetPath,
      relativePath: normalized.relativePath,
      line,
      raw,
    });
  }

  function addIncompleteBasename(
    token: BasenameReferenceToken,
    line: number,
  ): void {
    const key = `${line}:${token.basename}`;
    if (seenIncomplete.has(key)) return;
    seenIncomplete.add(key);
    incompleteBasenameReferences.push({
      sourcePath: document.artifact.path,
      basename: token.basename,
      line,
      raw: token.raw,
    });
  }

  return {
    references: references.sort(
      (left, right) =>
        left.line - right.line ||
        compareUtf16CodeUnits(left.targetPath, right.targetPath) ||
        compareUtf16CodeUnits(left.raw, right.raw),
    ),
    incompleteBasenameReferences: incompleteBasenameReferences.sort(
      (left, right) =>
        left.line - right.line ||
        compareUtf16CodeUnits(left.basename, right.basename),
    ),
  };
}

function markdownBasenameReferenceTokens(
  destinations: readonly MarkdownLinkTargetRecord[],
  lineNumber: number,
): BasenameReferenceToken[] {
  return destinations.flatMap((destination): BasenameReferenceToken[] => {
    if (destination.startLine !== lineNumber) return [];
    const basename = normalizePotentialBasename(destination.target);
    if (basename === undefined || !isStaticSupportBasename(basename)) return [];
    return [{ basename, raw: destination.source }];
  });
}

/**
 * Resolve minimum static-reference depth from one owning SKILL.md.
 * Rules and inventory projections share this graph without reinterpreting text.
 */
export function localSupportReachabilityDepth(
  skill: ParsedDocument,
  skillDirectory: string,
  localSupportDocs: ParsedDocument[],
  candidatePaths: string[],
  incompleteCandidateDirectories: readonly string[] = [],
): Map<string, number> {
  const reachable = localSupportReferenceReachability(
    skill,
    skillDirectory,
    localSupportDocs,
    candidatePaths,
    incompleteCandidateDirectories,
  );
  return new Map(
    localSupportDocs.flatMap((document): Array<[string, number]> => {
      const evidence = reachable.paths.get(document.artifact.path);
      return evidence ? [[document.artifact.path, evidence.depth]] : [];
    }),
  );
}

/**
 * Prove expected Skill-local targets from parsed reference sources, including
 * targets that discovery could not turn into ParsedDocument evidence.
 */
export function staticallyExpectedSupportInspection(
  documents: ParsedDocument[],
  candidatePaths: readonly string[],
  skillParents: SkillParentIndex,
  incompleteCandidateDirectories: readonly string[] = [],
): StaticSupportInspectionExpectations {
  const documentsByPath = new Map(
    documents.map((document) => [document.artifact.path, document]),
  );
  const expectedPaths = new Map<string, StaticSupportReachabilityEvidence>();
  const incompleteBoundaries = new Map<
    string,
    StaticSupportBoundaryReachabilityEvidence
  >();

  for (const [skillDirectory, parents] of [...skillParents].sort(
    ([left], [right]) => compareUtf16CodeUnits(left, right),
  )) {
    if (parents.length !== 1) continue;
    const skill = documentsByPath.get(parents[0]!.sourcePath);
    if (!skill) continue;
    const localSupportDocs = documents.filter(
      (document) =>
        document.artifact.path !== skill.artifact.path &&
        isWithinSkillPackage(document.artifact.path, skillDirectory),
    );
    const localCandidatePaths = candidatePaths.filter((candidate) =>
      isWithinSkillPackage(candidate, skillDirectory),
    );
    const localIncompleteDirectories = incompleteCandidateDirectories.filter(
      (candidate) => {
        const classified = classifyRepositorySkillPath(candidate);
        return (
          classified?.kind === "support" &&
          classified.skillDirectory === skillDirectory
        );
      },
    );
    const reachability = localSupportReferenceReachability(
      skill,
      skillDirectory,
      localSupportDocs,
      localCandidatePaths,
      localIncompleteDirectories,
    );
    for (const evidence of reachability.paths.values()) {
      const previous = expectedPaths.get(evidence.targetPath);
      if (!previous || compareReachabilityEvidence(evidence, previous) < 0) {
        expectedPaths.set(evidence.targetPath, evidence);
      }
    }
    for (const evidence of reachability.incompleteBoundaries.values()) {
      const previous = incompleteBoundaries.get(evidence.boundaryPath);
      if (!previous || compareReachabilityEvidence(evidence, previous) < 0) {
        incompleteBoundaries.set(evidence.boundaryPath, evidence);
      }
    }
  }

  return {
    paths: [...expectedPaths.values()].sort(
      (left, right) =>
        compareUtf16CodeUnits(left.targetPath, right.targetPath) ||
        compareReachabilityEvidence(left, right),
    ),
    incompleteBoundaries: [...incompleteBoundaries.values()].sort(
      (left, right) =>
        compareUtf16CodeUnits(left.boundaryPath, right.boundaryPath) ||
        compareReachabilityEvidence(left, right),
    ),
  };
}

/**
 * Select only statically reachable UTF-8 plain-text support owned by one Skill.
 * Security orchestration consumes this repository-owned evidence without
 * reparsing references or independently reconstructing reachability.
 */
export function plainTextSupportSecurityReachability(
  documents: ParsedDocument[],
  repositoryPaths: ReadonlySet<string>,
  incompleteCandidateDirectories: ReadonlySet<string> = new Set(),
): ReadonlyMap<string, PlainTextSupportSecurityReachability> {
  const skillsByDirectory = new Map<string, ParsedDocument[]>();
  for (const document of documents) {
    if (document.artifact.kind !== "skill") continue;
    const classified = classifyRepositorySkillPath(document.artifact.path);
    if (classified?.kind !== "entrypoint") continue;
    const skills = skillsByDirectory.get(classified.skillDirectory) ?? [];
    skills.push(document);
    skillsByDirectory.set(classified.skillDirectory, skills);
  }

  const eligible: Array<[string, PlainTextSupportSecurityReachability]> = [];
  for (const [skillDirectory, skills] of skillsByDirectory) {
    if (skills.length !== 1) continue;
    const skill = skills[0]!;
    const localSupportDocs = documents.filter((document) => {
      const classified = classifyRepositorySkillPath(document.artifact.path);
      return (
        classified?.kind === "support" &&
        classified.skillDirectory === skillDirectory
      );
    });
    const candidatePaths = [...repositoryPaths].filter((candidate) => {
      const classified = classifyRepositorySkillPath(candidate);
      return (
        classified?.kind === "support" &&
        classified.skillDirectory === skillDirectory
      );
    });
    const localIncompleteDirectories = [
      ...incompleteCandidateDirectories,
    ].filter((candidate) => {
      const classified = classifyRepositorySkillPath(candidate);
      return (
        classified?.kind === "support" &&
        classified.skillDirectory === skillDirectory
      );
    });
    const reachability = localSupportReachabilityDepth(
      skill,
      skillDirectory,
      localSupportDocs,
      candidatePaths,
      localIncompleteDirectories,
    );

    for (const document of localSupportDocs) {
      const classified = classifyRepositorySkillPath(document.artifact.path);
      const depth = reachability.get(document.artifact.path);
      if (
        classified?.kind !== "support" ||
        classified.supportDirectory === "scripts" ||
        document.artifact.kind === "script" ||
        document.artifact.contentClassification !== "text" ||
        path.posix.extname(document.artifact.path).toLowerCase() !== ".txt" ||
        depth === undefined
      ) {
        continue;
      }
      eligible.push([
        document.artifact.path,
        { owningSkillPath: skill.artifact.path, depth },
      ]);
    }
  }

  return new Map(
    eligible.sort(([left], [right]) => compareUtf16CodeUnits(left, right)),
  );
}

function localSupportReferenceReachability(
  skill: ParsedDocument,
  skillDirectory: string,
  localSupportDocs: ParsedDocument[],
  candidatePaths: readonly string[],
  incompleteCandidateDirectories: readonly string[],
): {
  paths: Map<string, StaticSupportReachabilityEvidence>;
  incompleteBoundaries: Map<string, StaticSupportBoundaryReachabilityEvidence>;
} {
  const sources = [skill, ...localSupportDocs].sort((left, right) =>
    compareUtf16CodeUnits(left.artifact.path, right.artifact.path),
  );
  const analyses = new Map(
    sources.map((document) => [
      document.artifact.path,
      analyzeStaticSupportReferences(
        document,
        skillDirectory,
        candidatePaths,
        incompleteCandidateDirectories,
      ),
    ]),
  );
  const paths = new Map<string, StaticSupportReachabilityEvidence>();
  const incompleteBoundaries = new Map<
    string,
    StaticSupportBoundaryReachabilityEvidence
  >();
  let changed = true;

  while (changed) {
    changed = false;
    for (const source of sources) {
      const sourceDepth =
        source.artifact.path === skill.artifact.path
          ? 0
          : paths.get(source.artifact.path)?.depth;
      if (sourceDepth === undefined) continue;
      const analysis = analyses.get(source.artifact.path);
      for (const reference of analysis?.references ?? []) {
        const evidence: StaticSupportReachabilityEvidence = {
          targetPath: reference.targetPath,
          packageContentKind: staticSkillPackageContentKind(
            reference.targetPath,
            skillDirectory,
          ),
          owningSkillPath: skill.artifact.path,
          sourcePath: reference.sourcePath,
          sourceLine: reference.line,
          sourceRaw: reference.raw,
          depth: sourceDepth + 1,
        };
        const previous = paths.get(reference.targetPath);
        if (!previous || compareReachabilityEvidence(evidence, previous) < 0) {
          paths.set(reference.targetPath, evidence);
          changed = true;
        }
      }
      for (const reference of analysis?.incompleteBasenameReferences ?? []) {
        for (const boundaryPath of incompleteCandidateDirectories) {
          const evidence: StaticSupportBoundaryReachabilityEvidence = {
            boundaryPath,
            owningSkillPath: skill.artifact.path,
            sourcePath: reference.sourcePath,
            sourceLine: reference.line,
            sourceRaw: reference.raw,
            depth: sourceDepth + 1,
          };
          const previous = incompleteBoundaries.get(boundaryPath);
          if (
            !previous ||
            compareReachabilityEvidence(evidence, previous) < 0
          ) {
            incompleteBoundaries.set(boundaryPath, evidence);
          }
        }
      }
    }
  }

  return { paths, incompleteBoundaries };
}

function compareReachabilityEvidence(
  left:
    | StaticSupportReachabilityEvidence
    | StaticSupportBoundaryReachabilityEvidence,
  right:
    | StaticSupportReachabilityEvidence
    | StaticSupportBoundaryReachabilityEvidence,
): number {
  return (
    left.depth - right.depth ||
    compareUtf16CodeUnits(left.sourcePath, right.sourcePath) ||
    left.sourceLine - right.sourceLine ||
    compareUtf16CodeUnits(left.sourceRaw, right.sourceRaw)
  );
}

function staticSkillPackageContentKind(
  targetPath: string,
  skillDirectory: string,
): StaticSkillPackageContentKind {
  const classified = classifyRepositorySkillPath(targetPath);
  return classified?.kind === "support" &&
    classified.skillDirectory === skillDirectory
    ? "canonical-support"
    : "explicit-noncanonical";
}

function isWithinSkillPackage(
  candidate: string,
  skillDirectory: string,
): boolean {
  return candidate.startsWith(`${skillDirectory}/`);
}

function maskRawMatches(line: string, matches: string[]): string {
  let masked = line;
  for (const match of matches) {
    masked = masked.replace(match, " ".repeat(match.length));
  }
  return masked;
}

/**
 * Derive Skill containment and owner provenance separately from static references.
 * Cross-distribution references never imply ownership or policy inheritance.
 */
export function buildStaticSupportDependencies(
  documents: ParsedDocument[],
  entries: CatalogEntry[],
  repositoryPaths: ReadonlySet<string>,
  incompleteCandidateDirectories: ReadonlySet<string> = new Set(),
): Dependency[] {
  const documentsByPath = new Map(
    documents.map((document) => [document.artifact.path, document]),
  );
  const entriesByPath = new Map(
    entries.map((entry) => [entry.sourcePath, entry]),
  );
  const skillEntries = entries.filter((entry) => entry.kind === "skill");
  const skillCounts = new Map<string, number>();
  for (const skill of skillEntries) {
    const directory = logicalSkillDirectory(skill.sourcePath);
    if (!directory) continue;
    skillCounts.set(directory, (skillCounts.get(directory) ?? 0) + 1);
  }
  // Derived edges have an exact target file. Preserve the existing ID form
  // only when it uniquely selects that file, before deduplicating edges.
  const resolve = prepareDependencyTargetResolver(entries, { unique: true });
  function targetRef(target: { id: string; sourcePath: string }): string {
    return resolve({ to: target.id })?.sourcePath === target.sourcePath
      ? target.id
      : target.sourcePath;
  }
  const result: Dependency[] = [];
  // Ownership provenance is separate from all reference/dependency edges.
  for (const local of entries) {
    for (const candidate of local.ownership.candidates ?? []) {
      if (local.ownership.source !== "inherited" || !candidate.declaredOwner)
        continue;
      result.push({
        from: local.id,
        to: targetRef(candidate),
        kind: "inherits_owner",
        sourcePath: local.sourcePath,
        evidence: candidate.references[0]!,
      });
    }
  }

  for (const skill of skillEntries) {
    const skillDirectory = logicalSkillDirectory(skill.sourcePath);
    if (!skillDirectory) continue;
    if (skillCounts.get(skillDirectory) !== 1) continue;
    const localEntries = entries.filter((entry) => {
      const classified = classifyRepositorySkillPath(entry.sourcePath);
      return (
        classified?.kind === "support" &&
        classified.skillDirectory === skillDirectory
      );
    });
    for (const local of localEntries) {
      result.push({
        from: skill.id,
        to: targetRef(local),
        kind: "owns_local_resource",
        sourcePath: skill.sourcePath,
      });
      if (local.ownership.source === "inherited") {
        result.push({
          from: local.id,
          to: targetRef(skill),
          kind: "inherits_owner",
          sourcePath: local.sourcePath,
        });
      }
      if (local.kind === "script" || local.kind === "asset") {
        result.push({
          from: local.id,
          to: targetRef(skill),
          kind: "inherits_policy",
          sourcePath: local.sourcePath,
        });
      }
    }

    const candidatePaths = [...repositoryPaths].filter((candidate) => {
      const classified = classifyRepositorySkillPath(candidate);
      return (
        classified?.kind === "support" &&
        classified.skillDirectory === skillDirectory
      );
    });
    const localIncompleteDirectories = [
      ...incompleteCandidateDirectories,
    ].filter((candidate) => {
      const classified = classifyRepositorySkillPath(candidate);
      return (
        classified?.kind === "support" &&
        classified.skillDirectory === skillDirectory
      );
    });
    const sources = [skill, ...localEntries]
      .map((entry) => documentsByPath.get(entry.sourcePath))
      .filter((document): document is ParsedDocument => document !== undefined);
    for (const source of sources) {
      for (const reference of staticSupportReferences(
        source,
        skillDirectory,
        candidatePaths,
        localIncompleteDirectories,
      )) {
        const target = entriesByPath.get(reference.targetPath);
        if (!target || target.sourcePath === source.artifact.path) continue;
        result.push({
          from: entriesByPath.get(source.artifact.path)?.id ?? skill.id,
          to: targetRef(target),
          kind: "statically_references",
          sourcePath: source.artifact.path,
          evidence: {
            path: source.artifact.path,
            startLine: reference.line,
            endLine: reference.line,
            snippet: reference.raw,
          },
        });
      }
    }
  }

  // Markdown and text data assets can reference support in another
  // distribution. This supplies dependency evidence only: it never transfers
  // Skill ownership or changes the security inspection boundary.
  for (const source of documents) {
    const sourceEntry = entriesByPath.get(source.artifact.path);
    if (!sourceEntry || !canReferenceRepositorySupport(source)) continue;
    for (const reference of repositorySupportReferences(source)) {
      const target = entriesByPath.get(reference.targetPath);
      if (
        !target ||
        target.sourcePath === sourceEntry.sourcePath ||
        !["script", "asset", "reference", "profile", "example"].includes(
          target.kind,
        )
      )
        continue;
      // Preserve the existing Skill-local resolver and its basename semantics.
      const sourceSkill = classifyRepositorySkillPath(source.artifact.path);
      if (
        sourceSkill &&
        "skillDirectory" in sourceSkill &&
        isWithinSkillPackage(target.sourcePath, sourceSkill.skillDirectory)
      )
        continue;
      result.push({
        from: sourceEntry.id,
        to: target.sourcePath,
        kind: "statically_references",
        sourcePath: sourceEntry.sourcePath,
        evidence: {
          path: sourceEntry.sourcePath,
          startLine: reference.line,
          endLine: reference.line,
          snippet: reference.raw,
        },
      });
    }
  }

  return dedupeDependencies(result);
}

function canReferenceRepositorySupport({ artifact }: ParsedDocument): boolean {
  return (
    artifact.markdownParserEligible ||
    (artifact.contentClassification === "text" &&
      ["asset", "reference", "profile", "example"].includes(artifact.kind) &&
      isDataAssetPath(artifact.path))
  );
}

/** Exact support uses shared by discovery, path states, and inspection coverage. */
export function explicitRepositorySupportReferences(
  documents: readonly ParsedDocument[],
): StaticSupportReference[] {
  return documents.flatMap((document) =>
    canReferenceRepositorySupport(document)
      ? repositorySupportReferences(document).filter(
          (reference) =>
            isGovernedRepositoryScriptPath(reference.targetPath) ||
            isRepositoryAssetPath(reference.targetPath),
        )
      : [],
  );
}

interface RepositoryReferenceToken {
  value: string;
  raw: string;
  line: number;
}

function isQuotedSupportPath(value: string): boolean {
  if (/\s/u.test(value) && !value.startsWith("./") && !value.startsWith("../"))
    return false;
  return (
    value.includes("/") || isDataAssetPath(value) || isOpaqueArtifactPath(value)
  );
}

// Scan tokens across lines so the next non-comment token distinguishes keys
// from values. Resolve decoded strings while preserving the source as evidence.
function* jsonSupportTokens(
  content: string,
): Generator<RepositoryReferenceToken> {
  const scanner = createScanner(content, true);
  scanner.scan();
  while (scanner.getTokenOffset() < content.length) {
    const start = scanner.getTokenOffset();
    const end = scanner.getPosition();
    const line = scanner.getTokenStartLine() + 1;
    const value =
      content[start] === '"' && !scanner.getTokenError()
        ? scanner.getTokenValue()
        : undefined;
    scanner.scan();
    if (value === undefined || content[scanner.getTokenOffset()] === ":")
      continue;
    yield { value, raw: content.slice(start, end), line };
  }
}

// CSV doubles embedded quotes. Keep each quoted field intact, including
// commas and line breaks, so only the field itself can be a literal path.
function* csvSupportTokens(
  artifact: ParsedDocument["artifact"],
): Generator<RepositoryReferenceToken> {
  let line = 1;
  for (const [raw] of artifact.content.matchAll(
    /"(?:""|[^"])*(?:"|$)|[^",\r\n]+|\r\n|[\r\n]/gu,
  )) {
    if (raw.startsWith('"')) {
      const breaks = raw.match(/\r\n|[\r\n]/gu)?.length ?? 0;
      const value = raw.slice(1, -1);
      if (!breaks && raw.endsWith('"')) yield { value, raw, line };
      line += breaks;
    } else if (raw.startsWith("\n") || raw.startsWith("\r")) {
      line++;
    } else {
      yield { raw, value: raw, line };
    }
  }
}

function* textSupportTokens(
  text: string,
  line: number,
  artifact: ParsedDocument["artifact"],
): Generator<RepositoryReferenceToken> {
  const dataSource = !artifact.markdownParserEligible;
  for (const match of text.matchAll(/([`'"])([^`'"\r\n]+)\1/g)) {
    const value = match[2]!;
    if (!isQuotedSupportPath(value)) continue;
    if (dataSource && /^\s*:/u.test(text.slice(match.index + match[0].length)))
      continue;
    yield { value, raw: match[0], line };
  }
  if (
    !dataSource &&
    artifact.kind !== "context" &&
    artifact.kind !== "context_lens"
  )
    return;
  // Bare paths require a directory component. Never search by basename.
  const unquoted = text.replace(/([`'"])[^`'"\r\n]+\1/g, " ");
  for (const match of unquoted.matchAll(
    /(?:^|[\s([])((?:\.\.?\/)*[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+[^\s)`'"\],;:]*)/g,
  )) {
    yield { value: match[1]!, raw: match[1]!, line };
  }
}

// Share field boundaries while keeping Skill-relative paths and basename matching local.
function structuredSupportFields(artifact: ParsedDocument["artifact"]) {
  if (artifact.markdownParserEligible) return;
  if (/\.json[cl]?$/iu.test(artifact.path))
    return jsonSupportTokens(artifact.content);
  if (/\.csv$/iu.test(artifact.path)) return csvSupportTokens(artifact);
}

function isLocalFieldPath(value: string): boolean {
  return (
    /^[\p{L}\p{N}\p{M}_.@+%()-]+(?:\/[\p{L}\p{N}\p{M}_. ,@+%()-]+)+$/u.test(
      value,
    ) && hasExplicitProsePathSignal(value)
  );
}

function* localSupportLines(document: ParsedDocument) {
  const fields = structuredSupportFields(document.artifact);
  if (fields) {
    yield* fields;
    return;
  }
  for (const [index, raw] of document.lines.entries()) {
    yield { raw, line: index + 1 };
  }
}

function* repositoryReferenceTokens(
  document: ParsedDocument,
  bodyStart: number,
  directLinksOnly: boolean,
): Generator<RepositoryReferenceToken> {
  const dataSource = !document.artifact.markdownParserEligible;
  if (dataSource && directLinksOnly) return;
  const fields = structuredSupportFields(document.artifact);
  if (fields) {
    for (const field of fields) {
      if (!field.raw.startsWith('"')) {
        yield* textSupportTokens(field.raw, field.line, document.artifact);
      } else if (isQuotedSupportPath(field.value)) {
        yield field;
      }
    }
    return;
  }
  const syntax = ensureMarkdownSyntaxForDocument(document);
  const ranges = [
    ...(syntax?.linkSyntax ?? []),
    ...(syntax?.definitions ?? []),
  ];
  for (const link of syntax?.linkTargets ?? []) {
    if (link.startLine >= bodyStart)
      yield { value: link.target, raw: link.source, line: link.startLine };
  }
  if (directLinksOnly) return;
  for (let index = bodyStart - 1; index < document.lines.length; index++) {
    const text = maskMarkdownStructuralEvidence(
      document.lines[index]!,
      index + 1,
      ranges,
    );
    yield* textSupportTokens(text, index + 1, document.artifact);
  }
}

/** Exact Markdown destinations and path tokens; no repository-wide basename guessing. */
export function repositorySupportReferences(
  document: ParsedDocument,
  directLinksOnly = false,
): StaticSupportReference[] {
  const dataSource = !document.artifact.markdownParserEligible;
  const bodyStart = dataSource
    ? 1
    : markdownBodyStartLineForArtifact(document.artifact, document.lines);
  const references: StaticSupportReference[] = [];
  for (const { value, raw, line } of repositoryReferenceTokens(
    document,
    bodyStart,
    directLinksOnly,
  )) {
    if (dataSource && /[?*]/u.test(value)) continue;
    const cleaned = decodePath(stripUriSuffix(value.trim())).replace(
      /^<|>$/g,
      "",
    );
    if (
      !cleaned ||
      cleaned.startsWith("#") ||
      path.posix.isAbsolute(cleaned) ||
      /^[A-Za-z][A-Za-z0-9+.-]*:/u.test(cleaned) ||
      /[\\\0$*?{}\[\]]/u.test(cleaned) ||
      cleaned.endsWith("/")
    )
      continue;
    const targetPath = path.posix.normalize(
      /^(?:skills\/|\.agents\/skills\/|contexts\/|lenses\/)/u.test(cleaned)
        ? cleaned
        : path.posix.join(path.posix.dirname(document.artifact.path), cleaned),
    );
    if (targetPath === ".." || targetPath.startsWith("../")) continue;
    references.push({
      sourcePath: document.artifact.path,
      targetPath,
      relativePath: path.posix.relative(
        path.posix.dirname(document.artifact.path),
        targetPath,
      ),
      line,
      raw,
    });
  }
  for (const command of dataSource || directLinksOnly
    ? []
    : collectHelperCommandEvidence([document])) {
    if (command.line < bodyStart || command.pathResolution.kind !== "candidate")
      continue;
    references.push({
      sourcePath: document.artifact.path,
      targetPath: command.pathResolution.path,
      relativePath: path.posix.relative(
        path.posix.dirname(document.artifact.path),
        command.pathResolution.path,
      ),
      line: command.line,
      raw: command.snippet,
    });
  }
  return references.sort(
    (left, right) =>
      left.line - right.line ||
      compareUtf16CodeUnits(left.targetPath, right.targetPath) ||
      compareUtf16CodeUnits(left.raw, right.raw),
  );
}

function normalizeStaticSupportReference(
  value: string,
  skillDirectory: string,
): { targetPath: string; relativePath: string } | undefined {
  const cleaned = decodePath(stripUriSuffix(value.trim()))
    .replace(/^<|>$/g, "")
    .replace(/[),.;:]+$/, "")
    .replace(/^\.\//, "");
  if (
    !cleaned ||
    path.posix.isAbsolute(cleaned) ||
    cleaned.startsWith("#") ||
    /^[A-Za-z][A-Za-z0-9+.-]*:/u.test(cleaned)
  )
    return undefined;
  if (cleaned.split("/").includes("..")) return undefined;
  const repositoryRelative = cleaned.startsWith(`${skillDirectory}/`)
    ? cleaned
    : path.posix.join(skillDirectory, cleaned);
  const normalized = path.posix.normalize(repositoryRelative);
  const relativePath = path.posix.relative(skillDirectory, normalized);
  if (
    !relativePath ||
    relativePath.startsWith("../") ||
    relativePath === ".." ||
    relativePath.endsWith("/")
  ) {
    return undefined;
  }
  return { targetPath: normalized, relativePath };
}

function normalizeMarkdownStaticSupportReference(
  value: string,
  sourcePath: string,
  skillDirectory: string,
  candidatesByBasename: ReadonlyMap<string, readonly string[]>,
  candidateSetIncomplete: boolean,
): { targetPath: string; relativePath: string } | undefined {
  const sourceDir = path.posix.dirname(sourcePath);
  const destination = decodePath(stripUriSuffix(value.trim())).replace(
    /^<|>$/g,
    "",
  );
  const explicit = /^\.{1,2}\//u.test(destination);
  const direct = normalizeStaticSupportReference(value, skillDirectory);
  if (sourceDir !== skillDirectory && (explicit || direct)) {
    // Explicit relative links start at the containing Markdown file. For
    // other links, prefer an existing Skill-relative path when both exist.
    const targetPath = path.posix.join(sourceDir, destination);
    if (
      !isWithinSkillPackage(targetPath, skillDirectory) ||
      targetPath.endsWith("/")
    )
      return undefined;
    const candidates =
      candidatesByBasename.get(path.posix.basename(targetPath)) ?? [];
    if (
      explicit ||
      (direct &&
        candidates.includes(targetPath) &&
        !candidates.includes(direct.targetPath))
    ) {
      return {
        targetPath,
        relativePath: path.posix.relative(skillDirectory, targetPath),
      };
    }
  }
  if (!direct || explicit) return direct;

  const basename = normalizePotentialBasename(value);
  if (!basename) return direct;
  const candidates = candidatesByBasename.get(basename) ?? [];
  if (candidates.includes(direct.targetPath)) return direct;
  // A visible match cannot establish uniqueness in an incomplete package.
  if (candidateSetIncomplete) return undefined;
  if (candidates.length === 1) {
    return normalizeStaticSupportReference(candidates[0]!, skillDirectory);
  }
  return candidates.length === 0 ? direct : undefined;
}

function hasExplicitProsePathSignal(value: string): boolean {
  const cleaned = decodePath(stripUriSuffix(value.trim()))
    .replace(/^<|>$/g, "")
    .replace(/[),.;:]+$/, "");
  if (cleaned.startsWith("./")) return true;

  const firstSegment = cleaned.split("/")[0];
  if (
    firstSegment === "references" ||
    firstSegment === "scripts" ||
    firstSegment === "assets" ||
    firstSegment === "profiles" ||
    firstSegment === "examples"
  ) {
    return true;
  }

  return isStaticSupportFileLikeBasename(path.posix.basename(cleaned));
}

function stripUriSuffix(value: string): string {
  const query = value.indexOf("?");
  const fragment = value.indexOf("#");
  const boundary = [query, fragment]
    .filter((index) => index >= 0)
    .sort((left, right) => left - right)[0];
  return boundary === undefined ? value : value.slice(0, boundary);
}

function containsExactBasename(content: string, basename: string): boolean {
  const escaped = basename.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(
    `(?:^|[\\s\`'"()\\[\\]{},;:])${escaped}(?=$|[\\s\`'"()\\[\\]{},;:?!]|\\.(?=\\s|$))`,
    "m",
  ).test(content);
}

/**
 * Parse the one basename-only support-reference syntax consumed by both
 * candidate-backed resolution and incomplete-candidate boundary evidence.
 */
function basenameReferenceTokens(line: string): BasenameReferenceToken[] {
  const tokens = new Map<string, BasenameReferenceToken>();
  let bareLine = line;
  const quotedMatches: string[] = [];
  for (const match of bareLine.matchAll(/([`'"])(.*?)\1/g)) {
    addBasenameReferenceToken(tokens, line, match[2] ?? "");
    quotedMatches.push(match[0]);
  }
  bareLine = maskRawMatches(bareLine, quotedMatches);

  for (const match of bareLine.matchAll(/[^\s`'"()[\]{},;:!?/\\]+/g)) {
    const raw = match[0];
    addBasenameReferenceToken(
      tokens,
      line,
      raw.endsWith(".") ? raw.slice(0, -1) : raw,
    );
  }

  return [...tokens.values()].sort(
    (left, right) =>
      compareUtf16CodeUnits(left.basename, right.basename) ||
      compareUtf16CodeUnits(left.raw, right.raw),
  );
}

function addBasenameReferenceToken(
  tokens: Map<string, BasenameReferenceToken>,
  line: string,
  value: string,
): void {
  const candidate = normalizePotentialBasename(value);
  if (
    !candidate ||
    !isStaticSupportBasename(candidate) ||
    !containsExactBasename(line, candidate)
  )
    return;
  tokens.set(candidate, { basename: candidate, raw: candidate });
}

/** Filename syntax, not natural-language intent, bounds basename references. */
function isStaticSupportBasename(value: string): boolean {
  return (
    isStaticSupportFileLikeBasename(value) ||
    /^[\p{Lu}\p{N}][\p{Lu}\p{N}_-]*$/u.test(value) ||
    /^\p{Lu}[\p{L}\p{N}_-]*file$/u.test(value)
  );
}

function isStaticSupportFileLikeBasename(value: string): boolean {
  return (
    /^\.[\p{L}\p{N}_-]+$/u.test(value) ||
    /^(?:[\p{L}\p{N}_-]+(?:[ .][\p{L}\p{N}_-]+)*)\.[\p{L}][\p{L}\p{N}_-]*$/u.test(
      value,
    )
  );
}

function normalizePotentialBasename(value: string): string | undefined {
  const cleaned = decodePath(stripUriSuffix(value.trim())).replace(
    /^<|>$/g,
    "",
  );
  if (
    !cleaned ||
    cleaned === "." ||
    cleaned === ".." ||
    cleaned.includes("/") ||
    cleaned.includes("\\") ||
    cleaned.includes(":") ||
    cleaned.includes("?") ||
    cleaned.includes("#")
  ) {
    return undefined;
  }
  return cleaned;
}

export function decodePath(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function dedupeDependencies(dependencies: Dependency[]): Dependency[] {
  const seen = new Set<string>();
  return dependencies.filter((dependency) => {
    const key = `${dependency.from}\0${dependency.kind}\0${dependency.to}\0${dependency.sourcePath}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
