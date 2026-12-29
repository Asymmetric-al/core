import { describe, expect, it } from "vitest";

import { matchHeaders } from "../../../../packages/api/src/admin/imports-migration/column-matcher";
import { COMMON_HEADERS } from "../../../../packages/api/src/admin/imports-migration/common-headers";
import { LABEL_WORDS } from "../../../../packages/api/src/admin/imports-migration/import-words";

const FIELDS = [
  { key: "first_name", label: "First name", kind: "text" },
  { key: "last_name", label: "Last name", kind: "text" },
  { key: "other", label: "Other name", kind: "text" },
] as const;

const HEADERS = ["Given Name", "Surname", "Other name"];

const CURRENT = {
  tenantId: "one",
  environment: "preview",
  sourceId: "list",
  kind: "people_import",
};

const SAVED = {
  ...CURRENT,
  headers: HEADERS,
  fields: ["other", "first_name", "last_name"],
};

const remembered = (field: string) => ({ field, as: "remembered" });

describe("#2565 a remembered mapping", () => {
  it("offers only the remembered choices, ahead of common and similar names", () => {
    const before = structuredClone(COMMON_HEADERS);
    expect(matchHeaders(HEADERS, FIELDS)[0]).toEqual({
      field: "first_name",
      as: "suggested",
    });
    expect(
      matchHeaders(HEADERS, FIELDS, { current: CURRENT, saved: SAVED }),
    ).toEqual([
      remembered("other"),
      remembered("first_name"),
      remembered("last_name"),
    ]);
    expect(LABEL_WORDS.remembered).toBe("Remembered");
    expect(COMMON_HEADERS).toEqual(before);
    expect(matchHeaders(HEADERS, FIELDS)[0]).toEqual({
      field: "first_name",
      as: "suggested",
    });
  });

  it.each([
    { tenantId: "two" },
    { environment: "production" },
    { sourceId: "other" },
    { kind: "gift_file" },
  ])("rejects another scope %o", (different) => {
    expect(
      matchHeaders(HEADERS, FIELDS, {
        current: { ...CURRENT, ...different },
        saved: SAVED,
      }),
    ).toEqual(matchHeaders(HEADERS, FIELDS));
  });

  it.each(
    [
      ["given Name", "Surname", "Other name"],
      ["Given Name", "Surname ", "Other name"],
      ["Given Name", "Other name", "Surname"],
      ["Given Name", "Surname", "Changed"],
      ["Given Name", "Surname"],
      [...HEADERS, "More"],
    ].map((headers) => ({ headers })),
  )(
    "matches the whole file afresh after an edit to $headers",
    ({ headers }) => {
      expect(
        matchHeaders(headers, FIELDS, { current: CURRENT, saved: SAVED }),
      ).toEqual(matchHeaders(headers, FIELDS));
    },
  );

  it("treats duplicate names as distinct positions", () => {
    const headers = ["Surname", "Surname", "Given Name"];
    expect(
      matchHeaders(headers, FIELDS, {
        current: CURRENT,
        saved: { ...SAVED, headers },
      }),
    ).toEqual([
      remembered("other"),
      remembered("first_name"),
      remembered("last_name"),
    ]);
  });

  it("never replaces an omitted or withdrawn field with a guess", () => {
    expect(
      matchHeaders(HEADERS, FIELDS, {
        current: CURRENT,
        saved: { ...SAVED, fields: [null, "retired", "last_name"] },
      }),
    ).toEqual([undefined, undefined, remembered("last_name")]);
  });

  it("keeps an unedited template on its exact keys", () => {
    const headers = FIELDS.map(({ key }) => key);
    expect(
      matchHeaders(headers, FIELDS, {
        current: CURRENT,
        saved: { ...SAVED, headers },
      }),
    ).toEqual(headers.map((field) => ({ field, as: "same_name" })));
  });
});
