import { randomUUID } from "node:crypto";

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
  INTENTS,
  copyWithTermsOwner,
} from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import { addFund } from "../issue-1055/fund-mapping-harness";
import {
  dayIn,
  giftOn,
  graphOfRelease,
  plantLaterEntry,
  refundBooks,
  refundFailed,
  refunded,
  withItsDigests,
  reworded,
  swappedIn,
} from "../issue-1091/refunds-harness";
import { readText } from "../issue-2681/postgres-result";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2681/wp8a-rest2a-harness";
import {
  ENTRIES,
  LINES as ENTRY_LINES,
} from "../issue-3702/accounting-entries-harness";
import { month } from "./accounting-periods-harness";
import { accountFor } from "./chart-of-accounts-harness";
import { disputeTold } from "./dispute-books-harness";
import { AFTER, disputeHeld, holding } from "./disputes-at-the-opening-harness";
import { commitOf } from "./missionary-gifts-harness";
import type { Graph } from "./missionary-gifts-harness";
import { GIVEN, LEFT, payoutBooks, processorFor } from "./payouts-harness";
import { AGENT, given, released } from "./posted-gifts-harness";
import {
  asCost,
  asOwed,
  confirming,
  costAccount,
  decidedBy,
  goingTo,
  heldForOthers,
  onlyMoney,
  passedOn,
  settledMoney,
  takingMoneyBack,
  wentBack,
  withOtherCode,
  withoutAGift,
} from "./settle-money-harness";
import { behindTheGuards, faultsIn } from "./restore-check-harness";

const EFFECT_REFUSED = "accounting_effect_incomplete";

const RELEASE_REFUSED = "accounting_release_incomplete";

const RELEASES = "private.accounting_releases";

const RELEASE_ITEMS = "private.accounting_release_gifts";

const EVIDENCE = "private.accounting_evidence_artifacts";

const EFFECT_LINES = "private.accounting_effect_lines";

const OPENED_WITH = 2;

const REFUNDED = dayIn(-2, 20);

const FAILED = dayIn(-2, 24);

const refundOutside = (date: string, cents: number) =>
  withoutAGift(date, cents, {
    type: cents < 0 ? "refund" : "refund_failure",
    reporting_category: cents < 0 ? "refund" : "refund_failure",
    source_kind: "refund",
    source_id: "re_outside",
  });

const inTheIntent = (graph: Graph, from: string, to: string) =>
  withItsDigests({
    ...graph,
    [INTENTS]: graph[INTENTS].map((row) => ({
      ...row,
      intent_content: swappedIn(readText(row.intent_content), [from, to]),
    })),
  });

describe.runIf(ADMIN_URL !== "" || IN_MIGRATE_JOB)(
  "#3702 books in Asym: what the database proves of money that a person settled",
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

    const planting = async (graph: Graph) => {
      await db.query("SAVEPOINT planted");
      const answer = await commitOf(db, graph);
      await db.query("ROLLBACK TO SAVEPOINT planted");

      return answer;
    };

    async function restoredWithoutChecks(graph: Graph) {
      for (const check of [
        "private.accounting_posting_intent_complete",
        "private.accounting_release_complete",
      ]) {
        await withOtherCode(
          db,
          check,
          "BEGIN",
          "BEGIN IF TRUE THEN RETURN NULL; END IF;",
        );
      }

      await expect(commitOf(db, graph)).resolves.toBe("committed");
    }

    async function charged(cents = -2500) {
      const books = await payoutBooks(db);
      const processor = processorFor(db, books.org);
      const charge = withoutAGift(GIVEN, cents);
      await processor.counts(charge);

      return {
        ...books,
        processor,
        charge,
        money: await onlyMoney(db, books.org),
        cost: await costAccount(db, books.org),
      };
    }

    const planned = (org: Books, money: Parameters<typeof settledMoney>[2]) =>
      graphOfRelease(db, org, () => settledMoney(db, org, money));

    it("takes the same rows again, and refuses them without the entry or without the release", async () => {
      const { org, operating, money, cost } = await charged();
      const graph = await planned(org, asCost(money, cost, operating));
      await expect(
        planting({ ...graph, [ENTRIES]: [], [ENTRY_LINES]: [] }),
      ).resolves.toBe("accounting_release_not_posted");
      await expect(
        planting({
          ...graph,
          [RELEASES]: [],
          [RELEASE_ITEMS]: [],
          [EVIDENCE]: [],
        }),
      ).resolves.toMatch(/without_release|not_released/u);
      await expect(commitOf(db, reworded(graph))).resolves.toBe("committed");
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
    });

    it("refuses another amount, day or money than the provider's", async () => {
      const { org, operating, money, cost, charge } = await charged();
      const graph = await planned(org, asCost(money, cost, operating));
      const other = "00000000-0000-4000-8000-000000000001";
      await expect(planting(reworded(graph, ["2500", "2400"]))).resolves.toBe(
        EFFECT_REFUSED,
      );
      await expect(
        planting(reworded(graph, [GIVEN, dayIn(-1, 9)])),
      ).resolves.toBe(EFFECT_REFUSED);
      await expect(planting(reworded(graph, [money, other]))).resolves.toBe(
        EFFECT_REFUSED,
      );
      await expect(
        planting(reworded(graph, [charge.id, `${charge.id}0`])),
      ).resolves.toMatch(/money_component_fk/u);
    });

    it("refuses an entry in another Fund, on another kind of account or with other answers than the person's", async () => {
      const { org, operating, water, money, cost } = await charged();
      const graph = await planned(org, asCost(money, cost, operating));
      await expect(
        planting(inTheIntent(graph, operating, water)),
      ).resolves.toBe(EFFECT_REFUSED);
      await expect(
        planting(inTheIntent(graph, "united_states", "outside_united_states")),
      ).resolves.toBe(EFFECT_REFUSED);
      await expect(
        planting(inTheIntent(graph, "management", "fundraising")),
      ).resolves.toBe(EFFECT_REFUSED);
    });

    it("refuses contribution income for money that came in without a gift", async () => {
      const { org, water, money } = await charged(1200);
      const { id } = await accountFor(db, org, "other_income");

      const graph = await planned(
        org,
        goingTo(money, "other_income", id, water),
      );

      await expect(
        planting(reworded(graph, ["other_income", "contribution_income"])),
      ).resolves.toMatch(/accounting_effect|violates/u);
    });

    it("refuses an amount owed to the organization for money that came in", async () => {
      const { org, water, money } = await charged(1200);
      const { id } = await accountFor(db, org, "other_liability");
      const { id: owed } = await accountFor(db, org, "other_asset");

      const graph = await planned(
        org,
        goingTo(money, "other_liability", id, water),
      );

      await expect(
        planting(
          reworded(graph, ["other_liability", "other_asset"], [id, owed]),
        ),
      ).resolves.toBe(EFFECT_REFUSED);
    });

    it("refuses another date in the books than the day that it happened", async () => {
      const { org, operating, money, cost } = await charged();
      const graph = await planned(org, asCost(money, cost, operating));
      const later = dayIn(-1, 11);
      await expect(
        planting(
          reworded(
            graph,
            ...[
              String.raw`\"accounting_date\": \"`,
              '"accounting_date":"',
              '"entry_date":"',
            ].map((name): [string, string] => [
              `${name}${GIVEN}`,
              `${name}${later}`,
            ]),
          ),
        ),
      ).resolves.toBe(EFFECT_REFUSED);
    });

    it("refuses what the provider changed after it was reviewed", async () => {
      const { org, operating, money, cost, processor, charge } =
        await charged();

      const graph = await planned(org, asCost(money, cost, operating));
      await processor.counts({
        ...charge,
        amount: -2600,
        net: -2600,
        sha256: "e".repeat(64),
      });
      await expect(planting(graph)).resolves.toBe(EFFECT_REFUSED);
    });

    it("books the same money once", async () => {
      const { org, operating, water, money, cost } = await charged();
      const graph = await planned(org, asCost(money, cost, water));
      await settledMoney(db, org, asCost(money, cost, operating));
      await expect(planting(graph)).resolves.toMatch(
        /accounting_posting_intents_source_key|accounting_effect_incomplete/u,
      );
      const [fact] = graph[INTENTS].map((row) => readText(row.source_fact_id));
      const [place] = graph[RELEASES].map((row) => Number(row.sequence));
      await expect(
        planting(
          reworded(
            graph,
            [fact ?? "", randomUUID()],
            [`"sequence":${place}`, `"sequence":${Number(place) + 1}`],
          ),
        ),
      ).resolves.toBe(EFFECT_REFUSED);
      const back = await planned(org, takingMoneyBack(money));
      await settledMoney(db, org, takingMoneyBack(money));
      await expect(planting(back)).resolves.toMatch(
        /_key|accounting_effect_incomplete/u,
      );
      await settledMoney(db, org, asCost(money, cost, operating));
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
    });

    it("refuses an entry that takes another one back in part, or before it", async () => {
      const { org, operating, money, cost } = await charged();
      await settledMoney(db, org, asCost(money, cost, operating));
      const graph = await planned(org, takingMoneyBack(money));
      await expect(planting(reworded(graph, ["2500", "2400"]))).resolves.toBe(
        EFFECT_REFUSED,
      );
      await expect(
        planting(reworded(graph, [GIVEN, dayIn(-1, 9)])),
      ).resolves.toBe(EFFECT_REFUSED);
      await expect(commitOf(db, graph)).resolves.toBe("committed");
    });

    it("refuses a release that adds its entries up to another number", async () => {
      const { org, operating, money, cost } = await charged();
      const graph = await planned(org, asCost(money, cost, operating));
      await expect(
        planting(
          reworded(graph, [String.raw`\"money\": 1`, String.raw`\"money\": 2`]),
        ),
      ).resolves.toBe(RELEASE_REFUSED);
      await expect(
        planting(
          reworded(graph, [
            String.raw`\"review_version\": 6`,
            String.raw`\"review_version\": 5`,
          ]),
        ),
      ).resolves.toBe(RELEASE_REFUSED);
    });

    it("takes what the books still have of a gift first, to the cent", async () => {
      const { org, gift } = await passedOn(db, 5000);
      const refund = await refunded(db, org, gift, 20_000, REFUNDED);
      const { id: owed } = await accountFor(db, org, "other_asset");
      const asked = asOwed(await onlyMoney(db, org), owed, org.fund);
      const graph = await planned(org, asked);
      await expect(
        planting(reworded(graph, ["15000", "14999"], ["5000", "5001"])),
      ).resolves.toBe(EFFECT_REFUSED);
      await settledMoney(db, org, asked);
      await refundFailed(db, org, gift, 20_000, FAILED, refund);
      const back = await planned(org, confirming(await onlyMoney(db, org)));
      await expect(
        planting(reworded(back, ["15000", "14999"], ["5000", "5001"])),
      ).resolves.toBe(EFFECT_REFUSED);
      await expect(
        planting(reworded(back, [FAILED, dayIn(-2, 23)])),
      ).resolves.toBe(EFFECT_REFUSED);
      await expect(commitOf(db, back)).resolves.toBe("committed");
    });

    it("takes a refund line by line of its gift", async () => {
      const org = await refundBooks(db);
      await heldForOthers(db, org);
      await given(db, { 1: AGENT, 2: AGENT });

      const gift = await giftOn(db, org, dayIn(-2, 10), [
        { amount: 14_000 },
        { amount: 6000, fund: await addFund(db, org, "Clean water") },
      ]);

      await released(db, org, {}, month(-2));
      await plantLaterEntry(db, gift.gift, [
        { accountRole: "agent_gift_liability", side: "debit", cents: 14_000 },
        { accountRole: "processor_clearing", side: "credit", cents: 14_000 },
      ]);
      await refunded(db, org, gift, 20_000, REFUNDED);
      const { id: owed } = await accountFor(db, org, "other_asset");

      const graph = await planned(
        org,
        asOwed(await onlyMoney(db, org), owed, org.fund),
      );

      await expect(
        planting(reworded(graph, ["14000", "14001"], ["6000", "5999"])),
      ).resolves.toBe(EFFECT_REFUSED);
      await expect(commitOf(db, graph)).resolves.toBe("committed");
    });

    it("takes a payment that nobody posted from the Fund that the opening says", async () => {
      const { org, water, meals } = await wentBack(
        db,
        { water: 8000, meals: 9000 },
        { water: 5000 },
      );

      const graph = await planned(
        org,
        asCost(await onlyMoney(db, org), await costAccount(db, org), null),
      );

      await expect(planting(reworded(graph, [water, meals]))).resolves.toBe(
        EFFECT_REFUSED,
      );
      await expect(planting(graph)).resolves.toBe("committed");
    });

    it("refuses what came back while what went first still waits for its decision", async () => {
      const { org, operating } = await payoutBooks(db);

      const outside = (date: string, cents: number, type: string) =>
        withoutAGift(date, cents, {
          type,
          reporting_category: type,
          source_kind: "refund",
          source_id: "re_outside",
        });

      await processorFor(db, org).counts(
        outside(GIVEN, -5000, "refund"),
        outside(LEFT, 4900, "refund_failure"),
      );
      const [, came] = await decidedBy(db, org);
      const { id } = await accountFor(db, org, "other_income");
      await withOtherCode(
        db,
        "private.accounting_money_by_hand",
        "CASE WHEN v_fact.other_first THEN 'decide_the_other_first' END",
        "NULL",
      );

      await expect(
        settledMoney(
          db,
          org,
          goingTo(readText(came?.money_id), "other_income", id, operating),
        ),
      ).rejects.toThrow(EFFECT_REFUSED);
    });

    it("refuses a Fund that a person named where the opening says every Fund, at commit and after a restore", async () => {
      const { org, water, meals } = await wentBack(
        db,
        { water: 5000 },
        { water: 5000 },
      );

      const graph = await planned(
        org,
        asCost(await onlyMoney(db, org), await costAccount(db, org), null),
      );

      const named = inTheIntent(
        reworded(graph, [water, meals]),
        '"fund_id": null',
        `"fund_id": "${meals}"`,
      );

      await expect(planting(named)).resolves.toBe(EFFECT_REFUSED);
      await expect(
        planting(
          inTheIntent(graph, '"fund_id": null', `"fund_id": "${water}"`),
        ),
      ).resolves.toBe(EFFECT_REFUSED);

      await restoredWithoutChecks(named);
      await expect(faultsIn(db, org, OPENED_WITH)).resolves.toStrictEqual([
        expect.objectContaining({ fault: "source_differs" }),
      ]);
    });

    it("finds an entry for money that moved back which names another movement", async () => {
      const { org, water } = await payoutBooks(db);
      const processor = processorFor(db, org);
      const back = refundOutside(LEFT, 5000);
      const other = withoutAGift(LEFT, 9000);
      await processor.counts(refundOutside(GIVEN, -5000));
      await settledMoney(
        db,
        org,
        asCost(await onlyMoney(db, org), await costAccount(db, org), water),
      );
      await processor.counts(back, other);

      const returned = (await decidedBy(db, org)).find(
        ({ confirm }) => confirm === true,
      );

      const graph = await planned(
        org,
        confirming(readText(returned?.money_id)),
      );

      const named = reworded(graph, [back.id, other.id]);
      await expect(planting(named)).resolves.toBe(EFFECT_REFUSED);
      await restoredWithoutChecks(named);
      await expect(faultsIn(db, org)).resolves.toStrictEqual([
        expect.objectContaining({ fault: "source_differs" }),
      ]);
    });

    it("finds an entry that says Core had booked a part when Core has no entry", async () => {
      const { org, water } = await payoutBooks(db);
      await processorFor(db, org).counts(withoutAGift(GIVEN, -97_531));

      const graph = await planned(
        org,
        asCost(await onlyMoney(db, org), await costAccount(db, org), water),
      );

      const less = inTheIntent(
        reworded(graph, ["97531", "97530"]),
        '"kind": "movement"',
        '"kind": "movement", "of_core": -1',
      );

      await expect(planting(less)).resolves.toBe(EFFECT_REFUSED);
      await restoredWithoutChecks(less);
      await expect(faultsIn(db, org)).resolves.toStrictEqual([
        expect.objectContaining({ fault: "source_differs" }),
      ]);
    });

    it("finds an entry that takes less of the opening than went back when the books are checked", async () => {
      const { org } = await wentBack(db, { water: 5000 }, { water: 5000 });

      const graph = await planned(
        org,
        asCost(await onlyMoney(db, org), await costAccount(db, org), null),
      );

      const less = reworded(graph, ["5000", "4999"], ["-4999", "-5000"]);
      await expect(planting(less)).resolves.toBe(EFFECT_REFUSED);

      for (const check of [
        "private.accounting_posting_intent_complete",
        "private.accounting_release_complete",
      ]) {
        await withOtherCode(
          db,
          check,
          "BEGIN",
          "BEGIN IF TRUE THEN RETURN NULL; END IF;",
        );
      }

      await expect(commitOf(db, less)).resolves.toBe("committed");
      await expect(faultsIn(db, org, OPENED_WITH)).resolves.toStrictEqual([
        expect.objectContaining({ fault: "source_differs" }),
      ]);
    });

    it("takes a payment that nobody posted only from a Fund that the opening has there", async () => {
      const { org, meals, operating } = await wentBack(
        db,
        { water: 8000, meals: 9000 },
        { teachers: 5000 },
      );

      const graph = await planned(
        org,
        asCost(await onlyMoney(db, org), await costAccount(db, org), meals),
      );

      await expect(planting(reworded(graph, [meals, operating]))).resolves.toBe(
        EFFECT_REFUSED,
      );
      await expect(planting(graph)).resolves.toBe("committed");
    });

    it("refuses the end of a dispute that leaves the provider owing for it", async () => {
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

      const asked = asCost(
        await onlyMoney(db, org),
        await costAccount(db, org),
        null,
      );

      const right = await planned(org, asked);

      const wrong = await graphOfRelease(db, org, async () => {
        await withOtherCode(
          db,
          "private.accounting_money_parts",
          "held := COALESCE(held, '[]');",
          "held := '[]';",
        );
        await withOtherCode(
          db,
          "private.accounting_posting_intent_complete",
          "BEGIN",
          "BEGIN IF TRUE THEN RETURN NULL; END IF;",
        );

        return await settledMoney(db, org, asked);
      });

      await expect(planting(wrong)).resolves.toBe(EFFECT_REFUSED);
      await expect(planting(right)).resolves.toBe("committed");
    });

    it.each<[string, string, string[]]>([
      [
        "a cent more than the provider took",
        `UPDATE ${EFFECT_LINES} AS l
            SET debit_amount = l.debit_amount + 1, credit_amount = l.credit_amount + 1
           FROM ${INTENTS} AS i
          WHERE i.tenant_id = $1 AND i.id = l.posting_intent_id
            AND i.source_event = 'money_settled'`,
        [INTENTS, EFFECT_LINES],
      ],
      [
        "an entry of other money",
        `UPDATE ${INTENTS} SET money_id = gen_random_uuid()
          WHERE tenant_id = $1 AND source_event = 'money_settled'`,
        [INTENTS],
      ],
      [
        "an entry whose Fund isn't the one that the person chose",
        `UPDATE ${EFFECT_LINES} AS l SET fund_id = f.id
           FROM ${INTENTS} AS i, public.funds AS f
          WHERE i.tenant_id = $1 AND i.id = l.posting_intent_id
            AND i.source_event = 'money_settled'
            AND f.tenant_id = $1 AND f.name = 'Clean water'`,
        [INTENTS, EFFECT_LINES],
      ],
      [
        "an entry that takes back itself",
        `UPDATE ${INTENTS} SET money_intent_id = id
          WHERE tenant_id = $1 AND source_event = 'money_taken_back'`,
        [INTENTS],
      ],
      [
        "a movement that the provider's records have with another amount",
        `UPDATE private.settlement_components SET amount = amount - 1, net = net - 1
          WHERE tenant_id = $1`,
        ["private.settlement_components"],
      ],
    ])("finds %s when the books are checked", async (_name, sql, tables) => {
      const { org, operating, money, cost } = await charged();
      await settledMoney(db, org, asCost(money, cost, operating));
      await settledMoney(db, org, takingMoneyBack(money));
      await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
      await behindTheGuards(db, tables, sql, [org.tenant]);
      await expect(faultsIn(db, org)).resolves.not.toStrictEqual([]);
    });
  },
);
