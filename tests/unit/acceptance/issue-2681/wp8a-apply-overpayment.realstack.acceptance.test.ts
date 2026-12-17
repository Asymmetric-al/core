import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  claim,
  enqueue,
  eventRow,
  inTx,
  lineIntake,
  moneyRows,
  paymentIntent,
  recordReference,
  report,
  seedTwoTenants,
  storeEvent,
  windowEndsIn,
  work,
} from "./wp8a-p2r2a-harness";
import { readRowId, readRows } from "./postgres-result";

const paths = [
  { name: "linked intent", match: "linked", effect: "succeeded" },
  { name: "parked request", match: "parked", effect: "succeeded" },
  {
    name: "sent request waiting to retry",
    match: "retry_wait",
    effect: "succeeded",
  },
  { name: "canceled linked intent", match: "linked", effect: "canceled" },
] as const;

type EventTerms = {
  extraCents: number;
  currency?: string;
  receivedDelta?: number;
};

const overpayment = {
  name: "one cent above the expected amount",
  extraCents: 1,
};

const wrongCurrency = {
  name: "currency eur for a usd intake",
  extraCents: 0,
  currency: "eur",
};

const linkedPaymentRefusals: (EventTerms & { name: string })[] = [
  overpayment,
  wrongCurrency,
  { name: "amount_received one cent short", extraCents: 0, receivedDelta: -1 },
  { name: "amount_received one cent over", extraCents: 0, receivedDelta: 1 },
];

async function paymentState(db: Client, tenant: string) {
  const { tasks, intakes: _intakes, ...payment } = await moneyRows(db, tenant);

  const { rows } = await db.query(
    `SELECT
       ARRAY(SELECT to_jsonb(d) FROM public.donations AS d
             WHERE d.tenant_id = $1 ORDER BY d.id) AS intakes,
       ARRAY(SELECT to_jsonb(r) FROM public.donation_saga_outbox AS r
             WHERE r.tenant_id = $1 ORDER BY r.id) AS requests,
       ARRAY(SELECT to_jsonb(g) FROM public.posted_gifts AS g
             WHERE g.tenant_id = $1 ORDER BY g.id) AS posted_gifts,
       ARRAY(SELECT to_jsonb(l) FROM public.posted_gift_lines AS l
             WHERE l.tenant_id = $1 ORDER BY l.id) AS posted_lines,
       ARRAY(SELECT to_jsonb(e) FROM public.posted_gift_entries AS e
             WHERE e.tenant_id = $1 ORDER BY e.id) AS ledger_entries,
       ARRAY(SELECT to_jsonb(balance) FROM (
               SELECT fund_id, missionary_id, currency, sum(effective_amount_cents) AS cents
                 FROM public.posted_gift_effective_lines
                WHERE tenant_id = $1
                GROUP BY fund_id, missionary_id, currency
                ORDER BY fund_id, missionary_id, currency
             ) AS balance) AS balances`,
    [tenant],
  );

  return { tasks, money: { ...payment, accounting: readRows(rows)[0] } };
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 payment event amount refusal (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function prepareEvent(
      path: (typeof paths)[number],
      { extraCents, currency = "usd", receivedDelta = 0 }: EventTerms,
    ) {
      const { A: side } = await seedTwoTenants(db);
      const intake = await lineIntake(db, side);
      const pi = paymentIntent();
      let expectedAmount = intake.amount;
      let metadata: { asym_operation: string; asym_intake: string } | undefined;
      let repairCaseId: unknown;

      const prepareRequest = async () => {
        const request = await enqueue(db, side, intake.donationId);

        if (!request.ok) {
          throw new Error(
            `enqueue refused: ${request.code} ${request.message}`,
          );
        }

        const operationId = readRowId(request.rows[0]);
        metadata = {
          asym_operation: operationId,
          asym_intake: intake.donationId,
        };
        await expect(claim(db, operationId)).resolves.toMatchObject({
          outcome: "claimed",
          attempt: 1,
        });
        await report(db, operationId, 1, {
          result: "unknown",
          retry_delay_seconds: 30,
          error_code: "stripe_timeout",
        });

        const park = async () => {
          await windowEndsIn(db, operationId, 60);
          const parked = await claim(db, operationId);
          expect(parked.outcome).toBe("parked");
          repairCaseId = parked.case_id;
          expect(repairCaseId).toBeTypeOf("string");
        };

        if (path.match === "parked") {
          await park();
        }

        const { rows } = await db.query<{ amount: string; status: string }>(
          "SELECT amount, status FROM public.donation_saga_outbox WHERE id = $1",
          [operationId],
        );

        expect(rows[0]?.status).toBe(path.match);

        if (path.match === "retry_wait") {
          expectedAmount = Number(rows[0]?.amount);
        }
      };

      await (path.match === "linked"
        ? recordReference(db, intake.donationId, pi)
        : prepareRequest());

      const event = await storeEvent(db, side, {
        type: `payment_intent.${path.effect}`,
        pi,
        amount: expectedAmount + extraCents,
        received:
          path.effect === "succeeded" ? intake.amount + receivedDelta : 0,
        currency,
        metadata,
      });

      return { intake, event, repairCaseId };
    }

    describe.each(paths)("$name", (path) => {
      const linkedRefusals =
        path.effect === "succeeded"
          ? linkedPaymentRefusals
          : [overpayment, wrongCurrency];

      const refusals = path.match === "linked" ? linkedRefusals : [overpayment];

      it.each(refusals)("refuses $name and leaves money unchanged", (refusal) =>
        inTx(db, async () => {
          const { intake, event } = await prepareEvent(path, refusal);
          const before = await paymentState(db, intake.side.tenant);

          const contradiction = {
            outcome: "contradiction",
            reason: "amount_mismatch",
          };

          await expect(
            work(db, event.id),
            `${refusal.name} must be refused as amount_mismatch`,
          ).resolves.toMatchObject(contradiction);
          await expect(eventRow(db, event.id)).resolves.toMatchObject({
            processing_status: "processed",
            processing_outcome: contradiction,
          });

          const after = await paymentState(db, intake.side.tenant);
          expect(
            after.money,
            "amount_mismatch must refuse the event without changing money or linking the payment intent",
          ).toEqual(before.money);

          const links = after.tasks.filter(
            (link) =>
              link.record_id === event.id &&
              link.relationship === "payment_contradiction",
          );

          expect(links).toHaveLength(1);
          expect(links[0]).toMatchObject({
            issue_type: "payment_contradiction",
            record_type: "stripe_connect_event",
            metadata: {
              reason: "amount_mismatch",
              donation_id: intake.donationId,
              payment_object_id: event.pi,
            },
          });
        }),
      );

      it("accepts the exact expected amount on the matching path", () =>
        inTx(db, async () => {
          const { intake, event, repairCaseId } = await prepareEvent(path, {
            extraCents: 0,
          });

          const result = await work(db, event.id);
          expect(result).toMatchObject({
            donation_id: intake.donationId,
            payment_object_id: event.pi,
            effect: path.effect,
          });

          const { gifts, observations } = await moneyRows(
            db,
            intake.side.tenant,
          );

          const parked = path.match === "parked";
          const status = path.effect === "succeeded" ? "completed" : "failed";
          expect(result).toMatchObject(
            parked
              ? { outcome: "case_evidence", case_id: repairCaseId }
              : { outcome: "applied", status },
          );

          const expectedObservations = [
            expect.objectContaining({
              event_id: event.id,
              effect_kind: path.effect,
            }),
          ];

          expect(observations).toHaveLength(parked ? 0 : 1);
          expect(observations).toEqual(parked ? [] : expectedObservations);

          const createsGift = path.effect === "succeeded" && !parked;

          const expectedGifts = [
            expect.objectContaining({
              donation_id: intake.donationId,
              amount: String(intake.amount),
            }),
          ];

          expect(gifts).toHaveLength(createsGift ? 1 : 0);
          expect(gifts).toEqual(createsGift ? expectedGifts : []);
        }));
    });
  },
);
