import { describe, expect, it, vi } from "vitest";
import {
  PARTY_FILTER_URL_LIMIT,
  partyDefinitionSchema,
  partyFilterFitsInUrl,
  partyFiltersSchema,
} from "@asym/database/types";
import {
  buildPartyLogic,
  partyScope,
} from "../../../../../packages/api/src/admin/crm/parties/predicates";
import {
  encodePartyCursor,
  parsePartyQuery,
} from "../../../../../packages/api/src/admin/crm/parties/query";
import { encodeCrmCursor } from "../../../../../packages/api/src/admin/crm/query";

const id = "61100000-0000-4000-8000-000000000001";
const name = "Smith, Jr. (Bob) 100%";
const sort = { field: "name", dir: "asc" } as const;
const portal = { field: "portal", op: "is", value: false };

const definition = {
  version: 1,
  filters: {
    and: [{ or: [portal] }, { field: "worker", op: "is", value: true }],
  },
  sort: [sort],
  columns: ["name", "worker"],
  viewType: "table",
};

describe("versioned CRM party definition", () => {
  it("keeps the columns a person wants to see at any width", () => {
    const saved = { ...definition, keepVisible: ["worker"] };
    expect(partyDefinitionSchema.parse(saved)).toEqual(saved);
  });

  it("keeps groups and admits exactly three levels and fifty predicates", () => {
    expect(partyDefinitionSchema.parse(definition)).toEqual(definition);

    const values = {
      and: [
        {
          field: "tags",
          op: "any",
          value: Array.from({ length: 50 }, (_, i) => String(i)),
        },
      ],
    };

    expect(partyFiltersSchema.parse(values)).toEqual(values);
    const leaves = Array.from({ length: 49 }, () => portal);
    const three = { or: [portal, { and: [{ or: leaves }] }] };
    expect(partyFiltersSchema.parse(three)).toEqual(three);
    expect(() => partyFiltersSchema.parse({ and: [three] })).toThrow(Error);
    expect(() =>
      partyFiltersSchema.parse({ or: [portal, portal, { and: leaves }] }),
    ).toThrow(Error);
    expect(
      partyDefinitionSchema.parse({ ...definition, viewType: "board" })
        .viewType,
    ).toBe("board");
  });

  it.each([
    { version: 2 },
    { extra: "ignored" },
    { sort: [{ ...sort, extra: "ignored" }] },
    { filters: { and: [portal], extra: "ignored" } },
    { filters: { or: [portal], extra: "ignored" } },
    { keepVisible: ["worker", "worker"] },
    { keepVisible: ["unknown"] },
    { keepVisible: "worker" },
    { columns: [] },
    { columns: ["name", "name"] },
    { sort: [] },
    { sort: [sort, sort] },
    { sort: [{ field: "giving", dir: "desc" }] },
    { sort: [{ field: "kind", dir: "xyz" }] },
    { columns: ["lastGiftAt"] },
    { filters: [portal] },
    { filters: { or: [] } },
    { filters: { and: [{ or: [] }] } },
    { filters: { and: [], or: [portal] } },
    ...[
      { ...portal, value: "false" },
      { ...portal, op: "in" },
      { ...portal, raw: "x" },
      { field: "lifecycleStatus", op: "in", value: ["lapsed"] },
      { field: "kind", op: "in", value: ["church"] },
      { field: "orgType", op: "in", value: ["invalid"] },
      { field: "tags", op: "none", value: [] },
      { field: "tags", op: "any", value: ["x", "x"] },
      {
        field: "tags",
        op: "none",
        value: Array.from({ length: 51 }, (_, i) => String(i)),
      },
      { field: "orgType", op: "notIn", value: [null, null] },
      { field: "kind", op: "in", value: ["person", "person"] },
      { field: "lifecycleStatus", op: "in", value: ["active", "active"] },
      { field: "tags", op: "any", value: ["\0"] },
      { field: "createdAt", op: "after", value: "tomorrow" },
    ].map((predicate) => ({ filters: { and: [predicate] } })),
  ])("rejects invalid definition delta %j", (delta) => {
    expect(() =>
      partyDefinitionSchema.parse({ ...definition, ...delta }),
    ).toThrow(Error);
  });

  it("measures URL-encoded filters using URLSearchParams up to 8,000 characters", () => {
    expect(PARTY_FILTER_URL_LIMIT).toBe(8000);

    const tag = (value: string) =>
      partyFiltersSchema.parse({
        and: [{ field: "tags", op: "any", value: [value] }],
      });

    const atLimit = tag("a".repeat(7894));

    const query = new URLSearchParams({
      scope: "people",
      limit: "50",
      sort: "name",
      dir: "asc",
      filter: JSON.stringify(atLimit),
    }).toString();

    expect(query.split("&filter=")[1]).toHaveLength(PARTY_FILTER_URL_LIMIT);
    expect(partyFilterFitsInUrl(atLimit)).toBe(true);
    expect(partyFilterFitsInUrl(tag("a".repeat(7895)))).toBe(false);
    expect(partyFilterFitsInUrl(tag("界".repeat(877)))).toBe(true);
    expect(partyFilterFitsInUrl(tag("界".repeat(878)))).toBe(false);
    expect(partyFilterFitsInUrl(tag(" ".repeat(7894)))).toBe(true);
    expect(partyFilterFitsInUrl(tag("(".repeat(2631)))).toBe(true);
    expect(partyFilterFitsInUrl(tag("(".repeat(2632)))).toBe(false);
  });
});

function logic(filters: unknown) {
  return buildPartyLogic("all", partyFiltersSchema.parse(filters), null);
}

describe("PostgREST predicate compiler", () => {
  it("pins the route outside every user disjunction, including an impossible church scope", () => {
    const filters = partyFiltersSchema.parse({
      or: [{ field: "kind", op: "in", value: ["person"] }, portal],
    });

    expect(buildPartyLogic("churches", filters, null)).toBe(
      'and(party_kind.eq."org",org_type.eq."church",or(party_kind.in.("person"),has_login.eq."false"))',
    );
    expect(partyScope("organizations")).toEqual({ kind: "org", orgType: null });
    expect(partyScope("households")).toEqual({
      kind: "household",
      orgType: null,
    });
    expect(partyScope("people")).toEqual({ kind: "person", orgType: null });
    expect(logic({ and: [] })).toBeNull();
  });

  it("quotes tag array elements and then the whole PostgREST operand without stripping punctuation", () => {
    const values = [name, "a.eq.b),or(", "'; --", "_", "\\", '"', "{a,b}"];
    const encoded = String.raw`"{\"Smith, Jr. (Bob) 100%\",\"a.eq.b),or(\",\"'; --\",\"_\",\"\\\\\",\"\\\"\",\"{a,b}\"}"`;

    for (const op of ["any", "none"]) {
      expect(logic({ and: [{ field: "tags", op, value: values }] })).toBe(
        op === "none"
          ? `and(or(tags.is.null,tags.not.ov.${encoded}))`
          : `and(tags.ov.${encoded})`,
      );
    }
  });

  it("keeps missing kinds addressable and distinct in negative lists", () => {
    expect(logic({ or: [{ field: "kind", op: "in", value: [null] }] })).toBe(
      "or(party_kind.is.null)",
    );
    expect(
      logic({ and: [{ field: "kind", op: "notIn", value: [null, "org"] }] }),
    ).toBe('and(and(party_kind.not.is.null,party_kind.not.in.("org")))');
    expect(
      logic({ and: [{ field: "orgType", op: "notIn", value: ["church"] }] }),
    ).toBe('and(or(org_type.is.null,org_type.not.in.("church")))');
  });

  it("restricts operators and database identifiers by field", () => {
    const time = "2026-01-02T03:04:05.123456+00:00";
    expect(
      logic({
        and: [
          { field: "worker", op: "is", value: true },
          { field: "lifecycleStatus", op: "in", value: ["active", "merged"] },
          { field: "createdAt", op: "after", value: time },
          { field: "lastTouchAt", op: "before", value: time },
        ],
      }),
    ).toBe(
      `and(is_worker.eq."true",lifecycle_status.in.("active","merged"),created_at.gt."${time}",last_touch_at.lt."${time}")`,
    );
  });
});

describe("party continuation", () => {
  it("limits the trimmed search to 100 Unicode characters", () => {
    const term = "𐐀".repeat(100);
    expect(
      parsePartyQuery(new URLSearchParams({ q: `  ${term}  ` })).search,
    ).toBe(term);
    expect(() =>
      parsePartyQuery(new URLSearchParams({ q: `  ${term}a  ` })),
    ).toThrow(Error);
  });

  it("trims a search and rejects an unpaired surrogate before it reaches PostgREST", () => {
    const params = new URLSearchParams({ q: "  Maple  " });
    expect(parsePartyQuery(params).search).toBe("Maple");
    expect(
      parsePartyQuery(new URLSearchParams({ q: "   " })).search,
    ).toBeNull();

    const get = vi
      .spyOn(params, "get")
      .mockImplementation((key) => (key === "q" ? "bad\uD800" : null));

    try {
      expect(() => parsePartyQuery(params)).toThrow(Error);
    } finally {
      get.mockRestore();
    }
  });

  it.each([
    "0000-01-01T00:00:00Z",
    "2026-01-01T01:02:03+23:59",
    "2026-01-01T01:02:03-16:00",
  ])(
    "rejects PostgreSQL-incompatible timestamp %s in filters and cursors",
    (value) => {
      for (const field of ["createdAt", "lastTouchAt"] as const) {
        expect(() =>
          partyFiltersSchema.parse({ and: [{ field, op: "after", value }] }),
        ).toThrow(Error);
        expect(() =>
          encodePartyCursor("all", { field, dir: "asc" }, id, value),
        ).toThrow(Error);
      }
    },
  );

  it.each([name, "a.eq.b),or(", String.raw`_ % \\ "'; --`])(
    "preserves %s in the term, envelope and both comparisons",
    (value) => {
      const after = encodePartyCursor("all", sort, id, value);
      expect(JSON.parse(Buffer.from(after, "base64url").toString())).toEqual({
        field: "name",
        direction: "asc",
        id,
        value,
        scope: "all",
      });
      const parsed = parsePartyQuery(new URLSearchParams({ q: value, after }));
      expect(parsed.search).toBe(value);
      const quoted = JSON.stringify(value);
      expect(buildPartyLogic(parsed.scope, parsed.filters, parsed.cursor)).toBe(
        `or(display_name.gt.${quoted},and(display_name.eq.${quoted},party_id.gt."${id}"))`,
      );
    },
  );

  it.each([
    ["hasLogin", "has_login"],
    ["isWorker", "is_worker"],
  ] as const)(
    "seeks boolean %s values with an ID tie-break",
    (field, column) => {
      for (const dir of ["asc", "desc"] as const) {
        const op = dir === "asc" ? "gt" : "lt";

        for (const value of [false, true]) {
          const after = encodePartyCursor("all", { field, dir }, id, value);

          const { cursor, scope, filters } = parsePartyQuery(
            new URLSearchParams({ sort: field, dir, after }),
          );

          expect(cursor?.value).toBe(value);
          expect(buildPartyLogic(scope, filters, cursor)).toBe(
            `or(${column}.${op}."${value}",and(${column}.eq."${value}",party_id.${op}."${id}"))`,
          );
        }

        for (const value of [null, "false", 1]) {
          const after = Buffer.from(
            JSON.stringify({
              scope: "all",
              id,
              field,
              direction: dir,
              value,
            }),
          ).toString("base64url");

          expect(() =>
            parsePartyQuery(new URLSearchParams({ sort: field, dir, after })),
          ).toThrow("Invalid party cursor.");
        }
      }
    },
  );

  it("seeks nulls last with the same id direction and keeps timestamps intact", () => {
    const desc = { field: "kind", dir: "desc" } as const;

    for (const value of [null, "person"]) {
      const { cursor, scope, filters } = parsePartyQuery(
        new URLSearchParams({
          sort: "kind",
          dir: "desc",
          after: encodePartyCursor("all", desc, id, value),
        }),
      );

      expect(buildPartyLogic(scope, filters, cursor)).toBe(
        value === null
          ? `and(party_kind.is.null,party_id.lt."${id}")`
          : `or(party_kind.lt."person",and(party_kind.eq."person",party_id.lt."${id}"),party_kind.is.null)`,
      );
    }

    const time = "2026-01-02T03:04:05.123456+00:00";

    for (const field of ["createdAt", "lastTouchAt"] as const) {
      const after = encodePartyCursor("all", { field, dir: "asc" }, id, time);
      expect(
        parsePartyQuery(new URLSearchParams({ sort: field, after })).cursor
          ?.value,
      ).toBe(time);
    }
  });

  it("refuses a different scope, field or direction, malformed or foreign envelopes and invalid query values", () => {
    const after = encodePartyCursor("people", sort, id, name);

    const wrong = (extra: {
      id?: string;
      value?: string | number | boolean | null;
    }) =>
      Buffer.from(
        JSON.stringify({
          field: "name",
          direction: "asc",
          id,
          value: name,
          scope: "all",
          ...extra,
        }),
      ).toString("base64url");

    expect(() =>
      parsePartyQuery(new URLSearchParams({ after: wrong({ value: true }) })),
    ).toThrow(expect.objectContaining({ status: 400 }));

    const invalid: Record<string, string>[] = [
      { after },
      { scope: "people", sort: "kind", after },
      { scope: "people", dir: "desc", after },
      { scope: "people", after: `${after}!` },
      { after: "" },
      { after: "%not.base64" },
      { after: wrong({ id: "x" }) },
      { after: wrong({ value: null }) },
      { after: wrong({ value: 43 }) },
      { after: wrong({ value: "a".repeat(100_000) }) },
      { after: wrong({ value: "\0" }) },
      {
        after: encodeCrmCursor({
          id,
          field: "name",
          direction: "asc",
          value: name,
        }),
      },
      { scope: "unknown" },
      { sort: "lifetimeGiving" },
      { dir: "x" },
      { filter: "{" },
      { filter: "null" },
    ];

    for (const params of invalid) {
      expect(() => parsePartyQuery(new URLSearchParams(params))).toThrow(Error);
    }
  });
});
