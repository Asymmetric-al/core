import type { JsonObject } from "@asym/database/types";
import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { describe, it, test, expect, beforeAll, afterAll } from "vitest";

import { beforeOnlinePaymentLimit } from "./gift-payment-migration";
import { tryReport } from "./wp8a-p2r1a-harness";
import { runWorker } from "./wp8a-p2r2a-worker";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  blockedBy,
  endClean,
  pidOf,
  makeDue,
  windowEndsIn,
  replica,
  attempt,
  claim,
  report,
  giftIntake,
  feeFund,
  giftOf,
  existingDonor,
  pay,
  role,
  seedTwoTenants,
  staff,
  inTx,
  storeEvent,
  claimEvent,
} from "./wp8a-rest2a-harness";
import type { GiftOptions, Side, Staff } from "./wp8a-rest2a-harness";
import {
  answer,
  createStripeProviderFake,
  failBeforeSending,
  loseAfterActing,
  refundPage,
} from "../../../fixtures/stripe-provider-fake";
import {
  readBoolean,
  readCommand,
  readDeferredOutcome,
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

describe.skipIf(!ADMIN_URL)("staff execution of posted changes", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  beforeAll(() => db.connect());

  afterAll(() => endClean(db));

  function parkedItem(row: unknown, id: string) {
    const { items } = readCommand(row);

    if (!Array.isArray(items)) {
      throw new TypeError("Expected a page of parked provider work");
    }

    return readRows(items).find((candidate) => candidate.id === id);
  }

  function parkedGeneration(item: unknown) {
    return readInteger(readRow(item).generation);
  }

  async function postGift(
    side: Side,
    admin: Staff,
    lines: NonNullable<GiftOptions["lines"]>,
  ) {
    const intake = await giftIntake(db, side, { lines });

    const { pi } = await pay(db, intake);
    const stage = readStagedGift(await giftOf(db, intake.donationId));

    const rev = readText(
      readRow(
        (
          await db.query(
            "select updated_at::text rev from public.staged_gifts where id=$1",
            [stage.id],
          )
        ).rows[0],
      ).rev,
    );

    const posted = await asCaller(
      db,
      admin,
      "select public.approve_and_post_staged_gift($1,$2,$3,$4,$5) r",
      [side.tenant, stage.id, rev, randomUUID(), "Post test gift"],
    );

    expect(posted.ok, posted.message).toBe(true);
    const gift = readText(readCommand(posted.rows[0]).posted_gift_id);

    const ids = (
      await db.query(
        "select id from public.posted_gift_lines where posted_gift_id=$1 order by line_number",
        [gift],
      )
    ).rows.map((r) => readRowId(r));

    return { intake, pi, gift, ids };
  }

  async function fixture(
    amounts = [6000, 4000],
    withFee = false,
    distinctFunds = false,
  ) {
    const { A, B } = await seedTwoTenants(db);
    const admin = await staff(db, A, "admin");
    const other = await staff(db, A, "admin");
    const foreign = await staff(db, B, "admin");

    await db.query(
      "update public.legal_entities set tax_id='99-0011223' where id=$1",
      [A.entity],
    );
    const fee = withFee ? await feeFund(db, A) : undefined;

    async function createSecondFund() {
      const fund = await asCaller(
        db,
        admin,
        "select public.create_organization_fund($1,$2,$3,'unrestricted','listed',null) r",
        [A.tenant, A.entity, "Second allocation"],
      );

      expect(fund.ok, fund.message).toBe(true);

      return readText(readCommand(fund.rows[0]).id);
    }

    const otherFund = distinctFunds ? await createSecondFund() : undefined;

    const posted = await postGift(
      A,
      admin,
      amounts.map((amount, i) =>
        fee && i === amounts.length - 1
          ? { amount, fund: fee, fee: true }
          : { amount, fund: i === 1 && otherFund ? otherFund : A.fund },
      ),
    );

    return { A, B, admin, other, foreign, ...posted };
  }

  const setPolicy = (who: Staff, mode: string) =>
    asCaller(
      db,
      who,
      "select public.set_contribution_approval_policy($1,'{}','{}',$2,true) r",
      [mode, "Finance policy"],
    );

  const refund = (
    who: Staff,
    gift: string,
    cents: number,
    key = randomUUID(),
    lines: Record<string, number> | null = null,
  ) =>
    asCaller(
      db,
      who,
      "select public.request_gift_refund($1,$2,$3,$4,$5,true) r",
      [
        gift,
        cents,
        lines === null ? null : JSON.stringify(lines),
        key,
        "Reviewed refund",
      ],
    );

  async function enable(tenant: string) {
    await db.query(
      "insert into private.staff_refund_activation(tenant_id) values($1)",
      [tenant],
    );
  }

  const correctAnonymity = (
    who: Staff,
    gift: string,
    key: string,
    revision = 0,
  ) =>
    asCaller(
      db,
      who,
      "select public.correct_posted_gift($1,$2,$3,'anonymity_correction',$4,$5,true) r",
      [gift, revision, key, { anonymous: true }, "Donor requested anonymity"],
    );

  async function machine(sql: string, args: unknown[]) {
    await role(db, null);
    await db.query("select set_config('app.current_tenant_id','',true)");
    await role(db, "service_role");
    const result = await attempt(db, sql, args);
    await role(db, null);
    expect(result.ok, result.message).toBe(true);

    return readRow(result.rows[0]).r;
  }

  async function signed(
    f: Pick<Awaited<ReturnType<typeof fixture>>, "A" | "pi"> & {
      intake: { donationId: string };
    },
    kind: "refund" | "dispute",
    id: string,
    status: string,
    amount: number,
    operation?: string,
    currency = "usd",
  ) {
    const refundType = status === "failed" ? "refund.failed" : "refund.updated";
    const type = kind === "dispute" ? "charge.dispute.updated" : refundType;

    const object = {
      object: kind,
      id,
      status,
      amount,
      currency,
      livemode: false,
      payment_intent: f.pi,
    };

    const e = await storeEvent(db, f.A, {
      type,
      payload: (base) => ({
        ...base,
        data: {
          object: operation
            ? {
                ...object,
                metadata: {
                  asym_operation: operation,
                  asym_intake: f.intake.donationId,
                },
              }
            : object,
        },
      }),
    });

    const c = await claimEvent(db, e.id);
    await machine("select public.defer_payment_event($1,$2) r", [
      e.id,
      c.attempt,
    ]);

    const job = readRow(
      await machine(`select public.claim_deferred_${kind}($1) r`, [e.id]),
    );

    const result = readDeferredOutcome(
      await machine(`select public.reduce_deferred_${kind}($1,$2) r`, [
        e.id,
        job.attempt,
      ]),
    );

    return { ...result, eventId: e.id };
  }

  async function evidence(id: string) {
    return readRows(
      (
        await db.query(
          `select o.status,o.provider_object_id,r.state,r.read_answer proof,r.read_attempt,
      r.read_started_at>=o.send_deadline as after_window,r.read_after>clock_timestamp() as delayed
      from public.donation_saga_outbox o join private.posted_refund_reservations r
      on r.operation_id=o.id and r.tenant_id=o.tenant_id where o.id=$1`,
          [id],
        )
      ).rows,
    )[0];
  }

  async function refundFacts(tenant: string) {
    const all = async (table: string, order: string) =>
      readRow(
        (
          await db.query(
            `select jsonb_agg(to_jsonb(t) order by ${order}) as facts from ${table} t where t.tenant_id=$1`,
            [tenant],
          )
        ).rows[0],
      ).facts;

    return {
      donations: await all("public.donations", "t.id"),
      gifts: await all("public.posted_gifts", "t.id"),
      lines: await all("public.posted_gift_lines", "t.line_number"),
      entries: await all("public.posted_gift_entries", "t.id"),
      reservations: await all(
        "private.posted_refund_reservations",
        "t.operation_id",
      ),
      requests: await all(
        "(select * from public.donation_saga_outbox where request_kind='refund')",
        "t.id",
      ),
    };
  }

  async function primaryEvents(f: PostedFixture, id: string) {
    const result = await db.query(
      `select first_event_id, last_event_id, state, posted
         from private.gift_refunds where donation_id=$1 and refund_id=$2`,
      [f.intake.donationId, id],
    );

    return readRows(result.rows)[0];
  }

  async function refundRoom(f: PostedFixture) {
    const result = await db.query(
      "select private.available_dispute_cents($1,$2,null,null,null)::int as cents",
      [f.A.tenant, f.intake.donationId],
    );

    return readRow(result.rows[0]).cents;
  }

  async function queuedRefund(f: PostedFixture, id: string) {
    const page = await asCaller(
      db,
      f.admin,
      "select public.parked_provider_work(null,null,50) r",
    );

    expect(page.ok, page.message).toBe(true);

    return parkedItem(page.rows[0], id);
  }

  it("serializes two competing refunds and keeps the original command digest", () =>
    inTx(db, async () => {
      const f = await fixture();
      await enable(f.A.tenant);
      await enable(f.B.tenant);
      expect((await setPolicy(f.admin, "one_approver")).ok).toBe(true);
      expect((await setPolicy(f.foreign, "one_approver")).ok).toBe(true);

      const key = randomUUID();
      const r = await refund(f.admin, f.gift, 7000, key);

      expect(r.ok, r.message).toBe(true);
      expect(readCommand(r.rows[0]).status).toBe("queued");
      expect(
        readRow((await refund(f.admin, f.gift, 7000, key)).rows[0]).r,
      ).toEqual(readRow(r.rows[0]).r);
      expect((await refund(f.admin, f.gift, 5000, key)).code).toBe("23505");

      for (const amount of [5000, 7000]) {
        expect((await refund(f.other, f.gift, amount)).code).toBe("22023");
      }

      const beforeForeign = await refundFacts(f.A.tenant);
      await expect(refund(f.foreign, f.gift, 1)).resolves.toMatchObject({
        ok: false,
        code: "P0002",
        message: "Gift not found",
      });
      await expect(refundFacts(f.A.tenant)).resolves.toEqual(beforeForeign);
      await expect(refundFacts(f.B.tenant)).resolves.toMatchObject({
        reservations: null,
        requests: null,
      });
      expect(
        (
          await db.query(
            "select amount::int,request_params->>'payment_intent' pi,request_params#>>'{metadata,asym_operation}'=id::text bound,livemode,provider_account_ref from public.donation_saga_outbox where request_kind='refund' and donation_id=$1",
            [f.intake.donationId],
          )
        ).rows,
      ).toEqual([
        {
          amount: 7000,
          pi: f.pi,
          bound: true,
          livemode: false,
          provider_account_ref: f.A.account,
        },
      ]);
    }));

  it("refuses another organization's gift as not found in both directions, by row security and by the command's own organization condition alone, while each organization may refund its own (AL-2671 FR-23)", () =>
    inTx(db, async () => {
      const f = await fixture([6050, 4025]);

      await db.query(
        "update public.legal_entities set tax_id='99-0044556' where id=$1",
        [f.B.entity],
      );

      const theirs = await postGift(f.B, f.foreign, [
        { amount: 3075, fund: f.B.fund },
        { amount: 2150, fund: f.B.fund },
      ]);

      for (const [who, tenant] of [
        [f.admin, f.A.tenant],
        [f.foreign, f.B.tenant],
      ] as const) {
        await enable(tenant);
        expect((await setPolicy(who, "one_approver")).ok).toBe(true);
      }

      const facts = async () => ({
        A: await refundFacts(f.A.tenant),
        B: await refundFacts(f.B.tenant),
      });

      const before = await facts();

      expect(before.A.lines).toMatchObject([
        { amount: 6050 },
        { amount: 4025 },
      ]);
      expect(before.B.lines).toMatchObject([
        { amount: 3075 },
        { amount: 2150 },
      ]);

      const refuseEachOther = async () => {
        for (const [who, gift, line] of [
          [f.foreign, f.gift, f.ids[0]],
          [f.admin, theirs.gift, theirs.ids[0]],
        ] as const) {
          for (const lines of [null, { [readText(line)]: 125 }]) {
            await expect(
              refund(who, gift, 125, randomUUID(), lines),
            ).resolves.toMatchObject({
              ok: false,
              code: "P0002",
              message: "Gift not found",
            });
          }
        }

        await expect(facts()).resolves.toEqual(before);
      };

      await refuseEachOther();

      await db.query("SET CONSTRAINTS ALL IMMEDIATE");
      await db.query("SAVEPOINT without_row_security");

      for (const table of [
        "public.posted_gifts",
        "public.donations",
        "public.payment_account_bindings",
      ]) {
        await db.query(`ALTER TABLE ${table} DISABLE ROW LEVEL SECURITY`);
      }

      await refuseEachOther();
      await db.query("ROLLBACK TO SAVEPOINT without_row_security");
      await db.query("SET CONSTRAINTS ALL DEFERRED");

      for (const [who, gift, cents] of [
        [f.admin, f.gift, 1175],
        [f.foreign, theirs.gift, 1325],
      ] as const) {
        const own = await refund(who, gift, cents);

        expect(own.ok, own.message).toBe(true);
        expect(readCommand(own.rows[0]).status).toBe("queued");
      }

      const after = await facts();

      expect(after.A.reservations).toMatchObject([
        { posted_gift_id: f.gift, amount: 1175 },
      ]);
      expect(after.B.reservations).toMatchObject([
        { posted_gift_id: theirs.gift, amount: 1325 },
      ]);
    }));

  it("refuses disabled enqueue, exhausted named lines, disconnection and an unpaid header", () =>
    inTx(db, async () => {
      const f = await fixture();
      await setPolicy(f.admin, "no_approval_required");
      expect((await refund(f.admin, f.gift, 1000)).code).toBe("55000");
      await enable(f.A.tenant);

      const first = await refund(f.admin, f.gift, 5000, randomUUID(), {
        [readText(f.ids[0])]: 5000,
      });

      expect(first.ok, first.message).toBe(true);
      expect(
        (
          await refund(f.admin, f.gift, 2000, randomUUID(), {
            [readText(f.ids[0])]: 2000,
          })
        ).code,
      ).toBe("22023");
      expect(
        (
          await db.query(
            "update public.payment_account_bindings set status='disconnected',disconnected_at=clock_timestamp() where id=$1",
            [f.A.binding],
          )
        ).rowCount,
      ).toBe(1);
      expect((await refund(f.admin, f.gift, 500)).code).toBe("55000");
    }));

  it("applies direct corrections only when policy permits and commits the final approval with its ledger effect", () =>
    inTx(db, async () => {
      const f = await fixture();
      await setPolicy(f.admin, "separation_of_duties");
      expect(
        readCommand(
          (await correctAnonymity(f.admin, f.gift, randomUUID())).rows[0],
        ).status,
      ).toBe("approval_required");

      const r = await asCaller(
        db,
        f.admin,
        "select public.request_contribution_change($1,'anonymity_correction',$2,$3,true,$4,false) r",
        [
          f.gift,
          { anonymous: true, reviewedRevision: 0 },
          "Donor privacy",
          randomUUID(),
        ],
      );

      expect(r.ok, r.message).toBe(true);

      const decide = (who: Staff, verdict: string) =>
        asCaller(
          db,
          who,
          "select public.decide_contribution_change_request($1,$2,$3,true) r",
          [readText(readCommand(r.rows[0]).id), verdict, "Reviewed decision"],
        );

      expect((await decide(f.admin, "approve")).code).toBe("42501");
      expect(
        readCommand((await decide(f.other, "approve")).rows[0]).status,
      ).toBe("approved");
      expect((await decide(f.other, "approve")).ok).toBe(true);
      expect((await decide(f.other, "reject")).code).toBe("40001");
      expect(
        (
          await db.query(
            "select action from public.posted_gift_successors where posted_gift_id=$1",
            [f.gift],
          )
        ).rows,
      ).toEqual([{ action: "anonymity_correction" }]);
      await setPolicy(f.admin, "one_approver");
      const key = randomUUID();
      expect(
        readCommand((await correctAnonymity(f.admin, f.gift, key, 1)).rows[0])
          .status,
      ).toBe("applied");
      expect((await correctAnonymity(f.admin, f.gift, key, 1)).ok).toBe(true);
    }));

  type PostedFixture = Awaited<ReturnType<typeof fixture>>;

  async function giftRevision(f: PostedFixture) {
    return readInteger(
      readRow(
        (
          await db.query(
            "select revision from private.posted_gift_revision_state where tenant_id=$1 and posted_gift_id=$2",
            [f.A.tenant, f.gift],
          )
        ).rows[0],
      ).revision,
    );
  }

  async function requestChange(
    f: PostedFixture,
    action: string,
    proposal: JsonObject,
  ) {
    const r = await asCaller(
      db,
      f.admin,
      "select public.request_contribution_change($1,$2,$3,$4,true,$5,false) r",
      [
        f.gift,
        action,
        { ...proposal, reviewedRevision: await giftRevision(f) },
        "Review gift change",
        randomUUID(),
      ],
    );

    expect(r.ok, r.message).toBe(true);
    expect(readCommand(r.rows[0]).status).toBe("pending");

    return readText(readCommand(r.rows[0]).id);
  }

  const decideChange = (f: PostedFixture, id: string, decision = "approve") =>
    asCaller(
      db,
      f.other,
      "select public.decide_contribution_change_request($1,$2,$3,true) r",
      [id, decision, "Reviewed gift"],
    );

  it.each(["unchanged", "refund", "dispute"] as const)(
    "binds a pending correction to the reviewed generation: %s",
    (kind) =>
      inTx(db, async () => {
        const f = await fixture();
        await setPolicy(f.admin, "one_approver");
        expect(
          readCommand(
            (await correctAnonymity(f.admin, f.gift, randomUUID())).rows[0],
          ).status,
        ).toBe("applied");
        await expect(giftRevision(f)).resolves.toBe(1);

        const id = await requestChange(f, "amount_correction", {
          amountCents: 8000,
        });

        async function approveUnchanged() {
          expect(readCommand((await decideChange(f, id)).rows[0]).status).toBe(
            "approved",
          );
          await expect(giftRevision(f)).resolves.toBe(2);
        }

        if (kind === "unchanged") {
          await approveUnchanged();

          return;
        }

        const reference =
          (kind === "refund" ? "re_" : "du_") +
          randomUUID().replaceAll("-", "");

        expect(
          (
            await signed(
              f,
              kind,
              reference,
              kind === "refund" ? "succeeded" : "lost",
              2000,
            )
          ).outcome,
        ).toBe("applied");
        await expect(giftRevision(f)).resolves.toBe(2);
        await expect(decideChange(f, id)).resolves.toMatchObject({
          ok: false,
          code: "40001",
        });

        async function reverseRefundAndCorrect(refundKind: "refund") {
          expect(
            (await signed(f, refundKind, reference, "failed", 2000)).outcome,
          ).toBe("applied");
          await expect(giftRevision(f)).resolves.toBe(3);
          expect(
            readCommand(
              (await correctAnonymity(f.admin, f.gift, randomUUID(), 3))
                .rows[0],
            ).status,
          ).toBe("applied");
          await expect(giftRevision(f)).resolves.toBe(4);
        }

        if (kind === "refund") {
          await reverseRefundAndCorrect(kind);
        }
      }),
  );

  async function requireRevisionAwareReservation() {
    const signature =
      "private.reserve_posted_refund(tenant_guard.command_context,uuid,bigint,jsonb,uuid,text,integer)";

    expect(
      readRow(
        (
          await db.query(
            "select to_regprocedure($1) is not null as installed",
            [signature],
          )
        ).rows[0],
      ).installed,
    ).toBe(true);
  }

  async function transferFirstLine(f: PostedFixture) {
    const fund = readRowId(
      (
        await db.query(
          "insert into public.funds(tenant_id,legal_entity_id,name,public_visibility) values($1,$2,'Replacement designation','direct_link_only') returning id",
          [f.A.tenant, f.A.entity],
        )
      ).rows[0],
    );

    const r = await asCaller(
      db,
      f.admin,
      "select public.correct_posted_gift($1,$2,$3,'fund_correction',$4,'Change designation',true) r",
      [
        f.gift,
        await giftRevision(f),
        randomUUID(),
        { lineId: f.ids[0], fundId: fund },
      ],
    );

    expect(r.ok, r.message).toBe(true);
    expect(readCommand(r.rows[0]).status).toBe("applied");
  }

  async function refundWrites(f: PostedFixture) {
    const r = await db.query(
      `select
      (select count(*)::int from private.posted_refund_reservations where tenant_id=$1 and posted_gift_id=$2) as reserved,
      (select count(*)::int from public.donation_saga_outbox where tenant_id=$1 and donation_id=$3 and request_kind='refund') as queued`,
      [f.A.tenant, f.gift, f.intake.donationId],
    );

    return readRows(r.rows)[0];
  }

  it.each(["unchanged", "fund correction", "settled refund"] as const)(
    "honors the saved revision on refund approval: %s",
    (change) =>
      inTx(db, async () => {
        const f = await fixture();
        await enable(f.A.tenant);
        await setPolicy(f.admin, "one_approver");
        const id = await requestChange(f, "refund", { amountCents: 1000 });

        async function approveAndReplay() {
          const first = await decideChange(f, id);
          expect(readCommand(first.rows[0]).status).toBe("approved");
          expect((await decideChange(f, id)).rows[0]?.r).toEqual(
            readRow(first.rows[0]).r,
          );
          await expect(refundWrites(f)).resolves.toEqual({
            reserved: 1,
            queued: 1,
          });
        }

        if (change === "unchanged") {
          await approveAndReplay();

          return;
        }

        await requireRevisionAwareReservation();

        async function settleOtherRefund() {
          const other = await requestChange(f, "refund", { amountCents: 2000 });
          expect(
            readCommand((await decideChange(f, other)).rows[0]).status,
          ).toBe("approved");

          const op = readText(
            readRow(
              (
                await db.query(
                  "select operation_id from private.posted_refund_reservations where command_id=$1",
                  [other],
                )
              ).rows[0],
            ).operation_id,
          );

          expect((await claim(db, op, 900)).outcome).toBe("claimed");
          expect(
            (
              await signed(
                f,
                "refund",
                `re_${randomUUID().replaceAll("-", "")}`,
                "succeeded",
                2000,
                op,
              )
            ).outcome,
          ).toBe("applied");
        }

        await (change === "fund correction"
          ? transferFirstLine(f)
          : settleOtherRefund());

        const before = await refundWrites(f);
        await expect(decideChange(f, id)).resolves.toMatchObject({
          ok: false,
          code: "40001",
          message: "Gift revision changed.",
        });
        await expect(refundWrites(f)).resolves.toEqual(before);
        expect(
          readRow(
            (
              await db.query(
                "select status from public.contribution_correction_requests where id=$1",
                [id],
              )
            ).rows[0],
          ).status,
        ).toBe("decision_pending");
        expect(
          readCommand((await decideChange(f, id, "reject")).rows[0]).status,
        ).toBe("refused");
      }),
  );

  async function shownRequests(f: PostedFixture, who: Staff) {
    const read = await asCaller(
      db,
      who,
      "select public.read_contribution_change_approvals($1,false) r",
      [f.gift],
    );

    expect(read.ok, read.message).toBe(true);
    const { requests } = readCommand(read.rows[0]);

    if (!Array.isArray(requests)) {
      throw new TypeError("Expected the change requests of a posted gift");
    }

    return Object.fromEntries(
      readRows(requests).map((row) => [
        readText(row.id),
        { giftChanged: row.giftChanged, canDecide: row.canDecide },
      ]),
    );
  }

  it("names the waiting requests that were made before the gift changed, and only those", () =>
    inTx(db, async () => {
      const f = await fixture();
      await enable(f.A.tenant);
      await setPolicy(f.admin, "one_approver");

      const stale = await requestChange(f, "amount_correction", {
        amountCents: 9000,
      });

      const staleRefund = await requestChange(f, "refund", {
        amountCents: 1000,
      });

      await expect(shownRequests(f, f.other)).resolves.toEqual({
        [stale]: { giftChanged: false, canDecide: true },
        [staleRefund]: { giftChanged: false, canDecide: true },
      });

      await transferFirstLine(f);

      const current = await requestChange(f, "amount_correction", {
        amountCents: 9500,
      });

      await expect(shownRequests(f, f.other)).resolves.toEqual({
        [stale]: { giftChanged: true, canDecide: true },
        [staleRefund]: { giftChanged: true, canDecide: true },
        [current]: { giftChanged: false, canDecide: true },
      });
      await expect(shownRequests(f, f.admin)).resolves.toEqual({
        [stale]: { giftChanged: true, canDecide: false },
        [staleRefund]: { giftChanged: true, canDecide: false },
        [current]: { giftChanged: false, canDecide: false },
      });

      for (const id of [stale, staleRefund]) {
        await expect(decideChange(f, id)).resolves.toMatchObject({
          ok: false,
          code: "40001",
        });
        expect(
          readCommand((await decideChange(f, id, "reject")).rows[0]).status,
        ).toBe("refused");
      }

      expect(readCommand((await decideChange(f, current)).rows[0]).status).toBe(
        "approved",
      );
      await expect(shownRequests(f, f.other)).resolves.toEqual({
        [stale]: { giftChanged: false, canDecide: false },
        [staleRefund]: { giftChanged: false, canDecide: false },
        [current]: { giftChanged: false, canDecide: false },
      });
    }));

  it.each([
    {
      held: "a refund that is on its way",
      hold: "pending",
      end: "failed",
      kind: "refund",
    },
    {
      held: "an open dispute",
      hold: "needs_response",
      end: "won",
      kind: "dispute",
    },
  ] as const)(
    "takes no amount request below the money held for $held, and takes it once the hold has ended",
    ({ hold, end, kind }) =>
      inTx(db, async () => {
        const f = await fixture();
        await setPolicy(f.admin, "one_approver");

        const lowered = await asCaller(
          db,
          f.admin,
          "select public.correct_posted_gift($1,0,$2,'amount_correction',$3,'Correct posted amount',true) r",
          [f.gift, randomUUID(), { amountCents: 8000 }],
        );

        expect(lowered.ok, lowered.message).toBe(true);
        expect((await setPolicy(f.admin, "separation_of_duties")).ok).toBe(
          true,
        );
        const reference = `${kind === "refund" ? "re" : "du"}_${randomUUID().replaceAll("-", "")}`;
        const key = randomUUID();

        const ask = async (amountCents: number, command = randomUUID()) =>
          await asCaller(
            db,
            f.admin,
            "select public.request_contribution_change($1,'amount_correction',$2,'Bank says less',true,$3,false) r",
            [
              f.gift,
              { amountCents, reviewedRevision: await giftRevision(f) },
              command,
            ],
          );

        const waiting = async () =>
          (
            await db.query(
              "select (payload->>'amountCents')::int as cents from public.contribution_correction_requests where tenant_id=$1 and posted_gift_id=$2 and status='decision_pending' order by 1",
              [f.A.tenant, f.gift],
            )
          ).rows.map((row) => readInteger(readRow(row).cents));

        const refusal = {
          ok: false,
          code: "22023",
          message:
            "Some of this gift is on hold, so its amount cannot be lowered this far now. You can correct it when the hold ends.",
        };

        const early = await ask(6000, key);
        expect(early.ok, early.message).toBe(true);
        const earlyId = readText(readCommand(early.rows[0]).id);

        await signed(f, kind, reference, hold, 7000);
        await expect(refundRoom(f)).resolves.toBe(1000);

        await expect(ask(6999)).resolves.toMatchObject(refusal);
        await expect(
          asCaller(
            db,
            f.admin,
            "select public.apply_posted_gift_item($1,$2,'amount_correction',$3,$4,'Bank says less',true) r",
            [
              f.gift,
              randomUUID(),
              { amountCents: 6999 },
              await giftRevision(f),
            ],
          ),
        ).resolves.toMatchObject(refusal);
        await expect(waiting()).resolves.toEqual([6000]);

        expect(readCommand((await ask(6000, key)).rows[0])).toEqual({
          id: earlyId,
          status: "pending",
        });
        await expect(decideChange(f, earlyId)).resolves.toMatchObject({
          ok: false,
          code: "22023",
          message: "The corrected gift must cover its active reservations.",
        });

        for (const cents of [7000, 9000]) {
          const asked = await ask(cents);
          expect(asked.ok, asked.message).toBe(true);
        }

        await expect(waiting()).resolves.toEqual([6000, 7000, 9000]);

        await signed(f, kind, reference, end, 7000);
        const later = await ask(6999);
        expect(later.ok, later.message).toBe(true);
        await expect(
          decideChange(f, readText(readCommand(later.rows[0]).id)),
        ).resolves.toMatchObject({ ok: true });
        await expect(
          db.query(
            "select private.posted_gift_present_cents($1,$2)::int as cents",
            [f.A.tenant, f.gift],
          ),
        ).resolves.toMatchObject({ rows: [{ cents: 6999 }] });
      }),
  );

  it("takes no amount request below the money held for a refund staff started", () =>
    inTx(db, async () => {
      const f = await fixture();
      await enable(f.A.tenant);
      await setPolicy(f.admin, "one_approver");
      const started = await refund(f.admin, f.gift, 7000);
      expect(started.ok, started.message).toBe(true);

      const ask = async (amountCents: number) =>
        await asCaller(
          db,
          f.admin,
          "select public.request_contribution_change($1,'amount_correction',$2,'Bank says less',true,$3,false) r",
          [
            f.gift,
            { amountCents, reviewedRevision: await giftRevision(f) },
            randomUUID(),
          ],
        );

      await expect(ask(6999)).resolves.toMatchObject({
        ok: false,
        code: "22023",
        message:
          "Some of this gift is on hold, so its amount cannot be lowered this far now. You can correct it when the hold ends.",
      });
      await expect(ask(7000)).resolves.toMatchObject({ ok: true });
    }));

  it("offers and accepts a refund request only once the organization's staff refunds are activated", () =>
    inTx(db, async () => {
      const f = await fixture();

      const panel = async () => {
        const read = await asCaller(
          db,
          f.admin,
          "select public.read_contribution_change_approvals($1,false) r",
          [f.gift],
        );

        expect(read.ok, read.message).toBe(true);

        return readCommand(read.rows[0]);
      };

      const openRequests = async () =>
        readInteger(
          readRow(
            (
              await db.query(
                "select count(*)::int n from public.contribution_correction_requests where tenant_id=$1 and posted_gift_id=$2",
                [f.A.tenant, f.gift],
              )
            ).rows[0],
          ).n,
        );

      const ask = () =>
        asCaller(
          db,
          f.admin,
          "select public.request_contribution_change($1,'refund',$2,$3,true,$4,false) r",
          [
            f.gift,
            { amountCents: 1000, reviewedRevision: 0 },
            "Review refund",
            randomUUID(),
          ],
        );

      const viaPanel = () =>
        asCaller(
          db,
          f.admin,
          "select public.apply_posted_gift_item($1,$2,'refund',$3,0,'Reviewed refund',true) r",
          [f.gift, randomUUID(), { amountCents: 1000 }],
        );

      const closed = await panel();
      expect(closed.canRefund).toBe(false);
      expect(closed.directActions).not.toContain("refund");
      await expect(ask()).resolves.toMatchObject({
        ok: false,
        code: "55000",
        message: "Refund unavailable",
      });
      await expect(viaPanel()).resolves.toMatchObject({
        ok: false,
        code: "55000",
        message: "Refund unavailable",
      });
      await expect(openRequests()).resolves.toBe(0);

      await enable(f.A.tenant);
      await expect(panel()).resolves.toMatchObject({ canRefund: true });

      const asked = await ask();
      expect(asked.ok, asked.message).toBe(true);
      expect(readCommand(asked.rows[0]).status).toBe("pending");
      await expect(openRequests()).resolves.toBe(1);
    }));

  it("honors the supplied revision when a direct refund waits for a committed fund change", async () => {
    await requireRevisionAwareReservation();
    const right = new Client({ connectionString: ADMIN_URL });
    await right.connect();

    try {
      await db.query("begin");
      const f = await fixture();
      await enable(f.A.tenant);
      await setPolicy(f.admin, "one_approver");
      await db.query("commit");
      const seen = await giftRevision(f);
      await db.query("begin");
      await transferFirstLine(f);
      await right.query("begin");
      await right.query("set local statement_timeout='8s'");
      const pid = await pidOf(right);

      const pending = asCaller(
        right,
        f.other,
        "select public.apply_posted_gift_item($1,$2,'refund',$3,$4,'Reviewed refund',true) r",
        [f.gift, randomUUID(), { amountCents: 500 }, seen],
      );

      const waiting = await blockedBy(db, pid);
      await db.query("commit");
      const result = await pending;
      expect(waiting).toBe(true);
      expect(result).toMatchObject({
        ok: false,
        code: "40001",
        message: "Gift revision changed.",
      });
      await right.query("commit");
      await expect(refundWrites(f)).resolves.toEqual({
        reserved: 0,
        queued: 0,
      });
    } finally {
      await db.query("rollback");
      await right.query("rollback");
      await right.end();
    }
  });

  it("pins a pending proposal under the gift lock when staff supply a revision", async () => {
    const right = new Client({ connectionString: ADMIN_URL });
    await right.connect();

    try {
      await db.query("begin");
      const f = await fixture();
      expect((await setPolicy(f.admin, "separation_of_duties")).ok).toBe(true);
      await db.query("commit");
      const seen = await giftRevision(f);
      await db.query("begin");
      await db.query(
        "select pg_advisory_xact_lock(hashtextextended($1,2681))",
        [f.gift],
      );
      await right.query("begin");
      const pid = await pidOf(right);

      const pending = asCaller(
        right,
        f.other,
        "select public.apply_posted_gift_item($1,$2,'amount_correction',$3,$4,'Reviewed amount',true) r",
        [f.gift, randomUUID(), { amountCents: 9500 }, seen],
      );

      const waiting = await blockedBy(db, pid);
      await db.query("commit");
      const result = await pending;
      expect(result.ok, result.message).toBe(true);
      expect(readCommand(result.rows[0]).status).toBe("pending");
      expect(waiting).toBe(true);
    } finally {
      await db.query("rollback");
      await right.query("rollback");
      await right.end();
    }
  }, 15_000);

  it.each(["succeeded", "failed"] as const)(
    "settles a parked refund from signed %s evidence and closes its repair case",
    (status) =>
      inTx(db, async () => {
        const f = await fixture();
        await enable(f.A.tenant);
        await setPolicy(f.admin, "one_approver");

        const operation = readText(
          readCommand((await refund(f.admin, f.gift, 7000)).rows[0]).id,
        );

        const sent = await claim(db, operation, 900);
        await report(db, operation, Number(sent.attempt), {
          result: "unknown",
          retry_delay_seconds: 30,
        });
        await makeDue(db, operation);
        await windowEndsIn(db, operation, -1);
        await expect(claim(db, operation, 900)).resolves.toMatchObject({
          outcome: "parked",
        });

        const repair = await db.query(
          "select id from public.payment_repair_cases where tenant_id=$1 and operation_id=$2 and resolved_at is null",
          [f.A.tenant, operation],
        );

        expect(repair.rowCount).toBe(1);
        const reference = `re_${randomUUID().replaceAll("-", "")}`;
        const e = await signed(f, "refund", reference, status, 7000, operation);

        const outbox = await db.query(
          "select status,parked_at,park_reason,provider_object_id from public.donation_saga_outbox where tenant_id=$1 and id=$2",
          [f.A.tenant, operation],
        );

        expect(outbox.rows).toEqual([
          {
            status: "linked",
            parked_at: null,
            park_reason: null,
            provider_object_id: reference,
          },
        ]);

        const confirmed = status === "succeeded";
        const net = confirmed ? 3000 : 10_000;

        expect(
          (
            await db.query(
              "select state from private.posted_refund_reservations where tenant_id=$1 and operation_id=$2",
              [f.A.tenant, operation],
            )
          ).rows,
        ).toEqual([{ state: confirmed ? "confirmed" : "released" }]);
        expect(
          (
            await db.query(
              "select state from private.gift_refunds where tenant_id=$1 and donation_id=$2 and refund_id=$3",
              [f.A.tenant, f.intake.donationId, reference],
            )
          ).rows,
        ).toEqual([{ state: confirmed ? "confirmed" : "failed" }]);
        expect(
          (
            await db.query(
              "select sum(effective_amount_cents)::int net from private.posted_gift_current_lines where tenant_id=$1 and posted_gift_id=$2",
              [f.A.tenant, f.gift],
            )
          ).rows,
        ).toEqual([{ net }]);
        expect(
          (
            await db.query(
              "select total_amount_cents::int net from public.gift_receipt_facts where tenant_id=$1 and posted_gift_id=$2 order by facts_version desc limit 1",
              [f.A.tenant, f.gift],
            )
          ).rows,
        ).toEqual([{ net }]);
        expect(
          (
            await db.query(
              "select resolution,resolved_at is not null as closed,resolved_by,resolved_assignment_id,resolution_details from public.payment_repair_cases where id=$1",
              [readRow(repair.rows[0]).id],
            )
          ).rows,
        ).toEqual([
          {
            resolution: "provider_linked",
            closed: true,
            resolved_by: null,
            resolved_assignment_id: null,
            resolution_details: { event_id: e.eventId, refund_id: reference },
          },
        ]);
        await signed(f, "refund", reference, status, 7000, operation);
        expect((await refund(f.other, f.gift, net)).ok).toBe(true);
      }),
  );

  it.each(["broken", 1.5, "12", 1e15])(
    "rejects malformed named refund amount %s with the proposal error",
    (value) =>
      inTx(db, async () => {
        const f = await fixture();

        const result = await asCaller(
          db,
          f.admin,
          "select public.request_contribution_change($1,'refund',$2,$3,true,$4,false) r",
          [
            f.gift,
            {
              reviewedRevision: 0,
              amountCents: value,
              lines: { [readText(f.ids[0])]: 100 },
            },
            "Review refund",
            randomUUID(),
          ],
        );

        expect(result.code).toBe("22023");
      }),
  );

  it.each(["matching", "different first"] as const)(
    "preserves the converged staff refund balance when signed evidence arrives: %s",
    (order) =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const intake = await giftIntake(db, A, { lines: [{ amount: 10_000 }] });
        const { pi } = await pay(db, intake);

        const ref = `re_${randomUUID().replaceAll("-", "")}`;
        const key = randomUUID();

        await machine(
          "select to_jsonb(a) r from public.claim_contribution_refund_attempt_locked($1,$2,6000,$3) a",
          [A.tenant, intake.donationId, key],
        );
        expect(
          (
            await db.query(
              "update public.donations set refund_amount=6000, refunded_at=now(), stripe_refund_ids=array[$3::text] where tenant_id=$1 and id=$2 returning id",
              [A.tenant, intake.donationId, ref],
            )
          ).rowCount,
        ).toBe(1);
        await expect(
          machine(
            "select to_jsonb(f) r from public.contribution_refund_attempts a cross join lateral public.finalize_contribution_refund_attempt_locked(a.tenant_id,a.idempotency_key,a.updated_at,$2::jsonb,$3) f where a.idempotency_key=$1",
            [key, { status: "succeeded", referenceId: ref }, ref],
          ),
        ).resolves.toMatchObject({ applied: true });

        const balances = async () =>
          readRows(
            (
              await db.query(
                `select refund_amount::int as refunded, private.available_dispute_cents(tenant_id,id,null,null,null)::int as available
        from public.donations where tenant_id=$1 and id=$2`,
                [A.tenant, intake.donationId],
              )
            ).rows,
          );

        await expect(balances()).resolves.toEqual([
          { refunded: 6000, available: 4000 },
        ]);

        async function confirmSeparateRefund() {
          const separate = `re_${randomUUID().replaceAll("-", "")}`;
          expect(
            (
              await signed(
                { A, pi, intake },
                "refund",
                separate,
                "succeeded",
                1000,
              )
            ).outcome,
          ).toBe("awaiting_staff_posting");
          await expect(balances()).resolves.toEqual([
            { refunded: 7000, available: 3000 },
          ]);
        }

        if (order === "different first") {
          await confirmSeparateRefund();
        }

        const confirmation = await signed(
          { A, pi, intake },
          "refund",
          ref,
          "succeeded",
          6000,
        );

        expect(confirmation.outcome).toBe("awaiting_staff_posting");

        const expected =
          order === "matching"
            ? [{ refunded: 6000, available: 4000 }]
            : [{ refunded: 7000, available: 3000 }];

        await expect(balances()).resolves.toEqual(expected);

        const replay = readDeferredOutcome(
          await machine(
            "select public.reduce_deferred_refund(s.id,s.process_attempts) r from public.stripe_connect_events s where s.id=$1",
            [confirmation.eventId],
          ),
        );

        expect(replay.outcome).toBe(confirmation.outcome);
        await expect(balances()).resolves.toEqual(expected);
        expect(
          (
            await db.query(
              "select state,amount::int from private.gift_refunds where tenant_id=$1 and donation_id=$2 and refund_id=$3",
              [A.tenant, intake.donationId, ref],
            )
          ).rows,
        ).toEqual([{ state: "confirmed", amount: 6000 }]);
      }),
  );

  it.each([
    "incomplete snapshot",
    "larger event",
    "smaller event",
    "currency",
    "staff event first",
    "failed first",
    "confirmed floor",
    "failure before staff finalization",
  ] as const)("reconciles signed evidence for an unposted gift: %s", (mode) =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);

      const intake = await giftIntake(db, A, {
        lines: [{ amount: mode === "confirmed floor" ? 20_000 : 10_000 }],
      });

      const { pi } = await pay(db, intake);
      const gift = { id: intake.donationId };

      const first = `re_${randomUUID().replaceAll("-", "")}`;
      const second = `re_${randomUUID().replaceAll("-", "")}`;

      const key = randomUUID();
      const next = randomUUID();
      const identity = { A, pi, intake: { donationId: gift.id } };

      const claimSql =
        "select to_jsonb(a) r from public.claim_contribution_refund_attempt_locked($1,$2,$3,$4) a";

      await machine(claimSql, [A.tenant, gift.id, 6000, key]);
      expect(
        (
          await db.query(
            "update public.donations set refund_amount=$3,refunded_at=now(),stripe_refund_ids=array[$4::text] where tenant_id=$1 and id=$2 returning id",
            [
              A.tenant,
              gift.id,
              mode === "incomplete snapshot" ? 7000 : 6000,
              first,
            ],
          )
        ).rowCount,
      ).toBe(1);
      let deferredFailure: string | undefined;

      async function recordDeferredFailure() {
        const event = await signed(identity, "refund", first, "failed", 6000);
        expect(event.outcome).toBe("waiting_for_evidence");

        return event.eventId;
      }

      if (mode === "failure before staff finalization") {
        deferredFailure = await recordDeferredFailure();
      }

      await expect(
        machine(
          "select to_jsonb(f) r from public.contribution_refund_attempts a cross join lateral public.finalize_contribution_refund_attempt_locked(a.tenant_id,a.idempotency_key,a.updated_at,$2::jsonb,$3) f where a.idempotency_key=$1",
          [key, { status: "succeeded", referenceId: first }, first],
        ),
      ).resolves.toMatchObject({ applied: true });

      const balance = async () =>
        readRows(
          (
            await db.query(
              "select refund_amount::int as refunded,private.available_dispute_cents(tenant_id,id,null,null,null)::int as available from public.donations where tenant_id=$1 and id=$2",
              [A.tenant, gift.id],
            )
          ).rows,
        )[0];

      async function retryDeferredFailure(eventId: string) {
        await replica(
          db,
          "update public.stripe_connect_events set next_attempt_at=clock_timestamp() where id=$1",
          [eventId],
        );

        const job = readRow(
          await machine("select public.claim_deferred_refund($1) r", [eventId]),
        );

        await machine("select public.reduce_deferred_refund($1,$2) r", [
          eventId,
          job.attempt,
        ]);
        await expect(balance()).resolves.toEqual({
          refunded: 0,
          available: 10_000,
        });
      }

      if (deferredFailure) {
        await retryDeferredFailure(deferredFailure);

        return;
      }

      async function checkConfirmedFloor() {
        const secondAmount = 7000;
        expect(
          (
            await db.query(
              "insert into public.contribution_refund_attempts(tenant_id,donation_id,idempotency_key,requested_amount,state,provider_reference_id,provider_outcome,finalized_at) values($1,$2,$3,$4,'finalized',$5,$6,now())",
              [
                A.tenant,
                gift.id,
                randomUUID(),
                secondAmount,
                second,
                { status: "succeeded", referenceId: second },
              ],
            )
          ).rowCount,
        ).toBe(1);
        expect(
          (
            await db.query(
              "update public.donations set refund_amount=$3,stripe_refund_ids=array[$4::text,$5::text] where tenant_id=$1 and id=$2",
              [A.tenant, gift.id, secondAmount, first, second],
            )
          ).rowCount,
        ).toBe(1);
        await signed(identity, "refund", second, "succeeded", secondAmount);
        expect(
          (
            await db.query(
              "select state from private.gift_refunds where tenant_id=$1 and donation_id=$2 and refund_id=$3",
              [A.tenant, gift.id, second],
            )
          ).rows,
        ).toEqual([{ state: "confirmed" }]);
        expect(
          (
            await db.query(
              "update public.donations set refund_amount=$3 where tenant_id=$1 and id=$2 and $4=any(stripe_refund_ids) and $5=any(stripe_refund_ids)",
              [A.tenant, gift.id, secondAmount, first, second],
            )
          ).rowCount,
        ).toBe(1);
        await signed(identity, "refund", first, "failed", 6000);
        await expect(balance()).resolves.toEqual({
          refunded: secondAmount,
          available: 13_000,
        });
      }

      if (mode === "confirmed floor") {
        await checkConfirmedFloor();

        return;
      }

      async function checkRepeatedFailure() {
        await signed(identity, "refund", first, "failed", 6000);
        await expect(balance()).resolves.toEqual({
          refunded: 0,
          available: 10_000,
        });
        await signed(identity, "refund", first, "failed", 6000);
        await expect(balance()).resolves.toEqual({
          refunded: 0,
          available: 10_000,
        });
      }

      if (mode === "failed first") {
        await checkRepeatedFailure();

        return;
      }

      async function checkStaffEventFirst() {
        expect(
          (await signed(identity, "refund", first, "succeeded", 6000)).outcome,
        ).toBe("awaiting_staff_posting");
        expect(
          (await signed(identity, "refund", second, "succeeded", 1000)).outcome,
        ).toBe("awaiting_staff_posting");
        await expect(balance()).resolves.toEqual({
          refunded: 7000,
          available: 3000,
        });
        await role(db, "service_role");
        await expect(
          attempt(db, claimSql, [A.tenant, gift.id, 3001, next]),
        ).resolves.toMatchObject({
          ok: false,
          code: "23514",
          message: "Refund exceeds the unreserved balance.",
        });
      }

      if (mode === "staff event first") {
        await checkStaffEventFirst();

        return;
      }

      function eventAmount() {
        if (mode === "incomplete snapshot") {
          return 1000;
        }

        if (mode === "larger event") {
          return 7000;
        }

        return mode === "smaller event" ? 5000 : 6000;
      }

      const amount = eventAmount();

      const eventEvidence = await signed(
        identity,
        "refund",
        mode === "incomplete snapshot" ? second : first,
        "succeeded",
        amount,
        undefined,
        mode === "currency" ? "eur" : "usd",
      );

      expect(eventEvidence.outcome).toBe("needs_review");
      const expectedRoom = mode === "larger event" ? 3000 : 4000;
      expect(readRow(await balance()).available).toBe(
        mode === "incomplete snapshot" ? 2000 : expectedRoom,
      );
      await role(db, "service_role");
      await expect(
        attempt(db, claimSql, [A.tenant, gift.id, 500, next]),
      ).resolves.toMatchObject({
        ok: false,
        message: "gift_refund_needs_review",
      });
      await role(db, null);
      expect(
        (
          await db.query(
            "select count(*)::int as count from public.contribution_refund_attempts where tenant_id=$1 and donation_id=$2 and idempotency_key=$3",
            [A.tenant, gift.id, next],
          )
        ).rows,
      ).toEqual([{ count: 0 }]);
      expect(
        (
          await db.query(
            "select count(*)::int as count from public.donation_saga_outbox where tenant_id=$1 and donation_id=$2 and request_kind='refund'",
            [A.tenant, gift.id],
          )
        ).rows,
      ).toEqual([{ count: 0 }]);

      async function completeSnapshot() {
        await replica(
          db,
          "update public.stripe_connect_events set next_attempt_at=clock_timestamp()+interval '1 day' where id=$1",
          [eventEvidence.eventId],
        );
        expect(
          (
            await db.query(
              "update public.donations set stripe_refund_ids=array[$3::text,$4::text] where tenant_id=$1 and id=$2 returning id",
              [A.tenant, gift.id, first, second],
            )
          ).rowCount,
        ).toBe(1);
        expect(
          (
            await db.query(
              "select next_attempt_at <= clock_timestamp() as due from public.stripe_connect_events where id=$1",
              [eventEvidence.eventId],
            )
          ).rows,
        ).toEqual([{ due: true }]);

        const job = readRow(
          await machine("select public.claim_deferred_refund($1) r", [
            eventEvidence.eventId,
          ]),
        );

        expect(
          readDeferredOutcome(
            await machine("select public.reduce_deferred_refund($1,$2) r", [
              eventEvidence.eventId,
              job.attempt,
            ]),
          ).outcome,
        ).toBe("awaiting_staff_posting");
        await expect(balance()).resolves.toEqual({
          refunded: 7000,
          available: 3000,
        });
        await expect(
          machine(claimSql, [A.tenant, gift.id, 500, next]),
        ).resolves.toMatchObject({ state: "claimed", reused: false });
      }

      if (mode === "incomplete snapshot") {
        await completeSnapshot();
      }
    }),
  );

  it("holds a legacy snapshot until the refunded amount is accounted for by its refund IDs", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);

      const donor = await existingDonor(db, A, {
        name: "Legacy refund review",
      });

      const first = `re_${randomUUID().replaceAll("-", "")}`;
      const second = `re_${randomUUID().replaceAll("-", "")}`;

      const donation = await db.query(
        "insert into public.donations(tenant_id,donor_id,amount,status,currency,refund_amount,stripe_refund_ids) values ($1,$2,10000,'completed','usd',7000,array[$3::text]) returning id",
        [A.tenant, donor, first],
      );

      const donationId = readRowId(donation.rows[0]);

      const accountFor = async (ref: string, amount: number) =>
        expect(
          (
            await db.query(
              "insert into public.contribution_refund_attempts(tenant_id,donation_id,idempotency_key,requested_amount,state,provider_reference_id,provider_outcome,finalized_at) values ($1,$2,$3,$4,'finalized',$5,$6,now()) returning id",
              [
                A.tenant,
                donationId,
                randomUUID(),
                amount,
                ref,
                { status: "succeeded", referenceId: ref },
              ],
            )
          ).rowCount,
        ).toBe(1);

      await accountFor(first, 6000);
      await accountFor(second, 1000);

      const available = async () =>
        Number(
          readRow(
            (
              await db.query(
                "select private.available_dispute_cents($1,$2,null,null,null) n",
                [A.tenant, donationId],
              )
            ).rows[0],
          ).n,
        );

      await expect(available()).resolves.toBe(2000);

      const key = randomUUID();

      const claimSql =
        "select to_jsonb(a) r from public.claim_contribution_refund_attempt_locked($1,$2,500,$3) a";

      await role(db, "service_role");
      await expect(
        attempt(db, claimSql, [A.tenant, donationId, key]),
      ).resolves.toMatchObject({
        ok: false,
        message: "gift_refund_needs_review",
      });
      await role(db, null);
      expect(
        (
          await db.query(
            "select count(*)::int n from public.contribution_refund_attempts where donation_id=$1 and idempotency_key=$2",
            [donationId, key],
          )
        ).rows,
      ).toEqual([{ n: 0 }]);
      expect(
        (
          await db.query(
            "select count(*)::int n from public.donation_saga_outbox where donation_id=$1",
            [donationId],
          )
        ).rows,
      ).toEqual([{ n: 0 }]);
      expect(
        (
          await db.query(
            "update public.donations set stripe_refund_ids=array[$2::text,$3::text] where id=$1 returning id",
            [donationId, first, second],
          )
        ).rowCount,
      ).toBe(1);
      await expect(available()).resolves.toBe(3000);
      await expect(
        machine(claimSql, [A.tenant, donationId, key]),
      ).resolves.toMatchObject({
        state: "claimed",
        reused: false,
      });
    }));

  it("matches a signed refund that arrives before staff finish recording its provider ID", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const intake = await giftIntake(db, A, { lines: [{ amount: 10_000 }] });
      const { pi } = await pay(db, intake);

      const key = randomUUID();
      const ref = `re_${randomUUID().replaceAll("-", "")}`;

      await machine(
        "select to_jsonb(a) r from public.claim_contribution_refund_attempt_locked($1,$2,6000,$3) a",
        [A.tenant, intake.donationId, key],
      );

      const signedFirst = await signed(
        { A, pi, intake },
        "refund",
        ref,
        "succeeded",
        6000,
      );

      expect(signedFirst.outcome).toBe("waiting_for_evidence");
      expect(
        (
          await db.query(
            "update public.donations set refund_amount=6000,stripe_refund_ids=array[$3::text] where tenant_id=$1 and id=$2 returning id",
            [A.tenant, intake.donationId, ref],
          )
        ).rowCount,
      ).toBe(1);
      await expect(
        machine(
          "select to_jsonb(f) r from public.contribution_refund_attempts a cross join lateral public.finalize_contribution_refund_attempt_locked(a.tenant_id,a.idempotency_key,a.updated_at,$2::jsonb,$3) f where a.idempotency_key=$1",
          [key, { status: "succeeded", referenceId: ref }, ref],
        ),
      ).resolves.toMatchObject({ applied: true });
      await replica(
        db,
        "update public.stripe_connect_events set next_attempt_at=clock_timestamp()-interval '1 second' where id=$1",
        [signedFirst.eventId],
      );

      const job = readRow(
        await machine("select public.claim_deferred_refund($1) r", [
          signedFirst.eventId,
        ]),
      );

      expect(job.claimed).toBe(true);
      expect(
        readDeferredOutcome(
          await machine("select public.reduce_deferred_refund($1,$2) r", [
            signedFirst.eventId,
            job.attempt,
          ]),
        ).outcome,
      ).toBe("awaiting_staff_posting");
      expect(
        (
          await db.query(
            "select refund_amount::int as refunded,private.available_dispute_cents(tenant_id,id,null,null,null)::int as available from public.donations where id=$1",
            [intake.donationId],
          )
        ).rows,
      ).toEqual([{ refunded: 6000, available: 4000 }]);
    }));

  it("schedules an unposted gift only once signed refund evidence matches a finalized local-update failure", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const admin = await staff(db, A, "admin");

      await db.query(
        "update public.legal_entities set tax_id='99-0011223' where id=$1",
        [A.entity],
      );
      const email = `${randomUUID()}@example.test`;
      await existingDonor(db, A, { name: "Refund donor", email });

      const intake = await giftIntake(db, A, {
        lines: [{ amount: 10_000 }],
        contact: { email, first: "Refund", last: "Donor" },
      });

      const { pi } = await pay(db, intake);
      const stage = readStagedGift(await giftOf(db, intake.donationId)).id;

      const key = randomUUID();
      const ref = `re_${randomUUID().replaceAll("-", "")}`;

      await machine(
        "select to_jsonb(a) r from public.claim_contribution_refund_attempt_locked($1,$2,2500,$3) a",
        [A.tenant, intake.donationId, key],
      );
      await expect(
        machine(
          "select to_jsonb(f) r from public.contribution_refund_attempts a cross join lateral public.finalize_contribution_refund_attempt_locked(a.tenant_id,a.idempotency_key,a.updated_at,$2::jsonb,$3) f where a.idempotency_key=$1",
          [key, { status: "local_update_failed", referenceId: ref }, ref],
        ),
      ).resolves.toMatchObject({ applied: true });

      const setAuto = async (enabled: boolean) => {
        expect(
          (
            await asCaller(
              db,
              admin,
              "select public.set_auto_posting_enabled($1,$2,'Review signed refunds') r",
              [A.tenant, enabled],
            )
          ).ok,
        ).toBe(true);
      };

      const due = () =>
        machine(
          "select exists(select from public.money_due_work(null) where kind='auto_post' and id=$1) r",
          [stage],
        );

      await setAuto(true);
      await expect(due()).resolves.toBe(false);
      await setAuto(false);
      await signed({ A, pi, intake }, "refund", ref, "succeeded", 2500);
      await setAuto(true);
      await expect(due()).resolves.toBe(true);
      await expect(
        machine("select public.auto_post_staged_gift($1) r", [stage]),
      ).resolves.toMatchObject({ outcome: "posted" });
      await expect(due()).resolves.toBe(false);
    }));

  it("lists a due staff refund for the deployed worker under its existing role", () =>
    inTx(db, async () => {
      const f = await fixture();
      await enable(f.A.tenant);
      await setPolicy(f.admin, "one_approver");
      const result = await refund(f.admin, f.gift, 500);
      expect(result.ok, result.message).toBe(true);
      const operation = readText(readCommand(result.rows[0]).id);
      await replica(
        db,
        "update public.donation_saga_outbox set next_attempt_at=clock_timestamp()-interval '3 minutes' where id=$1",
        [operation],
      );
      await role(db, "service_role");
      expect(
        (
          await db.query(
            "select kind, detail from public.money_due_work(null) where id=$1",
            [operation],
          )
        ).rows,
      ).toEqual([{ kind: "refund_operation", detail: "refund" }]);
    }));

  it("keeps a linked refund reserved until signed settlement even if the webhook beats the worker report", () =>
    inTx(db, async () => {
      const f = await fixture();
      await enable(f.A.tenant);
      await setPolicy(f.admin, "one_approver");
      const r = await refund(f.admin, f.gift, 7000);
      expect(r.ok, r.message).toBe(true);
      const op = readText(readCommand(r.rows[0]).id);
      const sent = await claim(db, op, 900);
      expect(sent.outcome).toBe("claimed");
      const id = `re_${randomUUID().replaceAll("-", "")}`;
      await signed(f, "refund", id, "requires_action", 7000, op);
      await expect(
        report(db, op, Number(sent.attempt), {
          result: "succeeded",
          provider_object_id: id,
        }),
      ).resolves.toMatchObject({ outcome: "already_linked" });
      expect((await refund(f.other, f.gift, 5000)).code).toBe("22023");
      expect(
        readInteger(
          readRow(
            (
              await db.query(
                "select count(*)::int n from public.posted_gift_entries where posted_gift_id=$1",
                [f.gift],
              )
            ).rows[0],
          ).n,
        ),
      ).toBe(0);
      await signed(f, "refund", id, "succeeded", 7000, op);
      await signed(f, "refund", id, "succeeded", 7000, op);
      expect(
        readRow(
          (
            await db.query(
              "select sum(amount_delta_cents)::int cents from public.posted_gift_entries where posted_gift_id=$1",
              [f.gift],
            )
          ).rows[0],
        ).cents,
      ).toBe(-7000);
      await signed(f, "refund", id, "failed", 7000, op);
      expect((await refund(f.other, f.gift, 10_000)).ok).toBe(true);
    }));

  it("defers an abbreviated signed refund until its worker report identifies the reserved allocation", () =>
    inTx(db, async () => {
      const f = await fixture();
      await enable(f.A.tenant);
      await setPolicy(f.admin, "one_approver");

      const op = readText(
        readCommand(
          (
            await refund(f.admin, f.gift, 4000, randomUUID(), {
              [readText(f.ids[1])]: 4000,
            })
          ).rows[0],
        ).id,
      );

      const lease = await claim(db, op, 900);
      const id = `re_${randomUUID().replaceAll("-", "")}`;

      const result = await signed(f, "refund", id, "succeeded", 4000);
      expect(result.outcome).toBe("waiting_for_evidence");
      expect(
        (
          await db.query(
            "select id from public.posted_gift_entries where posted_gift_id=$1",
            [f.gift],
          )
        ).rowCount,
      ).toBe(0);
      await expect(
        report(db, op, Number(lease.attempt), {
          result: "succeeded",
          provider_object_id: id,
        }),
      ).resolves.toMatchObject({ outcome: "linked" });
      await db.query(
        "update public.stripe_connect_events set next_attempt_at=clock_timestamp() where id=$1",
        [result.eventId],
      );

      const again = readRow(
        await machine("select public.claim_deferred_refund($1) r", [
          result.eventId,
        ]),
      );

      await expect(
        machine("select public.reduce_deferred_refund($1,$2) r", [
          result.eventId,
          again.attempt,
        ]),
      ).resolves.toMatchObject({ outcome: "applied" });
      expect(
        (
          await db.query(
            "select posted_gift_line_id,amount_delta_cents::int cents from public.posted_gift_entries where posted_gift_id=$1",
            [f.gift],
          )
        ).rows,
      ).toEqual([{ posted_gift_line_id: f.ids[1], cents: -4000 }]);
    }));

  it("keeps corrected effective, receipt and refundable line cents equal after a refund", () =>
    inTx(db, async () => {
      const f = await fixture();
      await setPolicy(f.admin, "one_approver");

      const change = await asCaller(
        db,
        f.admin,
        "select public.correct_posted_gift($1,0,$2,'amount_correction',$3,'Updated amount',true) r",
        [f.gift, randomUUID(), { amountCents: 6000 }],
      );

      expect(change.ok, change.message).toBe(true);
      await signed(
        f,
        "refund",
        `re_${randomUUID().replaceAll("-", "")}`,
        "succeeded",
        1001,
      );

      const data = await db.query(
        "select l.effective_amount_cents::int cents, (f.lines_snapshot->(l.line_number-1)->>'amount_cents')::int receipt from private.posted_gift_current_lines l join lateral (select lines_snapshot from public.gift_receipt_facts where posted_gift_id=l.posted_gift_id order by facts_version desc limit 1) f on true where l.posted_gift_id=$1 order by l.line_number",
        [f.gift],
      );

      expect(data.rows).toEqual([
        { cents: 2999, receipt: 2999 },
        { cents: 2000, receipt: 2000 },
      ]);
    }));

  describe("refund after an amount correction", () => {
    type Gift = Awaited<ReturnType<typeof fixture>>;

    async function postedGift(lineCents: number) {
      const f = await fixture([lineCents, lineCents], false, true);
      await enable(f.A.tenant);
      expect((await setPolicy(f.admin, "one_approver")).ok).toBe(true);

      return f;
    }

    async function changeAmount(
      f: Gift,
      total: number,
      revision: number,
      deltasPerLine: number[],
    ) {
      const result = await asCaller(
        db,
        f.admin,
        "select public.correct_posted_gift($1,$2,$3,'amount_correction',$4,'Correct posted amount',true) r",
        [f.gift, revision, randomUUID(), { amountCents: total }],
      );

      expect(result.ok, result.message).toBe(true);

      const entries = await db.query(
        `select e.posted_gift_line_id, array_agg(e.amount_delta_cents::int order by e.amount_delta_cents) as deltas
           from public.posted_gift_entries e
           left join public.posted_gift_lines l on l.tenant_id=e.tenant_id and l.id=e.posted_gift_line_id
          where e.tenant_id=$1 and e.posted_gift_id=$2 and e.entry_kind='correction_delta'
          group by e.posted_gift_line_id,l.line_number order by l.line_number`,
        [f.A.tenant, f.gift],
      );

      expect(entries.rows).toEqual(
        f.ids.map((id) => ({ posted_gift_line_id: id, deltas: deltasPerLine })),
      );
    }

    async function expectBalances(
      f: Gift,
      cents: number[],
      version: number,
      reason: string,
    ) {
      const params = [f.A.tenant, f.gift];

      const current = await db.query(
        "select effective_amount_cents::int as cents from private.posted_gift_current_lines where tenant_id=$1 and posted_gift_id=$2 order by line_number",
        params,
      );

      const effective = await db.query(
        "select fund_id, effective_amount_cents::int as cents from public.posted_gift_effective_lines where tenant_id=$1 and posted_gift_id=$2",
        params,
      );

      const refundable = await db.query(
        "select cents::int from private.posted_refundable_balances($1,$2) order by line_number",
        params,
      );

      const receipt = await db.query(
        `select facts_version, fact_reason, total_amount_cents::int as total,
                array(select (line->>'amount_cents')::int from jsonb_array_elements(lines_snapshot) line
                      order by (line->>'line_number')::int) as cents
           from public.gift_receipt_facts where tenant_id=$1 and posted_gift_id=$2
           order by facts_version desc limit 1`,
        params,
      );

      expect(current.rows.map((r) => readRow(r).cents)).toEqual(cents);

      const allocations = await db.query(
        "select fund_id from public.posted_gift_lines where tenant_id=$1 and posted_gift_id=$2 and not is_fee_cover order by line_number",
        params,
      );

      const expected = allocations.rows.map((line, index) => ({
        fund_id: readRow(line).fund_id,
        cents: cents[index],
      }));

      expect(new Set(expected.map((line) => line.fund_id)).size).toBe(
        cents.length,
      );
      expect(effective.rows).toHaveLength(expected.length);
      expect(effective.rows).toEqual(expect.arrayContaining(expected));
      expect(refundable.rows.map((r) => readRow(r).cents)).toEqual(cents);
      expect(receipt.rows).toEqual([
        {
          facts_version: version,
          fact_reason: reason,
          total: cents.reduce((sum, line) => sum + line, 0),
          cents,
        },
      ]);
    }

    async function expectRefused(f: Gift, amount: number) {
      await expect(refund(f.admin, f.gift, amount)).resolves.toMatchObject({
        ok: false,
        code: "22023",
        message: "Refund exceeds available balance",
      });
    }

    async function expectQueued(f: Gift, amount: number) {
      const next = await refund(f.admin, f.gift, amount);
      expect(next.ok, next.message).toBe(true);
      expect(readCommand(next.rows[0]).status).toBe("queued");

      const reservation = await db.query(
        "select amount::int,state from private.posted_refund_reservations where tenant_id=$1 and posted_gift_id=$2 and operation_id=$3",
        [f.A.tenant, f.gift, readText(readCommand(next.rows[0]).id)],
      );

      expect(reservation.rows).toEqual([{ amount, state: "held" }]);

      return readText(readCommand(next.rows[0]).id);
    }

    const refundId = () => `re_${randomUUID().replaceAll("-", "")}`;

    it("keeps the posted increase after refunding the entire captured payment", () =>
      inTx(db, async () => {
        const f = await postedGift(100);
        await beforeOnlinePaymentLimit(db, () => changeAmount(f, 300, 0, [50]));
        await expectBalances(f, [150, 150], 2, "correction");
        await expect(refundRoom(f)).resolves.toBe(200);
        const operation = await expectQueued(f, 200);
        expect((await claim(db, operation, 900)).outcome).toBe("claimed");
        expect(
          (await signed(f, "refund", refundId(), "succeeded", 200, operation))
            .outcome,
        ).toBe("applied");
        await expectBalances(f, [50, 50], 3, "refund");
        await expect(refundRoom(f)).resolves.toBe(0);
        await expectRefused(f, 101);
        await expectRefused(f, 100);
      }));

    it("accepts the last 100 cents after an increase when they were collected", () =>
      inTx(db, async () => {
        const f = await postedGift(150);
        await changeAmount(f, 200, 0, [-50]);
        await expectBalances(f, [100, 100], 2, "correction");
        await changeAmount(f, 300, 1, [-50, 50]);
        await expectBalances(f, [150, 150], 3, "correction");
        expect(
          (await signed(f, "refund", refundId(), "succeeded", 200)).outcome,
        ).toBe("applied");
        await expectBalances(f, [50, 50], 4, "refund");
        await expect(refundRoom(f)).resolves.toBe(100);
        await expectRefused(f, 101);
        await expectQueued(f, 100);
      }));

    it("limits the next refund to the corrected gift after a decrease", () =>
      inTx(db, async () => {
        const f = await postedGift(150);
        await changeAmount(f, 200, 0, [-50]);
        expect(
          (await signed(f, "refund", refundId(), "succeeded", 100)).outcome,
        ).toBe("applied");
        await expectBalances(f, [50, 50], 3, "refund");
        await expect(refundRoom(f)).resolves.toBe(100);
        await expectRefused(f, 101);
        await expectQueued(f, 100);
      }));

    it("keeps the residual on a single doubled line after refunding the original payment", () =>
      inTx(db, async () => {
        const f = await fixture([10_000]);
        await setPolicy(f.admin, "one_approver");
        await beforeOnlinePaymentLimit(db, () =>
          changeAmount(f, 20_000, 0, [10_000]),
        );
        expect(
          (await signed(f, "refund", refundId(), "succeeded", 10_000)).outcome,
        ).toBe("applied");
        await expectBalances(f, [10_000], 3, "refund");
      }));

    it("preserves the untouched corrected allocation when a staff refund names one line", () =>
      inTx(db, async () => {
        const f = await postedGift(100);
        await beforeOnlinePaymentLimit(db, () => changeAmount(f, 300, 0, [50]));

        const r = await refund(f.admin, f.gift, 100, randomUUID(), {
          [readText(f.ids[1])]: 100,
        });

        expect(r.ok, r.message).toBe(true);
        const op = readText(readCommand(r.rows[0]).id);
        expect((await claim(db, op, 900)).outcome).toBe("claimed");
        expect(
          (await signed(f, "refund", refundId(), "succeeded", 100, op)).outcome,
        ).toBe("applied");
        await expectBalances(f, [150, 50], 3, "refund");
      }));

    it("keeps corrected balances and receipt lines together after a dispute reversal", () =>
      inTx(db, async () => {
        const f = await postedGift(100);
        await beforeOnlinePaymentLimit(db, () => changeAmount(f, 300, 0, [50]));
        expect(
          (
            await signed(
              f,
              "dispute",
              `du_${randomUUID().replaceAll("-", "")}`,
              "lost",
              200,
            )
          ).outcome,
        ).toBe("applied");
        await expectBalances(f, [50, 50], 3, "dispute");
      }));

    it("reinstates the failed refund on the two increased allocations", () =>
      inTx(db, async () => {
        const f = await postedGift(100);
        await beforeOnlinePaymentLimit(db, () => changeAmount(f, 300, 0, [50]));
        const ref = refundId();
        expect((await signed(f, "refund", ref, "succeeded", 200)).outcome).toBe(
          "applied",
        );
        await expectBalances(f, [50, 50], 3, "refund");
        expect((await signed(f, "refund", ref, "failed", 200)).outcome).toBe(
          "applied",
        );
        await expectBalances(f, [150, 150], 4, "refund");
        await expect(refundRoom(f)).resolves.toBe(200);
        await expectRefused(f, 201);
        await expectQueued(f, 200);
      }));
  });

  it("corrects the designated amount using the remaining covered fee", () =>
    inTx(db, async () => {
      const f = await fixture([10_000, 1000], true);
      await setPolicy(f.admin, "one_approver");
      expect(
        (
          await signed(
            f,
            "refund",
            `re_${randomUUID().replaceAll("-", "")}`,
            "succeeded",
            2200,
          )
        ).outcome,
      ).toBe("applied");

      const balances = async () =>
        (
          await db.query(
            "select cents::int from private.posted_refundable_balances($1,$2) order by line_number",
            [f.A.tenant, f.gift],
          )
        ).rows.map((row) => readRow(row).cents);

      await expect(balances()).resolves.toEqual([8000, 800]);

      const correctTotal = (amountCents: number, rev: number) =>
        asCaller(
          db,
          f.admin,
          "select public.correct_posted_gift($1,$2,$3,'amount_correction',$4,'Correct total',true) r",
          [f.gift, rev, randomUUID(), { amountCents }],
        );

      const lower = await correctTotal(8000, await giftRevision(f));
      expect(lower.ok, lower.message).toBe(true);
      await expect(balances()).resolves.toEqual([7200, 800]);

      const r = await correctTotal(8500, await giftRevision(f));
      expect(r.ok, r.message).toBe(true);
      await expect(balances()).resolves.toEqual([7700, 800]);
      expect(
        (
          await db.query(
            "select total_amount_cents::int as cents from public.gift_receipt_facts where tenant_id=$1 and posted_gift_id=$2 order by facts_version desc limit 1",
            [f.A.tenant, f.gift],
          )
        ).rows,
      ).toEqual([{ cents: 8500 }]);
      const rev = await giftRevision(f);
      expect((await correctTotal(800, rev)).code).toBe("22023");
      expect((await correctTotal(801, rev)).ok).toBe(true);
      await expect(balances()).resolves.toEqual([1, 800]);
    }));

  it("attributes the positive residual to the corrected lines after a full original dispute loss", () =>
    inTx(db, async () => {
      const f = await fixture();
      await setPolicy(f.admin, "one_approver");

      const change = await beforeOnlinePaymentLimit(db, () =>
        asCaller(
          db,
          f.admin,
          "select public.correct_posted_gift($1,0,$2,'amount_correction',$3,'Updated amount',true) r",
          [f.gift, randomUUID(), { amountCents: 12_000 }],
        ),
      );

      expect(change.ok, change.message).toBe(true);
      await signed(
        f,
        "dispute",
        `du_${randomUUID().replaceAll("-", "")}`,
        "lost",
        10_000,
      );

      const rows = await db.query(
        "select effective_amount_cents::int cents from private.posted_gift_current_lines where posted_gift_id=$1 order by line_number",
        [f.gift],
      );

      expect(rows.rows).toEqual([{ cents: 1200 }, { cents: 800 }]);
    }));

  const batchItem = (
    who: Staff,
    gift: string,
    key: string,
    action: string,
    proposal: JsonObject,
  ) =>
    asCaller(
      db,
      who,
      "select public.apply_posted_gift_item($1,$2,$3,$4,0,$5,true) r",
      [gift, key, action, proposal, "Confirmed batch item"],
    );

  it("gives each batch item one effect across retries, authority changes and independent approval", () =>
    inTx(db, async () => {
      const f = await fixture();
      const key = randomUUID();
      await enable(f.A.tenant);
      await setPolicy(f.admin, "separation_of_duties");

      const pending = await batchItem(f.admin, f.gift, key, "refund", {
        amountCents: 900,
      });

      expect(pending.ok, pending.message).toBe(true);
      expect(readCommand(pending.rows[0]).status).toBe("pending");
      await setPolicy(f.admin, "one_approver");
      expect(
        readRow(
          (
            await batchItem(f.admin, f.gift, key, "refund", {
              amountCents: 900,
            })
          ).rows[0],
        ).r,
      ).toEqual(readRow(pending.rows[0]).r);
      expect(
        (await batchItem(f.admin, f.gift, key, "refund", { amountCents: 901 }))
          .code,
      ).toBe("23505");
      const ask = readText(readCommand(pending.rows[0]).id);

      const decide = (who: Staff) =>
        asCaller(
          db,
          who,
          "select public.decide_contribution_change_request($1,'approve',$2,true) r",
          [ask, "Verified collection"],
        );

      expect((await decide(f.admin)).code).toBe("42501");
      expect((await decide(f.other)).ok).toBe(true);
      expect((await decide(f.other)).ok).toBe(true);
      const key2 = randomUUID();

      const direct = await batchItem(
        f.admin,
        f.gift,
        key2,
        "amount_correction",
        {
          amountCents: 9500,
        },
      );

      expect(direct.code).toBe("55000");
      expect(
        (
          await batchItem(f.foreign, f.gift, key2, "refund", {
            amountCents: 200,
          })
        ).code,
      ).toBe("P0002");

      const queued = await batchItem(f.admin, f.gift, key2, "refund", {
        amountCents: 200,
      });

      expect(readCommand(queued.rows[0]).status).toBe("queued");
      expect(
        (await batchItem(f.admin, f.gift, key2, "refund", { amountCents: 200 }))
          .rows,
      ).toEqual(queued.rows);
      expect(
        readInteger(
          readRow(
            (
              await db.query(
                "select count(*)::int n from private.posted_refund_reservations where posted_gift_id=$1",
                [f.gift],
              )
            ).rows[0],
          ).n,
        ),
      ).toBe(2);
      await db.query(
        "update authz.memberships set is_active=false where id=$1",
        [f.admin.assignment],
      );
      expect(
        (await batchItem(f.admin, f.gift, key2, "refund", { amountCents: 200 }))
          .ok,
      ).toBe(false);
    }));

  it.each([
    ["restricted", "parked", "held"],
    ["restricted", "dead_letter", "held"],
    ["restricted", "dead_letter", "released"],
    ["disconnected", "parked", "held"],
  ] as const)(
    "matches the manual refund retry offer and write on a %s binding (%s, %s reservation)",
    (binding, state, reservation) =>
      inTx(db, async () => {
        const f = await fixture();
        await enable(f.A.tenant);
        await setPolicy(f.admin, "one_approver");
        const requested = await refund(f.admin, f.gift, 1000);
        expect(requested.ok, requested.message).toBe(true);
        const id = readText(readCommand(requested.rows[0]).id);
        await replica(
          db,
          "update public.donation_saga_outbox set max_attempts=1 where id=$1",
          [id],
        );
        const sent = await claim(db, id, 900);
        expect(sent.outcome).toBe("claimed");

        async function reportFailure() {
          await expect(
            report(db, id, Number(sent.attempt), {
              result: state === "parked" ? "unknown" : "not_performed",
              retry_delay_seconds: 30,
            }),
          ).resolves.toMatchObject({ outcome: state });
        }

        await (state === "dead_letter" && reservation === "held"
          ? replica(
              db,
              "update public.donation_saga_outbox set status='dead_letter',lease_expires_at=null where tenant_id=$1 and id=$2 and status='sending'",
              [f.A.tenant, id],
            )
          : reportFailure());

        const changed = await db.query(
          `update public.payment_account_bindings set status=$3,
         restricted_at=case when $3='restricted' then now() end,
         disconnected_at=case when $3='disconnected' then now() end
         where tenant_id=$1 and id=$2`,
          [f.A.tenant, f.A.binding, binding],
        );

        expect(changed.rowCount).toBe(1);

        const queue = await asCaller(
          db,
          f.admin,
          "select public.parked_provider_work(null,null,50) r",
          [],
        );

        expect(queue.ok, queue.message).toBe(true);

        const entry = parkedItem(queue.rows[0], id);

        expect(entry).toMatchObject({ requestKind: "refund", state });
        const allowed = binding === "restricted" && reservation === "held";
        expect.soft(readRow(entry).refundCanRetry).toBe(allowed);

        const decision = await asCaller(
          db,
          f.admin,
          "select public.resolve_parked_provider_work('operation',$1,$2,'retry','Reviewed the parked refund',true,null,null) r",
          [id, parkedGeneration(entry)],
        );

        function checkRefused() {
          expect(decision).toMatchObject({
            ok: false,
            code: "55000",
            ...(binding === "disconnected"
              ? { hint: "PARKED_BINDING_INACTIVE" }
              : { message: "Refund is no longer reserved for a send" }),
          });
        }

        function checkRetried() {
          expect(decision.ok, decision.message).toBe(true);
          expect(readRow(decision.rows[0]).r).toMatchObject({
            outcome: "retried",
            replayed: false,
          });
        }

        if (allowed) {
          checkRetried();
        } else {
          checkRefused();
        }

        expect(
          (
            await db.query(
              `select o.status,r.state as reservation,
        (select count(*)::int from public.payment_repair_cases c where c.tenant_id=o.tenant_id and c.operation_id=o.id and c.resolved_at is null) as open_cases
        from public.donation_saga_outbox o join private.posted_refund_reservations r on r.tenant_id=o.tenant_id and r.operation_id=o.id
        where o.tenant_id=$1 and o.id=$2`,
              [f.A.tenant, id],
            )
          ).rows,
        ).toEqual([
          {
            status: allowed ? "retry_wait" : state,
            reservation,
            open_cases: !allowed && state === "parked" ? 1 : 0,
          },
        ]);
      }),
  );

  it("checks a parked refund after the window and releases it only with provider proof and authority", () =>
    inTx(db, async () => {
      const f = await fixture();
      await enable(f.A.tenant);
      await setPolicy(f.admin, "one_approver");

      const first = readText(
        readCommand((await refund(f.admin, f.gift, 7000)).rows[0]).id,
      );

      let sent = await claim(db, first, 900);
      await report(db, first, Number(sent.attempt), {
        result: "refused",
        error_code: "declined",
      });

      const next = readText(
        readCommand((await refund(f.admin, f.gift, 10_000)).rows[0]).id,
      );

      sent = await claim(db, next, 900);
      await report(db, next, Number(sent.attempt), {
        result: "unknown",
        retry_delay_seconds: 30,
      });
      await makeDue(db, next);
      await windowEndsIn(db, next, -1);
      await expect(claim(db, next, 900)).resolves.toMatchObject({
        outcome: "parked",
      });
      expect(
        (
          await db.query(
            "select id from public.money_due_work(null) where id=$1 and kind='refund_operation'",
            [next],
          )
        ).rowCount,
      ).toBe(1);

      const queue = await asCaller(
        db,
        f.admin,
        "select public.parked_provider_work(null,null,50) r",
        [],
      );

      const parked = parkedItem(queue.rows[0], next);

      expect(parked).toMatchObject({
        requestKind: "refund",
        refundCanRetry: false,
        refundCanAbandon: false,
      });
      expect(readRow(parked).evidenceEventId).toBeUndefined();
      expect((await refund(f.other, f.gift, 1)).code).toBe("22023");
      expect(
        (await abandon(f.admin, next, parkedGeneration(parked))).message,
      ).toBe("Nonperformance proof required");
      const fake = createStripeProviderFake();
      fake.script(refundPage([]));
      await runWorker(db, next, fake);
      expect(fake.requests()).toMatchObject([
        { method: "GET", account: f.A.account, key: undefined },
      ]);
      const item = await queuedRefund(f, next);
      expect(item).toMatchObject({
        refundCheck: "absent",
        refundCanRetry: false,
        refundCanAbandon: true,
      });
      const stored = await evidence(next);
      expect(stored).toMatchObject({
        state: "held",
        proof: {
          complete: true,
          count: 0,
          account: f.A.account,
          payment_intent: f.pi,
        },
        after_window: true,
      });
      const reader = await staff(db, f.A, "finance");
      expect((await abandon(reader, next, parkedGeneration(item))).code).toBe(
        "42501",
      );
      expect(
        (await abandon(f.foreign, next, parkedGeneration(item))).code,
      ).toBe("P0002");
      expect(
        (
          await abandon(f.admin, next, parkedGeneration(item), {
            "x-asym-tenant": f.B.tenant,
            "x-asym-assignment": f.admin.assignment,
          })
        ).ok,
      ).toBe(false);
      await db.query(
        "update private.posted_refund_reservations set read_started_at=now()-interval '2 days',read_answer=jsonb_set(read_answer,'{observed_at}',to_jsonb(now()-interval '2 days')) where operation_id=$1",
        [next],
      );
      expect(
        (await abandon(f.admin, next, parkedGeneration(item))).message,
      ).toBe("Nonperformance proof required");
      expect(readRow(await queuedRefund(f, next)).refundCanAbandon).toBe(false);
      await db.query(
        "update private.posted_refund_reservations set read_started_at=clock_timestamp(),read_answer=jsonb_set(read_answer,'{observed_at}',to_jsonb(clock_timestamp())),read_after=now()-interval '1 hour' where operation_id=$1",
        [next],
      );
      expect((await abandon(f.admin, next, parkedGeneration(item))).ok).toBe(
        false,
      );
      fake.script(refundPage([]));
      await runWorker(db, next, fake);
      const ready = await queuedRefund(f, next);
      expect(
        (await abandon(f.admin, next, parkedGeneration(ready))).rows[0]?.r,
      ).toMatchObject({ outcome: "abandoned" });
      expect(readRow(await evidence(next)).state).toBe("released");

      const fresh = readText(
        readCommand((await refund(f.other, f.gift, 10_000)).rows[0]).id,
      );

      expect(fresh).not.toBe(next);
      fake.script(
        answer({ status: 200, body: providerRefund(f, fresh, 10_000) }),
      );
      await runWorker(db, fresh, fake);
      expect(fake.requests().at(-1)).toMatchObject({
        method: "POST",
        account: f.A.account,
        key: `gift:${f.intake.donationId}:refund:${fresh}`,
      });
      expect(readRow(await evidence(fresh)).status).toBe("linked");
    }));

  const abandon = (
    who: Staff,
    id: string,
    generation: number,
    headers?: Record<string, string>,
  ) =>
    asCaller(
      db,
      who,
      "select public.resolve_parked_provider_work('operation',$1,$2,'abandon','Reviewed refund listing',true) r",
      [id, generation],
      headers,
    );

  const providerRefund = (
    f: PostedFixture,
    operation: string | null,
    amount = 7000,
  ) => ({
    object: "refund",
    id: `re_${randomUUID().replaceAll("-", "")}`,
    amount,
    currency: "usd",
    status: "succeeded",
    payment_intent: f.pi,
    metadata: operation
      ? { asym_operation: operation, asym_intake: f.intake.donationId }
      : {},
  });

  async function parkRefund(f: PostedFixture, amount = 7000) {
    await enable(f.A.tenant);
    await setPolicy(f.admin, "one_approver");

    const id = readText(
      readCommand((await refund(f.admin, f.gift, amount)).rows[0]).id,
    );

    const sent = await claim(db, id, 900);
    await report(db, id, Number(sent.attempt), {
      result: "unknown",
      retry_delay_seconds: 30,
    });
    await makeDue(db, id);
    await windowEndsIn(db, id, -1);
    await expect(claim(db, id, 900)).resolves.toMatchObject({
      outcome: "parked",
    });

    return id;
  }

  const readDue = (id: string) =>
    db.query(
      "update private.posted_refund_reservations set read_after=clock_timestamp()-interval '1 second' where operation_id=$1",
      [id],
    );

  async function booked(f: PostedFixture) {
    const row = await db.query(
      `select d.refund_amount::int refunded,
       (select array_agg(amount_delta_cents::int order by amount_delta_cents) from public.posted_gift_entries where posted_gift_id=$2 and entry_kind='refund_reversal') entries,
       (select array_agg(total_amount_cents::int order by facts_version) from public.gift_receipt_facts where posted_gift_id=$2) facts,
       (select count(*)::int from private.gift_refunds where donation_id=d.id and state='confirmed' and posted) confirmed
       from public.donations d where d.id=$1`,
      [f.intake.donationId, f.gift],
    );

    return readRows(row.rows)[0];
  }

  const once = {
    refunded: 7000,
    entries: [-4200, -2800],
    facts: [10_000, 3000],
    confirmed: 1,
  };

  it.each(["read first", "event first"])(
    "books a marked page-two refund once across both channels: %s",
    (order) =>
      inTx(db, async () => {
        const f = await fixture();
        const id = await parkRefund(f);

        const second = await fixture([9800, 2700]);
        const other = await parkRefund(second, 1100);

        const fake = createStripeProviderFake();
        const mark = providerRefund(f, id);

        const first = providerRefund(f, null, 1800);
        fake.script(refundPage([first], true), refundPage([mark]));

        const deliverEvent = () =>
          signed(f, "refund", mark.id, "succeeded", 7000, id);

        async function deliverBeforeReport() {
          await deliverEvent();
          await expect(booked(f)).resolves.toEqual(once);
        }

        const worker = await runWorker(db, id, fake, {
          beforeReport: async () => {
            if (order === "event first") {
              await deliverBeforeReport();
            }
          },
        });

        expect(worker.claim).toMatchObject({
          error: null,
          data: { outcome: "refund_read", operation_id: id },
        });
        const pages = fake.requests();
        expect(pages).toHaveLength(2);

        for (const page of pages) {
          expect(page).toMatchObject({
            method: "GET",
            account: f.A.account,
            key: undefined,
          });
          expect(
            new URL(page.path, "https://example.test").searchParams.get(
              "payment_intent",
            ),
          ).toBe(f.pi);
        }

        expect(pages[1]?.path).toContain(`starting_after=${first.id}`);

        async function checkAdoption() {
          expect(worker).toMatchObject({ report: { error: null } });
          await expect(evidence(id)).resolves.toMatchObject({
            proof: { count: 2, complete: true, refund: { id: mark.id } },
          });
          await expect(queuedRefund(f, id)).resolves.toMatchObject({
            refundCheck: "adopted",
            refundCanRetry: false,
            refundCanAbandon: false,
          });
        }

        if (order === "read first") {
          await checkAdoption();
        }

        await expect(booked(f)).resolves.toEqual(once);
        await deliverEvent();
        await deliverEvent();
        await runWorker(db, id, fake);
        expect(fake.requests()).toHaveLength(2);
        await expect(booked(f)).resolves.toEqual(once);
        await expect(evidence(id)).resolves.toMatchObject({
          state: "confirmed",
          status: "linked",
          provider_object_id: mark.id,
        });
        await expect(evidence(other)).resolves.toMatchObject({
          state: "held",
          status: "parked",
          proof: null,
        });
        await expect(booked(second)).resolves.toMatchObject({
          refunded: 0,
          facts: [12_500],
          confirmed: 0,
        });
        expect(
          (
            await db.query(
              "select resolution,resolution_details from public.payment_repair_cases where operation_id=$1",
              [id],
            )
          ).rows,
        ).toMatchObject([
          {
            resolution: "provider_linked",
            resolution_details: { refund_id: mark.id },
          },
        ]);
      }),
  );

  it("recovers the actual lost fake POST after the provider has forgotten its key", () =>
    inTx(db, async () => {
      const f = await fixture();
      await enable(f.A.tenant);
      await setPolicy(f.admin, "one_approver");

      const id = readText(
        readCommand((await refund(f.admin, f.gift, 7000)).rows[0]).id,
      );

      const fake = createStripeProviderFake();
      fake.script(loseAfterActing());
      await runWorker(db, id, fake);
      await expect(evidence(id)).resolves.toMatchObject({
        status: "retry_wait",
        state: "held",
      });
      fake.advanceMs(25 * 3_600_000);
      await windowEndsIn(db, id, -1);
      await makeDue(db, id);
      await runWorker(db, id, fake);
      await runWorker(db, id, fake);
      expect(fake.requests().map((r) => r.method)).toEqual(["POST", "GET"]);
      await expect(booked(f)).resolves.toEqual(once);
      await expect(evidence(id)).resolves.toMatchObject({
        state: "confirmed",
        status: "linked",
        proof: { count: 1, complete: true },
      });
    }));

  async function retryOutside(f: PostedFixture, eventId: string, room: number) {
    await db.query(
      "update public.stripe_connect_events set next_attempt_at=now()-interval '1 second' where id=$1",
      [eventId],
    );

    const job = readRow(
      await machine("select public.claim_deferred_refund($1) r", [eventId]),
    );

    await expect(refundRoom(f)).resolves.toBe(room);
    await expect(
      machine("select public.reduce_deferred_refund($1,$2) r", [
        eventId,
        job.attempt,
      ]),
    ).resolves.toMatchObject({ outcome: "applied" });
  }

  async function committed<T>(run: () => Promise<T>) {
    await db.query("begin");

    try {
      const result = await run();
      await db.query("commit");

      return result;
    } catch (error) {
      await db.query("rollback");
      throw error;
    }
  }

  type Outside = ReturnType<typeof providerRefund>;

  async function releaseRead(f: PostedFixture, id: string, count: number) {
    const item = await committed(() => queuedRefund(f, id));
    expect(readRow(item).refundCanAbandon).toBe(true);

    const decision = await committed(() =>
      abandon(f.admin, id, parkedGeneration(item)),
    );

    expect(decision.ok, decision.message).toBe(true);
    await expect(evidence(id)).resolves.toMatchObject({
      state: "released",
      status: "abandoned",
      provider_object_id: null,
      proof: { complete: true, count },
    });
  }

  async function releaseAfterRead(
    f: PostedFixture,
    id: string,
    items: Outside[],
  ) {
    const fake = createStripeProviderFake();
    fake.script(refundPage(items));
    const worker = await committed(() => runWorker(db, id, fake));
    expect(worker.claim).toMatchObject({
      error: null,
      data: { outcome: "refund_read", operation_id: id },
    });
    expect(fake.requests().map((r) => r.method)).toEqual(["GET"]);

    await releaseRead(f, id, items.length);
  }

  async function releaseAfterLegacyRead(
    f: PostedFixture,
    id: string,
    observed: Outside & { created: number },
  ) {
    const read = await committed(() => claim(db, id, 900));
    expect(read.outcome).toBe("refund_read");
    await committed(() =>
      report(db, id, Number(read.attempt), {
        result: "refund_read",
        account: f.A.account,
        payment_intent: f.pi,
        complete: true,
        refunds: [observed],
      }),
    );
    await releaseRead(f, id, 1);
  }

  async function panelRefund(f: PostedFixture, amountCents: number) {
    const read = await committed(() =>
      asCaller(
        db,
        f.admin,
        "select public.read_contribution_change_approvals($1,false) r",
        [f.gift],
      ),
    );

    expect(read.ok, read.message).toBe(true);
    const { canRefund, directActions, revision } = readCommand(read.rows[0]);
    expect(canRefund).toBe(true);
    expect(directActions).toContain("refund");

    return await committed(() =>
      asCaller(
        db,
        f.admin,
        "select public.apply_posted_gift_item($1,$2,'refund',$3,$4,'Reviewed refund',true) r",
        [f.gift, randomUUID(), { amountCents }, revision],
      ),
    );
  }

  async function checkLimit(f: PostedFixture, room: number, excess: number) {
    const before = await refundWrites(f);
    expect.soft(await refundRoom(f)).toBe(room);
    await expect(panelRefund(f, excess)).resolves.toMatchObject({
      ok: false,
      code: "22023",
    });
    await expect(refundWrites(f)).resolves.toEqual(before);
    expect(readCommand((await panelRefund(f, room)).rows[0]).status).toBe(
      "queued",
    );
    await expect(refundRoom(f)).resolves.toBe(0);
  }

  async function deliver(
    f: PostedFixture,
    type: string,
    object: JsonObject,
    created?: number,
  ) {
    const event = await committed(() =>
      storeEvent(db, f.A, {
        type,
        created,
        payload: (base) => ({ ...base, data: { object } }),
      }),
    );

    return event.id;
  }

  async function deferRefund(event: string, leaseAttempt?: number) {
    const lease =
      leaseAttempt ??
      Number((await committed(() => claimEvent(db, event))).attempt);

    await committed(() =>
      machine("select public.defer_payment_event($1,$2) r", [event, lease]),
    );
  }

  async function reduceRefund(event: string) {
    await db.query(
      "update public.stripe_connect_events set next_attempt_at=clock_timestamp()-interval '1 second' where id=$1",
      [event],
    );

    const job = readRow(
      await committed(() =>
        machine("select public.claim_deferred_refund($1) r", [event]),
      ),
    );

    expect(job.claimed).toBe(true);

    const result = readDeferredOutcome(
      await committed(() =>
        machine("select public.reduce_deferred_refund($1,$2) r", [
          event,
          job.attempt,
        ]),
      ),
    );

    return result.outcome;
  }

  it.each(["received", "processing", "failed", "deferred"])(
    "protects a stored dashboard success during %s delivery",
    async (stage) => {
      const f = await committed(() => fixture());
      const id = await committed(() => parkRefund(f));

      const outside = providerRefund(f, null);
      const event = await deliver(f, "refund.created", outside);

      if (stage !== "received") {
        const lease = await committed(() => claimEvent(db, event));

        if (stage === "failed") {
          await committed(() =>
            machine(
              "select public.record_provider_event_failure($1,$2,'apply_failed','interrupted',true,60) r",
              [event, lease.attempt],
            ),
          );
        }

        if (stage === "deferred") {
          await deferRefund(event, Number(lease.attempt));
        }
      }

      expect(
        readRow(
          (
            await db.query(
              "select processing_status from public.stripe_connect_events where id=$1",
              [event],
            )
          ).rows[0],
        ).processing_status,
      ).toBe(stage);
      await expect(refundRoom(f)).resolves.toBe(3000);
      expect((await panelRefund(f, 4000)).code).toBe("22023");
      await releaseAfterRead(f, id, [outside]);
      await expect(booked(f)).resolves.toMatchObject({
        refunded: 0,
        entries: null,
      });
      await checkLimit(f, 3000, 4000);
    },
  );

  it.each(["pending", "succeeded"])(
    "books an earlier %s dashboard ID independently of an equal later send",
    async (status) => {
      const f = await committed(() => fixture());
      const op = await committed(() => parkRefund(f, 4000));

      const ref = providerRefund(f, null, 4000);
      const first = { ...ref, status };

      const early = await deliver(f, "refund.created", first);
      await deferRefund(early);
      await expect(reduceRefund(early)).resolves.toBe("waiting_for_evidence");
      await releaseAfterRead(f, op, [first]);
      const next = await panelRefund(f, 4000);
      expect(next.ok, next.message).toBe(true);

      const id = readText(readCommand(next.rows[0]).id);
      const lease = await committed(() => claim(db, id, 900));

      expect(lease.outcome).toBe("claimed");
      const late = await deliver(f, "refund.updated", ref);
      await deferRefund(late);

      const order = await db.query(
        `select a.received_at<o.created_at and o.created_at<=o.first_sent_at and o.first_sent_at<b.received_at as ordered
         from public.stripe_connect_events a,public.donation_saga_outbox o,public.stripe_connect_events b
         where a.id=$1 and o.id=$2 and b.id=$3`,
        [early, id, late],
      );

      expect(readRow(order.rows[0]).ordered).toBe(true);
      await checkLimit(f, 2000, 3000);
      await expect(reduceRefund(late)).resolves.toBe("applied");
      await expect(reduceRefund(early)).resolves.toBe("applied");
      await expect(booked(f)).resolves.toEqual({
        refunded: 4000,
        entries: [-2400, -1600],
        facts: [10_000, 6000],
        confirmed: 1,
      });
      await expect(evidence(id)).resolves.toMatchObject({
        state: "held",
        provider_object_id: null,
      });
      await expect(refundRoom(f)).resolves.toBe(0);
    },
  );

  async function waitingRefund(f: PostedFixture, ref: Outside, time: number) {
    const event = await deliver(
      f,
      ref.status === "failed" ? "refund.failed" : "refund.created",
      ref,
      time,
    );

    await deferRefund(event);
    await expect(reduceRefund(event)).resolves.toBe("waiting_for_evidence");

    return event;
  }

  it.each(["failure first", "replacement first", "older booked"])(
    "settles competing dashboard successes once with the %s",
    async (order) => {
      const f = await committed(() => fixture());
      const op = await committed(() => parkRefund(f));

      const a = providerRefund(f, null);
      const b = providerRefund(f, null);
      const failed = { ...a, status: "failed" };

      const old = await waitingRefund(f, a, 1_700_000_000);
      const replacement = await waitingRefund(f, b, 1_700_000_120);
      const failure = await waitingRefund(f, failed, 1_700_000_060);
      await releaseAfterRead(f, op, [failed, b]);
      await expect(refundRoom(f)).resolves.toBe(0);

      async function applyOlder() {
        await expect(reduceRefund(old)).resolves.toBe("applied");
      }

      async function applyFailure() {
        await expect(reduceRefund(failure)).resolves.toBe("applied");
      }

      async function bookOlderFirst() {
        await applyOlder();
        await expect(booked(f)).resolves.toEqual(once);
      }

      async function retryReplacement() {
        await expect(refundRoom(f)).resolves.toBe(3000);
        await expect(reduceRefund(replacement)).resolves.toBe("applied");
      }

      if (order === "older booked") {
        await bookOlderFirst();
      }

      if (order === "failure first") {
        await applyFailure();
      }

      const outcome = await reduceRefund(replacement);

      if (order !== "failure first") {
        await applyFailure();
      }

      if (order !== "older booked") {
        await applyOlder();
      }

      if (outcome === "waiting_for_evidence") {
        await retryReplacement();
      }

      await expect(booked(f)).resolves.toEqual(
        order === "older booked"
          ? {
              ...once,
              entries: [-4200, -4200, -2800, -2800],
              facts: [10_000, 3000, 10_000, 3000],
            }
          : once,
      );
      const versions = await booked(f);

      for (const ref of [a, b, failed]) {
        const duplicate = await committed(() =>
          signed(f, "refund", ref.id, ref.status, ref.amount),
        );

        expect(duplicate.outcome).toBe("applied");
      }

      await expect(booked(f)).resolves.toEqual(versions);

      const lines = await db.query(
        `select posted_gift_line_id,amount_delta_cents::int cents from public.posted_gift_entries
         where posted_gift_id=$1 and amount_delta_cents>0 order by cents desc`,
        [f.gift],
      );

      expect(lines.rows).toEqual(
        order === "older booked"
          ? [
              { posted_gift_line_id: f.ids[0], cents: 4200 },
              { posted_gift_line_id: f.ids[1], cents: 2800 },
            ]
          : [],
      );
      await checkLimit(f, 3000, 3001);
    },
  );

  it.each(["truncated", "missing list", "complete", "corrected total"])(
    "reconciles a signed dashboard charge without booking its total: %s",
    async (mode) => {
      const f = await committed(() => fixture());
      const op = await committed(() => parkRefund(f, 3000));

      const a = providerRefund(f, null, 3000);
      const b = providerRefund(f, null, 4000);

      const full = mode === "complete";
      const absent = mode === "missing list";

      const charge = {
        id: `ch_${randomUUID().replaceAll("-", "")}`,
        object: "charge",
        currency: "usd",
        payment_intent: f.pi,
        amount_refunded: 7000,
        refunds: absent
          ? undefined
          : { data: full ? [a, b] : [a], has_more: !full },
      };

      const snapshot = () =>
        deliver(f, "charge.refunded", charge, 1_700_000_000);

      const event = await snapshot();
      await deferRefund(event);
      await expect(reduceRefund(event)).resolves.toBe("waiting_for_evidence");
      await releaseAfterRead(f, op, [a, b]);
      const duplicate = await snapshot();
      expect.soft(await refundRoom(f)).toBe(3000);
      await expect(reduceRefund(event)).resolves.toBe(
        full ? "applied" : "waiting_for_evidence",
      );

      const partial = absent
        ? { refunded: 0, confirmed: 0 }
        : { refunded: 3000, confirmed: 1 };

      await expect(booked(f)).resolves.toMatchObject(
        full ? { refunded: 7000, confirmed: 2 } : partial,
      );

      async function applyCorrectedTotal() {
        const corrected = await deliver(
          f,
          "charge.refunded",
          {
            ...charge,
            amount_refunded: 3000,
            refunds: { data: [a], has_more: false },
          },
          Math.floor(Date.now() / 1000) + 10,
        );

        await deferRefund(corrected);
        await expect(reduceRefund(corrected)).resolves.toBe("applied");
        await expect(refundRoom(f)).resolves.toBe(7000);
      }

      if (mode === "corrected total") {
        await applyCorrectedTotal();

        return;
      }

      await checkLimit(f, 3000, 4000);

      const settle = async (ref: Outside, status: string) => {
        const result = await committed(() =>
          signed(f, "refund", ref.id, status, ref.amount),
        );

        expect(result.outcome).toBe("applied");
      };

      if (absent) {
        await settle(a, "succeeded");
      }

      await settle(b, "succeeded");
      await deferRefund(duplicate);
      await expect(reduceRefund(duplicate)).resolves.toBe(
        full ? "applied" : "waiting_for_evidence",
      );
      await expect(booked(f)).resolves.toEqual({
        refunded: 7000,
        entries: [-2400, -1800, -1600, -1200],
        confirmed: 2,
        facts: [10_000, full ? 6000 : 7000, 3000],
      });
      await expect(refundRoom(f)).resolves.toBe(0);
      await settle(b, "failed");
      await settle(b, "succeeded");
      await expect(refundRoom(f)).resolves.toBe(4000);
      await settle(a, "failed");
      await expect(refundRoom(f)).resolves.toBe(7000);
      await expect(booked(f)).resolves.toMatchObject({
        refunded: 0,
        confirmed: 0,
        facts: [10_000, full ? 6000 : 7000, 3000, 7000, 10_000],
      });
    },
  );

  function chargeTimeline(f: PostedFixture) {
    const charge = `ch_${randomUUID().replaceAll("-", "")}`;
    const start = Math.floor(Date.now() / 1000) - 1000;

    const member = (
      amount: number,
      second: number,
      op: string | null = null,
    ) => ({
      ...providerRefund(f, op, amount),
      charge,
      created: start + second,
      livemode: false,
    });

    const chargeTotal = (total: number) => ({
      id: charge,
      object: "charge",
      payment_intent: f.pi,
      currency: "usd",
      livemode: false,
      amount: 10_000,
      amount_refunded: total,
    });

    const page = (data: Outside[], total = 7000, more = true) => ({
      ...chargeTotal(total),
      refunds: { data, has_more: more },
    });

    const store = (type: string, object: JsonObject, second: number) =>
      deliver(f, type, object, start + second);

    const apply = async (type: string, object: JsonObject, second: number) => {
      const event = await store(type, object, second);
      await deferRefund(event);
      await expect(reduceRefund(event)).resolves.toBe("applied");

      return event;
    };

    const unresolvedTotal = async (total: number, second: number) => {
      const event = await store("charge.refunded", chargeTotal(total), second);
      await deferRefund(event);
      await expect(reduceRefund(event)).resolves.toBe("waiting_for_evidence");
    };

    return { member, page, store, apply, unresolvedTotal };
  }

  async function refundLines(f: PostedFixture, id: string) {
    const result = await db.query(
      `select posted_gift_line_id as line, entry_kind as kind, amount_delta_cents::int as cents
         from public.posted_gift_entries
        where posted_gift_id=$1 and source_key=$2||'/'||posted_gift_line_id::text
        order by array_position($3::uuid[],posted_gift_line_id), amount_delta_cents`,
      [f.gift, id, f.ids],
    );

    return readRows(result.rows);
  }

  async function refuseWithoutWork(f: PostedFixture, amount: number) {
    const before = await refundWrites(f);
    await expect(panelRefund(f, amount)).resolves.toMatchObject({
      ok: false,
      code: "22023",
    });
    await expect(refundWrites(f)).resolves.toEqual(before);
  }

  async function refundableGift() {
    return await committed(async () => {
      const f = await fixture();
      await enable(f.A.tenant);
      await setPolicy(f.admin, "one_approver");

      return f;
    });
  }

  it("AL-3702: a duplicate without a date cannot make a later refund explain an older total", async () => {
    const f = await refundableGift();
    const { member, apply, unresolvedTotal } = chargeTimeline(f);
    const { charge, created, ...ref } = member(4000, 3);

    await unresolvedTotal(4000, 2);
    await apply("refund.updated", { ...ref, charge }, 5);
    await apply("refund.created", { ...ref, created }, 3);
    await expect(refundRoom(f)).resolves.toBe(2000);

    await apply("refund.updated", { ...ref, charge }, 4);
    await expect(booked(f)).resolves.toMatchObject({
      confirmed: 1,
      refunded: 4000,
    });
    await checkLimit(f, 2000, 2001);
  });

  it("AL-3702: a later charge-only confirmation cannot erase a refund's creation time", async () => {
    const f = await refundableGift();
    const { member, apply, unresolvedTotal } = chargeTimeline(f);
    const { charge, created, ...ref } = member(4000, 3);

    await unresolvedTotal(4000, 2);
    await apply("refund.updated", { ...ref, charge }, 4);
    await expect.soft(refundRoom(f)).resolves.toBe(6000);
    await apply("refund.updated", { ...ref, created }, 5);
    await expect.soft(refundRoom(f)).resolves.toBe(2000);
    await apply("refund.updated", { ...ref, charge }, 6);
    await expect(booked(f)).resolves.toMatchObject({
      confirmed: 1,
      refunded: 4000,
    });
    await checkLimit(f, 2000, 2001);
  });

  async function failSparseRefund(f: PostedFixture, ref: Outside) {
    const failure = await deliver(
      f,
      "refund.failed",
      { ...ref, status: "failed" },
      Math.floor(Date.now() / 1000),
    );

    await deferRefund(failure);
    await expect(reduceRefund(failure)).resolves.toBe("applied");
    await expect(booked(f)).resolves.toMatchObject({ refunded: 0 });
  }

  it.each([
    ["a later creation time", 2000, 6000],
    ["another charge", 2000, 6000],
    ["an older worker that discarded charge IDs", 6000, 6000],
    ["a matching charge but no date", 6000, 10_000],
    ["a matching charge and date", 6000, 10_000],
  ] as const)(
    "AL-3702: a sparse refund and a provider read with %s",
    async (conflict, beforeFailure, room) => {
      const f = await committed(() => fixture());
      const op = await committed(() => parkRefund(f, 3000));
      const { member, apply, unresolvedTotal } = chargeTimeline(f);

      const { charge, created, ...ref } = member(
        4000,
        conflict === "a later creation time" ? 3 : 1,
      );

      const observed = {
        ...ref,
        ...(conflict !== "a matching charge but no date" && { created }),
        charge:
          conflict === "another charge"
            ? `ch_${randomUUID().replaceAll("-", "")}`
            : charge,
      };

      await unresolvedTotal(4000, 2);

      await (conflict === "an older worker that discarded charge IDs"
        ? releaseAfterLegacyRead(f, op, { ...ref, created })
        : releaseAfterRead(f, op, [observed]));

      await apply("refund.updated", ref, 5);
      await expect(booked(f)).resolves.toMatchObject({ refunded: 4000 });
      await expect.soft(refundRoom(f)).resolves.toBe(beforeFailure);

      await failSparseRefund(f, ref);
      await checkLimit(f, room, room + 1);
    },
  );

  it.each(["with", "without"] as const)(
    "AL-3702: a complete read can corroborate the single refund it adopted after a sparse success fails (%s a creation time)",
    async (timing) => {
      const f = await committed(() => fixture());
      const op = await committed(() => parkRefund(f, 4000));
      const { member, apply, unresolvedTotal } = chargeTimeline(f);
      const { charge, created, ...ref } = member(4000, 1, op);
      const details = timing === "with" ? { charge, created } : { charge };
      await unresolvedTotal(4000, 2);

      const fake = createStripeProviderFake();
      fake.script(refundPage([{ ...ref, ...details }]));
      await committed(() => runWorker(db, op, fake));
      await expect(evidence(op)).resolves.toMatchObject({
        state: "confirmed",
        status: "linked",
        proof: {
          complete: true,
          count: 1,
          refund: { id: ref.id, ...details },
        },
      });

      await apply("refund.updated", ref, 5);
      await expect(refundRoom(f)).resolves.toBe(6000);
      await failSparseRefund(f, ref);
      await expect(refundRoom(f)).resolves.toBe(10_000);
    },
  );

  it.each([
    [6, 2],
    [2, 6],
  ] as const)(
    "AL-3702: a complete list cannot override an earlier failure (failure order %i then %i)",
    async (first, second) => {
      const f = await refundableGift();
      const { member, page, apply, store, unresolvedTotal } = chargeTimeline(f);
      const paid = member(4000, 1);
      const failed = { ...paid, status: "failed" };
      await apply("refund.created", paid, 1);
      await apply("refund.failed", failed, first);
      await apply("refund.failed", failed, second);
      await unresolvedTotal(7000, 3);
      await expect(refundRoom(f)).resolves.toBe(3000);

      const list = await store("charge.refunded", page([paid], 4000, false), 4);
      await deferRefund(list);
      await expect
        .soft(reduceRefund(list))
        .resolves.toBe("waiting_for_evidence");
      await expect(booked(f)).resolves.toMatchObject({ refunded: 0 });
      await checkLimit(f, 3000, 3001);
    },
  );

  it("AL-3702: restores the older hold when a delayed failure invalidates an accepted complete list", async () => {
    const f = await refundableGift();
    const { member, page, apply, unresolvedTotal } = chargeTimeline(f);
    const paid = member(4000, 1);
    const failed = { ...paid, status: "failed" };
    await apply("refund.created", paid, 1);
    await apply("refund.failed", failed, 6);
    await unresolvedTotal(7000, 3);
    await expect(refundRoom(f)).resolves.toBe(7000);

    await apply("charge.refunded", page([paid], 4000, false), 4);
    await expect(refundRoom(f)).resolves.toBe(10_000);

    await apply("refund.failed", failed, 2);
    await expect(booked(f)).resolves.toMatchObject({
      refunded: 0,
      facts: [10_000, 6000, 10_000],
    });
    await checkLimit(f, 3000, 3001);
  });

  it.each([
    "other charge",
    "later creation",
    "other status",
    "different sum",
  ] as const)(
    "keeps the cash hold when a sparse success has a conflicting read or failure: %s",
    async (variant) => {
      const f = await committed(() => fixture());
      const op = await committed(() => parkRefund(f, 3000));
      const ref = providerRefund(f, null, 4000);
      const charge = `ch_${randomUUID().replaceAll("-", "")}`;
      const second = 1_700_000_000;

      const snapshot = await deliver(
        f,
        "charge.refunded",
        {
          object: "charge",
          id: charge,
          payment_intent: f.pi,
          currency: "usd",
          amount_refunded: variant === "different sum" ? 5000 : 4000,
        },
        second,
      );

      await deferRefund(snapshot);
      await expect(reduceRefund(snapshot)).resolves.toBe(
        "waiting_for_evidence",
      );
      await releaseAfterRead(
        f,
        op,
        variant === "other status"
          ? [ref, { ...providerRefund(f, null, 1000), status: "failed" }]
          : [ref],
      );

      await committed(() =>
        signed(f, "refund", ref.id, "succeeded", ref.amount),
      );
      await expect(booked(f)).resolves.toMatchObject({ refunded: 4000 });

      const failure = await deliver(
        f,
        "refund.failed",
        {
          ...ref,
          status: "failed",
          ...(variant === "other charge" && {
            charge: `ch_${randomUUID().replaceAll("-", "")}`,
          }),
          ...(variant === "later creation" && { created: second + 1 }),
        },
        second + 10,
      );

      await deferRefund(failure);
      await expect(reduceRefund(failure)).resolves.toBe("applied");
      await expect(booked(f)).resolves.toMatchObject({ refunded: 0 });
      const room = variant === "different sum" ? 5000 : 6000;
      await expect.soft(refundRoom(f)).resolves.toBe(room);
      await refuseWithoutWork(f, room + 1);
    },
  );

  it.each([
    ["on page", "failed", 0],
    ["canceled on page", "canceled", 0],
    ["earlier event", "failed", 30],
    ["same second", "failed", 50],
    ["later delivery", "failed", 60],
  ] as const)(
    "protects the omitted success on a mixed charge: %s",
    async (_order, status, terminal) => {
      const f = await committed(() => fixture());
      const op = await committed(() => parkRefund(f, 3000));

      const { member, page, store, apply } = chargeTimeline(f);

      const b = member(4000, 10);
      const a = member(4000, 20);
      const c = member(3000, 40);

      const failed = { ...a, status };
      await apply("refund.created", a, 20);

      if (terminal) {
        await apply("refund.failed", failed, terminal);
      }

      const short = page([c, failed]);
      const event = await store("charge.refunded", short, 50);
      await deferRefund(event);
      await releaseAfterRead(f, op, [c, failed, b]);
      expect.soft(await refundRoom(f)).toBe(3000);
      await expect(reduceRefund(event)).resolves.toBe("waiting_for_evidence");

      const facts = terminal
        ? [10_000, 6000, 10_000, 7000]
        : [10_000, 6000, 3000, 7000];

      await expect(booked(f)).resolves.toEqual({
        confirmed: 1,
        refunded: 3000,
        facts,
        entries: [-2400, -1800, -1600, -1200],
      });
      await expect(refundLines(f, a.id)).resolves.toEqual([
        { line: f.ids[0], kind: "refund_reversal", cents: -2400 },
        { line: f.ids[0], kind: "refund_reinstatement", cents: 2400 },
        { line: f.ids[1], kind: "refund_reversal", cents: -1600 },
        { line: f.ids[1], kind: "refund_reinstatement", cents: 1600 },
      ]);
      await expect(refundLines(f, c.id)).resolves.toEqual([
        { line: f.ids[0], kind: "refund_reversal", cents: -1800 },
        { line: f.ids[1], kind: "refund_reversal", cents: -1200 },
      ]);
      await expect(refundLines(f, b.id)).resolves.toEqual([]);
      expect.soft(await refundRoom(f)).toBe(3000);
      await refuseWithoutWork(f, 4000);
      await refuseWithoutWork(f, 3001);
      const request = await panelRefund(f, 3000);
      expect(readCommand(request.rows[0]).status).toBe("queued");
      await expect(refundRoom(f)).resolves.toBe(0);
      const duplicate = await store("charge.refunded", short, 50);
      await deferRefund(duplicate);
      await expect(reduceRefund(duplicate)).resolves.toBe(
        "waiting_for_evidence",
      );
      await apply("refund.created", b, 10);
      await apply("refund.updated", b, 12);
      await apply("refund.updated", failed, 60);
      await expect(refundLines(f, b.id)).resolves.toEqual([
        { line: f.ids[0], kind: "refund_reversal", cents: -2400 },
        { line: f.ids[1], kind: "refund_reversal", cents: -1600 },
      ]);
      await expect(booked(f)).resolves.toEqual({
        confirmed: 2,
        refunded: 7000,
        facts: [...facts, 3000],
        entries: [-2400, -2400, -1800, -1600, -1600, -1200],
      });
      const id = readText(readCommand(request.rows[0]).id);
      expect((await committed(() => claim(db, id, 900))).outcome).toBe(
        "claimed",
      );
      await expect(evidence(id)).resolves.toMatchObject({
        state: "held",
        status: "sending",
        provider_object_id: null,
      });
      await expect(refundRoom(f)).resolves.toBe(0);
      await refuseWithoutWork(f, 1);
      await expect(refundWrites(f)).resolves.toEqual({
        reserved: 2,
        queued: 2,
      });
    },
  );

  it.each(["outside refund", "pending send", "successful send"])(
    "keeps a failed member out of a short charge behind an equal reservation: %s",
    async (outcome) => {
      const f = await committed(() => fixture());
      const op = await committed(() => parkRefund(f, 4000));

      const { member, page, store, apply } = chargeTimeline(f);
      const pending = outcome === "pending send";

      const b = member(
        pending ? 2000 : 4000,
        10,
        outcome === "successful send" ? op : null,
      );

      const a = member(4000, 20);
      const failed = { ...a, status: "failed" };

      const earlier = await waitingRefund(f, a, a.created);
      const terminal = await waitingRefund(f, failed, a.created + 10);
      await expect(refundRoom(f)).resolves.toBe(6000);

      const snapshot = await store(
        "charge.refunded",
        page([failed], b.amount),
        40,
      );

      const room = 6000 - b.amount;
      expect.soft(await refundRoom(f)).toBe(room);
      await deferRefund(snapshot);
      await expect(reduceRefund(snapshot)).resolves.toBe(
        "waiting_for_evidence",
      );
      await expect(primaryEvents(f, a.id)).resolves.toBeUndefined();
      await expect(booked(f)).resolves.toEqual({
        confirmed: 0,
        refunded: 0,
        facts: [10_000],
        entries: null,
      });
      await expect(evidence(op)).resolves.toMatchObject({
        state: "held",
        status: "parked",
        provider_object_id: null,
      });

      if (pending) {
        await refuseWithoutWork(f, room + 1);
      }

      const fake = createStripeProviderFake();
      const items = [failed, b];

      if (pending) {
        items.push({ ...member(4000, 5, op), status: "pending" });
      }

      fake.script(refundPage(items));
      await committed(() => runWorker(db, op, fake));
      expect(fake.requests().map((r) => r.method)).toEqual(["GET"]);

      async function abandonOutsideRefund() {
        const item = await committed(() => queuedRefund(f, op));
        expect(readRow(item).refundCanAbandon).toBe(true);
        await checkLimit(f, 2000, 2001);
        expect(
          (await committed(() => abandon(f.admin, op, parkedGeneration(item))))
            .ok,
        ).toBe(true);
        await expect(refundRoom(f)).resolves.toBe(4000);
      }

      if (outcome === "outside refund") {
        await abandonOutsideRefund();
      }

      await expect(reduceRefund(terminal)).resolves.toBe("applied");
      await expect(reduceRefund(earlier)).resolves.toBe("applied");
      await expect(refundLines(f, a.id)).resolves.toEqual([]);
      await apply("refund.created", b, 10);
      await expect(booked(f)).resolves.toEqual({
        confirmed: 1,
        refunded: b.amount,
        entries: pending ? [-1200, -800] : [-2400, -1600],
        facts: [10_000, 10_000 - b.amount],
      });

      async function checkHeldReservation() {
        await expect(evidence(op)).resolves.toMatchObject({
          state: "held",
          status: "linked",
        });
      }

      if (outcome === "successful send") {
        await checkLimit(f, 6000, 6001);
      } else {
        if (pending) {
          await checkHeldReservation();
        }

        await checkLimit(f, 4000, 4001);
      }
    },
  );

  it.each([
    ["missing list after refund.failed", "refund.failed", "failed", true],
    [
      "missing list after canceled refund.updated",
      "refund.updated",
      "canceled",
      true,
    ],
    ["omitted member after refund.failed", "refund.failed", "failed", false],
  ] as const)(
    "excludes a signed failed refund when a short charge omits it behind an equal reservation: %s",
    async (_label, type, status, missingList) => {
      const f = await committed(() => fixture());
      const op = await committed(() => parkRefund(f, 4000));

      const { member, page, store, apply } = chargeTimeline(f);

      const b = member(4000, 10);
      const a = member(4000, 20);
      const failed = { ...a, status };

      const earlier = await waitingRefund(f, a, a.created);
      const terminal = await deliver(f, type, failed, a.created + 10);
      await deferRefund(terminal);
      await expect(reduceRefund(terminal)).resolves.toBe(
        "waiting_for_evidence",
      );
      await expect(refundRoom(f)).resolves.toBe(6000);
      const base = page([], 4000);

      const charge = missingList
        ? {
            id: base.id,
            object: base.object,
            payment_intent: base.payment_intent,
            currency: base.currency,
            livemode: base.livemode,
            amount: base.amount,
            amount_refunded: base.amount_refunded,
          }
        : base;

      const snapshot = await store("charge.refunded", charge, 40);
      expect.soft(await refundRoom(f)).toBe(2000);
      await deferRefund(snapshot);
      await expect(reduceRefund(snapshot)).resolves.toBe(
        "waiting_for_evidence",
      );
      await expect(primaryEvents(f, a.id)).resolves.toBeUndefined();
      await expect(booked(f)).resolves.toEqual({
        confirmed: 0,
        refunded: 0,
        facts: [10_000],
        entries: null,
      });
      await refuseWithoutWork(f, 2001);
      const fake = createStripeProviderFake();
      fake.script(refundPage([failed, b]));
      await committed(() => runWorker(db, op, fake));
      expect(fake.requests().map((r) => r.method)).toEqual(["GET"]);
      const item = await committed(() => queuedRefund(f, op));
      expect(readRow(item).refundCanAbandon).toBe(true);
      await checkLimit(f, 2000, 2001);
      expect(
        (await committed(() => abandon(f.admin, op, parkedGeneration(item))))
          .ok,
      ).toBe(true);
      await expect(refundRoom(f)).resolves.toBe(4000);
      await expect(reduceRefund(terminal)).resolves.toBe("applied");
      await expect(reduceRefund(earlier)).resolves.toBe("applied");
      await expect(refundLines(f, a.id)).resolves.toEqual([]);
      await expect(refundRoom(f)).resolves.toBe(4000);
      await apply("refund.created", b, 10);
      await expect(booked(f)).resolves.toEqual({
        confirmed: 1,
        refunded: 4000,
        entries: [-2400, -1600],
        facts: [10_000, 6000],
      });
      await checkLimit(f, 4000, 4001);
    },
  );

  it("excludes a refund marked failed on an older page when a newer short charge omits it", async () => {
    const f = await committed(() => fixture());
    const op = await committed(() => parkRefund(f, 4000));

    const { member, page, store, apply } = chargeTimeline(f);

    const b = member(4000, 10);
    const a = member(4000, 20);
    const failed = { ...a, status: "failed" };

    const earlier = await waitingRefund(f, a, a.created);
    const older = await store("charge.refunded", page([failed], 2000), 30);
    await deferRefund(older);
    await expect(reduceRefund(older)).resolves.toBe("waiting_for_evidence");
    await expect(refundRoom(f)).resolves.toBe(4000);
    const newer = await store("charge.refunded", page([], 4000), 40);
    await deferRefund(newer);
    await expect(reduceRefund(newer)).resolves.toBe("waiting_for_evidence");
    expect.soft(await refundRoom(f)).toBe(2000);
    await refuseWithoutWork(f, 2001);
    const fake = createStripeProviderFake();
    fake.script(refundPage([failed, b]));
    await committed(() => runWorker(db, op, fake));
    expect(fake.requests().map((r) => r.method)).toEqual(["GET"]);
    const item = await committed(() => queuedRefund(f, op));
    expect(readRow(item).refundCanAbandon).toBe(true);
    await checkLimit(f, 2000, 2001);
    expect(
      (await committed(() => abandon(f.admin, op, parkedGeneration(item)))).ok,
    ).toBe(true);
    await expect(refundRoom(f)).resolves.toBe(4000);
    await expect(reduceRefund(older)).resolves.toBe("waiting_for_evidence");
    await expect(primaryEvents(f, a.id)).resolves.toMatchObject({
      state: "failed",
      posted: false,
    });
    await expect(reduceRefund(earlier)).resolves.toBe("applied");
    await expect(refundLines(f, a.id)).resolves.toEqual([]);
    await expect(refundRoom(f)).resolves.toBe(4000);
    await apply("refund.created", b, 10);
    await expect(booked(f)).resolves.toEqual({
      confirmed: 1,
      refunded: 4000,
      entries: [-2400, -1600],
      facts: [10_000, 6000],
    });
    await checkLimit(f, 4000, 4001);
  });

  it("keeps signed failure exclusions above the base floor, out of reducers, and free of double deduction", async () => {
    const f = await committed(() => fixture());
    await committed(async () => {
      await enable(f.A.tenant);
      await setPolicy(f.admin, "one_approver");
    });
    const { member, page, store, apply } = chargeTimeline(f);

    const b = member(4000, 10);
    const a = member(4000, 20);
    const failed = { ...a, status: "failed" };

    const earlier = await deliver(f, "refund.created", a, a.created);
    const terminal = await deliver(f, "refund.failed", failed, a.created + 10);
    await expect(refundRoom(f)).resolves.toBe(6000);
    const base = page([], 4000);

    const missingList = {
      id: base.id,
      object: base.object,
      payment_intent: base.payment_intent,
      currency: base.currency,
      livemode: base.livemode,
      amount: base.amount,
      amount_refunded: base.amount_refunded,
    };

    const snapshot = await store("charge.refunded", missingList, 40);
    await deferRefund(snapshot);
    await expect(refundRoom(f)).resolves.toBe(6000);

    const reducerMargin = await db.query(
      `select private.available_dispute_cents($1,$2,'dp_probe',null,null)::int as dispute,
              private.available_dispute_cents($1,$2,null,'re_probe',null)::int as refund`,
      [f.A.tenant, f.intake.donationId],
    );

    expect(reducerMargin.rows[0]).toEqual({ dispute: 10_000, refund: 10_000 });
    const disputeId = `du_${randomUUID().replaceAll("-", "")}`;
    expect(
      (
        await committed(() =>
          signed(f, "dispute", disputeId, "needs_response", 6500),
        )
      ).outcome,
    ).toBe("applied");
    expect(
      (await committed(() => signed(f, "dispute", disputeId, "won", 6500)))
        .outcome,
    ).toBe("applied");
    await expect(refundRoom(f)).resolves.toBe(6000);
    await deferRefund(terminal);
    await expect(reduceRefund(terminal)).resolves.toBe("applied");
    await deferRefund(earlier);
    await expect(reduceRefund(earlier)).resolves.toBe("applied");
    await expect(booked(f)).resolves.toEqual({
      confirmed: 0,
      refunded: 0,
      facts: [10_000],
      entries: null,
    });
    await expect(refundRoom(f)).resolves.toBe(6000);
    await checkLimit(f, 6000, 6001);
    await apply("refund.created", b, 10);
    await expect(booked(f)).resolves.toEqual({
      confirmed: 1,
      refunded: 4000,
      entries: [-2400, -1600],
      facts: [10_000, 6000],
    });
    await expect(refundRoom(f)).resolves.toBe(0);

    const g = await committed(() => fixture());
    const op = await committed(() => parkRefund(g, 4000));

    const gTimeline = chargeTimeline(g);

    const a2 = gTimeline.member(4000, 10);
    const failed2 = { ...a2, status: "failed" };

    const earlier2 = await waitingRefund(g, a2, a2.created);
    await gTimeline.store(
      "charge.refunded",
      gTimeline.page([{ ...a2, status: "pending" }], 0),
      20,
    );
    await gTimeline.store(
      "refund.failed",
      { ...failed2, charge: "ch_other" },
      25,
    );
    const laterFailure = await waitingRefund(g, failed2, a2.created + 40);
    const gBase = gTimeline.page([], 4000);
    await gTimeline.store(
      "charge.refunded",
      {
        id: gBase.id,
        object: gBase.object,
        payment_intent: gBase.payment_intent,
        currency: gBase.currency,
        livemode: gBase.livemode,
        amount: gBase.amount,
        amount_refunded: gBase.amount_refunded,
      },
      30,
    );
    await expect(refundRoom(g)).resolves.toBe(6000);
    await releaseAfterRead(g, op, [failed2]);
    await expect(reduceRefund(laterFailure)).resolves.toBe("applied");
    await expect(reduceRefund(earlier2)).resolves.toBe("applied");
    await expect(refundRoom(g)).resolves.toBe(10_000);
  });

  async function checkThroughLastAttempt(
    f: PostedFixture,
    event: string,
    room: number,
  ) {
    const attempts = async () =>
      readRows(
        (
          await db.query(
            "select process_attempts, max_attempts from public.stripe_connect_events where id=$1",
            [event],
          )
        ).rows,
      )[0];

    const initial = await attempts();
    expect(initial).toEqual({ process_attempts: 2, max_attempts: 8 });

    for (let i = 3; i <= 8; i++) {
      await refuseWithoutWork(f, room + 1);
      await reduceRefund(event);
      expect.soft(await refundRoom(f)).toBe(room);
    }

    await expect(attempts()).resolves.toEqual({
      process_attempts: 8,
      max_attempts: 8,
    });
    await checkLimit(f, room, room + 1);
  }

  it.each(["adoption first", "event first"])(
    "retains signed evidence for a marked success through the charge retry limit: %s",
    async (order) => {
      const f = await committed(() => fixture());
      const op = await committed(() => parkRefund(f, 4000));

      const { member, page, store, apply } = chargeTimeline(f);

      const b = member(4000, 10, op);
      const c = member(3000, 20);

      let primary = null;

      async function adoptRefund() {
        const fake = createStripeProviderFake();
        fake.script(refundPage([c, b]));
        await committed(() => runWorker(db, op, fake));
        expect(fake.requests().map((r) => r.method)).toEqual(["GET"]);
      }

      if (order === "adoption first") {
        await adoptRefund();
      } else {
        primary = await apply("refund.created", b, 10);
      }

      await expect(evidence(op)).resolves.toMatchObject({
        state: "confirmed",
        status: "linked",
        provider_object_id: b.id,
      });
      const event = await store("charge.refunded", page([c]), 30);
      await deferRefund(event);
      await expect(reduceRefund(event)).resolves.toBe("waiting_for_evidence");
      const late = await store("refund.updated", b, 12);
      await expect(refundRoom(f)).resolves.toBe(3000);
      await deferRefund(late);
      await expect(reduceRefund(late)).resolves.toBe("applied");
      expect.soft(await refundRoom(f)).toBe(3000);
      await apply("charge.refund.updated", b, 13);
      await expect(primaryEvents(f, b.id)).resolves.toEqual({
        first_event_id: primary,
        last_event_id: primary,
        state: "confirmed",
        posted: true,
      });
      await expect(booked(f)).resolves.toEqual({
        confirmed: 2,
        refunded: 7000,
        facts: [10_000, 6000, 3000],
        entries: [-2400, -1800, -1600, -1200],
      });
      await checkThroughLastAttempt(f, event, 3000);
    },
  );

  it.each(["failure first", "success first"])(
    "retains signed evidence for an omitted success restored later: %s",
    async (order) => {
      const f = await committed(() => fixture());
      await committed(async () => {
        await enable(f.A.tenant);
        await setPolicy(f.admin, "one_approver");
      });
      const { member, page, store, apply } = chargeTimeline(f);

      const b = member(4000, 10);
      const c = member(3000, 20);

      const event = await store("charge.refunded", page([c]), 30);
      await deferRefund(event);
      await expect(reduceRefund(event)).resolves.toBe("waiting_for_evidence");
      await expect(refundRoom(f)).resolves.toBe(3000);

      const first =
        order === "success first" ? await apply("refund.created", b, 10) : null;

      const failure = await apply(
        "refund.failed",
        { ...b, status: "failed" },
        50,
      );

      const late = await store("refund.updated", b, 12);
      await expect(refundRoom(f)).resolves.toBe(7000);
      await deferRefund(late);
      await expect(reduceRefund(late)).resolves.toBe("applied");
      expect.soft(await refundRoom(f)).toBe(7000);
      await apply("refund.created", b, 10);
      await expect(primaryEvents(f, b.id)).resolves.toEqual({
        first_event_id: first ?? failure,
        last_event_id: failure,
        state: "failed",
        posted: !!first,
      });
      await expect(booked(f)).resolves.toEqual({
        confirmed: 1,
        refunded: 3000,
        facts: first ? [10_000, 7000, 3000, 7000] : [10_000, 7000],
        entries: first ? [-2400, -1800, -1600, -1200] : [-1800, -1200],
      });
      await expect(refundLines(f, b.id)).resolves.toEqual(
        first
          ? [
              { line: f.ids[0], kind: "refund_reversal", cents: -2400 },
              { line: f.ids[0], kind: "refund_reinstatement", cents: 2400 },
              { line: f.ids[1], kind: "refund_reversal", cents: -1600 },
              { line: f.ids[1], kind: "refund_reinstatement", cents: 1600 },
            ]
          : [],
      );
      await checkThroughLastAttempt(f, event, 7000);
    },
  );

  it("explains a short charge only with valid success evidence in its payment scope", async () => {
    const f = await committed(() => fixture());
    await committed(async () => {
      await enable(f.A.tenant);
      await setPolicy(f.admin, "one_approver");
    });
    const { member, page, store, apply } = chargeTimeline(f);

    const b = member(4000, 10);
    const c = member(3000, 20);

    const event = await store("charge.refunded", page([c]), 30);
    await deferRefund(event);
    await expect(reduceRefund(event)).resolves.toBe("waiting_for_evidence");
    await apply("refund.failed", { ...b, status: "failed" }, 50);

    const invalid = [
      { charge: "ch_other" },
      { payment_intent: "pi_other" },
      { currency: "eur" },
      { livemode: true },
      { amount: 3999 },
      { amount: "4000" },
      { created: "bad" },
      { created: b.created + 31 },
      { metadata: { asym_operation: randomUUID() } },
    ];

    for (const change of invalid) {
      const invalidEvent = await store(
        "refund.updated",
        { ...b, ...change },
        12,
      );

      expect.soft(await refundRoom(f), JSON.stringify(change)).toBe(3000);
      await db.query(
        "update public.stripe_connect_events set processing_status='ignored' where id=$1",
        [invalidEvent],
      );
    }

    for (const side of [f.A, f.B]) {
      await committed(() =>
        storeEvent(db, side, {
          type: "refund.updated",
          payload: (base) => ({
            ...base,
            account: f.B.account,
            data: { object: b },
          }),
        }),
      );
    }

    const ignored = await store("refund.updated", b, 12);
    await db.query(
      "update public.stripe_connect_events set processing_status='ignored' where id=$1",
      [ignored],
    );
    expect.soft(await refundRoom(f)).toBe(3000);
    await refuseWithoutWork(f, 3001);
    await apply("refund.updated", { ...b, charge: "ch_other" }, 12);
    await expect(refundRoom(f)).resolves.toBe(3000);
    await apply("refund.updated", b, 12);
    await expect(refundRoom(f)).resolves.toBe(7000);
    const updated = await store("charge.refunded", page([c], 5000), 60);
    await deferRefund(updated);
    await expect(reduceRefund(updated)).resolves.toBe("waiting_for_evidence");
    await expect(refundRoom(f)).resolves.toBe(5000);
    await apply("charge.refunded", page([c], 3000, false), 70);
    await expect(booked(f)).resolves.toEqual({
      confirmed: 1,
      refunded: 3000,
      facts: [10_000, 7000],
      entries: [-1800, -1200],
    });
    await checkLimit(f, 7000, 7001);
  });

  it("keeps a processed pending ID independent of a later equal reservation", async () => {
    const f = await committed(() => fixture());
    await committed(async () => {
      await enable(f.A.tenant);
      await setPolicy(f.admin, "one_approver");
    });
    const outside = providerRefund(f, null, 4000);

    const early = await committed(() =>
      signed(f, "refund", outside.id, "pending", 4000),
    );

    expect(early.outcome).toBe("applied");
    const request = await panelRefund(f, 4000);
    expect(request.ok, request.message).toBe(true);
    const id = readText(readCommand(request.rows[0]).id);
    expect((await committed(() => claim(db, id, 900))).outcome).toBe("claimed");

    const late = await committed(() =>
      signed(f, "refund", outside.id, "succeeded", 4000),
    );

    expect(late.outcome).toBe("applied");
    await expect(booked(f)).resolves.toEqual({
      refunded: 4000,
      entries: [-2400, -1600],
      facts: [10_000, 6000],
      confirmed: 1,
    });
    await expect(refundRoom(f)).resolves.toBe(2000);
    await expect(evidence(id)).resolves.toMatchObject({
      state: "held",
      provider_object_id: null,
    });
  });

  it("excludes unrelated, malformed and ignored dashboard evidence", () =>
    inTx(db, async () => {
      const f = await fixture();
      const ref = providerRefund(f, null, 3000);

      const save = async (
        object: JsonObject,
        base: JsonObject = {},
        type = "refund.updated",
      ) =>
        await storeEvent(db, f.A, {
          type,
          payload: (event) => ({ ...event, ...base, data: { object } }),
        });

      for (const change of [
        { payment_intent: "pi_unrelated" },
        { id: "invalid" },
        { currency: "eur" },
        { livemode: true },
        { amount: "3000" },
        { amount: -1 },
        { amount: 10_001 },
        { amount: 1.1 },
        { status: "failed" },
        { status: "pending" },
        { status: "requires_action" },
        { metadata: { asym_operation: randomUUID() } },
      ]) {
        await save({ ...ref, ...change });
      }

      for (const change of [
        { id: "evt_other" },
        { account: f.B.account },
        { livemode: true },
        { type: "charge.refunded" },
      ]) {
        await save(ref, change);
      }

      const ignored = await save(ref);
      await db.query(
        "update public.stripe_connect_events set processing_status='ignored' where id=$1",
        [ignored.id],
      );
      await storeEvent(db, f.B, {
        type: "refund.created",
        payload: (event) => ({ ...event, data: { object: ref } }),
      });

      for (const change of [
        { currency: "eur" },
        { amount_refunded: "7000" },
        { amount_refunded: 10_001 },
        { livemode: true },
      ]) {
        await save(
          {
            id: "ch_bad",
            object: "charge",
            payment_intent: f.pi,
            currency: "usd",
            amount_refunded: 7000,
            ...change,
          },
          {},
          "charge.refunded",
        );
      }

      await expect(refundRoom(f)).resolves.toBe(10_000);
      await save(ref);
      await expect(refundRoom(f)).resolves.toBe(7000);
    }));

  it("keeps a waiting dashboard refund out of the available balance across abandonment and posting", () =>
    inTx(db, async () => {
      const f = await fixture();
      const id = await parkRefund(f);
      const outside = providerRefund(f, null);

      const event = await signed(f, "refund", outside.id, "succeeded", 7000);
      expect(event.outcome).toBe("waiting_for_evidence");
      const fake = createStripeProviderFake();
      fake.script(
        refundPage([outside], true),
        refundPage([providerRefund(f, null, 200)]),
      );
      await runWorker(db, id, fake);
      await expect(evidence(id)).resolves.toMatchObject({
        status: "parked",
        state: "held",
        proof: { complete: true, count: 2 },
      });
      expect(readRow(await booked(f)).confirmed).toBe(0);
      const item = await queuedRefund(f, id);
      await expect(refundRoom(f)).resolves.toBe(2800);
      expect((await abandon(f.admin, id, parkedGeneration(item))).ok).toBe(
        true,
      );
      expect.soft(await refundRoom(f)).toBe(2800);
      await expect(refund(f.admin, f.gift, 4000)).resolves.toMatchObject({
        ok: false,
        code: "22023",
        message: "Refund exceeds available balance",
      });
      await expect(refund(f.admin, f.gift, 2801)).resolves.toMatchObject({
        ok: false,
        code: "22023",
        message: "Refund exceeds available balance",
      });
      await expect(booked(f)).resolves.toMatchObject({
        refunded: 0,
        entries: null,
      });
      await retryOutside(f, event.eventId, 2800);
      await signed(f, "refund", outside.id, "succeeded", 7000);
      await expect(booked(f)).resolves.toEqual(once);
      await expect(refundRoom(f)).resolves.toBe(2800);
      const next = await refund(f.admin, f.gift, 2800);
      expect(next.ok, next.message).toBe(true);
      expect(readCommand(next.rows[0]).status).toBe("queued");
      await expect(refundRoom(f)).resolves.toBe(0);
      expect(fake.requests()).toHaveLength(2);
      await expect(evidence(id)).resolves.toMatchObject({
        state: "released",
        status: "abandoned",
        provider_object_id: null,
      });
    }));

  it("AL-2681: retains dead-lettered signed refund events in dispute_cash_margin and failed-refund exclusions", () =>
    inTx(db, async () => {
      const f = await fixture();
      await enable(f.A.tenant);
      await setPolicy(f.admin, "one_approver");
      const outside = providerRefund(f, null, 7000);

      const deadLettered = await storeEvent(db, f.A, {
        type: "refund.updated",
        payload: (base) => ({ ...base, data: { object: outside } }),
      });

      await db.query(
        "update public.stripe_connect_events set processing_status='dead_letter', dead_letter_at=clock_timestamp() where id=$1",
        [deadLettered.id],
      );
      await expect(refundRoom(f)).resolves.toBe(3000);
      await expect(refund(f.admin, f.gift, 4000)).resolves.toMatchObject({
        ok: false,
        code: "22023",
        message: "Refund exceeds available balance",
      });

      const tooLow = await asCaller(
        db,
        f.admin,
        "select public.correct_posted_gift($1,$2,$3,'amount_correction',$4,'Reviewed total',true) r",
        [f.gift, await giftRevision(f), randomUUID(), { amountCents: 6999 }],
      );

      expect(tooLow).toMatchObject({ ok: false, code: "22023" });

      const exactFloor = await asCaller(
        db,
        f.admin,
        "select public.correct_posted_gift($1,$2,$3,'amount_correction',$4,'Reviewed total',true) r",
        [f.gift, await giftRevision(f), randomUUID(), { amountCents: 7000 }],
      );

      expect(exactFloor.ok, exactFloor.message).toBe(true);
      expect(readCommand(exactFloor.rows[0]).status).toBe("applied");

      const g = await fixture();
      await enable(g.A.tenant);
      await setPolicy(g.admin, "one_approver");
      const { member, page } = chargeTimeline(g);
      const a = member(4000, 10);
      await storeEvent(db, g.A, {
        type: "refund.created",
        created: a.created,
        payload: (base) => ({ ...base, data: { object: a } }),
      });

      const deadFailure = await storeEvent(db, g.A, {
        type: "refund.failed",
        created: a.created + 10,
        payload: (base) => ({
          ...base,
          data: { object: { ...a, status: "failed" } },
        }),
      });

      await db.query(
        "update public.stripe_connect_events set processing_status='dead_letter', dead_letter_at=clock_timestamp() where id=$1",
        [deadFailure.id],
      );
      const baseCharge = page([], 4000);
      await storeEvent(db, g.A, {
        type: "charge.refunded",
        created: a.created + 20,
        payload: (base) => ({
          ...base,
          data: {
            object: {
              id: baseCharge.id,
              object: baseCharge.object,
              payment_intent: baseCharge.payment_intent,
              currency: baseCharge.currency,
              livemode: baseCharge.livemode,
              amount: baseCharge.amount,
              amount_refunded: baseCharge.amount_refunded,
            },
          },
        }),
      });
      await expect(refundRoom(g)).resolves.toBe(6000);
    }));

  it("AL-2681: retains provider-confirmed succeeded refunds from a parked read after abandonment without double subtraction once booked", async () => {
    const f = await committed(() => fixture());
    const id = await committed(() => parkRefund(f, 7000));
    const outside = providerRefund(f, null, 7000);
    await releaseAfterRead(f, id, [outside]);
    await expect(booked(f)).resolves.toMatchObject({
      refunded: 0,
      entries: null,
    });
    await expect(refundRoom(f)).resolves.toBe(3000);
    await expect(panelRefund(f, 4000)).resolves.toMatchObject({
      ok: false,
      code: "22023",
      message: "Refund exceeds available balance",
    });
    await expect(panelRefund(f, 10_000)).resolves.toMatchObject({
      ok: false,
      code: "22023",
      message: "Refund exceeds available balance",
    });

    const settled = await committed(() =>
      signed(f, "refund", outside.id, "succeeded", 7000),
    );

    expect(settled.outcome).toBe("applied");
    await expect(booked(f)).resolves.toEqual(once);
    await expect(refundRoom(f)).resolves.toBe(3000);

    const remaining = await panelRefund(f, 3000);
    expect(remaining.ok, remaining.message).toBe(true);
    expect(readCommand(remaining.rows[0]).status).toBe("queued");
    await expect(refundRoom(f)).resolves.toBe(0);
  });

  it("AL-2681: keeps a provider-read succeeded refund in refundRoom when signed evidence is only pending", () =>
    inTx(db, async () => {
      const f = await fixture();
      const id = await parkRefund(f, 7000);
      const outside = providerRefund(f, null, 7000);
      await storeEvent(db, f.A, {
        type: "refund.updated",
        payload: (base) => ({
          ...base,
          data: { object: { ...outside, status: "pending" } },
        }),
      });
      const fake = createStripeProviderFake();
      fake.script(refundPage([outside]));
      await runWorker(db, id, fake);
      const item = await queuedRefund(f, id);
      expect((await abandon(f.admin, id, parkedGeneration(item))).ok).toBe(
        true,
      );
      await expect(refundRoom(f)).resolves.toBe(3000);
      await expect(refund(f.admin, f.gift, 4000)).resolves.toMatchObject({
        ok: false,
        code: "22023",
        message: "Refund exceeds available balance",
      });
    }));

  it("AL-2681: does not let a delayed older charge snapshot supersede a newer provider-read succeeded refund", () =>
    inTx(db, async () => {
      const f = await fixture();
      const { member, page } = chargeTimeline(f);
      const first = member(1000, 10);
      const second = member(1000, 20);
      expect(
        (await signed(f, "refund", first.id, "succeeded", 1000)).outcome,
      ).toBe("applied");
      expect(
        (await signed(f, "refund", second.id, "succeeded", 1000)).outcome,
      ).toBe("applied");
      const e0 = page([first], 1000, false);
      await storeEvent(db, f.A, {
        type: "charge.refunded",
        created: first.created + 5,
        payload: (base) => ({ ...base, data: { object: e0 } }),
      });
      const id = await parkRefund(f, 1000);
      const outside = providerRefund(f, null, 7000);
      const fake = createStripeProviderFake();
      fake.script(refundPage([first, second, outside]));
      await runWorker(db, id, fake);
      const item = await queuedRefund(f, id);
      expect((await abandon(f.admin, id, parkedGeneration(item))).ok).toBe(
        true,
      );
      const e1 = page([first, second], 2000, false);

      const delayed = await storeEvent(db, f.A, {
        type: "charge.refunded",
        created: second.created + 5,
        payload: (base) => ({ ...base, data: { object: e1 } }),
      });

      await db.query(
        "update public.stripe_connect_events set processing_status='processed', received_at=clock_timestamp() + interval '5 minutes' where id=$1",
        [delayed.id],
      );
      await expect(refundRoom(f)).resolves.toBe(1000);
      await expect(refund(f.admin, f.gift, 2000)).resolves.toMatchObject({
        ok: false,
        code: "22023",
        message: "Refund exceeds available balance",
      });
    }));

  it("counts distinct equal dashboard refunds once each when the read precedes their events", () =>
    inTx(db, async () => {
      const f = await fixture();
      const id = await parkRefund(f, 3000);
      const first = providerRefund(f, null, 3000);
      const second = providerRefund(f, null, 3000);
      const fake = createStripeProviderFake();

      fake.script(refundPage([first, second]));
      await runWorker(db, id, fake);

      const deliverRefund = (ref: string) =>
        signed(f, "refund", ref, "succeeded", 3000);

      const a = await deliverRefund(first.id);
      const duplicate = await deliverRefund(first.id);
      const b = await deliverRefund(second.id);

      for (const event of [a, duplicate, b]) {
        expect(event.outcome).toBe("waiting_for_evidence");
      }

      const item = await queuedRefund(f, id);
      expect((await abandon(f.admin, id, parkedGeneration(item))).ok).toBe(
        true,
      );
      await expect(refundRoom(f)).resolves.toBe(4000);
      const other = await fixture();
      await expect(refundRoom(other)).resolves.toBe(10_000);
      await retryOutside(f, b.eventId, 4000);
      await retryOutside(f, a.eventId, 4000);
      await retryOutside(f, duplicate.eventId, 4000);
      await expect(booked(f)).resolves.toEqual({
        refunded: 6000,
        entries: [-1800, -1800, -1200, -1200],
        facts: [10_000, 7000, 4000],
        confirmed: 2,
      });
      await expect(refundRoom(f)).resolves.toBe(4000);
      expect(fake.requests()).toHaveLength(1);
    }));

  it("refuses evidence from the wrong account, a lost lease and a binding that changed during the read", () =>
    inTx(db, async () => {
      const f = await fixture();
      const id = await parkRefund(f);

      const foreign = await claim(db, id, 120);
      expect(readRow(await queuedRefund(f, id)).refundCheck).toBe("checking");

      const empty = {
        result: "refund_read",
        account: f.A.account,
        payment_intent: f.pi,
        complete: true,
        refunds: [],
      };

      await expect(
        report(db, id, Number(foreign.attempt), {
          ...empty,
          account: f.B.account,
        }),
      ).resolves.toMatchObject({ outcome: "parked" });
      await expect(evidence(id)).resolves.toMatchObject({
        proof: null,
        state: "held",
        delayed: true,
      });
      await readDue(id);
      const lost = await claim(db, id, 120);
      await db.query(
        "update private.posted_refund_reservations set read_lease_until=clock_timestamp()-interval '1 second' where operation_id=$1",
        [id],
      );
      await expect(
        tryReport(db, id, Number(lost.attempt), empty),
      ).resolves.toMatchObject({ ok: false, message: "lease_lost" });
      await readDue(id);
      const fake = createStripeProviderFake();
      fake.script(refundPage([providerRefund(f, id)]));
      await runWorker(db, id, fake, {
        beforeReport: async () => {
          await db.query(
            "update public.payment_account_bindings set status='restricted',restricted_at=clock_timestamp() where id=$1",
            [f.A.binding],
          );
        },
      });
      await expect(evidence(id)).resolves.toMatchObject({
        proof: null,
        status: "parked",
        state: "held",
      });
      expect(readRow(await booked(f)).confirmed).toBe(0);
    }));

  it("keeps an incomplete, ambiguous or failed read parked and stops after eight consecutive failures", () =>
    inTx(db, async () => {
      const f = await fixture();
      const id = await parkRefund(f);
      const mark = providerRefund(f, id);

      const fake = createStripeProviderFake();

      const failures = [
        failBeforeSending("ETIMEDOUT"),
        refundPage([], true),
        refundPage([mark, providerRefund(f, id)]),
        refundPage([{ ...mark, amount: 500 }]),
        refundPage([{ ...mark, payment_intent: "pi_other" }]),
        refundPage([
          { ...mark, metadata: { asym_intake: f.intake.donationId } },
        ]),
        refundPage([{ ...mark, livemode: true }]),
        answer({ status: 500, body: { error: { type: "api_error" } } }),
      ];

      for (const [i, failure] of failures.entries()) {
        fake.script(failure);
        await runWorker(db, id, fake);
        await expect(evidence(id)).resolves.toMatchObject({
          status: "parked",
          state: "held",
          read_attempt: i + 1,
        });
        await expect(queuedRefund(f, id)).resolves.toMatchObject({
          refundCanAbandon: false,
          refundCheck: i === 7 ? "exhausted" : "retry",
        });
        await runWorker(db, id, fake);
        expect(fake.calls()).toBe(i + 1);
        await readDue(id);
      }

      await runWorker(db, id, fake);
      expect(fake.calls()).toBe(8);
      expect(
        (
          await db.query(
            "select id from public.money_due_work(null) where id=$1",
            [id],
          )
        ).rowCount,
      ).toBe(0);
      expect(readRow(await booked(f)).confirmed).toBe(0);
    }));

  it("never reads an inactive original binding or substitutes a new binding", () =>
    inTx(db, async () => {
      const f = await fixture();
      const id = await parkRefund(f);
      const fake = createStripeProviderFake();

      for (const status of ["restricted", "disconnected"]) {
        await db.query(
          "update public.payment_account_bindings set status=$2,restricted_at=case when $2='restricted' then now() end,disconnected_at=case when $2='disconnected' then now() end where id=$1",
          [f.A.binding, status],
        );
        await runWorker(db, id, fake);
        await expect(queuedRefund(f, id)).resolves.toMatchObject({
          refundCheck: status,
          refundCanAbandon: false,
        });
        expect(fake.calls()).toBe(0);
      }
    }));

  it("fences concurrent reads and a stale absence after another worker adopts", async () => {
    const right = new Client({ connectionString: ADMIN_URL });
    await right.connect();

    try {
      await db.query("begin");

      const f = await fixture();
      const id = await parkRefund(f);
      const fake = createStripeProviderFake();
      const mark = providerRefund(f, id);

      await db.query("commit");
      await db.query("begin");
      const stale = await claim(db, id, 120);
      expect(stale.outcome).toBe("refund_read");
      await right.query("begin");
      await right.query("set local statement_timeout='8s'");

      const pid = await pidOf(right);
      const rival = claim(right, id, 120);

      const blocked = await blockedBy(db, pid);
      await db.query("commit");
      expect(blocked).toBe(true);
      expect((await rival).outcome).toBe("held");
      await right.query("commit");
      await db.query("begin");
      await db.query(
        "update private.posted_refund_reservations set read_lease_until=clock_timestamp()-interval '1 second',read_after=clock_timestamp()-interval '1 second' where operation_id=$1",
        [id],
      );
      fake.script(refundPage([mark]));
      await runWorker(db, id, fake);
      await expect(booked(f)).resolves.toEqual(once);

      const loser = await tryReport(db, id, Number(stale.attempt), {
        result: "refund_read",
        account: f.A.account,
        payment_intent: f.pi,
        complete: true,
        refunds: [],
      });

      expect(loser).toMatchObject({ ok: false, message: "stale_attempt" });
      await expect(evidence(id)).resolves.toMatchObject({
        read_attempt: 2,
        state: "confirmed",
        proof: { count: 1 },
      });
      await db.query("commit");
    } finally {
      await db.query("rollback");
      await right.query("rollback");
      await right.end();
    }
  });

  it("admits a dispute before a waiting refund but keeps that refund out of new promises", async () => {
    const f = await committed(() => fixture());
    await committed(async () => {
      await enable(f.A.tenant);
      expect((await setPolicy(f.admin, "one_approver")).ok).toBe(true);
    });

    const event = await deliver(
      f,
      "refund.updated",
      providerRefund(f, null, 4000),
    );

    await deferRefund(event);
    await expect(refundRoom(f)).resolves.toBe(6000);

    const id = `du_${randomUUID().replaceAll("-", "")}`;

    const dispute = (status: string) =>
      committed(() => signed(f, "dispute", id, status, 6500));

    expect((await dispute("needs_response")).outcome).toBe("applied");
    expect((await panelRefund(f, 1)).code).toBe("55000");
    await expect(reduceRefund(event)).resolves.toBe("needs_review");
    expect((await dispute("lost")).outcome).toBe("applied");
    expect((await dispute("lost")).outcome).toBe("applied");
    await expect(booked(f)).resolves.toMatchObject({
      facts: [10_000, 3500],
      confirmed: 0,
      entries: null,
    });
    await refuseWithoutWork(f, 1);

    expect((await dispute("won")).outcome).toBe("applied");
    expect((await dispute("lost")).outcome).toBe("applied");
    expect(readRow(await booked(f)).facts).toEqual([10_000, 3500, 10_000]);

    const correction = await committed(
      async () =>
        await asCaller(
          db,
          f.admin,
          "select public.correct_posted_gift($1,$2,$3,'amount_correction',$4,'Reviewed total',true) r",
          [f.gift, await giftRevision(f), randomUUID(), { amountCents: 3999 }],
        ),
    );

    expect(correction).toMatchObject({ ok: false, code: "22023" });
    await expect(refundWrites(f)).resolves.toEqual({ reserved: 0, queued: 0 });
    await checkLimit(f, 6000, 6001);
    await expect(refundWrites(f)).resolves.toEqual({ reserved: 1, queued: 1 });
  });

  it.each(["reservation", "pending refund", "competing dispute"])(
    "admits a signed loss before a waiting refund only within the room left by a %s",
    async (hold) => {
      const f = await committed(() => fixture());

      async function applyCompetingEvidence() {
        const result = await committed(() =>
          hold === "pending refund"
            ? signed(f, "refund", providerRefund(f, null).id, "pending", 3500)
            : signed(
                f,
                "dispute",
                `dp_${randomUUID().replaceAll("-", "")}`,
                "under_review",
                3500,
              ),
        );

        expect(result.outcome).toBe("applied");
      }

      await (hold === "reservation"
        ? committed(() => parkRefund(f, 3500))
        : applyCompetingEvidence());

      const event = await deliver(
        f,
        "refund.updated",
        providerRefund(f, null, 4000),
      );

      await deferRefund(event);
      await expect(refundRoom(f)).resolves.toBe(2500);

      const loss = (amount: number) =>
        committed(() =>
          signed(
            f,
            "dispute",
            `du_${randomUUID().replaceAll("-", "")}`,
            "lost",
            amount,
          ),
        );

      expect((await loss(6501)).outcome).toBe("applied");
      expect((await loss(1)).outcome).toBe("applied");
      expect(readRow(await booked(f)).facts).toEqual([10_000, 3500]);

      const lost = await db.query(
        "select amount_cents::int told, gift_cents::int taken from public.gift_disputes where donation_id=$1 and status='lost' order by amount_cents",
        [f.intake.donationId],
      );

      expect(readRows(lost.rows)).toEqual([
        { told: 1, taken: 0 },
        { told: 6501, taken: 6500 },
      ]);
    },
  );

  it("records the refund Core sent itself while a dispute above what it leaves is open", async () => {
    const f = await committed(() => fixture());
    const id = await committed(() => parkRefund(f, 3500));
    const dispute = `du_${randomUUID().replaceAll("-", "")}`;

    const opened = await committed(() =>
      signed(f, "dispute", dispute, "needs_response", 10_000),
    );

    expect(opened.outcome).toBe("applied");
    await expect(
      committed(() =>
        signed(f, "refund", providerRefund(f, id).id, "succeeded", 3500, id),
      ),
    ).resolves.toMatchObject({ outcome: "applied" });
    await expect(
      committed(() => signed(f, "dispute", dispute, "lost", 10_000)),
    ).resolves.toMatchObject({ outcome: "applied" });
    expect(readRow(await booked(f))).toMatchObject({
      refunded: 3500,
      facts: [10_000, 6500, 0],
      confirmed: 1,
    });
  });

  it.each(["pending evidence", "claimed attempt"])(
    "covers a dispute and a concurrent %s before reducing the gift",
    (kind) =>
      inTx(db, async () => {
        const f = await fixture();
        expect((await setPolicy(f.admin, "one_approver")).ok).toBe(true);
        const ref = `re_${randomUUID().replaceAll("-", "")}`;

        async function claimRefund() {
          expect(
            (
              await db.query(
                "insert into public.contribution_refund_attempts(tenant_id,donation_id,idempotency_key,requested_amount,state) values($1,$2,$3,2000,'claimed')",
                [f.A.tenant, f.intake.donationId, randomUUID()],
              )
            ).rowCount,
          ).toBe(1);
        }

        async function increaseAndHold() {
          const increased = await beforeOnlinePaymentLimit(db, () =>
            asCaller(
              db,
              f.admin,
              "select public.correct_posted_gift($1,0,$2,'amount_correction',$3,'Reviewed increase',true) r",
              [f.gift, randomUUID(), { amountCents: 20_000 }],
            ),
          );

          expect(readCommand(increased.rows[0]).status).toBe("applied");
          await signed(f, "refund", ref, "pending", 2000);
        }

        await (kind === "pending evidence" ? increaseAndHold() : claimRefund());

        const dispute = `du_${randomUUID().replaceAll("-", "")}`;
        await signed(f, "dispute", dispute, "needs_response", 6000);

        const available = async () =>
          Number(
            readRow(
              (
                await db.query(
                  "select private.available_dispute_cents($1,$2,null,null,null) cents",
                  [f.A.tenant, f.intake.donationId],
                )
              ).rows[0],
            ).cents,
          );

        await expect(available()).resolves.toBe(2000);

        const correct = (total: number) =>
          asCaller(
            db,
            f.admin,
            "select public.correct_posted_gift($1,$4,$2,'amount_correction',$3,'Reviewed balance',true) r",
            [
              f.gift,
              randomUUID(),
              { amountCents: total },
              kind === "pending evidence" ? 1 : 0,
            ],
          );

        expect((await correct(7999)).code).toBe("22023");
        expect(readCommand((await correct(8000)).rows[0]).status).toBe(
          "applied",
        );
        await expect(available()).resolves.toBe(0);
        expect(
          (await signed(f, "dispute", dispute, "lost", 6000)).outcome,
        ).toBe("applied");
      }),
  );

  it("includes deferred open-dispute evidence in the proposed posted balance when installed", async (ctx) => {
    const installed = await db.query(
      "select to_regprocedure('private.reviewed_open_dispute_events(uuid,uuid)') is not null as present",
    );

    if (!readBoolean(readRow(installed.rows[0]).present)) {
      ctx.skip("Requires the reviewed-dispute migration");

      return;
    }

    await inTx(db, async () => {
      const f = await fixture();
      expect((await setPolicy(f.admin, "one_approver")).ok).toBe(true);
      expect(
        (
          await db.query(
            "insert into public.contribution_refund_attempts(tenant_id,donation_id,idempotency_key,requested_amount,state) values($1,$2,$3,3500,'claimed')",
            [f.A.tenant, f.intake.donationId, randomUUID()],
          )
        ).rowCount,
      ).toBe(1);

      const dispute = `dp_${randomUUID().replaceAll("-", "")}`;

      expect(
        (await signed(f, "dispute", dispute, "needs_response", 1000)).outcome,
      ).toBe("applied");
      expect(
        (await signed(f, "dispute", dispute, "needs_response", 7000)).outcome,
      ).toBe("needs_review");
      expect(
        (
          await asCaller(
            db,
            f.admin,
            "select public.correct_posted_gift($1,0,$2,'amount_correction',$3,'Reviewed correction',true) r",
            [f.gift, randomUUID(), { amountCents: 9000 }],
          )
        ).code,
      ).toBe("22023");
    });
  });

  it("releases the posted local-update-failed attempt after its signed failure", () =>
    inTx(db, async () => {
      const f = await fixture();
      const id = `re_${randomUUID().replaceAll("-", "")}`;
      expect(
        (
          await db.query(
            "insert into public.contribution_refund_attempts(tenant_id,donation_id,idempotency_key,requested_amount,state,provider_reference_id,provider_outcome,finalized_at) values($1,$2,$3,4000,'finalized',$4,$5,now())",
            [
              f.A.tenant,
              f.intake.donationId,
              randomUUID(),
              id,
              { status: "local_update_failed", referenceId: id },
            ],
          )
        ).rowCount,
      ).toBe(1);
      expect(
        (
          await db.query(
            "update public.donations set refund_amount=4000,stripe_refund_ids=array[$2::text],refunded_at=now() where id=$1",
            [f.intake.donationId, id],
          )
        ).rowCount,
      ).toBe(1);

      const balance = async () =>
        readRows(
          (
            await db.query(
              "select refund_amount::int refunded,private.available_dispute_cents(tenant_id,id,null,null,null)::int available from public.donations where id=$1",
              [f.intake.donationId],
            )
          ).rows,
        )[0];

      await expect(balance()).resolves.toEqual({
        refunded: 4000,
        available: 6000,
      });
      await signed(f, "refund", id, "failed", 4000);
      await expect(balance()).resolves.toEqual({
        refunded: 0,
        available: 10_000,
      });
    }));

  it("keeps the open dispute reservation covered by an amount correction", () =>
    inTx(db, async () => {
      const f = await fixture();
      expect((await setPolicy(f.admin, "one_approver")).ok).toBe(true);
      await signed(
        f,
        "dispute",
        `du_${randomUUID().replaceAll("-", "")}`,
        "needs_response",
        6000,
      );

      const change = (total: number) =>
        asCaller(
          db,
          f.admin,
          "select public.correct_posted_gift($1,0,$2,'amount_correction',$3,'Reviewed amount',true) r",
          [f.gift, randomUUID(), { amountCents: total }],
        );

      expect((await change(5000)).code).toBe("22023");
      expect(readCommand((await change(6000)).rows[0]).status).toBe("applied");
    }));

  it("refuses a new live refund before any reservation or queued operation", () =>
    inTx(db, async () => {
      const f = await fixture();
      await enable(f.A.tenant);
      expect((await setPolicy(f.admin, "one_approver")).ok).toBe(true);
      await replica(
        db,
        "update public.payment_account_bindings set livemode=true where id=$1",
        [f.A.binding],
      );
      await replica(
        db,
        "update public.donations set livemode=true where id=$1",
        [f.intake.donationId],
      );
      expect((await refund(f.admin, f.gift, 100)).code).toBe("55000");
      await expect(refundWrites(f)).resolves.toEqual({
        reserved: 0,
        queued: 0,
      });
    }));

  it("refuses an unpaid intake and an open dispute before reserving anything", () =>
    inTx(db, async () => {
      const f = await fixture();
      await enable(f.A.tenant);
      await setPolicy(f.admin, "one_approver");
      const dispute = `du_${randomUUID().replaceAll("-", "")}`;
      await signed(f, "dispute", dispute, "needs_response", 1000);
      expect((await refund(f.admin, f.gift, 1)).code).toBe("55000");
      await signed(f, "dispute", dispute, "won", 1000);
      expect(
        (
          await db.query(
            "select id from public.gift_disputes where tenant_id=$1 and status='open'",
            [f.A.tenant],
          )
        ).rowCount,
      ).toBe(0);
      await replica(
        db,
        "update public.donations set status='pending' where id=$1",
        [f.intake.donationId],
      );
      expect((await refund(f.admin, f.gift, 1)).code).toBe("55000");
      expect(
        readInteger(
          readRow(
            (
              await db.query(
                "select count(*)::int n from private.posted_refund_reservations where posted_gift_id=$1",
                [f.gift],
              )
            ).rows[0],
          ).n,
        ),
      ).toBe(0);
    }));

  it.each([5000, 7000])(
    "serializes independent sessions reserving 7000 and %i cents",
    async (competing) => {
      const right = new Client({ connectionString: ADMIN_URL });
      await right.connect();

      try {
        await db.query("BEGIN");
        const f = await fixture();
        await enable(f.A.tenant);
        await setPolicy(f.admin, "one_approver");
        await db.query("COMMIT");
        expect(
          (
            await right.query(
              "SELECT has_column_privilege('tenant_guard', 'public.donations', 'status', 'INSERT') AS can_insert_status",
            )
          ).rows,
        ).toEqual([{ can_insert_status: false }]);
        await db.query("BEGIN");
        await right.query("BEGIN");
        expect((await refund(f.admin, f.gift, 7000)).ok).toBe(true);
        const pid = await pidOf(right);

        const rival = asCaller(
          right,
          f.other,
          "select public.request_gift_refund($1,$2,null,$3,'Reviewed refund',true) r",
          [f.gift, competing, randomUUID()],
        );

        const blocked = await blockedBy(db, pid);
        await db.query("COMMIT");
        const result = await rival;
        expect(blocked).toBe(true);
        expect(result.code).toBe("22023");
      } finally {
        await db.query("ROLLBACK");
        await right.query("ROLLBACK");
        await right.end();
      }
    },
  );
});
