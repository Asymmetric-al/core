import type { ImportRowDetail, ImportRowError } from "@asym/database/types";

import { problemText } from "./import-model";

type Detail = ImportRowDetail | null;

interface NamedField {
  key: string;
  line: string | null;
  name: string;
}

const WORKER_LEVELS = "standard, sensitive, restricted, high_risk";

const ALLOWED_VALUES = new Map([
  ["kind", "worker, fund, donor, gift"],
  ["line kind", "worker, fund"],
  ["security_level", WORKER_LEVELS],
  ["restriction_class", "unrestricted, purpose_restricted"],
  ["type", "individual, church, foundation, organization"],
]);

const FORMATS = new Map([
  [
    "external_id",
    "can have only letters, numbers, dashes and underscores, up to 100",
  ],
  ["gift_date", "must be a real date, written like 2026-05-31"],
  ["currency", "must be three lowercase letters, such as usd"],
]);

function namedField(field: string | undefined): NamedField | null {
  if (!field) {
    return null;
  }

  const [, line, key] = /^lines\.(\d+)(?:\.(.+))?$/.exec(field) ?? [];

  if (!line) {
    return { key: field, line: null, name: `"${field}"` };
  }

  return key
    ? { key, line, name: `"${key}" on line ${line}` }
    : { key: "", line, name: `Line ${line}` };
}

function wrongType({ key, name }: NamedField): string {
  if (key === "") {
    return `${name} must be a JSON object.`;
  }

  if (key === "is_anonymous") {
    return `${name} must be true or false.`;
  }

  return key === "lines"
    ? `${name} must be a list.`
    : `${name} must be text in quotation marks.`;
}

function mustBeOneOf({ key, line, name }: NamedField): string | null {
  const allowed = ALLOWED_VALUES.get(
    line !== null && key === "kind" ? "line kind" : key,
  );

  return allowed ? `${name} must be one of: ${allowed}.` : null;
}

function mustHaveFormat({ key, name }: NamedField): string | null {
  const format = FORMATS.get(key);

  return format ? `${name} ${format}.` : null;
}

const FIELD_PROBLEMS = new Map<string, (field: NamedField) => string | null>([
  [
    "unknown_field",
    ({ name }) =>
      `${name} has a field Core doesn't know. A line can have only "kind", "target_ref" and "amount".`,
  ],
  ["missing", ({ name }) => `${name} is missing.`],
  ["wrong_type", wrongType],
  ["not_allowed", mustBeOneOf],
  ["format", mustHaveFormat],
  ["characters", ({ name }) => `${name} has characters that can't be used.`],
  ["count", () => "A gift needs between 1 and 20 lines."],
  [
    "amount_format",
    ({ name }) =>
      `${name} must be a whole number of the smallest currency unit, such as cents, above zero.`,
  ],
]);

const UNNAMED_FIELD_PROBLEMS = new Map([
  [
    "unknown_field",
    "This row has a field Core doesn't know for this kind of record. Remove it.",
  ],
  ["wrong_type", "This row must be one JSON object."],
]);

function fieldProblem(detail: Detail): string | null {
  const reason = detail?.reason ?? "";
  const field = namedField(detail?.field);

  return (
    (field
      ? FIELD_PROBLEMS.get(reason)?.(field)
      : UNNAMED_FIELD_PROBLEMS.get(reason)) ?? null
  );
}

function sourceProblem(detail: Detail, source: string | null): string | null {
  return detail?.reason === "other_source" && source
    ? `"source" must be "${source}", the source of this import.`
    : null;
}

function nameProblem(detail: Detail): string {
  const name = namedField(detail?.field)?.name ?? "The name";
  const fundLimit = detail?.field === "name" ? ", or up to 160 for a fund" : "";

  return `${name} must have between 1 and 200 characters${fundLimit}.`;
}

function targetProblem(detail: Detail): string {
  const field = namedField(detail?.field);

  if (field?.key === "external_id") {
    return "This record was imported before, but it isn't active in Core any more.";
  }

  if (field?.key === "donor_ref") {
    return "This gift's donor isn't earlier in this file or active in Core.";
  }

  const line = field?.line ? `Line ${field.line}` : "This gift";

  return `${line} names a worker or fund that isn't earlier in this file or can't take gifts in Core.`;
}

const ROW_PROBLEMS = new Map<
  string,
  (detail: Detail, source: string | null) => string
>([
  [
    "invalid_row",
    (detail, source) =>
      sourceProblem(detail, source) ??
      fieldProblem(detail) ??
      "This row has a field that can't be used as it is.",
  ],
  [
    "invalid_json",
    () =>
      "This row isn't valid JSON. Check for a missing bracket, comma or quotation mark.",
  ],
  [
    "duplicate_field",
    (detail) =>
      `${namedField(detail?.field)?.name ?? "A field"} appears more than once in this row.`,
  ],
  ["row_too_large", () => "This row is larger than 16,384 bytes."],
  [
    "row_too_large_remaining_rows_unchecked",
    () =>
      "This row is too large to read, so the rows after it weren't checked.",
  ],
  [
    "truncated_row",
    () => "The last row has no line break after it, so it may be cut off.",
  ],
  [
    "wrong_order",
    () => "Put rows in this order: workers, funds, donors, gifts.",
  ],
  ["duplicate_id", () => "An earlier row in this file already uses this ID."],
  [
    "binding_conflict",
    () =>
      "An earlier import used this ID for a record with other details, or one that has since been archived. Give a new record a new ID.",
  ],
  [
    "identifier_conflict",
    () =>
      "Another record in Core already has this ID. Give a new record a new ID.",
  ],
  ["invalid_name", nameProblem],
  [
    "fund_text_invalid_characters",
    () => `"name" has characters that can't be used.`,
  ],
  [
    "invalid_entity",
    (detail) =>
      detail?.reason === "missing"
        ? 'Add "legal_entity_id". It can be left out only when your organization has exactly one legal entity.'
        : "Your organization has no legal entity with this ID.",
  ],
  [
    "invalid_worker",
    () =>
      `"security_level" must be one of: ${WORKER_LEVELS}, and "alias" must be text.`,
  ],
  [
    "distinct_alias_required",
    () =>
      "A restricted or high-risk worker needs a public alias that doesn't repeat the legal name.",
  ],
  [
    "invalid_restriction",
    () =>
      `"restriction_class" must be one of: ${ALLOWED_VALUES.get("restriction_class")}.`,
  ],
  [
    "invalid_donor_type",
    () => `"type" must be one of: ${ALLOWED_VALUES.get("type")}.`,
  ],
  ["invalid_email", () => "This isn't a complete email address."],
  [
    "email_conflict",
    () => "Another donor in this file or in Core already uses this email.",
  ],
  [
    "invalid_gift",
    (detail) =>
      fieldProblem(detail) ??
      "This gift's amount, date, currency or lines can't be used as they are.",
  ],
  [
    "invalid_allocation",
    (detail) =>
      fieldProblem(detail) ??
      "One of this gift's lines has a kind or an amount that can't be used.",
  ],
  [
    "invalid_reference",
    (detail) =>
      `${namedField(detail?.field)?.name ?? "A reference"} must be ext: and an ID from your files, or core: and a Core ID.`,
  ],
  ["target_unavailable", targetProblem],
  [
    "entity_mismatch",
    (detail) =>
      detail?.field === "legal_entity_id"
        ? "This record belongs to another legal entity in Core."
        : "This gift's lines belong to different legal entities. Split it into one gift for each.",
  ],
  [
    "allocation_sum",
    (detail) =>
      detail?.total && detail.value
        ? `The lines add up to ${detail.total}, but the gift amount is ${detail.value}.`
        : "The lines don't add up to the gift amount.",
  ],
  [
    "currency_mismatch",
    () => "This gift's currency isn't the legal entity's currency.",
  ],
  [
    "gift_date_in_future",
    () =>
      "This gift is dated after today where the legal entity is based. Correct the date, or leave the gift out until that day.",
  ],
]);

const HELD_BACK_REASONS = new Set([
  "already_imported",
  "amount_format",
  "characters",
  "entity_currency",
  "format",
  "in_use",
  "length",
  "needs_other_name",
  "not_allowed",
  "not_found",
  "other_source",
  "repeated",
  "unknown_field",
  "wrong_type",
]);

export function rowProblem(
  { code, detail }: ImportRowError,
  source: string | null,
): string {
  return ROW_PROBLEMS.get(code)?.(detail, source) ?? problemText(code);
}

export function rowValue({ detail }: ImportRowError) {
  const shown =
    detail?.reason === "lines_differ" ? null : (detail?.value ?? null);

  return {
    shown,
    hidden: shown === null && HELD_BACK_REASONS.has(detail?.reason ?? ""),
  };
}
