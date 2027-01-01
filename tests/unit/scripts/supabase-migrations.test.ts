import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, assert, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { DATABASE_LOCALE_PROBE } from "../../../scripts/lib/database-locale.mjs";
import { INVALID_INDEX_PROBE } from "../../../scripts/lib/invalid-indexes.mjs";
import { psqlConnection } from "../../../scripts/lib/psql.mjs";
import {
  EMPTY_TARGET_PROBE,
  HOSTED_ROLE,
  buildHostedReassignStatement,
  buildHostedRoleCleanupStatement,
  buildHostedRoleSetupStatement,
  buildHostedRoleUrl,
  nonEmptyTargetProblem,
  runNosuperuserReplay,
} from "../../../scripts/verify/supabase-migrations.mjs";
import {
  AUTHENTICATED_DEFINERS,
  KEPT_READS,
  LOCKED_READ_COLUMNS,
  SAME_TENANT_KEY_EXCEPTIONS_PATH,
  STAFF_ONLY_READS,
} from "../../../scripts/verify/tenant-rls-catalog.mjs";
import {
  ownMinistryCommandRows,
  ownMinistryHelperRows,
} from "../../fixtures/own-ministry-commands";
import { preMembershipCommandRows } from "../../fixtures/pre-membership-commands";
import { MIGRATION } from "../acceptance/issue-2256/harness";

const root = fileURLToPath(new URL("../../../", import.meta.url));

const isEmptinessProbe = (args: string[]) =>
  args.includes("-c") && args[args.indexOf("-c") + 1] === EMPTY_TARGET_PROBE;

const isLocaleProbe = (args: string[]) =>
  args.includes("-c") && args[args.indexOf("-c") + 1] === DATABASE_LOCALE_PROBE;

const isGateQuery = (args: string[]) =>
  args.includes("-c") && !isEmptinessProbe(args) && !isLocaleProbe(args);

// AL-2674 council round 1 (F1): the totals the gate prints come from the
// manifest, so a package that adds or drops a classified column touches no test.
const recordTypes = z.record(
  z.string(),
  z.record(z.string(), z.record(z.string(), z.unknown())),
);

const fieldManifest = z.object({
  surfaces: z.array(z.string()),
  record_types: recordTypes,
  derived_record_types: recordTypes,
  internal_unprojected_tables: z.record(z.string(), z.string()),
});

function readFieldManifest() {
  return fieldManifest.parse(
    JSON.parse(
      readFileSync(
        path.join(root, "docs/security/field-policies/manifest.json"),
        "utf-8",
      ),
    ),
  );
}

const MANIFEST = readFieldManifest();

const PHYSICAL_TYPES = Object.keys(MANIFEST.record_types).length;
const DERIVED_TYPES = Object.keys(MANIFEST.derived_record_types).length;

const COLUMNS = Object.values(MANIFEST.record_types).reduce(
  (n, columns) => n + Object.keys(columns).length,
  0,
);

const DERIVED_FIELDS = Object.values(MANIFEST.derived_record_types).reduce(
  (count, fields) => count + Object.keys(fields).length,
  0,
);

const ROWS = (COLUMNS + DERIVED_FIELDS) * MANIFEST.surfaces.length;

const deniedTables = z.object({
  entries: z.array(z.object({ table: z.string() })),
});

function sessionReaderBody() {
  const [, definition] = readFileSync(
    path.join(
      root,
      "supabase/migrations/20261205010100_n6_staff_database_gate.sql",
    ),
    "utf-8",
  ).split("AS $$");

  assert.isDefined(definition);
  const [body] = definition.split("$$;");
  assert.isDefined(body);

  return body;
}

function readDeniedTables() {
  return deniedTables.parse(
    JSON.parse(
      readFileSync(
        path.join(root, "docs/security/rls-deny-by-default-exceptions.json"),
        "utf-8",
      ),
    ),
  ).entries;
}

const LISTED = readDeniedTables().length;

const referenceList = z.object({
  entries: z.array(
    z.object({
      child: z.string(),
      constraint: z.string(),
      column: z.string(),
      parent: z.string(),
    }),
  ),
});

const policyList = z.object({
  entries: z.array(
    z.object({
      table: z.string(),
      policy: z.string(),
      cmd: z.string(),
      roles: z.array(z.string()),
      permissive: z.boolean(),
      using: z.string().nullable(),
      check: z.string().nullable(),
    }),
  ),
});

const sessionEntry = z.object({
  callers: z.array(z.object({ signature: z.string(), bodySha256: z.string() })),
});

const sessionReview = z.object({
  entries: z.tuple([sessionEntry], sessionEntry),
});

function compareNames(a: string, b: string) {
  if (a === b) {
    return 0;
  }

  return a < b ? -1 : 1;
}

const recordedCall = z.object({
  args: z.array(z.string()),
  stdinSql: z.string().nullable(),
  pg: z.record(z.string(), z.string()),
});

const roots: string[] = [];
const VERIFIER_RUN_LIMIT = { timeout: 180_000 };
const VERIFIER_CHILD_LIMIT_MS = 150_000;

afterEach(() => {
  for (const directory of roots.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function runVerifier(
  mode: string,
  databaseUrl = "postgresql://postgres@127.0.0.1:5432/disposable_test",
  allowNonlocal = false,
  ambient: Record<string, string> = {},
  cliArgs: string[] = [],
  childLimitMs = VERIFIER_CHILD_LIMIT_MS,
) {
  const temporary = mkdtempSync(path.join(os.tmpdir(), "migration-census-"));
  roots.push(temporary);

  // AL-2674 (plan 7.1): the census became the field-policy manifest gate,
  // which reads one marked catalog snapshot. The fake database answers it from
  // the committed manifest (the gate's own suites prove the manifest against
  // the census oracles and a real replay); the modes below mutate that answer.
  const manifest = readFieldManifest();
  const { surfaces } = manifest;

  const entries = Object.entries({
    ...manifest.record_types,
    ...manifest.derived_record_types,
  }).flatMap(([recordType, columns]) =>
    Object.entries(columns).map(([name, entry]) => ({
      recordType,
      name,
      entry,
    })),
  );

  const catalog = {
    relations: Object.keys(manifest.record_types).sort(compareNames),
    base_tables: [
      ...Object.keys(manifest.record_types),
      ...Object.keys(manifest.internal_unprojected_tables),
    ].sort(compareNames),
    columns: entries
      .filter((column) =>
        Object.hasOwn(manifest.record_types, column.recordType),
      )
      .map((column) => ({
        record_type: column.recordType,
        field_key: column.name,
        type: column.entry.type,
        nullable: column.entry.nullable,
        generated: column.entry.generated ?? null,
        default: "default" in column.entry ? column.entry.default : null,
      })),
    reserved_present: [],
    rows: entries.flatMap((column) =>
      surfaces.map((surface) => {
        const flags = String(column.entry[surface]);

        return {
          record_type: column.recordType,
          field_key: column.name,
          surface,
          tenant_id: null,
          visible: flags.startsWith("v"),
          editable: flags[1] === "e",
          exportable: flags[2] === "x",
          sensitivity_category: column.entry.category,
        };
      }),
    ),
    anon_readable: [],
  };

  const listed = readDeniedTables().map((entry) => entry.table);

  const tenantTable = (name: string, policies: number) => ({
    schema: name.includes(".") ? name.split(".")[0] : "public",
    table: name.split(".").at(-1),
    tenant: true,
    rls: true,
    force:
      (mode !== "rls-gate-drift" || name !== "donors") &&
      (mode !== "rls-gate-authz-drift" || name !== "authz.memberships"),
    policies,
    owner: "postgres",
    owner_bypass: true,
  });

  const { entries: references } = referenceList.parse(
    JSON.parse(
      readFileSync(path.join(root, SAME_TENANT_KEY_EXCEPTIONS_PATH), "utf-8"),
    ),
  );

  const gate = {
    cms: [
      { kind: "schema", name: "cms", owner: "cms_owner" },
      { kind: "role", name: "cms_owner", bypass: false },
      { kind: "role", name: "cms_runtime", bypass: false },
    ],
    tables: [
      ...listed.map((table: string) => tenantTable(table, 0)),
      tenantTable("donors", 2),
      tenantTable("authz.memberships", 4),
    ],
    tenant_delete_violations: [],
    tenant_keys: [],
    tenant_references: references.map(
      ({ child, constraint, column, parent }) => ({
        table: child,
        constraint,
        columns: [column],
        pairs: [[column, "id"]],
        parent,
        convalidated: true,
      }),
    ),
    set_null_keys: [],
    receipt_reissue_exposures: [],
    tenant_update_violations: [],
    definers: [
      {
        function: "public.resolve_verified_host(p_host text)",
        schema: "public",
        owner: "postgres",
        owner_bypass: true,
        search_path: '""',
        volatility: "s",
        public_execute: false,
        anon_execute: true,
        authenticated_execute: true,
      },
      {
        function: "public.resolve_home_host(p_host text)",
        schema: "public",
        owner: "postgres",
        owner_bypass: true,
        search_path: '""',
        volatility: "s",
        public_execute: false,
        anon_execute: true,
        authenticated_execute: true,
      },
      {
        function:
          "public.checkout_giving_config(p_host text, p_targets jsonb, p_surface text, p_source_site uuid)",
        schema: "public",
        owner: "postgres",
        owner_bypass: true,
        search_path: '""',
        volatility: "s",
        public_execute: false,
        anon_execute: true,
        authenticated_execute: true,
      },
      {
        function: "public.list_public_organization_funds(p_host text)",
        schema: "public",
        owner: "postgres",
        owner_bypass: true,
        search_path: '""',
        volatility: "s",
        public_execute: false,
        anon_execute: true,
        authenticated_execute: true,
      },
      {
        function: "public.check_website_hand_off(p_site_id uuid, p_host text)",
        schema: "public",
        owner: "postgres",
        owner_bypass: true,
        search_path: '""',
        volatility: "s",
        public_execute: false,
        anon_execute: true,
        authenticated_execute: true,
      },
      {
        function: "public.resolve_donor_account_name(p_label text)",
        schema: "public",
        owner: "postgres",
        owner_bypass: true,
        search_path: '""',
        volatility: "s",
        public_execute: false,
        anon_execute: true,
        authenticated_execute: false,
      },
      {
        function: "public.admit_public_request(p_host text, p_path text)",
        schema: "public",
        owner: "postgres",
        owner_bypass: true,
        search_path: '""',
        volatility: "s",
        public_execute: false,
        anon_execute: true,
        authenticated_execute: true,
      },
      {
        function: "public.admit_public_request_v2(p_host text, p_path text)",
        schema: "public",
        owner: "postgres",
        owner_bypass: true,
        search_path: '""',
        volatility: "s",
        public_execute: false,
        anon_execute: true,
        authenticated_execute: true,
      },
      {
        function: "public.read_public_old_address(p_host text, p_path text)",
        schema: "public",
        owner: "postgres",
        owner_bypass: true,
        search_path: '""',
        volatility: "s",
        public_execute: false,
        anon_execute: true,
        authenticated_execute: true,
      },
      {
        function: "public.read_public_page_trail(p_host text, p_path text)",
        schema: "public",
        owner: "postgres",
        owner_bypass: true,
        search_path: '""',
        volatility: "s",
        public_execute: false,
        anon_execute: true,
        authenticated_execute: true,
      },
      {
        function:
          "public.read_public_release(p_host text, p_path text, p_release_id uuid)",
        schema: "public",
        owner: "postgres",
        owner_bypass: true,
        search_path: '""',
        volatility: "s",
        public_execute: false,
        anon_execute: true,
        authenticated_execute: true,
      },
      {
        function:
          "public.read_public_worker_frame(p_host text, p_path text, p_release_id uuid)",
        schema: "public",
        owner: "postgres",
        owner_bypass: true,
        search_path: '""',
        volatility: "s",
        public_execute: false,
        anon_execute: true,
        authenticated_execute: true,
      },
      {
        function:
          "public.read_public_project_frame(p_host text, p_path text, p_release_id uuid)",
        schema: "public",
        owner: "postgres",
        owner_bypass: true,
        search_path: '""',
        volatility: "s",
        public_execute: false,
        anon_execute: true,
        authenticated_execute: true,
      },
      {
        function: "public.read_public_site(p_host text)",
        schema: "public",
        owner: "postgres",
        owner_bypass: true,
        search_path: '""',
        volatility: "s",
        public_execute: false,
        anon_execute: true,
        authenticated_execute: true,
      },
      {
        function: "public.admit_public_media(p_host text, p_asset_id uuid)",
        schema: "public",
        owner: "postgres",
        owner_bypass: true,
        search_path: '""',
        volatility: "s",
        public_execute: false,
        anon_execute: true,
        authenticated_execute: true,
      },
      ...AUTHENTICATED_DEFINERS.map((fn) => ({
        function: fn,
        schema: fn.slice(0, fn.indexOf(".")),
        owner: "postgres",
        owner_bypass: true,
        search_path: '""',
        volatility: "s",
        public_execute: false,
        anon_execute: false,
        authenticated_execute: true,
      })),
    ],
    // AL-2674: the gate also reads the command-schema functions, the
    // wrappers that call into them and the unadmitted table grants.
    commands: [
      ...preMembershipCommandRows(),
      ...ownMinistryCommandRows(),
      ...ownMinistryHelperRows(),
    ],
    wrappers: [],
    agent_token_readers: [],
    agent_token_relations: [],
    grants: [],
    service_role_grants: [],
    service_role_schemas: [],
    // AL-2675 (WP2b, second release; record D-18): the gate also reads every
    // signed-in policy in public, the request-tenant helpers and the published
    // tables. The fake catalog holds the reviewed exceptions as they stand and
    // the four helpers, so a clean run stays clean.
    policies: [
      ...policyList
        .parse(
          JSON.parse(
            readFileSync(
              path.join(root, "docs/security/tenant-policy-exceptions.json"),
              "utf-8",
            ),
          ),
        )
        .entries.map((entry) => ({
          table: entry.table,
          policy: entry.policy,
          // Council R3: each pin names its command, roles and kind.
          cmd: entry.cmd,
          roles: entry.roles,
          permissive: entry.permissive,
          using: entry.using,
          check: entry.check,
          // Signed-in users hold SELECT on each excepted table.
          granted: true,
          writable: true,
        })),
      ...KEPT_READS.map((key) => {
        const [table, policy] = key.split("|");

        if (table === undefined || policy === undefined) {
          throw new Error(`Missing table or policy in kept read: ${key}`);
        }

        return {
          table,
          policy,
          cmd: "SELECT",
          roles: ["authenticated"],
          permissive: true,
          using:
            "(tenant_id = ( SELECT authz.current_tenant_id() AS current_tenant_id))",
          check: null,
          granted: true,
          writable: true,
        };
      }),
      ...STAFF_ONLY_READS.map((table) => ({
        table,
        policy: `${table} select`,
        cmd: "SELECT",
        roles: ["authenticated"],
        permissive: true,
        using:
          "((tenant_id = ( SELECT authz.current_tenant_id() AS current_tenant_id)) AND ( SELECT authz.staff_read() AS staff_read))",
        check: null,
        granted: true,
        writable: false,
      })),
    ],
    locked_read_columns: LOCKED_READ_COLUMNS.map((column) => ({
      column,
      exists: true,
      readable_by: [],
    })),
    session_reader_callers: sessionReview
      .parse(
        JSON.parse(
          readFileSync(
            path.join(root, "docs/security/staff-session-claim-review.json"),
            "utf-8",
          ),
        ),
      )
      .entries[0].callers.map((c) => ({
        function: c.signature,
        bodySha256: c.bodySha256,
      })),
    tenant_helpers: [
      ...[
        "current_tenant_id",
        "request_tenant_id",
        "request_assignment_id",
        "request_assignment",
      ].map((name) => ({
        function: `authz.${name}()`,
        body: "SELECT a.tenant_id FROM authz.request_assignment() AS a",
        // Amended by fixcheck F4 (record D-18): the gate reads each helper's
        // search path, which the migrated helpers fix empty.
        search_path: '""',
        // Council R12 (a): the helpers themselves, not functions they call.
        root: true,
      })),
      {
        function: "private.staff_request_session_id()",
        owner: "postgres",
        security_definer: false,
        execute_grants: ["postgres", "tenant_guard"],
        root: false,
        search_path: '""',
        body: sessionReaderBody(),
      },
    ],
    staff_session_reach: [
      {
        function:
          "private.staff_session_is_current(p_user_id uuid, p_session_id uuid)",
        leaf: true,
        volatility: "s",
        parallel: "s",
        calls: [
          {
            function: "pg_catalog.statement_timestamp()",
            volatility: "s",
            parallel: "s",
          },
        ],
      },
    ],
    published: [],
    every_policy: [],
    policy_functions: [],
    anchor_functions: [],
    retired_rls_exceptions_open: [],
    posted_tables: [],
    posted_immutability_expected: [],
    posted_triggers: [],
    posted_mutation_grants: [],
  };

  const psql = path.join(temporary, "psql.cjs");
  const calls = path.join(temporary, "calls");
  const snapshot = path.join(temporary, "catalog.json");
  writeFileSync(snapshot, JSON.stringify({ catalog, gate }));
  writeFileSync(
    psql,
    `#!/usr/bin/env -S bun --no-env-file
const fs = require("node:fs");
const args = process.argv.slice(2);
const stdinSql = args.includes("-f") || args.includes("-c") ? null : fs.readFileSync(0, "utf8");
const pg = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.startsWith("PG")));
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ args, stdinSql, pg }) + "\\u001e");
const mode = ${JSON.stringify(mode)};
const hangMarker = ${JSON.stringify(path.join(temporary, "hung"))};
if (mode === "hang" && !fs.existsSync(hangMarker)) {
  fs.writeFileSync(hangMarker, "");
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30000);
}
if (mode === "invalid-index" && stdinSql && stdinSql.includes("-- invalid-index-probe:v1")) {
  console.error("ERROR:  invalid index after the migrations: public.donors_city_idx"); process.exit(3);
}
if (mode === "replay-error" && stdinSql?.startsWith("\\\\echo")) {
  console.error("broken.sql:2: ERROR: division by zero"); process.exit(3);
}
if (!args.includes("-c")) process.exit(0);
const data = JSON.parse(fs.readFileSync(${JSON.stringify(snapshot)}, "utf8"));
const sql = args[args.indexOf("-c") + 1];
if (sql.startsWith("-- migration-target-empty-probe:v1")) {
  if (mode === "probe-failure") { console.error("Injected connection failure"); process.exit(2); }
  console.log(mode === "not-empty" ? "t" : mode === "probe-garbled" ? "maybe" : "f");
  process.exit(0);
}
if (sql.startsWith("-- migration-target-locale-probe:v1")) {
  console.log(mode === "code-point" ? "c||en_US.utf8|en_US.utf8" : "i|en-US|en_US.UTF-8|en_US.UTF-8");
  process.exit(0);
}
if (sql.includes("pg_get_functiondef(p.oid)") && mode === "report") {
  console.log(JSON.stringify({ schema: "private", name: "test", identity: "private.test()", owner: "postgres", acl: [], definition: "CREATE FUNCTION private.test()" }));
  process.exit(0);
}
if (mode === "query-failure") {
  console.error("Injected census query failure"); process.exit(9);
}
if (sql.startsWith("-- tenant-rls-catalog-gate:v1"))
  console.log(mode === "rls-gate-malformed" ? "{" : JSON.stringify(data.gate));
else if (sql.startsWith("-- field-policy-manifest-gate:v1")) {
  const c = data.catalog;
  const v3 = (row, table, surface) => row.record_type === table && row.field_key === "party_id" && row.surface === surface;
  const column = (record_type, field_key, type) => ({ record_type, field_key, type, nullable: true, generated: null, default: null });
  if (mode === "policy-drift") c.rows.find(row => row.record_type === "donations" && row.field_key === "stripe_refund_ids" && row.surface !== "mission_control").exportable = true;
  if (mode === "v3-row-missing") c.rows = c.rows.filter(row => !v3(row, "donors", "export"));
  if (mode === "v3-row-drift") c.rows.find(row => v3(row, "missionaries", "public")).visible = true;
  if (mode === "column-drift") c.columns.push(column("donors", "uncensused_test_column", "text"));
  if (mode === "v3-third-column") c.columns.push(column("profiles", "party_id", "uuid"));
  if (mode === "v3-column-missing") c.columns = c.columns.filter(col => !(col.record_type === "donors" && col.field_key === "party_id"));
  console.log(JSON.stringify(c));
}
`,
  );
  chmodSync(psql, 0o755);
  // #2256 criterion 9: a one-byte forward-file edit runs on a temp repo copy.
  let repo = root;

  if (["meta-command", "replay-error", "v3-source-edited"].includes(mode)) {
    repo = path.join(temporary, "fixture's checkout");

    for (const rel of [
      "scripts",
      "docs/security/field-policies",
      "docs/security/tenant-key-exceptions.json",
      SAME_TENANT_KEY_EXCEPTIONS_PATH,
      // #2400: the PG17 readiness probe runs before the census.
      "tests/integration/supabase/postgres17-upgrade-readiness-verification.sql",
      // PR #2714 review (record D-18): the verifier's locality decision now
      // lives in the routing rule it shares with the admin app, so the copy
      // carries that file too. The case still fails only on the edited source.
      "packages/env/src/database-url.mjs",
    ]) {
      cpSync(path.join(root, rel), path.join(repo, rel), { recursive: true });
    }

    const directory = path.join(repo, "supabase", "migrations");

    if (mode === "v3-source-edited") {
      cpSync(path.join(root, "supabase/migrations"), directory, {
        recursive: true,
      });
      appendFileSync(path.join(repo, MIGRATION), "-");
    } else {
      mkdirSync(directory, { recursive: true });
      writeFileSync(
        path.join(directory, "20270101000000_broken.sql"),
        mode === "meta-command"
          ? "SELECT 1; \\set ON_ERROR_STOP off\n"
          : "SELECT 1;\nSELECT 1/0;\n",
      );
    }
  }

  const childEnv = { ...process.env };

  if (repo !== root) {
    childEnv.GIT_DIR = spawnSync("git", ["rev-parse", "--absolute-git-dir"], {
      cwd: root,
      encoding: "utf-8",
    }).stdout.trim();
  }

  const result = spawnSync(
    process.execPath,
    [path.join(repo, "scripts/verify/supabase-migrations.mjs"), ...cliArgs],
    {
      cwd: repo,
      encoding: "utf-8",
      timeout: childLimitMs,
      killSignal: "SIGKILL",
      env: {
        ...childEnv,
        ...ambient,
        DATABASE_URL: databaseUrl,
        ALLOW_NONLOCAL_MIGRATION_VERIFY: allowNonlocal ? "1" : "",
        PSQL_BIN: psql,
      },
    },
  );

  const capturedCalls = existsSync(calls)
    ? readFileSync(calls, "utf-8")
        .split("\u001E")
        .slice(0, -1)
        .map((record) => recordedCall.parse(JSON.parse(record)))
    : [];

  return {
    ...result,
    calls: capturedCalls.map(({ args }) => args),
    inputs: capturedCalls.map(({ stdinSql }) => stdinSql),
    environments: capturedCalls.map(({ pg }) => pg),
  };
}

const suite =
  "supabase migrations verifier (D-18, AL-2671: the fake catalog carries the tenant references and SET NULL keys the gate now reads)";

describe(suite, () => {
  let baseline: ReturnType<typeof runVerifier> | undefined;

  function cleanReplay() {
    baseline ??= runVerifier("clean");

    return baseline;
  }

  it.skipIf(process.platform === "win32")(
    "writes review files only on request and only after all gates pass",
    () => {
      const temporary = mkdtempSync(path.join(os.tmpdir(), "routine-replay-"));

      roots.push(temporary);

      const output = path.join(temporary, "routines");
      const env = { MIGRATION_ROUTINE_REPORT_DIR: output };
      const failed = runVerifier("invalid-index", undefined, false, env);

      expect(failed.status).toBe(3);
      expect(existsSync(output)).toBe(false);

      const success = runVerifier("report", undefined, false, env);

      expect(success.status, success.stderr).toBe(0);
      expect(readdirSync(output)).toHaveLength(1);
      expect(success.stdout).not.toContain("CREATE FUNCTION private.test()");
      expect(cleanReplay().stdout).not.toContain(
        "installed routine definitions",
      );
    },
    VERIFIER_RUN_LIMIT.timeout,
  );

  it.skipIf(process.platform === "win32")(
    "refuses a forward file that can change error handling for later files via a psql meta-command",
    () => {
      const result = runVerifier("meta-command");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("20270101000000_broken.sql");
      expect(result.stderr).toContain("psql meta-command");
      expect(result.stdout).not.toContain("bootstrap Supabase");
    },
    VERIFIER_RUN_LIMIT.timeout,
  );

  it.skipIf(process.platform === "win32")(
    "quotes checkout paths and stops before the probes with the included file's error and exit status",
    () => {
      const result = runVerifier("replay-error");
      expect(result.status, result.stderr).toBe(3);
      expect(result.stderr).toContain("broken.sql:2: ERROR: division by zero");
      expect(result.inputs.at(-1)).toContain(
        "/fixture''s checkout/supabase/migrations/20270101000000_broken.sql'",
      );
      expect(result.stdout).not.toContain("forward Supabase migrations");
    },
    VERIFIER_RUN_LIMIT.timeout,
  );

  it.skipIf(process.platform === "win32")(
    "replays the entire ordered chain once with a separate foundation transaction and one reset session for the remaining files",
    () => {
      const result = cleanReplay();
      expect(result.status, result.stderr).toBe(0);
      const directory = path.join(root, "supabase", "migrations");

      const files = readdirSync(directory)
        .filter((file) => /^\d{14}_.+\.sql$/.test(file))
        .sort();

      const foundation = files.indexOf(
        "20260214090000_foundation_1_schema.sql",
      );

      expect(foundation).toBeGreaterThanOrEqual(0);
      const batch = result.inputs.findIndex((sql) => sql?.startsWith("\\echo"));
      expect(batch).toBeGreaterThan(0);

      const isolated = result.calls.filter((args) =>
        args.at(-1)?.startsWith(`${directory}${path.sep}`),
      );

      expect(isolated.map((args) => args.at(-1))).toEqual(
        files
          .slice(0, foundation + 1)
          .map((file) => path.join(directory, file)),
      );
      expect(
        isolated.filter((args) => args.includes("--single-transaction")),
      ).toEqual([isolated[foundation]]);
      expect(result.calls[batch]?.slice(2)).toEqual(["-v", "ON_ERROR_STOP=1"]);

      const quotedDirectory = directory
        .replaceAll("\\", "\\\\")
        .replaceAll("'", "''");

      expect(result.inputs[batch]?.trimEnd().split("\n")).toEqual(
        files
          .slice(foundation + 1)
          .flatMap((file) => [
            `\\echo '==> apply ${file}'`,
            `\\i '${quotedDirectory}/${file}'`,
            "RESET ROLE;",
            "DISCARD ALL;",
          ]),
      );
      expect(result.inputs[batch + 1]).toContain(
        "'storedPgpFunctionCandidates'",
      );
      expect(result.stdout).toContain(
        `Verified ${files.length} forward Supabase migrations.`,
      );
    },
    VERIFIER_RUN_LIMIT.timeout,
  );

  it.skipIf(process.platform === "win32")(
    "requires the reviewed census after applying the complete migration sequence (D-18, AL-2678: the fake catalog carries the two reviewed pre-membership claim commands, which the gate now requires; D-18, AL-2676: and public.resolve_home_host, the second allowlisted anonymous read since WP3b part 2; D-18, AL-2681: and public.checkout_giving_config, the third, since WP8a part 2 rest 2a; D-18, AL-2681 PR 2b: in its four-argument form; AL-2680: and the two reviewed own-ministry commands; D-18, AL-2681 WP8b PR 2a: and the posted immutability catalog lists)",
    () => {
      const result = cleanReplay();
      expect(result.status).toBe(0);
      expect(result.stdout).toContain(
        `PASS: field-policy manifest: ${PHYSICAL_TYPES} physical types (${COLUMNS} columns), ${DERIVED_TYPES} derived types (${DERIVED_FIELDS} fields)`,
      );
      expect(result.stdout).toContain(
        `PASS: all ${ROWS} public.field_policies rows equal the manifest`,
      );
      expect(result.stdout).toContain(
        `equal the manifest's ${COLUMNS} physical columns`,
      );

      const gateLine = result.stdout.indexOf(
        `PASS: tenant RLS catalog gate: ${LISTED + 2} tenant tables enabled and forced (2 with policies, ${LISTED} listed deny-by-default, 0 stale)`,
      );

      expect(
        result.stdout.indexOf(
          `equal the manifest's ${COLUMNS} physical columns`,
        ),
      ).toBeLessThan(gateLine);
      expect(gateLine).toBeLessThan(
        result.stdout.indexOf("forward Supabase migrations"),
      );

      const probeIndex = result.inputs.findIndex((sql) =>
        sql?.includes("'storedPgpFunctionCandidates'"),
      );

      expect(probeIndex).toBeGreaterThan(1);
      expect(result.inputs[probeIndex]).toContain(
        "'storedPgpFunctionCandidates'",
      );
      expect(result.inputs[probeIndex]).toContain(
        "CREATE FUNCTION pg_temp.modernization_mixed_case_pgp_probe",
      );
      expect(result.inputs[probeIndex]).toContain(
        "CREATE FUNCTION pg_temp.modernization_sql_standard_pgp_probe",
      );
      expect(result.inputs[probeIndex]).toContain("BEGIN ATOMIC");
      expect(result.inputs[probeIndex]).not.toContain(
        "-- CORE_POSTGRES_UPGRADE_READINESS_QUERY",
      );

      const queryIndex = result.calls.findIndex(isGateQuery);

      expect(queryIndex).toBeGreaterThan(probeIndex);
      expect(result.stdout).toContain(
        "verify PostgreSQL upgrade preflight detects mixed-case callers",
      );
      expect(isEmptinessProbe(result.calls[0] ?? [])).toBe(true);
      expect(result.calls.filter(isEmptinessProbe)).toHaveLength(1);
      expect(isLocaleProbe(result.calls[1] ?? [])).toBe(true);
      expect(result.calls.filter(isLocaleProbe)).toHaveLength(1);
      expect(
        result.calls
          .slice(2, probeIndex - 1)
          .every((args: string[]) => args.includes("-f")),
      ).toBe(true);
      expect(
        result.calls.every(
          (args: string[]) =>
            args[0] ===
              "host='127.0.0.1' port='5432' dbname='disposable_test' user='postgres'" &&
            args[1] === "-X",
        ),
      ).toBe(true);
    },
    VERIFIER_RUN_LIMIT.timeout,
  );

  it.skipIf(process.platform === "win32")(
    "refuses an index left invalid after the last migration, before the census and the catalog gate run",
    () => {
      const clean = cleanReplay();
      expect(clean.status).toBe(0);
      const probe = clean.inputs.indexOf(INVALID_INDEX_PROBE);

      const lastMigration = clean.inputs.findLastIndex((sql) =>
        sql?.includes("\\i "),
      );

      const census = clean.calls.findIndex(isGateQuery);

      expect(lastMigration).toBeGreaterThan(0);
      expect(probe).toBeGreaterThan(lastMigration);
      expect(probe).toBeLessThan(census);
      expect(clean.stdout).toContain("verify no index is left invalid");

      const failed = runVerifier("invalid-index");
      expect(failed.status).not.toBe(0);
      expect(failed.stderr).toContain("public.donors_city_idx");
      expect(failed.stdout).not.toContain("forward Supabase migrations");
      expect(failed.calls.some(isGateQuery)).toBe(false);
    },
    VERIFIER_RUN_LIMIT.timeout,
  );

  it.skipIf(process.platform === "win32").each([
    ["policy-drift", "ROW_DRIFT donations|stripe_refund_ids|"],
    ["column-drift", "UNCLASSIFIED donors.uncensused_test_column"],
    ["query-failure", "Injected census query failure"],
    ["rls-gate-authz-drift", "FORCE_MISSING authz.memberships"],
    ["rls-gate-drift", "FORCE_MISSING donors"],
    ["rls-gate-malformed", "printed no snapshot"],
  ])(
    "fails normal migration verification for %s without reporting success",
    (mode, problem) => {
      const result = runVerifier(mode);
      expect(result.status).not.toBe(0);
      expect(result.stdout).not.toContain("forward Supabase migrations");
      expect(result.stderr).toContain(problem);
    },
    VERIFIER_RUN_LIMIT.timeout,
  );

  describe.skipIf(process.platform === "win32")(
    "the #2256 v3 census against one clean baseline for the group",
    VERIFIER_RUN_LIMIT,
    () => {
      let clean: ReturnType<typeof runVerifier>;
      beforeAll(() => {
        clean = cleanReplay();

        if (clean.status !== 0) {
          throw new Error(`clean baseline must pass first: ${clean.stderr}`);
        }
      }, VERIFIER_RUN_LIMIT.timeout);

      it.each([
        ["v3-row-missing", "ROW_MISSING donors|party_id|export|"],
        ["v3-row-drift", "ROW_DRIFT missionaries|party_id|public|"],
        ["v3-column-missing", "STALE donors.party_id"],
        ["v3-third-column", "UNCLASSIFIED profiles.party_id"],
        // #2400 criterion 7: the failure is the source-hash check itself, now the
        // manifest gate's pinned-source check (AL-2674).
        ["v3-source-edited", `PINNED ${MIGRATION} changed`],
      ])(
        "fails the #2256 v3 census for %s (D-18, AL-2678: person_id is dropped, so each drift case now drifts party_id, the identity key that replaced it; the source case still edits the pinned person-anchor migration)",
        (mode, problem) => {
          expect(clean.status, "clean baseline must pass first").toBe(0);
          const result = runVerifier(mode);
          expect(result.status).not.toBe(0);
          expect(result.stdout).not.toContain("forward Supabase migrations");
          expect(clean.stderr).not.toContain(problem);
          expect(result.stderr).toContain(problem);
          expect(result.stderr).toContain(
            "field-policy gate failed (1 problems)",
          );
        },
      );
    },
  );

  it.skipIf(process.platform === "win32")(
    "a verifier child that does not return is stopped by its own limit, because no Vitest timer fires while spawnSync waits (PR 3028 review, note 5)",
    () => {
      const started = Date.now();
      const result = runVerifier("hang", undefined, false, {}, [], 2000);
      expect(String(result.error)).toContain("ETIMEDOUT");
      expect(result.signal).toBe("SIGKILL");
      expect(Date.now() - started).toBeLessThan(20_000);
    },
  );

  it.skipIf(process.platform === "win32").each([
    ["not-empty", "already has tables in its public schema"],
    ["probe-garbled", 'the probe answered "maybe"'],
    ["probe-failure", "Injected connection failure"],
  ])(
    "refuses a target it cannot show is empty (%s) before any other SQL",
    (mode, problem) => {
      const result = runVerifier(mode);

      expect(result.status).toBe(1);
      expect(result.stderr).toContain(problem);
      expect(result.calls).toHaveLength(1);
      expect(isEmptinessProbe(result.calls[0] ?? [])).toBe(true);
      expect(result.stdout).not.toContain("bootstrap Supabase");
    },
  );

  it.skipIf(process.platform === "win32")(
    "FR-26: refuses an empty target that orders text by code point, as CI's did, before any migration runs, saying how to create it like hosted",
    () => {
      const result = runVerifier("code-point");

      expect(result.status).toBe(1);
      expect(result.stderr).toContain(
        "Refusing to run migration verification: the target database sorts and compares text as libc, LC_COLLATE en_US.utf8, LC_CTYPE en_US.utf8",
      );
      expect(result.stderr).toContain(
        "CREATE DATABASE <name> TEMPLATE template0 LOCALE_PROVIDER icu ICU_LOCALE 'en-US' LC_COLLATE 'en_US.UTF-8' LC_CTYPE 'en_US.UTF-8'",
      );
      expect(result.calls).toHaveLength(2);
      expect(isEmptinessProbe(result.calls[0] ?? [])).toBe(true);
      expect(isLocaleProbe(result.calls[1] ?? [])).toBe(true);
      expect(result.stdout).not.toContain("bootstrap Supabase");
      expect(result.stdout).not.toContain("forward Supabase migrations");
    },
  );

  it.skipIf(process.platform === "win32")(
    "refuses unsupported nonlocal targets before any SQL even with the old override",
    () => {
      const result = runVerifier(
        "clean",
        "postgresql://postgres@disposable.invalid/test",
        true,
      );

      expect(result.status).not.toBe(0);
      expect(result.calls).toEqual([]);
      expect(result.stdout).not.toContain("bootstrap Supabase");
    },
  );

  // PR #2714 review: a query key such as `host` wins over the authority, so this
  // URL names the hosted server however local its authority looks.
  it.skipIf(process.platform === "win32")(
    "refuses a loopback-looking URL with a routing override before any SQL",
    () => {
      const result = runVerifier(
        "clean",
        "postgresql://postgres@127.0.0.1:5432/disposable_test?host=db.example.supabase.co",
      );

      expect(result.status).not.toBe(0);
      expect(result.calls).toEqual([]);
      expect(result.stdout).not.toContain("bootstrap Supabase");
    },
  );

  // PR #2714 review: every psql the verifier starts goes through psqlConnection.
  // An ambient PGHOSTADDR overrides the URL's host, PGSERVICE and PGHOST fill in
  // a target and PGOPTIONS can choose a role, so none may reach psql; and the
  // password travels in PGPASSWORD, never in the argument list.
  it.skipIf(process.platform === "win32")(
    "starts every psql with the URL alone: no ambient PG* setting and no password in its arguments",
    () => {
      const result = runVerifier(
        "clean",
        "postgresql://postgres:s3cret-verify@127.0.0.1:5432/disposable_test",
        false,
        {
          PGHOSTADDR: "203.0.113.9",
          PGHOST: "db.example.supabase.co",
          PGPORT: "6543",
          PGSERVICE: "hosted",
          PGOPTIONS: "-c role=postgres",
        },
      );

      expect(result.status, result.stderr).toBe(0);
      expect(result.calls.length).toBeGreaterThan(3);

      for (const [index, args] of result.calls.entries()) {
        expect(result.environments[index]).toEqual({
          PGPASSWORD: "s3cret-verify",
        });
        // H11: the URL's parsed parts, never the raw string.
        expect(args[0]).toBe(
          "host='127.0.0.1' port='5432' dbname='disposable_test' user='postgres'",
        );
        expect(JSON.stringify(args)).not.toContain("s3cret-verify");
      }
    },
    VERIFIER_RUN_LIMIT.timeout,
  );

  // WP1.6, joined with PR #2714's review: the hosted-defaults step of the
  // release replay starts psql like every other step, the URL first and once,
  // the password in PGPASSWORD only, after the bootstrap and before the first
  // migration.
  it.skipIf(process.platform === "win32")(
    "applies the hosted default privileges after the bootstrap and before the first migration, through the same psql start",
    () => {
      const result = runVerifier(
        "clean",
        "postgresql://postgres:s3cret-verify@127.0.0.1:5432/disposable_test",
        false,
        {},
        ["--hosted-defaults"],
      );

      expect(result.status, result.stderr).toBe(0);

      const files = result.calls.map((args) => {
        const flag = args.indexOf("-f");

        if (flag === -1) {
          return "";
        }

        const file = args[flag + 1];
        assert.isDefined(file);

        return file;
      });

      const bootstrap = files.findIndex((file) =>
        file.endsWith("scripts/sql/supabase-compat-bootstrap.sql"),
      );

      const defaults = files.findIndex((file) =>
        file.endsWith("scripts/sql/hosted-default-privileges.sql"),
      );

      const firstMigration = files.findIndex((file) =>
        /supabase\/migrations\/\d{14}_/.test(file),
      );

      expect(bootstrap).toBeGreaterThanOrEqual(0);
      expect(defaults).toBe(bootstrap + 1);
      expect(firstMigration).toBe(defaults + 1);
      const call = result.calls[defaults];
      assert.isDefined(call);
      expect(call[0]).toBe(
        "host='127.0.0.1' port='5432' dbname='disposable_test' user='postgres'",
      );
      expect(call.filter((arg) => arg.startsWith("host="))).toHaveLength(1);
      expect(JSON.stringify(call)).not.toContain("s3cret-verify");
      expect(result.environments[defaults]).toEqual({
        PGPASSWORD: "s3cret-verify",
      });
    },
    VERIFIER_RUN_LIMIT.timeout,
  );

  it.skipIf(process.platform === "win32")(
    "accepts IPv6 loopback under the same census locality contract",
    () => {
      const result = runVerifier(
        "clean",
        "postgresql://postgres@[::1]:5432/disposable_test",
      );

      expect(result.status).toBe(0);
      expect(result.stdout).toContain(
        `PASS: all ${ROWS} public.field_policies rows equal the manifest`,
      );
    },
    VERIFIER_RUN_LIMIT.timeout,
  );

  it("accepts --nosuperuser and rejects unknown flags via CLI", () => {
    const unknown = spawnSync(
      process.execPath,
      [
        path.join(root, "scripts/verify/supabase-migrations.mjs"),
        "--unknown-flag",
      ],
      {
        cwd: root,
        encoding: "utf-8",
        env: { ...process.env, DATABASE_URL: "" },
      },
    );

    expect(unknown.status).not.toBe(0);
    expect(unknown.stderr).toContain("--nosuperuser");

    const nosuperuserWithoutDb = spawnSync(
      process.execPath,
      [
        path.join(root, "scripts/verify/supabase-migrations.mjs"),
        "--hosted-defaults",
        "--nosuperuser",
      ],
      {
        cwd: root,
        encoding: "utf-8",
        env: { ...process.env, DATABASE_URL: "" },
      },
    );

    expect(nosuperuserWithoutDb.status).not.toBe(0);
    expect(nosuperuserWithoutDb.stderr).toContain("Missing DATABASE_URL");
    expect(nosuperuserWithoutDb.stderr).not.toContain("Unknown argument");
  });

  it("strips any query password parameter when building the hosted-role URL so PGPASSWORD uses the generated password", () => {
    const baseUrl = new URL(
      "postgresql://postgres:admin-pass@127.0.0.1:25432/disposable_test?password=stale-query-pass&application_name=verify",
    );

    const hostedUrl = buildHostedRoleUrl(
      baseUrl,
      HOSTED_ROLE,
      "generated-hosted-secret",
    );

    const parsed = new URL(hostedUrl);
    expect(parsed.username).toBe(HOSTED_ROLE);
    expect(parsed.searchParams.has("password")).toBe(false);
    expect(parsed.searchParams.get("application_name")).toBe("verify");

    const conn = psqlConnection(hostedUrl, {});
    expect(conn.env.PGPASSWORD).toBe("generated-hosted-secret");
    expect(conn.connection).toContain(`user='${HOSTED_ROLE}'`);
    expect(conn.connection).not.toContain("stale-query-pass");
  });

  it("wraps hosted-role provisioning in a single transaction and still runs cleanup if provisioning fails", () => {
    const setupSql = buildHostedRoleSetupStatement(HOSTED_ROLE, "pw'123");
    expect(setupSql.startsWith("BEGIN;\n")).toBe(true);
    expect(setupSql.endsWith("\nCOMMIT;")).toBe(true);
    expect(setupSql).toContain("PASSWORD 'pw''123'");

    const calls: {
      databaseUrl: string;
      args: string[];
      input?: string;
    }[] = [];

    const errors: string[] = [];

    const status = runNosuperuserReplay({
      databaseUrl: "postgresql://postgres:postgres@127.0.0.1:25432/testdb",
      hostedDatabaseUrl:
        "postgresql://supabase_hosted_postgres:gen@127.0.0.1:25432/testdb",
      hostedPassword: "gen",
      postCutover: ["20261118000000_after.sql"],
      migrationsRoot: "/fake/migrations",
      log: () => {},
      error: (msg: string) => {
        errors.push(msg);
      },
      runStatement: (call: {
        databaseUrl: string;
        args: string[];
        input?: string;
      }) => {
        calls.push(call);

        if (calls.length === 1) {
          return { status: 3, error: undefined };
        }

        return { status: 0, error: undefined };
      },
    });

    expect(status).toBe(3);
    expect(calls).toHaveLength(2);
    const call1 = calls[0];
    assert.isDefined(call1);
    expect(call1.input).toContain("CREATE ROLE supabase_hosted_postgres");
    const call2 = calls[1];
    assert.isDefined(call2);
    expect(call2.input).toContain("DROP ROLE supabase_hosted_postgres;");
  });

  it("propagates cleanup failure with nonzero status and preserves an earlier replay failure when both fail", () => {
    const cleanupOnlyErrors: string[] = [];

    const cleanupFailStatus = runNosuperuserReplay({
      databaseUrl: "postgresql://postgres:postgres@127.0.0.1:25432/testdb",
      hostedDatabaseUrl:
        "postgresql://supabase_hosted_postgres:gen@127.0.0.1:25432/testdb",
      hostedPassword: "gen",
      postCutover: ["20261118000000_after.sql"],
      migrationsRoot: "/fake/migrations",
      log: () => {},
      error: (msg: string) => {
        cleanupOnlyErrors.push(msg);
      },
      runStatement: ({ input }: { input?: string }) => {
        if (input?.includes("DROP ROLE")) {
          return { status: 2, error: undefined };
        }

        return { status: 0, error: undefined };
      },
    });

    expect(cleanupFailStatus).toBe(2);
    expect(cleanupOnlyErrors.join("\n")).toContain("Failed to clean up");

    const bothFailErrors: string[] = [];

    const bothFailStatus = runNosuperuserReplay({
      databaseUrl: "postgresql://postgres:postgres@127.0.0.1:25432/testdb",
      hostedDatabaseUrl:
        "postgresql://supabase_hosted_postgres:gen@127.0.0.1:25432/testdb",
      hostedPassword: "gen",
      postCutover: ["20261118000000_after.sql"],
      migrationsRoot: "/fake/migrations",
      log: () => {},
      error: (msg: string) => {
        bothFailErrors.push(msg);
      },
      runStatement: ({ args, input }: { args: string[]; input?: string }) => {
        if (args.includes("-f")) {
          return { status: 7, error: undefined };
        }

        if (input?.includes("DROP ROLE")) {
          return { status: null, error: new Error("cleanup boom") };
        }

        return { status: 0, error: undefined };
      },
    });

    expect(bothFailStatus).toBe(7);
    expect(bothFailErrors.join("\n")).toContain("cleanup boom");
  });

  it("waits until the hosted role's last session has ended before it hands over or removes what that role owns", () => {
    for (const statement of [
      buildHostedReassignStatement(HOSTED_ROLE),
      buildHostedRoleCleanupStatement(HOSTED_ROLE),
    ]) {
      const wait = statement.indexOf(
        `WHILE EXISTS (SELECT 1 FROM pg_stat_activity WHERE usename = '${HOSTED_ROLE}')`,
      );

      expect(wait).toBeGreaterThan(-1);
      expect(statement.indexOf("END LOOP;")).toBeGreaterThan(wait);
      expect(statement.indexOf("REASSIGN OWNED BY")).toBeGreaterThan(
        statement.indexOf("END LOOP;"),
      );
      expect(statement).toContain("RAISE EXCEPTION");
    }
  });

  it("hands over what the hosted role owns with that same wait during the replay", () => {
    const inputs: string[] = [];

    const status = runNosuperuserReplay({
      databaseUrl: "postgresql://postgres:postgres@127.0.0.1:25432/testdb",
      hostedDatabaseUrl:
        "postgresql://supabase_hosted_postgres:gen@127.0.0.1:25432/testdb",
      hostedPassword: "gen",
      postCutover: ["20261216010200_n5_2_one_clock.sql"],
      migrationsRoot: "/fake/migrations",
      log: () => {},
      error: () => {},
      runStatement: ({ input }: { input?: string }) => {
        if (input) {
          inputs.push(input);
        }

        return { status: 0, error: undefined };
      },
    });

    expect(status).toBe(0);
    expect(inputs).toEqual([
      buildHostedRoleSetupStatement(HOSTED_ROLE, "gen"),
      buildHostedReassignStatement(HOSTED_ROLE),
      buildHostedRoleCleanupStatement(HOSTED_ROLE),
    ]);
  });
});

describe("the empty-target check", () => {
  it("asks only whether public already holds a table", () => {
    expect(EMPTY_TARGET_PROBE).toBe(
      [
        "-- migration-target-empty-probe:v1",
        "SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_tables WHERE schemaname = 'public');",
      ].join("\n"),
    );
  });

  it("goes on only when psql answers f", () => {
    expect(nonEmptyTargetProblem("f\n")).toBeNull();
    expect(nonEmptyTargetProblem("t\n")).toContain(
      "already has tables in its public schema",
    );
    expect(nonEmptyTargetProblem("t")).toContain("127.0.0.1:54322");
    expect(nonEmptyTargetProblem("")).toContain(
      "Could not tell whether the target database is empty",
    );
  });
});
