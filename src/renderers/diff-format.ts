import { formatMarkdownInlineCode } from "./markdown-inline-code.js";
import { DEFAULT_QUALITY_PROFILE } from "../quality-profile.js";

export const DIFF_DETAIL_LIMIT =
  DEFAULT_QUALITY_PROFILE.presentation.topSummaryItemCap;

export function formatPolicyOverflow(total: number, indent: number): string[] {
  if (total <= DIFF_DETAIL_LIMIT) return [];
  return [
    `${" ".repeat(indent)}- ${total - DIFF_DETAIL_LIMIT} more not shown; see JSON for the full list.`,
  ];
}

export function formatSignedNumber(value: number): string {
  return value >= 0 ? `+${value}` : String(value);
}

/** Asset fields include structured ownership evidence as well as strings. */
export function formatAssetValue(value: unknown): string {
  const text =
    typeof value === "object" && value !== null ? JSON.stringify(value) : value;
  return typeof text === "string" && text
    ? formatMarkdownInlineCode(text)
    : "(none)";
}

export function formatEdge(edge: {
  source: string;
  kind: string;
  target: string;
  resolved: boolean;
}): string {
  return `- ${formatMarkdownInlineCode(edge.source)} --${edge.kind}--> ${formatMarkdownInlineCode(edge.target)} (${edge.resolved ? "resolved" : "unresolved"})`;
}
