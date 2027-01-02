import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import {
  addEntity,
  grantAllEntities,
} from "../issue-1041/accounting-doorway-harness";
import { effectsKit } from "../issue-1041/accounting-effects-harness";
import { addFund } from "../issue-1055/fund-mapping-harness";
import { allowOldEntries, postEntry } from "../issue-1140/occurrences-harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { month } from "../issue-3702/accounting-periods-harness";
import {
  CLOSE_TABLES,
  balances,
  changedReview,
  capture,
  checkedAgainFrom,
  cyclesFor,
  flush,
  frozen,
  give,
  link,
  settleAgain,
  startEntities,
  startEntity,
  startedOrg,
  supportAccount,
} from "./support-cycle-harness";
import {
  correctedAt,
  dayIn,
  giftOn,
  movedTo,
  noonOf,
  refunded,
  toAmount,
} from "./support-cycle-gifts";
import type { CycleOrg, Started } from "./support-cycle-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

const CHANGES = [
  {
    name: "a line that says more, on both sides of the header",
    sql: `UPDATE private.field_account_close_lines SET increase_minor = increase_minor + 100, closing_minor = closing_minor + 100
           WHERE tenant_id = $1 AND number = 1 AND field_account_id = $2;
          UPDATE private.field_account_closes SET account_increase = account_increase + 100, account_closing = account_closing + 100,
                 control_decrease = control_decrease - 100, control_closing = control_closing - 100
           WHERE tenant_id = $1 AND number = 1`,
    faults: ["1:lines", "1:manifest", "1:totals", "2:continuity"],
    sealed: ["1:manifest"],
  },
  {
    name: "the same amount moved from one line to another",
    sql: `UPDATE private.field_account_close_lines
             SET increase_minor = increase_minor + CASE WHEN field_account_id = $2 THEN 700 ELSE -700 END,
                 closing_minor = closing_minor + CASE WHEN field_account_id = $2 THEN 700 ELSE -700 END
           WHERE tenant_id = $1 AND number = 1`,
    faults: ["1:lines", "1:manifest", "2:continuity"],
    sealed: [],
  },
  {
    name: "an item that is gone",
    sql: "DELETE FROM private.field_account_close_items WHERE tenant_id = $1 AND position = 1",
    faults: ["1:items", "1:manifest"],
    sealed: [],
  },
  {
    name: "an item that is gone after it had waited for its cycle",
    sql: "DELETE FROM private.field_account_close_items WHERE tenant_id = $1 AND position = 4",
    faults: ["3:items", "3:manifest"],
    sealed: [],
  },
  {
    name: "an item in another close",
    sql: "UPDATE private.field_account_close_items SET number = 2 WHERE tenant_id = $1 AND position = 1",
    faults: ["1:items", "1:manifest", "2:items", "2:manifest"],
    sealed: [],
  },
  {
    name: "a late item that is called on time",
    sql: "UPDATE private.field_account_close_items SET timing = 'in_cycle' WHERE tenant_id = $1 AND timing = 'late'",
    faults: ["2:items", "2:manifest"],
    sealed: [],
  },
  {
    name: "one gift counted twice and an equal one left out",
    sql: `ALTER TABLE private.field_account_ingestion DROP CONSTRAINT field_account_ingestion_occurrence_key;
          UPDATE private.field_account_ingestion SET occurrence_id = (
            SELECT occurrence_id FROM private.field_account_ingestion WHERE tenant_id = $1 AND position = 1)
           WHERE tenant_id = $1 AND position = 2`,
    faults: ["1:manifest"],
    sealed: [],
  },
  {
    name: "two places in the wrong order",
    sql: `ALTER TABLE private.field_account_ingestion DROP CONSTRAINT field_account_ingestion_occurrence_key;
          UPDATE private.field_account_ingestion AS i SET occurrence_id = o.occurrence_id
            FROM private.field_account_ingestion AS o
           WHERE i.tenant_id = $1 AND o.tenant_id = $1 AND i.position IN (1, 3) AND o.position = 4 - i.position`,
    faults: ["1:order"],
    sealed: [],
  },
  {
    name: "a place that is gone",
    sql: "DELETE FROM private.field_account_ingestion WHERE tenant_id = $1 AND position = 2",
    faults: ["1:items", "1:lines", "1:manifest", "1:order", "1:totals"],
    sealed: [],
  },
  {
    name: "a place that is gone after its item had waited for its cycle",
    sql: "DELETE FROM private.field_account_ingestion WHERE tenant_id = $1 AND position = 4",
    faults: ["1:order", "3:items", "3:lines", "3:manifest", "3:totals"],
    sealed: [],
  },
  {
    name: "a place that names an item in another currency",
    sql: `UPDATE private.field_account_occurrences SET currency = 'eur'
           WHERE id = (SELECT occurrence_id FROM private.field_account_ingestion WHERE tenant_id = $1 AND position = 1)`,
    faults: ["1:items", "1:lines", "1:manifest", "1:order", "1:totals"],
    sealed: [],
  },
  {
    name: "a place that names an item of another Legal Entity",
    sql: `UPDATE private.field_account_occurrences SET legal_entity_id = gen_random_uuid()
           WHERE id = (SELECT occurrence_id FROM private.field_account_ingestion WHERE tenant_id = $1 AND position = 1)`,
    faults: ["1:items", "1:lines", "1:manifest", "1:order", "1:totals"],
    sealed: [],
  },
  {
    name: "an item with another day",
    sql: `UPDATE private.field_account_occurrences SET occurred_on = '2026-02-03'
           WHERE id = (SELECT occurrence_id FROM private.field_account_ingestion WHERE tenant_id = $1 AND position = 1)`,
    faults: [
      "1:items",
      "1:lines",
      "1:totals",
      "2:items",
      "2:lines",
      "2:totals",
    ],
    sealed: [],
  },
  {
    name: "an entry with another amount",
    sql: `UPDATE private.field_account_entries SET amount_minor = amount_minor * 2
           WHERE occurrence_id = (SELECT occurrence_id FROM private.field_account_ingestion WHERE tenant_id = $1 AND position = 1)`,
    faults: ["1:lines", "1:totals"],
    sealed: [],
  },
  {
    name: "another end, and the next start with it",
    sql: `UPDATE private.field_account_closes
             SET cycle_end = CASE number WHEN 1 THEN '2026-01-31' ELSE cycle_end END::date,
                 cycle_start = CASE number WHEN 2 THEN '2026-01-31' ELSE cycle_start END::date
           WHERE tenant_id = $1`,
    faults: [
      "1:assessment",
      "1:boundary",
      "1:manifest",
      "2:boundary",
      "2:manifest",
    ],
    sealed: ["1:boundary", "1:manifest", "2:boundary", "2:manifest"],
  },
  {
    name: "another cursor, and the next one with it",
    sql: `UPDATE private.field_account_closes
             SET captured_cursor = CASE number WHEN 1 THEN 2 ELSE captured_cursor END,
                 previous_cursor = CASE number WHEN 2 THEN 2 ELSE previous_cursor END
           WHERE tenant_id = $1`,
    faults: [
      "1:items",
      "1:lines",
      "1:manifest",
      "1:totals",
      "2:items",
      "2:lines",
      "2:manifest",
      "2:totals",
    ],
    sealed: ["1:manifest", "2:manifest"],
  },
  {
    name: "a manifest with other words and its own digest",
    sql: `UPDATE private.field_account_closes AS c
             SET content = n.content, content_sha256 = encode(sha256(convert_to(n.content, 'UTF8')), 'hex')
            FROM (SELECT number, jsonb_set(content::jsonb, '{review,accounts}', '7')::text AS content
                    FROM private.field_account_closes WHERE tenant_id = $1) AS n
           WHERE c.tenant_id = $1 AND c.number = 1 AND n.number = 1`,
    faults: ["1:manifest", "2:boundary"],
    sealed: ["1:manifest", "2:boundary"],
  },
  {
    name: "a month without its determination",
    sql: "DELETE FROM private.field_account_assessment_determinations WHERE tenant_id = $1 AND number = 2",
    faults: ["2:assessment"],
    sealed: [],
  },
  {
    name: "a determination that belongs to another close",
    sql: "UPDATE private.field_account_assessment_determinations SET number = 2 WHERE tenant_id = $1 AND number = 1",
    faults: ["1:assessment", "2:assessment"],
    sealed: [],
  },
  {
    name: "a cadence that was not there",
    sql: `INSERT INTO private.field_account_cadences
            (tenant_id, version, cadence, recorded_at, recorded_by, recorded_by_assignment_id, command_id)
          SELECT tenant_id, 1, 'biweekly', '2026-01-15', closed_by, closed_by_assignment_id, gen_random_uuid()
            FROM private.field_account_closes WHERE tenant_id = $1 AND number = 1`,
    faults: ["2:boundary", "3:boundary"],
    sealed: ["2:boundary", "3:boundary"],
  },
] as const satisfies readonly {
  name: string;
  sql: string;
  faults: readonly string[];
  sealed: readonly string[];
}[];

const PARTS = [
  [1, 3],
  [1, 1],
  [2, 2],
  [3, 3],
  [2, 3],
] as const;

const shownBy = (
  { faults, sealed }: (typeof CHANGES)[number],
  [first, last]: (typeof PARTS)[number],
) =>
  faults.filter((fault) => {
    const number = Number.parseInt(fault, 10);

    return (
      number <= last &&
      (number >= first || sealed.some((kept) => kept === fault))
    );
  });

const WRONG = [
  {
    name: "a line that leaves a gift out",
    rewrite: `r.lines := (SELECT jsonb_agg(CASE WHEN l ->> 'increase' = '900' THEN l || '{"increase":"0","closing":"0"}' ELSE l END) FROM jsonb_array_elements(r.lines) AS l);
             r.review := jsonb_set(jsonb_set(r.review, '{account_side}', '{"opening":"0","increase":"600","decrease":"0","closing":"600"}'),
                                   '{control_side}', '{"opening":"0","increase":"0","decrease":"-600","closing":"-600"}')`,
    unproved: /1:lines/,
  },
  {
    name: "an account that is missing",
    rewrite:
      "r.lines := (SELECT jsonb_agg(l) FROM jsonb_array_elements(r.lines) AS l WHERE l ->> 'increase' <> '0')",
    unproved: /1:census/,
  },
  {
    name: "an item that is counted twice for another",
    rewrite: `r.items := (SELECT jsonb_agg(CASE WHEN n = 1 THEN jsonb_set(i, '{id}', r.items #> '{1,id}') ELSE i END)
                           FROM jsonb_array_elements(r.items) WITH ORDINALITY AS e(i, n))`,
    unproved: /field_account_close_items_pkey/,
  },
  {
    name: "an item that is left out",
    rewrite:
      "r.items := r.items - 0; r.review := jsonb_set(r.review, '{items}', '1')",
    unproved: /1:items/,
  },
  {
    name: "an end that is a day early",
    rewrite: `r.review := jsonb_set(r.review, '{ends_on}', '"2026-01-31"')`,
    unproved: /1:boundary/,
  },
  {
    name: "an arrival without a place",
    rewrite:
      "r.arrivals := r.arrivals[1:1]; r.items := (SELECT jsonb_agg(i) FROM jsonb_array_elements(r.items) AS i WHERE i ->> 'id' = r.arrivals[1]::text); r.review := jsonb_set(r.review, '{items}', '1')",
    unproved: /1:(?:lines|manifest)/,
  },
] as const;

const WRONG_LATER = [
  {
    name: "an item that had waited for this cycle and is left out",
    rewrite: `r.items := (SELECT jsonb_agg(i) FROM jsonb_array_elements(r.items) AS i WHERE (i ->> 'id')::uuid = ANY (r.arrivals));
             r.review := jsonb_set(r.review, '{items}', '2')`,
    unproved: /^2:items(?:,2:manifest)?$/,
  },
  {
    name: "a late item that is called on time",
    rewrite:
      'r.items := (SELECT jsonb_agg(i || \'{"timing":"in_cycle"}\') FROM jsonb_array_elements(r.items) AS i)',
    unproved: /^2:items(?:,2:manifest)?$/,
  },
  {
    name: "two accounts that begin with something else than they ended with",
    rewrite: `r.lines := (SELECT jsonb_agg(l || jsonb_build_object('opening', ((l ->> 'opening')::int + n)::text, 'closing', ((l ->> 'closing')::int + n)::text))
                           FROM jsonb_array_elements(r.lines) WITH ORDINALITY AS e(l, turn) CROSS JOIN LATERAL (SELECT 200 * turn - 300 AS n) AS x)`,
    unproved: /^2:continuity,2:manifest$/,
  },
  {
    name: "a start that is not where the last one ended",
    rewrite: `r.review := jsonb_set(r.review, '{starts_on}', '"2026-01-31"')`,
    unproved: /^field_account_closes_continues_fk$/,
  },
] as const;

const ONE_LINE = [
  "moved: gift",
  "moved: gift_moved",
  "lowered: gift",
  "lowered: gift_correction",
  "arrived: gift_moved",
  "arrived: gift_reversal",
] as const;

const TWO_LINES = [
  "split: gift",
  "split: gift_reversal",
  "old: gift",
  "old: gift_correction",
] as const;

const ANOTHER_ENTRY = `
  INSERT INTO private.field_account_entries
    (tenant_id, legal_entity_id, currency, occurrence_id, posted_gift_id, posted_gift_line_id,
     side, field_account_id, amount_minor)
  SELECT e.tenant_id, e.legal_entity_id, e.currency, e.occurrence_id, e.posted_gift_id, e.posted_gift_line_id,
         e.side, e.field_account_id, e.amount_minor * n.sign
    FROM private.field_account_entries AS e CROSS JOIN (VALUES (1), (-1)) AS n(sign)
   WHERE e.occurrence_id = $1`;

const SECOND_LINE = `(
  SELECT l.id FROM public.posted_gift_lines AS l
    JOIN private.field_account_occurrences AS o ON o.posted_gift_id = l.posted_gift_id
   WHERE o.id = $1 AND l.line_number = 2)`;

const wrongSchema = z.object({
  together: z.array(z.string()),
  singly: z.array(z.string()),
});

const DEFECTS: readonly {
  name: string;
  sql: string;
  unnoticed?: readonly string[];
}[] = [
  {
    name: "another amount than Giving holds, the same on both sides",
    sql: "UPDATE private.field_account_entries SET amount_minor = amount_minor * 2 WHERE occurrence_id = $1",
  },
  {
    name: "another amount on one side",
    sql: "UPDATE private.field_account_entries SET amount_minor = amount_minor + 1 WHERE occurrence_id = $1 AND side = 'account'",
  },
  {
    name: "both sides the wrong way round",
    sql: "UPDATE private.field_account_entries SET amount_minor = -amount_minor WHERE occurrence_id = $1",
    unnoticed: ["moved: gift_moved"],
  },
  {
    name: "the amounts of two lines exchanged",
    sql: `UPDATE private.field_account_entries AS e SET amount_minor = o.amount_minor
            FROM private.field_account_entries AS o
           WHERE e.occurrence_id = $1 AND o.occurrence_id = $1 AND o.side = e.side
             AND o.posted_gift_line_id <> e.posted_gift_line_id`,
    unnoticed: ONE_LINE,
  },
  {
    name: "one more pair of entries that adds up to nothing",
    sql: `${ANOTHER_ENTRY} AND n.sign = 1`,
  },
  {
    name: "a credit and an equal debit on one account",
    sql: `${ANOTHER_ENTRY} AND e.side = 'account'`,
  },
  {
    name: "a control side that is gone",
    sql: "DELETE FROM private.field_account_entries WHERE occurrence_id = $1 AND side = 'control'",
  },
  {
    name: "one line that is gone from the entries",
    sql: `DELETE FROM private.field_account_entries WHERE occurrence_id = $1 AND posted_gift_line_id = ${SECOND_LINE}`,
    unnoticed: ONE_LINE,
  },
  {
    name: "no entry at all",
    sql: "DELETE FROM private.field_account_entries WHERE occurrence_id = $1",
  },
  {
    name: "one line whose source is gone",
    sql: `DELETE FROM private.field_account_coverage WHERE occurrence_id = $1 AND posted_gift_line_id = ${SECOND_LINE}`,
    unnoticed: ONE_LINE,
  },
  {
    name: "lines that were never brought into the accounts",
    sql: `DELETE FROM private.field_account_coverage
           WHERE (source_kind = 'line' OR occurrence_id IN (
                   SELECT id FROM private.field_account_occurrences WHERE kind = 'gift_moved' AND id <> $1))
             AND posted_gift_line_id IN (
               SELECT posted_gift_line_id FROM private.field_account_entries WHERE occurrence_id = $1)`,
    unnoticed: ["arrived: gift_moved"],
  },
  {
    name: "one more source that Giving does not know",
    sql: `INSERT INTO private.field_account_coverage
            (tenant_id, legal_entity_id, currency, occurrence_id, posted_gift_id, posted_gift_line_id, source_kind, source_id)
          SELECT DISTINCT tenant_id, legal_entity_id, currency, occurrence_id, posted_gift_id, posted_gift_line_id, 'entry', $1::uuid
            FROM private.field_account_entries WHERE occurrence_id = $1`,
  },
  {
    name: "another amount in Giving",
    sql: `WITH source AS (
            SELECT source_id AS id FROM private.field_account_coverage WHERE occurrence_id = $1
          ), line AS (
            UPDATE public.posted_gift_lines SET amount = amount + 1 WHERE id IN (SELECT id FROM source)
          )
          UPDATE public.posted_gift_entries SET amount_delta_cents = amount_delta_cents - 1
           WHERE id IN (SELECT id FROM source)`,
  },
];

describe.skipIf(!ADMIN_URL)("AL-1149 proves a close and keeps it", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  const from = "2026-01-01";

  const unlocked = async (run: () => Promise<void>) => {
    await flush(db);
    await db.query("SAVEPOINT unlocked");

    for (const table of [
      ...CLOSE_TABLES,
      "private.field_account_occurrences",
      "private.field_account_entries",
      "private.field_account_coverage",
      "public.posted_gift_lines",
      "public.posted_gift_entries",
    ]) {
      await db.query(`ALTER TABLE ${table} DISABLE TRIGGER ALL`);
    }

    await run();
    await db.query("ROLLBACK TO SAVEPOINT unlocked");
  };

  const faultsOf = async (org: CycleOrg) => {
    const { rows } = await db.query(
      "SELECT number || ':' || fault AS fault FROM private.field_account_close_faults($1, $2, 'usd') ORDER BY 1",
      [org.tenant, org.entity],
    );

    return readRows(rows).map(({ fault }) => fault);
  };

  const faultsOfParts = async (org: CycleOrg) => {
    const { rows } = await db.query(
      `SELECT ARRAY(SELECT f.number || ':' || f.fault
                      FROM private.field_account_close_faults($1, $2, 'usd', p.first, p.last) AS f
                     ORDER BY 1) AS faults
         FROM unnest($3::bigint[], $4::bigint[]) WITH ORDINALITY AS p(first, last, turn) ORDER BY p.turn`,
      [
        org.tenant,
        org.entity,
        PARTS.map(([first]) => first),
        PARTS.map(([, last]) => last),
      ],
    );

    return readRows(rows).map(({ faults }) => faults);
  };

  const wrongItems = async (
    org: CycleOrg,
    names: ReadonlyMap<string, string>,
  ) => {
    const { rows } = await db.query(
      `WITH due AS MATERIALIZED (
         SELECT array_agg(id) AS ids FROM private.field_account_occurrences WHERE tenant_id = $1
       )
       SELECT ARRAY(SELECT u::text FROM private.field_account_unbalanced($1, d.ids) AS u) AS together,
              ARRAY(SELECT o::text FROM unnest(d.ids) AS o
                     WHERE NOT private.field_account_occurrence_holds($1, o)) AS singly
         FROM due AS d`,
      [org.tenant],
    );

    const { together, singly } = wrongSchema.parse(readRow(rows[0]));

    const named = (ids: readonly string[]) =>
      ids.map((id) => names.get(id) ?? id).toSorted();

    return { together: named(together), singly: named(singly) };
  };

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  const itemsOfEachKind = async () => {
    const org = await effectsKit(db).books({ ready: false, confirmed: false });
    const openedOn = month(-2);
    const ana = await supportAccount(db, org, "Ana and Bo", { openedOn });

    const water = await supportAccount(db, org, "Clean water", {
      first: false,
      openedOn,
    });

    await link(db, org, ana.assignment, "fund", org.fund);
    const nobody = await addFund(db, org, "For nobody yet");

    const given = async (...lines: readonly (readonly [string, number])[]) =>
      await giftOn(
        db,
        org,
        dayIn(-2, 5),
        lines.map(([fund, amount]) => ({ fund, amount })),
      );

    const split = await given([org.fund, 300], [water.fund, 200]);
    await refunded(db, org, split, 50, dayIn(-2, 8));
    const corrected = noonOf(dayIn(-2, 7));
    const moved = await given([org.fund, 400]);
    const away = await movedTo(db, org, moved.gift, water.fund);
    await correctedAt(db, away, corrected);
    const lowered = await given([org.fund, 600]);
    const less = await toAmount(db, org, lowered.gift, 500);
    await correctedAt(db, less, corrected);
    const arrived = await given([nobody, 700]);
    const here = await movedTo(db, org, arrived.gift, org.fund);
    await correctedAt(db, here, corrected);
    await refunded(db, org, arrived, 100, dayIn(-2, 9));
    const old = await given([org.fund, 1000], [water.fund, 500]);
    await flush(db);
    await allowOldEntries(db);
    await postEntry(db, org, old.gift, null, -30);
    await startEntity(db, org, { from: openedOn });

    const labels = new Map(
      Object.entries({ split, moved, lowered, arrived, old }).map(
        ([label, { gift }]) => [gift, label],
      ),
    );

    for (const gift of labels.keys()) {
      await settleAgain(db, org.tenant, gift);
    }

    const { rows } = await db.query(
      "SELECT id, posted_gift_id AS gift, kind FROM private.field_account_occurrences WHERE tenant_id = $1",
      [org.tenant],
    );

    const names = new Map(
      readRows(rows).map(({ id, gift, kind }) => [
        readText(id),
        `${labels.get(readText(gift))}: ${readText(kind)}`,
      ]),
    );

    return { org, names };
  };

  it("judges the items together just as the rule judges each of them", () =>
    inTx(db, async () => {
      const { org, names } = await itemsOfEachKind();

      expect([...names.values()].toSorted()).toEqual(
        [...ONE_LINE, ...TWO_LINES].toSorted(),
      );
      await expect(wrongItems(org, names)).resolves.toEqual({
        together: [],
        singly: [],
      });

      await unlocked(async () => {
        for (const { name, sql, unnoticed = [] } of DEFECTS) {
          for (const [id, item] of names) {
            await db.query("SAVEPOINT intact");
            await db.query(sql, [id]);
            const { together, singly } = await wrongItems(org, names);

            expect({
              name,
              item,
              noticed: singly.includes(item),
              together,
            }).toEqual({
              name,
              item,
              noticed: !unnoticed.includes(item),
              together: singly,
            });
            await db.query("ROLLBACK TO SAVEPOINT intact");
          }
        }
      });
    }));

  it("counts each item once among those of its kind, however many accounts it has", () =>
    inTx(db, async () => {
      const { org } = await itemsOfEachKind();

      await expect(cyclesFor(db, org).review()).resolves.toMatchObject({
        state: "ready_for_close",
        laterItems: 1,
        review: {
          items: 9,
          kinds: [
            { kind: "gift", items: 4, increase: "3000", decrease: "0" },
            {
              kind: "gift_correction",
              items: 1,
              increase: "0",
              decrease: "-100",
            },
            {
              kind: "gift_moved",
              items: 2,
              increase: "1100",
              decrease: "-400",
            },
            {
              kind: "gift_reversal",
              items: 2,
              increase: "0",
              decrease: "-150",
            },
          ],
        },
      });
    }));

  it("finds every change of what is closed at the next cycle", () =>
    inTx(db, async () => {
      const { org, ana, water, cycles } = await startedOrg(db, from);
      await give(db, org, ana.fund, 5000, "2026-01-05");
      await give(db, org, ana.fund, 5000, "2026-01-05");
      await give(db, org, water.fund, 900, "2026-01-06");
      await give(db, org, water.fund, 70, "2026-03-04");
      await cycles.closeNext();
      await give(db, org, ana.fund, 5000, "2026-01-07");
      await give(db, org, ana.fund, 300, "2026-02-03");
      await cycles.closeNext();
      await give(db, org, ana.fund, 40, "2026-03-10");
      await cycles.closeNext();
      await expect(faultsOf(org)).resolves.toEqual([]);
      await expect(checkedAgainFrom(db, org.tenant)).resolves.toEqual([
        null,
        1,
        1,
      ]);

      for (const changed of CHANGES) {
        const { name, sql, faults } = changed;

        await unlocked(async () => {
          for (const statement of sql.split(";\n")) {
            await db.query(
              statement
                .replaceAll("$1", `'${org.tenant}'`)
                .replaceAll("$2", `'${ana.account}'`),
            );
          }

          expect({ name, faults: await faultsOf(org) }).toEqual({
            name,
            faults,
          });
          expect({ name, parts: await faultsOfParts(org) }).toEqual({
            name,
            parts: PARTS.map((part) => shownBy(changed, part)),
          });
          const { state, reviewedSha256, holds } = await cycles.review();
          expect({ name, state, reviewedSha256, holds }).toEqual({
            name,
            state: "blocked_by_integrity",
            reviewedSha256: null,
            holds: [
              {
                code: "earlier_close_differs",
                state: "blocked_by_integrity",
                count: 1,
                gifts: [],
              },
            ],
          });
        });
      }

      await expect(cycles.review()).resolves.toMatchObject({
        state: "ready_for_close",
      });
    }));

  it("holds the open cycle for an item that does not add up and a balance it cannot explain", () =>
    inTx(db, async () => {
      const { org, ana, cycles } = await startedOrg(db, from);
      const other = { ...org, entity: await addEntity(db, org.tenant) };
      await grantAllEntities(db, org.finance);

      const north = await supportAccount(db, other, "North", {
        openedOn: from,
      });

      await startEntities(db, [
        [org, { from }],
        [other, { from }],
      ]);
      await give(db, org, ana.fund, 600, "2026-01-05");
      await give(db, org, ana.fund, 70, "2026-02-05");
      await give(db, other, north.fund, 40, "2026-01-06");
      await expect(cycles.review()).resolves.toMatchObject({
        state: "ready_for_close",
      });

      for (const [code, statement] of [
        [
          "occurrence_unbalanced",
          `UPDATE private.field_account_entries SET amount_minor = 700
            WHERE tenant_id = $1 AND amount_minor = 600`,
        ],
        [
          "occurrence_kind_unknown",
          `UPDATE private.field_account_occurrences SET kind = 'expense'
            WHERE tenant_id = $1 AND occurred_on = '2026-01-05'`,
        ],
        [
          "balance_differs",
          `UPDATE private.field_account_entries AS e
              SET legal_entity_id = a.legal_entity_id, field_account_id = CASE WHEN e.side = 'account' THEN a.id END
             FROM private.field_accounts AS a
            WHERE e.tenant_id = $1 AND abs(e.amount_minor) = 40 AND a.id = '${ana.account}'`,
        ],
      ] as const) {
        await unlocked(async () => {
          await db.query(
            "ALTER TABLE private.field_account_occurrences DROP CONSTRAINT field_account_occurrences_kind_check",
          );
          await db.query(statement, [org.tenant]);
          await expect(cycles.review()).resolves.toMatchObject({
            state: "blocked_by_integrity",
            reviewedSha256: null,
            holds: [{ code, state: "blocked_by_integrity" }],
          });
        });
      }
    }));

  const refusedReviews = async (
    { org, cycles }: Pick<Started, "org" | "cycles">,
    wrong: readonly { name: string; rewrite: string }[],
  ) => {
    await flush(db);

    const before = {
      closed: await frozen(db, org.tenant),
      live: await balances(db, org.tenant),
    };

    const refused = [];

    for (const { name, rewrite } of wrong) {
      await changedReview(db, rewrite);
      refused.push({ name, result: await cycles.close(await cycles.review()) });
    }

    await flush(db);
    await expect(frozen(db, org.tenant)).resolves.toEqual(before.closed);
    await expect(balances(db, org.tenant)).resolves.toEqual(before.live);

    return refused;
  };

  const unprovedEach = (wrong: readonly { name: string; unproved: RegExp }[]) =>
    wrong.map(({ name, unproved }) => ({
      name,
      result: {
        outcome: "blocked",
        state: "blocked_by_integrity",
        unproved: expect.stringMatching(unproved) as unknown,
      },
    }));

  it("writes nothing when its own check does not confirm the review", () =>
    inTx(db, async () => {
      const started = await startedOrg(db, from);
      const { org, ana, water } = started;
      await supportAccount(db, org, "No gifts yet", {
        first: false,
        openedOn: from,
      });
      await give(db, org, ana.fund, 600, "2026-01-05");
      await give(db, org, water.fund, 900, "2026-01-06");
      await expect(refusedReviews(started, WRONG)).resolves.toEqual(
        unprovedEach(WRONG),
      );
      await expect(frozen(db, org.tenant)).resolves.toEqual([]);
    }));

  it("writes nothing when its own check does not confirm the review of a later cycle", () =>
    inTx(db, async () => {
      const started = await startedOrg(db, from);
      const { org, ana, water, cycles } = started;
      await give(db, org, ana.fund, 600, "2026-01-05");
      await give(db, org, water.fund, 900, "2026-01-06");
      await give(db, org, water.fund, 70, "2026-02-04");
      await cycles.closeNext();
      await give(db, org, ana.fund, 50, "2026-01-07");
      await give(db, org, ana.fund, 300, "2026-02-03");
      await expect(refusedReviews(started, WRONG_LATER)).resolves.toEqual(
        unprovedEach(WRONG_LATER),
      );
    }));

  it("lets nobody change, remove or add to what is closed", () =>
    inTx(db, async () => {
      const { org, ana, cycles } = await startedOrg(db, from);
      await give(db, org, ana.fund, 5000, "2026-01-05");
      await cycles.closeNext();
      await give(db, org, ana.fund, 800, "2026-02-05");
      await cycles.service.chooseSupportCadence({
        cadence: "monthly",
        expectedVersion: 0,
        commandId: "3d6f0e0a-8f5b-4d58-9d5e-0d1d9a8b7c6d",
      });
      await flush(db);

      for (const table of CLOSE_TABLES) {
        for (const statement of [
          `UPDATE ${table} SET tenant_id = tenant_id`,
          `DELETE FROM ${table}`,
          `TRUNCATE ${table} CASCADE`,
        ]) {
          await role(db, null);
          const refused = await attempt(db, statement);
          expect({ statement, ok: refused.ok }).toEqual({
            statement,
            ok: false,
          });
        }

        for (const who of [
          "anon",
          "authenticated",
          "service_role",
          "tenant_guard",
        ]) {
          await role(db, null);

          const { rows } = await db.query(
            `SELECT array_agg(p ORDER BY p) FILTER (WHERE has_table_privilege($1, $2, p)) AS held
               FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) AS p`,
            [who, table],
          );

          expect({ who, table, held: readRow(rows[0]).held }).toEqual({
            who,
            table,
            held:
              who === "tenant_guard" && table.endsWith("_cadences")
                ? ["INSERT", "SELECT"]
                : null,
          });
        }
      }

      const cursor = await capture(db, org);
      expect(cursor).toBe(2);

      for (const [statement, message] of [
        [
          `INSERT INTO private.field_account_close_items
             (tenant_id, legal_entity_id, currency, position, number, timing, settlement)
           VALUES ('${org.tenant}', '${org.entity}', 'usd', 2, 1, 'in_cycle', 'no_source')`,
          "field_account_close_sealed",
        ],
        [
          `INSERT INTO private.field_account_assessment_determinations
           SELECT tenant_id, legal_entity_id, currency, field_account_id, '2026-02-01', '2026-03-01',
                  '2026-02-01', number, assessment_policy_id, method, assessed_minor
             FROM private.field_account_assessment_determinations WHERE tenant_id = '${org.tenant}'`,
          "field_account_close_sealed",
        ],
        [
          `INSERT INTO private.field_account_closes
             (tenant_id, legal_entity_id, currency, number, cycle_start, cycle_end, cadence, previous_cursor,
              captured_cursor, account_opening, account_increase, account_decrease, account_closing,
              control_opening, control_increase, control_decrease, control_closing, opening_sha256,
              reviewed_sha256, previous_sha256, content, content_sha256, closed_at, closed_by,
              closed_by_assignment_id, command_id, correlation_id)
           SELECT tenant_id, legal_entity_id, currency, 2, cycle_end, '2026-03-01', cadence, captured_cursor, 2,
                  account_closing, 0, 0, account_closing, control_closing, 0, 0, control_closing, opening_sha256,
                  reviewed_sha256, content_sha256, content, content_sha256, closed_at, closed_by,
                  closed_by_assignment_id, gen_random_uuid(), correlation_id
             FROM private.field_account_closes WHERE tenant_id = '${org.tenant}'`,
          "field_account_close_unproved",
        ],
      ] as const) {
        await role(db, null);
        await expect(attempt(db, statement)).resolves.toMatchObject({
          ok: false,
          code: "23514",
          message,
        });
      }
    }));
});
