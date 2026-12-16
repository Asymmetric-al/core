import { execFileSync, spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";

import { assert, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  CATALOG_RULES_SINCE,
  evaluateSameTenantKeys,
  evaluateTenantRlsCatalog,
} from "../../../scripts/verify/tenant-rls-catalog.mjs";

const keyFailures = z.array(
  z.looseObject({
    code: z.string(),
    table: z.string(),
    detail: z.string(),
  }),
);

const catalogFailures = z.array(z.looseObject({ code: z.string() }));

const EXCEPTIONS_PATH = "docs/security/same-tenant-key-exceptions.json";

const exceptionsDocument = z.object({
  description: z.string(),
  reasons: z.record(z.string(), z.string()),
  entries: z.array(
    z.object({
      child: z.string(),
      constraint: z.string(),
      column: z.string(),
      parent: z.string(),
      reason: z.string(),
    }),
  ),
});

const readExceptions = () =>
  exceptionsDocument.parse(JSON.parse(readFileSync(EXCEPTIONS_PATH, "utf-8")));

type ReferenceOverrides = {
  columns?: string[];
  pairs?: string[][];
  parent?: string;
  constraint?: string;
};

const reference = (over: ReferenceOverrides = {}) => ({
  table: "public.gift_notes",
  constraint: "gift_notes_gift_id_fkey",
  columns: ["gift_id"],
  pairs: [["gift_id", "id"]],
  parent: "public.gifts",
  convalidated: true,
  ...over,
});

const scopedReference = () =>
  reference({
    columns: ["tenant_id", "gift_id"],
    pairs: [
      ["tenant_id", "tenant_id"],
      ["gift_id", "id"],
    ],
  });

const coveringKey = (over: ReferenceOverrides = {}) =>
  reference({
    constraint: "gift_notes_tenant_gift_fkey",
    columns: ["tenant_id", "gift_id"],
    pairs: [
      ["tenant_id", "tenant_id"],
      ["gift_id", "id"],
    ],
    ...over,
  });

const entry = (
  over: { parent?: string; reason?: string; constraint?: string } = {},
) => ({
  child: "public.gift_notes",
  constraint: "gift_notes_gift_id_fkey",
  column: "gift_id",
  parent: "public.gifts",
  reason: "notes",
  ...over,
});

const list = (
  entries: ReturnType<typeof entry>[],
  reasons?: Record<string, string>,
) => ({
  description: "reviewed",
  reasons: reasons ?? {
    notes: "a note may follow its gift's donor into another organization",
  },
  entries,
});

const setNullKey = (
  columns: [string, boolean][],
  setNullColumns: string[] | null,
) => ({
  table: "public.bulk_moves",
  constraint: "bulk_moves_retry_of_fkey",
  columns: columns.map(([name, not_null]) => ({ name, not_null })),
  set_null_columns: setNullColumns,
});

const judge = (
  snapshot: { tenant_references?: unknown[]; set_null_keys?: unknown[] },
  exceptions: unknown = list([], {}),
) =>
  keyFailures
    .parse(
      evaluateSameTenantKeys(
        { tenant_references: [], set_null_keys: [], ...snapshot },
        exceptions,
      ),
    )
    .map((f) => `${f.code} ${f.table}`);

const failingKeys = (
  references: unknown[],
  exceptions: unknown = list([], {}),
) =>
  keyFailures
    .parse(
      evaluateSameTenantKeys(
        { tenant_references: references, set_null_keys: [] },
        exceptions,
      ),
    )
    .map((f) => `${f.code} ${f.detail.split(" ")[0]}`);

const sameTenantCounts = (references: unknown[]) =>
  evaluateTenantRlsCatalog(
    {
      tables: [],
      definers: [],
      commands: [],
      wrappers: [],
      grants: [],
      policies: [],
      published: [],
      tenant_delete_violations: [],
      tenant_update_violations: [],
      tenant_keys: [],
      tenant_references: references,
      set_null_keys: [],
    },
    { entries: [] },
  ).counts.sameTenantKeys;

describe("same-tenant keys: a foreign key between two tenant tables carries tenant_id on both sides", () => {
  it("fails an unscoped key that no entry lists, naming its constraint, columns and parent", () => {
    const failures = keyFailures.parse(
      evaluateSameTenantKeys(
        { tenant_references: [reference()], set_null_keys: [] },
        list([], {}),
      ),
    );

    expect(failures.map((f) => `${f.code} ${f.table}`)).toEqual([
      "SAME_TENANT_KEY_UNSCOPED public.gift_notes",
    ]);
    const failure = failures[0];
    assert.isDefined(failure);
    expect(failure.detail).toContain("gift_notes_gift_id_fkey");
    const failure1 = failures[0];
    assert.isDefined(failure1);
    expect(failure1.detail).toContain("(gift_id)");
    const failure2 = failures[0];
    assert.isDefined(failure2);
    expect(failure2.detail).toContain("public.gifts");
    const failure3 = failures[0];
    assert.isDefined(failure3);
    expect(failure3.detail).toContain(EXCEPTIONS_PATH);
  });

  it("passes the same key once an entry lists it with a reviewed reason", () => {
    expect(
      judge({ tenant_references: [reference()] }, list([entry()])),
    ).toEqual([]);
  });

  it("passes a key that carries tenant_id on both sides without any entry", () => {
    expect(judge({ tenant_references: [scopedReference()] })).toEqual([]);
  });

  it("passes a key covered by another key of the same table to the same parent that maps tenant_id to tenant_id and its column to the same parent column", () => {
    expect(judge({ tenant_references: [reference(), coveringKey()] })).toEqual(
      [],
    );
    expect(sameTenantCounts([reference(), coveringKey()])).toEqual({
      scoped: 1,
      covered: 1,
      excepted: 0,
    });
  });

  it("does not count a key as covered when the covering key maps its column to another unique parent column, (tenant_id, alt)", () => {
    const toAlt = coveringKey({
      pairs: [
        ["tenant_id", "tenant_id"],
        ["gift_id", "alt"],
      ],
    });

    expect(failingKeys([reference(), toAlt])).toEqual([
      "SAME_TENANT_KEY_UNSCOPED gift_notes_gift_id_fkey",
    ]);
    expect(failingKeys([reference(), toAlt], list([entry()]))).toEqual([]);
    expect(sameTenantCounts([reference(), toAlt])).toEqual({
      scoped: 1,
      covered: 0,
      excepted: 1,
    });
  });

  it("does not count a key as covered when the covering key references another parent table", () => {
    const toOtherParent = coveringKey({ parent: "public.donations" });
    expect(failingKeys([reference(), toOtherParent])).toEqual([
      "SAME_TENANT_KEY_UNSCOPED gift_notes_gift_id_fkey",
    ]);
    expect(failingKeys([reference(), toOtherParent], list([entry()]))).toEqual(
      [],
    );
  });

  it("does not count a key as covered, or as scoped, when it maps tenant_id to another parent column", () => {
    const toHomeTenant = coveringKey({
      pairs: [
        ["tenant_id", "home_tenant_id"],
        ["gift_id", "id"],
      ],
    });

    expect(failingKeys([reference(), toHomeTenant])).toEqual([
      "SAME_TENANT_KEY_UNSCOPED gift_notes_gift_id_fkey",
      "SAME_TENANT_KEY_UNSCOPED gift_notes_tenant_gift_fkey",
    ]);
  });

  it("fails a stale entry whose key is gone, so the list only shrinks", () => {
    expect(judge({ tenant_references: [] }, list([entry()]))).toEqual([
      "SAME_TENANT_KEY_EXCEPTION_STALE public.gift_notes",
    ]);
  });

  it("fails a stale entry whose key now carries tenant_id, or is now covered", () => {
    expect(
      judge({ tenant_references: [scopedReference()] }, list([entry()])),
    ).toEqual(["SAME_TENANT_KEY_EXCEPTION_STALE public.gift_notes"]);
    expect(
      judge(
        { tenant_references: [reference(), coveringKey()] },
        list([entry()]),
      ),
    ).toEqual(["SAME_TENANT_KEY_EXCEPTION_STALE public.gift_notes"]);
  });

  it("fails an entry that names another column or parent than the key, as a stale entry beside an unlisted key", () => {
    expect(
      judge(
        { tenant_references: [reference()] },
        list([entry({ parent: "public.donations" })]),
      ),
    ).toEqual([
      "SAME_TENANT_KEY_UNSCOPED public.gift_notes",
      "SAME_TENANT_KEY_EXCEPTION_STALE public.gift_notes",
    ]);
  });

  it("fails an entry whose reason names no family, a family no entry uses, a duplicate, and an unreadable list", () => {
    expect(
      judge(
        { tenant_references: [reference()] },
        list([entry({ reason: "elsewhere" })]),
      ),
    ).toContain("SAME_TENANT_KEY_EXCEPTION_INVALID public.gift_notes");
    expect(
      judge(
        { tenant_references: [reference()] },
        list([entry()], { notes: "reviewed", unused: "reviewed" }),
      ),
    ).toEqual([`SAME_TENANT_KEY_EXCEPTION_INVALID ${EXCEPTIONS_PATH}`]);
    expect(
      judge({ tenant_references: [reference()] }, list([entry(), entry()])),
    ).toEqual(["SAME_TENANT_KEY_EXCEPTION_INVALID public.gift_notes"]);
    expect(
      judge(
        { tenant_references: [reference()] },
        new Error(`${EXCEPTIONS_PATH}: unreadable`),
      ),
    ).toEqual([
      `SAME_TENANT_KEY_EXCEPTION_INVALID ${EXCEPTIONS_PATH}`,
      "SAME_TENANT_KEY_UNSCOPED public.gift_notes",
    ]);
  });
});

describe("composite SET NULL keys name the columns they null", () => {
  it("fails a composite SET NULL key with no column list when one of its columns is NOT NULL", () => {
    expect(
      judge({
        set_null_keys: [
          setNullKey(
            [
              ["tenant_id", true],
              ["retry_of", false],
            ],
            null,
          ),
        ],
      }),
    ).toEqual(["SET_NULL_KEY_NULLS_REQUIRED public.bulk_moves"]);
  });

  it("passes it once it nulls only its nullable column", () => {
    expect(
      judge({
        set_null_keys: [
          setNullKey(
            [
              ["tenant_id", true],
              ["retry_of", false],
            ],
            ["retry_of"],
          ),
        ],
      }),
    ).toEqual([]);
  });

  it("passes a composite SET NULL key with no column list when every column is nullable", () => {
    expect(
      judge({
        set_null_keys: [
          setNullKey(
            [
              ["tenant_id", false],
              ["pledge_id", false],
            ],
            null,
          ),
        ],
      }),
    ).toEqual([]);
  });

  it("fails a column list that names a NOT NULL column", () => {
    expect(
      judge({
        set_null_keys: [
          setNullKey(
            [
              ["tenant_id", true],
              ["retry_of", false],
            ],
            ["tenant_id", "retry_of"],
          ),
        ],
      }),
    ).toEqual(["SET_NULL_KEY_NULLS_REQUIRED public.bulk_moves"]);
  });
});

describe("the reviewed same-tenant key exceptions", () => {
  it("are read by the catalog gate: against a catalog with no unscoped key, every entry is stale", () => {
    const { entries } = readExceptions();

    const { failures } = evaluateTenantRlsCatalog(
      {
        tables: [],
        definers: [],
        commands: [],
        wrappers: [],
        grants: [],
        policies: [],
        published: [],
        tenant_delete_violations: [],
        tenant_update_violations: [],
        tenant_keys: [],
        tenant_references: [],
        set_null_keys: [],
      },
      { entries: [] },
    );

    expect(
      catalogFailures
        .parse(failures)
        .filter((f) => f.code === "SAME_TENANT_KEY_EXCEPTION_STALE"),
    ).toHaveLength(entries.length);
  });

  it("hold from the migration that validates the batch keys: a catalog applied through an earlier migration is not held to them, and one applied through it, or with no version, is", () => {
    const since = CATALOG_RULES_SINCE.SAME_TENANT_KEYS;
    expect(
      readdirSync("supabase/migrations").filter((f) =>
        f.startsWith(`${since}_`),
      ),
    ).toEqual(["20270152020000_validate_batch_tenant_keys.sql"]);
    const { entries } = readExceptions();

    const through = (appliedThrough?: string) => {
      const evaluated = evaluateTenantRlsCatalog(
        {
          tables: [],
          definers: [],
          commands: [],
          wrappers: [],
          grants: [],
          policies: [],
          published: [],
          tenant_delete_violations: [],
          tenant_update_violations: [],
          tenant_keys: [],
          tenant_references: [reference()],
          set_null_keys: [
            setNullKey(
              [
                ["tenant_id", true],
                ["retry_of", false],
              ],
              null,
            ),
          ],
        },
        { entries: [] },
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        appliedThrough,
      );

      const codes = catalogFailures
        .parse(evaluated.failures)
        .map((f) => f.code)
        .filter((code) => /^(SAME_TENANT_KEY|SET_NULL_KEY)_/.test(code));

      return { codes, counts: evaluated.counts };
    };

    for (const before of ["20270149010000", "20270152010000"]) {
      const earlier = through(before);
      expect(earlier.codes, before).toEqual([]);
      expect(earlier.counts.sameTenantKeys, before).toBeUndefined();
    }

    for (const appliedThrough of [since, "20270199000000", undefined]) {
      const held = through(appliedThrough);
      expect(
        held.codes.filter((c) => c === "SAME_TENANT_KEY_EXCEPTION_STALE"),
        String(appliedThrough),
      ).toHaveLength(entries.length);
      expect(
        held.codes.filter((c) => c !== "SAME_TENANT_KEY_EXCEPTION_STALE"),
        String(appliedThrough),
      ).toEqual(["SAME_TENANT_KEY_UNSCOPED", "SET_NULL_KEY_NULLS_REQUIRED"]);
      expect(held.counts.sameTenantKeys, String(appliedThrough)).toBeDefined();
    }
  });

  type Exception = ReturnType<typeof readExceptions>["entries"][number];

  function additions(base: Exception[], current: Exception[]) {
    const identity = ({ child, constraint, column, parent }: Exception) =>
      JSON.stringify([child, constraint, column, parent]);

    const allowed = new Set(base.map(identity));

    return current.filter((candidate) => !allowed.has(identity(candidate)));
  }

  it("detects replacing one exception with another even if the total stays fixed", () => {
    const first = entry();
    const second = entry({ constraint: "other_fkey" });
    const base = [first, second];
    expect(additions(base, [second])).toEqual([]);

    for (const field of ["child", "constraint", "column", "parent"]) {
      const replacement = { ...first, [field]: "different" };
      expect(additions(base, [replacement, second])).toEqual([replacement]);
    }
  });

  it("allows removal but no new or repurposed exception relative to develop", (ctx) => {
    const base = "origin/develop";

    const listing = spawnSync(
      "git",
      ["ls-tree", "--name-only", base, "--", EXCEPTIONS_PATH],
      {
        encoding: "utf-8",
      },
    );

    expect(
      listing.status === 0 || process.env.GITHUB_ACTIONS !== "true",
      "CI must have origin/develop",
    ).toBe(true);

    if (listing.status !== 0) {
      ctx.skip("no origin/develop in this checkout");

      return;
    }

    const { entries } = readExceptions();

    const previous =
      listing.stdout.trim() === ""
        ? null
        : exceptionsDocument.parse(
            JSON.parse(
              execFileSync("git", ["show", `${base}:${EXCEPTIONS_PATH}`], {
                encoding: "utf-8",
              }),
            ),
          );

    const actual =
      previous === null ? entries.length : additions(previous.entries, entries);

    expect(
      actual,
      previous === null
        ? "initial reviewed list"
        : "new or repurposed exceptions",
    ).toEqual(previous === null ? 200 : []);
  });

  it("gives each exception a reviewed reason and lists it only once", () => {
    const { description, reasons, entries } = readExceptions();
    expect(description.trim()).not.toBe("");

    for (const text of Object.values(reasons)) {
      expect(text.trim()).not.toBe("");
    }

    expect(new Set(entries.map((e) => e.reason))).toEqual(
      new Set(Object.keys(reasons)),
    );
    expect(new Set(entries.map((e) => `${e.child}|${e.constraint}`)).size).toBe(
      entries.length,
    );
  });

  it("no longer lists any key this change scoped", () => {
    const names = new Set(readExceptions().entries.map((e) => e.constraint));

    for (const name of [
      "contribution_operation_batch_items_donation_id_fkey",
      "contribution_operation_batch_items_staged_gift_id_fkey",
      "contribution_operation_batch_items_batch_id_fkey",
      "contribution_operation_batch_item_operation_audit_event_id_fkey",
      "contribution_operation_batch_items_task_id_fkey",
      "contribution_operation_batches_activity_audit_event_id_fkey",
      "contribution_operation_audit_events_donor_id_fkey",
      "contribution_notification_events_email_send_log_id_fkey",
      "follower_requests_donor_id_fkey",
    ]) {
      expect(names.has(name)).toBe(false);
    }
  });
});
