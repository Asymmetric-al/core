import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readBack } from "../../packages/api/accounting/auditor-export-reader";
import {
  INTENTS,
  copyWithTermsOwner,
} from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import { settle } from "../issue-1041/accounting-release-harness";
import type { ComponentFacts } from "../issue-1080/settlement-kit";
import { dayIn } from "../issue-1091/refunds-harness";
import {
  changed,
  chargeOn,
  feeBooks,
  readAgain,
  readFees,
  releaseCosts,
} from "../issue-1099/fees-harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { ENTRIES } from "./accounting-entries-harness";
import { month } from "./accounting-periods-harness";
import { made } from "./auditor-export-harness";
import { closedForGood, fillSlots } from "./hard-close-harness";
import { secondAccount } from "./payouts-harness";
import { behindTheGuards } from "./restore-check-harness";
import { yearEndsWith } from "./year-end-harness";

const COMPONENTS = "private.settlement_components";

const RELEASED = "private.accounting_release_gifts";

const TABLES = [COMPONENTS, INTENTS, RELEASED, ENTRIES];

const MANY_FEES = 5000;

const FEES_OF_A_PAGE = 1000;

const idOf = (kind: string) => `${kind}_${randomUUID().replaceAll("-", "")}`;

const FEES_OF_A_DISPUTE = {
  type: "adjustment",
  source_kind: "dispute",
} as const;

const FEES_OF_A_REFUND = {
  type: "refund",
  reporting_category: "refund",
  source_kind: "refund",
} as const;

function movementsOf({
  charged = -1,
  back = -1,
  payment = idOf("pi"),
}: { charged?: number; back?: number; payment?: string | null } = {}) {
  const payment_intent = payment;
  const first = idOf("dp");
  const second = idOf("dp");

  const opened = (day: number, dispute: string) =>
    chargeOn(dayIn(charged, day), -10_000, 0, {
      ...FEES_OF_A_DISPUTE,
      reporting_category: "dispute",
      source_id: dispute,
      payment_intent,
    });

  const won = (day: number, dispute: string) =>
    chargeOn(dayIn(back, day), 10_000, 0, {
      ...FEES_OF_A_DISPUTE,
      reporting_category: "dispute_reversal",
      source_id: dispute,
      payment_intent,
    });

  const refunded = (day: number) =>
    chargeOn(dayIn(back, day), -5000, 0, {
      ...FEES_OF_A_REFUND,
      source_id: idOf("re"),
      payment_intent,
    });

  const charge = chargeOn(dayIn(charged, 5), 10_000, 0, { payment_intent });

  return {
    charge,
    "charge without its payment": { ...charge, payment_intent: null },
    dispute: opened(6, first),
    "other dispute": opened(7, second),
    refund: refunded(10),
    "other refund": refunded(12),
    "dispute won": won(15, first),
    "other dispute won": won(16, second),
  };
}

type Movements = ReturnType<typeof movementsOf>;

type Fees = Partial<Record<keyof Movements, number>>;

const readingsOf = (movements: Movements, fees: Fees): ComponentFacts[] =>
  Object.entries(movements).flatMap(([name, movement]) =>
    Object.entries(fees)
      .filter(([changing]) => changing === name)
      .map(([, cents]) => changed(movement, cents)),
  );

const idsIn = (entries = "missing") => entries.split(" ").filter(Boolean);

interface Story {
  what: string;
  payment?: null;
  says: Fees[];
  returns: string[];
  returnedBy: string[];
}

const STORIES: Story[] = [
  {
    what: "the fee of a dispute comes back when it is won",
    says: [{ dispute: 1500 }, { "dispute won": -1500 }],
    returns: ["", "1"],
    returnedBy: ["2", ""],
  },
  {
    what: "the fee of a dispute comes back in two parts",
    says: [
      { dispute: 1500 },
      { "dispute won": -1000 },
      { "dispute won": -1500 },
    ],
    returns: ["", "1", "1"],
    returnedBy: ["2 3", "", ""],
  },
  {
    what: "two refunds bring back a part of the fee each",
    says: [{ charge: 320 }, { refund: -100 }, { "other refund": -220 }],
    returns: ["", "1", "1"],
    returnedBy: ["2 3", "", ""],
  },
  {
    what: "a fee that rose twice comes back whole",
    says: [{ charge: 320 }, { charge: 350 }, { refund: -350 }],
    returns: ["", "", "1 2"],
    returnedBy: ["3", "3", ""],
  },
  {
    what: "a fee rises between two refunds, and the first one gives back only what was charged before it",
    says: [
      { charge: 320 },
      { refund: -100 },
      { charge: 400 },
      { "other refund": -300 },
    ],
    returns: ["", "1", "", "1 3"],
    returnedBy: ["2 4", "", "4", ""],
  },
  {
    what: "a fee falls on its own movement first, and a refund brings back the rest",
    says: [{ charge: 320 }, { charge: 200 }, { refund: -200 }],
    returns: ["", "1", "1"],
    returnedBy: ["2 3", "", ""],
  },
  {
    what: "a fee is charged and brought back twice, and the books held nothing in between",
    says: [
      { charge: 320 },
      { refund: -320 },
      { charge: 420 },
      { refund: -420 },
    ],
    returns: ["", "1", "", "3"],
    returnedBy: ["2", "", "4", ""],
  },
  {
    what: "a fee rises and falls again after a refund brought back all of it",
    says: [{ charge: 320 }, { refund: -320 }, { charge: 350 }, { charge: 320 }],
    returns: ["", "1", "", "3"],
    returnedBy: ["2", "", "4", ""],
  },
  {
    what: "a payment and two disputes about it have a fee of the same amount, and two of them come back",
    says: [
      { charge: 1500, dispute: 1500, "other dispute": 1500 },
      { "other dispute won": -1500 },
      { refund: -1500 },
    ],
    returns: ["", "", "", "3", "1"],
    returnedBy: ["5", "", "4", "", ""],
  },
  {
    what: "the processor names no payment, so only the dispute tells which fee comes back",
    payment: null,
    says: [
      { charge: 320, dispute: 1500 },
      { refund: -320, "dispute won": -1500 },
    ],
    returns: ["", "", "", "2"],
    returnedBy: ["", "4", "", ""],
  },
  {
    what: "one release holds the charge and its return",
    says: [{ dispute: 1500, "dispute won": -1500 }],
    returns: ["", "1"],
    returnedBy: ["2", ""],
  },
  {
    what: "the processor names the payment of a charge only when its fee falls",
    says: [{ "charge without its payment": 320 }, { charge: 100 }],
    returns: ["", "1"],
    returnedBy: ["2", ""],
  },
  {
    what: "the books booked the charge without knowing its payment",
    says: [{ "charge without its payment": 320 }, { refund: -320 }],
    returns: ["", ""],
    returnedBy: ["", ""],
  },
  {
    what: "the books learn the payment of a charge after a refund, and the entry of that refund stays as it is",
    says: [
      { "charge without its payment": 320 },
      { refund: -100 },
      { charge: 220 },
    ],
    returns: ["", "", "1"],
    returnedBy: ["3", "", ""],
  },
  {
    what: "the books hold no charge for the fee that comes back",
    says: [{ refund: -320 }],
    returns: [""],
    returnedBy: [""],
  },
  {
    what: "a fee of the same amount as others never comes back",
    says: [{ charge: 320 }],
    returns: [""],
    returnedBy: [""],
  },
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: a fee that comes back on a movement of its own",
  () => {
    let copy: Awaited<ReturnType<typeof copyWithTermsOwner>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyWithTermsOwner();
      db = new Client({ connectionString: copy.url });
      await db.connect();
      await fillSlots(db);
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    async function closing(org: Books, last: number) {
      await yearEndsWith(db, org, month(last));
      await closedForGood(
        db,
        org,
        ...Array.from({ length: last + 4 }, (_, index) => month(index - 3)),
      );
    }

    async function entriesOf(org: Books, last: number) {
      const { zip } = await made(db, org, month(last - 11));

      return readBack(zip).files["entries.csv"] ?? [];
    }

    async function askedOneByOne(org: Books) {
      await role(db, null);

      const { rows } = await db.query(
        `SELECT concat_ws(' ', e.id, r.entry_id, r.returns_entry_id) AS link
           FROM ${ENTRIES} AS e
          CROSS JOIN LATERAL private.accounting_entry_returns(
                  e.tenant_id, e.legal_entity_id, e.native_preparation, ARRAY[e.id]) AS r
          WHERE e.tenant_id = $1`,
        [org.tenant],
      );

      return readRows(rows)
        .map(({ link }) => readText(link))
        .toSorted();
    }

    async function entryOf(org: Books, movement: ComponentFacts) {
      await role(db, null);

      const { rows } = await db.query(
        `SELECT e.id
           FROM ${ENTRIES} AS e
           JOIN ${INTENTS} AS i ON i.tenant_id = e.tenant_id AND i.id = e.posting_intent_id
          WHERE e.tenant_id = $1 AND i.component_id = $2`,
        [org.tenant, movement.id],
      );

      expect(rows).toHaveLength(1);

      return readText(readRow(rows[0]).id);
    }

    it("names the charge that it gives back and nothing else, also on a page that holds one of the two alone", () =>
      inTx(db, async () => {
        const org = await feeBooks(db);

        const told = STORIES.map((story) => ({
          ...story,
          movements: movementsOf({ payment: story.payment }),
        }));

        const rounds = Math.max(...STORIES.map(({ says }) => says.length));

        for (let round = 0; round < rounds; round += 1) {
          const readings = told.flatMap(({ movements, says }) =>
            readingsOf(movements, says[round] ?? {}),
          );

          await (round === 0
            ? readFees(db, org, readings)
            : readAgain(db, org, ...readings));
          await releaseCosts(db, org);
        }

        await closing(org, -1);

        const rows = (await entriesOf(org, -1)).toSorted(
          (one, other) =>
            Number(one.release_number) - Number(other.release_number),
        );

        const found = told.map(({ what, movements }) => {
          const ids = new Set(Object.values(movements).map(({ id }) => id));
          const steps = rows.filter((row) => ids.has(row.source_id ?? ""));

          const placesOf = (entries?: string) =>
            idsIn(entries)
              .map((id) => steps.findIndex((row) => row.entry_id === id) + 1)
              .join(" ");

          return {
            what,
            returns: steps.map((row) => placesOf(row.returns_entry_id)),
            returnedBy: steps.map((row) => placesOf(row.returned_by_entry_id)),
          };
        });

        expect(found).toStrictEqual(
          STORIES.map(({ what, returns, returnedBy }) => ({
            what,
            returns,
            returnedBy,
          })),
        );
        await expect(askedOneByOne(org)).resolves.toStrictEqual(
          rows
            .flatMap((row) => [
              ...idsIn(row.returns_entry_id).map(
                (charge) => `${row.entry_id} ${row.entry_id} ${charge}`,
              ),
              ...idsIn(row.returned_by_entry_id).map(
                (back) => `${row.entry_id} ${back} ${row.entry_id}`,
              ),
            ])
            .toSorted(),
        );
      }));

    it("names the entry of a later year that gave the fee back before the close", () =>
      inTx(db, async () => {
        const org = await feeBooks(db);
        const movements = movementsOf({ charged: -2, back: -1 });

        await readFees(
          db,
          org,
          readingsOf(movements, { charge: 320, dispute: 1500 }),
        );
        await releaseCosts(db, org);
        await readAgain(
          db,
          org,
          ...readingsOf(movements, { refund: -320, "dispute won": -1500 }),
        );
        await releaseCosts(db, org);

        const charge = await entryOf(org, movements.charge);
        const refund = await entryOf(org, movements.refund);
        const dispute = await entryOf(org, movements.dispute);
        const won = await entryOf(org, movements["dispute won"]);
        await closing(org, -2);
        const rows = await entriesOf(org, -2);

        expect(
          rows.map((row) => [
            row.entry_id,
            row.returns_entry_id,
            row.returned_by_entry_id,
          ]),
        ).toStrictEqual([
          [charge, "", refund],
          [dispute, "", won],
        ]);
        await expect(askedOneByOne(org)).resolves.toStrictEqual(
          [
            `${charge} ${refund} ${charge}`,
            `${refund} ${refund} ${charge}`,
            `${dispute} ${won} ${dispute}`,
            `${won} ${won} ${dispute}`,
          ].toSorted(),
        );
      }));

    it("gives the same file again after the processor named the payment of a charge that the books had booked without it", () =>
      inTx(db, async () => {
        const org = await feeBooks(db);
        const movements = movementsOf();

        await readFees(
          db,
          org,
          readingsOf(movements, { "charge without its payment": 320 }),
        );
        await releaseCosts(db, org);
        await readAgain(db, org, ...readingsOf(movements, { refund: -320 }));
        await releaseCosts(db, org);
        await closing(org, -1);
        const before = await made(db, org, month(-12));
        await readAgain(db, org, ...readingsOf(movements, { charge: 320 }));

        const { rows } = await db.query(
          `SELECT revision, payment_intent_id AS payment FROM ${COMPONENTS}
            WHERE tenant_id = $1 AND component_id = $2 ORDER BY revision`,
          [org.tenant, movements.charge.id],
        );

        expect(rows).toStrictEqual([
          { revision: 1, payment: null },
          { revision: 2, payment: movements.charge.payment_intent },
        ]);

        const after = await made(db, org, month(-12));
        expect(after.sha256).toBe(before.sha256);
      }));

    it("keeps the fees of two processor accounts apart, also when both name the same payment and the same dispute", () =>
      inTx(db, async () => {
        const org = await feeBooks(db);
        const movements = movementsOf();

        await readFees(
          db,
          org,
          readingsOf(movements, { charge: 320, dispute: 1500 }),
        );
        await releaseCosts(db, org);
        await readFees(
          db,
          await secondAccount(db, org),
          readingsOf(movements, { refund: -320, "dispute won": -1500 }),
        );
        await releaseCosts(db, org);

        const back = [
          await entryOf(org, movements.refund),
          await entryOf(org, movements["dispute won"]),
        ];

        expect(new Set(back).size).toBe(2);
        await expect(askedOneByOne(org)).resolves.toStrictEqual([]);
      }));

    it("pairs a page of such fees within the limit of a request, also when it holds one of the two alone and before the database has counted the entries", () =>
      inTx(db, async () => {
        const org = await feeBooks(db);
        const movements = movementsOf();
        await readFees(db, org, readingsOf(movements, { charge: 320 }));
        await releaseCosts(db, org);
        await readAgain(db, org, ...readingsOf(movements, { refund: -320 }));
        await releaseCosts(db, org);

        await settle(db);
        await db.query(
          `CREATE TEMP TABLE fees ON COMMIT DROP AS
           SELECT i.id AS intent, i.source_event, e.id AS entry, e.legal_entity_id,
                  e.native_preparation, n, gen_random_uuid() AS new_intent,
                  gen_random_uuid() AS new_entry
             FROM ${INTENTS} AS i
             JOIN ${ENTRIES} AS e
               ON e.tenant_id = i.tenant_id AND e.posting_intent_id = i.id,
                  generate_series(1, $2::int) AS n
            WHERE i.tenant_id = $1`,
          [org.tenant, MANY_FEES],
        );
        await behindTheGuards(
          db,
          TABLES,
          `INSERT INTO ${COMPONENTS}
           SELECT (jsonb_populate_record(c, jsonb_build_object(
                    'component_id', c.component_id || '_' || f.n,
                    'source_id', c.source_id || '_' || f.n,
                    'payment_intent_id', c.payment_intent_id || '_' || f.n))).*
             FROM fees AS f
             JOIN ${INTENTS} AS i ON i.id = f.intent
             JOIN ${COMPONENTS} AS c
               ON c.settlement_account_id = i.settlement_account_id
              AND c.component_id = i.component_id
              AND c.revision = i.source_revision;
           INSERT INTO ${INTENTS}
           SELECT (jsonb_populate_record(i, jsonb_build_object(
                    'id', f.new_intent, 'component_id', i.component_id || '_' || f.n,
                    'source_fact_id', gen_random_uuid(), 'command_id', f.new_intent))).*
             FROM fees AS f JOIN ${INTENTS} AS i ON i.id = f.intent;
           INSERT INTO ${RELEASED}
           SELECT (jsonb_populate_record(g, jsonb_build_object(
                    'posting_intent_id', f.new_intent, 'ordinal', g.ordinal + f.n))).*
             FROM fees AS f JOIN ${RELEASED} AS g ON g.posting_intent_id = f.intent;
           INSERT INTO ${ENTRIES}
           SELECT (jsonb_populate_record(e, jsonb_build_object(
                    'id', f.new_entry, 'posting_intent_id', f.new_intent,
                    'command_id', f.new_entry))).*
             FROM fees AS f JOIN ${ENTRIES} AS e ON e.id = f.entry`,
        );
        await db.query(
          `WITH gone AS (DELETE FROM pg_statistic WHERE starelid = ANY ($1::regclass[]))
           UPDATE pg_class SET reltuples = -1, relpages = 0, relallvisible = 0
            WHERE oid = ANY ($1::regclass[])
               OR oid IN (SELECT indexrelid FROM pg_index WHERE indrelid = ANY ($1::regclass[]))`,
          [TABLES],
        );
        await db.query("SET LOCAL statement_timeout = '8s'");

        const { rows } = await db.query(
          `SELECT asked.events, count(*)::int AS pairs,
                  count(DISTINCT r.entry_id)::int AS returns
             FROM (VALUES ('both', ARRAY['processor_cost', 'processor_cost_returned'], $2::int),
                          ('charges alone', ARRAY['processor_cost'], $2::int),
                          ('returns alone', ARRAY['processor_cost_returned'], $2::int),
                          ('the whole year', ARRAY['processor_cost', 'processor_cost_returned'],
                           $3::int)
                  ) AS asked(events, kinds, fees)
            CROSS JOIN LATERAL (
              SELECT f.legal_entity_id, f.native_preparation, array_agg(f.new_entry) AS page
                FROM fees AS f
               WHERE f.n <= asked.fees AND f.source_event = ANY (asked.kinds)
               GROUP BY f.legal_entity_id, f.native_preparation
            ) AS b
            CROSS JOIN LATERAL private.accounting_entry_returns(
                    $1, b.legal_entity_id, b.native_preparation, b.page) AS r
            GROUP BY asked.events
            ORDER BY asked.events`,
          [org.tenant, FEES_OF_A_PAGE, MANY_FEES],
        );

        expect(rows).toStrictEqual([
          ...["both", "charges alone", "returns alone"].map((events) => ({
            events,
            pairs: FEES_OF_A_PAGE,
            returns: FEES_OF_A_PAGE,
          })),
          { events: "the whole year", pairs: MANY_FEES, returns: MANY_FEES },
        ]);
      }));
  },
);
