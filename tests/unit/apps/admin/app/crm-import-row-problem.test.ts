import { describe, expect, it } from "vitest";

import {
  rowProblem,
  rowValue,
} from "../../../../../apps/admin/app/(app)/crm/imports/import-row-problem";

import type { ImportRowDetail } from "@asym/database/types";

type Case = [code: string, detail: ImportRowDetail | null, sentence: string];

const explained: Case[] = [
  [
    "invalid_row",
    { field: "source", reason: "other_source", value: "another-crm" },
    '"source" must be "old-crm", the source of this import.',
  ],
  [
    "invalid_row",
    { field: "external_id", reason: "format" },
    '"external_id" can have only letters, numbers, dashes and underscores, up to 100.',
  ],
  [
    "invalid_row",
    { field: "phone", reason: "unknown_field" },
    '"phone" isn\'t a field this kind of record can have. Remove it.',
  ],
  [
    "invalid_row",
    { field: "lines.2.note", reason: "unknown_field" },
    '"note" on line 2 isn\'t a field this kind of record can have. Remove it.',
  ],
  [
    "invalid_row",
    { reason: "unknown_field" },
    "This row has a field this kind of record can't have. Remove it.",
  ],
  [
    "invalid_row",
    { field: "gift_date", reason: "missing" },
    '"gift_date" is missing.',
  ],
  [
    "invalid_row",
    { field: "lines.1.amount", reason: "missing" },
    '"amount" on line 1 is missing.',
  ],
  [
    "invalid_row",
    { field: "kind", reason: "not_allowed", value: "person" },
    '"kind" must be one of: worker, fund, donor, gift.',
  ],
  [
    "invalid_row",
    { field: "lines.3.kind", reason: "not_allowed", value: "donor" },
    '"kind" on line 3 must be one of: worker, fund.',
  ],
  [
    "invalid_row",
    { field: "security_level", reason: "not_allowed" },
    '"security_level" must be one of: standard, sensitive, restricted, high_risk.',
  ],
  [
    "invalid_row",
    { field: "is_anonymous", reason: "wrong_type" },
    '"is_anonymous" must be true or false.',
  ],
  [
    "invalid_row",
    { field: "amount", reason: "wrong_type" },
    '"amount" must be text in quotation marks.',
  ],
  [
    "invalid_row",
    { field: "lines", reason: "wrong_type" },
    '"lines" must be a list.',
  ],
  [
    "invalid_row",
    { field: "lines.2", reason: "wrong_type" },
    "Line 2 must be a JSON object.",
  ],
  [
    "invalid_row",
    { reason: "wrong_type" },
    "This row must be one JSON object.",
  ],
  [
    "invalid_row",
    { field: "name", reason: "characters" },
    '"name" has characters that can\'t be used.',
  ],
  [
    "invalid_row",
    { field: "lines", reason: "count" },
    "A gift needs between 1 and 20 lines.",
  ],
  [
    "invalid_json",
    null,
    "This row isn't valid JSON. Check for a missing bracket, comma or quotation mark.",
  ],
  [
    "duplicate_field",
    { field: "email", reason: "repeated" },
    '"email" appears more than once in this row.',
  ],
  ["row_too_large", null, "This row is larger than 16,384 bytes."],
  [
    "row_too_large_remaining_rows_unchecked",
    null,
    "This row is too large to read, so the rows after it weren't checked.",
  ],
  [
    "truncated_row",
    null,
    "The last row has no line break after it, so it may be cut off.",
  ],
  [
    "wrong_order",
    { field: "kind", reason: "order", value: "donor" },
    "Put rows in this order: workers, funds, donors, gifts.",
  ],
  [
    "duplicate_id",
    { field: "external_id", reason: "repeated", value: "e1" },
    "An earlier row in this file already uses this ID.",
  ],
  [
    "binding_conflict",
    { field: "external_id", reason: "already_imported", value: "e1" },
    "An earlier import used this ID for a record with other details, or one that has since been archived. Give a new record a new ID.",
  ],
  [
    "identifier_conflict",
    { field: "external_id", reason: "already_imported", value: "e1" },
    "Another record in Core already has this ID. Give a new record a new ID.",
  ],
  [
    "invalid_name",
    { field: "name", reason: "length" },
    '"name" must have between 1 and 200 characters, or up to 160 for a fund.',
  ],
  [
    "invalid_name",
    { field: "legal_name", reason: "length" },
    '"legal_name" must have between 1 and 200 characters.',
  ],
  [
    "invalid_name",
    { field: "alias", reason: "length" },
    '"alias" must have between 1 and 200 characters.',
  ],
  [
    "fund_text_invalid_characters",
    { field: "name", reason: "characters" },
    '"name" has characters that can\'t be used.',
  ],
  [
    "invalid_entity",
    { field: "legal_entity_id", reason: "missing" },
    'Add "legal_entity_id". Your organization has more than one legal entity.',
  ],
  [
    "invalid_entity",
    { field: "legal_entity_id", reason: "not_found" },
    "Your organization has no legal entity with this ID.",
  ],
  [
    "invalid_worker",
    { field: "security_level", reason: "not_allowed" },
    '"security_level" must be one of: standard, sensitive, restricted, high_risk, and "alias" must be text.',
  ],
  [
    "distinct_alias_required",
    { field: "alias", reason: "needs_other_name" },
    "A restricted or high-risk worker needs a public alias that doesn't repeat the legal name.",
  ],
  [
    "invalid_restriction",
    { field: "restriction_class", reason: "not_allowed", value: "general" },
    '"restriction_class" must be one of: unrestricted, purpose_restricted.',
  ],
  [
    "invalid_donor_type",
    { field: "type", reason: "not_allowed", value: "household" },
    '"type" must be one of: individual, church, foundation, organization.',
  ],
  [
    "invalid_email",
    { field: "email", reason: "format" },
    "This isn't a complete email address.",
  ],
  [
    "email_conflict",
    { field: "email", reason: "in_use" },
    "Another donor in this file or in Core already uses this email.",
  ],
  [
    "invalid_gift",
    { field: "amount", reason: "amount_format", value: "-500" },
    '"amount" must be a whole number of the smallest currency unit, such as cents, above zero.',
  ],
  [
    "invalid_gift",
    { field: "gift_date", reason: "format", value: "05/01/2026" },
    '"gift_date" must be a real date, written like 2026-05-31.',
  ],
  [
    "invalid_gift",
    { field: "currency", reason: "format", value: "USD" },
    '"currency" must be three lowercase letters, such as usd.',
  ],
  [
    "invalid_allocation",
    { field: "lines.2.amount", reason: "amount_format", value: "0" },
    '"amount" on line 2 must be a whole number of the smallest currency unit, such as cents, above zero.',
  ],
  [
    "invalid_reference",
    { field: "donor_ref", reason: "format" },
    '"donor_ref" must be ext: and an ID from your files, or core: and a Core ID.',
  ],
  [
    "target_unavailable",
    { field: "donor_ref", reason: "not_found", value: "ext:nobody" },
    "This gift's donor isn't earlier in this file or active in Core.",
  ],
  [
    "target_unavailable",
    { field: "lines.2.target_ref", reason: "not_found", value: "ext:f9" },
    "Line 2 names a worker or fund that isn't earlier in this file or can't take gifts in Core.",
  ],
  [
    "target_unavailable",
    { field: "external_id", reason: "not_found", value: "f1" },
    "This record was imported before, but it isn't active in Core any more.",
  ],
  [
    "entity_mismatch",
    { field: "lines", reason: "entities_differ" },
    "This gift's lines belong to different legal entities. Split it into one gift for each.",
  ],
  [
    "entity_mismatch",
    { field: "legal_entity_id", reason: "entities_differ" },
    "This record belongs to another legal entity in Core.",
  ],
  [
    "allocation_sum",
    { field: "amount", reason: "lines_differ", value: "1000", total: "900" },
    "The lines add up to 900, but the gift amount is 1000.",
  ],
  [
    "currency_mismatch",
    { field: "currency", reason: "entity_currency", value: "eur" },
    "This gift's currency isn't the legal entity's currency.",
  ],
  [
    "gift_date_in_future",
    { field: "gift_date", reason: "future", value: "2099-01-01" },
    "This gift is dated after today where the legal entity is based. Correct the date, or leave the gift out until that day.",
  ],
];

const codes = [...new Set(explained.map(([code]) => code))];

describe("AL-2671 FR-73: what is wrong with a rejected row, in words", () => {
  it.each(explained)("explains %s %j", (code, detail, sentence) => {
    expect(rowProblem({ row_no: 7, code, detail }, "old-crm")).toBe(sentence);
  });

  it.each(codes)(
    "still says something useful about %s without its explanation",
    (code) => {
      const sentence = rowProblem({ row_no: 7, code, detail: null }, null);

      expect(sentence).toMatch(/^[A-Z"].*\.$/);
      expect(sentence).not.toMatch(/undefined|null/);
    },
  );

  it("never says error, and never names a line by its path", () => {
    for (const [code, detail] of explained) {
      const sentence = rowProblem({ row_no: 7, code, detail }, "old-crm");

      expect(sentence).not.toMatch(/error/i);
      expect(sentence).not.toMatch(/lines\.\d/);
      expect(sentence).not.toContain(code);
    }
  });

  it("falls back to the code's own words when a later release sends one it doesn't know", () => {
    expect(
      rowProblem({ row_no: 7, code: "gift_target_missing", detail: null }, "x"),
    ).toBe("gift target missing");
    expect(
      rowProblem(
        {
          row_no: 7,
          code: "invalid_row",
          detail: { field: "name", reason: "something_new" },
        },
        "x",
      ),
    ).toBe("This row has a field that can't be used as it is.");
  });

  it("shows the value from the file, or says to look there when it is held back", () => {
    const value = (code: string, detail: ImportRowDetail | null) =>
      rowValue({ row_no: 7, code, detail });

    expect(
      value("invalid_gift", {
        field: "amount",
        reason: "amount_format",
        value: "-500",
      }),
    ).toEqual({ shown: "-500", hidden: false });
    expect(
      value("invalid_email", { field: "email", reason: "format" }),
    ).toEqual({ shown: null, hidden: true });
    expect(
      value("invalid_row", { field: "phone", reason: "unknown_field" }),
    ).toEqual({ shown: null, hidden: false });
    expect(
      value("allocation_sum", {
        field: "amount",
        reason: "lines_differ",
        value: "1000",
        total: "900",
      }),
    ).toEqual({ shown: null, hidden: false });
    expect(value("invalid_json", null)).toEqual({ shown: null, hidden: false });
  });
});
