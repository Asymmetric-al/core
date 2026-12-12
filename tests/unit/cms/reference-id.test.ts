import { describe, expect, it } from "vitest";

import { idOf } from "../../../apps/admin/src/cms/tenancy/reference-id";

describe("idOf reads the id of a Payload relationship value", () => {
  it.each([
    ["an id", "8f1c", "8f1c"],
    ["a numeric id", 42, "42"],
    ["a populated record", { id: "8f1c", slug: "home" }, "8f1c"],
    ["a populated record with a numeric id", { id: 7 }, "7"],
  ])("answers the id of %s", (_label, value, id) => {
    expect(idOf(value)).toBe(id);
  });

  it.each([
    ["nothing", undefined],
    ["null", null],
    ["a flag", true],
    ["a record without an id", { slug: "home" }],
    ["a record whose id is null", { id: null }],
    ["a record whose id is a record", { id: { id: "8f1c" } }],
    ["a list that carries an id", Object.assign(["8f1c"], { id: "8f1c" })],
  ])("answers null for %s", (_label, value) => {
    expect(idOf(value)).toBeNull();
  });
});
