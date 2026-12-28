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
      after: "YQ",
      view: "board",
    });

    expect(listState("churches", read(address))).toEqual({
      scope: "churches",
      search: q,
      filters: filter,
      sort: { field: "lastTouchAt", dir: "desc" },
      after: "YQ",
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
    "?view=board&sort=lifetimeGiving&tag=old&status=new&portal=linked",
    "?filter=%7B&after=$&sort=constructor:desc",
    `?sort=kind:sideways&filter=${encodeURIComponent('{"and":[{"field":"care","op":"is","value":true}]}')}`,
  ])("safely opens old or unknown state %s", (url) => {
    expect(listState("people", read(url))).toEqual(
      listState("people", read("")),
    );
  });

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
