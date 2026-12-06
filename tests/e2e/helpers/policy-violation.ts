export type PolicyViolation = {
  seenBy: "page" | "report";
  directive: string;
  blocked: string;
  at: string;
};

export function describeViolation(violation: PolicyViolation): string {
  return `${violation.seenBy}: ${violation.directive} blocked ${violation.blocked || "(none)"} on ${violation.at || "(unknown)"}`;
}

export function sortViolations(
  seen: readonly PolicyViolation[],
  directive: string,
  _blockedOrigin: string,
) {
  const meant = seen.filter((violation) => violation.directive === directive);
  return {
    seenBy: [...new Set(meant.map((violation) => violation.seenBy))].sort(),
    others: seen.filter((violation) => !meant.includes(violation)),
  };
}
