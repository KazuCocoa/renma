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

export function scanVerificationStep(): VerificationStep {
  return { text: "Run renma scan.", command: "renma scan" };
}

export function catalogVerificationSteps(): VerificationStep[] {
  return [
    scanVerificationStep(),
    {
      text: "Run renma catalog.",
      command: "renma catalog",
      expected: "Catalog output resolves relevant assets and dependencies.",
    },
  ];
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
