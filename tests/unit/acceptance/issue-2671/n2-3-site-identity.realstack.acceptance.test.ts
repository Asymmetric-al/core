import {
  readBoolean,
  readColumn,
  readInteger,
  readOptionalColumn,
  readRow,
  readRowId,
  readRows,
  readText,
} from "../../../fixtures/pg-results";
import { isObject, isString } from "../../helpers/workflow-values";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import { CAPACITY_PROFILE } from "@asym/lib/cms/capacity-profile";
import { Client } from "pg";
import { z } from "zod";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { isLoopbackDatabaseUrl } from "../../../../packages/env/src/database-url.mjs";
import { assessEnvironmentMarker } from "../../../../scripts/lib/environment-marker.mjs";
import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { claimSql } from "../issue-2676/site-fixture";
import {
  createProviderSession,
  fixtureSessionId,
} from "../shared/provider-session";
import { insertRelease } from "../issue-2680/public-admission-fixture";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

function assertSafeReplayAdminUrl(adminUrl: string): void {
  if (!isLoopbackDatabaseUrl(adminUrl)) {
    throw new Error(
      "Refusing to run rollback and migration SQL against a non-loopback TENANT_GUARD_IT_ADMIN_DATABASE_URL.",
    );
  }
}

function readPgError(err: unknown) {
  const fields = new Map<string, unknown>(
    isObject(err) ? Object.entries(err) : [],
  );

  const code = fields.get("code");
  const message = fields.get("message");
  const hint = fields.get("hint");
  const detail = isString(message) ? message : undefined;

  const description =
    detail ?? (err instanceof Error ? err.message : undefined);

  return {
    ...(isString(code) ? { code } : undefined),
    ...(description === undefined ? undefined : { message: description }),
    ...(isString(hint) ? { hint } : undefined),
  };
}

async function waitForLockWait(
  admin: Client,
  pid: number,
  timeoutMs = 5000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const res = await admin.query(
      "select wait_event_type = 'Lock' as waiting from pg_stat_activity where pid = $1",
      [pid],
    );

    if (readOptionalColumn(res.rows[0], "waiting") === true) {
      return;
    }

    await new Promise((resolve) => {
      setTimeout(resolve, 15);
    });
  }

  throw new Error(`Timed out waiting for backend ${pid} to block on a lock`);
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL",
  () => expect(ADMIN_URL).toBeTruthy(),
);

test("refuses non-loopback and routing-override URLs before running N11 rollback SQL", () => {
  expect(() =>
    assertSafeReplayAdminUrl("postgres://postgres:pw@db.example.com:5432/app"),
  ).toThrow(/non-loopback/);
  expect(() =>
    assertSafeReplayAdminUrl(
      "postgres://postgres:pw@127.0.0.1:5432/app?host=db.example.com",
    ),
  ).toThrow(/non-loopback/);
  expect(() =>
    assertSafeReplayAdminUrl("postgres://postgres:pw@127.0.0.1:5432/postgres"),
  ).not.toThrow();
  expect(() =>
    assertSafeReplayAdminUrl("postgres://postgres:pw@localhost:5432/postgres"),
  ).not.toThrow();
  expect(() =>
    assertSafeReplayAdminUrl("postgres://postgres:pw@[::1]:5432/postgres"),
  ).not.toThrow();
});

const settingsSites = z.array(
  z.looseObject({
    id: z.string(),
    name: z.string(),
    footer_credit: z.boolean().optional(),
  }),
);

function readSites(row: unknown) {
  return settingsSites.parse(readColumn(row, "result", "sites"));
}

type Caller = {
  userId: string;
  tenantId: string;
  membershipId: string;
  roleClass: "staff" | "donor" | "missionary";
};

describe.skipIf(!ADMIN_URL)(
  "N2 part 3 PR A: public Site identity, default-off footer credit, and expand-safe admission (AL-2671)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const tag = randomUUID().slice(0, 8);

    const id = {
      TA: randomUUID(),
      TB: randomUUID(),
      siteA1: randomUUID(),
      siteA2: randomUUID(),
      siteB1: randomUUID(),
      userAdminA: randomUUID(),
      userStaffNoCapA: randomUUID(),
      userDonorA: randomUUID(),
      userMissionaryA: randomUUID(),
      userAdminB: randomUUID(),
      memAdminA: randomUUID(),
      memStaffNoCapA: randomUUID(),
      memDonorA: randomUUID(),
      memMissionaryA: randomUUID(),
      memAdminB: randomUUID(),
      relHomeA1: randomUUID(),
      relHomeA2: randomUUID(),
      relHomeB1: randomUUID(),
      relNavA1: randomUUID(),
      relWorkerA1: randomUUID(),
      relFundA1: randomUUID(),
      partyA: randomUUID(),
      missionaryA: randomUUID(),
      fundA: randomUUID(),
    };

    const hosts = {
      a1: `n23-a1-${tag}.example`,
      a2: `n23-a2-${tag}.example`,
      b1: `n23-b1-${tag}.example`,
    };

    const adminA: Caller = {
      userId: id.userAdminA,
      tenantId: id.TA,
      membershipId: id.memAdminA,
      roleClass: "staff",
    };

    const staffNoCapA: Caller = {
      userId: id.userStaffNoCapA,
      tenantId: id.TA,
      membershipId: id.memStaffNoCapA,
      roleClass: "staff",
    };

    const donorA: Caller = {
      userId: id.userDonorA,
      tenantId: id.TA,
      membershipId: id.memDonorA,
      roleClass: "donor",
    };

    const missionaryA: Caller = {
      userId: id.userMissionaryA,
      tenantId: id.TA,
      membershipId: id.memMissionaryA,
      roleClass: "missionary",
    };

    const adminB: Caller = {
      userId: id.userAdminB,
      tenantId: id.TB,
      membershipId: id.memAdminB,
      roleClass: "staff",
    };

    async function asRole(
      role: "anon" | "authenticated",
      caller: Caller | null,
      sql: string,
      params: unknown[] = [],
    ): Promise<{
      rows: ReturnType<typeof readRows>;
      code: string | null;
      message: string;
      hint: string | null;
    }> {
      const sessionId =
        role === "authenticated" && caller
          ? await fixtureSessionId(db, role, caller.userId, caller.tenantId)
          : null;

      await db.query("savepoint sp_n23");

      try {
        await db.query(`set local role ${role}`);

        await (caller
          ? db.query(
              `select set_config('request.jwt.claims', $1, true),
                    set_config('request.jwt.claim.sub', '', true),
                    set_config('request.headers', $2, true)`,
              [
                JSON.stringify({
                  sub: caller.userId,
                  role,
                  ...(sessionId ? { session_id: sessionId } : undefined),
                }),
                JSON.stringify({
                  "x-asym-tenant": caller.tenantId,
                  "x-asym-assignment": caller.membershipId,
                  "x-asym-role-class": caller.roleClass,
                }),
              ],
            )
          : db.query(
              `select set_config('request.jwt.claims', '', true),
                    set_config('request.jwt.claim.sub', '', true),
                    set_config('request.headers', '', true)`,
            ));

        const res = await db.query(sql, params);
        await db.query("reset role");
        await db.query("rollback to savepoint sp_n23");

        return {
          rows: readRows(res.rows),
          code: null,
          message: "",
          hint: null,
        };
      } catch (error) {
        const pgErr = readPgError(error);
        await db.query("reset role").catch(() => undefined);
        await db.query("rollback to savepoint sp_n23");

        return {
          rows: [],
          code: pgErr.code ?? "UNKNOWN",
          message: pgErr.message ?? String(error),
          hint: pgErr.hint ?? null,
        };
      }
    }

    async function inAuthenticatedSavepoint<T>(
      savepoint: string,
      caller: Caller,
      run: () => Promise<T>,
    ): Promise<T> {
      const sessionId = await fixtureSessionId(
        db,
        "authenticated",
        caller.userId,
        caller.tenantId,
      );

      await db.query(`savepoint ${savepoint}`);

      try {
        await db.query("set local role authenticated");
        await db.query(
          `select set_config('request.jwt.claims', $1, true),
                  set_config('request.jwt.claim.sub', '', true),
                  set_config('request.headers', $2, true)`,
          [
            JSON.stringify({
              sub: caller.userId,
              role: "authenticated",
              session_id: sessionId,
            }),
            JSON.stringify({
              "x-asym-tenant": caller.tenantId,
              "x-asym-assignment": caller.membershipId,
              "x-asym-role-class": caller.roleClass,
            }),
          ],
        );

        return await run();
      } finally {
        await db.query("reset role").catch(() => undefined);
        await db.query(`rollback to savepoint ${savepoint}`);
      }
    }

    beforeAll(async () => {
      assertSafeReplayAdminUrl(ADMIN_URL);
      await db.connect();
      await db.query("begin");
      await db.query(
        `insert into public.tenants (id, name, slug, status)
         values ($1, 'Org Alpha', $2, 'active'),
                ($3, 'Org Beta', $4, 'active')`,
        [id.TA, `n23-a-${tag}`, id.TB, `n23-b-${tag}`],
      );

      for (const uid of [
        id.userAdminA,
        id.userStaffNoCapA,
        id.userDonorA,
        id.userMissionaryA,
        id.userAdminB,
      ]) {
        await db.query(`insert into auth.users (id, email) values ($1, $2)`, [
          uid,
          `n23-${uid.slice(0, 8)}@example.org`,
        ]);
      }

      await db.query(
        `insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_tenant_admin, is_active)
         values ($1, $2, $3, 'staff', 'development', true, true),
                ($4, $5, $3, 'staff', 'member_care', false, true),
                ($6, $7, $3, 'donor', null, false, true),
                ($8, $9, $3, 'missionary', null, false, true),
                ($10, $11, $12, 'staff', 'development', true, true)`,
        [
          id.memAdminA,
          id.userAdminA,
          id.TA,
          id.memStaffNoCapA,
          id.userStaffNoCapA,
          id.memDonorA,
          id.userDonorA,
          id.memMissionaryA,
          id.userMissionaryA,
          id.memAdminB,
          id.userAdminB,
          id.TB,
        ],
      );
      await db.query(
        `insert into public.sites (id, tenant_id, name, is_default, status)
         values ($1, $2, 'Alpha Primary', true, 'active'),
                ($3, $2, 'Alpha Campaigns', false, 'active'),
                ($4, $5, 'Beta Private', true, 'active')`,
        [id.siteA1, id.TA, id.siteA2, id.siteB1, id.TB],
      );

      for (const claim of [
        claimSql({ host: hosts.a1, tenant: id.TA, site: id.siteA1 }),
        claimSql({ host: hosts.a2, tenant: id.TA, site: id.siteA2 }),
        claimSql({ host: hosts.b1, tenant: id.TB, site: id.siteB1 }),
      ]) {
        await db.query(claim);
      }

      await db.query(
        `update public.sites set primary_domain = $1 where id = $2`,
        [hosts.a1, id.siteA1],
      );
      await db.query(
        `update public.sites set primary_domain = $1 where id = $2`,
        [hosts.a2, id.siteA2],
      );
      await db.query(
        `update public.sites set primary_domain = $1 where id = $2`,
        [hosts.b1, id.siteB1],
      );

      await db.query(
        `insert into public.legal_entities (id, tenant_id, name, country_code, currency, legal_name)
         values ($1, $1, 'Org Alpha Entity', 'US', 'usd', 'Org Alpha Entity')`,
        [id.TA],
      );
      await db.query(
        `insert into public.parties (id, tenant_id, display_name, public_alias, security_level, security_level_source, do_not_publish)
         values ($1, $2, 'Worker Alpha', 'Alpha Worker', 'standard', 'manual', false)`,
        [id.partyA, id.TA],
      );
      await db.query(
        `insert into public.missionaries (id, tenant_id, party_id, profile_id, legal_entity_id)
         values ($1, $2, $3, null, $2)`,
        [id.missionaryA, id.TA, id.partyA],
      );
      await db.query(
        `insert into public.funds (id, tenant_id, legal_entity_id, name, is_active, fund_kind, public_visibility, public_note)
         values ($1, $2, $2, 'General Alpha Fund', true, 'organization', 'listed', 'Supports field work')`,
        [id.fundA, id.TA],
      );

      id.relHomeA1 = await insertRelease(
        db,
        { user: id.userAdminA, assignment: id.memAdminA },
        {
          tenant: id.TA,
          site: id.siteA1,
          kind: "page",
          path: "/",
          body: { kind: "home", title: "Alpha Home" },
        },
      );
      id.relNavA1 = await insertRelease(
        db,
        { user: id.userAdminA, assignment: id.memAdminA },
        {
          tenant: id.TA,
          site: id.siteA1,
          kind: "navigation",
          path: null,
          body: { items: [{ label: "Home", href: "/" }] },
        },
      );
      id.relWorkerA1 = await insertRelease(
        db,
        { user: id.userAdminA, assignment: id.memAdminA },
        {
          tenant: id.TA,
          site: id.siteA1,
          kind: "page",
          path: "/w-alpha",
          subject: { kind: "missionary", worker: id.missionaryA },
          body: { kind: "worker" },
        },
      );
      id.relFundA1 = await insertRelease(
        db,
        { user: id.userAdminA, assignment: id.memAdminA },
        {
          tenant: id.TA,
          site: id.siteA1,
          kind: "page",
          path: "/f-general",
          subject: { kind: "project", fund: id.fundA },
          body: { kind: "fund" },
        },
      );
      id.relHomeA2 = await insertRelease(
        db,
        { user: id.userAdminA, assignment: id.memAdminA },
        {
          tenant: id.TA,
          site: id.siteA2,
          kind: "page",
          path: "/",
          body: { kind: "home", title: "Alpha Campaigns Home" },
        },
      );
      id.relHomeB1 = await insertRelease(
        db,
        { user: id.userAdminB, assignment: id.memAdminB },
        {
          tenant: id.TB,
          site: id.siteB1,
          kind: "page",
          path: "/",
          body: { kind: "home", title: "Beta Home" },
        },
      );
    });

    afterAll(async () => {
      await db.query("rollback").catch(() => undefined);
      await db.end();
    });

    it("offers editors only active websites in their organization, even before a live address exists", async () => {
      const query = "select public.web_studio_active_sites($1) as websites";

      const options = (caller: Caller) =>
        asRole("authenticated", caller, query, [id.TA]);

      await db.query("savepoint website_options");

      try {
        await db.query(
          "update public.sites set primary_domain = null where id = $1",
          [id.siteA2],
        );

        const read = await options(staffNoCapA);
        expect(read.code, read.message).toBeNull();

        expect(read.rows).toEqual([
          {
            websites: [
              { id: id.siteA1, host: hosts.a1 },
              { id: id.siteA2, host: null },
            ],
          },
        ]);

        await db.query(
          "update public.sites set status = 'inactive' where id = $1",
          [id.siteA2],
        );

        expect((await options(adminA)).rows).toEqual([
          { websites: [{ id: id.siteA1, host: hosts.a1 }] },
        ]);

        for (const denied of [adminB, donorA, missionaryA]) {
          expect((await options(denied)).rows).toEqual([{ websites: null }]);
        }

        expect((await asRole("anon", null, query, [id.TA])).code).toBe("42501");
      } finally {
        await db.query("rollback to savepoint website_options");
      }
    });

    it("keeps tenant_site_settings, create_site, and set_site_status compatible with the previous build's strict schemas while exposing footer_credit via tenant_site_settings_v2", async () => {
      const baseSiteFields = {
        id: z.guid(),
        name: z.string(),
        is_default: z.boolean(),
        status: z.enum(["active", "inactive"]),
        primary_domain: z.string().nullable(),
      };

      const baseSiteSettingsRpcSchema = z.strictObject({
        sites: z.array(z.strictObject(baseSiteFields)),
        brand: z.strictObject({ display_name: z.string() }).nullable(),
      });

      const baseSiteCommandRowSchema = z.strictObject({
        ...baseSiteFields,
        tenant_id: z.guid(),
      });

      const oldSettings = await asRole(
        "authenticated",
        adminA,
        "select public.tenant_site_settings($1) as result",
        [id.TA],
      );

      expect(oldSettings.code, oldSettings.message).toBeNull();
      expect(
        baseSiteSettingsRpcSchema.safeParse(
          readColumn(oldSettings.rows[0], "result"),
        ).success,
      ).toBe(true);

      const oldCreate = await asRole(
        "authenticated",
        adminA,
        "select public.create_site($1, $2) as result",
        [id.TA, "Previous Build Site"],
      );

      expect(oldCreate.code, oldCreate.message).toBeNull();
      expect(
        baseSiteCommandRowSchema.safeParse(
          readColumn(oldCreate.rows[0], "result"),
        ).success,
      ).toBe(true);

      const oldStatus = await asRole(
        "authenticated",
        adminA,
        "select public.set_site_status($1, $2, $3) as result",
        [id.TA, id.siteA2, "inactive"],
      );

      expect(oldStatus.code, oldStatus.message).toBeNull();
      expect(
        baseSiteCommandRowSchema.safeParse(
          readColumn(oldStatus.rows[0], "result"),
        ).success,
      ).toBe(true);

      const v2Settings = await asRole(
        "authenticated",
        adminA,
        "select public.tenant_site_settings_v2($1) as result",
        [id.TA],
      );

      expect(v2Settings.code, v2Settings.message).toBeNull();
      const v2Sites = readSites(v2Settings.rows[0]);
      expect(v2Sites).toHaveLength(2);
      expect(v2Sites.every((site) => site.footer_credit === false)).toBe(true);

      const v2Foreign = await asRole(
        "authenticated",
        adminB,
        "select public.tenant_site_settings_v2($1) as result",
        [id.TA],
      );

      expect(v2Foreign.code).toBe("42501");
    });

    it("defaults footer_credit to false on existing and newly created Sites and classifies sites.name and sites.footer_credit as public", async () => {
      const existing = await db.query(
        `select id::text, footer_credit from public.sites where id in ($1, $2, $3) order by id`,
        [id.siteA1, id.siteA2, id.siteB1],
      );

      expect(
        readRows(existing.rows).every((r) => r.footer_credit === false),
      ).toBe(true);

      const created = await inAuthenticatedSavepoint(
        "sp_fresh_site_default",
        adminA,
        async () => {
          const createRes = await db.query(
            "select public.create_site($1, $2) as result",
            [id.TA, "Fresh Default Off Site"],
          );

          const createdSite = readRow(readColumn(createRes.rows[0], "result"));

          const settingsRes = await db.query(
            "select public.tenant_site_settings_v2($1) as result",
            [id.TA],
          );

          const listed = readSites(settingsRes.rows[0]).find(
            (site) => site.id === readRowId(createdSite),
          );

          return { result: createdSite, listed };
        },
      );

      expect("footer_credit" in created.result).toBe(false);
      expect(created.listed?.footer_credit).toBe(false);

      const policies = await db.query(
        `select field_key, surface, sensitivity_category::text as category, visible, editable, exportable
           from public.field_policies
          where tenant_id is null
            and record_type = 'sites'
            and field_key in ('name', 'footer_credit')`,
      );

      const map = Object.fromEntries(
        readRows(policies.rows).map((r) => [
          `${readText(r.field_key)} ${readText(r.surface)}`,
          `${readText(r.category)} ${readBoolean(r.visible) ? "v" : "-"}${readBoolean(r.editable) ? "e" : "-"}${readBoolean(r.exportable) ? "x" : "-"}`,
        ]),
      );

      expect(map).toEqual({
        "name mission_control": "public ve-",
        "name donor": "public ---",
        "name missionary": "public ---",
        "name public": "public v--",
        "name export": "public ---",
        "footer_credit mission_control": "public ve-",
        "footer_credit donor": "public ---",
        "footer_credit missionary": "public ---",
        "footer_credit public": "public v--",
        "footer_credit export": "public ---",
      });
    });

    it("isolates organizations, enforces sites.manage and role boundaries, and updates Site identity + audit log", async () => {
      const foreignWrite = await asRole(
        "authenticated",
        adminA,
        "select public.set_site_identity($1, $2, $3, $4) as result",
        [id.TA, id.siteB1, "Hijacked Beta", true],
      );

      expect(foreignWrite.code).toBe("P0002");

      const wrongTenantArg = await asRole(
        "authenticated",
        adminA,
        "select public.set_site_identity($1, $2, $3, $4) as result",
        [id.TB, id.siteB1, "Hijacked Beta", true],
      );

      expect(wrongTenantArg.code).toBe("42501");

      for (const denied of [donorA, missionaryA, staffNoCapA]) {
        const res = await asRole(
          "authenticated",
          denied,
          "select public.set_site_identity($1, $2, $3, $4) as result",
          [id.TA, id.siteA1, "Unauthorized Rename", true],
        );

        expect(res.code).toBe("42501");
      }

      const anonWrite = await asRole(
        "anon",
        null,
        "select public.set_site_identity($1, $2, $3, $4) as result",
        [id.TA, id.siteA1, "Anon Rename", true],
      );

      expect(anonWrite.code).toBe("42501");

      const expiredSessionId = await createProviderSession(
        db,
        adminA.userId,
        id.TA,
      );

      await db.query(
        "update private.staff_session_proofs set proved_at = now() - interval '2 hours' where session_id = $1",
        [expiredSessionId],
      );

      const beforeExpiredAudit = readInteger(
        readColumn(
          (
            await db.query(
              "select count(*)::int as n from public.audit_logs where tenant_id = $1 and resource_type = 'site' and resource_id = $2 and action = 'site_identity_updated'",
              [id.TA, id.siteA1],
            )
          ).rows[0],
          "n",
        ),
      );

      await db.query("savepoint sp_expired_proof");
      let expiredErr: ReturnType<typeof readPgError> | undefined;

      try {
        await db.query("set local role authenticated");
        await db.query("select set_config('request.jwt.claims', $1, true)", [
          JSON.stringify({
            sub: adminA.userId,
            role: "authenticated",
            session_id: expiredSessionId,
          }),
        ]);
        await db.query("select set_config('request.headers', $1, true)", [
          JSON.stringify({
            "x-asym-tenant": adminA.tenantId,
            "x-asym-assignment": adminA.membershipId,
            "x-asym-role-class": adminA.roleClass,
          }),
        ]);
        await db.query("select public.set_site_identity($1, $2, $3, $4)", [
          id.TA,
          id.siteA1,
          "Expired Proof Rename",
          true,
        ]);
        await db.query("reset role");
        await db.query("release savepoint sp_expired_proof");
      } catch (error) {
        expiredErr = readPgError(error);
        await db.query("reset role").catch(() => undefined);
        await db.query("rollback to savepoint sp_expired_proof");
      }

      expect(expiredErr?.code).toBe("42501");
      expect(expiredErr?.hint).toBe("FRESH_PROOF_REQUIRED");

      const siteAfterExpired = readRow(
        (
          await db.query(
            "select name, footer_credit from public.sites where id = $1",
            [id.siteA1],
          )
        ).rows[0],
      );

      expect(siteAfterExpired).toEqual({
        name: "Alpha Primary",
        footer_credit: false,
      });

      const afterExpiredAudit = readInteger(
        readColumn(
          (
            await db.query(
              "select count(*)::int as n from public.audit_logs where tenant_id = $1 and resource_type = 'site' and resource_id = $2 and action = 'site_identity_updated'",
              [id.TA, id.siteA1],
            )
          ).rows[0],
          "n",
        ),
      );

      expect(afterExpiredAudit).toBe(beforeExpiredAudit);

      for (const bad of [
        "  Leading Space",
        "Alpha\tMissions",
        "Alpha\u0007Missions",
        "Alpha\u0085Missions",
        "\u200BAlpha",
        "Alpha\uFEFF",
        "\u00A0Alpha",
        "North\u202ESite",
        "North\u2028Site",
        "North\u2029Site",
        "North\u200BSite",
      ]) {
        const badName = await asRole(
          "authenticated",
          adminA,
          "select public.set_site_identity($1, $2, $3, $4) as result",
          [id.TA, id.siteA1, bad, true],
        );

        expect(badName.code, JSON.stringify(bad)).toBe("23514");

        const badCreate = await asRole(
          "authenticated",
          adminA,
          "select public.create_site($1, $2) as result",
          [id.TA, bad],
        );

        expect(badCreate.code, `create_site ${JSON.stringify(bad)}`).toBe(
          "23514",
        );
      }

      const settingsB = await asRole(
        "authenticated",
        adminB,
        "select public.tenant_site_settings($1) as result",
        [id.TB],
      );

      expect(settingsB.code, settingsB.message).toBeNull();
      const sitesB = readSites(settingsB.rows[0]);
      expect(sitesB).toHaveLength(1);
      expect(readRowId(sitesB[0])).toBe(id.siteB1);

      const editSessionId = await createProviderSession(
        db,
        adminA.userId,
        id.TA,
      );

      await db.query("savepoint sp_staff_edit");

      try {
        await db.query("set local role authenticated");
        await db.query(
          `select set_config('request.jwt.claims', $1, true),
                  set_config('request.jwt.claim.sub', '', true),
                  set_config('request.headers', $2, true)`,
          [
            JSON.stringify({
              sub: adminA.userId,
              role: "authenticated",
              session_id: editSessionId,
            }),
            JSON.stringify({
              "x-asym-tenant": adminA.tenantId,
              "x-asym-assignment": adminA.membershipId,
              "x-asym-role-class": adminA.roleClass,
            }),
          ],
        );

        const updated = await db.query(
          "select public.set_site_identity($1, $2, $3, $4) as result",
          [id.TA, id.siteA1, "Alpha Missions", true],
        );

        expect(readColumn(updated.rows[0], "result")).toMatchObject({
          id: id.siteA1,
          tenant_id: id.TA,
          name: "Alpha Missions",
          footer_credit: true,
        });

        const settingsA = await db.query(
          "select public.tenant_site_settings_v2($1) as result",
          [id.TA],
        );

        const sitesA = readSites(settingsA.rows[0]);
        expect(sitesA).toHaveLength(2);
        expect(sitesA.find((s) => s.id === id.siteA1)).toMatchObject({
          name: "Alpha Missions",
          footer_credit: true,
        });
        expect(sitesA.find((s) => s.id === id.siteA2)).toMatchObject({
          name: "Alpha Campaigns",
          footer_credit: false,
        });

        await db.query("reset role");

        const auditRows = await db.query(
          `select tenant_id, user_id, action, resource_type, resource_id, details
             from public.audit_logs
            where tenant_id = $1
              and resource_type = 'site'
              and resource_id = $2
              and action = 'site_identity_updated'`,
          [id.TA, id.siteA1],
        );

        expect(auditRows.rows).toHaveLength(1);
        expect(readRow(auditRows.rows[0])).toEqual({
          tenant_id: id.TA,
          user_id: id.userAdminA,
          action: "site_identity_updated",
          resource_type: "site",
          resource_id: id.siteA1,
          details: {
            assignment_id: id.memAdminA,
            from: { name: "Alpha Primary", footer_credit: false },
            to: { name: "Alpha Missions", footer_credit: true },
            database_profile: CAPACITY_PROFILE.version,
          },
        });

        const betaRow = await db.query(
          "select name, footer_credit from public.sites where id = $1",
          [id.siteB1],
        );

        expect(readRow(betaRow.rows[0])).toEqual({
          name: "Beta Private",
          footer_credit: false,
        });
      } finally {
        await db.query("reset role").catch(() => undefined);
        await db.query("rollback to savepoint sp_staff_edit");
      }
    });

    it("applies only supplied fields in set_site_identity across sequential partial patches (N7)", async () => {
      const bothNull = await asRole(
        "authenticated",
        adminA,
        "select public.set_site_identity($1, $2, null, null) as result",
        [id.TA, id.siteA2],
      );

      expect(bothNull.code).toBe("22023");

      const renameOnly = await asRole(
        "authenticated",
        adminA,
        "with flip as (select public.set_site_identity($1, $2, null, true) as first_step), renamed as (select public.set_site_identity($1, $2, $3, null) as result from flip) select result from renamed",
        [id.TA, id.siteA2, "Alpha Campaigns Renamed"],
      );

      expect(renameOnly.code, renameOnly.message).toBeNull();
      expect(readColumn(renameOnly.rows[0], "result")).toMatchObject({
        id: id.siteA2,
        name: "Alpha Campaigns Renamed",
        footer_credit: true,
      });

      const creditOnly = await inAuthenticatedSavepoint(
        "sp_disable_credit",
        adminA,
        async () => {
          const enabled = await db.query(
            "select public.set_site_identity($1, $2, null, true) as result",
            [id.TA, id.siteA2],
          );

          expect(readColumn(enabled.rows[0], "result")).toMatchObject({
            id: id.siteA2,
            footer_credit: true,
          });

          const renamed = await db.query(
            "select public.set_site_identity($1, $2, $3, null) as result",
            [id.TA, id.siteA2, "Concurrent Rename"],
          );

          expect(readColumn(renamed.rows[0], "result")).toMatchObject({
            id: id.siteA2,
            name: "Concurrent Rename",
            footer_credit: true,
          });

          const disabled = await db.query(
            "select public.set_site_identity($1, $2, null, false) as result",
            [id.TA, id.siteA2],
          );

          const reread = await db.query(
            "select public.tenant_site_settings_v2($1) as result",
            [id.TA],
          );

          return {
            returned: readColumn(disabled.rows[0], "result"),
            stored: readSites(reread.rows[0]).find(
              (site) => site.id === id.siteA2,
            ),
          };
        },
      );

      expect(creditOnly.returned).toMatchObject({
        id: id.siteA2,
        name: "Concurrent Rename",
        footer_credit: false,
      });
      expect(creditOnly.stored).toMatchObject({
        id: id.siteA2,
        name: "Concurrent Rename",
        footer_credit: false,
      });
    });

    it("returns public Site name, navigation, credit, site_id, and generation to anon, refuses suspended org and inactive Site, and satisfies Q4 expand-safe callers", async () => {
      await db.query("savepoint sp_public_case");

      try {
        await db.query(
          "update public.sites set name = 'Alpha Missions', footer_credit = true where id = $1",
          [id.siteA1],
        );

        const genA1 = readText(
          readColumn(
            (
              await db.query(
                "select generation::text from public.site_domains where host = $1",
                [hosts.a1],
              )
            ).rows[0],
            "generation",
          ),
        );

        const fullSite = await asRole(
          "anon",
          null,
          "select * from public.read_public_site($1)",
          [hosts.a1],
        );

        expect(fullSite.code, fullSite.message).toBeNull();
        expect(fullSite.rows).toEqual([
          {
            name: "Alpha Missions",
            navigation: { items: [{ label: "Home", href: "/" }] },
            footer_credit: true,
            site_id: id.siteA1,
            generation: genA1,
          },
        ]);

        const fullSiteA2 = await asRole(
          "anon",
          null,
          "select name, footer_credit, site_id from public.read_public_site($1)",
          [hosts.a2],
        );

        expect(fullSiteA2.code, fullSiteA2.message).toBeNull();
        expect(fullSiteA2.rows).toEqual([
          { name: "Alpha Campaigns", footer_credit: false, site_id: id.siteA2 },
        ]);

        const legacySiteSelect = await asRole(
          "anon",
          null,
          "select name, navigation from public.read_public_site($1)",
          [hosts.a1],
        );

        expect(legacySiteSelect.code, legacySiteSelect.message).toBeNull();
        expect(legacySiteSelect.rows).toEqual([
          {
            name: "Alpha Missions",
            navigation: { items: [{ label: "Home", href: "/" }] },
          },
        ]);

        const legacyAdmitNull = await asRole(
          "anon",
          null,
          "select tenant_id, release_id, listed from public.admit_public_request($1, null)",
          [hosts.a1],
        );

        expect(legacyAdmitNull.code, legacyAdmitNull.message).toBeNull();
        expect(legacyAdmitNull.rows).toEqual([
          { tenant_id: id.TA, release_id: null, listed: null },
        ]);

        const legacyAdmitHome = await asRole(
          "anon",
          null,
          "select tenant_id, release_id, listed from public.admit_public_request($1, '/')",
          [hosts.a1],
        );

        expect(legacyAdmitHome.code, legacyAdmitHome.message).toBeNull();
        expect(legacyAdmitHome.rows).toEqual([
          { tenant_id: id.TA, release_id: id.relHomeA1, listed: true },
        ]);

        const fullAdmit = await asRole(
          "anon",
          null,
          "select tenant_id, release_id, listed, site_id, generation::text as generation from public.admit_public_request($1, '/')",
          [hosts.a1],
        );

        expect(fullAdmit.code, fullAdmit.message).toBeNull();
        expect(fullAdmit.rows).toEqual([
          {
            tenant_id: id.TA,
            release_id: id.relHomeA1,
            listed: true,
            site_id: id.siteA1,
            generation: genA1,
          },
        ]);

        const releaseRead = await asRole(
          "anon",
          null,
          "select body from public.read_public_release($1, '/', $2)",
          [hosts.a1, id.relHomeA1],
        );

        expect(releaseRead.code, releaseRead.message).toBeNull();
        expect(releaseRead.rows).toEqual([
          { body: { kind: "home", title: "Alpha Home" } },
        ]);

        const workerFrame = await asRole(
          "anon",
          null,
          "select worker_id, name from public.read_public_worker_frame($1, '/w-alpha', $2)",
          [hosts.a1, id.relWorkerA1],
        );

        expect(workerFrame.code, workerFrame.message).toBeNull();
        expect(workerFrame.rows).toEqual([
          { worker_id: id.missionaryA, name: "Alpha Worker" },
        ]);

        const projectFrame = await asRole(
          "anon",
          null,
          "select fund_id, name from public.read_public_project_frame($1, '/f-general', $2)",
          [hosts.a1, id.relFundA1],
        );

        expect(projectFrame.code, projectFrame.message).toBeNull();
        expect(projectFrame.rows).toEqual([
          { fund_id: id.fundA, name: "General Alpha Fund" },
        ]);

        const liveHost = await asRole(
          "authenticated",
          adminA,
          "select host from public.web_studio_site_live_host($1, $2)",
          [id.TA, id.siteA1],
        );

        expect(liveHost.code, liveHost.message).toBeNull();
        expect(liveHost.rows).toEqual([{ host: hosts.a1 }]);

        const orgHost = await asRole(
          "authenticated",
          donorA,
          "select host from public.organization_website_host()",
        );

        expect(orgHost.code, orgHost.message).toBeNull();
        expect(orgHost.rows).toEqual([{ host: hosts.a1 }]);

        await db.query("savepoint sp_inactive");
        await db.query(
          "update public.sites set status = 'inactive' where id = $1",
          [id.siteA2],
        );

        const inactiveSite = await asRole(
          "anon",
          null,
          "select * from public.read_public_site($1)",
          [hosts.a2],
        );

        expect(inactiveSite.code, inactiveSite.message).toBeNull();
        expect(inactiveSite.rows).toEqual([]);

        const inactiveAdmit = await asRole(
          "anon",
          null,
          "select * from public.admit_public_request($1, '/')",
          [hosts.a2],
        );

        expect(inactiveAdmit.code, inactiveAdmit.message).toBeNull();
        expect(inactiveAdmit.rows).toEqual([]);
        await db.query("rollback to savepoint sp_inactive");

        await db.query("savepoint sp_suspended");
        await db.query(
          "update public.tenants set status = 'suspended' where id = $1",
          [id.TB],
        );

        const suspendedSite = await asRole(
          "anon",
          null,
          "select * from public.read_public_site($1)",
          [hosts.b1],
        );

        expect(suspendedSite.code, suspendedSite.message).toBeNull();
        expect(suspendedSite.rows).toEqual([]);

        const suspendedAdmit = await asRole(
          "anon",
          null,
          "select * from public.admit_public_request($1, '/')",
          [hosts.b1],
        );

        expect(suspendedAdmit.code, suspendedAdmit.message).toBeNull();
        expect(suspendedAdmit.rows).toEqual([]);
        await db.query("rollback to savepoint sp_suspended");
      } finally {
        await db.query("rollback to savepoint sp_public_case");
      }
    });
  },
);

test.skipIf(!ADMIN_URL)(
  "rejects a contended set_site_identity when staff proof lapses while waiting on FOR UPDATE (T4)",
  async () => {
    assertSafeReplayAdminUrl(ADMIN_URL);
    const admin = new Client({ connectionString: ADMIN_URL });
    const conn1 = new Client({ connectionString: ADMIN_URL });
    const conn2 = new Client({ connectionString: ADMIN_URL });
    const tenantId = randomUUID();
    const userId = randomUUID();
    const membershipId = randomUUID();
    const siteId = randomUUID();
    const tag = randomUUID().slice(0, 8);
    let sessionId: string | null = null;
    await admin.connect();
    await conn1.connect();
    await conn2.connect();

    try {
      await admin.query("begin");
      await admin.query(
        "insert into public.tenants (id, name, slug, status) values ($1, 'T4 Org', $2, 'active')",
        [tenantId, `n23-t4-${tag}`],
      );
      await admin.query("insert into auth.users (id, email) values ($1, $2)", [
        userId,
        `n23-t4-${tag}@example.org`,
      ]);
      await admin.query(
        `insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_tenant_admin, is_active)
         values ($1, $2, $3, 'staff', 'development', true, true)`,
        [membershipId, userId, tenantId],
      );
      await admin.query(
        `insert into public.sites (id, tenant_id, name, is_default, status, footer_credit)
         values ($1, $2, 'Contended Site', true, 'active', false)`,
        [siteId, tenantId],
      );
      sessionId = await createProviderSession(admin, userId, tenantId);
      await admin.query("commit");

      const conn2Pid = readInteger(
        readColumn(
          (await conn2.query("select pg_backend_pid() as pid")).rows[0],
          "pid",
        ),
      );

      await conn1.query("begin");
      await conn1.query(
        "select id from public.sites where id = $1 for update",
        [siteId],
      );

      await conn2.query("begin");
      await conn2.query("set local role authenticated");
      await conn2.query(
        `select set_config('request.jwt.claims', $1, true),
                set_config('request.jwt.claim.sub', '', true),
                set_config('request.headers', $2, true)`,
        [
          JSON.stringify({
            sub: userId,
            role: "authenticated",
            session_id: sessionId,
          }),
          JSON.stringify({
            "x-asym-tenant": tenantId,
            "x-asym-assignment": membershipId,
            "x-asym-role-class": "staff",
          }),
        ],
      );

      const updateSite = async () => {
        try {
          await conn2.query("select public.set_site_identity($1, $2, $3, $4)", [
            tenantId,
            siteId,
            "Lapsed Proof Rename",
            true,
          ]);

          return { ok: true as const, err: null };
        } catch (error) {
          return { ok: false as const, err: readPgError(error) };
        }
      };

      const pendingUpdate = updateSite();

      await waitForLockWait(admin, conn2Pid);

      await admin.query(
        "update private.staff_session_proofs set proved_at = clock_timestamp() - interval '2 hours' where session_id = $1",
        [sessionId],
      );

      await conn1.query("commit");

      const outcome = await pendingUpdate;
      await conn2.query("rollback").catch(() => undefined);

      expect(outcome.ok).toBe(false);
      expect(outcome.err?.code).toBe("42501");
      expect(outcome.err?.hint).toBe("FRESH_PROOF_REQUIRED");

      const siteAfter = readRow(
        (
          await admin.query(
            "select name, footer_credit from public.sites where id = $1",
            [siteId],
          )
        ).rows[0],
      );

      expect(siteAfter).toEqual({
        name: "Contended Site",
        footer_credit: false,
      });

      const auditCount = readInteger(
        readColumn(
          (
            await admin.query(
              "select count(*)::int as n from public.audit_logs where tenant_id = $1 and resource_type = 'site' and resource_id = $2 and action = 'site_identity_updated'",
              [tenantId, siteId],
            )
          ).rows[0],
          "n",
        ),
      );

      expect(auditCount).toBe(0);
    } finally {
      await conn1.query("rollback").catch(() => undefined);
      await conn2.query("rollback").catch(() => undefined);
      await admin.query("rollback").catch(() => undefined);

      if (sessionId) {
        await admin
          .query(
            "delete from private.staff_session_proofs where session_id = $1",
            [sessionId],
          )
          .catch(() => undefined);
        await admin
          .query("delete from auth.sessions where id = $1", [sessionId])
          .catch(() => undefined);
      }

      await admin
        .query("delete from public.audit_logs where tenant_id = $1", [tenantId])
        .catch(() => undefined);
      await admin
        .query("delete from public.sites where tenant_id = $1", [tenantId])
        .catch(() => undefined);
      await admin
        .query("delete from authz.memberships where tenant_id = $1", [tenantId])
        .catch(() => undefined);
      await admin
        .query("delete from public.tenants where id = $1", [tenantId])
        .catch(() => undefined);
      await admin
        .query("delete from auth.users where id = $1", [userId])
        .catch(() => undefined);
      await conn1.end().catch(() => undefined);
      await conn2.end().catch(() => undefined);
      await admin.end().catch(() => undefined);
    }
  },
);

test.skipIf(!ADMIN_URL)(
  "preserves both edits and records the first committed state in the second audit entry across two concurrent set_site_identity sessions (T7)",
  async () => {
    assertSafeReplayAdminUrl(ADMIN_URL);
    const admin = new Client({ connectionString: ADMIN_URL });
    const conn1 = new Client({ connectionString: ADMIN_URL });
    const conn2 = new Client({ connectionString: ADMIN_URL });
    const tenantId = randomUUID();
    const userId = randomUUID();
    const membershipId = randomUUID();
    const siteId = randomUUID();
    const tag = randomUUID().slice(0, 8);
    let sessionId: string | null = null;
    await admin.connect();
    await conn1.connect();
    await conn2.connect();

    try {
      await admin.query("begin");
      await admin.query(
        "insert into public.tenants (id, name, slug, status) values ($1, 'T7 Org', $2, 'active')",
        [tenantId, `n23-t7-${tag}`],
      );
      await admin.query("insert into auth.users (id, email) values ($1, $2)", [
        userId,
        `n23-t7-${tag}@example.org`,
      ]);
      await admin.query(
        `insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_tenant_admin, is_active)
         values ($1, $2, $3, 'staff', 'development', true, true)`,
        [membershipId, userId, tenantId],
      );
      await admin.query(
        `insert into public.sites (id, tenant_id, name, is_default, status, footer_credit)
         values ($1, $2, 'Concurrent Start', true, 'active', false)`,
        [siteId, tenantId],
      );
      sessionId = await createProviderSession(admin, userId, tenantId);
      await admin.query("commit");

      const setupSession = async (client: Client) => {
        await client.query("begin");
        await client.query("set local role authenticated");
        await client.query(
          `select set_config('request.jwt.claims', $1, true),
                  set_config('request.jwt.claim.sub', '', true),
                  set_config('request.headers', $2, true)`,
          [
            JSON.stringify({
              sub: userId,
              role: "authenticated",
              session_id: sessionId,
            }),
            JSON.stringify({
              "x-asym-tenant": tenantId,
              "x-asym-assignment": membershipId,
              "x-asym-role-class": "staff",
            }),
          ],
        );
      };

      const conn2Pid = readInteger(
        readColumn(
          (await conn2.query("select pg_backend_pid() as pid")).rows[0],
          "pid",
        ),
      );

      await setupSession(conn1);
      await conn1.query("select public.set_site_identity($1, $2, $3, null)", [
        tenantId,
        siteId,
        "Concurrent Name",
      ]);

      await setupSession(conn2);

      const pendingCredit = conn2.query(
        "select public.set_site_identity($1, $2, null, true) as result",
        [tenantId, siteId],
      );

      await waitForLockWait(admin, conn2Pid);

      await conn1.query("commit");
      const secondRes = await pendingCredit;
      await conn2.query("commit");

      expect(readColumn(secondRes.rows[0], "result")).toMatchObject({
        id: siteId,
        name: "Concurrent Name",
        footer_credit: true,
      });

      const siteAfter = readRow(
        (
          await admin.query(
            "select name, footer_credit from public.sites where id = $1",
            [siteId],
          )
        ).rows[0],
      );

      expect(siteAfter).toEqual({
        name: "Concurrent Name",
        footer_credit: true,
      });

      const audits = (
        await admin.query(
          `select details
             from public.audit_logs
            where tenant_id = $1
              and resource_type = 'site'
              and resource_id = $2
              and action = 'site_identity_updated'
            order by created_at asc, id asc`,
          [tenantId, siteId],
        )
      ).rows;

      expect(audits).toHaveLength(2);
      expect(readRow(readColumn(audits[0], "details"))).toMatchObject({
        from: { name: "Concurrent Start", footer_credit: false },
        to: { name: "Concurrent Name", footer_credit: false },
      });
      expect(readRow(readColumn(audits[1], "details"))).toMatchObject({
        from: { name: "Concurrent Name", footer_credit: false },
        to: { name: "Concurrent Name", footer_credit: true },
      });
    } finally {
      await conn1.query("rollback").catch(() => undefined);
      await conn2.query("rollback").catch(() => undefined);
      await admin.query("rollback").catch(() => undefined);

      if (sessionId) {
        await admin
          .query(
            "delete from private.staff_session_proofs where session_id = $1",
            [sessionId],
          )
          .catch(() => undefined);
        await admin
          .query("delete from auth.sessions where id = $1", [sessionId])
          .catch(() => undefined);
      }

      await admin
        .query("delete from public.audit_logs where tenant_id = $1", [tenantId])
        .catch(() => undefined);
      await admin
        .query("delete from public.sites where tenant_id = $1", [tenantId])
        .catch(() => undefined);
      await admin
        .query("delete from authz.memberships where tenant_id = $1", [tenantId])
        .catch(() => undefined);
      await admin
        .query("delete from public.tenants where id = $1", [tenantId])
        .catch(() => undefined);
      await admin
        .query("delete from auth.users where id = $1", [userId])
        .catch(() => undefined);
      await conn1.end().catch(() => undefined);
      await conn2.end().catch(() => undefined);
      await admin.end().catch(() => undefined);
    }
  },
);

test.skipIf(!ADMIN_URL)(
  "defaults footer_credit to false on a Site seeded before migration 20270116010000 runs (N11)",
  async () => {
    assertSafeReplayAdminUrl(ADMIN_URL);
    const preUpDb = new Client({ connectionString: ADMIN_URL });
    await preUpDb.connect();

    try {
      const marker = await preUpDb.query(
        "select case when to_regprocedure('platform.environment_kind()') is not null then platform.environment_kind() else null end as kind",
      );

      const envKind =
        z
          .string()
          .nullish()
          .parse(readOptionalColumn(marker.rows[0], "kind")) ?? null;

      const verdict = assessEnvironmentMarker(envKind);

      if (!verdict.ok) {
        throw new Error(
          `Refusing to run rollback and migration SQL: the database ${verdict.reason}`,
        );
      }

      await preUpDb.query("begin");

      const stripTxn = (sql: string) =>
        sql
          .replaceAll(/^BEGIN;$/gm, "")
          .replaceAll(/^COMMIT;$/gm, "")
          .replaceAll(/^SELECT pg_catalog\.pg_notify\([^;]+\);$/gm, "");

      const downSql = readFileSync(
        path.resolve(
          process.cwd(),
          "supabase/migrations/rollback_20270116010000_n2_3_public_site_identity.sql",
        ),
        "utf-8",
      );

      const upSql = readFileSync(
        path.resolve(
          process.cwd(),
          "supabase/migrations/20270116010000_n2_3_public_site_identity.sql",
        ),
        "utf-8",
      );

      await preUpDb.query(stripTxn(downSql));
      const preTenantId = randomUUID();
      const preExistingSiteId = randomUUID();
      await preUpDb.query(
        "insert into public.tenants (id, name, slug, status) values ($1, 'Pre-Up Org', $2, 'active')",
        [preTenantId, `n23-pre-${randomUUID().slice(0, 8)}`],
      );
      await preUpDb.query(
        "insert into public.sites (id, tenant_id, name, is_default, status) values ($1, $2, 'Pre-Migration Site', true, 'active')",
        [preExistingSiteId, preTenantId],
      );
      await preUpDb.query("set constraints all immediate");
      await preUpDb.query(stripTxn(upSql));

      const afterUp = await preUpDb.query(
        "select footer_credit from public.sites where id = $1",
        [preExistingSiteId],
      );

      expect(afterUp.rows).toEqual([{ footer_credit: false }]);
    } finally {
      await preUpDb.query("rollback").catch(() => undefined);
      await preUpDb.end();
    }
  },
);
