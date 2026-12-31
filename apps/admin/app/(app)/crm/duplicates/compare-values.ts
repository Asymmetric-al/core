import type {
  DuplicateAddress,
  DuplicatePairDetail,
} from "@asym/database/types";
import { normalizeSafetyText } from "@asym/lib/search-text";
import { formatDuplicateAddressLines } from "./duplicates-shared";

export interface CurrencyTotalInput {
  currency?: string | null;
  lifetimeCents: number;
}

export type FieldComparisonStatus =
  | "differs"
  | "shared_phone"
  | "one_sided"
  | "same_written_differently"
  | "matches"
  | "empty";

export type PhoneKindLabel = "Phone" | "Mobile" | "Work";

export interface PhoneEntry {
  kind: PhoneKindLabel;
  value: string;
  normalized: string | null;
  shared: boolean;
}

export interface PhoneComparison {
  status: FieldComparisonStatus;
  left: PhoneEntry[];
  right: PhoneEntry[];
  sharedCount: number;
}

export function foldSearchText(value: string | null | undefined): string {
  return normalizeSafetyText(value ?? "")
    .normalize("NFKC")
    .toLowerCase();
}

export function matchExplanation(
  pair: DuplicatePairDetail,
  field: string,
  status: FieldComparisonStatus,
): string | null {
  if (status !== "differs" && status !== "one_sided") {
    return null;
  }

  if (field === "email" && pair.reasons.includes("Same email")) {
    return "The same email was given for both records. Only one record can hold it.";
  }

  if (field === "name" && pair.reasons.includes("Same name")) {
    return "Matched on a legal name or another name on file.";
  }

  if (field === "address" && pair.reasons.includes("Same address")) {
    const street = foldSearchText(pair.left.address?.street);
    const zip = foldSearchText(pair.left.address?.zip);

    if (
      street &&
      zip &&
      street === foldSearchText(pair.right.address?.street) &&
      zip === foldSearchText(pair.right.address?.zip)
    ) {
      return "Same street and postal code";
    }
  }

  return null;
}

export function normalizeWebsite(value: string | null | undefined): string {
  const trimmed = (value ?? "").trim();

  if (!trimmed) {
    return "";
  }

  return trimmed
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/\/$/, "");
}

export function normalizePhoneKey(
  value: string | null | undefined,
): string | null {
  const digits = (value ?? "").replaceAll(/\D/g, "");

  if (!digits) {
    return null;
  }

  if (digits.length === 10) {
    return `+1${digits}`;
  }

  return `+${digits}`;
}

function compareNormalizedText(
  left: string | null | undefined,
  right: string | null | undefined,
  normalize: (value: string) => string,
): FieldComparisonStatus {
  const leftDisplay = (left ?? "").trim();
  const rightDisplay = (right ?? "").trim();

  if (!leftDisplay && !rightDisplay) {
    return "empty";
  }

  if (!leftDisplay || !rightDisplay) {
    return "one_sided";
  }

  if (leftDisplay === rightDisplay) {
    return "matches";
  }

  if (normalize(leftDisplay) === normalize(rightDisplay)) {
    return "same_written_differently";
  }

  return "differs";
}

export function compareNames(
  left: string | null | undefined,
  right: string | null | undefined,
): FieldComparisonStatus {
  return compareNormalizedText(left, right, foldSearchText);
}

export function compareEmails(
  left: string | null | undefined,
  right: string | null | undefined,
): FieldComparisonStatus {
  return compareNormalizedText(left, right, (value) => value.toLowerCase());
}

export function compareWebsites(
  left: string | null | undefined,
  right: string | null | undefined,
): FieldComparisonStatus {
  return compareNormalizedText(left, right, normalizeWebsite);
}

export function compareAddresses(
  left: DuplicateAddress,
  right: DuplicateAddress,
): FieldComparisonStatus {
  const leftLines = formatDuplicateAddressLines(left).map((line) =>
    line.trim(),
  );

  const rightLines = formatDuplicateAddressLines(right).map((line) =>
    line.trim(),
  );

  if (leftLines.length === 0 && rightLines.length === 0) {
    return "empty";
  }

  if (leftLines.length === 0 || rightLines.length === 0) {
    return "one_sided";
  }

  if (leftLines.length !== rightLines.length) {
    return "differs";
  }

  if (leftLines.every((line, index) => line === rightLines[index])) {
    return "matches";
  }

  if (
    leftLines.every(
      (line, index) =>
        foldSearchText(line) === foldSearchText(rightLines[index]),
    )
  ) {
    return "same_written_differently";
  }

  return "differs";
}

interface PhoneFields {
  phone: string | null;
  mobile: string | null;
  workPhone: string | null;
}

function collectPhones(side: PhoneFields): Omit<PhoneEntry, "shared">[] {
  const items: Omit<PhoneEntry, "shared">[] = [];

  const candidates: readonly [PhoneKindLabel, string | null][] = [
    ["Phone", side.phone],
    ["Mobile", side.mobile],
    ["Work", side.workPhone],
  ];

  for (const [kind, raw] of candidates) {
    const value = raw?.trim();

    if (value) {
      items.push({
        kind,
        value,
        normalized: normalizePhoneKey(value),
      });
    }
  }

  return items;
}

export function comparePhoneSets(
  leftSide: PhoneFields,
  rightSide: PhoneFields,
): PhoneComparison {
  const leftRaw = collectPhones(leftSide);
  const rightRaw = collectPhones(rightSide);

  const leftKeys = new Set(
    leftRaw
      .map((item) => item.normalized)
      .filter((key): key is string => key !== null),
  );

  const rightKeys = new Set(
    rightRaw
      .map((item) => item.normalized)
      .filter((key): key is string => key !== null),
  );

  const sharedKeys = new Set<string>();

  for (const key of leftKeys) {
    if (rightKeys.has(key)) {
      sharedKeys.add(key);
    }
  }

  const left: PhoneEntry[] = leftRaw.map((item) => ({
    ...item,
    shared: item.normalized !== null && sharedKeys.has(item.normalized),
  }));

  const right: PhoneEntry[] = rightRaw.map((item) => ({
    ...item,
    shared: item.normalized !== null && sharedKeys.has(item.normalized),
  }));

  const sharedCount = sharedKeys.size;

  if (left.length === 0 && right.length === 0) {
    return { status: "empty", left, right, sharedCount };
  }

  if (left.length === 0 || right.length === 0) {
    return { status: "one_sided", left, right, sharedCount };
  }

  if (
    left.length === right.length &&
    left.every(
      (item, index) =>
        item.kind === right[index]?.kind && item.value === right[index]?.value,
    )
  ) {
    return { status: "matches", left, right, sharedCount };
  }

  if (
    sharedCount > 0 &&
    left.every((item) => item.shared) &&
    right.every((item) => item.shared)
  ) {
    return { status: "same_written_differently", left, right, sharedCount };
  }

  if (sharedCount > 0) {
    return { status: "shared_phone", left, right, sharedCount };
  }

  return { status: "differs", left, right, sharedCount };
}

export function compareSimpleValues(
  left: string | null | undefined,
  right: string | null | undefined,
): FieldComparisonStatus {
  const leftValue = (left ?? "").trim();
  const rightValue = (right ?? "").trim();

  if (!leftValue && !rightValue) {
    return "empty";
  }

  if (!leftValue || !rightValue) {
    return "one_sided";
  }

  return leftValue === rightValue ? "matches" : "differs";
}

function serializeTotals(totals: readonly CurrencyTotalInput[]): string {
  return totals
    .map((item) => ({
      currency: (item.currency ?? "USD").trim().toUpperCase() || "USD",
      lifetimeCents: item.lifetimeCents,
    }))
    .sort((a, b) => a.currency.localeCompare(b.currency))
    .map((item) => `${item.currency}:${item.lifetimeCents}`)
    .join("|");
}

export function compareTotalsByCurrency(
  left: readonly CurrencyTotalInput[],
  right: readonly CurrencyTotalInput[],
): FieldComparisonStatus {
  if (left.length === 0 && right.length === 0) {
    return "empty";
  }

  if (left.length === 0 || right.length === 0) {
    return "one_sided";
  }

  return serializeTotals(left) === serializeTotals(right)
    ? "matches"
    : "differs";
}

export function isDifferenceStatus(status: FieldComparisonStatus): boolean {
  return (
    status === "differs" || status === "shared_phone" || status === "one_sided"
  );
}

export function comparisonStatusLabel(
  status: FieldComparisonStatus,
  sharedPhoneCount = 1,
): string {
  switch (status) {
    case "differs": {
      return "Differs";
    }

    case "shared_phone": {
      return sharedPhoneCount === 1
        ? "One number in common"
        : `${sharedPhoneCount} numbers in common`;
    }

    case "one_sided": {
      return "Only one has it";
    }

    case "same_written_differently": {
      return "Same, written differently";
    }

    case "matches": {
      return "Matches";
    }

    case "empty": {
      return "Not filled in";
    }

    default: {
      return "Not filled in";
    }
  }
}
