import { randomUUID } from "node:crypto";

import type { Database } from "@asym/database/types";
import { createClient } from "@supabase/supabase-js";
import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";

import { listContributionNeedsAttention } from "../../../../packages/api/src/admin/mission-control-tasks/store";
import type { MoneyScheduleRpc } from "../../../../packages/api/src/donate/money-schedule";
import type { RecurringProviderAnswer } from "../../../../packages/api/src/donate/recurring-contract";
import { runRecurringOperation } from "../../../../packages/api/src/donate/recurring-operations/run";
import { createStripeRecurringAdapter } from "../../../../packages/api/src/donate/recurring-operations/stripe-adapter";
import { subscriptionApplyArgs } from "../../../../packages/api/src/stripe/payment-event-types";
import { isObject } from "../../helpers/workflow-values";
import { migrationBody } from "../issue-2674/harness";
import { readInteger, readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  claimEvent,
  endClean,
  inTx,
  outcomeOf,
  requiredFixture,
  staff,
  storeEvent,
} from "../issue-2681/wp8a-rest1-harness";
import type { Staff } from "../issue-2681/wp8a-rest1-harness";
import {
  asService,
  claim,
  invoiceEvent,
  invoiceFor,
  lastAttempt,
  makeDue,
  operation,
  report,
  rowsOf,
  skipOp,
  skippableGift,
} from "./al813-skip-harness";
import type { Gift } from "./al813-skip-harness";

const MIGRATION =
  "supabase/migrations/20270355010000_al2671_unconfirmed_monthly_requests.sql";

const ISSUE = "recurring_request_unconfirmed";

const UNKNOWN = {
  result: "unknown",
  errorCode: "stripe_unconfirmed",
} as const;

const NOT_PERFORMED = {
  result: "not_performed",
  errorCode: "setup_unavailable",
} as const;

const STOP =
  "A donor or staff member asked to stop a monthly gift, but the payment provider has not confirmed the stop. The donor may still be charged. Retry the stop in Contributions. If it cannot be retried there, cancel the subscription with the payment provider.";

const day = new Intl.DateTimeFormat("en-US", {
  dateStyle: "long",
  timeZone: "UTC",
});

const named = (sentence: string, gift: Gift) =>
  `${sentence} Commitment ${gift.group}.`;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2671 staff are told of a monthly gift request the provider never confirmed",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    afterAll(() => endClean(db));

    async function read(who: Staff) {
      const sessionClient = createClient<Database>(
        "http://127.0.0.1",
        "fixture",
        {
          accessToken: async () => null,
          global: {
            fetch: async (url) => {
              const asked = new URL(new Request(url).url);

              if (
                !asked.pathname.endsWith("/mission_control_attention_items") ||
                asked.searchParams.get("issue_type") ===
                  "eq.receipt_answer_missing"
              ) {
                return Response.json([]);
              }

              const result = await asCaller(
                db,
                who,
                `SELECT id, task_id, issue_type, urgency, status, summary, dedupe_key,
                        first_seen_at::text, last_seen_at::text, details
                   FROM public.mission_control_attention_items
                  WHERE tenant_id=$1 AND status='open'`,
                [who.tenant],
              );

              expect(result.ok, result.message).toBe(true);

              return Response.json(result.rows);
            },
          },
        },
      );

      return (
        await listContributionNeedsAttention({
          sessionClient,
          tenantId: who.tenant,
        })
      ).items;
    }

    const tasks = (gift: Gift) =>
      rowsOf(
        db,
        `SELECT t.id, t.status, t.urgency, t.title, t.description, l.record_type, l.record_id
           FROM public.mission_control_tasks AS t
           LEFT JOIN public.mission_control_task_links AS l ON l.task_id=t.id
          WHERE t.tenant_id=$1 AND t.issue_type=$2 ORDER BY t.created_at, t.id`,
        [gift.side.tenant, ISSUE],
      );

    const rpc: MoneyScheduleRpc = async (fn, args) => {
      const names = Object.keys(args).map((arg, i) => `${arg} => $${i + 1}`);

      const answer = await asService(
        db,
        `SELECT public.${fn}(${names.join(", ")}) AS r`,
        Object.values(args).map((value) =>
          isObject(value) ? JSON.stringify(value) : value,
        ),
      );

      return answer.ok
        ? { data: answer.rows[0]?.r ?? null, error: null }
        : {
            data: null,
            error: { code: answer.code, message: answer.message ?? "" },
          };
    };

    async function revisionOf(gift: Gift) {
      const [row] = await rowsOf(
        db,
        "SELECT commitment_revision AS revision FROM public.recurring_groups WHERE id=$1",
        [gift.group],
      );

      return readInteger(readRow(row).revision);
    }

    async function donorStops(gift: Gift, revision = 1) {
      return readText(
        outcomeOf(
          await asCaller(
            db,
            gift.donor,
            "SELECT public.cancel_recurring($1,$2,$3,$4) AS r",
            [gift.side.tenant, gift.group, revision, randomUUID()],
          ),
        ).op_id,
      );
    }

    async function staffStops(who: Staff, gift: Gift, revision = 1) {
      return outcomeOf(
        await asCaller(
          db,
          who,
          "SELECT public.cancel_recurring_staff($1,$2,$3,$4,$5) AS r",
          [
            who.tenant,
            gift.group,
            "Requested by phone",
            revision,
            randomUUID(),
          ],
        ),
      );
    }

    async function changeAmount(gift: Gift, line: number, revision = 1) {
      return readText(
        outcomeOf(
          await asCaller(
            db,
            gift.donor,
            "SELECT public.change_recurring_amount($1,$2,$3,$4,$5,$6,$7) AS r",
            [
              gift.side.tenant,
              gift.group,
              requiredFixture(gift.lines[line]).id,
              5000 + revision,
              0,
              revision,
              randomUUID(),
            ],
          ),
        ).op_id,
      );
    }

    async function changeCard(gift: Gift) {
      const setup = readText(
        outcomeOf(
          await asCaller(
            db,
            gift.donor,
            "SELECT public.prepare_recurring_pm_setup($1,$2,$3) AS r",
            [gift.side.tenant, gift.group, 1],
          ),
        ).setup_id,
      );

      outcomeOf(
        await asCaller(
          db,
          gift.donor,
          "SELECT public.attach_recurring_setup($1,$2,$3) AS r",
          [gift.side.tenant, setup, "seti_Unconfirmed"],
        ),
      );

      return readText(
        outcomeOf(
          await asCaller(
            db,
            gift.donor,
            "SELECT public.set_recurring_pm($1,$2,$3,$4,$5,$6,$7) AS r",
            [
              gift.side.tenant,
              gift.group,
              setup,
              "pm_Replacement",
              JSON.stringify({
                brand: "visa",
                last4: "4242",
                exp_month: 5,
                exp_year: 2031,
                setup_intent_id: "seti_Unconfirmed",
              }),
              1,
              randomUUID(),
            ],
          ),
        ).op_id,
      );
    }

    async function startRequest(gift: Gift) {
      await rowsOf(
        db,
        "UPDATE public.recurring_execution_legs SET sub_id=NULL, p_status=NULL WHERE id=$1",
        [gift.leg],
      );

      const [row] = await rowsOf(
        db,
        `INSERT INTO public.recurring_provider_ops
          (tenant_id,group_id,cohort_id,cohort_seq,binding_id,provider_account_id,livemode,request_kind,
           idem_key,req_params,req_digest,status,attempts,max_attempts,next_at,unknown_out)
         VALUES ($1,$2,$3,1,$4,$5,false,'create_subscription','rec:'||$2::uuid||':create','{}',repeat('c',64),
                 'queued',0,8,now(),false) RETURNING id`,
        [
          gift.side.tenant,
          gift.group,
          gift.cohort,
          gift.side.binding,
          gift.side.account,
        ],
      );

      return readText(readRow(row).id);
    }

    async function failedPayment(gift: Gift) {
      const invoice = invoiceFor(gift, gift.next);
      await invoiceEvent(db, gift, "payment_failed", invoice);

      const [row] = await rowsOf(
        db,
        "SELECT id FROM public.recurring_provider_ops WHERE cohort_id=$1 AND request_kind='disable_invoice_auto_advance'",
        [gift.cohort],
      );

      return { invoice, op: readText(readRow(row).id) };
    }

    async function endAttempts(op: string, answer: RecurringProviderAnswer) {
      await lastAttempt(db, op, false);
      const claimed = await claim(db, op);

      return await report(db, op, readInteger(claimed.attempt), answer);
    }

    async function stopThatStripeRefuses(gift: Gift, op: string) {
      const fetched = vi.fn<typeof fetch>(async () =>
        Response.json(
          { error: { type: "invalid_request_error", message: "Refused key" } },
          { status: 401 },
        ),
      );

      vi.stubGlobal("fetch", fetched);

      const adapter = createStripeRecurringAdapter({
        secretKey: "sk_test_provider_fake",
      });

      const send = () => runRecurringOperation({ rpc, adapter, opId: op });

      for (let attempt = 1; attempt < 8; attempt += 1) {
        await expect(send()).resolves.toMatchObject({ outcome: "retry_wait" });
        await makeDue(db, op);
      }

      await expect(tasks(gift)).resolves.not.toContainEqual(
        expect.objectContaining({ status: "open" }),
      );
      await expect(send()).resolves.toMatchObject({ outcome: "parked" });
      expect(fetched).toHaveBeenCalledTimes(8);
      await expect(send()).resolves.toMatchObject({ outcome: "not_due" });
      vi.unstubAllGlobals();
    }

    async function parkedStop() {
      const gift = await skippableGift(db);
      const finance = await staff(db, gift.side, "finance");
      const op = await donorStops(gift);
      await endAttempts(op, UNKNOWN);

      return { gift, finance, op };
    }

    const disconnect = (gift: Gift) =>
      rowsOf(
        db,
        "UPDATE public.payment_account_bindings SET status='disconnected', disconnected_at=now() WHERE id=$1",
        [gift.side.binding],
      );

    it("opens one task for a donor's stop that Stripe answers 401 eight times, for the staff who can act on it", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const other = await skippableGift(db);
        const op = await donorStops(gift);
        await stopThatStripeRefuses(gift, op);

        const [task, ...more] = await tasks(gift);
        expect(more).toEqual([]);
        expect(task).toMatchObject({
          status: "open",
          urgency: "high",
          description: named(STOP, gift),
          record_type: "recurring_provider_op",
          record_id: op,
        });
        await expect(tasks(other)).resolves.toEqual([]);

        const items = await read(await staff(db, gift.side, "finance"));
        expect(items).toEqual([
          expect.objectContaining({
            taskId: readRow(task).id,
            issueType: ISSUE,
            issueLabel: "Monthly gift request",
            urgency: "high",
            summary: named(STOP, gift),
            destination: "stopping_monthly_gifts",
            contributionId: null,
            donorId: null,
          }),
        ]);
        expect(JSON.stringify([items, task])).not.toMatch(
          /Ruth|Example|Linked Party|Existing Donor|acct_|sub_|cus_/,
        );

        await expect(
          read(await staff(db, gift.side, "member_care")),
        ).resolves.toEqual([]);
        await expect(
          read(await staff(db, gift.other, "finance")),
        ).resolves.toEqual([]);
      }));

    it.each<
      [
        string,
        (gift: Gift) => Promise<string>,
        "unknown" | "not_performed",
        string,
        string,
      ]
    >([
      [
        "a stop",
        (gift) => donorStops(gift),
        "unknown",
        "stripe_unconfirmed",
        "parked",
      ],
      [
        "a card change whose check was refused",
        changeCard,
        "not_performed",
        "setup_unavailable",
        "dead_letter",
      ],
      [
        "a skip whose reading was refused",
        (gift) => skipOp(db, gift),
        "not_performed",
        "subscription_unread",
        "dead_letter",
      ],
    ])(
      "ends %s for our key exactly as it did before the key was named, at its first and its last attempt; only the stored code differs (AL-2671 FR-149)",
      (_name, ask, result, before, lastStatus) =>
        inTx(db, async () => {
          const stateOf = async (op: string) =>
            readRow(
              (
                await rowsOf(
                  db,
                  `SELECT status, attempts, unknown_out, max_attempts,
                          CASE WHEN status='retry_wait' THEN (next_at-updated_at)::text END AS wait,
                          lease_at IS NULL AS free, park_reason, obj_id, last_error
                     FROM public.recurring_provider_ops WHERE id=$1`,
                  [op],
                )
              )[0],
            );

          const ending = async (errorCode: string) => {
            const gift = await skippableGift(db);
            const op = await ask(gift);
            const claimed = await claim(db, op);
            await report(db, op, readInteger(claimed.attempt), {
              result,
              errorCode,
            });
            const first = await stateOf(op);
            await makeDue(db, op);
            await endAttempts(op, { result, errorCode });
            const last = await stateOf(op);

            expect([first.last_error, last.last_error]).toEqual([
              errorCode,
              errorCode,
            ]);

            return {
              first: { ...first, last_error: null },
              last: { ...last, last_error: null },
              told: (await tasks(gift)).map(({ status, urgency }) => ({
                status,
                urgency,
              })),
            };
          };

          const named401 = await ending("stripe_authentication");

          expect(named401).toEqual(await ending(before));
          expect(named401).toMatchObject({
            first: { status: "retry_wait", attempts: 1, wait: "00:00:30" },
            last: {
              status: lastStatus,
              unknown_out: result === "unknown",
            },
            told: [{ status: "open" }],
          });
        }),
    );

    it("tells staff of a stop that Stripe refuses for the card", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const op = await donorStops(gift);
        await expect(
          endAttempts(op, {
            result: "refused",
            errorCode: "stripe_card_error",
          }),
        ).resolves.toMatchObject({ outcome: "refused" });
        await expect(tasks(gift)).resolves.toMatchObject([
          { status: "open", description: named(STOP, gift), record_id: op },
        ]);
        await expect(
          read(await staff(db, gift.side, "finance")),
        ).resolves.toMatchObject([
          {
            summary: named(STOP, gift),
            destination: "stopping_monthly_gifts",
          },
        ]);
      }));

    it("closes the task when staff retry the stop, and reopens the same one when that fails too", () =>
      inTx(db, async () => {
        const { gift, finance, op } = await parkedStop();
        const [first] = await tasks(gift);

        await expect(staffStops(finance, gift, 2)).resolves.toMatchObject({
          outcome: "already_stopping",
          op_id: op,
        });
        await expect(read(finance)).resolves.toEqual([]);
        await expect(tasks(gift)).resolves.toMatchObject([
          { id: readRow(first).id, status: "completed" },
        ]);

        await stopThatStripeRefuses(gift, op);
        await expect(tasks(gift)).resolves.toMatchObject([
          { id: readRow(first).id, status: "open" },
        ]);
        await expect(read(finance)).resolves.toHaveLength(1);

        await staffStops(finance, gift, 2);
        const claimed = await claim(db, op);

        await expect(
          report(db, op, readInteger(claimed.attempt), {
            result: "succeeded",
            providerObjectId: gift.sub,
            status: "canceled",
          }),
        ).resolves.toMatchObject({ outcome: "linked" });
        await expect(read(finance)).resolves.toEqual([]);
        await expect(tasks(gift)).resolves.toMatchObject([
          { status: "completed" },
        ]);
      }));

    it("keeps a dismissal when the same stop fails again", () =>
      inTx(db, async () => {
        const { gift, finance, op } = await parkedStop();
        await rowsOf(
          db,
          "UPDATE public.mission_control_attention_items SET status='dismissed', dismissed_at=now() WHERE tenant_id=$1",
          [gift.side.tenant],
        );
        await staffStops(finance, gift, 2);
        await endAttempts(op, UNKNOWN);
        await expect(read(finance)).resolves.toEqual([]);
        await expect(tasks(gift)).resolves.toHaveLength(1);
      }));

    it("closes the task when Stripe reports the subscription cancelled while the stop is parked", () =>
      inTx(db, async () => {
        const { gift, finance, op } = await parkedStop();

        const stored = await storeEvent(db, gift.side, {
          type: "customer.subscription.deleted",
          payload: (event) => ({
            ...event,
            data: {
              object: {
                id: gift.sub,
                object: "subscription",
                status: "canceled",
                customer: gift.customer,
                livemode: false,
                cancellation_details: { reason: "cancellation_requested" },
              },
            },
          }),
        });

        const claimed = await claimEvent(db, stored.id);

        const args = subscriptionApplyArgs(
          stored.id,
          readInteger(claimed.attempt),
        );

        await expect(
          rpc("apply_subscription_state", args),
        ).resolves.toMatchObject({ data: { status: "cancelled" } });
        await expect(operation(db, op)).resolves.toMatchObject({
          status: "parked",
        });
        await expect(read(finance)).resolves.toEqual([]);
        await expect(tasks(gift)).resolves.toMatchObject([
          { status: "completed" },
        ]);
      }));

    it.each<
      [
        string,
        (gift: Gift) => Promise<string>,
        RecurringProviderAnswer,
        (gift: Gift) => string,
        number,
      ]
    >([
      [
        "an unconfirmed amount change",
        (gift) => changeAmount(gift, 0),
        UNKNOWN,
        () =>
          "The payment provider has not confirmed an amount change for a monthly gift. The donor may be charged the old or the new amount. Check the subscription with the payment provider.",
        0,
      ],
      [
        "an amount change that was not made",
        (gift) => changeAmount(gift, 0),
        NOT_PERFORMED,
        () =>
          "An amount change for a monthly gift was not made. The donor will be charged the last confirmed amount. Contact the donor, who can make the change again.",
        0,
      ],
      [
        "an unconfirmed card change",
        changeCard,
        UNKNOWN,
        () =>
          "The payment provider has not confirmed a card change for a monthly gift. The next payment may use the previous card. Check the subscription with the payment provider.",
        0,
      ],
      [
        "a card change that was not made",
        changeCard,
        NOT_PERFORMED,
        () =>
          "A card change for a monthly gift was not made. The previous card is still in use. Contact the donor, who can make the change again.",
        0,
      ],
      [
        "an unconfirmed skip",
        (gift) => skipOp(db, gift),
        UNKNOWN,
        (gift) =>
          `The payment provider has not confirmed that a monthly gift will be skipped on ${day.format(new Date(gift.next))}. The donor may still be charged for that date. Check the subscription with the payment provider.`,
        0,
      ],
      [
        "a skip that was not made",
        (gift) => skipOp(db, gift),
        NOT_PERFORMED,
        (gift) =>
          `A donor asked to skip a monthly gift on ${day.format(new Date(gift.next))}, but the skip was not made. The donor may still be charged for that date. Contact the donor, who can ask again before then.`,
        0,
      ],
      [
        "an unconfirmed retry stop for a failed payment",
        async (gift) => (await failedPayment(gift)).op,
        UNKNOWN,
        () =>
          "A monthly payment failed, and the payment provider has not confirmed that it will not collect it again by itself. The donor may be charged later without notice. Check the invoice with the payment provider.",
        1,
      ],
    ])("tells staff of %s", (_name, ask, answer, sentence, leftAfterStop) =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const finance = await staff(db, gift.side, "finance");
        const op = await ask(gift);
        await expect(endAttempts(op, answer)).resolves.toMatchObject({
          outcome: answer.result === "unknown" ? "parked" : "dead_letter",
        });
        await expect(read(finance)).resolves.toEqual([
          expect.objectContaining({
            issueType: ISSUE,
            summary: named(sentence(gift), gift),
            destination: "monthly_gifts",
          }),
        ]);
        await expect(tasks(gift)).resolves.toHaveLength(1);

        await donorStops(gift, await revisionOf(gift));
        await expect(read(finance)).resolves.toHaveLength(leftAfterStop);
      }),
    );

    it.each([
      [
        "unconfirmed",
        UNKNOWN,
        "The payment provider has not confirmed the start of a monthly gift. The donor may be charged for a gift that Core still shows as starting. Check the subscription with the payment provider.",
      ],
      [
        "not made",
        NOT_PERFORMED,
        "A monthly gift did not start, because the request to the payment provider was not made. Contact the donor, who can start the gift again.",
      ],
      ["refused for the card", null, null],
    ] as const)(
      "tells staff of a start that is %s only when the donor cannot act on it",
      (_name, answer, sentence) =>
        inTx(db, async () => {
          const gift = await skippableGift(db, { status: "pending" });
          const finance = await staff(db, gift.side, "finance");
          const op = await startRequest(gift);

          await endAttempts(
            op,
            answer ?? { result: "refused", errorCode: "stripe_card_error" },
          );

          const shown = await read(finance);
          expect(shown.map((item) => item.summary)).toEqual(
            sentence === null ? [] : [named(sentence, gift)],
          );
        }),
    );

    it("opens nothing for a request that is retried, confirmed, refused for the card or abandoned by a stop", () =>
      inTx(db, async () => {
        const retried = await skippableGift(db);
        const waiting = await changeAmount(retried, 0);
        const claimed = await claim(db, waiting);
        await expect(
          report(db, waiting, readInteger(claimed.attempt), UNKNOWN),
        ).resolves.toMatchObject({ outcome: "retry_wait" });

        const confirmed = await skippableGift(db);
        await expect(
          endAttempts(await skipOp(db, confirmed), {
            result: "succeeded",
            providerObjectId: confirmed.sub,
            status: "active",
          }),
        ).resolves.toMatchObject({ outcome: "linked" });

        const refused = await skippableGift(db);
        await expect(
          endAttempts(await changeCard(refused), {
            result: "refused",
            errorCode: "stripe_card_error",
          }),
        ).resolves.toMatchObject({ outcome: "refused" });

        const superseded = await skippableGift(db);
        const change = await changeAmount(superseded, 0);
        const stop = await donorStops(superseded, 2);
        await claim(db, stop);
        await expect(operation(db, change)).resolves.toMatchObject({
          status: "abandoned",
        });

        for (const gift of [retried, confirmed, refused, superseded]) {
          await expect(tasks(gift)).resolves.toEqual([]);
        }
      }));

    it("ends an amount task when the donor changes that line again, not when another line changes", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const finance = await staff(db, gift.side, "finance");
        await endAttempts(await changeAmount(gift, 0), NOT_PERFORMED);

        const sibling = await changeAmount(gift, 1, 2);
        await expect(read(finance)).resolves.toHaveLength(1);
        await endAttempts(sibling, NOT_PERFORMED);
        await expect(read(finance)).resolves.toHaveLength(2);

        await changeAmount(gift, 0, 3);
        await expect(read(finance)).resolves.toHaveLength(1);
        await donorStops(gift, 4);
        await expect(read(finance)).resolves.toEqual([]);
        await expect(tasks(gift)).resolves.toMatchObject([
          { status: "completed" },
          { status: "completed" },
        ]);
      }));

    it("ends a skip task once the invoice of that date is settled", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const finance = await staff(db, gift.side, "finance");
        await endAttempts(await skipOp(db, gift), NOT_PERFORMED);

        const invoice = invoiceFor(gift, gift.next);
        await invoiceEvent(db, gift, "created", invoice);
        await expect(read(finance)).resolves.toHaveLength(1);
        await invoiceEvent(db, gift, "paid", invoice);
        await expect(read(finance)).resolves.toEqual([]);
      }));

    it("ends the task for a failed payment once that payment is settled", () =>
      inTx(db, async () => {
        const gift = await skippableGift(db);
        const finance = await staff(db, gift.side, "finance");
        const { invoice, op } = await failedPayment(gift);
        await endAttempts(op, UNKNOWN);
        await expect(read(finance)).resolves.toHaveLength(1);
        await invoiceEvent(db, gift, "paid", invoice);
        await expect(read(finance)).resolves.toEqual([]);
      }));

    it("leaves other requests of a disconnected account to the account's own task, and still tells of a stop", () =>
      inTx(db, async () => {
        const changing = await skippableGift(db);
        const change = await changeAmount(changing, 0);
        await disconnect(changing);
        await expect(operation(db, change)).resolves.toMatchObject({
          status: "parked",
        });
        await expect(tasks(changing)).resolves.toEqual([]);

        const stopping = await skippableGift(db);
        await donorStops(stopping);
        await disconnect(stopping);

        const recorded = await skippableGift(db);
        await disconnect(recorded);
        const finance = await staff(db, recorded.side, "finance");
        await expect(staffStops(finance, recorded)).resolves.toMatchObject({
          outcome: "stop_recorded",
        });

        for (const gift of [stopping, recorded]) {
          await expect(
            read(await staff(db, gift.side, "finance")),
          ).resolves.toEqual([
            expect.objectContaining({ summary: named(STOP, gift) }),
          ]);
          await expect(tasks(gift)).resolves.toHaveLength(1);
        }
      }));

    it("finds requests that ended before the migration, and its rollback removes only what it added", () =>
      inTx(db, async () => {
        const { gift, finance } = await parkedStop();

        const before = await operation(
          db,
          readText((await tasks(gift))[0]?.record_id),
        );

        await db.query(
          migrationBody(MIGRATION.replace("/2027", "/rollback_2027")),
        );
        await expect(read(finance)).resolves.toEqual([]);
        await expect(tasks(gift)).resolves.toEqual([]);

        await db.query(migrationBody(MIGRATION));
        await expect(read(finance)).resolves.toEqual([
          expect.objectContaining({ summary: named(STOP, gift) }),
        ]);
        await expect(
          operation(db, readText((await tasks(gift))[0]?.record_id)),
        ).resolves.toEqual(before);
      }));
  },
);
