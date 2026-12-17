import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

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

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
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
    const db = new pg.Client({ connectionString: ADMIN_URL });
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

      return r.rows[0].r as Record<string, unknown>;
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
      const row = (await giftOf(db, intake.donationId))!;
      expect(row.donor_id).toBe(donor);

      return {
        side,
        admin,
        finance,
        donor,
        pi,
        donation: intake.donationId,
        stageId: row.id as string,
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
      const type =
        kind === "dispute"
          ? "charge.dispute.updated"
          : status === "failed"
            ? "refund.failed"
            : "refund.updated";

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
      expect(
        await rpc("select public.defer_payment_event($1,$2) r", [
          event.id,
          c.attempt,
        ]),
      ).toMatchObject({ outcome: "deferred" });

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
      return (
        await db.query(
          "select updated_at::text rev from public.staged_gifts where id=$1",
          [s.stageId],
        )
      ).rows[0].rev as string;
    }

    async function approvePost(
      s: Stage,
      key = randomUUID(),
      revision?: string,
    ) {
      const rev = revision ?? (await revisionOfStage(s));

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

      return result.rows[0].r.posted_gift_id as string;
    }

    async function factsOf(tenant: string, gift: string) {
      return (
        await db.query(
          `select id, facts_version v, fact_reason reason, total_amount_cents::int total
             from public.gift_receipt_facts
            where tenant_id=$1 and posted_gift_id=$2
            order by facts_version`,
          [tenant, gift],
        )
      ).rows as { id: string; v: number; reason: string; total: number }[];
    }

    async function queueOf(tenant: string, gift: string): Promise<QueueRow[]> {
      return (
        await db.query(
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
        await db.query(
          "select id, posted_gift_id, previous_facts_id, successor_facts_id, mail_reason, mail_disposition, primary_delivery_id, completed_at::text, requested_at::text from private.receipt_reissues where tenant_id=$1 order by id",
          [tenant],
        )
      ).rows;
    }

    async function tenantLogs(tenant: string) {
      return (
        await db.query(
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
      expect(await queueOf(side.tenant, gift)).toEqual([
        target(1, "initial", "first"),
      ]);
      expect(logs).toEqual([]);

      return { stage: controlStage, gift, queue, logs };
    }

    async function expectNoMail(...tenants: string[]) {
      expect(
        (
          await db.query(
            "select count(*)::int n from public.email_send_logs where tenant_id=any($1::uuid[])",
            [tenants],
          )
        ).rows[0].n,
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
      return (
        await db.query(
          "select revision from private.posted_gift_revision_state where tenant_id=$1 and posted_gift_id=$2",
          [tenant, gift],
        )
      ).rows[0].revision as number;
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
        const autoGift = autoRes.posted_gift_id as string;
        expect(await queueOf(A.tenant, autoGift)).toEqual([
          target(1, "initial", "first"),
        ]);
        expect(
          await rpc("select public.auto_post_staged_gift($1) r", [
            auto.stageId,
          ]),
        ).toMatchObject({ outcome: "already_posted" });
        expect(await queueOf(A.tenant, autoGift)).toEqual([
          target(1, "initial", "first"),
        ]);

        const human = await stage(A, "Approved");
        const key = randomUUID();
        const rev = await revisionOfStage(human);
        const first = await approvePost(human, key, rev);
        expect(first.ok, first.message).toBe(true);
        const body = first.rows[0].r;
        const gift = body.posted_gift_id as string;
        const rowsBefore = await tenantQueue(A.tenant);
        expect(await queueOf(A.tenant, gift)).toEqual([
          target(1, "initial", "first"),
        ]);

        const replay = await approvePost(human, key, rev);
        expect(replay.ok, replay.message).toBe(true);
        expect(replay.rows[0].r).toEqual({ ...body, duplicate: true });
        expect(await tenantQueue(A.tenant)).toEqual(rowsBefore);
        expect(await tenantQueue(B.tenant)).toEqual(control.queue);
        expect(await tenantLogs(B.tenant)).toEqual(control.logs);

        const ineligible = await stage(B, "NoTaxId", { taxId: null });
        const ineligibleGift = await posted(ineligible);
        expect(
          (
            await db.query(
              "select receipt_eligibility from public.posted_gifts where id=$1",
              [ineligibleGift],
            )
          ).rows[0].receipt_eligibility,
        ).not.toBe("eligible");
        expect(await factsOf(B.tenant, ineligibleGift)).toEqual([]);
        expect(await queueOf(B.tenant, ineligibleGift)).toEqual([]);
        expect(await tenantQueue(B.tenant)).toEqual(control.queue);
        expect(await tenantLogs(B.tenant)).toEqual(control.logs);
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
        expect(await queueOf(A.tenant, gift)).toEqual([
          target(1, "initial", "first"),
        ]);
        expect(await tenantQueue(B.tenant)).toEqual(control.queue);
        expect(await tenantLogs(B.tenant)).toEqual(control.logs);

        const zero = await stage(B, "ZeroNet");
        await change(zero, "dispute", 6000, "lost");
        await change(zero, "refund", 4000, "succeeded");

        const zeroHolds = async () =>
          (
            await db.query(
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
          expect(
            await asCaller(
              db,
              zero.finance,
              "select public.resolve_gift_hold($1,$2,$3) r",
              [B.tenant, hold.id, "Reviewed pre-post hold"],
            ),
          ).toMatchObject({
            ok: false,
            code: "23514",
            message: "staged_gift_refunded_or_closed",
          });
        }

        expect(await zeroHolds()).toEqual(heldBefore);
        expect(await approvePost(zero)).toMatchObject({
          ok: false,
          code: "23514",
          message: "staged_gift_refunded_or_closed",
        });
        expect(await tenantQueue(B.tenant)).toEqual(control.queue);
        expect(await tenantLogs(B.tenant)).toEqual(control.logs);
        await expectNoMail(A.tenant, B.tenant);
      }));

    it("records a released money target for each provider refund that leaves money, closes older targets, records none for a full refund, and never touches the other organization (D-18, AL-2681 RC1-9: a new target is released to mail, not held)", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const control = await populateControl(B);

        const s = await stage(A, "Refunds");
        const gift = await posted(s);

        const partial = await change(s, "refund", 3000, "succeeded");
        expect(await queueOf(A.tenant, gift)).toEqual([
          target(1, "initial", "first", "superseded"),
          target(2, "refund", "money"),
        ]);

        await change(s, "refund", 3000, "succeeded", partial);
        expect((await factsOf(A.tenant, gift)).map((f) => f.total)).toEqual([
          10_000, 7000,
        ]);
        expect(await queueOf(A.tenant, gift)).toEqual([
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
        expect(await queueOf(A.tenant, gift)).toEqual([
          target(1, "initial", "first", "superseded"),
          target(2, "refund", "money", "superseded"),
          target(3, "refund", "money", "not_due"),
        ]);

        expect(await tenantQueue(B.tenant)).toEqual(control.queue);
        expect(await tenantLogs(B.tenant)).toEqual(control.logs);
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
        const id = requested.rows[0].r.id as string;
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
        expect(await queueOf(A.tenant, gift)).toEqual([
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
        expect(await queueOf(A.tenant, gift)).toEqual([
          target(1, "initial", "first", "superseded"),
          target(2, "refund", "money"),
        ]);
        expect(await tenantQueue(B.tenant)).toEqual(control.queue);
        expect(await tenantLogs(B.tenant)).toEqual(control.logs);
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
        expect(await queueOf(A.tenant, partialGift)).toEqual([
          target(1, "initial", "first", "superseded"),
          target(2, "dispute", "money", "superseded"),
          target(3, "dispute", "money"),
        ]);

        const full = await stage(A, "FullLoss");
        const fullGift = await posted(full);
        const lost = await change(full, "dispute", 10_000, "lost");
        expect(await queueOf(A.tenant, fullGift)).toEqual([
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
        expect(await queueOf(A.tenant, fullGift)).toEqual([
          target(1, "initial", "first", "not_due"),
          target(3, "dispute", "money"),
        ]);
        expect(await tenantQueue(B.tenant)).toEqual(control.queue);
        expect(await tenantLogs(B.tenant)).toEqual(control.logs);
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

        const fund = (
          await db.query(
            "insert into public.funds(tenant_id,legal_entity_id,name,public_visibility) values($1,$2,'Replacement fund','direct_link_only') returning id",
            [A.tenant, A.entity],
          )
        ).rows[0].id as string;

        const line = (
          await db.query(
            "select id from public.posted_gift_lines where posted_gift_id=$1 and line_number=1",
            [gift],
          )
        ).rows[0].id as string;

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
        expect(await queueOf(A.tenant, gift)).toEqual([
          target(1, "initial", "first", "superseded"),
          target(2, "correction", "money", "superseded"),
          target(3, "correction", "money"),
        ]);
        expect(await tenantQueue(B.tenant)).toEqual(control.queue);
        expect(await tenantLogs(B.tenant)).toEqual(control.logs);
        await expectNoMail(A.tenant, B.tenant);
      }));

    it("carries the unsent first receipt through a designation correction whose total does not change (D-18, AL-2681 receipt mail gates: a correction that keeps the total carries the reason of an unsent first or money receipt, where it used to record a source correction and lose the owed receipt)", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const control = await populateControl(B);
        const s = await stage(A, "DesignationCorrection");
        const gift = await posted(s);
        expect((await setPolicy(s.admin)).ok).toBe(true);

        const line = (
          await db.query(
            "select id from public.posted_gift_lines where posted_gift_id=$1 and line_number=1",
            [gift],
          )
        ).rows[0].id as string;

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
        expect(await queueOf(A.tenant, gift)).toEqual([
          target(1, "initial", "first", "superseded"),
          target(2, "correction", "first"),
        ]);
        expect(await tenantQueue(B.tenant)).toEqual(control.queue);
        expect(await tenantLogs(B.tenant)).toEqual(control.logs);
        await expectNoMail(A.tenant, B.tenant);
      }));

    it("records no mail-only row for a restricted-label fact", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const control = await populateControl(B);
        const missionary = await worker(db, A, "standard");

        const party = (
          await db.query(
            "select party_id from public.missionaries where tenant_id=$1 and id=$2",
            [A.tenant, missionary],
          )
        ).rows[0].party_id as string;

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
              [facts[1]!.id],
            )
          ).rows,
        ).toEqual([{ previous_facts_id: facts[0]!.id }]);
        expect(
          (
            await db.query(
              "select count(*)::int n from private.receipt_reissues where posted_gift_id=$1 and previous_facts_id is null",
              [gift],
            )
          ).rows[0].n,
        ).toBe(1);
        expect(await tenantQueue(B.tenant)).toEqual(control.queue);
        expect(await tenantLogs(B.tenant)).toEqual(control.logs);
        await expectNoMail(A.tenant, B.tenant);
      }));

    it("leaves no row behind when a posting or a refund rolls back", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const control = await populateControl(B);
        const s = await stage(A, "Rollback");

        await db.query("savepoint posting");
        expect(await queueOf(A.tenant, await posted(s))).toHaveLength(1);
        await db.query("rollback to savepoint posting");
        expect(await tenantQueue(A.tenant)).toEqual([]);

        const gift = await posted(s);
        await db.query("savepoint refunding");
        await change(s, "refund", 2500, "succeeded");
        expect(await queueOf(A.tenant, gift)).toHaveLength(2);
        await db.query("rollback to savepoint refunding");
        expect(await queueOf(A.tenant, gift)).toEqual([
          target(1, "initial", "first"),
        ]);
        expect(await tenantQueue(B.tenant)).toEqual(control.queue);
        expect(await tenantLogs(B.tenant)).toEqual(control.logs);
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
        await markFileReady(v1!.id);
        await markFileReady(v2!.id);

        const swept = await asRole("service_role", () =>
          db.query(
            "select public.mail_delivery_sweep(200,'receipt','staged_gift') r",
          ),
        );

        expect(swept.rows[0].r.reissues).not.toContainEqual(
          expect.objectContaining({ staged_gift_id: s.stageId }),
        );
        expect(swept.rows[0].r.targets).not.toContainEqual(
          expect.objectContaining({ staged_gift_id: s.stageId }),
        );
        expect(
          (await db.query("select private.due_receipt_reissues(200) due"))
            .rows[0].due,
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
             values ($1, $2, $2, 'receipt', 'staged_gift', $3, $3, 'donor', $4, 'pending',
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
        expect(await forge(v2!.id)).toMatchObject({ ok: false, code: "40001" });
        await db.query("rollback to savepoint forged_target");

        const label = (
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
            [v2!.id],
          )
        ).rows[0].id as string;

        await markFileReady(label);
        await db.query(
          `insert into private.receipt_reissues(tenant_id,posted_gift_id,previous_facts_id,successor_facts_id,completed_at,mail_reason,mail_disposition)
           values($1,$2,$3,$4,clock_timestamp(),'label','held')`,
          [A.tenant, gift, v2!.id, label],
        );

        await db.query("savepoint forged_label");
        expect(await forge(label)).toMatchObject({ ok: false, code: "40001" });
        await db.query("rollback to savepoint forged_label");

        await db.query("savepoint released_label");
        await db.query(
          "update private.receipt_reissues set mail_disposition=null where successor_facts_id=$1",
          [label],
        );
        expect(await forge(label)).toMatchObject({ ok: true });
        await db.query("rollback to savepoint released_label");

        expect(await tenantQueue(B.tenant)).toEqual(control.queue);
        expect(await tenantLogs(B.tenant)).toEqual(control.logs);
        await expectNoMail(A.tenant, B.tenant);
      }));

    it("keeps an ordinary staff first send and the file state people see as they are for a gift whose first target is held (D-18, AL-2681 RC1-9: a released first target owns the receipt, so this gift's target is held as a historical row)", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const control = await populateControl(B);
        const s = await stage(A, "OrdinarySend");
        const gift = await posted(s);
        const [v1] = await factsOf(A.tenant, gift);
        expect(await queueOf(A.tenant, gift)).toEqual([
          target(1, "initial", "first"),
        ]);
        await holdAsHistorical(A.tenant, gift);

        const pending = await asRole("service_role", () =>
          db.query(
            "select public.receipt_file_reissue_pending(r) held, r.status from public.gift_receipt_files r where r.facts_id=$1",
            [v1!.id],
          ),
        );

        expect(pending.rows).toEqual([{ held: false, status: "pending" }]);

        const sendRow = await db.query(
          `insert into public.email_send_logs (
             tenant_id, idempotency_key, correlation_id, purpose, source_kind, source_id,
             staged_gift_id, recipient_kind, recipient_id, status, consent, request_digest, metadata
           )
           values ($1, $2, $2, 'receipt', 'staged_gift', $3, $3, 'donor', $4, 'pending',
                   '{"allowed":true}'::jsonb, $5, jsonb_build_object('receipt_facts_id', $6::text))
           returning status, error_code`,
          [
            A.tenant,
            `donation-receipt/${randomUUID()}`,
            s.stageId,
            s.donor,
            HASH_A,
            v1!.id,
          ],
        );

        expect(sendRow.rows).toEqual([{ status: "pending", error_code: null }]);
        expect(await tenantQueue(B.tenant)).toEqual(control.queue);
        expect(await tenantLogs(B.tenant)).toEqual(control.logs);
      }));

    it("never waits on a busy target: the producer skips it and a later producer for the gift closes it", async () => {
      const fx = await seedTwoTenants(db);
      const s1 = new pg.Client({ connectionString: ADMIN_URL });
      const s2 = new pg.Client({ connectionString: ADMIN_URL });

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

        const busy = (
          await db.query(
            "select id from private.receipt_reissues where posted_gift_id=$1",
            [gift],
          )
        ).rows[0].id as string;

        await s1.query("BEGIN");
        await s1.query(
          "select 1 from private.receipt_reissues where id=$1 for update",
          [busy],
        );

        await s2.query("BEGIN");
        await s2.query("SET LOCAL lock_timeout = '2s'");
        const first = await launch(s2, refundSql, [gift, 8000]);
        expect(first.ok, first.message).toBe(true);
        const otherWrite = await launch(s2, refundSql, [other, 9000]);
        expect(otherWrite.ok, otherWrite.message).toBe(true);
        await s2.query("COMMIT");

        expect(await queueOf(fx.A.tenant, gift)).toEqual([
          target(1, "initial", "first"),
          target(2, "refund", "money"),
        ]);
        expect(await queueOf(fx.B.tenant, other)).toEqual([
          target(1, "initial", "first", "superseded"),
          target(2, "refund", "money"),
        ]);
        expect(await queueOf(fx.B.tenant, controlB)).toEqual(controlBQueue);
        const bQueueBeforeSecond = await tenantQueue(fx.B.tenant);

        await s1.query("ROLLBACK");
        await s2.query("BEGIN");
        await s2.query("SET LOCAL lock_timeout = '2s'");
        const second = await launch(s2, refundSql, [gift, 6000]);
        expect(second.ok, second.message).toBe(true);
        await s2.query("COMMIT");

        expect(await queueOf(fx.A.tenant, gift)).toEqual([
          target(1, "initial", "first", "superseded"),
          target(2, "refund", "money", "superseded"),
          target(3, "refund", "money"),
        ]);
        expect(await queueOf(fx.B.tenant, other)).toEqual([
          target(1, "initial", "first", "superseded"),
          target(2, "refund", "money"),
        ]);
        expect(await queueOf(fx.B.tenant, controlB)).toEqual(controlBQueue);
        expect(await tenantQueue(fx.B.tenant)).toEqual(bQueueBeforeSecond);
        expect(await tenantLogs(fx.B.tenant)).toEqual(controlBLogs);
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
