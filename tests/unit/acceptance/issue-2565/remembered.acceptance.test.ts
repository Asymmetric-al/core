import { describe, expect, it } from "vitest";

import { matchHeaders } from "../../../../packages/api/src/admin/imports-migration/column-matcher";
import { COMMON_HEADERS } from "../../../../packages/api/src/admin/imports-migration/common-headers";
import { LABEL_WORDS } from "../../../../packages/api/src/admin/imports-migration/import-words";

import { saved, target } from "../issue-2557/harness";
import {
  columnsOf,
  matchedWith,
  shownImport,
  stagedImport,
} from "../issue-2559/harness";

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

  it("confirms remembered matches alongside a column left out by hand", async () => {
    const s = await stagedImport();
    const file = "Name,Phone\nAna,Other";
    const source = { name: "South list" };
    const columns = matchedWith({}, ["name", null]);
    const confirm = { columns, source, rememberSource: true };
    saved(
      await s.commands.confirmColumns(s.caller(), {
        ...target(await columnsOf(s, file)),
        ...confirm,
      }),
    );

    const draft = saved(
      await s.commands.saveColumns(s.caller(), {
        ...target(await columnsOf(s, file)),
        columns: [],
        source,
      }),
    );

    const { mapping } = await shownImport(s, draft.id);
    expect(mapping.offer).toBeDefined();
    expect(mapping.columns[1]?.proposed).toBeNull();

    const recorded = saved(
      await s.commands.confirmColumns(s.caller(), {
        ...target(draft),
        ...confirm,
        remembered: mapping.offer,
      }),
    );

    const after = await shownImport(s, recorded.id);
    expect(after.mapping.columns).toMatchObject([
      { field: "name", proposedAs: "remembered" },
      { field: null, reason: "not_needed" },
    ]);
    expect(after.mapping.columns[1]?.proposedAs).toBeUndefined();
  });

  it("keeps saved positions and omissions when a template key is repeated", () => {
    const headers = ["first_name", "last_name", "last_name"];

    const offer = (third: string | null) =>
      matchHeaders(headers, FIELDS, {
        current: CURRENT,
        saved: {
          ...SAVED,
          headers,
          fields: ["first_name", "last_name", third],
        },
      });

    expect(offer("other")).toEqual([
      remembered("first_name"),
      remembered("last_name"),
      remembered("other"),
    ]);
    expect(offer(null)).toEqual([
      remembered("first_name"),
      remembered("last_name"),
      undefined,
    ]);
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
