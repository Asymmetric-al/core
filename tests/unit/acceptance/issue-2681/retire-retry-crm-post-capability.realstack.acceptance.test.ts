import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { readRow, readRowId, readText } from "./postgres-result";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

const MIGRATION =
  "supabase/migrations/20270185010000_al2681_retire_retry_crm_post_capability.sql";

const ACCOUNTING_ROLLBACK =
  "supabase/migrations/rollback_20270268050000_al1041_accounting_doorway.sql";

const FUNCTION = "authz.assignment_capabilities(uuid)";
const RETIRED = "contributions.retry_crm_post";

const RETIRED_ROWS = [
  "('staff_finance', 'contributions.retry_crm_post'),",
  "('contribution_admin', 'contributions.retry_crm_post'),",
];

const PREDECESSOR_COMMENT =
  "The capabilities one live membership row holds: its sub-role or member bundle " +
  "and, with the flag, the tenant-administrator grant. Mirrors " +
  "packages/auth/capabilities/bundles.ts (AL-2675; AL-2678 adds the missionary's " +
  "partners.add; AL-2681 adds eve.manage to the tenant-administrator grant).";

type MembershipCase = {
  label: string;
  role: "donor" | "missionary" | "staff";
  staffRole: string | null;
  isTenantAdmin: boolean;
  heldRetired: boolean;
};

const SUBROLES = ["finance", "mobilizer", "development", "hr", "member_care"];

const MEMBERSHIP_CASES: MembershipCase[] = [
  {
    label: "member:donor",
    role: "donor",
    staffRole: null,
    isTenantAdmin: false,
    heldRetired: false,
  },
  {
    label: "member:missionary",
    role: "missionary",
    staffRole: null,
    isTenantAdmin: false,
    heldRetired: false,
  },
  ...SUBROLES.flatMap((staffRole) =>
    [false, true].map((isTenantAdmin) => ({
      label: `staff:${staffRole}${isTenantAdmin ? " + tenant_admin" : ""}`,
      role: "staff" as const,
      staffRole,
      isTenantAdmin,
      heldRetired: staffRole === "finance" || isTenantAdmin,
    })),
  ),
];

function migrationText() {
  expect(existsSync(MIGRATION), `${MIGRATION} must exist`).toBe(true);

  return readFileSync(MIGRATION, "utf-8").replaceAll("\r\n", "\n");
}

function upBody() {
  const sql = migrationText();
  const start = sql.indexOf("\nBEGIN;\n");
  const end = sql.lastIndexOf("\nCOMMIT;");
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);

  return sql.slice(start + "\nBEGIN;\n".length, end);
}

function beforeAccounting() {
  const sql = readFileSync(ACCOUNTING_ROLLBACK, "utf-8");

  const start = sql.indexOf(
    "CREATE OR REPLACE FUNCTION authz.assignment_capabilities",
  );

  expect(start).toBeGreaterThan(-1);

  return sql.slice(start, sql.lastIndexOf("\nCOMMIT;"));
}

function downBody() {
  const match =
    /^-- Down begins\n-- BEGIN;\n([\s\S]+?)\n-- COMMIT;\n[\s\S]*?^-- Down ends$/m.exec(
      migrationText(),
    );

  expect(match, "a Down block between -- BEGIN; and -- COMMIT;").not.toBeNull();

  return readText(match?.[1]).replaceAll(/^-- ?/gm, "");
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681: with Twenty CRM retired (ADR-0001), authz.assignment_capabilities gives contributions.retry_crm_post to no assignment (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function inTx(work: () => Promise<void>) {
      await db.query("begin");

      try {
        await work();
      } finally {
        await db.query("rollback");
      }
    }

    async function seedMemberships() {
      const tenant = randomUUID();
      const ids = new Map<string, string>();

      await db.query(
        "insert into public.tenants (id, name, slug) values ($1, 'al2681 retire crm post', $2)",
        [tenant, `al2681-retire-crm-post-${tenant}`],
      );

      for (const membership of MEMBERSHIP_CASES) {
        const user = randomUUID();
        await db.query("insert into auth.users (id) values ($1)", [user]);
        await db.query("delete from authz.memberships where user_id = $1", [
          user,
        ]);

        const row = await db.query<{ id: string }>(
          `insert into authz.memberships (user_id, tenant_id, role, staff_role, is_tenant_admin)
           values ($1, $2, $3, $4, $5) returning id`,
          [
            user,
            tenant,
            membership.role,
            membership.staffRole,
            membership.isTenantAdmin,
          ],
        );

        ids.set(membership.label, readRowId(row.rows[0]));
      }

      return ids;
    }

    async function capabilities(ids: Map<string, string>) {
      const held = new Map<string, string[]>();

      for (const membership of MEMBERSHIP_CASES) {
        const result = await db.query<{ caps: string[] }>(
          "select authz.assignment_capabilities($1::uuid) as caps",
          [ids.get(membership.label)],
        );

        const grants = result.rows[0];

        if (!grants) {
          throw new TypeError("Expected assignment capabilities");
        }

        held.set(membership.label, grants.caps);
      }

      return held;
    }

    async function catalog() {
      const result = await db.query(
        `select pg_get_functiondef(p.oid) as definition,
                p.prolang::regproc::text as language_handler,
                (select l.lanname from pg_language l where l.oid = p.prolang) as language,
                p.provolatile as volatility,
                p.proparallel as parallel,
                p.prosecdef as security_definer,
                p.proisstrict as strict,
                p.proleakproof as leakproof,
                p.procost::text as cost,
                p.prorows::text as rows,
                p.proconfig as config,
                pg_get_userbyid(p.proowner) as owner,
                p.proacl::text as acl,
                obj_description(p.oid, 'pg_proc') as comment
           from pg_proc p
          where p.oid = $1::regprocedure`,
        [FUNCTION],
      );

      return readRow(result.rows[0]);
    }

    it("no assignment of any role or sub-role holds contributions.retry_crm_post, with or without the tenant administrator flag", () =>
      inTx(async () => {
        const held = await capabilities(await seedMemberships());

        for (const label of [
          "staff:finance",
          "staff:finance + tenant_admin",
          "staff:development + tenant_admin",
          "staff:mobilizer",
          "member:donor",
          "member:missionary",
        ]) {
          expect(held.has(label), label).toBe(true);
        }

        for (const membership of MEMBERSHIP_CASES) {
          expect(held.get(membership.label), membership.label).not.toContain(
            RETIRED,
          );
        }

        expect(held.get("staff:finance")).toEqual(
          expect.arrayContaining([
            "contributions.apply_corrections",
            "contributions.manage_receipts",
          ]),
        );
        expect(held.get("staff:development + tenant_admin")).toEqual(
          expect.arrayContaining([
            "contributions.apply_corrections",
            "contributions.manage_receipts",
            "contributions.approve_corrections",
            "contributions.run_refunds",
            "contributions.use_provider_actions",
            "contributions.manage_settings",
          ]),
        );
      }));

    it("keeps every mark, the owner and the grants, and no function body, policy or view names the retired capability", () =>
      inTx(async () => {
        const live = await catalog();

        expect(live).toMatchObject({
          language: "sql",
          volatility: "s",
          parallel: "s",
          security_definer: false,
          strict: false,
          leakproof: false,
          cost: "100",
          config: ['search_path=""'],
          owner: "postgres",
          acl: "{postgres=X/postgres,tenant_guard=X/postgres}",
        });
        expect(live.definition).not.toContain(RETIRED);
        expect(live.comment).toContain(
          "AL-2681 retires contributions.retry_crm_post",
        );

        const named = await db.query<{
          functions: number;
          policies: number;
          views: number;
        }>(
          `select (select count(*)::int from pg_proc where strpos(prosrc, $1) > 0) as functions,
                  (select count(*)::int from pg_policies
                    where strpos(coalesce(qual, ''), $1) > 0
                       or strpos(coalesce(with_check, ''), $1) > 0) as policies,
                  (select count(*)::int from pg_views where strpos(definition, $1) > 0) as views`,
          [RETIRED],
        );

        expect(named.rows[0]).toEqual({ functions: 0, policies: 0, views: 0 });
      }));

    it("removes only the two retired rows, and Down restores the predecessor exactly before Up reapplies", () =>
      inTx(async () => {
        await db.query(beforeAccounting());
        const ids = await seedMemberships();
        const liveCatalog = await catalog();
        const liveHeld = await capabilities(ids);
        const down = downBody();
        const up = upBody();

        await db.query(down);
        const priorCatalog = await catalog();
        const priorHeld = await capabilities(ids);

        const priorLines = readText(priorCatalog.definition).split("\n");

        expect(
          priorLines
            .filter((line) => line.includes(RETIRED))
            .map((line) => line.trim()),
        ).toEqual(RETIRED_ROWS);
        expect(
          priorLines.filter((line) => !line.includes(RETIRED)).join("\n"),
        ).toBe(liveCatalog.definition);
        expect(priorCatalog.comment).toBe(PREDECESSOR_COMMENT);

        const { definition: _p, comment: _pc, ...priorMarks } = priorCatalog;
        const { definition: _l, comment: _lc, ...liveMarks } = liveCatalog;
        expect(priorMarks).toEqual(liveMarks);

        for (const membership of MEMBERSHIP_CASES) {
          const prior = priorHeld.get(membership.label);
          const now = liveHeld.get(membership.label);

          if (!prior) {
            throw new TypeError("Expected previous capabilities");
          }

          expect(prior.includes(RETIRED), membership.label).toBe(
            membership.heldRetired,
          );
          expect(now, membership.label).toEqual(
            prior.filter((capability) => capability !== RETIRED),
          );
        }

        await db.query(up);
        await expect(catalog()).resolves.toEqual(liveCatalog);
        await expect(capabilities(ids)).resolves.toEqual(liveHeld);
      }));
  },
);
