import { DIFF_DETAIL_LIMIT, formatPolicyOverflow } from "./diff-format.js";

export const MAX_LIST_ITEMS = DIFF_DETAIL_LIMIT;

export function formatOverflow(length: number): string[] {
  return formatPolicyOverflow(length, 0);
}
