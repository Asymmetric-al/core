import assert from "node:assert/strict";

import {
  array,
  assert as assertProperty,
  asyncProperty,
  boolean,
  integer,
  record,
} from "fast-check";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import type { CommittedFixtures } from "../issue-1041/accounting-source-readiness-harness";
import {
  bankRow,
  callBank,
  importing,
} from "../issue-1086/bank-evidence-harness";
import {
  leftovers,
  removeTenantsAndLogins,
} from "../issue-2681/money-proofs-lane-harness";
import { readInteger, readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  blockedBy,
  inTx,
  launch,
  pidOf,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import { foreignKeyOrphans } from "../shared/foreign-key-orphans";
import { plant, post } from "./accounting-entries-harness";
import {
  bankId,
  begun,
  day,
  lastDay,
  listed,
  match,
  matching,
  moved,
  moving,
  plainDesk,
  imported,
  send,
  settle,
  settling,
  sharesOf,
  shown,
  together,
  workOf,
} from "./bank-reconciliation-harness";
import type { Desk } from "./bank-reconciliation-harness";
import { rowsIn } from "./openings-harness";

const APPLIED = { outcome: "applied" };

const STALE = { outcome: "stale" };

const STATEMENT = { end_date: lastDay(-4), closing_balance: 10_000 };

const KEEPS_THE_BALANCE =
  "SET CONSTRAINTS private.accounting_entry_lines_reconciled IMMEDIATE";

const committed: CommittedFixtures = { tenants: [], users: [] };

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("AL-3702: a reconciliation under way", () => {
  const db = new Client({ connectionString: ADMIN_URL });

  beforeAll(() => db.connect());

  afterAll(async () => {
    try {
      await removeTenantsAndLogins(db, committed);
      assert.deepEqual(await leftovers(db, committed), {});
      assert.deepEqual((await foreignKeyOrphans(db)).orphans, []);
    } finally {
      await db.end();
    }
  });

  describe("two people at once", () => {
    const twoSessions = async (
      run: (sessions: {
        books: Desk;
        id: string;
        s1: Client;
        s2: Client;
        pid: number;
      }) => Promise<void>,
    ) => {
      const s1 = new Client({ connectionString: ADMIN_URL });
      const s2 = new Client({ connectionString: ADMIN_URL });
      await Promise.all([s1.connect(), s2.connect()]);

      try {
        await db.query("BEGIN");
        const books = await plainDesk(db);
        const { org, bank, general } = books;
        const entry = await moved(db, books, general, day(-4, 5), 10_000);
        await imported(db, books, [bankRow(day(-4, 6), 10_000, "Gift")]);
        const id = await begun(db, org, bank, STATEMENT);
        await match(db, org, id, [
          together([await bankId(db, org, id, "Gift")], [{ entry }]),
        ]);
        await role(db, null);
        await db.query("COMMIT");
        committed.tenants.push(org.tenant);
        committed.users.push(org.finance.user);
        await s1.query("BEGIN");
        await s2.query("BEGIN");
        await run({ books, id, s1, s2, pid: await pidOf(s2) });
      } finally {
        await Promise.all([s1.end(), s2.end()]);
      }
    };

    const race = async <First, Second>(
      first: Promise<First>,
      second: () => Promise<Second>,
      { s1, s2, pid }: { s1: Client; s2: Client; pid: number },
    ) => {
      const one = await first;
      const waiting = second();
      await expect(blockedBy(db, pid)).resolves.toBe(true);
      await expect(launch(s1, "COMMIT")).resolves.toMatchObject({ ok: true });
      const two = await waiting;

      return [one, two, await launch(s2, "COMMIT")];
    };

    const read = async (run: () => Promise<void>) => {
      await db.query("BEGIN");
      await run();
      await role(db, null);
      await db.query("COMMIT");
    };

    const finishing = async (books: Desk, id: string) => {
      let work = { id, revision: 0 };
      await read(async () => {
        work = await workOf(db, books.org, id);
      });

      return settling(books.org, work, "finish");
    };

    const finish = async (
      client: Client,
      { org }: Desk,
      command: ReturnType<typeof settling>,
    ) => await send(client, org, "settle_bank_reconciliation", command);

    it("lets one of two finish", async () => {
      await twoSessions(async ({ books, id, ...sessions }) => {
        const one = await finishing(books, id);
        const two = await finishing(books, id);
        await expect(
          race(
            finish(sessions.s1, books, one),
            async () => await finish(sessions.s2, books, two),
            sessions,
          ),
        ).resolves.toMatchObject([APPLIED, STALE, { ok: true }]);
      });
    });

    it("refuses at commit an entry that waited for the finish", async () => {
      await twoSessions(async ({ books, id, ...sessions }) => {
        const command = await finishing(books, id);
        await expect(
          race(
            finish(sessions.s1, books, command),
            async () =>
              await post(
                sessions.s2,
                books.org,
                moving(books, books.general, lastDay(-4), -100),
              ),
            sessions,
          ),
        ).resolves.toMatchObject([
          APPLIED,
          {},
          {
            ok: false,
            code: "23R01",
            message: "accounting_entry_changes_reconciled_balance",
          },
        ]);
      });
    });

    it("makes an entry that no command posted wait for the finish, and refuses it", async () => {
      await twoSessions(async ({ books, id, ...sessions }) => {
        const { org, general, ledger, other } = books;
        const command = await finishing(books, id);

        const [one, two] = await race(
          finish(sessions.s1, books, command),
          async () => {
            await sessions.s2.query(KEEPS_THE_BALANCE);

            return await plant(sessions.s2, org, {
              date: lastDay(-4),
              lines: [
                {
                  account: other,
                  fund: general,
                  debit: 5,
                  restriction: "without_donor_restrictions",
                },
                { account: ledger, fund: general, credit: 5 },
              ],
            });
          },
          sessions,
        );

        expect(one).toMatchObject(APPLIED);
        expect(two).toMatchObject({
          ok: false,
          code: "23R01",
          message: "accounting_entry_changes_reconciled_balance",
        });
      });
    });

    it("counts an entry the finish waited for as still open", async () => {
      await twoSessions(async ({ books, id, ...sessions }) => {
        const command = await finishing(books, id);
        await expect(
          race(
            post(
              sessions.s1,
              books.org,
              moving(books, books.general, lastDay(-4), -100),
            ),
            async () => await finish(sessions.s2, books, command),
            sessions,
          ),
        ).resolves.toMatchObject([APPLIED, APPLIED, { ok: true }]);
        await read(async () => {
          expect((await shown(db, books.org, id)).figures).toMatchObject({
            lines_open: 1,
            lines_open_out: -100,
            book_balance: 9900,
          });
        });
      });
    });

    it("sees an import it waited for, and is told of one that came after it", async () => {
      const late = [bankRow(day(-4, 20), -40, "Late fee")];

      for (const importFirst of [true, false]) {
        await twoSessions(async ({ books, id, ...sessions }) => {
          const { org, bank } = books;
          const command = await finishing(books, id);
          let sending = {};
          await read(async () => {
            sending = await importing(db, org, { account: bank, rows: late });
          });

          const bring = async (client: Client) =>
            (
              await callBank(
                client,
                org.finance,
                "import_bank_statement",
                sending,
              )
            ).data;

          const finishes = async (client: Client) =>
            await finish(client, books, command);

          const [first, second] = importFirst
            ? [bring, finishes]
            : [finishes, bring];

          await expect(
            race(
              first(sessions.s1),
              async () => await second(sessions.s2),
              sessions,
            ),
          ).resolves.toMatchObject([
            APPLIED,
            importFirst
              ? { outcome: "refused", refusals: ["bank_off", "rows_open"] }
              : APPLIED,
            { ok: true },
          ]);
          await read(async () => {
            await expect(shown(db, org, id)).resolves.toMatchObject(
              importFirst
                ? { state: "working", figures: { bank_off: -40 } }
                : {
                    state: "finished",
                    evidence_changes: [{ change: "added", amount: -40 }],
                  },
            );
          });
        });
      }
    });

    it("waits for a change of who may approve, and then keeps to it", async () => {
      await twoSessions(async ({ books, id, ...sessions }) => {
        const command = await finishing(books, id);
        await db.query("BEGIN");
        const admin = await staff(db, books.org, "admin");
        await db.query("COMMIT");
        committed.users.push(admin.user);
        await expect(
          race(
            asCaller(
              sessions.s1,
              admin,
              "SELECT public.set_contribution_approval_policy('separation_of_duties', '{}', '{}', 'Two people from now on.', true) AS r",
            ),
            async () => await finish(sessions.s2, books, command),
            sessions,
          ),
        ).resolves.toMatchObject([
          { ok: true },
          { outcome: "refused", refusals: ["second_person_needed"] },
          { ok: true },
        ]);
      });
    });

    it("takes the matches of the first, and tells the second that something changed", async () => {
      await twoSessions(async ({ books, id, ...sessions }) => {
        const { org } = books;

        let commands: [
          ReturnType<typeof matching>,
          ReturnType<typeof matching>,
        ] = [{}, {}];

        await read(async () => {
          const [one] = await listed(db, org, id, "matches");
          const work = await workOf(db, org, id);
          const undo = [readText(one?.match_id)];
          commands = [
            matching(org, work, [], undo),
            matching(org, work, [], undo),
          ];
        });

        await expect(
          race(
            send(sessions.s1, org, "change_bank_matches", commands[0]),
            async () =>
              await send(sessions.s2, org, "change_bank_matches", commands[1]),
            sessions,
          ),
        ).resolves.toMatchObject([APPLIED, STALE, { ok: true }]);
      });
    });
  });

  describe("any books", () => {
    const deposits = array(
      record({
        parts: array(
          record({
            cents: integer({ min: -90_000, max: 90_000 }).filter(
              (cents) => cents !== 0,
            ),
            relief: boolean(),
          }),
          { minLength: 1, maxLength: 3 },
        ),
        date: integer({ min: 1, max: 28 }),
        later: boolean(),
      }),
      { minLength: 1, maxLength: 6 },
    );

    it("finishes only at 0.00 twice, with Fund shares that add up and a list that explains the rest", async () => {
      await assertProperty(
        asyncProperty(
          deposits,
          integer({ min: -3, max: 3 }),
          async (all, wrong) => {
            await inTx(db, async () => {
              const books = await plainDesk(db);
              const { org, bank, general, relief } = books;

              const sums = all.map(({ parts }) =>
                parts.reduce((sum, { cents }) => sum + cents, 0),
              );

              const entries: string[][] = [];

              for (const { parts, date } of all) {
                const ids: string[] = [];

                for (const { cents, relief: is } of parts) {
                  ids.push(
                    await moved(
                      db,
                      books,
                      is ? relief : general,
                      day(-4, date),
                      cents,
                    ),
                  );
                }

                entries.push(ids);
              }

              const rows = all.flatMap(({ date, later }, index) => {
                const cents = sums[index] ?? 0;

                return cents === 0
                  ? []
                  : [
                      bankRow(
                        later ? day(-3, date) : day(-4, date),
                        cents,
                        `Row ${"abcdef"[index]}`,
                      ),
                    ];
              });

              if (rows.length > 0) {
                await imported(db, books, rows);
              }

              let before = 0;

              for (const offset of [-4, -3]) {
                const mine = all.flatMap(({ later }, index) =>
                  later === (offset === -3) ? [index] : [],
                );

                const closing =
                  before +
                  mine.reduce((sum, index) => sum + (sums[index] ?? 0), 0);

                const id = await begun(db, org, bank, {
                  end_date: lastDay(offset),
                  closing_balance: closing + wrong,
                });

                for (const index of mine) {
                  const cents = sums[index] ?? 0;
                  await expect(
                    match(db, org, id, [
                      together(
                        cents === 0
                          ? []
                          : [
                              await bankId(
                                db,
                                org,
                                id,
                                `Row ${"abcdef"[index]}`,
                              ),
                            ],
                        (entries[index] ?? []).map((entry) => ({ entry })),
                      ),
                    ]),
                  ).resolves.toMatchObject(APPLIED);
                }

                const figures = readRow((await shown(db, org, id)).figures);
                expect(figures).toMatchObject({
                  bank_off: 0 - wrong,
                  books_off: 0 - wrong,
                  rows_open: 0,
                });
                const book = readInteger(figures.book_balance);

                const open = rowsIn(
                  await listed(db, org, id, "books", { p_only_open: true }),
                ).reduce((sum, one) => sum + readInteger(one.amount), 0);

                expect(open).toBe(book - closing);
                expect(
                  readInteger(figures.lines_open_in) +
                    readInteger(figures.lines_open_out),
                ).toBe(open);
                const shares = sharesOf(figures);

                for (const [fund, inRelief] of [
                  [general, false],
                  [relief, true],
                ] as const) {
                  expect(shares[fund] ?? 0).toBe(
                    all
                      .flatMap(({ parts }) => parts)
                      .filter((part) => part.relief === inRelief)
                      .reduce((sum, { cents }) => sum + cents, 0),
                  );
                }

                expect(
                  Object.values(shares).reduce((sum, cents) => sum + cents, 0),
                ).toBe(book);

                const answer = await settle(db, org, id, "finish");
                expect(answer.outcome).toBe(
                  wrong === 0 ? "applied" : "refused",
                );

                if (wrong !== 0) {
                  return;
                }

                before = closing;
              }
            });
          },
        ),
        { numRuns: 12, endOnFailure: true },
      );
    }, 120_000);
  });
});
