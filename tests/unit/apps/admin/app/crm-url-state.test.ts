import { describe, expect, it } from "vitest";
import type { PartyViewsResponse } from "@asym/database/types";
import {
  createLoader,
  createSerializer,
} from "../../../../../apps/admin/node_modules/nuqs/dist/index.js";
import {
  columnsFromOverrides,
  listDelta,
  listParsers,
  listState,
  outdatedPrivateCopy,
  overridesFromColumns,
  partyViewAddress,
  readColumnOverrides,
  resolvePartyView,
  viewsLoadErrorMessage,
  writeColumnOverrides,
} from "../../../../../apps/admin/app/(app)/crm/list-address";

const read = createLoader(listParsers);
const write = createSerializer(listParsers);

const after = Buffer.from(
  JSON.stringify({
    scope: "churches",
    field: "lastTouchAt",
    direction: "desc",
    value: "2026-01-01T12:00:00Z",
    id: "b35aee0b-525b-4b31-b3fa-38bf11daa913",
  }),
).toString("base64url");

describe("CRM list addresses", () => {
  it("round-trips literal punctuation, nested filters, order and cursor, ignoring unrelated fields", () => {
    const q = String.raw`Smith, Jr. (Bob) 100% _\ "'; --`;

    const filter = {
      and: [
        {
          or: [
            { field: "tags", op: "any", value: [q] },
            { field: "kind", op: "in", value: [null] },
          ],
        },
      ],
    };

    const address = write("?donor=123&gift=456&scope=all", {
      q,
      filter: JSON.stringify(filter),
      sort: "lastTouchAt:desc",
      after,
      view: "board",
    });

    expect(listState("churches", read(address))).toEqual({
      scope: "churches",
      search: q,
      filters: filter,
      sort: { field: "lastTouchAt", dir: "desc" },
      after,
    });
    expect(address).toContain("donor=123&gift=456");
    const reopened = listState("churches", read(address));
    expect(listState("churches", read(write(listDelta(reopened))))).toEqual(
      reopened,
    );
  });

  it("only writes changes and defaults every scope to active records", () => {
    const active = {
      and: [{ field: "lifecycleStatus", op: "in", value: ["active"] }],
    };

    for (const scope of [
      "all",
      "people",
      "churches",
      "organizations",
      "households",
    ] as const) {
      const state = listState(scope, read(""));
      expect(state.filters).toEqual(active);
      expect(write(listDelta(state))).toBe("");
    }

    const people = listState("people", read(""));
    const cleared = { ...people, filters: { and: [] } };
    expect(listState("people", read(write(listDelta(cleared))))).toEqual(
      cleared,
    );
  });

  it.each([
    "?view=board",
    "?tag=old&status=new&portal=linked",
    "?limit=abc",
    "?sort=lifetimeGiving",
    "?q=first&q=second",
    "?email=first&email=second",
    "?sort=isWorker:desc&sort=kind:asc",
    "?filter=%7B%22and%22%3A%5B%5D%7D&filter=broken",
    "?after=YQ",
    `?after=${after}`,
    `?after=${"A".repeat(2049)}`,
    "?filter=%7B&after=$&sort=constructor:desc",
    `?sort=kind:sideways&filter=${encodeURIComponent('{"and":[{"field":"care","op":"is","value":true}]}')}`,
  ])("safely opens old or unknown state %s", (url) => {
    expect(listState("people", read(url))).toEqual(
      listState("people", read("")),
    );
  });

  it("binds the page to its order and route, dropping doubled cursors", () => {
    const address = write({ after, sort: "lastTouchAt:desc" });
    expect(listState("people", read(address)).after).toBeNull();
    expect(listState("churches", read(write({ after }))).after).toBeNull();
    expect(
      listState("churches", read(`${address}&after=${after}`)).after,
    ).toBeNull();
  });

  it.each(["q", "email"])(
    "keeps the first hundred trimmed code points from %s",
    (key) => {
      const expected = `${"A".repeat(99)}🌱`;
      const address = write({ [key]: `   ${expected}extra  ` });
      const state = listState("people", read(address));
      expect(state.search).toBe(expected);
      expect(read(write(listDelta(state))).q).toBe(expected);
    },
  );

  it("uses a Support email unless replaced, and never restores it after clearing", () => {
    const old = "?email=+alice%40example.org+&donor=123";
    const state = listState("all", read(old));
    expect(state.search).toBe("alice@example.org");
    expect(listState("all", read(`${old}&q=hale`)).search).toBe("hale");
    expect(write(old, listDelta({ ...state, search: "  " }))).toBe(
      "?donor=123",
    );
  });

  it("encodes column differences, empty resets and drops unknown names", () => {
    expect(readColumnOverrides(null)).toBeNull();
    expect(readColumnOverrides("")).toEqual({});
    expect(readColumnOverrides("phone,-email,unknown,-name")).toEqual({
      phone: true,
      email: false,
    });

    expect(writeColumnOverrides({}, {})).toBeNull();
    expect(writeColumnOverrides({ phone: true }, { phone: true })).toBeNull();
    expect(writeColumnOverrides({}, { phone: true })).toBe("");
    expect(writeColumnOverrides({ phone: true, email: false }, {})).toBe(
      "-email,phone",
    );

    const address = write({ columns: "" });
    expect(read(address).columns).toBe("");
    expect(readColumnOverrides(read(address).columns)).toEqual({});
  });

  it("converts between widest columns and differences without drift", () => {
    const widest = {
      phone: false,
      location: false,
      createdAt: false,
      orgType: false,
      worker: false,
      memberCount: false,
      contactCount: false,
      nextTaskSummary: false,
      kind: false,
    };

    const untouched = columnsFromOverrides(widest, {});
    expect(overridesFromColumns(widest, untouched)).toEqual({});

    const edited = columnsFromOverrides(widest, {
      phone: true,
      email: false,
    });

    expect(edited).toContain("phone");
    expect(edited).not.toContain("email");
    expect(overridesFromColumns(widest, edited)).toEqual({
      phone: true,
      email: false,
    });
  });

  it("separates chosen and shown views, matches UUIDs case-insensitively and reports unreadable links", () => {
    const active = {
      id: "90d39da8-cd85-43cd-97af-751f84d77ab5",
      name: "Active people",
      isSystem: true,
      position: 1,
      systemKey: "active",
      updatedAt: "2026-01-05T10:00:00.000123Z",
      visibility: "private" as const,
      viewType: "table" as const,
      definition: {
        version: 1 as const,
        viewType: "table" as const,
        filters: {
          and: [
            {
              field: "lifecycleStatus" as const,
              op: "in" as const,
              value: ["active" as const],
            },
          ],
        },
        sort: [{ field: "name" as const, dir: "asc" as const }] as [
          { field: "name"; dir: "asc" },
        ],
        columns: ["name" as const, "lifecycleStatus" as const],
      },
    };

    const own = {
      ...active,
      id: "2132683b-713b-4453-bd0c-c38258f6085d",
      name: "My people",
      isSystem: false,
      position: null,
      systemKey: null,
    };

    const broken = {
      id: "bbe194f6-aa0c-4719-96bf-bd7fb97698f5",
      name: "Old saved view",
      isSystem: false,
      position: null,
      systemKey: null,
      updatedAt: "2026-01-05T10:00:00.000123Z",
      definition: null,
      code: "view_unusable" as const,
      error: "This view can't be used any more",
    };

    const data: PartyViewsResponse = {
      tableId: "crm.people",
      views: [active, own, broken],
      defaultViewId: active.id,
      userDefaultViewId: null,
      tenantDefaultViewId: null,
      canManageTenantDefaults: false,
    };

    const upper = resolvePartyView(data, own.id.toUpperCase(), null);
    expect(upper.chosen?.id).toBe(own.id);
    expect(upper.shown?.id).toBe(own.id);
    expect(upper.notice).toBe("");

    const brokenResult = resolvePartyView(data, broken.id, null);
    expect(brokenResult.chosen?.id).toBe(broken.id);
    expect(brokenResult.shown?.id).toBe(active.id);
    expect(brokenResult.notice).toBe(
      "This view can't be used any more. Showing Active people.",
    );

    const missingId = "11111111-2222-4333-8444-555555555555";
    const missingWithFilter = resolvePartyView(data, missingId, '{"and":[]}');
    expect(missingWithFilter.chosen).toBeUndefined();
    expect(missingWithFilter.shown?.id).toBe(active.id);
    expect(missingWithFilter.fallback).toBe(false);
    expect(missingWithFilter.fromLink).toBe(true);
    expect(missingWithFilter.notice).toBe(
      "This view is private or was deleted. Showing the filters from the link.",
    );

    const missingCorrupt = resolvePartyView(data, missingId, "NOT_JSON");
    expect(missingCorrupt.fallback).toBe(true);
    expect(missingCorrupt.fromLink).toBe(false);
    expect(missingCorrupt.notice).toBe(
      "This view is private or was deleted. Showing Active people.",
    );

    const ownCorrupt = resolvePartyView(data, own.id, "NOT_JSON");
    expect(ownCorrupt.chosen?.id).toBe(own.id);
    expect(ownCorrupt.shown?.id).toBe(own.id);
    expect(ownCorrupt.notice).toBe(
      "The filters in this link can't be read. Showing My people.",
    );

    expect(outdatedPrivateCopy(own, read("?q=smith"))).toBeNull();
    expect(outdatedPrivateCopy(active, read(`?view=${active.id}`))).toBeNull();
    expect(
      outdatedPrivateCopy(
        own,
        read(
          `?view=${own.id}&filter=${encodeURIComponent('{"and":[]}')}&sort=lastTouchAt:desc&edited=1`,
        ),
      ),
    ).toBeNull();

    const corrected = outdatedPrivateCopy(
      own,
      read(
        `?view=${own.id}&filter=${encodeURIComponent('{"and":[]}')}&sort=lastTouchAt:desc&columns=phone&q=smith`,
      ),
    );

    expect(corrected).toEqual({
      filter: JSON.stringify(own.definition.filters),
      sort: "name:asc",
      columns: null,
    });
    expect(corrected).not.toHaveProperty("q");

    expect(
      outdatedPrivateCopy(
        own,
        read(
          `?view=${own.id}&filter=${encodeURIComponent(JSON.stringify(own.definition.filters))}&sort=name:asc`,
        ),
      ),
    ).toBeNull();

    expect(viewsLoadErrorMessage(own.id, null)).toBe(
      "Couldn't load the view in this link. Showing active records.",
    );
    expect(viewsLoadErrorMessage(own.id, "NOT_JSON")).toBe(
      "Couldn't load the view in this link. Showing active records.",
    );
    expect(viewsLoadErrorMessage(own.id, '{"and":[]}')).toBe(
      "Couldn't load views.",
    );
    expect(viewsLoadErrorMessage(null, null)).toBe("Couldn't load views.");

    const ownState = listState("people", read(""), own.definition);
    expect(partyViewAddress(own, ownState)).toMatchObject({
      view: own.id,
      filter: JSON.stringify(own.definition.filters),
      sort: "name:asc",
    });

    const activeState = listState("people", read(""), active.definition);
    expect(partyViewAddress(active, activeState)).toMatchObject({
      view: active.id,
      filter: null,
      sort: null,
    });
  });
});
