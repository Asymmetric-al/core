import assert from "node:assert/strict";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { CommittedFixtures } from "../issue-1041/accounting-source-readiness-harness";
import { LIVE_BALANCE_MIGRATION } from "../issue-1140/occurrences-harness";
import {
  leftovers,
  removeTenantsAndLogins,
} from "../issue-2681/money-proofs-lane-harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  attempt,
  blockedBy,
  inTx,
  launch,
  pidOf,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  entryBooks,
  entryOf,
  line,
  listEntries,
  neighbourBooks,
  plant,
  post,
  postFromSource,
  posted,
  posting,
  previewed,
  readEntry,
  reversing,
  send,
  stored,
} from "./accounting-entries-harness";
import type { Books } from "./accounting-entries-harness";
import {
  changing as changingPeriod,
  hardClose,
  month,
  periodAt,
  send as sendPeriod,
  softClose,
} from "./accounting-periods-harness";
import {
  adding,
  accountFor,
  asGuard,
  change,
  retiring,
} from "./chart-of-accounts-harness";
import type { Org } from "./chart-of-accounts-harness";
import { confirmNativePolicy, rowsOf } from "./native-books-harness";
import {
  DISPUTE_FUND_MIGRATION,
  LOCKS_MIGRATION,
  MISSIONARY_MIGRATION,
} from "./missionary-gifts-harness";
import {
  filesFrom as fieldFilesFrom,
  newestFirst,
} from "../issue-1133/field-files";
import { filesFrom } from "./books-files";
import { MIGRATION as STATEMENT_MIGRATION } from "../issue-2681/al695-missionary-words-harness";
import { STEPS_MIGRATION } from "./dispute-steps-harness";
import {
  OPENINGS_MIGRATION,
  POSTING_MIGRATION,
  sqlOf,
} from "./posted-gifts-harness";

const MIGRATION = "20270357352695_al3702_expense_function.sql";

const APPLIED = { outcome: "applied" };

const LAST = month(-1);

const THIRD = month(-3);

const FOURTH = month(-4);

const POOL = "shared_cost_pool";

const HOME = "united_states";

const FUNCTIONS = ["program", "management", "fundraising", POOL];

const ABROAD = [
  "antarctica",
  "central_america_and_the_caribbean",
  "east_asia_and_the_pacific",
  "europe",
  "middle_east_and_north_africa",
  "north_america",
  "russia_and_neighboring_states",
  "south_america",
  "south_asia",
  "sub_saharan_africa",
];

const DECIDED = { foreign_activity_location: "where_the_work_was_done" };

const refusedOn = (reason: string, ...places: number[]) => ({
  outcome: "refused",
  reason,
  refusals: places.map((place) => ({ reason, line: place })),
});

const answers = (purpose: string | null, region: string | null = HOME) => ({
  expense_function: purpose,
  activity_region: region,
});

const cost = (
  { expense, bank, general }: Books,
  purpose: string | null,
  region: string | null = HOME,
  cents = 10_000,
  fund = general,
) => [
  line(expense, fund, "debit", cents, answers(purpose, region)),
  line(bank, fund, "credit", cents),
];

const move = (
  { expense, general }: Books,
  shares: Record<string, number>,
  region = HOME,
  fund = general,
) =>
  Object.entries(shares).map(([purpose, cents]) =>
    line(
      expense,
      fund,
      cents > 0 ? "debit" : "credit",
      Math.abs(cents),
      answers(purpose, region),
    ),
  );

const left = async (db: Client, org: Org, start: string, tenant = org.tenant) =>
  await asGuard(db, tenant, async () =>
    readRows(
      (
        await db.query(
          `SELECT fund_id, account_id, activity_region, amount::int
             FROM private.native_shared_cost_left($1, $2, 1, $3)`,
          [org.tenant, org.entity, start],
        )
      ).rows,
    ),
  );

describe.skipIf(!ADMIN_URL)("AL-3702: what each expense was for", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  const committed: CommittedFixtures = { tenants: [], users: [] };

  beforeAll(() => db.connect());

  afterAll(async () => {
    try {
      await removeTenantsAndLogins(db, committed);
      assert.deepEqual(await leftovers(db, committed), {});
    } finally {
      await db.end();
    }
  });

  const inBooks = async (run: (books: Books) => Promise<void>) => {
    await inTx(db, async () => {
      await run(await entryBooks(db));
    });
  };

  const decide = async (org: Org, choices: JsonObject = DECIDED) => {
    await confirmNativePolicy(db, org, choices);
  };

  describe("what the database itself refuses, from its owner too", () => {
    it("takes no expense line without both answers, and no other line with one", async () => {
      await inBooks(async (books) => {
        const { org, general, expense, bank } = books;

        const wrong: [
          { purpose?: string | null; region?: string | null },
          { purpose?: string | null; region?: string | null },
        ][] = [
          [{ purpose: null, region: null }, {}],
          [{ purpose: null }, {}],
          [{ region: null }, {}],
          [{ purpose: "care" }, {}],
          [{ region: "mars" }, {}],
          [{}, { purpose: "program" }],
          [{}, { region: HOME }],
        ];

        for (const mode of ["origin", "replica"]) {
          await db.query(
            "SELECT set_config('session_replication_role', $1, true)",
            [mode],
          );

          for (const [spent, paid] of wrong) {
            await expect(
              plant(db, org, {
                lines: [
                  {
                    account: expense,
                    fund: general,
                    debit: 100,
                    restriction: "without_donor_restrictions",
                    ...spent,
                  },
                  { account: bank, fund: general, credit: 100, ...paid },
                ],
              }),
              JSON.stringify([mode, spent, paid]),
            ).resolves.toMatchObject({
              ok: false,
              code: "23514",
              constraint: "accounting_entry_lines_expense_check",
            });
          }
        }

        await expect(stored(db, org)).resolves.toEqual({
          entries: 0,
          lines: 0,
        });
      });
    });

    it("asks it of every account of the expense class, fees included", async () => {
      await inBooks(async (books) => {
        const { org, general, bank } = books;

        for (const accountRole of ["expense", "processor_fee", "dispute_fee"]) {
          const account = await accountFor(db, org, accountRole);

          const lines = (purpose?: string | null) => [
            {
              account,
              fund: general,
              debit: 100,
              restriction: "without_donor_restrictions",
              purpose,
            },
            { account: bank, fund: general, credit: 100 },
          ];

          await expect(
            plant(db, org, {
              origin: "source_fact",
              kind: "release",
              lines: lines(null),
            }),
          ).resolves.toMatchObject({
            constraint: "accounting_entry_lines_expense_check",
          });
          await expect(
            plant(db, org, {
              origin: "source_fact",
              kind: "release",
              lines: lines(),
            }),
          ).resolves.toMatchObject({ ok: true });
          await expect(
            plant(db, org, {
              origin: "source_fact",
              kind: "release",
              lines: lines(POOL),
            }),
            `a pool on ${accountRole}`,
          ).resolves.toMatchObject(
            accountRole === "expense"
              ? { ok: true }
              : { constraint: "accounting_entry_lines_expense_check" },
          );
        }
      });
    });

    it("keeps both answers in the text of the entry, and refuses rows that differ from it", async () => {
      await inBooks(async (books) => {
        const { org } = books;
        await posted(
          db,
          org,
          entryOf(books, { lines: cost(books, "management") }),
        );

        const [row] = await rowsOf(db, "private.accounting_entries", [
          org.tenant,
        ]);

        assert.ok(row);
        expect(JSON.parse(readText(row.content))).toMatchObject({
          format: "native_entry.v4",
          lines: [answers("management"), answers(null, null)],
        });

        const planted = {
          lines: [
            {
              account: books.expense,
              fund: books.general,
              debit: 100,
              restriction: "without_donor_restrictions",
            },
            { account: books.bank, fund: books.general, credit: 100 },
          ],
        };

        for (const [from, to] of [
          ['"program"', '"management"'],
          [`"${HOME}"`, '"europe"'],
        ] as const) {
          await expect(
            plant(db, org, {
              ...planted,
              text: (content) => {
                expect(content).toContain(from);

                return content.replace(from, to);
              },
            }),
          ).resolves.toMatchObject({
            ok: false,
            message: "accounting_entry_differs_from_its_text",
          });
        }
      });
    });
  });

  describe("posting", () => {
    it("says on which line an answer is missing, or is not asked for", async () => {
      await inBooks(async (books) => {
        const { org } = books;
        const [expense, bank] = cost(books, "program");
        assert.ok(expense && bank);

        for (const [lines, refusals] of [
          [
            [{ ...expense, ...answers(null, null) }, bank],
            [
              { reason: "expense_function_needed", line: 1 },
              { reason: "activity_region_needed", line: 1 },
            ],
          ],
          [
            [{ ...expense, activity_region: null }, bank],
            [{ reason: "activity_region_needed", line: 1 }],
          ],
          [
            [expense, { ...bank, expense_function: "program" }],
            [{ reason: "expense_answers_not_taken", line: 2 }],
          ],
          [
            [expense, { ...bank, activity_region: HOME }],
            [{ reason: "expense_answers_not_taken", line: 2 }],
          ],
        ] as const) {
          const entry = entryOf(books, { lines: [...lines] });
          await expect(previewed(db, org, entry)).resolves.toMatchObject({
            refusals,
          });
          await expect(post(db, org, entry)).resolves.toEqual({
            outcome: "refused",
            reason: refusals[0].reason,
            refusals,
          });
        }

        await expect(stored(db, org)).resolves.toEqual({
          entries: 0,
          lines: 0,
        });
      });
    });

    it("takes no answer it does not know, and repeats none of it", async () => {
      await inBooks(async (books) => {
        for (const wrong of [
          { expense_function: "care of a worker" },
          { activity_region: "Atlantis" },
          { expense_function: 1 },
          { activity_region: { region: "europe" } },
        ]) {
          const [expense, bank] = cost(books, "program");
          assert.ok(expense && bank);

          await expect(
            postFromSource(
              db,
              books.org,
              "source_fact",
              entryOf(books, { lines: [{ ...expense, ...wrong }, bank] }),
              null,
            ),
          ).resolves.toEqual({
            code: "22023",
            message: "accounting_entry_invalid",
          });
        }
      });
    });

    it("keeps and shows each purpose and each region, and lists what an entry holds", async () => {
      await inBooks(async (books) => {
        const { org } = books;
        await decide(org);

        const pairs = [
          ...FUNCTIONS.map((purpose) => [purpose, HOME] as const),
          ...ABROAD.map((region) => ["program", region] as const),
        ];

        const id = await posted(
          db,
          org,
          entryOf(books, {
            lines: pairs.flatMap(([purpose, region]) =>
              cost(books, purpose, region, 100),
            ),
          }),
        );

        const { lines } = await readEntry(db, org, id);
        assert.ok(Array.isArray(lines));
        expect(
          readRows(lines).map((one) => [
            one.expense_function,
            one.activity_region,
          ]),
        ).toEqual(pairs.flatMap((pair) => [[...pair], [null, null]]));

        const { entries } = await listEntries(db, org);
        assert.ok(Array.isArray(entries));
        const [listed] = readRows(entries);
        assert.ok(Array.isArray(listed?.expenses));
        expect(
          readRows(listed.expenses)
            .map((one) =>
              JSON.stringify([one.expense_function, one.activity_region]),
            )
            .toSorted(),
        ).toEqual(pairs.map((pair) => JSON.stringify(pair)).toSorted());
      });
    });

    it("gives an entry without an expense no purpose and no region", async () => {
      await inBooks(async (books) => {
        const { org, bank, general } = books;
        await posted(
          db,
          org,
          entryOf(books, {
            lines: [
              line(bank, general, "debit", 100),
              line(bank, general, "credit", 100),
            ],
          }),
        );
        await expect(listEntries(db, org)).resolves.toMatchObject({
          entries: [{ expenses: [] }],
        });
      });
    });

    it.each(["processor_fee", "dispute_fee"])(
      "asks the same of a %s from a source, and lets it wait in no pool",
      async (accountRole) => {
        await inBooks(async (books) => {
          const fee = await accountFor(db, books.org, accountRole);

          const charged = (extra: JsonObject) =>
            postFromSource(
              db,
              books.org,
              "source_fact",
              entryOf(books, {
                lines: [
                  line(fee, books.general, "debit", 100, extra),
                  line(books.bank, books.general, "credit", 100),
                ],
              }),
              null,
            );

          await expect(charged(answers(null, null))).resolves.toMatchObject({
            refusals: [
              { reason: "expense_function_needed", line: 1 },
              { reason: "activity_region_needed", line: 1 },
            ],
          });
          await expect(charged(answers(POOL))).resolves.toMatchObject({
            outcome: "refused",
            refusals: [{ reason: "expense_function_needed", line: 1 }],
          });
          await expect(charged(answers("fundraising"))).resolves.toMatchObject(
            APPLIED,
          );
        });
      },
    );
  });

  describe("the organization's rule for where", () => {
    it("holds only an expense abroad while the rule is not decided", async () => {
      await inBooks(async (books) => {
        const { org } = books;
        await expect(listEntries(db, org)).resolves.toMatchObject({
          activity_location: "not_decided",
        });

        const abroad = entryOf(books, {
          lines: cost(books, "program", "south_asia"),
        });

        await expect(post(db, org, abroad)).resolves.toEqual(
          refusedOn("activity_rule_not_decided", 1),
        );
        await posted(
          db,
          org,
          entryOf(books, { lines: cost(books, "program") }),
        );

        for (const rule of [
          "where_the_work_was_done",
          "where_the_money_was_sent",
        ]) {
          await decide(org, { foreign_activity_location: rule });
          await expect(listEntries(db, org)).resolves.toMatchObject({
            activity_location: rule,
          });
          await posted(db, org, abroad);
        }
      });
    });

    it("still reverses an expense abroad after the rule was taken back", async () => {
      await inBooks(async (books) => {
        const { org } = books;
        await decide(org);

        const id = await posted(
          db,
          org,
          entryOf(books, { lines: cost(books, "program", "europe") }),
        );

        await decide(org, {});
        const back = await posted(db, org, reversing(id));
        await expect(readEntry(db, org, back)).resolves.toMatchObject({
          lines: [answers("program", "europe"), answers(null, null)],
        });
      });
    });

    it("names the first missing rule when the books also wait for U.S. dollars", async () => {
      await inBooks(async (books) => {
        const { org } = books;
        await decide(org, { operations_in_usd: "not_decided" });
        await expect(
          previewed(
            db,
            org,
            entryOf(books, { lines: cost(books, "program", "europe") }),
          ),
        ).resolves.toMatchObject({
          refusals: [{ reason: "policy_choice_not_decided" }],
        });
      });
    });
  });

  describe("corrections", () => {
    it("reverses with the same answers, and lets a further entry give others", async () => {
      await inBooks(async (books) => {
        const { org, general, expense, bank } = books;
        const lines = cost(books, "management");
        const id = await posted(db, org, entryOf(books, { lines }));

        for (const wrong of [
          { purpose: "program" },
          { purpose: "management", region: "europe" },
        ]) {
          await expect(
            plant(db, org, {
              correction: "reversal",
              corrects: id,
              lines: [
                {
                  account: expense,
                  fund: general,
                  credit: 10_000,
                  restriction: "without_donor_restrictions",
                  ...wrong,
                },
                { account: bank, fund: general, debit: 10_000 },
              ],
              amount: 10_000,
            }),
          ).resolves.toMatchObject({
            ok: false,
            message: "accounting_entry_not_an_exact_reversal",
          });
        }

        const back = await posted(db, org, reversing(id));
        await expect(readEntry(db, org, back)).resolves.toMatchObject({
          lines: [
            { credit_amount: 10_000, ...answers("management") },
            { debit_amount: 10_000, ...answers(null, null) },
          ],
        });
        await posted(
          db,
          org,
          entryOf(books, {
            correction: "adjustment",
            corrects_entry_id: back,
            lines: cost(books, "fundraising"),
          }),
        );
      });
    });
  });

  describe("shared costs", () => {
    it("moves by hand between functions within one Fund, and never to another Fund", async () => {
      await inBooks(async (books) => {
        const { org, general, relief } = books;
        await posted(db, org, entryOf(books, { lines: cost(books, POOL) }));

        const across = entryOf(books, {
          lines: [
            ...move(books, { [POOL]: -10_000 }),
            ...move(books, { program: 10_000 }, HOME, relief),
          ],
        });

        await expect(post(db, org, across)).resolves.toMatchObject({
          reason: "fund_unbalanced",
          refusals: [
            { reason: "fund_unbalanced", fund_id: general },
            { reason: "fund_unbalanced", fund_id: relief },
          ],
        });
        await expect(
          plant(db, org, {
            lines: [
              {
                account: books.expense,
                fund: general,
                credit: 100,
                restriction: "without_donor_restrictions",
                purpose: POOL,
              },
              {
                account: books.expense,
                fund: relief,
                debit: 100,
                restriction: "without_donor_restrictions",
              },
            ],
          }),
        ).resolves.toMatchObject({
          message: "accounting_entry_fund_unbalanced",
        });
        await posted(
          db,
          org,
          entryOf(books, {
            lines: move(books, {
              [POOL]: -10_000,
              program: 7000,
              management: 2000,
              fundraising: 1000,
            }),
          }),
        );
        await expect(left(db, org, LAST)).resolves.toEqual([]);
      });
    });

    it("says what is left for each month, Fund, account and region, and hides no opposite amounts", async () => {
      await inBooks(async (books) => {
        const { org, expense, general, relief } = books;
        await decide(org);
        const id = expense.id;

        const held = (fund: string, amount: number, region = HOME) => ({
          fund_id: fund,
          account_id: id,
          activity_region: region,
          amount,
        });

        await posted(
          db,
          org,
          entryOf(books, {
            lines: [
              ...cost(books, POOL, HOME, 300),
              ...cost(books, POOL, HOME, 50, relief),
              ...cost(books, "program", HOME, 999),
            ],
          }),
        );
        await posted(
          db,
          org,
          entryOf(books, {
            entry_date: FOURTH,
            lines: cost(books, POOL, "europe", 70),
          }),
        );

        const lastMonth = await left(db, org, LAST);
        expect(lastMonth).toHaveLength(2);
        expect(lastMonth).toEqual(
          expect.arrayContaining([held(general, 300), held(relief, 50)]),
        );
        await expect(left(db, org, FOURTH)).resolves.toEqual([
          held(general, 70, "europe"),
        ]);
        await expect(left(db, org, month(-2))).resolves.toEqual([]);

        await posted(
          db,
          org,
          entryOf(books, {
            entry_date: FOURTH,
            lines: [
              line(expense, general, "credit", 70, answers(POOL)),
              line(expense, general, "debit", 70, answers("program")),
            ],
          }),
        );
        const opposite = await left(db, org, FOURTH);
        expect(opposite).toHaveLength(2);
        expect(opposite).toEqual(
          expect.arrayContaining([
            held(general, 70, "europe"),
            held(general, -70),
          ]),
        );
      });
    });

    it("counts one legal entity and one organization only", async () => {
      await inBooks(async (books) => {
        const { org } = books;
        const neighbour = await neighbourBooks(db, books);
        const other = await entryBooks(db);
        await posted(db, org, entryOf(books, { lines: cost(books, POOL) }));
        await expect(left(db, neighbour.org, LAST)).resolves.toEqual([]);
        await expect(left(db, org, LAST, other.org.tenant)).resolves.toEqual(
          [],
        );
        await expect(left(db, org, LAST)).resolves.toHaveLength(1);
      });
    });

    it("shows what is left on its month, lets the month soft close, and is emptied by an adjusting entry", async () => {
      await inBooks(async (books) => {
        const { org, expense, general } = books;
        await posted(
          db,
          org,
          entryOf(books, { entry_date: FOURTH, lines: cost(books, POOL) }),
        );
        await softClose(db, org, FOURTH);
        await expect(periodAt(db, org, FOURTH)).resolves.toMatchObject({
          state: "soft_closed",
          shared_costs: [
            {
              fund_id: general,
              fund_name: "Clean water",
              account_id: expense.id,
              account_number: expense.number,
              account_name: expense.name,
              activity_region: HOME,
              amount: 10_000,
            },
          ],
        });
        await expect(periodAt(db, org, LAST)).resolves.toMatchObject({
          shared_costs: [],
        });
        await posted(
          db,
          org,
          entryOf(books, {
            entry_date: FOURTH,
            entry_kind: "adjusting",
            lines: move(books, { [POOL]: -10_000, management: 10_000 }),
          }),
        );
        await expect(periodAt(db, org, FOURTH)).resolves.toMatchObject({
          shared_costs: [],
        });
      });
    });
  });

  describe("a retired expense account", () => {
    const retired = async (books: Books, lines: JsonObject[]) => {
      const { org, expense } = books;
      const other = await accountFor(db, org, "expense");
      expect(other.id).toBe(expense.id);
      await change(db, org, {
        p_tenant_id: org.tenant,
        p_legal_entity_id: org.entity,
        p_reason: "A second one.",
        p_command_id: crypto.randomUUID(),
        p_correlation_id: crypto.randomUUID(),
        p_action: "add",
        p_chart_entry_id: null,
        p_expected_revision: 0,
        p_chart_role: "expense",
        p_number: "5010",
        p_name: "Other expenses",
      });
      await posted(db, org, entryOf(books, { lines }));
      await expect(
        change(db, org, retiring(org, expense)),
      ).resolves.toMatchObject(APPLIED);
    };

    const outcomeOf = async (books: Books, lines: JsonObject[]) => {
      await role(db, null);
      await db.query("SAVEPOINT asked");

      const answer = readRow(
        await post(db, books.org, entryOf(books, { lines })),
      );

      await role(db, null);
      await db.query("ROLLBACK TO SAVEPOINT asked");

      return answer.outcome === "applied" ? "applied" : answer.reason;
    };

    it("lets its shared cost move to the functions, and not more than is there", async () => {
      await inBooks(async (books) => {
        await decide(books.org);
        await retired(books, cost(books, POOL));

        for (const [shares, outcome] of [
          [{ [POOL]: -10_000, program: 6000, management: 4000 }, "applied"],
          [{ [POOL]: -4000, program: 4000 }, "applied"],
          [{ [POOL]: -10_001, program: 10_001 }, "account_retired"],
          [{ [POOL]: 100, program: -100 }, "account_retired"],
          [{ management: -100, program: 100 }, "account_retired"],
        ] as const) {
          await expect(
            outcomeOf(books, move(books, shares)),
            JSON.stringify(shares),
          ).resolves.toBe(outcome);
        }

        await expect(
          outcomeOf(books, [
            ...move(books, { [POOL]: -100 }),
            ...move(books, { program: 100 }, "europe"),
          ]),
        ).resolves.toBe("account_retired");
        await expect(
          outcomeOf(books, [
            ...move(books, { [POOL]: -100, program: 150 }),
            line(books.bank, books.general, "credit", 50),
          ]),
        ).resolves.toBe("account_retired");
      });
    });

    it("takes back only what stands under the same function and region, with a refund and a move in one entry", async () => {
      await inBooks(async (books) => {
        const { bank, general } = books;
        await decide(books.org);
        await retired(books, cost(books, POOL));

        const refunded = (shares: Record<string, number>, cents: number) =>
          outcomeOf(books, [
            ...move(books, shares),
            line(bank, general, "debit", cents),
          ]);

        await expect(refunded({ [POOL]: -10_000 }, 10_000)).resolves.toBe(
          "applied",
        );
        await expect(refunded({ program: -100 }, 100)).resolves.toBe(
          "account_retired",
        );
        await expect(
          outcomeOf(books, [
            ...move(books, { [POOL]: -100 }, "europe"),
            line(bank, general, "debit", 100),
          ]),
        ).resolves.toBe("account_retired");
        await expect(
          refunded({ [POOL]: -10_000, program: 8000 }, 2000),
        ).resolves.toBe("applied");
        await expect(outcomeOf(books, cost(books, "program"))).resolves.toBe(
          "account_retired",
        );
      });
    });
  });

  describe("a retired account whose shared cost cancels across two months", () => {
    it("is emptied by reversing the later entry, sharing the cost out in the first month, and taking it back again", async () => {
      await inBooks(async (books) => {
        const { org, expense } = books;
        await posted(
          db,
          org,
          entryOf(books, { entry_date: THIRD, lines: cost(books, POOL) }),
        );

        const later = await posted(
          db,
          org,
          entryOf(books, {
            lines: [
              ...move(books, { [POOL]: -10_000 }),
              line(books.bank, books.general, "debit", 10_000),
            ],
          }),
        );

        await change(db, org, {
          ...adding(org),
          p_chart_role: "expense",
          p_number: "5010",
          p_name: "Other expenses",
        });
        await expect(
          change(db, org, retiring(org, expense)),
        ).resolves.toMatchObject(APPLIED);

        const shares = { [POOL]: -10_000, program: 10_000 };
        const back = { [POOL]: 10_000, program: -10_000 };
        const adjusts = { correction: "adjustment", corrects_entry_id: later };

        for (const [extra, lines] of [
          [{ entry_date: THIRD }, move(books, shares)],
          [{ entry_date: LAST }, move(books, back)],
          [{ entry_date: THIRD, ...adjusts }, move(books, shares)],
        ] as const) {
          await expect(
            post(db, org, entryOf(books, { ...extra, lines })),
            JSON.stringify(extra),
          ).resolves.toMatchObject({
            outcome: "refused",
            reason: "account_retired",
          });
          await role(db, null);
        }

        await posted(db, org, reversing(later, { entry_date: LAST }));
        await expect(left(db, org, LAST)).resolves.toEqual([]);
        await posted(
          db,
          org,
          entryOf(books, { entry_date: THIRD, lines: move(books, shares) }),
        );
        await expect(left(db, org, THIRD)).resolves.toEqual([]);
        await posted(
          db,
          org,
          entryOf(books, {
            lines: [
              ...move(books, { program: -10_000 }),
              line(books.bank, books.general, "debit", 10_000),
            ],
          }),
        );
        await expect(left(db, org, LAST)).resolves.toEqual([]);
      });
    });
  });

  describe("the migration", () => {
    const definitions = async () =>
      readRows(
        (
          await db.query(
            `SELECT p.oid::regprocedure::text AS name, pg_get_functiondef(p.oid) AS body,
                    p.proowner::regrole::text AS owner,
                    ARRAY(SELECT a::text FROM unnest(p.proacl) AS a ORDER BY a::text COLLATE "C") AS acl
               FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
              WHERE n.nspname IN ('private', 'tenant_guard', 'public')
                AND p.proname ~ 'native_|accounting_entr|accounting_period'
              ORDER BY p.oid::regprocedure::text COLLATE "C"`,
          )
        ).rows,
      );

    const up = sqlOf(MIGRATION);
    const down = sqlOf(`rollback_${MIGRATION}`);

    const LATER = [
      POSTING_MIGRATION,
      OPENINGS_MIGRATION,
      MISSIONARY_MIGRATION,
      DISPUTE_FUND_MIGRATION,
      LOCKS_MIGRATION,
      ...newestFirst(
        filesFrom(STEPS_MIGRATION),
        fieldFilesFrom(LIVE_BALANCE_MIGRATION),
        [STATEMENT_MIGRATION],
      ).toReversed(),
    ];

    const laterAgain = LATER.map(sqlOf);

    const laterUndone = LATER.toReversed().map((name) =>
      sqlOf(`rollback_${name}`),
    );

    it("goes back and forward before any books have started", async () => {
      await inTx(db, async () => {
        await db.query("SET LOCAL search_path = ''");
        const now = await definitions();
        await db.query(laterUndone.join("\n"));
        await db.query(down);
        const before = JSON.stringify(await definitions());
        expect(before).toContain("native_entry.v1");
        expect(before).not.toMatch(
          /expense_function|activity_region|native_shared_cost_left/u,
        );
        await db.query(up);
        await db.query(laterAgain.join("\n"));
        await expect(definitions()).resolves.toEqual(now);
      });
    });

    it("refuses to go either way once a line exists", async () => {
      const moved = (books: Books) =>
        entryOf(books, {
          lines: [
            line(books.bank, books.general, "debit", 100),
            line(books.bank, books.general, "credit", 100),
          ],
        });

      const asBefore = (books: Books) => ({
        ...moved(books),
        lines: (["debit", "credit"] as const).map((side) => {
          const {
            expense_function: _purpose,
            activity_region: _region,
            ...others
          } = line(books.bank, books.general, side, 100);

          return others;
        }),
      });

      await inBooks(async (books) => {
        await posted(db, books.org, moved(books));
        await expect(attempt(db, down)).resolves.toMatchObject({
          ok: false,
          code: "23514",
        });
      });
      await inTx(db, async () => {
        await db.query(laterUndone.join("\n"));
        await db.query(down);
        const books = await entryBooks(db);

        await posted(db, books.org, asBefore(books));
        await expect(attempt(db, up)).resolves.toMatchObject({
          ok: false,
          code: "23514",
        });
      });
    });
  });

  describe("a close and an entry at once", () => {
    const twoSessions = async (
      run: (sessions: {
        books: Books;
        s1: Client;
        s2: Client;
        pid: number;
      }) => Promise<void>,
      prepare: (books: Books) => Promise<void> = () => Promise.resolve(),
    ) => {
      const s1 = new Client({ connectionString: ADMIN_URL });
      const s2 = new Client({ connectionString: ADMIN_URL });
      await Promise.all([s1.connect(), s2.connect()]);

      try {
        await db.query("BEGIN");
        const books = await entryBooks(db);
        await prepare(books);
        await role(db, null);
        await db.query("COMMIT");
        committed.tenants.push(books.org.tenant);
        committed.users.push(books.org.finance.user);
        await s1.query("BEGIN");
        await s2.query("BEGIN");
        await run({ books, s1, s2, pid: await pidOf(s2) });
      } finally {
        await Promise.all([s1.end(), s2.end()]);
      }
    };

    const pooled = (books: Books) =>
      entryOf(books, { entry_date: FOURTH, lines: cost(books, POOL) });

    const holdBooks = async (session: Client, org: Org) => {
      await role(session, null);
      await session.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('accounting_books:' || $1, 0))",
        [org.tenant],
      );
    };

    it("lets a close that waited for an entry count what it left in the pool", async () => {
      await twoSessions(async ({ books, s1, s2, pid }) => {
        const { org } = books;
        await expect(
          send(s1, org, await posting(s1, org, pooled(books))),
        ).resolves.toMatchObject(APPLIED);
        const closing = holdBooks(s2, org);
        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        await closing;
        await expect(left(s2, org, FOURTH)).resolves.toMatchObject([
          { amount: 10_000 },
        ]);
        await s2.query("ROLLBACK");
      });
    });

    it("refuses an entry that waited for the close that counted nothing", async () => {
      await twoSessions(
        async ({ books, s1, s2, pid }) => {
          const { org } = books;
          const command = await posting(s2, org, pooled(books));
          await s2.query("COMMIT");
          await s2.query("BEGIN");
          await holdBooks(s1, org);
          await expect(left(s1, org, FOURTH)).resolves.toEqual([]);
          await hardClose(s1, org, FOURTH);
          const waiting = send(s2, org, command);
          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          await expect(waiting).resolves.toMatchObject({
            outcome: "refused",
            reason: "period_hard_closed",
          });
          await s2.query("ROLLBACK");
        },
        async ({ org }) => {
          await softClose(db, org, FOURTH);
        },
      );
    });

    it("soft closes a month after the entry that leaves a shared cost in it, and refuses that entry after the close", async () => {
      await twoSessions(async ({ books, s1, s2, pid }) => {
        const { org } = books;
        const command = await posting(s1, org, pooled(books));
        await expect(send(s1, org, command)).resolves.toMatchObject(APPLIED);

        const closing = sendPeriod(
          s2,
          org,
          changingPeriod(org, "soft_close", FOURTH, 0),
        );

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        await expect(closing).resolves.toMatchObject(APPLIED);
        await expect(periodAt(s2, org, FOURTH)).resolves.toMatchObject({
          shared_costs: [{ amount: 10_000 }],
        });
        await s2.query("ROLLBACK");
      });
      await twoSessions(async ({ books, s1, s2, pid }) => {
        const { org } = books;
        const command = await posting(s2, org, pooled(books));
        await s2.query("COMMIT");
        await s2.query("BEGIN");
        await expect(
          sendPeriod(s1, org, changingPeriod(org, "soft_close", FOURTH, 0)),
        ).resolves.toMatchObject(APPLIED);
        const waiting = send(s2, org, command);
        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        await expect(waiting).resolves.toMatchObject({
          reason: "period_soft_closed",
        });
        await s2.query("ROLLBACK");
      });
    });
  });
});
