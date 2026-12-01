import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  calls: [] as Array<[string, ...unknown[]]>,
  rows: [] as Array<{ email: string; suppression_type: string }>,
  error: null as unknown,
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: () => {
    const query: Record<string, (...args: unknown[]) => unknown> = {};
    for (const method of ["from", "select", "eq", "ilike", "in", "order"])
      query[method] = (...args: unknown[]) => {
        db.calls.push([method, ...args]);
        return query;
      };
    query.range = (...args: unknown[]) => {
      db.calls.push(["range", ...args]);
      const [from, to] = args;
      if (typeof from !== "number" || typeof to !== "number")
        throw new TypeError("range takes two numbers");
      return Promise.resolve({
        data: db.error ? null : db.rows.slice(from, to + 1),
        error: db.error,
      });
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

describe("AL-2671 N4 2b (issue 2877 item 16): a hard suppression is found however many look-alike rows come first", () => {
  it("reads every page of candidates in a fixed order, so a suppressed address past the first page still counts", async () => {
    const lookAlikes = Array.from({ length: 120 }, (_, i) => ({
      email: `a${String.fromCharCode(97 + (i % 26))}b@example.test`,
      suppression_type: "bounce",
    }));
    db.rows = [
      ...lookAlikes,
      { email: "A*B@example.test", suppression_type: "manual" },
    ];
    expect(await hasHardSuppression(TENANT, "a*b@example.test")).toBe(true);
    expect(db.calls).toContainEqual(["order", "id", { ascending: true }]);
    const ranges = db.calls.filter(([method]) => method === "range");
    expect(ranges.slice(0, 3)).toEqual([
      ["range", 0, 49],
      ["range", 50, 99],
      ["range", 100, 149],
    ]);
  });

  it("stops at the first page that is not full, and finds nothing among look-alikes alone", async () => {
    db.rows = Array.from({ length: 70 }, () => ({
      email: "axb@example.test",
      suppression_type: "spam",
    }));
    expect(await hasHardSuppression(TENANT, "a*b@example.test")).toBe(false);
    expect(db.calls.filter(([method]) => method === "range")).toHaveLength(2);
  });
});
