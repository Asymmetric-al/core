import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readRows, readText } from "../../../fixtures/pg-results";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  MIG,
  asRole,
  migrationBody,
} from "../issue-2674/harness";
import {
  callers,
  fixtureIds,
  seedPrivateRecords,
} from "../issue-2677/private-reads-fixture";

import type { CallerName } from "../issue-2677/private-reads-fixture";

const NAME = "20270357364500_al3702_audit_log_readers.sql";

const POLICY = "authz staff tenant select audit_logs";

const GIFT_PAGE_ACTIONS = [
  "receipt_resend_requested",
  "staged_gift_donor_relinked",
  "staged_gift_posted",
];

const GIFT_PAGE_COLUMNS = [
  "action",
  "created_at",
  "details",
  "id",
  "resource_id",
  "tenant_id",
];

const OTHER_ACTIONS = [
  "accounting_account_added",
  "accounting_entry_posted",
  "accounting_policy_confirmed",
  "a_kind_that_is_added_later",
  "import.committed",
  "membership_granted",
  "membership_invitation_issued",
  "payment_applied",
  "private_file.opening_allowed",
  "publication_policy.set",
  "worker_identity_revealed",
  "worker_publication_restricted",
];

const STAFF = [
  "finance",
  "fundraiser",
  "care",
  "administrator",
  "operatorWithSecondFactor",
] as const satisfies readonly CallerName[];

const SIGNED_IN_OTHERS = [
  "donor",
  "worker",
  "donorNamingStaffAssignment",
  "foreignStaff",
  "foreignStaffNamingThisOrganization",
  "outsider",
] as const satisfies readonly CallerName[];

const TABLE_BEFORE = {
  policies: [
    {
      name: POLICY,
      command: "r",
      permissive: true,
      reads:
        "((tenant_id = ( SELECT authz.current_tenant_id() AS current_tenant_id)) AND ( SELECT authz.staff_read() AS staff_read))",
      writes: null,
    },
  ],
  whole: ["authenticated"],
  columns: [],
  views: [],
};

const TABLE_NOW = {
  policies: [
    {
      name: POLICY,
      command: "r",
      permissive: true,
      reads:
        "((tenant_id = ( SELECT authz.current_tenant_id() AS current_tenant_id)) AND ( SELECT authz.staff_read() AS staff_read) AND ( SELECT authz.assignment_holds('admin.gifts.manage'::text) AS assignment_holds) AND (action = ANY (ARRAY['staged_gift_posted'::text, 'staged_gift_donor_relinked'::text, 'receipt_resend_requested'::text])))",
      writes: null,
    },
  ],
  whole: [],
  columns: GIFT_PAGE_COLUMNS.map((column) => `authenticated ${column}`),
  views: [],
};

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: staff read the audit log through Core's own functions, and directly only the three gift events the running release's gift page asks for (real database, rolled back)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const as = asRole(db, fixtureIds);
    const rowIds = new Map<string, string>();

    const roleOf = (name: CallerName) =>
      callers[name].sub === null ? "anon" : "authenticated";

    const ask = (name: CallerName, sql: string) =>
      as(roleOf(name), callers[name], sql);

    const idsOf = (actions: readonly string[]) =>
      actions.map((action) => readText(rowIds.get(action))).toSorted();

    const seeded = () =>
      [...rowIds.values()].map((rowId) => `'${rowId}'`).join(", ");

    async function readableRows(name: CallerName) {
      const answer = await ask(
        name,
        `select id from public.audit_logs where id in (${seeded()})`,
      );

      expect(answer.code, `${name}: ${answer.message}`).toBeNull();

      return answer.rows.map((row) => readText(row.id)).toSorted();
    }

    async function tableNow() {
      const { rows } = await db.query(
        `select
           (select coalesce(jsonb_agg(jsonb_build_object(
                     'name', p.polname, 'command', p.polcmd, 'permissive', p.polpermissive,
                     'reads', pg_get_expr(p.polqual, p.polrelid),
                     'writes', pg_get_expr(p.polwithcheck, p.polrelid)) order by p.polname), '[]')
              from pg_policy p
             where p.polrelid = c.oid
               and p.polroles && array[0::oid, 'anon'::regrole::oid, 'authenticated'::regrole::oid]) as policies,
           (select coalesce(jsonb_agg(r.name order by r.name), '[]')
              from unnest(array['anon', 'authenticated']) as r(name)
             where has_table_privilege(r.name, c.oid, 'select')) as whole,
           (select coalesce(jsonb_agg(r.name || ' ' || a.attname order by r.name, a.attname collate "C"), '[]')
              from unnest(array['anon', 'authenticated']) as r(name)
              join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
             where not has_table_privilege(r.name, c.oid, 'select')
               and has_column_privilege(r.name, c.oid, a.attnum, 'select')) as columns,
           (select coalesce(jsonb_agg(distinct v.oid::regclass::text), '[]')
              from pg_depend d
              join pg_rewrite w on d.classid = 'pg_rewrite'::regclass and w.oid = d.objid
              join pg_class v on v.oid = w.ev_class and v.oid <> c.oid
             where d.refclassid = 'pg_class'::regclass and d.refobjid = c.oid) as views
         from pg_class c where c.oid = 'public.audit_logs'::regclass`,
      );

      return readRows(rows)[0];
    }

    async function grants() {
      const { rows } = await db.query(
        `select relacl::text as whole,
                (select jsonb_object_agg(a.attname, a.attacl::text) from pg_attribute a
                  where a.attrelid = c.oid and a.attacl is not null) as columns
           from pg_class c where c.oid = 'public.audit_logs'::regclass`,
      );

      return readRows(rows)[0];
    }

    async function undone(work: () => Promise<void>) {
      await db.query("savepoint al3702_audit");

      try {
        await work();
      } finally {
        await db.query("rollback to savepoint al3702_audit");
      }
    }

    beforeAll(async () => {
      await db.connect();
      await db.query("begin");
      await seedPrivateRecords(db);

      for (const action of [...GIFT_PAGE_ACTIONS, ...OTHER_ACTIONS]) {
        const rowId = randomUUID();
        rowIds.set(action, rowId);
        await db.query(
          `insert into public.audit_logs (id, tenant_id, user_id, action, resource_type, resource_id, details, ip_address)
           values ($1, $2, $3, $4, 'staged_gift', $5, '{"source_surface":"api"}', '203.0.113.7')`,
          [
            rowId,
            fixtureIds.organization,
            fixtureIds.finance,
            action,
            fixtureIds.staged,
          ],
        );
      }
    });

    afterAll(async () => {
      await db.query("rollback");
      await db.end();
    });

    it("pins who may read the table in the catalog: one policy with a closed list of actions, no grant on the whole table, six columns for a signed-in person, none for a visitor, and no view or materialized view over it", async () => {
      await expect(tableNow()).resolves.toEqual(TABLE_NOW);
    });

    it("finds a view and a materialized view over the table, so that the pin above would fail", () =>
      undone(async () => {
        await db.query(
          "create view public.al3702_log_view as select id from public.audit_logs",
        );
        await db.query(
          "create materialized view public.al3702_log_copy as select id from public.audit_logs",
        );
        await expect(tableNow()).resolves.toEqual({
          ...TABLE_NOW,
          views: ["al3702_log_copy", "al3702_log_view"],
        });
      }));

    it.each(STAFF)(
      "gives %s the three events of the gift page and no other row, whatever its kind",
      async (name) => {
        await expect(readableRows(name)).resolves.toEqual(
          idsOf(GIFT_PAGE_ACTIONS),
        );
      },
    );

    it.each(SIGNED_IN_OTHERS)("gives %s no row at all", async (name) => {
      await expect(readableRows(name)).resolves.toEqual([]);
    });

    it("gives a person whose membership has ended no row", () =>
      undone(async () => {
        await expect(readableRows("finance")).resolves.toHaveLength(
          GIFT_PAGE_ACTIONS.length,
        );
        await db.query(
          "update authz.memberships set is_active = false, revoked_at = now() where id = $1",
          [fixtureIds.financeRow],
        );
        await expect(readableRows("finance")).resolves.toEqual([]);
      }));

    it("gives staff of a suspended organization no row", () =>
      undone(async () => {
        await db.query(
          "update public.tenants set status = 'suspended' where id = $1",
          [fixtureIds.organization],
        );

        for (const name of STAFF) {
          await expect(readableRows(name), name).resolves.toEqual([]);
        }
      }));

    it("gives a person with two assignments no row until the request names the staff one", () =>
      undone(async () => {
        await db.query(
          `insert into authz.memberships (tenant_id, user_id, role, is_active)
           values ($1, $2, 'donor', true)`,
          [fixtureIds.organization, fixtureIds.finance],
        );

        const unnamed = await as(
          "authenticated",
          {
            sub: "finance",
            headers: { "x-asym-tenant": fixtureIds.organization },
          },
          `select id from public.audit_logs where id in (${seeded()})`,
        );

        expect(unnamed.code, unnamed.message).toBeNull();
        expect(unnamed.rows).toEqual([]);
        await expect(readableRows("finance")).resolves.toEqual(
          idsOf(GIFT_PAGE_ACTIONS),
        );
      }));

    it("gives a platform operator without a membership no row, also with a second factor", () =>
      undone(async () => {
        await db.query("delete from authz.memberships where user_id = $1", [
          fixtureIds.operator,
        ]);
        await expect(readableRows("operatorWithSecondFactor")).resolves.toEqual(
          [],
        );
      }));

    it("refuses a visitor", async () => {
      await expect(
        ask("visitor", "select id from public.audit_logs"),
      ).resolves.toMatchObject({ code: "42501" });
    });

    it.each([...STAFF, "donor", "worker"] as const)(
      "refuses %s every column outside the list, as an answer, as a filter and as the whole row",
      async (name) => {
        for (const sql of [
          "select * from public.audit_logs",
          "select user_id from public.audit_logs",
          "select id from public.audit_logs where user_id is not null",
          "select ip_address, user_agent from public.audit_logs",
          "select resource_type from public.audit_logs",
          "select acted_by_agent, token_id, human_owner_id from public.audit_logs",
        ]) {
          await expect(ask(name, sql), sql).resolves.toMatchObject({
            code: "42501",
          });
        }
      },
    );

    it("asks for the right to open the gift page, not only for a staff assignment", () =>
      undone(async () => {
        await expect(readableRows("finance")).resolves.toHaveLength(
          GIFT_PAGE_ACTIONS.length,
        );
        await db.query(
          `create or replace function authz.assignment_capabilities(p_assignment_id uuid)
           returns text[] language sql stable parallel safe set search_path to ''
           as $$ select array['admin.dashboard.access', 'accounting.view'] $$`,
        );
        await expect(readableRows("finance")).resolves.toEqual([]);
      }));

    it("still answers a gift's history through its function, with that function's own rule", async () => {
      const history = (name: CallerName) =>
        ask(
          name,
          `select id, action from public.staff_gift_command_history('${fixtureIds.donation}',
             array['receipt_resend_requested', 'payment_applied']) where id in (${seeded()}) order by action`,
        );

      for (const name of STAFF) {
        const answer = await history(name);
        expect(answer.code, `${name}: ${answer.message}`).toBeNull();
        expect(answer.rows, name).toEqual([
          { id: rowIds.get("payment_applied"), action: "payment_applied" },
          {
            id: rowIds.get("receipt_resend_requested"),
            action: "receipt_resend_requested",
          },
        ]);
      }

      await expect(history("donor")).resolves.toMatchObject({ code: "42501" });
    });

    it("leaves the writers and the server as they were: the guard adds a row for its own organization, nobody signed in does, and the server's role still reads", async () => {
      const add = (organization: string) =>
        `insert into public.audit_logs (tenant_id, action, resource_type) values ('${organization}', 'accounting_entry_posted', 'accounting_entry')`;

      await undone(async () => {
        await db.query(
          "select set_config('app.current_tenant_id', $1::text, true)",
          [fixtureIds.organization],
        );
        await expect(
          as("tenant_guard", {}, add(fixtureIds.organization)),
        ).resolves.toMatchObject({ code: null });
        await expect(
          as("tenant_guard", {}, add(fixtureIds.otherOrganization)),
        ).resolves.toMatchObject({ code: "42501" });
      });
      await expect(
        ask("administrator", add(fixtureIds.organization)),
      ).resolves.toMatchObject({ code: "42501" });

      const server = await as(
        "service_role",
        {},
        `select id from public.audit_logs where id in (${seeded()})`,
      );

      expect(server.code, server.message).toBeNull();
      expect(server.rows).toHaveLength(rowIds.size);
    });

    it("goes back exactly as it was and forward again, in either order", () =>
      undone(async () => {
        const now = await grants();
        await db.query(migrationBody(`${MIG}/rollback_${NAME}`));
        await expect(tableNow()).resolves.toEqual(TABLE_BEFORE);
        await expect(grants()).resolves.toMatchObject({ columns: null });
        await expect(readableRows("finance")).resolves.toEqual(
          idsOf([...rowIds.keys()]),
        );

        await db.query(migrationBody(`${MIG}/${NAME}`));
        await expect(tableNow()).resolves.toEqual(TABLE_NOW);

        await db.query(migrationBody(`${MIG}/${NAME}`));
        await expect(tableNow()).resolves.toEqual(TABLE_NOW);

        const again = await grants();
        expect(again?.columns).toEqual(now?.columns);
      }));
  },
);
