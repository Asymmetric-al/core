import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  createStripeProviderFake,
  refundPage,
} from "../../../fixtures/stripe-provider-fake";
import { runWorker } from "./wp8a-p2r2a-worker";
import {
  ADMIN_URL,
  GUARD_TEST_REVOKES,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  claim,
  claimEvent,
  existingDonor,
  feeFund,
  giftIntake,
  giftOf,
  inTx,
  launch,
  makeDue,
  outcomeOf,
  pay,
  removeTwoTenants,
  report,
  role,
  seedTwoTenants,
  staff,
  storeEvent,
  windowEndsIn,
  worker,
} from "./wp8a-rest2a-harness";
import type { Line, Side, Staff } from "./wp8a-rest2a-harness";
import {
  readCommand,
  readDueReceipts,
  readInteger,
  readRow,
  readRowId,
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

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const HASH_A = "a".repeat(64);

type QueueRow = {
  label_row: boolean;
  version: number | null;
  fact: string | null;
  reason: string;
  disposition: string | null;
  completed: boolean;
};

const target = (
  version: number,
  fact: string,
  reason: string,
  disposition: string | null = null,
): QueueRow => ({
  label_row: false,
  version,
  fact,
  reason,
  disposition,
  completed: true,
});

describe.skipIf(!ADMIN_URL)(
  "receipt owed by every money fact is recorded and released to mail (real stack, two organizations; D-18, AL-2681 RC1-9: new targets are no longer held)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function asRole<T>(name: "service_role", fn: () => Promise<T>) {
      await role(db, null);
      await db.query(
        "select pg_catalog.set_config('app.current_tenant_id','',true)",
      );
      await role(db, name);

      try {
        return await fn();
      } finally {
        await role(db, null);
      }
    }

    async function rpc(sql: string, args: unknown[]) {
      const r = await asRole("service_role", () => attempt(db, sql, args));

      if (!r.ok) {
        throw new Error(`${r.code} ${r.message}`);
      }

      return readCommand(r.rows[0]);
    }

    async function split(side: Side, missionary?: string): Promise<Line[]> {
      return [
        { amount: 6000 },
        { amount: 3900, missionary },
        { amount: 100, fund: await feeFund(db, side), fee: true },
      ];
    }

    async function stage(
      side: Side,
      surname: string,
      options: {
        lines?: Line[];
        taxId?: string | null;
        autoPost?: boolean;
      } = {},
    ) {
      const admin = await staff(db, side, "admin");
      const finance = await staff(db, side, "finance");
      const taxId = "taxId" in options ? options.taxId : "99-0011223";

      await db.query("update public.legal_entities set tax_id=$2 where id=$1", [
        side.entity,
        taxId,
      ]);

      outcomeOf(
        await asCaller(
          db,
          admin,
          "select public.set_auto_posting_enabled($1,$2,$3) r",
          [side.tenant, options.autoPost ?? false, "Configure posting lane"],
        ),
      );

      const email = `${randomUUID()}@example.test`;

      const donor = await existingDonor(db, side, {
        name: `Ada ${surname}`,
        email,
      });

      const intake = await giftIntake(db, side, {
        lines: options.lines ?? (await split(side)),
        contact: { email, first: "Ada", last: surname },
      });

      const { pi } = await pay(db, intake);
      const row = readStagedGift(await giftOf(db, intake.donationId));
      expect(row.donor_id).toBe(donor);

      return {
        side,
        admin,
        finance,
        donor,
        pi,
        donation: intake.donationId,
        stageId: row.id,
      };
    }

    type Stage = Awaited<ReturnType<typeof stage>>;

    async function change(
      s: Stage,
      kind: "dispute" | "refund",
      amount: number,
      status: string,
      id = (kind === "refund" ? "re_" : "dp_") +
        randomUUID().replaceAll("-", ""),
    ) {
      const refundType =
        status === "failed" ? "refund.failed" : "refund.updated";

      const type = kind === "dispute" ? "charge.dispute.updated" : refundType;

      const event = await storeEvent(db, s.side, {
        type,
        payload: (base) => ({
          ...base,
          data: {
            object: {
              object: kind,
              id,
              amount,
              status,
              currency: "usd",
              livemode: false,
              payment_intent: s.pi,
            },
          },
        }),
      });

      const c = await claimEvent(db, event.id);
      await expect(
        rpc("select public.defer_payment_event($1,$2) r", [
          event.id,
          c.attempt,
        ]),
      ).resolves.toMatchObject({ outcome: "deferred" });

      const claimed = await rpc(`select public.claim_deferred_${kind}($1) r`, [
        event.id,
      ]);

      expect(claimed.claimed).toBe(true);

      await rpc(`select public.reduce_deferred_${kind}($1,$2) r`, [
        event.id,
        claimed.attempt,
      ]);

      return id;
    }

    async function revisionOfStage(s: Stage) {
      return readText(
        readRow(
          (
            await db.query(
              "select updated_at::text rev from public.staged_gifts where id=$1",
              [s.stageId],
            )
          ).rows[0],
        ).rev,
      );
    }

    async function approvePost(
      s: Stage,
      key = randomUUID(),
      expectedRevision?: string,
    ) {
      const rev = expectedRevision ?? (await revisionOfStage(s));

      return await asCaller(
        db,
        s.finance,
        "select public.approve_and_post_staged_gift($1,$2,$3,$4,$5) r",
        [s.side.tenant, s.stageId, rev, key, "Post receipt obligation fixture"],
      );
    }

    async function posted(s: Stage) {
      const result = await approvePost(s);
      expect(result.ok, result.message).toBe(true);

      return readText(readCommand(result.rows[0]).posted_gift_id);
    }

    async function factsOf(tenant: string, gift: string) {
      return (
        await db.query<{
          id: string;
          v: number;
          reason: string;
          total: number;
        }>(
          `select id, facts_version v, fact_reason reason, total_amount_cents::int total
             from public.gift_receipt_facts
            where tenant_id=$1 and posted_gift_id=$2
            order by facts_version`,
          [tenant, gift],
        )
      ).rows;
    }

    async function queueOf(tenant: string, gift: string): Promise<QueueRow[]> {
      return (
        await db.query<QueueRow>(
          `select q.previous_facts_id is not null label_row, s.facts_version version,
                  s.fact_reason fact, q.mail_reason reason, q.mail_disposition disposition,
                  q.completed_at is not null completed
             from private.receipt_reissues q
             left join public.gift_receipt_facts s
               on s.tenant_id=q.tenant_id and s.id=q.successor_facts_id
            where q.tenant_id=$1 and q.posted_gift_id=$2
            order by s.facts_version nulls first, q.id`,
          [tenant, gift],
        )
      ).rows;
    }

    async function holdAsHistorical(tenant: string, gift: string) {
      await db.query(
        "update private.receipt_reissues set mail_disposition='held' where tenant_id=$1 and posted_gift_id=$2 and previous_facts_id is null and mail_disposition is null",
        [tenant, gift],
      );
    }

    async function tenantQueue(tenant: string) {
      return (
        await db.query<{
          id: string;
          posted_gift_id: string;
          previous_facts_id: string | null;
          successor_facts_id: string | null;
          mail_reason: string;
          mail_disposition: string;
          primary_delivery_id: string | null;
          completed_at: string | null;
          requested_at: string;
        }>(
          "select id, posted_gift_id, previous_facts_id, successor_facts_id, mail_reason, mail_disposition, primary_delivery_id, completed_at::text, requested_at::text from private.receipt_reissues where tenant_id=$1 order by id",
          [tenant],
        )
      ).rows;
    }

    async function tenantLogs(tenant: string) {
      return (
        await db.query<
          Pick<
            Tables<"email_send_logs">,
            | "id"
            | "staged_gift_id"
            | "idempotency_key"
            | "purpose"
            | "status"
            | "error_code"
            | "metadata"
          >
        >(
          "select id, staged_gift_id, idempotency_key, purpose, status, error_code, metadata from public.email_send_logs where tenant_id=$1 order by id",
          [tenant],
        )
      ).rows;
    }

    async function populateControl(side: Side, surname = "Control") {
      const controlStage = await stage(side, surname);
      const gift = await posted(controlStage);
      const queue = await tenantQueue(side.tenant);
      const logs = await tenantLogs(side.tenant);
      await expect(queueOf(side.tenant, gift)).resolves.toEqual([
        target(1, "initial", "first"),
      ]);
      expect(logs).toEqual([]);

      return { stage: controlStage, gift, queue, logs };
    }

    async function expectNoMail(...tenants: string[]) {
      expect(
        readInteger(
          readRow(
            (
              await db.query(
                "select count(*)::int n from public.email_send_logs where tenant_id=any($1::uuid[])",
                [tenants],
              )
            ).rows[0],
          ).n,
        ),
      ).toBe(0);
    }

    async function markFileReady(factsId: string) {
      await db.query(
        `update public.gift_receipt_files
            set status='ready', pending_reason=null, sha256=$2, byte_size=64, rendered_at=clock_timestamp(),
                prior_delivery_checked_at=coalesce(prior_delivery_checked_at, clock_timestamp())
          where facts_id=$1`,
        [factsId, HASH_A],
      );
    }

    async function revision(tenant: string, gift: string) {
      return readInteger(
        readRow(
          (
            await db.query(
              "select revision from private.posted_gift_revision_state where tenant_id=$1 and posted_gift_id=$2",
              [tenant, gift],
            )
          ).rows[0],
        ).revision,
      );
    }

    const setPolicy = (who: Staff) =>
      asCaller(
        db,
        who,
        "select public.set_contribution_approval_policy($1,'{}','{}',$2,true) r",
        ["one_approver", "Finance policy"],
      );

    it("records one released first target for an eligible gift posted automatically or by staff, replays both identically, and none for an ineligible gift (D-18, AL-2681 RC1-9: a new target is released to mail, not held)", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const control = await populateControl(B);

        const auto = await stage(A, "Automatic", { autoPost: true });

        const autoRes = await rpc("select public.auto_post_staged_gift($1) r", [
          auto.stageId,
        ]);

        expect(autoRes).toMatchObject({
          outcome: "posted",
          receipt_eligibility: "eligible",
        });
        const autoGift = readText(autoRes.posted_gift_id);
        await expect(queueOf(A.tenant, autoGift)).resolves.toEqual([
          target(1, "initial", "first"),
        ]);
        await expect(
          rpc("select public.auto_post_staged_gift($1) r", [auto.stageId]),
        ).resolves.toMatchObject({ outcome: "already_posted" });
        await expect(queueOf(A.tenant, autoGift)).resolves.toEqual([
          target(1, "initial", "first"),
        ]);

        const human = await stage(A, "Approved");
        const key = randomUUID();
        const rev = await revisionOfStage(human);
        const first = await approvePost(human, key, rev);
        expect(first.ok, first.message).toBe(true);
        const body = readCommand(first.rows[0]);
        const gift = readText(body.posted_gift_id);
        const rowsBefore = await tenantQueue(A.tenant);
        await expect(queueOf(A.tenant, gift)).resolves.toEqual([
          target(1, "initial", "first"),
        ]);

        const replay = await approvePost(human, key, rev);
        expect(replay.ok, replay.message).toBe(true);
        expect(readRow(replay.rows[0]).r).toEqual({ ...body, duplicate: true });
        await expect(tenantQueue(A.tenant)).resolves.toEqual(rowsBefore);
        await expect(tenantQueue(B.tenant)).resolves.toEqual(control.queue);
        await expect(tenantLogs(B.tenant)).resolves.toEqual(control.logs);

        const ineligible = await stage(B, "NoTaxId", { taxId: null });
        const ineligibleGift = await posted(ineligible);
        expect(
          readRow(
            (
              await db.query(
                "select receipt_eligibility from public.posted_gifts where id=$1",
                [ineligibleGift],
              )
            ).rows[0],
          ).receipt_eligibility,
        ).not.toBe("eligible");
        await expect(factsOf(B.tenant, ineligibleGift)).resolves.toEqual([]);
        await expect(queueOf(B.tenant, ineligibleGift)).resolves.toEqual([]);
        await expect(tenantQueue(B.tenant)).resolves.toEqual(control.queue);
        await expect(tenantLogs(B.tenant)).resolves.toEqual(control.logs);
        await expectNoMail(A.tenant, B.tenant);
      }));

    it("records one first target for net version 1 when money went back before posting, and no row when the net is zero (D-18, AL-2681 returned-gift closing state: a gift whose whole amount went back before posting is closed as voided when the last return arrives, so resolving its hold and approving it are refused with staged_gift_refunded_or_closed, where the hold used to resolve and the posting refused it as exhausted)", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const control = await populateControl(B);

        const s = await stage(A, "ReturnedBefore");
        await change(s, "refund", 3000, "succeeded");
        const gift = await posted(s);
        expect(
          (await factsOf(A.tenant, gift)).map((f) => [f.v, f.reason, f.total]),
        ).toEqual([[1, "initial", 7000]]);
        await expect(queueOf(A.tenant, gift)).resolves.toEqual([
          target(1, "initial", "first"),
        ]);
        await expect(tenantQueue(B.tenant)).resolves.toEqual(control.queue);
        await expect(tenantLogs(B.tenant)).resolves.toEqual(control.logs);

        const zero = await stage(B, "ZeroNet");
        await change(zero, "dispute", 6000, "lost");
        await change(zero, "refund", 4000, "succeeded");

        const zeroHolds = async () =>
          (
            await db.query<Pick<Tables<"staged_gift_holds">, "id" | "reason">>(
              "select id, reason from public.staged_gift_holds where tenant_id=$1 and staged_gift_id=$2 and resolved_at is null order by id",
              [B.tenant, zero.stageId],
            )
          ).rows;

        const heldBefore = await zeroHolds();
        expect(heldBefore.map((hold) => hold.reason)).toEqual([
          "dispute_review",
        ]);
        expect(
          (
            await db.query(
              "select status, review_reason from public.staged_gifts where tenant_id=$1 and id=$2",
              [B.tenant, zero.stageId],
            )
          ).rows,
        ).toEqual([
          {
            status: "voided",
            review_reason:
              "Full amount returned by refunds and a lost payment dispute before posting.",
          },
        ]);

        for (const hold of heldBefore) {
          await expect(
            asCaller(
              db,
              zero.finance,
              "select public.resolve_gift_hold($1,$2,$3) r",
              [B.tenant, hold.id, "Reviewed pre-post hold"],
            ),
          ).resolves.toMatchObject({
            ok: false,
            code: "23514",
            message: "staged_gift_refunded_or_closed",
          });
        }

        await expect(zeroHolds()).resolves.toEqual(heldBefore);
        await expect(approvePost(zero)).resolves.toMatchObject({
          ok: false,
          code: "23514",
          message: "staged_gift_refunded_or_closed",
        });
        await expect(tenantQueue(B.tenant)).resolves.toEqual(control.queue);
        await expect(tenantLogs(B.tenant)).resolves.toEqual(control.logs);
        await expectNoMail(A.tenant, B.tenant);
      }));

    it("records a released money target for each provider refund that leaves money, closes older targets, records none for a full refund, and never touches the other organization (D-18, AL-2681 RC1-9: a new target is released to mail, not held)", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const control = await populateControl(B);

        const s = await stage(A, "Refunds");
        const gift = await posted(s);

        const partial = await change(s, "refund", 3000, "succeeded");
        await expect(queueOf(A.tenant, gift)).resolves.toEqual([
          target(1, "initial", "first", "superseded"),
          target(2, "refund", "money"),
        ]);

        await change(s, "refund", 3000, "succeeded", partial);
        expect((await factsOf(A.tenant, gift)).map((f) => f.total)).toEqual([
          10_000, 7000,
        ]);
        await expect(queueOf(A.tenant, gift)).resolves.toEqual([
          target(1, "initial", "first", "superseded"),
          target(2, "refund", "money"),
        ]);

        await change(s, "refund", 3000, "failed", partial);
        await change(s, "refund", 10_000, "succeeded");
        expect(
          (await factsOf(A.tenant, gift)).map((f) => [f.v, f.reason, f.total]),
        ).toEqual([
          [1, "initial", 10_000],
          [2, "refund", 7000],
          [3, "refund", 10_000],
          [4, "void", 0],
        ]);
        await expect(queueOf(A.tenant, gift)).resolves.toEqual([
          target(1, "initial", "first", "superseded"),
          target(2, "refund", "money", "superseded"),
          target(3, "refund", "money", "not_due"),
        ]);

        await expect(tenantQueue(B.tenant)).resolves.toEqual(control.queue);
        await expect(tenantLogs(B.tenant)).resolves.toEqual(control.logs);
        await expectNoMail(A.tenant, B.tenant);
      }));

    it("records a released money target when a staff refund's provider result is read later (D-18, AL-2681 RC1-9: a new target is released to mail, not held)", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const control = await populateControl(B);
        const s = await stage(A, "StaffRefund");
        const gift = await posted(s);

        await db.query(
          "insert into private.staff_refund_activation(tenant_id) values($1)",
          [A.tenant],
        );
        expect((await setPolicy(s.admin)).ok).toBe(true);

        const requested = await asCaller(
          db,
          s.admin,
          "select public.request_gift_refund($1,$2,$3,$4,$5,true) r",
          [gift, 7000, null, randomUUID(), "Reviewed refund"],
        );

        expect(requested.ok, requested.message).toBe(true);
        const id = readText(readCommand(requested.rows[0]).id);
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
        await expect(queueOf(A.tenant, gift)).resolves.toEqual([
          target(1, "initial", "first"),
        ]);

        const fake = createStripeProviderFake();
        fake.script(
          refundPage([
            {
              object: "refund",
              id: `re_${randomUUID().replaceAll("-", "")}`,
              amount: 7000,
              currency: "usd",
              status: "succeeded",
              payment_intent: s.pi,
              metadata: { asym_operation: id, asym_intake: s.donation },
            },
          ]),
        );
        await runWorker(db, id, fake);
        expect(fake.requests().map((r) => r.method)).toEqual(["GET"]);

        expect(
          (await factsOf(A.tenant, gift)).map((f) => [f.reason, f.total]),
        ).toEqual([
          ["initial", 10_000],
          ["refund", 3000],
        ]);
        await expect(queueOf(A.tenant, gift)).resolves.toEqual([
          target(1, "initial", "first", "superseded"),
          target(2, "refund", "money"),
        ]);
        await expect(tenantQueue(B.tenant)).resolves.toEqual(control.queue);
        await expect(tenantLogs(B.tenant)).resolves.toEqual(control.logs);
        await expectNoMail(A.tenant, B.tenant);
      }));

    it("records released money targets for partial and full dispute losses and for money won back (D-18, AL-2681 RC1-9: a new target is released to mail, not held)", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const control = await populateControl(B);

        const partial = await stage(A, "PartialLoss");
        const partialGift = await posted(partial);
        const dp = await change(partial, "dispute", 2000, "lost");
        await change(partial, "dispute", 2000, "won", dp);
        expect(
          (await factsOf(A.tenant, partialGift)).map((f) => [
            f.reason,
            f.total,
          ]),
        ).toEqual([
          ["initial", 10_000],
          ["dispute", 8000],
          ["dispute", 10_000],
        ]);
        await expect(queueOf(A.tenant, partialGift)).resolves.toEqual([
          target(1, "initial", "first", "superseded"),
          target(2, "dispute", "money", "superseded"),
          target(3, "dispute", "money"),
        ]);

        const full = await stage(A, "FullLoss");
        const fullGift = await posted(full);
        const lost = await change(full, "dispute", 10_000, "lost");
        await expect(queueOf(A.tenant, fullGift)).resolves.toEqual([
          target(1, "initial", "first", "not_due"),
        ]);
        await change(full, "dispute", 10_000, "won", lost);
        expect(
          (await factsOf(A.tenant, fullGift)).map((f) => [f.reason, f.total]),
        ).toEqual([
          ["initial", 10_000],
          ["void", 0],
          ["dispute", 10_000],
        ]);
        await expect(queueOf(A.tenant, fullGift)).resolves.toEqual([
          target(1, "initial", "first", "not_due"),
          target(3, "dispute", "money"),
        ]);
        await expect(tenantQueue(B.tenant)).resolves.toEqual(control.queue);
        await expect(tenantLogs(B.tenant)).resolves.toEqual(control.logs);
        await expectNoMail(A.tenant, B.tenant);
      }));

    it("records a money target for an amount correction and carries that unsent money receipt through a fund correction that keeps the total (D-18, AL-2681 receipt mail gates: a correction that keeps the total carries the reason of an unsent first or money receipt, where it used to record a source correction and lose the owed receipt)", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const control = await populateControl(B);
        const s = await stage(A, "Corrections");
        const gift = await posted(s);
        expect((await setPolicy(s.admin)).ok).toBe(true);

        const amount = await asCaller(
          db,
          s.admin,
          "select public.correct_posted_gift($1,$2,$3,'amount_correction',$4,'Correct posted amount',true) r",
          [
            gift,
            await revision(A.tenant, gift),
            randomUUID(),
            { amountCents: 9000 },
          ],
        );

        expect(amount.ok, amount.message).toBe(true);

        const fund = readRowId(
          (
            await db.query(
              "insert into public.funds(tenant_id,legal_entity_id,name,public_visibility) values($1,$2,'Replacement fund','direct_link_only') returning id",
              [A.tenant, A.entity],
            )
          ).rows[0],
        );

        const line = readRowId(
          (
            await db.query(
              "select id from public.posted_gift_lines where posted_gift_id=$1 and line_number=1",
              [gift],
            )
          ).rows[0],
        );

        const fundCorrection = await asCaller(
          db,
          s.admin,
          "select public.correct_posted_gift($1,$2,$3,'fund_correction',$4,'Change fund',true) r",
          [
            gift,
            await revision(A.tenant, gift),
            randomUUID(),
            { lineId: line, fundId: fund },
          ],
        );

        expect(fundCorrection.ok, fundCorrection.message).toBe(true);
        expect(
          (await factsOf(A.tenant, gift)).map((f) => [f.reason, f.total]),
        ).toEqual([
          ["initial", 10_000],
          ["correction", 9000],
          ["correction", 9000],
        ]);
        await expect(queueOf(A.tenant, gift)).resolves.toEqual([
          target(1, "initial", "first", "superseded"),
          target(2, "correction", "money", "superseded"),
          target(3, "correction", "money"),
        ]);
        await expect(tenantQueue(B.tenant)).resolves.toEqual(control.queue);
        await expect(tenantLogs(B.tenant)).resolves.toEqual(control.logs);
        await expectNoMail(A.tenant, B.tenant);
      }));

    it("carries the unsent first receipt through a designation correction whose total does not change (D-18, AL-2681 receipt mail gates: a correction that keeps the total carries the reason of an unsent first or money receipt, where it used to record a source correction and lose the owed receipt)", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const control = await populateControl(B);
        const s = await stage(A, "DesignationCorrection");
        const gift = await posted(s);
        expect((await setPolicy(s.admin)).ok).toBe(true);

        const line = readRowId(
          (
            await db.query(
              "select id from public.posted_gift_lines where posted_gift_id=$1 and line_number=1",
              [gift],
            )
          ).rows[0],
        );

        const designation = await asCaller(
          db,
          s.admin,
          "select public.correct_posted_gift($1,$2,$3,'designation_correction',$4,'Change designation',true) r",
          [
            gift,
            await revision(A.tenant, gift),
            randomUUID(),
            { lineId: line, designation: "Updated mission designation" },
          ],
        );

        expect(designation.ok, designation.message).toBe(true);
        expect(
          (await factsOf(A.tenant, gift)).map((f) => [f.reason, f.total]),
        ).toEqual([
          ["initial", 10_000],
          ["correction", 10_000],
        ]);
        expect(
          (
            await db.query(
              "select lines_snapshot->0->>'label' label from public.gift_receipt_facts where tenant_id=$1 and posted_gift_id=$2 and facts_version=2",
              [A.tenant, gift],
            )
          ).rows,
        ).toEqual([{ label: "Updated mission designation" }]);
        await expect(queueOf(A.tenant, gift)).resolves.toEqual([
          target(1, "initial", "first", "superseded"),
          target(2, "correction", "first"),
        ]);
        await expect(tenantQueue(B.tenant)).resolves.toEqual(control.queue);
        await expect(tenantLogs(B.tenant)).resolves.toEqual(control.logs);
        await expectNoMail(A.tenant, B.tenant);
      }));

    it("records no mail-only row for a restricted-label fact", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const control = await populateControl(B);
        const missionary = await worker(db, A, "standard");

        const party = readText(
          readRow(
            (
              await db.query(
                "select party_id from public.missionaries where tenant_id=$1 and id=$2",
                [A.tenant, missionary],
              )
            ).rows[0],
          ).party_id,
        );

        const gift = await posted(
          await stage(A, "Restricted", { lines: await split(A, missionary) }),
        );

        await db.query(
          "update public.parties set do_not_publish=true where id=$1",
          [party],
        );
        await db.query("select private.process_receipt_reissues(25)");

        const facts = await factsOf(A.tenant, gift);
        expect(facts.map((f) => f.reason)).toEqual([
          "initial",
          "worker_restricted",
        ]);

        expect(
          (
            await db.query(
              "select previous_facts_id from private.receipt_reissues where successor_facts_id=$1",
              [must(facts[1]).id],
            )
          ).rows,
        ).toEqual([{ previous_facts_id: must(facts[0]).id }]);
        expect(
          readInteger(
            readRow(
              (
                await db.query(
                  "select count(*)::int n from private.receipt_reissues where posted_gift_id=$1 and previous_facts_id is null",
                  [gift],
                )
              ).rows[0],
            ).n,
          ),
        ).toBe(1);
        await expect(tenantQueue(B.tenant)).resolves.toEqual(control.queue);
        await expect(tenantLogs(B.tenant)).resolves.toEqual(control.logs);
        await expectNoMail(A.tenant, B.tenant);
      }));

    it("leaves no row behind when a posting or a refund rolls back", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const control = await populateControl(B);
        const s = await stage(A, "Rollback");

        await db.query("savepoint posting");
        await expect(queueOf(A.tenant, await posted(s))).resolves.toHaveLength(
          1,
        );
        await db.query("rollback to savepoint posting");
        await expect(tenantQueue(A.tenant)).resolves.toEqual([]);

        const gift = await posted(s);
        await db.query("savepoint refunding");
        await change(s, "refund", 2500, "succeeded");
        await expect(queueOf(A.tenant, gift)).resolves.toHaveLength(2);
        await db.query("rollback to savepoint refunding");
        await expect(queueOf(A.tenant, gift)).resolves.toEqual([
          target(1, "initial", "first"),
        ]);
        await expect(tenantQueue(B.tenant)).resolves.toEqual(control.queue);
        await expect(tenantLogs(B.tenant)).resolves.toEqual(control.logs);
        await expectNoMail(A.tenant, B.tenant);
      }));

    it("holds every target written before the hold lifted from mail: the sweep lists none, an open forged against a held row is refused, and no email log is written (D-18, AL-2681 RC1-9: new targets are released, so this gift's targets are held as historical rows)", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const control = await populateControl(B);
        const s = await stage(A, "Held");
        const gift = await posted(s);
        await change(s, "refund", 2000, "succeeded");
        await holdAsHistorical(A.tenant, gift);
        const [v1, v2] = await factsOf(A.tenant, gift);
        await markFileReady(must(v1).id);
        await markFileReady(must(v2).id);

        const swept = await asRole("service_role", () =>
          db.query(
            "select public.mail_delivery_sweep(200,'receipt','staged_gift') r",
          ),
        );

        expect(readCommand(swept.rows[0]).reissues).not.toContainEqual(
          expect.objectContaining({ staged_gift_id: s.stageId }),
        );
        expect(readCommand(swept.rows[0]).targets).not.toContainEqual(
          expect.objectContaining({ staged_gift_id: s.stageId }),
        );
        expect(
          readDueReceipts(
            readRow(
              (await db.query("select private.due_receipt_reissues(200) due"))
                .rows[0],
            ).due,
          ),
        ).not.toContainEqual(
          expect.objectContaining({ staged_gift_id: s.stageId }),
        );

        const forge = (facts: string) =>
          attempt(
            db,
            `insert into public.email_send_logs (
               tenant_id, idempotency_key, correlation_id, purpose, source_kind, source_id,
               staged_gift_id, recipient_kind, recipient_id, status, consent, request_digest, metadata
             )
             values ($1, $2, gen_random_uuid()::text, 'receipt', 'staged_gift', $3, $3, 'donor', $4, 'pending',
                     '{"allowed":true}'::jsonb, $5,
                     jsonb_build_object('restriction_reissue', $6::text, 'receipt_facts_id', $6::text))`,
            [
              A.tenant,
              `receipt-reissue/${facts}`,
              s.stageId,
              s.donor,
              HASH_A,
              facts,
            ],
          );

        await db.query("savepoint forged_target");
        await expect(forge(must(v2).id)).resolves.toMatchObject({
          ok: false,
          code: "40001",
        });
        await db.query("rollback to savepoint forged_target");

        const label = readRowId(
          (
            await db.query(
              `insert into public.gift_receipt_facts (
               tenant_id, posted_gift_id, legal_entity_id, donor_id, receipt_number, facts_version,
               fact_reason, donor_legal_name, donor_address, issuer_legal_name, issuer_country_code,
               issuer_tax_id, currency, gift_date, total_amount_cents, tax_deductible_amount_cents,
               issued_at, lines_snapshot)
             select tenant_id, posted_gift_id, legal_entity_id, donor_id, receipt_number, facts_version+1,
                    'worker_restricted', donor_legal_name, donor_address, issuer_legal_name, issuer_country_code,
                    issuer_tax_id, currency, gift_date, total_amount_cents, tax_deductible_amount_cents,
                    issued_at, lines_snapshot
               from public.gift_receipt_facts where id=$1
             returning id`,
              [must(v2).id],
            )
          ).rows[0],
        );

        await markFileReady(label);
        await db.query(
          `insert into private.receipt_reissues(tenant_id,posted_gift_id,previous_facts_id,successor_facts_id,completed_at,mail_reason,mail_disposition)
           values($1,$2,$3,$4,clock_timestamp(),'label','held')`,
          [A.tenant, gift, must(v2).id, label],
        );

        await db.query("savepoint forged_label");
        await expect(forge(label)).resolves.toMatchObject({
          ok: false,
          code: "40001",
        });
        await db.query("rollback to savepoint forged_label");

        await db.query("savepoint released_label");
        await db.query(
          "update private.receipt_reissues set mail_disposition=null where successor_facts_id=$1",
          [label],
        );
        await expect(forge(label)).resolves.toMatchObject({ ok: true });
        await db.query("rollback to savepoint released_label");

        await expect(tenantQueue(B.tenant)).resolves.toEqual(control.queue);
        await expect(tenantLogs(B.tenant)).resolves.toEqual(control.logs);
        await expectNoMail(A.tenant, B.tenant);
      }));

    it("keeps an ordinary staff first send and the file state people see as they are for a gift whose first target is held (D-18, AL-2681 RC1-9: a released first target owns the receipt, so this gift's target is held as a historical row)", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const control = await populateControl(B);
        const s = await stage(A, "OrdinarySend");
        const gift = await posted(s);
        const [v1] = await factsOf(A.tenant, gift);
        await expect(queueOf(A.tenant, gift)).resolves.toEqual([
          target(1, "initial", "first"),
        ]);
        await holdAsHistorical(A.tenant, gift);

        const pending = await asRole("service_role", () =>
          db.query(
            "select public.receipt_file_reissue_pending(r) held, r.status from public.gift_receipt_files r where r.facts_id=$1",
            [must(v1).id],
          ),
        );

        expect(pending.rows).toEqual([{ held: false, status: "pending" }]);

        const sendRow = await db.query(
          `insert into public.email_send_logs (
             tenant_id, idempotency_key, correlation_id, purpose, source_kind, source_id,
             staged_gift_id, recipient_kind, recipient_id, status, consent, request_digest, metadata
           )
           values ($1, $2, gen_random_uuid()::text, 'receipt', 'staged_gift', $3, $3, 'donor', $4, 'pending',
                   '{"allowed":true}'::jsonb, $5, jsonb_build_object('receipt_facts_id', $6::text))
           returning status, error_code`,
          [
            A.tenant,
            `donation-receipt/${randomUUID()}`,
            s.stageId,
            s.donor,
            HASH_A,
            must(v1).id,
          ],
        );

        expect(sendRow.rows).toEqual([{ status: "pending", error_code: null }]);
        await expect(tenantQueue(B.tenant)).resolves.toEqual(control.queue);
        await expect(tenantLogs(B.tenant)).resolves.toEqual(control.logs);
      }));

    it("never waits on a busy target: the producer skips it and a later producer for the gift closes it", async () => {
      const fx = await seedTwoTenants(db);
      const s1 = new Client({ connectionString: ADMIN_URL });
      const s2 = new Client({ connectionString: ADMIN_URL });

      try {
        await Promise.all([s1.connect(), s2.connect()]);
        await db.query("BEGIN");
        const gift = await posted(await stage(fx.A, "Busy"));
        const other = await posted(await stage(fx.B, "OtherGift"));
        const controlB = await posted(await stage(fx.B, "Control"));

        for (const statement of GUARD_TEST_REVOKES) {
          await db.query(statement);
        }

        await db.query("COMMIT");

        const controlBQueue = await queueOf(fx.B.tenant, controlB);
        expect(controlBQueue).toEqual([target(1, "initial", "first")]);
        const controlBLogs = await tenantLogs(fx.B.tenant);
        expect(controlBLogs).toEqual([]);

        const refundSql = `
          insert into public.gift_receipt_facts (
            tenant_id, posted_gift_id, legal_entity_id, donor_id, receipt_number, facts_version,
            fact_reason, donor_legal_name, donor_address, issuer_legal_name, issuer_country_code,
            issuer_tax_id, currency, gift_date, total_amount_cents, tax_deductible_amount_cents,
            issued_at, lines_snapshot)
          select tenant_id, posted_gift_id, legal_entity_id, donor_id, receipt_number, facts_version+1,
                 'refund', donor_legal_name, donor_address, issuer_legal_name, issuer_country_code,
                 issuer_tax_id, currency, gift_date, $2::bigint, $2::bigint, issued_at,
                 jsonb_set(lines_snapshot, '{0,amount_cents}', to_jsonb((lines_snapshot->0->>'amount_cents')::bigint - (total_amount_cents - $2::bigint)))
            from public.gift_receipt_facts
           where posted_gift_id = $1
           order by facts_version desc
           limit 1`;

        const busy = readRowId(
          (
            await db.query(
              "select id from private.receipt_reissues where posted_gift_id=$1",
              [gift],
            )
          ).rows[0],
        );

        await s1.query("BEGIN");
        await s1.query(
          "select 1 from private.receipt_reissues where id=$1 for update",
          [busy],
        );

        await s2.query("BEGIN");
        await s2.query("SET LOCAL lock_timeout = '2s'");
        const first = await launch(s2, refundSql, [gift, 8000]);
        expect(first.ok, first.ok ? undefined : first.message).toBe(true);
        const otherWrite = await launch(s2, refundSql, [other, 9000]);
        expect(
          otherWrite.ok,
          otherWrite.ok ? undefined : otherWrite.message,
        ).toBe(true);
        await s2.query("COMMIT");

        await expect(queueOf(fx.A.tenant, gift)).resolves.toEqual([
          target(1, "initial", "first"),
          target(2, "refund", "money"),
        ]);
        await expect(queueOf(fx.B.tenant, other)).resolves.toEqual([
          target(1, "initial", "first", "superseded"),
          target(2, "refund", "money"),
        ]);
        await expect(queueOf(fx.B.tenant, controlB)).resolves.toEqual(
          controlBQueue,
        );
        const bQueueBeforeSecond = await tenantQueue(fx.B.tenant);

        await s1.query("ROLLBACK");
        await s2.query("BEGIN");
        await s2.query("SET LOCAL lock_timeout = '2s'");
        const second = await launch(s2, refundSql, [gift, 6000]);
        expect(second.ok, second.ok ? undefined : second.message).toBe(true);
        await s2.query("COMMIT");

        await expect(queueOf(fx.A.tenant, gift)).resolves.toEqual([
          target(1, "initial", "first", "superseded"),
          target(2, "refund", "money", "superseded"),
          target(3, "refund", "money"),
        ]);
        await expect(queueOf(fx.B.tenant, other)).resolves.toEqual([
          target(1, "initial", "first", "superseded"),
          target(2, "refund", "money"),
        ]);
        await expect(queueOf(fx.B.tenant, controlB)).resolves.toEqual(
          controlBQueue,
        );
        await expect(tenantQueue(fx.B.tenant)).resolves.toEqual(
          bQueueBeforeSecond,
        );
        await expect(tenantLogs(fx.B.tenant)).resolves.toEqual(controlBLogs);
        await expectNoMail(fx.A.tenant, fx.B.tenant);
      } finally {
        await Promise.allSettled([
          s1.query("ROLLBACK").catch(() => undefined),
          s2.query("ROLLBACK").catch(() => undefined),
        ]);
        await Promise.allSettled([s1.end(), s2.end()]);
        await db.query("ROLLBACK");
        await removeTwoTenants(db, fx);
      }
    });
  },
);
