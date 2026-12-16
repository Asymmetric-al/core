import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  ADMIN_URL,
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

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const READER = "public.staff_receipt_delivery_states(uuid[])";
const READ_SQL = `SELECT * FROM ${READER.replace("(uuid[])", "")}($1::uuid[]) ORDER BY contribution_id`;

const FILTER_SQL =
  "SELECT id FROM public.staff_filtered_contributions(NULL, NULL, $1::text[]) ORDER BY id";

const HASH = "a".repeat(64);

function downSql(file: string) {
  const sql = readFileSync(resolve("supabase/migrations", file), "utf-8");

  const match =
    /^-- Down begins\r?\n-- BEGIN;\r?\n([\s\S]+?)\r?\n-- COMMIT;\r?\n-- Down ends$/m.exec(
      sql,
    );

  expect(match, `${file} must carry an inline Down block`).not.toBeNull();

  return match![1]!.replaceAll(/^-- ?/gm, "");
}

describe.skipIf(!ADMIN_URL)(
  "Mission Control reads a gift's current receipt state after money went back, on the caller's session (real stack, two organizations)",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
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

        return rows[0].r as Record<string, unknown>;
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

        return r.rows[0].r as Record<string, unknown>;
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
      const row = (await giftOf(db, intake.donationId))!;

      const rev = (
        await db.query(
          "select updated_at::text rev from public.staged_gifts where id=$1",
          [row.id],
        )
      ).rows[0].rev as string;

      const approved = await asCaller(
        db,
        finance,
        "select public.approve_and_post_staged_gift($1,$2,$3,$4,$5) r",
        [side.tenant, row.id, rev, randomUUID(), "Post staff status fixture"],
      );

      expect(approved.ok, approved.message).toBe(true);
      await role(db, null);

      const donor = (
        await db.query("select donor_id from public.staged_gifts where id=$1", [
          row.id,
        ])
      ).rows[0].donor_id as string;

      return {
        side,
        finance,
        donor,
        pi,
        donation: intake.donationId,
        stageId: row.id as string,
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
      expect(
        await serviceRpc("select public.defer_payment_event($1,$2) r", [
          event.id,
          c.attempt,
        ]),
      ).toMatchObject({ outcome: "deferred" });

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
      return (
        await db.query(
          `select f.id, f.facts_version v, f.fact_reason reason, f.receipt_number num
             from public.gift_receipt_facts f
             join public.posted_gifts g on g.tenant_id = f.tenant_id and g.id = f.posted_gift_id
            where g.tenant_id=$1 and g.donation_id=$2
            order by f.facts_version`,
          [s.side.tenant, s.donation],
        )
      ).rows as { id: string; v: number; reason: string; num: number }[];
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

      return {
        receipt_target: factsId,
        receipt_facts_id: factsId,
        receipt_facts_version: row[0].v,
        receipt_file_id: row[0].file,
        receipt_template_version: row[0].t,
        receipt_sha256: row[0].sha256,
      };
    }

    async function openTarget(s: Stage, factsId: string) {
      return (await serviceCall("mail_delivery_open_anchored", [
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
      ])) as { id: string };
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

      return (
        await db.query(
          `insert into public.email_send_logs (
             tenant_id, idempotency_key, correlation_id, purpose, source_kind, source_id,
             staged_gift_id, recipient_kind, recipient_id, status, consent, request_digest, metadata
           )
           values ($1, $2, $2, 'receipt', 'staged_gift', $3, $3, 'donor', $4, 'pending',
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
      ).rows[0].id as string;
    }

    async function sendV1(s: Stage) {
      const [v1] = await facts(s);
      await markFileReady(v1!.id);
      const { id } = await openTarget(s, v1!.id);
      const claimed = await claim(s, id);
      expect(claimed).toMatchObject({ claimed: true });
      await settleSent(s, id, claimed.claimed_at as string);
    }

    async function read(who: Staff, ids: string[]) {
      const args = staffReceiptDeliveryStatesArgs(ids);
      const r = await asCaller(db, who, READ_SQL, [args.p_contribution_ids]);
      expect(r.ok, r.message).toBe(true);
      await role(db, null);

      return r.rows as {
        contribution_id: string;
        state: string | null;
        receipt_status: string;
        facts_version: number | null;
        receipt_number: number | null;
        reason: string | null;
      }[];
    }

    async function filtered(who: Staff, statuses: string[]) {
      const r = await asCaller(db, who, FILTER_SQL, [statuses]);
      expect(r.ok, r.message).toBe(true);
      await role(db, null);

      return (r.rows as { id: string }[]).map((row) => row.id);
    }

    async function stageStatus(s: Stage) {
      return (
        await db.query(
          "select receipt_status from public.staged_gifts where id=$1",
          [s.stageId],
        )
      ).rows[0].receipt_status as string;
    }

    it("builds its arguments with the product's own builder", () => {
      expect(typeof staffReceiptDeliveryStatesArgs).toBe("function");
    });

    it("shows the replacement receipt owed after a partial return as held, queued, sending and sent for version 2, while the gift still shows version 1 sent, and filters on the same answer", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const s = await stage(A, "Partial");
        const other = await stage(B, "Control");
        await sendV1(s);
        await sendV1(other);

        const [v1] = await facts(s);
        expect(await read(s.finance, [s.donation])).toEqual([
          expect.objectContaining({
            contribution_id: s.donation,
            state: "sent",
            receipt_status: "sent",
            facts_version: 1,
            receipt_number: v1!.num,
          }),
        ]);

        await refund(s, 3000);
        const [, v2] = await facts(s);
        expect(v2).toMatchObject({ v: 2, num: v1!.num });
        expect(await stageStatus(s)).toBe("sent");
        expect(await read(s.finance, [s.donation])).toEqual([
          expect.objectContaining({ state: "queued", facts_version: 2 }),
        ]);

        await holdBeforeAutomaticDelivery(s, v2!.id);
        expect(await read(s.finance, [s.donation])).toEqual([
          expect.objectContaining({
            state: "held",
            receipt_status: "pending",
            facts_version: 2,
            receipt_number: v1!.num,
          }),
        ]);
        expect(await filtered(s.finance, ["pending"])).toContain(s.donation);
        expect(await filtered(s.finance, ["sent"])).not.toContain(s.donation);

        await release(v2!.id);
        expect(await read(s.finance, [s.donation])).toEqual([
          expect.objectContaining({ state: "queued", facts_version: 2 }),
        ]);

        await markFileReady(v2!.id);
        const opened = await openTarget(s, v2!.id);
        expect(await read(s.finance, [s.donation])).toEqual([
          expect.objectContaining({
            state: "sending",
            receipt_status: "pending",
            facts_version: 2,
          }),
        ]);

        const claimed = await claim(s, opened.id);
        expect(claimed).toMatchObject({ claimed: true });
        await settleSent(s, opened.id, claimed.claimed_at as string);

        expect(await read(s.finance, [s.donation])).toEqual([
          expect.objectContaining({
            state: "sent",
            receipt_status: "sent",
            facts_version: 2,
          }),
        ]);
        expect(await filtered(s.finance, ["sent"])).toContain(s.donation);
        expect(await filtered(s.finance, ["pending"])).not.toContain(
          s.donation,
        );

        expect(await read(s.finance, [other.donation])).toEqual([]);
        expect(await read(other.finance, [s.donation, other.donation])).toEqual(
          [
            expect.objectContaining({
              contribution_id: other.donation,
              state: "sent",
              facts_version: 1,
            }),
          ],
        );

        for (const status of ["sent", "pending", "failed", "not_sent"]) {
          expect(await filtered(other.finance, [status])).not.toContain(
            s.donation,
          );
          expect(await filtered(s.finance, [status])).not.toContain(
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

        expect(await read(whole.finance, [whole.donation])).toEqual([
          expect.objectContaining({
            state: "not_due",
            receipt_status: "not_sent",
          }),
        ]);
        expect(await filtered(whole.finance, ["not_sent"])).toContain(
          whole.donation,
        );
        expect(await filtered(whole.finance, ["sent"])).not.toContain(
          whole.donation,
        );

        const part = await stage(A, "Refused");
        await refund(part, 2000);
        const [, v2] = await facts(part);
        await holdBeforeAutomaticDelivery(part, v2!.id);
        const blocked = await plainLog(part, v2!.id);
        await db.query(
          "update public.email_send_logs set status='suppressed', error_code='do_not_email' where id=$1",
          [blocked],
        );

        expect(await read(part.finance, [part.donation])).toEqual([
          expect.objectContaining({
            state: "withheld",
            receipt_status: "not_sent",
            reason: "contact_blocked",
            facts_version: 2,
          }),
        ]);

        const failed = await plainLog(part, v2!.id);
        await db.query(
          "update public.email_send_logs set status='failed', error_code='provider_rejected', requested_at=clock_timestamp() + interval '1 second' where id=$1",
          [failed],
        );

        expect(await read(part.finance, [part.donation])).toEqual([
          expect.objectContaining({
            state: "failed",
            receipt_status: "failed",
            reason: "provider_rejected",
            facts_version: 2,
          }),
        ]);
        expect(await filtered(part.finance, ["failed"])).toContain(
          part.donation,
        );
      }));

    it("gives staff without the organization's receipt PDF permission the gift's receipt state and status but no receipt number, version or mail outcome, and gives them to staff who hold it", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const s = await stage(A, "Permission");
        await sendV1(s);
        const [v1] = await facts(s);
        const development = await staff(db, A, "development");

        expect(await read(development, [s.donation])).toEqual([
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
        expect(await filtered(development, ["sent"])).toContain(s.donation);

        expect(await read(s.finance, [s.donation])).toEqual([
          expect.objectContaining({
            state: "sent",
            receipt_status: "sent",
            facts_version: 1,
            receipt_number: v1!.num,
            attempted_at: expect.any(Date),
          }),
        ]);

        await db.query(
          `insert into public.contribution_receipt_delivery_policies (tenant_id, pdf_capability)
           values ($1, 'contributions.approve_corrections')
           on conflict (tenant_id) do update set pdf_capability = excluded.pdf_capability`,
          [A.tenant],
        );

        expect(await read(s.finance, [s.donation])).toEqual([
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

          const assignment = (
            await db.query(
              `INSERT INTO authz.memberships (user_id, tenant_id, role, is_active)
               VALUES ($1, $2, $3, true) RETURNING id`,
              [user, A.tenant, kind],
            )
          ).rows[0].id as string;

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

        expect(await read(financeB, [s.donation])).toEqual([]);
        expect(await read(s.finance, [s.donation])).toHaveLength(1);
      }));

    it("rolls back the filter replacement and then the reader with their Down blocks", () =>
      inTx(db, async () => {
        await role(db, null);
        await db.query(
          downSql(
            "20270222010000_al2681_contribution_receipt_filter_current.sql",
          ),
        );

        const def = (
          await db.query(
            "select pg_get_functiondef('public.staff_filtered_contributions(uuid[],uuid[],text[])'::regprocedure) d",
          )
        ).rows[0].d as string;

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
