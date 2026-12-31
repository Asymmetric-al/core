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
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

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

    async function filtered(who: Staff, statuses: string[]) {
      const r = await asCaller(db, who, FILTER_SQL, [statuses]);
      expect(r.ok, r.message).toBe(true);
      await role(db, null);

      return r.rows.map(readRowId);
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

        const claimed = await claim(s, openedId);
        expect(claimed).toMatchObject({ claimed: true });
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
