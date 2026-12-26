export function initials(name: string) {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part.charAt(0))
      .join("")
      .toUpperCase() || "?"
  );
}

const CARD_BRAND_NAMES = new Map<string, string>([
  ["visa", "Visa"],
  ["mastercard", "Mastercard"],
  ["amex", "American Express"],
  ["discover", "Discover"],
]);

export function cardBrandName(brand: string) {
  return (
    CARD_BRAND_NAMES.get(brand.toLowerCase()) ??
    brand.charAt(0).toUpperCase() + brand.slice(1)
  );
}

const CANONICAL_HOST =
  /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/;

export function organizationGivingHref(
  host: string | null | undefined,
): string | null {
  const normalized = host?.trim().toLowerCase() ?? "";

  if (
    !normalized ||
    normalized.length > 253 ||
    !CANONICAL_HOST.test(normalized)
  ) {
    return null;
  }

  return `https://${normalized}/#support-our-ministry`;
}
