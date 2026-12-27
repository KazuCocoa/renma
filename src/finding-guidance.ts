import type {
  RepairConstraint,
  VerificationStep,
} from "./types/diagnostics.js";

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
