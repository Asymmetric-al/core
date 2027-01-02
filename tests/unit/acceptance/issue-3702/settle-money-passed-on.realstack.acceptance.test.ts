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

import { copyWithTermsOwner } from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import { addMissionary } from "../issue-1055/fund-mapping-harness";
import {
  UNNAMED,
  booksWithAnOpening,
  dayIn,
  factOfTheRefund,
  giftOn,
  noonOf,
  plantLaterEntry,
  refundBooks,
  refundFailed,
  refunded,
  releaseRefunds,
  standingOf,
  stateOf,
  waitsFor,
} from "../issue-1091/refunds-harness";
import { readRows } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { month } from "./accounting-periods-harness";
import { accountFor } from "./chart-of-accounts-harness";
import { disputeTold, owedByTheProvider } from "./dispute-books-harness";
import {
  AFTER,
  BEFORE,
  GIVEN_ON,
  LATER,
  STILL_BEFORE,
  OPENING_DAY,
  bookFaults,
  booksOpenedWith,
  disputeHeld,
  disputeId,
  heardOf,
  holding,
} from "./disputes-at-the-opening-harness";
import { findingOf } from "./hard-close-harness";
import { assigned } from "./missionary-gifts-harness";
import { BANK, NET_ASSETS, carried, givingKit } from "./openings-harness";
import {
  chargeOf,
  disputeMoved,
  processorFor,
  standing,
} from "./payouts-harness";
import { AGENT, given, released } from "./posted-gifts-harness";
import {
  asCost,
  asOwed,
  bookedAsCost,
  confirming,
  costAccount,
  decidedBy,
  heldForOthers,
  linesOfRelease,
  onlyMoney,
  passedOn,
  previewedMoney,
  refusalsOf,
  settledMoney,
  takingMoneyBack,
  waitingMoney,
} from "./settle-money-harness";
import { faultsIn } from "./restore-check-harness";

const GIFT_DAY = dayIn(-2, 10);

const REFUNDED = dayIn(-2, 20);

const FAILED = dayIn(-2, 24);

const FUND = "R1a fund";

async function neverPosted(db: Client, status: "lost" | "won") {
  const id = disputeId();

  const { org, stage } = await booksOpenedWith(db, async (books) => {
    const paid = await givingKit(db).given(books, noonOf(GIVEN_ON));
    await heardOf(db, books, paid.pi, id, [["needs_response", 10_000, BEFORE]]);

    return {
      stage: paid,
      lines: holding(
        books.fund,
        { gift_reference: `Payment ${paid.donation}` },
        { owed: 10_000 },
      ),
    };
  });

  await disputeTold(
    db,
    org,
    { stage },
    { status, cents: 10_000, on: AFTER, id },
  );

  return { org, stage, id };
}

describe.runIf(ADMIN_URL !== "" || IN_MIGRATE_JOB)(
  "#3702 books in Asym: a refund or a loss of money that was already passed on",
  () => {
    let copy: Awaited<ReturnType<typeof copyWithTermsOwner>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyWithTermsOwner();
      db = new Client({ connectionString: copy.url });
      await db.connect();
    }, 300_000);

    beforeEach(async () => {
      await db.query("BEGIN");
    });

    afterEach(async () => {
      await db.query("ROLLBACK");
    });

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    const changesOf = (org: Books) =>
      findingOf(db, org, month(-2), "gift_changes");

    const endedOf = (org: Books) =>
      findingOf(db, org, month(-2), "ended_disputes");

    it("takes what the books still have of the gift, and only the rest from where finance says", async () => {
      const { org, gift, planted } = await passedOn(db, 5000);
      const refund = await refunded(db, org, gift, 20_000, REFUNDED);
      await expect(stateOf(db, org)).resolves.toStrictEqual(
        waitsFor("nothing_left"),
      );
      await expect(decidedBy(db, org)).resolves.toMatchObject([
        {
          kind: "refund",
          amount: -20_000,
          happened_on: REFUNDED,
          roles: ["expense", "other_asset"],
          fund_is_fixed: false,
          confirm: false,
        },
      ]);

      await expect(changesOf(org)).resolves.toMatchObject({
        state: "open",
        items: [{ id: gift.gift }],
      });

      const money = await onlyMoney(db, org);
      const { id: owed } = await accountFor(db, org, "other_asset");

      const release = await settledMoney(
        db,
        org,
        asOwed(money, owed, org.fund),
      );

      await expect(linesOfRelease(db, release)).resolves.toStrictEqual([
        {
          on: REFUNDED,
          lines: [
            ["agent_gift_liability", FUND, 15_000],
            ["other_asset", FUND, 5000],
            ["processor_clearing", FUND, -20_000],
          ],
        },
      ]);
      await expect(stateOf(db, org)).resolves.toStrictEqual([]);
      await expect(waitingMoney(db, org)).resolves.toStrictEqual([]);
      await expect(standingOf(db, org, gift.gift)).resolves.toStrictEqual([]);
      await expect(changesOf(org)).resolves.toMatchObject({ state: "clear" });
      await expect(faultsIn(db, org)).resolves.toStrictEqual(planted);

      await refundFailed(db, org, gift, 20_000, FAILED, refund);
      await expect(stateOf(db, org)).resolves.toStrictEqual([
        ["refund_returned", "excluded", "settled_by_hand", null],
      ]);
      await expect(waitingMoney(db, org)).resolves.toStrictEqual([
        ["refund", 20_000, null],
      ]);

      const back = await settledMoney(
        db,
        org,
        confirming(await onlyMoney(db, org)),
      );

      await expect(linesOfRelease(db, back)).resolves.toStrictEqual([
        {
          on: FAILED,
          lines: [
            ["processor_clearing", FUND, 20_000],
            ["other_asset", FUND, -5000],
            ["agent_gift_liability", FUND, -15_000],
          ],
        },
      ]);
      await expect(stateOf(db, org)).resolves.toStrictEqual([]);
      await expect(standingOf(db, org, gift.gift)).resolves.toStrictEqual([
        ["liability", 15_000],
      ]);
      await expect(faultsIn(db, org)).resolves.toStrictEqual(planted);
    });

    it("clears what the provider owed for a loss, and gives it back when that is won after all", async () => {
      const { org, gift, planted } = await passedOn(db, 20_000);

      const id = await disputeTold(db, org, gift, {
        status: "needs_response",
        cents: 20_000,
        on: REFUNDED,
      });

      await disputeTold(db, org, gift, {
        status: "lost",
        cents: 20_000,
        on: FAILED,
        id,
      });
      await expect(waitingMoney(db, org)).resolves.toStrictEqual([
        ["loss", -20_000, "release_first"],
      ]);
      expect(
        refusalsOf(
          await previewedMoney(
            db,
            org,
            asCost(
              await onlyMoney(db, org),
              await costAccount(db, org),
              org.fund,
            ),
          ),
        ),
      ).toStrictEqual(["release_first"]);
      await releaseRefunds(db, org);
      const money = await onlyMoney(db, org);
      await expect(endedOf(org)).resolves.toMatchObject({ state: "open" });
      const release = await bookedAsCost(db, org, org.fund);
      await expect(endedOf(org)).resolves.toMatchObject({ state: "clear" });
      await expect(linesOfRelease(db, release)).resolves.toStrictEqual([
        {
          on: FAILED,
          lines: [
            ["expense", FUND, 20_000],
            ["processor_dispute_receivable", FUND, -20_000],
          ],
        },
      ]);
      await expect(owedByTheProvider(db, org)).resolves.toStrictEqual([]);
      await expect(stateOf(db, org)).resolves.toStrictEqual([]);

      await settledMoney(db, org, takingMoneyBack(money));
      await expect(waitingMoney(db, org)).resolves.toStrictEqual([
        ["loss", -20_000, null],
      ]);
      await bookedAsCost(db, org, org.fund);

      await disputeTold(db, org, gift, {
        status: "won",
        cents: 20_000,
        on: dayIn(-1, 12),
        id,
      });
      await expect(stateOf(db, org)).resolves.toStrictEqual([
        ["dispute_won_after_loss", "excluded", "settled_by_hand", null],
      ]);

      const back = await settledMoney(
        db,
        org,
        confirming(await onlyMoney(db, org)),
      );

      await expect(linesOfRelease(db, back)).resolves.toStrictEqual([
        {
          on: dayIn(-1, 12),
          lines: [
            ["processor_clearing", FUND, 20_000],
            ["expense", FUND, -20_000],
          ],
        },
      ]);
      await expect(waitingMoney(db, org)).resolves.toStrictEqual([]);
      await expect(stateOf(db, org)).resolves.toStrictEqual([]);
      await expect(faultsIn(db, org)).resolves.toStrictEqual(planted);
    });

    it("takes a loss from the Fund where the opening has what the provider owed", async () => {
      const { org, gift, id } = await disputeHeld(db, {
        carriedFor: async (books, posted) => {
          await heldForOthers(db, books);

          return holding(
            books.fund,
            { gift_id: posted },
            { owed: 10_000, liability: 4000 },
          );
        },
      });

      await disputeTold(db, org, gift, {
        status: "lost",
        cents: 10_000,
        on: AFTER,
        id,
      });
      await expect(stateOf(db, org)).resolves.toStrictEqual(
        waitsFor("nothing_left", "dispute_lost"),
      );
      await expect(decidedBy(db, org)).resolves.toMatchObject([
        { kind: "loss", amount: -10_000, fund_is_fixed: true },
      ]);
      const money = await onlyMoney(db, org);
      const costs = await costAccount(db, org);
      expect(
        refusalsOf(
          await previewedMoney(db, org, asCost(money, costs, org.fund)),
        ),
      ).toStrictEqual(["fund_is_fixed"]);
      const release = await bookedAsCost(db, org, null);
      await expect(linesOfRelease(db, release)).resolves.toStrictEqual([
        {
          on: AFTER,
          lines: [
            ["expense", FUND, 6000],
            ["agent_gift_liability", FUND, 4000],
            ["processor_dispute_receivable", FUND, -10_000],
          ],
        },
      ]);
      await expect(owedByTheProvider(db, org)).resolves.toStrictEqual([]);
      await expect(bookFaults(db, org)).resolves.toStrictEqual([]);
    });

    it.each(["lost", "won"] as const)(
      "ends a dispute that the opening holds of a payment that nobody posted (%s)",
      async (status) => {
        const { org, stage } = await neverPosted(db, status);
        const lost = status === "lost";
        await expect(decidedBy(db, org)).resolves.toMatchObject([
          {
            kind: "unposted",
            amount: lost ? -10_000 : 10_000,
            contribution_id: stage.donation,
            roles: lost ? ["expense", "other_asset"] : [],
            fund_is_fixed: true,
            confirm: !lost,
          },
        ]);
        const money = await onlyMoney(db, org);

        const asked = lost
          ? asCost(money, await costAccount(db, org), null)
          : confirming(money);

        const release = await settledMoney(db, org, asked);
        await expect(linesOfRelease(db, release)).resolves.toStrictEqual([
          {
            on: AFTER,
            lines: [
              [lost ? "expense" : "processor_clearing", FUND, 10_000],
              ["processor_dispute_receivable", FUND, -10_000],
            ],
          },
        ]);
        await expect(waitingMoney(db, org)).resolves.toStrictEqual([]);
        await expect(owedByTheProvider(db, org)).resolves.toStrictEqual([]);
        await expect(bookFaults(db, org)).resolves.toStrictEqual([]);
        await expect(
          findingOf(db, org, month(-3), "ended_disputes"),
        ).resolves.toMatchObject({ state: "clear" });
      },
    );

    it("gives back the loss of a payment that nobody posted when that is won after all", async () => {
      const { org, stage, id } = await neverPosted(db, "lost");
      await bookedAsCost(db, org, null);
      await disputeTold(
        db,
        org,
        { stage },
        { status: "won", cents: 10_000, on: LATER, id },
      );
      await expect(waitingMoney(db, org)).resolves.toStrictEqual([
        ["unposted", 10_000, null],
      ]);
      await settledMoney(db, org, confirming(await onlyMoney(db, org)));
      await expect(standing(db, org, "expense")).resolves.toStrictEqual({});
      await expect(bookFaults(db, org)).resolves.toStrictEqual([]);
    });

    it("asks nothing about a refund that the books can take by themselves", async () => {
      const org = await refundBooks(db);
      const gift = await giftOn(db, org, GIFT_DAY);
      await released(db, org, {}, month(-2));
      await refunded(db, org, gift, 4000, REFUNDED);
      await expect(waitingMoney(db, org)).resolves.toStrictEqual([]);
      const money = await factOfTheRefund(db, gift.gift);
      const asked = asCost(money, await costAccount(db, org), org.fund);
      expect(refusalsOf(await previewedMoney(db, org, asked))).toStrictEqual([
        "core_books_it",
      ]);
      await releaseRefunds(db, org);
      await expect(previewedMoney(db, org, asked)).resolves.toStrictEqual({
        outcome: "stale",
      });
    });

    const PARTLY_RESTRICTED = {
      1: AGENT,
      2: { restriction: "with_donor_restrictions" },
    };

    it("takes restricted money of the same gift from where the books have it", async () => {
      const org = await refundBooks(db);
      await heldForOthers(db, org);
      await given(db, PARTLY_RESTRICTED);

      const gift = await giftOn(db, org, GIFT_DAY, [
        { amount: 5000 },
        { amount: 3000 },
      ]);

      await released(db, org, {}, month(-2));
      await plantLaterEntry(db, gift.gift, [
        { accountRole: "agent_gift_liability", side: "debit", cents: 5000 },
        { accountRole: "processor_clearing", side: "credit", cents: 5000 },
      ]);
      const planted = await faultsIn(db, org);
      await refunded(db, org, gift, 8000, REFUNDED);
      const money = await onlyMoney(db, org);
      const release = await bookedAsCost(db, org, org.fund);
      await expect(linesOfRelease(db, release)).resolves.toStrictEqual([
        {
          on: REFUNDED,
          lines: [
            ["expense", FUND, 5000],
            ["contribution_income", FUND, 3000],
            ["processor_clearing", FUND, -8000],
          ],
        },
      ]);
      await expect(waitingMoney(db, org)).resolves.toStrictEqual([]);
      await expect(faultsIn(db, org)).resolves.toStrictEqual(planted);
      await settledMoney(db, org, takingMoneyBack(money));
      await expect(standingOf(db, org, gift.gift)).resolves.toStrictEqual([
        ["revenue", 3000],
      ]);
      await expect(faultsIn(db, org)).resolves.toStrictEqual(planted);
    });

    it("asks for the Fund of a missionary no more, once the refund is settled", async () => {
      let ada = "";

      const { org, gift } = await booksWithAnOpening(
        db,
        async (books) => {
          await heldForOthers(db, books);

          return UNNAMED(books);
        },
        async (books) => {
          ada = await addMissionary(db, books, "Ada of the hills");

          return [{ amount: 10_000, missionary: ada }];
        },
      );

      const waiting = async () => {
        await role(db, null);
        await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
          org.tenant,
        ]);

        const { rows } = await db.query(
          "SELECT gifts::int FROM private.accounting_mapping_waiting($1, $2, $3, $4)",
          [org.tenant, org.entity, OPENING_DAY, [ada]],
        );

        return readRows(rows);
      };

      await assigned(db, org, { [ada]: org.fund });
      await expect(waiting()).resolves.toStrictEqual([]);
      await refunded(db, org, gift, 10_000, AFTER);
      await expect(waiting()).resolves.toStrictEqual([{ gifts: 1 }]);
      await bookedAsCost(db, org, org.fund);
      await expect(waiting()).resolves.toStrictEqual([]);
    });

    it("asks nothing about a win that gives a gift all that a loss before the opening took", async () => {
      const { org, gift, id } = await disputeHeld(db, {
        before: [
          ["needs_response", 10_000, BEFORE],
          ["lost", 10_000, STILL_BEFORE],
        ],
        carriedFor: ({ fund }) => [
          carried(BANK, fund, 20_000),
          carried(NET_ASSETS, fund, -20_000),
        ],
      });

      await disputeTold(db, org, gift, {
        status: "won",
        cents: 10_000,
        on: AFTER,
        id,
      });

      await expect(waitingMoney(db, org)).resolves.toStrictEqual([]);
      await releaseRefunds(db, org);
      await expect(waitingMoney(db, org)).resolves.toStrictEqual([]);
      await expect(bookFaults(db, org)).resolves.toStrictEqual([]);
    });

    it.each([
      { above: 0, asked: [] },
      { above: 2000, asked: [["excess", 2000, null]] },
    ])(
      "asks only for the $above cents above the gift when the provider gives back what a loss before the opening took",
      async ({ above, asked }) => {
        const taken = 10_000 + above;

        const { org, gift, id } = await disputeHeld(db, {
          before: [
            ["needs_response", taken, BEFORE],
            ["lost", taken, STILL_BEFORE],
          ],
          carriedFor: ({ fund }) => [
            carried(BANK, fund, 20_000),
            carried(NET_ASSETS, fund, -20_000),
          ],
        });

        const processor = processorFor(db, org);
        await processor.counts(
          chargeOf(gift, GIVEN_ON, 10_000, 0),
          disputeMoved(gift, id, BEFORE, taken),
        );
        await disputeTold(db, org, gift, {
          status: "won",
          cents: taken,
          on: AFTER,
          id,
        });
        await processor.counts(
          disputeMoved(gift, id, AFTER, taken, { back: true }),
        );
        await expect(waitingMoney(db, org)).resolves.toStrictEqual(asked);
        await releaseRefunds(db, org);
        await expect(waitingMoney(db, org)).resolves.toStrictEqual(asked);
        await expect(bookFaults(db, org)).resolves.toStrictEqual([]);
      },
    );

    it("waits for the opening to identify the restriction on a gift from before the books", async () => {
      const { org, gift } = await booksWithAnOpening(
        db,
        async (books) => {
          await heldForOthers(db, books);
          await given(db, PARTLY_RESTRICTED);

          return [
            carried(BANK, books.fund, 8000),
            carried(NET_ASSETS, books.fund, -8000),
          ];
        },
        () => [{ amount: 5000 }, { amount: 3000 }],
      );

      await refunded(db, org, gift, 8000, AFTER);
      await expect(stateOf(db, org)).resolves.toStrictEqual(
        waitsFor("nothing_left"),
      );
      const money = await onlyMoney(db, org);
      const asked = asCost(money, await costAccount(db, org), org.fund);
      expect(refusalsOf(await previewedMoney(db, org, asked))).toStrictEqual([
        "opening_restriction_unknown",
      ]);
    });
  },
);
