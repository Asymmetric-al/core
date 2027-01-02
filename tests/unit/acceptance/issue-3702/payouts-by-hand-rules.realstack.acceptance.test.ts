import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";

import {
  copyWithTermsOwner,
  TERMS_OWNER,
} from "../issue-1041/accounting-effects-harness";
import {
  callReleases,
  release,
} from "../issue-1041/accounting-release-harness";
import { dayIn, giftOn, withoutTheRight } from "../issue-1091/refunds-harness";
import { chargeOn } from "../issue-1099/fees-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  blockedBy,
  pidOf,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { ENTRIES, line, posted, readEntry } from "./accounting-entries-harness";
import { begun, lastDay, settle } from "./bank-reconciliation-harness";
import { filesFrom, undoing } from "./books-files";
import { askForTwo } from "./hard-close-harness";
import { ledgerDefinitions } from "./ledger-definitions";
import {
  BY_HAND_MIGRATION,
  digestOf,
  previewed,
  refusalsIn,
  sendSettled,
  settledPayout,
  settling,
  sharing,
  stepOf,
  takingBack,
  withUnknownMoney,
} from "./payouts-by-hand-harness";
import type { Shares } from "./payouts-by-hand-harness";
import {
  AGAIN,
  ARRIVED,
  BACK,
  LEFT,
  bookedMovements,
  bookedSteps,
  booksOpenedWith,
  chargeOf,
  linkedChecking,
  money,
  newBankAccount,
  paidOn,
  payoutBooks,
  payoutReview,
  processorFor,
  releaseAll,
  releasePayouts,
  releasingPayouts,
  retired,
  stepsIn,
} from "./payouts-harness";
import type { PayoutBooks } from "./payouts-harness";
import { sqlOf } from "./posted-gifts-harness";
import { behindTheGuards, faultsIn } from "./restore-check-harness";

const OPENED_WITH = 2;

const APPLIED = { outcome: "applied" };

const INTENTS = "private.accounting_posting_intents";

const SETTLED = "accounting_payout_settled";

const TAKEN_BACK = "accounting_payout_taken_back";

async function atTheBankByHand(db: Client, books: PayoutBooks) {
  const { org } = books;
  const one = await withUnknownMoney(db, books);
  const account = await linkedChecking(db, org);
  await settledPayout(db, org, sharing(one.fact, one.shares));

  const { fact: arrival } = await stepOf(
    db,
    org,
    one.paid.id,
    "payout_arrived",
  );

  await releasePayouts(db, org);

  return { ...one, ...account, arrival };
}

async function sourceOf(db: Client, { org }: PayoutBooks, id: string) {
  const { source } = await readEntry(db, org, id);

  return readRow(readRow(source).payout);
}

async function entryOf(db: Client, { org }: PayoutBooks, event: string) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT e.id FROM ${ENTRIES} AS e
       JOIN ${INTENTS} AS i ON i.tenant_id = e.tenant_id AND i.id = e.posting_intent_id
      WHERE e.tenant_id = $1 AND i.source_event = $2`,
    [org.tenant, event],
  );

  return readText(readRow(rows[0]).id);
}

describe.runIf(ADMIN_URL !== "" || IN_MIGRATE_JOB)(
  "#3702 books in Asym: the rules for a payout that a person books",
  () => {
    let copy: Awaited<ReturnType<typeof copyWithTermsOwner>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyWithTermsOwner();
      db = new Client({ connectionString: copy.url });
      await db.connect();
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    describe("one at a time", () => {
      beforeEach(async () => {
        await db.query("BEGIN");
      });

      afterEach(async () => {
        await db.query("ROLLBACK");
      });

      it("books a payout that takes more than the opening holds at the processor", async () => {
        const books = await booksOpenedWith(db, { processor: { water: 5000 } });
        const { org, water, meals } = books;
        const processor = processorFor(db, org);
        const paid = paidOn(dayIn(-3, 5), dayIn(-3, 7), 6000);
        await processor.pays(paid, [chargeOn(dayIn(-4, 28), 6000, 0)]);
        const { fact, reason } = await stepOf(db, org, paid.id);
        expect(reason).toBe("opening_holds_less");
        await settledPayout(
          db,
          org,
          sharing(fact, { [water]: 5000, [meals]: 1000 }),
        );
        await linkedChecking(db, org);
        await releaseAll(db, org);
        await expect(money(db, org)).resolves.toStrictEqual([
          { "School meals": -1000 },
          {},
          { "Clean water": 5000, "School meals": 1000 },
        ]);
        await expect(faultsIn(db, org, OPENED_WITH)).resolves.toStrictEqual([]);
      });

      it("counts what a person took from the opening, so that Core shares out only the rest", async () => {
        const books = await booksOpenedWith(db, {
          processor: { water: 5000, meals: 5000 },
        });

        const { org, water, meals } = books;
        const processor = processorFor(db, org);
        const paid = paidOn(dayIn(-3, 5), dayIn(-3, 7), 6000);
        await processor.pays(paid, [
          chargeOn(dayIn(-4, 28), 4000, 0),
          chargeOn(dayIn(-3, 3), 2000, 0),
        ]);
        const { fact, reason } = await stepOf(db, org, paid.id);
        expect(reason).toBe("movements_waiting");
        const shares = { [water]: 4000, [meals]: 2000 };
        await settledPayout(db, org, sharing(fact, shares));
        const rest = paidOn(dayIn(-3, 12), dayIn(-3, 14), 6000);
        await processor.pays(rest, [chargeOn(dayIn(-4, 27), 6000, 0)]);
        await linkedChecking(db, org);
        await releaseAll(db, org);
        await expect(faultsIn(db, org, OPENED_WITH)).resolves.toStrictEqual([]);
        await expect(money(db, org)).resolves.toMatchObject([{}, {}, {}]);
        expect(stepsIn(await payoutReview(db, org))).toStrictEqual([]);
      });

      it("books the return of a payout that had arrived before the books opened, and takes it back", async () => {
        const books = await booksOpenedWith(db, { transit: { water: 5000 } });
        const { org, water } = books;
        const processor = processorFor(db, org);
        const paid = paidOn(dayIn(-4, 20), dayIn(-4, 22), 5000);
        await processor.pays(paid, [chargeOn(dayIn(-4, 10), 5000, 0)]);
        await processor.takesBack(paid, dayIn(-3, 2));
        const { fact } = await stepOf(db, org, paid.id, "payout_returned");
        const asked = sharing(fact, { [water]: 5000 });
        expect(refusalsIn(await previewed(db, org, asked))).toStrictEqual([
          "destination_not_linked",
        ]);
        await linkedChecking(db, org);
        await settledPayout(db, org, asked);
        await expect(bookedSteps(db, org)).resolves.toStrictEqual([
          {
            payout: paid.id,
            event: "payout_returned",
            date: dayIn(-3, 2),
            lines: [
              ["bank", "Clean water", -5000],
              ["processor_clearing", "Clean water", 5000],
            ],
          },
        ]);
        await expect(faultsIn(db, org, OPENED_WITH)).resolves.toStrictEqual([]);
        await settledPayout(db, org, takingBack(fact));
        await expect(money(db, org)).resolves.toStrictEqual([
          {},
          { "Clean water": 5000 },
          {},
        ]);
        await settledPayout(db, org, asked);
        await expect(faultsIn(db, org, OPENED_WITH)).resolves.toStrictEqual([]);
      });

      it("takes no return of another amount than the payout's, also from before the books opened", async () => {
        const books = await booksOpenedWith(db, { transit: { water: 5000 } });
        const { org, water } = books;
        const processor = processorFor(db, org);
        const paid = paidOn(dayIn(-4, 20), dayIn(-4, 22), 5000);
        await processor.pays(paid, [chargeOn(dayIn(-4, 10), 5000, 0)]);
        await processor.takesBack(paid, dayIn(-3, 2), { amount: 4900 });
        await linkedChecking(db, org);

        const { fact, reason } = await stepOf(
          db,
          org,
          paid.id,
          "payout_returned",
        );

        expect(reason).toBe("payout_crosses_the_opening");
        expect(
          refusalsIn(
            await previewed(db, org, sharing(fact, { [water]: 5000 })),
          ),
        ).toStrictEqual(["amount_differs"]);
      });

      it("books a part of a balance that isn't what the provider paid, and keeps it once a later payout counted it", async () => {
        const books = await payoutBooks(db);
        const { org, own, water, meals } = books;

        const gifts = [
          await giftOn(db, org, dayIn(-1, 10), [
            { amount: 10_000, fund: water },
          ]),
          await giftOn(db, org, dayIn(-1, 10), [
            { amount: 20_000, fund: meals },
          ]),
        ] as const;

        const processor = processorFor(db, org);
        await processor.counts(
          chargeOf(gifts[0], dayIn(-1, 10), 10_000, 320),
          chargeOf(gifts[1], dayIn(-1, 10), 20_000, 550, 1),
        );
        const unlisted = { reconciliation_status: "not_applicable" };
        const first = paidOn(LEFT, ARRIVED, 9000, unlisted);
        await processor.pays(first, []);
        await bookedMovements(db, org);
        const { fact, reason } = await stepOf(db, org, first.id);
        expect(reason).toBe("balance_differs");
        await settledPayout(db, org, sharing(fact, { [water]: 9000 }));
        await expect(faultsIn(db, org)).resolves.toStrictEqual([]);

        const rest = paidOn(BACK, AGAIN, 20_130, unlisted);
        await processor.pays(rest, []);
        await linkedChecking(db, org);
        await releaseAll(db, org);
        await expect(money(db, org)).resolves.toStrictEqual([
          {},
          {},
          { "Clean water": 10_000, "School meals": 20_000, [own]: -870 },
        ]);
        await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
        expect(
          refusalsIn(await previewed(db, org, takingBack(fact))),
        ).toStrictEqual(["payout_counted"]);
      });

      it("asks for a second person where the organization's rules do", async () => {
        const books = await payoutBooks(db);
        const { org, water } = books;
        const { fact, shares } = await withUnknownMoney(db, books);
        const both = { [water]: 12_700, [books.operating]: -1000 };

        const asked: readonly (readonly [
          "separation_of_duties" | "one_approver",
          number | null,
          Shares,
          readonly string[],
        ])[] = [
          ["separation_of_duties", null, shares, ["second_person_needed"]],
          ["one_approver", 11_699, shares, ["second_person_needed"]],
          ["one_approver", 11_700, shares, []],
          ["one_approver", 11_700, both, ["second_person_needed"]],
        ];

        for (const [mode, above, given, refusals] of asked) {
          await askForTwo(db, org.tenant, mode, above);
          await expect(
            previewed(db, org, sharing(fact, given)),
          ).resolves.toMatchObject({
            refusals: refusals.map((reason) => ({ reason })),
          });
        }

        await askForTwo(db, org.tenant, "one_approver", 11_700);
        const preview = await previewed(db, org, sharing(fact, shares));
        await askForTwo(db, org.tenant, "separation_of_duties");
        await expect(
          sendSettled(db, org, settling(org, sharing(fact, shares), preview)),
        ).resolves.toMatchObject({
          outcome: "refused",
          reason: "second_person_needed",
        });
      });

      it("leaves another organization's payout alone, and asks for the right to book by hand", async () => {
        const ours = await payoutBooks(db);
        const theirs = await payoutBooks(db);
        const { fact, shares } = await withUnknownMoney(db, ours);
        const asked = sharing(fact, shares);
        await expect(previewed(db, theirs.org, asked)).resolves.toStrictEqual({
          outcome: "not_found",
        });

        const refused = async (who = ours.org.finance) => {
          await db.query("SAVEPOINT asked");
          await expect(
            previewed(db, ours.org, asked, who),
          ).resolves.toStrictEqual({ error: "42501" });
          await expect(
            sendSettled(
              db,
              ours.org,
              settling(ours.org, asked, { error: null }),
              who,
            ),
          ).resolves.toStrictEqual({ error: "42501" });
          await db.query("ROLLBACK TO SAVEPOINT asked");
        };

        await refused(theirs.org.finance);
        await withoutTheRight(db, "staff_finance", "accounting.manage_setup");
        await refused();
        const review = await payoutReview(db, ours.org);
        expect(review.may_release).toBe(true);
      });

      it("says whether the person may choose the month of a payout from a closed one", async () => {
        const books = await payoutBooks(db);
        const { org } = books;
        const { fact, shares } = await withUnknownMoney(db, books);
        const asked = sharing(fact, shares);
        await expect(previewed(db, org, asked)).resolves.toMatchObject({
          may_choose: true,
        });
        await withoutTheRight(
          db,
          "staff_finance",
          "accounting.adjust_closed_periods",
        );
        await expect(previewed(db, org, asked)).resolves.toMatchObject({
          may_choose: false,
        });
      });

      it("takes an arrival back only while the bank's balance of the day is open", async () => {
        const books = await payoutBooks(db);
        const { org } = books;
        const { bank, arrival } = await atTheBankByHand(db, books);

        const work = await begun(db, org, bank, {
          end_date: lastDay(-1),
          closing_balance: 0,
        });

        await expect(
          previewed(db, org, takingBack(arrival)),
        ).resolves.toMatchObject({ refusals: [] });
        await expect(settle(db, org, work, "finish")).resolves.toMatchObject(
          APPLIED,
        );
        await expect(
          previewed(db, org, takingBack(arrival)),
        ).resolves.toMatchObject({
          refusals: [{ reason: "bank_balance_reconciled", until: lastDay(-1) }],
          payout: { reconciled_until: lastDay(-1), state: "waits" },
        });
        await expect(settle(db, org, work, "reopen")).resolves.toMatchObject(
          APPLIED,
        );
        await settledPayout(db, org, takingBack(arrival));
      });

      it("takes an arrival out of a retired account only while that holds the money", async () => {
        const books = await payoutBooks(db);
        const { org } = books;

        const { arrival, bank, ledger, shares } = await atTheBankByHand(
          db,
          books,
        );

        const current = await newBankAccount(db, org, { bank });
        await expect(
          previewed(db, org, takingBack(arrival)),
        ).resolves.toMatchObject({ refusals: [] });
        await posted(db, org, {
          entry_date: ARRIVED,
          entry_kind: "ordinary",
          reason: "The bank closed the account and moved the money.",
          reference: null,
          correction: null,
          corrects_entry_id: null,
          lines: Object.entries(shares).flatMap(([fund, cents]) => [
            line({ id: current }, fund, "debit", cents),
            line({ id: ledger }, fund, "credit", cents),
          ]),
        });
        await retired(db, org, ledger);
        await expect(
          previewed(db, org, takingBack(arrival)),
        ).resolves.toMatchObject({
          refusals: [{ reason: "bank_money_moved" }],
          payout: { state: "waits", accounting_date: ARRIVED },
        });
      });

      it("shows at an entry who booked it, why Core could not, and which entry takes which back", async () => {
        const books = await payoutBooks(db);
        const { org } = books;
        const { fact } = await atTheBankByHand(db, books);
        const left = await entryOf(db, books, "payout_left");
        const arrived = await entryOf(db, books, "payout_arrived");
        await expect(sourceOf(db, books, left)).resolves.toMatchObject({
          by_hand: true,
          because: "movements_waiting",
          undoes_entry_id: null,
          taken_back_entry_id: null,
          take_back: null,
          take_back_problem: "later_step_booked",
        });

        const source = await sourceOf(db, books, arrived);
        expect(source).toMatchObject({
          by_hand: false,
          because: null,
          take_back_problem: null,
        });
        await settledPayout(db, org, takingBack(readText(source.take_back)));
        await settledPayout(db, org, takingBack(fact));

        for (const entry of [left, arrived]) {
          const taken = await sourceOf(db, books, entry);
          expect(taken).toMatchObject({
            take_back: null,
            take_back_problem: null,
          });
          await expect(
            sourceOf(db, books, readText(taken.taken_back_entry_id)),
          ).resolves.toMatchObject({
            undoes_entry_id: entry,
            taken_back_entry_id: null,
            take_back: null,
            take_back_problem: null,
          });
        }
      });

      it("keeps the reason, who booked it and what was reviewed in the release and the log", async () => {
        const books = await payoutBooks(db);
        const { org } = books;
        const { fact, shares, paid } = await withUnknownMoney(db, books);
        const preview = await previewed(db, org, sharing(fact, shares));
        const first = await settledPayout(db, org, sharing(fact, shares));
        const second = await settledPayout(db, org, takingBack(fact));

        const { data } = await callReleases(
          db,
          org.finance,
          "read_accounting_release",
          {
            p_tenant_id: org.tenant,
            p_legal_entity_id: org.entity,
            p_release_id: first,
          },
        );

        expect(data).toMatchObject({
          outcome: "found",
          holds: "payouts",
          review_sha256: digestOf(preview),
          reason: "The bank statement and the agency's letter say whose it is.",
          payouts: [
            { payout_id: paid.id, event: "payout_left", by_hand: true },
          ],
        });
        await role(db, null);

        const { rows } = await db.query(
          `SELECT action, details ->> 'release_id' AS release, details ->> 'event' AS event
             FROM public.audit_logs
            WHERE tenant_id = $1 AND action = ANY($2) ORDER BY created_at, action`,
          [org.tenant, [SETTLED, TAKEN_BACK]],
        );

        expect(rows).toStrictEqual([
          { action: SETTLED, release: first, event: "payout_left" },
          { action: TAKEN_BACK, release: second, event: "payout_taken_back" },
        ]);
      });

      it.each<[string, string]>([
        [
          "a step that a person booked and that now says Core did",
          `UPDATE ${INTENTS} SET payout_by_hand = FALSE
            WHERE tenant_id = $1 AND source_event = 'payout_left'`,
        ],
        [
          "a step that counts as booked again without being taken back",
          `UPDATE ${INTENTS} SET payout_round = 2
            WHERE tenant_id = $1 AND source_event = 'payout_arrived'`,
        ],
        [
          "a cent that moved from one Fund's share to another's",
          `UPDATE private.accounting_effect_lines AS l
              SET debit_amount = l.debit_amount + 1
             FROM ${INTENTS} AS i
            WHERE i.tenant_id = $1 AND i.id = l.posting_intent_id
              AND i.source_event = 'payout_taken_back' AND l.debit_amount = 6000`,
        ],
        [
          "an entry that takes back another one than its own",
          `UPDATE ${INTENTS} AS b SET payout_intent_id = i.id
             FROM ${INTENTS} AS i
            WHERE b.tenant_id = $1 AND i.tenant_id = $1
              AND b.source_event = 'payout_taken_back' AND i.source_event = 'payout_left'`,
        ],
        [
          "an entry that takes a step back on the day before it",
          `UPDATE ${INTENTS} SET accounting_date = accounting_date - 1
            WHERE tenant_id = $1 AND source_event = 'payout_taken_back'`,
        ],
        [
          "a payout that took a step which was taken back",
          `INSERT INTO private.accounting_payout_sources
             (tenant_id, payout_intent_id, posting_intent_id, component_id)
           SELECT l.tenant_id, l.id, a.id, 'txn_another'
             FROM ${INTENTS} AS l
             JOIN ${INTENTS} AS a
               ON a.tenant_id = l.tenant_id AND a.source_event = 'payout_arrived'
            WHERE l.tenant_id = $1 AND l.source_event = 'payout_left'`,
        ],
      ])("finds %s when the books are checked", async (_name, sql) => {
        const books = await payoutBooks(db);
        const { org } = books;
        const { arrival } = await atTheBankByHand(db, books);
        await settledPayout(db, org, takingBack(arrival));
        await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
        await behindTheGuards(
          db,
          [
            INTENTS,
            "private.accounting_effect_lines",
            "private.accounting_payout_sources",
          ],
          sql,
          [org.tenant],
        );
        await expect(faultsIn(db, org)).resolves.not.toStrictEqual([]);
      });

      it("never takes back what took a step back", async () => {
        const books = await payoutBooks(db);
        const { org } = books;
        const { arrival } = await atTheBankByHand(db, books);
        await settledPayout(db, org, takingBack(arrival));
        await role(db, null);

        const { rows } = await db.query(
          `SELECT i.source_event AS event, private.accounting_payout_undo_problem(i) AS problem
             FROM ${INTENTS} AS i
            WHERE i.tenant_id = $1 AND i.payout_id IS NOT NULL
            ORDER BY i.source_event`,
          [org.tenant],
        );

        expect(rows).toStrictEqual([
          { event: "payout_arrived", problem: null },
          { event: "payout_left", problem: null },
          { event: "payout_taken_back", problem: "payout_not_by_hand" },
        ]);
      });

      describe("the migration", () => {
        const stack = filesFrom(BY_HAND_MIGRATION);

        const up = [
          ...stack.map(sqlOf),
          "RESET search_path;",
          TERMS_OWNER,
        ].join("\n");

        const down = [...undoing(stack).map(sqlOf), "RESET search_path;"].join(
          "\n",
        );

        it("goes back and forward while the books hold nothing", async () => {
          const now = await ledgerDefinitions(db);
          await db.query(down);
          const before = JSON.stringify(await ledgerDefinitions(db));
          expect(before).toContain("accounting_payout_candidate");
          expect(before).not.toMatch(
            /payout_by_hand|payout_round|settled?_payout|store_release/u,
          );
          await db.query(up);
          await expect(ledgerDefinitions(db)).resolves.toStrictEqual(now);
          const books = await payoutBooks(db);
          const { fact, shares } = await withUnknownMoney(db, books);
          await settledPayout(db, books.org, sharing(fact, shares));
          await expect(bookedSteps(db, books.org)).resolves.toHaveLength(1);
        });

        it("refuses to go back, or forward, once the books hold a gift", async () => {
          const books = await payoutBooks(db);
          await withUnknownMoney(db, books);
          await role(db, null);

          for (const sql of [down, up]) {
            await db.query("SAVEPOINT tried");
            await expect(attempt(db, sql)).resolves.toMatchObject({
              ok: false,
              code: "23514",
            });
            await db.query("ROLLBACK TO SAVEPOINT tried");
          }
        });
      });
    });

    describe("two people at once", () => {
      async function together<Scene>(
        prepare: () => Promise<Scene>,
        run: (
          scene: Scene,
          sessions: { s1: Client; s2: Client; pid2: number },
        ) => Promise<void>,
      ) {
        const s1 = new Client({ connectionString: copy.url });
        const s2 = new Client({ connectionString: copy.url });
        await Promise.all([s1.connect(), s2.connect()]);

        try {
          await db.query("BEGIN");
          const scene = await prepare();
          await role(db, null);
          await db.query("COMMIT");
          await s1.query("BEGIN");
          await s2.query("BEGIN");
          await run(scene, { s1, s2, pid2: await pidOf(s2) });
        } finally {
          await Promise.all([s1.end(), s2.end()]);
        }
      }

      const commit = async (session: Client) => {
        await role(session, null);
        await session.query("COMMIT");
        await session.query("BEGIN");
      };

      it("books a payout once when two people say whose it is", async () => {
        await together(
          async () => {
            const books = await payoutBooks(db);

            return { ...books, ...(await withUnknownMoney(db, books)) };
          },
          async ({ org, fact, shares, water }, { s1, s2, pid2 }) => {
            const mine = sharing(fact, shares);
            const theirs = sharing(fact, { [water]: 11_700 });
            const first = settling(org, mine, await previewed(s1, org, mine));

            const second = settling(
              org,
              theirs,
              await previewed(s1, org, theirs),
            );

            await commit(s1);
            await expect(sendSettled(s1, org, first)).resolves.toMatchObject(
              APPLIED,
            );
            const late = sendSettled(s2, org, second);
            await expect(blockedBy(db, pid2)).resolves.toBe(true);
            await commit(s1);
            await expect(late).resolves.toStrictEqual({ outcome: "stale" });
            await commit(s2);
            await expect(bookedSteps(db, org)).resolves.toHaveLength(1);
          },
        );
      });

      it("releases no arrival of a payout that is taken back at the same moment", async () => {
        await together(
          async () => {
            const books = await payoutBooks(db);
            const one = await withUnknownMoney(db, books);
            await linkedChecking(db, books.org);
            await settledPayout(db, books.org, sharing(one.fact, one.shares));

            return { ...books, ...one };
          },
          async ({ org, own, fact }, { s1, s2, pid2 }) => {
            const review = await payoutReview(s2, org);
            const back = takingBack(fact);
            const asked = settling(org, back, await previewed(s1, org, back));
            await commit(s1);
            await commit(s2);
            await expect(sendSettled(s1, org, asked)).resolves.toMatchObject(
              APPLIED,
            );
            const arriving = release(s2, org, releasingPayouts(org, review));
            await expect(blockedBy(db, pid2)).resolves.toBe(true);
            await commit(s1);
            await expect(arriving).resolves.not.toMatchObject(APPLIED);
            await commit(s2);
            await expect(money(db, org)).resolves.toStrictEqual([
              { "Clean water": 6000, [own]: 3700 },
              {},
              {},
            ]);
            await db.query("BEGIN");
            await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
            await db.query("ROLLBACK");
          },
        );
      });
    });
  },
);
