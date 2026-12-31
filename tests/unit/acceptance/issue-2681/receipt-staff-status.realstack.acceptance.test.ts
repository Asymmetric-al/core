import {
  readCommand,
  readRow,
  readRowId,
  readRows,
  readStagedGift,
  readText,
} from "./postgres-result";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

import {
  ADMIN_URL,
  requiredFixture,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  claimEvent,
  existingDonor,
  feeFund,
  giftIntake,
  giftOf,
  inTx,
  outcomeOf,
  pay,
  role,
  seedTwoTenants,
  staff,
  storeEvent,
} from "./wp8a-rest2a-harness";
import type { Side, Staff } from "./wp8a-rest2a-harness";
import { loadStaffReceiptDeliveryStates } from "../../../../packages/api/src/admin/contribution-shared/receipt-delivery-state";
import { staffReceiptDeliveryStatesArgs } from "../../../../packages/api/src/admin/contributions/service";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const READER = "public.staff_receipt_delivery_states(uuid[])";
const READ_SQL = `SELECT * FROM ${READER.replace("(uuid[])", "")}($1::uuid[]) ORDER BY contribution_id`;

const FILTER_SQL =
  "SELECT id FROM public.staff_filtered_contributions(NULL, NULL, $1::text[]) ORDER BY id";

const HASH = "a".repeat(64);

function downSql(file: string) {
  const sql = readFileSync(path.resolve("supabase/migrations", file), "utf-8");

  const match =
    /^-- Down begins\r?\n-- BEGIN;\r?\n([\s\S]+?)\r?\n-- COMMIT;\r?\n-- Down ends$/m.exec(
      sql,
    );

  expect(match, `${file} must carry an inline Down block`).not.toBeNull();

  return requiredFixture(match?.[1]).replaceAll(/^-- ?/gm, "");
}

describe.skipIf(!ADMIN_URL)(
  "Mission Control reads a gift's current receipt state after money went back, on the caller's session (real stack, two organizations)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function serviceCall(fn: string, args: unknown[]) {
      await db.query("SAVEPOINT status_rpc");

      try {
        await db.query(
          "select pg_catalog.set_config('app.current_tenant_id',$1,true)",
          [String(args[0])],
        );
        await db.query("SET LOCAL ROLE service_role");

        const { rows } = await db.query(
          `SELECT public.${fn}(${args.map((_, i) => `$${i + 1}`).join(",")}) AS r`,
          args,
        );

        await db.query("RESET ROLE");
        await db.query("RELEASE SAVEPOINT status_rpc");

        return readCommand(rows[0]);
      } catch (error) {
        await db.query("ROLLBACK TO SAVEPOINT status_rpc");
        await db.query("RELEASE SAVEPOINT status_rpc");
        throw error;
      }
    }

    async function serviceRpc(sql: string, args: unknown[]) {
      await role(db, null);
      await db.query(
        "select pg_catalog.set_config('app.current_tenant_id','',true)",
      );
      await role(db, "service_role");

      try {
        const r = await attempt(db, sql, args);

        if (!r.ok) {
          throw new Error(`${r.code} ${r.message}`);
        }

        return readCommand(r.rows[0]);
      } finally {
        await role(db, null);
      }
    }

    async function stage(side: Side, surname: string) {
      const admin = await staff(db, side, "admin");
      const finance = await staff(db, side, "finance");

      await db.query("update public.legal_entities set tax_id=$2 where id=$1", [
        side.entity,
        "99-0011223",
      ]);

      outcomeOf(
        await asCaller(
          db,
          admin,
          "select public.set_auto_posting_enabled($1,$2,$3) r",
          [side.tenant, false, "Configure posting lane"],
        ),
      );

      const email = `${randomUUID()}@example.test`;

      await existingDonor(db, side, { name: `Ada ${surname}`, email });

      const intake = await giftIntake(db, side, {
        lines: [
          { amount: 6000 },
          { amount: 3900 },
          { amount: 100, fund: await feeFund(db, side), fee: true },
        ],
        contact: { email, first: "Ada", last: surname },
      });

      const { pi } = await pay(db, intake);
      const row = readStagedGift(await giftOf(db, intake.donationId));

      const rev = readText(
        readRow(
          (
            await db.query(
              "select updated_at::text rev from public.staged_gifts where id=$1",
              [row.id],
            )
          ).rows[0],
        ).rev,
      );

      const approved = await asCaller(
        db,
        finance,
        "select public.approve_and_post_staged_gift($1,$2,$3,$4,$5) r",
        [side.tenant, row.id, rev, randomUUID(), "Post staff status fixture"],
      );

      expect(approved.ok, approved.message).toBe(true);
      await role(db, null);

      const donor = readText(
        readRow(
          (
            await db.query(
              "select donor_id from public.staged_gifts where id=$1",
              [row.id],
            )
          ).rows[0],
        ).donor_id,
      );

      return {
        side,
        finance,
        donor,
        pi,
        donation: intake.donationId,
        stageId: row.id,
      };
    }

    type Stage = Awaited<ReturnType<typeof stage>>;

    async function refund(s: Stage, amount: number) {
      const id = `re_${randomUUID().replaceAll("-", "")}`;

      const event = await storeEvent(db, s.side, {
        type: "refund.updated",
        payload: (base) => ({
          ...base,
          data: {
            object: {
              object: "refund",
              id,
              amount,
              status: "succeeded",
              currency: "usd",
              livemode: false,
              payment_intent: s.pi,
            },
          },
        }),
      });

      const c = await claimEvent(db, event.id);
      await expect(
        serviceRpc("select public.defer_payment_event($1,$2) r", [
          event.id,
          c.attempt,
        ]),
      ).resolves.toMatchObject({ outcome: "deferred" });

      const claimed = await serviceRpc(
        "select public.claim_deferred_refund($1) r",
        [event.id],
      );

      expect(claimed.claimed).toBe(true);
      await serviceRpc("select public.reduce_deferred_refund($1,$2) r", [
        event.id,
        claimed.attempt,
      ]);
    }

    async function facts(s: Stage) {
      return readRows(
        (
          await db.query(
            `select f.id, f.facts_version v, f.fact_reason reason, f.receipt_number num
             from public.gift_receipt_facts f
             join public.posted_gifts g on g.tenant_id = f.tenant_id and g.id = f.posted_gift_id
            where g.tenant_id=$1 and g.donation_id=$2
            order by f.facts_version`,
            [s.side.tenant, s.donation],
          )
        ).rows,
      );
    }

    async function markFileReady(factsId: string) {
      await db.query(
        `update public.gift_receipt_files
            set status='ready', pending_reason=null, sha256=$2, byte_size=64, rendered_at=clock_timestamp(),
                prior_delivery_checked_at=coalesce(prior_delivery_checked_at, clock_timestamp())
          where facts_id=$1`,
        [factsId, HASH],
      );
    }

    async function filtered(who: Staff, statuses: string[]) {
      const r = await asCaller(db, who, FILTER_SQL, [statuses]);
      expect(r.ok, r.message).toBe(true);
      await role(db, null);

      return r.rows.map(readRowId);
    }

    async function expectOnlyFilter(
      who: Staff,
      donation: string,
      expected: string,
    ) {
      for (const status of [
        "sent",
        "pending",
        "failed",
        "not_sent",
        "unavailable",
      ]) {
        const ids = await filtered(who, [status]);

        expect(ids.includes(donation), `filter ${status}`).toBe(
          status === expected,
        );
      }
    }

    async function setFile(
      factsId: string,
      file: { status: "pending" | "rendering"; reason?: string },
    ) {
      await role(db, null);

      const changed = await db.query(
        `update public.gift_receipt_files
            set status=$2, pending_reason=$3,
                claim_token=case when $2='rendering' then gen_random_uuid() end,
                claimed_at=case when $2='rendering' then clock_timestamp() end,
                prior_delivery_checked_at=case when $2='rendering' then clock_timestamp() end
          where facts_id=$1`,
        [factsId, file.status, file.reason ?? null],
      );

      expect(changed.rowCount).toBe(1);
    }

    async function holdBeforeAutomaticDelivery(s: Stage, factsId: string) {
      await role(db, null);

      const held = await db.query(
        `update private.receipt_reissues set mail_disposition='held'
          where tenant_id=$1 and successor_facts_id=$2 and previous_facts_id is null
            and primary_delivery_id is null and mail_disposition is null`,
        [s.side.tenant, factsId],
      );

      expect(
        held.rowCount,
        "An older receipt was held before automatic delivery started",
      ).toBe(1);
    }

    const release = (factsId: string) =>
      db.query(
        "update private.receipt_reissues set mail_disposition=null where successor_facts_id=$1 and previous_facts_id is null",
        [factsId],
      );

    async function pinsOf(factsId: string) {
      const row = (
        await db.query(
          `select f.facts_version::text v, r.id::text file, r.template_version::text t, r.sha256
             from public.gift_receipt_facts f
             join public.gift_receipt_files r on r.tenant_id = f.tenant_id and r.facts_id = f.id
            where f.id=$1 and r.status='ready'`,
          [factsId],
        )
      ).rows;

      expect(row).toHaveLength(1);
      const pins = readRow(row[0]);

      return {
        receipt_target: factsId,
        receipt_facts_id: factsId,
        receipt_facts_version: pins.v,
        receipt_file_id: pins.file,
        receipt_template_version: pins.t,
        receipt_sha256: pins.sha256,
      };
    }

    async function openTarget(s: Stage, factsId: string) {
      return await serviceCall("mail_delivery_open_anchored", [
        s.side.tenant,
        s.stageId,
        {
          purpose: "receipt",
          source_kind: "staged_gift",
          source_id: s.stageId,
          staged_gift_id: s.stageId,
          recipient_kind: "donor",
          recipient_id: s.donor,
          submission_key: `receipt-reissue/${factsId}`,
          consent: { allowed: true },
          sender_ready: true,
          request_digest: HASH,
          metadata: await pinsOf(factsId),
        },
      ]);
    }

    const claim = (s: Stage, id: string) =>
      serviceCall("mail_delivery_claim_anchored", [
        s.side.tenant,
        id,
        s.stageId,
        HASH,
        { allowed: true },
        null,
        null,
        false,
      ]);

    const settleSent = (s: Stage, id: string, claimedAt: string) =>
      serviceCall("mail_delivery_settle_anchored", [
        s.side.tenant,
        id,
        s.stageId,
        "sent",
        `msg-${randomUUID()}`,
        null,
        null,
        claimedAt,
      ]);

    async function plainLog(s: Stage, factsId: string) {
      await role(db, null);

      return readRowId(
        (
          await db.query(
            `insert into public.email_send_logs (
             tenant_id, idempotency_key, correlation_id, purpose, source_kind, source_id,
             staged_gift_id, recipient_kind, recipient_id, status, consent, request_digest, metadata
           )
           values ($1, $2, gen_random_uuid()::text, 'receipt', 'staged_gift', $3, $3, 'donor', $4, 'pending',
                   '{"allowed":true}'::jsonb, $5, jsonb_build_object('receipt_facts_id', $6::text))
           returning id`,
            [
              s.side.tenant,
              `donation-receipt/${randomUUID()}`,
              s.stageId,
              s.donor,
              HASH,
              factsId,
            ],
          )
        ).rows[0],
      );
    }

    async function sendV1(s: Stage) {
      const v1 = requiredFixture((await facts(s))[0]);
      await markFileReady(readRowId(v1));
      const id = readRowId(await openTarget(s, readRowId(v1)));
      const claimed = await claim(s, id);
      expect(claimed).toMatchObject({ claimed: true });
      await settleSent(s, id, readText(claimed.claimed_at));
    }

    async function read(who: Staff, ids: string[]) {
      const args = staffReceiptDeliveryStatesArgs(ids);
      const r = await asCaller(db, who, READ_SQL, [args.p_contribution_ids]);
      expect(r.ok, r.message).toBe(true);
      await role(db, null);

      return r.rows;
    }

    async function loaded(who: Staff, id: string) {
      const rpc = vi
        .fn()
        .mockImplementation(
          async (
            _name: string,
            args: ReturnType<typeof staffReceiptDeliveryStatesArgs>,
          ) => {
            const r = await asCaller(
              db,
              who,
              "SELECT to_jsonb(s) AS row FROM public.staff_receipt_delivery_states($1::uuid[], $2) AS s",
              [args.p_contribution_ids, args.p_include_attempts],
            );

            expect(r.ok, r.message).toBe(true);
            await role(db, null);

            return {
              data: r.rows.map((found) => readRow(found).row),
              error: null,
            };
          },
        );

      return (await loadStaffReceiptDeliveryStates({ rpc }, [id])).get(id);
    }

    async function stageStatus(s: Stage) {
      return readText(
        readRow(
          (
            await db.query(
              "select receipt_status from public.staged_gifts where id=$1",
              [s.stageId],
            )
          ).rows[0],
        ).receipt_status,
      );
    }

    it("builds its arguments with the product's own builder", () => {
      expect(staffReceiptDeliveryStatesArgs).toBeTypeOf("function");
    });

    it("shows the replacement receipt owed after a partial return as held, queued, sending and sent for version 2, while the gift still shows version 1 sent, and filters on the same answer", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const s = await stage(A, "Partial");
        const other = await stage(B, "Control");
        await sendV1(s);
        await sendV1(other);

        const v1 = requiredFixture((await facts(s))[0]);
        await expect(read(s.finance, [s.donation])).resolves.toEqual([
          expect.objectContaining({
            contribution_id: s.donation,
            state: "sent",
            receipt_status: "sent",
            facts_version: 1,
            receipt_number: v1.num,
          }),
        ]);

        await refund(s, 3000);
        const v2 = requiredFixture((await facts(s))[1]);
        expect(v2).toMatchObject({ v: 2, num: v1.num });
        await expect(stageStatus(s)).resolves.toBe("sent");
        await expect(read(s.finance, [s.donation])).resolves.toEqual([
          expect.objectContaining({ state: "queued", facts_version: 2 }),
        ]);

        await holdBeforeAutomaticDelivery(s, readRowId(v2));
        await expect(read(s.finance, [s.donation])).resolves.toEqual([
          expect.objectContaining({
            state: "held",
            receipt_status: "pending",
            facts_version: 2,
            receipt_number: v1.num,
          }),
        ]);
        await expect(filtered(s.finance, ["pending"])).resolves.toContain(
          s.donation,
        );
        await expect(filtered(s.finance, ["sent"])).resolves.not.toContain(
          s.donation,
        );

        await release(readRowId(v2));
        await expect(read(s.finance, [s.donation])).resolves.toEqual([
          expect.objectContaining({ state: "queued", facts_version: 2 }),
        ]);

        await markFileReady(readRowId(v2));
        const openedId = readRowId(await openTarget(s, readRowId(v2)));
        await expect(read(s.finance, [s.donation])).resolves.toEqual([
          expect.objectContaining({
            state: "sending",
            receipt_status: "pending",
            facts_version: 2,
          }),
        ]);
        await expectOnlyFilter(s.finance, s.donation, "pending");

        const claimed = await claim(s, openedId);
        expect(claimed).toMatchObject({ claimed: true });
        await expect(read(s.finance, [s.donation])).resolves.toEqual([
          expect.objectContaining({
            state: "sending",
            receipt_status: "pending",
            facts_version: 2,
          }),
        ]);
        await expectOnlyFilter(s.finance, s.donation, "pending");
        await settleSent(s, openedId, readText(claimed.claimed_at));

        await expect(read(s.finance, [s.donation])).resolves.toEqual([
          expect.objectContaining({
            state: "sent",
            receipt_status: "sent",
            facts_version: 2,
          }),
        ]);
        await expect(filtered(s.finance, ["sent"])).resolves.toContain(
          s.donation,
        );
        await expect(filtered(s.finance, ["pending"])).resolves.not.toContain(
          s.donation,
        );

        await expect(read(s.finance, [other.donation])).resolves.toEqual([]);
        await expect(
          read(other.finance, [s.donation, other.donation]),
        ).resolves.toEqual([
          expect.objectContaining({
            contribution_id: other.donation,
            state: "sent",
            facts_version: 1,
          }),
        ]);

        for (const status of ["sent", "pending", "failed", "not_sent"]) {
          await expect(
            filtered(other.finance, [status]),
          ).resolves.not.toContain(s.donation);
          await expect(filtered(s.finance, [status])).resolves.not.toContain(
            other.donation,
          );
        }
      }));

    it("answers not due for a fully returned gift and for its filter, and withheld or failed for the head's own refused deliveries", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const whole = await stage(A, "Whole");
        await sendV1(whole);
        await refund(whole, 10_000);
        expect((await facts(whole)).at(-1)).toMatchObject({ reason: "void" });

        await expect(read(whole.finance, [whole.donation])).resolves.toEqual([
          expect.objectContaining({
            state: "not_due",
            receipt_status: "not_sent",
          }),
        ]);
        await expect(filtered(whole.finance, ["not_sent"])).resolves.toContain(
          whole.donation,
        );
        await expect(filtered(whole.finance, ["sent"])).resolves.not.toContain(
          whole.donation,
        );

        const part = await stage(A, "Refused");
        await refund(part, 2000);
        const v2 = requiredFixture((await facts(part))[1]);
        await holdBeforeAutomaticDelivery(part, readRowId(v2));
        const blocked = await plainLog(part, readRowId(v2));
        await db.query(
          "update public.email_send_logs set status='suppressed', error_code='do_not_email' where id=$1",
          [blocked],
        );

        await expect(read(part.finance, [part.donation])).resolves.toEqual([
          expect.objectContaining({
            state: "withheld",
            receipt_status: "not_sent",
            reason: "contact_blocked",
            facts_version: 2,
          }),
        ]);

        const failed = await plainLog(part, readRowId(v2));
        await db.query(
          "update public.email_send_logs set status='failed', error_code='provider_rejected', requested_at=clock_timestamp() + interval '1 second' where id=$1",
          [failed],
        );

        await expect(read(part.finance, [part.donation])).resolves.toEqual([
          expect.objectContaining({
            state: "failed",
            receipt_status: "failed",
            reason: "provider_rejected",
            facts_version: 2,
          }),
        ]);
        await expect(filtered(part.finance, ["failed"])).resolves.toContain(
          part.donation,
        );
      }));

    async function setStoredStatus(donation: string, status: string) {
      await role(db, null);
      await db.query("set local session_replication_role=replica");
      await db.query(
        "update public.staged_gifts set receipt_status=$2 where donation_id=$1",
        [donation, status],
      );
      await db.query("set local session_replication_role=origin");
    }

    async function unpostedGift(side: Side, surname: string) {
      const email = `${randomUUID()}@example.test`;
      await existingDonor(db, side, { name: `Ada ${surname}`, email });

      const intake = await giftIntake(db, side, {
        lines: [{ amount: 6000 }],
        contact: { email, first: "Ada", last: surname },
      });

      await pay(db, intake);

      return intake.donationId;
    }

    async function olderGift(side: Side, stored: string | null) {
      await role(db, null);

      const donation = readRowId(
        (
          await db.query(
            `insert into public.donations (tenant_id, amount, currency, status, donation_type, gift_date)
             values ($1, 4000, 'usd', 'completed', 'one_time', '2025-03-04') returning id`,
            [side.tenant],
          )
        ).rows[0],
      );

      if (stored) {
        await db.query(
          `insert into public.staged_gifts (tenant_id, donation_id, intake_format, amount, currency, status, receipt_status)
           values ($1, $2, 'legacy_header', 4000, 'usd', 'posted', $3)`,
          [side.tenant, donation, stored],
        );
      }

      return donation;
    }

    const STORED_STATUSES = [
      "pending",
      "sent",
      "failed",
      "suppressed",
      "not_required",
    ];

    it("says unavailable for a posted gift whose first receipt has no delivery or queue row, whatever the staged gift's stored status says", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const s = await stage(A, "NoDelivery");
        const other = await stage(B, "Untouched");
        await sendV1(other);
        const v1 = requiredFixture((await facts(s))[0]);
        await role(db, null);
        await db.query(
          "delete from private.receipt_reissues where successor_facts_id=$1",
          [readRowId(v1)],
        );
        const development = await staff(db, A, "development");

        for (const stored of STORED_STATUSES) {
          await setStoredStatus(s.donation, stored);

          await expect(
            read(s.finance, [s.donation]),
            `stored ${stored}`,
          ).resolves.toEqual([
            expect.objectContaining({
              contribution_id: s.donation,
              state: null,
              receipt_status: "pending",
              facts_version: 1,
              receipt_number: v1.num,
              reason: "no_delivery_record",
              attempted_at: null,
            }),
          ]);
          await expectOnlyFilter(s.finance, s.donation, "unavailable");
        }

        await expect(read(development, [s.donation])).resolves.toEqual([
          expect.objectContaining({
            state: null,
            facts_version: null,
            receipt_number: null,
            reason: "no_delivery_record",
          }),
        ]);

        await expect(read(other.finance, [other.donation])).resolves.toEqual([
          expect.objectContaining({ state: "sent", facts_version: 1 }),
        ]);
        await expect(
          filtered(other.finance, ["unavailable"]),
        ).resolves.not.toContain(s.donation);
      }));

    it("keeps the queue's answer for a first receipt without a delivery row, whatever the stored status says", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const s = await stage(A, "QueuedFirst");

        for (const stored of STORED_STATUSES) {
          await setStoredStatus(s.donation, stored);

          await expect(
            read(s.finance, [s.donation]),
            `stored ${stored}`,
          ).resolves.toEqual([
            expect.objectContaining({
              state: "queued",
              receipt_status: "pending",
              facts_version: 1,
              reason: null,
            }),
          ]);
          await expectOnlyFilter(s.finance, s.donation, "pending");
        }
      }));

    it("reads a queued mail as failed only when the PDF of its own facts version failed for good", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const s = await stage(A, "NoFile");
        const v1 = readRowId(requiredFixture((await facts(s))[0]));

        const expectState = async (
          state: string,
          status: "pending" | "failed" | "sent",
          reason: string | null,
        ) => {
          await expect(read(s.finance, [s.donation])).resolves.toEqual([
            expect.objectContaining({ state, receipt_status: status, reason }),
          ]);
          await expectOnlyFilter(s.finance, s.donation, status);
        };

        for (const reason of ["render_failed", "template_unknown"]) {
          await setFile(v1, { status: "pending", reason });
          await expectState("failed", "failed", reason);
        }

        for (const reason of ["awaiting_render", "renderer_not_configured"]) {
          await setFile(v1, { status: "pending", reason });
          await expectState("queued", "pending", null);
        }

        await setFile(v1, { status: "rendering" });
        await expectState("queued", "pending", null);

        await setFile(v1, { status: "pending", reason: "render_failed" });
        await holdBeforeAutomaticDelivery(s, v1);
        await expectState("held", "pending", null);
        await release(v1);

        await refund(s, 3000);
        const v2 = readRowId(requiredFixture((await facts(s))[1]));
        await expectState("queued", "pending", null);
        await setFile(v2, { status: "pending", reason: "render_failed" });
        await expectState("failed", "failed", "render_failed");
      }));

    it("keeps a proven acceptance sent when the PDF failed for good, and never proves one by a PDF", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const s = await stage(A, "Accepted");
        const v1 = readRowId(requiredFixture((await facts(s))[0]));
        await markFileReady(v1);
        await expect(read(s.finance, [s.donation])).resolves.toEqual([
          expect.objectContaining({
            state: "queued",
            receipt_status: "pending",
          }),
        ]);

        const accepted = await stage(A, "AcceptedFirst");
        await sendV1(accepted);
        const sent = readRowId(requiredFixture((await facts(accepted))[0]));
        await role(db, null);
        await db.query("set local session_replication_role=replica");
        await db.query(
          `update public.gift_receipt_files
              set status='pending', pending_reason='render_failed', sha256=null, byte_size=null, rendered_at=null
            where facts_id=$1`,
          [sent],
        );
        await db.query("set local session_replication_role=origin");
        await expect(
          read(accepted.finance, [accepted.donation]),
        ).resolves.toEqual([
          expect.objectContaining({ state: "sent", receipt_status: "sent" }),
        ]);
        await db.query(
          `update private.receipt_reissues set active_dispatch_id=gen_random_uuid()
            where successor_facts_id=$1`,
          [sent],
        );
        await expect(
          read(accepted.finance, [accepted.donation]),
        ).resolves.toEqual([
          expect.objectContaining({
            state: "failed",
            receipt_status: "sent",
            reason: "render_failed",
          }),
        ]);
        await expectOnlyFilter(accepted.finance, accepted.donation, "sent");
      }));

    it("answers no state for a gift that is not posted yet, and never sent or not sent from its stored status", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const donation = await unpostedGift(A, "NotPosted");

        for (const stored of STORED_STATUSES) {
          await setStoredStatus(donation, stored);

          await expect(
            read(finance, [donation]),
            `stored ${stored}`,
          ).resolves.toEqual([
            expect.objectContaining({
              state: null,
              receipt_status: "pending",
              facts_version: null,
              reason: null,
            }),
          ]);
          await expectOnlyFilter(finance, donation, "pending");
        }
      }));

    it("says unavailable for a gift in the older format, which never had receipt facts, with or without a stored status", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");

        for (const stored of [null, ...STORED_STATUSES]) {
          const donation = await olderGift(A, stored);

          await expect(
            read(finance, [donation]),
            `stored ${stored}`,
          ).resolves.toEqual([
            expect.objectContaining({
              state: null,
              receipt_status: "pending",
              facts_version: null,
              reason: "no_receipt_facts",
            }),
          ]);
          await expect(
            loaded(finance, donation),
            `the page's reader, stored ${stored}`,
          ).resolves.toMatchObject({
            receiptStatus: "unavailable",
            delivery: { state: "unavailable", reason: "no_receipt_facts" },
          });
          await expectOnlyFilter(finance, donation, "unavailable");
        }
      }));

    it("names why a posted gift got no receipt when its posting recorded that, and says unavailable when an eligible gift's facts are missing", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const admin = await staff(db, A, "admin");

        outcomeOf(
          await asCaller(
            db,
            admin,
            "select public.set_auto_posting_enabled($1,$2,$3) r",
            [A.tenant, false, "Configure posting lane"],
          ),
        );

        const donation = await unpostedGift(A, "NoTaxId");
        await role(db, null);
        await db.query(
          "update public.legal_entities set tax_id=null where id=$1",
          [A.entity],
        );
        const row = readStagedGift(await giftOf(db, donation));

        const rev = readText(
          readRow(
            (
              await db.query(
                "select updated_at::text rev from public.staged_gifts where id=$1",
                [row.id],
              )
            ).rows[0],
          ).rev,
        );

        const approved = await asCaller(
          db,
          finance,
          "select public.approve_and_post_staged_gift($1,$2,$3,$4,$5) r",
          [A.tenant, row.id, rev, randomUUID(), "Post without a tax id"],
        );

        expect(approved.ok, approved.message).toBe(true);
        await setStoredStatus(donation, "sent");

        await expect(read(finance, [donation])).resolves.toEqual([
          expect.objectContaining({
            state: "withheld",
            receipt_status: "not_sent",
            facts_version: null,
            reason: "issuer_tax_id_missing",
          }),
        ]);
        await expectOnlyFilter(finance, donation, "not_sent");

        await role(db, null);
        await db.query("set constraints all immediate");
        await db.query(
          "alter table public.posted_gifts disable trigger posted_gifts_no_mutate",
        );
        await db.query(
          "update public.posted_gifts set receipt_eligibility='eligible', receipt_ineligibility_reason=null where donation_id=$1",
          [donation],
        );
        await db.query(
          "alter table public.posted_gifts enable always trigger posted_gifts_no_mutate",
        );

        await expect(read(finance, [donation])).resolves.toEqual([
          expect.objectContaining({
            state: null,
            reason: "no_receipt_facts",
          }),
        ]);
        await expectOnlyFilter(finance, donation, "unavailable");
      }));

    it("gives staff without the organization's receipt PDF permission the gift's receipt state and status but no receipt number, version or mail outcome, and gives them to staff who hold it", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const s = await stage(A, "Permission");
        await sendV1(s);
        const v1 = requiredFixture((await facts(s))[0]);
        const development = await staff(db, A, "development");
        const attemptTime: unknown = expect.any(Date);

        await expect(read(development, [s.donation])).resolves.toEqual([
          expect.objectContaining({
            contribution_id: s.donation,
            state: "sent",
            receipt_status: "sent",
            facts_version: null,
            receipt_number: null,
            reason: null,
            attempted_at: null,
          }),
        ]);
        await expect(filtered(development, ["sent"])).resolves.toContain(
          s.donation,
        );

        const visible = [
          expect.objectContaining({
            state: "sent",
            receipt_status: "sent",
            facts_version: 1,
            receipt_number: v1.num,
            attempted_at: attemptTime,
          }),
        ];

        await expect(read(s.finance, [s.donation])).resolves.toEqual(visible);

        const requireForPdf = (capability: string) =>
          db.query(
            `insert into public.contribution_receipt_delivery_policies (tenant_id, pdf_capability)
             values ($1, $2)
             on conflict (tenant_id) do update set pdf_capability = excluded.pdf_capability`,
            [A.tenant, capability],
          );

        await requireForPdf("contributions.approve_corrections");
        await expect(read(s.finance, [s.donation])).resolves.toEqual(visible);
        await requireForPdf("contributions.run_refunds");
        await expect(read(s.finance, [s.donation])).resolves.toEqual(visible);
        await requireForPdf("contributions.manage_settings");

        await expect(read(s.finance, [s.donation])).resolves.toEqual([
          expect.objectContaining({
            state: "sent",
            receipt_status: "sent",
            facts_version: null,
            receipt_number: null,
            attempted_at: null,
          }),
        ]);
      }));

    it("refuses a revoked staff assignment, a donor, a missionary, a forged organization and an oversized read, and answers nothing for another organization's gift", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const s = await stage(A, "Guarded");
        const financeB = await staff(db, B, "finance");

        const revoked = await staff(db, A, "finance");
        await db.query(
          "update authz.memberships set revoked_at=now() where id=$1",
          [revoked.assignment],
        );

        async function member(kind: "donor" | "missionary") {
          const user = randomUUID();
          await db.query(
            "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
            [user, `${randomUUID()}@example.test`],
          );

          const assignment = readRowId(
            (
              await db.query(
                `INSERT INTO authz.memberships (user_id, tenant_id, role, is_active)
               VALUES ($1, $2, $3, true) RETURNING id`,
                [user, A.tenant, kind],
              )
            ).rows[0],
          );

          return { user, assignment, tenant: A.tenant };
        }

        for (const caller of [
          revoked,
          await member("donor"),
          await member("missionary"),
        ]) {
          const denied = await asCaller(db, caller, READ_SQL, [[s.donation]]);
          expect(denied.ok).toBe(false);
          expect(denied.code).toBe("42501");
        }

        const forged = await asCaller(db, s.finance, READ_SQL, [[s.donation]], {
          "x-asym-tenant": B.tenant,
          "x-asym-assignment": s.finance.assignment,
        });

        expect(forged.ok).toBe(false);
        expect(forged.code).toBe("42501");

        const tooMany = await asCaller(db, s.finance, READ_SQL, [
          Array.from({ length: 501 }, () => randomUUID()),
        ]);

        expect(tooMany.ok).toBe(false);
        expect(tooMany.code).toBe("22023");

        await expect(read(financeB, [s.donation])).resolves.toEqual([]);
        await expect(read(s.finance, [s.donation])).resolves.toHaveLength(1);
      }));

    it("rolls back the filter replacement and then the reader with their Down blocks", () =>
      inTx(db, async () => {
        await role(db, null);
        await db.query(
          downSql(
            "20270222010000_al2681_contribution_receipt_filter_current.sql",
          ),
        );

        const def = readText(
          readRow(
            (
              await db.query(
                "select pg_get_functiondef('public.staff_filtered_contributions(uuid[],uuid[],text[])'::regprocedure) d",
              )
            ).rows[0],
          ).d,
        );

        expect(def).not.toContain("staff_receipt_delivery_state");
        expect(def).toContain("CASE sg.receipt_status");

        await db.query(
          downSql("20270220010000_al2681_receipt_staff_status.sql"),
        );
        expect(
          (
            await db.query(
              "select to_regprocedure($1) a, to_regprocedure('private.staff_receipt_delivery_state(uuid,uuid)') b",
              [READER],
            )
          ).rows[0],
        ).toEqual({ a: null, b: null });
      }));
  },
);
