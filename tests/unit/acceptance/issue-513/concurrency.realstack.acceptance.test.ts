import { randomUUID } from "node:crypto";
import type { Client } from "pg";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { addMember, callAs } from "../issue-2557/real-world";
import { ADMIN_URL } from "../issue-2678/harness";
import { migrated } from "../issue-570/harness";
import { blockedOrSettled } from "../shared/postgres";
import { anchor, candidates, filed, matching, organization } from "./harness";

async function pid(db: Client) {
  const { rows } = await db.query("select pg_backend_pid() as id");

  return z.object({ id: z.number() }).parse(rows[0]).id;
}

async function race(db: Client, other: Client, first: string, second: string) {
  const tenant = await organization(db);

  try {
    const { a, b } = await matching(db, tenant);
    await db.query(
      "insert into private.crm_duplicate_scans(tenant_id) values ($1)",
      [tenant],
    );
    const id = await anchor(db, tenant);
    const holder = await pid(db);
    const waiter = await pid(other);

    const run = async (client: Client, who: string) => {
      await client.query("begin; set local statement_timeout='10s'");

      if (who === "reversal") {
        return await client.query(
          "select id from public.donors where party_id=$1 for update",
          [b],
        );
      }

      if (who === "pair") {
        return await client.query(
          `select pg_advisory_xact_lock(hashtext('donor_merge_candidate'),
              hashtext($1::text||':'||least(x.id,y.id)::text||':'||greatest(x.id,y.id)::text))
           from public.donors x,public.donors y where x.party_id=$2 and y.party_id=$3`,
          [tenant, a, b],
        );
      }

      if (who === "scan") {
        await client.query("set local role service_role");

        const result = await client.query(
          "select public.scan_crm_duplicates($1,10) as data",
          [id],
        );

        return z.object({ data: z.json() }).parse(result.rows[0]);
      }

      await client.query("set local role tenant_guard");
      await client.query("select tenant_guard.enter($1)", [tenant]);

      if (who === "claim") {
        return await client.query(
          "select private.record_claim_merge_candidate($1,(select id from public.donors where party_id=$2),$3)",
          [tenant, b, a],
        );
      }

      return await client.query(
        "select private.file_crm_duplicate($1,$2,$3,$4,$5,'same_phone')",
        [tenant, randomUUID(), randomUUID(), a, b],
      );
    };

    const initial = await run(db, first);
    const pending = run(other, second);
    const blocked = await blockedOrSettled(db, pending, waiter, holder);
    await db.query("commit");
    const final = await pending;
    await other.query("commit");

    let retry;

    if (first === "pair" || first === "reversal") {
      retry = {
        before: await candidates(db, tenant),
        answer: await run(other, "scan"),
      };
      await other.query("commit");
    }

    return {
      blocked,
      ...(retry && { retry }),
      initial: first === "scan" ? initial : null,
      final: second === "scan" ? final : null,
      count: (await candidates(db, tenant)).length,
    };
  } finally {
    await db.query("rollback");
    await other.query("rollback");

    for (const table of [
      "private.crm_duplicate_filings",
      "private.crm_duplicate_scans",
      "public.donor_merge_candidates",
      "public.donors",
      "public.parties",
      "public.legal_entities",
    ]) {
      await db.query(`delete from ${table} where tenant_id=$1`, [tenant]);
    }

    await db.query("delete from public.tenants where id=$1", [tenant]);
  }
}

describe.skipIf(!ADMIN_URL)("AL-513 simultaneous filings", () => {
  const { db } = migrated();
  const { db: other } = migrated();

  it("refuses a staff assignment revoked while the command waits for its row", async () => {
    const tenant = await organization(db);
    const staff = await addMember(db, tenant);

    try {
      const holder = await pid(db);
      const waiter = await pid(other);
      await db.query("begin");
      await other.query("begin");
      await db.query(
        "update authz.memberships set revoked_at=now(), is_active=false where id=$1",
        [staff.assignment],
      );

      const pending = callAs(other, staff, "scan_crm_duplicates_now", {
        p_tenant_id: tenant,
        p_limit: 10,
      });

      const blocked = await blockedOrSettled(db, pending, waiter, holder);
      await db.query("commit");
      await expect(pending).resolves.toMatchObject({ code: "42501" });
      expect(blocked).toBe(true);
    } finally {
      await other.query("rollback");
      await db.query("rollback");
      await db.query("delete from authz.memberships where id=$1", [
        staff.assignment,
      ]);
      await db.query("delete from auth.users where id=$1", [staff.user]);
      await db.query("delete from public.legal_entities where tenant_id=$1", [
        tenant,
      ]);
      await db.query("delete from public.tenants where id=$1", [tenant]);
    }
  });

  it("keeps a staff search out while a worker holds the organization lock", async () => {
    const tenant = await organization(db);
    const staff = await addMember(db, tenant);

    try {
      await db.query(
        "insert into private.crm_duplicate_scans(tenant_id) values ($1)",
        [tenant],
      );
      const id = await anchor(db, tenant);
      await db.query("begin;set local role service_role");
      await db.query("select public.scan_crm_duplicates($1,10)", [id]);
      await other.query("begin");
      const holder = await pid(db);
      const waiter = await pid(other);

      const pending = callAs(other, staff, "scan_crm_duplicates_now", {
        p_tenant_id: tenant,
        p_limit: 10,
      });

      const blocked = await blockedOrSettled(db, pending, waiter, holder);
      await db.query("rollback");
      await expect(pending).resolves.toEqual({ data: { busy: true } });
      expect(blocked).toBe(false);
    } finally {
      await db.query("rollback");
      await other.query("rollback");
      await db.query(
        "delete from private.crm_duplicate_scans where tenant_id=$1",
        [tenant],
      );
      await db.query("delete from authz.memberships where id=$1", [
        staff.assignment,
      ]);
      await db.query("delete from auth.users where id=$1", [staff.user]);
      await db.query("delete from public.legal_entities where tenant_id=$1", [
        tenant,
      ]);
      await db.query("delete from public.tenants where id=$1", [tenant]);
    }
  });

  it("returns busy without waiting for a second search", async () => {
    await expect(race(db, other, "scan", "scan")).resolves.toEqual({
      initial: filed(0, 1),
      final: { data: { busy: true } },
      blocked: false,
      count: 1,
    });
  });

  it.each(["claim", "import"])(
    "yields immediately when a %s writer is already filing the pair",
    async (writer) => {
      await expect(race(db, other, writer, "scan")).resolves.toEqual({
        initial: null,
        final: filed(0, 0, 0, true),
        blocked: false,
        count: 1,
      });
    },
  );

  it.each(["pair", "reversal"])(
    "skips a busy %s lock without waiting and files on retry",
    async (lock) => {
      await expect(race(db, other, lock, "scan")).resolves.toEqual({
        retry: { before: [], answer: filed(0, 1) },
        initial: null,
        final: filed(0, 0, 0, true),
        blocked: false,
        count: 1,
      });
    },
  );

  it.each(["claim", "import"])(
    "holds the pair lock until a %s can see its filing",
    async (writer) => {
      await expect(race(db, other, "scan", writer)).resolves.toEqual({
        initial: filed(0, 1),
        final: null,
        blocked: true,
        count: 1,
      });
    },
  );
});
