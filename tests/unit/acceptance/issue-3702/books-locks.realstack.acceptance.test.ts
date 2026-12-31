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
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  blockedBy,
  pidOf,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  entryBooks,
  entryOf,
  posting,
  send,
  spending,
} from "./accounting-entries-harness";
import { tenantAdmin } from "./accounting-periods-harness";
import { NO_WORDS_TO_A_FUND, decided } from "./missionary-gifts-harness";
import { APPLIED, disputesKit } from "./openings-disputes-harness";
import { BANK, NET_ASSETS, carried, open, saved } from "./openings-harness";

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

    it.each([
      ["an opening", anOpening],
      ["a release of two gifts", aRelease],
      ["an entry by hand", anEntryByHand],
    ])(
      "never meets %s in a circle: both wait their turn, and both are done",
      async (_, prepared) => {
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
          ).resolves.toMatchObject([{ ok: true }, APPLIED, undefined]);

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
          ).toEqual([
            [low, CENTS],
            [high, CENTS],
          ]);
        } finally {
          await db.query("ROLLBACK");
          await Promise.all([holder.end(), giving.end(), books.end()]);
        }
      },
      60_000,
    );
  },
);
