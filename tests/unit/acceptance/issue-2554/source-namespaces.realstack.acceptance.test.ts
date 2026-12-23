import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import * as pg from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
} from "vitest";
import { z } from "zod";

import {
  registerSourceNamespace,
  staffNamespaceReader,
} from "../../../../packages/api/src/admin/imports-migration/source-namespaces";
import type { RegisterResult } from "../../../../packages/api/src/admin/imports-migration/source-namespaces";
import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { readPhase30Contract } from "../issue-2546/harness";
import { clientOf, staffTenant } from "../issue-2552/harness";
import type { Backend, Caller } from "../issue-2552/harness";
import { fixtureSessionId } from "../shared/provider-session";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";
const TABLE = "public.imports_migration_source_namespaces";
const NAME = "20270312120000_al2554_import_source_namespaces.sql";

const SOURCE = {
  sourceSystem: "sitestacker",
  installation: "Main-01",
  mode: "live",
};

const INSERT = `insert into ${TABLE}
  (tenant_id, environment, source_system, installation, mode, registered_by, retention_class)
  values ($1, $2, $3, $4, $5, $6, $7)`;

const migration = (file: string) =>
  readFileSync(`supabase/migrations/${file}`, "utf-8").replaceAll(
    /^(?:BEGIN|COMMIT);$/gm,
    "",
  );

const codeOf = (error: unknown) =>
  z.looseObject({ code: z.string() }).parse(error).code;

function made(result: RegisterResult) {
  if (result.outcome === "refused") {
    throw new Error(result.code);
  }

  return result;
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "#2554: the migrate job supplies the admin database URL",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)(
  "#2554 source namespaces on a real database",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
    let A = "";
    let B = "";
    let staffOf = new Map<string, string>();

    beforeAll(async () => {
      await db.connect();
    });

    const addStaff = async (tenant: string, admin: boolean) => {
      const user = randomUUID();
      await db.query("insert into auth.users (id) values ($1)", [user]);
      await db.query("delete from authz.memberships where user_id = $1", [
        user,
      ]);
      await db.query(
        "insert into authz.memberships (user_id, tenant_id, role, staff_role, is_tenant_admin, is_active) values ($1, $2, 'staff', 'development', $3, true)",
        [user, tenant, admin],
      );
      staffOf.set(tenant, user);

      return user;
    };

    beforeEach(async () => {
      await db.query("begin");
      A = randomUUID();
      B = randomUUID();
      staffOf = new Map();

      for (const tenant of [A, B]) {
        await db.query(
          "insert into public.tenants (id, name, slug) values ($1, 'acc2554', $2)",
          [tenant, `acc2554-${tenant}`],
        );
        await addStaff(tenant, true);
      }
    });

    afterEach(async () => {
      await db.query("rollback");
    });

    afterAll(async () => {
      await db.end();
    });

    const attempt = async (
      role: string,
      sql: string,
      values: unknown[] = [],
    ) => {
      await db.query("savepoint attempt");

      try {
        await db.query(`set local role ${role}`);
        await db.query(sql, values);
        await db.query("reset role");
        await db.query("release savepoint attempt");

        return "";
      } catch (error) {
        await db.query("rollback to savepoint attempt");

        return codeOf(error);
      }
    };

    const backend: Backend = async (caller, name, args) => {
      const tenant = staffTenant(caller) ?? "";
      const user = staffOf.get(tenant) ?? "";

      const session =
        (await fixtureSessionId(db, "authenticated", user, tenant)) ?? "";

      await db.query("savepoint rpc");

      try {
        await db.query(
          "select set_config('request.jwt.claims', $1, true), set_config('request.headers', $2, true), set_config('app.current_tenant_id', '', true)",
          [
            JSON.stringify({
              sub: user,
              role: "authenticated",
              aal: "aal2",
              session_id: session,
            }),
            JSON.stringify({ "x-asym-tenant": tenant }),
          ],
        );
        await db.query("set local role authenticated");

        const names = Object.keys(args)
          .map((key, index) => `${key} => $${index + 1}`)
          .join(", ");

        const { rows } = await db.query(
          `select public.${name}(${names}) as data`,
          Object.values(args),
        );

        await db.query("reset role");
        await db.query("release savepoint rpc");

        return z.object({ data: z.json() }).parse(rows[0]);
      } catch (error) {
        await db.query("rollback to savepoint rpc");

        return { code: codeOf(error) };
      }
    };

    const as = (tenant: string) => {
      const caller: Caller = { staffOf: tenant };

      return clientOf(backend, caller);
    };

    const register = async (tenant: string, source = SOURCE) =>
      made(await registerSourceNamespace(as(tenant), tenant, source));

    const rowsOf = async (tenant: string) => {
      const { rows } = await db.query(
        `select environment, source_system, installation, mode, registered_by, retention_class::text
           from ${TABLE} where tenant_id = $1`,
        [tenant],
      );

      return z.array(z.json()).parse(rows);
    };

    it("registers a source once, with the acting person, the environment and its retention class", async () => {
      const first = await register(A);
      const second = await register(A);

      expect(first.outcome).toBe("registered");
      expect(second).toEqual({ ...first, outcome: "existing" });
      await expect(rowsOf(A)).resolves.toEqual([
        {
          environment: "preview",
          source_system: "sitestacker",
          installation: "Main-01",
          mode: "live",
          registered_by: staffOf.get(A),
          retention_class: "run_evidence",
        },
      ]);
      await expect(staffNamespaceReader(as(A))(A, first.id)).resolves.toEqual({
        outcome: "found",
        namespace: first.namespace,
      });
    });

    it("keeps each part of a namespace apart", async () => {
      const all = [
        await register(A),
        await register(A, { ...SOURCE, sourceSystem: "donorbox" }),
        await register(A, { ...SOURCE, installation: "main-01" }),
        await register(A, { ...SOURCE, mode: "test" }),
      ];

      expect(new Set(all.map(({ id }) => id)).size).toBe(4);
    });

    it("gives two organizations with the same source separate namespaces that never resolve across", async () => {
      const ours = await register(A);
      const theirs = await register(B);

      expect(theirs.outcome).toBe("registered");
      expect(theirs.id).not.toBe(ours.id);

      const asked = await Promise.all([
        staffNamespaceReader(as(A))(A, theirs.id),
        staffNamespaceReader(as(A))(A, randomUUID()),
      ]);

      expect(JSON.stringify(asked[0])).toBe(JSON.stringify(asked[1]));
      expect(asked[0]).toEqual({
        outcome: "refused",
        code: "import_not_found",
      });
    });

    it("refuses a person of another organization and a staff member who may not set up an import", async () => {
      const { id } = await register(B);
      const refused = { outcome: "refused", code: "access_refused" };

      await expect(registerSourceNamespace(as(A), B, SOURCE)).resolves.toEqual(
        refused,
      );
      await expect(staffNamespaceReader(as(A))(B, id)).resolves.toEqual(
        refused,
      );

      await addStaff(B, false);

      await expect(registerSourceNamespace(as(B), B, SOURCE)).resolves.toEqual(
        refused,
      );
      await expect(staffNamespaceReader(as(B))(B, id)).resolves.toEqual(
        refused,
      );
    });

    it("is unique within its scope in the table itself, and one ID can exist in two organizations", async () => {
      const values = (tenant: string, environment = "preview") => [
        tenant,
        environment,
        "sitestacker",
        "main",
        "live",
        randomUUID(),
        "run_evidence",
      ];

      await expect(attempt("postgres", INSERT, values(A))).resolves.toBe("");
      await expect(attempt("postgres", INSERT, values(A))).resolves.toBe(
        "23505",
      );
      await expect(
        attempt("postgres", INSERT, values(A, "production")),
      ).resolves.toBe("");
      await expect(attempt("postgres", INSERT, values(B))).resolves.toBe("");

      const { rows } = await db.query(
        `select array_agg(a.attname::text order by k.position) as key
         from pg_constraint c cross join unnest(c.conkey) with ordinality k(attnum, position)
         join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.attnum
        where c.conrelid = $1::regclass and c.contype = 'p'`,
        [TABLE],
      );

      expect(rows).toEqual([{ key: ["tenant_id", "environment", "id"] }]);
    });

    it.each([
      ["an environment Core does not have", 1, "staging", "23514"],
      ["a source system in words", 2, "Site Stacker", "23514"],
      ["a person's email as the installation", 3, "ann@example.org", "23514"],
      ["an unknown mode", 4, "practice", "23514"],
      ["the nil person", 5, "00000000-0000-0000-0000-000000000000", "23514"],
      ["another retention class", 6, "import_file", "23514"],
      ["no retention class", 6, null, "23502"],
    ])("refuses %s", async (_label, index, value, code) => {
      const row: (string | null)[] = [
        A,
        "preview",
        "sitestacker",
        "main",
        "live",
        randomUUID(),
        "run_evidence",
      ];

      row[index] = value;

      await expect(attempt("postgres", INSERT, row)).resolves.toBe(code);
    });

    it("gives a client role no way in, and lets nobody change a row", async () => {
      await register(A);

      for (const sql of [
        `update ${TABLE} set mode = 'test'`,
        `delete from ${TABLE}`,
        `truncate ${TABLE}`,
      ]) {
        await expect(attempt("postgres", sql), sql).resolves.toBe("23514");
      }

      for (const role of ["anon", "authenticated", "service_role"]) {
        for (const sql of [
          `select * from ${TABLE}`,
          `insert into ${TABLE} default values`,
          `update ${TABLE} set mode = 'test'`,
          `delete from ${TABLE}`,
        ]) {
          await expect(attempt(role, sql), `${role}: ${sql}`).resolves.toBe(
            "42501",
          );
        }
      }

      for (const role of ["anon", "service_role"]) {
        await expect(
          attempt(
            role,
            "select public.register_imports_source_namespace($1, 'a', 'b', 'live')",
            [A],
          ),
          role,
        ).resolves.toBe("42501");
        await expect(
          attempt(role, "select public.read_imports_source_namespace($1, $1)", [
            A,
          ]),
          role,
        ).resolves.toBe("42501");
      }
    });

    it("hides another organization's row from the guard, and refuses a write for it", async () => {
      await register(A);
      await register(B);
      await db.query("select set_config('app.current_tenant_id', $1, true)", [
        A,
      ]);
      await db.query("set local role tenant_guard");

      const { rows } = await db.query(`select tenant_id from ${TABLE}`);
      await db.query("reset role");

      expect(rows).toEqual([{ tenant_id: A }]);
      await expect(
        attempt("tenant_guard", INSERT, [
          B,
          "preview",
          "other",
          "main",
          "live",
          randomUUID(),
          "run_evidence",
        ]),
      ).resolves.toBe("42501");
    });

    it("keeps the storage contract, and is reached only through its guarded functions", async () => {
      const { tables, functions, problems } = await readPhase30Contract(db);

      expect(tables).toContain("imports_migration_source_namespaces");
      expect(
        functions.filter((name) => name.includes("source_namespace")),
      ).toEqual([
        "public.read_imports_source_namespace(p_tenant_id uuid, p_namespace_id uuid)",
        "public.register_imports_source_namespace(p_tenant_id uuid, p_source_system text, p_installation text, p_mode text)",
        "tenant_guard.read_imports_source_namespace(p_tenant_id uuid, p_namespace_id uuid)",
        "tenant_guard.register_imports_source_namespace(p_tenant_id uuid, p_source_system text, p_installation text, p_mode text)",
      ]);
      expect(
        Object.entries(problems).filter(([, found]) => found.length > 0),
      ).toEqual([]);
    });

    it("refuses the rollback while a namespace is recorded", async () => {
      await register(A);

      await expect(
        attempt("postgres", migration(`rollback_${NAME}`)),
      ).resolves.toBe("P0001");
    });
  },
);
