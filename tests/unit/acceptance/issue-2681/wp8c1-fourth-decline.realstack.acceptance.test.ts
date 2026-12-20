import { randomUUID } from "node:crypto";

import { Client } from "pg";
import {
  afterAll,
  assert,
  beforeAll,
  describe,
  expect,
  it,
  test,
} from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  accountClosedEvent,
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
} from "./wp8a-rest2a-harness";
import type { GiftRequest, Outcome } from "./wp8a-rest2a-harness";
import { attempt, claim, report } from "./wp8a-p2r1a-harness";
import {
  readRowId,
  readCommand,
  readInteger,
  readRow,
  readText,
} from "./postgres-result";
import type { Tables } from "@asym/database/types";

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new TypeError("Missing required fixture value");
  }

  return value;
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

type Side = Awaited<ReturnType<typeof rest2aWorld>>["A"];

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8c pull request 1, issue 2857 item 22 part 1: the fourth decline on one PaymentIntent closes the gift by the sweep's path (real stack, every test rolled back unless it says two sessions)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const AMOUNT = 2000;

    async function openGift(client: Client, side: Side, host: string) {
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

    const decline = (side: Side, pi: string, created?: number) => {
      const event = {
        type: "payment_intent.payment_failed",
        pi,
        amount: AMOUNT,
      };

      return storeEvent(
        db,
        side,
        created === undefined ? event : { ...event, created },
      );
    };

    async function intakeState(client: Client, donationId: string) {
      await role(client, null);

      return must(
        (
          await client.query<{ status: string; abandoned_by: string | null }>(
            "SELECT status, abandoned_by FROM public.donations WHERE id = $1",
            [donationId],
          )
        ).rows[0],
      );
    }

    async function cancels(client: Client, donationId: string) {
      await role(client, null);

      return (
        await client.query<
          Pick<
            Tables<"donation_saga_outbox">,
            "id" | "idempotency_key" | "status" | "request_params"
          >
        >(
          `SELECT id, idempotency_key, status, request_params
             FROM public.donation_saga_outbox
            WHERE donation_id = $1 AND request_kind = 'cancel_payment'`,
          [donationId],
        )
      ).rows;
    }

    async function stagedCount(client: Client, donationId: string) {
      await role(client, null);

      return readInteger(
        readRow(
          (
            await client.query(
              "SELECT count(*)::int AS n FROM public.staged_gifts WHERE donation_id = $1",
              [donationId],
            )
          ).rows[0],
        ).n,
      );
    }

    it("the first three declines leave the gift open to retry; the fourth abandons it by the sweep's path with one cancel request and one audit row; the key's replay then answers unconfirmed while the cancel is not confirmed (second addendum A10)", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        const gift = await openGift(db, w.A, w.hostsA.site);

        for (let n = 1; n <= 3; n += 1) {
          const e = await decline(w.A, gift.pi);
          await expect(work(db, e.id)).resolves.toMatchObject({
            effect: "payment_failed",
          });
          await expect(intakeState(db, gift.donationId)).resolves.toMatchObject(
            {
              abandoned_by: null,
            },
          );
          await expect(cancels(db, gift.donationId)).resolves.toEqual([]);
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
        await expect(intakeState(db, gift.donationId)).resolves.toEqual({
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
          await db.query<Pick<Tables<"audit_logs">, "details">>(
            `SELECT details FROM public.audit_logs
              WHERE resource_id = $1 AND action = 'donation_abandoned'`,
            [gift.donationId],
          )
        ).rows.map((r) => r.details);

        expect(audits).toEqual([
          expect.objectContaining({
            abandoned_by: "sweep",
            reason: "fourth_decline",
            cancel_operation_id: outcome.cancel_operation_id,
          }),
        ]);

        const repeatedIntake = begun(await begin(db, gift.request));

        expect(repeatedIntake).toMatchObject({
          outcome: "replayed",
          gift_state: "unconfirmed",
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
        await expect(cancels(db, gift.donationId)).resolves.toHaveLength(1);
      }));

    it("a success before the fourth decline keeps the gift paid and opens nothing; a success after the fourth recovers the gift and stages it once", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        const paidFirst = await openGift(db, w.A, w.hostsA.site);

        for (let n = 1; n <= 3; n += 1) {
          await work(db, (await decline(w.A, paidFirst.pi)).id);
        }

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
        await expect(cancels(db, paidFirst.donationId)).resolves.toEqual([]);
        await expect(stagedCount(db, paidFirst.donationId)).resolves.toBe(1);

        const closedFirst = await openGift(db, w.A, w.hostsA.site);

        for (let n = 1; n <= 4; n += 1) {
          await work(db, (await decline(w.A, closedFirst.pi)).id);
        }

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
        await expect(stagedCount(db, closedFirst.donationId)).resolves.toBe(1);
        await expect(cancels(db, closedFirst.donationId)).resolves.toHaveLength(
          1,
        );
      }));

    async function guardSession(
      client: Client,
      tenant: string,
      sql: string,
      params: unknown[],
    ) {
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE tenant_guard");
      await client.query("SELECT tenant_guard.enter($1::uuid)", [tenant]);

      return await launch(client, sql, params);
    }

    const CORE = "SELECT tenant_guard.money_apply_payment_event($1::uuid) AS r";

    it("two sessions: the third and fourth declines applied at once close the gift once, with one cancel request", () =>
      twoSessions(db, ADMIN_URL, async (s1, s2, fx, hosts) => {
        await db.query("BEGIN");
        const gift = await openGift(db, fx.A, hosts.site);

        for (let n = 1; n <= 2; n += 1) {
          await work(db, (await decline(fx.A, gift.pi)).id);
        }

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
          a.ok ? readCommand(a.rows[0]).outcome : "refused",
        );

        expect(outcomes.filter((o) => o === "abandoned")).toHaveLength(1);
        await expect(intakeState(db, gift.donationId)).resolves.toEqual({
          status: "abandoned",
          abandoned_by: "sweep",
        });
        await expect(cancels(db, gift.donationId)).resolves.toHaveLength(1);
      }));

    it.each(["sweep first", "decline first"] as const)(
      "two sessions, %s: the unpaid sweep and the fourth decline close the gift once, with one cancel request",
      (order) =>
        twoSessions(db, ADMIN_URL, async (s1, s2, fx, hosts) => {
          await db.query("BEGIN");
          const gift = await openGift(db, fx.A, hosts.site);

          for (let n = 1; n <= 3; n += 1) {
            await work(db, (await decline(fx.A, gift.pi)).id);
          }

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

          const own = (a: typeof first) =>
            a.ok ? readCommand(a.rows[0]) : null;

          const [swept, declined] =
            order === "sweep first"
              ? [own(first), own(answer)]
              : [own(answer), own(first)];

          const expectDeclineWon = () => {
            expect(declined).toMatchObject({
              outcome: "abandoned",
              reason: "fourth_decline",
            });
            expect(swept?.outcome).not.toBe("abandoned");
          };

          const expectSweepWon = () => {
            expect(swept).toMatchObject({ outcome: "abandoned" });
            expect(declined?.outcome).not.toBe("abandoned");
          };

          if (order === "decline first") {
            expectDeclineWon();
          } else {
            expectSweepWon();
          }

          await expect(intakeState(db, gift.donationId)).resolves.toEqual({
            status: "abandoned",
            abandoned_by: "sweep",
          });
          await expect(cancels(db, gift.donationId)).resolves.toHaveLength(1);
          await expect(stagedCount(db, gift.donationId)).resolves.toBe(0);
        }),
    );

    it.each(["decline first", "success first"] as const)(
      "two sessions, %s (fix round R5 b): a success and the fourth decline give one staged recovery or one abandonment, never both, and never close a paid gift",
      (order) =>
        twoSessions(db, ADMIN_URL, async (s1, s2, fx, hosts) => {
          await db.query("BEGIN");
          const gift = await openGift(db, fx.A, hosts.site);

          for (let n = 1; n <= 3; n += 1) {
            await work(db, (await decline(fx.A, gift.pi)).id);
          }

          const fourth = await decline(fx.A, gift.pi);

          const success = await storeEvent(db, fx.A, {
            type: "payment_intent.succeeded",
            pi: gift.pi,
            amount: AMOUNT,
          });

          await role(db, null);
          await db.query("COMMIT");

          const [firstId, secondId] =
            order === "decline first"
              ? [fourth.id, success.id]
              : [success.id, fourth.id];

          const pid2 = await pidOf(s2);
          const first = await guardSession(s1, fx.A.tenant, CORE, [firstId]);
          const second = guardSession(s2, fx.A.tenant, CORE, [secondId]);
          const waited = await blockedBy(db, pid2);
          await s1.query("COMMIT");
          const answer = await second;
          await s2.query("COMMIT");
          expect({ waited, first: said(first), second: said(answer) }).toEqual({
            waited: true,
            first: "committed",
            second: "committed",
          });

          const own = (a: typeof first) =>
            a.ok ? readCommand(a.rows[0]) : null;

          const [declined, paid] =
            order === "decline first"
              ? [own(first), own(answer)]
              : [own(answer), own(first)];

          const expectAbandonedCancel = async () => {
            expect(declined).toMatchObject({
              outcome: "abandoned",
              reason: "fourth_decline",
            });
            expect(paid).toMatchObject({ effect: "succeeded" });
            const queued = await cancels(db, gift.donationId);
            expect(queued.map((c) => c.status)).toEqual(["abandoned"]);
          };

          const expectNoCancel = async () => {
            expect(paid).toMatchObject({ effect: "succeeded" });
            expect(declined?.outcome).not.toBe("abandoned");
            await expect(cancels(db, gift.donationId)).resolves.toEqual([]);
          };

          await (order === "decline first"
            ? expectAbandonedCancel()
            : expectNoCancel());

          expect((await intakeState(db, gift.donationId)).status).toBe(
            "completed",
          );
          await expect(stagedCount(db, gift.donationId)).resolves.toBe(1);
        }),
    );

    it("fix round R8: a fourth decline after the binding disconnected parks its cancel on the binding's disconnect task, as a queued cancel is parked when an account closes", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);

        const started = begun(
          await begin(db, {
            host: w.hostsA.site,
            key: randomUUID(),
            lines: [{ fund: w.A.fund, amount: AMOUNT }],
            contact: guestContact(),
          }),
        );

        const gift = { donationId: started.donation_id, pi: paymentIntent() };
        const claimed = await claim(db, started.operation_id);
        await report(db, started.operation_id, readInteger(claimed.attempt), {
          result: "succeeded",
          provider_object_id: gift.pi,
        });

        for (let n = 1; n <= 3; n += 1) {
          await work(db, (await decline(w.A, gift.pi)).id);
        }

        const closed = await accountClosedEvent(db, w.A);
        await role(db, "service_role");
        await db.query("SELECT public.apply_account_event($1, 1, NULL) AS r", [
          closed,
        ]);
        await role(db, null);

        const binding = readRow(
          (
            await db.query(
              "SELECT status FROM public.payment_account_bindings WHERE id = $1",
              [w.A.binding],
            )
          ).rows[0],
        ).status;

        expect(binding).toBe("disconnected");

        const outcome = await work(db, (await decline(w.A, gift.pi)).id);
        expect(outcome).toMatchObject({
          outcome: "abandoned",
          reason: "fourth_decline",
          cancel_operation_id: null,
        });
        await role(db, null);

        const cancel = (
          await db.query(
            `SELECT id, status, last_error_code FROM public.donation_saga_outbox
              WHERE donation_id = $1 AND request_kind = 'cancel_payment'`,
            [gift.donationId],
          )
        ).rows;

        expect(cancel).toEqual([
          expect.objectContaining({
            status: "parked",
            last_error_code: "binding_disconnected",
          }),
        ]);

        const links = (
          await db.query(
            `SELECT l.relationship, t.id = d.task_id AS on_disconnect_task
               FROM public.mission_control_task_links AS l
               JOIN public.mission_control_tasks AS t ON t.id = l.task_id
               JOIN (SELECT task_id FROM public.mission_control_task_links
                      WHERE record_type = 'payment_account_binding'
                        AND record_id = $2
                        AND relationship = 'disconnected_binding') AS d ON true
              WHERE l.record_type = 'donation_saga_outbox' AND l.record_id = $1`,
            [readRowId(cancel[0]), w.A.binding],
          )
        ).rows;

        expect(links).toEqual([
          {
            relationship: "provider_request_parked_disconnected",
            on_disconnect_task: true,
          },
        ]);
      }));

    it.each(["first session", "second session"] as const)(
      "fix round R10, two sessions, the %s first: racing on one payment event's claim, one applies and the other is deferred; the event is applied once",
      (winner) =>
        twoSessions(db, ADMIN_URL, async (s1, s2, fx, hosts) => {
          await db.query("BEGIN");
          const gift = await openGift(db, fx.A, hosts.site);

          const event = await storeEvent(db, fx.A, {
            type: "payment_intent.succeeded",
            pi: gift.pi,
            amount: AMOUNT,
          });

          await role(db, null);
          await db.query("COMMIT");

          const [a, b] = winner === "first session" ? [s1, s2] : [s2, s1];

          const claimEventSql =
            "SELECT public.claim_provider_event($1::uuid, 60) AS r";

          const pidB = await pidOf(b);
          await a.query("BEGIN");
          await a.query("SET LOCAL ROLE service_role");

          const won = readCommand(
            (await a.query(claimEventSql, [event.id])).rows[0],
          );

          await b.query("BEGIN");
          await b.query("SET LOCAL ROLE service_role");
          const racing = launch(b, claimEventSql, [event.id]);
          const waited = await blockedBy(db, pidB);
          await a.query("COMMIT");
          const lost = await racing;
          await b.query("COMMIT");
          expect(waited).toBe(true);
          expect(won).toMatchObject({ claimed: true });
          expect(lost.ok && readRow(lost.rows[0]).r).toMatchObject({
            claimed: false,
            terminal: false,
          });

          await role(db, "service_role");
          await db.query(
            "SELECT public.apply_payment_outcome($1::uuid, $2::int) AS r",
            [event.id, Number(won.attempt)],
          );

          const after = readCommand(
            (await db.query(claimEventSql, [event.id])).rows[0],
          );

          await role(db, null);
          expect(after).toMatchObject({ claimed: false, terminal: true });

          const observed = readInteger(
            readRow(
              (
                await db.query(
                  "SELECT count(*)::int AS n FROM public.payment_observations WHERE event_id = $1",
                  [event.id],
                )
              ).rows[0],
            ).n,
          );

          expect(observed).toBe(1);
          await expect(stagedCount(db, gift.donationId)).resolves.toBe(1);
        }),
    );

    it("addendum A1: three declines, a processing event, then the fourth decline commits its observation, closes the gift by the sweep's path and queues one cancel; a fifth changes nothing", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        const gift = await openGift(db, w.A, w.hostsA.site);

        for (let n = 1; n <= 3; n += 1) {
          await work(db, (await decline(w.A, gift.pi)).id);
        }

        await work(
          db,
          (
            await storeEvent(db, w.A, {
              type: "payment_intent.processing",
              pi: gift.pi,
              amount: AMOUNT,
            })
          ).id,
        );
        expect((await intakeState(db, gift.donationId)).status).toBe(
          "processing",
        );
        const fourth = await decline(w.A, gift.pi);
        await expect(work(db, fourth.id)).resolves.toMatchObject({
          outcome: "abandoned",
          reason: "fourth_decline",
        });
        await role(db, null);

        const observed = readInteger(
          readRow(
            (
              await db.query(
                "SELECT count(*)::int AS n FROM public.payment_observations WHERE event_id = $1",
                [fourth.id],
              )
            ).rows[0],
          ).n,
        );

        expect(observed).toBe(1);
        await expect(intakeState(db, gift.donationId)).resolves.toEqual({
          status: "abandoned",
          abandoned_by: "sweep",
        });
        await expect(cancels(db, gift.donationId)).resolves.toHaveLength(1);

        const fifth = await work(db, (await decline(w.A, gift.pi)).id);
        expect(fifth.outcome).not.toBe("abandoned");
        await expect(cancels(db, gift.donationId)).resolves.toHaveLength(1);
        expect((await intakeState(db, gift.donationId)).status).toBe(
          "abandoned",
        );
      }));

    it.each(["processing first", "decline first"] as const)(
      "addendum A1, two sessions, %s: a processing event racing the fourth decline closes the gift once with one cancel",
      (order) =>
        twoSessions(db, ADMIN_URL, async (s1, s2, fx, hosts) => {
          await db.query("BEGIN");
          const gift = await openGift(db, fx.A, hosts.site);

          for (let n = 1; n <= 3; n += 1) {
            await work(db, (await decline(fx.A, gift.pi)).id);
          }

          const fourth = await decline(fx.A, gift.pi);

          const processing = await storeEvent(db, fx.A, {
            type: "payment_intent.processing",
            pi: gift.pi,
            amount: AMOUNT,
          });

          await role(db, null);
          await db.query("COMMIT");

          const [firstId, secondId] =
            order === "processing first"
              ? [processing.id, fourth.id]
              : [fourth.id, processing.id];

          const pid2 = await pidOf(s2);
          const first = await guardSession(s1, fx.A.tenant, CORE, [firstId]);
          const second = guardSession(s2, fx.A.tenant, CORE, [secondId]);
          const waited = await blockedBy(db, pid2);
          await s1.query("COMMIT");
          const answer = await second;
          await s2.query("COMMIT");
          expect({ waited, first: said(first), second: said(answer) }).toEqual({
            waited: true,
            first: "committed",
            second: "committed",
          });

          const own = (a: typeof first) =>
            a.ok ? readCommand(a.rows[0]) : null;

          const declined =
            order === "processing first" ? own(answer) : own(first);

          expect(declined).toMatchObject({
            outcome: "abandoned",
            reason: "fourth_decline",
          });
          await expect(intakeState(db, gift.donationId)).resolves.toEqual({
            status: "abandoned",
            abandoned_by: "sweep",
          });
          await expect(cancels(db, gift.donationId)).resolves.toHaveLength(1);
        }),
    );

    async function replay(client: Client, request: GiftRequest) {
      const a = await begin(client, request);

      if (!a.ok) {
        throw new Error(`replay refused: ${a.code} ${a.message}`);
      }

      return readCommand(a.rows[0]);
    }

    async function replayIn(client: Client, request: GiftRequest) {
      await client.query("BEGIN");

      try {
        return await replay(client, request);
      } finally {
        await client.query("COMMIT");
      }
    }

    async function beganOnce(
      client: Client,
      request: GiftRequest,
      donationId: string,
    ) {
      await role(client, null);

      return must(
        (
          await client.query<{ keyed: number; creates: number }>(
            `SELECT (SELECT count(*)::int FROM public.donation_intake_requests
                    WHERE key_digest = pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
                            'guest:' || pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to($1, 'UTF8')), 'hex'),
                            'UTF8')), 'hex')) AS keyed,
                  (SELECT count(*)::int FROM public.donation_saga_outbox
                    WHERE donation_id = $2 AND request_kind = 'create_payment') AS creates`,
            [request.key, donationId],
          )
        ).rows[0],
      );
    }

    it("second addendum A10: after the fourth decline, while its cancel is unconfirmed, the key's replay answers unconfirmed and begins nothing more; a cancel the provider confirms, or a cancelled event, then answers closed", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);

        for (const ending of ["cancel confirmed", "cancelled event"] as const) {
          const gift = await openGift(db, w.A, w.hostsA.site);

          for (let n = 1; n <= 4; n += 1) {
            await work(db, (await decline(w.A, gift.pi)).id);
          }

          await expect(replay(db, gift.request), ending).resolves.toMatchObject(
            {
              outcome: "replayed",
              donation_id: gift.donationId,
              gift_state: "unconfirmed",
              payment_intent: gift.pi,
            },
          );
          await expect(
            beganOnce(db, gift.request, gift.donationId),
            ending,
          ).resolves.toEqual({ keyed: 1, creates: 1 });

          if (ending === "cancel confirmed") {
            const [cancel] = await cancels(db, gift.donationId);
            assert.isDefined(cancel);
            const claimed = await claim(db, cancel.id);
            await report(db, cancel.id, readInteger(claimed.attempt), {
              result: "succeeded",
              provider_object_id: gift.pi,
            });
          } else {
            const cancelled = await storeEvent(db, w.A, {
              type: "payment_intent.canceled",
              pi: gift.pi,
              amount: AMOUNT,
            });

            await work(db, cancelled.id);
          }

          expect((await replay(db, gift.request)).gift_state, ending).toBe(
            "closed",
          );
        }
      }));

    it("second addendum A10, each closing path: the sweep's or staff's abandonment of a gift with a PaymentIntent answers unconfirmed; a gift whose payment was never created answers closed", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);

        const sweep = async (donationId: string) => {
          await role(db, "service_role");

          const r = readCommand(
            (
              await db.query("SELECT public.abandon_unpaid_intake($1) AS r", [
                donationId,
              ])
            ).rows[0],
          );

          await role(db, null);

          return r;
        };

        const withIntent = await openGift(db, w.A, w.hostsA.site);
        await ageIntake(db, withIntent.donationId, 8);
        await expect(sweep(withIntent.donationId)).resolves.toMatchObject({
          outcome: "abandoned",
        });
        expect((await replay(db, withIntent.request)).gift_state).toBe(
          "unconfirmed",
        );

        const request: GiftRequest = {
          host: w.hostsA.site,
          key: randomUUID(),
          lines: [{ fund: w.A.fund, amount: AMOUNT }],
          contact: guestContact(),
        };

        const never = begun(await begin(db, request));
        await ageIntake(db, never.donation_id, 8);
        await expect(sweep(never.donation_id)).resolves.toMatchObject({
          outcome: "abandoned",
        });
        expect((await replay(db, request)).gift_state).toBe("closed");

        const byStaff = await openGift(db, w.A, w.hostsA.site);
        await role(db, null);
        await db.query(
          "UPDATE public.donations SET status = 'abandoned', abandoned_by = 'staff' WHERE id = $1",
          [byStaff.donationId],
        );
        expect((await replay(db, byStaff.request)).gift_state).toBe(
          "unconfirmed",
        );
      }));

    it.each(["decline first, success late", "success first"] as const)(
      "second addendum A10, two sessions, %s: the next submission of the same key begins nothing more and never answers closed while the payment may be paid",
      (order) =>
        twoSessions(db, ADMIN_URL, async (s1, s2, fx, hosts) => {
          await db.query("BEGIN");
          const gift = await openGift(db, fx.A, hosts.site);

          for (let n = 1; n <= 3; n += 1) {
            await work(db, (await decline(fx.A, gift.pi)).id);
          }

          const fourth = await decline(fx.A, gift.pi);

          const success = await storeEvent(db, fx.A, {
            type: "payment_intent.succeeded",
            pi: gift.pi,
            amount: AMOUNT,
          });

          await role(db, null);
          await db.query("COMMIT");

          const declineThenAcceptLatePayment = async () => {
            const declined = await guardSession(s1, fx.A.tenant, CORE, [
              fourth.id,
            ]);

            await s1.query("COMMIT");
            expect(said(declined)).toBe("committed");
            await expect(replayIn(s2, gift.request)).resolves.toMatchObject({
              donation_id: gift.donationId,
              gift_state: "unconfirmed",
            });
            await expect(
              beganOnce(db, gift.request, gift.donationId),
            ).resolves.toEqual({
              keyed: 1,
              creates: 1,
            });

            const paid = await guardSession(s1, fx.A.tenant, CORE, [
              success.id,
            ]);

            await s1.query("COMMIT");
            expect(said(paid)).toBe("committed");
          };

          const payWhileDeclining = async () => {
            const pid2 = await pidOf(s2);

            const first = await guardSession(s1, fx.A.tenant, CORE, [
              success.id,
            ]);

            const second = guardSession(s2, fx.A.tenant, CORE, [fourth.id]);
            const waited = await blockedBy(db, pid2);
            await s1.query("COMMIT");
            const answer = await second;
            await s2.query("COMMIT");
            expect({
              waited,
              first: said(first),
              second: said(answer),
            }).toEqual({
              waited: true,
              first: "committed",
              second: "committed",
            });
          };

          await (order === "decline first, success late"
            ? declineThenAcceptLatePayment()
            : payWhileDeclining());

          await expect(replayIn(s2, gift.request)).resolves.toMatchObject({
            donation_id: gift.donationId,
            gift_state: "paid",
          });
          await expect(
            beganOnce(db, gift.request, gift.donationId),
          ).resolves.toEqual({
            keyed: 1,
            creates: 1,
          });
          await expect(stagedCount(db, gift.donationId)).resolves.toBe(1);
        }),
    );

    async function due(client: Client, operationId: string) {
      await role(client, null);
      await client.query("SET LOCAL session_replication_role = replica");
      await client.query(
        "UPDATE public.donation_saga_outbox SET next_attempt_at = now() - interval '1 second' WHERE id = $1",
        [operationId],
      );
      await client.query("SET LOCAL session_replication_role = origin");
    }

    async function closedGift(client: Client, side: Side, host: string) {
      const gift = await openGift(client, side, host);

      for (let n = 1; n <= 4; n += 1) {
        await work(client, (await decline(side, gift.pi)).id);
      }

      const [cancel] = await cancels(client, gift.donationId);
      assert.isDefined(cancel);

      return { ...gift, cancel: cancel.id };
    }

    it("third list A14 (a): a cancel the provider cannot perform while an attempt is in flight is tried again; the attempt fails, the retried cancel is performed, and the key's replay answers closed", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        const gift = await closedGift(db, w.A, w.hostsA.site);
        const first = await claim(db, gift.cancel);
        await expect(
          report(db, gift.cancel, readInteger(first.attempt), {
            result: "not_performed",
            error_code: "stripe_cancel_in_flight",
            retry_delay_seconds: 30,
          }),
        ).resolves.toMatchObject({ outcome: "retry_scheduled" });
        expect((await replay(db, gift.request)).gift_state).toBe("unconfirmed");
        await work(db, (await decline(w.A, gift.pi)).id);
        await due(db, gift.cancel);
        const second = await claim(db, gift.cancel);
        await report(db, gift.cancel, readInteger(second.attempt), {
          result: "succeeded",
          provider_object_id: gift.pi,
        });
        expect((await replay(db, gift.request)).gift_state).toBe("closed");
      }));

    it("third list A14 (b): a cancel refused because the PaymentIntent was already cancelled is recorded as performed, and the key's replay answers closed", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        const gift = await closedGift(db, w.A, w.hostsA.site);
        const claimed = await claim(db, gift.cancel);
        await report(db, gift.cancel, readInteger(claimed.attempt), {
          result: "succeeded",
          provider_object_id: gift.pi,
        });
        expect((await replay(db, gift.request)).gift_state).toBe("closed");
      }));

    it("third list A14 (3): a cancel whose tries are spent without either ending dead-letters with a task, and the key's replay stays unconfirmed", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);
        const gift = await closedGift(db, w.A, w.hostsA.site);
        let outcome = "";

        for (let n = 0; n < 20 && outcome !== "dead_letter"; n += 1) {
          await due(db, gift.cancel);
          const claimed = await claim(db, gift.cancel);
          outcome = readText(
            (
              await report(db, gift.cancel, readInteger(claimed.attempt), {
                result: "not_performed",
                error_code: "stripe_unexpected_state",
                retry_delay_seconds: 30,
              })
            ).outcome,
          );
        }

        expect(outcome).toBe("dead_letter");
        await role(db, null);

        const tasks = (
          await db.query(
            `SELECT t.issue_type FROM public.mission_control_task_links AS l
               JOIN public.mission_control_tasks AS t ON t.id = l.task_id
              WHERE l.record_type = 'donation_saga_outbox' AND l.record_id = $1`,
            [gift.cancel],
          )
        ).rows.map((r) => readText(readRow(r).issue_type));

        expect(tasks).toEqual(["provider_request_dead_letter"]);
        expect((await replay(db, gift.request)).gift_state).toBe("unconfirmed");
      }));

    it("third list A15: a create known never to have been performed answers closed; one whose outcome is unknown never dead-letters (it parks, with its case), as the outbox itself refuses", () =>
      inTx(db, async () => {
        const w = await rest2aWorld(db);

        for (const known of [true, false]) {
          const request: GiftRequest = {
            host: w.hostsA.site,
            key: randomUUID(),
            lines: [{ fund: w.A.fund, amount: AMOUNT }],
            contact: guestContact(),
          };

          const started = begun(await begin(db, request));
          let outcome = "";

          for (let n = 0; n < 20 && outcome !== "dead_letter"; n += 1) {
            await due(db, started.operation_id);
            const claimed = await claim(db, started.operation_id);
            outcome = readText(
              (
                await report(
                  db,
                  started.operation_id,
                  readInteger(claimed.attempt),
                  {
                    result: "not_performed",
                    error_code: "stripe_rate_limited",
                    retry_delay_seconds: 30,
                  },
                )
              ).outcome,
            );
          }

          expect(outcome).toBe("dead_letter");

          const verifyUnknownRefusal = async () => {
            await role(db, null);
            await db.query("SET LOCAL session_replication_role = replica");

            const refused = await attempt(
              db,
              "UPDATE public.donation_saga_outbox SET outcome_unknown = true WHERE id = $1",
              [started.operation_id],
            );

            expect(
              refused.ok ? "allowed" : `${refused.code} ${refused.message}`,
            ).toMatch(/^23514 .*donation_saga_outbox_unknown_check/);
            await db.query("SET LOCAL session_replication_role = origin");
          };

          if (!known) {
            await verifyUnknownRefusal();
            continue;
          }

          expect((await replay(db, request)).gift_state, String(known)).toBe(
            known ? "closed" : "unconfirmed",
          );
        }
      }));
  },
);
