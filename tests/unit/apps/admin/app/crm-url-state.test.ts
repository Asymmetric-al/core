import { describe, expect, it } from "vitest";
import {
  createLoader,
  createSerializer,
} from "../../../../../apps/admin/node_modules/nuqs/dist/index.js";
import {
  listParsers,
  listState,
  listDelta,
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

  it("only writes changes and distinguishes clearing a kind default from restoring it", () => {
    const people = listState("people", read(""));
    expect(people.filters).toEqual({
      and: [{ field: "lifecycleStatus", op: "in", value: ["active"] }],
    });
    expect(write(listDelta(people))).toBe("");
    const all = listState("all", read(""));
    expect(all.filters).toEqual({ and: [] });
    expect(write(listDelta(all))).toBe("");
    const cleared = { ...people, filters: all.filters };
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
});
