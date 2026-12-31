import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import {
  describe,
  it,
  test,
  beforeAll,
  afterAll,
  afterEach,
  expect,
} from "vitest";
import {
  ADMIN_URL,
  blockedBy,
  endClean,
  pidOf,
  IN_MIGRATE_JOB,
  inTx,
  attempt,
  asCaller,
  role,
  staff,
  giftIntake,
  giftOf,
  existingDonor,
  feeFund,
  worker,
  seedTwoTenants,
  pay,
  storeEvent,
  claimEvent,
  outcomeOf,
} from "./wp8a-rest2a-harness";
import type { Side } from "./wp8a-rest2a-harness";

import {
  accepted,
  noAnswer,
  provider,
  recordsOf,
  serviceClient,
  mailDeps,
} from "./wp8b-3-p3-harness";
import { receiptFiles, receiptTransport } from "./wp8b-3-mail-file-fixture";
import { sendStagedGiftReceipt } from "../../../../packages/api/src/giving/receipts";
import {
  readBlockingPids,
  readCommand,
  readInteger,
  readRow,
  readRowId,
  readRows,
  readStagedGift,
  readText,
} from "./postgres-result";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires a migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("connected dispute accounting", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  const files = receiptFiles(db);
  const { receiptClient, verifyTransport } = receiptTransport();

  const mailClient = () => ({
    ...serviceClient(ADMIN_URL),
    storage: files.storage,
  });

  beforeAll(() => db.connect());

  afterEach(verifyTransport);

  afterAll(() => endClean(db));

  async function command(c: Client, sql: string, args: unknown[]) {
    await role(c, null);
    await c.query("select set_config('app.current_tenant_id','',true)");
    await role(c, "service_role");
    const r = await attempt(c, sql, args);
    await role(c, null);

    if (!r.ok) {
      throw new Error(`${r.code} ${r.message}`);
    }

    return readCommand(r.rows[0]);
  }

  async function gift(post = true, enabled = true, anonymousWorker = false) {
    const { A, B } = await seedTwoTenants(db);

    const admin = await staff(db, A, "admin");
    const finance = await staff(db, A, "finance");

    const foreign = await staff(db, B, "finance");
    await db.query(
      "update public.legal_entities set tax_id='99-0011223' where id=$1",
      [A.entity],
    );

    if (enabled) {
      outcomeOf(
        await asCaller(
          db,
          admin,
          "select public.set_auto_posting_enabled($1,true,$2) r",
          [A.tenant, "Post clean gifts"],
        ),
      );
    }

    const email = `${randomUUID()}@example.test`;
    const donor = await existingDonor(db, A, { name: "Dispute Donor", email });
    const fee = await feeFund(db, A);
    const missionary = anonymousWorker ? await worker(db, A, "standard") : null;

    const intake = await giftIntake(db, A, {
      anonymous: anonymousWorker,
      lines: [
        { amount: 6000 },
        missionary ? { amount: 3900, missionary } : { amount: 3900 },
        { amount: 100, fund: fee, fee: true },
      ],
      contact: { email, first: "Dispute", last: "Donor" },
    });

    const { pi } = await pay(db, intake);
    const stage = readStagedGift(await giftOf(db, intake.donationId)).id;

    async function postStage() {
      await expect(
        command(db, "select public.auto_post_staged_gift($1) r", [stage]),
      ).resolves.toMatchObject({ outcome: "posted" });

      const held = await db.query(
        "update private.receipt_reissues set mail_disposition='held' where tenant_id=$1 and previous_facts_id is null and mail_disposition is null",
        [A.tenant],
      );

      expect(
        held.rowCount,
        "D-18, AL-2681 RC1-9: the posted gift's first target is held as one posted before the hold lifted, so a staff send still owns it",
      ).toBe(1);
    }

    if (post) {
      await postStage();
    }

    return {
      A,
      B,
      admin,
      finance,
      foreign,
      donor,
      stage,
      pi,
      missionary,
      donation: intake.donationId,
    };
  }

  const disputeId = () => `dp_${randomUUID().replaceAll("-", "")}`;

  async function defer(
    side: Side,
    pi: string,
    id: string,
    status: string,
    amount: number,
    type = "charge.dispute.updated",
    created?: number,
  ) {
    const e = await storeEvent(db, side, {
      type,
      created,
      payload: (base) => ({
        ...base,
        data: {
          object: {
            id,
            object: type.startsWith("refund.") ? "refund" : "dispute",
            status,
            amount,
            currency: "usd",
            payment_intent: pi,
            livemode: false,
          },
        },
      }),
    });

    const claim = await claimEvent(db, e.id);

    const result = await command(
      db,
      "select public.defer_payment_event($1,$2) r",
      [e.id, claim.attempt],
    );

    expect(result.outcome).toBe("deferred");

    return { id: e.id, task: result.task_id };
  }

  async function drain(
    c: Client,
    id: string,
    kind: "refund" | "dispute" = "dispute",
  ) {
    const claim = await command(
      c,
      `select public.claim_deferred_${kind}($1) r`,
      [id],
    );

    expect(claim.claimed).toBe(true);

    return await command(c, `select public.reduce_deferred_${kind}($1,$2) r`, [
      id,
      claim.attempt,
    ]);
  }

  async function expectDisputeLines(
    tenant: string,
    donation: string,
    amounts: number[],
  ) {
    const { rows } = await db.query(
      `SELECT l.line_number,
              e.entry_kind, e.amount_delta_cents::int AS cents
         FROM public.posted_gift_entries e
         JOIN public.posted_gift_lines l ON l.tenant_id = e.tenant_id AND l.id = e.posted_gift_line_id
         JOIN public.posted_gifts g ON g.tenant_id = l.tenant_id AND g.id = l.posted_gift_id
        WHERE e.tenant_id = $1 AND g.donation_id = $2
          AND e.entry_kind IN ('dispute_reversal', 'dispute_reinstatement')
        ORDER BY line_number, e.entry_kind`,
      [tenant, donation],
    );

    expect(rows).toEqual(
      amounts.flatMap((cents, i) => [
        { line_number: i + 1, entry_kind: "dispute_reinstatement", cents },
        { line_number: i + 1, entry_kind: "dispute_reversal", cents: -cents },
      ]),
    );
  }

  const read =
    "select status,amount_cents::int, reserved_cents::int from public.gift_disputes where donation_id=$1";

  it("settles signed refunds and disputes after an ended account's comparison expires and refuses a new refund", () =>
    inTx(db, async () => {
      const f = await gift();
      await db.query(
        "insert into private.staff_refund_activation(tenant_id) values($1)",
        [f.A.tenant],
      );

      const id = readRowId(
        (
          await db.query(
            "select id from public.posted_gifts where donation_id=$1",
            [f.donation],
          )
        ).rows[0],
      );

      expect(
        (
          await asCaller(
            db,
            f.admin,
            "select public.set_contribution_approval_policy($1,'{}','{}',$2,true)",
            ["one_approver", "Finance policy"],
          )
        ).ok,
      ).toBe(true);

      const requestRefund = () =>
        asCaller(
          db,
          f.admin,
          "select public.request_gift_refund($1,1,null,$2,'Finance review',true) r",
          [id, randomUUID()],
        );

      await db.query("SAVEPOINT readable_account");
      expect((await requestRefund()).rows[0]?.r).toMatchObject({
        status: "queued",
      });
      await db.query("ROLLBACK TO SAVEPOINT readable_account");
      expect(
        (
          await db.query(
            "update public.payment_account_bindings set status='disconnected',disconnected_at=clock_timestamp()-interval '31 days' where id=$1",
            [f.A.binding],
          )
        ).rowCount,
      ).toBe(1);
      await expect(
        command(db, "select public.ended_payment_comparison($1,null) r", [
          f.A.binding,
        ]),
      ).resolves.toMatchObject({ outcome: "expired" });
      const refund = `re_${randomUUID().replaceAll("-", "")}`;

      const r = await defer(
        f.A,
        f.pi,
        refund,
        "succeeded",
        1200,
        "refund.updated",
      );

      await drain(db, r.id, "refund");
      const dispute = await defer(f.A, f.pi, disputeId(), "lost", 1000);
      await drain(db, dispute.id);
      expect(
        (
          await db.query(
            "select state,amount::int from private.gift_refunds where donation_id=$1 and refund_id=$2",
            [f.donation, refund],
          )
        ).rows,
      ).toEqual([{ state: "confirmed", amount: 1200 }]);
      expect(
        (
          await db.query(
            "select status,loss_posted from public.gift_disputes where donation_id=$1",
            [f.donation],
          )
        ).rows,
      ).toEqual([{ status: "lost", loss_posted: true }]);
      await expect(requestRefund()).resolves.toMatchObject({
        ok: false,
        code: "55000",
        message: "Refund unavailable",
      });
      expect(
        (
          await db.query(
            "select id from public.donation_saga_outbox where donation_id=$1 and request_kind='refund'",
            [f.donation],
          )
        ).rowCount,
      ).toBe(0);
    }));

  it("keeps inquiry evidence finance-only, reserves on upgrade, and reuses only active tasks", () =>
    inTx(db, async () => {
      const f = await gift();
      const id = disputeId();
      const e = await defer(f.A, f.pi, id, "warning_under_review", 6500);
      expect(
        (
          await db.query(
            "select id from public.money_due_work(null) where kind='dispute_event' and id=$1",
            [e.id],
          )
        ).rowCount,
      ).toBe(1);
      await expect(drain(db, e.id)).resolves.toMatchObject({
        outcome: "applied",
      });
      expect((await asCaller(db, f.finance, read, [f.donation])).rows).toEqual([
        { status: "warning", amount_cents: 6500, reserved_cents: 0 },
      ]);
      expect((await asCaller(db, f.foreign, read, [f.donation])).rows).toEqual(
        [],
      );
      await db.query(
        "update public.mission_control_tasks set status='in_progress' where id=$1",
        [e.task],
      );
      const next = await defer(f.A, f.pi, id, "needs_response", 6500);
      expect(next.task).toBe(e.task);
      await expect(
        command(db, "select tenant_guard.claim_deferred_dispute($1,$2) r", [
          f.B.tenant,
          next.id,
        ]),
      ).rejects.toThrow("42501");
      await db.query(
        "update public.tenants set status='suspended' where id=$1",
        [f.A.tenant],
      );
      await db.query(
        "update public.payment_account_bindings set status='restricted' where id=$1",
        [f.A.binding],
      );
      await drain(db, next.id);
      expect((await db.query(read, [f.donation])).rows).toEqual([
        { status: "open", amount_cents: 6500, reserved_cents: 6500 },
      ]);
      await db.query(
        "update public.mission_control_tasks set status='completed',completed_at=now() where id=$1",
        [e.task],
      );
      const updated = await defer(f.A, f.pi, id, "under_review", 6500);
      expect(updated.task).not.toBe(e.task);
      await drain(db, updated.id);
      expect(
        readInteger(
          readRow(
            (
              await db.query(
                "select count(*)::int n from public.posted_gift_entries where tenant_id=any($1::uuid[])",
                [[f.A.tenant, f.B.tenant]],
              )
            ).rows[0],
          ).n,
        ),
      ).toBe(0);
    }));

  it("reverses lost lines including the fee, reinstates once, and ignores later open or lost replays", () =>
    inTx(db, async () => {
      const f = await gift();
      const id = disputeId();

      const change = async (status: string) =>
        await drain(db, (await defer(f.A, f.pi, id, status, 10_000)).id);

      await change("lost");
      await change("lost");

      const ledger = async () =>
        readRows(
          (
            await db.query(
              "select entry_kind,sum(amount_delta_cents)::int cents,count(*)::int n from public.posted_gift_entries where tenant_id=$1 group by entry_kind order by entry_kind",
              [f.A.tenant],
            )
          ).rows,
        );

      await expect(ledger()).resolves.toEqual([
        { entry_kind: "dispute_reversal", cents: -10_000, n: 3 },
      ]);
      await change("won");
      await change("needs_response");
      await change("lost");
      await change("won");
      await expect(ledger()).resolves.toEqual([
        { entry_kind: "dispute_reinstatement", cents: 10_000, n: 3 },
        { entry_kind: "dispute_reversal", cents: -10_000, n: 3 },
      ]);
      await expectDisputeLines(f.A.tenant, f.donation, [6000, 3900, 100]);
      expect(
        (
          await db.query(
            "select fact_reason,total_amount_cents::int cents from public.gift_receipt_facts where tenant_id=$1 order by facts_version",
            [f.A.tenant],
          )
        ).rows,
      ).toEqual([
        { fact_reason: "initial", cents: 10_000 },
        { fact_reason: "void", cents: 0 },
        { fact_reason: "dispute", cents: 10_000 },
      ]);
      expect((await db.query(read, [f.donation])).rows[0]).toMatchObject({
        status: "won",
        reserved_cents: 0,
      });
    }));

  async function committed<T>(fn: () => Promise<T>) {
    await db.query("begin");

    try {
      const r = await fn();
      await db.query("commit");

      return r;
    } catch (error) {
      await db.query("rollback");
      throw error;
    }
  }

  it.each(["dispute", "refund"] as const)(
    "serializes a competing refund and dispute when the %s commits first",
    async (first) => {
      const f = await committed(() => gift());

      const events = await committed(async () => ({
        dispute: (await defer(f.A, f.pi, disputeId(), "needs_response", 6500))
          .id,
        refund: (
          await defer(
            f.A,
            f.pi,
            `re_${randomUUID().replaceAll("-", "")}`,
            "succeeded",
            4000,
            "refund.updated",
          )
        ).id,
      }));

      const second = first === "refund" ? "dispute" : "refund";
      const right = new Client({ connectionString: ADMIN_URL });
      await right.connect();
      let other: ReturnType<typeof drain> | undefined;

      try {
        await db.query("begin");
        await right.query("begin");

        const leftPid = await pidOf(db);
        const rightPid = await pidOf(right);

        await expect(drain(db, events[first], first)).resolves.toMatchObject({
          outcome: "applied",
        });
        other = drain(right, events[second], second);
        await expect(blockedBy(db, rightPid)).resolves.toBe(true);
        expect(
          readBlockingPids(
            readRow(
              (
                await db.query("select pg_blocking_pids($1) blockers", [
                  rightPid,
                ])
              ).rows[0],
            ).blockers,
          ),
        ).toContain(leftPid);
        await db.query("commit");
        await expect(other).resolves.toMatchObject({
          outcome: second === "dispute" ? "applied" : "needs_review",
        });
        await right.query("commit");

        const balance = await db.query(
          "select coalesce(refund_amount,0)::int refunded,(select coalesce(sum(reserved_cents),0)::int from public.gift_disputes where donation_id=$1) reserved from public.donations where id=$1",
          [f.donation],
        );

        expect(balance.rows[0]).toEqual(
          first === "refund"
            ? { refunded: 4000, reserved: 6000 }
            : { refunded: 0, reserved: 6500 },
        );
      } finally {
        await db.query("rollback");
        await other?.catch(() => undefined);
        await right.query("rollback");
        await right.end();
      }
    },
  );

  it("reserves a du_ dispute, refuses an excess refund, and withholds the receipt after loss (D-18, AL-2681 RC1-9: a later money target is released, and a fresh send of a head whose file is not ready waits)", async () => {
    const f = await committed(() => gift());
    const id = `du_${randomUUID().replaceAll("-", "")}`;
    await committed(async () => {
      const change = async (status: string) =>
        await drain(db, (await defer(f.A, f.pi, id, status, 6500)).id);

      await expect(change("needs_response")).resolves.toMatchObject({
        outcome: "applied",
      });
      expect((await db.query(read, [f.donation])).rows).toMatchObject([
        { status: "open", reserved_cents: 6500 },
      ]);

      const refund = await defer(
        f.A,
        f.pi,
        `re_${randomUUID().replaceAll("-", "")}`,
        "succeeded",
        3501,
        "refund.updated",
      );

      await expect(drain(db, refund.id, "refund")).resolves.toMatchObject({
        outcome: "needs_review",
      });
      await expect(change("lost")).resolves.toMatchObject({
        outcome: "applied",
      });
      await expect(change("lost")).resolves.toMatchObject({
        outcome: "applied",
      });
      expect(
        (
          await db.query(
            "select sum(amount_delta_cents)::int cents from public.posted_gift_entries where tenant_id=$1 and entry_kind='dispute_reversal'",
            [f.A.tenant],
          )
        ).rows,
      ).toEqual([{ cents: -6500 }]);
    });
    const fake = provider([accepted()]);
    await expect(
      sendStagedGiftReceipt({
        supabaseAdmin: receiptClient(mailClient()),
        tenantId: f.A.tenant,
        stagedGiftId: f.stage,
        mail: mailDeps(ADMIN_URL, fake.send),
      }),
    ).rejects.toThrow(/receipt PDF is not ready/i);
    expect(fake.calls).toHaveLength(0);
  });

  it("finalizes a reserved refund while another session holds the intake lock", async () => {
    const f = await committed(() => gift(false, false));
    const key = randomUUID();
    await committed(async () => {
      await drain(
        db,
        (await defer(f.A, f.pi, disputeId(), "under_review", 6500)).id,
      );
      await expect(
        command(
          db,
          "select to_jsonb(a) r from public.claim_contribution_refund_attempt_locked($1,$2,3500,$3) a",
          [f.A.tenant, f.donation, key],
        ),
      ).resolves.toMatchObject({ state: "claimed" });
    });
    const right = new Client({ connectionString: ADMIN_URL });
    await right.connect();

    try {
      await db.query("begin");
      await db.query(
        "select id from public.donations where id=$1 for no key update",
        [f.donation],
      );
      await right.query("BEGIN");
      await right.query("set local lock_timeout='500ms'");

      const finalized = await command(
        right,
        "select to_jsonb(f) r from public.contribution_refund_attempts a cross join lateral public.finalize_contribution_refund_attempt_locked(a.tenant_id,a.idempotency_key,a.updated_at,$2::jsonb,$3) f where a.idempotency_key=$1",
        [key, { status: "pending" }, "re_testfinalize"],
      );

      expect(finalized).toMatchObject({ applied: true, state: "finalized" });
      await right.query("COMMIT");
    } finally {
      await db.query("rollback");
      await right.end();
    }

    await inTx(db, async () => {
      expect(
        (
          await db.query(
            "select state,requested_amount::int cents from public.contribution_refund_attempts where tenant_id=$1 and idempotency_key=$2",
            [f.A.tenant, key],
          )
        ).rows,
      ).toEqual([{ state: "finalized", cents: 3500 }]);

      const increase = await attempt(
        db,
        "update public.contribution_refund_attempts set requested_amount=3501 where tenant_id=$1 and idempotency_key=$2",
        [f.A.tenant, key],
      );

      expect(increase).toMatchObject({ ok: false, code: "23514" });
    });
  });

  it.each(
    [
      "unrecorded",
      "unrelated",
      "donation",
      "signed",
      "pending and recorded",
    ].flatMap((evidence) => [
      { evidence, excess: 0 },
      { evidence, excess: 1 },
    ]),
  )(
    "counts a local_update_failed refund once with $evidence evidence and $excess excess cents",
    ({ evidence, excess }) =>
      inTx(db, async () => {
        const f = await gift(false, false);
        const reference = `re_${randomUUID().replaceAll("-", "")}`;
        const key = randomUUID();
        await command(
          db,
          "select to_jsonb(a) r from public.claim_contribution_refund_attempt_locked($1,$2,3500,$3) a",
          [f.A.tenant, f.donation, key],
        );
        await expect(
          command(
            db,
            "select to_jsonb(f) r from public.contribution_refund_attempts a cross join lateral public.finalize_contribution_refund_attempt_locked(a.tenant_id,a.idempotency_key,a.updated_at,$2::jsonb,$3) f where a.idempotency_key=$1",
            [
              key,
              { status: "local_update_failed", referenceId: reference },
              reference,
            ],
          ),
        ).resolves.toMatchObject({ applied: true });

        async function recordDonationRefund() {
          expect(
            (
              await db.query(
                "update public.donations set refund_amount=3500, stripe_refund_ids=ARRAY[$2::text] where id=$1",
                [f.donation, evidence === "unrelated" ? "re_other" : reference],
              )
            ).rowCount,
          ).toBe(1);
        }

        if (
          evidence === "donation" ||
          evidence === "unrelated" ||
          evidence === "pending and recorded"
        ) {
          await recordDonationRefund();
        }

        async function applySignedEvidence() {
          const signed = await defer(
            f.A,
            f.pi,
            reference,
            evidence === "signed" ? "succeeded" : "pending",
            3500,
            "refund.updated",
          );

          await expect(drain(db, signed.id, "refund")).resolves.toMatchObject({
            outcome:
              evidence === "signed" ? "awaiting_staff_posting" : "applied",
          });
        }

        if (evidence === "signed" || evidence === "pending and recorded") {
          await applySignedEvidence();
        }

        const available = evidence === "unrelated" ? 3000 : 6500;

        const e = await defer(
          f.A,
          f.pi,
          disputeId(),
          "needs_response",
          available + excess,
        );

        await expect(drain(db, e.id)).resolves.toMatchObject({
          outcome: "applied",
        });
        await expect(db.query(read, [f.donation])).resolves.toMatchObject({
          rows: [
            {
              status: "open",
              amount_cents: available + excess,
              reserved_cents: available,
            },
          ],
        });
      }),
  );

  it("releases an unposted winning dispute without adding a loss-review hold", () =>
    inTx(db, async () => {
      const f = await gift(false, false);
      const id = disputeId();

      for (const status of ["needs_response", "won"]) {
        await expect(
          drain(db, (await defer(f.A, f.pi, id, status, 2000)).id),
        ).resolves.toMatchObject({ outcome: "applied" });
      }

      expect(
        (
          await db.query(
            "select reserved_cents::int cents from public.gift_disputes where dispute_id=$1",
            [id],
          )
        ).rows,
      ).toEqual([{ cents: 0 }]);
      expect(
        (
          await db.query(
            "select id from public.staged_gift_holds where staged_gift_id=$1 and reason='dispute_review' and resolved_at is null",
            [f.stage],
          )
        ).rowCount,
      ).toBe(0);
    }));

  it("credits only the already-recorded local refund before settling alongside a dispute", () =>
    inTx(db, async () => {
      const f = await gift(false, false);
      const key = randomUUID();
      const reference = `re_${randomUUID().replaceAll("-", "")}`;

      await command(
        db,
        "select to_jsonb(a) r from public.claim_contribution_refund_attempt_locked($1,$2,4500,$3) a",
        [f.A.tenant, f.donation, key],
      );
      await command(
        db,
        "select to_jsonb(f) r from public.contribution_refund_attempts a cross join lateral public.finalize_contribution_refund_attempt_locked(a.tenant_id,a.idempotency_key,a.updated_at,$2::jsonb,$3) f where a.idempotency_key=$1",
        [
          key,
          { status: "local_update_failed", referenceId: reference },
          reference,
        ],
      );
      expect(
        (
          await db.query(
            "update public.donations set stripe_refund_ids=array[$2::text],refund_amount=4500 where id=$1",
            [f.donation, reference],
          )
        ).rowCount,
      ).toBe(1);
      const id = disputeId();
      await drain(db, (await defer(f.A, f.pi, id, "needs_response", 2000)).id);

      const event = await defer(
        f.A,
        f.pi,
        reference,
        "succeeded",
        4500,
        "refund.updated",
      );

      await expect(drain(db, event.id, "refund")).resolves.toMatchObject({
        outcome: "awaiting_staff_posting",
      });
      await drain(db, (await defer(f.A, f.pi, id, "prevented", 2000)).id);

      const revision = readText(
        readRow(
          (
            await db.query(
              "select updated_at::text rev from public.staged_gifts where id=$1",
              [f.stage],
            )
          ).rows[0],
        ).rev,
      );

      const post = await asCaller(
        db,
        f.finance,
        "select public.approve_and_post_staged_gift($1,$2,$3,$4,$5) r",
        [f.A.tenant, f.stage, revision, randomUUID(), "Reviewed signed refund"],
      );

      expect(post.ok, post.message).toBe(true);
      expect(
        (
          await db.query(
            "select refund_amount::int cents from public.donations where id=$1",
            [f.donation],
          )
        ).rows,
      ).toEqual([{ cents: 4500 }]);
    }));

  it("escalates a closed inquiry when the chargeback has the same provider second", () =>
    inTx(db, async () => {
      const f = await gift();
      const id = disputeId();
      const created = 1_736_000_000;

      const change = async (status: string, time = created) =>
        await drain(
          db,
          (
            await defer(
              f.A,
              f.pi,
              id,
              status,
              2000,
              "charge.dispute.updated",
              time,
            )
          ).id,
        );

      await change("warning_closed");
      await change("needs_response");
      await change("warning_closed");
      expect((await db.query(read, [f.donation])).rows).toMatchObject([
        { status: "open", reserved_cents: 2000 },
      ]);
      await change("lost");
      await change("needs_response", created + 1);
      expect((await db.query(read, [f.donation])).rows).toMatchObject([
        { status: "lost", reserved_cents: 0 },
      ]);
    }));

  it("admits only refund exposure that fits an open dispute, through the normal refund claim", () =>
    inTx(db, async () => {
      const f = await gift(false, false);
      const id = disputeId();

      await drain(db, (await defer(f.A, f.pi, id, "needs_response", 6500)).id);

      const claim = (amount: number) =>
        command(
          db,
          "select to_jsonb(a) r from public.claim_contribution_refund_attempt_locked($1,$2,$3,$4) a",
          [f.A.tenant, f.donation, amount, randomUUID()],
        );

      await expect(claim(3501)).rejects.toThrow("23514");
      await expect(claim(3500)).resolves.toMatchObject({ state: "claimed" });
    }));

  it.each([
    { enabled: true, held: false },
    { enabled: false, held: false },
    { enabled: true, held: true },
  ])(
    "closing a dispute respects auto-post enabled=$enabled and a separate hold=$held",
    ({ enabled, held }) =>
      inTx(db, async () => {
        const f = await gift(false, enabled);
        const one = disputeId();
        const two = disputeId();

        const change = async (id: string, status: string) =>
          await drain(db, (await defer(f.A, f.pi, id, status, 2000)).id);

        async function checkLargeGiftHold() {
          outcomeOf(
            await asCaller(
              db,
              f.admin,
              "select public.set_large_gift_threshold($1,$2,$3) r",
              [f.A.tenant, 5000, "Review large gifts"],
            ),
          );
          await expect(
            command(db, "select public.auto_post_staged_gift($1) r", [f.stage]),
          ).resolves.toMatchObject({ outcome: "held" });

          const holds = await db.query(
            "select reason from public.staged_gift_holds where staged_gift_id=$1 and resolved_at is null",
            [f.stage],
          );

          expect(holds.rows).toContainEqual({ reason: "large_gift" });
        }

        if (held) {
          await checkLargeGiftHold();
        }

        await change(one, "needs_response");
        await change(two, "under_review");
        await expect(
          command(db, "select public.auto_post_staged_gift($1) r", [f.stage]),
        ).resolves.not.toMatchObject({ outcome: "posted" });

        const revision = readText(
          readRow(
            (
              await db.query(
                "select updated_at::text rev from public.staged_gifts where id=$1",
                [f.stage],
              )
            ).rows[0],
          ).rev,
        );

        expect(
          (
            await asCaller(
              db,
              f.finance,
              "select public.approve_and_post_staged_gift($1,$2,$3,$4,$5) r",
              [
                f.A.tenant,
                f.stage,
                revision,
                randomUUID(),
                "Reviewed disputed gift",
              ],
            )
          ).code,
        ).toBe("23514");
        await change(one, "prevented");
        expect(readStagedGift(await giftOf(db, f.donation)).status).not.toBe(
          "posted",
        );
        await change(two, "prevented");
        expect(
          readStagedGift(await giftOf(db, f.donation)).status === "posted",
        ).toBe(enabled && !held);
      }),
  );

  it("keeps a pre-post loss and later win in staff review even when automatic posting is enabled", () =>
    inTx(db, async () => {
      const f = await gift(false);
      const id = disputeId();

      for (const state of ["lost", "won", "lost"]) {
        await drain(db, (await defer(f.A, f.pi, id, state, 5000)).id);
      }

      expect(
        (
          await db.query(
            "select reason from public.staged_gift_holds where tenant_id=$1 and staged_gift_id=$2 and resolved_at is null",
            [f.A.tenant, f.stage],
          )
        ).rows,
      ).toEqual([{ reason: "dispute_review" }]);
      await expect(
        command(db, "select public.auto_post_staged_gift($1) r", [f.stage]),
      ).resolves.not.toMatchObject({ outcome: "posted" });
      expect(
        readInteger(
          readRow(
            (
              await db.query(
                "select count(*)::int n from public.posted_gifts where donation_id=$1",
                [f.donation],
              )
            ).rows[0],
          ).n,
        ),
      ).toBe(0);
    }));

  it.each(["sent", "accepted after loss", "response lost"])(
    "links one successor at dispute loss for a receipt %s (D-18, AL-2681 RC1-9: a later money target is released, and a fresh send of a head whose file is not ready waits)",
    async (answer) => {
      const f = await committed(() => gift());
      const id = disputeId();

      await files.readyFile(f.A.tenant, f.stage);

      const resume = Promise.withResolvers<undefined>();
      const called = Promise.withResolvers<undefined>();

      const fake = provider([
        async () => {
          called.resolve(undefined);
          await resume.promise;

          return answer === "response lost" ? noAnswer() : accepted();
        },
      ]);

      const sending = sendStagedGiftReceipt({
        supabaseAdmin: receiptClient(mailClient()),
        tenantId: f.A.tenant,
        stagedGiftId: f.stage,
        mail: mailDeps(ADMIN_URL, fake.send),
      });

      try {
        await Promise.race([
          called.promise,
          sending.then(() => {
            throw new Error("Receipt never reached the recorder");
          }),
        ]);

        if (answer === "sent") {
          resume.resolve(undefined);
          await sending;
        }

        const before = readRow((await recordsOf(db, f.A.tenant))[0]);
        expect(before.status).toBe(answer === "sent" ? "sent" : "submitting");
        await committed(async () => {
          await drain(db, (await defer(f.A, f.pi, id, "lost", 3000)).id);
        });
        resume.resolve(undefined);
        await sending.catch(() => undefined);
        await committed(async () => {
          await drain(db, (await defer(f.A, f.pi, id, "lost", 3000)).id);
        });
        expect((await recordsOf(db, f.A.tenant))[0]).toMatchObject({
          id: before.id,
          status: answer === "response lost" ? "unknown" : "sent",
          consent: before.consent,
          request_digest: before.request_digest,
        });
        expect(
          readInteger(
            readRow(
              (
                await db.query(
                  "select count(*)::int n from private.refund_receipt_corrections where delivery_id=$1",
                  [before.id],
                )
              ).rows[0],
            ).n,
          ),
        ).toBe(0);
        expect(
          (
            await db.query(
              "select f.fact_reason,f.total_amount_cents::int cents,q.mail_reason,q.mail_disposition from private.receipt_reissues q join public.gift_receipt_facts f on f.id=q.successor_facts_id and f.tenant_id=q.tenant_id where q.tenant_id=$1 and q.previous_facts_id is null and f.fact_reason='dispute'",
              [f.A.tenant],
            )
          ).rows,
        ).toEqual([
          {
            fact_reason: "dispute",
            cents: 7000,
            mail_reason: "money",
            mail_disposition: null,
          },
        ]);
        expect(fake.calls).toHaveLength(1);
      } finally {
        resume.resolve(undefined);
        await sending.catch(() => undefined);
      }
    },
  );

  it("shows only the net effect to the donor and masks the anonymous worker allocation", () =>
    inTx(db, async () => {
      const f = await gift(true, true, true);
      const id = disputeId();

      await drain(db, (await defer(f.A, f.pi, id, "lost", 3000)).id);

      const donor = await db.query(
        "select effective_amount_cents::int cents,reversed_amount_cents::int reversed from public.posted_gift_effective_lines_for_tenant($1,$2,true) order by cents",
        [f.A.tenant, f.donor],
      );

      expect(donor.rows).toEqual([
        { cents: 2730, reversed: 3000 },
        { cents: 4200, reversed: 3000 },
      ]);

      const workerRows = await db.query(
        "select effective_amount_cents::int cents,donor_id from public.posted_gift_effective_lines_for_tenant($1,null,null,$2,null,null)",
        [f.A.tenant, f.missionary],
      );

      expect(workerRows.rows).toEqual([{ cents: 2730, donor_id: null }]);
      expect(
        (
          await db.query(
            "select * from public.posted_gift_effective_lines_for_tenant($1,$2,true)",
            [f.B.tenant, f.donor],
          )
        ).rows,
      ).toEqual([]);

      const full = await db.query(
        "select * from public.posted_gift_effective_lines_for_tenant($1,$2,true)",
        [f.A.tenant, f.donor],
      );

      expect(full.rowCount).toBe(2);
      expect(JSON.stringify(full.rows)).not.toContain(id);

      const donorColumns = [
        "currency",
        "donation_id",
        "donor_id",
        "effective_amount_cents",
        "fee_cover_amount_cents",
        "fund_id",
        "gift_date",
        "is_anonymous",
        "legal_entity_id",
        "missionary_id",
        "posted_at",
        "posted_gift_id",
        "recorded_outside_asym",
        "reversed_amount_cents",
        "tenant_id",
      ];

      for (const row of readRows(full.rows)) {
        expect(Object.keys(row).sort()).toEqual(donorColumns);
      }
    }));

  it("does not post on an inquiry close or release a chargeback on an older closure", () =>
    inTx(db, async () => {
      const f = await gift(false);
      const id = disputeId();

      const change = async (status: string, created: number) =>
        await drain(
          db,
          (
            await defer(
              f.A,
              f.pi,
              id,
              status,
              3500,
              "charge.dispute.updated",
              created,
            )
          ).id,
        );

      await change("warning_needs_response", 100);
      await change("warning_closed", 110);
      expect
        .soft(readStagedGift(await giftOf(db, f.donation)).status)
        .not.toBe("posted");
      await change("needs_response", 120);
      await change("under_review", 160);
      await change("prevented", 140);
      expect((await db.query(read, [f.donation])).rows[0]).toMatchObject({
        status: "open",
        reserved_cents: 3500,
      });
    }));

  it("shows the current outcome on the finance task and keeps case identities out of donor and worker access", () =>
    inTx(db, async () => {
      const f = await gift();
      const id = disputeId();

      const e = await defer(f.A, f.pi, id, "lost", 3500);
      await drain(db, e.id);

      const task = readRow(
        (
          await db.query(
            "select title,description from public.mission_control_tasks where id=$1",
            [e.task],
          )
        ).rows[0],
      );

      expect(task.description).toContain("3,500");
      expect(readText(task.description).toLowerCase()).toContain("lost");
      expect(task.description).not.toContain(id);
      const limited = await staff(db, f.A, "development");
      const hidden = await asCaller(db, limited, read, [f.donation]);
      expect(hidden.ok).toBe(true);
      expect(hidden.rows).toEqual([]);

      for (const mode of ["anon", "authenticated"]) {
        expect(
          readRow(
            (
              await db.query(
                "select has_function_privilege($1,'public.reduce_deferred_dispute(uuid,integer)','execute') allowed",
                [mode],
              )
            ).rows[0],
          ).allowed,
        ).toBe(false);
      }
    }));

  it("a late event cannot spend an expired dispute attempt, including after success", () =>
    inTx(db, async () => {
      const f = await gift();
      const e = await defer(f.A, f.pi, disputeId(), "needs_response", 3500);

      const claim = () =>
        command(db, "select public.claim_deferred_dispute($1) r", [e.id]);

      const reduce = (attemptNumber: unknown) =>
        command(db, "select public.reduce_deferred_dispute($1,$2) r", [
          e.id,
          attemptNumber,
        ]);

      const disputeState = async () =>
        readRows(
          (
            await db.query(
              "select status, reserved_cents::int from public.gift_disputes where tenant_id=$1 and donation_id=$2",
              [f.A.tenant, f.donation],
            )
          ).rows,
        );

      const first = await claim();
      expect(first.claimed).toBe(true);
      await expect(claim()).resolves.toMatchObject({
        claimed: false,
        terminal: false,
      });

      const expired = await db.query(
        `update public.stripe_connect_events set next_attempt_at=now()-interval '1 second'
         where tenant_id=$1 and id=$2 returning process_attempts as attempt, next_attempt_at < clock_timestamp() as expired`,
        [f.A.tenant, e.id],
      );

      expect(expired.rows).toEqual([{ attempt: first.attempt, expired: true }]);
      const before = await disputeState();
      await expect(reduce(first.attempt)).rejects.toThrow(
        "55000 Dispute claim expired",
      );
      await expect(disputeState()).resolves.toEqual(before);
      const second = await claim();
      expect(second).toMatchObject({
        claimed: true,
        attempt: Number(first.attempt) + 1,
      });
      await expect(reduce(first.attempt)).rejects.toThrow(
        "55000 Dispute attempt changed",
      );
      await reduce(second.attempt);
      await expect(reduce(first.attempt)).rejects.toThrow(
        "55000 Dispute attempt changed",
      );
      await expect(reduce(second.attempt)).resolves.toMatchObject({
        outcome: "applied",
      });
    }));

  it("retains an open reservation and signed evidence while Down pauses the drain", () =>
    inTx(db, async () => {
      const f = await gift(false, false);
      const id = disputeId();

      await drain(db, (await defer(f.A, f.pi, id, "needs_response", 8000)).id);
      const next = await defer(f.A, f.pi, id, "won", 8000);

      const rollback = readFileSync(
        "supabase/migrations/rollback_20270102010000_wp8c2_disputes.sql",
        "utf-8",
      );

      await db.query(
        rollback.replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, ""),
      );
      expect(
        (
          await db.query(
            "select id from public.money_due_work(null) where kind='dispute_event' and id=$1",
            [next.id],
          )
        ).rows,
      ).toEqual([]);
      await expect(
        command(db, "select public.claim_deferred_dispute($1) r", [next.id]),
      ).rejects.toThrow("42501");
      expect((await db.query(read, [f.donation])).rows[0]).toMatchObject({
        status: "open",
        reserved_cents: 8000,
      });
      expect(
        readRow(
          (
            await db.query(
              "select processing_status from public.stripe_connect_events where id=$1",
              [next.id],
            )
          ).rows[0],
        ).processing_status,
      ).toBe("deferred");
      await expect(
        command(
          db,
          "select to_jsonb(a) r from public.claim_contribution_refund_attempt_locked($1,$2,2500,$3) a",
          [f.A.tenant, f.donation, randomUUID()],
        ),
      ).rejects.toThrow("23514");
    }));

  it.each(["pending", "fresh"])(
    "withholds a %s initial receipt after a signed partial dispute loss (D-18, AL-2681 RC1-9: a later money target is released, and a fresh send of a head whose file is not ready waits)",
    async (variant) => {
      const f = await committed(() => gift());

      if (variant === "pending") {
        await files.readyFile(f.A.tenant, f.stage);
      }

      const client = mailClient();
      const fake = provider([accepted()]);

      const opened = Promise.withResolvers<undefined>();
      const resume = Promise.withResolvers<undefined>();

      const lose = () =>
        committed(
          async () =>
            await drain(
              db,
              (await defer(f.A, f.pi, disputeId(), "lost", 3500)).id,
            ),
        );

      async function loseBeforeSend() {
        await lose();

        const ready = await db.query(
          "SELECT 1 FROM public.gift_receipt_files WHERE tenant_id=$1 AND status='ready'",
          [f.A.tenant],
        );

        expect(ready.rowCount).toBe(0);
      }

      if (variant === "fresh") {
        await loseBeforeSend();
      }

      const receipt = sendStagedGiftReceipt({
        supabaseAdmin: receiptClient({
          ...client,
          rpc: async (name: string, args: Parameters<typeof client.rpc>[1]) => {
            if (
              name === "mail_delivery_claim_anchored" &&
              variant === "pending"
            ) {
              opened.resolve(undefined);
              await resume.promise;
            }

            return await client.rpc(name, args);
          },
        }),
        tenantId: f.A.tenant,
        stagedGiftId: f.stage,
        mail: mailDeps(ADMIN_URL, fake.send),
      });

      async function receiptResult() {
        try {
          await receipt;

          return null;
        } catch (error) {
          return readRow(error).message;
        }
      }

      const sending = receiptResult();

      async function loseWhilePending() {
        await Promise.race([
          opened.promise,
          sending.then(() => {
            throw new Error("Receipt did not reach claim");
          }),
        ]);
        expect((await recordsOf(db, f.A.tenant))[0]?.status).toBe("pending");
        await lose();
        expect.soft((await recordsOf(db, f.A.tenant))[0]).toMatchObject({
          status: "not_sent",
          error_code: "receipt_superseded",
        });
      }

      try {
        if (variant === "pending") {
          await loseWhilePending();
        }
      } finally {
        resume.resolve(undefined);
      }

      expect
        .soft(await sending)
        .toMatch(
          variant === "fresh"
            ? /receipt PDF is not ready/i
            : /corrected receipt/i,
        );
      expect(fake.calls).toHaveLength(0);
    },
  );

  it("parks disputed exposure that needs finance review without a timer reclaim or a repeated direct attempt", () =>
    inTx(db, async () => {
      const f = await gift();
      const id = disputeId();

      await drain(db, (await defer(f.A, f.pi, id, "under_review", 9000)).id);

      const e = await defer(f.A, f.pi, id, "under_review", 9100);

      await expect(drain(db, e.id)).resolves.toMatchObject({
        outcome: "needs_review",
      });
      await db.query(
        "update public.stripe_connect_events set next_attempt_at=now()-interval '1 hour' where id=$1",
        [e.id],
      );
      expect
        .soft(
          (
            await db.query(
              "select id from public.money_due_work(null) where id=$1",
              [e.id],
            )
          ).rows,
        )
        .toEqual([]);
      await expect(
        command(db, "select public.claim_deferred_dispute($1) r", [e.id]),
      ).resolves.toMatchObject({ claimed: false });
    }));

  it("books a reviewed pre-post loss once and restores the same allocation after a win", () =>
    inTx(db, async () => {
      const f = await gift(false);
      const id = disputeId();

      await drain(db, (await defer(f.A, f.pi, id, "lost", 3500)).id);

      const hold = readRow(
        (
          await db.query(
            "select id from public.staged_gift_holds where staged_gift_id=$1 and reason='dispute_review' and resolved_at is null",
            [f.stage],
          )
        ).rows[0],
      );

      outcomeOf(
        await asCaller(
          db,
          f.finance,
          "select public.resolve_gift_hold($1,$2,$3) r",
          [f.A.tenant, hold.id, "Reviewed signed dispute"],
        ),
      );

      const rev = readText(
        readRow(
          (
            await db.query(
              "select updated_at::text rev from public.staged_gifts where id=$1",
              [f.stage],
            )
          ).rows[0],
        ).rev,
      );

      const result = await asCaller(
        db,
        f.finance,
        "select public.approve_and_post_staged_gift($1,$2,$3,$4,$5) r",
        [f.A.tenant, f.stage, rev, randomUUID(), "Post the reviewed gift"],
      );

      expect(result.ok, result.message).toBe(true);
      await drain(db, (await defer(f.A, f.pi, id, "won", 3500)).id);

      const facts = await db.query(
        "select facts_version, fact_reason, total_amount_cents::int cents from public.gift_receipt_facts where tenant_id=$1 order by facts_version",
        [f.A.tenant],
      );

      expect(
        facts.rows,
        "D-18 AL-2681 net initial posting: reviewed pre-post dispute loss posts one net initial v1 (6500) before post-posting win restores v2 (10000)",
      ).toEqual([
        { facts_version: 1, fact_reason: "initial", cents: 6500 },
        { facts_version: 2, fact_reason: "dispute", cents: 10_000 },
      ]);
      await expectDisputeLines(f.A.tenant, f.donation, [2100, 1365, 35]);
    }));

  it.each(["refund", "dispute"] as const)(
    "reuses the finance task for the same gift when the %s arrives first",
    (first) =>
      inTx(db, async () => {
        const f = await gift();

        const dispute = () =>
          defer(f.A, f.pi, disputeId(), "warning_under_review", 2500);

        const refund = () =>
          defer(
            f.A,
            f.pi,
            `re_${randomUUID().replaceAll("-", "")}`,
            "succeeded",
            1000,
            "refund.updated",
          );

        const a = await (first === "refund" ? refund() : dispute());
        const b = await (first === "refund" ? dispute() : refund());
        expect(b.task).toBe(a.task);
        await drain(db, a.id, first);
        await drain(db, b.id, first === "refund" ? "dispute" : "refund");
        expect(
          (
            await db.query(
              "select issue_type,status from public.mission_control_tasks where tenant_id=$1 and id=$2",
              [f.A.tenant, a.task],
            )
          ).rows,
        ).toEqual([{ issue_type: "payment_refund_review", status: "open" }]);

        const other = await defer(
          f.A,
          f.pi,
          disputeId(),
          "needs_response",
          500,
        );

        expect(other.task).not.toBe(a.task);
      }),
  );
});
