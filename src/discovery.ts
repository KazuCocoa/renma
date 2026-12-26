import { compareUtf16CodeUnits } from "./canonical-json.js";
import { isGovernedRepositoryScriptPath } from "./executable-path-contract.js";
import { createHash } from "node:crypto";
import { lstatSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Artifact, ArtifactKind } from "./types/artifact.js";
import type { KnownAssetClassificationEvidence } from "./types/known-classification.js";
import type { Diagnostic } from "./types/diagnostics.js";
import type { ScanConfig } from "./types/configuration.js";
import type { RepositoryPathState } from "./repository-paths.js";
import {
  DIAGNOSTIC_IDS,
  DISCOVERY_LAYOUT_DIAGNOSTIC_IDS,
} from "./diagnostic-ids.js";
import {
  safeRepositoryPath,
  walkRepositoryFiles,
} from "./repository-boundary.js";
import {
  classifyRepositorySkillMigrationEntrypointPath,
  classifyCanonicalSkillEntrypointAtRoot,
  findAbsoluteSkillRoots,
  matchRepositorySkillRoot,
  RESERVED_SKILL_SUPPORT_DIRS,
  SKILL_SUPPORT_EXISTENCE_GLOBS,
  type ReservedSkillSupportDirectory,
  type CanonicalSkillEntrypointPath,
  type SkillRoot,
} from "./skill-path-contract.js";

const SKILL_LIKE_FILE_GLOBS = [
  "SKILL.md",
  "skill.md",
  "*.skill.md",
  "**/SKILL.md",
  "**/skill.md",
  "**/*.skill.md",
  ".agents/**/SKILL.md",
  ".agents/**/skill.md",
  ".agents/**/*.skill.md",
];
const SKILL_LIKE_FILE_LLM_HINT =
  "No action is required unless this file is intended to be a Renma skill. If it is intended to be a skill, move it under skills/** or .agents/skills/**.";
const SKILL_ENTRYPOINT_UNDER_RESERVED_SUPPORT_DIR_LLM_HINT =
  "Do not move or rename this file only to reduce diagnostics. Rename the skill directory only if this file is intended to define a Renma skill. For example, use `skills/example-review/SKILL.md` instead of `skills/examples/SKILL.md`.";

export type RepositorySkillPath =
  | {
      kind: "entrypoint";
      currentPath: string;
      root: SkillRoot;
      skillDirectory: string;
      skillName: string;
      domainPath: string[];
      relativeToSkillDirectory: string;
      entrypoint: CanonicalSkillEntrypointPath;
    }
  | {
      kind: "support";
      currentPath: string;
      root: SkillRoot;
      skillDirectory: string;
      skillName: string;
      domainPath: string[];
      relativeToSkillDirectory: string;
      supportDirectory: ReservedSkillSupportDirectory;
    }
  | {
      kind: "reserved-root";
      currentPath: string;
      root: SkillRoot;
      supportDirectory: ReservedSkillSupportDirectory;
    };

export interface RepositoryClassificationPathOptions {
  /** Explicit repository root supplied by a caller that already resolved it. */
  repositoryRoot?: string;
  /** Base directory used only to resolve a relative target path. */
  cwd?: string;
  /** Internal fixture seam; production callers leave marker traversal unbounded. */
  markerSearchBoundary?: string;
}

export type RepositoryClassificationPathResolution =
  | {
      state: "resolved";
      source: "explicit" | "marker" | "structural";
      root: string;
      relativePath: string;
      absolutePath: string;
      marker?: ".git" | "renma.config.jsonc" | "renma.config.json";
    }
  | {
      state: "unresolved";
      reasonCode:
        "repository-boundary-unresolved" | "repository-boundary-ambiguous";
      reason: string;
      absolutePath: string;
      candidateRoots: string[];
    };

/** Classify canonical entrypoints and reserved support paths at explicit Skill roots. */
export function classifyRepositorySkillPath(
  relativePath: string,
): RepositorySkillPath | undefined {
  const currentPath = normalizeRepositorySkillRelativePath(relativePath);
  if (!currentPath) return undefined;
  const segments = currentPath.split("/").filter(Boolean);
  const rootMatch = matchRepositorySkillRoot(segments);
  if (!rootMatch) return undefined;
  const { endIndex: rootEndIndex, root } = rootMatch;
  const localSegments = segments.slice(rootEndIndex);
  const supportIndex = localSegments.findIndex(isReservedSkillSupportDirectory);

  if (supportIndex >= 0) {
    const supportDirectory = localSegments[
      supportIndex
    ] as ReservedSkillSupportDirectory;
    if (supportIndex === 0) {
      return { kind: "reserved-root", currentPath, root, supportDirectory };
    }
    const skillSegments = localSegments.slice(0, supportIndex);
    const skillName = skillSegments.at(-1);
    if (!skillName) return undefined;
    const skillDirectory = [
      ...segments.slice(0, rootEndIndex),
      ...skillSegments,
    ].join("/");
    return {
      kind: "support",
      currentPath,
      root,
      skillDirectory,
      skillName,
      domainPath: skillSegments.slice(0, -1),
      relativeToSkillDirectory: localSegments.slice(supportIndex).join("/"),
      supportDirectory,
    };
  }

  const entrypoint = classifyCanonicalSkillEntrypointAtRoot(
    currentPath,
    segments,
    rootEndIndex,
  );
  if (!entrypoint) return undefined;
  const skillDirectory = path.posix.dirname(entrypoint.currentPath);
  const skillDirectorySegments = skillDirectory.split("/").filter(Boolean);
  const skillSegments = skillDirectorySegments.slice(rootEndIndex);
  const skillName = skillSegments.at(-1);
  if (!skillName) return undefined;
  return {
    kind: "entrypoint",
    currentPath,
    root,
    skillDirectory,
    skillName,
    domainPath: skillSegments.slice(0, -1),
    relativeToSkillDirectory: path.posix.relative(skillDirectory, currentPath),
    entrypoint,
  };
}

/** Resolve the logical directory shared by every supported Skill path form. */
export function logicalSkillDirectory(
  relativePath: string,
): string | undefined {
  const classified = classifyRepositorySkillPath(relativePath);
  return classified?.kind === "entrypoint" || classified?.kind === "support"
    ? classified.skillDirectory
    : undefined;
}

/** Classify a repository-relative Skill entrypoint only at an explicit root. */
export function classifyRepositorySkillEntrypointPath(
  relativePath: string,
): CanonicalSkillEntrypointPath | undefined {
  const classified = classifyRepositorySkillPath(relativePath);
  return classified?.kind === "entrypoint" ? classified.entrypoint : undefined;
}

/** Classify an absolute Skill path only when it contains one unambiguous root. */
export function classifyAbsoluteSkillEntrypointPath(
  absolutePath: string,
): CanonicalSkillEntrypointPath | undefined {
  const rawPath = toPosix(absolutePath);
  if (!isAbsoluteLike(rawPath)) return undefined;
  const rawRoots = findAbsoluteSkillRoots(rawPath.split("/").filter(Boolean));
  if (rawRoots.length !== 1) return undefined;
  const currentPath = path.posix.normalize(rawPath);
  const segments = currentPath.split("/").filter(Boolean);
  const roots = findAbsoluteSkillRoots(segments);
  if (roots.length !== 1) return undefined;
  return classifyCanonicalSkillEntrypointAtRoot(
    currentPath,
    segments,
    roots[0]!.endIndex,
  );
}

/** Normalize a repository-relative Skill path without allowing root escape. */
export function normalizeRepositorySkillRelativePath(
  filePath: string,
): string | undefined {
  const normalizedSeparators = toPosix(filePath);
  if (isAbsoluteLike(normalizedSeparators)) return undefined;
  const rawSegments = normalizedSeparators.split("/");
  while (rawSegments[0] === "." || rawSegments[0] === "") {
    rawSegments.shift();
  }

  const rootEndIndex = repositorySkillRootEndIndex(rawSegments);
  if (rootEndIndex === undefined) return undefined;
  const resolved = rawSegments.slice(0, rootEndIndex);
  for (const segment of rawSegments.slice(rootEndIndex)) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (resolved.length <= rootEndIndex) return undefined;
      resolved.pop();
      continue;
    }
    resolved.push(segment);
  }

  const normalized = resolved.join("/");
  if (normalized === ".." || normalized.startsWith("../")) return undefined;
  const normalizedRootEndIndex = repositorySkillRootEndIndex(resolved);
  return normalizedRootEndIndex === rootEndIndex ? normalized : undefined;
}

/**
 * Normalize a repository-relative asset path.
 *
 * All parent-directory (`..`) segments are rejected rather than resolved,
 * including segments that would remain inside the repository.
 */
export function normalizeAssetRepositoryRelativePath(
  filePath: string,
): string | undefined {
  const normalizedSeparators = toPosix(filePath);
  if (isAbsoluteLike(normalizedSeparators)) return undefined;
  if (normalizedSeparators.split("/").includes("..")) return undefined;
  const resolved: string[] = [];
  for (const segment of normalizedSeparators.split("/")) {
    if (!segment || segment === ".") continue;
    resolved.push(segment);
  }
  return resolved.length > 0 ? resolved.join("/") : undefined;
}

/** Resolve one repository boundary without treating cwd containment as proof. */
export function repositoryClassificationPath(
  filePath: string,
  options: RepositoryClassificationPathOptions | string = {},
): RepositoryClassificationPathResolution {
  const normalizedOptions =
    typeof options === "string" ? { cwd: options } : options;
  const cwd = path.resolve(normalizedOptions.cwd ?? process.cwd());
  const absolutePath = path.resolve(cwd, filePath);

  if (normalizedOptions.repositoryRoot) {
    const root = path.resolve(cwd, normalizedOptions.repositoryRoot);
    const relativePath = repositoryRelativePath(root, absolutePath);
    return relativePath
      ? {
          state: "resolved",
          source: "explicit",
          root,
          relativePath,
          absolutePath,
        }
      : {
          state: "unresolved",
          reasonCode: "repository-boundary-unresolved",
          reason:
            "The target is outside the explicitly supplied repository root.",
          absolutePath,
          candidateRoots: [root],
        };
  }

  const markerBoundary = nearestRepositoryMarker(
    path.dirname(absolutePath),
    normalizedOptions.markerSearchBoundary === undefined
      ? undefined
      : path.resolve(cwd, normalizedOptions.markerSearchBoundary),
  );
  if (markerBoundary) {
    const relativePath = repositoryRelativePath(
      markerBoundary.root,
      absolutePath,
    );
    if (relativePath) {
      return {
        state: "resolved",
        source: "marker",
        root: markerBoundary.root,
        relativePath,
        absolutePath,
        marker: markerBoundary.marker,
      };
    }
  }

  const structural = structuralRepositoryBoundary(absolutePath);
  if (structural) {
    if (structural.state === "ambiguous") {
      return {
        state: "unresolved",
        reasonCode: "repository-boundary-ambiguous",
        reason:
          "Multiple structural repository roots remain plausible; supply an explicit root or add a repository marker.",
        absolutePath,
        candidateRoots: structural.candidateRoots,
      };
    }
    return {
      state: "resolved",
      source: "structural",
      root: structural.root,
      relativePath: structural.relativePath,
      absolutePath,
    };
  }

  return {
    state: "unresolved",
    reasonCode: "repository-boundary-unresolved",
    reason:
      "No explicit root, repository marker, or unambiguous structural asset boundary was found.",
    absolutePath,
    candidateRoots: [],
  };
}

export function isMarkdownAssetPath(relativePath: string): boolean {
  return /\.mdx?$/i.test(relativePath);
}

// Discovery also recognizes extensionless files named md or mdx.
function isDiscoveredMarkdownPath(relativePath: string): boolean {
  return (
    isMarkdownAssetPath(relativePath) || /(?:^|\/)mdx?$/i.test(relativePath)
  );
}

/** Data files can supply literal paths without being parsed as Markdown. */
export function isDataAssetPath(candidate: string): boolean {
  return /\.(?:jsonc?|jsonl|txt|ya?ml|toml|csv|tsv|xml)$/iu.test(candidate);
}

export function isRepositoryAssetPath(candidate: string): boolean {
  return (
    /^(?:contexts|lenses)\//u.test(candidate) &&
    (isDataAssetPath(candidate) || isOpaqueArtifactPath(candidate)) &&
    !isGovernedRepositoryScriptPath(candidate)
  );
}

/**
 * Classify one normalized repository path using the documented precedence.
 * Metadata may refine a Context Asset to Context Lens without changing the
 * path rule that established its repository boundary.
 */
export function classifyAssetPath(
  relativePath: string,
  options: { metadataType?: string } = {},
): KnownAssetClassificationEvidence {
  const currentPath = normalizeAssetRepositoryRelativePath(relativePath);
  if (!currentPath) {
    return classification(
      "unknown",
      "unknown",
      "unknown",
      "outside-recognized-asset-boundary",
      "The path is absolute, empty, or escapes the repository boundary; repository-relative classification is unavailable.",
    );
  }

  // 1. Explicit Skill entrypoint.
  const skillPath = classifyRepositorySkillPath(currentPath);
  if (skillPath?.kind === "entrypoint") {
    return {
      ...classification(
        "skill",
        "independent",
        "skill-entrypoint",
        "under-canonical-skill-root",
        `The file is a Skill entrypoint under the recognized ${skillPath.root}/** root.`,
      ),
      recognizedRoot: skillPath.root,
    };
  }

  // 2. Structurally Skill-local support inside a recognized Skill path shape.
  if (skillPath?.kind === "support") {
    return {
      ...classification(
        supportArtifactKind(skillPath.supportDirectory),
        "skill-local",
        "skill-local-support",
        "under-skill-support-directory",
        `The file is inside a canonical ${skillPath.supportDirectory}/ support directory under a recognized Skill root; repository evidence must resolve the parent Skill.`,
      ),
      recognizedRoot: skillPath.root,
      parentAssetCandidatePath: `${skillPath.skillDirectory}/SKILL.md`,
      parentResolution: "structural-candidate",
      supportDirectory: skillPath.supportDirectory,
    };
  }
  if (skillPath?.kind === "reserved-root") {
    const compatibleKind =
      skillPath.supportDirectory === "assets" ||
      skillPath.supportDirectory === "scripts"
        ? "unknown"
        : supportArtifactKind(skillPath.supportDirectory);
    return {
      ...classification(
        compatibleKind,
        "unknown",
        compatibleKind === "unknown"
          ? "unknown"
          : genericSupportRule(skillPath.supportDirectory),
        "outside-recognized-asset-boundary",
        `The ${skillPath.supportDirectory}/ directory is reserved for support inside a containing Skill, but this path has no Skill parent.`,
      ),
      recognizedRoot: skillPath.root,
      supportDirectory: skillPath.supportDirectory,
    };
  }

  // Paths below a Skill root that did not match the canonical support set are
  // repository files, not implicitly governed Skill-local resources.
  if (isUnderSkillRoot(currentPath)) {
    const segments = currentPath.split("/");
    const rootEnd = repositorySkillRootEndIndex(segments) ?? 0;
    const localSegments = segments.slice(rootEnd);
    if (localSegments.includes("tools")) {
      return {
        ...classification(
          "unknown",
          "repository-support",
          "unknown",
          "unsupported-skill-local-directory",
          "The tools/ directory is not a canonical Skill-local support directory; use scripts/ for Skill-local executable support.",
        ),
        recognizedRoot: repositorySkillRoot(segments),
        competingRules: [
          {
            rule: "skill-local-support",
            matched: false,
            reasonCode: "unsupported-skill-local-directory",
            reason:
              "Canonical Skill-local support is limited to references, profiles, examples, scripts, and assets.",
          },
        ],
      };
    }
  }

  // 3. Recognized top-level asset roots.
  const segments = currentPath.split("/");
  const root = segments[0] ?? "";
  if (isGovernedRepositoryScriptPath(currentPath)) {
    return {
      ...classification(
        "script",
        "repository-support",
        "repository-script",
        "governed-repository-script",
        "The executable file is under a Context or Lens root; declared owners of directly linking Contexts/Lenses are resolved separately from classification and security policy.",
      ),
      recognizedRoot: root,
    };
  }
  if (isRepositoryAssetPath(currentPath)) {
    return {
      ...classification(
        "asset",
        "repository-support",
        root === "contexts" ? "context-root" : "lens-root",
        root === "contexts"
          ? "under-recognized-context-root"
          : "under-recognized-lens-root",
        "The file is a supporting asset under a Context or Lens root.",
      ),
      recognizedRoot: root,
    };
  }
  if (root === "context") {
    return classification(
      "unknown",
      "unknown",
      "unknown",
      "outside-recognized-asset-boundary",
      "The legacy context/** root is migration evidence only; move the asset under contexts/** before relying on Renma governance.",
    );
  }
  if (root === "contexts") {
    const ignoredNestedSegments = RESERVED_SKILL_SUPPORT_DIRS.filter(
      (segment) => segments.slice(1).includes(segment),
    );
    const kind =
      options.metadataType === "context_lens" ? "context_lens" : "context";
    const result: KnownAssetClassificationEvidence = {
      ...classification(
        kind,
        "independent",
        "context-root",
        "under-recognized-context-root",
        "The file is under the recognized contexts/** root.",
      ),
      recognizedRoot: root,
    };
    if (ignoredNestedSegments.length > 0) {
      result.ignoredNestedSegments = ignoredNestedSegments;
      result.competingRules = [
        {
          rule: "skill-local-support",
          matched: false,
          reasonCode: "outside-recognized-skill-boundary",
          reason:
            "The path is not inside skills/** or .agents/skills/**, so nested support-like names do not establish Skill-local governance.",
        },
      ];
      result.reason += ` The nested ${ignoredNestedSegments.join(", ")}/ segment${ignoredNestedSegments.length === 1 ? " does" : "s do"} not change its classification.`;
    }
    return result;
  }
  if (root === "lenses") {
    return {
      ...classification(
        "context_lens",
        "independent",
        "lens-root",
        "under-recognized-lens-root",
        "The file is under the recognized lenses/** root.",
      ),
      recognizedRoot: root,
    };
  }
  if (currentPath === "AGENTS.md" || root === ".agents") {
    return {
      ...classification(
        "agent",
        "independent",
        "agent-root",
        "under-recognized-agent-root",
        "The file is repository agent guidance under the recognized Agent boundary.",
      ),
      recognizedRoot: currentPath === "AGENTS.md" ? "AGENTS.md" : ".agents",
    };
  }

  // 4. Recognized repository support and configuration.
  if (root === "tools") {
    return {
      ...classification(
        "unknown",
        "repository-support",
        "repository-tool",
        "repository-tool-not-context",
        "The tools/** root is repository implementation and is not a Context Asset root.",
      ),
      recognizedRoot: root,
      competingRules: [
        {
          rule: "context-root",
          matched: false,
          reasonCode: "outside-recognized-context-root",
          reason: "The path is not under contexts/**.",
        },
      ],
    };
  }
  const basename = path.posix.basename(currentPath);
  if (basename === "renma.config.jsonc" || basename === "renma.config.json") {
    return classification(
      "config",
      "repository-support",
      "config-file",
      "recognized-config-file",
      "The filename matches a supported Renma configuration file.",
    );
  }

  // 5. Compatibility rules for nested generic support-like paths.
  for (const [segment, kind, rule] of [
    ["profiles", "profile", "generic-profile"],
    ["references", "reference", "generic-reference"],
    ["examples", "example", "generic-example"],
  ] as const) {
    if (segments.slice(1, -1).includes(segment)) {
      return classification(
        kind,
        "unknown",
        rule,
        "under-generic-support-directory",
        `The file is under a nested ${segment}/ directory outside a recognized independent or Skill-local asset boundary.`,
      );
    }
  }

  // 6. Unknown.
  return classification(
    "unknown",
    "unknown",
    "unknown",
    "outside-recognized-asset-boundary",
    "The file is outside Renma's recognized asset and repository-support boundaries.",
  );
}

function classification(
  kind: ArtifactKind,
  scope: KnownAssetClassificationEvidence["scope"],
  matchedRule: KnownAssetClassificationEvidence["matchedRule"],
  reasonCode: KnownAssetClassificationEvidence["reasonCode"],
  reason: string,
): KnownAssetClassificationEvidence {
  return { kind, scope, matchedRule, reasonCode, reason };
}

function repositoryRelativePath(
  root: string,
  absolutePath: string,
): string | undefined {
  const relative = path.relative(root, absolutePath);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
    return undefined;
  }
  return normalizeAssetRepositoryRelativePath(relative);
}

function nearestRepositoryMarker(
  startDirectory: string,
  searchBoundary?: string,
):
  | {
      root: string;
      marker: ".git" | "renma.config.jsonc" | "renma.config.json";
    }
  | undefined {
  let directory = path.resolve(startDirectory);
  const boundary = searchBoundary && path.resolve(searchBoundary);
  while (true) {
    for (const marker of [
      ".git",
      "renma.config.jsonc",
      "renma.config.json",
    ] as const) {
      try {
        const markerStats = lstatSync(path.join(directory, marker));
        const validMarker =
          marker === ".git"
            ? markerStats.isFile() || markerStats.isDirectory()
            : markerStats.isFile();
        if (!markerStats.isSymbolicLink() && validMarker) {
          return { root: directory, marker };
        }
      } catch {
        // Missing or unreadable markers do not establish a safe boundary.
      }
    }
    if (boundary !== undefined && directory === boundary) return undefined;
    const parent = path.dirname(directory);
    if (parent === directory) return undefined;
    directory = parent;
  }
}

function structuralRepositoryBoundary(
  absolutePath: string,
):
  | { state: "resolved"; root: string; relativePath: string }
  | { state: "ambiguous"; candidateRoots: string[] }
  | undefined {
  const parsed = path.parse(absolutePath);
  const relativeToFilesystemRoot = path.relative(parsed.root, absolutePath);
  const segments = relativeToFilesystemRoot.split(path.sep).filter(Boolean);
  const strongSegments = new Set([
    ".agents",
    "skills",
    "contexts",
    "lenses",
    "tools",
  ]);
  const guardSegments = new Set([
    "profiles",
    "references",
    "examples",
    "scripts",
    "assets",
  ]);
  // Guard names are negative evidence only. A references/ or assets/ folder
  // can live in any workspace, so it must never establish a repository root.
  const boundaryCandidate = (index: number) => {
    const root = path.join(parsed.root, ...segments.slice(0, index));
    const relativePath = normalizeAssetRepositoryRelativePath(
      segments.slice(index).join("/"),
    );
    return relativePath ? { index, root, relativePath } : undefined;
  };
  const strongCandidates = segments
    .slice(0, -1)
    .flatMap((segment, index) =>
      strongSegments.has(segment) ? [boundaryCandidate(index)] : [],
    )
    .filter((candidate) => candidate !== undefined);
  const guardCandidates = segments
    .slice(0, -1)
    .flatMap((segment, index) =>
      guardSegments.has(segment) ? [boundaryCandidate(index)] : [],
    )
    .filter((candidate) => candidate !== undefined);
  const firstStrong = strongCandidates[0];
  if (firstStrong) {
    const earlierGuards = guardCandidates.filter(
      (candidate) => candidate.index < firstStrong.index,
    );
    if (earlierGuards.length > 0) {
      return {
        state: "ambiguous",
        candidateRoots: [
          ...new Set(
            [...earlierGuards, ...strongCandidates].map(
              (candidate) => candidate.root,
            ),
          ),
        ],
      };
    }

    const firstClassification = classifyAssetPath(firstStrong.relativePath);
    const firstStrongEstablishesBoundary =
      firstClassification.matchedRule !== "unknown" ||
      firstClassification.scope !== "unknown";
    if (strongCandidates.length === 1 || firstStrongEstablishesBoundary) {
      // Once the outer strong boundary produces a recognized interpretation,
      // nested tools/, contexts/, or similar names belong to that repository.
      return {
        state: "resolved",
        root: firstStrong.root,
        relativePath: firstStrong.relativePath,
      };
    }
    return {
      state: "ambiguous",
      candidateRoots: [
        ...new Set(strongCandidates.map((candidate) => candidate.root)),
      ],
    };
  }

  const basename = segments.at(-1);
  if (
    basename === "AGENTS.md" ||
    basename === "renma.config.jsonc" ||
    basename === "renma.config.json"
  ) {
    const root = path.dirname(absolutePath);
    const relativePath = normalizeAssetRepositoryRelativePath(basename);
    if (relativePath) return { state: "resolved", root, relativePath };
  }
  return undefined;
}

function supportArtifactKind(
  directory: ReservedSkillSupportDirectory,
): ArtifactKind {
  switch (directory) {
    case "assets":
      return "asset";
    case "examples":
      return "example";
    case "profiles":
      return "profile";
    case "references":
      return "reference";
    case "scripts":
      return "script";
  }
}

function genericSupportRule(
  directory: ReservedSkillSupportDirectory,
): "generic-profile" | "generic-reference" | "generic-example" | "unknown" {
  switch (directory) {
    case "profiles":
      return "generic-profile";
    case "references":
      return "generic-reference";
    case "examples":
      return "generic-example";
    case "assets":
    case "scripts":
      return "unknown";
  }
}

function isUnderSkillRoot(relativePath: string): boolean {
  const segments = relativePath.split("/");
  return repositorySkillRootEndIndex(segments) !== undefined;
}

/** Discover and read scan artifacts according to the provided scan configuration. */
export async function discoverArtifacts(
  root: string,
  config: ScanConfig,
): Promise<{
  artifacts: Artifact[];
  diagnostics: Diagnostic[];
  discoveredPaths: ReadonlySet<string>;
  skippedPathStates: ReadonlyMap<string, RepositoryPathState>;
  blockedTraversalPaths: ReadonlySet<string>;
  traversedDirectoryPaths: ReadonlySet<string>;
  excludedSupportDirectoryPaths: ReadonlySet<string>;
}> {
  const diagnostics: Diagnostic[] = [];
  const skippedPathStates = new Map<string, RepositoryPathState>();
  const blockedTraversalPaths = new Set<string>();
  const walked = await walkRepositoryFiles(root, {
    maxDepth: config.maxDepth,
    excluded: (relativePath) => isExcluded(relativePath, config.exclude),
  });
  const excludedSupportDirectoryPaths = new Set(
    walked.excludedDirectories.filter(
      (relativePath) =>
        classifyRepositorySkillPath(relativePath)?.kind === "support",
    ),
  );
  diagnostics.push(...skillLikeLayoutDiagnostics(walked.files));
  diagnostics.push(...legacyContextRootDiagnostics(walked.files));
  diagnostics.push(
    ...walked.symlinks.map((symlinkPath) => ({
      code: DIAGNOSTIC_IDS.SUPPORT_SYMLINK_PATH,
      severity: "warning" as const,
      path: symlinkPath,
      message:
        "Skipping symbolic link; repository discovery never follows symlink targets.",
      details: { state: "symlink" },
    })),
  );
  for (const symlinkPath of walked.symlinks) {
    skippedPathStates.set(symlinkPath, "symlink");
    blockedTraversalPaths.add(symlinkPath);
  }
  for (const { path: deepPath, kind } of walked.depthLimited) {
    skippedPathStates.set(deepPath, "deep");
    if (kind === "directory" || kind === "symlink") {
      blockedTraversalPaths.add(deepPath);
    }
  }
  diagnostics.push(
    ...walked.unreadable.map(({ path: unreadablePath, error }) => ({
      severity: "error" as const,
      path: unreadablePath,
      message: `Could not safely enumerate repository path: ${error}`,
    })),
  );
  for (const { path: unreadablePath } of walked.unreadable) {
    skippedPathStates.set(unreadablePath, "unreadable");
    blockedTraversalPaths.add(unreadablePath);
  }
  const paths = new Set(
    walked.files.filter((relativePath) =>
      config.globs.some((pattern) => path.matchesGlob(relativePath, pattern)),
    ),
  );
  const discoveredPaths = new Set([
    ...paths,
    ...[...walked.files, ...walked.excludedFiles].filter((relativePath) =>
      SKILL_SUPPORT_EXISTENCE_GLOBS.some((pattern) =>
        path.matchesGlob(relativePath, pattern),
      ),
    ),
  ]);

  const candidates = [...paths]
    .filter((relativePath) => !isExcluded(relativePath, config.exclude))
    .filter(
      (relativePath) => repositoryPathDepth(relativePath) <= config.maxDepth,
    )
    .sort((a, b) => compareUtf16CodeUnits(a, b));

  const artifacts = await mapLimit(
    candidates,
    config.concurrency,
    async (relativePath) => {
      const absolutePath = path.join(root, relativePath);
      try {
        const inspected = await safeRepositoryPath(root, relativePath);
        if (inspected.state === "symlink") {
          skippedPathStates.set(relativePath, "symlink");
          blockedTraversalPaths.add(relativePath);
          diagnostics.push({
            severity: "warning",
            path: relativePath,
            message: "Skipping path reached through a symbolic link.",
          });
          return undefined;
        }
        if (inspected.state !== "present") {
          skippedPathStates.set(
            relativePath,
            inspected.state === "unreadable" ? "unreadable" : "absent",
          );
          diagnostics.push({
            severity: "error",
            path: relativePath,
            message: `Could not safely inspect file (${inspected.state}).`,
          });
          return undefined;
        }
        const info = inspected.stats;
        if (!info.isFile()) return undefined;
        if (info.size > config.maxFileSizeBytes) {
          skippedPathStates.set(relativePath, "oversize");
          diagnostics.push({
            severity: "warning",
            path: relativePath,
            message: `Skipping file larger than max_file_size_bytes (${config.maxFileSizeBytes}).`,
          });
          return undefined;
        }
        const bytes = await readFile(absolutePath);
        const contentClassification = classifyContent(bytes, relativePath);
        const content =
          contentClassification === "text" ? bytes.toString("utf8") : "";
        return {
          path: relativePath,
          absolutePath,
          kind: classifyAssetPath(relativePath).kind,
          sizeBytes: info.size,
          contentHash: `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
          contentClassification,
          markdownParserEligible:
            contentClassification === "text" &&
            isDiscoveredMarkdownPath(relativePath),
          content,
        } satisfies Artifact;
      } catch (error) {
        skippedPathStates.set(relativePath, "unreadable");
        diagnostics.push({
          severity: "error",
          path: relativePath,
          message: `Could not read file: ${errorMessage(error)}`,
        });
        return undefined;
      }
    },
  );

  return {
    artifacts: artifacts.filter(
      (artifact) => artifact !== undefined,
    ) as Artifact[],
    diagnostics,
    // Preserve existence evidence before exclusion/depth/content parsing.
    discoveredPaths,
    skippedPathStates,
    blockedTraversalPaths,
    traversedDirectoryPaths: new Set(walked.traversedDirectories),
    excludedSupportDirectoryPaths,
  };
}

export interface ExplicitArtifactInspectionResult {
  artifacts: Artifact[];
  diagnostics: Diagnostic[];
  skippedPathStates: ReadonlyMap<string, RepositoryPathState>;
  blockedTraversalPaths: ReadonlySet<string>;
}

/** Inspect only statically referenced repository files, without recursive discovery. */
export async function inspectExplicitRepositoryArtifacts(
  root: string,
  config: ScanConfig,
  candidatePaths: readonly string[],
): Promise<ExplicitArtifactInspectionResult> {
  const candidates = [
    ...new Set(
      candidatePaths
        .map(normalizeAssetRepositoryRelativePath)
        .filter((candidate): candidate is string => candidate !== undefined),
    ),
  ].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  const inspections = await mapLimit(
    candidates,
    config.concurrency,
    async (
      relativePath,
    ): Promise<{
      artifact?: Artifact;
      diagnostic?: Diagnostic;
      state?: RepositoryPathState;
      blockedPath?: string;
    }> => {
      if (isExcluded(relativePath, config.exclude)) {
        // A prose path may match an exclusion even when its directory does
        // not exist. Check only up to the first exclusion, never inside it.
        if (isRepositoryAssetPath(relativePath)) {
          let boundary = "";
          for (const segment of relativePath.split("/")) {
            boundary = boundary ? `${boundary}/${segment}` : segment;
            if (isExcluded(boundary, config.exclude)) break;
          }
          if ((await safeRepositoryPath(root, boundary)).state === "absent") {
            return { state: "absent" };
          }
        }
        return { state: "excluded" };
      }
      if (repositoryPathDepth(relativePath) > config.maxDepth) {
        return { state: "deep", blockedPath: relativePath };
      }
      const inspected = await safeRepositoryPath(root, relativePath);
      if (inspected.state === "symlink") {
        return {
          state: "symlink",
          blockedPath: inspected.boundaryPath,
          ...(inspected.boundaryPath === relativePath
            ? {
                diagnostic: {
                  code: DIAGNOSTIC_IDS.SUPPORT_SYMLINK_PATH,
                  severity: "warning" as const,
                  path: relativePath,
                  message:
                    "Skipping explicitly referenced path reached through a symbolic link; repository inspection never follows symlink targets.",
                  details: {
                    state: "symlink",
                    boundaryPath: inspected.boundaryPath,
                  },
                },
              }
            : {}),
        };
      }
      if (inspected.state === "unreadable") {
        return {
          state: "unreadable",
          blockedPath: relativePath,
          diagnostic: {
            severity: "error",
            path: relativePath,
            message: "Could not safely inspect explicitly referenced file.",
          },
        };
      }
      if (inspected.state !== "present") {
        return {
          state: inspected.state === "absent" ? "absent" : "unsupported",
        };
      }
      if (!inspected.stats.isFile()) return { state: "unsupported" };
      if (inspected.stats.size > config.maxFileSizeBytes) {
        return {
          state: "oversize",
          diagnostic: {
            severity: "warning",
            path: relativePath,
            message: `Skipping explicitly referenced file larger than max_file_size_bytes (${config.maxFileSizeBytes}).`,
          },
        };
      }
      try {
        const bytes = await readFile(inspected.absolutePath);
        const contentClassification = classifyContent(bytes, relativePath);
        return {
          artifact: {
            path: relativePath,
            absolutePath: inspected.absolutePath,
            kind: classifyAssetPath(relativePath).kind,
            sizeBytes: inspected.stats.size,
            contentHash: `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
            contentClassification,
            markdownParserEligible:
              contentClassification === "text" &&
              isDiscoveredMarkdownPath(relativePath),
            content:
              contentClassification === "text" ? bytes.toString("utf8") : "",
          },
          state: "parsed",
        };
      } catch (error) {
        return {
          state: "unreadable",
          blockedPath: relativePath,
          diagnostic: {
            severity: "error",
            path: relativePath,
            message: `Could not read explicitly referenced file: ${errorMessage(error)}`,
          },
        };
      }
    },
  );
  const skippedPathStates = new Map<string, RepositoryPathState>();
  const blockedTraversalPaths = new Set<string>();
  const artifacts: Artifact[] = [];
  const diagnostics: Diagnostic[] = [];
  for (const [index, inspection] of inspections.entries()) {
    const candidate = candidates[index]!;
    if (inspection.artifact) artifacts.push(inspection.artifact);
    if (inspection.diagnostic) diagnostics.push(inspection.diagnostic);
    if (inspection.state && inspection.state !== "parsed") {
      skippedPathStates.set(candidate, inspection.state);
    }
    if (inspection.blockedPath) {
      blockedTraversalPaths.add(inspection.blockedPath);
    }
  }
  return {
    artifacts,
    diagnostics,
    skippedPathStates,
    blockedTraversalPaths,
  };
}

const OPAQUE_EXTENSIONS = new Set([
  ".avif",
  ".bmp",
  ".eot",
  ".gif",
  ".ico",
  ".jpeg",
  ".jpg",
  ".otf",
  ".pdf",
  ".png",
  ".ttf",
  ".webp",
  ".woff",
  ".woff2",
  ".zip",
]);

/** Return whether a path has an intentionally opaque built-in asset type. */
export function isOpaqueArtifactPath(relativePath: string): boolean {
  return OPAQUE_EXTENSIONS.has(path.posix.extname(relativePath).toLowerCase());
}

export function classifyContent(
  bytes: Uint8Array,
  relativePath: string,
): "text" | "binary" {
  if (isOpaqueArtifactPath(relativePath)) return "binary";
  if (bytes.includes(0)) return "binary";
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return "text";
  } catch {
    return "binary";
  }
}

function skillLikeLayoutDiagnostics(walkedFiles: string[]): Diagnostic[] {
  const paths = new Set<string>();
  const diagnostics: Diagnostic[] = [];
  for (const relativePath of walkedFiles) {
    if (
      SKILL_LIKE_FILE_GLOBS.some((pattern) =>
        path.matchesGlob(relativePath, pattern),
      )
    ) {
      paths.add(relativePath);
    }
  }

  for (const relativePath of [...paths].sort((a, b) =>
    compareUtf16CodeUnits(a, b),
  )) {
    const reservedSupportSegment = skillSupportPathSegment(relativePath);
    if (reservedSupportSegment !== undefined) {
      diagnostics.push({
        code: DISCOVERY_LAYOUT_DIAGNOSTIC_IDS.SKILL_ENTRYPOINT_UNDER_RESERVED_SUPPORT_DIR,
        severity: "info",
        path: relativePath,
        message: `Detected a Skill-looking file inside a reserved Skill-support directory: ${relativePath}. The path segment "${reservedSupportSegment}" is reserved for skill-local support files, so this path is not a Skill entrypoint. Rename the skill directory if this file is intended to define a Renma skill.`,
        llmHint: SKILL_ENTRYPOINT_UNDER_RESERVED_SUPPORT_DIR_LLM_HINT,
        details: {
          guidanceOnly: true,
          repairRequired: false,
          reservedSupportSegment,
        },
      });
      continue;
    }

    const migrationEntrypoint =
      classifyRepositorySkillMigrationEntrypointPath(relativePath);
    if (
      migrationEntrypoint !== undefined &&
      migrationEntrypoint.kind !== "canonical"
    ) {
      diagnostics.push({
        code: DISCOVERY_LAYOUT_DIAGNOSTIC_IDS.HISTORICAL_SKILL_ENTRYPOINT,
        severity: "warning",
        path: relativePath,
        message: `Historical Skill entrypoint ${relativePath} is migration input, not an operational Skill. Run renma suggest-metadata ${relativePath} and review the proposed move to ${migrationEntrypoint.targetPath}.`,
        llmHint:
          "Use suggest-metadata for the one-way migration, review collisions and metadata changes, then apply the canonical SKILL.md path and rerun the scan.",
        details: {
          migrationOnly: true,
          targetPath: migrationEntrypoint.targetPath,
        },
      });
      continue;
    }

    if (isExplicitSkillsPath(relativePath)) continue;

    diagnostics.push({
      code: DISCOVERY_LAYOUT_DIAGNOSTIC_IDS.SKILL_LIKE_FILE_OUTSIDE_SKILLS_DIR,
      severity: "info",
      path: relativePath,
      message: `Detected a skill-like file outside an explicit skills directory: ${relativePath}. Renma only treats files under skills/** or .agents/skills/** as skill assets by default. Move this file under skills/ or .agents/skills/ if it is intended to be a Renma skill.`,
      llmHint: SKILL_LIKE_FILE_LLM_HINT,
      details: {
        guidanceOnly: true,
        repairRequired: false,
      },
    });
  }

  return diagnostics;
}

function legacyContextRootDiagnostics(walkedFiles: string[]): Diagnostic[] {
  return walkedFiles
    .filter((relativePath) => relativePath.startsWith("context/"))
    .sort((left, right) => compareUtf16CodeUnits(left, right))
    .map((relativePath) => ({
      code: DISCOVERY_LAYOUT_DIAGNOSTIC_IDS.LEGACY_CONTEXT_ROOT,
      severity: "warning" as const,
      path: relativePath,
      message: `Legacy Context path ${relativePath} is not operational in Renma v1. Move the asset under contexts/** before relying on discovery, governance, or policy checks.`,
      llmHint:
        "Move the asset from context/** to contexts/**, update references, and rerun Renma before treating it as governed.",
      details: { migrationOnly: true, canonicalRoot: "contexts" },
    }));
}

function isExplicitSkillsPath(relativePath: string): boolean {
  return normalizeRepositorySkillRelativePath(relativePath) !== undefined;
}

function skillSupportPathSegment(relativePath: string): string | undefined {
  const classified = classifyRepositorySkillPath(relativePath);
  return classified?.kind === "support" || classified?.kind === "reserved-root"
    ? classified.supportDirectory
    : undefined;
}

function isReservedSkillSupportDirectory(
  segment: string,
): segment is ReservedSkillSupportDirectory {
  return (RESERVED_SKILL_SUPPORT_DIRS as readonly string[]).includes(segment);
}

function repositorySkillRoot(segments: string[]): SkillRoot {
  const match = matchRepositorySkillRoot(segments);
  if (!match) {
    throw new Error("Expected a recognized repository Skill root.");
  }
  return match.root;
}

function repositorySkillRootEndIndex(segments: string[]): number | undefined {
  return matchRepositorySkillRoot(segments)?.endIndex;
}

function isAbsoluteLike(filePath: string): boolean {
  return filePath.startsWith("/") || /^[A-Za-z]:\//.test(filePath);
}

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  mapper: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const workers = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      while (cursor < items.length) {
        const index = cursor;
        cursor += 1;
        results[index] = await mapper(items[index] as T);
      }
    },
  );
  await Promise.all(workers);
  return results;
}

export function isExcluded(relativePath: string, excludes: string[]): boolean {
  const segments = relativePath.split("/");
  return excludes.some(
    (exclude) =>
      segments.includes(exclude) ||
      relativePath === exclude ||
      relativePath.startsWith(`${exclude}/`),
  );
}

export function repositoryPathDepth(relativePath: string): number {
  return relativePath.split("/").filter(Boolean).length;
}

function toPosix(value: string): string {
  return value.replaceAll("\\", path.posix.sep);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
