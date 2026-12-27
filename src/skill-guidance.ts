// Shared by skill authoring checks and repository quality rules.
export function hasScopedTask(description: string): boolean {
  // Only the leading task clause can establish a trigger. A later clause
  // can discuss when to choose a skill without stating that condition.
  const [opening = ""] = (guidanceStatements(description)[0] ?? "").split(
    /\b(?:and|but|without|not|never)\b/iu,
    1,
  );
  return (
    /^(?:inspect|diagnose|review|analy[sz]e|validate|triage)\s+.+?\s+(?:when|before|after)\s+(?!this (?:skill|entrypoint)\b)\S/iu.test(
      opening,
    ) ||
    /^(?:diagnose|triage|debug)\s+.*?\b(?:failures?|errors?|issues?)\s+(?:in|on|during)\s+\S/iu.test(
      opening,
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
