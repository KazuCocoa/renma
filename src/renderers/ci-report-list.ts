import { DIFF_DETAIL_LIMIT, formatPolicyOverflow } from "./diff-format.js";

export const MAX_LIST_ITEMS = DIFF_DETAIL_LIMIT;

// Limit source items before expanding multi-line details. JSON retains every item.
export function formatCiList<T>(
  items: readonly T[],
  format: (item: T) => string | string[],
  overflowIndent = 0,
): string[] {
  return [
    ...items.slice(0, MAX_LIST_ITEMS).flatMap(format),
    ...formatPolicyOverflow(items.length, overflowIndent),
  ];
}

export function formatCiListSection<T>(
  heading: string,
  items: readonly T[],
  format: (item: T) => string | string[],
): string[] {
  return [
    `### ${heading}`,
    "",
    ...(items.length ? formatCiList(items, format) : ["- None"]),
  ];
}
