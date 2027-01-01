import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { copyOfDatabase } from "../issue-1041/accounting-effects-harness";
import { dayIn } from "../issue-1091/refunds-harness";
import { readInteger, readRows, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { picker } from "./hard-close-harness";
import {
  FOOD,
  decideTerms,
  received,
  releasedFrom,
  restrictionBooks,
  review,
  spent,
} from "./restrictions-harness";
import type { Restricted, Restriction } from "./restrictions-harness";

const WORLDS = 30;

const SEED = 437_000;

const END = dayIn(-3, 28);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

interface Due {
  fund: string;
  key: string;
  entry: string | null;
  cents: number;
  waits: string | null;
}

describe.skipIf(!ADMIN_URL)(
  "AL-3702: what the close calls due is what a person can release",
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

    const asked = async (
      { org }: Restricted,
      kind: "close" | "native",
    ): Promise<Due[]> => {
      await role(db, null);

      const { rows } = await db.query(
        kind === "close"
          ? `SELECT d.fund_id AS fund, d.restriction_key AS key, d.entry_id AS entry,
                    d.amount::int AS cents, d.waits_for AS waits
               FROM private.accounting_books_state($1, $2) AS b,
                    private.close_releases_due($1, $2, b.native_preparation, $3) AS d
              WHERE d.kind <> 'asset'`
          : `SELECT d.fund_id AS fund, d.restriction_key AS key, d.evidence_entry_id AS entry,
                    d.amount::int AS cents, d.waits_for AS waits
               FROM private.accounting_books_state($1, $2) AS b,
                    private.native_releases_due($1, $2, b.native_preparation, $3, NULL) AS d`,
        [org.tenant, org.entity, END],
      );

      return readRows(rows).map((row) => ({
        fund: readText(row.fund),
        key: readText(row.key),
        entry: row.entry === null ? null : readText(row.entry),
        cents: readInteger(row.cents),
        waits: row.waits === null ? null : readText(row.waits),
      }));
    };

    it(`agrees in ${WORLDS} random books from seed ${SEED}`, async () => {
      const pick = picker(SEED);

      const met = { due: 0, waiting: 0, none: 0 };

      const oneWorld = async (world: number) => {
        await inTx(db, async () => {
          const rule = ["can_release", "cannot_release", "not_decided"][
            pick(3)
          ];

          const books = await restrictionBooks(
            db,
            { earlier_expense: rule ?? "can_release" },
            3,
          );

          const { org, relief, general } = books;
          const held: Restriction[] = [{ fund: relief, key: FOOD }];

          for (const [index, ends] of (
            ["purpose", "date", "purpose_and_date"] as const
          ).entries()) {
            held.push(
              await decideTerms(
                db,
                org,
                index === 1 ? general : relief,
                `Terms ${index}`,
                ends,
                ends === "purpose" ? undefined : dayIn(-3, 5 + pick(25)),
              ),
            );
          }

          const told: string[] = [];

          for (let step = 0; step < 6; step += 1) {
            const date = dayIn(-3, 1 + pick(27));
            const cents = 100 * (1 + pick(900));
            const one = held[pick(held.length)] ?? books.food;
            const choice = pick(4);

            if (choice === 0) {
              await received(db, books, one, cents, date);
            } else if (choice === 1) {
              await spent(
                db,
                books,
                pick(3) === 0 ? general : relief,
                cents,
                date,
              );
            } else {
              const due = (await asked(books, "native")).filter(
                ({ entry, waits }) => entry !== null && waits === null,
              );

              const next = due[pick(Math.max(due.length, 1))];

              if (next?.entry && choice === 2) {
                await releasedFrom(
                  db,
                  org,
                  { fund: next.fund, key: next.key },
                  [
                    {
                      entry: next.entry,
                      cents:
                        pick(2) === 0 ? next.cents : Math.ceil(next.cents / 2),
                    },
                  ],
                  { entry_date: END },
                );
              } else if (next?.entry) {
                await review(db, org, {
                  p_finding: "other_source",
                  p_evidence_entry_id: next.entry,
                  p_evidence_ordinal: 1,
                });
              }
            }

            told.push(`${choice} ${date} ${cents}`);
          }

          const close = await asked(books, "close");
          const native = await asked(books, "native");
          const about = `world ${world}, ${rule}: ${told.join("; ")}`;

          const fundsOf = (found: Due[], waiting: boolean) =>
            [
              ...new Set(
                found.flatMap(({ fund, waits }) =>
                  (waits !== null) === waiting ? [fund] : [],
                ),
              ),
            ].toSorted();

          expect({ about, funds: fundsOf(close, false) }).toStrictEqual({
            about,
            funds: fundsOf(native, false),
          });
          expect({
            about,
            shut: close.length > 0,
          }).toStrictEqual({ about, shut: native.length > 0 });
          expect({
            about,
            dates: close.filter(
              ({ entry, waits }) => entry === null && waits === null,
            ),
          }).toStrictEqual({
            about,
            dates: native.filter(
              ({ entry, waits }) => entry === null && waits === null,
            ),
          });

          for (const { entry, cents } of native.filter(
            (due) => due.entry !== null,
          )) {
            const most = close.find((due) => due.entry === entry)?.cents ?? 0;
            expect({ about, entry, enough: most >= cents }).toStrictEqual({
              about,
              entry,
              enough: true,
            });
          }

          if (native.length === 0) {
            met.none += 1;
          } else if (native.some(({ waits }) => waits !== null)) {
            met.waiting += 1;
          } else {
            met.due += 1;
          }
        });
      };

      for (let world = 0; world < WORLDS; world += 1) {
        await oneWorld(world);
      }

      process.stdout.write(`met: ${JSON.stringify(met)}\n`);
      expect(Math.min(...Object.values(met))).toBeGreaterThan(0);
    }, 300_000);
  },
);
