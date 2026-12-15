import { isAppRole, routeForRole } from "@asym/auth/roles";
import { describe, expect, it } from "vitest";

describe("routeForRole: only the alias table's own keys route", () => {
  it.each([
    "constructor",
    "__proto__",
    "toString",
    "hasOwnProperty",
    "valueOf",
  ])("routes %j nowhere", (role) => {
    expect(routeForRole(role)).toBeNull();
    expect(isAppRole(role)).toBe(false);
  });

  it.each([
    [" Staff ", "/"],
    ["SUPER_ADMIN", "/"],
    ["Donor", "/donor-dashboard"],
    ["machinery", "/"],
  ])("normalizes %j before the lookup", (role, route) => {
    expect(routeForRole(role)).toBe(route);
  });

  it.each([null, undefined, ""])("routes %j nowhere", (role) => {
    expect(routeForRole(role)).toBeNull();
  });
});
