import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readBack } from "../../packages/api/accounting/auditor-export-reader";
import { copyOfDatabase } from "../issue-1041/accounting-effects-harness";
import { addAccount, bankRow } from "../issue-1086/bank-evidence-harness";
import { readRow } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { posted, reversing } from "./accounting-entries-harness";
import {
  act,
  month,
  softClose,
  tenantAdmin,
} from "./accounting-periods-harness";
import {
  YEAR,
  askExport,
  closedYear,
  made,
  namedAs,
} from "./auditor-export-harness";
import { day, imported, moved } from "./bank-reconciliation-harness";
import {
  accountFor,
  addFund,
  adding,
  change,
  changing,
  retiring,
} from "./chart-of-accounts-harness";
import { closed, fillSlots } from "./hard-close-harness";
import { confirmNativePolicy, setTaxTimeZone } from "./native-books-harness";

type ClosedYear = Awaited<ReturnType<typeof closedYear>>;

const LAST_MONTH = month(-3);

const refusedBy = (reason: string, months: JsonObject[] = []) => ({
  outcome: "refused",
  reason,
  months,
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: the auditor's export of a closed year has the same bytes each time",
  () => {
    let copy: Awaited<ReturnType<typeof copyOfDatabase>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyOfDatabase();
      db = new Client({ connectionString: copy.url });
      await db.connect();
      await fillSlots(db, ["close_bank_accounts"]);
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    const inYear = (run: (books: ClosedYear) => Promise<void>) =>
      inTx(db, async () => {
        await run(await closedYear(db));
      });

    const applied = async (answer: Promise<unknown>) => {
      expect(readRow(await answer)).toMatchObject({ outcome: "applied" });
    };

    const changedOne = async (sql: string, ...values: unknown[]) => {
      await role(db, null);
      await expect(db.query(sql, values)).resolves.toMatchObject({
        rowCount: 1,
      });
    };

    const done = async (answer: Promise<unknown>) => {
      await expect(answer).resolves.toBeTruthy();
    };

    const LATER = {
      "an account was renamed and got another number": async ({
        org,
      }: ClosedYear) =>
        await applied(
          change(
            db,
            org,
            changing(org, await accountFor(db, org, "expense"), {
              p_name: "Costs",
              p_number: "5999",
            }),
          ),
        ),
      "an account of the year was retired": async ({ org }: ClosedYear) => {
        const used = await accountFor(db, org, "expense");

        await applied(
          change(
            db,
            org,
            adding(org, {
              p_chart_role: "expense",
              p_number: "5100",
              p_name: "Travel",
            }),
          ),
        );
        await applied(change(db, org, retiring(org, used)));
      },
      "a Fund was renamed and closed": async ({ general }: ClosedYear) =>
        await changedOne(
          `UPDATE public.funds SET name = 'Wells', fund_code = 'wells', is_active = false,
                  restriction_class = 'purpose_restricted' WHERE id = $1`,
          general,
        ),
      "a Fund was added": async ({ org }: ClosedYear) => {
        await done(addFund(db, org));
      },
      "a Fund became the one of a worker": async ({ general }: ClosedYear) => {
        await role(db, null);
        await db.query("SET LOCAL session_replication_role = replica");
        await changedOne(
          "UPDATE public.funds SET fund_kind = 'missionary', missionary_id = gen_random_uuid() WHERE id = $1",
          general,
        );
        await db.query("SET LOCAL session_replication_role = origin");
      },
      "the organization changed its time zone": async ({ org }: ClosedYear) =>
        await setTaxTimeZone(db, org.entity, "Pacific/Auckland"),
      "the legal entity was renamed": async ({ org }: ClosedYear) =>
        await changedOne(
          "UPDATE public.legal_entities SET name = 'New name', legal_name = 'New Name Inc.' WHERE id = $1",
          org.entity,
        ),
      "an entry of the year was reversed in the next one": async ({
        org,
        statement,
      }: ClosedYear) => {
        await done(
          posted(
            db,
            org,
            reversing(statement.entry, { entry_date: month(-2) }),
          ),
        );
      },
      "the next year took entries and closed a month": async (
        books: ClosedYear,
      ) => {
        await moved(db, books, books.relief, day(-2, 4), -25_000);
        await softClose(db, books.org, month(-2));
      },
      "a bank account was added": async ({ org }: ClosedYear) => {
        await done(addAccount(db, org, { p_label: "Savings" }));
      },
      "evidence of the year was added": async (books: ClosedYear) => {
        await done(
          imported(db, books, [
            bankRow(day(-3, 27), -40, "A late fee"),
            bankRow(day(-3, 28), 40, "The late fee, given back"),
          ]),
        );
      },
      "a person changed their name": async ({ org }: ClosedYear) =>
        await namedAs(db, org.finance, "Ruth Carter"),
      "a person left and their name was removed": async ({
        org,
      }: ClosedYear) => {
        await namedAs(db, org.finance, null);
        await changedOne(
          "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE id = $1",
          org.finance.assignment,
        );
      },
      "a new policy was confirmed": async ({ org }: ClosedYear) =>
        await confirmNativePolicy(db, org, { cash_definition: "not_accepted" }),
    } satisfies Record<string, (books: ClosedYear) => Promise<void>>;

    describe("is the same file", () => {
      it("whoever makes it", () =>
        inYear(async ({ org }) => {
          const first = await made(db, org, YEAR);

          const second = await made(db, org, YEAR, {
            who: await tenantAdmin(db, org),
          });

          expect(second.zip.equals(first.zip)).toBe(true);
          expect(readBack(first.zip).sha256).toBe(first.sha256);
          expect(second.sha256).toBe(first.sha256);
          expect(first.size).toBe(first.zip.length);
        }));

      it.each(Object.entries(LATER))("after %s", (_, happened) =>
        inYear(async (books) => {
          const { org } = books;
          const who = await tenantAdmin(db, org);
          const first = await made(db, org, YEAR, { who });
          await happened(books);

          const second = await made(db, org, YEAR, { who });
          expect(second.sha256).toBe(first.sha256);
          expect(second.zip.equals(first.zip)).toBe(true);
        }),
      );
    });

    it("names what an entry of a later year had corrected when the year was closed", () =>
      inTx(db, async () => {
        const books = await closedYear(db, async ({ org }, entry) => {
          await posted(db, org, reversing(entry, { entry_date: month(-2) }));
        });

        const { files } = readBack((await made(db, books.org, YEAR)).zip);

        expect(files["entries.csv"]?.at(-1)).toMatchObject({
          entry_id: books.statement.entry,
          posted_by_name: "Ruth Bell",
          approved_by_name: "",
          corrected_as: "reversal",
          corrected_on: month(-2),
        });
      }));

    it("is a new file with the new close and the names of then once the year is closed again", () =>
      inYear(async (books) => {
        const { org, general } = books;
        const who = await tenantAdmin(db, org);
        const first = await made(db, org, YEAR, { who });

        for (const happened of [
          LATER["an entry of the year was reversed in the next one"],
          LATER["an account was renamed and got another number"],
          LATER["a Fund was renamed and closed"],
          LATER["a Fund became the one of a worker"],
          LATER["the legal entity was renamed"],
          LATER["a person changed their name"],
        ]) {
          await happened(books);
        }

        await expect(
          act(db, org, "reopen_to_soft_closed", LAST_MONTH, who),
        ).resolves.toMatchObject({ outcome: "applied" });
        await expect(askExport(db, org, YEAR, { who })).resolves.toStrictEqual(
          refusedBy("year_not_closed", [
            {
              period_start: LAST_MONTH,
              state: "soft_closed",
              out_of_date: true,
            },
          ]),
        );
        await closed(db, org, LAST_MONTH);

        const second = await made(db, org, YEAR, { who });
        const { manifest, files } = readBack(second.zip);
        expect(second.sha256).not.toBe(first.sha256);
        expect([first.closeSequence, second.closeSequence]).toStrictEqual([
          2, 4,
        ]);
        expect(manifest).toMatchObject({
          legal_entity: { name: "New name", legal_name: "New Name Inc." },
          stands_on: { number: 4, closed_by: { name: "Ruth Carter" } },
        });
        expect(files["accounts.csv"]).toContainEqual(
          expect.objectContaining({ account_name: "Costs" }),
        );
        expect(
          files["funds.csv"]?.find(({ fund_id: id }) => id === general),
        ).toMatchObject({
          fund_name: "withheld",
          fund_code: "withheld",
          is_active: "no",
          stands_for_one_worker: "yes",
        });
        expect(files["entries.csv"]?.at(-1)).toMatchObject({
          corrected_as: "reversal",
        });
      }));
  },
);
