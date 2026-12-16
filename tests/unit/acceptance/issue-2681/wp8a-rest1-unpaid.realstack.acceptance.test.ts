import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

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
  MIGRATIONS,
  accountClosedEvent,
  ageIntake,
  apply,
  attempt,
  casesOf,
  claim,
  claimEvent,
  enqueue,
  eventRow,
  giftIntake,
  giftOf,
  guardUpdate,
  identityRows,
  inTx,
  intakeRow,
  makeDue,
  moneyRows,
  paymentIntent,
  recordReference,
  report,
  role,
  requestRow,
  seedTwoTenants,
  storeEvent,
  syncLease,
  work,
} from "./wp8a-rest1-harness";
import type { Side } from "./wp8a-rest1-harness";
import {
  readCommand,
  readRow,
  readRowId,
  readRows,
  readText,
} from "./postgres-result";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8a part 2 rest, PR 1: unpaid intakes closed, unmatched payments and disconnected accounts parked (closes :1160, :1174; contributes :1154, :1167; W8-R24; rebase Q3; real stack, every test rolled back)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function sweep(donationId: string) {
      await role(db, null);
      await db.query("SELECT set_config('app.current_tenant_id', '', true)");
      await role(db, "service_role");

      const r = await attempt(
        db,
        "SELECT public.abandon_unpaid_intake($1) AS r",
        [donationId],
      );

      await role(db, null);

      if (!r.ok) {
        throw new Error(`sweep refused: ${r.code} ${r.message}`);
      }

      return readCommand(r.rows[0]);
    }

    async function requestsOf(donationId: string) {
      await role(db, null);

      return readRows(
        (
          await db.query(
            `SELECT id, request_kind, status, request_params, outcome_unknown, park_reason, attempt_count
             FROM public.donation_saga_outbox WHERE donation_id = $1 ORDER BY request_kind`,
            [donationId],
          )
        ).rows,
      );
    }

    async function eventCases(tenant: string) {
      await role(db, null);

      return readRows(
        (
          await db.query(
            `SELECT c.id, c.kind, c.event_id, c.donation_id, c.payment_object_id,
                  (SELECT count(*)::int FROM public.mission_control_task_links AS l
                    WHERE l.record_type = 'payment_event_case' AND l.record_id = c.id::text) AS links
             FROM public.payment_event_cases AS c WHERE c.tenant_id = $1 ORDER BY c.created_at`,
            [tenant],
          )
        ).rows,
      );
    }

    describe("the sweep", () => {
      it("an intake unpaid for seven days is abandoned by the sweep with one cancel request for its PaymentIntent and no identity; a second sweep is 'closed'; six days is 'not_due'", () =>
        inTx(db, async () => {
          const fx = await seedTwoTenants(db);
          const young = await giftIntake(db, fx.A);
          await ageIntake(db, young.donationId, 6);
          await expect(sweep(young.donationId)).resolves.toMatchObject({
            outcome: "not_due",
          });
          const intake = await giftIntake(db, fx.A);
          const pi = paymentIntent();
          await recordReference(db, intake.donationId, pi);
          await ageIntake(db, intake.donationId, 8);
          const before = await identityRows(db, fx.A.tenant);
          const swept = await sweep(intake.donationId);
          expect(swept).toMatchObject({
            outcome: "abandoned",
            abandoned_requests: [],
          });
          await expect(intakeRow(db, intake.donationId)).resolves.toMatchObject(
            {
              status: "abandoned",
              abandoned_by: "sweep",
              donor_id: null,
            },
          );
          const requests = await requestsOf(intake.donationId);
          expect(requests).toEqual([
            expect.objectContaining({
              id: swept.cancel_operation_id,
              request_kind: "cancel_payment",
              status: "queued",
              request_params: {
                payment_intent: pi,
                cancellation_reason: "abandoned",
              },
            }),
          ]);
          await expect(sweep(intake.donationId)).resolves.toMatchObject({
            outcome: "closed",
            status: "abandoned",
          });
          await expect(requestsOf(intake.donationId)).resolves.toHaveLength(1);
          await expect(identityRows(db, fx.A.tenant)).resolves.toEqual(before);
          const rows = await moneyRows(db, fx.A.tenant);
          expect(rows.gifts).toEqual([]);
        }));

      it("a failed (declined) intake unpaid for seven days is abandoned too; a queued create request is abandoned with it and no cancel is written without a PaymentIntent", () =>
        inTx(db, async () => {
          const fx = await seedTwoTenants(db);
          const intake = await giftIntake(db, fx.A);
          const created = await enqueue(db, fx.A, intake.donationId);
          expect(created.ok).toBe(true);
          await ageIntake(db, intake.donationId, 8);
          const swept = await sweep(intake.donationId);
          expect(swept).toMatchObject({
            outcome: "abandoned",
            abandoned_requests: [readRow(created.rows[0]).id],
            cancel_operation_id: null,
          });
          await expect(requestsOf(intake.donationId)).resolves.toEqual([
            expect.objectContaining({
              request_kind: "create_payment",
              status: "abandoned",
            }),
          ]);
        }));

      it("F4: the sweep leaves an intake alone while its create request is sending, waiting to retry after an unknown outcome, or parked, and says so (in_flight)", () =>
        inTx(db, async () => {
          const fx = await seedTwoTenants(db);

          for (const target of ["sending", "retry_wait", "parked"] as const) {
            const intake = await giftIntake(db, fx.A);

            const op = readRowId(
              (await enqueue(db, fx.A, intake.donationId)).rows[0],
            );

            await claim(db, op);

            if (target !== "sending") {
              await report(db, op, 1, {
                result: "unknown",
                retry_delay_seconds: 30,
                error_code: "stripe_timeout",
              });
            }

            const parked =
              target === "parked"
                ? await guardUpdate(
                    db,
                    fx.A.tenant,
                    "UPDATE public.donation_saga_outbox SET status = 'parked' WHERE id = $1",
                    [op],
                  )
                : undefined;

            expect(parked?.ok).toBe(target === "parked" ? true : undefined);

            await ageIntake(db, intake.donationId, 8);
            await expect(sweep(intake.donationId)).resolves.toMatchObject({
              outcome: "in_flight",
              donation_id: intake.donationId,
            });
            await expect(
              intakeRow(db, intake.donationId),
            ).resolves.toMatchObject({
              status: "pending",
              abandoned_by: null,
            });
            await expect(requestRow(db, op)).resolves.toMatchObject({
              status: target,
            });
          }
        }));

      it("a payment after the automatic close still becomes one gift, with its giver, and its queued cancel is abandoned", () =>
        inTx(db, async () => {
          const fx = await seedTwoTenants(db);
          const intake = await giftIntake(db, fx.A);
          const pi = paymentIntent();
          await recordReference(db, intake.donationId, pi);
          await ageIntake(db, intake.donationId, 8);
          await sweep(intake.donationId);

          const event = await storeEvent(db, fx.A, {
            pi,
            amount: intake.amount,
          });

          const outcome = await work(db, event.id);
          expect(outcome).toMatchObject({
            outcome: "applied",
            status: "completed",
          });
          expect(outcome.donor_id).toEqual(expect.any(String));
          await expect(intakeRow(db, intake.donationId)).resolves.toMatchObject(
            {
              status: "completed",
              abandoned_by: "sweep",
            },
          );
          expect((await moneyRows(db, fx.A.tenant)).gifts).toHaveLength(1);
          await expect(requestsOf(intake.donationId)).resolves.toEqual([
            expect.objectContaining({
              request_kind: "cancel_payment",
              status: "abandoned",
            }),
          ]);

          const again = await storeEvent(db, fx.A, {
            pi,
            amount: intake.amount,
          });

          await expect(work(db, again.id)).resolves.toMatchObject({
            outcome: "no_change",
          });
          expect((await moneyRows(db, fx.A.tenant)).gifts).toHaveLength(1);
        }));

      it("a payment after a staff abandonment opens one case with one task and link and makes no gift, observation or identity; a replay opens nothing more", () =>
        inTx(db, async () => {
          const fx = await seedTwoTenants(db);
          const intake = await giftIntake(db, fx.A);
          const pi = paymentIntent();
          await recordReference(db, intake.donationId, pi);

          const abandoned = await guardUpdate(
            db,
            fx.A.tenant,
            "UPDATE public.donations SET status = 'abandoned', abandoned_by = 'staff' WHERE id = $1",
            [intake.donationId],
          );

          expect(abandoned.ok).toBe(true);
          const before = await identityRows(db, fx.A.tenant);

          const event = await storeEvent(db, fx.A, {
            pi,
            amount: intake.amount,
          });

          const outcome = await work(db, event.id);
          expect(outcome).toMatchObject({
            outcome: "case_opened",
            kind: "paid_after_abandon",
          });
          const cases = await eventCases(fx.A.tenant);
          expect(cases).toEqual([
            expect.objectContaining({
              kind: "paid_after_abandon",
              event_id: event.id,
              donation_id: intake.donationId,
              payment_object_id: pi,
              links: 1,
            }),
          ]);
          const rows = await moneyRows(db, fx.A.tenant);
          expect([rows.gifts, rows.observations]).toEqual([[], []]);
          await expect(intakeRow(db, intake.donationId)).resolves.toMatchObject(
            {
              status: "abandoned",
              donor_id: null,
            },
          );
          await expect(identityRows(db, fx.A.tenant)).resolves.toEqual(before);
          await role(db, null);
          await db.query("SET LOCAL ROLE tenant_guard");
          await db.query("SELECT tenant_guard.enter($1)", [fx.A.tenant]);

          const replay = readCommand(
            (
              await db.query(
                "SELECT tenant_guard.money_apply_payment_event($1) AS r",
                [event.id],
              )
            ).rows[0],
          );

          await role(db, null);
          expect(replay).toMatchObject({
            outcome: "case_opened",
            case_id: readRow(cases[0]).id,
          });
          await expect(eventCases(fx.A.tenant)).resolves.toHaveLength(1);
        }));
    });

    describe("the cancel request", () => {
      it("a cancel answered unknown, then not_performed until its budget is spent, parks with one case (rebase Q3 for every request kind)", () =>
        inTx(db, async () => {
          const fx = await seedTwoTenants(db);
          const intake = await giftIntake(db, fx.A);
          await recordReference(db, intake.donationId, paymentIntent());
          await ageIntake(db, intake.donationId, 8);

          const op = readText(
            (await sweep(intake.donationId)).cancel_operation_id,
          );

          let claimed = await claim(db, op);
          expect(claimed).toMatchObject({
            outcome: "claimed",
            attempt: 1,
            request_kind: "cancel_payment",
          });
          await expect(
            report(db, op, 1, {
              result: "unknown",
              retry_delay_seconds: 30,
              error_code: "stripe_timeout",
            }),
          ).resolves.toMatchObject({ outcome: "retry_scheduled" });

          for (let n = 2; n <= 5; n += 1) {
            await makeDue(db, op);
            claimed = await claim(db, op);
            expect(claimed).toMatchObject({ outcome: "claimed", attempt: n });
            await report(db, op, n, {
              result: "not_performed",
              retry_delay_seconds: 30,
              error_code: "stripe_rate_limited",
            });
          }

          await makeDue(db, op);
          await expect(claim(db, op)).resolves.toMatchObject({
            outcome: "parked",
          });
          await expect(requestRow(db, op)).resolves.toMatchObject({
            status: "parked",
            outcome_unknown: true,
          });
          await expect(casesOf(db, op)).resolves.toHaveLength(1);
        }));

      it("a cancel's parameters name its intake's PaymentIntent and nothing else; another object is refused 23514", () =>
        inTx(db, async () => {
          const fx = await seedTwoTenants(db);
          const intake = await giftIntake(db, fx.A);
          await recordReference(db, intake.donationId, paymentIntent());

          const params = {
            payment_intent: paymentIntent(),
            cancellation_reason: "abandoned",
          };

          const r = await guardUpdate(
            db,
            fx.A.tenant,
            `INSERT INTO public.donation_saga_outbox
               (tenant_id, donation_id, amount, currency, idempotency_key, status, next_attempt_at,
                request_kind, provider_account_ref, livemode, request_params, request_digest)
             VALUES ($1, $2::uuid, $3, 'usd', 'gift:' || $2::uuid::text || ':cancel_payment', 'queued', now(),
                     'cancel_payment', $4, false, $5::jsonb,
                     encode(sha256(convert_to($5::jsonb::text, 'UTF8')), 'hex'))`,
            [
              fx.A.tenant,
              intake.donationId,
              intake.amount,
              fx.A.account,
              JSON.stringify(params),
            ],
          );

          expect([r.code, r.message]).toEqual([
            "23514",
            "provider_request_cancel_foreign_object",
          ]);
        }));
    });

    describe("unmatched payments", () => {
      async function unmatchedEvent(side: Side, maxAttempts: number) {
        const event = await storeEvent(db, side, {
          pi: paymentIntent(),
          amount: 4200,
        });

        await role(db, null);
        await db.query(
          "UPDATE public.stripe_connect_events SET max_attempts = $2 WHERE id = $1",
          [event.id, maxAttempts],
        );

        return event;
      }

      it("an unmatched event before its last attempt is answered unmatched, moved to failed with a cleared lease, and releases the account sync lease (AL-2681 E2-2); after backoff elapses, at its last attempt it parks in one event-anchored case with one task and link, and the event is processed", () =>
        inTx(db, async () => {
          const fx = await seedTwoTenants(db);
          const event = await unmatchedEvent(fx.A, 2);
          await expect(claimEvent(db, event.id)).resolves.toMatchObject({
            outcome: "claimed",
            attempt: 1,
          });
          await expect(apply(db, event.id, 1)).resolves.toMatchObject({
            outcome: "unmatched",
            reason: "no_operation",
          });
          await expect(eventCases(fx.A.tenant)).resolves.toEqual([]);

          const unmatched: unknown = expect.objectContaining({
            outcome: "unmatched",
            reason: "no_operation",
            attempt: 1,
          });

          await expect(eventRow(db, event.id)).resolves.toMatchObject({
            processing_status: "failed",
            lease_expires_at: null,
            processing_outcome: unmatched,
          });
          await expect(syncLease(db, fx.A)).resolves.toBeNull();
          await expect(claimEvent(db, event.id)).resolves.toMatchObject({
            claimed: false,
            outcome: "not_due",
          });
          await role(db, null);
          await db.query(
            "UPDATE public.stripe_connect_events SET next_attempt_at = pg_catalog.clock_timestamp() - interval '1 second' WHERE id = $1",
            [event.id],
          );
          await expect(claimEvent(db, event.id)).resolves.toMatchObject({
            outcome: "claimed",
            attempt: 2,
          });
          const parked = await apply(db, event.id, 2);
          expect(parked).toMatchObject({
            outcome: "parked",
            reason: "no_operation",
            payment_object_id: event.pi,
          });
          await expect(eventCases(fx.A.tenant)).resolves.toEqual([
            expect.objectContaining({
              kind: "unmatched_payment",
              event_id: event.id,
              donation_id: null,
              links: 1,
            }),
          ]);
          await role(db, null);

          const row = readRow(
            (
              await db.query(
                "SELECT processing_status, processing_outcome FROM public.stripe_connect_events WHERE id = $1",
                [event.id],
              )
            ).rows[0],
          );

          const parkedOutcome: unknown = expect.objectContaining({
            outcome: "parked",
            attempt: 2,
          });

          expect(row).toMatchObject({
            processing_status: "processed",
            processing_outcome: parkedOutcome,
          });
          await expect(apply(db, event.id, 2)).resolves.toMatchObject({
            outcome: "parked",
            replayed: true,
          });
          await expect(eventCases(fx.A.tenant)).resolves.toHaveLength(1);
          const rows = await moneyRows(db, fx.A.tenant);
          expect([rows.intakes, rows.gifts, rows.observations]).toEqual([
            [],
            [],
            [],
          ]);
        }));
    });

    describe("a disconnected account", () => {
      async function disconnect(side: Side) {
        const eventId = await accountClosedEvent(db, side);
        await role(db, "service_role");

        const applied = readCommand(
          (
            await db.query(
              "SELECT public.apply_account_event($1, 1, NULL) AS r",
              [eventId],
            )
          ).rows[0],
        );

        await role(db, null);

        return applied;
      }

      it("parks its queued and known retry_wait requests with the one disconnect task, leaves an unknown retry_wait to its window, and sends nothing after", () =>
        inTx(db, async () => {
          const fx = await seedTwoTenants(db);
          const queued = await giftIntake(db, fx.A);

          const queuedOp = readRowId(
            (await enqueue(db, fx.A, queued.donationId)).rows[0],
          );

          const known = await giftIntake(db, fx.A);

          const knownOp = readRowId(
            (await enqueue(db, fx.A, known.donationId)).rows[0],
          );

          await claim(db, knownOp);
          await report(db, knownOp, 1, {
            result: "not_performed",
            retry_delay_seconds: 30,
            error_code: "stripe_rate_limited",
          });
          const unknown = await giftIntake(db, fx.A);

          const unknownOp = readRowId(
            (await enqueue(db, fx.A, unknown.donationId)).rows[0],
          );

          await claim(db, unknownOp);
          await report(db, unknownOp, 1, {
            result: "unknown",
            retry_delay_seconds: 30,
            error_code: "stripe_timeout",
          });
          const applied = await disconnect(fx.A);
          expect(applied).toMatchObject({
            outcome: "applied",
            status: "disconnected",
          });
          await expect(requestRow(db, queuedOp)).resolves.toMatchObject({
            status: "parked",
            outcome_unknown: false,
            park_reason: "binding_disconnected",
          });
          await expect(requestRow(db, knownOp)).resolves.toMatchObject({
            status: "parked",
            outcome_unknown: false,
            park_reason: "binding_disconnected",
          });
          await expect(requestRow(db, unknownOp)).resolves.toMatchObject({
            status: "retry_wait",
            outcome_unknown: true,
          });
          await role(db, null);

          const links = await db.query(
            `SELECT t.issue_type, l.record_type, l.record_id, l.relationship
               FROM public.mission_control_task_links AS l JOIN public.mission_control_tasks AS t ON t.id = l.task_id
              WHERE l.tenant_id = $1 ORDER BY l.relationship, l.record_id`,
            [fx.A.tenant],
          );

          const linkRows = readRows(links.rows);
          expect(new Set(linkRows.map((r) => r.issue_type))).toEqual(
            new Set(["payment_account_disconnected"]),
          );
          expect(
            linkRows
              .filter(
                (r) =>
                  r.relationship === "provider_request_parked_disconnected",
              )
              .map((r) => readText(r.record_id))
              .sort(),
          ).toEqual([queuedOp, knownOp].sort());
          await expect(claim(db, queuedOp)).resolves.toMatchObject({
            outcome: "parked",
            case_id: null,
          });
          await makeDue(db, unknownOp);
          await expect(claim(db, unknownOp)).resolves.toMatchObject({
            outcome: "binding_inactive",
          });
          await expect(casesOf(db, queuedOp)).resolves.toEqual([]);
        }));

      it("a known request cannot park while its binding is active, and an unsent one cannot park as unknown (23514)", () =>
        inTx(db, async () => {
          const fx = await seedTwoTenants(db);
          const intake = await giftIntake(db, fx.A);

          const op = readRowId(
            (await enqueue(db, fx.A, intake.donationId)).rows[0],
          );

          const r = await guardUpdate(
            db,
            fx.A.tenant,
            "UPDATE public.donation_saga_outbox SET status = 'parked' WHERE id = $1",
            [op],
          );

          expect([r.code, r.message]).toEqual([
            "23514",
            "provider_request_bad_move",
          ]);

          const u = await guardUpdate(
            db,
            fx.A.tenant,
            "UPDATE public.donation_saga_outbox SET status = 'parked', outcome_unknown = true WHERE id = $1",
            [op],
          );

          expect([u.code, u.message]).toEqual([
            "23514",
            "provider_request_bad_move",
          ]);
        }));

      it("F3: on a disconnected account the sweep closes no intake whose PaymentIntent would need a cancel, writes no request, and says so (binding_disconnected); one with no PaymentIntent still closes", () =>
        inTx(db, async () => {
          const fx = await seedTwoTenants(db);
          const withPi = await giftIntake(db, fx.A);
          await recordReference(db, withPi.donationId, paymentIntent());
          const withoutPi = await giftIntake(db, fx.A);
          await ageIntake(db, withPi.donationId, 8);
          await ageIntake(db, withoutPi.donationId, 8);
          await expect(disconnect(fx.A)).resolves.toMatchObject({
            outcome: "applied",
            status: "disconnected",
          });
          await expect(sweep(withPi.donationId)).resolves.toMatchObject({
            outcome: "binding_disconnected",
            donation_id: withPi.donationId,
          });
          await expect(requestsOf(withPi.donationId)).resolves.toEqual([]);
          await expect(intakeRow(db, withPi.donationId)).resolves.toMatchObject(
            {
              status: "pending",
              abandoned_by: null,
            },
          );
          await expect(sweep(withoutPi.donationId)).resolves.toMatchObject({
            outcome: "abandoned",
            cancel_operation_id: null,
          });
        }));
    });

    describe("the apply and the event cases", () => {
      it("F10: a payment success for a parked create request stages no gift, also when the intake already records that PaymentIntent; with no open repair case it opens one paid_while_parked case (D-18, AL-2681 issue 2857 item 1: before, it answered case_evidence with no case)", () =>
        inTx(db, async () => {
          const fx = await seedTwoTenants(db);
          const intake = await giftIntake(db, fx.A);

          const op = readRowId(
            (await enqueue(db, fx.A, intake.donationId)).rows[0],
          );

          await claim(db, op);
          await report(db, op, 1, {
            result: "unknown",
            retry_delay_seconds: 30,
            error_code: "stripe_timeout",
          });
          expect(
            (
              await guardUpdate(
                db,
                fx.A.tenant,
                "UPDATE public.donation_saga_outbox SET status = 'parked' WHERE id = $1",
                [op],
              )
            ).ok,
          ).toBe(true);
          const pi = paymentIntent();
          await recordReference(db, intake.donationId, pi);

          const event = await storeEvent(db, fx.A, {
            pi,
            amount: intake.amount,
            metadata: { asym_operation: op, asym_intake: intake.donationId },
          });

          await expect(work(db, event.id)).resolves.toMatchObject({
            outcome: "case_opened",
            kind: "paid_while_parked",
            donation_id: intake.donationId,
          });
          await expect(giftOf(db, intake.donationId)).resolves.toBeUndefined();
          await expect(intakeRow(db, intake.donationId)).resolves.toMatchObject(
            {
              status: "pending",
              donor_id: null,
            },
          );
          await expect(requestRow(db, op)).resolves.toMatchObject({
            status: "parked",
          });
        }));

      it("F13: an event case is written by the guard alone: an update by any other role, its owner included, is refused 42501", () =>
        inTx(db, async () => {
          const fx = await seedTwoTenants(db);
          const intake = await giftIntake(db, fx.A);
          const pi = paymentIntent();
          await recordReference(db, intake.donationId, pi);
          expect(
            (
              await guardUpdate(
                db,
                fx.A.tenant,
                "UPDATE public.donations SET status = 'abandoned', abandoned_by = 'staff' WHERE id = $1",
                [intake.donationId],
              )
            ).ok,
          ).toBe(true);

          const event = await storeEvent(db, fx.A, {
            pi,
            amount: intake.amount,
          });

          await work(db, event.id);
          const [opened] = await eventCases(fx.A.tenant);
          await role(db, null);

          const r = await attempt(
            db,
            "UPDATE public.payment_event_cases SET kind = kind WHERE id = $1",
            [readRow(opened).id],
          );

          expect([r.code, r.message]).toEqual([
            "42501",
            "payment_event_case_guard_only",
          ]);
        }));
    });

    describe("the migration", () => {
      it("F8: M1's preflight refuses 55000, changing nothing, while 20261126190000's function is missing or a line-based donation exists", () =>
        inTx(db, async () => {
          const fx = await seedTwoTenants(db);

          const name = readdirSync(MIGRATIONS).find((n) =>
            /^20261127030000_.*\.sql$/.test(n),
          );

          assert.isDefined(name);

          const text = readFileSync(path.join(MIGRATIONS, name), "utf-8");

          const preflight = /\nDO \$\$\nBEGIN\n[\s\S]*?\nEND\n\$\$;\n/.exec(
            text,
          )?.[0];

          expect(preflight).toBeDefined();
          assert.isDefined(preflight);
          await role(db, null);
          await db.query(
            "ALTER FUNCTION private.refuse_sealed_truncate() RENAME TO refuse_sealed_truncate_moved",
          );
          const missing = await attempt(db, preflight);
          expect([missing.code, missing.message]).toEqual([
            "55000",
            "m1_preflight_sealed_truncate_missing",
          ]);
          await db.query(
            "ALTER FUNCTION private.refuse_sealed_truncate_moved() RENAME TO refuse_sealed_truncate",
          );
          await giftIntake(db, fx.A);
          await role(db, null);
          const present = await attempt(db, preflight);
          expect([present.code, present.message]).toEqual([
            "55000",
            "m1_preflight_line_based_donation_exists",
          ]);
        }));

      it("F8: M3 gives a request parked before it its reason (the unknown outcome it parked for) before it validates its checks, so a database holding one applies it cleanly; its statements run in the file's order (D-18, AL-2681 issue 2857 item 12)", () =>
        inTx(db, async () => {
          const fx = await seedTwoTenants(db);
          const intake = await giftIntake(db, fx.A);

          const op = readRowId(
            (await enqueue(db, fx.A, intake.donationId)).rows[0],
          );

          await claim(db, op);
          await report(db, op, 1, {
            result: "unknown",
            retry_delay_seconds: 30,
            error_code: "stripe_timeout",
          });
          expect(
            (
              await guardUpdate(
                db,
                fx.A.tenant,
                "UPDATE public.donation_saga_outbox SET status = 'parked' WHERE id = $1",
                [op],
              )
            ).ok,
          ).toBe(true);

          const name = readdirSync(MIGRATIONS).find((n) =>
            /^20261127030200_.*\.sql$/.test(n),
          );

          assert.isDefined(name);

          const text = readFileSync(path.join(MIGRATIONS, name), "utf-8");

          const check =
            /ADD CONSTRAINT donation_saga_outbox_park_reason_check\s+CHECK \(([\s\S]*?)\n {4}\) NOT VALID/.exec(
              text,
            )?.[1];

          assert.isDefined(check);

          const backfill =
            /\nALTER TABLE public\.donation_saga_outbox DISABLE TRIGGER donation_saga_outbox_provider_rules;[\s\S]*?ENABLE TRIGGER donation_saga_outbox_provider_rules;\n/.exec(
              text,
            )?.[0] ?? "";

          await role(db, null);
          await db.query(
            "ALTER TABLE public.donation_saga_outbox DROP CONSTRAINT donation_saga_outbox_park_reason_check",
          );
          await db.query("SET LOCAL session_replication_role = replica");
          await db.query(
            "UPDATE public.donation_saga_outbox SET park_reason = NULL WHERE id = $1",
            [op],
          );
          await db.query("SET LOCAL session_replication_role = origin");
          await db.query(
            `ALTER TABLE public.donation_saga_outbox ADD CONSTRAINT donation_saga_outbox_park_reason_check CHECK (${check}) NOT VALID`,
          );

          if (backfill) {
            await db.query(backfill);
          }

          const validated = await attempt(
            db,
            "ALTER TABLE public.donation_saga_outbox VALIDATE CONSTRAINT donation_saga_outbox_park_reason_check",
          );

          expect([validated.ok, validated.code ?? null]).toEqual([true, null]);
          await expect(requestRow(db, op)).resolves.toMatchObject({
            status: "parked",
            park_reason: "outcome_unknown",
          });
        }));
    });

    it("a staff-abandoned intake's gift and observation stay absent when its cancel is reported canceled; the intake stays abandoned by staff (D-18, AL-2681 fix round F14: abandoned by staff, as the title says, not aged and swept)", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const intake = await giftIntake(db, fx.A);
        const pi = paymentIntent();
        await recordReference(db, intake.donationId, pi);
        expect(
          (
            await guardUpdate(
              db,
              fx.A.tenant,
              "UPDATE public.donations SET status = 'abandoned', abandoned_by = 'staff' WHERE id = $1",
              [intake.donationId],
            )
          ).ok,
        ).toBe(true);
        await expect(intakeRow(db, intake.donationId)).resolves.toMatchObject({
          status: "abandoned",
          abandoned_by: "staff",
        });

        const canceled = await storeEvent(db, fx.A, {
          type: "payment_intent.canceled",
          pi,
          amount: intake.amount,
        });

        await expect(work(db, canceled.id)).resolves.toMatchObject({
          outcome: "applied",
          status: "abandoned",
        });
        await expect(intakeRow(db, intake.donationId)).resolves.toMatchObject({
          status: "abandoned",
          abandoned_by: "staff",
        });
        const rows = await moneyRows(db, fx.A.tenant);
        expect([rows.gifts, rows.observations]).toEqual([[], []]);
      }));
  },
);
