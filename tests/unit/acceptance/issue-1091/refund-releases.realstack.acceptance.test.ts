import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  activities,
  financialPosition,
  trialBalance,
} from "../../../../packages/api/src/admin/accounting/reports-figures";
import {
  LINES,
  TERMS_OWNER,
  UNITS,
  copyWithTermsOwner,
} from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import { SEPARATE } from "../issue-1041/accounting-policy-harness";
import {
  callReleases,
  listOf,
  release,
  releasing,
  reviewOf,
  storedReleases,
} from "../issue-1041/accounting-release-harness";
import {
  FIRST_OPEN,
  confirmCorrections,
} from "../issue-1090/correction-policy-harness";
import { FEES_MIGRATION } from "../issue-1099/fees-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import { attempt } from "../issue-2681/wp8a-p2r1a-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  blockedBy,
  inTx,
  pidOf,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  ENTRIES,
  LINES as ENTRY_LINES,
} from "../issue-3702/accounting-entries-harness";
import { month } from "../issue-3702/accounting-periods-harness";
import {
  reportOf,
  reportsServiceFor,
} from "../issue-3702/accounting-reports-harness";
import { filesFrom, undoing } from "../issue-3702/books-files";
import { addFund } from "../issue-3702/chart-of-accounts-harness";
import {
  NO_WORDS_TO_MISSIONARIES,
  assigned,
  commitOf,
  decided,
  entryLinesOf,
  givingOf,
  graphFrom,
  missionBooks,
} from "../issue-3702/missionary-gifts-harness";
import { confirmNativePolicy } from "../issue-3702/native-books-harness";
import { changeOfGift } from "../issue-3702/openings-harness";
import { released, sqlOf } from "../issue-3702/posted-gifts-harness";
import {
  approvedAt,
  askRefunds,
  booked,
  bookedFor,
  booksWithAnOpening,
  dayIn,
  entriesOfGifts,
  factOfTheRefund,
  giftOn,
  plantLaterEntry,
  postedAfterTheApproval,
  recordedAt,
  refundBooks,
  refundFailed,
  refundGraph,
  refundReview,
  refunded,
  releaseRefunds,
  releasingRefunds,
  standingOf,
  stateOf,
  statesIn,
  underThirdRules,
  withoutTheRight,
  withItsDigests,
  reworded,
} from "./refunds-harness";

const GIVEN = dayIn(-2, 10);

const REFUNDED = dayIn(-1, 20);

const ONE_OUT = {
  refunded: { refunds: 1, amount: 3000 },
  returned: { refunds: 0, amount: 0 },
};

const APPLIED = { outcome: "applied" };

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("AL-1091: a release of refunds", () => {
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

  async function oneRefund(cents = 3000) {
    const org = await refundBooks(db);
    const gift = await booked(db, org, GIVEN);
    const refund = await refunded(db, org, gift, cents, REFUNDED);

    return { org, gift, refund };
  }

  describe("the command", () => {
    it("books a refund once, however often it is asked", () =>
      inTx(db, async () => {
        const { org, gift } = await oneRefund();
        const review = await refundReview(db, org);
        const args = releasingRefunds(org, review);
        const first = await release(db, org, args);
        expect(first).toMatchObject(APPLIED);
        const stored = await storedReleases(db, org.tenant);
        await expect(release(db, org, args)).resolves.toMatchObject({
          release_id: readText(readRow(first).release_id),
        });
        await expect(
          release(db, org, { ...args, p_command_id: randomUUID() }),
        ).resolves.not.toMatchObject(APPLIED);
        await expect(storedReleases(db, org.tenant)).resolves.toStrictEqual(
          stored,
        );
        await expect(bookedFor(db, gift.gift)).resolves.toHaveLength(1);
      }));

    it("makes one fact of the same refund told twice", () =>
      inTx(db, async () => {
        const { org, gift, refund } = await oneRefund();
        await refunded(db, org, gift, 3000, REFUNDED, refund);
        await expect(stateOf(db, org)).resolves.toHaveLength(1);
        await releaseRefunds(db, org);
        await refunded(db, org, gift, 3000, REFUNDED, refund);
        await expect(stateOf(db, org)).resolves.toStrictEqual([]);
      }));

    it("never mixes refunds with gifts, and refuses what is not a choice", () =>
      inTx(db, async () => {
        const { org, gift } = await oneRefund();
        const args = releasingRefunds(org, await refundReview(db, org));

        for (const extra of [
          { p_posted_gift_ids: [gift.gift] },
          { p_refunds: [] },
          { p_refunds: [{ refund_id: gift.gift }, { refund_id: gift.gift }] },
          { p_refunds: [{ refund_id: "a refund", treatment: null }] },
          { p_refunds: [{ refund_id: gift.gift, treatment: 7 }] },
          { p_refunds: null },
        ]) {
          await expect(
            release(db, org, { ...args, ...extra }),
          ).resolves.toStrictEqual({ error: "22023" });
        }
      }));

    it("keeps refunds away from who may not release, and from another organization", () =>
      inTx(db, async () => {
        const { org, gift } = await oneRefund();
        const reader = await staff(db, org, "development");
        await expect(askRefunds(db, org, {}, reader)).resolves.toMatchObject({
          data: null,
          error: { code: "42501" },
        });
        const args = releasingRefunds(org, await refundReview(db, org));
        await expect(release(db, org, args, reader)).resolves.toStrictEqual({
          error: "42501",
        });

        const other = await refundBooks(db);
        await expect(
          release(
            db,
            other,
            {
              ...args,
              p_tenant_id: other.tenant,
              p_legal_entity_id: other.entity,
            },
            other.finance,
          ),
        ).resolves.not.toMatchObject(APPLIED);
        await expect(
          askRefunds(db, org, {}, other.finance),
        ).resolves.toMatchObject({ data: null });
        await expect(stateOf(db, other)).resolves.toStrictEqual([]);
        await expect(bookedFor(db, gift.gift)).resolves.toStrictEqual([]);
      }));

    it("asks for a new review when the rules for refunds changed", () =>
      inTx(db, async () => {
        const { org, gift } = await oneRefund(6000);
        const args = releasingRefunds(org, await refundReview(db, org));
        await confirmNativePolicy(db, org, {}, { refunds: SEPARATE });
        await expect(release(db, org, args)).resolves.toMatchObject({
          outcome: "stale",
        });
        await expect(bookedFor(db, gift.gift)).resolves.toStrictEqual([]);
      }));

    it("shows a release of refunds in the list and in full, and gives no digest that names a worker's gift away", () =>
      inTx(db, async () => {
        const { org, gift } = await oneRefund();
        const id = await releaseRefunds(db, org);

        const list = await callReleases(
          db,
          org.finance,
          "read_accounting_releases",
          {
            p_tenant_id: org.tenant,
            p_legal_entity_id: org.entity,
            p_before_sequence: null,
          },
        );

        expect(
          listOf(readRow(list.data).releases).map(
            ({ id: one, holds, refund_totals: totals }) => [
              one === id,
              holds,
              totals,
            ],
          ),
        ).toStrictEqual([
          [true, "refunds", ONE_OUT],
          [false, "gifts", null],
        ]);

        const { data } = await callReleases(
          db,
          org.finance,
          "read_accounting_release",
          {
            p_tenant_id: org.tenant,
            p_legal_entity_id: org.entity,
            p_release_id: id,
          },
        );

        expect(data).toMatchObject({
          holds: "refunds",
          refund_totals: ONE_OUT,
          gifts: [],
          shortfalls: [],
          refunds: [
            {
              event: "refund",
              amount: 3000,
              dates: {
                accounting_date: REFUNDED,
                source_effective_date: REFUNDED,
              },
            },
          ],
        });

        await role(db, null);

        const { rows } = await db.query(
          "SELECT id FROM public.contribution_dating_facts WHERE posted_gift_id = $1",
          [gift.gift],
        );

        const secret = readText(readRow(rows[0]).id);

        const { rows: intents } = await db.query(
          "SELECT intent_content FROM private.accounting_posting_intents WHERE posted_gift_id = $1 AND source_event = 'refund'",
          [gift.gift],
        );

        expect(readText(readRow(intents[0]).intent_content)).toContain(secret);
        expect(JSON.stringify([data, list.data])).not.toContain(secret);
        expect(JSON.stringify(await refundReview(db, org))).not.toContain(
          secret,
        );
      }));
  });

  describe("what stays as it was", () => {
    it("tells what went out apart from what came back, and refuses other totals at commit", () =>
      inTx(db, async () => {
        const { org, gift, refund } = await oneRefund();
        await releaseRefunds(db, org);
        await refundFailed(db, org, gift, 3000, REFUNDED, refund);
        await refunded(db, org, gift, 5000, REFUNDED);
        const graph = await refundGraph(db, org);
        const [planned] = graph["private.accounting_releases"];
        const text = readText(planned?.review_content);
        expect(text).toContain('"refunded": 5000, "returned": 3000');

        const swapped = graphFrom(
          JSON.stringify(graph).replaceAll(
            String.raw`\"refunded\": 5000, \"returned\": 3000`,
            String.raw`\"refunded\": 3000, \"returned\": 5000`,
          ),
        );

        await db.query("SAVEPOINT planted");
        await expect(commitOf(db, withItsDigests(swapped))).resolves.toBe(
          "accounting_release_incomplete",
        );
        await db.query("ROLLBACK TO SAVEPOINT planted");
        const id = await releaseRefunds(db, org);

        const { data } = await callReleases(
          db,
          org.finance,
          "read_accounting_release",
          {
            p_tenant_id: org.tenant,
            p_legal_entity_id: org.entity,
            p_release_id: id,
          },
        );

        expect(data).toMatchObject({
          refund_totals: {
            refunded: { refunds: 1, amount: 5000 },
            returned: { refunds: 1, amount: 3000 },
          },
        });
      }));

    it("refuses a person who may see the refunds but not release them, in the database itself", () =>
      inTx(db, async () => {
        const { org, gift } = await oneRefund();
        const args = releasingRefunds(org, await refundReview(db, org));
        await withoutTheRight(db, "staff_finance", "accounting.release");
        await expect(refundReview(db, org)).resolves.toMatchObject({
          may_release: false,
          review_sha256: args.p_review_sha256,
        });
        await expect(release(db, org, args)).resolves.toStrictEqual({
          error: "42501",
        });
        await expect(bookedFor(db, gift.gift)).resolves.toStrictEqual([]);
      }));

    it("leaves the review of gifts as it was, whatever is refunded", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        const gift = await booked(db, org, GIVEN);
        await giftOn(db, org, dayIn(-1, 5));
        const before = await reviewOf(db, org);
        await refunded(db, org, gift, 3000, REFUNDED);
        await releaseRefunds(db, org);
        const after = await reviewOf(db, org);
        expect(after.review_sha256).toBe(before.review_sha256);
        expect(after.gifts).toStrictEqual(before.gifts);
        await expect(
          release(db, org, releasing(org, before)),
        ).resolves.toMatchObject(APPLIED);
      }));

    it("changes nothing in Giving", () =>
      inTx(db, async () => {
        const { org } = await oneRefund();
        const before = await givingOf(db, org.tenant);
        await refundReview(db, org);
        await releaseRefunds(db, org);
        await expect(givingOf(db, org.tenant)).resolves.toStrictEqual(before);
      }));

    it("asks for the newest gift rules before it books a refund, and gifts go on under the older ones", () =>
      inTx(db, async () => {
        const later = filesFrom(FEES_MIGRATION);
        await role(db, null);
        await db.query(undoing(later).map(sqlOf).join("\n"));
        const org = await underThirdRules(db, () => refundBooks(db));
        await role(db, null);
        await db.query([...later.map(sqlOf), TERMS_OWNER].join("\n"));
        const gift = await booked(db, org, GIVEN);
        await refunded(db, org, gift, 3000, REFUNDED);
        await giftOn(db, org, dayIn(-1, 5));
        await released(db, org, {}, month(-1));
        const review = await refundReview(db, org);
        expect(review).toMatchObject({
          review_sha256: null,
          blocks: [{ cause: "policy", reason: "event_date_not_covered" }],
        });
        expect(statesIn(review)).toStrictEqual([
          ["refund", "held", null, REFUNDED],
        ]);
        await confirmNativePolicy(db, org);
        await releaseRefunds(db, org);
        await expect(bookedFor(db, gift.gift)).resolves.toHaveLength(1);
      }));
  });

  describe("a gift for a missionary", () => {
    it("takes the refund from the Fund and the worker of the gift's own entry, although they have moved (row 14)", () =>
      inTx(db, async () => {
        const { org, program, ada } = await missionBooks(db);
        await confirmCorrections(db, org, FIRST_OPEN);

        const gift = await giftOn(db, org, GIVEN, [
          { amount: 10_000, missionary: ada },
        ]);

        await decided(db, org, program, NO_WORDS_TO_MISSIONARIES);
        await released(db, org, {}, month(-2));
        const other = await addFund(db, org);
        await assigned(db, org, { [ada]: other });
        await refunded(db, org, gift, 10_000, REFUNDED);
        const review = await refundReview(db, org);
        expect(JSON.stringify(review)).not.toContain(ada);
        await releaseRefunds(db, org);
        await expect(entryLinesOf(db, gift.gift)).resolves.toStrictEqual(
          expect.arrayContaining([
            [
              "contribution_income",
              program,
              "debit",
              10_000,
              "without_donor_restrictions",
              ada,
            ],
            [
              "processor_clearing",
              program,
              "credit",
              10_000,
              "not_applicable",
              null,
            ],
          ]),
        );
      }));
  });

  describe("the reports", () => {
    it.each([
      ["less income", {}, 7000, []],
      ["a line of its own", { refunds: SEPARATE }, 10_000, [-3000]],
    ])(
      "show %s in the month of the refund, and the books balance",
      (_, rules, income, reductions) =>
        inTx(db, async () => {
          const org = await refundBooks(db);
          await confirmNativePolicy(db, org, {}, rules);
          const gift = await booked(db, org, GIVEN);
          await refunded(db, org, gift, 3000, REFUNDED);
          await releaseRefunds(db, org);

          const whole = await reportOf(db, org, {
            firstMonth: month(-2),
            lastMonth: month(-1),
          });

          const trial = trialBalance(whole);
          expect(trial.debitCents).toBe(trial.creditCents);
          const all = activities(whole);
          expect(
            all.income.map(({ columns }) => columns.total.cents),
          ).toStrictEqual([income]);
          expect(
            all.reductions.map(({ columns }) => columns.total.cents),
          ).toStrictEqual(reductions);
          expect(all.incomeTotal.total.cents).toBe(7000);
          expect(financialPosition(whole).assets.cents).toBe(7000);

          const before = activities(
            await reportOf(db, org, {
              firstMonth: month(-2),
              lastMonth: month(-2),
            }),
          );

          expect(before.incomeTotal.total.cents).toBe(10_000);
        }),
    );

    it("no longer call a gift changed when its refund is booked", () =>
      inTx(db, async () => {
        const { org } = await oneRefund();

        const changed = async () => {
          const answer = await reportsServiceFor(db, org.finance).getReportGaps(
            { lastMonth: month(-1) },
          );

          return answer.outcome === "found" ? answer.gaps.giftsChanged : null;
        };

        await expect(changed()).resolves.toBe(1);
        await releaseRefunds(db, org);
        await expect(changed()).resolves.toBe(0);
      }));
  });

  describe("what the database proves at commit", () => {
    async function graphOf() {
      const { org, gift, refund } = await oneRefund();

      return { org, gift, refund, graph: await refundGraph(db, org) };
    }

    it("takes the same rows again when nothing about them changed", () =>
      inTx(db, async () => {
        const { graph } = await graphOf();
        await expect(commitOf(db, withItsDigests(graph))).resolves.toBe(
          "committed",
        );
      }));

    it("refuses a released refund without its entry, and an entry without its refund", () =>
      inTx(db, async () => {
        const { graph } = await graphOf();
        await db.query("SAVEPOINT planted");
        await expect(
          commitOf(db, { ...graph, [ENTRIES]: [], [ENTRY_LINES]: [] }),
        ).resolves.toBe("accounting_release_not_posted");
        await db.query("ROLLBACK TO SAVEPOINT planted");
        await expect(
          commitOf(db, {
            ...graph,
            "private.accounting_releases": [],
            "private.accounting_release_gifts": [],
            "private.accounting_evidence_artifacts": [],
          }),
        ).resolves.toMatch(/without_release|not_released/u);
      }));

    it.each<[string, (org: Books) => Promise<[string, string]>]>([
      [
        "another accounting date than the rules gave, before the refund",
        async () => [REFUNDED, dayIn(-1, 19)],
      ],
      [
        "another cause",
        async () => ["subsequent_economic_event", "provider_record_drift"],
      ],
    ])("refuses %s", (_, words) =>
      inTx(db, async () => {
        const { org, graph } = await graphOf();
        await expect(
          commitOf(db, reworded(graph, await words(org))),
        ).resolves.toBe("accounting_effect_incomplete");
      }),
    );

    async function takeFromTheGift(org: Books, gift: string) {
      await expect(standingOf(db, org, gift)).resolves.toStrictEqual([
        ["revenue", 10_000],
      ]);
      await plantLaterEntry(db, gift, [
        { accountRole: "contribution_income", side: "debit", cents: 100 },
        { accountRole: "processor_clearing", side: "credit", cents: 100 },
      ]);
    }

    it("refuses a refund that takes more than the gift has left", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        const gift = await booked(db, org, GIVEN);
        await refunded(db, org, gift, 10_000, REFUNDED);
        const graph = await refundGraph(db, org);
        await takeFromTheGift(org, gift.gift);
        await expect(commitOf(db, graph)).resolves.toBe(
          "accounting_effect_incomplete",
        );
      }));

    it("refuses a refund that splits the right total otherwise than Giving did", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);

        const gift = await booked(db, org, GIVEN, [
          { amount: 6000 },
          { amount: 4000 },
        ]);

        await refunded(db, org, gift, 5000, REFUNDED);
        const graph = await refundGraph(db, org);
        const taken = graph[UNITS].map(({ amount }) => amount);
        expect(new Set(taken).size).toBe(2);

        const [one, other] = graph[UNITS].map((unit) =>
          readText(unit.posted_gift_line_id),
        );

        const swapped = graphFrom(
          JSON.stringify(graph)
            .replaceAll(readText(one), "swapped")
            .replaceAll(readText(other), readText(one))
            .replaceAll("swapped", readText(other)),
        );

        await expect(commitOf(db, withItsDigests(swapped))).resolves.toBe(
          "accounting_effect_incomplete",
        );
      }));

    it("refuses a refund of a gift from before the opening that Giving posted after the approval", () =>
      inTx(db, async () => {
        const { org, gift } = await booksWithAnOpening(db);
        await refunded(db, org, gift, 5000, REFUNDED);
        const graph = await refundGraph(db, org);
        await db.query("SAVEPOINT planted");
        await expect(commitOf(db, graph)).resolves.toBe("committed");
        await db.query("ROLLBACK TO SAVEPOINT planted");
        await postedAfterTheApproval(db, org, gift.gift);
        await expect(commitOf(db, graph)).resolves.toBe(
          "accounting_effect_incomplete",
        );
      }));

    it("refuses a refund of a gift that isn't released and that no opening could hold by its date", () =>
      inTx(db, async () => {
        const { org, gift } = await booksWithAnOpening(db);
        await refunded(db, org, gift, 5000, REFUNDED);
        const graph = await refundGraph(db, org);
        await role(db, null);
        await db.query(
          "ALTER TABLE public.posted_gifts DISABLE TRIGGER posted_gifts_no_mutate",
        );
        await db.query(
          "UPDATE public.posted_gifts SET gift_date = $2 WHERE id = $1",
          [gift.gift, month(-3)],
        );
        await expect(commitOf(db, graph)).resolves.toBe(
          "accounting_effect_incomplete",
        );
      }));

    it("refuses a refund of a gift that was recorded outside Asym", () =>
      inTx(db, async () => {
        const { org, gift } = await booksWithAnOpening(db);
        await refunded(db, org, gift, 5000, REFUNDED);
        const graph = await refundGraph(db, org);
        await role(db, null);
        await db.query(
          "ALTER TABLE public.posted_gifts DISABLE TRIGGER posted_gifts_no_mutate",
        );
        await db.query(
          `UPDATE public.posted_gifts
              SET posting_kind = 'import', recorded_outside_asym = true,
                  import_batch_id = id, receipt_eligibility = 'recorded_outside_asym',
                  receipt_ineligibility_reason = 'recorded_outside_asym'
            WHERE id = $1`,
          [gift.gift],
        );
        await expect(commitOf(db, graph)).resolves.toBe(
          "accounting_effect_incomplete",
        );
      }));

    it("refuses a refund that is in the opening", () =>
      inTx(db, async () => {
        const { org, gift } = await booksWithAnOpening(db);
        await refunded(db, org, gift, 5000, dayIn(-4, 20));
        const at = `'${await approvedAt(db, org.tenant)}'::timestamptz`;
        const kind = "refund_reversal";
        await recordedAt(db, gift.gift, kind, at);
        const [asked] = listOf((await refundReview(db, org)).refunds);

        const graph = await refundGraph(db, org, {
          p_refunds: [
            {
              refund_id: readText(asked?.refund_id),
              treatment: "first_open_month",
            },
          ],
        });

        await db.query("SAVEPOINT planted");
        await expect(commitOf(db, graph)).resolves.toBe("committed");
        await db.query("ROLLBACK TO SAVEPOINT planted");
        await recordedAt(
          db,
          gift.gift,
          kind,
          `${at} - interval '1 millisecond'`,
        );
        await expect(commitOf(db, graph)).resolves.toBe(
          "accounting_effect_incomplete",
        );
      }));

    async function manyRefundsOfAnother(org: Books) {
      const other = await giftOn(db, org, GIVEN);

      for (let made = 0; made < 40; made += 1) {
        await changeOfGift(
          db,
          other.gift,
          "refund_reversal",
          -10,
          `${REFUNDED}T12:00:00Z`,
        );
      }
    }

    it("reads only the changes of its own gift, however many refunds there are", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        const gift = await booked(db, org, GIVEN);
        await refunded(db, org, gift, 3000, REFUNDED);
        await manyRefundsOfAnother(org);
        const graph = await refundGraph(db, org);
        await db.query("ANALYZE public.posted_gift_entries");
        await db.query("SET LOCAL enable_seqscan = off");
        const before = await entriesOfGifts(db);
        await expect(commitOf(db, graph)).resolves.toBe("committed");
        expect((await entriesOfGifts(db)) - before).toBeLessThan(20);
      }));

    it("reads only the refunds of its own gift for a failed refund that waits", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        const gift = await booked(db, org, GIVEN);
        const refund = await refunded(db, org, gift, 3000, REFUNDED);
        await manyRefundsOfAnother(org);

        const readFor = async () => {
          await role(db, null);
          await db.query("ANALYZE public.posted_gift_entries");
          await db.query("SET LOCAL enable_seqscan = off");
          const before = await entriesOfGifts(db);
          await refundReview(db, org);

          return (await entriesOfGifts(db)) - before;
        };

        const alone = await readFor();
        await refundFailed(db, org, gift, 3000, REFUNDED, refund);
        await expect(stateOf(db, org)).resolves.toContainEqual([
          "refund_returned",
          "waits",
          "refund_not_released",
          null,
        ]);
        expect((await readFor()) - alone).toBeLessThan(40);
      }));

    it("refuses a return that gives back other lines than its refund took", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        const other = await addFund(db, org);

        const gift = await booked(db, org, GIVEN, [
          { amount: 6000 },
          { amount: 4000, fund: other },
        ]);

        const refund = await refunded(db, org, gift, 10_000, dayIn(-1, 12));
        await releaseRefunds(db, org);
        await refundFailed(db, org, gift, 10_000, REFUNDED, refund);
        const graph = await refundGraph(db, org);
        const swap = readText(org.fund);

        const moved = graphFrom(
          JSON.stringify(graph)
            .replaceAll(swap, "swapped")
            .replaceAll(other, swap)
            .replaceAll("swapped", other),
        );

        await expect(commitOf(db, withItsDigests(moved))).resolves.toBe(
          "accounting_effect_incomplete",
        );
      }));

    it("refuses effect lines that differ from their text", () =>
      inTx(db, async () => {
        const { graph } = await graphOf();

        const lines: JsonObject[] = graph[LINES].map((line) => ({
          ...line,
          purpose: line.purpose === "gift" ? "fee_cover" : line.purpose,
        }));

        await expect(
          commitOf(db, { ...graph, [LINES]: lines }),
        ).resolves.not.toBe("committed");
      }));

    it("keeps one intent per refund and one return per refund", () =>
      inTx(db, async () => {
        const { org, gift, refund } = await oneRefund();
        await releaseRefunds(db, org);
        await refundFailed(db, org, gift, 3000, REFUNDED, refund);
        await releaseRefunds(db, org);

        const again = async (event: string, other: JsonObject) => {
          await role(db, null);

          return await attempt(
            db,
            `INSERT INTO private.accounting_posting_intents
             SELECT (jsonb_populate_record(i, $3::jsonb || jsonb_build_object(
                      'id', gen_random_uuid(), 'command_id', gen_random_uuid()))).*
               FROM private.accounting_posting_intents AS i
              WHERE i.posted_gift_id = $1 AND i.source_event = $2`,
            [gift.gift, event, JSON.stringify(other)],
          );
        };

        await expect(again("refund", {})).resolves.toMatchObject({
          code: "23505",
          constraint: "accounting_posting_intents_source_key",
        });
        await expect(
          again("refund_returned", { source_fact_id: randomUUID() }),
        ).resolves.toMatchObject({
          code: "23505",
          constraint: "accounting_posting_intents_returns_key",
        });
      }));
  });

  describe("two at the same moment", () => {
    async function withSessions(
      run: (sessions: {
        org: Books;
        gift: string;
        s1: Client;
        s2: Client;
        pid2: number;
      }) => Promise<void>,
      gifted: "released" | "waiting" = "released",
    ) {
      const s1 = new Client({ connectionString: copy.url });
      const s2 = new Client({ connectionString: copy.url });
      await Promise.all([s1.connect(), s2.connect()]);

      try {
        await db.query("BEGIN");
        const org = await refundBooks(db);

        const gift =
          gifted === "released"
            ? await booked(db, org, GIVEN)
            : await giftOn(db, org, GIVEN);

        await refunded(db, org, gift, 3000, REFUNDED);
        await role(db, null);
        await db.query("COMMIT");
        await s1.query("BEGIN");
        await s2.query("BEGIN");
        await run({ org, gift: gift.gift, s1, s2, pid2: await pidOf(s2) });
      } finally {
        await Promise.all([s1.end(), s2.end()]);
      }
    }

    const commit = async (session: Client) => {
      await role(session, null);
      await session.query("COMMIT");
    };

    it("books a refund once when two people release it at once", () =>
      withSessions(async ({ org, gift, s1, s2, pid2 }) => {
        const review = await refundReview(s1, org);
        await commit(s1);
        await s1.query("BEGIN");
        await expect(
          release(s1, org, releasingRefunds(org, review)),
        ).resolves.toMatchObject(APPLIED);
        const second = release(s2, org, releasingRefunds(org, review));
        await expect(blockedBy(db, pid2)).resolves.toBe(true);
        await commit(s1);
        await expect(second).resolves.not.toMatchObject(APPLIED);
        await commit(s2);
        await expect(bookedFor(db, gift)).resolves.toHaveLength(1);
      }));

    it("lets a refund wait for the release of its gift that runs at the same time", () =>
      withSessions(async ({ org, gift, s1, s2, pid2 }) => {
        const gifts = await reviewOf(s1, org);
        await commit(s1);
        await s1.query("BEGIN");
        await expect(
          release(s1, org, releasing(org, gifts)),
        ).resolves.toMatchObject(APPLIED);
        const fact = await factOfTheRefund(db, gift);

        const early = release(
          s2,
          org,
          releasingRefunds(
            org,
            { refunds: [], review_sha256: "0".repeat(64) },
            { p_refunds: [{ refund_id: fact, treatment: null }] },
          ),
        );

        await expect(blockedBy(db, pid2)).resolves.toBe(true);
        await commit(s1);
        await expect(early).resolves.toMatchObject({ outcome: "stale" });
        await commit(s2);
        await s2.query("BEGIN");
        const review = await refundReview(s2, org);
        expect(statesIn(review)).toStrictEqual([
          ["refund", "in", null, REFUNDED],
        ]);
        await commit(s2);
      }, "waiting"));
  });

  it("changes the same totals as the same facts do in any other books", () =>
    inTx(db, async () => {
      const { org } = await oneRefund();
      await releaseRefunds(db, org);
      await role(db, null);

      const { rows } = await db.query(
        `SELECT l.account_role AS account,
                sum(COALESCE(l.debit_amount, 0) - COALESCE(l.credit_amount, 0))::int AS cents
           FROM ${ENTRY_LINES} AS l WHERE l.tenant_id = $1 GROUP BY 1 ORDER BY 1`,
        [org.tenant],
      );

      expect(rows).toStrictEqual([
        { account: "contribution_income", cents: -7000 },
        { account: "processor_clearing", cents: 7000 },
      ]);
    }));
});
