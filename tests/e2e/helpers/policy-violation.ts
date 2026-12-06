export type PolicyViolation = {
  seenBy: "page" | "report";
  directive: string;
  blocked: string;
  at: string;
};

const NETWORK_SCHEMES = new Set(["http:", "https:", "ws:", "wss:"]);

export function redactAddress(value: string): string {
  try {
    const url = new URL(value);
    return NETWORK_SCHEMES.has(url.protocol)
      ? `${url.origin}${url.pathname}`
      : url.protocol;
  } catch {
    return value.split(/[?#]/, 1)[0] ?? "";
  }
}

function originOf(value: string): string | null {
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

export function describeViolation(violation: PolicyViolation): string {
  return `${violation.seenBy}: ${violation.directive} blocked ${redactAddress(violation.blocked) || "(none)"} on ${redactAddress(violation.at) || "(unknown)"}`;
}

export function sortViolations(
  seen: readonly PolicyViolation[],
  directive: string,
  blockedOrigin: string,
) {
  const meant = seen.filter(
    (violation) =>
      violation.directive === directive &&
      originOf(violation.blocked) === blockedOrigin,
  );
  return {
    seenBy: [...new Set(meant.map((violation) => violation.seenBy))].sort(),
    others: seen.filter((violation) => !meant.includes(violation)),
  };
}
