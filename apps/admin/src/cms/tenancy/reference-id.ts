import type { JsonBodyValue } from "../../../lib/value-guards";

type ReferenceId = string | number;

type PopulatedReference = { readonly id: ReferenceId };

function isReferenceId(value: JsonBodyValue): value is ReferenceId {
  return typeof value === "string" || typeof value === "number";
}

function isPopulatedReference(
  value: JsonBodyValue,
): value is PopulatedReference {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    "id" in value &&
    isReferenceId(value.id)
  );
}

export function idOf(value: JsonBodyValue): string | null {
  if (isReferenceId(value)) {
    return String(value);
  }

  if (isPopulatedReference(value)) {
    return String(value.id);
  }

  return null;
}
