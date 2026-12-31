import { randomUUID } from "node:crypto";

import type { Json } from "@asym/database/types";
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
  checkAnyDataToolsKind,
  checkImportReversal,
  checkTarget,
} from "../../../../packages/api/src/admin/imports-migration/switch-state";
import { giveImportRights } from "../issue-2543/import-rights";
import { dataToolsTestSchema } from "../shared/data-tools-commands";
import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { readPhase30Contract } from "../issue-2546/harness";
import {
  createProviderSession,
  fixtureSessionId,
} from "../shared/provider-session";
import { describeActivation } from "./activation-scenarios";
import {
  REGISTRY,
  change,
  job,
  recordEvidence,
  staffTenant,
  switchOn,
} from "./harness";
import type { Arguments, Caller, World } from "./harness";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

const TABLES = [
  "imports_migration_switch_changes",
  "imports_migration_gate_evidence",
  "imports_migration_global_reversal_changes",
  "imports_migration_global_gate_evidence",
];

const trailSchema = z.array(
  z.object({
    tenant_id: z.string().nullable(),
    target: z.string(),
    revision: z.number(),
    was_on: z.boolean(),
    is_on: z.boolean(),
    operator_id: z.string().nullable(),
    monitor_id: z.string().nullable(),
    checked_gates: z.array(z.string()),
  }),
);

const evidenceSchema = z.array(
  z.object({
    tenant_id: z.string().nullable(),
    target: z.string(),
    gate_id: z.string(),
    evidence_reference: z.string(),
    operator_id: z.string(),
  }),
);

const TRAIL = `
  select tenant_id, target, revision, was_on, is_on, operator_id, monitor_id, checked_gates
    from (
      select tenant_id, target, revision, was_on, is_on, operator_id, monitor_id,
             checked_gates, changed_at
        from public.imports_migration_switch_changes
      union all
      select null, 'import_reversal', revision, was_on, is_on, operator_id, null, '{}', changed_at
        from public.imports_migration_global_reversal_changes
    ) as t
   order by changed_at`;

const EVIDENCE = `
  select tenant_id, target, gate_id, evidence_reference, operator_id
    from (
      select tenant_id, target, gate_id, evidence_reference, operator_id, recorded_at
        from public.imports_migration_gate_evidence
      union all
      select null, target, gate_id, evidence_reference, operator_id, recorded_at
        from public.imports_migration_global_gate_evidence
    ) as t
   order by recorded_at`;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "#2552: the migrate job supplies the admin database URL",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)("#2552 import switches on a real database", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });

  beforeAll(async () => {
    await db.connect();
  });

  beforeEach(async () => {
    await db.query("begin");
  });

  afterEach(async () => {
    await db.query("rollback");
  });

  afterAll(async () => {
    await db.end();
  });

  const attempt = async (role: string, sql: string, values: unknown[] = []) => {
    await db.query("savepoint attempt");

    try {
      await db.query(`set local role ${role}`);
      await db.query(sql, values);
      await db.query("reset role");
      await db.query("release savepoint attempt");

      return "";
    } catch (error) {
      await db.query("rollback to savepoint attempt");

      return z.looseObject({ code: z.string() }).parse(error).code;
    }
  };

  async function realWorld(): Promise<World> {
    const A = randomUUID();
    const B = randomUUID();
    const operatorId = randomUUID();
    const nobody = randomUUID();

    const staffIds = new Map<string, string>([
      [A, randomUUID()],
      [B, randomUUID()],
    ]);

    const requests = new Map<string, string>([
      [A, randomUUID()],
      [B, randomUUID()],
    ]);

    await db.query(
      "insert into public.tenants (id, name, slug) values ($1, 'acc2552 A', $3), ($2, 'acc2552 B', $4)",
      [A, B, `acc2552-${A}`, `acc2552-${B}`],
    );

    for (const user of [operatorId, nobody, ...staffIds.values()]) {
      await db.query("insert into auth.users (id) values ($1)", [user]);
      await db.query("delete from authz.memberships where user_id = $1", [
        user,
      ]);
    }

    for (const [tenant, user] of staffIds) {
      await db.query(
        "insert into authz.memberships (user_id, tenant_id, role, staff_role, is_tenant_admin, is_active) values ($1, $2, 'staff', 'development', true, true)",
        [user, tenant],
      );
      await giveImportRights(db, user, tenant);
      await db.query(
        "insert into public.workflow_dispatch_requests (id, tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key) values ($1, $2, 'imports', 'acc2552', 'acc2552', 'acc2552', 'acc2552')",
        [requests.get(tenant), tenant],
      );
    }

    await db.query(
      "insert into authz.platform_operators (user_id, added_by, reason) values ($1, 'acc2552', 'AL-2552 import switches')",
      [operatorId],
    );

    const sessions = new Map<string, string>();

    const claimsOf = async (caller: Caller) => {
      if (caller === "service") {
        return { role: "service_role", claims: "", headers: "" };
      }

      const tenant = staffTenant(caller) ?? "";

      const user =
        staffIds.get(tenant) ?? (caller === "operator" ? operatorId : nobody);

      const session =
        sessions.get(user) ??
        (tenant === ""
          ? await createProviderSession(db, user)
          : ((await fixtureSessionId(db, "authenticated", user, tenant)) ??
            ""));

      sessions.set(user, session);

      return {
        role: "authenticated",
        claims: JSON.stringify({
          sub: user,
          role: "authenticated",
          aal: "aal2",
          session_id: session,
        }),
        headers:
          tenant === "" ? "" : JSON.stringify({ "x-asym-tenant": tenant }),
      };
    };

    const rpc = async (caller: Caller, name: string, args: Arguments) => {
      const { role, claims, headers } = await claimsOf(caller);
      await db.query("savepoint rpc");

      try {
        await db.query(
          "select set_config('request.jwt.claims', $1, true), set_config('request.headers', $2, true), set_config('app.current_tenant_id', '', true)",
          [claims, headers],
        );
        await db.query(`set local role ${role}`);

        const names = Object.keys(args)
          .map((key, index) => `${key} => $${index + 1}`)
          .join(", ");

        const { rows } = await db.query(
          `select ${dataToolsTestSchema(name)}.${name}(${names}) as data`,
          Object.values(args).map((value) =>
            Array.isArray(value) ? JSON.stringify(value) : value,
          ),
        );

        await db.query("reset role");
        await db.query("release savepoint rpc");

        return z.object({ data: z.json() }).parse(rows[0]);
      } catch (error) {
        await db.query("rollback to savepoint rpc");

        return z.looseObject({ code: z.string() }).parse(error);
      }
    };

    let last: Promise<unknown> = Promise.resolve();

    return {
      A,
      B,
      operatorId,
      requests,
      trail: async () => trailSchema.parse((await db.query(TRAIL)).rows),
      evidence: async () =>
        evidenceSchema.parse((await db.query(EVIDENCE)).rows),
      backend: async (caller, name, args) => {
        const turn = last.then(async () => await rpc(caller, name, args));
        last = turn;

        return await turn;
      },
    };
  }

  describeActivation("the shared scenarios", realWorld);

  it("after migration and seed, every target is off and import reversal is available for every ministry", async () => {
    const { rows } = await db.query("select id::text from public.tenants");
    const tenants = z.array(z.object({ id: z.string() })).parse(rows);

    expect(tenants.length).toBeGreaterThan(1);

    for (const { id } of tenants) {
      const request = randomUUID();
      await db.query(
        "insert into public.workflow_dispatch_requests (id, tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key) values ($1, $2, 'imports', 'acc2552', 'acc2552', 'acc2552', $3)",
        [request, id, request],
      );

      const world = {
        ...(await realWorld()),
        requests: new Map([[id, request]]),
      };

      for (const target of REGISTRY.targets.keys()) {
        await expect(
          checkTarget(job(world, id), id, target, REGISTRY),
        ).resolves.toEqual({ on: false, code: "not_switched_on" });
      }

      await expect(checkAnyDataToolsKind(job(world, id), id)).resolves.toEqual({
        on: false,
        code: "not_switched_on",
      });
      await expect(checkImportReversal(job(world, id), id)).resolves.toEqual({
        on: true,
      });
    }

    for (const table of TABLES) {
      const { rowCount } = await db.query(`select from public.${table}`);

      expect(rowCount, table).toBe(0);
    }
  });

  it("the four tables and every function that reaches them keep the storage contract", async () => {
    const { tables, functions, problems } = await readPhase30Contract(db);

    expect(tables).toEqual(expect.arrayContaining(TABLES));
    expect(functions).toEqual(
      expect.arrayContaining([
        "tenant_guard.imports_switch_states(p_tenant_id uuid)",
        "tenant_guard.read_imports_switches(p_tenant_id uuid)",
      ]),
    );
    expect(
      Object.entries(problems).filter(([, found]) => found.length > 0),
    ).toEqual([]);
  });

  it("refuses a direct change of any row, and gives a client role no way in", async () => {
    const world = await realWorld();
    await switchOn(world, world.A, "people_import");
    await db.query(
      "insert into public.imports_migration_global_reversal_changes (environment, revision, was_on, is_on, operator_id) values ('preview', 1, true, false, $1)",
      [world.operatorId],
    );

    for (const table of TABLES) {
      const { rowCount } = await db.query(`select from public.${table}`);

      expect(rowCount, table).toBeGreaterThan(0);

      for (const sql of [
        `update public.${table} set environment = 'production'`,
        `delete from public.${table}`,
        `truncate public.${table}`,
      ]) {
        await expect(attempt("postgres", sql), sql).resolves.toBe("23514");
      }

      for (const role of ["anon", "authenticated", "service_role"]) {
        for (const sql of [
          `select * from public.${table}`,
          `insert into public.${table} default values`,
          `update public.${table} set environment = 'production'`,
          `delete from public.${table}`,
        ]) {
          await expect(attempt(role, sql), `${role}: ${sql}`).resolves.toBe(
            "42501",
          );
        }
      }
    }
  });

  it("an off, an on and an unlock write only their own row", async () => {
    const world = await realWorld();
    await db.query(
      `insert into public.imports_migration_deletion_log
         (tenant_id, environment, artifact_id, artifact_retention_class, size_bytes, rule_version,
          deleted_at, verified_at, verification_result, retention_class)
       values ($1, 'preview', gen_random_uuid(), 'import_file', 1, 1, now(), now(), 'confirmed_absent', 'run_evidence')`,
      [world.A],
    );
    await switchOn(world, world.A, "people_import");

    for (const gate of [
      { id: "o27", scope: "ministry", target: "outside_helpers" },
      { id: "o105", scope: "ministry", target: "outside_helpers" },
    ] as const) {
      await recordEvidence(world, world.A, gate);
    }

    const { rows } = await db.query(
      "select tablename::text as name from pg_tables where schemaname = 'public' and tablename like 'imports\\_migration\\_%' and tablename <> 'imports_migration_switch_changes' order by 1",
    );

    const others = z.array(z.object({ name: z.string() })).parse(rows);

    const contents = async () => {
      const found: (Json | null)[] = [];

      for (const { name } of others) {
        const { rows: held } = await db.query(
          `select jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text) as data from public.${name} as t`,
        );

        found.push(z.object({ data: z.json().nullable() }).parse(held[0]).data);
      }

      return found;
    };

    const before = await contents();
    const trail = await world.trail();
    await change(world, world.A, "people_import", false);
    await change(world, world.A, "people_import", true);
    await change(world, world.A, "outside_helpers", true);

    await expect(contents()).resolves.toEqual(before);
    await expect(world.trail()).resolves.toHaveLength(trail.length + 3);
  });

  it("refuses a halt of any other target and an unsafe evidence reference in the database itself", async () => {
    const world = await realWorld();

    for (const [name, args] of [
      ["halt_imports_kind", { p_target: "switch", p_monitor_id: "M-Q18-1" }],
      ["halt_imports_kind", { p_target: "people_import", p_monitor_id: null }],
    ] as const) {
      await expect(
        world.backend("service", name, {
          ...args,
          p_dispatch_request_id: world.requests.get(world.A) ?? "",
          p_expected_revision: 0,
        }),
      ).resolves.toMatchObject({ code: "42501" });
    }

    await expect(
      world.backend("operator", "record_imports_gate_evidence", {
        p_tenant_id: world.A,
        p_target: "switch",
        p_gate_id: "o29",
        p_evidence_reference: "Smith family donors.csv",
      }),
    ).resolves.toMatchObject({ code: "23514" });
    await expect(
      world.backend("operator", "change_imports_switch", {
        p_tenant_id: world.A,
        p_target: "people_import",
        p_on: true,
        p_expected_revision: 0,
        p_gates: [],
        p_needs_reversal: true,
      }),
    ).resolves.toMatchObject({ code: "22023" });
  });

  it("refuses a missing organization ID in the database itself", async () => {
    const world = await realWorld();

    const calls: readonly (readonly [string, Arguments])[] = [
      ["imports_switches", {}],
      [
        "change_imports_switch",
        {
          p_target: "people_import",
          p_on: false,
          p_expected_revision: 0,
          p_gates: [],
          p_needs_reversal: true,
        },
      ],
      [
        "record_imports_gate_evidence",
        {
          p_target: "switch",
          p_gate_id: "o29",
          p_evidence_reference: "docs/o29.md",
        },
      ],
    ];

    for (const [name, args] of calls) {
      await expect(
        world.backend("operator", name, { ...args, p_tenant_id: null }),
        name,
      ).resolves.toMatchObject({ code: "22004" });
    }
  });

  it("refuses a gate that is not fully named, so later reads still answer", async () => {
    const world = await realWorld();
    await switchOn(world, world.A, "switch");
    const named = { id: "switch_on", scope: "switch", target: "switch" };

    for (const gate of [
      { scope: "switch", target: "switch" },
      { ...named, id: null },
      { ...named, id: 7 },
      { id: "switch_on", target: "switch" },
      { ...named, scope: ["switch"] },
      { id: "switch_on", scope: "switch" },
      { ...named, target: null },
      "switch_on",
      null,
    ]) {
      await expect(
        world.backend("operator", "change_imports_switch", {
          p_tenant_id: world.A,
          p_target: "switch_scheduling",
          p_on: true,
          p_expected_revision: 0,
          p_gates: [named, gate],
          p_needs_reversal: false,
        }),
        JSON.stringify(gate),
      ).resolves.toMatchObject({ code: "22023" });
    }

    await expect(
      attempt(
        "postgres",
        `insert into public.imports_migration_switch_changes
           (tenant_id, environment, target, revision, was_on, is_on, checked_gates, operator_id, retention_class)
         values ($1, 'preview', 'switch_scheduling', 1, false, true, array['switch_on', null], $2, 'run_evidence')`,
        [world.A, world.operatorId],
      ),
    ).resolves.toBe("23514");
    await expect(
      checkTarget(job(world, world.A), world.A, "switch", REGISTRY),
    ).resolves.toMatchObject({ on: true });
  });

  it("an operator without a second factor is refused", async () => {
    const world = await realWorld();
    const session = await createProviderSession(db, world.operatorId);
    await db.query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify({
        sub: world.operatorId,
        role: "authenticated",
        aal: "aal1",
        session_id: session,
      }),
    ]);

    await expect(
      attempt("authenticated", "select public.imports_switches($1)", [world.A]),
    ).resolves.toBe("42501");
  });

  it("one change waits for the other, so two cannot both start from one state", async () => {
    const other = new pg.Client({ connectionString: ADMIN_URL });
    await other.connect();

    const { rows } = await db.query(
      "select id::text from public.tenants order by id limit 1",
    );

    const { id } = z.object({ id: z.string() }).parse(rows[0]);

    const halt =
      "select tenant_guard.write_imports_switch($1, gen_random_uuid(), null, 'import_reversal', false, 0, null, null)";

    try {
      await db.query(halt, [id]);
      await other.query("begin");
      await other.query("set local lock_timeout = '300ms'");
      await expect(other.query(halt, [id])).rejects.toMatchObject({
        code: "55P03",
      });
    } finally {
      await other.query("rollback");
      await other.end();
    }
  });
});
