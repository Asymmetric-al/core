import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import { Client } from "pg";
import {
  assert,
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  test,
} from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB, migration, read } from "./harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const SUFFIX = "_wp2c_rest_no_super_admin";
const file = () => migration(SUFFIX);
const version = () => readText(/(\d{14})_/.exec(file())?.[1]);

const code = () =>
  read(file())
    .split("\n")
    .filter((line) => !/^\s*--/.test(line))
    .map((line) => line.replace(/\s--.*$/, ""))
    .join("\n");

function downOf(text: string) {
  const lines = text.split("\n");
  const start = lines.indexOf("-- Down begins");
  const end = lines.indexOf("-- Down ends");

  if (start === -1 || end < start) {
    throw new Error("the header has no Down block");
  }

  return lines
    .slice(start + 1, end)
    .map((line) => line.replace(/^-- ?/, ""))
    .join("\n");
}

const BRANCH = "( SELECT authz.is_super_admin() AS is_super_admin)";
const HELPER = "( SELECT authz.staff_read() AS staff_read)";

const BARE =
  "( SELECT authz.assignment_is('staff'::authz.membership_role) AS assignment_is)";

const BASE_SUPER_ADMIN_BRANCH_KEYS = Object.freeze([
  "public.audit_logs authz staff tenant select audit_logs",
  "public.crm_command_logs authz staff tenant select crm_command_logs",
  "public.crm_record_links authz staff tenant select crm_record_links",
  "public.donations donations owner or staff select",
  "public.donor_activities donor activities owner or staff select",
  "public.donor_pledges donor pledges owner or staff select",
  "public.donors donors owner or staff select",
  "public.field_policies field_policies_read",
  "public.notification_queue authz staff tenant select notification_queue",
  "public.pdf_template_artifacts pdf template artifacts select",
  "public.pdf_template_audit_events pdf template audit events select",
  "public.pdf_template_batch_jobs pdf template batch jobs select",
  "public.pdf_template_batches pdf template batches select",
  "public.pdf_template_renders pdf template renders select",
  "public.pdf_template_versions pdf template versions select",
  "public.pdf_templates authz staff tenant select pdf_templates",
  "public.support_agents support hub staff select",
  "public.support_assignments support hub staff select",
  "public.support_audit_log support hub staff select",
  "public.support_automation_rules support hub staff select",
  "public.support_business_hours support hub staff select",
  "public.support_canned_responses support hub staff select",
  "public.support_contacts support contacts select",
  "public.support_conversation_labels support hub staff select",
  "public.support_conversations support hub staff select",
  "public.support_inbox_settings support hub staff select",
  "public.support_inboxes support hub staff select",
  "public.support_labels support hub staff select",
  "public.support_macros support hub staff select",
  "public.support_message_attachments support hub staff select",
  "public.support_messages support hub staff select",
  "public.support_notification_preferences support hub staff select",
  "public.support_saved_views support hub staff select",
  "public.support_signatures support hub staff select",
  "public.support_sla_policies support hub staff select",
  "public.support_teams support hub staff select",
  "public.support_tickets support tickets select",
]);

const SUPERSEDED_BRANCH_KEYS: readonly string[] = Object.freeze([
  "public.pdf_templates authz staff tenant select pdf_templates",
]);

const RESTORED_BRANCH_KEYS = BASE_SUPER_ADMIN_BRANCH_KEYS.filter(
  (key) => !SUPERSEDED_BRANCH_KEYS.includes(key),
);

describe("AL-2675 WP2c rest B: the migration's form", () => {
  it("takes its locks under a limit, creates the helper first, alters the policies by table name and drops the function last, without CASCADE", () => {
    const body = code();
    expect(body).toMatch(
      /^\s*BEGIN;\s*SET LOCAL lock_timeout = '5s';\s*CREATE FUNCTION authz\.staff_read\(\)/,
    );

    const alters = [
      ...body.matchAll(/^ALTER POLICY "([^"]+)" ON public\.([a-z_]+)$/gm),
    ];

    expect(alters).toHaveLength(62);
    expect(body.match(/ALTER POLICY/g)).toHaveLength(62);
    const order = alters.map((m) => `${m[2]} ${m[1]}`);
    expect(order).toEqual([...order].sort());
    const drop = body.indexOf("DROP FUNCTION authz.is_super_admin();");
    const last = alters.at(-1);
    assert.isDefined(last);
    expect(drop).toBeGreaterThan(last.index);
    expect(body.indexOf("DROP FUNCTION")).toBe(drop);
    expect(
      body.slice(drop + "DROP FUNCTION authz.is_super_admin();".length),
    ).toMatch(/^\s*COMMIT;\s*$/);
    expect(body).not.toMatch(/\bCASCADE\b/i);
  });

  it("carries the recovery header the release job reads, with a read-only check and its version, and a Down", () => {
    const text = read(file());
    const recovery = text.slice(text.indexOf("-- Recovery."));
    expect(text).toContain("-- Recovery.");
    expect(recovery).toContain(version());
    expect(recovery).toMatch(
      /SELECT to_regprocedure\('authz\.staff_read\(\)'\) IS NOT NULL/,
    );
    const down = downOf(text);
    expect(down).toMatch(/^BEGIN;/);
    expect(down).toMatch(/COMMIT;\s*$/);
    expect(down).toContain("CREATE FUNCTION authz.is_super_admin()");
    expect(down).toContain("DROP FUNCTION authz.staff_read();");
  });
});

describe.skipIf(!ADMIN_URL)(
  "AL-2675 WP2c rest B: the migrated catalog and the Down (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const rows = async (sql: string) => readRows((await db.query(sql)).rows);

    const POLICIES = `select n.nspname || '.' || c.relname || ' ' || p.polname as key, p.polcmd::text as cmd,
        coalesce(pg_get_expr(p.polqual, p.polrelid), '') as using_text,
        coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '') as check_text
      from pg_policy p join pg_class c on c.oid = p.polrelid join pg_namespace n on n.oid = c.relnamespace
      order by 1`;

    it("the helper is an invoker in SQL, STABLE, PARALLEL SAFE, with an empty search path, owned by postgres, for authenticated and service_role only", async () => {
      const [fn] =
        await rows(`select l.lanname, p.provolatile::text v, p.proparallel::text par, p.prosecdef,
          p.proconfig, pg_get_userbyid(p.proowner) owner, pg_get_function_result(p.oid) result,
          has_function_privilege('authenticated', p.oid, 'EXECUTE') authenticated,
          has_function_privilege('service_role', p.oid, 'EXECUTE') service_role,
          has_function_privilege('anon', p.oid, 'EXECUTE') anon,
          exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0) public_execute
        from pg_proc p join pg_language l on l.oid = p.prolang
        where p.oid = to_regprocedure('authz.staff_read()')`);

      expect(fn).toEqual({
        lanname: "sql",
        v: "s",
        par: "s",
        prosecdef: false,
        proconfig: ['search_path=""'],
        owner: "postgres",
        result: "boolean",
        authenticated: true,
        service_role: true,
        anon: false,
        public_execute: false,
      });
    });

    it("the function is gone, no policy of any schema names the role, 91 reads stand on the helper and no write calls it (AL-2680: WP7 pull request 1 adds two, posts tenant read's staff branch and publication_policies_staff_read; pull request 2a two more, media_uses_staff_read and ministry_media_uploads_staff_read; AL-2681 WP8b PR 2a adds four more: posted gifts staff tenant select, posted gift lines staff tenant select, posted gift entries staff tenant select and gift receipt facts staff tenant select; AL-2680 WP7 pull request 3 adds three more: publication_reach_defaults_staff_read, site_releases_staff_read and site_release_heads_staff_read; AL-2678 Media Purge PR 2a adds one more: donor_avatar_uploads_staff_read; AL-2677 WP4b PR 1 adds one more: mission control attention items staff select; AL-2677 WP4b PR 2 adds three more: email inbound messages staff select, support inbound routing reviews staff select and support bulk move operations staff select; AL-2677 WP4b Wave 3 adds three more: locations staff tenant select, post_comments staff tenant select and workflow_notification_policies staff tenant select; AL-2681 staff money commands adds three more: staff read contribution operation history, staff read receipt delivery policy and staff read receipt deliveries; AL-2671 adds three more: post_likes tenant read, post_prayers tenant read and post_fires tenant read. AL-570 adds households_staff_select, household_members_staff_select, org_profiles_staff_select and org_contacts_staff_select; AL-607 adds staff reads on crm_relationship_types and crm_relationships)", async () => {
      expect(
        readRow(
          (await rows("select to_regprocedure('authz.is_super_admin()') r"))[0],
        ).r,
      ).toBeNull();
      const all = await rows(POLICIES);
      expect(
        all.filter((p) =>
          /super_admin/i.test(
            `${readText(p.using_text)} ${readText(p.check_text)}`,
          ),
        ),
      ).toEqual([]);

      const onHelper = all.filter((p) =>
        `${readText(p.using_text)} ${readText(p.check_text)}`.includes(
          "authz.staff_read()",
        ),
      );

      expect(onHelper.filter((p) => p.cmd !== "r")).toEqual([]);
      expect(onHelper).toHaveLength(91);
      expect(onHelper.map((policy) => policy.key)).toEqual(
        expect.arrayContaining([
          "public.posted_gift_successors finance reads posted successors",
          "public.gift_disputes finance_reads_disputes",
          "public.donor_avatar_uploads donor_avatar_uploads_staff_read",
          "public.mission_control_attention_items mission control attention items staff select",
          "public.email_inbound_messages email inbound messages staff select",
          "public.support_inbound_routing_reviews support inbound routing reviews staff select",
          "public.support_bulk_move_operations support bulk move operations staff select",
          "public.locations locations staff tenant select",
          "public.post_comments post_comments staff tenant select",
          "public.post_likes post_likes tenant read",
          "public.post_prayers post_prayers tenant read",
          "public.post_fires post_fires tenant read",
          "public.workflow_notification_policies workflow_notification_policies staff tenant select",
          "public.contribution_operation_audit_events staff read contribution operation history",
          "public.contribution_receipt_delivery_policies staff read receipt delivery policy",
          "public.email_send_logs staff read receipt deliveries",
          "public.households households_staff_select",
          "public.household_members household_members_staff_select",
          "public.org_profiles org_profiles_staff_select",
          "public.org_contacts org_contacts_staff_select",
          "public.crm_relationship_types crm_relationship_types_staff_select",
          "public.crm_relationships crm_relationships_staff_select",
        ]),
      );
    });

    const assertRestoredPolicies = (
      before: Map<string, ReturnType<typeof readRow>>,
      after: ReturnType<typeof readRows>,
    ) => {
      const expectedBranches = new Set<string>(RESTORED_BRANCH_KEYS);
      const restoredBranches: string[] = [];

      for (const p of after) {
        const key = readText(p.key);
        const was = before.get(key);
        expect(was, `${key} existed before`).toBeDefined();
        const previous = readRow(was);
        const back = readText(previous.using_text).replaceAll(HELPER, BARE);

        if (expectedBranches.has(key)) {
          restoredBranches.push(key);
          expect(p.using_text, key).toBe(`(${BRANCH} OR ${back})`);
        } else {
          expect(p.using_text, key).toBe(back);
        }

        expect(p.check_text, key).toBe(previous.check_text);
      }

      expect(after).toHaveLength(before.size);
      expect(restoredBranches.sort()).toEqual([...RESTORED_BRANCH_KEYS]);
    };

    const downSql = () =>
      downOf(read(file()))
        .replace(/^BEGIN;/, "")
        .replace(/COMMIT;\s*$/, "");

    it("the Down, run in a transaction that is rolled back, restores the function with its grants and every branch, and drops the helper (D-18, AL-2681 PR 2a: every later migration is first taken off the ledger inside that transaction, since 20261127050000 to 20261127050400 sort after this file; AL-2677 WP4b Wave 3 replaces pdf_templates' staff policy with a tenant-administrator read that names neither function, so that branch has no policy left to restore and the new read stands unchanged)", async () => {
      const before = new Map(
        (await rows(POLICIES)).map((p) => [readText(p.key), p]),
      );

      for (const key of SUPERSEDED_BRANCH_KEYS) {
        expect(before.has(key), key).toBe(false);
      }

      expect(
        before.has("public.pdf_templates pdf_templates tenant admin select"),
      ).toBe(true);
      await db.query("begin");

      try {
        await db.query(
          "delete from supabase_migrations.schema_migrations where version > $1",
          [version()],
        );
        await db.query(
          "insert into supabase_migrations.schema_migrations (version) values ($1) on conflict (version) do nothing",
          [version()],
        );
        await db.query(downSql());

        const [fn] =
          await rows(`select l.lanname, p.provolatile::text v, p.proparallel::text par, p.prosecdef,
            p.proconfig, pg_get_userbyid(p.proowner) owner,
            has_function_privilege('authenticated', p.oid, 'EXECUTE') authenticated,
            has_function_privilege('service_role', p.oid, 'EXECUTE') service_role,
            has_function_privilege('anon', p.oid, 'EXECUTE') anon,
            exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0) public_execute
          from pg_proc p join pg_language l on l.oid = p.prolang
          where p.oid = to_regprocedure('authz.is_super_admin()')`);

        expect(fn).toEqual({
          lanname: "sql",
          v: "s",
          par: "s",
          prosecdef: true,
          proconfig: ["search_path=public"],
          owner: "postgres",
          authenticated: true,
          service_role: true,
          anon: false,
          public_execute: false,
        });
        expect(
          readRow(
            (await rows("select to_regprocedure('authz.staff_read()') r"))[0],
          ).r,
        ).toBeNull();
        assertRestoredPolicies(before, await rows(POLICIES));
      } finally {
        await db.query("rollback");
      }
    });

    it("the Down proof rejects a swapped policy pair in the Down VALUES list (D-18, AL-2681 PR 2a: later migrations taken off the ledger first, inside the transaction)", async () => {
      const before = new Map(
        (await rows(POLICIES)).map((p) => [readText(p.key), p]),
      );

      const swapped = downSql().replace(
        "('support_teams', 'support hub staff select')",
        "('funds', 'tenant scoped read')",
      );

      expect(swapped).not.toBe(downSql());
      await db.query("begin");

      try {
        await db.query(
          "delete from supabase_migrations.schema_migrations where version > $1",
          [version()],
        );
        await db.query(
          "insert into supabase_migrations.schema_migrations (version) values ($1) on conflict (version) do nothing",
          [version()],
        );
        await db.query(swapped);
        const after = await rows(POLICIES);
        expect(() => assertRestoredPolicies(before, after)).toThrow(
          /public\.(funds|support_teams)/,
        );
      } finally {
        await db.query("rollback");
      }
    });

    it("the Down refuses without changing the helper or any policy when a newer migration is recorded, the ledger is empty, or the ledger is missing", async () => {
      const before = await rows(POLICIES);
      const newer = String(BigInt(version()) + 10_000n);
      await db.query("begin");

      try {
        const expectRefused = async (setup: string, pattern: RegExp) => {
          await db.query("savepoint guard_case");
          await db.query(setup);
          await db.query("savepoint guard_run");
          await expect(db.query(downSql())).rejects.toThrow(pattern);
          await db.query("rollback to savepoint guard_run");
          expect(
            readRow(
              (await rows("select to_regprocedure('authz.staff_read()') r"))[0],
            ).r,
          ).toBe("authz.staff_read()");
          expect(
            readRow(
              (
                await rows("select to_regprocedure('authz.is_super_admin()') r")
              )[0],
            ).r,
          ).toBeNull();
          await expect(rows(POLICIES)).resolves.toEqual(before);
          await db.query("rollback to savepoint guard_case");
        };

        await expectRefused(
          `delete from supabase_migrations.schema_migrations where version > '${version()}'; insert into supabase_migrations.schema_migrations (version) values ('${version()}'), ('${newer}') on conflict (version) do nothing`,
          /Reverse every later migration first/,
        );
        await expectRefused(
          "delete from supabase_migrations.schema_migrations",
          /newest migration recorded is none/,
        );
        await expectRefused(
          "drop table supabase_migrations.schema_migrations",
          /no migration ledger/,
        );
      } finally {
        await db.query("rollback");
      }
    });
  },
);
