import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  test,
} from "vitest";

import {
  INTENTS,
  copyWithTermsOwner,
} from "../issue-1041/accounting-effects-harness";
import { settle } from "../issue-1041/accounting-release-harness";
import { dayIn, releaseRefunds } from "../issue-1091/refunds-harness";
import type { Gift } from "../issue-1091/refunds-harness";
import { chargeOn } from "../issue-1099/fees-harness";
import {
  readQueryRows,
  readRow,
  readText,
} from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  explainPlan,
  inTx,
  requiredFixture,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { ENTRIES, LINES } from "./accounting-entries-harness";
import { month } from "./accounting-periods-harness";
import { disputeTold } from "./dispute-books-harness";
import { CHARGED, opensWith } from "./opening-waiting-harness";
import {
  AGAIN,
  GIVEN,
  atTheEndOf,
  disputeMoved,
  failureOfTry,
  linkedChecking,
  paidOn,
  payoutBooks,
  processorFor,
  releaseAll,
} from "./payouts-harness";
import { behindTheGuards } from "./restore-check-harness";
import {
  ENDED,
  aboveTheGift,
  bookedAsCost,
  decidedBy,
  moneyOf,
  passedOn,
} from "./settle-money-harness";

type Plan = ReturnType<typeof explainPlan>;

type Story = Awaited<ReturnType<typeof told>>;

type DisputedGift = Pick<Story, "org" | "gift">;

type Expectation = {
  times: number;
  organizations: number;
  alike?: true;
  acrossCalls?: true;
};

type Step = { rows: number; calls: number; first: string };

const ALWAYS_READ = [
  "accounting_dispute_steps_not_booked",
  "accounting_gift_changes_not_booked",
  "accounting_money_facts_stored",
  "accounting_money_pairs_stored",
  "accounting_movements_booked_stored",
  "accounting_payments_by_source",
  "accounting_payments_decided_later",
  "read_money_to_settle",
];

const WITH_STANDING = ["accounting_dispute_standing", ...ALWAYS_READ];

const WITH_MOVES = ["accounting_dispute_moves", ...ALWAYS_READ];

const WITH_RETURNS = ["accounting_excess_came_back", ...WITH_MOVES];

const ADDITIONAL_READERS = [
  "accounting_dispute_standing",
  "accounting_opening_known",
  "accounting_gift_days",
];

const REFUNDS = "accounting_refund_facts_stored";

const READERS = [REFUNDS, ...ADDITIONAL_READERS, ...WITH_RETURNS];

const COPIES = 60;

const ROWS_EACH = 40;

const OTHERS_WITH_ONE = 1250;

const WITH_ONE_EACH: Expectation = {
  times: 1 + OTHERS_WITH_ONE / COPIES,
  organizations: OTHERS_WITH_ONE,
};

const EXPECTATIONS: Expectation[] = [
  { times: 1, organizations: 1 },
  { times: 4, organizations: 1 },
  { times: 45, organizations: 1, acrossCalls: true },
  { times: 150, organizations: 1, acrossCalls: true },
  WITH_ONE_EACH,
];

const STORY_EXPECTATIONS: Expectation[] = [
  ...EXPECTATIONS,
  { times: 150, organizations: 150, alike: true, acrossCalls: true },
];

const HELD_AGAINST_A_LIST = /(?:dispute|source)_id = ANY \(\$\d+\)/;

const QUERY_TEXT = /"Query Text": ("(?:[^"\\]+|\\.)*")/;

const DISPUTES = "public.gift_disputes";

const COMPONENTS = "private.settlement_components";

const PAYOUTS = "private.processor_payouts";

const RELEASED = "private.accounting_release_gifts";

const told = async (db: Client, status?: "needs_response") => {
  const books = await payoutBooks(db);

  return { ...books, ...(await aboveTheGift(db, books, status)) };
};

const moreFrom = async (
  db: Client,
  { org, listed }: Story,
  ...more: Story["listed"]
) => {
  await processorFor(db, org).counts(...listed, ...more);
};

const NOTHING = { decide: [0, 0], open: 0, settled: 0 };

const WAITING = { ...NOTHING, decide: [61, -244_000] };

const SETTLED = { ...NOTHING, settled: 61 };

async function wonBack(db: Client) {
  const { org, gift } = await passedOn(db, 20_000);
  const cents = 24_000;
  const on = dayIn(-2, 20);

  const id = await disputeTold(db, org, gift, {
    status: "needs_response",
    cents,
    on,
  });

  await disputeTold(db, org, gift, {
    status: "lost",
    cents,
    on: dayIn(-2, 24),
    id,
  });
  await releaseRefunds(db, org);

  for (const row of await decidedBy(db, org)) {
    await bookedAsCost(db, org, org.fund, readText(row.money_id));
  }

  await disputeTold(db, org, gift, { status: "won", cents, on: GIVEN, id });
  await processorFor(db, org).counts(
    disputeMoved(gift, id, on, cents),
    disputeMoved(gift, id, GIVEN, cents, { back: true }),
  );

  return { org, gift };
}

const STORIES = [
  {
    which: "that took more than its gift",
    goesOn: async () => undefined,
    readers: ALWAYS_READ,
    list: WAITING,
  },
  {
    which: "of which the provider names no payment",
    goesOn: async (db: Client, { dispute }: Story) => {
      await behindTheGuards(
        db,
        [COMPONENTS],
        `UPDATE ${COMPONENTS} SET payment_intent_id = NULL WHERE source_id = $1`,
        [dispute],
      );
    },
    expectations: [
      ...STORY_EXPECTATIONS,
      { ...WITH_ONE_EACH, acrossCalls: true as const },
    ],
    readers: WITH_STANDING,
    list: WAITING,
  },
  {
    which: "whose payment is older than the books",
    goesOn: async (db: Client, { gift }: Story) => {
      await behindTheGuards(
        db,
        [COMPONENTS],
        `UPDATE ${COMPONENTS} SET provider_created_at = provider_created_at - INTERVAL '1 year'
          WHERE reporting_category = 'charge' AND payment_intent_id = $1`,
        [gift.stage.pi],
      );
    },
    readers: ALWAYS_READ,
    list: WAITING,
  },
  {
    which: "of which the provider names the payment no more",
    goesOn: async (db: Client, story: Story) => {
      await moreFrom(db, story, {
        ...requiredFixture(story.listed.at(-1)),
        payment_intent: null,
        sha256: "e".repeat(64),
      });
    },
    readers: WITH_MOVES,
    list: WAITING,
  },
  {
    which: "of which only the excess came back",
    goesOn: async (db: Client, story: Story) => {
      await moreFrom(
        db,
        story,
        disputeMoved(story.gift, story.dispute, AGAIN, 4000, { back: true }),
      );
    },
    readers: WITH_RETURNS,
    list: NOTHING,
  },
  {
    which: "that was won before it was lost",
    status: "needs_response" as const,
    goesOn: async (db: Client, story: Story) => {
      const { org, gift, dispute } = story;

      await disputeTold(db, org, gift, {
        status: "won",
        cents: 10_000,
        on: ENDED,
        id: dispute,
      });

      await moreFrom(
        db,
        story,
        disputeMoved(gift, dispute, ENDED, 10_000, { back: true }),
      );

      await releaseAll(db, org);
    },
    readers: WITH_RETURNS,
    list: NOTHING,
  },
  {
    which: "that a person settled and that a payout took",
    goesOn: async (db: Client, { org, water, listed }: Story) => {
      await bookedAsCost(db, org, water);
      await processorFor(db, org).pays(paidOn(AGAIN, AGAIN, 26_000), listed);
      await linkedChecking(db, org);
      await releaseAll(db, org);
    },
    readers: WITH_MOVES,
    list: SETTLED,
  },
];

const rowsOf = ({ gift, stage: { donation, pi } }: Gift) => {
  const disputes = `SELECT d.id FROM ${DISPUTES} AS d WHERE d.donation_id = '${donation}'`;
  const intents = `SELECT i.id FROM ${INTENTS} AS i WHERE i.posted_gift_id = '${gift}' OR i.payout_id IN (SELECT p.payout_id FROM ${PAYOUTS} AS p)`;
  const entries = `SELECT e.id FROM ${ENTRIES} AS e WHERE e.posting_intent_id IN (${intents})`;
  const releases = `SELECT r.release_id FROM ${RELEASED} AS r WHERE r.posted_gift_id = '${gift}'`;

  return [
    {
      table: "public.donations",
      where: `t.id = '${donation}'`,
      ids: ["id", "stripe_payment_intent_id", "stripe_charge_id"],
    },
    {
      table: "public.posted_gifts",
      where: `t.id = '${gift}'`,
      ids: ["id", "staged_gift_id", "source_occurrence_key"],
    },
    {
      table: "public.posted_gift_lines",
      where: `t.posted_gift_id = '${gift}'`,
      ids: ["id"],
    },
    {
      table: "public.posted_gift_entries",
      where: `t.posted_gift_id = '${gift}'`,
      ids: ["id"],
    },
    {
      table: DISPUTES,
      where: `t.donation_id = '${donation}'`,
      ids: ["id", "dispute_id"],
    },
    {
      table: "private.gift_dispute_steps",
      where: `t.gift_dispute_id IN (${disputes})`,
      ids: [],
    },
    {
      table: "private.gift_refunds",
      where: `t.donation_id = '${donation}'`,
      ids: ["refund_id"],
    },
    {
      table: COMPONENTS,
      where: `t.payment_intent_id = '${pi}'
        OR t.source_id IN (SELECT d.dispute_id FROM ${DISPUTES} AS d WHERE d.donation_id = '${donation}')
        OR t.component_id IN (SELECT p.balance_transaction_id FROM ${PAYOUTS} AS p)`,
      ids: ["component_id", "source_id"],
    },
    {
      table: INTENTS,
      where: `t.id IN (${intents})`,
      ids: ["id", "command_id"],
    },
    {
      table: "private.accounting_effect_lines",
      where: `t.posting_intent_id IN (${intents})`,
      ids: [],
    },
    {
      table: ENTRIES,
      where: `t.id IN (${entries})`,
      ids: ["id", "command_id"],
    },
    { table: LINES, where: `t.entry_id IN (${entries})`, ids: [] },
    { table: RELEASED, where: `t.posted_gift_id = '${gift}'`, ids: [] },
    {
      table: "private.accounting_releases",
      where: `t.id IN (${releases})`,
      ids: ["id", "command_id"],
    },
    {
      table: PAYOUTS,
      where: "TRUE",
      ids: ["payout_id", "balance_transaction_id"],
    },
    { table: "private.settlement_snapshots", where: "TRUE", ids: [] },
    { table: "private.settlement_snapshot_members", where: "TRUE", ids: [] },
    {
      table: "private.accounting_payout_sources",
      where: `t.posting_intent_id IN (${intents})`,
      ids: [],
    },
    {
      table: "private.accounting_payout_counted",
      where: `t.posting_intent_id IN (${intents})`,
      ids: [],
    },
  ];
};

const tablesOf = (gift: Gift) => rowsOf(gift).map(({ table }) => table);

const COPY = `generate_series(1, ${COPIES}) AS n`;

const namesOf = (gift: Gift) => {
  const own = rowsOf(gift).flatMap(({ table, where, ids }) =>
    ids.map(
      (id) => `SELECT t.${id}::text AS id FROM ${table} AS t WHERE ${where}`,
    ),
  );

  return `CREATE TEMP TABLE renamed ON COMMIT DROP AS
    SELECT n, o.id AS was, CASE WHEN o.id ~ '^[0-9a-f]{8}-' THEN md5(o.id || n)::uuid::text
                             ELSE o.id || 'n' || n END AS now
      FROM (${own.join(" UNION ")}) AS o CROSS JOIN ${COPY}
     WHERE o.id IS NOT NULL
     UNION ALL
    SELECT n, k.was::text, k.now::text
      FROM ${DISPUTES} AS d
      JOIN private.gift_dispute_steps AS s ON s.gift_dispute_id = d.id
     CROSS JOIN ${COPY}
     CROSS JOIN LATERAL (VALUES
       (private.accounting_dispute_fact_id(d.id, s.step),
        private.accounting_dispute_fact_id(md5(d.id::text || n)::uuid, s.step)),
       (private.accounting_money_excess_id(d.id, s.step),
        private.accounting_money_excess_id(md5(d.id::text || n)::uuid, s.step))) AS k(was, now)
     WHERE d.donation_id = '${gift.stage.donation}'
     UNION ALL
    SELECT n, private.accounting_refund_fact_id(e.posted_gift_id, e.source_key, e.entry_kind)::text,
           private.accounting_refund_fact_id(md5(e.posted_gift_id::text || n)::uuid,
             split_part(e.source_key, '/', 1) || 'n' || n || '/', e.entry_kind)::text
      FROM public.posted_gift_entries AS e CROSS JOIN ${COPY}
     WHERE e.posted_gift_id = '${gift.gift}' AND e.entry_kind = 'refund_reversal'
     UNION ALL
    SELECT n, private.accounting_payout_fact_id(p.settlement_account_id, p.payout_id, e.event)::text,
           private.accounting_payout_fact_id(
             p.settlement_account_id, p.payout_id || 'n' || n, e.event)::text
      FROM ${PAYOUTS} AS p CROSS JOIN ${COPY}
     CROSS JOIN (VALUES ('payout_left'), ('payout_arrived')) AS e(event)`;
};

const WITH_NEW_NAMES = `
  CREATE FUNCTION pg_temp.renamed(p_row JSONB, p_n INTEGER) RETURNS JSONB LANGUAGE plpgsql AS $$
  DECLARE
    v_row TEXT := p_row;
    v_id RECORD;
  BEGIN
    FOR v_id IN
      SELECT r.was, r.now FROM pg_temp.renamed AS r
       WHERE r.n = p_n AND strpos(p_row::TEXT, r.was) > 0
    LOOP
      v_row := replace(v_row, v_id.was, v_id.now);
    END LOOP;

    RETURN v_row::JSONB || (
      SELECT COALESCE(jsonb_object_agg(regexp_replace(c.key, '_content$', '') || '_sha256',
               encode(sha256(convert_to(c.value, 'UTF8')), 'hex')), '{}')
        FROM jsonb_each_text(v_row::JSONB) AS c WHERE c.key ~ 'content$'
    ) || CASE WHEN p_row ? 'sequence'
           THEN jsonb_build_object('sequence', (p_row ->> 'sequence')::INTEGER + 1000 * p_n)
           ELSE '{}' END;
  END $$`;

async function manyLike(db: Client, gift: Gift) {
  const rows = rowsOf(gift);

  await behindTheGuards(
    db,
    tablesOf(gift),
    [
      namesOf(gift),
      "CREATE INDEX ON renamed (n)",
      WITH_NEW_NAMES,
      `ALTER TABLE ${DISPUTES} ALTER COLUMN reserved_cents DROP EXPRESSION`,
      ...rows.map(({ table }) => `ALTER TABLE ${table} SET (fillfactor = 10)`),
      ...rows.map(
        ({ table, where }) => `INSERT INTO ${table}
          SELECT made.*
            FROM ${table} AS t CROSS JOIN ${COPY}
           CROSS JOIN LATERAL jsonb_populate_record(t, pg_temp.renamed(to_jsonb(t), n)) AS made
           WHERE ${where}`,
      ),
      `ANALYZE ${tablesOf(gift).join(", ")}`,
    ].join(";\n"),
  );
}

const nodes = (plan: Plan): Plan[] => [
  plan,
  ...(plan.Plans ?? []).flatMap(nodes),
];

const rowsTakenUp = (plan: Plan) =>
  (plan["Actual Rows"] +
    (plan["Rows Removed by Filter"] ?? 0) +
    Number(plan["Rows Removed by Join Filter"] ?? 0) +
    (plan["Rows Removed by Index Recheck"] ?? 0)) *
  plan["Actual Loops"] *
  (HELD_AGAINST_A_LIST.test(plan.Filter ?? "") ? COPIES : 1);

const described = (reader: string, plan: Plan) =>
  [
    `${reader}: ${plan["Node Type"]}`,
    plan["Relation Name"] ?? plan["CTE Name"],
    plan["Index Cond"] ?? plan["Merge Cond"] ?? plan["Hash Cond"],
    plan["Join Filter"] ?? plan.Filter,
    `${plan["Actual Rows"]} rows in each of ${plan["Actual Loops"]} loops`,
  ]
    .filter(Boolean)
    .join(", ");

const flat = (statement: string) =>
  statement
    .replaceAll(/\bINTO v_\w+(?:,\s*v_\w+)*/g, " ")
    .replaceAll(/\s+/g, " ")
    .trim();

async function plansOf(
  db: Client,
  read: () => Promise<void>,
  { acrossCalls }: Pick<Expectation, "acrossCalls"> = {},
) {
  await role(db, null);

  const readers = readQueryRows(
    await db.query(
      `SELECT p.proname::text AS name, p.prosrc AS body FROM pg_proc AS p
        WHERE p.proname = ANY($1) AND p.pronamespace IN ('private'::regnamespace, 'tenant_guard'::regnamespace)
        ORDER BY p.proname`,
      [READERS],
    ),
  ).map(({ name, body }) => ({
    name: readText(name),
    body: flat(readText(body)),
  }));

  const seen = new Set<string>();
  const names = new Map<string, string>();
  const steps = new Map<string, Step>();

  let statements = 0;

  const nameOf = (text: string) => {
    const statement = flat(readText(JSON.parse(text)));
    const reader = readers.find(({ body }) => body.includes(statement))?.name;

    if (reader) {
      seen.add(reader);
    }

    return reader ?? statement.slice(0, 100);
  };

  const collect = ({ message }: { message?: string }) => {
    const text = QUERY_TEXT.exec(message ?? "")?.[1];

    if (!message || !text) {
      return;
    }

    const name = names.get(text) ?? nameOf(text);
    names.set(text, name);
    statements += 1;

    for (const [place, plan] of nodes(explainPlan(message)).entries()) {
      const step = `${place} of ${acrossCalls && seen.has(name) ? text : statements}`;

      const { rows, calls, first } = steps.get(step) ?? {
        rows: 0,
        calls: 0,
        first: described(name, plan),
      };

      steps.set(step, {
        rows: rows + rowsTakenUp(plan),
        calls: calls + 1,
        first,
      });
    }
  };

  await db.query(`LOAD 'auto_explain';
    SET LOCAL enable_seqscan = off; SET LOCAL plan_cache_mode = 'force_custom_plan';
    SET LOCAL auto_explain.log_analyze = on; SET LOCAL auto_explain.log_timing = off;
    SET LOCAL auto_explain.log_nested_statements = on; SET LOCAL auto_explain.log_format = 'json';
    SET LOCAL client_min_messages = 'log'; SET LOCAL auto_explain.log_min_duration = 0`);
  db.on("notice", collect);

  try {
    await read();
  } finally {
    db.off("notice", collect);
    await role(db, null);
    await db.query(
      "SET LOCAL auto_explain.log_min_duration = -1; SET LOCAL client_min_messages = 'notice'",
    );
  }

  const tooMany: string[] = [];

  for (const { rows, calls, first } of steps.values()) {
    if (rows > ROWS_EACH * COPIES) {
      tooMany.push(`${first}, ${rows} rows taken up in ${calls} calls`);
    }
  }

  return { readers: [...seen].toSorted(), tooMany };
}

const countsIn = (list: Awaited<ReturnType<typeof moneyOf>>) => {
  if ("error" in list) {
    return list;
  }

  const [decide, open, settled] = [
    readRow(list.decide),
    readRow(list.open),
    readRow(list.settled),
  ];

  return {
    decide: [decide.count, decide.amount],
    open: open.count,
    settled: settled.count,
  };
};

const AS_THE_ONLY_ONE_THAT_SETTLED = `
  UPDATE pg_catalog.pg_statistic AS s
     SET stadistinct = CASE a.attname
           WHEN 'tenant_id' THEN s.stadistinct * $2::real ELSE s.stadistinct END,
         stanumbers1 = CASE a.attname
           WHEN 'tenant_id' THEN s.stanumbers1
           ELSE ARRAY(SELECT share / $2::real FROM unnest(s.stanumbers1) AS share) END
    FROM pg_catalog.pg_attribute AS a
   WHERE a.attrelid = s.starelid AND a.attnum = s.staattnum
     AND s.starelid = ANY($1::regclass[]) AND a.attname IN ('tenant_id', 'source_event')`;

const AS_ONE_OF_MANY_ALIKE = `
  UPDATE pg_catalog.pg_statistic AS s SET stadistinct = s.stadistinct * $2::real
    FROM pg_catalog.pg_attribute AS a
   WHERE a.attrelid = s.starelid AND a.attnum = s.staattnum AND s.stadistinct > 0
     AND s.starelid = ANY($1::regclass[])
     AND a.attname IN ('tenant_id', 'legal_entity_id', 'settlement_account_id',
                       'provider_account_ref', 'account', 'account_id')`;

async function estimate(db: Client, gift: Gift, expected: Expectation) {
  await db.query("SAVEPOINT expected");
  await db.query(
    expected.alike ? AS_ONE_OF_MANY_ALIKE : AS_THE_ONLY_ONE_THAT_SETTLED,
    [tablesOf(gift), expected.organizations],
  );
  await db.query(
    `UPDATE pg_catalog.pg_class SET reltuples = reltuples * $2
      WHERE reltuples > 0
        AND (oid = ANY($1::regclass[])
             OR oid IN (SELECT i.indexrelid FROM pg_catalog.pg_index AS i
                         WHERE i.indrelid = ANY($1::regclass[])))`,
    [tablesOf(gift), expected.times],
  );
}

async function readExpecting(
  db: Client,
  { org, gift }: DisputedGift,
  expected: Expectation,
) {
  await estimate(db, gift, expected);
  let list: Awaited<ReturnType<typeof moneyOf>> = { error: null };

  const read = async () => {
    list = await moneyOf(db, org);
  };

  const plans = await plansOf(db, read, expected);

  await db.query("ROLLBACK TO SAVEPOINT expected");

  return { expected, list: countsIn(list), ...plans };
}

async function returnedLosses(
  db: Client,
  { org, gift }: DisputedGift,
  expected: Expectation,
) {
  await estimate(db, gift, expected);

  const plans = await plansOf(
    db,
    async () => {
      const result = await db.query(
        `SELECT f.posted_gift_id, f.event, f.amount::int AS cents
         FROM private.accounting_native_preparations AS p
         JOIN private.accounting_native_decisions AS d
           ON d.tenant_id = p.tenant_id AND d.legal_entity_id = p.legal_entity_id
          AND d.preparation = p.preparation AND d.outcome = 'approved'
         JOIN public.posted_gifts AS g
           ON g.tenant_id = p.tenant_id AND g.legal_entity_id = p.legal_entity_id
        CROSS JOIN LATERAL private.accounting_refund_facts_stored(
          p.tenant_id, p.legal_entity_id, p.opening_date, d.decided_at, NULL, NULL, g.id) AS f
        WHERE p.tenant_id = $1 AND p.legal_entity_id = $2`,
        [org.tenant, org.entity],
      );

      const rows = readQueryRows(result);

      expect(new Set(rows.map((row) => row.posted_gift_id)).size).toBe(61);
      expect(rows).toMatchObject(
        Array.from({ length: 61 }, () => ({
          event: "dispute_won_after_loss",
          cents: 20_000,
        })),
      );
    },
    { acrossCalls: true },
  );

  await db.query("ROLLBACK TO SAVEPOINT expected");

  return plans;
}

async function costOf(
  db: Client,
  story: DisputedGift,
  readers: string[],
  expectations: Expectation[],
) {
  await settle(db);
  await manyLike(db, story.gift);
  const seen = new Set<string>();
  const reads = [];

  for (const expected of expectations) {
    const { readers: observed, ...read } = await readExpecting(
      db,
      story,
      expected,
    );

    for (const reader of observed) {
      if (!ADDITIONAL_READERS.includes(reader) || readers.includes(reader)) {
        seen.add(reader);
      }
    }

    reads.push(read);
  }

  return { readers: [...seen].toSorted(), reads };
}

const expectedReads = (
  readers: string[],
  list: typeof NOTHING,
  expectations: Expectation[],
) => ({
  readers: readers.toSorted(),
  reads: expectations.map((expected) => ({ expected, list, tooMany: [] })),
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "#3702 books in Asym: the work for unexplained money grows with the disputes, not with their square",
  { timeout: 240_000 },
  () => {
    let copy: Awaited<ReturnType<typeof copyWithTermsOwner>>;
    let db: Client;
    let lost: Story;

    beforeAll(async () => {
      copy = await copyWithTermsOwner();
      db = new Client({ connectionString: copy.url });
      await db.connect();
      await db.query("BEGIN");
      lost = await told(db);
      await db.query("COMMIT");
    }, 300_000);

    afterEach(async () => {
      await db.query(`VACUUM ${tablesOf(lost.gift).join(", ")}`);
    });

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    it("counts work in a nested statement outside the named readers", () =>
      inTx(db, async () => {
        const plans = await plansOf(db, async () => {
          await db.query(`DO $$ BEGIN
            PERFORM pg_catalog.count(*) FROM pg_catalog.generate_series(1, ${COPIES * COPIES});
          END $$`);
        });

        expect(plans).toEqual({
          readers: [],
          tooMany: [
            expect.stringContaining(`${COPIES * COPIES} rows taken up`),
          ],
        });
      }));

    it("counts each won dispute once when both its loss and its excess were settled by hand", () =>
      inTx(db, async () => {
        const story = await wonBack(db);

        const readers = [
          ...WITH_RETURNS,
          "accounting_dispute_standing",
          "accounting_opening_known",
        ];

        await expect(costOf(db, story, readers, EXPECTATIONS)).resolves.toEqual(
          expectedReads(
            readers,
            { decide: [61, 1_464_000], open: 0, settled: 122 },
            EXPECTATIONS,
          ),
        );

        for (const expected of EXPECTATIONS) {
          const refundPlans = await returnedLosses(db, story, expected);
          expect(refundPlans.readers).toContain(REFUNDS);
          expect(refundPlans.readers).toContain("accounting_gift_days");
          expect(refundPlans.tooMany).toEqual([]);
        }

        const rows = await decidedBy(db, story.org);
        expect(new Set(rows.map((row) => row.contribution_id)).size).toBe(61);
        expect(rows).toMatchObject(
          Array.from({ length: 61 }, () => ({
            kind: "loss",
            amount: 24_000,
            confirm: true,
          })),
        );
      }));

    it("takes up at most forty rows a step for each of many payments from before the books that wait in Giving", () =>
      inTx(db, async () => {
        const { org } = await opensWith(db, {
          opening: 3000,
          posted: [3000],
          waiting: Array.from({ length: COPIES }, () => 3000),
        });

        await db.query(`ANALYZE ${COMPONENTS}, public.donations`);

        const { readers, tooMany } = await plansOf(db, async () => {
          await moneyOf(db, org);
          await atTheEndOf(db, org, month(-3));
        });

        expect(readers).toContain("accounting_payments_decided_later");
        expect(tooMany).toStrictEqual([]);
      }));

    it("takes up at most forty rows a step for each of many payments that failed before the books", () =>
      inTx(db, async () => {
        const { org, processor } = await opensWith(db, {
          opening: 3000,
          posted: [3000],
          waiting: [],
        });

        const tries = Array.from({ length: COPIES }, () =>
          chargeOn(CHARGED, 3000, 0),
        );

        await processor.counts(
          ...tries,
          ...tries.map((tried) => failureOfTry(tried, CHARGED)),
        );
        await db.query(`ANALYZE ${COMPONENTS}, public.donations`);

        const { readers, tooMany } = await plansOf(db, async () => {
          await moneyOf(db, org);
          await atTheEndOf(db, org, month(-3));
        });

        expect(readers).toContain("accounting_payments_decided_later");
        expect(tooMany).toStrictEqual([]);
      }));

    it.each(STORIES)(
      "takes up at most forty rows a step for each of many disputes $which, however many of them the planner expects",
      ({ status, goesOn, readers, list, expectations = STORY_EXPECTATIONS }) =>
        inTx(db, async () => {
          const story = status ? await told(db, status) : lost;
          await goesOn(db, story);
          await expect(
            costOf(db, story, readers, expectations),
          ).resolves.toEqual(expectedReads(readers, list, expectations));
        }),
    );
  },
);
