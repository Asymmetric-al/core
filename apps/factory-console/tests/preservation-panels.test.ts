import { describe, expect, it } from "vitest";

import {
  FILTER_SELECTION,
  scopeAction,
  selectionIncludes,
} from "../src/components/issues-logic";
import { evidenceQuery, historyQuery } from "../src/components/ledger-query";

const PAGE = { offset: 50, limit: 25 };

function includes(filter: unknown, value: string) {
  return selectionIncludes(FILTER_SELECTION.safeParse(filter).data, value);
}

describe("ledger page queries", () => {
  it("leaves out an empty search and the every-kind filter from a history query", () => {
    expect(Object.entries(historyQuery(PAGE, "", "all"))).toEqual([
      ["view", "history"],
      ["offset", 50],
      ["limit", 25],
    ]);
  });

  it("adds the search, then the kind, after the page of a history query", () => {
    expect(Object.entries(historyQuery(PAGE, "#103", "round"))).toEqual([
      ["view", "history"],
      ["offset", 50],
      ["limit", 25],
      ["q", "#103"],
      ["kind", "round"],
    ]);
    expect(Object.entries(historyQuery(PAGE, "", "analysis"))).toEqual([
      ["view", "history"],
      ["offset", 50],
      ["limit", 25],
      ["kind", "analysis"],
    ]);
  });

  it("keeps the currency and leaves out an empty search and the all-evidence filter", () => {
    expect(Object.entries(evidenceQuery(PAGE, "all", "", "all"))).toEqual([
      ["view", "evidence"],
      ["offset", 50],
      ["limit", 25],
      ["currency", "all"],
    ]);
  });

  it("adds the search, then the category, after the currency of an evidence query", () => {
    expect(
      Object.entries(evidenceQuery(PAGE, "current", "bezalel", "repair")),
    ).toEqual([
      ["view", "evidence"],
      ["offset", 50],
      ["limit", 25],
      ["currency", "current"],
      ["q", "bezalel"],
      ["category", "repair"],
    ]);
    expect(
      Object.entries(evidenceQuery(PAGE, "superseded", "", "failure")),
    ).toEqual([
      ["view", "evidence"],
      ["offset", 50],
      ["limit", 25],
      ["currency", "superseded"],
      ["category", "failure"],
    ]);
  });
});

describe("issue table selection filter", () => {
  it("keeps every row while no selection is set", () => {
    expect(includes(undefined, "active")).toBe(true);
    expect(includes("active", "active")).toBe(true);
    expect(includes([], "active")).toBe(true);
  });

  it("keeps only rows whose value is selected", () => {
    expect(includes(["active", "BLOCKED"], "active")).toBe(true);
    expect(includes(["active", "BLOCKED"], "queued")).toBe(false);
    expect(includes(["none"], "none")).toBe(true);
    expect(includes(["run"], "none")).toBe(false);
  });
});

describe("scope assignment action", () => {
  const scope = {
    issues: [101, 102],
    endState: "PR_READY" as const,
    owner: "samson",
  };

  it("leaves the note out when there is none", () => {
    expect(Object.entries(scopeAction(scope, ""))).toEqual([
      ["kind", "scope"],
      ["issues", [101, 102]],
      ["endState", "PR_READY"],
      ["owner", "samson"],
    ]);
  });

  it("adds the note last when there is one", () => {
    expect(Object.entries(scopeAction(scope, "Ship it"))).toEqual([
      ["kind", "scope"],
      ["issues", [101, 102]],
      ["endState", "PR_READY"],
      ["owner", "samson"],
      ["note", "Ship it"],
    ]);
  });
});
