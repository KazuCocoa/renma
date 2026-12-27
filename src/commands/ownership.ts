import { compareUtf16CodeUnits } from "../canonical-json.js";
import { catalog } from "./catalog.js";
import type { ConfigOverrides } from "../config.js";
import {
  effectiveAssetOwner,
  type Asset,
  type AssetKind,
  type AssetStatus,
} from "../model.js";
import { formatVersionedJsonDocument } from "../report.js";
import type { Diagnostic } from "../types/diagnostics.js";
import type { AssetOwnership } from "../types/governance.js";
import { singleLine, tableText } from "../renderers/graph-format.js";
import { formatMarkdownInlineCode } from "../renderers/markdown-inline-code.js";

type OwnershipFormat = "json" | "markdown";
export const OWNERSHIP_JSON_SCHEMA_VERSION = "renma.ownership.v1" as const;

interface OwnershipKindSummary {
  kind: AssetKind;
  totalAssets: number;
  ownedAssets: number;
  unownedAssets: number;
  coveragePercent: number;
}

interface UnownedAsset {
  id: string;
  kind: AssetKind;
  sourcePath: string;
  ownership: AssetOwnership;
  status?: AssetStatus;
  statusReason?: string;
  statusChangedAt?: string;
  tags: string[];
}

interface OwnedAsset {
  id: string;
  kind: AssetKind;
  sourcePath: string;
  ownership: AssetOwnership;
  status: AssetStatus | null;
  statusReason?: string;
  statusChangedAt?: string;
  tags: string[];
}

interface OwnershipOwnerKindSummary {
  kind: AssetKind;
  totalAssets: number;
}

interface OwnershipOwnerSummary {
  owner: string;
  totalAssets: number;
  byKind: OwnershipOwnerKindSummary[];
  assets: OwnedAsset[];
}

interface OwnershipReport {
  root: string;
  configPath?: string;
  scannedFileCount: number;
  ownerFilter?: string;
  totalAssets: number;
  matchedAssets?: number;
  ownedAssets: number;
  unownedAssets: number;
  coveragePercent: number;
  byKind: OwnershipKindSummary[];
  owners: OwnershipOwnerSummary[];
  unownedAssetList?: UnownedAsset[];
  ownedAssetList?: OwnedAsset[];
  diagnostics?: Diagnostic[];
}

export async function runOwnershipCommand(
  targetPath: string,
  options: {
    format: OwnershipFormat;
    includeOwned?: boolean;
    owner?: string;
    overrides?: ConfigOverrides;
  },
): Promise<number> {
  const owner = options.owner?.trim();
  const report = await ownership(targetPath, options.overrides ?? {}, {
    includeOwned: options.includeOwned ?? false,
    ...(owner ? { owner } : {}),
  });
  process.stdout.write(
    options.format === "json"
      ? formatOwnershipJson(report)
      : formatOwnershipMarkdown(report),
  );
  return report.diagnostics?.some(
    (diagnostic) => diagnostic.severity === "error",
  )
    ? 1
    : 0;
}

export async function ownership(
  targetPath: string,
  overrides: ConfigOverrides = {},
  options: { includeOwned?: boolean; owner?: string } = {},
): Promise<OwnershipReport> {
  const result = await catalog(targetPath, overrides);
  const assets = stableAssets(result.catalog.assets);
  const ownerFilter = options.owner?.trim();
  const totalAssets = assets.length;
  const ownedAssetList: OwnedAsset[] = [];
  const unownedAssetList: UnownedAsset[] = [];
  for (const asset of assets) {
    if (hasOwner(asset)) {
      ownedAssetList.push(toOwnedAsset(asset));
    } else {
      unownedAssetList.push(toUnownedAsset(asset));
    }
  }
  const ownedAssets = ownedAssetList.length;
  const filteredOwnedAssetList = ownerFilter
    ? ownedAssetList.filter(
        (asset) => asset.ownership.effectiveOwner === ownerFilter,
      )
    : ownedAssetList;

  return {
    root: result.root,
    ...(result.configPath ? { configPath: result.configPath } : {}),
    scannedFileCount: result.scannedFileCount,
    ...(ownerFilter ? { ownerFilter } : {}),
    totalAssets,
    ...(ownerFilter ? { matchedAssets: filteredOwnedAssetList.length } : {}),
    ownedAssets,
    unownedAssets: totalAssets - ownedAssets,
    coveragePercent: percent(ownedAssets, totalAssets),
    byKind: summarizeByKind(assets),
    owners: summarizeByOwner(filteredOwnedAssetList),
    ...(ownerFilter ? {} : { unownedAssetList }),
    ...(options.includeOwned || ownerFilter
      ? { ownedAssetList: filteredOwnedAssetList }
      : {}),
    ...(result.diagnostics.length > 0
      ? { diagnostics: result.diagnostics }
      : {}),
  };
}

function formatOwnershipJson(report: OwnershipReport): string {
  return formatVersionedJsonDocument(OWNERSHIP_JSON_SCHEMA_VERSION, report);
}

export function formatOwnershipMarkdown(report: OwnershipReport): string {
  const lines = [
    "# Ownership Coverage",
    "",
    `- Root: ${report.root}`,
    ...(report.configPath ? [`- Config: ${report.configPath}`] : []),
    `- Scanned files: ${report.scannedFileCount}`,
    `- Total assets: ${report.totalAssets}`,
    `- Owned assets: ${report.ownedAssets}`,
    `- Unowned assets: ${report.unownedAssets}`,
    `- Coverage: ${report.coveragePercent}%`,
    ...(report.ownerFilter
      ? [
          `- Owner filter: ${singleLine(report.ownerFilter)}`,
          `- Matched assets: ${report.matchedAssets ?? 0}`,
        ]
      : []),
    "",
    "## By Kind",
    "",
    "| Kind | Total | Owned | Unowned | Coverage |",
    "| --- | ---: | ---: | ---: | ---: |",
    ...report.byKind.map(
      (summary) =>
        `| ${summary.kind} | ${summary.totalAssets} | ${summary.ownedAssets} | ${summary.unownedAssets} | ${summary.coveragePercent}% |`,
    ),
    "",
  ];

  if (report.ownerFilter) {
    lines.push(`## Owner: ${singleLine(report.ownerFilter)}`, "");
    const owner = report.owners.find(
      (summary) => summary.owner === report.ownerFilter,
    );
    if (!owner) {
      lines.push("(none)");
    } else {
      appendOwnershipAssets(lines, owner.assets);
    }
  } else {
    lines.push("## Owners", "");
    appendOwners(lines, report.owners);
    lines.push("", "## Unowned Assets", "");
    appendOwnershipAssets(lines, report.unownedAssetList ?? []);
  }

  if (report.ownedAssetList && !report.ownerFilter) {
    lines.push("", "## Owned Assets", "");
    appendOwnershipAssets(lines, report.ownedAssetList);
  }

  if (report.diagnostics && report.diagnostics.length > 0) {
    lines.push("", "## Diagnostics", "");
    for (const diagnostic of report.diagnostics) {
      const path = diagnostic.path ? `${diagnostic.path}: ` : "";
      lines.push(`- ${diagnostic.severity}: ${path}${diagnostic.message}`);
    }
  }

  return `${lines.join("\n")}\n`;
}

function appendOwners(lines: string[], owners: OwnershipOwnerSummary[]): void {
  if (owners.length === 0) {
    lines.push("(none)");
    return;
  }

  for (const [index, owner] of owners.entries()) {
    if (index > 0) lines.push("");
    lines.push(`### ${singleLine(owner.owner)}`, "");
    lines.push(`- Total assets: ${owner.totalAssets}`);
    lines.push("");
    lines.push("| Kind | Total |");
    lines.push("| --- | ---: |");
    for (const summary of owner.byKind) {
      lines.push(`| ${summary.kind} | ${summary.totalAssets} |`);
    }
    lines.push("");
    appendOwnershipAssets(lines, owner.assets);
  }
}

function appendOwnershipAssets(
  lines: string[],
  assets: readonly (OwnedAsset | UnownedAsset)[],
): void {
  if (assets.length === 0) {
    lines.push("(none)");
    return;
  }

  lines.push("| ID | Kind | Source | Ownership | Status | Tags |");
  lines.push("| --- | --- | --- | --- | --- | --- |");
  for (const asset of assets) {
    lines.push(
      `| ${tableText(asset.id)} | ${asset.kind} | ${tableText(asset.sourcePath)} | ${tableText(formatAssetOwnership(asset.ownership))} | ${asset.status ?? ""} | ${tableText(asset.tags.join(", "))} |`,
    );
  }
  for (const asset of assets) {
    if (!asset.ownership.candidates?.length) continue;
    lines.push(
      "",
      `Ownership evidence for ${formatMarkdownInlineCode(asset.id)} (${formatMarkdownInlineCode(asset.sourcePath)}):`,
      "",
    );
    for (const candidate of asset.ownership.candidates) {
      lines.push(
        `- Candidate owner: ${candidate.declaredOwner ? formatMarkdownInlineCode(candidate.declaredOwner) : "(undeclared)"}; source: ${formatMarkdownInlineCode(candidate.id)} (${formatMarkdownInlineCode(candidate.sourcePath)}).`,
      );
      for (const reference of candidate.references) {
        const location = `${reference.path}:L${reference.startLine}${reference.endLine !== reference.startLine ? `-L${reference.endLine}` : ""}`;
        lines.push(
          `  - Direct Markdown link: ${formatMarkdownInlineCode(location)} — ${formatMarkdownInlineCode(reference.snippet)}`,
        );
      }
    }
  }
}

function summarizeByKind(assets: Asset[]): OwnershipKindSummary[] {
  const summaries = new Map<
    AssetKind,
    { totalAssets: number; ownedAssets: number }
  >();
  for (const asset of assets) {
    const summary = summaries.get(asset.kind) ?? {
      totalAssets: 0,
      ownedAssets: 0,
    };
    summary.totalAssets += 1;
    if (hasOwner(asset)) summary.ownedAssets += 1;
    summaries.set(asset.kind, summary);
  }

  return [...summaries.entries()]
    .map(([kind, summary]) => ({
      kind,
      totalAssets: summary.totalAssets,
      ownedAssets: summary.ownedAssets,
      unownedAssets: summary.totalAssets - summary.ownedAssets,
      coveragePercent: percent(summary.ownedAssets, summary.totalAssets),
    }))
    .sort((left, right) => compareUtf16CodeUnits(left.kind, right.kind));
}

function summarizeByOwner(assets: OwnedAsset[]): OwnershipOwnerSummary[] {
  const summaries = new Map<string, OwnedAsset[]>();
  for (const asset of assets) {
    const owner = asset.ownership.effectiveOwner;
    if (!owner) continue;
    const ownerAssets = summaries.get(owner) ?? [];
    ownerAssets.push(asset);
    summaries.set(owner, ownerAssets);
  }

  return [...summaries.entries()]
    .sort(([left], [right]) => compareUtf16CodeUnits(left, right))
    .map(([owner, ownerAssets]) => ({
      owner,
      totalAssets: ownerAssets.length,
      byKind: summarizeOwnerByKind(ownerAssets),
      assets: ownerAssets,
    }));
}

function summarizeOwnerByKind(
  assets: OwnedAsset[],
): OwnershipOwnerKindSummary[] {
  const summaries = new Map<AssetKind, number>();
  for (const asset of assets) {
    summaries.set(asset.kind, (summaries.get(asset.kind) ?? 0) + 1);
  }
  return [...summaries.entries()]
    .map(([kind, totalAssets]) => ({ kind, totalAssets }))
    .sort((left, right) => compareUtf16CodeUnits(left.kind, right.kind));
}

function stableAssets(assets: Asset[]): Asset[] {
  return [...assets].sort((left, right) => {
    const byKind = compareUtf16CodeUnits(left.kind, right.kind);
    if (byKind !== 0) return byKind;
    const byPath = compareUtf16CodeUnits(left.sourcePath, right.sourcePath);
    if (byPath !== 0) return byPath;
    return compareUtf16CodeUnits(left.id, right.id);
  });
}

function toUnownedAsset(asset: Asset): UnownedAsset {
  return {
    id: asset.id,
    kind: asset.kind,
    sourcePath: asset.sourcePath,
    ownership: asset.ownership,
    ...(asset.metadata.status ? { status: asset.metadata.status } : {}),
    ...(asset.metadata.statusReason
      ? { statusReason: asset.metadata.statusReason }
      : {}),
    ...(asset.metadata.statusChangedAt
      ? { statusChangedAt: asset.metadata.statusChangedAt }
      : {}),
    tags: asset.metadata.tags,
  };
}

function toOwnedAsset(asset: Asset): OwnedAsset {
  return {
    id: asset.id,
    kind: asset.kind,
    sourcePath: asset.sourcePath,
    ownership: asset.ownership,
    status: asset.metadata.status ?? null,
    ...(asset.metadata.statusReason
      ? { statusReason: asset.metadata.statusReason }
      : {}),
    ...(asset.metadata.statusChangedAt
      ? { statusChangedAt: asset.metadata.statusChangedAt }
      : {}),
    tags: asset.metadata.tags,
  };
}

function formatAssetOwnership(ownership: AssetOwnership): string {
  if (ownership.source === "ambiguous")
    return "(owner conflict; no effective owner)";
  if (ownership.source === "unowned") return "(unowned; no declared owner)";
  const provenance =
    ownership.source === "inherited" && ownership.inheritedFrom
      ? ` from ${ownership.inheritedFrom.sourcePath}`
      : "";
  return `${ownership.effectiveOwner ?? "(unowned)"} (${ownership.source}${provenance})`;
}

function hasOwner(asset: Asset): boolean {
  return (effectiveAssetOwner(asset)?.trim().length ?? 0) > 0;
}

function percent(numerator: number, denominator: number): number {
  if (denominator === 0) return 100;
  return Number(((numerator / denominator) * 100).toFixed(2));
}
