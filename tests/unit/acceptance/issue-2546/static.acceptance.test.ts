import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";
import { z } from "zod";

import { runServiceRoleClientGate } from "../../../../scripts/verify/service-role-client-gate.mjs";
import {
  DOMAIN,
  phase30Files,
  repositorySources,
} from "../shared/phase-30-sources";
import { expectRealstackStep } from "../shared/realstack-step";
import {
  GLOBAL_SCOPE_TABLES,
  PHASE_30_TABLE_PREFIX,
  denyByDefaultTables,
  stateRuleProblems,
} from "./harness";
import {
  OTHER_OWNER_TABLES,
  createdTables,
  fileProblems,
  guardedRpcNames,
  migrationSources,
  phase30Tables,
  prefixProblems,
  read,
  withoutComments,
} from "./source-rules";

const NAME = "20270268160500_al2546_imports_migration_storage_contract.sql";
const FORWARD = `supabase/migrations/${NAME}`;
const ROLLBACK = `supabase/migrations/rollback_${NAME}`;

const REALSTACK =
  "tests/unit/acceptance/issue-2546/storage-contract.realstack.acceptance.test.ts";

const DOMAIN_FILE = `${DOMAIN}fixture.ts`;

const TENANT_ALIAS =
  'import { withTenant as run } from "../../identity/tenant-guard";\n';

describe("#2546 migration text", () => {
  const sql = readFileSync(FORWARD, "utf-8");
  const code = withoutComments(sql);

  it("states the prefix the harness discovers tables by, before the first statement", () => {
    const header = sql.slice(0, sql.indexOf("BEGIN;"));

    expect(/^-- Phase 30 table prefix: (\S+)$/m.exec(header)?.[1]).toBe(
      PHASE_30_TABLE_PREFIX,
    );
    expect(header).toContain(`Down: rollback_${NAME}`);
  });

  it("revokes everything from PUBLIC, anon and authenticated on each table and function it creates", () => {
    expect(createdTables(sql)).toEqual([
      "public.imports_migration_deletion_log",
    ]);
    expect(code).toMatch(
      /REVOKE ALL ON TABLE public\.imports_migration_deletion_log\s+FROM PUBLIC, anon, authenticated\b/,
    );
    expect(code).toMatch(
      /REVOKE ALL ON FUNCTION private\.imports_migration_forward_only\(\)\s+FROM PUBLIC, anon, authenticated\b/,
    );
  });

  it("has a paired rollback that drops what it created", () => {
    const rollback = withoutComments(read(ROLLBACK));

    expect(rollback).toContain(
      "DROP TABLE public.imports_migration_deletion_log;",
    );
    expect(rollback).toContain(
      "DROP FUNCTION private.imports_migration_forward_only();",
    );
    expect(rollback).toContain(
      "DROP TYPE public.imports_migration_retention_class;",
    );
  });

  it("names no Twenty table or column", () => {
    expect(`${sql}${read(ROLLBACK)}`).not.toMatch(
      /twenty|\bcrm_(?:sync|projection)_|\bcrm_record_links\b/i,
    );
  });
});

describe("#2546 table prefix", () => {
  it("holds for every table a Phase 30 migration creates", () => {
    const migrations = migrationSources();

    expect(phase30Tables(migrations)).toContain(
      "public.imports_migration_deletion_log",
    );
    expect(prefixProblems(migrations)).toEqual([]);
  });

  it.each([
    ["-- Phase 30.\nCREATE TABLE public.import_runs (id uuid);", 1],
    ["-- P30-F09\ncreate table if not exists private.sources (id uuid);", 1],
    ["-- P30-F09\ncreate table private.imports_migration_sources ();", 1],
    [
      "CREATE TABLE public.runs (c public.imports_migration_retention_class);",
      1,
    ],
    ["ALTER TABLE public.imports_migration_runs RENAME TO import_history;", 1],
    ["-- Phase 30.\nCREATE TABLE public.imports_migration_runs (id uuid);", 0],
    ["CREATE TABLE public.unrelated (id uuid);", 0],
  ])("judges %j", (sql, count) => {
    expect(prefixProblems(new Map([["x.sql", sql]]))).toHaveLength(count);
  });
});

describe("#2546 tables of another owner", () => {
  const lease = new Map([
    [
      "20270301000000_al2547_workflow_leases.sql",
      "-- AL-2547 (P30-F03). Phase 30 workflow lease.\nCREATE TABLE public.workflow_leases (id uuid);",
    ],
  ]);

  it("names both ways out for a table without the prefix", () => {
    const [problem] = prefixProblems(lease);

    expect(problem).toContain(`public.${PHASE_30_TABLE_PREFIX}`);
    expect(problem).toContain("OTHER_OWNER_TABLES");
    expect(problem).toContain("reason");
  });

  it("leaves a reviewed table out of the Phase 30 tables", () => {
    const reviewed = [
      { table: "public.workflow_leases", reason: "a workflow foundation" },
    ];

    expect(phase30Tables(lease, reviewed)).toEqual([]);
    expect(prefixProblems(lease, reviewed)).toEqual([]);
  });

  it("gives every reviewed table a reason", () => {
    for (const { reason } of OTHER_OWNER_TABLES) {
      expect(reason.trim()).not.toBe("");
    }
  });
});

describe("#2546 guarded data path", () => {
  const sources = repositorySources();

  it("holds for every Phase 30 source file", () => {
    expect(
      [...phase30Files(sources).modules].flatMap((file) =>
        fileProblems(file, sources.get(file) ?? ""),
      ),
    ).toEqual([]);
  });

  it("leaves the frozen service-role client allowlist unchanged", () => {
    expect(
      z.looseObject({ ok: z.boolean() }).parse(runServiceRoleClientGate()).ok,
    ).toBe(true);
  });

  it("lets no application or package source name a Phase 30 table", () => {
    const tables = phase30Tables(migrationSources()).map((table) =>
      table.replace(/^public\./, ""),
    );

    expect(tables).not.toEqual([]);
    expect(
      [...sources].flatMap(([file, text]) =>
        tables.some((table) => text.includes(table)) ? [file] : [],
      ),
    ).toEqual([]);
  });

  it("puts no Phase 30 table on the deny-by-default list", () => {
    expect(
      denyByDefaultTables().filter((table) =>
        table.startsWith(PHASE_30_TABLE_PREFIX),
      ),
    ).toEqual([]);
  });

  it("gives every global-scope table a prefix and a reason", () => {
    for (const { table, reason } of GLOBAL_SCOPE_TABLES) {
      expect(table.startsWith(PHASE_30_TABLE_PREFIX)).toBe(true);
      expect(reason.trim()).not.toBe("");
    }
  });

  it("finds a file by its folder and by what it imports", () => {
    const files = new Map([
      [DOMAIN_FILE, ""],
      ["packages/api/src/admin/data-tools/list.ts", ""],
      [
        "packages/api/src/workflows/functions/run.ts",
        'import { run } from "../../admin/imports-migration/fixture";',
      ],
      ["packages/api/src/workflows/functions/other.ts", 'import "inngest";'],
    ]);

    expect([...phase30Files(files).modules]).toEqual(
      [...files.keys()].slice(0, 3),
    );
  });

  it("lets an allow-listed scan reach Phase 30 code through one small file", () => {
    const between = "packages/api/src/workflows/imports-sweep.ts";

    const files = new Map([
      [
        "packages/api/src/workflows/functions/dispatch-recovery-scan.ts",
        'import { requireWorkflowAdminClient } from "../admin-client";\nimport { sweep } from "../imports-sweep";\nexport const scan = () => sweep(requireWorkflowAdminClient("scan"));',
      ],
      [
        between,
        'import { step } from "../admin/imports-migration/fixture";\nexport const sweep = (client: JobClient) => step(client);',
      ],
      [
        DOMAIN_FILE,
        'export const step = (client: JobClient) => client.rpc("run_import_step", {});',
      ],
    ]);

    const { modules } = phase30Files(files);

    expect([...modules]).toEqual([between, DOMAIN_FILE]);
    expect(
      [...modules].flatMap((file) => fileProblems(file, files.get(file) ?? "")),
    ).toEqual([]);
  });

  it("leaves GUARDED_RPCS closed to every name but the workflow claim pair", () => {
    expect(guardedRpcNames()).toEqual([
      "acquire_workflow_work_claim",
      "release_workflow_work_claim",
    ]);
  });

  it.each([
    "withOperation(async ({ requestId, audit }) => respond(requestId, audit));",
    "withOperation(async (context) => respond(context.requestId));",
    "withOperation(async () => respond());",
    'withTenant(tenantId, (guarded) => guarded.rpc("known", {}));',
    `${TENANT_ALIAS}run(tenantId, (guarded) => guarded.rpc("known", {}));`,
    'withOperation(async ({ sessionClient }) => sessionClient.rpc("start_import", {}));',
    'withOperation(async ({ sessionClient: db }) => db.rpc("start_import", {}));',
    'withOperation(async (context) => context.sessionClient.rpc("start_import", {}));',
    'const run = (client: JobClient) => client.rpc("run_import_step", {});',
  ])("accepts %s", (text) => {
    expect(fileProblems(DOMAIN_FILE, text, ["known"])).toEqual([]);
  });

  it.each([
    [
      "withOperation(async ({ supabaseAdmin }) => use(supabaseAdmin));",
      "supabaseAdmin",
    ],
    [
      "withOperation(async ({ supabaseAdmin: db }) => use(db));",
      "supabaseAdmin",
    ],
    [
      "withOperation(async (context) => use(context.supabaseAdmin));",
      "supabaseAdmin",
    ],
    ["withOperation(async ({ audit, ...rest }) => use(rest));", "rest"],
    ["withOperation(async (context) => use(context));", "on whole"],
    ["withOperation(async (context) => use({ ...context }));", "on whole"],
    [
      'withOperation(async (context) => use(context["supabaseAdmin"]));',
      "on whole",
    ],
    ["withOperation(handler);", "cannot read"],
    [
      'import { requireWorkflowAdminClient } from "../../workflows/admin-client";\nrequireWorkflowAdminClient("x");',
      "workflow_admin_wrapper",
    ],
    [
      'import { getAdminClient as admin } from "@asym/database/supabase/admin";\nadmin();',
      "admin_client",
    ],
    [
      'withTenant(tenantId, (guarded) => guarded.rpc("start_import", {}));',
      "takes no new name",
    ],
    [
      `${TENANT_ALIAS}run(tenantId, (guarded) => guarded.rpc("start_import", {}));`,
      "takes no new name",
    ],
    [
      'import { withOperation as run } from "../../shared/with-operation";\nrun(async ({ supabaseAdmin }) => use(supabaseAdmin));',
      "supabaseAdmin",
    ],
    [
      "withTenant(tenantId, (guarded) => guarded.rpc(name, {}));",
      "takes no new name",
    ],
    ["withTenant(tenantId, run);", "cannot read"],
    [
      'withOperation(async ({ auth }) => client.rpc("start_import", auth));',
      "not on sessionClient",
    ],
    [
      'withOperation(async (context) => context.db.rpc("start_import", {}));',
      "not on sessionClient",
    ],
  ])("refuses %s", (text, problem) => {
    expect(fileProblems(DOMAIN_FILE, text, ["known"]).join("\n")).toContain(
      problem,
    );
  });
});

describe("#2546 state rules", () => {
  const rule = (change: Record<string, string[]> = {}) =>
    JSON.stringify({
      states: ["draft", "importing", "needs_attention", "done"],
      forward: [
        "draft>importing",
        "importing>needs_attention",
        "importing>done",
      ],
      terminal: ["done"],
      exceptions: ["needs_attention>importing"],
      ...change,
    });

  it("accepts a forward rule with one exception edge", () => {
    expect(stateRuleProblems(rule())).toEqual([]);
  });

  it.each([
    ["a backward move declared forward", { forward: ["importing>draft"] }],
    ["a forward move declared as an exception", { exceptions: ["draft>done"] }],
    ["an undeclared state", { forward: ["draft>gone"] }],
    [
      "a terminal state with a move",
      { exceptions: ["needs_attention>importing", "done>importing"] },
    ],
    ["a state left without a move and not terminal", { exceptions: [] }],
    ["a misspelled part", { exception: [] }],
    ["no terminal state", { terminal: [] }],
  ])("refuses %s", (_label, change) => {
    expect(stateRuleProblems(rule(change))).not.toEqual([]);
  });

  it("refuses text that is not JSON", () => {
    expect(stateRuleProblems("draft>done")).toEqual([
      "the state rule is not JSON",
    ]);
  });
});

describe("#2546 CI", () => {
  it("runs the real-database suite in the integration job", () => {
    expect.hasAssertions();
    expectRealstackStep("Verify tenant isolation (real stack)", [REALSTACK], {
      TENANT_GUARD_IT_ADMIN_DATABASE_URL: `\${{ env.DATABASE_URL }}`,
    });
  });
});
