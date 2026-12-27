import type {
  RepairConstraint,
  VerificationStep,
} from "./types/diagnostics.js";

export function mustNotChange(text: string): RepairConstraint {
  return { kind: "must_not_change", text };
}

export function mustPreserve(text: string): RepairConstraint {
  return { kind: "must_preserve", text };
}

export function allowedChange(text: string): RepairConstraint {
  return { kind: "allowed_change", text };
}

export function requiresHumanDecision(text: string): RepairConstraint {
  return { kind: "requires_human_decision", text };
}

export function scanVerificationSteps(
  ...steps: (string | VerificationStep)[]
): VerificationStep[] {
  return [
    { text: "Run renma scan.", command: "renma scan" },
    ...steps.map((step) => (typeof step === "string" ? { text: step } : step)),
  ];
}

export function catalogVerificationSteps(
  ...steps: (string | VerificationStep)[]
): VerificationStep[] {
  return scanVerificationSteps(
    {
      text: "Run renma catalog.",
      command: "renma catalog",
      expected: "Catalog output resolves relevant assets and dependencies.",
    },
    ...steps,
  );
}

/** A consumer can edit a finding without changing the rule or later findings. */
export function copyFindingGuidance(
  constraints: readonly RepairConstraint[],
  steps: readonly VerificationStep[],
) {
  return {
    repairConstraints: constraints.map((constraint) => ({ ...constraint })),
    verificationSteps: steps.map((step) => ({ ...step })),
  };
}
