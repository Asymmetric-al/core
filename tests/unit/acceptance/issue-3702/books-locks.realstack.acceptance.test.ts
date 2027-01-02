import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { copyOfDatabase } from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import {
  giftIn,
  included,
  keptBooks,
  release,
  releasing,
  reviewOf,
} from "../issue-1041/accounting-release-harness";
import { addFund, closeFund } from "../issue-1055/fund-mapping-harness";
import {
  dayIn,
  giftOn,
  recordedAt,
  refundBooks,
  refundReview,
  refunded,
  releasingRefunds,
} from "../issue-1091/refunds-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  blockedBy,
  pidOf,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  LAST,
  entryBooks,
  entryOf,
  posting,
  send,
  spending,
} from "./accounting-entries-harness";
import { month, tenantAdmin } from "./accounting-periods-harness";
import { NO_WORDS_TO_A_FUND, decided } from "./missionary-gifts-harness";
import { setTaxTimeZone } from "./native-books-harness";
import { disputesKit } from "./openings-disputes-harness";
import {
  BANK,
  NET_ASSETS,
  carried,
  open,
  opened,
  saved,
  simple,
} from "./openings-harness";
import { released } from "./posted-gifts-harness";

const CENTS = 4000;

type Pair = { low: string; high: string };

type Command = (session: Client) => Promise<ReturnType<typeof readRow>>;

type Prepared = [Pick<Books, "admin" | "tenant">, Pair, Command];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: writing the books while Giving closes a Fund",
  () => {
    let copy: Awaited<ReturnType<typeof copyOfDatabase>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyOfDatabase();
      db = new Client({ connectionString: copy.url });
      await db.connect();
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    const commit = async (session: Client) => {
      await role(session, null);
      await session.query("COMMIT");
    };

    async function twoFunds(org: Pick<Books, "tenant" | "entity">) {
      const [low = "", high = ""] = [
        await addFund(db, org, "Wells"),
        await addFund(db, org, "Schools"),
      ].toSorted();

      await role(db, null);
      await db.query(
        "UPDATE public.funds SET fund_kind = 'organization', shortcut_rank = 1 WHERE id = $1",
        [low],
      );

      return { low, high };
    }

    async function anOpening(): Promise<Prepared> {
      const org = await disputesKit(db).ready();
      const funds = await twoFunds(org);
      await saved(
        db,
        org,
        [funds.high, funds.low].flatMap((fund) => [
          carried(BANK, fund, CENTS),
          carried(NET_ASSETS, fund, -CENTS),
        ]),
        { attested: true },
      );

      return [
        org,
        funds,
        async (session) => readRow((await open(session, org)).data),
      ];
    }

    async function aRelease(): Promise<Prepared> {
      const org = await keptBooks(db);
      const funds = await twoFunds(org);

      for (const [place, fund] of [funds.high, funds.low].entries()) {
        await giftIn(db, org, -1, [{ amount: CENTS, fund }], 3 + place);
        await decided(db, org, fund, NO_WORDS_TO_A_FUND);
      }

      const review = await reviewOf(db, org);
      expect(included(review)).toHaveLength(2);
      const args = releasing(org, review);

      return [
        org,
        funds,
        async (session) => readRow(await release(session, org, args)),
      ];
    }

    async function aReleaseOfRefunds(): Promise<Prepared> {
      const org = await refundBooks(db);
      const funds = await twoFunds(org);

      for (const [place, fund] of [funds.high, funds.low].entries()) {
        const date = dayIn(-2 - place, 10);
        const gift = await giftOn(db, org, date, [{ amount: CENTS, fund }]);
        await decided(db, org, fund, NO_WORDS_TO_A_FUND);
        await released(db, org, {}, month(-2 - place));
        await refunded(db, org, gift, CENTS, dayIn(-1, 20 + place));
        await recordedAt(
          db,
          gift.gift,
          "refund_reversal",
          `created_at - interval '${2 - place} minutes'`,
        );
      }

      const args = releasingRefunds(org, await refundReview(db, org));
      expect(args.p_refunds).toHaveLength(2);

      return [
        org,
        funds,
        async (session) => readRow(await release(session, org, args)),
      ];
    }

    async function anEntryByHand(): Promise<Prepared> {
      const books = await entryBooks(db);
      const { org } = books;
      const funds = await twoFunds(org);

      const args = await posting(
        db,
        org,
        entryOf(books, {
          lines: [
            ...spending(books, funds.high, CENTS),
            ...spending(books, funds.low, CENTS),
          ],
        }),
      );

      const admin = await tenantAdmin(db, org);

      return [
        { tenant: org.tenant, admin },
        funds,
        async (session) => readRow(await send(session, org, args)),
      ];
    }

    async function anImport(): Promise<Prepared> {
      const books = await entryBooks(db);
      const { org } = books;
      const funds = await twoFunds(org);

      const j = (ref: string, fund: string, row: number) => ({
        reference: ref,
        date: LAST,
        reverse: false,
        reason: "",
        lines: [
          {
            row,
            account: "cost",
            fund,
            cents: CENTS,
            purpose: "P",
            region: "united_states",
          },
          {
            row: row + 1,
            account: "cash",
            fund,
            cents: -CENTS,
            purpose: "",
            region: "",
          },
        ],
      });

      const file = {
        size: 120,
        sha256: "a".repeat(64),
        version: 0,
        mapping: {
          columns: { date: "Date" },
          accounts: { cost: books.expense.id, cash: books.bank.id },
          funds: { H: funds.high, L: funds.low },
          functions: { P: "program" },
        },
        journals: [j("one", "H", 2), j("two", "L", 4)],
      };

      const ask = async (session: Client, request: JsonObject) => {
        const answer = await asCaller(
          session,
          org.finance,
          "SELECT public.import_accounting_journals($1,$2,$3,$4,$5) AS r",
          [
            org.tenant,
            org.entity,
            JSON.stringify({ source: "Gusto", file, ...request }),
            randomUUID(),
            randomUUID(),
          ],
        );

        if (!answer.ok) {
          throw new Error(JSON.stringify(answer));
        }

        return readRow(answer.rows[0]?.r);
      };

      const { preview } = await ask(db, { action: "preview" });
      const admin = await tenantAdmin(db, org);

      return [
        { tenant: org.tenant, admin },
        funds,
        async (session) =>
          await ask(session, { action: "post", preview: readText(preview) }),
      ];
    }

    it.each([
      ["an opening", anOpening, "applied", CENTS],
      ["a release of two gifts", aRelease, "applied", CENTS],
      ["a release of two refunds", aReleaseOfRefunds, "applied", 2 * CENTS],
      ["an entry by hand, looked at before", anEntryByHand, "stale", 0],
      ["an import of two journals, looked at before", anImport, "refused", 0],
    ])(
      "never meets %s in a circle: both wait their turn, and it is %s",
      async (_, prepared, outcome, debited) => {
        const session = () => new Client({ connectionString: copy.url });
        const [holder, giving, books] = [session(), session(), session()];

        await Promise.all([
          holder.connect(),
          giving.connect(),
          books.connect(),
        ]);

        try {
          await db.query("BEGIN");
          const [org, { low, high }, command] = await prepared();
          await commit(db);

          for (const each of [holder, giving, books]) {
            await each.query("BEGIN");
          }

          await holder.query(
            "SELECT id FROM public.funds WHERE id = $1 FOR UPDATE",
            [low],
          );

          const [givingPid, booksPid] = [
            await pidOf(giving),
            await pidOf(books),
          ];

          const closing = async () => {
            const closed = await closeFund(giving, org.admin, high);
            await commit(giving);

            return closed;
          };

          const writing = async () => {
            await expect(blockedBy(db, givingPid)).resolves.toBe(true);
            const written = await command(books);
            await commit(books);

            return written;
          };

          const lettingGo = async () => {
            await expect(blockedBy(db, booksPid)).resolves.toBe(true);
            await commit(holder);
          };

          await expect(
            Promise.all([closing(), writing(), lettingGo()]),
          ).resolves.toMatchObject([{ ok: true }, { outcome }, undefined]);

          const { rows } = await db.query(
            `SELECT l.fund_id, sum(l.debit_amount)::int AS cents
               FROM private.accounting_entry_lines AS l
              WHERE l.tenant_id = $1 AND l.debit_amount > 0
              GROUP BY 1 ORDER BY 1`,
            [org.tenant],
          );

          expect(
            rows.map((row) => [
              readText(readRow(row).fund_id),
              readRow(row).cents,
            ]),
          ).toEqual(
            [low, high].flatMap((fund) =>
              debited > 0 ? [[fund, debited]] : [],
            ),
          );
        } finally {
          await db.query("ROLLBACK");
          await Promise.all([holder.end(), giving.end(), books.end()]);
        }
      },
      60_000,
    );

    it("lets a change of the tax time zone wait for an approval that has read it", async () => {
      const giving = new Client({ connectionString: copy.url });
      await giving.connect();

      try {
        await db.query("BEGIN");
        const org = await disputesKit(db).ready();
        const zone = "Pacific/Auckland";
        await setTaxTimeZone(db, org.entity, zone);
        await saved(db, org, simple(org.fund), { attested: true });
        await commit(db);
        await db.query("BEGIN");
        await giving.query("BEGIN");
        const givingPid = await pidOf(giving);
        await opened(db, org);

        const changing = setTaxTimeZone(giving, org.entity, "America/Chicago");

        const approving = async () => {
          await expect(blockedBy(db, givingPid)).resolves.toBe(true);
          await commit(db);
        };

        await Promise.all([changing, approving()]);
        await commit(giving);

        const { rows } = await db.query(
          `SELECT d.tax_time_zone AS kept, le.tax_time_zone AS now
             FROM private.accounting_native_decisions AS d
             JOIN public.legal_entities AS le ON le.id = d.legal_entity_id
            WHERE d.tenant_id = $1 AND d.outcome = 'approved'`,
          [org.tenant],
        );

        expect(rows).toStrictEqual([{ kept: zone, now: "America/Chicago" }]);
      } finally {
        await db.query("ROLLBACK");
        await giving.end();
      }
    }, 60_000);
  },
);
