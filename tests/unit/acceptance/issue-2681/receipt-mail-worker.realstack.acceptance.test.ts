import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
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
} from "./wp8a-rest2a-harness";
import type { Side } from "./wp8a-rest2a-harness";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const HASH = "c".repeat(64);
const DEFER = "mail_delivery_defer_target_anchored";

describe.skipIf(!ADMIN_URL)(
  "a receipt owed after money goes back is released to the mail schedule, and a failure before any delivery backs it off and then parks it (real stack, two organizations)",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function tryCall(fn: string, args: unknown[]) {
      await db.query("SAVEPOINT worker_rpc");
      await db.query(
        "select pg_catalog.set_config('app.current_tenant_id','',true)",
      );

      try {
        await db.query("SET LOCAL ROLE service_role");

        const { rows } = await db.query(
          `SELECT public.${fn}(${args.map((_, i) => `$${i + 1}`).join(",")}) AS r`,
          args,
        );

        await db.query("RESET ROLE");
        await db.query("RELEASE SAVEPOINT worker_rpc");

        return { ok: true as const, r: rows[0].r as Record<string, unknown> };
      } catch (error) {
        await db.query("ROLLBACK TO SAVEPOINT worker_rpc");
        await db.query("RELEASE SAVEPOINT worker_rpc");

        const e = error as pg.DatabaseError;

        return { ok: false as const, code: e.code, message: e.message };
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
          { amount: 100, fund: await feeFund(db, side), fee: true },
        ],
        contact: { email, first: "Ada", last: surname },
      });

      await pay(db, intake);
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
        [side.tenant, row.id, rev, randomUUID(), "Post mail worker fixture"],
      );

      expect(approved.ok, approved.message).toBe(true);
      await role(db, null);

      const donor = (
        await db.query("select donor_id from public.staged_gifts where id=$1", [
          row.id,
        ])
      ).rows[0].donor_id as string;

      const factsId = (
        await db.query(
          "select id from public.gift_receipt_facts where tenant_id=$1 and posted_gift_id=$2 and facts_version=1",
          [side.tenant, approved.rows[0].r.posted_gift_id],
        )
      ).rows[0].id as string;

      await db.query(
        `update public.gift_receipt_files
            set status='ready', pending_reason=null, sha256=$2, byte_size=64, rendered_at=clock_timestamp(),
                prior_delivery_checked_at=coalesce(prior_delivery_checked_at, clock_timestamp())
          where facts_id=$1`,
        [factsId, HASH],
      );

      return {
        side,
        donor,
        factsId,
        stageId: row.id as string,
        gift: approved.rows[0].r.posted_gift_id as string,
      };
    }

    type Stage = Awaited<ReturnType<typeof stage>>;

    async function target(s: Stage) {
      return (
        await db.query(
          `select mail_reason reason, mail_disposition disposition, failure_count failures,
                  reason_code code, primary_delivery_id delivery,
                  round(extract(epoch from next_attempt_at - clock_timestamp()) / 60)::int due_in
             from private.receipt_reissues
            where tenant_id=$1 and successor_facts_id=$2 and previous_facts_id is null`,
          [s.side.tenant, s.factsId],
        )
      ).rows as {
        reason: string;
        disposition: string | null;
        failures: number;
        code: string | null;
        delivery: string | null;
        due_in: number | null;
      }[];
    }

    async function listed(tenant: string) {
      const swept = (
        await db.query(
          "select public.mail_delivery_sweep(200,'receipt','staged_gift') r",
        )
      ).rows[0].r as { targets?: { tenant_id: string; facts_id: string }[] };

      return (swept.targets ?? [])
        .filter((t) => t.tenant_id === tenant)
        .map((t) => t.facts_id);
    }

    const makeDue = (s: Stage) =>
      db.query(
        "update private.receipt_reissues set next_attempt_at = clock_timestamp() - interval '1 second' where tenant_id=$1 and successor_facts_id=$2",
        [s.side.tenant, s.factsId],
      );

    async function tenantQueue(tenant: string) {
      return (
        await db.query(
          "select id, mail_disposition, failure_count, reason_code, next_attempt_at from private.receipt_reissues where tenant_id=$1 order by id",
          [tenant],
        )
      ).rows;
    }

    it("writes a new first receipt released and lists it for the mail schedule, while a target held before the lift stays held and is never listed", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const other = await stage(B, "Control");
        const otherBefore = await tenantQueue(B.tenant);
        const fresh = await stage(A, "Fresh");
        const historical = await stage(A, "Historical");

        await db.query(
          "update private.receipt_reissues set mail_disposition='held' where tenant_id=$1 and successor_facts_id=$2",
          [A.tenant, historical.factsId],
        );

        expect(await target(fresh)).toEqual([
          {
            reason: "first",
            disposition: null,
            failures: 0,
            code: null,
            delivery: null,
            due_in: null,
          },
        ]);

        const mine = await listed(A.tenant);

        expect(mine).toContain(fresh.factsId);
        expect(mine).not.toContain(historical.factsId);
        expect((await target(historical))[0]!.disposition).toBe("held");
        expect(await listed(B.tenant)).toEqual([other.factsId]);
        expect(await tenantQueue(B.tenant)).toEqual(otherBefore);
      }));

    it("backs a released target off 30, 60 and 120 minutes, parks it for review on the fourth failure, changes nothing on a repeat before it is due, and refuses another organization's call and an unknown reason", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const other = await stage(B, "Control");
        const otherBefore = await tenantQueue(B.tenant);
        const s = await stage(A, "Backoff");

        const defer = (reason = "sender_missing", tenant = A.tenant) =>
          tryCall(DEFER, [tenant, s.stageId, s.factsId, reason]);

        expect(await defer()).toMatchObject({
          ok: true,
          r: { deferred: true, failure_count: 1, disposition: null },
        });
        expect(await target(s)).toMatchObject([
          {
            disposition: null,
            failures: 1,
            code: "sender_missing",
            due_in: 30,
          },
        ]);
        expect(await listed(A.tenant)).not.toContain(s.factsId);

        expect(await defer("recipient_invalid")).toMatchObject({
          ok: true,
          r: { deferred: false, failure_count: 1 },
        });
        expect(await target(s)).toMatchObject([
          { failures: 1, code: "sender_missing", due_in: 30 },
        ]);

        await makeDue(s);
        expect(await listed(A.tenant)).toContain(s.factsId);
        expect(await defer("receipt_file_not_ready")).toMatchObject({
          ok: true,
          r: { deferred: true, failure_count: 2 },
        });
        expect(await target(s)).toMatchObject([
          { failures: 2, code: "receipt_file_not_ready", due_in: 60 },
        ]);

        await makeDue(s);
        await defer("recipient_changed");
        expect(await target(s)).toMatchObject([
          { failures: 3, code: "recipient_changed", due_in: 120 },
        ]);

        await makeDue(s);
        expect(await defer("receipt_preparation_failed")).toMatchObject({
          ok: true,
          r: { deferred: true, failure_count: 4, disposition: "review" },
        });
        expect(await target(s)).toEqual([
          {
            reason: "first",
            disposition: "review",
            failures: 4,
            code: "receipt_preparation_failed",
            delivery: null,
            due_in: null,
          },
        ]);
        expect(await listed(A.tenant)).not.toContain(s.factsId);
        expect(await defer()).toMatchObject({
          ok: true,
          r: { deferred: false, disposition: "review" },
        });

        expect(await defer("sender_missing", B.tenant)).toMatchObject({
          ok: false,
          code: "42501",
          message: "mail_anchor_not_found",
        });
        expect(
          await tryCall(DEFER, [
            B.tenant,
            other.stageId,
            s.factsId,
            "sender_missing",
          ]),
        ).toMatchObject({ ok: true, r: { deferred: false } });
        expect(
          await tryCall(DEFER, [A.tenant, s.stageId, s.factsId, "made_up"]),
        ).toMatchObject({ ok: false, code: "22023" });
        expect(await tenantQueue(B.tenant)).toEqual(otherBefore);
      }));

    it("refuses a missing organization before validating a receipt failure on fresh and reused connections", async () => {
      const client = new pg.Client({ connectionString: ADMIN_URL });
      await client.connect();

      try {
        const defer = () =>
          client.query(
            "select private.defer_receipt_target(null, null, null, null)",
          );

        await expect(defer()).rejects.toMatchObject({ code: "42501" });
        await client.query(
          "select set_config('app.current_tenant_id', '', false)",
        );
        await expect(defer()).rejects.toMatchObject({ code: "42501" });
      } finally {
        await client.end();
      }
    });

    it("grants the defer command to service_role only, runs its organization check inside tenant_guard, and leaves the private writer to tenant_guard alone", async () => {
      const { rows } = await db.query(
        `select n.nspname || '.' || p.proname fn, pg_get_userbyid(p.proowner) owner,
                p.prosecdef definer, p.provolatile volatile, p.proparallel parallel,
                p.proconfig config,
                array(select a.grantee::regrole::text
                        from aclexplode(p.proacl) a
                       where a.privilege_type = 'EXECUTE' and a.grantee <> p.proowner
                       order by 1) grantees
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where (n.nspname, p.proname) in (('public', $1), ('tenant_guard', $1), ('private', 'defer_receipt_target'))
          order by 1`,
        [DEFER],
      );

      expect(rows).toEqual([
        {
          fn: "private.defer_receipt_target",
          owner: "postgres",
          definer: true,
          volatile: "v",
          parallel: "u",
          config: ['search_path=""'],
          grantees: ["tenant_guard"],
        },
        {
          fn: `public.${DEFER}`,
          owner: "postgres",
          definer: false,
          volatile: "v",
          parallel: "u",
          config: ['search_path=""'],
          grantees: ["service_role"],
        },
        {
          fn: `tenant_guard.${DEFER}`,
          owner: "tenant_guard",
          definer: true,
          volatile: "v",
          parallel: "u",
          config: ['search_path=""'],
          grantees: ["service_role"],
        },
      ]);
    });
  },
);
