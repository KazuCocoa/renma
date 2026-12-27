// Shared by skill authoring checks and repository quality rules.
function openingTaskClause(statements: readonly string[]): string {
  // Only the leading task clause can establish a trigger. A later clause
  // can discuss when to choose a skill without stating that condition.
  const [opening = ""] = (statements[0] ?? "").split(
    /\b(?:and|but|without|not|never)\b/iu,
    1,
  );
  return opening;
}

export function hasScopedTask(statements: readonly string[]): boolean {
  const opening = openingTaskClause(statements);
  return (
    /^(?:inspect|diagnose|review|analy[sz]e|validate|triage)\s+.+?\s+(?:when|before|after)\s+(?!this (?:skill|entrypoint)\b)\S/iu.test(
      opening,
    ) ||
    /^(?:diagnose|triage|debug)\s+.*?\b(?:failures?|errors?|issues?)\s+(?:in|on|during)\s+\S/iu.test(
      opening,
    )
  );
}

// A recommendation to use a tool is not by itself a selection boundary.
// Require both the pre-install/deploy scope and a separate live workflow.
export function hasLiveWorkflowHandoff(statements: readonly string[]): boolean {
  return (
    hasScopedTask(statements) &&
    /\bbefore (?:installation|deployment)$/iu.test(
      openingTaskClause(statements).trim(),
    ) &&
    statements.some(
      (statement) =>
        /^use live (?:[\w-]+ )?(?:inspection|diagnostics|analysis) for .+\b(?:on|in) (?:a |an |the )?running \w/iu.test(
          statement,
        ) && !/\b(?:not|never|without)\b/iu.test(statement),
    )
  );
}

export function isTaskExclusion(statement: string): boolean {
  return (
    /^exclude\s+/iu.test(statement) &&
    !/\bfrom\b/iu.test(statement) &&
    /\b(?:setup|installation|generation|authoring|tasks?|requests?|workflows?|failures?|tests?)\b/iu.test(
      statement,
    )
  );
}

export function guidanceStatements(value: string): string[] {
  return value
    .split(/(?:\r?\n|[.!?;](?:\s+|$)|,\s+(?:but|however)\s+)/iu)
    .map((statement) =>
      statement
        .trim()
        .replace(/^["'“”‘’]+|["'“”‘’]+$/gu, "")
        .trim()
        .replace(/^(?:(?:>\s*)|(?:[-*+]\s+)|(?:\d+[.)]\s+))+/u, ""),
    )
    .filter(Boolean);
}

export function normalizeInlineCodeForGuidance(value: string): string {
  return value.replace(/(`+)([^`\r\n]+)\1/gu, "$2");
}
