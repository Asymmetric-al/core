import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { FOLLOW_UP_ANSWERS } from "../../../../packages/api/src/admin/mission-control-tasks/read-model";
import { migrationBody } from "../issue-2674/harness";
import { readInteger, readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  endClean,
  inTx,
  outcomeOf,
  replica,
  requiredFixture,
  role,
  staff,
} from "../issue-2681/wp8a-rest1-harness";
import type { Staff } from "../issue-2681/wp8a-rest1-harness";
import { blockedBy, pidOf } from "../issue-2681/wp8a-rest2a-harness";
import {
  answerHold,
  daysPass,
  donorView,
  dueOps,
  giftDueIn,
  HELD,
  lastOp,
  look,
  pausedGift,
  pauseOp,
  prepareSubscriptionEvent,
  resumeOp,
  shown,
  subscriptionEvent,
} from "./al813-pause-harness";
import {
  answerSkip,
  claim,
  dayFrom,
  giftCount,
  invoiceEvent,
  invoiceFor,
  lastAttempt,
  makeDue,
  prepareInvoiceEvent,
  report,
  rowsOf,
  skipOp,
  skippableGift,
} from "./al813-skip-harness";
import type { Gift } from "./al813-skip-harness";
import {
  changeAmount,
  changeCard,
  donorStops,
  endAttempts,
  failedPayment,
  listAttention,
  NOT_PERFORMED,
  readAttention,
  staffStops,
  startRequest,
  UNKNOWN,
} from "./monthly-requests-harness";

const MIGRATION =
  "supabase/migrations/20270357364050_al2671_settle_monthly_requests.sql";

const ASK_AGAIN =
  "supabase/migrations/20270357364340_al2671_follow_ups_ask_again.sql";

const QUARANTINED_RESTART =
  "20270357366572_al3338_quarantined_resume_follow_up.sql";

const CLOSE_SQL = "SELECT public.close_monthly_follow_up($1,$2,$3,$4,$5) AS r";

const WHY = "Checked the subscription with the payment provider";

const NOT_CURRENT = { ok: false, code: "40001" };

type Outcome = (typeof FOLLOW_UP_ANSWERS)[number];

interface Seen {
  id: string;
  lastSeenAt: string;
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2671 staff settle or dismiss a monthly gift follow-up",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const other = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
      await other.connect();
    });

    afterAll(async () => {
      await other.end();
      await endClean(db);
    });

    const close = (
      client: Client,
      who: Parameters<typeof asCaller>[1],
      item: Seen,
      outcome: string | null,
      reason: string | null = WHY,
    ) =>
      asCaller(client, who, CLOSE_SQL, [
        who.tenant,
        item.id,
        item.lastSeenAt,
        outcome,
        reason,
      ]);

    const finance = (gift: Gift) => staff(db, gift.side, "finance");

    const rollBackQuarantinedRestart = () =>
      db.query(
        migrationBody(`supabase/migrations/rollback_${QUARANTINED_RESTART}`),
      );

    async function openItem(who: Staff) {
      const items = await readAttention(db, who);
      expect(items).toHaveLength(1);

      return requiredFixture(items[0]);
    }

    async function stored(gift: Gift) {
      const [item] = await rowsOf(
        db,
        `SELECT a.status AS item, a.resolved_at IS NOT NULL AS resolved, a.dismissed_at IS NOT NULL AS dismissed,
                t.status AS task, t.completed_at IS NOT NULL AS completed, t.dismissed_reason AS reason
           FROM public.mission_control_attention_items AS a
           JOIN public.mission_control_tasks AS t ON t.id=a.task_id
          WHERE a.tenant_id=$1`,
        [gift.side.tenant],
      );

      return item;
    }

    const audits = (gift: Gift) =>
      rowsOf(
        db,
        `SELECT user_id, action, resource_type, resource_id, details
           FROM public.audit_logs WHERE tenant_id=$1 AND action LIKE 'monthly_gift%'`,
        [gift.side.tenant],
      );

    const money = async (gift: Gift) => ({
      gifts: await giftCount(db, gift),
      group: await rowsOf(
        db,
        "SELECT * FROM public.recurring_groups WHERE id=$1",
        [gift.group],
      ),
      cohort: await rowsOf(
        db,
        "SELECT * FROM public.recurring_cohorts WHERE id=$1",
        [gift.cohort],
      ),
      legs: await rowsOf(
        db,
        "SELECT * FROM public.recurring_execution_legs WHERE cohort_id=$1",
        [gift.cohort],
      ),
      requests: await rowsOf(
        db,
        "SELECT * FROM public.recurring_provider_ops WHERE cohort_id=$1 ORDER BY cohort_seq",
        [gift.cohort],
      ),
      dates: await rowsOf(
        db,
        "SELECT * FROM public.recurring_occurrences WHERE cohort_id=$1 ORDER BY id",
        [gift.cohort],
      ),
      invoices: await rowsOf(
        db,
        "SELECT * FROM public.recurring_invoices WHERE group_id=$1 ORDER BY id",
        [gift.group],
      ),
      due: (await dueOps(db)).map((row) => readRow(row).id),
    });

    async function parkedStop() {
      const gift = await skippableGift(db);
      const who = await finance(gift);
      const op = await donorStops(db, gift);
      await endAttempts(db, op, UNKNOWN);

      return { gift, who, op };
    }

    async function heldPayment() {
      const gift = await skippableGift(db);
      const invoice = invoiceFor(gift, gift.next);
      await invoiceEvent(db, gift, "paid", {
        ...invoice,
        amount_due: invoice.amount_due + 100,
      });

      return gift;
    }

    async function blockedResume() {
      const { gift, op } = await pausedGift(db);
      await answerHold(db, gift, await resumeOp(db, gift), {
        result: "refused",
        errorCode: "collection_changed",
        pauseCollection: HELD,
      });

      return { gift, op };
    }

    async function changedCollection() {
      const gift = await giftDueIn(db, 10);
      await subscriptionEvent(db, gift, {
        behavior: "keep_as_draft",
        resumes_at: null,
      });
      await answerHold(
        db,
        gift,
        await lastOp(db, gift, "check_collection"),
        shown(gift, { behavior: "keep_as_draft", resumesAt: null }),
      );

      return gift;
    }

    async function conflictingReports() {
      const gift = await skippableGift(db);
      const at = Math.floor(Date.now() / 1000) + 5;
      await subscriptionEvent(db, gift, null, { at });
      await subscriptionEvent(db, gift, null, { at, status: "past_due" });

      return gift;
    }

    const OTHER_KINDS: [string, () => Promise<Gift>, string, string][] = [
      [
        "recurring_reconciliation",
        heldPayment,
        "Monthly payment review",
        "A payment for a monthly gift does not match that gift, so no gift was recorded for it. Review the payment in Contributions.",
      ],
      [
        "recurring_skip_paid",
        async () => {
          const gift = await skippableGift(db);
          await answerSkip(db, gift, await skipOp(db, gift));
          await invoiceEvent(db, gift, "paid", invoiceFor(gift, gift.next));

          return gift;
        },
        "Paid on a skipped date",
        "A monthly gift was charged on a date the donor asked to skip. One gift was recorded. Ask the donor whether to keep or refund it.",
      ],
      [
        "recurring_pause_paid",
        async () => {
          const gift = await giftDueIn(db, 2);
          await answerHold(db, gift, await pauseOp(db, gift), HELD);
          await daysPass(db, gift, 3);
          await invoiceEvent(db, gift, "paid", invoiceFor(gift, dayFrom(-1)));

          return gift;
        },
        "Paid while paused",
        "A monthly gift was charged on a date the donor had paused. One gift was recorded. Ask the donor whether to keep or refund it.",
      ],
      [
        "recurring_retry_fired",
        async () => {
          const gift = await skippableGift(db);
          await invoiceEvent(db, gift, "paid", invoiceFor(gift, gift.next));
          await rowsOf(
            db,
            `SELECT private.recurring_case(i.tenant_id, i.id, e.id, 'retry_fired_anyway', 100, 100, 'usd')
                 FROM public.recurring_invoices AS i
                 JOIN public.stripe_connect_events AS e ON e.tenant_id=i.tenant_id
                WHERE i.group_id=$1 LIMIT 1`,
            [gift.group],
          );

          return gift;
        },
        "Unexpected monthly payment",
        "The payment provider collected a failed monthly payment again after Core had turned that off. One gift was recorded. Check the retry settings with the payment provider.",
      ],
      [
        "recurring_subscription_conflict",
        conflictingReports,
        "Monthly gift status",
        "The payment provider sent two different reports about a monthly gift at the same moment, so Core kept the first one. Check the status of the subscription with the payment provider.",
      ],
      [
        "recurring_resume_blocked",
        async () => (await blockedResume()).gift,
        "Monthly gift restart",
        "A paused monthly gift could not start again. Check the card and the subscription with the payment provider.",
      ],
      [
        "recurring_collection_changed",
        changedCollection,
        "Monthly gift changed outside Core",
        "The payment provider reported a change to the collection of a monthly gift that Core did not ask for. Ask who changed it, then check the subscription with the payment provider.",
      ],
      [
        "recurring_pause_overran",
        async () => {
          const gift = await skippableGift(db);
          await rowsOf(
            db,
            "SELECT private.recurring_group_task($1,$2,'recurring_pause_overran',$3,'Title','Text',false)",
            [gift.side.tenant, gift.group, gift.next],
          );

          return gift;
        },
        "Monthly gift not taken",
        "A monthly gift was not taken after its pause had ended, and it will not be collected later. Tell the donor if they expected it.",
      ],
    ];

    async function duePause() {
      const { gift, op } = await pausedGift(db, {
        dueIn: 2,
        resumesOn: dayFrom(5),
      });

      await daysPass(db, gift, 7);

      return { gift, op };
    }

    async function dueRestart() {
      const { gift, op } = await duePause();
      await look(db, op);

      const restart = await lastOp(db, gift, "resume_collection");

      return { gift, op, restart };
    }

    async function setControl(gift: Gift, state: "managed" | "quarantined") {
      await rowsOf(
        db,
        "UPDATE public.recurring_cohorts SET ctrl_state=$3 WHERE tenant_id=$1 AND id=$2",
        [gift.side.tenant, gift.cohort, state],
      );
    }

    const quarantinedSummary = (gift: Gift) =>
      `This monthly gift is quarantined. Core cannot restart it automatically. Review the gift and check the subscription with the payment provider. Commitment ${gift.group}.`;

    const ordinarySummary = (gift: Gift) =>
      `A paused monthly gift could not start again. Check the card and the subscription with the payment provider. Commitment ${gift.group}.`;

    describe("the monthly tasks no screen showed", () => {
      it("shows the quarantine that blocked an automatic restart only to staff who can correct this gift", () =>
        inTx(db, async () => {
          const { gift, restart } = await dueRestart();
          await setControl(gift, "quarantined");
          await expect(claim(db, restart)).resolves.toMatchObject({
            outcome: "refused",
          });

          const who = await finance(gift);
          const item = await openItem(who);
          const admin = await staff(db, gift.side, "admin");
          const hr = await staff(db, gift.side, "development");
          const otherFinance = await staff(db, gift.other, "finance");

          await rowsOf(
            db,
            "UPDATE authz.memberships SET staff_role='hr' WHERE id IN ($1,$2)",
            [admin.assignment, hr.assignment],
          );
          await expect(openItem(admin)).resolves.toEqual(item);

          await expect(
            asCaller(
              db,
              who,
              "SELECT description FROM public.mission_control_tasks WHERE id=$1",
              [item.taskId],
            ),
          ).resolves.toMatchObject({ ok: false, code: "42501" });

          for (const reader of [otherFinance, gift.donor, gift.missionary]) {
            await expect(
              asCaller(
                db,
                reader,
                "SELECT summary FROM public.mission_control_attention_items WHERE id=$1",
                [item.id],
              ),
            ).resolves.toMatchObject({ ok: true, rows: [] });
          }

          for (const reader of [
            await staff(db, gift.side, "member_care"),
            await staff(db, gift.side, "development"),
            await staff(db, gift.side, "mobilizer"),
            hr,
            otherFinance,
          ]) {
            await expect(readAttention(db, reader)).resolves.toEqual([]);
          }

          expect(item).toMatchObject({
            issueType: "recurring_resume_blocked",
            summary: quarantinedSummary(gift),
            destination: "monthly_gifts",
            answers: ["dismissed"],
            contributionId: null,
            donorId: null,
          });
        }));

      it("keeps the card guidance for a missing card", () =>
        inTx(db, async () => {
          const { gift, restart } = await dueRestart();
          await answerHold(db, gift, restart, {
            result: "refused",
            errorCode: "card_missing",
          });

          await expect(openItem(await finance(gift))).resolves.toMatchObject({
            summary: ordinarySummary(gift),
          });
        }));

      it("updates an existing follow-up even if quarantine prevented queuing a restart, and rolls back in place", () =>
        inTx(db, async () => {
          await rollBackQuarantinedRestart();
          const { gift, op } = await duePause();
          await setControl(gift, "quarantined");
          await look(db, op);
          await expect(
            rowsOf(
              db,
              "SELECT id FROM public.recurring_provider_ops WHERE cohort_id=$1 AND request_kind='resume_collection'",
              [gift.cohort],
            ),
          ).resolves.toEqual([]);
          const who = await finance(gift);
          const first = await openItem(who);
          expect(first.summary).toBe(ordinarySummary(gift));

          await db.query(
            migrationBody(`supabase/migrations/${QUARANTINED_RESTART}`),
          );
          const current = await openItem(who);
          expect(current).toMatchObject({
            id: first.id,
            taskId: first.taskId,
            firstSeenAt: first.firstSeenAt,
            summary: quarantinedSummary(gift),
          });
          expect(current.lastSeenAt).not.toBe(first.lastSeenAt);

          await rollBackQuarantinedRestart();
          await expect(openItem(who)).resolves.toMatchObject({
            id: first.id,
            summary: first.summary,
          });
        }));

      it("updates an open follow-up as quarantine starts and ends before the next automatic check", () =>
        inTx(db, async () => {
          const { gift, restart } = await dueRestart();
          await setControl(gift, "quarantined");
          await expect(claim(db, restart)).resolves.toMatchObject({
            outcome: "refused",
          });

          const who = await finance(gift);
          const blocked = await openItem(who);
          expect(blocked.summary).toBe(quarantinedSummary(gift));

          await setControl(gift, "managed");
          const cleared = await openItem(who);
          expect(cleared).toMatchObject({
            id: blocked.id,
            firstSeenAt: blocked.firstSeenAt,
            summary: ordinarySummary(gift),
          });
          await expect(
            close(db, who, blocked, "dismissed"),
          ).resolves.toMatchObject(NOT_CURRENT);

          await setControl(gift, "quarantined");
          const current = await openItem(who);
          expect(current.summary).toBe(quarantinedSummary(gift));
          await expect(
            close(db, who, cleared, "dismissed"),
          ).resolves.toMatchObject(NOT_CURRENT);
          outcomeOf(await close(db, who, current, "dismissed"));
          await setControl(gift, "managed");
          await setControl(gift, "quarantined");
          await expect(readAttention(db, who)).resolves.toEqual([]);
        }));

      it("keeps the card guidance when quarantine follows an automatic card refusal", () =>
        inTx(db, async () => {
          const { gift, op, restart } = await dueRestart();
          await answerHold(db, gift, restart, {
            result: "refused",
            errorCode: "card_missing",
          });

          const who = await finance(gift);
          const first = await openItem(who);
          expect(first.summary).toBe(ordinarySummary(gift));

          await setControl(gift, "quarantined");
          await expect(openItem(who)).resolves.toEqual(first);
          await look(db, op);
          await expect(openItem(who)).resolves.toMatchObject({
            id: first.id,
            summary: first.summary,
          });
        }));

      it("shows the latest refusal when an automatic restart is reused after a donor refusal", () =>
        inTx(db, async () => {
          const { gift, op, restart } = await dueRestart();
          await answerHold(db, gift, restart, {
            result: "refused",
            errorCode: "card_missing",
          });
          await answerHold(db, gift, await resumeOp(db, gift), {
            result: "refused",
            errorCode: "subscription_inactive",
          });
          const who = await finance(gift);
          const first = await openItem(who);
          expect(first.summary).toBe(ordinarySummary(gift));

          await look(db, op);
          await setControl(gift, "quarantined");
          await expect(claim(db, restart)).resolves.toMatchObject({
            outcome: "refused",
          });
          await expect(openItem(who)).resolves.toMatchObject({
            id: first.id,
            summary: quarantinedSummary(gift),
          });
        }));

      it("refreshes the warning when quarantine follows an unsent restart deadline", () =>
        inTx(db, async () => {
          const { gift, op, restart } = await dueRestart();
          await expect(
            answerHold(db, gift, restart, {
              result: "not_performed",
              errorCode: "subscription_unread",
            }),
          ).resolves.toMatchObject({ outcome: "retry_wait" });
          await rowsOf(
            db,
            "UPDATE public.recurring_provider_ops SET send_deadline=clock_timestamp()+interval '1 second' WHERE id=$1",
            [restart],
          );
          await makeDue(db, restart);
          await expect(claim(db, restart)).resolves.toMatchObject({
            outcome: "refused",
          });
          const who = await finance(gift);
          const previous = await openItem(who);
          await setControl(gift, "quarantined");
          await look(db, op);
          const current = await openItem(who);
          expect(current.id).toBe(previous.id);
          expect.soft(current.summary).toBe(quarantinedSummary(gift));
          await expect(
            close(db, who, previous, "dismissed"),
          ).resolves.toMatchObject(NOT_CURRENT);
        }));

      it("identifies quarantine after a donor restart exhausts its reads without sending", () =>
        inTx(db, async () => {
          const { gift, op } = await duePause();
          const manual = await resumeOp(db, gift);
          await expect(
            endAttempts(db, manual, {
              result: "not_performed",
              errorCode: "subscription_unread",
            }),
          ).resolves.toMatchObject({ outcome: "dead_letter" });

          const who = await finance(gift);
          const first = await openItem(who);
          await setControl(gift, "quarantined");
          await look(db, op);
          await expect(openItem(who)).resolves.toMatchObject({
            id: first.id,
            summary: quarantinedSummary(gift),
          });
        }));

      it("keeps the later donor refusal when an exhausted automatic read is asked again", () =>
        inTx(db, async () => {
          const { gift, op, restart } = await dueRestart();
          await expect(
            endAttempts(db, restart, {
              result: "not_performed",
              errorCode: "subscription_unread",
            }),
          ).resolves.toMatchObject({ outcome: "refused" });
          await answerHold(db, gift, await resumeOp(db, gift), {
            result: "refused",
            errorCode: "subscription_inactive",
          });
          const who = await finance(gift);
          const first = await openItem(who);
          expect(first.summary).toBe(ordinarySummary(gift));

          await look(db, op);
          await setControl(gift, "quarantined");
          await expect(openItem(who)).resolves.toEqual(first);
        }));

      it("keeps the later automatic card refusal when requeued after an exhausted donor read", () =>
        inTx(db, async () => {
          const { gift, op } = await duePause();
          const manual = await resumeOp(db, gift);
          await expect(
            endAttempts(db, manual, {
              result: "not_performed",
              errorCode: "subscription_unread",
            }),
          ).resolves.toMatchObject({ outcome: "dead_letter" });
          await look(db, op);
          const restart = await lastOp(db, gift, "resume_collection");
          await answerHold(db, gift, restart, {
            result: "refused",
            errorCode: "card_missing",
          });
          const who = await finance(gift);
          const first = await openItem(who);
          expect(first.summary).toBe(ordinarySummary(gift));

          await look(db, op);
          await setControl(gift, "quarantined");
          await expect(openItem(who)).resolves.toEqual(first);

          await setControl(gift, "managed");
          await expect(claim(db, restart)).resolves.toMatchObject({
            outcome: "claimed",
          });
          await setControl(gift, "quarantined");
          await expect(openItem(who)).resolves.toEqual(first);
        }));

      it("shows quarantine when a donor restart parks after a card refusal", () =>
        inTx(db, async () => {
          const { gift, op, restart } = await dueRestart();
          await answerHold(db, gift, restart, {
            result: "refused",
            errorCode: "card_missing",
          });
          const who = await finance(gift);
          const first = await openItem(who);
          const manual = await resumeOp(db, gift);
          await setControl(gift, "quarantined");
          await expect(claim(db, manual)).resolves.toMatchObject({
            outcome: "parked",
          });
          await expect(openItem(who)).resolves.toMatchObject({
            id: first.id,
            summary: quarantinedSummary(gift),
          });
          await look(db, op);
          await expect(openItem(who)).resolves.toMatchObject({
            id: first.id,
            summary: quarantinedSummary(gift),
          });
        }));

      it("does not claim a gift is still paused when the donor restart was never sent and a renewal was paid", () =>
        inTx(db, async () => {
          const { gift, op } = await pausedGift(db, { dueIn: 2 });
          const manual = await resumeOp(db, gift);
          await setControl(gift, "quarantined");
          await expect(claim(db, manual)).resolves.toMatchObject({
            outcome: "parked",
          });
          await claim(db, op);
          const who = await finance(gift);
          const first = await openItem(who);

          const today = await daysPass(db, gift, 2);
          await invoiceEvent(db, gift, "paid", invoiceFor(gift, today));
          await expect(giftCount(db, gift)).resolves.toBe(1);
          await expect(donorView(db, gift)).resolves.toMatchObject({
            pause: null,
          });
          await claim(db, op);
          await expect(openItem(who)).resolves.toMatchObject({
            id: first.id,
            issueLabel: "Monthly gift restart",
            summary: quarantinedSummary(gift),
          });
        }));

      it("keeps the card guidance while the automatic retry is in flight during quarantine", () =>
        inTx(db, async () => {
          const { gift, op, restart } = await dueRestart();

          const refusal = {
            result: "refused",
            errorCode: "card_missing",
          } as const;

          await answerHold(db, gift, restart, refusal);
          const who = await finance(gift);
          const first = await openItem(who);

          await look(db, op);
          const claimed = await claim(db, restart);
          await setControl(gift, "quarantined");
          await expect(openItem(who)).resolves.toEqual(first);
          await report(db, restart, readInteger(claimed.attempt), refusal);
          await expect(openItem(who)).resolves.toEqual(first);
        }));

      async function unansweredRestart(gift: Gift, restart: string) {
        await expect(
          answerHold(db, gift, restart, UNKNOWN),
        ).resolves.toMatchObject({ outcome: "retry_wait" });
        await makeDue(db, restart);
      }

      it.each([
        ["invoice_draft", "unanswered", "did not confirm"],
        ["invoice_awaited", "unanswered", "did not confirm"],
        ["invoice_draft", "refused", "Check the card"],
        ["invoice_awaited", "refused", "Check the card"],
      ] as const)(
        "updates the restart guidance on %s after an earlier %s attempt",
        (errorCode, previousAttempt, previousReason) =>
          inTx(db, async () => {
            const { gift, op, restart } = await dueRestart();
            await answerHold(db, gift, restart, {
              result: "refused",
              errorCode: "card_missing",
            });
            const who = await finance(gift);
            await look(db, op);

            if (previousAttempt === "unanswered") {
              await unansweredRestart(gift, restart);
            }

            const claimed = await claim(db, restart);
            await setControl(gift, "quarantined");
            const prior = await openItem(who);
            expect(prior.summary).toContain(previousReason);

            await expect(
              report(db, restart, readInteger(claimed.attempt), {
                result: "not_performed",
                errorCode,
              }),
            ).resolves.toMatchObject({ outcome: "retry_wait" });
            const current = await openItem(who);
            expect(current.id).toBe(prior.id);
            expect.soft(current.summary).toBe(quarantinedSummary(gift));
            expect.soft(current.lastSeenAt).not.toBe(prior.lastSeenAt);
            await expect(
              close(db, who, prior, "dismissed"),
            ).resolves.toMatchObject(NOT_CURRENT);
          }),
      );

      it.each([
        ["invoice_draft", "retry_wait"],
        ["stripe_authentication", "refused"],
        ["subscription_unread", "refused"],
        ["lease_budget_spent", "refused"],
      ] as const)(
        "supersedes a donor refusal once a later automatic retry reports %s",
        (errorCode, outcome) =>
          inTx(db, async () => {
            const { gift, op, restart } = await dueRestart();
            await answerHold(db, gift, restart, {
              result: "refused",
              errorCode: "card_missing",
            });
            await answerHold(db, gift, await resumeOp(db, gift), {
              result: "refused",
              errorCode: "subscription_inactive",
            });
            await look(db, op);
            await answerHold(db, gift, restart, {
              result: "refused",
              errorCode: "card_expired",
            });
            await look(db, op);
            const claimed = await claim(db, restart);
            await setControl(gift, "quarantined");
            const who = await finance(gift);
            const prior = await openItem(who);
            expect(prior.summary).toBe(ordinarySummary(gift));

            await expect(
              report(db, restart, readInteger(claimed.attempt), {
                result: "not_performed",
                errorCode,
              }),
            ).resolves.toMatchObject({ outcome });
            const current = await openItem(who);
            expect(current.id).toBe(prior.id);
            expect.soft(current.summary).toBe(quarantinedSummary(gift));
            expect.soft(current.lastSeenAt).not.toBe(prior.lastSeenAt);
            await expect(
              close(db, who, prior, "dismissed"),
            ).resolves.toMatchObject(NOT_CURRENT);
          }),
      );

      it("warns staff when a quarantined restart may already have succeeded", () =>
        inTx(db, async () => {
          const { gift, op, restart } = await dueRestart();
          await answerHold(db, gift, restart, {
            result: "refused",
            errorCode: "card_missing",
          });
          const who = await finance(gift);
          const first = await openItem(who);
          await look(db, op);
          await expect(
            endAttempts(db, restart, UNKNOWN),
          ).resolves.toMatchObject({
            outcome: "parked",
          });
          await setControl(gift, "quarantined");

          const uncertain = {
            id: first.id,
            issueLabel: "Monthly gift restart",
            summary: `The payment provider did not confirm whether this monthly gift restarted. Check the subscription with the payment provider before trying again. Commitment ${gift.group}.`,
          };

          await expect(openItem(who)).resolves.toMatchObject(uncertain);
          await look(db, op);
          await expect(openItem(who)).resolves.toMatchObject(uncertain);
        }));

      it("refreshes the same follow-up when quarantine replaces a disconnect and rejects an answer to the old guidance", () =>
        inTx(db, async () => {
          const { gift, op, restart } = await dueRestart();
          await rowsOf(
            db,
            "UPDATE public.payment_account_bindings SET status='disconnected' WHERE id=$1",
            [gift.side.binding],
          );
          await look(db, op);
          const who = await finance(gift);
          const first = await openItem(who);
          expect(first.summary).toBe(ordinarySummary(gift));

          await setControl(gift, "quarantined");
          await look(db, op);
          await expect(
            rowsOf(
              db,
              "SELECT last_error FROM public.recurring_provider_ops WHERE id=$1",
              [restart],
            ),
          ).resolves.toEqual([{ last_error: "account_disconnected" }]);
          const changed = await openItem(who);
          expect(changed.id).toBe(first.id);
          expect(changed.lastSeenAt).not.toBe(first.lastSeenAt);
          expect(changed.summary).toBe(quarantinedSummary(gift));
          await expect(
            close(db, who, first, "dismissed"),
          ).resolves.toMatchObject(NOT_CURRENT);

          await look(db, op);
          await expect(openItem(who)).resolves.toEqual(changed);
          outcomeOf(await close(db, who, changed, "dismissed"));
          await look(db, op);
          await expect(readAttention(db, who)).resolves.toEqual([]);
        }));

      it.each(OTHER_KINDS)(
        "shows %s to the staff who may correct gifts, and to no one else",
        (issue, open, label, sentence) =>
          inTx(db, async () => {
            const gift = await open();
            const item = await openItem(await finance(gift));

            expect(item).toMatchObject({
              issueType: issue,
              issueLabel: label,
              urgency: "high",
              summary: `${sentence} Commitment ${gift.group}.`,
              destination: "monthly_gifts",
              contributionId: null,
              donorId: null,
            });
            await expect(
              readAttention(db, await staff(db, gift.side, "member_care")),
            ).resolves.toEqual([]);
            await expect(
              readAttention(db, await staff(db, gift.other, "finance")),
            ).resolves.toEqual([]);
          }),
      );

      it("ends the item of a held payment when staff adopt that payment", () =>
        inTx(db, async () => {
          const gift = await heldPayment();
          const who = await finance(gift);
          await openItem(who);

          const [held] = await rowsOf(
            db,
            "SELECT id, paid_cents::integer AS paid FROM public.recurring_invoice_cases WHERE tenant_id=$1",
            [gift.side.tenant],
          );

          const [first, ...rest] = gift.lines;

          const lines = [
            {
              line_id: requiredFixture(first).id,
              amount_cents:
                readInteger(readRow(held).paid) -
                rest.reduce((sum, line) => sum + line.cents, 0),
            },
            ...rest.map((line) => ({
              line_id: line.id,
              amount_cents: line.cents,
            })),
          ];

          expect(
            outcomeOf(
              await asCaller(
                db,
                await staff(db, gift.side, "admin"),
                "SELECT public.adopt_recurring_invoice_case($1,$2,$3,$4) AS r",
                [who.tenant, readRow(held).id, JSON.stringify(lines), WHY],
              ),
            ),
          ).toMatchObject({ outcome: "adopted" });
          await expect(readAttention(db, who)).resolves.toEqual([]);
        }));

      it("ends the item of a blocked restart when the gift does start again", () =>
        inTx(db, async () => {
          const { gift } = await blockedResume();
          const who = await finance(gift);
          await openItem(who);

          await answerHold(db, gift, await resumeOp(db, gift), null);
          await expect(readAttention(db, who)).resolves.toEqual([]);
        }));

      it("leaves the old task of a blocked restart alone when the same gift is paused again", () =>
        inTx(db, async () => {
          const { gift } = await blockedResume();
          const who = await finance(gift);
          await answerHold(db, gift, await resumeOp(db, gift), null);
          await answerHold(db, gift, await pauseOp(db, gift), HELD);

          await expect(
            donorView(db, gift).then((view) => view.pause === null),
          ).resolves.toBe(false);
          await expect(readAttention(db, who)).resolves.toEqual([]);
          await expect(stored(gift)).resolves.toMatchObject({
            item: "resolved",
            task: "open",
          });
        }));

      it.each<[string, () => Promise<Gift>]>([
        ["a blocked restart", async () => (await blockedResume()).gift],
        ["a change made elsewhere", changedCollection],
        ["conflicting reports", conflictingReports],
      ])("ends the item of %s when the gift itself ends", (_name, open) =>
        inTx(db, async () => {
          const gift = await open();
          const who = await finance(gift);
          await openItem(who);
          await subscriptionEvent(db, gift, null, {
            at: Math.floor(Date.now() / 1000) + 60,
            status: "canceled",
            type: "customer.subscription.deleted",
          });
          await expect(readAttention(db, who)).resolves.toEqual([]);
        }),
      );
    });

    it("lists an older, more urgent follow-up ahead of a hundred newer ones, and says when more are open", () =>
      inTx(db, async () => {
        const { who } = await parkedStop();
        const { id } = await openItem(who);

        const add = async (count: number) => {
          await db.query(
            `INSERT INTO public.mission_control_attention_items
               (tenant_id, dedupe_key, issue_type, urgency, summary, first_seen_at, last_seen_at)
             SELECT $1, gen_random_uuid()::text, 'statement_failed', 'normal', 'Statement failed',
                    clock_timestamp(), clock_timestamp()
               FROM generate_series(1, $2)`,
            [who.tenant, count],
          );
        };

        await add(99);
        const full = await listAttention(db, who);
        expect(full.items).toHaveLength(100);
        expect(full.hasMore).toBe(false);

        await add(1);
        const more = await listAttention(db, who);
        expect(more.items).toHaveLength(100);
        expect(more.hasMore).toBe(true);
        expect(more.groups[0]).toMatchObject({ urgency: "high", count: 1 });
        expect(more.items.map((item) => item.id)).toContain(id);
      }));

    describe("settling what staff found at the provider", () => {
      it.each<
        [
          string,
          (gift: Gift) => Promise<string>,
          typeof UNKNOWN | typeof NOT_PERFORMED,
          Outcome,
          "pending"?,
        ]
      >([
        ["a stop", (gift: Gift) => donorStops(db, gift), UNKNOWN, "in_place"],
        [
          "an amount change",
          (gift: Gift) => changeAmount(db, gift, 0),
          UNKNOWN,
          "in_place",
        ],
        [
          "an amount change",
          (gift: Gift) => changeAmount(db, gift, 0),
          UNKNOWN,
          "not_in_place",
        ],
        [
          "an amount change that was not made",
          (gift: Gift) => changeAmount(db, gift, 0),
          NOT_PERFORMED,
          "not_in_place",
        ],
        [
          "a card change",
          (gift: Gift) => changeCard(db, gift),
          UNKNOWN,
          "in_place",
        ],
        [
          "a card change",
          (gift: Gift) => changeCard(db, gift),
          UNKNOWN,
          "not_in_place",
        ],
        ["a skip", (gift: Gift) => skipOp(db, gift), UNKNOWN, "not_in_place"],
        ["a pause", (gift: Gift) => pauseOp(db, gift), UNKNOWN, "not_in_place"],
        [
          "a failed payment",
          async (gift: Gift) => (await failedPayment(db, gift)).op,
          UNKNOWN,
          "in_place",
        ],
        [
          "a start",
          (gift: Gift) => startRequest(db, gift),
          UNKNOWN,
          "not_in_place",
          "pending",
        ],
      ])(
        "records %s and closes its task, and changes neither the gift nor the request",
        (_name, ask, answer, outcome, status) =>
          inTx(db, async () => {
            const gift = await skippableGift(db, status ? { status } : {});
            const who = await finance(gift);
            const op = await ask(gift);
            await endAttempts(db, op, answer);
            const item = await openItem(who);
            const before = await money(gift);

            expect(
              outcomeOf(await close(db, who, item, outcome, `  ${WHY}  `)),
            ).toEqual({
              outcome: "settled",
              item_id: item.id,
              task_id: item.taskId,
            });

            await expect(money(gift)).resolves.toEqual(before);
            await expect(readAttention(db, who)).resolves.toEqual([]);
            await expect(stored(gift)).resolves.toEqual({
              item: "resolved",
              resolved: true,
              dismissed: false,
              task: "completed",
              completed: true,
              reason: null,
            });
            await expect(audits(gift)).resolves.toEqual([
              {
                user_id: who.user,
                action: "monthly_gift_request_settled",
                resource_type: "mission_control_task",
                resource_id: item.taskId,
                details: {
                  item_id: item.id,
                  issue_type: "recurring_request_unconfirmed",
                  outcome,
                  reason: WHY,
                  assignment_id: who.assignment,
                  group_id: gift.group,
                  request_id: op,
                  request_kind: requiredFixture(
                    before.requests.map(readRow).find((row) => row.id === op),
                  ).request_kind,
                  request_status: answer === UNKNOWN ? "parked" : "dead_letter",
                },
              },
            ]);
          }),
      );

      it.each<[string, (gift: Gift) => Promise<string>]>([
        ["a stop", (gift) => donorStops(db, gift)],
        [
          "a payment that may be collected again",
          async (gift) => (await failedPayment(db, gift)).op,
        ],
      ])(
        "keeps %s open while staff say it is not in place, because the donor can still be charged",
        (_name, ask) =>
          inTx(db, async () => {
            const gift = await skippableGift(db);
            const who = await finance(gift);
            await endAttempts(db, await ask(gift), UNKNOWN);
            const item = await openItem(who);

            await expect(
              close(db, who, item, "not_in_place"),
            ).resolves.toMatchObject({ ok: false, code: "55000" });
            await openItem(who);
            await expect(audits(gift)).resolves.toEqual([]);
          }),
      );

      it("reopens a settled stop when staff send it again and that ends the same way", () =>
        inTx(db, async () => {
          const { gift, who, op } = await parkedStop();
          const item = await openItem(who);
          outcomeOf(await close(db, who, item, "in_place"));

          await staffStops(db, who, gift, 2);
          await expect(readAttention(db, who)).resolves.toEqual([]);
          await endAttempts(db, op, UNKNOWN);
          await expect(openItem(who)).resolves.toMatchObject({ id: item.id });
        }));

      it("leaves a request alone that the provider has confirmed since", () =>
        inTx(db, async () => {
          const { gift, who, op } = await parkedStop();
          const item = await openItem(who);
          await replica(
            db,
            "UPDATE public.recurring_provider_ops SET status='linked', unknown_out=false, park_reason=NULL, parked_at=NULL WHERE id=$1",
            [op],
          );
          const before = await money(gift);

          await expect(close(db, who, item, "in_place")).resolves.toMatchObject(
            NOT_CURRENT,
          );
          await expect(money(gift)).resolves.toEqual(before);
          await expect(audits(gift)).resolves.toEqual([]);
        }));

      it("does not take a late answer of the worker for the request", () =>
        inTx(db, async () => {
          const gift = await skippableGift(db);
          const who = await finance(gift);
          const op = await changeAmount(db, gift, 0);
          await lastAttempt(db, op, false);
          const claimed = await claim(db, op);
          await rowsOf(
            db,
            "UPDATE public.recurring_provider_ops SET lease_at=now()-interval '1 second' WHERE id=$1",
            [op],
          );
          await makeDue(db, op);
          await expect(claim(db, op)).resolves.toMatchObject({
            outcome: "parked",
          });

          const item = await openItem(who);
          outcomeOf(await close(db, who, item, "not_in_place"));
          const before = await money(gift);

          await expect(
            report(db, op, readInteger(claimed.attempt), {
              result: "succeeded",
              providerObjectId: gift.sub,
              status: "active",
            }),
          ).resolves.toMatchObject({ outcome: "lease_lost" });
          await expect(money(gift)).resolves.toEqual(before);
          await expect(claim(db, op)).resolves.toMatchObject({
            outcome: "not_due",
          });
          await expect(audits(gift)).resolves.toHaveLength(1);
        }));
    });

    describe("the answers a follow-up offers", () => {
      async function taken(who: Staff, item: Seen) {
        const answers: Outcome[] = [];

        for (const answer of FOLLOW_UP_ANSWERS) {
          await db.query("SAVEPOINT answer");

          const { ok } = await close(db, who, item, answer);

          await db.query("ROLLBACK TO SAVEPOINT answer");

          if (ok) {
            answers.push(answer);
          }
        }

        return answers;
      }

      it.each<[string, (gift: Gift) => Promise<string>, Outcome[], "pending"?]>(
        [
          ["a stop", (gift) => donorStops(db, gift), ["in_place", "dismissed"]],
          [
            "a payment that may be collected again",
            async (gift) => (await failedPayment(db, gift)).op,
            ["in_place", "dismissed"],
          ],
          [
            "an amount change",
            (gift) => changeAmount(db, gift, 0),
            [...FOLLOW_UP_ANSWERS],
          ],
          [
            "a card change",
            (gift) => changeCard(db, gift),
            [...FOLLOW_UP_ANSWERS],
          ],
          ["a skip", (gift) => skipOp(db, gift), [...FOLLOW_UP_ANSWERS]],
          ["a pause", (gift) => pauseOp(db, gift), [...FOLLOW_UP_ANSWERS]],
          [
            "a start",
            (gift) => startRequest(db, gift),
            [...FOLLOW_UP_ANSWERS],
            "pending",
          ],
        ],
      )(
        "are the ones the command takes for %s",
        (_name, ask, answers, status) =>
          inTx(db, async () => {
            const gift = await skippableGift(db, status ? { status } : {});
            const who = await finance(gift);
            await endAttempts(db, await ask(gift), UNKNOWN);
            const item = await openItem(who);

            expect(item.answers).toEqual(answers);
            await expect(taken(who, item)).resolves.toEqual(answers);
          }),
      );

      it.each(OTHER_KINDS)("are only to dismiss %s", (_issue, open) =>
        inTx(db, async () => {
          const who = await finance(await open());
          const item = await openItem(who);

          expect(item.answers).toEqual(["dismissed"]);
          await expect(taken(who, item)).resolves.toEqual(["dismissed"]);
        }),
      );
    });

    describe("a follow-up that opened again after somebody read it", () => {
      it.each(["in_place", "dismissed"] as const)(
        "does not take %s for a stop that was sent again and ended unconfirmed again",
        (outcome) =>
          inTx(db, async () => {
            const { gift, who, op } = await parkedStop();
            const read = await openItem(who);

            await staffStops(db, await finance(gift), gift, 2);
            await endAttempts(db, op, UNKNOWN);

            await expect(close(db, who, read, outcome)).resolves.toMatchObject(
              NOT_CURRENT,
            );
            await expect(audits(gift)).resolves.toEqual([]);

            const current = await openItem(who);
            expect(current.id).toBe(read.id);
            outcomeOf(await close(db, who, current, outcome));
            await expect(readAttention(db, who)).resolves.toEqual([]);
          }),
      );

      it.each(OTHER_KINDS)("does not dismiss %s", (_issue, open) =>
        inTx(db, async () => {
          const gift = await open();
          const who = await finance(gift);
          const read = await openItem(who);

          for (const status of ["completed", "open"]) {
            await rowsOf(
              db,
              "UPDATE public.mission_control_tasks SET status=$2 WHERE id=$1",
              [read.taskId, status],
            );
          }

          await expect(
            close(db, who, read, "dismissed"),
          ).resolves.toMatchObject(NOT_CURRENT);
          await expect(audits(gift)).resolves.toEqual([]);

          const current = await openItem(who);
          expect(current.id).toBe(read.id);
          outcomeOf(await close(db, who, current, "dismissed"));
          await expect(readAttention(db, who)).resolves.toEqual([]);
        }),
      );

      it("still takes an answer about a stop after a report that opens nothing again", () =>
        inTx(db, async () => {
          const { gift, who } = await parkedStop();
          const read = await openItem(who);

          await invoiceEvent(db, gift, "paid", invoiceFor(gift, gift.next));
          await expect(openItem(who)).resolves.toEqual(read);
          expect(
            outcomeOf(await close(db, who, read, "in_place")),
          ).toMatchObject({ outcome: "settled" });
        }));

      it("still takes an answer about a held payment after the provider reports it again", () =>
        inTx(db, async () => {
          const gift = await skippableGift(db);
          const who = await finance(gift);
          const asked = invoiceFor(gift, gift.next);
          const invoice = { ...asked, amount_due: asked.amount_due + 100 };
          await invoiceEvent(db, gift, "paid", invoice);
          const read = await openItem(who);

          await invoiceEvent(db, gift, "paid", invoice);
          await expect(openItem(who)).resolves.toEqual(read);
          expect(
            outcomeOf(await close(db, who, read, "dismissed")),
          ).toMatchObject({ outcome: "dismissed" });
        }));

      it.each(OTHER_KINDS)(
        "still dismisses %s after it was looked at again and nothing had changed",
        (_issue, open) =>
          inTx(db, async () => {
            const who = await finance(await open());
            const read = await openItem(who);

            await rowsOf(db, "SELECT private.refresh_task_attention($1,$2)", [
              who.tenant,
              read.taskId,
            ]);
            await expect(openItem(who)).resolves.toEqual(read);
            expect(
              outcomeOf(await close(db, who, read, "dismissed")),
            ).toMatchObject({ outcome: "dismissed" });
          }),
      );
    });

    describe("dismissing", () => {
      it("keeps the reason and the request, and stays dismissed when the same attempt is reported again", () =>
        inTx(db, async () => {
          const { gift, who, op } = await parkedStop();
          const item = await openItem(who);
          const before = await money(gift);

          expect(
            outcomeOf(await close(db, who, item, "dismissed")),
          ).toMatchObject({ outcome: "dismissed" });
          await expect(money(gift)).resolves.toEqual(before);
          await expect(stored(gift)).resolves.toEqual({
            item: "dismissed",
            resolved: false,
            dismissed: true,
            task: "dismissed",
            completed: false,
            reason: WHY,
          });
          await expect(audits(gift)).resolves.toMatchObject([
            {
              user_id: who.user,
              action: "monthly_gift_follow_up_dismissed",
              details: { outcome: "dismissed", reason: WHY, request_id: op },
            },
          ]);

          const { attempts } = readRow(
            requiredFixture((await money(gift)).requests[0]),
          );

          await expect(
            report(db, op, readInteger(attempts), UNKNOWN),
          ).resolves.toMatchObject({ outcome: "lease_lost" });
          await invoiceEvent(db, gift, "paid", invoiceFor(gift, gift.next));
          await expect(readAttention(db, who)).resolves.toEqual([]);
        }));

      it("works for the other monthly follow-ups, whose payment stays held, and takes no other answer for them", () =>
        inTx(db, async () => {
          const gift = await heldPayment();
          const who = await finance(gift);
          const item = await openItem(who);

          await expect(close(db, who, item, "in_place")).resolves.toMatchObject(
            { ok: false, code: "22023" },
          );

          const before = await money(gift);
          outcomeOf(await close(db, who, item, "dismissed"));
          await expect(money(gift)).resolves.toEqual(before);
          await expect(readAttention(db, who)).resolves.toEqual([]);
          await expect(stored(gift)).resolves.toMatchObject({
            item: "dismissed",
            task: "dismissed",
            reason: WHY,
          });
          await expect(
            rowsOf(
              db,
              "SELECT resolved_at FROM public.recurring_invoice_cases WHERE tenant_id=$1",
              [gift.side.tenant],
            ),
          ).resolves.toEqual([{ resolved_at: null }]);
          await expect(audits(gift)).resolves.toMatchObject([
            {
              action: "monthly_gift_follow_up_dismissed",
              details: { issue_type: "recurring_reconciliation" },
            },
          ]);
        }));
    });

    describe("a request that is sent again after its follow-up was dismissed", () => {
      const ENDINGS: [
        string,
        (stop: { gift: Gift; op: string }) => Promise<void>,
      ][] = [
        [
          "gets no answer",
          async ({ op }) => {
            await endAttempts(db, op, UNKNOWN);
          },
        ],
        [
          "is not made",
          async ({ op }) => {
            await endAttempts(db, op, NOT_PERFORMED);
          },
        ],
        [
          "is refused",
          async ({ op }) => {
            await endAttempts(db, op, {
              result: "refused",
              errorCode: "declined",
            });
          },
        ],
        [
          "is never sent, because the account was disconnected",
          async ({ gift }) => {
            await disconnect(gift);
          },
        ],
      ];

      const disconnect = (gift: Gift) =>
        rowsOf(
          db,
          "UPDATE public.payment_account_bindings SET status='disconnected', disconnected_at=now() WHERE id=$1",
          [gift.side.binding],
        );

      async function dismissedStop() {
        const stop = await parkedStop();
        const read = await openItem(stop.who);
        outcomeOf(await close(db, stop.who, read, "dismissed"));

        return { ...stop, read };
      }

      it.each(ENDINGS)("opens it again when a stop %s", (_ending, end) =>
        inTx(db, async () => {
          const { gift, who, op, read } = await dismissedStop();
          await staffStops(db, who, gift, 2);
          await expect(readAttention(db, who)).resolves.toEqual([]);
          await end({ gift, op });

          const again = await openItem(who);
          expect(again).toMatchObject({
            id: read.id,
            taskId: read.taskId,
            answers: ["in_place", "dismissed"],
          });
          expect(Date.parse(again.lastSeenAt)).toBeGreaterThan(
            Date.parse(read.lastSeenAt),
          );
          await expect(stored(gift)).resolves.toEqual({
            item: "open",
            resolved: false,
            dismissed: false,
            task: "open",
            completed: false,
            reason: null,
          });

          await expect(
            close(db, who, read, "dismissed"),
          ).resolves.toMatchObject(NOT_CURRENT);
          outcomeOf(await close(db, who, again, "dismissed", "Seen again"));
          await expect(readAttention(db, who)).resolves.toEqual([]);
          await expect(audits(gift)).resolves.toMatchObject([
            { details: { reason: WHY } },
            { details: { reason: "Seen again" } },
          ]);
        }),
      );

      it("opens it again when the donor sends the stop again", () =>
        inTx(db, async () => {
          const { gift, who, op, read } = await dismissedStop();
          await expect(donorStops(db, gift, 2)).resolves.toBe(op);
          await endAttempts(db, op, UNKNOWN);
          await expect(openItem(who)).resolves.toMatchObject({ id: read.id });
        }));

      it("takes no late report of the attempt before for the end of the new one", () =>
        inTx(db, async () => {
          const { gift, who, op } = await dismissedStop();
          await staffStops(db, who, gift, 2);
          const claimed = await claim(db, op);
          const attempt = readInteger(claimed.attempt);

          await expect(
            report(db, op, attempt - 1, UNKNOWN),
          ).resolves.toMatchObject({ outcome: "lease_lost" });
          await expect(report(db, op, attempt, UNKNOWN)).resolves.toMatchObject(
            { outcome: "retry_wait" },
          );
          await expect(readAttention(db, who)).resolves.toEqual([]);
        }));

      it("keeps a follow-up that was silenced for good", () =>
        inTx(db, async () => {
          const { gift, who, op } = await parkedStop();
          await rowsOf(
            db,
            "UPDATE public.mission_control_attention_items SET status='suppressed', suppressed_at=now() WHERE tenant_id=$1",
            [gift.side.tenant],
          );
          await staffStops(db, who, gift, 2);
          await endAttempts(db, op, UNKNOWN);
          await expect(readAttention(db, who)).resolves.toEqual([]);
        }));

      it("gives a change that is asked for again its own follow-up", () =>
        inTx(db, async () => {
          const gift = await skippableGift(db);
          const who = await finance(gift);
          await endAttempts(db, await changeAmount(db, gift, 0), NOT_PERFORMED);
          const first = await openItem(who);
          outcomeOf(await close(db, who, first, "dismissed"));

          const op = await changeAmount(db, gift, 0, 2);
          await endAttempts(db, op, NOT_PERFORMED);
          expect((await openItem(who)).id).not.toBe(first.id);
        }));

      it("tells of a restart that the donor asks for again, not of the one Core asks for each day", () =>
        inTx(db, async () => {
          const { gift, op: held } = await blockedResume();
          const who = await finance(gift);
          const first = await openItem(who);
          outcomeOf(await close(db, who, first, "dismissed"));

          const refused = {
            result: "refused",
            errorCode: "card_missing",
          } as const;

          await look(db, held);
          const daily = await lastOp(db, gift, "resume_collection");
          await answerHold(db, gift, daily, refused);
          await look(db, held);
          await answerHold(db, gift, daily, refused);
          await expect(readAttention(db, who)).resolves.toEqual([]);

          await answerHold(db, gift, await resumeOp(db, gift), refused);
          const again = await openItem(who);
          expect(again.id).not.toBe(first.id);

          outcomeOf(await close(db, who, again, "dismissed"));
          await look(db, held);
          await answerHold(db, gift, daily, refused);
          await expect(readAttention(db, who)).resolves.toEqual([]);
        }));

      it("tells of a restart that the donor asks for again and that gets no answer", () =>
        inTx(db, async () => {
          const { gift, op: held } = await blockedResume();
          const who = await finance(gift);
          const first = await openItem(who);
          outcomeOf(await close(db, who, first, "dismissed"));

          await endAttempts(db, await resumeOp(db, gift), UNKNOWN);
          await look(db, held);
          await expect(openItem(who)).resolves.not.toMatchObject({
            id: first.id,
          });
        }));

      it("opens it for a stop that had ended again before the migration, and for no other", () =>
        inTx(db, async () => {
          const { who: quiet } = await dismissedStop();
          await db.query(
            migrationBody(ASK_AGAIN.replace("/2027", "/rollback_2027")),
          );
          const { gift, who, op, read } = await dismissedStop();
          await staffStops(db, who, gift, 2);
          await endAttempts(db, op, UNKNOWN);
          await expect(readAttention(db, who)).resolves.toEqual([]);

          await db.query(migrationBody(ASK_AGAIN));
          await expect(openItem(who)).resolves.toMatchObject({ id: read.id });
          await expect(readAttention(db, quiet)).resolves.toEqual([]);
        }));
    });

    describe("a different report while the follow-up is open", () => {
      const DRAFTS = { behavior: "keep_as_draft", resumesAt: null } as const;

      const VOID = {
        behavior: "void",
        resumesAt: Math.floor(Date.now() / 1000) + 90 * 86_400,
      } as const;

      async function seen(gift: Gift, now: typeof DRAFTS | typeof VOID) {
        await rowsOf(
          db,
          "SELECT private.queue_recurring_check($1,$2,clock_timestamp())",
          [gift.side.tenant, gift.cohort],
        );
        await answerHold(
          db,
          gift,
          await lastOp(db, gift, "check_collection"),
          shown(gift, now),
        );
      }

      const texts = async (gift: Gift) =>
        (
          await rowsOf(
            db,
            "SELECT description FROM public.mission_control_tasks WHERE tenant_id=$1 ORDER BY description",
            [gift.side.tenant],
          )
        ).map((row) => readText(readRow(row).description));

      it("asks again about a gift that was changed a second time outside Core", () =>
        inTx(db, async () => {
          const gift = await changedCollection();
          const who = await finance(gift);
          const read = await openItem(who);

          await seen(gift, DRAFTS);
          await expect(openItem(who)).resolves.toEqual(read);

          await seen(gift, VOID);
          const current = await openItem(who);
          expect(current).toEqual({ ...read, lastSeenAt: current.lastSeenAt });
          expect(Date.parse(current.lastSeenAt)).toBeGreaterThan(
            Date.parse(read.lastSeenAt),
          );
          const newest = await texts(gift);
          expect(newest).toHaveLength(1);
          expect(newest[0]).toContain("collection paused (void, until ");

          await expect(
            close(db, who, read, "dismissed"),
          ).resolves.toMatchObject(NOT_CURRENT);
          await seen(gift, VOID);
          await expect(openItem(who)).resolves.toEqual(current);
          outcomeOf(await close(db, who, current, "dismissed"));
          await expect(readAttention(db, who)).resolves.toEqual([]);

          await seen(gift, VOID);
          expect((await openItem(who)).id).not.toBe(read.id);
        }));

      it("asks again about a gift that is still paused for another reason", () =>
        inTx(db, async () => {
          const { gift, op } = await blockedResume();
          const read = await openItem(await finance(gift));

          const says = async (reason: string) => {
            await rowsOf(
              db,
              "SELECT private.recurring_resume_task($1,$2,$3,$4)",
              [gift.side.tenant, gift.group, op, reason],
            );

            return await openItem(await finance(gift));
          };

          await expect(says("collection_changed")).resolves.toEqual(read);
          const renewed = await says("card_missing");
          expect(renewed.id).toBe(read.id);
          expect(renewed.lastSeenAt).not.toBe(read.lastSeenAt);
        }));

      it("gives each conflicting status its own follow-up, so an answer about one leaves the other", () =>
        inTx(db, async () => {
          const gift = await skippableGift(db);
          const who = await finance(gift);
          const at = Math.floor(Date.now() / 1000) + 5;
          await subscriptionEvent(db, gift, null, { at });
          await subscriptionEvent(db, gift, null, { at, status: "past_due" });
          const read = await openItem(who);

          await subscriptionEvent(db, gift, null, { at, status: "paused" });
          const both = await texts(gift);
          expect(both).toHaveLength(2);
          expect(both[0]).toContain("the new report says past_due");
          expect(both[1]).toContain("the new report says paused");

          outcomeOf(await close(db, who, read, "dismissed"));
          expect((await openItem(who)).id).not.toBe(read.id);
        }));
    });

    describe("refusals", () => {
      it("asks for an answer it knows and a reason of 3 to 500 characters", () =>
        inTx(db, async () => {
          const { gift, who } = await parkedStop();
          const item = await openItem(who);

          await expect(
            asCaller(db, who, CLOSE_SQL, [
              who.tenant,
              item.id,
              null,
              "dismissed",
              WHY,
            ]),
          ).resolves.toMatchObject({ ok: false, code: "22023" });

          for (const [outcome, reason] of [
            ["cancelled", WHY],
            [null, WHY],
            ["dismissed", null],
            ["dismissed", "  no  "],
            ["dismissed", "x".repeat(501)],
          ] as const) {
            await expect(
              close(db, who, item, outcome, reason),
            ).resolves.toMatchObject({ ok: false, code: "22023" });
          }

          await openItem(who);
          await expect(audits(gift)).resolves.toEqual([]);
        }));

      it("refuses staff who may not correct gifts, donors, and staff of another organization", () =>
        inTx(db, async () => {
          const { gift, who } = await parkedStop();
          const item = await openItem(who);

          await expect(
            close(
              db,
              await staff(db, gift.side, "member_care"),
              item,
              "dismissed",
            ),
          ).resolves.toMatchObject({ ok: false, code: "42501" });
          await expect(
            close(db, gift.donor, item, "dismissed"),
          ).resolves.toMatchObject({ ok: false, code: "42501" });
          await expect(
            close(
              db,
              await staff(db, gift.other, "finance"),
              item,
              "dismissed",
            ),
          ).resolves.toMatchObject({ ok: false, code: "P0002" });
          await openItem(who);
        }));

      it("finds no follow-up of another kind, and none that does not exist", () =>
        inTx(db, async () => {
          const { gift, who } = await parkedStop();

          const [receipt] = await rowsOf(
            db,
            `INSERT INTO public.mission_control_attention_items(tenant_id,dedupe_key,issue_type,summary)
             VALUES ($1,'receipt','receipt_failed','A receipt') RETURNING id`,
            [gift.side.tenant],
          );

          for (const id of [readText(readRow(receipt).id), randomUUID()]) {
            await expect(
              close(
                db,
                who,
                { id, lastSeenAt: new Date().toISOString() },
                "dismissed",
              ),
            ).resolves.toMatchObject({ ok: false, code: "P0002" });
          }
        }));
    });

    describe("with two connections", () => {
      async function committed<T>(work: () => Promise<T>) {
        await db.query("BEGIN");

        try {
          const result = await work();
          await db.query("COMMIT");

          return result;
        } catch (error) {
          await db.query("ROLLBACK");
          throw error;
        }
      }

      async function race<First, Second>(
        first: (client: Client) => Promise<First>,
        second: (client: Client) => Promise<Second>,
      ) {
        const waiter = await pidOf(other);
        await db.query("BEGIN");
        await other.query("BEGIN");

        try {
          const won = await first(db);
          await role(db, null);
          const pending = second(other);
          const waited = await blockedBy(db, waiter);
          await db.query("COMMIT");
          const followed = await pending;
          await other.query("COMMIT");

          return { won, waited, followed };
        } finally {
          await db.query("ROLLBACK");
          await other.query("ROLLBACK");
        }
      }

      const prepared = () =>
        committed(async () => {
          const { gift, who, op } = await parkedStop();
          const second = await finance(gift);

          return { gift, who, second, op, item: await openItem(who) };
        });

      it("includes a restart follow-up still being written when the migration begins", async () => {
        const { gift, op, who } = await committed(async () => {
          const due = await duePause();
          await setControl(due.gift, "quarantined");

          return { ...due, who: await finance(due.gift) };
        });

        const result = await race(
          async (writer) => {
            await look(writer, op);
            await rowsOf(
              writer,
              `UPDATE public.mission_control_attention_items SET summary=$2
                 WHERE tenant_id=$1 AND issue_type='recurring_resume_blocked'`,
              [gift.side.tenant, ordinarySummary(gift)],
            );

            return await openItem(who);
          },
          async (migrator) => {
            await migrator.query("SAVEPOINT refresh_restart");
            await migrator.query(
              migrationBody(`supabase/migrations/${QUARANTINED_RESTART}`),
            );
            const items = await readAttention(migrator, who);
            await migrator.query("ROLLBACK TO SAVEPOINT refresh_restart");

            return items;
          },
        );

        expect(result.won.summary).toBe(ordinarySummary(gift));
        expect(result.followed).toMatchObject([
          { id: result.won.id, summary: quarantinedSummary(gift) },
        ]);
        expect(result.waited).toBe(true);
      });

      async function whileMigrationWaits<T, R>(
        lock: () => Promise<T>,
        finish: (value: T) => Promise<R>,
        file = `rollback_${QUARANTINED_RESTART}`,
      ) {
        const waiter = await pidOf(other);
        await db.query("BEGIN");
        await other.query("BEGIN");

        try {
          const locked = await lock();

          const pending = other.query(
            migrationBody(`supabase/migrations/${file}`),
          );

          try {
            await expect(blockedBy(db, waiter)).resolves.toBe(true);
            await db.query("SET LOCAL lock_timeout = '500ms'");

            return await finish(locked);
          } finally {
            await db.query("ROLLBACK");
            await pending;
          }
        } finally {
          await db.query("ROLLBACK");
          await other.query("ROLLBACK");
        }
      }

      it("lets an active pause check write its task while rollback waits for the cohort", () =>
        whileMigrationWaits(
          async () => {
            const due = await duePause();
            await setControl(due.gift, "quarantined");

            return due;
          },
          async ({ gift, op }) => {
            await look(db, op);
            await expect(openItem(await finance(gift))).resolves.toMatchObject({
              summary: quarantinedSummary(gift),
            });
          },
        ));

      const pendingRestart = () =>
        committed(async () => {
          const due = await duePause();
          await setControl(due.gift, "quarantined");
          await look(db, due.op);
          await makeDue(db, due.op);
          const staffMember = await finance(due.gift);

          return {
            op: due.op,
            gift: due.gift,
            who: staffMember,
            item: await openItem(staffMember),
          };
        });

      const lockTask = (gift: Gift, taskId: string | null) =>
        db.query(
          "SELECT id FROM public.mission_control_tasks WHERE tenant_id=$1 AND id=$2 FOR NO KEY UPDATE",
          [gift.side.tenant, requiredFixture(taskId)],
        );

      it("lets an active check finish its operation update during the forward backfill", async () => {
        const { gift, op, item } = await pendingRestart();
        await whileMigrationWaits(
          async () => {
            await db.query(
              `SELECT 1 FROM public.recurring_cohorts c
               JOIN public.recurring_provider_ops o ON o.tenant_id = c.tenant_id AND o.cohort_id = c.id
               WHERE o.tenant_id = $1 AND o.id = $2 FOR NO KEY UPDATE OF c, o`,
              [gift.side.tenant, op],
            );
            await lockTask(gift, item.taskId);
          },
          async () => {
            await expect(claim(db, op)).resolves.toMatchObject({
              outcome: "pause_held",
            });
          },
          QUARANTINED_RESTART,
        );
      });

      it("lets an incoming claim finish alongside rollback of an open restart", async () => {
        const { gift, op, item } = await pendingRestart();
        const worker = new Client({ connectionString: ADMIN_URL });
        await worker.connect();

        try {
          const claimant = await pidOf(worker);

          const { result, waited } = await whileMigrationWaits(
            () => lockTask(gift, item.taskId),
            async () => {
              const pending = Promise.allSettled([
                inTx(worker, () => claim(worker, op)),
              ]);

              return { result: pending, waited: await blockedBy(db, claimant) };
            },
          );

          expect(waited).toBe(true);
          await expect(result).resolves.toMatchObject([
            { status: "fulfilled", value: { outcome: "pause_held" } },
          ]);
        } finally {
          await worker.end();
        }
      });

      it("lets finance dismiss a restart while rollback waits for the same task", async () => {
        const { gift, who, item } = await pendingRestart();
        expect(item.summary).toBe(quarantinedSummary(gift));
        await whileMigrationWaits(
          () => lockTask(gift, item.taskId),
          async () => {
            expect(
              outcomeOf(await close(db, who, item, "dismissed")),
            ).toMatchObject({
              outcome: "dismissed",
            });
            await expect(stored(gift)).resolves.toMatchObject({
              item: "dismissed",
              task: "dismissed",
            });
          },
        );
      });

      it("uses the restored instructions for a restart linked during rollback", async () => {
        const { gift, op, who } = await committed(async () => {
          const due = await duePause();
          await setControl(due.gift, "quarantined");

          return { ...due, who: await finance(due.gift) };
        });

        const [latest] = await inTx(db, () =>
          rowsOf(
            db,
            "SELECT pg_get_functiondef('private.refresh_task_attention(uuid,uuid)'::regprocedure) AS body",
          ),
        );

        try {
          const result = await race(rollBackQuarantinedRestart, (writer) =>
            rowsOf(
              writer,
              "SELECT private.recurring_resume_task($1,$2,$3,'account_disconnected')",
              [gift.side.tenant, gift.group, op],
            ),
          );

          await expect(inTx(db, () => openItem(who))).resolves.toMatchObject({
            summary: ordinarySummary(gift),
          });
          expect(result.waited).toBe(true);
        } finally {
          await committed(async () => {
            await db.query(
              migrationBody(`supabase/migrations/${QUARANTINED_RESTART}`),
            );
            await db.query(readText(readRow(latest).body));
          });
        }

        await expect(inTx(db, () => openItem(who))).resolves.toMatchObject({
          summary: quarantinedSummary(gift),
        });
      });

      it("takes the first of two answers and tells the second person", async () => {
        const { gift, who, second, item } = await prepared();

        const result = await race(
          (client) => close(client, who, item, "in_place"),
          (client) => close(client, second, item, "dismissed"),
        );

        expect(result.waited).toBe(true);
        expect(outcomeOf(result.won)).toMatchObject({ outcome: "settled" });
        expect(outcomeOf(result.followed)).toMatchObject({
          outcome: "already_closed",
        });
        await inTx(db, async () => {
          await expect(stored(gift)).resolves.toMatchObject({
            item: "resolved",
            task: "completed",
            reason: null,
          });
          await expect(audits(gift)).resolves.toMatchObject([
            { user_id: who.user, details: { outcome: "in_place" } },
          ]);
        });
      });

      it("lets one person dismiss a payment review that two open at once", async () => {
        const { gift, who, second, item } = await committed(async () => {
          const held = await heldPayment();
          const first = await finance(held);

          return {
            gift: held,
            who: first,
            second: await finance(held),
            item: await openItem(first),
          };
        });

        const result = await race(
          (client) => close(client, who, item, "dismissed"),
          (client) => close(client, second, item, "dismissed"),
        );

        expect(result.waited).toBe(true);
        expect(outcomeOf(result.followed)).toMatchObject({
          outcome: "already_closed",
        });
        await inTx(db, async () => {
          await expect(audits(gift)).resolves.toMatchObject([
            { user_id: who.user },
          ]);
        });
      });

      it("records nothing for a stop that another person has just sent again", async () => {
        const { gift, who, second, op, item } = await prepared();

        const result = await race(
          (client) => staffStops(client, who, gift, 2),
          (client) => close(client, second, item, "in_place"),
        );

        expect(result.waited).toBe(true);
        expect(outcomeOf(result.followed)).toMatchObject({
          outcome: "already_closed",
        });
        await inTx(db, async () => {
          await expect(audits(gift)).resolves.toEqual([]);
          await expect(
            rowsOf(
              db,
              "SELECT status FROM public.recurring_provider_ops WHERE id=$1",
              [op],
            ),
          ).resolves.toEqual([{ status: "queued" }]);
        });
      });

      it("records nothing for an answer that waited while the stop ended unconfirmed again", async () => {
        const { gift, who, second, op, item } = await prepared();
        await committed(() => staffStops(db, who, gift, 2));

        const result = await race(
          (client) => endAttempts(client, op, UNKNOWN),
          (client) => close(client, second, item, "dismissed"),
        );

        expect(result.waited).toBe(true);
        expect(result.followed).toMatchObject(NOT_CURRENT);
        await inTx(db, async () => {
          await expect(audits(gift)).resolves.toEqual([]);
          await expect(openItem(who)).resolves.toMatchObject({ id: item.id });
        });
      });

      it("waits for whoever is working on the request", async () => {
        const { who, op, item } = await prepared();

        const result = await race(
          (client) =>
            rowsOf(
              client,
              "SELECT 1 FROM public.recurring_provider_ops WHERE id=$1 FOR UPDATE",
              [op],
            ),
          (client) => close(client, who, item, "in_place"),
        );

        expect(result.waited).toBe(true);
        expect(outcomeOf(result.followed)).toMatchObject({
          outcome: "settled",
        });
      });

      it("lets a stop be sent again after another person settled it", async () => {
        const { gift, who, second, op, item } = await prepared();

        const result = await race(
          (client) => close(client, second, item, "in_place"),
          (client) => staffStops(client, who, gift, 2),
        );

        expect(result.waited).toBe(true);
        expect(result.followed).toMatchObject({
          outcome: "already_stopping",
          op_id: op,
        });
      });

      const otherReport = (client: Client, gift: Gift) =>
        rowsOf(
          client,
          `SELECT private.recurring_group_task($1, $2, 'recurring_collection_changed', 'collection',
                    'The collection of a monthly gift was changed outside Core', 'A second change', true)`,
          [gift.side.tenant, gift.group],
        );

      const changedGift = () =>
        committed(async () => {
          const gift = await changedCollection();
          const who = await finance(gift);

          return { gift, who, item: await openItem(who) };
        });

      it("records nothing for an answer that waited while another change was reported", async () => {
        const { gift, who, item } = await changedGift();

        const result = await race(
          (client) => otherReport(client, gift),
          (client) => close(client, who, item, "dismissed"),
        );

        expect(result.waited).toBe(true);
        expect(result.followed).toMatchObject(NOT_CURRENT);
        await inTx(db, async () => {
          await expect(openItem(who)).resolves.toMatchObject({ id: item.id });
          await expect(audits(gift)).resolves.toEqual([]);
        });
      });

      it("opens a new follow-up for a change that was reported while the last one was closed", async () => {
        const { gift, who, item } = await changedGift();

        const result = await race(
          (client) => close(client, who, item, "dismissed"),
          (client) => otherReport(client, gift),
        );

        expect(result.waited).toBe(true);
        await inTx(db, async () => {
          expect((await openItem(who)).id).not.toBe(item.id);
        });
      });

      it("records nothing when the provider confirms the stop at that moment", async () => {
        const { gift, who, item, confirmed } = await prepared().then(
          async (ready) => ({
            ...ready,
            confirmed: await committed(() =>
              prepareSubscriptionEvent(db, ready.gift, null, {
                status: "canceled",
                type: "customer.subscription.deleted",
              }),
            ),
          }),
        );

        const result = await race(confirmed, (client) =>
          close(client, who, item, "in_place"),
        );

        expect(result.won).toMatchObject({ status: "cancelled" });
        expect(result.waited).toBe(true);
        expect(outcomeOf(result.followed)).toMatchObject({
          outcome: "already_closed",
        });
        await inTx(db, async () => {
          await expect(audits(gift)).resolves.toEqual([]);
        });
      });

      async function ending<T>(client: Client, work: Promise<T>) {
        try {
          return await work;
        } finally {
          await client.query("COMMIT");
        }
      }

      it.each(["paid", "voided", "payment_failed"] as const)(
        "waits for the provider's report that the payment of a skipped date is %s",
        async (type) => {
          const { gift, who, item, reported, date } = await committed(
            async () => {
              const skipped = await skippableGift(db);
              const op = await skipOp(db, skipped);
              await endAttempts(db, op, UNKNOWN);
              const closer = await finance(skipped);

              const [asked] = await rowsOf(
                db,
                "SELECT req_params->>'occurrence_id' AS date FROM public.recurring_provider_ops WHERE id=$1",
                [op],
              );

              return {
                gift: skipped,
                who: closer,
                item: await openItem(closer),
                reported: await prepareInvoiceEvent(
                  db,
                  skipped,
                  type,
                  invoiceFor(skipped, skipped.next),
                ),
                date: readText(readRow(asked).date),
              };
            },
          );

          const provider = new Client({ connectionString: ADMIN_URL });
          await provider.connect();

          try {
            const reporter = await pidOf(provider);
            const closer = await pidOf(other);

            await db.query("BEGIN");
            await rowsOf(
              db,
              "SELECT 1 FROM public.recurring_occurrences WHERE id=$1 FOR UPDATE",
              [date],
            );
            await provider.query("BEGIN");
            await other.query("BEGIN");

            const reporting = ending(provider, reported(provider));

            await expect(blockedBy(db, reporter)).resolves.toBe(true);

            const closing = ending(other, close(other, who, item, "in_place"));

            await expect(blockedBy(db, closer)).resolves.toBe(true);
            await db.query("COMMIT");

            const [told, closed] = await Promise.allSettled([
              reporting,
              closing,
            ]);

            expect(told).toMatchObject({ status: "fulfilled" });
            expect(closed).toMatchObject({
              status: "fulfilled",
              value: { ok: true },
            });
          } finally {
            await db.query("ROLLBACK");
            await other.query("ROLLBACK");
            await provider.end();
          }

          await inTx(db, async () => {
            await expect(audits(gift)).resolves.toEqual([]);
            await expect(
              rowsOf(
                db,
                "SELECT status FROM public.mission_control_attention_items WHERE id=$1",
                [item.id],
              ),
            ).resolves.toEqual([{ status: "resolved" }]);
          });
        },
      );
    });

    it("finds tasks that were open before the migration, and its rollback removes only what it added", () =>
      inTx(db, async () => {
        const gift = await heldPayment();
        const who = await finance(gift);
        const { gift: stopping, who: stopper } = await parkedStop();
        const stop = await openItem(stopper);
        const { summary } = await openItem(who);

        const [opened] = await rowsOf(
          db,
          `UPDATE public.mission_control_tasks SET created_at=created_at-interval '40 days'
            WHERE tenant_id=$1 RETURNING created_at::text`,
          [gift.side.tenant],
        );

        const since = readText(readRow(opened).created_at);

        await rollBackQuarantinedRestart();
        await db.query(
          migrationBody(MIGRATION.replace("/2027", "/rollback_2027")),
        );
        await expect(readAttention(db, who)).resolves.toEqual([]);
        await expect(
          rowsOf(
            db,
            "SELECT status FROM public.mission_control_tasks WHERE tenant_id=$1",
            [gift.side.tenant],
          ),
        ).resolves.toEqual([{ status: "open" }]);
        await expect(openItem(stopper)).resolves.toEqual({
          ...stop,
          answers: [],
        });

        await db.query(migrationBody(MIGRATION));
        await expect(openItem(stopper)).resolves.toEqual(stop);
        await expect(openItem(who)).resolves.toMatchObject({
          summary,
          firstSeenAt: since,
          lastSeenAt: since,
        });
        await expect(stored(stopping)).resolves.toMatchObject({
          item: "open",
          task: "open",
        });
      }));
  },
);
