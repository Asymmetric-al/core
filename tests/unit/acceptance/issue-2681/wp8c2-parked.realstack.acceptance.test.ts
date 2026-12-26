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
  ageIntake,
  attempt,
  endClean,
  existingDonor,
  setThreshold,
  worker,
  IN_MIGRATE_JOB,
  apply,
  asCaller,
  blockedBy,
  claim,
  claimEvent,
  enqueue,
  enterAs,
  giftIntake,
  giftOf,
  inTx,
  makeDue,
  paymentIntent,
  pidOf,
  recordReference,
  replica,
  report,
  role,
  rowOf,
  seedTwoTenants,
  staff,
  storeEvent,
  windowEndsIn,
} from "./wp8a-rest2a-harness";
import type { Side, Staff } from "./wp8a-rest2a-harness";
import {
  readCommand,
  readInteger,
  readRow,
  readRowId,
  readRows,
  readStagedGift,
  readText,
} from "./postgres-result";
import type { Tables } from "@asym/database/types";

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new TypeError("Missing required fixture value");
  }

  return value;
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires migrated PostgreSQL", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("staff resolution of parked provider work", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  beforeAll(() => db.connect());

  afterAll(() => endClean(db));

  async function operation(side: Side, unknown = false) {
    const gift = await giftIntake(db, side);
    const queued = await enqueue(db, side, gift.donationId);
    expect(queued.ok).toBe(true);
    const id = readRowId(queued.rows[0]);
    await replica(
      db,
      "update public.donation_saga_outbox set max_attempts=1 where id=$1",
      [id],
    );
    const sent = await claim(db, id, 900);
    expect(sent.outcome).toBe("claimed");

    const result = await report(db, id, Number(sent.attempt), {
      result: unknown ? "unknown" : "not_performed",
      retry_delay_seconds: 30,
    });

    expect(result.outcome).toBe(unknown ? "parked" : "dead_letter");

    return { id, gift };
  }

  const read = (
    c: Client,
    who: Staff,
    limit = 50,
    before: string | null = null,
    id: string | null = null,
  ) =>
    asCaller(c, who, "select public.parked_provider_work($1,$2,$3) r", [
      before,
      id,
      limit,
    ]);

  function parkedItems(row: unknown) {
    const { items } = readCommand(row);

    if (!Array.isArray(items)) {
      throw new TypeError("Expected parked provider items");
    }

    return readRows(items);
  }

  const resolve = (
    c: Client,
    who: Staff,
    id: string,
    action: string,
    opts: {
      generation?: number;
      kind?: string;
      proof?: string;
      lines?: {
        fund_id?: string;
        missionary_id?: string | null;
        amount: number;
      }[];
    } = {},
  ) =>
    asCaller(
      c,
      who,
      "select public.resolve_parked_provider_work($1,$2,$3,$4,$5,true,$6,$7::jsonb) r",
      [
        opts.kind ?? "operation",
        id,
        opts.generation ?? 1,
        action,
        "Reviewed payment evidence",
        opts.proof ?? null,
        opts.lines === undefined ? null : JSON.stringify(opts.lines),
      ],
    );

  async function evidence(
    side: Side,
    op: string,
    pi = paymentIntent(),
    type = "payment_intent.succeeded",
    amount = 10_300,
    received?: number,
  ) {
    const owner = readRows(
      (
        await db.query(
          "select donation_id from public.donation_saga_outbox where id=$1",
          [op],
        )
      ).rows,
    )[0];

    return await storeEvent(db, side, {
      pi,
      type,
      amount,
      received,
      metadata: { asym_operation: op, asym_intake: owner?.donation_id },
    });
  }

  async function machine(sql: string, args: unknown[]) {
    await role(db, null);
    await db.query("select set_config('app.current_tenant_id','',true)");
    await role(db, "service_role");
    const result = await attempt(db, sql, args);
    await role(db, null);
    expect(result.ok, result.message).toBe(true);

    return readCommand(result.rows[0]);
  }

  async function readyToPost(side: Side, admin: Staff, stage: string) {
    const revision = async () =>
      readText(
        readRow(
          (
            await db.query(
              "select updated_at::text rev from public.staged_gifts where id=$1",
              [stage],
            )
          ).rows[0],
        ).rev,
      );

    const donor = await existingDonor(db, side, {
      name: "Reviewed Giver",
      email: "reviewed@example.test",
    });

    await db.query(
      "update public.legal_entities set tax_id='99-0011223' where id=$1",
      [side.entity],
    );

    const linked = await asCaller(
      db,
      admin,
      "select public.relink_staged_gift_donor($1,$2,$3,$4,$5) r",
      [side.tenant, stage, donor, await revision(), "Reviewed donor evidence"],
    );

    expect(linked.ok, linked.message).toBe(true);

    const hold = readRowId(
      (
        await db.query(
          "select id from public.staged_gift_holds where staged_gift_id=$1 and reason='provider_adoption_review'",
          [stage],
        )
      ).rows[0],
    );

    const cleared = await asCaller(
      db,
      admin,
      "select public.resolve_gift_hold($1,$2,$3) r",
      [side.tenant, hold, "Reviewed capture and allocations"],
    );

    expect(cleared.ok, cleared.message).toBe(true);

    return async () =>
      await asCaller(
        db,
        admin,
        "select public.approve_and_post_staged_gift($1,$2,$3,$4,$5) r",
        [
          side.tenant,
          stage,
          await revision(),
          randomUUID(),
          "Post reviewed allocations",
        ],
      );
  }

  async function staffFund(side: Side) {
    return readRowId(
      (
        await db.query(
          "insert into public.funds(tenant_id,legal_entity_id,name,public_visibility) values($1,$2,'Staff choice','direct_link_only') returning id",
          [side.tenant, side.entity],
        )
      ).rows[0],
    );
  }

  const postedPurposes = async (gift: string) =>
    (
      await db.query(
        "select purpose_snapshot as purpose from public.posted_gift_lines where posted_gift_id=$1 order by line_number",
        [gift],
      )
    ).rows.map((row) => readRow(row).purpose);

  it.each(["refund", "dispute"] as const)(
    "binds pending and settled %s evidence to the reviewed partial capture",
    (kind) =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const admin = await staff(db, A, "admin");

        const op = await operation(A, true);
        const pi = paymentIntent();

        await recordReference(db, op.gift.donationId, pi);

        const paid = await evidence(
          A,
          op.id,
          pi,
          "payment_intent.succeeded",
          10_300,
          7800,
        );

        const lease = await claimEvent(db, paid.id);
        await expect(
          apply(db, paid.id, Number(lease.attempt)),
        ).resolves.toMatchObject({
          outcome: "contradiction",
        });

        const chosen = await staffFund(A);

        const saved = await resolve(db, admin, op.id, "adopt", {
          proof: paid.id,
          lines: [{ fund_id: chosen, amount: 7800 }],
        });

        expect(saved.ok, saved.message).toBe(true);

        const target = readText(readCommand(saved.rows[0]).donationId);
        const stage = readStagedGift(await giftOf(db, target)).id;

        const recon = await asCaller(
          db,
          admin,
          "select public.run_local_giving_reconciliation(null) r",
          [],
        );

        expect
          .soft(recon.rows[0]?.r)
          .toMatchObject({ status: "succeeded", findings: [] });
        expect
          .soft(
            (
              await db.query(
                "select donation_id from public.payment_observations where event_id=$1",
                [paid.id],
              )
            ).rows,
          )
          .toEqual([{ donation_id: target }]);

        const post = await readyToPost(A, admin, stage);

        const inbound = () =>
          storeEvent(db, A, {
            type:
              kind === "refund" ? "refund.updated" : "charge.dispute.closed",
            payload: (base) => ({
              ...base,
              data: {
                object: {
                  object: kind,
                  id:
                    (kind === "refund" ? "re_" : "du_") +
                    randomUUID().replaceAll("-", ""),
                  status: kind === "refund" ? "succeeded" : "lost",
                  currency: "usd",
                  amount: 7800,
                  livemode: false,
                  payment_intent: pi,
                },
              },
            }),
          });

        await db.query("savepoint pending_event");
        await inbound();
        expect.soft(await post()).toMatchObject({
          ok: false,
          code: "23514",
          message: "staged_gift_deferred_event",
        });
        await db.query("rollback to savepoint pending_event");
        const posted = await post();
        expect(posted.ok, posted.message).toBe(true);

        const e = await inbound();
        const c = await claimEvent(db, e.id);

        await expect(
          machine("select public.defer_payment_event($1,$2) r", [
            e.id,
            c.attempt,
          ]),
        ).resolves.toMatchObject({ outcome: "deferred" });

        const job = await machine(
          `select public.claim_deferred_${kind}($1) r`,
          [e.id],
        );

        expect(job.claimed).toBe(true);
        await expect(
          machine(`select public.reduce_deferred_${kind}($1,$2) r`, [
            e.id,
            job.attempt,
          ]),
        ).resolves.toMatchObject({ outcome: "applied" });
        const gift = readText(readCommand(posted.rows[0]).posted_gift_id);

        await expect(postedPurposes(gift)).resolves.toMatchObject([
          {
            identity: { fund_id: chosen, fund_name: "Staff choice" },
            identity_as_of: "posting",
            coverage: { amount: 7800, currency: "usd" },
            allocation: {
              state: "changed_in_review",
              donor_lines: [
                {
                  fund_id: A.fund,
                  amount: 10_300,
                  line_number: 1,
                  identity_as_of: "giving",
                },
              ],
            },
            donor_terms: {
              state: "not_captured",
              evidence: {
                reference: {
                  donation_id: op.gift.donationId,
                  line_number: null,
                },
              },
            },
          },
        ]);
        expect(
          readRow(
            (
              await db.query(
                "select sum(amount_delta_cents)::int cents from public.posted_gift_entries where posted_gift_id=$1",
                [gift],
              )
            ).rows[0],
          ).cents,
        ).toBe(-7800);
        expect(
          (
            await db.query(
              "select fact_reason,total_amount_cents::int cents from public.gift_receipt_facts where posted_gift_id=$1 order by facts_version",
              [gift],
            )
          ).rows,
        ).toEqual([
          { fact_reason: "initial", cents: 7800 },
          { fact_reason: "void", cents: 0 },
        ]);
      }),
  );

  it("keeps the prior processing observation on its source and carries an open dispute reservation to the active intake", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const admin = await staff(db, A, "admin");
      const op = await operation(A, true);
      const pi = paymentIntent();

      await recordReference(db, op.gift.donationId, pi);

      const pending = await storeEvent(db, A, {
        pi,
        type: "payment_intent.processing",
      });

      const observe = (event: string) =>
        attempt(
          db,
          "insert into public.payment_observations(tenant_id,donation_id,event_id,provider_account_ref,livemode,payment_object_id,effect_kind,provider_created_at,amount,currency) values($1,$2,$3,$4,false,$5,'processing',now(),10300,'usd')",
          [A.tenant, op.gift.donationId, event, A.account, pi],
        );

      await enterAs(db, "tenant_guard", A.tenant);
      expect((await observe(pending.id)).ok).toBe(true);
      await role(db, null);
      const dispute = `du_${randomUUID().replaceAll("-", "")}`;

      const e = await storeEvent(db, A, {
        type: "charge.dispute.created",
        payload: (base) => ({
          ...base,
          data: {
            object: {
              object: "dispute",
              id: dispute,
              status: "needs_response",
              amount: 3500,
              currency: "usd",
              payment_intent: pi,
              livemode: false,
            },
          },
        }),
      });

      const c = await claimEvent(db, e.id);
      await machine("select public.defer_payment_event($1,$2) r", [
        e.id,
        c.attempt,
      ]);

      const claimed = await machine(
        "select public.claim_deferred_dispute($1) r",
        [e.id],
      );

      await expect(
        machine("select public.reduce_deferred_dispute($1,$2) r", [
          e.id,
          claimed.attempt,
        ]),
      ).resolves.toMatchObject({ outcome: "applied" });

      const paid = await evidence(
        A,
        op.id,
        pi,
        "payment_intent.succeeded",
        10_300,
        7800,
      );

      const saved = await resolve(db, admin, op.id, "adopt", {
        proof: paid.id,
        lines: [{ fund_id: A.fund, amount: 7800 }],
      });

      expect(saved.ok, saved.message).toBe(true);
      const target = readText(readCommand(saved.rows[0]).donationId);
      expect(
        (
          await db.query(
            "select donation_id,reserved_cents::int cents from public.gift_disputes where dispute_id=$1",
            [dispute],
          )
        ).rows,
      ).toEqual([{ donation_id: target, cents: 3500 }]);
      expect(
        (
          await db.query(
            "select donation_id from public.payment_observations where event_id=$1",
            [pending.id],
          )
        ).rows,
      ).toEqual([{ donation_id: op.gift.donationId }]);

      const late = await storeEvent(db, A, {
        pi,
        type: "payment_intent.processing",
      });

      await enterAs(db, "tenant_guard", A.tenant);
      expect((await observe(late.id)).code).toBe("23503");
      await role(db, null);
      await db.query(
        "grant update(stripe_payment_intent_id) on public.donations to service_role",
      );
      expect(
        readRow(
          (
            await db.query(
              "select has_any_column_privilege('service_role','public.parked_provider_resolutions','SELECT') as can_read",
            )
          ).rows[0],
        ).can_read,
      ).toBe(false);

      for (const writer of ["tenant_guard", "service_role", "postgres"]) {
        await (writer === "tenant_guard"
          ? enterAs(db, writer, A.tenant)
          : role(db, writer === "postgres" ? null : writer));

        for (const reference of [pi, paymentIntent()]) {
          await expect(
            attempt(
              db,
              "update public.donations set stripe_payment_intent_id=$2 where id=$1",
              [op.gift.donationId, reference],
            ),
          ).resolves.toMatchObject({
            code: "23514",
            message: "donation_payment_reference_fixed",
          });
        }
      }
    }));

  it("reconciles the adopted object while reporting a distinct paid case on its original intake", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const f = await staff(db, A, "admin");
      const op = await operation(A, true);
      const pi = paymentIntent();

      await recordReference(db, op.gift.donationId, pi);

      const addPaidCase = async (id: string) => {
        const ev = await evidence(
          A,
          op.id,
          id,
          "payment_intent.succeeded",
          10_300,
          7800,
        );

        await enterAs(db, "tenant_guard", A.tenant);
        await db.query(
          "insert into public.payment_event_cases(tenant_id,kind,event_id,payment_object_id,donation_id,legal_entity_id) values($1,'paid_while_parked',$2,$3,$4,$5)",
          [A.tenant, ev.id, id, op.gift.donationId, A.entity],
        );
        await role(db, null);

        return ev.id;
      };

      const proof = await addPaidCase(pi);
      expect(
        (
          await resolve(db, f, op.id, "adopt", {
            proof,
            lines: [{ fund_id: A.fund, amount: 7800 }],
          })
        ).ok,
      ).toBe(true);

      const reconcile = async () =>
        readRow(
          (
            await asCaller(
              db,
              f,
              "select public.run_local_giving_reconciliation(null) r",
              [],
            )
          ).rows[0],
        ).r;

      await expect(reconcile()).resolves.toMatchObject({
        status: "succeeded",
        findings: [],
      });
      await addPaidCase(paymentIntent());
      await expect(reconcile()).resolves.toMatchObject({
        status: "failed",
        findings: [
          { donationId: op.gift.donationId, reason: "paid_not_staged" },
        ],
      });
    }));

  it.each([true, false])(
    "opens a fresh decision after another terminal claim at the same attempt (unknown=%s)",
    (unknown) =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const f = await staff(db, A, "admin");
        const op = await operation(A, unknown);

        expect((await resolve(db, f, op.id, "retry")).ok).toBe(true);
        await makeDue(db, op.id);
        await windowEndsIn(db, op.id, 30);
        await expect(claim(db, op.id, 900)).resolves.toMatchObject({
          outcome: unknown ? "parked" : "dead_letter",
        });

        const item = parkedItems((await read(db, f)).rows[0]).find(
          (v) => v.id === op.id,
        );

        const generation = readInteger(readRow(item).generation);
        expect(generation).toBe(2);

        const proof = unknown
          ? (
              await evidence(
                A,
                op.id,
                paymentIntent(),
                "payment_intent.canceled",
              )
            ).id
          : undefined;

        expect((await resolve(db, f, op.id, "abandon", { proof })).code).toBe(
          "55000",
        );

        const done = await resolve(db, f, op.id, "abandon", {
          proof,
          generation,
        });

        expect(done.ok, done.message).toBe(true);
        expect((await rowOf(db, op.id)).attempt_count).toBe(1);
      }),
  );

  it("adopts the signed success that the worker classified as request_dead_letter", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const f = await staff(db, A, "admin");
      const op = await operation(A);

      const paid = await evidence(A, op.id);
      const c = await claimEvent(db, paid.id);

      await expect(
        apply(db, paid.id, Number(c.attempt)),
      ).resolves.toMatchObject({
        outcome: "contradiction",
        reason: "request_dead_letter",
      });

      const result = await resolve(db, f, op.id, "adopt", {
        proof: paid.id,
        lines: [{ fund_id: A.fund, amount: 10_300 }],
      });

      expect(result.ok, result.message).toBe(true);
      await expect(
        giftOf(db, readText(readCommand(result.rows[0]).donationId)),
      ).resolves.toBeDefined();
    }));

  it("retires the known-unsent request after the unpaid sweep without rewriting who closed its intake", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const f = await staff(db, A, "admin");
      const op = await operation(A);

      await ageIntake(db, op.gift.donationId, 8);
      await machine("select public.abandon_unpaid_intake($1) r", [
        op.gift.donationId,
      ]);
      const result = await resolve(db, f, op.id, "abandon");
      expect(result.ok, result.message).toBe(true);
      expect(
        (
          await db.query(
            "select status,abandoned_by from public.donations where id=$1",
            [op.gift.donationId],
          )
        ).rows[0],
      ).toEqual({ status: "abandoned", abandoned_by: "sweep" });
    }));

  it("binds a comparison case by intake when signed metadata omits the operation, and closes it with the decision", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const f = await staff(db, A, "admin");
      const op = await operation(A, true);
      const pi = paymentIntent();

      await recordReference(db, op.gift.donationId, pi);

      const paid = await storeEvent(db, A, {
        pi,
        amount: 7800,
        received: 7800,
        metadata: {},
      });

      await enterAs(db, "tenant_guard", A.tenant);

      const c = readRow(
        (
          await db.query(
            "insert into public.payment_event_cases(tenant_id,kind,provenance,donation_id,legal_entity_id,provider_account_ref,livemode,payment_object_id,provider_object) values($1,'amount_mismatch','reconciliation',$2,$3,$4,false,$5,jsonb_build_object('id',$5::text,'status','succeeded','amount_received',7800,'currency','usd')) returning id",
            [A.tenant, op.gift.donationId, A.entity, A.account, pi],
          )
        ).rows[0],
      );

      const comparisons = await db.query<
        Pick<Tables<"payment_event_cases">, "id" | "payment_object_id">
      >(
        "insert into public.payment_event_cases(tenant_id,kind,provenance,provider_account_ref,livemode,payment_object_id,provider_object) select $1,'unmatched_payment','reconciliation',$2,false,id,jsonb_build_object('id',id,'status','succeeded','amount_received',7800,'currency','usd') from unnest($3::text[]) id returning id,payment_object_id",
        [A.tenant, A.account, [pi, paymentIntent()]],
      );

      await role(db, null);

      const args = {
        proof: paid.id,
        lines: [{ fund_id: A.fund, amount: 7800 }],
      };

      expect(
        (
          await resolve(db, f, readText(c.id), "adopt", {
            ...args,
            kind: "event_case",
            generation: 0,
          })
        ).code,
      ).toBe("55000");
      const saved = await resolve(db, f, op.id, "adopt", args);
      expect(saved.ok, saved.message).toBe(true);

      for (const item of comparisons.rows) {
        expect(
          readRow(
            (
              await db.query(
                "select resolution from public.payment_event_cases where id=$1",
                [item.id],
              )
            ).rows[0],
          ).resolution,
        ).toBe(item.payment_object_id === pi ? "adopted" : null);
      }

      expect(
        readRow(
          (
            await db.query(
              "select resolution from public.payment_event_cases where id=$1",
              [c.id],
            )
          ).rows[0],
        ).resolution,
      ).toBe("adopted");
    }));

  it("records the worker and threshold holds on the adopted gift", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const f = await staff(db, A, "admin");
      const op = await operation(A, true);
      const w = await worker(db, A, "restricted");

      await setThreshold(db, A, 5000);

      const paid = await storeEvent(db, A, {
        pi: paymentIntent(),
        currency: "usd",
        amount: 10_300,
        received: 7800,
        metadata: { asym_operation: op.id, asym_intake: op.gift.donationId },
      });

      const args = {
        proof: paid.id,
        lines: [{ missionary_id: w, amount: 7800 }],
      };

      const result = await resolve(db, f, op.id, "adopt", args);
      expect(result.ok, result.message).toBe(true);

      const holds = readRows(
        (
          await db.query(
            "select reason from public.staged_gift_holds where donation_id=$1 order by reason",
            [readText(readCommand(result.rows[0]).donationId)],
          )
        ).rows,
      );

      expect(holds.map((h) => h.reason)).toEqual(
        ["provider_adoption_review", "restricted_worker", "large_gift"].sort(),
      );
    }));

  it.each(["canceled", "succeeded"])(
    "closes an expired unknown cancel only with a terminal signed %s on its original PaymentIntent",
    (status) =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const f = await staff(db, A, "admin");
        const intake = await giftIntake(db, A);
        const pi = paymentIntent();

        await recordReference(db, intake.donationId, pi);
        await ageIntake(db, intake.donationId, 8);

        const op = readText(
          (
            await machine("select public.abandon_unpaid_intake($1) r", [
              intake.donationId,
            ])
          ).cancel_operation_id,
        );

        await replica(
          db,
          "update public.donation_saga_outbox set max_attempts=1 where id=$1",
          [op],
        );
        const claimed = await claim(db, op, 900);
        await expect(
          report(db, op, Number(claimed.attempt), {
            result: "unknown",
            retry_delay_seconds: 30,
          }),
        ).resolves.toMatchObject({ outcome: "parked" });
        await windowEndsIn(db, op, -5);
        const action = status === "succeeded" ? "abandon" : "adopt";
        expect((await resolve(db, f, op, action)).ok).toBe(false);

        const proof = await storeEvent(db, A, {
          pi,
          type: `payment_intent.${status}`,
          metadata: {},
          amount: 10_300,
          received: status === "succeeded" ? 10_300 : 0,
        });

        const result = await resolve(db, f, op, action, { proof: proof.id });
        expect(result.ok, result.message).toBe(true);
        expect((await rowOf(db, op)).status).toBe(
          status === "succeeded" ? "abandoned" : "adopted",
        );
        await expect(giftOf(db, intake.donationId)).resolves.toBeUndefined();
      }),
  );

  it("seals staff decisions even in replica mode and rejects a replay with different allocations", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const f = await staff(db, A, "admin");
      const op = await operation(A, true);
      const w = await worker(db, A, "standard");

      const paid = await evidence(
        A,
        op.id,
        paymentIntent(),
        "payment_intent.succeeded",
        10_300,
        7800,
      );

      const args = {
        proof: paid.id,
        lines: [
          { fund_id: A.fund.toUpperCase(), missionary_id: null, amount: 7800 },
        ],
      };

      expect((await resolve(db, f, op.id, "adopt", args)).ok).toBe(true);
      expect(
        readCommand((await resolve(db, f, op.id, "adopt", args)).rows[0])
          .replayed,
      ).toBe(true);

      for (const destination of [w, "invalid-uuid"]) {
        const conflict = await resolve(db, f, op.id, "adopt", {
          ...args,
          lines: [{ missionary_id: destination, amount: 7800 }],
        });

        expect.soft(conflict).toMatchObject({
          ok: false,
          code: "55000",
          message: "Item already decided",
          hint: "PARKED_GENERATION_CHANGED",
        });
      }

      await db.query("set local session_replication_role=replica");
      expect(
        (
          await attempt(
            db,
            "update public.parked_provider_resolutions set reason='Another reason' where item_id=$1",
            [op.id],
          )
        ).code,
      ).toBe("23514");
      expect(
        (await attempt(db, "truncate public.parked_provider_resolutions", []))
          .code,
      ).toBe("23514");
    }));

  it("pages two organizations independently, projects provider references and fences a foreign or unauthorized decision", () =>
    inTx(db, async () => {
      const { A, B } = await seedTwoTenants(db);
      const finance = await staff(db, A, "admin");
      const foreign = await staff(db, B, "admin");
      const limited = await staff(db, A, "finance");

      const a = await operation(A);
      const a2 = await operation(A, true);
      const b = await operation(B);

      const first = await read(db, finance, 1);
      expect(first.ok, first.message).toBe(true);
      const page = readCommand(first.rows[0]);
      const cursor = readRow(page.next);
      expect(page.items).toHaveLength(1);

      const second = await read(
        db,
        finance,
        1,
        readText(cursor.createdAt),
        readRowId(cursor),
      );

      expect(second.ok).toBe(true);
      expect(
        new Set([
          readRowId(parkedItems(first.rows[0])[0]),
          readRowId(parkedItems(second.rows[0])[0]),
        ]),
      ).toEqual(new Set([a.id, a2.id]));
      expect(
        parkedItems((await read(db, foreign)).rows[0]).map(readRowId),
      ).toEqual([b.id]);
      expect((await read(db, limited)).code).toBe("42501");
      expect((await resolve(db, foreign, a.id, "abandon")).code).toBe("P0002");
      expect((await resolve(db, limited, a.id, "retry")).code).toBe("42501");
      expect((await rowOf(db, a.id)).status).toBe("dead_letter");
      await db.query(
        "update public.field_policies set visible=false where surface='mission_control' and record_type='donations' and field_key='provider_account_ref'",
      );
      expect(JSON.stringify((await read(db, finance)).rows)).not.toContain(
        A.account,
      );
      await db.query("set local enable_seqscan=off");

      const source = await db.query(
        "select prosrc from pg_proc where oid='private.parked_work_page(uuid,timestamptz,uuid,integer)'::regprocedure",
      );

      const statement = String(readRow(source.rows[0]).prosrc)
        .replaceAll(/\bp_tenant\b/g, "$1::uuid")
        .replaceAll(/\bp_before\b/g, "$2::timestamptz")
        .replaceAll(/\bp_id\b/g, "$3::uuid")
        .replaceAll(/\bp_limit\b/g, "$4::integer");

      await db.query(
        "select pg_catalog.set_config('app.current_tenant_id',$1,true)",
        [A.tenant],
      );

      const explained = await db.query<{ "QUERY PLAN": { Plan: Plan }[] }>(
        `explain (analyze,format json) ${statement}`,
        [A.tenant, null, null, 1],
      );

      type Plan = {
        "Node Type": string;
        "Subplan Name"?: string;
        "Index Name"?: string;
        "Actual Rows": number;
        Plans?: Plan[];
      };

      const nodes = (plan: Plan): Plan[] => [
        plan,
        ...(plan.Plans ?? []).flatMap(nodes),
      ];

      const tree = nodes(must(must(explained.rows[0])["QUERY PLAN"][0]).Plan);

      const candidates = tree.find(
        (node) => node["Subplan Name"] === "CTE candidates",
      );

      expect(candidates).toMatchObject({
        "Node Type": "Limit",
        "Actual Rows": 2,
      });
      assert.isDefined(candidates);
      const candidateNodes = nodes(candidates);
      expect(candidateNodes.map((node) => node["Index Name"])).toEqual(
        expect.arrayContaining([
          "parked_provider_operation_page",
          "parked_provider_case_page",
          "parked_provider_event_page",
        ]),
      );
      expect(
        candidateNodes.some(
          (node) =>
            node["Node Type"].includes("Join") ||
            node["Node Type"] === "Nested Loop",
        ),
      ).toBe(false);
      expect(
        tree.find((node) => node["Subplan Name"] === "CTE page"),
      ).toMatchObject({ "Node Type": "Limit", "Actual Rows": 1 });
    }));

  it("raises the allowance on each new dead letter, never resets attempts, and refuses a partly fitting lease", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const f = await staff(db, A, "admin");
      const op = await operation(A);

      expect((await resolve(db, f, op.id, "retry")).rows[0]?.r).toMatchObject({
        outcome: "retried",
      });
      expect((await resolve(db, f, op.id, "retry")).rows[0]?.r).toMatchObject({
        outcome: "retried",
      });
      const before = await rowOf(db, op.id);
      expect(before.attempt_count).toBe(1);
      expect(before.max_attempts).toBe(2);
      await makeDue(db, op.id);
      const next = await claim(db, op.id, 900);
      expect(
        (
          await report(db, op.id, Number(next.attempt), {
            result: "not_performed",
            retry_delay_seconds: 30,
          })
        ).outcome,
      ).toBe("dead_letter");
      await windowEndsIn(db, op.id, 899);
      expect(
        (await resolve(db, f, op.id, "retry", { generation: 2 })).code,
      ).toBe("55000");
      await windowEndsIn(db, op.id, 1800);
      expect((await resolve(db, f, op.id, "retry", { generation: 2 })).ok).toBe(
        true,
      );
      const after = await rowOf(db, op.id);
      expect(after.attempt_count).toBe(2);
      expect(after.max_attempts).toBe(3);
    }));

  it("adopts the signed success once through payment apply and rejects a different tenant's proof", () =>
    inTx(db, async () => {
      const { A, B } = await seedTwoTenants(db);
      const f = await staff(db, A, "admin");
      const op = await operation(A, true);
      const pi = paymentIntent();

      expect(
        (
          await resolve(db, f, op.id, "adopt", {
            proof: (await evidence(B, op.id)).id,
          })
        ).ok,
      ).toBe(false);
      const paid = await evidence(A, op.id, pi);
      const paidClaim = await claimEvent(db, paid.id);
      expect(
        (await apply(db, paid.id, Number(paidClaim.attempt))).outcome,
      ).toBe("case_evidence");
      const result = await resolve(db, f, op.id, "adopt", { proof: paid.id });
      expect(result.ok, result.message).toBe(true);
      expect(readCommand(result.rows[0]).outcome).toBe("adopted");
      expect(
        (await resolve(db, f, op.id, "adopt", { proof: paid.id })).ok,
      ).toBe(true);
      await expect(giftOf(db, op.gift.donationId)).resolves.toBeDefined();
      expect(
        readInteger(
          readRow(
            (
              await db.query(
                "select count(*)::int n from public.payment_observations where event_id=$1",
                [paid.id],
              )
            ).rows[0],
          ).n,
        ),
      ).toBe(1);
    }));

  it("requires proof to abandon, closes the unpaid intake, and holds repeated later successes on one open contradiction", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const f = await staff(db, A, "admin");
      const op = await operation(A, true);
      const pi = paymentIntent();

      expect((await resolve(db, f, op.id, "abandon")).code).toBe("55000");
      const proof = await evidence(A, op.id, pi, "payment_intent.canceled");
      expect(
        (await resolve(db, f, op.id, "abandon", { proof: proof.id })).ok,
      ).toBe(true);
      expect(
        (
          await db.query(
            "select status,abandoned_by from public.donations where id=$1",
            [op.gift.donationId],
          )
        ).rows[0],
      ).toEqual({ status: "abandoned", abandoned_by: "staff" });

      for (let i = 0; i < 2; i++) {
        const e = await evidence(A, op.id, pi);
        const c = await claimEvent(db, e.id);

        await apply(db, e.id, Number(c.attempt));
        expect(
          readRow(
            (
              await db.query(
                "select processing_status from public.stripe_connect_events where id=$1",
                [e.id],
              )
            ).rows[0],
          ).processing_status,
        ).toBe("dead_letter");
      }

      expect(
        readInteger(
          readRow(
            (
              await db.query(
                "select count(*)::int n from public.payment_event_cases where tenant_id=$1 and donation_id=$2 and kind='operation_contradiction' and resolved_at is null",
                [A.tenant, op.gift.donationId],
              )
            ).rows[0],
          ).n,
        ),
      ).toBe(1);
      await expect(giftOf(db, op.gift.donationId)).resolves.toBeUndefined();
    }));

  it("holds an actual partial capture against the original signed evidence and the staff allocation, without a fee or posting", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const f = await staff(db, A, "admin");
      const op = await operation(A, true);

      const paid = await evidence(
        A,
        op.id,
        paymentIntent(),
        "payment_intent.succeeded",
        10_300,
        9000,
      );

      const lease = await claimEvent(db, paid.id);

      expect((await apply(db, paid.id, Number(lease.attempt))).outcome).toBe(
        "contradiction",
      );
      expect(
        (
          await resolve(db, f, op.id, "adopt", {
            proof: paid.id,
            lines: [{ fund_id: A.fund, amount: 9001 }],
          })
        ).code,
      ).toBe("22023");

      const ans = await resolve(db, f, op.id, "adopt", {
        proof: paid.id,
        lines: [{ fund_id: A.fund, amount: 9000 }],
      });

      expect(ans.ok, ans.message).toBe(true);

      const held = await db.query(
        "select s.amount::int cents,s.status,s.allocation_status,a.amount::int allocated,a.is_fee_cover from public.staged_gifts s join public.staged_gift_allocations a on a.staged_gift_id=s.id and a.tenant_id=s.tenant_id where s.tenant_id=$1 and s.donation_id=$2",
        [A.tenant, readText(readCommand(ans.rows[0]).donationId)],
      );

      expect(held.rows).toEqual([
        {
          cents: 9000,
          status: "needs_review",
          allocation_status: "needs_review",
          allocated: 9000,
          is_fee_cover: false,
        },
      ]);
      expect(
        readInteger(
          readRow(
            (
              await db.query(
                "select count(*)::int n from public.posted_gifts where tenant_id=$1",
                [A.tenant],
              )
            ).rows[0],
          ).n,
        ),
      ).toBe(0);
    }));

  it("shows the proved collection separately from the request and closes its linked case", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const f = await staff(db, A, "admin");
      const op = await operation(A, true);

      const pi = paymentIntent();

      const e = await evidence(
        A,
        op.id,
        pi,
        "payment_intent.succeeded",
        10_300,
        8200,
      );

      await enterAs(db, "tenant_guard", A.tenant);
      await db.query(
        "insert into public.payment_event_cases(tenant_id,kind,event_id,payment_object_id,donation_id,legal_entity_id) values($1,'paid_while_parked',$2,$3,$4,$5)",
        [A.tenant, e.id, pi, op.gift.donationId, A.entity],
      );
      await role(db, null);

      const item = parkedItems((await read(db, f)).rows[0]).find(
        (row) => row.id === op.id,
      );

      expect(item).toMatchObject({
        amount: 10_300,
        collectedAmount: 8200,
        collectedCurrency: "usd",
        requiresLines: true,
        evidenceEventId: e.id,
      });

      const resolution = await resolve(db, f, op.id, "adopt", {
        proof: e.id,
        lines: [{ fund_id: A.fund, amount: 8200 }],
      });

      expect(resolution.ok, resolution.message).toBe(true);
      expect(readCommand((await read(db, f)).rows[0]).items).toEqual([]);
    }));

  it("names the donor's own checkout line when staff adopt a late payment and keep the donor's split", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const admin = await staff(db, A, "admin");
      const op = await operation(A, true);
      await replica(
        db,
        "update public.donations set status='abandoned',abandoned_by='sweep' where id=$1",
        [op.gift.donationId],
      );
      const paid = await evidence(A, op.id);

      const saved = await resolve(db, admin, op.id, "adopt", {
        proof: paid.id,
        lines: [{ fund_id: A.fund, amount: 10_300 }],
      });

      expect(saved.ok, saved.message).toBe(true);

      const target = readText(readCommand(saved.rows[0]).donationId);
      expect(target).not.toBe(op.gift.donationId);

      const stage = readStagedGift(await giftOf(db, target)).id;
      const posted = await (await readyToPost(A, admin, stage))();
      expect(posted.ok, posted.message).toBe(true);
      await expect(
        postedPurposes(readText(readCommand(posted.rows[0]).posted_gift_id)),
      ).resolves.toMatchObject([
        {
          identity: { fund_id: A.fund },
          identity_as_of: "giving",
          allocation: { state: "as_intake" },
          donor_terms: {
            evidence: {
              reference: { donation_id: op.gift.donationId, line_number: 1 },
            },
          },
        },
      ]);
    }));

  it("adopts an unmatched signed collection into staff review on the original binding", () =>
    inTx(db, async () => {
      const { A, B } = await seedTwoTenants(db);
      const f = await staff(db, A, "admin");
      const pi = paymentIntent();

      const e = await storeEvent(db, A, {
        pi,
        amount: 4300,
        received: 4300,
        metadata: {},
      });

      await enterAs(db, "tenant_guard", A.tenant);

      const row = await db.query(
        "insert into public.payment_event_cases(tenant_id,kind,event_id,payment_object_id) values($1,'unmatched_payment',$2,$3) returning id",
        [A.tenant, e.id, pi],
      );

      await role(db, null);
      const id = readRowId(row.rows[0]);
      expect(
        (
          await resolve(db, f, id, "adopt", {
            kind: "event_case",
            generation: 0,
            lines: [{ fund_id: B.fund, amount: 4300 }],
          })
        ).ok,
      ).toBe(false);
      expect(
        readRow(
          (
            await db.query(
              "select has_column_privilege('tenant_guard','public.donations','status','INSERT') as can_insert_status",
            )
          ).rows[0],
        ).can_insert_status,
      ).toBe(false);

      const saved = await resolve(db, f, id, "adopt", {
        kind: "event_case",
        generation: 0,
        lines: [{ fund_id: A.fund, amount: 4300 }],
      });

      expect(saved.ok, saved.message).toBe(true);

      const facts = await db.query(
        "select s.amount::int cents,s.status,a.is_fee_cover,h.reason from public.staged_gifts s join public.staged_gift_allocations a on a.staged_gift_id=s.id join public.staged_gift_holds h on h.staged_gift_id=s.id where s.tenant_id=$1 and s.donation_id=$2",
        [A.tenant, readText(readCommand(saved.rows[0]).donationId)],
      );

      expect(facts.rows).toEqual([
        {
          cents: 4300,
          status: "needs_review",
          is_fee_cover: false,
          reason: "provider_adoption_review",
        },
      ]);
      expect(readCommand((await read(db, f)).rows[0]).items).toEqual([]);

      const target = readText(readCommand(saved.rows[0]).donationId);
      const stage = readStagedGift(await giftOf(db, target)).id;
      const posted = await (await readyToPost(A, f, stage))();
      expect(posted.ok, posted.message).toBe(true);

      const [purpose, ...rest] = await postedPurposes(
        readText(readCommand(posted.rows[0]).posted_gift_id),
      );

      expect(rest).toEqual([]);
      expect(purpose).toMatchObject({
        identity: { fund_id: A.fund },
        identity_as_of: "posting",
        coverage: { amount: 4300, currency: "usd" },
        donor_terms: {
          state: "not_captured",
          evidence: { reference: { donation_id: target, line_number: null } },
        },
      });
      expect(readRow(purpose).allocation).toEqual({ state: "chosen_by_staff" });
    }));

  it("requeues a dead-lettered inbound payment by generation without resetting attempts", () =>
    inTx(db, async () => {
      const { A, B } = await seedTwoTenants(db);
      const f = await staff(db, A, "admin");
      const foreign = await staff(db, B, "admin");

      const e = await storeEvent(db, A, { type: "payment_intent.processing" });

      const park = async (generation: number) => {
        expect(
          (
            await db.query(
              "update public.stripe_connect_events set processing_status='dead_letter',dead_letter_at=now(),lease_expires_at=null,process_attempts=$2,max_attempts=$2 where id=$1",
              [e.id, generation],
            )
          ).rowCount,
        ).toBe(1);
      };

      for (const generation of [2, 3]) {
        await park(generation);
        expect(readCommand((await read(db, f)).rows[0]).items).toContainEqual(
          expect.objectContaining({ id: e.id, kind: "event", generation }),
        );

        const retry = (who: Staff) =>
          resolve(db, who, e.id, "retry", { kind: "event", generation });

        expect((await retry(foreign)).code).toBe("P0002");
        expect((await retry(f)).rows[0]?.r).toMatchObject({
          outcome: "retried",
          replayed: false,
        });
        expect((await retry(f)).rows[0]?.r).toMatchObject({
          outcome: "retried",
          replayed: true,
        });
        expect(
          (
            await db.query(
              "select processing_status,process_attempts,max_attempts,dead_letter_at from public.stripe_connect_events where id=$1",
              [e.id],
            )
          ).rows[0],
        ).toEqual({
          processing_status: "failed",
          process_attempts: generation,
          max_attempts: generation + 1,
          dead_letter_at: null,
        });
        expect(
          (
            await db.query(
              "select id from public.money_due_work(null) where id=$1",
              [e.id],
            )
          ).rowCount,
        ).toBe(1);
      }
    }));

  it("keeps duplicate late evidence linked to the contradiction staff already adopted", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const f = await staff(db, A, "admin");
      const op = await operation(A);
      const pi = paymentIntent();

      expect((await resolve(db, f, op.id, "abandon")).ok).toBe(true);

      const deliver = async () => {
        const e = await evidence(A, op.id, pi);
        const lease = await claimEvent(db, e.id);

        return await apply(db, e.id, Number(lease.attempt));
      };

      const original = await deliver();

      const result = await resolve(db, f, String(original.case_id), "adopt", {
        kind: "event_case",
        generation: 0,
        lines: [{ fund_id: A.fund, amount: 10_300 }],
      });

      expect(result.ok, result.message).toBe(true);
      expect((await deliver()).case_id).toBe(original.case_id);
      expect(readCommand((await read(db, f)).rows[0]).items).toEqual([]);
    }));

  it("keeps a different recorded payment object in contradiction instead of adopting it through the amount exception", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const f = await staff(db, A, "admin");
      const op = await operation(A, true);

      const recorded = paymentIntent();
      const observed = paymentIntent();

      await recordReference(db, op.gift.donationId, recorded);

      const e = await evidence(A, op.id, observed);
      const lease = await claimEvent(db, e.id);

      await expect(
        apply(db, e.id, Number(lease.attempt)),
      ).resolves.toMatchObject({
        outcome: "contradiction",
        reason: "intake_names_another_object",
      });
      expect(
        (
          await resolve(db, f, op.id, "adopt", {
            proof: e.id,
            lines: [{ fund_id: A.fund, amount: 10_300 }],
          })
        ).code,
      ).toBe("55000");
      await expect(giftOf(db, op.gift.donationId)).resolves.toBeUndefined();
      expect(
        readInteger(
          readRow(
            (
              await db.query(
                "select count(*)::int n from public.parked_provider_resolutions where tenant_id=$1",
                [A.tenant],
              )
            ).rows[0],
          ).n,
        ),
      ).toBe(0);
    }));

  it("adopts an existing amount contradiction without replacing the original PaymentIntent or checkout lines", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const f = await staff(db, A, "admin");
      const op = await operation(A, true);
      const pi = paymentIntent();

      await recordReference(db, op.gift.donationId, pi);

      const paid = await evidence(
        A,
        op.id,
        pi,
        "payment_intent.succeeded",
        7800,
        7800,
      );

      const lease = await claimEvent(db, paid.id);
      await expect(
        apply(db, paid.id, Number(lease.attempt)),
      ).resolves.toMatchObject({
        outcome: "contradiction",
        reason: "amount_mismatch",
      });

      const saved = await resolve(db, f, op.id, "adopt", {
        proof: paid.id,
        lines: [{ fund_id: A.fund, amount: 7800 }],
      });

      expect(saved.ok, saved.message).toBe(true);

      const facts = await db.query(
        `select source.amount::int requested,source.stripe_payment_intent_id active_source,
        r.evidence_event_id evidence,r.payment_object_id collected,s.amount::int actual,s.status,
        a.amount::int allocated,a.is_fee_cover,h.reason
        from public.parked_provider_resolutions r join public.donations source on source.tenant_id=r.tenant_id and source.id=r.source_donation_id
        join public.staged_gifts s on s.tenant_id=r.tenant_id and s.donation_id=r.donation_id
        join public.staged_gift_allocations a on a.staged_gift_id=s.id join public.staged_gift_holds h on h.staged_gift_id=s.id
        where r.tenant_id=$1 and r.item_id=$2`,
        [A.tenant, op.id],
      );

      expect(facts.rows).toEqual([
        {
          requested: 10_300,
          active_source: null,
          evidence: paid.id,
          collected: pi,
          actual: 7800,
          status: "needs_review",
          allocated: 7800,
          is_fee_cover: false,
          reason: "provider_adoption_review",
        },
      ]);
    }));

  it.each(["hidden", "closed"])(
    "refuses a %s fund for a held collection without resolving the operation",
    (state) =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const f = await staff(db, A, "admin");
        const op = await operation(A, true);

        const paid = await evidence(
          A,
          op.id,
          paymentIntent(),
          "payment_intent.succeeded",
          10_300,
          7800,
        );

        expect(
          (
            await db.query(
              state === "hidden"
                ? "update public.funds set public_visibility='hidden' where id=$1"
                : "update public.funds set is_active=false where id=$1",
              [A.fund],
            )
          ).rowCount,
        ).toBe(1);
        expect(
          (
            await resolve(db, f, op.id, "adopt", {
              proof: paid.id,
              lines: [{ fund_id: A.fund, amount: 7800 }],
            })
          ).code,
        ).toBe("22023");
        expect((await rowOf(db, op.id)).status).toBe("parked");
        expect(
          (
            await db.query(
              "select id from public.staged_gifts where tenant_id=$1",
              [A.tenant],
            )
          ).rowCount,
        ).toBe(0);
      }),
  );

  it("serializes opposite resolutions on a real row lock", async () => {
    await db.query("begin");
    let f: Staff;
    let competingStaff: Staff;
    let id: string;

    try {
      const { A } = await seedTwoTenants(db);
      f = await staff(db, A, "admin");
      competingStaff = await staff(db, A, "admin");
      id = (await operation(A)).id;
      await db.query("commit");
    } catch (error) {
      await db.query("rollback");
      throw error;
    }

    const other = new Client({ connectionString: ADMIN_URL });
    await other.connect();

    try {
      await db.query("begin");
      await other.query("begin");
      const right = await pidOf(other);
      expect((await resolve(db, f, id, "retry")).ok).toBe(true);
      const loser = resolve(other, competingStaff, id, "abandon");

      try {
        await expect(blockedBy(db, right)).resolves.toBe(true);
      } finally {
        await db.query("commit");
      }

      await expect(loser).resolves.toMatchObject({
        ok: false,
        code: "55000",
        message: "Item already decided",
        hint: "PARKED_GENERATION_CHANGED",
      });
      await other.query("commit");
      expect((await rowOf(db, id)).status).toBe("retry_wait");
    } finally {
      await db.query("rollback");
      await other.query("rollback");
      await other.end();
    }
  });
});
