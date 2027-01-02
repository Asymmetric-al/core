import type { SensitivityCategory } from "../field-policies/taxonomy";

export const SECURITY_LEVELS = [
  "standard",
  "sensitive",
  "restricted",
  "high_risk",
] as const;

export type SecurityLevel = (typeof SECURITY_LEVELS)[number];

export type SecurityLevelFact = string | null | undefined;

const STRICTEST: SecurityLevel = "high_risk";

const CATEGORIES: Readonly<Record<SensitivityCategory, SensitivityCategory>> =
  Object.freeze({
    public: "public",
    contact: "contact",
    internal: "internal",
    financial: "financial",
    care: "care",
    security: "security",
  });

export function readSecurityLevel(level: SecurityLevelFact): SecurityLevel {
  return SECURITY_LEVELS.find((known) => known === level) ?? STRICTEST;
}

export function securityLevelRank(level: SecurityLevelFact): number {
  return SECURITY_LEVELS.indexOf(readSecurityLevel(level));
}

export function strictestSecurityLevel(
  ...levels: readonly SecurityLevelFact[]
): SecurityLevel {
  const strictest = Math.max(...levels.map(securityLevelRank));

  return SECURITY_LEVELS[strictest] ?? STRICTEST;
}

export function isIdentityProtected(level: SecurityLevelFact): boolean {
  return securityLevelRank(level) >= securityLevelRank("restricted");
}

function isCategory(
  category: string | null | undefined,
): category is SensitivityCategory {
  return (
    category !== null &&
    category !== undefined &&
    Object.hasOwn(CATEGORIES, category)
  );
}

export function effectiveSensitivity(
  category: string | null | undefined,
  level: SecurityLevelFact,
): SensitivityCategory {
  if (!isCategory(category)) {
    return "security";
  }

  return isIdentityProtected(level) && category !== "care"
    ? "security"
    : CATEGORIES[category];
}
