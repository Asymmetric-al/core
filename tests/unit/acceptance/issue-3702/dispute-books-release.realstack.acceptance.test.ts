import { randomUUID } from "node:crypto";

import { toJsonObject } from "@asym/database/types";
import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  INTENTS,
  LINES,
  TERMS_OWNER,
  UNITS,
  copyWithTermsOwner,
} from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import { GIFTS, versionsOf } from "../issue-1041/accounting-policy-harness";
import {
  RELEASES,
  RELEASE_GIFTS,
  callReleases,
  listOf,
  release,
} from "../issue-1041/accounting-release-harness";
import {
  booked,
  bookedFor,
  dayIn,
  giftOn,
  noonOf,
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
  waitsFor,
  withItsDigests,
} from "../issue-1091/refunds-harness";
import { FEES_MIGRATION, feeBooks } from "../issue-1099/fees-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  blockedBy,
  inTx,
  pidOf,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { ENTRIES, LINES as ENTRY_LINES } from "./accounting-entries-harness";
import { hardClose, month, softClose } from "./accounting-periods-harness";
import { reportsServiceFor } from "./accounting-reports-harness";
import { filesFrom, undoing } from "./books-files";
import { addFund } from "./chart-of-accounts-harness";
import {
  DISPUTES_MIGRATION,
  RECEIVABLE,
  balancesOf,
  disputeNamed,
  disputeTold,
  owedByTheProvider,
  stepsBooked,
} from "./dispute-books-harness";
import type { DisputeStatus } from "./dispute-books-harness";
import { commitOf, givingOf, graphFrom } from "./missionary-gifts-harness";
import type { Graph } from "./missionary-gifts-harness";
import { confirmNativePolicy } from "./native-books-harness";
import { givingKit } from "./openings-harness";
import { sqlOf } from "./posted-gifts-harness";
import { faultsIn } from "./restore-check-harness";

const GIVEN = dayIn(-3, 10);

const OPENED = dayIn(-2, 12);

const ENDED = dayIn(-2, 20);

const LATER = dayIn(-1, 5);

const APPLIED = { outcome: "applied" };

const INCOMPLETE = "accounting_effect_incomplete";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: a release of the steps of disputes",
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

    async function openDispute(cents = 10_000) {
      const org = await refundBooks(db);
      const gift = await booked(db, org, GIVEN);

      const id = await disputeTold(db, org, gift, {
        status: "needs_response",
        cents,
        on: OPENED,
      });

      return { org, gift, id };
    }

    async function lostDispute(cents = 10_000) {
      const { org, gift, id } = await openDispute(cents);
      await disputeTold(db, org, gift, {
        status: "lost",
        cents,
        on: ENDED,
        id,
      });

      return { org, gift, id };
    }

    describe("the order", () => {
      it("takes a loss together with the step before it, or after it, never alone", () =>
        inTx(db, async () => {
          const { org, gift, id } = await openDispute();
          const early = releasingRefunds(org, await refundReview(db, org));
          await disputeTold(db, org, gift, {
            status: "lost",
            cents: 10_000,
            on: ENDED,
            id,
          });
          const review = await refundReview(db, org);
          expect(statesIn(review)).toStrictEqual([
            ["dispute_opened", "in", null, OPENED],
            ["dispute_lost", "in", null, ENDED],
          ]);

          const alone = releasingRefunds(org, {
            ...review,
            refunds: listOf(review.refunds).slice(1),
          });

          await expect(release(db, org, alone)).resolves.toMatchObject({
            outcome: "stale",
          });
          await expect(release(db, org, early)).resolves.toMatchObject(APPLIED);
          await expect(stepsBooked(db, gift.gift)).resolves.toHaveLength(1);
          await releaseRefunds(db, org);
          await expect(stepsBooked(db, gift.gift)).resolves.toHaveLength(2);
          await expect(stateOf(db, org)).resolves.toStrictEqual([]);
        }));

      it("waits until the gift is released", () =>
        inTx(db, async () => {
          const org = await refundBooks(db);
          const gift = await giftOn(db, org, GIVEN);
          await disputeTold(db, org, gift, {
            status: "needs_response",
            cents: 10_000,
            on: OPENED,
          });
          await expect(stateOf(db, org)).resolves.toStrictEqual(
            waitsFor("gift_not_released", "dispute_opened"),
          );
        }));

      it("puts refunds and steps of one month in one release, each in its turn", () =>
        inTx(db, async () => {
          const org = await refundBooks(db);
          const gift = await booked(db, org, GIVEN);
          await refunded(db, org, gift, 3000, dayIn(-2, 5));

          const id = await disputeTold(db, org, gift, {
            status: "needs_response",
            cents: 5000,
            on: OPENED,
          });

          await refunded(db, org, gift, 1000, dayIn(-2, 15));
          await disputeTold(db, org, gift, {
            status: "lost",
            cents: 5000,
            on: ENDED,
            id,
          });
          await expect(stateOf(db, org)).resolves.toStrictEqual([
            ["refund", "in", null, dayIn(-2, 5)],
            ["dispute_opened", "in", null, OPENED],
            ["refund", "in", null, dayIn(-2, 15)],
            ["dispute_lost", "in", null, ENDED],
          ]);
          const release_ = await releaseRefunds(db, org);
          await expect(standingOf(db, org, gift.gift)).resolves.toStrictEqual([
            ["revenue", 1000],
          ]);
          await expect(faultsIn(db, org)).resolves.toStrictEqual([]);

          const { data } = await callReleases(
            db,
            org.finance,
            "read_accounting_release",
            {
              p_tenant_id: org.tenant,
              p_legal_entity_id: org.entity,
              p_release_id: release_,
            },
          );

          expect(data).toMatchObject({
            holds: "refunds",
            refund_totals: {
              refunded: { refunds: 2, amount: 4000 },
              returned: { refunds: 0, amount: 0 },
              disputes: [
                { event: "dispute_opened", steps: 1, amount: 5000 },
                { event: "dispute_lost", steps: 1, amount: 5000 },
              ],
            },
            refunds: [
              { event: "refund", amount: 3000 },
              {
                event: "dispute_opened",
                amount: 5000,
                dispute: { step: 1, disputed: 5000, above_the_gift: 0 },
              },
              { event: "refund", amount: 1000 },
              {
                event: "dispute_lost",
                amount: 5000,
                dispute: { step: 2, disputed: 5000, above_the_gift: 0 },
              },
            ],
          });
        }));

      it("lets a refund go on while a dispute is open, and a loss waits for the refunds before it", () =>
        inTx(db, async () => {
          const { org, gift, id } = await openDispute(5000);
          await refunded(db, org, gift, 1000, dayIn(-1, 3));
          await disputeTold(db, org, gift, {
            status: "lost",
            cents: 5000,
            on: ENDED,
            id,
          });
          await expect(stateOf(db, org)).resolves.toStrictEqual([
            ["dispute_opened", "in", null, OPENED],
            ["refund", "waits", "refund_in_another_month", dayIn(-1, 3)],
            ...waitsFor("another_refund_first", "dispute_lost"),
          ]);
        }));
    });

    describe("the command", () => {
      it("books a step once, however often it is told or asked", () =>
        inTx(db, async () => {
          const { org, gift, id } = await openDispute();
          const told = { cents: 10_000, on: OPENED, id };
          await disputeTold(db, org, gift, {
            ...told,
            status: "needs_response",
          });
          await expect(stateOf(db, org)).resolves.toHaveLength(1);
          const args = releasingRefunds(org, await refundReview(db, org));
          await expect(release(db, org, args)).resolves.toMatchObject(APPLIED);
          await expect(release(db, org, args)).resolves.toMatchObject({
            outcome: "exact_replay",
          });
          await expect(
            release(db, org, { ...args, p_command_id: randomUUID() }),
          ).resolves.not.toMatchObject(APPLIED);
          await disputeTold(db, org, gift, { ...told, status: "under_review" });
          await expect(stateOf(db, org)).resolves.toStrictEqual([]);
          await expect(stepsBooked(db, gift.gift)).resolves.toHaveLength(1);
        }));

      it("keeps the steps of another organization's disputes away", () =>
        inTx(db, async () => {
          const { org, gift } = await openDispute();
          const args = releasingRefunds(org, await refundReview(db, org));
          const other = await refundBooks(db);
          await expect(stateOf(db, other)).resolves.toStrictEqual([]);
          const [asked] = listOf(args.p_refunds);

          const theirs = {
            p_refunds: [
              { refund_id: readText(asked?.refund_id), treatment: null },
            ],
          };

          await expect(refundReview(db, other, theirs)).resolves.toMatchObject({
            review_sha256: null,
          });
          await expect(
            release(db, other, {
              ...args,
              p_tenant_id: other.tenant,
              p_legal_entity_id: other.entity,
            }),
          ).resolves.not.toMatchObject(APPLIED);
          await expect(stepsBooked(db, gift.gift)).resolves.toStrictEqual([]);
        }));

      it.each([3, 4, 5] as const)(
        "asks for the newest gift rules before it books a dispute under version %s",
        (version) =>
          inTx(db, async () => {
            const later = filesFrom(
              version === 5 ? DISPUTES_MIGRATION : FEES_MIGRATION,
            );

            await db.query(undoing(later).map(sqlOf).join("\n"));

            const booksUnder = {
              3: () => underThirdRules(db, () => refundBooks(db)),
              4: () => refundBooks(db),
              5: () => feeBooks(db),
            };

            const org = await booksUnder[version]();

            const policies = await versionsOf(db, org.tenant);

            const gifts = policies.filter(
              (policy) =>
                policy.legal_entity_id === org.entity &&
                policy.source_family === GIFTS,
            );

            expect(gifts.at(-1)).toMatchObject({ rules_version: version });
            await db.query([...later.map(sqlOf), TERMS_OWNER].join("\n"));

            const gift = await booked(db, org, GIVEN);
            await disputeTold(db, org, gift, {
              status: "needs_response",
              cents: 10_000,
              on: OPENED,
            });
            await expect(stateOf(db, org)).resolves.toStrictEqual(
              waitsFor("dispute_rules_not_confirmed", "dispute_opened"),
            );
            await expect(stepsBooked(db, gift.gift)).resolves.toStrictEqual([]);
            await confirmNativePolicy(db, org);
            await releaseRefunds(db, org);
            await expect(stepsBooked(db, gift.gift)).resolves.toHaveLength(1);
          }),
      );

      it("changes nothing in Giving", () =>
        inTx(db, async () => {
          const { org } = await lostDispute();
          const before = await givingOf(db, org.tenant);
          await releaseRefunds(db, org);
          await expect(givingOf(db, org.tenant)).resolves.toStrictEqual(before);
        }));

      const changed = async (org: Books) => {
        const answer = await reportsServiceFor(db, org.finance).getReportGaps({
          lastMonth: month(-2),
        });

        return answer.outcome === "found" ? answer.gaps.giftsChanged : null;
      };

      it.each<[string, DisputeStatus[]]>([
        ["opened", ["needs_response"]],
        ["won", ["needs_response", "won"]],
        ["called off", ["needs_response", "prevented"]],
        ["lost", ["needs_response", "lost"]],
        ["won after a loss", ["needs_response", "lost", "won"]],
      ])(
        "tells a report's reader about a gift whose dispute was %s until that is booked",
        (_, statuses) =>
          inTx(db, async () => {
            const org = await refundBooks(db);
            const gift = await booked(db, org, GIVEN);
            let id: string | undefined;

            for (const status of statuses) {
              await expect(changed(org)).resolves.toBe(0);
              id = await disputeTold(db, org, gift, {
                status,
                cents: 10_000,
                on: OPENED,
                id,
              });
              await expect(changed(org)).resolves.toBe(1);
              await releaseRefunds(db, org);
            }

            await expect(changed(org)).resolves.toBe(0);
          }),
      );

      it("tells a report's reader of no gift whose dispute has nothing to book", () =>
        inTx(db, async () => {
          const org = await refundBooks(db);
          const gift = await booked(db, org, GIVEN);
          await refunded(db, org, gift, 10_000, dayIn(-3, 20));
          await releaseRefunds(db, org);
          const told = { cents: 10_000, on: OPENED };

          const id = await disputeTold(db, org, gift, {
            ...told,
            status: "needs_response",
          });

          await disputeTold(db, org, gift, { ...told, status: "lost", id });
          await expect(changed(org)).resolves.toBe(0);
        }));

      it("books the corrected date of a win and preserves the original step", () =>
        inTx(db, async () => {
          const { org, gift, id } = await openDispute();
          const giving = givingKit(db);

          const end = {
            id,
            status: "won",
            cents: 10_000,
            created: noonOf(OPENED),
          };

          await giving.dispute(org, gift.stage, { ...end, at: noonOf(ENDED) });
          const corrected = dayIn(-2, 16);
          await giving.dispute(org, gift.stage, {
            ...end,
            at: noonOf(corrected),
          });
          await releaseRefunds(db, org);
          await expect(stepsBooked(db, gift.gift)).resolves.toMatchObject([
            { event: "dispute_opened", date: OPENED },
            { event: "dispute_won", date: corrected },
          ]);
          await role(db, null);

          const { rows } = await db.query(
            `SELECT s.step, s.happened_at = $2::timestamptz AS original
               FROM private.gift_dispute_steps AS s
              WHERE s.gift_dispute_id = $1 AND s.kind = 'won'`,
            [await disputeNamed(db, id), noonOf(ENDED)],
          );

          expect(rows).toEqual([{ step: 2, original: true }]);
        }));
    });

    describe("what the database says about one dispute", () => {
      async function readsOf(org: Books, dispute: string, step: number) {
        await role(db, null);

        const { rows } = await db.query(
          `SELECT (SELECT COALESCE(sum(amount), 0)::int
                   FROM private.accounting_dispute_standing($1, $2)) AS owed,
                (SELECT COALESCE(sum(amount), 0)::int
                   FROM private.accounting_dispute_clearing($1, $2, $3)) AS clearing`,
          [org.tenant, dispute, step],
        );

        return readRow(rows[0]);
      }

      it("names what the provider owes, and what each step moved at the provider", () =>
        inTx(db, async () => {
          const { org, gift, id } = await openDispute();
          await releaseRefunds(db, org);
          const dispute = await disputeNamed(db, id);
          await expect(readsOf(org, dispute, 1)).resolves.toStrictEqual({
            owed: 10_000,
            clearing: -10_000,
          });
          await disputeTold(db, org, gift, {
            status: "won",
            cents: 10_000,
            on: ENDED,
            id,
          });
          await releaseRefunds(db, org);
          await expect(readsOf(org, dispute, 2)).resolves.toStrictEqual({
            owed: 0,
            clearing: 10_000,
          });
          const other = await refundBooks(db);
          await expect(readsOf(other, dispute, 1)).resolves.toStrictEqual({
            owed: 0,
            clearing: 0,
          });
        }));
    });

    describe("what the database proves at commit", () => {
      const changed = (
        graph: Awaited<ReturnType<typeof refundGraph>>,
        ...swaps: [from: string, to: string][]
      ) => {
        let text = JSON.stringify(graph);

        for (const [from, to] of swaps) {
          expect(text).toContain(from);
          text = text.replaceAll(from, to);
        }

        return withItsDigests(graphFrom(text));
      };

      it("takes the same rows again when nothing about them changed", () =>
        inTx(db, async () => {
          const { org } = await lostDispute();
          const graph = await refundGraph(db, org);
          await expect(commitOf(db, withItsDigests(graph))).resolves.toBe(
            "committed",
          );
        }));

      it.each<[string, string, string]>([
        ["a day before the step", OPENED, dayIn(-2, 11)],
        ["another cause", "subsequent_economic_event", "provider_record_drift"],
        [
          "another amount above the gift",
          String.raw`\"above_the_gift\": 0`,
          String.raw`\"above_the_gift\": 7`,
        ],
      ])("refuses %s", (_, from, to) =>
        inTx(db, async () => {
          const { org } = await openDispute();
          const graph = await refundGraph(db, org);
          await expect(commitOf(db, changed(graph, [from, to]))).resolves.toBe(
            INCOMPLETE,
          );
        }),
      );

      it("refuses other totals of the disputes in the review", () =>
        inTx(db, async () => {
          const { org } = await openDispute();
          const graph = await refundGraph(db, org);
          const [planned] = graph[RELEASES];
          const totals = String.raw`\"disputes\": {\"dispute_opened\": 10000}`;
          expect(JSON.stringify(readText(planned?.review_content))).toContain(
            totals,
          );
          await expect(
            commitOf(
              db,
              changed(graph, [
                totals,
                String.raw`\"disputes\": {\"dispute_opened\": 9000}`,
              ]),
            ),
          ).resolves.toBe("accounting_release_incomplete");
        }));

      it("refuses a loss that leaves a cent with the provider", () =>
        inTx(db, async () => {
          const org = await refundBooks(db);
          const second = await addFund(db, org);

          const gift = await booked(db, org, GIVEN, [
            { amount: 6000 },
            { amount: 4000, fund: second },
          ]);

          const id = await disputeTold(db, org, gift, {
            status: "needs_response",
            cents: 10_000,
            on: OPENED,
          });

          await releaseRefunds(db, org);
          await disputeTold(db, org, gift, {
            status: "lost",
            cents: 10_000,
            on: ENDED,
            id,
          });
          const graph = await refundGraph(db, org);

          const moved = changed(graph, [
            "processor_dispute_receivable",
            "processor_clearing",
          ]);

          await expect(commitOf(db, moved)).resolves.not.toBe("committed");
        }));

      it("refuses a win that puts back other Funds than the step before took", () =>
        inTx(db, async () => {
          const org = await refundBooks(db);
          const second = await addFund(db, org);

          const gift = await booked(db, org, GIVEN, [
            { amount: 5000 },
            { amount: 5000, fund: second },
          ]);

          const id = await disputeTold(db, org, gift, {
            status: "needs_response",
            cents: 10_000,
            on: OPENED,
          });

          await releaseRefunds(db, org);
          await disputeTold(db, org, gift, {
            status: "won",
            cents: 10_000,
            on: ENDED,
            id,
          });
          const graph = await refundGraph(db, org);

          await expect(
            commitOf(
              db,
              changed(
                graph,
                [org.fund, "swapped"],
                [second, org.fund],
                ["swapped", second],
              ),
            ),
          ).resolves.toBe(INCOMPLETE);
        }));

      it("refuses a step that splits the right total otherwise than Giving did", () =>
        inTx(db, async () => {
          const org = await refundBooks(db);

          const gift = await booked(db, org, GIVEN, [
            { amount: 6000 },
            { amount: 4000 },
          ]);

          await disputeTold(db, org, gift, {
            status: "needs_response",
            cents: 10_000,
            on: OPENED,
          });
          const graph = await refundGraph(db, org);

          const [one, other] = graph[UNITS].map((unit) =>
            readText(unit.posted_gift_line_id),
          );

          await expect(
            commitOf(
              db,
              changed(
                graph,
                [readText(one), "swapped"],
                [readText(other), readText(one)],
                ["swapped", readText(other)],
              ),
            ),
          ).resolves.toBe(INCOMPLETE);
        }));

      const intentOf = (graph: Graph, event: string) => {
        const found = graph[INTENTS].find(
          ({ source_event: told }) => told === event,
        );

        if (!found) {
          throw new Error(`Expected an intent for ${event}`);
        }

        return found;
      };

      const without = (graph: Graph, { id }: JsonObject): Graph => {
        const entry = graph[ENTRIES].find(
          ({ posting_intent_id: intent }) => intent === id,
        );

        const others = (table: keyof Graph, name: string, of = id) =>
          graph[table].filter((row) => row[name] !== of);

        return {
          ...graph,
          [INTENTS]: others(INTENTS, "id"),
          [LINES]: others(LINES, "posting_intent_id"),
          [UNITS]: others(UNITS, "posting_intent_id"),
          [RELEASE_GIFTS]: others(RELEASE_GIFTS, "posting_intent_id"),
          [ENTRIES]: others(ENTRIES, "posting_intent_id"),
          [ENTRY_LINES]: others(ENTRY_LINES, "entry_id", entry?.id),
        };
      };

      it("refuses a loss whose earlier step isn't in the books, also when the loss says so itself", () =>
        inTx(db, async () => {
          const { org } = await lostDispute();
          const graph = await refundGraph(db, org);
          const opened = intentOf(graph, "dispute_opened");

          const alone = changed(
            without(graph, opened),
            [
              String.raw`\"step_before_sha256\": \"${readText(opened.intent_sha256)}\"`,
              String.raw`\"step_before_sha256\": null`,
            ],
            [RECEIVABLE, "processor_clearing"],
          );

          await expect(commitOf(db, alone)).resolves.toBe(INCOMPLETE);
        }));

      it("refuses a loss on a day before the entry of the step that opened it", () =>
        inTx(db, async () => {
          const { org } = await lostDispute();
          await softClose(db, org, month(-3), month(-2));
          await hardClose(db, org, month(-3), month(-2));
          const graph = await refundGraph(db, org);
          const lost = intentOf(graph, "dispute_lost");

          const early = (row: JsonObject) =>
            row === lost || row.posting_intent_id === lost.id
              ? toJsonObject(
                  readRow(
                    JSON.parse(
                      JSON.stringify(row).replaceAll(month(-1), ENDED),
                    ),
                  ),
                )
              : row;

          await expect(
            commitOf(
              db,
              withItsDigests({
                ...graph,
                [INTENTS]: graph[INTENTS].map(early),
                [ENTRIES]: graph[ENTRIES].map(early),
              }),
            ),
          ).resolves.toBe(INCOMPLETE);
        }));

      it("keeps one intent per step, and only for a step that Giving kept", () =>
        inTx(db, async () => {
          const { org, gift } = await openDispute();
          await releaseRefunds(db, org);
          await role(db, null);

          const again = (other: JsonObject) =>
            attempt(
              db,
              `INSERT INTO private.accounting_posting_intents
             SELECT (jsonb_populate_record(i, $2::jsonb || jsonb_build_object(
                      'id', gen_random_uuid(), 'command_id', gen_random_uuid(),
                      'source_fact_id', gen_random_uuid()))).*
               FROM private.accounting_posting_intents AS i
              WHERE i.posted_gift_id = $1 AND i.gift_dispute_id IS NOT NULL`,
              [gift.gift, JSON.stringify(other)],
            );

          await expect(again({})).resolves.toMatchObject({
            code: "23505",
            constraint: "accounting_posting_intents_dispute_key",
          });
          await expect(again({ source_revision: 9 })).resolves.toMatchObject({
            code: "23503",
            constraint: "accounting_posting_intents_dispute_fk",
          });
          await expect(
            again({ gift_dispute_id: null, source_revision: 9 }),
          ).resolves.toMatchObject({
            code: "23514",
            constraint: "accounting_posting_intents_fact_check",
          });
        }));
    });

    describe("two at the same moment", () => {
      const commit = async (session: Client) => {
        await role(session, null);
        await session.query("COMMIT");
      };

      async function withSessions(
        run: (sessions: {
          org: Books;
          gift: Awaited<ReturnType<typeof booked>>;
          id: string;
          s1: Client;
          s2: Client;
          pid2: number;
        }) => Promise<void>,
      ) {
        const s1 = new Client({ connectionString: copy.url });
        const s2 = new Client({ connectionString: copy.url });
        await Promise.all([s1.connect(), s2.connect()]);

        try {
          await db.query("BEGIN");
          const { org, gift, id } = await openDispute();
          await commit(db);
          await s1.query("BEGIN");
          await s2.query("BEGIN");
          await run({ org, gift, id, s1, s2, pid2: await pidOf(s2) });
        } finally {
          await Promise.all([s1.end(), s2.end()]);
        }
      }

      it("books a step once when two people release it at once", () =>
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
          await expect(stepsBooked(db, gift.gift)).resolves.toHaveLength(1);
        }));

      it("releases what was reviewed when the next step arrives meanwhile, and offers that one next", () =>
        withSessions(async ({ org, gift, id, s1, s2 }) => {
          const review = await refundReview(s1, org);
          await commit(s1);
          await s1.query("BEGIN");
          await expect(
            release(s1, org, releasingRefunds(org, review)),
          ).resolves.toMatchObject(APPLIED);
          await disputeTold(s2, org, gift, {
            status: "won",
            cents: 10_000,
            on: LATER,
            id,
          });
          await commit(s2);
          await commit(s1);
          await s1.query("BEGIN");
          await expect(stateOf(s1, org)).resolves.toStrictEqual([
            ["dispute_won", "in", null, LATER],
          ]);
          await releaseRefunds(s1, org);
          await commit(s1);
          await db.query("BEGIN");
          await expect(owedByTheProvider(db, org)).resolves.toStrictEqual([]);
          await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
          await commit(db);
        }));
    });

    it("puts a failed refund back while a dispute of the same gift is open", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        const gift = await booked(db, org, GIVEN);
        const refund = await refunded(db, org, gift, 4000, dayIn(-2, 5));
        await disputeTold(db, org, gift, {
          status: "needs_response",
          cents: 6000,
          on: OPENED,
        });
        await refundFailed(db, org, gift, 4000, ENDED, refund);
        await releaseRefunds(db, org);
        await releaseRefunds(db, org);
        await expect(bookedFor(db, gift.gift)).resolves.toHaveLength(2);
        await expect(balancesOf(db, org)).resolves.toStrictEqual([
          [
            "contribution_income",
            org.fund,
            10_000,
            "without_donor_restrictions",
          ],
          ["processor_clearing", org.fund, -4000, "not_applicable"],
          [RECEIVABLE, org.fund, -6000, "not_applicable"],
        ]);
      }));
  },
);
