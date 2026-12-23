import { isRecord } from "../../../../packages/api/src/shared/json-coerce";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import {
  afterAll,
  assert,
  beforeAll,
  describe,
  expect,
  it,
  test,
} from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB } from "./wp8a-rest2a-harness";
import { readRow, readText } from "./postgres-result";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const productFiles = (...pattern: string[]) => {
  try {
    return execFileSync(
      "git",
      [
        "grep",
        "-l",
        ...pattern,
        "--",
        "apps",
        "packages",
        ":!*.test.*",
        ":!*.spec.*",
        ":!*.md",
      ],
      { encoding: "utf-8" },
    )
      .split("\n")
      .filter(
        (file) =>
          Boolean(file) &&
          file !== "packages/database/types/supabase.generated.ts",
      )
      .sort();
  } catch (error) {
    if (isRecord(error) && error.status === 1) {
      return [];
    }

    throw error;
  }
};

const WRITE_CALL = /\.(insert|update|upsert|delete)\(/;

const chains = (text: string, from: RegExp) =>
  [...text.matchAll(from)].map((match) => ({
    at: match.index,
    text: text.slice(match.index, text.indexOf(";", match.index)),
  }));

const TABLE_FROM = /\.from\(\s*["']staged_gift_allocations["']\s*\)/g;
const VARIABLE_FROM = /\.from\(\s*[A-Za-z_$][\w$]*\s*\)/g;

const STAGED_GIFTS = "packages/api/src/giving/staged-gifts.ts";

const TABLE_FILES: readonly {
  file: string;
  tableCalls: number;
  writes: number;
  reason: string;
}[] = [
  {
    file: "packages/api/src/admin/contribution-operations/detail-read-model.ts",
    tableCalls: 0,
    writes: 0,
    reason: "names the table in a field's description only",
  },
  {
    file: "packages/api/src/admin/contribution-operations/operations.ts",
    tableCalls: 1,
    writes: 0,
    reason: "reads one gift's lines",
  },
  {
    file: "packages/api/src/admin/contribution-shared/row-inputs.ts",
    tableCalls: 1,
    writes: 0,
    reason: "reads the listed gifts' lines",
  },
  {
    file: "packages/api/src/admin/funds/summary.ts",
    tableCalls: 1,
    writes: 0,
    reason:
      "reads the open line-based gifts' lines to count organization-fund gifts awaiting review (AL-2681 WP8d PR 2)",
  },
  {
    file: STAGED_GIFTS,
    tableCalls: 2,
    writes: 1,
    reason:
      "writes one initial line in ensureInitialAllocation, which only stageGiftFromStripeDonation calls, and no file calls stageGiftFromStripeDonation, so no route reaches it",
  },
];

const SQL_WRITERS: readonly {
  fn: string;
  paths: { rpc: string; callers: string[]; reason: string }[];
}[] = [
  {
    fn: "private.parked_held_collection",
    paths: [
      {
        rpc: "resolve_parked_provider_work",
        callers: ["packages/api/src/admin/contribution-operations/parked.ts"],
        reason:
          "the selected staff command locks each destination and refuses a closed or hidden fund before recording held staff lines",
      },
    ],
  },
  {
    fn: "private.recurring_gift",
    paths: [
      {
        rpc: "apply_invoice",
        callers: [
          "packages/api/src/donate/money-schedule.ts",
          "packages/api/src/stripe/payment-events-webhook.ts",
        ],
        reason:
          "applies a paid invoice to the commitment's stored line targets",
      },
      {
        rpc: "adopt_recurring_invoice_case",
        callers: ["packages/api/src/admin/recurring/service.ts"],
        reason:
          "adopts a held payment against the commitment's lines, checking the sum, currency and destination before posting",
      },
    ],
  },
  {
    fn: "public.replace_staged_gift_allocations",
    paths: [
      {
        rpc: "replace_staged_gift_allocations",
        callers: [],
        reason: "no file under apps/ or packages/ calls it",
      },
    ],
  },
  {
    fn: "tenant_guard.money_apply_payment_event",
    paths: [
      {
        rpc: "apply_payment_outcome",
        callers: [
          "packages/api/src/donate/money-schedule.ts",
          "packages/api/src/stripe/payment-events-webhook.ts",
        ],
        reason:
          "copies sealed checkout lines after fund eligibility checks; a gift begun before its fund closed still posts to it (add-organization-level-funds, Closed Fund Rule)",
      },
    ],
  },
  {
    fn: "tenant_guard.review_staged_gift_allocations",
    paths: [
      {
        rpc: "review_staged_gift_allocations",
        callers: ["packages/api/src/admin/contributions/posting-commands.ts"],
        reason:
          "refuses staged_gift_allocation_fund_unavailable for a new line in a closed or hidden fund, and for more than the donor gave a closed or hidden fund",
      },
    ],
  },
];

describe("AL-2681 WP8d PR 1 (R1): no road places a line-based gift's line in a closed or hidden fund", () => {
  it("no file under apps/ or packages/ calls public.replace_staged_gift_allocations, which writes a gift's lines without the fund-state check", () => {
    expect(productFiles("-w", "replace_staged_gift_allocations")).toEqual([]);
  });

  it.each(TABLE_FILES)(
    "every product file that names public.staged_gift_allocations is listed: $file ($reason)",
    ({ file, tableCalls, writes }) => {
      expect(productFiles("-w", "staged_gift_allocations")).toEqual(
        TABLE_FILES.map((entry) => entry.file).sort(),
      );
      const text = readFileSync(file, "utf-8");
      const table = chains(text, TABLE_FROM);
      expect(table).toHaveLength(tableCalls);
      expect(table.filter((call) => WRITE_CALL.test(call.text))).toHaveLength(
        writes,
      );
      expect(
        chains(text, VARIABLE_FROM).filter((call) =>
          WRITE_CALL.test(call.text),
        ),
      ).toEqual([]);
    },
  );

  it("the one product write sits in ensureInitialAllocation, only stageGiftFromStripeDonation calls that, and no file calls stageGiftFromStripeDonation", () => {
    const text = readFileSync(STAGED_GIFTS, "utf-8");
    const helper = text.indexOf("\nasync function ensureInitialAllocation(");

    const stage = text.indexOf(
      "\nexport async function stageGiftFromStripeDonation(",
    );

    const afterStage = text.indexOf("\nexport ", stage + 1);
    expect(helper).toBeGreaterThan(0);
    expect(stage).toBeGreaterThan(helper);

    const write = chains(text, TABLE_FROM).find((call) =>
      WRITE_CALL.test(call.text),
    );

    assert.isDefined(write);
    expect(write.at).toBeGreaterThan(helper);
    expect(write.at).toBeLessThan(stage);

    const calls: number[] = [];

    for (const match of text.matchAll(/\bensureInitialAllocation\(/g)) {
      if (match.index !== helper + "\nasync function ".length) {
        calls.push(match.index);
      }
    }

    expect(calls.length).toBeGreaterThan(0);

    for (const at of calls) {
      expect(at).toBeGreaterThan(stage);
      expect(at).toBeLessThan(afterStage);
    }

    expect(productFiles("-w", "stageGiftFromStripeDonation")).toEqual([
      STAGED_GIFTS,
    ]);
    expect(text.match(/\bstageGiftFromStripeDonation\b/g)).toHaveLength(1);
  });

  it.each(
    SQL_WRITERS.flatMap(({ fn, paths }) =>
      paths.map((path) => ({ fn, ...path })),
    ),
  )(
    "every product caller of a SQL writer of the table is listed: $fn through $rpc ($reason)",
    ({ rpc, callers }) => {
      expect(productFiles("-F", `"${rpc}"`)).toEqual(callers);
    },
  );
});

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8d PR 1 (R1): the live writers of public.staged_gift_allocations are the listed ones, each with its check (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const functionsWhere = async (pattern: string) =>
      (
        await db.query(
          `SELECT DISTINCT n.nspname || '.' || p.proname AS fn
             FROM pg_catalog.pg_proc AS p
             JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
            WHERE p.prosrc ~* $1
            ORDER BY 1`,
          [pattern],
        )
      ).rows.map((row) => readText(readRow(row).fn));

    const bodiesOf = async (fn: string) =>
      (
        await db.query(
          `SELECT p.prosrc
             FROM pg_catalog.pg_proc AS p
             JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
            WHERE n.nspname || '.' || p.proname = $1`,
          [fn],
        )
      ).rows.map((row) => readText(readRow(row).prosrc));

    it("the functions whose body writes public.staged_gift_allocations are exactly the listed ones", async () => {
      await expect(
        functionsWhere(
          String.raw`(insert\s+into|update|delete\s+from)\s+public\.staged_gift_allocations\M`,
        ),
      ).resolves.toEqual(SQL_WRITERS.map((writer) => writer.fn).sort());
    });

    it("payment apply and held adoption have only their listed callers and both intake-line writers lock and check fund availability", async () => {
      expect(
        (await functionsWhere(String.raw`money_apply_payment_event\M`)).filter(
          (fn) => fn !== "tenant_guard.money_apply_payment_event",
        ),
      ).toEqual([
        "tenant_guard.apply_payment_outcome",
        "tenant_guard.resolve_parked_provider_work",
      ]);
      await expect(
        functionsWhere(
          String.raw`(insert\s+into|update|delete\s+from)\s+public\.donation_intake_lines\M`,
        ),
      ).resolves.toEqual([
        "private.parked_held_collection",
        "private.recurring_gift",
        "tenant_guard.begin_line_gift",
        "tenant_guard.set_gift_line_deductibility",
      ]);

      const [answer] = await bodiesOf(
        "tenant_guard.set_gift_line_deductibility",
      );

      const assigned = answer?.match(
        /UPDATE public\.donation_intake_lines AS l\s+SET([\s\S]*?)WHERE/,
      )?.[1];

      expect(
        [...(assigned ?? "").matchAll(/(\w+) = /g)].map(([, column]) => column),
      ).toEqual([
        "deductibility_policy",
        "goods_services_fmv",
        "quid_pro_quo",
        "in_kind_description",
      ]);
      await expect(
        functionsWhere(String.raw`private\.parked_held_collection\M`),
      ).resolves.toEqual(["tenant_guard.resolve_parked_provider_work"]);
      const [held] = await bodiesOf("private.parked_held_collection");
      expect(held).toContain("ORDER BY f.id FOR SHARE");
      expect(held).toContain("f.is_active AND f.public_visibility<>'hidden'");
      const [begin, ...others] = await bodiesOf("tenant_guard.begin_line_gift");
      expect(others).toEqual([]);
      expect(begin).toMatch(
        /FROM public\.funds AS f\s+WHERE f\.tenant_id = p_tenant_id\s+AND f\.id IN \([\s\S]*?\)\s+ORDER BY f\.id\s+FOR KEY SHARE;/,
      );
      expect(begin).toContain(
        "IF v_active IS NOT TRUE OR (v_line.value ? 'fund_id' AND v_visibility = 'hidden') THEN",
      );
    });

    it("tenant_guard.review_staged_gift_allocations refuses a closed or hidden fund as a new destination and above what the donor gave it", async () => {
      const [review, ...others] = await bodiesOf(
        "tenant_guard.review_staged_gift_allocations",
      );

      expect(others).toEqual([]);
      expect(review).toContain(
        "AND (v_fund_active IS NOT TRUE OR v_fund_visibility = 'hidden')",
      );
      expect(review).toContain(
        "WHERE (f.is_active IS NOT TRUE OR f.public_visibility = 'hidden')",
      );
      expect(
        readText(review).match(
          /RAISE EXCEPTION 'staged_gift_allocation_fund_unavailable'/g,
        ),
      ).toHaveLength(2);
    });

    it("anon and authenticated hold no write on public.staged_gift_allocations or public.donation_intake_lines", async () => {
      const writesHeld = async () =>
        (
          await db.query(
            `SELECT r || ' ' || t || ' ' || priv AS grant
               FROM unnest(ARRAY['anon', 'authenticated']) AS r,
                    unnest(ARRAY['public.staged_gift_allocations', 'public.donation_intake_lines']) AS t,
                    unnest(ARRAY['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) AS priv
              WHERE CASE
                      WHEN priv IN ('INSERT', 'UPDATE')
                        THEN pg_catalog.has_any_column_privilege(r, t, priv)
                      ELSE pg_catalog.has_table_privilege(r, t, priv)
                    END
              ORDER BY 1`,
          )
        ).rows.map((row) => readText(readRow(row).grant));

      await db.query("BEGIN");

      try {
        await db.query(
          "GRANT UPDATE (fund_id) ON public.staged_gift_allocations TO authenticated",
        );
        await expect(
          writesHeld(),
          "a column-only grant is a write the signed-in role holds",
        ).resolves.toEqual([
          "authenticated public.staged_gift_allocations UPDATE",
        ]);
      } finally {
        await db.query("ROLLBACK");
      }

      await expect(writesHeld()).resolves.toEqual([]);
    });
  },
);
