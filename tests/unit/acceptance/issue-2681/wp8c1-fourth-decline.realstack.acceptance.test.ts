import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  ageIntake,
  begin,
  begun,
  blockedBy,
  guestContact,
  inTx,
  launch,
  paymentIntent,
  pidOf,
  recordReference,
  rest2aWorld,
  role,
  said,
  storeEvent,
  twoSessions,
  work,
  type GiftRequest,
  type Outcome,
} from "./wp8a-rest2a-harness";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

type Side = Awaited<ReturnType<typeof rest2aWorld>>["A"];

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8c pull request 1, issue 2857 item 22 part 1: the fourth decline on one PaymentIntent closes the gift by the sweep's path (real stack, every test rolled back unless it says two sessions)",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());
    afterAll(() => db.end());

    const AMOUNT = 2000;

    async function openGift(client: pg.Client, side: Side, host: string) {
      const request: GiftRequest = {
        host,
        key: randomUUID(),
        lines: [{ fund: side.fund, amount: AMOUNT }],
        contact: guestContact(),
      };
      const started = begun(await begin(client, request));
      const pi = paymentIntent();
      await recordReference(client, started.donation_id, pi);
      return { request, donationId: started.donation_id, pi };
    }

    const decline = (side: Side, pi: string, created?: number) =>
      storeEvent(db, side, {
        type: "payment_intent.payment_failed",
        pi,
        amount: AMOUNT,
        ...(created === undefined ? {} : { created }),
      });

    async function intakeState(client: pg.Client, donationId: string) {
      await role(client, null);
      return (
        await client.query(
          "SELECT status, abandoned_by FROM public.donations WHERE id = $1",
          [donationId],
        )
      ).rows[0] as { status: string; abandoned_by: string | null };
    }

    async function cancels(client: pg.Client, donationId: string) {
      await role(client, null);
      return (
        await client.query(
          `SELECT id, idempotency_key, status, request_params
             FROM public.donation_saga_outbox
            WHERE donation_id = $1 AND request_kind = 'cancel_payment'`,
          [donationId],
        )
      ).rows as Array<{
        id: string;
        idempotency_key: string;
        status: string;
        request_params: Record<string, unknown>;
      }>;
    }

    async function stagedCount(client: pg.Client, donationId: string) {
      await role(client, null);
      return (
        await client.query(
          "SELECT count(*)::int AS n FROM public.staged_gifts WHERE donation_id = $1",
          [donationId],
        )
      ).rows[0].n as number;
    }

    it("the first three declines leave the gift open to retry; the fourth abandons it by the sweep's path with one cancel request and one audit row; the key's replay then answers closed", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        const gift = await openGift(db, w.A, w.hostsA.site);
        for (let n = 1; n <= 3; n += 1) {
          const e = await decline(w.A, gift.pi);
          expect(await work(db, e.id)).toMatchObject({
            effect: "payment_failed",
          });
          expect(await intakeState(db, gift.donationId)).toMatchObject({
            abandoned_by: null,
          });
          expect(await cancels(db, gift.donationId)).toEqual([]);
        }
        expect((await intakeState(db, gift.donationId)).status).toBe("failed");

        const fourth = await decline(w.A, gift.pi);
        const outcome = await work(db, fourth.id);
        expect(outcome).toMatchObject({
          outcome: "abandoned",
          reason: "fourth_decline",
          declines: 4,
          donation_id: gift.donationId,
          payment_object_id: gift.pi,
        });
        expect(await intakeState(db, gift.donationId)).toEqual({
          status: "abandoned",
          abandoned_by: "sweep",
        });
        const queued = await cancels(db, gift.donationId);
        expect(queued).toHaveLength(1);
        expect(queued[0]).toMatchObject({
          id: outcome.cancel_operation_id,
          idempotency_key: `gift:${gift.donationId}:cancel_payment`,
          status: "queued",
          request_params: {
            payment_intent: gift.pi,
            cancellation_reason: "abandoned",
          },
        });
        await role(db, null);
        const audits = (
          await db.query(
            `SELECT details FROM public.audit_logs
              WHERE resource_id = $1 AND action = 'donation_abandoned'`,
            [gift.donationId],
          )
        ).rows.map((r) => r.details as Record<string, unknown>);
        expect(audits).toEqual([
          expect.objectContaining({
            abandoned_by: "sweep",
            reason: "fourth_decline",
            cancel_operation_id: outcome.cancel_operation_id,
          }),
        ]);

        const replay = begun(await begin(db, gift.request)) as {
          outcome: string;
          gift_state?: string;
        };
        expect(replay).toMatchObject({
          outcome: "replayed",
          gift_state: "closed",
        });
      }));

    it("declines counted out of order and within one second still close the gift on the fourth", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        const gift = await openGift(db, w.A, w.hostsA.site);
        const second = 1_895_000_000;
        const answers: Outcome[] = [];
        for (const created of [second + 3, second, second, second + 1]) {
          const e = await decline(w.A, gift.pi, created);
          answers.push(await work(db, e.id));
        }
        expect(answers.slice(0, 3).map((a) => a.outcome)).not.toContain(
          "abandoned",
        );
        expect(answers[3]).toMatchObject({
          outcome: "abandoned",
          declines: 4,
        });
        expect(await cancels(db, gift.donationId)).toHaveLength(1);
      }));

    it("a success before the fourth decline keeps the gift paid and opens nothing; a success after the fourth recovers the gift and stages it once", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        const paidFirst = await openGift(db, w.A, w.hostsA.site);
        for (let n = 1; n <= 3; n += 1)
          await work(db, (await decline(w.A, paidFirst.pi)).id);
        await work(
          db,
          (
            await storeEvent(db, w.A, {
              type: "payment_intent.succeeded",
              pi: paidFirst.pi,
              amount: AMOUNT,
            })
          ).id,
        );
        const late = await work(db, (await decline(w.A, paidFirst.pi)).id);
        expect(late.outcome).not.toBe("abandoned");
        expect((await intakeState(db, paidFirst.donationId)).status).toBe(
          "completed",
        );
        expect(await cancels(db, paidFirst.donationId)).toEqual([]);
        expect(await stagedCount(db, paidFirst.donationId)).toBe(1);

        const closedFirst = await openGift(db, w.A, w.hostsA.site);
        for (let n = 1; n <= 4; n += 1)
          await work(db, (await decline(w.A, closedFirst.pi)).id);
        expect((await intakeState(db, closedFirst.donationId)).status).toBe(
          "abandoned",
        );
        await work(
          db,
          (
            await storeEvent(db, w.A, {
              type: "payment_intent.succeeded",
              pi: closedFirst.pi,
              amount: AMOUNT,
            })
          ).id,
        );
        expect((await intakeState(db, closedFirst.donationId)).status).toBe(
          "completed",
        );
        expect(await stagedCount(db, closedFirst.donationId)).toBe(1);
        expect(await cancels(db, closedFirst.donationId)).toHaveLength(1);
      }));

    async function guardSession(
      client: pg.Client,
      tenant: string,
      sql: string,
      params: unknown[],
    ) {
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE tenant_guard");
      await client.query("SELECT tenant_guard.enter($1::uuid)", [tenant]);
      return launch(client, sql, params);
    }

    const CORE = "SELECT tenant_guard.money_apply_payment_event($1::uuid) AS r";

    it("two sessions: the third and fourth declines applied at once close the gift once, with one cancel request", () =>
      twoSessions(db, ADMIN_URL, async (s1, s2, fx, hosts) => {
        await db.query("BEGIN");
        const gift = await openGift(db, fx.A, hosts.site);
        for (let n = 1; n <= 2; n += 1)
          await work(db, (await decline(fx.A, gift.pi)).id);
        const third = await decline(fx.A, gift.pi);
        const fourth = await decline(fx.A, gift.pi);
        await role(db, null);
        await db.query("COMMIT");

        const pid2 = await pidOf(s2);
        const first = await guardSession(s1, fx.A.tenant, CORE, [third.id]);
        const second = guardSession(s2, fx.A.tenant, CORE, [fourth.id]);
        const waited = await blockedBy(db, pid2);
        await s1.query("COMMIT");
        const answer = await second;
        await s2.query("COMMIT");
        expect({ waited, first: said(first), second: said(answer) }).toEqual({
          waited: true,
          first: "committed",
          second: "committed",
        });
        const outcomes = [first, answer].map((a) =>
          a.ok ? (a.rows[0]!.r as Outcome).outcome : "refused",
        );
        expect(outcomes.filter((o) => o === "abandoned")).toHaveLength(1);
        expect(await intakeState(db, gift.donationId)).toEqual({
          status: "abandoned",
          abandoned_by: "sweep",
        });
        expect(await cancels(db, gift.donationId)).toHaveLength(1);
      }));

    for (const order of ["sweep first", "decline first"] as const)
      it(`two sessions, ${order}: the unpaid sweep and the fourth decline close the gift once, with one cancel request`, () =>
        twoSessions(db, ADMIN_URL, async (s1, s2, fx, hosts) => {
          await db.query("BEGIN");
          const gift = await openGift(db, fx.A, hosts.site);
          for (let n = 1; n <= 3; n += 1)
            await work(db, (await decline(fx.A, gift.pi)).id);
          const fourth = await decline(fx.A, gift.pi);
          await ageIntake(db, gift.donationId, 8);
          await role(db, null);
          await db.query("COMMIT");

          const sweep = [
            "SELECT tenant_guard.abandon_unpaid_intake($1::uuid, $2::uuid) AS r",
            [fx.A.tenant, gift.donationId],
          ] as const;
          const core = [CORE, [fourth.id]] as const;
          const [firstWork, secondWork] =
            order === "sweep first" ? [sweep, core] : [core, sweep];
          const pid2 = await pidOf(s2);
          const first = await guardSession(s1, fx.A.tenant, firstWork[0], [
            ...firstWork[1],
          ]);
          const second = guardSession(s2, fx.A.tenant, secondWork[0], [
            ...secondWork[1],
          ]);
          const waited = await blockedBy(db, pid2);
          await s1.query("COMMIT");
          const answer = await second;
          await s2.query("COMMIT");
          expect({ waited, first: said(first), second: said(answer) }).toEqual({
            waited: true,
            first: "committed",
            second: "committed",
          });
          expect(await intakeState(db, gift.donationId)).toEqual({
            status: "abandoned",
            abandoned_by: "sweep",
          });
          expect(await cancels(db, gift.donationId)).toHaveLength(1);
          expect(await stagedCount(db, gift.donationId)).toBe(0);
        }));
  },
);
