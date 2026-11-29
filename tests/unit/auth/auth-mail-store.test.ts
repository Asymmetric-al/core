import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  calls: [] as Array<[string, ...unknown[]]>,
  rows: [] as Array<{ email: string; suppression_type: string }>,
  error: null as unknown,
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: () => {
    const query: Record<string, (...args: unknown[]) => unknown> = {};
    for (const method of ["from", "select", "eq", "ilike", "in"])
      query[method] = (...args: unknown[]) => {
        db.calls.push([method, ...args]);
        return query;
      };
    query.limit = (...args: unknown[]) => {
      db.calls.push(["limit", ...args]);
      return Promise.resolve({ data: db.rows, error: db.error });
    };
    return { client: query };
  },
}));

import {
  AuthMailStoreUnavailableError,
  hasHardSuppression,
} from "../../../packages/api/src/identity/auth-mail-store";

const TENANT = "1f1e2d3c-4b5a-4968-8776-655443322110";
const pattern = () => db.calls.find(([method]) => method === "ilike")?.[2];

beforeEach(() => {
  db.calls = [];
  db.rows = [];
  db.error = null;
});

describe("AL-2671 N4 2a fix round F8: a hard suppression matches the address exactly, apart from case, whatever characters it holds", () => {
  it("never lets a star act as a wildcard: it asks with a one-character placeholder and keeps only the exact address", async () => {
    db.rows = [{ email: "axb@example.test", suppression_type: "bounce" }];
    expect(await hasHardSuppression(TENANT, "a*b@example.test")).toBe(false);
    expect(pattern()).toBe("a_b@example.test");
    expect(String(pattern())).not.toContain("*");

    db.rows = [{ email: "A*B@Example.test", suppression_type: "bounce" }];
    expect(await hasHardSuppression(TENANT, "a*b@example.test")).toBe(true);
  });

  it.each([
    ["a%b@example.test", "a\\%b@example.test"],
    ["a_b@example.test", "a\\_b@example.test"],
    ["a\\b@example.test", "a\\\\b@example.test"],
  ])(
    "escapes %s so the stored address alone matches",
    async (address, escaped) => {
      db.rows = [{ email: address.toUpperCase(), suppression_type: "spam" }];
      expect(await hasHardSuppression(TENANT, ` ${address} `)).toBe(true);
      expect(pattern()).toBe(escaped);
      db.rows = [
        {
          email: address.replace(/[%_\\]/, "x"),
          suppression_type: "spam",
        },
      ];
      expect(await hasHardSuppression(TENANT, address)).toBe(false);
    },
  );

  it("reads only this organization's bounce, spam and manual suppressions, and says when it cannot read them", async () => {
    db.rows = [];
    expect(await hasHardSuppression(TENANT, "ada@example.test")).toBe(false);
    expect(db.calls).toEqual(
      expect.arrayContaining([
        ["from", "email_suppressions"],
        ["eq", "tenant_id", TENANT],
        ["in", "suppression_type", ["bounce", "spam", "manual"]],
      ]),
    );
    db.error = { message: "down" };
    await expect(
      hasHardSuppression(TENANT, "ada@example.test"),
    ).rejects.toBeInstanceOf(AuthMailStoreUnavailableError);
  });
});
