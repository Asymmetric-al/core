import { isRecord } from "../../../../packages/api/src/shared/json-coerce";
import { createProviderSession } from "../shared/provider-session";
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
  asCaller,
  claim,
  enqueue,
  guardUpdate,
  report,
  replica,
  enterAs,
  giftIntake,
  giftOf,
  inTx,
  pay,
  paymentIntent,
  work,
  recordReference,
  removeTwoTenants,
  role,
  seedTwoTenants,
  staff,
  storeEvent,
} from "./wp8a-rest1-harness";
import type { Fixture, Side, Staff } from "./wp8a-rest1-harness";
import {
  readInteger,
  readRow,
  readRowId,
  readStagedGift,
  readText,
} from "./postgres-result";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the real reconciliation database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

const readPage =
  "SELECT public.run_local_giving_reconciliation($1::uuid) AS page";

async function intakes(db: Client, side: Side, count: number) {
  const ids = Array.from({ length: count }, () => randomUUID()).sort();
  await enterAs(db, "tenant_guard", side.tenant);
  await db.query(
    `INSERT INTO public.donations
       (id, tenant_id, legal_entity_id, payment_account_binding_id, provider_account_ref,
        livemode, amount, currency, is_anonymous)
     SELECT id, $2, $3, $4, $5, false, 100, 'usd', false FROM unnest($1::uuid[]) AS id`,
    [ids, side.tenant, side.entity, side.binding, side.account],
  );
  await db.query(
    `INSERT INTO public.donation_intake_lines
       (tenant_id, donation_id, legal_entity_id, line_number, fund_id, amount, is_fee_cover)
     SELECT $2, id, $3, 1, $4, 100, false FROM unnest($1::uuid[]) AS id`,
    [ids, side.tenant, side.entity, side.fund],
  );
  await role(db, null);

  return ids;
}

async function observedPayment(db: Client, side: Side, id: string) {
  const event = await storeEvent(db, side, { amount: 100 });
  await recordReference(db, id, event.pi);

  const inserted = await db.query(
    `INSERT INTO public.payment_observations
       (tenant_id, donation_id, event_id, provider_account_ref, livemode, payment_object_id,
        effect_kind, provider_created_at, amount, currency)
     VALUES ($1,$2,$3,$4,false,$5,'succeeded',now(),100,'usd')`,
    [side.tenant, id, event.id, side.account, event.pi],
  );

  expect(inserted.rowCount).toBe(1);
}

describe.skipIf(!ADMIN_URL)(
  "local giving reconciliation in a staff session",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    let fx: Fixture;
    let finance: Staff;
    let other: Staff;
    let viewer: Staff;
    let localIds: string[];
    let foreignId: string;

    beforeAll(async () => {
      await db.connect();
      await db.query("BEGIN");

      try {
        fx = await seedTwoTenants(db);
        finance = await staff(db, fx.A, "finance");
        other = await staff(db, fx.B, "finance");
        viewer = await staff(db, fx.A, "development");
        await db.query(
          "UPDATE authz.memberships SET role='donor', staff_role=NULL WHERE id=$1",
          [viewer.assignment],
        );
        localIds = await intakes(db, fx.A, 52);
        const [foreign] = await intakes(db, fx.B, 1);
        assert.isDefined(foreign);
        foreignId = foreign;
        const [firstLocal, secondLocal] = localIds;
        const lastLocal = localIds[51];
        assert.isDefined(firstLocal);
        assert.isDefined(lastLocal);
        assert.isDefined(secondLocal);
        await observedPayment(db, fx.A, firstLocal);
        await observedPayment(db, fx.A, lastLocal);
        await observedPayment(db, fx.B, foreignId);
        await observedPayment(db, fx.A, secondLocal);

        const abandoned = await db.query(
          "UPDATE public.donations SET status='abandoned', abandoned_by='sweep' WHERE id=ANY($1::uuid[])",
          [[localIds[1], localIds[2]]],
        );

        assert.strictEqual(abandoned.rowCount, 2);
        await db.query("COMMIT");
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }
    });

    afterAll(async () => {
      try {
        if (fx !== undefined) {
          await removeTwoTenants(db, fx);
        }

        for (const person of [finance, other, viewer]) {
          if (person !== undefined) {
            await db.query("DELETE FROM auth.users WHERE id=$1", [person.user]);
          }
        }
      } finally {
        await db.end();
      }
    });

    it("finds every observed payment once across pages, including an abandoned intake", async () => {
      await inTx(db, async () => {
        const first = await asCaller(db, finance, readPage, [null]);

        const firstPage: unknown = expect.objectContaining({
          nextCursor: localIds[49],
          checkedCounts: { intakes: 50, paid: 2, staged: 0, posted: 0 },
          findings: [
            { donationId: localIds[0], reason: "paid_not_staged" },
            { donationId: localIds[1], reason: "paid_not_staged" },
          ],
        });

        expect(first.rows).toEqual([
          {
            page: firstPage,
          },
        ]);
        const last = await asCaller(db, finance, readPage, [localIds[49]]);

        const lastPage: unknown = expect.objectContaining({
          nextCursor: null,
          checkedCounts: { intakes: 2, paid: 1, staged: 0, posted: 0 },
          findings: [{ donationId: localIds[51], reason: "paid_not_staged" }],
        });

        expect(last.rows).toEqual([
          {
            page: lastPage,
          },
        ]);
      });
    });

    it("reports the paid case when the applier leaves a staff-abandoned intake unstaged", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const caller = await staff(db, A, "finance");
        const intake = await giftIntake(db, A);
        const pi = paymentIntent();
        await recordReference(db, intake.donationId, pi);
        expect(
          (
            await db.query(
              "UPDATE public.donations SET status='abandoned',abandoned_by='staff' WHERE id=$1",
              [intake.donationId],
            )
          ).rowCount,
        ).toBe(1);
        const event = await storeEvent(db, A, { pi, amount: intake.amount });
        await expect(work(db, event.id)).resolves.toMatchObject({
          outcome: "case_opened",
          kind: "paid_after_abandon",
        });

        const evidence = await db.query(
          `SELECT d.status, EXISTS(SELECT FROM public.payment_observations o WHERE o.donation_id=d.id) AS observed
        FROM public.donations d WHERE d.id=$1`,
          [intake.donationId],
        );

        expect(evidence.rows).toEqual([
          { status: "abandoned", observed: false },
        ]);
        expect(
          (await asCaller(db, caller, readPage, [null])).rows[0]?.page,
        ).toMatchObject({
          findings: [
            { donationId: intake.donationId, reason: "paid_not_staged" },
          ],
          checkedCounts: { paid: 1, staged: 0, posted: 0 },
        });
      }));

    it("reports a signed success attached to an exhausted open repair case", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const actor = await staff(db, A, "admin");
        const foreign = await staff(db, B, "admin");

        const intake = await giftIntake(db, A);
        const queued = await enqueue(db, A, intake.donationId);
        const op = readRowId(queued.rows[0]);
        await replica(
          db,
          "update public.donation_saga_outbox set max_attempts=1 where id=$1",
          [op],
        );
        const sent = await claim(db, op, 900);
        await expect(
          report(db, op, Number(sent.attempt), {
            result: "unknown",
            retry_delay_seconds: 30,
          }),
        ).resolves.toMatchObject({ outcome: "parked" });

        const signed = await storeEvent(db, A, {
          pi: paymentIntent(),
          amount: intake.amount,
          metadata: { asym_operation: op, asym_intake: intake.donationId },
        });

        await expect(work(db, signed.id)).resolves.toMatchObject({
          outcome: "case_evidence",
          effect: "succeeded",
        });
        expect(
          (await asCaller(db, actor, readPage, [null])).rows[0]?.page,
        ).toMatchObject({
          findings: [
            { donationId: intake.donationId, reason: "paid_not_staged" },
          ],
        });
        expect(
          (await asCaller(db, foreign, readPage, [null])).rows[0]?.page,
        ).toMatchObject({ findings: [] });
      }));

    it.each(["paid_while_parked", "paid_after_abandon"] as const)(
      "counts %s once without a recorded payment object and checks a later reference",
      (kind) =>
        inTx(db, async () => {
          const { A } = await seedTwoTenants(db);
          const caller = await staff(db, A, "finance");
          const intake = await giftIntake(db, A);

          const op = readRowId(
            (await enqueue(db, A, intake.donationId)).rows[0],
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
                A.tenant,
                "UPDATE public.donation_saga_outbox SET status='parked' WHERE id=$1",
                [op],
              )
            ).ok,
          ).toBe(true);
          const pi = paymentIntent();

          const abandoned =
            kind === "paid_after_abandon"
              ? await db.query(
                  "UPDATE public.donations SET status='abandoned', abandoned_by='staff' WHERE id=$1",
                  [intake.donationId],
                )
              : undefined;

          expect(abandoned?.rowCount).toBe(
            kind === "paid_after_abandon" ? 1 : undefined,
          );

          for (let i = 0; i < 2; i++) {
            const event = await storeEvent(db, A, {
              pi,
              amount: intake.amount,
              metadata: { asym_operation: op, asym_intake: intake.donationId },
            });

            await expect(work(db, event.id)).resolves.toMatchObject({
              outcome: "case_opened",
              kind,
            });
          }

          await role(db, null);

          const recorded = await db.query(
            "SELECT stripe_payment_intent_id FROM public.donations WHERE id=$1",
            [intake.donationId],
          );

          expect(recorded.rows).toEqual([{ stripe_payment_intent_id: null }]);
          expect(
            (await asCaller(db, caller, readPage, [null])).rows[0]?.page,
          ).toMatchObject({
            findings: [
              { donationId: intake.donationId, reason: "paid_not_staged" },
            ],
            checkedCounts: { paid: 1, staged: 0 },
          });
          await recordReference(db, intake.donationId, paymentIntent());
          expect(
            (await asCaller(db, caller, readPage, [null])).rows[0]?.page,
          ).toMatchObject({ findings: [], checkedCounts: { paid: 0 } });
        }),
    );

    it("distinguishes a staged payment awaiting review from a posted gift", async () => {
      await inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const caller = await staff(db, A, "finance");
        const intake = await giftIntake(db, A);
        await pay(db, intake);
        const gift = await giftOf(db, intake.donationId);
        expect(gift?.id).toBeDefined();
        const first = await asCaller(db, caller, readPage, [null]);
        expect(first.rows[0]?.page).toMatchObject({
          checkedCounts: { paid: 1, staged: 1, posted: 0 },
          findings: [],
        });

        const revision = await db.query(
          "SELECT updated_at::text FROM public.staged_gifts WHERE id=$1",
          [readStagedGift(gift).id],
        );

        const posted = await asCaller(
          db,
          caller,
          "SELECT public.approve_and_post_staged_gift($1,$2,$3,$4,$5) AS result",
          [
            A.tenant,
            readStagedGift(gift).id,
            readRow(revision.rows[0]).updated_at,
            randomUUID(),
            "Checked local gift",
          ],
        );

        expect(posted.rows[0]?.result).toHaveProperty("posted_gift_id");
        const last = await asCaller(db, caller, readPage, [null]);
        expect(last.rows[0]?.page).toMatchObject({
          checkedCounts: { paid: 1, staged: 1, posted: 1 },
          findings: [],
        });
      });
    });

    it.each([
      "public.run_local_giving_reconciliation(uuid)",
      "tenant_guard.run_local_giving_reconciliation(uuid,uuid)",
    ])(
      "allows only authenticated API callers to execute %s",
      async (signature) => {
        const grants = await db.query(
          `SELECT has_function_privilege('authenticated',$1,'execute') AS staff,
        has_function_privilege('anon',$1,'execute') AS anon,
        has_function_privilege('service_role',$1,'execute') AS service`,
          [signature],
        );

        expect(grants.rows).toEqual([
          { staff: true, anon: false, service: false },
        ]);
      },
    );

    it("binds the answer and cursor to the selected assignment of a dual member", () =>
      inTx(db, async () => {
        const { rows } = await db.query(
          `INSERT INTO authz.memberships (user_id,tenant_id,role,staff_role,is_active)
        VALUES ($1,$2,'staff','finance',true) RETURNING id`,
          [finance.user, fx.B.tenant],
        );

        const alsoB = {
          user: finance.user,
          tenant: fx.B.tenant,
          assignment: readRowId(rows[0]),
        };

        expect(
          (await asCaller(db, alsoB, readPage, [null])).rows[0]?.page,
        ).toMatchObject({
          checkedCounts: { intakes: 1, paid: 1 },
          findings: [{ donationId: foreignId, reason: "paid_not_staged" }],
        });
        expect(
          (await asCaller(db, finance, readPage, [localIds[49]])).rows[0]?.page,
        ).toMatchObject({
          checkedCounts: { intakes: 2, paid: 1 },
          findings: [{ donationId: localIds[51], reason: "paid_not_staged" }],
        });
        const absent = await asCaller(db, finance, readPage, [randomUUID()]);
        expect(absent.code).toBe("P0002");
        await expect(
          asCaller(db, finance, readPage, [foreignId]),
        ).resolves.toEqual(absent);

        for (const cursor of [foreignId, randomUUID()]) {
          const denied = await asCaller(
            db,
            finance,
            "SELECT tenant_guard.run_local_giving_reconciliation($1,$2)",
            [fx.B.tenant, cursor],
          );

          expect(denied).toMatchObject({ ok: false, code: "42501", rows: [] });
        }
      }));

    it.each([
      "posted_stage_without_posted_gift",
      "posted_gift_stage_mismatch",
    ] as const)(
      "reports a historical stage inconsistency: %s",
      async (reason) =>
        await inTx(db, async () => {
          const { A } = await seedTwoTenants(db);
          const caller = await staff(db, A, "finance");
          const intake = await giftIntake(db, A);
          await pay(db, intake);
          const stage = await giftOf(db, intake.donationId);
          expect(stage?.id).toBeDefined();

          let hasPostedGift = false;

          if (reason === "posted_gift_stage_mismatch") {
            const revision = await db.query(
              "SELECT updated_at::text FROM public.staged_gifts WHERE id=$1",
              [readStagedGift(stage).id],
            );

            const posted = await asCaller(
              db,
              caller,
              "SELECT public.approve_and_post_staged_gift($1,$2,$3,$4,$5) AS result",
              [
                A.tenant,
                readStagedGift(stage).id,
                readRow(revision.rows[0]).updated_at,
                randomUUID(),
                "Verified payment",
              ],
            );

            hasPostedGift = Object.hasOwn(
              readRow(posted.rows[0]?.result),
              "posted_gift_id",
            );
          }

          expect(hasPostedGift).toBe(reason === "posted_gift_stage_mismatch");

          await db.query("SET LOCAL session_replication_role = replica");

          const changed = await db.query(
            "UPDATE public.staged_gifts SET status=$2 WHERE id=$1",
            [
              readStagedGift(stage).id,
              reason === "posted_stage_without_posted_gift"
                ? "posted"
                : "needs_review",
            ],
          );

          await db.query("SET LOCAL session_replication_role = origin");
          expect(changed.rowCount).toBe(1);
          expect(
            (await asCaller(db, caller, readPage, [null])).rows[0]?.page,
          ).toMatchObject({
            status: "failed",
            findings: [{ donationId: intake.donationId, reason }],
            checkedCounts: {
              intakes: 1,
              paid: 1,
              staged: 1,
              posted: reason === "posted_gift_stage_mismatch" ? 1 : 0,
            },
          });
        }),
    );

    it("refuses the missing capability and treats a foreign cursor as an absent one", async () => {
      await inTx(db, async () => {
        const own = await asCaller(db, other, readPage, [null]);
        expect(own.rows[0]?.page).toMatchObject({
          findings: [{ donationId: foreignId, reason: "paid_not_staged" }],
        });

        const direct = await asCaller(
          db,
          finance,
          "SELECT tenant_guard.run_local_giving_reconciliation($1,$2)",
          [fx.B.tenant, foreignId],
        );

        expect(direct).toMatchObject({ ok: false, code: "42501", rows: [] });
        const missing = await asCaller(db, finance, readPage, [randomUUID()]);
        expect(missing.code).toBe("P0002");
        await expect(
          asCaller(db, finance, readPage, [foreignId]),
        ).resolves.toEqual(missing);

        for (const cursor of [null, foreignId]) {
          expect((await asCaller(db, viewer, readPage, [cursor])).code).toBe(
            "42501",
          );
        }

        expect((await asCaller(db, finance, readPage, [null], null)).code).toBe(
          "42501",
        );
        expect(
          (
            await asCaller(db, finance, readPage, [null], {
              "x-asym-tenant": finance.tenant,
            })
          ).code,
        ).toBe("42501");
      });
    });

    it.each([
      "expired session",
      "suspended organization",
      "absent assignment",
    ] as const)(
      "matches the auto-posting settings command for %s",
      async (state) =>
        await inTx(db, async () => {
          const caller = await staff(db, fx.A, "admin");

          const session = await createProviderSession(
            db,
            caller.user,
            caller.tenant,
          );

          let revoked;

          if (state === "expired session") {
            revoked = await db.query(
              "UPDATE auth.sessions SET not_after=now()-interval '1 minute' WHERE id=$1",
              [session],
            );
          } else if (state === "suspended organization") {
            revoked = await db.query(
              "UPDATE public.tenants SET status='suspended' WHERE id=$1",
              [caller.tenant],
            );
          } else {
            revoked = await db.query(
              "UPDATE authz.memberships SET is_active=false WHERE id=$1",
              [caller.assignment],
            );
          }

          expect(revoked.rowCount).toBe(1);

          await db.query(
            "SELECT set_config('request.jwt.claims',$1,true),set_config('request.headers',$2,true)",
            [
              JSON.stringify({
                role: "authenticated",
                sub: caller.user,
                session_id: session,
              }),
              JSON.stringify({
                "x-asym-tenant": caller.tenant,
                "x-asym-assignment": caller.assignment,
              }),
            ],
          );
          await role(db, "authenticated");

          async function denial(sql: string, params: unknown[]) {
            await db.query("SAVEPOINT refused_read");

            try {
              await db.query(sql, params);

              return null;
            } catch (error) {
              if (!isRecord(error)) {
                throw error;
              }

              return { code: error.code, hint: error.hint };
            } finally {
              await db.query("ROLLBACK TO SAVEPOINT refused_read");
              await db.query("RELEASE SAVEPOINT refused_read");
            }
          }

          const expected = await denial(
            "SELECT public.set_auto_posting_enabled($1,false,'Review setting')",
            [caller.tenant],
          );

          expect(expected).toEqual({
            code: "42501",
            hint: state === "expired session" ? "SESSION_EXPIRED" : undefined,
          });
          await expect(denial(readPage, [null])).resolves.toEqual(expected);
        }),
    );

    it("gives two simultaneous callers the same findings and records each run once", async () => {
      const second = new Client({ connectionString: ADMIN_URL });
      await second.connect();

      const countRuns = async () =>
        readInteger(
          readRow(
            (
              await db.query(
                "SELECT count(*)::int AS n FROM public.giving_reconciliation_runs WHERE tenant_id=$1",
                [fx.A.tenant],
              )
            ).rows[0],
          ).n,
        );

      const runIds: string[] = [];

      try {
        const before = await countRuns();

        const settled = await Promise.allSettled(
          [db, second].map(async (client) => {
            await client.query("BEGIN");

            try {
              const page = await asCaller(client, finance, readPage, [
                localIds[49],
              ]);

              expect(page.ok).toBe(true);
              await client.query("COMMIT");
              runIds.push(readText(readRow(readRow(page.rows[0]).page).runId));

              return page.rows;
            } catch (error) {
              await client.query("ROLLBACK");
              throw error;
            }
          }),
        );

        for (const result of settled) {
          if (result.status === "rejected") {
            throw result.reason;
          }
        }

        const pages = settled.flatMap((result) =>
          result.status === "fulfilled" ? [result.value] : [],
        );

        const [first, secondPage] = pages.map((rows) =>
          readRow(readRow(rows[0]).page),
        );

        assert.isDefined(first);
        assert.isDefined(secondPage);
        const { runId: firstRun, ...firstPage } = first;
        const { runId: otherRun, ...otherPage } = secondPage;

        expect(firstPage).toEqual(otherPage);
        expect(firstRun).not.toBe(otherRun);
        await expect(countRuns()).resolves.toBe(before + 2);
      } finally {
        try {
          await db.query(
            "DELETE FROM public.giving_reconciliation_runs WHERE tenant_id=$1 AND id = ANY($2::uuid[])",
            [fx.A.tenant, runIds],
          );
        } finally {
          await second.end();
        }
      }
    });
  },
);
