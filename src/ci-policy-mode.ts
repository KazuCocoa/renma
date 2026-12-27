export type CiPolicyMode = "off" | "warn" | "fail";

const MODE_RANK: Record<CiPolicyMode, number> = {
  off: 0,
  warn: 1,
  fail: 2,
};

// Policy evaluators compose these operations independently. Matching evidence,
// reporting mode changes, and retaining disabled-policy evidence stay local.

/** Select the stricter archived endpoint so the target cannot disable review. */
export function stricterCiMode(
  from: CiPolicyMode,
  to: CiPolicyMode,
): CiPolicyMode {
  return MODE_RANK[from] >= MODE_RANK[to] ? from : to;
}

export interface CiModeEndpoints {
  from: CiPolicyMode;
  to: CiPolicyMode;
}

export interface CiModeTransition extends CiModeEndpoints {
  direction: "unchanged" | "weakening" | "tightening";
}

export function effectiveCiMode({ from, to }: CiModeEndpoints): CiPolicyMode {
  return stricterCiMode(from, to);
}

export function ciModeTransition(
  configured: CiModeEndpoints,
): CiModeTransition {
  const { from, to } = configured;
  const direction =
    from === to
      ? "unchanged"
      : MODE_RANK[from] > MODE_RANK[to]
        ? "weakening"
        : "tightening";
  return { ...configured, direction };
}

export function ciPolicyOutcome(
  effective: CiPolicyMode,
  matchCount: number,
): "pass" | "warn" | "fail" {
  return effective === "off" || matchCount === 0 ? "pass" : effective;
}
