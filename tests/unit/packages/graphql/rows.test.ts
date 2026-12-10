import { describe, expect, it } from "vitest";

import { isRow, isText } from "../../../../packages/graphql/rows";

describe("rows the GraphQL handler reads back from the database", () => {
  it.each([
    [{}, true],
    [{ id: "donor-1" }, true],
    [["donor-1"], false],
    [[], false],
    [[{ id: "donor-1" }], false],
    [new Date(0), false],
    [null, false],
    [undefined, false],
    ["donor-1", false],
    [7, false],
    [true, false],
  ])("reads %j as a row: %s", (value, expected) => {
    expect(isRow(value)).toBe(expected);
  });

  const sparseTags = ["first"];
  sparseTags.length = 2;

  it.each([
    [
      "a row of JSON columns, nested rows and lists",
      true,
      {
        id: "donor-1",
        amount: 12.5,
        anonymous: false,
        note: null,
        tags: ["a", 1, true, null, ["b"]],
        donor: { id: "donor-2", profile: { user_id: "user-1" } },
      },
    ],
    [
      "a row with a column left undefined",
      true,
      { id: "donor-1", party_id: undefined },
    ],
    ["a column holding a bigint", false, { amount: 12n }],
    ["a column holding a function", false, { id: () => "donor-1" }],
    ["a column holding a symbol", false, { id: Symbol("donor-1") }],
    ["a list with a missing entry", false, { tags: sparseTags }],
    [
      "a non-enumerable bigint column",
      false,
      Object.defineProperty({}, "amount", { value: 12n }),
    ],
    ["a nested date", false, { donor: { joined: new Date(0) } }],
    ["a list containing a date", false, { tags: [new Date(0)] }],
    ["a nested row holding a bigint", false, { donor: { amount: 12n } }],
    ["a list holding a function", false, { tags: ["a", () => "b"] }],
    ["a list holding undefined", false, { tags: ["a", undefined] }],
  ])("reads %s as a row: %s", (_label, expected, value) => {
    expect(isRow(value)).toBe(expected);
  });

  it.each([
    ["", true],
    ["profile-1", true],
    [null, false],
    [undefined, false],
    [7, false],
    [{ toString: () => "profile-1" }, false],
    [["profile-1"], false],
  ])("reads %j as text: %s", (value, expected) => {
    expect(isText(value)).toBe(expected);
  });
});
