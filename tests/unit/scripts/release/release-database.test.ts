import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

import { assert, describe, expect, it, onTestFinished, vi } from "vitest";
import { z } from "zod";

import {
  CORE_SUFFIXES,
  donorAccountZone,
} from "../../../../packages/auth/core-names";
import { resolveCmsMigrationDatabaseUrl } from "../../../../scripts/cms/lib/migration-connection.mjs";
import { assertCmsMigrationTarget } from "../../../../scripts/cms/lib/migration-target.mjs";
import {
  readAppliedMigrations,
  readSupabaseLedger,
} from "../../../../scripts/release/lib/ledgers.mjs";
import { queryJson } from "../../../../scripts/release/lib/postgres.mjs";
import { listSourceMigrations } from "../../../../scripts/release/migration-heads.mjs";
import {
  ACCOUNT_ZONE_SUFFIXES,
  HOSTED_DEFAULT_PRIVILEGES,
  RELEASE_ENVIRONMENTS,
  ROLE_LOGIN_VERIFICATION,
  ReleaseStopError,
  SWEEP_RERUN,
  classifyLoginRefusal,
  gates,
  migrate,
  payloadMigrate,
  preflight,
  pinnedSupabaseCliVersion,
  readReleaseSettings,
  rebuild,
  recordHeads,
  requirePsqlForHostedRelease,
  runStep,
  repairSeededLoginPasswords,
  roleDatabaseUrl,
  splitPassword,
  setCmsRolePasswords,
  setEnvironmentMarker,
  sweepSitePresentations,
  withDatabaseCaFile,
  writeCoreSurfaceHosts,
} from "../../../../scripts/release/release-database.mjs";
import {
  FINGERPRINT_SQL,
  buildFingerprint,
} from "../../../../scripts/release/schema-fingerprint.mjs";
import { PRODUCTION_HOSTS } from "../../../../scripts/release/vercel-release.mjs";
import { readSeedExpectations } from "../../../../scripts/verify/seed-counts.mjs";

import type { CommandFixture } from "../support/spawn-fixture";
import { spawnFixture } from "../support/spawn-fixture";

const SEED_COUNTS: Record<string, number> = Object.fromEntries(
  Object.entries(readSeedExpectations()).map(([table, count]) => {
    const [schema, name] = table.split(".");

    return [`"${schema}"."${name}"`, count];
  }),
);

const ref = "abcdefghijklmnopqrst";
const databaseUrl = `postgresql://postgres.${ref}:pw@aws-0-us-east-1.pooler.supabase.com:5432/postgres?sslmode=verify-full`;

function isMigrationName(value: unknown): value is string {
  return typeof value === "string";
}

const listed = listSourceMigrations({ root: process.cwd() });

assert(
  listed.supabase.every(isMigrationName) &&
    listed.payload.every(isMigrationName),
  "the source migrations",
);

const source = { supabase: listed.supabase, payload: listed.payload };

function isSweptSite(
  value: unknown,
): value is { id: string; tenantId: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    "id" in value &&
    typeof value.id === "string" &&
    "tenantId" in value &&
    typeof value.tenantId === "string"
  );
}

function isJsonObject(value: unknown): value is object {
  return typeof value === "object" && value !== null;
}

function migrationAt(list: string[], index: number) {
  const name = list.at(index);
  assert.isDefined(name, `migration ${index} of ${list.length}`);

  return name;
}

const CA = "-----BEGIN CERTIFICATE-----\nfixture\n-----END CERTIFICATE-----";

/** Review M3: real certificates, for the steps that parse the CA. */
const fixture = (name: string) =>
  readFileSync(`tests/unit/scripts/release/fixtures/ca/${name}`, "utf-8");

const REAL_CA = fixture("ca.crt");

// The platform's default privileges, read from their one file (WP1.6).
const DEFAULTS_SQL = readFileSync(HOSTED_DEFAULT_PRIVILEGES, "utf-8");

function settings(environment: "production" | "preview" = "production") {
  return readReleaseSettings({
    RELEASE_ENVIRONMENT: environment,
    RELEASE_SUPABASE_PROJECT_REF: ref,
    RELEASE_DATABASE_URL: databaseUrl,
    RELEASE_CMS_OWNER_PASSWORD: "owner-password-fixture",
    RELEASE_CMS_RUNTIME_PASSWORD: passwords.RELEASE_CMS_RUNTIME_PASSWORD,
    RELEASE_DATABASE_SSL_CA: CA,
  });
}

describe("release settings", () => {
  it("keeps both login and query passwords off the CLI argument and out of a derived role's query", () => {
    const address =
      "postgres://unit:login-fixture@localhost/db?application_name=a%20b+c&password=query+fixture";

    expect(splitPassword(address)).toEqual({
      url: "postgres://unit@localhost/db?application_name=a%20b+c",
      password: "query+fixture",
    });
    expect(roleDatabaseUrl(address, "cms_owner", "role-fixture")).not.toMatch(
      /login-fixture|query\+fixture/,
    );
  });

  it("reports a refused local query before staging the hosted CA", async () => {
    await expect(
      runStep("preflight", {
        RELEASE_ENVIRONMENT: "preview",
        RELEASE_SUPABASE_PROJECT_REF: ref,
        RELEASE_ALLOW_LOOPBACK_DATABASE: "1",
        RELEASE_DATABASE_URL: "postgres://localhost/unit?unknown=1",
      }),
    ).rejects.toThrow(/query or shape is refused/);
  });

  it("derives the cms_owner login on the same pooler host from the job's connection", () => {
    const ownerUrl = settings().cmsOwnerDatabaseUrl;
    assert.isDefined(ownerUrl, "the cms_owner connection");
    const url = new URL(ownerUrl);
    expect(url.username).toBe(`cms_owner.${ref}`);
    expect(url.password).toBe("owner-password-fixture");
    expect(url.host).toBe("aws-0-us-east-1.pooler.supabase.com:5432");
    // Council round 2, A6a: Payload verifies the pooler against the
    // project's CA (node-postgres reads require as full verification against
    // Node's own store, which lacks Supabase's CA).
    expect(url.searchParams.get("sslmode")).toBe("verify-full");
    expect(
      roleDatabaseUrl(
        `postgresql://postgres:pw@db.${ref}.supabase.co:5432/postgres?sslmode=require`,
        "cms_runtime",
        "p@ss/word",
      ),
    ).toBe(
      `postgresql://cms_runtime:p%40ss%2Fword@db.${ref}.supabase.co:5432/postgres?sslmode=require`,
    );
  });
});

/** A fake target database answering the queries the release steps send. */
type FakeDatabase = {
  cmsNeverAccept: boolean;
  defaultsOpen: boolean;
  cmsRefusal: string | undefined;
  refusedRole?: string;
  defaultsFail: string | undefined;
  healthFunction: boolean;
  environment: string | null;
  supabase: string[];
  payload: string[];
  devMarker: boolean;
  heads: { supabase: string | null; payload: string | null };
  /** Logins the replacement leaves with a published password. */
  publishedLeft: number;
  /** Logins that carry a published password now (preflight reads it). */
  publishedLogins: number;
  /** The replacement's query fails with this message. */
  replacementFails: string | undefined;
  /**
   * CMS roles whose secret already logs in. By default none does, as on a
   * database the role migration has just made: the roles have no password,
   * so the step refuses the first login and sets one (WP1.6).
   */
  cmsLogins: string[];
  presentationsTable: boolean;
  presentations: { id: string; tenant: string }[];
  sites: { id: string; tenantId: string }[];
  coreSurfaceHostsTable: boolean;
  coreSurfaceHosts: SurfaceHostRow[];
  hostWriteLost: boolean;
  donorLogins: number | null;
  rescreenWithdrawn: unknown;
  rescreenFails: string | undefined;
};

type SurfaceHostRow = {
  surface: string;
  host: string;
  account_zone?: string | null;
};

function fakeDatabase(state: Partial<FakeDatabase>) {
  const db: FakeDatabase = {
    rescreenWithdrawn: 0,
    rescreenFails: undefined,
    presentationsTable: true,
    presentations: [],
    sites: [],
    coreSurfaceHostsTable: true,
    coreSurfaceHosts: [
      { surface: "donor_account", host: "give.asymmetric.al" },
      { surface: "missionary", host: "missionary.asymmetric.al" },
      { surface: "staff", host: "admin.asymmetric.al" },
    ],
    hostWriteLost: false,
    donorLogins: null,
    healthFunction: true,
    environment: "disposable",
    supabase: [...source.supabase],
    payload: [...source.payload],
    devMarker: false,
    publishedLeft: 0,
    publishedLogins: 0,
    replacementFails: undefined,
    defaultsFail: undefined,
    cmsLogins: [],
    cmsNeverAccept: false,
    defaultsOpen: false,
    cmsRefusal: undefined,
    heads: {
      supabase:
        state.environment === null ? null : migrationAt(source.supabase, -1),
      payload:
        state.environment === null ? null : migrationAt(source.payload, -1),
    },
    ...state,
  };

  const events: string[] = [];

  const query = vi.fn(
    ({
      sql,
      databaseUrl: connectionUrl,
    }: {
      sql: string;
      databaseUrl: string;
      variables?: Record<string, string>;
    }) => {
      if (sql.startsWith("SELECT count(*) FROM")) {
        return SEED_COUNTS[sql.slice("SELECT count(*) FROM ".length, -1)];
      }

      if (sql.includes("to_regprocedure")) {
        return { exists: db.healthFunction };
      }

      // Review K3: the read after a failed reset, and preflight's check.
      if (sql.includes("query_to_xml")) {
        return { marker: db.environment, open: db.defaultsOpen };
      }

      if (sql.includes("'open'") && sql.includes("pg_default_acl")) {
        return { open: db.defaultsOpen };
      }

      if (sql.includes("public.platform_health()::text")) {
        return {
          environment: db.environment,
          expected_heads: Object.fromEntries(
            Object.entries(db.heads).filter(([, head]) => head !== null),
          ),
        };
      }

      if (sql.includes("'supabase', to_regclass")) {
        return { supabase: true, payload: true };
      }

      if (
        sql.includes("to_regclass('supabase_migrations.schema_migrations')")
      ) {
        return true;
      }

      if (sql.includes("FROM supabase_migrations.schema_migrations")) {
        return db.supabase;
      }

      if (sql.includes("FROM cms.payload_migrations")) {
        return { names: db.payload, devMarker: db.devMarker };
      }

      if (sql.includes("FROM pg_roles")) {
        return ["cms_owner", "cms_runtime"];
      }

      if (sql.includes("UPDATE auth.users")) {
        events.push("seeded logins");

        if (db.replacementFails) {
          throw new Error(db.replacementFails);
        }

        db.publishedLogins = db.publishedLeft ?? 0;

        return { seeded_logins: 1, published: db.publishedLeft ?? 0 };
      }

      if (sql.includes("'published_logins'")) {
        return { published_logins: db.publishedLogins };
      }

      if (sql.includes("current_user")) {
        const user = decodeURIComponent(
          new URL(connectionUrl).username,
        ).replace(/\..*$/su, "");

        if (
          user.startsWith("cms_") &&
          db.cmsRefusal &&
          (!db.refusedRole || db.refusedRole === user)
        ) {
          throw new Error(`log in as ${user}: psql exited 2. ${db.cmsRefusal}`);
        }

        if (user.startsWith("cms_") && !db.cmsLogins.includes(user)) {
          throw new Error(
            `log in as ${user}: psql exited 2. psql: error: FATAL:  password authentication failed for user "${user}"`,
          );
        }

        return { user };
      }

      if (sql.includes("'presentations', to_regclass")) {
        return { presentations: db.presentationsTable, sites: true };
      }

      if (sql.includes("FROM cms.site_presentations")) {
        return db.presentations.map((row) => ({ ...row }));
      }

      if (sql.includes("FROM public.sites")) {
        return db.sites.map((row) => ({ ...row }));
      }

      if (sql.includes("private.core_surface_hosts")) {
        return {
          exists: db.coreSurfaceHostsTable,
          rows: db.coreSurfaceHostsTable
            ? db.coreSurfaceHosts.map((row) => ({ ...row }))
            : [],
        };
      }

      if (sql.includes("'site_release.withdrawn_on_rescreen'")) {
        events.push("re-screen tally");

        if (db.rescreenFails) {
          throw new Error(db.rescreenFails);
        }

        return { withdrawn: db.rescreenWithdrawn };
      }

      throw new Error(`unexpected query: ${sql.slice(0, 80)}`);
    },
  );

  const run = vi.fn(
    ({
      variables = {},
      sql,
    }: {
      databaseUrl?: string;
      variables?: Record<string, string>;
      sql?: string;
      label?: string;
    }) => {
      if (sql?.includes(DEFAULTS_SQL)) {
        events.push("default privileges");

        if (db.defaultsFail) {
          throw new Error(db.defaultsFail);
        }

        db.defaultsOpen = true;
      }

      if ("RELEASE_ROLE_VERIFIER" in variables) {
        events.push("role password");
        const role = /ALTER ROLE (\w+)/.exec(sql ?? "")?.[1];

        if (role && !db.cmsNeverAccept) {
          db.cmsLogins.push(role);
        }
      }

      if ("SUPABASE_HEAD" in variables && "PAYLOAD_HEAD" in variables) {
        db.heads = {
          supabase: variables.SUPABASE_HEAD,
          payload: variables.PAYLOAD_HEAD,
        };
      }

      if ("RELEASE_HEAD" in variables) {
        const ledger = variables.RELEASE_LEDGER;
        assert(ledger === "supabase" || ledger === "payload", ledger);
        db.heads = { ...db.heads, [ledger]: variables.RELEASE_HEAD };
      }

      if ("RELEASE_MARKER" in variables) {
        db.environment = variables.RELEASE_MARKER;
      }

      const hostVariables = Object.entries(variables).filter(([key]) =>
        key.startsWith("RELEASE_CORE_HOST_"),
      );

      if (hostVariables.length > 0) {
        events.push("core surface hosts");

        if (!db.coreSurfaceHostsTable) {
          throw new Error(
            'write the Core surface hosts: psql exited 3. ERROR:  relation "private.core_surface_hosts" does not exist',
          );
        }

        if (
          (db.donorLogins ?? 0) > 0 &&
          sql?.includes("FROM private.donor_logins")
        ) {
          throw new Error(
            `write the Core surface hosts: psql exited 3. psql:<stdin>:20: ERROR:  donor_logins_bound ${db.donorLogins} CONTEXT:  PL/pgSQL function inline_code_block line 12 at RAISE`,
          );
        }

        if (!db.hostWriteLost) {
          for (const [key, host] of hostVariables) {
            const surface = key
              .slice("RELEASE_CORE_HOST_".length)
              .toLowerCase();

            db.coreSurfaceHosts = [
              ...db.coreSurfaceHosts.filter((row) => row.surface !== surface),
              surface === "donor_account" &&
              variables.RELEASE_CORE_ACCOUNT_ZONE !== undefined
                ? {
                    surface,
                    host,
                    account_zone: variables.RELEASE_CORE_ACCOUNT_ZONE,
                  }
                : { surface, host },
            ];
          }
        }
      }

      return "";
    },
  );

  return { db, query, run, events };
}

const passwords = {
  RELEASE_CMS_OWNER_PASSWORD: "o".repeat(40),
  RELEASE_CMS_RUNTIME_PASSWORD: "r".repeat(40),
  RELEASE_SEED_LOGIN_PASSWORD: "s".repeat(40),
};

const silent = () => {};

const disposable = () =>
  vi.fn(() => Promise.resolve({ ok: true, kind: "disposable" }));

const timing = { now: undefined, sleep: undefined };

/**
 * A runCommand fake that answers the pinned CLI's version probe, which both
 * rebuilds make before they touch the database (review H1.1), and hands every
 * other command to `rest`.
 */
const isCliProbe = (command: string, args: string[]) =>
  command === "supabase" && args[0] === "--version";

function withPinnedCli(
  rest: (command: string, args: string[]) => { status: number | null },
) {
  return vi.fn((command: string, args: string[]) =>
    isCliProbe(command, args)
      ? { status: 0, stdout: `${pinnedSupabaseCliVersion()}\n` }
      : rest(command, args),
  );
}

describe("release database steps", () => {
  it("throws on a refused Supabase existence check", () => {
    const query = () => {
      throw Object.assign(new Error("private driver detail"), {
        code: "42501",
      });
    };

    expect(() => {
      readSupabaseLedger({ databaseUrl, query });
    }).toThrow(
      new Error(
        "Could not check for the Supabase ledger. The database refused the read.",
      ),
    );
  });

  it.each([
    [
      "permission refusal",
      3,
      "psql:<stdin>:2: ERROR:  42501: private driver detail",
      "The database refused the read.",
    ],
    [
      "closed connection",
      2,
      "psql: error: private driver detail",
      "The connection failed.",
    ],
    [
      "lost connection",
      3,
      "psql:<stdin>:2: FATAL:  57P01: private driver detail",
      "The connection failed.",
    ],
    [
      "lock timeout",
      3,
      "psql:<stdin>:2: ERROR:  55P03: private driver detail",
      "The read timed out.",
    ],
    [
      "statement timeout",
      3,
      "psql:<stdin>:2: ERROR:  57014: canceling statement due to statement timeout",
      "The read timed out.",
    ],
    [
      "manual cancellation",
      3,
      "psql:<stdin>:2: ERROR:  57014: canceling statement due to user request",
      "The read failed.",
    ],
    [
      "unknown SQL error",
      3,
      "psql:<stdin>:2: ERROR:  XX000: private driver detail",
      "The read failed.",
    ],
  ] as const)(
    "reports %s with a fixed phrase",
    (_scenario, status, stderr, phrase) => {
      const local = "postgresql://localhost/test";

      const query = (options: Parameters<typeof queryJson>[0]) =>
        z
          .json()
          .parse(queryJson({ ...options, run: () => ({ status, stderr }) }));

      expect(() => {
        readSupabaseLedger({ databaseUrl: local, query });
      }).toThrow(
        new Error(`Could not check for the Supabase ledger. ${phrase}`),
      );
    },
  );

  it("reads the Supabase versions without CMS usage and stops a two-ledger read on CMS refusal", () => {
    const versions = ["20261101000000", "20261102000000"];
    const fake = fakeDatabase({ supabase: versions });

    const query = (call: { sql: string; databaseUrl: string }) => {
      if (call.sql.includes("cms.")) {
        throw Object.assign(new Error("private database detail"), {
          code: "42501",
        });
      }

      return fake.query(call);
    };

    expect(readSupabaseLedger({ databaseUrl, query })).toEqual(versions);
    expect(() => readAppliedMigrations({ databaseUrl, query })).toThrow(
      /^Could not check for the migration ledgers\. The database refused the read\.$/,
    );
  });

  it("stops with a fixed fallback on an unclassified Payload read error", () => {
    const fake = fakeDatabase({});

    const query = (call: { sql: string; databaseUrl: string }) => {
      if (call.sql.includes("FROM cms.payload_migrations")) {
        throw new Error("private database detail");
      }

      return fake.query(call);
    };

    expect(() => readAppliedMigrations({ databaseUrl, query })).toThrow(
      /^Could not read the Payload ledger\. The read failed\.$/,
    );
  });

  it("stops before migrating, and so before deploying, when a release carries an out-of-order migration", () => {
    const head = source.supabase.at(-1);

    const { query } = fakeDatabase({
      // The database already holds a newer migration than one source still lacks.
      supabase: [
        ...source.supabase.filter((v) => v !== source.supabase[5]),
        "29991231000000",
      ],
    });

    const runCommand = vi.fn<CommandFixture>();
    expect(() =>
      migrate({
        ...timing,
        settings: settings(),
        query,
        runCommand: spawnFixture(runCommand),
        log: silent,
      }),
    ).toThrow(/out of order/);
    expect(runCommand).not.toHaveBeenCalled();
    expect(head).toMatch(/^\d{14}$/);
  });

  it("stops before migrating, and so before deploying, when a release carries a Payload migration behind the Payload ledger's head (836 c, B4-P1-2b)", () => {
    const behind = migrationAt(source.payload, 2);
    expect(
      Buffer.compare(
        Buffer.from(migrationAt(source.payload, -1)),
        Buffer.from(behind),
      ),
    ).toBeGreaterThan(0);

    const { query } = fakeDatabase({
      payload: source.payload.filter((name) => name !== behind),
    });

    const runCommand = vi.fn<CommandFixture>();
    expect(() =>
      migrate({
        ...timing,
        settings: settings(),
        query,
        runCommand: spawnFixture(runCommand),
        log: silent,
      }),
    ).toThrow(
      `1 payload migration(s) out of order: ${behind} precede the database head ${source.payload.at(-1)}`,
    );
    expect(runCommand).not.toHaveBeenCalled();
  });

  it("refuses a database with no health function, no marker, or, in the production environment, the preview project", () => {
    expect(() =>
      preflight({
        settings: settings(),
        query: fakeDatabase({ healthFunction: false }).query,
        log: silent,
      }),
    ).toThrow(/predates WP1/);
    expect(() =>
      preflight({
        settings: settings(),
        query: fakeDatabase({ environment: null }).query,
        log: silent,
      }),
    ).toThrow(/no environment marker/);

    const frozen = readReleaseSettings({
      RELEASE_ENVIRONMENT: "production",
      RELEASE_SUPABASE_PROJECT_REF: "btewedpsxwsjczvmegby",
      RELEASE_DATABASE_URL: databaseUrl.replace(ref, "btewedpsxwsjczvmegby"),
    });

    expect(() =>
      preflight({
        settings: frozen,
        query: fakeDatabase({}).query,
        log: silent,
      }),
    ).toThrow(/must not touch/);
  });

  it("keeps the preview environment off development whatever its configuration says", async () => {
    expect(RELEASE_ENVIRONMENTS.preview.forbiddenRefs).toContain(
      "pnmlrbgjiqzzsthsoikm",
    );

    const development = readReleaseSettings({
      RELEASE_ENVIRONMENT: "preview",
      RELEASE_SUPABASE_PROJECT_REF: "pnmlrbgjiqzzsthsoikm",
      RELEASE_DATABASE_URL: databaseUrl.replace(ref, "pnmlrbgjiqzzsthsoikm"),
    });

    const runCommand = vi.fn<CommandFixture>();
    const requireDisposable = vi.fn();
    await expect(
      rebuild({
        ...timing,
        signoff: undefined,
        settings: development,
        mode: "disposable",
        confirmation: "rebuild pnmlrbgjiqzzsthsoikm",
        query: fakeDatabase({}).query,
        runCommand: spawnFixture(runCommand),
        requireDisposable,
        log: silent,
      }),
    ).rejects.toThrow(/must not touch/);
    expect(requireDisposable).not.toHaveBeenCalled();
    expect(runCommand).not.toHaveBeenCalled();
  });

  it("refuses development (production's database) in gates and record-heads when RELEASE_ENVIRONMENT is preview (guard)", () => {
    const development = readReleaseSettings({
      RELEASE_ENVIRONMENT: "preview",
      RELEASE_SUPABASE_PROJECT_REF: "pnmlrbgjiqzzsthsoikm",
      RELEASE_DATABASE_URL: databaseUrl.replace(ref, "pnmlrbgjiqzzsthsoikm"),
      RELEASE_DATABASE_SSL_CA: CA,
    });

    const query = vi.fn();
    const run = vi.fn();
    const catalogGates = vi.fn();
    expect(() =>
      gates({
        settings: development,
        replayFingerprintFile: "/tmp/nonexistent-fingerprint.json",
        query,
        catalogGates,
        log: silent,
      }),
    ).toThrow(/must not touch Supabase project pnmlrbgjiqzzsthsoikm/);
    expect(() =>
      recordHeads({
        settings: development,
        query,
        run,
        log: silent,
      }),
    ).toThrow(/must not touch Supabase project pnmlrbgjiqzzsthsoikm/);
    expect(query).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
    expect(catalogGates).not.toHaveBeenCalled();
  });

  it.each([
    {
      label:
        "the schema fingerprint differs from CI's replay while the catalog gates pass",
      catalog: { ok: true, report: "Catalog gates passed." },
      target: [
        ["schema public", '{"owner":"postgres"}'],
        ["function public.gift_total()", "body changed after the replay"],
      ],
      named: "function public.gift_total()",
    },
    {
      label:
        "the catalog gates fail while the schema fingerprint equals CI's replay",
      catalog: { ok: false, report: "Catalog gate failed: tenant RLS." },
      target: [
        ["schema public", '{"owner":"postgres"}'],
        ["function public.gift_total()", "body as replayed"],
      ],
      named: "Catalog gate failed: tenant RLS.",
    },
  ])(
    "stops the release at the gates when $label, so record-heads and the deployment never run (830, B4-P1-9)",
    ({ catalog, target, named }) => {
      const replay = buildFingerprint([
        ["schema public", '{"owner":"postgres"}'],
        ["function public.gift_total()", "body as replayed"],
      ]);

      const root = mkdtempSync(path.join(os.tmpdir(), "release-gates-"));
      onTestFinished(() => rmSync(root, { recursive: true, force: true }));
      const replayFingerprintFile = path.join(root, "replay.json");
      writeFileSync(replayFingerprintFile, JSON.stringify(replay));
      const fake = fakeDatabase({});

      const query = vi.fn((call: { sql: string; databaseUrl: string }) =>
        call.sql === FINGERPRINT_SQL ? target : fake.query(call),
      );

      const deploy = vi.fn();
      const lines: string[] = [];

      const jobInWorkflowOrder = [
        () =>
          gates({
            settings: settings(),
            replayFingerprintFile,
            query,
            catalogGates: () => catalog,
            log: (line: string) => {
              lines.push(line);
            },
          }),
        () =>
          recordHeads({
            settings: settings(),
            query: fake.query,
            run: fake.run,
            log: silent,
          }),
        deploy,
      ];

      let stopped: unknown;

      for (const step of jobInWorkflowOrder) {
        try {
          step();
        } catch (error) {
          stopped = error;
          break;
        }
      }

      expect(fake.run).not.toHaveBeenCalled();
      expect(deploy).not.toHaveBeenCalled();
      assert.instanceOf(stopped, ReleaseStopError);
      expect(stopped.message).toMatch(
        /the expected heads were not recorded and nothing was deployed/,
      );
      expect(lines.join("\n")).toContain(named);
    },
  );

  it("lets the preview environment rebuild the preview project, and still keeps the production environment off it (D-18, AL-2678: the fake database answers the seed's new counts, among them Parties, account links and the restricted worker; AL-2679: the settings carry the cms_runtime password the sweep needs)", async () => {
    // Two hosted projects and no third (hosted plan 3.1): the production-named
    // project is the disposable preview project until WP11.
    const previewRef = "btewedpsxwsjczvmegby";
    expect(RELEASE_ENVIRONMENTS.preview.forbiddenRefs).toEqual([
      "pnmlrbgjiqzzsthsoikm",
    ]);
    expect(RELEASE_ENVIRONMENTS.production.forbiddenRefs).toEqual([previewRef]);

    const previewProject = (environment: "production" | "preview") =>
      readReleaseSettings({
        RELEASE_ENVIRONMENT: environment,
        RELEASE_SUPABASE_PROJECT_REF: previewRef,
        RELEASE_DATABASE_URL: databaseUrl.replace(ref, previewRef),
        RELEASE_CMS_OWNER_PASSWORD: "owner-password-fixture",
        RELEASE_CMS_RUNTIME_PASSWORD: passwords.RELEASE_CMS_RUNTIME_PASSWORD,
        RELEASE_DATABASE_SSL_CA: CA,
      });

    const signoff =
      "https://github.com/Asymmetric-al/core/issues/2671#issuecomment-1";

    // Its one-off first rebuild runs in the preview environment.
    const fake = fakeDatabase({ environment: null });
    const order: string[] = [];

    const runCommand = vi.fn((command: string, args: string[]) => {
      if (command === "supabase" && args[0] === "--version") {
        return { status: 0, stdout: `${pinnedSupabaseCliVersion()}\n` };
      }

      if (command === "supabase") {
        fake.db.environment = "disposable";
        fake.db.defaultsOpen = false;
        order.push("direct reset");
      } else {
        order.push(command === "bun" ? "payload" : command);
      }

      return { status: 0 };
    });

    await rebuild({
      ...timing,
      settings: previewProject("preview"),
      mode: "first",
      signoff,
      confirmation: `rebuild ${previewRef}`,
      env: passwords,
      query: fake.query,
      run: fake.run,
      runCommand: spawnFixture(runCommand),
      log: silent,
    });
    expect(order).toEqual(["direct reset", "payload"]);
    expect(() =>
      preflight({
        settings: previewProject("preview"),
        query: fake.query,
        log: silent,
      }),
    ).not.toThrow();

    // The production environment refuses it before anything runs.
    const refused = vi.fn();
    await expect(
      rebuild({
        ...timing,
        settings: previewProject("production"),
        mode: "first",
        signoff,
        confirmation: `rebuild ${previewRef}`,
        env: passwords,
        query: fakeDatabase({ environment: null }).query,
        runCommand: refused,
        log: silent,
      }),
    ).rejects.toThrow(/must not touch/);
    expect(refused).not.toHaveBeenCalled();
  });

  it("resets only where WP1.1's shared rule finds the disposable marker, and never in the production environment", async () => {
    const runCommand = vi.fn(() => ({ status: 0 }));

    const refuse = vi.fn(() => {
      throw new Error(
        "refusing to rebuild the preview database db:5432/postgres: it is marked shared",
      );
    });

    await expect(
      rebuild({
        ...timing,
        signoff: undefined,
        settings: settings("preview"),
        mode: "disposable",
        confirmation: `rebuild ${ref}`,
        query: fakeDatabase({ environment: "shared" }).query,
        runCommand: spawnFixture(runCommand),
        requireDisposable: refuse,
        log: silent,
      }),
    ).rejects.toThrow(/is marked shared/);
    expect(refuse).toHaveBeenCalledWith({
      databaseUrl: settings("preview").databaseUrl,
      action: "rebuild the preview database",
    });
    await expect(
      rebuild({
        ...timing,
        signoff: undefined,
        settings: settings("production"),
        mode: "disposable",
        confirmation: `rebuild ${ref}`,
        query: fakeDatabase({}).query,
        runCommand: spawnFixture(runCommand),
        requireDisposable: vi.fn(),
        log: silent,
      }),
    ).rejects.toThrow(/never resets/);
    expect(runCommand).not.toHaveBeenCalled();
  });

  it("rebuilds a disposable preview database: reset, seeded logins, role passwords, Payload, then checks the marker", async () => {
    const fake = fakeDatabase({});
    const order = fake.events;

    const runCommand = withPinnedCli((command: string, args: string[]) => {
      order.push(command === "bun" ? "payload" : args.slice(1, 3).join(" "));

      return { status: 0 };
    });

    await rebuild({
      ...timing,
      signoff: undefined,
      settings: settings("preview"),
      mode: "disposable",
      confirmation: `rebuild ${ref}`,
      env: passwords,
      query: fake.query,
      // The fake's run records "role password" in the same order and lets the
      // fresh role's login succeed once its password is set (WP1.6).
      run: fake.run,
      runCommand: spawnFixture(runCommand),
      requireDisposable: disposable(),
      log: silent,
    });
    expect(order).toEqual([
      "default privileges",
      "db reset",
      "seeded logins",
      "role password",
      "role password",
      "payload",
    ]);
  });

  // WP1.6, the second rebuild of the preview project: a hosted reset keeps
  // the default privileges postgres holds in public, so a rebuild started
  // from the previous chain's end state, not where a fresh project starts.
  it.each(["first", "disposable"] as const)(
    "%s rebuild: puts the platform's default privileges back, from their one file, before the reset",
    async (mode) => {
      const fake = fakeDatabase({
        environment: mode === "first" ? null : "disposable",
      });

      const runCommand = vi.fn((command: string, args: string[]) => {
        if (command === "supabase" && args[0] === "--version") {
          return { status: 0, stdout: `${pinnedSupabaseCliVersion()}\n` };
        }

        if (args.includes("reset")) {
          fake.events.push("reset");
          fake.db.environment = "disposable";
        }

        return { status: 0 };
      });

      await rebuild({
        ...timing,
        settings: settings(mode === "first" ? "production" : "preview"),
        mode,
        signoff: "https://github.com/Asymmetric-al/core/issues/1",
        confirmation: `rebuild ${ref}`,
        env: passwords,
        query: fake.query,
        run: fake.run,
        runCommand: spawnFixture(runCommand),
        requireDisposable: disposable(),
        log: silent,
      });
      expect(fake.events.slice(0, 2)).toEqual(["default privileges", "reset"]);

      const applied = fake.run.mock.calls.filter(([call]) =>
        call.sql?.includes(DEFAULTS_SQL),
      );

      expect(applied).toHaveLength(1);
      const applied1 = applied[0];
      assert.isDefined(applied1);
      expect(applied1[0]).toMatchObject({ databaseUrl });
      const sql = applied1[0].sql ?? "";
      expect(sql.match(/\bCOMMIT\s*;/gi)).toHaveLength(1);
      expect(sql.match(/^(?:BEGIN|ROLLBACK|COMMIT);$/gm)).toEqual([
        "BEGIN;",
        "ROLLBACK;",
        "BEGIN;",
        "COMMIT;",
      ]);
      expect(sql).toMatch(
        /^BEGIN;[\s\S]+AS release_expected_defaults \\gset\nROLLBACK;\nBEGIN;[\s\S]+AS release_global_defaults \\gset[\s\S]+WHERE found.diff IS NOT NULL \\gexec\nCOMMIT;\n?$/,
      );
    },
  );

  it.each(["first", "disposable"] as const)(
    "%s rebuild: stops, and resets nothing, when the default privileges cannot be put back",
    async (mode) => {
      const fake = fakeDatabase({
        environment: mode === "first" ? null : "disposable",
        defaultsFail: "permission denied for schema public",
      });

      const runCommand = vi.fn((command: string, args: string[]) =>
        command === "supabase" && args[0] === "--version"
          ? { status: 0, stdout: `${pinnedSupabaseCliVersion()}\n` }
          : { status: 0 },
      );

      await expect(
        rebuild({
          ...timing,
          settings: settings(mode === "first" ? "production" : "preview"),
          mode,
          signoff: "https://github.com/Asymmetric-al/core/issues/1",
          confirmation: `rebuild ${ref}`,
          env: passwords,
          query: fake.query,
          run: fake.run,
          runCommand: spawnFixture(runCommand),
          requireDisposable: disposable(),
          log: silent,
        }),
      ).rejects.toThrow(
        /default privileges could not be put back.*permission denied for schema public.*nothing was reset/s,
      );
      expect(
        runCommand.mock.calls.some(([, args]) => args.includes("reset")),
      ).toBe(false);
      expect(fake.events).toEqual(["default privileges"]);
    },
  );

  // Council round 2, A5 (record D-24): a hosted database never carries a
  // password published in the repository.
  it.each(["first", "disposable"] as const)(
    "%s rebuild: stops before it resets anything when RELEASE_SEED_LOGIN_PASSWORD is missing or weak",
    async (mode) => {
      for (const seed of [undefined, "", "demo-password", "x".repeat(73)]) {
        const fake = fakeDatabase({
          environment: mode === "first" ? null : "disposable",
        });

        const runCommand = vi.fn(() => ({ status: 0 }));
        await expect(
          rebuild({
            ...timing,
            settings: settings(mode === "first" ? "production" : "preview"),
            mode,
            signoff: "https://github.com/Asymmetric-al/core/issues/1",
            confirmation: `rebuild ${ref}`,
            env: { ...passwords, RELEASE_SEED_LOGIN_PASSWORD: seed },
            query: fake.query,
            run: fake.run,
            runCommand: spawnFixture(runCommand),
            requireDisposable: disposable(),
            log: silent,
          }),
        ).rejects.toThrow(/RELEASE_SEED_LOGIN_PASSWORD .*nothing was reset/);
        expect(runCommand).not.toHaveBeenCalled();
        expect(fake.run).not.toHaveBeenCalled();
      }
    },
  );

  it.each([
    ["disposable", "preview", "disposable", undefined],
    [
      "first",
      "production",
      null,
      "https://github.com/Asymmetric-al/core/issues/1",
    ],
  ] as const)(
    "%s rebuild clears user objects in autocommit steps before supabase db reset without dropping platform",
    async (mode, environment, marker, signoff) => {
      const fake = fakeDatabase({ environment: marker });
      const steps: string[] = [];

      const run = vi.fn(
        (call: {
          databaseUrl?: string;
          variables?: Record<string, string>;
          sql?: string;
          label?: string;
        }) => {
          if (call.sql?.includes(DEFAULTS_SQL)) {
            steps.push("defaults");
          } else if (
            call.label === "clear disposable database objects before reset"
          ) {
            steps.push("clear");
          }

          return fake.run(call);
        },
      );

      const runCommand = withPinnedCli((_command: string, args: string[]) => {
        if (args.includes("reset")) {
          steps.push("reset");
          fake.db.environment = "disposable";
        }

        return { status: 0 };
      });

      await rebuild({
        ...timing,
        signoff,
        settings: settings(environment),
        mode,
        confirmation: `rebuild ${ref}`,
        env: passwords,
        query: fake.query,
        run,
        runCommand: spawnFixture(runCommand),
        requireDisposable: disposable(),
        log: silent,
      });

      expect(steps).toEqual(["defaults", "clear", "reset"]);

      const clearCall = run.mock.calls.find(
        ([call]) =>
          call.label === "clear disposable database objects before reset",
      );

      assert.isDefined(clearCall);
      const clearSql = clearCall[0].sql ?? "";
      expect(clearSql).toContain("DROP TABLE IF EXISTS public.%I CASCADE;");
      expect(clearSql).toContain(
        "DROP ROUTINE IF EXISTS public.%I(%s) CASCADE;",
      );
      expect(clearSql).toContain("DROP SCHEMA IF EXISTS cms CASCADE;");
      expect(clearSql).toContain("DROP SCHEMA IF EXISTS private CASCADE;");
      expect(clearSql).toContain("DROP SCHEMA IF EXISTS authz CASCADE;");
      expect(clearSql).toContain("DROP SCHEMA IF EXISTS tenant_guard CASCADE;");
      expect(clearSql).toContain("deptype = 'e'");
      expect(clearSql).not.toMatch(/\bBEGIN\b/i);
      expect(clearSql).not.toMatch(/DROP SCHEMA[^;]*\bplatform\b/i);
      expect(clearSql).not.toMatch(/DROP SCHEMA[^;]*\bpublic\b/i);
    },
  );

  it("replaces every seeded login's published password right after the reset, sending only a verifier", async () => {
    const fake = fakeDatabase({});
    const logs: string[] = [];
    await rebuild({
      ...timing,
      signoff: undefined,
      settings: settings("preview"),
      mode: "disposable",
      confirmation: `rebuild ${ref}`,
      env: passwords,
      query: fake.query,
      run: fake.run,
      runCommand: spawnFixture(withPinnedCli(() => ({ status: 0 }))),
      requireDisposable: disposable(),
      log: (line: string) => {
        logs.push(line);
      },
    });

    const update = fake.query.mock.calls.find(([options]) =>
      options.sql.includes("UPDATE auth.users"),
    );

    assert.isDefined(update);
    const [call] = update;
    assert.isDefined(call.variables);
    const publishedPasswords = call.variables.RELEASE_PUBLISHED_PASSWORDS;
    assert.isDefined(publishedPasswords);

    expect(call.variables.RELEASE_LOGIN_VERIFIER).toMatch(
      /^\$argon2id\$v=19\$m=\d+,t=\d+,p=\d+\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+$/,
    );
    // The seed's published password is matched on the server; the new one
    // appears nowhere but inside its verifier.
    expect(JSON.parse(publishedPasswords)).toEqual(["demo-password"]);
    const secret = passwords.RELEASE_SEED_LOGIN_PASSWORD;
    expect(call.sql).not.toContain(secret);
    expect(JSON.stringify(call.variables)).not.toContain(secret);
    expect(logs.join("\n")).not.toContain(secret);
    expect(logs.join("\n")).toContain("seeded login");
  });

  it("stops, before the role passwords and Payload, when a login still carries a published password", async () => {
    const fake = fakeDatabase({ publishedLeft: 1 });
    const runCommand = withPinnedCli(() => ({ status: 0 }));
    await expect(
      rebuild({
        ...timing,
        signoff: undefined,
        settings: settings("preview"),
        mode: "disposable",
        confirmation: `rebuild ${ref}`,
        env: passwords,
        query: fake.query,
        run: fake.run,
        runCommand: spawnFixture(runCommand),
        requireDisposable: disposable(),
        log: silent,
      }),
    ).rejects.toThrow(/still carry a password published in the repository/);
    expect(
      runCommand.mock.calls.filter(([c, a]) => !isCliProbe(c, a)),
    ).toHaveLength(1);
    expect(
      fake.run.mock.calls.map(([call]) =>
        call.sql?.includes(DEFAULTS_SQL) ? "defaults" : call.label,
      ),
    ).toEqual(["defaults", "clear disposable database objects before reset"]);
  });

  // Council round 3, lens 2 I2: a rebuild that fails between its seed and the
  // replacement must not leave the published password live with no repair.
  const pinnedCli = (command: string, args: string[]) =>
    command === "supabase" && args[0] === "--version"
      ? { status: 0, stdout: `${pinnedSupabaseCliVersion()}\n` }
      : null;

  // Review H4: when a new CMS role password never logs in, the stop says what
  // the run skipped and what to run next. A first rebuild cannot run again:
  // the migrations have already marked the database disposable.
  it.each([
    [
      "first",
      /password was set.*first rebuild stopped after the reset and the seed, before Payload's migrations, the gates and the heads.*dispatch first-rebuild again with the census link/s,
    ],
    [
      "disposable",
      /password was set.*rebuild stopped after the reset and the seed, before Payload's migrations, the gates and the heads.*rebuild again/s,
    ],
  ] as const)(
    "%s rebuild: when a new CMS role password never logs in, says what was skipped and what to run next",
    async (mode, expected) => {
      const fake = fakeDatabase({
        environment: mode === "first" ? null : "disposable",
        cmsNeverAccept: true,
      });

      const runCommand = vi.fn((command: string, args: string[]) => {
        const probe = pinnedCli(command, args);

        if (probe) {
          return probe;
        }

        if (args.includes("reset")) {
          fake.db.environment = "disposable";
        }

        return { status: 0 };
      });

      await expect(
        rebuild({
          ...timing,
          settings: settings(mode === "first" ? "production" : "preview"),
          mode,
          signoff: "https://github.com/Asymmetric-al/core/issues/1",
          confirmation: `rebuild ${ref}`,
          env: passwords,
          query: fake.query,
          run: fake.run,
          runCommand: spawnFixture(runCommand),
          requireDisposable: disposable(),
          sleep: () => {},
          log: silent,
        }),
      ).rejects.toThrow(expected);
      expect(runCommand.mock.calls.some(([command]) => command === "bun")).toBe(
        false,
      );
    },
  );

  // Review K3: after a failed reset the stop reads the marker and postgres's
  // defaults in public, and names the case and what to run next.
  it.each([
    [
      "disposable",
      { environment: "disposable", open: true },
      /marker reads disposable.*are open to anon and authenticated.*Rebuild it again.*preflight refuses migrate/s,
    ],
    [
      "first",
      { environment: null, open: true },
      /has no marker.*are open to anon and authenticated.*dispatch first-rebuild again/s,
    ],
    [
      "first",
      { environment: "disposable", open: false },
      /marker reads disposable.*closed again.*dispatch first-rebuild again with the census link/s,
    ],
    [
      "first",
      { environment: "disposable", open: true },
      /marker reads disposable.*are open to anon and authenticated.*dispatch first-rebuild again with the census link/s,
    ],
  ] as const)(
    "%s rebuild: a failed reset names the state it left (%o) and what to run next",
    async (mode, after, expected) => {
      const fake = fakeDatabase({
        environment: mode === "first" ? null : "disposable",
      });

      const runCommand = withPinnedCli(() => {
        fake.db.environment = after.environment;
        fake.db.defaultsOpen = after.open;

        return { status: 1 };
      });

      await expect(
        rebuild({
          ...timing,
          settings: settings(mode === "first" ? "production" : "preview"),
          mode,
          signoff: "https://github.com/Asymmetric-al/core/issues/1",
          confirmation: `rebuild ${ref}`,
          env: passwords,
          query: fake.query,
          run: fake.run,
          runCommand: spawnFixture(runCommand),
          requireDisposable: disposable(),
          log: silent,
        }),
      ).rejects.toThrow(expected);
    },
  );

  it("preflight refuses a database whose postgres defaults in public are open to anon or authenticated", () => {
    const fake = fakeDatabase({ defaultsOpen: true });
    const runCommand = vi.fn<CommandFixture>();
    expect(() =>
      migrate({
        ...timing,
        settings: settings(),
        env: passwords,
        query: fake.query,
        run: fake.run,
        runCommand: spawnFixture(runCommand),
        log: silent,
      }),
    ).toThrow(
      /default privileges.*anon, authenticated, or PUBLIC.*nothing was migrated/is,
    );
    expect(runCommand).not.toHaveBeenCalled();
  });

  // Review K3: a refusal the password step does not recognise changes
  // nothing, and the stop says what to run next for each operation.
  it.each([
    [
      "first",
      /its password was not changed.*dispatch first-rebuild again with the census link/s,
    ],
    ["disposable", /its password was not changed.*rebuild again/s],
  ] as const)(
    "%s rebuild: an unrecognised refusal says what to run next",
    async (mode, expected) => {
      const fake = fakeDatabase({
        environment: mode === "first" ? null : "disposable",
        cmsRefusal: 'FATAL:  too many connections for role "cms_owner"',
      });

      const runCommand = withPinnedCli((_command, args) => {
        if (args.includes("reset")) {
          fake.db.environment = "disposable";
          fake.db.defaultsOpen = false;
        }

        return { status: 0 };
      });

      await expect(
        rebuild({
          ...timing,
          settings: settings(mode === "first" ? "production" : "preview"),
          mode,
          signoff: "https://github.com/Asymmetric-al/core/issues/1",
          confirmation: `rebuild ${ref}`,
          env: passwords,
          query: fake.query,
          run: fake.run,
          runCommand: spawnFixture(runCommand),
          requireDisposable: disposable(),
          log: silent,
        }),
      ).rejects.toThrow(expected);
      expect(fake.events).not.toContain("role password");
    },
  );

  it("migrate and set-cms-role-passwords: an unrecognised refusal says what to run next", () => {
    const refusal = 'FATAL:  too many connections for role "cms_owner"';
    const fake = fakeDatabase({ cmsRefusal: refusal });
    let migrateError = "";

    try {
      migrate({
        ...timing,
        settings: settings(),
        env: passwords,
        query: fake.query,
        run: fake.run,
        runCommand: spawnFixture(() => ({ status: 0 })),
        log: silent,
      });
    } catch (error) {
      migrateError = error instanceof Error ? error.message : String(error);
    }

    expect(migrateError).toMatch(
      /Supabase migrations may already be applied.*before Payload.*nothing was deployed.*fresh dispatch.*branch production.*operation release.*GitHub's Re-run/s,
    );
    expect(migrateError).not.toMatch(/re-run the release/i);
    expect(() =>
      setCmsRolePasswords({
        settings: settings(),
        env: passwords,
        query: fake.query,
        run: fake.run,
        log: silent,
      }),
    ).toThrow(
      /its password was not changed.*dispatch set-cms-role-passwords again/s,
    );
  });

  it("names a changed earlier role when a later login is refused", () => {
    const fake = fakeDatabase({
      cmsRefusal: "FATAL: too many connections",
      refusedRole: "cms_runtime",
    });

    expect(() =>
      setCmsRolePasswords({
        settings: settings(),
        env: passwords,
        query: fake.query,
        run: fake.run,
        log: silent,
      }),
    ).toThrow(
      /cms_runtime.*was not changed.*cms_owner.*already changed.*dispatch set-cms-role-passwords again/s,
    );
  });

  it("migrate: when a new CMS role password never logs in, says nothing was deployed and to start a fresh production dispatch", () => {
    const fake = fakeDatabase({ cmsNeverAccept: true });

    const runCommand = vi.fn((_command: string, _args: string[]) => ({
      status: 0,
    }));

    let migrateError = "";

    try {
      migrate({
        ...timing,
        settings: settings(),
        env: passwords,
        query: fake.query,
        run: fake.run,
        runCommand: spawnFixture(runCommand),
        sleep: () => {},
        log: silent,
      });
    } catch (error) {
      migrateError = error instanceof Error ? error.message : String(error);
    }

    expect(migrateError).toMatch(
      /password was set.*release stopped before Payload's migrations, the gates, the heads and the deployment, so nothing was deployed.*Wait two minutes.*fresh dispatch.*branch production.*operation release.*GitHub's Re-run/s,
    );
    expect(migrateError).not.toMatch(/re-run the release/i);
    expect(runCommand.mock.calls.some(([command]) => command === "bun")).toBe(
      false,
    );
  });

  it.each(["first", "disposable"] as const)(
    "%s rebuild: a reset that fails after seeding still replaces the seeded logins' password, then fails",
    async (mode) => {
      const fake = fakeDatabase({
        environment: mode === "first" ? null : "disposable",
      });

      const runCommand = vi.fn((command: string, args: string[]) => {
        const probe = pinnedCli(command, args);

        if (probe) {
          return probe;
        }

        // The reset seeded the logins and then failed.
        fake.db.publishedLogins = 1;

        return { status: 1 };
      });

      await expect(
        rebuild({
          ...timing,
          settings: settings(mode === "first" ? "production" : "preview"),
          mode,
          signoff: "https://github.com/Asymmetric-al/core/issues/1",
          confirmation: `rebuild ${ref}`,
          env: passwords,
          query: fake.query,
          run: fake.run,
          runCommand: spawnFixture(runCommand),
          requireDisposable: disposable(),
          log: silent,
        }),
      ).rejects.toThrow(
        // Review H1.3: the defaults are open again and the chain may remain.
        /reset.* failed \(exit 1\).*are open to anon and authenticated/s,
      );
      expect(fake.events).toEqual(["default privileges", "seeded logins"]);
      expect(fake.db.publishedLogins).toBe(0);
      expect(
        fake.run.mock.calls.map(([call]) =>
          call.sql?.includes(DEFAULTS_SQL) ? "defaults" : call.label,
        ),
      ).toEqual(["defaults", "clear disposable database objects before reset"]);
    },
  );

  it.each(["first", "disposable"] as const)(
    "%s rebuild: a clearing step that stops part way runs no reset, replaces the seeded logins' password and names the recovery",
    async (mode) => {
      const fake = fakeDatabase({
        environment: mode === "first" ? null : "disposable",
        publishedLogins: 1,
      });

      const run = vi.fn((call: Parameters<typeof fake.run>[0]) => {
        if (call.label === "clear disposable database objects before reset") {
          throw new Error("psql exited 3. out of shared memory");
        }

        return fake.run(call);
      });

      const reset = vi.fn(() => ({ status: 0 }));

      await expect(
        rebuild({
          ...timing,
          settings: settings(mode === "first" ? "production" : "preview"),
          mode,
          signoff: "https://github.com/Asymmetric-al/core/issues/1",
          confirmation: `rebuild ${ref}`,
          env: passwords,
          query: fake.query,
          run,
          runCommand: spawnFixture(withPinnedCli(reset)),
          requireDisposable: disposable(),
          log: silent,
        }),
      ).rejects.toThrow(
        /The reset failed \(psql exited 3\. out of shared memory\).*are open to anon and authenticated.*preflight refuses migrate/s,
      );
      expect(reset).not.toHaveBeenCalled();
      expect(fake.events).toEqual(["default privileges", "seeded logins"]);
      expect(fake.db.publishedLogins).toBe(0);
    },
  );

  it.each([
    [
      "the replacement is refused",
      { replacementFails: "permission denied for table users" },
    ],
    ["logins still carry the password afterwards", { publishedLeft: 1 }],
  ])(
    "when %s, the rebuild says seeded logins may keep the published password and how to repair it",
    async (_name, state) => {
      for (const resetStatus of [0, 1]) {
        const fake = fakeDatabase(state);
        const runCommand = withPinnedCli(() => ({ status: resetStatus }));

        let failure: unknown;

        try {
          await rebuild({
            ...timing,
            signoff: undefined,
            settings: settings("preview"),
            mode: "disposable",
            confirmation: `rebuild ${ref}`,
            env: passwords,
            query: fake.query,
            run: fake.run,
            runCommand: spawnFixture(runCommand),
            requireDisposable: disposable(),
            log: silent,
          });
        } catch (error) {
          failure = error;
        }

        assert.instanceOf(failure, Error);
        expect(failure.message).toMatch(
          /may still carry the password published in the repository.*do not use the database.*replace-seeded-login-passwords/s,
        );
        expect(failure.message.includes("The reset failed")).toBe(
          resetStatus !== 0,
        );

        expect(
          fake.run.mock.calls.map(([call]) =>
            call.sql?.includes(DEFAULTS_SQL) ? "defaults" : call.label,
          ),
        ).toEqual([
          "defaults",
          "clear disposable database objects before reset",
        ]);
      }
    },
  );

  it("stops a release, before it migrates anything, on a database whose logins carry a published password", () => {
    const fake = fakeDatabase({ publishedLogins: 2 });
    const runCommand = vi.fn<CommandFixture>();
    expect(() =>
      migrate({
        ...timing,
        settings: settings(),
        env: passwords,
        query: fake.query,
        run: fake.run,
        runCommand: spawnFixture(runCommand),
        log: silent,
      }),
    ).toThrow(
      /2 login\(s\) carry a password published in the repository.*replace-seeded-login-passwords/s,
    );
    expect(runCommand).not.toHaveBeenCalled();
    expect(fake.run).not.toHaveBeenCalled();
  });

  it("repairs such a database with the replace-seeded-login-passwords operation, after which a release passes preflight", () => {
    const fake = fakeDatabase({ publishedLogins: 1 });
    expect(() =>
      preflight({ settings: settings(), query: fake.query, log: silent }),
    ).toThrow(/carry a password published in the repository/);

    for (const seed of [undefined, "demo-password"]) {
      expect(() => {
        repairSeededLoginPasswords({
          settings: settings(),
          env: { RELEASE_SEED_LOGIN_PASSWORD: seed },
          query: fake.query,
          log: silent,
        });
      }).toThrow(/RELEASE_SEED_LOGIN_PASSWORD must be 32 to 72/);
    }

    expect(fake.events).toEqual([]);
    expect(
      repairSeededLoginPasswords({
        settings: settings(),
        env: passwords,
        query: fake.query,
        log: silent,
      }),
    ).toEqual({ seeded_logins: 1, published: 0 });
    expect(fake.events).toEqual(["seeded logins"]);
    expect(
      preflight({ settings: settings(), query: fake.query, log: silent }),
    ).toMatchObject({ marker: "disposable" });
  });

  it("resets a disposable preview database through the repository wrapper, never the direct CLI", async () => {
    const fake = fakeDatabase({});
    const commands: string[][] = [];
    await rebuild({
      ...timing,
      signoff: undefined,
      settings: settings("preview"),
      mode: "disposable",
      confirmation: `rebuild ${ref}`,
      env: passwords,
      query: fake.query,
      run: fake.run,
      runCommand: spawnFixture(
        withPinnedCli((command: string, args: string[]) => {
          commands.push([command, ...args.slice(0, 3)]);

          return { status: 0 };
        }),
      ),
      requireDisposable: disposable(),
      log: silent,
    });
    expect(commands[0]).toEqual([
      process.execPath,
      "scripts/supabase-cli.mjs",
      "db",
      "reset",
    ]);
    expect(commands.some(([command]) => command === "npx")).toBe(false);
  });

  it("first rebuild: resets an unmarked database with the pinned CLI directly, the one exception to the wrapper's reset rule", async () => {
    const fake = fakeDatabase({ environment: null });
    const resets: string[][] = [];
    const otherCommands: string[][] = [];
    const order: string[] = [];

    const runCommand = vi.fn((command: string, args: string[]) => {
      // AL-2674 A10: the CLI the workflow installed, never npx, which stops
      // on the root package.json's overrides inside the repository.
      expect(command).not.toBe("npx");

      if (command === "supabase" && args[0] === "--version") {
        return { status: 0, stdout: `${pinnedSupabaseCliVersion()}\n` };
      }

      if (command === "supabase") {
        resets.push([...args]);
        // The migrations write the marker on the emptied database.
        fake.db.environment = "disposable";
        order.push("direct reset");
      } else {
        otherCommands.push([...args]);
        order.push(command === "bun" ? "payload" : command);
      }

      return { status: 0 };
    });

    await rebuild({
      ...timing,
      settings: settings(),
      mode: "first",
      signoff:
        "https://github.com/Asymmetric-al/core/issues/2690#issuecomment-1",
      confirmation: `rebuild ${ref}`,
      env: passwords,
      query: fake.query,
      run: fake.run,
      runCommand: spawnFixture(runCommand),
      requireDisposable: vi.fn(() => {
        throw new Error(
          "the first rebuild must not ask for the disposable marker",
        );
      }),
      log: silent,
    });
    expect(resets.map((args) => args.slice(0, 2))).toEqual([["db", "reset"]]);
    expect(resets[0]).toContain("--yes");
    expect(otherCommands.flat()).not.toContain("scripts/supabase-cli.mjs");
    expect(order).toEqual(["direct reset", "payload"]);
    expect(pinnedSupabaseCliVersion()).toMatch(/^\d+\.\d+\.\d+$/);
  });

  // Review H1.1: the preview rebuild checked the CLI only inside the wrapper,
  // after the platform's defaults were back; both rebuilds now check it first.
  it.each([
    ["first", "another version", { status: 0, stdout: "2.119.0\n" }, "2.119.0"],
    ["first", "no CLI", { status: null, error: new Error("ENOENT") }, "none"],
    [
      "disposable",
      "another version",
      { status: 0, stdout: "2.119.0\n" },
      "2.119.0",
    ],
    [
      "disposable",
      "no CLI",
      { status: null, error: new Error("ENOENT") },
      "none",
    ],
  ] as const)(
    "%s rebuild: stops before it puts the defaults back or resets anything when the PATH has %s instead of the pinned CLI",
    async (mode, _name, probe, found) => {
      const fake = fakeDatabase({
        environment: mode === "first" ? null : "disposable",
      });

      const runCommand = vi.fn((_command: string, args: string[]) =>
        args[0] === "--version" ? probe : { status: 0 },
      );

      await expect(
        rebuild({
          ...timing,
          settings: settings(mode === "first" ? "production" : "preview"),
          mode,
          signoff:
            "https://github.com/Asymmetric-al/core/issues/2690#issuecomment-1",
          confirmation: `rebuild ${ref}`,
          env: passwords,
          query: fake.query,
          run: fake.run,
          runCommand: spawnFixture(runCommand),
          requireDisposable: disposable(),
          log: silent,
        }),
      ).rejects.toThrow(
        `needs the Supabase CLI ${pinnedSupabaseCliVersion()} on the PATH (found ${found})`,
      );
      expect(runCommand).toHaveBeenCalledOnce();
      expect(fake.run).not.toHaveBeenCalled();
    },
  );

  it("stops loudly, before the role passwords and Payload, when the migrations leave no disposable marker", async () => {
    for (const [mode, start, signoff] of [
      ["first", null, "https://github.com/Asymmetric-al/core/issues/1"],
      ["disposable", "disposable", undefined],
    ] as const) {
      const fake = fakeDatabase({ environment: start });
      const commands: string[] = [];
      await expect(
        rebuild({
          ...timing,
          settings: settings(mode === "first" ? "production" : "preview"),
          mode,
          signoff,
          confirmation: `rebuild ${ref}`,
          env: passwords,
          query: fake.query,
          run: fake.run,
          runCommand: spawnFixture((command: string, args: string[]) => {
            // The first rebuild checks the installed CLI's version first.
            if (args[0] === "--version") {
              return { status: 0, stdout: pinnedSupabaseCliVersion() };
            }

            commands.push(command);
            // The reset ran, but the marker migration wrote nothing.
            fake.db.environment = null;

            return { status: 0 };
          }),
          requireDisposable: disposable(),
          log: silent,
        }),
      ).rejects.toThrow(/not marked disposable after the migrations/);
      expect(commands).toHaveLength(1);
      expect(
        fake.run.mock.calls.map(([call]) =>
          call.sql?.includes(DEFAULTS_SQL) ? "defaults" : call.label,
        ),
      ).toEqual(["defaults", "clear disposable database objects before reset"]);
    }
  });

  it.each(["first", "disposable"] as const)(
    "%s rebuild stops before Payload if reset succeeded but did not seed",
    async (mode) => {
      const fake = fakeDatabase({
        environment: mode === "first" ? null : "disposable",
      });

      const runCommand = withPinnedCli((command) => {
        fake.db.environment = "disposable";
        expect(command).not.toBe("bun");

        return { status: 0 };
      });

      await expect(
        rebuild({
          ...timing,
          settings: settings("preview"),
          mode,
          signoff: "https://github.com/Asymmetric-al/core/issues/1",
          confirmation: `rebuild ${ref}`,
          env: passwords,
          run: fake.run,
          query: (input: Parameters<typeof fake.query>[0]) =>
            input.sql.startsWith("SELECT count(*) FROM")
              ? 0
              : fake.query(input),
          runCommand: spawnFixture(runCommand),
          requireDisposable: disposable(),
          log: silent,
        }),
      ).rejects.toThrow(/seed.*before Payload/i);
    },
  );

  it.each(["first", "disposable"] as const)(
    "%s rebuild stops before Payload when the seed holds one profile more than supabase/seed-expectations.json (D-18: AL-2671: counts read from the file)",
    async (mode) => {
      const fake = fakeDatabase({
        environment: mode === "first" ? null : "disposable",
      });

      const runCommand = withPinnedCli((command) => {
        fake.db.environment = "disposable";
        expect(command).not.toBe("bun");

        return { status: 0 };
      });

      const profiles = '"public"."profiles"';
      const profileCount = SEED_COUNTS[profiles];
      assert.isDefined(profileCount);
      await expect(
        rebuild({
          ...timing,
          settings: settings("preview"),
          mode,
          signoff: "https://github.com/Asymmetric-al/core/issues/1",
          confirmation: `rebuild ${ref}`,
          env: passwords,
          run: fake.run,
          query: (input: Parameters<typeof fake.query>[0]) =>
            input.sql === `SELECT count(*) FROM ${profiles};`
              ? profileCount + 1
              : fake.query(input),
          runCommand: spawnFixture(runCommand),
          requireDisposable: disposable(),
          log: silent,
        }),
      ).rejects.toThrow(/seed.*before Payload/i);
    },
  );

  it("refuses a first rebuild after recording heads, without the census sign-off, or without typed confirmation", async () => {
    const runCommand = vi.fn(() => ({ status: 0 }));
    const marked = fakeDatabase({});
    await expect(
      rebuild({
        ...timing,
        settings: settings(),
        mode: "first",
        signoff: "https://github.com/Asymmetric-al/core/issues/1",
        confirmation: `rebuild ${ref}`,
        query: marked.query,
        runCommand: spawnFixture(runCommand),
        log: silent,
      }),
    ).rejects.toThrow(/recorded head/);
    const unmarked = fakeDatabase({ environment: null });
    await expect(
      rebuild({
        ...timing,
        settings: settings(),
        mode: "first",
        signoff: "yes please",
        confirmation: `rebuild ${ref}`,
        query: unmarked.query,
        runCommand: spawnFixture(runCommand),
        log: silent,
      }),
    ).rejects.toThrow(/census sign-off/);
    await expect(
      rebuild({
        ...timing,
        settings: settings(),
        mode: "first",
        signoff: "https://github.com/Asymmetric-al/core/issues/1",
        confirmation: "rebuild",
        query: unmarked.query,
        runCommand: spawnFixture(runCommand),
        log: silent,
      }),
    ).rejects.toThrow(/to confirm/);
    expect(runCommand).not.toHaveBeenCalled();
  });

  it("migrates Supabase, sets the CMS role passwords, then runs Payload as cms_owner, and checks nothing is left pending", () => {
    const { query, run, events } = fakeDatabase({});
    // The runner's check below reads the CA file the job writes, and the job
    // writes only a CA its own check passed (runStep, withDatabaseCaFile), so
    // these settings carry a real one (phase 15, P3).
    const withRealCa = { ...settings(), databaseCa: REAL_CA };
    const calls: string[][] = [];

    const migrations: { env: NodeJS.ProcessEnv; source: string }[] = [];

    const runCommand = vi.fn(
      (
        command: string,
        args: string[],
        options: Parameters<CommandFixture>[2],
      ) => {
        assert.isDefined(options.env);
        calls.push([
          command,
          ...args.filter((a) => !a.startsWith("postgresql://")),
        ]);
        events.push(command === "bun" ? "payload" : "supabase");

        if (command === "bun") {
          // The runner's own preflight accepts what the release job passes.
          const chosen = resolveCmsMigrationDatabaseUrl(options.env);
          assertCmsMigrationTarget({
            databaseUrl: chosen.databaseUrl,
            supabaseUrl: options.env.NEXT_PUBLIC_SUPABASE_URL,
            approvedProjectRef: options.env.CMS_HOSTED_MIGRATION_REF,
            environment: options.env,
          });
          migrations.push({ env: options.env, source: chosen.source });
        }

        return { status: 0 };
      },
    );

    migrate({
      ...timing,
      settings: withRealCa,
      env: passwords,
      query,
      run,
      runCommand: spawnFixture(runCommand),
      log: silent,
    });
    expect(events).toEqual([
      "supabase",
      "core surface hosts",
      "role password",
      "role password",
      "payload",
      "re-screen tally",
    ]);
    expect(calls[0]).toEqual([
      process.execPath,
      "scripts/supabase-cli.mjs",
      "db",
      "push",
      "--db-url",
      "--yes",
    ]);
    expect(calls[1]).toEqual(["bun", "run", "cms:migrate"]);

    expect(migrations).toHaveLength(1);
    const [payload] = migrations;
    assert.isDefined(payload);
    expect(payload.env.CMS_HOSTED_MIGRATION_ROLE).toBe("cms_owner");
    // WP1.2's runner migrates a hosted CMS schema only through
    // PAYLOAD_MIGRATION_DATABASE_URI, and never through the run-time
    // variable, which holds no cms_owner login here.
    const migrationUri = payload.env.PAYLOAD_MIGRATION_DATABASE_URI;
    assert.isDefined(migrationUri, "PAYLOAD_MIGRATION_DATABASE_URI");
    expect(new URL(migrationUri).username).toBe(`cms_owner.${ref}`);
    expect(payload.env.PAYLOAD_DATABASE_URI ?? "").not.toContain("cms_owner");
    expect(payload.env.SUPABASE_DB_URL).toBe("");
    expect(payload.source).toBe("PAYLOAD_MIGRATION_DATABASE_URI");
  });

  function committedCheckSteps(version: string) {
    return `Before a fresh dispatch, run the committed-check of ${version} (in its header under "Recovery.", or worked out from the file): if it committed, repair its ledger row as docs/ops/release-job.md says under "If the migration committed but its ledger row is missing" and do not run the file again. Only once the check shows that ${version} rolled back, fix what the error above names (the migration, or the data it refuses). Then start a fresh dispatch of the release workflow from branch production (operation release) rather than GitHub's Re-run; db push resumes at the first migration the Supabase ledger does not hold.`;
  }

  const PLAIN_STEPS =
    "Fix what the error above names, then start a fresh dispatch of the release workflow from branch production (operation release) rather than GitHub's Re-run; db push resumes at the first migration the Supabase ledger does not hold.";

  it("says how many of the release's migrations the ledger holds, its head and the first it does not hold, when some were applied (ruling 2)", () => {
    const batch = source.supabase.slice(-5);

    const fake = fakeDatabase({
      supabase: source.supabase.slice(0, -5),
      heads: {
        supabase: migrationAt(source.supabase, -6),
        payload: migrationAt(source.payload, -1),
      },
    });

    const runCommand = vi.fn((_command: string, args: string[]) => {
      if (args.includes("push")) {
        fake.db.supabase = [...fake.db.supabase, ...batch.slice(0, 2)];

        return { status: 1 };
      }

      return { status: 0 };
    });

    let stopped: unknown;

    try {
      migrate({
        ...timing,
        settings: settings(),
        env: passwords,
        query: fake.query,
        run: fake.run,
        runCommand: spawnFixture(runCommand),
        log: silent,
      });
    } catch (error) {
      stopped = error;
    }

    expect(runCommand).toHaveBeenCalledOnce();
    expect(fake.run).not.toHaveBeenCalled();
    assert.instanceOf(stopped, ReleaseStopError);
    const message = stopped.message;
    expect(message).toContain(
      `Supabase migrations failed (exit 1). The Supabase ledger holds 2 of the 5 Supabase migrations this release carries, and its head is ${batch[1]}: the first of them it does not hold is ${batch[2]}, and it does not hold 2 more after it. The 2 it holds stay applied: db push does not roll back a migration the ledger records.`,
    );
    expect(message.split(" Nothing after the push ran")[0]).not.toMatch(
      /stopped at|did not apply|did not run|the one that failed/,
    );
    expect(message).toMatch(
      /Nothing after the push ran: not the Core surface hosts, the CMS role passwords, Payload's migrations, the gates, the heads or the deployment, so nothing was deployed\./,
    );
    expect(message.endsWith(committedCheckSteps(migrationAt(batch, 2)))).toBe(
      true,
    );
    expect(message).not.toMatch(
      /postgres(ql)?:\/\/|pw@|owner-password-fixture/,
    );
  });

  it("still names what the Supabase ledger holds when the Payload ledger cannot be read after the failed push (ruling 2)", () => {
    const batch = source.supabase.slice(-4);

    const fake = fakeDatabase({
      supabase: source.supabase.slice(0, -4),
      heads: {
        supabase: migrationAt(source.supabase, -5),
        payload: migrationAt(source.payload, -1),
      },
    });

    let pushed = false;

    const query = vi.fn((call: { sql: string; databaseUrl: string }) => {
      if (pushed && call.sql.includes("cms.")) {
        throw new Error(
          "read Payload ledger: psql exited 1. permission denied for schema cms",
        );
      }

      return fake.query(call);
    });

    const runCommand = vi.fn((_command: string, _args: string[]) => {
      pushed = true;
      fake.db.supabase = [...fake.db.supabase, migrationAt(batch, 0)];

      return { status: 1 };
    });

    let stopped: unknown;

    try {
      migrate({
        ...timing,
        settings: settings(),
        env: passwords,
        query,
        run: fake.run,
        runCommand: spawnFixture(runCommand),
        log: silent,
      });
    } catch (error) {
      stopped = error;
    }

    assert.instanceOf(stopped, ReleaseStopError);
    const message = stopped.message;
    expect(message).toContain(
      `Supabase migrations failed (exit 1). The Supabase ledger holds 1 of the 4 Supabase migrations this release carries, and its head is ${batch[0]}: the first of them it does not hold is ${batch[1]}, and it does not hold 2 more after it.`,
    );
    expect(message.endsWith(committedCheckSteps(migrationAt(batch, 1)))).toBe(
      true,
    );
  });

  it("says the ledger holds none of the release's migrations, its head and the first it does not hold, when none were applied (ruling 2)", () => {
    const batch = source.supabase.slice(-3);

    const fake = fakeDatabase({
      supabase: source.supabase.slice(0, -3),
      heads: {
        supabase: migrationAt(source.supabase, -4),
        payload: migrationAt(source.payload, -1),
      },
    });

    const runCommand = vi.fn((_command: string, _args: string[]) => ({
      status: 1,
    }));

    let stopped: unknown;

    try {
      migrate({
        ...timing,
        settings: settings(),
        env: passwords,
        query: fake.query,
        run: fake.run,
        runCommand: spawnFixture(runCommand),
        log: silent,
      });
    } catch (error) {
      stopped = error;
    }

    assert.instanceOf(stopped, ReleaseStopError);
    const message = stopped.message;
    expect(message).toContain(
      `Supabase migrations failed (exit 1). The Supabase ledger holds none of the 3 Supabase migrations this release carries, and its head is ${source.supabase.at(-4)}: the first of them it does not hold is ${batch[0]}.`,
    );
    expect(message.endsWith(committedCheckSteps(migrationAt(batch, 0)))).toBe(
      true,
    );
    expect(message.split(" Nothing after the push ran")[0]).not.toMatch(
      /stopped at|did not apply|did not run|the one that failed/,
    );
    expect(fake.run).not.toHaveBeenCalled();
  });

  it("says the ledger holds every migration of the release, and claims nothing about where the push failed, when all were applied (ruling 2)", () => {
    const fake = fakeDatabase({
      supabase: source.supabase.slice(0, -2),
      heads: {
        supabase: migrationAt(source.supabase, -3),
        payload: migrationAt(source.payload, -1),
      },
    });

    const runCommand = vi.fn((_command: string, _args: string[]) => {
      fake.db.supabase = [...source.supabase];

      return { status: 1 };
    });

    expect(() =>
      migrate({
        ...timing,
        settings: settings(),
        env: passwords,
        query: fake.query,
        run: fake.run,
        runCommand: spawnFixture(runCommand),
        log: silent,
      }),
    ).toThrow(
      `Supabase migrations failed (exit 1). The Supabase ledger holds all 2 Supabase migrations this release carries, and its head is ${source.supabase.at(-1)}. Nothing after the push ran: not the Core surface hosts, the CMS role passwords, Payload's migrations, the gates, the heads or the deployment, so nothing was deployed. ${PLAIN_STEPS}`,
    );
    expect(fake.run).not.toHaveBeenCalled();
  });

  it("says the ledger already held every migration of the release before the push, and claims nothing about the push, when nothing was pending (ruling 2)", () => {
    const fake = fakeDatabase({
      supabase: [...source.supabase],
      heads: {
        supabase: migrationAt(source.supabase, -1),
        payload: migrationAt(source.payload, -1),
      },
    });

    const runCommand = vi.fn((_command: string, _args: string[]) => ({
      status: 1,
    }));

    let stopped: unknown;

    try {
      migrate({
        ...timing,
        settings: settings(),
        env: passwords,
        query: fake.query,
        run: fake.run,
        runCommand: spawnFixture(runCommand),
        log: silent,
      });
    } catch (error) {
      stopped = error;
    }

    assert.instanceOf(stopped, ReleaseStopError);
    const message = stopped.message;
    expect(message).toContain(
      `Supabase migrations failed (exit 1). The Supabase ledger already held every Supabase migration of this release before the push, and its head is ${source.supabase.at(-1)}.`,
    );
    expect(message.split(" Nothing after the push ran")[0]).not.toMatch(
      /after applying|stopped at|did not apply/,
    );
    expect(message.endsWith(PLAIN_STEPS)).toBe(true);
    expect(fake.run).not.toHaveBeenCalled();
  });

  it("says when the ledger cannot be read after a failed db push, rather than guess where it stopped (ruling 2)", () => {
    const fake = fakeDatabase({ cmsLogins: ["cms_owner", "cms_runtime"] });
    fake.db.supabase = source.supabase.slice(0, -1);
    let pushed = false;

    const query = vi.fn((call: { sql: string; databaseUrl: string }) => {
      if (
        pushed &&
        call.sql.includes("FROM supabase_migrations.schema_migrations")
      ) {
        throw Object.assign(new Error("private driver detail"), {
          code: "ECONNREFUSED",
        });
      }

      return fake.query(call);
    });

    const runCommand = vi.fn((_command: string, _args: string[]) => {
      pushed = true;

      return { status: 1 };
    });

    let stopped: unknown;

    try {
      migrate({
        ...timing,
        settings: settings(),
        env: passwords,
        query,
        run: fake.run,
        runCommand: spawnFixture(runCommand),
        log: silent,
      });
    } catch (error) {
      stopped = error;
    }

    assert.instanceOf(stopped, ReleaseStopError);
    const message = stopped.message;
    expect(message).toContain(
      "Supabase migrations failed (exit 1). The Supabase ledger could not be read after the push (Could not read the Supabase ledger. The connection failed.), so this run cannot say which migration of this release it does not hold: read supabase_migrations.schema_migrations first.",
    );
    expect(
      message.endsWith(
        committedCheckSteps(
          "the first migration of this release the Supabase ledger does not hold",
        ),
      ),
    ).toBe(true);
  });

  // WP1.6: only the two rebuild operations put the platform's defaults
  // back; a release that migrates in place keeps the chain's own.
  it("leaves default privileges alone when it migrates", () => {
    const fake = fakeDatabase({ cmsLogins: ["cms_owner", "cms_runtime"] });

    const runCommand = vi.fn((_command: string, _args: string[]) => ({
      status: 0,
    }));

    migrate({
      ...timing,
      settings: settings(),
      env: passwords,
      query: fake.query,
      run: fake.run,
      runCommand: spawnFixture(runCommand),
      log: silent,
    });
    expect(fake.events).not.toContain("default privileges");

    for (const [call] of fake.run.mock.calls) {
      expect(call.sql ?? "").not.toMatch(/default privileges/i);
    }

    for (const [, args] of runCommand.mock.calls) {
      expect(args.join(" ")).not.toContain(HOSTED_DEFAULT_PRIVILEGES);
    }
  });

  describe("3b: the migrate step prints how many live releases the name re-screen withdrew", () => {
    const migrateWith = (state: Parameters<typeof fakeDatabase>[0]) => {
      const fake = fakeDatabase({
        cmsLogins: ["cms_owner", "cms_runtime"],
        ...state,
      });

      const lines: string[] = [];

      const runCommand = vi.fn((_command: string, _args: string[]) => ({
        status: 0,
      }));

      let stopped: Error | null = null;

      try {
        migrate({
          ...timing,
          settings: settings(),
          env: passwords,
          query: fake.query,
          run: fake.run,
          runCommand: spawnFixture(runCommand),
          log: (line: string) => {
            lines.push(line);
          },
        });
      } catch (error) {
        assert.instanceOf(error, Error);
        stopped = error;
      }

      const tallies = fake.query.mock.calls.filter(([call]) =>
        call.sql.includes("'site_release.withdrawn_on_rescreen'"),
      );

      return {
        lines: lines.filter((line) => /re-screen/i.test(line)),
        stopped,
        tallies,
      };
    };

    it("logs the committed count, 2, once, after both ledgers hold every migration", () => {
      const { lines, stopped, tallies } = migrateWith({ rescreenWithdrawn: 2 });
      expect(stopped).toBeNull();
      expect(tallies).toHaveLength(1);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/\b2 live release\(s\) withdrawn\b/);
      expect(lines[0]).toMatch(/docs\/ops\/release-job\.md/);
    });

    it("logs zero too", () => {
      const { lines, stopped } = migrateWith({ rescreenWithdrawn: 0 });
      expect(stopped).toBeNull();
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/\b0 live release\(s\) withdrawn\b/);
    });

    it("a failed or unreadable read stops the step with its reason and prints no count", () => {
      const failed = migrateWith({
        rescreenFails:
          "read the name re-screen tally: psql exited 2. ERROR: permission denied",
      });

      expect(failed.stopped).toBeInstanceOf(ReleaseStopError);
      expect(failed.stopped?.message).toMatch(/permission denied/);
      expect(failed.lines).toEqual([]);

      for (const rescreenWithdrawn of [null, -1, 1.5, "3"]) {
        const odd = migrateWith({ rescreenWithdrawn });
        expect(odd.stopped, String(rescreenWithdrawn)).toBeInstanceOf(
          ReleaseStopError,
        );
        expect(odd.lines).toEqual([]);
      }
    });
  });

  // Council round 2, A6a and A6b.
  it("keeps the database password off every command line, and every RELEASE_ variable and ambient PG* setting out of every child", () => {
    vi.stubEnv("RELEASE_DATABASE_URL", databaseUrl);
    vi.stubEnv(
      "RELEASE_CMS_OWNER_PASSWORD",
      passwords.RELEASE_CMS_OWNER_PASSWORD,
    );
    vi.stubEnv(
      "RELEASE_CMS_RUNTIME_PASSWORD",
      passwords.RELEASE_CMS_RUNTIME_PASSWORD,
    );
    vi.stubEnv("PGHOSTADDR", "10.9.9.9");

    try {
      const { query, run } = fakeDatabase({});

      const children: {
        command: string;
        args: string[];
        env: NodeJS.ProcessEnv;
        ca?: string;
      }[] = [];

      migrate({
        ...timing,
        settings: settings(),
        env: passwords,
        query,
        run,
        runCommand: spawnFixture(
          (
            command: string,
            args: string[],
            options: Parameters<CommandFixture>[2],
          ) => {
            assert.isDefined(options.env);

            const ca = options.env.PGSSLROOTCERT
              ? readFileSync(options.env.PGSSLROOTCERT, "utf-8")
              : undefined;

            children.push({ command, args, env: options.env, ca });

            return { status: 0 };
          },
        ),
        log: silent,
      });
      const [cli, payload] = children;
      assert.isDefined(cli, "the Supabase CLI child");
      expect(cli.args).toContain(
        `postgresql://postgres.${ref}@aws-0-us-east-1.pooler.supabase.com:5432/postgres?sslmode=verify-full`,
      );
      expect(cli.args.join(" ")).not.toContain(":pw@");
      expect(cli.env.PGPASSWORD).toBe("pw");

      for (const child of children) {
        expect(
          Object.keys(child.env).filter(
            (key) =>
              key.startsWith("RELEASE_") ||
              (key.startsWith("PG") &&
                !["PGPASSWORD", "PGSSLROOTCERT"].includes(key)),
          ),
          child.command,
        ).toEqual([]);
      }

      // Payload verifies the pooler against the project's CA, and the
      // runner's psql check reads the same CA from a file that is gone after.
      assert.isDefined(payload, "the Payload child");
      const migrationUri = payload.env.PAYLOAD_MIGRATION_DATABASE_URI;
      assert.isDefined(migrationUri, "PAYLOAD_MIGRATION_DATABASE_URI");
      expect(new URL(migrationUri).searchParams.get("sslmode")).toBe(
        "verify-full",
      );
      expect(payload.env.PAYLOAD_DATABASE_SSL_CA).toBe(CA);
      expect(payload.ca).toBe(CA);
      const rootCert = payload.env.PGSSLROOTCERT;
      assert.isDefined(rootCert, "PGSSLROOTCERT");
      expect(existsSync(rootCert)).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  // Review M1: a password in the address's query would reach the CLI's
  // --db-url. The release stops at its target check, before any command.
  it("stops a release whose address carries its password in the query, before any command runs", () => {
    const runCommand = vi.fn(() => ({ status: 0 }));
    const query = vi.fn();

    const withQueryPassword = readReleaseSettings({
      RELEASE_ENVIRONMENT: "production",
      RELEASE_SUPABASE_PROJECT_REF: ref,
      RELEASE_DATABASE_URL: `${databaseUrl}&password=query-secret`,
      RELEASE_CMS_OWNER_PASSWORD: "owner-password-fixture",
      RELEASE_DATABASE_SSL_CA: CA,
    });

    expect(() =>
      migrate({
        ...timing,
        settings: withQueryPassword,
        query,
        runCommand: spawnFixture(runCommand),
        log: silent,
      }),
    ).toThrow(/password in its query.*login part/);
    expect(query).not.toHaveBeenCalled();
    expect(runCommand).not.toHaveBeenCalled();
  });

  it("stops Payload's migration of a TLS target when the release environment holds no CA", () => {
    const runCommand = vi.fn(() => ({ status: 0 }));
    const noCa = { ...settings(), databaseCa: undefined };
    expect(() =>
      payloadMigrate({ settings: noCa, runCommand: spawnFixture(runCommand) }),
    ).toThrow(/RELEASE_DATABASE_SSL_CA is not set/);
    expect(runCommand).not.toHaveBeenCalled();
  });

  it("records both candidate heads in exactly one transaction, so an interruption cannot close just one ledger", () => {
    const fake = fakeDatabase({ ...source });

    const heads = recordHeads({
      settings: settings(),
      query: fake.query,
      run: fake.run,
      together: true,
      log: silent,
    });

    const recorded = {
      supabase: source.supabase.at(-1),
      payload: source.payload.at(-1),
    };

    expect(heads).toEqual(recorded);
    expect(fake.db.heads).toEqual(recorded);
    expect(fake.run).toHaveBeenCalledOnce();
    const call = fake.run.mock.calls[0]?.[0];
    assert.isDefined(call);
    expect(call.sql?.split("\n")).toEqual([
      "BEGIN;",
      String.raw`\getenv supabase_head SUPABASE_HEAD`,
      String.raw`\getenv payload_head PAYLOAD_HEAD`,
      "SELECT platform.record_migration_head('supabase', :'supabase_head');",
      "SELECT platform.record_migration_head('payload', :'payload_head');",
      "COMMIT;",
    ]);
    expect(call.variables).toEqual({
      SUPABASE_HEAD: recorded.supabase,
      PAYLOAD_HEAD: recorded.payload,
    });
  });

  it.each(["supabase", "payload"] as const)(
    "records neither candidate head while the %s ledger is empty",
    (ledger) => {
      const fake = fakeDatabase({ ...source, [ledger]: [] });

      expect(() =>
        recordHeads({
          settings: settings(),
          query: fake.query,
          run: fake.run,
          together: true,
          log: silent,
        }),
      ).toThrow("Both migration heads are required");
      expect(fake.run).not.toHaveBeenCalled();
    },
  );

  it("records the heads the database holds, so an older release never lowers them", () => {
    const newer = "29991231000000";
    const fake = fakeDatabase({ supabase: [...source.supabase, newer] });

    const heads = recordHeads({
      settings: settings(),
      query: fake.query,
      run: fake.run,
      log: silent,
    });

    expect(heads.supabase).toBe(newer);
    expect(fake.db.heads.supabase).toBe(newer);
  });

  it("moves the marker forward only, on a typed confirmation", () => {
    const fake = fakeDatabase({ environment: "shared" });
    expect(() =>
      setEnvironmentMarker({
        settings: settings(),
        marker: "disposable",
        confirmation: `${ref}:disposable`,
        query: fake.query,
        run: fake.run,
        log: silent,
      }),
    ).toThrow(/forward only/);
    expect(() =>
      setEnvironmentMarker({
        settings: settings(),
        marker: "production",
        confirmation: "yes",
        query: fake.query,
        run: fake.run,
        log: silent,
      }),
    ).toThrow(ReleaseStopError);
    setEnvironmentMarker({
      settings: settings(),
      marker: "production",
      confirmation: `${ref}:production`,
      query: fake.query,
      run: fake.run,
      log: silent,
    });
    expect(fake.db.environment).toBe("production");
  });
});

// WP1.6's second hosted rebuild: the step set both CMS passwords anew (same
// values, new SCRAM salts) and logged in through the shared pooler at once,
// which still held the old credentials and refused the login. The step now
// leaves a password alone when its secret already logs in, and after a real
// change waits, within a bound, for the pooler to take the new one.
describe("CMS role passwords through a hosted pooler", () => {
  // Review K4: the preview project's pooler, word for word, after the job's
  // own redaction, on 18 November 2026 (report, section 19). It names the
  // bare role, not `<role>.<ref>`. The fakes below say exactly the same.
  const OBSERVED = {
    wrongPassword:
      'log in as cms_owner: psql exited 2. psql: error: connection to server at "aws-0-us-west-2.pooler.supabase.com" (35.160.209.8), port 5432 failed: FATAL:  password authentication failed for user "cms_owner"',
    noSecret:
      'log in as wp16_probe_nopw: psql exited 2. psql: error: connection to server at "aws-0-us-west-2.pooler.supabase.com" (44.238.118.41), port 5432 failed: FATAL:  (EAUTHQUERY) unsupported or invalid secret format',
    noSecretNodePostgres: "(EAUTHQUERY) unsupported or invalid secret format",
  };

  const PASSWORD_REFUSED = (role: string) =>
    OBSERVED.wrongPassword.replaceAll("cms_owner", role);

  const NO_SECRET = (role: string) =>
    OBSERVED.noSecret.replaceAll("wp16_probe_nopw", role);

  it("reads the pooler's own refusals as refusals for the password", () => {
    expect(classifyLoginRefusal(OBSERVED.wrongPassword, "cms_owner")).toBe(
      "password",
    );
    expect(classifyLoginRefusal(OBSERVED.noSecret, "wp16_probe_nopw")).toBe(
      "password",
    );
    expect(
      classifyLoginRefusal(OBSERVED.noSecretNodePostgres, "wp16_probe_nopw"),
    ).toBe("password");
    // The pooler names the bare role; a refusal naming another stays "other".
    expect(classifyLoginRefusal(OBSERVED.wrongPassword, "cms_runtime")).toBe(
      "other",
    );
  });

  /** Each role answers its logins, in order, from its script: "ok" or an error. */
  function hosted(script: Record<string, string[]>) {
    const clock = { now: 0 };
    const sleeps: number[] = [];

    const query = vi.fn(
      ({
        sql,
        databaseUrl: connectionUrl,
      }: {
        sql: string;
        databaseUrl: string;
      }) => {
        if (sql.includes("FROM pg_roles")) {
          return ["cms_owner", "cms_runtime"];
        }

        if (!sql.includes("current_user")) {
          throw new Error(`unexpected query: ${sql.slice(0, 60)}`);
        }

        const username = decodeURIComponent(new URL(connectionUrl).username);
        const role = username.split(".", 1).join("");
        const logins = script[role];
        assert.isDefined(logins, role);
        const next = logins.shift();

        if (next === undefined) {
          throw new Error(`no more logins for ${role}`);
        }

        if (next !== "ok") {
          throw new Error(next);
        }

        return { user: role };
      },
    );

    const run = vi.fn();
    const lines: string[] = [];

    return {
      query,
      run,
      lines,
      sleeps,
      sleep: (ms: number) => {
        sleeps.push(ms);
        clock.now += ms;
      },
      now: () => clock.now,
      log: (line: string) => {
        lines.push(line);
      },
    };
  }

  const call = (h: ReturnType<typeof hosted>) =>
    setCmsRolePasswords({
      settings: settings(),
      env: passwords,
      query: h.query,
      run: h.run,
      sleep: h.sleep,
      now: h.now,
      log: h.log,
    });

  it("changes nothing when each secret already logs in", () => {
    const h = hosted({ cms_owner: ["ok"], cms_runtime: ["ok"] });
    call(h);
    expect(h.run).not.toHaveBeenCalled();
    expect(h.sleeps).toEqual([]);
    expect(h.lines).toEqual([
      "The cms_owner password already logs in; nothing changed.",
      "The cms_runtime password already logs in; nothing changed.",
    ]);
  });

  it.each([
    ["a wrong password", PASSWORD_REFUSED("cms_owner")],
    [
      "no usable secret (a role made without a password)",
      NO_SECRET("cms_owner"),
    ],
  ])(
    "sets a password refused for %s once, then waits inside the bound until the pooler accepts it",
    (_case, refusal) => {
      const h = hosted({
        cms_owner: [refusal, PASSWORD_REFUSED("cms_owner"), "ok"],
        cms_runtime: ["ok"],
      });

      call(h);
      expect(h.run).toHaveBeenCalledOnce();

      const firstCall = h.run.mock.calls[0];
      assert.isDefined(firstCall);

      const set = z
        .object({
          label: z.string(),
          sql: z.string(),
          variables: z.looseObject({ RELEASE_ROLE_VERIFIER: z.string() }),
        })
        .parse(firstCall[0]);

      expect(set.label).toBe("set cms_owner password");
      expect(set.variables.RELEASE_ROLE_VERIFIER).toMatch(/^SCRAM-SHA-256\$/);
      expect(set.sql).not.toContain(passwords.RELEASE_CMS_OWNER_PASSWORD);
      expect(h.sleeps).toEqual([30_000]);
      expect(h.lines).toEqual([
        "Set the cms_owner password; it logged in on attempt 2, 30 s after the change.",
        "The cms_runtime password already logs in; nothing changed.",
      ]);
    },
  );

  it("fails, naming the role and the bound and nothing secret, when the new password never logs in", () => {
    const refused = PASSWORD_REFUSED("cms_owner");

    const h = hosted({
      cms_owner: [refused, refused, refused, refused],
      cms_runtime: ["ok"],
    });

    let message = "";

    try {
      call(h);
    } catch (error) {
      assert.instanceOf(error, ReleaseStopError);
      message = error.message;
    }

    expect(message).toContain("cms_owner");
    expect(message).toContain("3 attempts over 90 seconds");
    expect(message).not.toContain(passwords.RELEASE_CMS_OWNER_PASSWORD);
    expect(message).not.toContain("SCRAM-SHA-256");
    expect(h.run).toHaveBeenCalledOnce();
    expect(h.sleeps).toEqual([30_000, 60_000]);
  });

  it.each([
    [
      "the role's connection limit",
      'FATAL:  too many connections for role "cms_owner"',
    ],
    ["no route", "connection to server failed: Connection refused"],
    ["TLS", "SSL error: certificate verify failed"],
    [
      "the pooler's circuit breaker",
      "FATAL:  Circuit breaker open: too many authentication failures, new connections are temporarily blocked",
    ],
  ])(
    "sets nothing and stops at once when the login is refused for %s",
    (_case, refusal) => {
      const h = hosted({ cms_owner: [refusal], cms_runtime: ["ok"] });
      expect(() => call(h)).toThrow(ReleaseStopError);
      expect(h.run).not.toHaveBeenCalled();
      expect(h.sleeps).toEqual([]);
    },
  );

  // Review H3: only a refusal that says this password is wrong, or that the
  // role has no usable secret, sets a password. Any other auth-query failure
  // (a timeout, a partial outage) must not: setting the same password again
  // renews the very stale cache the step avoids.
  it.each([
    [
      "an auth query that failed",
      "FATAL:  (EAUTHQUERY) authentication query failed: timeout",
    ],
    [
      "an auth query that found no such user",
      "FATAL:  (EAUTHQUERY) user not found in the database",
    ],
    [
      "an MD5 secret",
      "FATAL:  (EAUTHQUERY) MD5 secrets are not supported for auth_query, use require_user instead",
    ],
    [
      "another user's password",
      'FATAL:  password authentication failed for user "postgres"',
    ],
  ])(
    "sets nothing and stops at once when the pooler reports %s",
    (_case, refusal) => {
      const h = hosted({ cms_owner: [refusal], cms_runtime: ["ok"] });
      expect(() => call(h)).toThrow(
        /refused for a reason other than its password/,
      );
      expect(h.run).not.toHaveBeenCalled();
      expect(h.sleeps).toEqual([]);
    },
  );

  it("stops at once when a verification after the change is refused for another reason", () => {
    const h = hosted({
      cms_owner: [
        PASSWORD_REFUSED("cms_owner"),
        "FATAL:  Circuit breaker open: too many authentication failures, new connections are temporarily blocked",
      ],
      cms_runtime: ["ok"],
    });

    expect(() => call(h)).toThrow(/Circuit breaker open/);
    expect(h.run).toHaveBeenCalledOnce();
    expect(h.sleeps).toEqual([]);
  });

  // Supavisor v2.10.1 (commit 83ca93e1) blocks a client after 10 refused
  // logins in 150 seconds for one project and client address
  // (lib/supavisor/circuit_breaker.ex, :auth_error); hosted's version is not
  // published, so this is an estimate there. The pooler took the new password
  // within about 80 seconds on the preview project. Both roles share one
  // client address in one run.
  it("waits longer than the measured cache, and stays under the pooler's circuit breaker for both roles", () => {
    const at = ROLE_LOGIN_VERIFICATION.attemptsAtSeconds;
    expect(at[0]).toBe(0);
    expect(at.at(-1)).toBeGreaterThanOrEqual(80);
    expect(at.at(-1)).toBeLessThan(150);
    const refusalsPerRole = 1 + at.length;
    expect(2 * refusalsPerRole).toBeLessThan(10);
  });
});

// Review L6: every hosted connection the job opens verifies the server's
// certificate and host name against the project's CA. The job writes
// RELEASE_DATABASE_SSL_CA to a file of its own and names it in the address
// its psql, the reset guard and the Supabase CLI read; Payload has its own
// variable.
describe("the CA file of a hosted release", () => {
  const tempRoot = () => mkdtempSync(path.join(os.tmpdir(), "l6-ca-"));

  it("names a file holding the CA, readable by the job only, in the address, and leaves the rest of it as it was", () => {
    const root = tempRoot();

    try {
      const withQuery = `${databaseUrl}&application_name=release%20job`;

      const base = readReleaseSettings({
        RELEASE_ENVIRONMENT: "production",
        RELEASE_SUPABASE_PROJECT_REF: ref,
        RELEASE_DATABASE_URL: withQuery,
        RELEASE_DATABASE_SSL_CA: REAL_CA,
      });

      const ca = withDatabaseCaFile(base, { tempRoot: root });

      const { databaseUrl: securedUrl, cmsOwnerDatabaseUrl } = z
        .looseObject({
          databaseUrl: z.string(),
          cmsOwnerDatabaseUrl: z.string().optional(),
        })
        .parse(ca.settings);

      const [before, added] = securedUrl.split("&sslrootcert=");
      assert.isDefined(added);
      expect(before).toBe(withQuery);
      const file = decodeURIComponent(added);
      expect(path.dirname(path.dirname(file))).toBe(root);
      expect({
        pem: readFileSync(file, "utf-8"),
        mode: statSync(file).mode & 0o777,
      }).toMatchObject(
        process.platform === "win32"
          ? { pem: REAL_CA }
          : { pem: REAL_CA, mode: 0o600 },
      );

      expect(cmsOwnerDatabaseUrl).toBe(base.cmsOwnerDatabaseUrl);
      ca.remove();
      expect(readdirSync(root)).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each([
    [
      "without RELEASE_DATABASE_SSL_CA",
      { RELEASE_DATABASE_URL: databaseUrl },
      /RELEASE_DATABASE_SSL_CA is not set/,
    ],
    [
      "whose address names its own CA file",
      {
        RELEASE_DATABASE_URL: `${databaseUrl}&sslrootcert=%2Ftmp%2Fother.crt`,
        RELEASE_DATABASE_SSL_CA: REAL_CA,
      },
      /names its own CA file \(sslrootcert\)/,
    ],
  ])("stops a hosted release %s, and writes nothing", (_case, env, message) => {
    const root = tempRoot();

    try {
      const base = readReleaseSettings({
        RELEASE_ENVIRONMENT: "production",
        RELEASE_SUPABASE_PROJECT_REF: ref,
        ...env,
      });

      expect(() => withDatabaseCaFile(base, { tempRoot: root })).toThrow(
        message,
      );
      expect(readdirSync(root)).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("leaves a loopback address as it was, and writes nothing", () => {
    const root = tempRoot();

    try {
      const base = readReleaseSettings({
        RELEASE_ENVIRONMENT: "production",
        RELEASE_SUPABASE_PROJECT_REF: ref,
        RELEASE_DATABASE_URL:
          "postgresql://postgres:postgres@127.0.0.1:57432/wp13r_x",
        RELEASE_ALLOW_LOOPBACK_DATABASE: "1",
      });

      const ca = withDatabaseCaFile(base, { tempRoot: root });
      expect(ca.settings).toBe(base);
      expect(readdirSync(root)).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("runs each step with the file, and removes it when the step fails", async () => {
    const root = tempRoot();
    vi.stubEnv("RUNNER_TEMP", root);
    // No psql: the step's first query fails, after the file was written.
    vi.stubEnv("PSQL_BIN", path.join(root, "no-psql"));

    try {
      const env = {
        RELEASE_ENVIRONMENT: "production",
        RELEASE_SUPABASE_PROJECT_REF: ref,
        RELEASE_DATABASE_URL: databaseUrl,
        RELEASE_DATABASE_SSL_CA: REAL_CA,
      };

      await expect(runStep("preflight", env)).rejects.toThrow(
        /could not run psql \(ENOENT\)/,
      );
      expect(readdirSync(root)).toEqual([]);
      const { RELEASE_DATABASE_SSL_CA: _ca, ...noCa } = env;
      await expect(runStep("preflight", noCa)).rejects.toThrow(
        /RELEASE_DATABASE_SSL_CA is not set/,
      );
      expect(readdirSync(root)).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

// Review M3: RELEASE_DATABASE_SSL_CA is parsed before anything is written:
// exactly one certificate, a CA, valid now. A message says what was found,
// never the content. No fingerprint is pinned: Supabase may rotate its CA.
describe("the project's CA, as the job reads it", () => {
  const settingsWith = (pem: string) =>
    readReleaseSettings({
      RELEASE_ENVIRONMENT: "production",
      RELEASE_SUPABASE_PROJECT_REF: ref,
      RELEASE_DATABASE_URL: databaseUrl,
      RELEASE_DATABASE_SSL_CA: pem,
    });

  const body = (pem: string) => {
    const found = pem
      .split("\n")
      .find((line) => line.length > 40 && !line.startsWith("-"));

    assert.isDefined(found, "a base64 body line");

    return found;
  };

  it.each([
    [
      "no certificate",
      () => "not a certificate",
      undefined,
      /holds no PEM certificate/,
    ],
    [
      "a certificate that is not a CA",
      () => fixture("leaf.crt"),
      undefined,
      /not a CA.*CN=db\.fixture\.test.*SHA-256/,
    ],
    [
      "two certificates",
      () => fixture("two-cas.crt"),
      undefined,
      /holds 2 certificates; it must hold exactly one/,
    ],
    [
      "a certificate and something else",
      () =>
        `${REAL_CA}\n-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n`,
      undefined,
      /something besides one certificate/,
    ],
    [
      "an expired CA",
      () => REAL_CA,
      new Date("2200-01-01T00:00:00Z"),
      /expired on .*2126/,
    ],
    [
      "a CA not valid yet",
      () => REAL_CA,
      new Date("1999-01-01T00:00:00Z"),
      /not valid until/,
    ],
  ])(
    "stops on %s, and says what it found, never the content",
    (_case, pem, now, words) => {
      const root = mkdtempSync(path.join(os.tmpdir(), "m3-ca-"));

      try {
        let message = "";

        try {
          withDatabaseCaFile(settingsWith(pem()), { tempRoot: root, now });
        } catch (error) {
          assert.instanceOf(error, Error);
          message = error.message;
        }

        expect(message).toMatch(words);
        expect(message).toMatch(/RELEASE_DATABASE_SSL_CA/);

        for (const certificate of [REAL_CA, fixture("leaf.crt")]) {
          expect(message).not.toContain(body(certificate));
        }

        expect(readdirSync(root)).toEqual([]);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it("takes a CA whose PEM has Windows line ends or blank lines around it", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "m3-ca-"));

    try {
      const ca = withDatabaseCaFile(
        settingsWith(`\n${REAL_CA.replaceAll("\n", "\r\n")}\n\n`),
        { tempRoot: root },
      );

      ca.remove();
      expect(readdirSync(root)).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

// Review M3: PGREQUIREAUTH, which every hosted libpq connection relies on, is
// silently ignored by a libpq older than 16.
describe("the psql a hosted release needs", () => {
  const run = (stdout: string) =>
    vi.fn(() => ({ status: 0, stdout, stderr: "" }));

  it.each([
    "psql (PostgreSQL) 16.4 (Ubuntu 16.4-0ubuntu0.24.04.2)",
    "psql (PostgreSQL) 17.11",
    "psql (PostgreSQL) 18beta1",
  ])("accepts %s", (stdout) => {
    expect(() =>
      requirePsqlForHostedRelease({ psqlBin: "psql", run: run(stdout) }),
    ).not.toThrow();
  });

  it.each([
    ["psql (PostgreSQL) 15.8", /psql 15\.8.*16 or later.*PGREQUIREAUTH/],
    ["psql (PostgreSQL) 9.6.24", /psql 9\.6.*16 or later/],
    ["something else", /could not read the version of psql/],
  ])("stops on %s", (stdout, words) => {
    expect(() =>
      requirePsqlForHostedRelease({ psqlBin: "psql", run: run(stdout) }),
    ).toThrow(words);
  });

  it("stops when psql cannot run", () => {
    const missing = vi.fn(() => ({
      error: Object.assign(new Error("x"), { code: "ENOENT" }),
    }));

    expect(() =>
      requirePsqlForHostedRelease({ psqlBin: "psql", run: missing }),
    ).toThrow(/could not run psql \(ENOENT\)/);
  });

  it.skipIf(process.platform === "win32")(
    "stops a hosted step on an older psql before it connects, and removes the CA file",
    async () => {
      const root = mkdtempSync(path.join(os.tmpdir(), "m3-psql-"));
      const temp = mkdtempSync(path.join(os.tmpdir(), "m3-temp-"));
      const bin = path.join(root, "psql");
      const connected = path.join(root, "connected");
      writeFileSync(
        bin,
        `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "psql (PostgreSQL) 15.8"; exit 0; fi\ntouch "${connected}"\nexit 2\n`,
        { mode: 0o755 },
      );
      vi.stubEnv("RUNNER_TEMP", temp);
      vi.stubEnv("PSQL_BIN", bin);

      try {
        await expect(
          runStep("preflight", {
            RELEASE_ENVIRONMENT: "production",
            RELEASE_SUPABASE_PROJECT_REF: ref,
            RELEASE_DATABASE_URL: databaseUrl,
            RELEASE_DATABASE_SSL_CA: REAL_CA,
          }),
        ).rejects.toThrow(/psql 15\.8.*16 or later/);
        expect(existsSync(connected)).toBe(false);
        expect(readdirSync(temp)).toEqual([]);
      } finally {
        vi.unstubAllEnvs();
        rmSync(root, { recursive: true, force: true });
        rmSync(temp, { recursive: true, force: true });
      }
    },
  );
});

// Review N1: the job pins no fingerprint, so a CA that Supabase rotates, or
// that expires, must be set again by hand. The stop points at the runbook's
// step for that, which says where the new CA comes from and how to check it;
// it never asks for a comparison the new CA cannot pass.
describe("an expired or rotated CA", () => {
  const RUNBOOK = readFileSync("docs/ops/release-job.md", "utf-8");
  const STEP = "If the CA is rotated or expires";

  it("stops with a pointer to the runbook's step, not to a fingerprint comparison", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "n1-ca-"));

    try {
      let message = "";

      try {
        withDatabaseCaFile(
          readReleaseSettings({
            RELEASE_ENVIRONMENT: "production",
            RELEASE_SUPABASE_PROJECT_REF: ref,
            RELEASE_DATABASE_URL: databaseUrl,
            RELEASE_DATABASE_SSL_CA: REAL_CA,
          }),
          { tempRoot: root, now: new Date("2200-01-01T00:00:00Z") },
        );
      } catch (error) {
        assert.instanceOf(error, Error);
        message = error.message;
      }

      expect(message).toContain(`"${STEP}"`);
      expect(message).toContain("docs/ops/release-job.md");
      expect(message).not.toMatch(/compare its fingerprint/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("has that step in the runbook: where the new CA comes from, how to check it, and the date the current root expires", () => {
    const start = RUNBOOK.indexOf(`### ${STEP}`);
    expect(start).toBeGreaterThan(0);
    const step = RUNBOOK.slice(start, RUNBOOK.indexOf("\n## ", start));
    expect(step).toMatch(/Database settings/);
    expect(step).toMatch(/signed in/);
    expect(step).toMatch(/-subject -issuer -startdate -enddate/);
    expect(step).toMatch(/26 April 2031/);
    expect(step).toMatch(/same pull request/);
  });

  // The last check's P5 (phase 15): a rotation before the expiry date passes
  // the job's read of its CA and shows only as a certificate verification
  // error, which names no step. The step says so, and so do the places that
  // list what a failed step looks like.
  it("sends a certificate verification error to that step", () => {
    const start = RUNBOOK.indexOf(`### ${STEP}`);
    const step = RUNBOOK.slice(start, RUNBOOK.indexOf("\n## ", start));
    expect(step).toMatch(/certificate\s+verify\s+failed/);
    expect(step).toMatch(
      /any\s+certificate\s+verification\s+error\s+in\s+a\s+hosted\s+step\s+leads\s+here/,
    );

    for (const section of [
      "### The database's certificate",
      "### If the CMS role passwords stop a run",
    ]) {
      const from = RUNBOOK.indexOf(section);
      expect(from, section).toBeGreaterThan(0);
      const text = RUNBOOK.slice(from, RUNBOOK.indexOf("\n### ", from + 1));
      expect(text, section).toMatch(/certificate\s+verification\s+error/);
      expect(text, section).toContain("#if-the-ca-is-rotated-or-expires");
    }
  });

  it("sends an owner whose CA does not print the recorded fingerprint to that step", () => {
    const owner = RUNBOOK.slice(
      RUNBOOK.indexOf(
        "2. **Add the secrets and the variable of `release-production`**",
      ),
    );

    const until = owner.slice(0, owner.indexOf("\n3. "));
    expect(until).toContain("80:70:25:AD");
    expect(until).toContain("#if-the-ca-is-rotated-or-expires");
  });
});

describe("AL-2679 WP6 rest: the release gives every Site its presentation", () => {
  const T1 = "00000000-0000-0000-0000-000000000001";
  const T2 = "00000000-0000-0000-0000-000000000002";
  const S1 = "ffbeafc8-f85f-a2c9-5493-d62f5003e3b8";
  const S2 = "5b53f899-8988-6455-fb3d-bb9fe896184c";
  const S3 = "fb579386-29aa-f665-03e5-84adfaaff133";
  const LOOSE = "0b0f4a52-38b4-4c55-a1d2-2b2a3e9f0c11";
  const SWEEP = "scripts/cms/sweep-site-presentations.mjs";

  type Child = {
    args: string[];
    env: NodeJS.ProcessEnv;
    sites: { id: string; tenantId: string }[];
    stdio: unknown;
  };

  function sweeping(
    fake: ReturnType<typeof fakeDatabase>,
    child: (sites: Child["sites"]) => {
      write: Child["sites"];
      status: number;
    } = (sites) => ({ write: sites, status: 0 }),
  ) {
    const children: Child[] = [];

    const runCommand = vi.fn(
      (
        command: string,
        args: string[],
        options: Parameters<CommandFixture>[2],
      ) => {
        assert.isDefined(options.env);

        if (command === "supabase" && args[0] === "--version") {
          return { status: 0, stdout: `${pinnedSupabaseCliVersion()}\n` };
        }

        if (command === "bun" && args[0] === SWEEP) {
          fake.events.push("sweep");
          const sites: unknown = JSON.parse(z.string().parse(options.input));
          assert(
            Array.isArray(sites) && sites.every(isSweptSite),
            "the sweep's input",
          );
          children.push({
            args,
            env: options.env,
            sites,
            stdio: options.stdio,
          });
          const { write, status } = child(sites);

          for (const site of write) {
            fake.db.presentations.push({ id: site.id, tenant: site.tenantId });
          }

          return { status };
        }

        if (args.includes("reset")) {
          fake.events.push("reset");
          fake.db.environment = "disposable";

          return { status: 0 };
        }

        fake.events.push(command === "bun" ? "payload" : "supabase");

        return { status: 0 };
      },
    );

    return { runCommand, children };
  }

  const migrateWith = (
    fake: ReturnType<typeof fakeDatabase>,
    runCommand: CommandFixture,
    log: (line: string) => void = silent,
  ) =>
    migrate({
      ...timing,
      settings: settings(),
      env: passwords,
      query: fake.query,
      run: fake.run,
      runCommand: spawnFixture(runCommand),
      log,
    });

  it("refuses, naming each, a presentation with no Site and one under another tenant than its Site's, before the release's first commit", () => {
    const fake = fakeDatabase({
      presentations: [
        { id: S1, tenant: T1 },
        { id: S2, tenant: T1 },
        { id: LOOSE, tenant: T2 },
      ],
      sites: [
        { id: S1, tenantId: T1 },
        { id: S2, tenantId: T2 },
      ],
    });

    const runCommand = vi.fn(() => ({ status: 0 }));
    let refusal: unknown;

    try {
      migrateWith(fake, runCommand);
    } catch (error) {
      refusal = error;
    }

    assert.instanceOf(refusal, ReleaseStopError);
    const message = refusal.message;
    expect(message).toContain(LOOSE);
    expect(message).toMatch(new RegExp(`${S2}[^;]*${T1}[^;]*${T2}`));
    expect(message).not.toContain(S1);
    expect(message).toMatch(/nothing was migrated or deployed/i);
    expect(message).toContain("docs/ops/release-job.md");
    expect(runCommand).not.toHaveBeenCalled();
    expect(fake.run).not.toHaveBeenCalled();
    expect(() =>
      preflight({ settings: settings(), query: fake.query, log: silent }),
    ).toThrow(LOOSE);
  });

  it("checks no presentation where cms.site_presentations does not exist yet, as before the clean baseline", () => {
    const fake = fakeDatabase({ presentationsTable: false });
    preflight({ settings: settings(), query: fake.query, log: silent });
    const read = fake.query.mock.calls.map(([call]) => call.sql);
    expect(
      read.some((sql) => sql.includes("FROM cms.site_presentations")),
    ).toBe(false);
  });

  it("stops before its first commit when the cms_runtime password the sweep needs is not set", () => {
    const fake = fakeDatabase({});
    const runCommand = vi.fn(() => ({ status: 0 }));

    const withoutRuntime = readReleaseSettings({
      RELEASE_ENVIRONMENT: "production",
      RELEASE_SUPABASE_PROJECT_REF: ref,
      RELEASE_DATABASE_URL: databaseUrl,
      RELEASE_CMS_OWNER_PASSWORD: "owner-password-fixture",
      RELEASE_DATABASE_SSL_CA: CA,
    });

    expect(() =>
      migrate({
        ...timing,
        settings: withoutRuntime,
        env: { ...passwords, RELEASE_CMS_RUNTIME_PASSWORD: undefined },
        query: fake.query,
        run: fake.run,
        runCommand: spawnFixture(runCommand),
        log: silent,
      }),
    ).toThrow(/RELEASE_CMS_RUNTIME_PASSWORD/);
    expect(runCommand).not.toHaveBeenCalled();
    expect(fake.run).not.toHaveBeenCalled();
  });

  it("runs the sweep after Payload's migrations and the ledger check, as cms_runtime over verify-full with a secret made for the run, for the Sites that have none", () => {
    const fake = fakeDatabase({
      presentations: [{ id: S1, tenant: T1 }],
      sites: [
        { id: S1, tenantId: T1 },
        { id: S2, tenantId: T2 },
        { id: S3, tenantId: T2 },
      ],
    });

    const { runCommand, children } = sweeping(fake);
    migrateWith(fake, runCommand);
    expect(fake.events).toEqual([
      "supabase",
      "core surface hosts",
      "role password",
      "role password",
      "payload",
      "re-screen tally",
      "sweep",
    ]);
    expect(children).toHaveLength(1);
    const [child] = children;
    assert.isDefined(child, "the sweep child");
    expect(child.args).toEqual([SWEEP]);
    expect(child.sites).toEqual([
      { id: S2, tenantId: T2 },
      { id: S3, tenantId: T2 },
    ]);
    expect(child.stdio).toEqual(["pipe", "pipe", "pipe"]);
    const runtimeUri = child.env.PAYLOAD_DATABASE_URI;
    assert.isDefined(runtimeUri, "PAYLOAD_DATABASE_URI");
    const runtime = new URL(runtimeUri);
    expect(decodeURIComponent(runtime.username)).toBe(`cms_runtime.${ref}`);
    expect(decodeURIComponent(runtime.password)).toBe(
      passwords.RELEASE_CMS_RUNTIME_PASSWORD,
    );
    expect(runtime.host).toBe("aws-0-us-east-1.pooler.supabase.com:5432");
    expect(runtime.searchParams.getAll("sslmode")).toEqual(["verify-full"]);
    expect(runtime.searchParams.has("sslrootcert")).toBe(false);
    expect(child.env.PAYLOAD_DATABASE_SSL_CA).toBe(CA);
    expect(child.env.PAYLOAD_SECRET).toMatch(/^[0-9a-f]{64}$/);
    expect(Object.values(passwords)).not.toContain(child.env.PAYLOAD_SECRET);
    expect(child.env.PAYLOAD_MIGRATION_DATABASE_URI ?? "").toBe("");
    expect(child.env.CMS_SWEEP_PROJECT_REF).toBe(ref);
    expect(child.env.CMS_SWEEP_ENVIRONMENT).toBe("production");
    expect(child.env.CMS_SWEEP_ALLOW_LOOPBACK ?? "").toBe("");
    expect(
      Object.keys(child.env).filter(
        (key) => key.startsWith("RELEASE_") || key.startsWith("PG"),
      ),
    ).toEqual([]);
    expect(JSON.stringify(child.env)).not.toContain(":pw@");
    const again = fakeDatabase({ sites: [{ id: S1, tenantId: T1 }] });
    const second = sweeping(again);
    migrateWith(again, second.runCommand);
    const children1 = second.children[0];
    assert.isDefined(children1);
    expect(children1.env.PAYLOAD_SECRET).not.toBe(child.env.PAYLOAD_SECRET);
  });

  it("starts no sweep when every Site has its presentation", () => {
    const fake = fakeDatabase({
      presentations: [{ id: S1, tenant: T1 }],
      sites: [{ id: S1, tenantId: T1 }],
    });

    const { runCommand, children } = sweeping(fake);
    migrateWith(fake, runCommand);
    expect(children).toEqual([]);
    expect(fake.events).not.toContain("sweep");
  });

  it("stops after a sweep that stopped part way, says every write is kept and to start a fresh dispatch from branch production, and the next dispatch writes only what is still missing", () => {
    const fake = fakeDatabase({
      sites: [
        { id: S1, tenantId: T1 },
        { id: S2, tenantId: T2 },
      ],
    });

    const failing = sweeping(fake, (sites) => ({
      write: sites.slice(0, 1),
      status: 1,
    }));

    let failureMessage = "";

    try {
      migrateWith(fake, failing.runCommand);
    } catch (error) {
      assert.instanceOf(error, Error);
      failureMessage = error.message;
    }

    expect(failureMessage).toMatch(
      /kept[\s\S]*next fresh dispatch[\s\S]*fresh dispatch[\s\S]*branch production/i,
    );
    expect(failureMessage).not.toMatch(/re-run the release|a re-run writes/i);
    const rerun = sweeping(fake);
    migrateWith(fake, rerun.runCommand);
    expect(rerun.children.map((child) => child.sites)).toEqual([
      [{ id: S2, tenantId: T2 }],
    ]);
    expect(fake.db.presentations).toEqual([
      { id: S1, tenant: T1 },
      { id: S2, tenant: T2 },
    ]);
  });

  it("stops when the sweep ends but a Site it was given still has no presentation", () => {
    const fake = fakeDatabase({ sites: [{ id: S1, tenantId: T1 }] });
    const silentChild = sweeping(fake, () => ({ write: [], status: 0 }));
    expect(() => migrateWith(fake, silentChild.runCommand)).toThrow(S1);
  });

  it("refuses a target the job's target check refuses, before it reads anything or starts Payload", () => {
    const base = settings();
    const runtime = base.cmsRuntimeDatabaseUrl;
    assert.isDefined(runtime, "the cms_runtime connection");

    const policy = z
      .looseObject({ forbiddenRefs: z.array(z.string()) })
      .parse(base.policy);

    for (const changed of [
      { ...base, policy: { ...policy, forbiddenRefs: [ref] } },
      {
        ...base,
        cmsRuntimeDatabaseUrl: runtime.replace(
          `cms_runtime.${ref}`,
          "cms_runtime.zyxwvutsrqponmlkjihg",
        ),
      },
      {
        ...base,
        cmsRuntimeDatabaseUrl: runtime.replace("cms_runtime.", "cms_owner."),
      },
      {
        ...base,
        cmsRuntimeDatabaseUrl: runtime.replace("verify-full", "require"),
      },
      { ...base, cmsRuntimeDatabaseUrl: undefined },
    ]) {
      const query = vi.fn();
      const runCommand = vi.fn<CommandFixture>();
      expect(() =>
        sweepSitePresentations({
          settings: changed,
          query,
          runCommand: spawnFixture(runCommand),
          log: silent,
        }),
      ).toThrow(ReleaseStopError);
      expect(query).not.toHaveBeenCalled();
      expect(runCommand).not.toHaveBeenCalled();
    }
  });

  it.each(["first", "disposable"] as const)(
    "%s rebuild: runs the sweep after Payload's migrations",
    async (mode) => {
      const fake = fakeDatabase({
        environment: mode === "first" ? null : "disposable",
        sites: [{ id: S1, tenantId: T1 }],
      });

      const { runCommand, children } = sweeping(fake);
      await rebuild({
        ...timing,
        settings: settings(mode === "first" ? "production" : "preview"),
        mode,
        signoff: "https://github.com/Asymmetric-al/core/issues/1",
        confirmation: `rebuild ${ref}`,
        env: passwords,
        query: fake.query,
        run: fake.run,
        runCommand: spawnFixture(runCommand),
        requireDisposable: disposable(),
        log: silent,
      });
      expect(fake.events.slice(-2)).toEqual(["payload", "sweep"]);
      expect(children.map((child) => child.sites)).toEqual([
        [{ id: S1, tenantId: T1 }],
      ]);
    },
  );

  it.each(["first", "disposable"] as const)(
    "%s rebuild: stops before it resets anything when the cms_runtime password the sweep needs is not set",
    async (mode) => {
      const fake = fakeDatabase({
        environment: mode === "first" ? null : "disposable",
      });

      const runCommand = vi.fn(() => ({ status: 0 }));

      const withoutRuntime = readReleaseSettings({
        RELEASE_ENVIRONMENT: mode === "first" ? "production" : "preview",
        RELEASE_SUPABASE_PROJECT_REF: ref,
        RELEASE_DATABASE_URL: databaseUrl,
        RELEASE_CMS_OWNER_PASSWORD: "owner-password-fixture",
        RELEASE_DATABASE_SSL_CA: CA,
      });

      await expect(
        rebuild({
          ...timing,
          settings: withoutRuntime,
          mode,
          signoff: "https://github.com/Asymmetric-al/core/issues/1",
          confirmation: `rebuild ${ref}`,
          env: { ...passwords, RELEASE_CMS_RUNTIME_PASSWORD: undefined },
          query: fake.query,
          run: fake.run,
          runCommand: spawnFixture(runCommand),
          requireDisposable: disposable(),
          log: silent,
        }),
      ).rejects.toThrow(/RELEASE_CMS_RUNTIME_PASSWORD/);
      expect(runCommand).not.toHaveBeenCalled();
      expect(fake.run).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["shorter than 32 characters", "x".repeat(31)],
    ["holding a space", `${"y".repeat(20)} ${"y".repeat(20)}`],
    ["equal to the cms_owner password", passwords.RELEASE_CMS_OWNER_PASSWORD],
  ])(
    "a cms_runtime password %s stops migrate before its first commit, and both rebuilds before their reset",
    async (_label, bad) => {
      const env = { ...passwords, RELEASE_CMS_RUNTIME_PASSWORD: bad };

      const settingsFor = (environment: "production" | "preview") =>
        readReleaseSettings({
          RELEASE_ENVIRONMENT: environment,
          RELEASE_SUPABASE_PROJECT_REF: ref,
          RELEASE_DATABASE_URL: databaseUrl,
          RELEASE_CMS_OWNER_PASSWORD: passwords.RELEASE_CMS_OWNER_PASSWORD,
          RELEASE_CMS_RUNTIME_PASSWORD: bad,
          RELEASE_DATABASE_SSL_CA: CA,
        });

      const refusal = /RELEASE_CMS_RUNTIME_PASSWORD|different passwords/;
      const fake = fakeDatabase({});
      const runCommand = vi.fn(() => ({ status: 0 }));
      expect(() =>
        migrate({
          ...timing,
          settings: settingsFor("production"),
          env,
          query: fake.query,
          run: fake.run,
          runCommand: spawnFixture(runCommand),
          log: silent,
        }),
      ).toThrow(refusal);
      expect(runCommand).not.toHaveBeenCalled();
      expect(fake.run).not.toHaveBeenCalled();

      for (const mode of ["first", "disposable"] as const) {
        const target = fakeDatabase({
          environment: mode === "first" ? null : "disposable",
        });

        const commands = vi.fn(() => ({ status: 0 }));
        await expect(
          rebuild({
            ...timing,
            settings: settingsFor(mode === "first" ? "production" : "preview"),
            mode,
            signoff: "https://github.com/Asymmetric-al/core/issues/1",
            confirmation: `rebuild ${ref}`,
            env,
            query: target.query,
            run: target.run,
            runCommand: spawnFixture(commands),
            requireDisposable: disposable(),
            log: silent,
          }),
        ).rejects.toThrow(refusal);
        expect(commands).not.toHaveBeenCalled();
        expect(target.run).not.toHaveBeenCalled();
      }
    },
  );

  it("reports what the sweep's process printed only through the release's redaction, never the run's Payload secret or the cms_runtime password", () => {
    const fake = fakeDatabase({ sites: [{ id: S1, tenantId: T1 }] });
    let secret = "";

    const runCommand = vi.fn(
      (
        command: string,
        args: string[],
        options: Parameters<CommandFixture>[2],
      ) => {
        assert.isDefined(options.env);

        if (command === "bun" && args[0] === SWEEP) {
          const sent = options.env.PAYLOAD_SECRET;
          assert.isDefined(sent, "PAYLOAD_SECRET");
          secret = sent;

          return {
            status: 1,
            stdout: `starting the sweep, secret ${secret}\n`,
            stderr: `sweep-site-presentations: connect failed for ${options.env.PAYLOAD_DATABASE_URI} (secret ${secret}, password "${passwords.RELEASE_CMS_RUNTIME_PASSWORD}", raw ${passwords.RELEASE_CMS_RUNTIME_PASSWORD})\n`,
          };
        }

        fake.events.push(command === "bun" ? "payload" : "supabase");

        return { status: 0 };
      },
    );

    const lines: string[] = [];
    let message = "";

    try {
      migrateWith(fake, runCommand, (line) => {
        lines.push(line);
      });
    } catch (error) {
      assert.instanceOf(error, Error);
      message = error.message;
    }

    const printed = [...lines, message].join("\n");
    expect(message).toMatch(
      /kept[\s\S]*fresh dispatch[\s\S]*branch production/i,
    );
    expect(message).not.toMatch(/re-run the release|a re-run writes/i);
    expect(printed).toContain("connect failed");
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    expect(printed).not.toContain(secret);
    expect(printed).not.toContain(passwords.RELEASE_CMS_RUNTIME_PASSWORD);
    expect(printed).not.toMatch(/postgres(?:ql)?:\/\//);
  });

  it("instructs a fresh dispatch from branch production rather than GitHub's Re-run when the sweep stops (#2874 item 4)", () => {
    expect(SWEEP_RERUN).toMatch(/fresh dispatch/i);
    expect(SWEEP_RERUN).toMatch(/branch production/i);
    expect(SWEEP_RERUN).toMatch(/operation release/i);
    expect(SWEEP_RERUN).toMatch(/GitHub's Re-run/i);
    expect(SWEEP_RERUN).not.toMatch(/re-run the release/i);
  });

  it("scrubs the cms_runtime password in the percent-encoded form the sweep's PAYLOAD_DATABASE_URI carries (#2839, item zero 3)", () => {
    const special = `p@ss/w:rd%#?[]^|${"q".repeat(20)}`;
    const env = { ...passwords, RELEASE_CMS_RUNTIME_PASSWORD: special };
    const fake = fakeDatabase({ sites: [{ id: S1, tenantId: T1 }] });
    let raw = "";

    const runCommand = vi.fn(
      (
        command: string,
        args: string[],
        options: Parameters<CommandFixture>[2],
      ) => {
        assert.isDefined(options.env);

        if (command === "bun" && args[0] === SWEEP) {
          const runtimeUri = options.env.PAYLOAD_DATABASE_URI;
          assert.isDefined(runtimeUri, "PAYLOAD_DATABASE_URI");
          raw = new URL(runtimeUri).password;

          return {
            status: 1,
            stdout: "",
            stderr: `sweep-site-presentations: auth failed with ${raw} after ${special}\n`,
          };
        }

        fake.events.push(command === "bun" ? "payload" : "supabase");

        return { status: 0 };
      },
    );

    const lines: string[] = [];
    let message = "";

    try {
      migrate({
        ...timing,
        settings: readReleaseSettings({
          RELEASE_ENVIRONMENT: "production",
          RELEASE_SUPABASE_PROJECT_REF: ref,
          RELEASE_DATABASE_URL: databaseUrl,
          RELEASE_CMS_OWNER_PASSWORD: "owner-password-fixture",
          RELEASE_CMS_RUNTIME_PASSWORD: special,
          RELEASE_DATABASE_SSL_CA: CA,
        }),
        env,
        query: fake.query,
        run: fake.run,
        runCommand: spawnFixture(runCommand),
        log: (line: string) => {
          lines.push(line);
        },
      });
    } catch (error) {
      assert.instanceOf(error, Error);
      message = error.message;
    }

    const printed = [...lines, message].join("\n");
    expect(raw).not.toBe("");
    expect(raw).not.toBe(special);
    expect(printed).toContain("auth failed");
    expect(printed).not.toContain(raw);
    expect(printed).not.toContain(special);
  });

  it("says what its number is: the Sites handed to the sweep, each of which has its presentation afterwards", () => {
    const fake = fakeDatabase({
      presentations: [{ id: S1, tenant: T1 }],
      sites: [
        { id: S1, tenantId: T1 },
        { id: S2, tenantId: T2 },
        { id: S3, tenantId: T2 },
      ],
    });

    const { runCommand } = sweeping(fake);
    const lines: string[] = [];
    expect(
      sweepSitePresentations({
        settings: settings(),
        query: fake.query,
        runCommand: spawnFixture(runCommand),
        log: (line: string) => {
          lines.push(line);
        },
      }),
    ).toEqual({ handed: 2 });
    const text = lines.join("\n");
    expect(text).toMatch(/handed 2 Site/);
    expect(text).not.toMatch(/\bwr(?:ote|iting)\b/);
  });

  it("stops, naming it, when a Payload migration is still pending after Payload exits successfully, and starts no sweep (guard)", () => {
    const pending = migrationAt(source.payload, -1);

    const fake = fakeDatabase({
      payload: source.payload.slice(0, -1),
      sites: [{ id: S1, tenantId: T1 }],
    });

    const { runCommand, children } = sweeping(fake);
    expect(() => migrateWith(fake, runCommand)).toThrow(
      new RegExp(`still pending[\\s\\S]*${pending}`),
    );
    expect(fake.events).toContain("payload");
    expect(children).toEqual([]);
  });

  it.each(["first", "disposable"] as const)(
    "%s rebuild: stops, naming it, when a Payload migration is still pending after Payload exits successfully, and starts no sweep",
    async (mode) => {
      const pending = migrationAt(source.payload, -1);

      const fake = fakeDatabase({
        environment: mode === "first" ? null : "disposable",
        payload: source.payload.slice(0, -1),
        sites: [{ id: S1, tenantId: T1 }],
      });

      const { runCommand, children } = sweeping(fake);
      await expect(
        rebuild({
          ...timing,
          settings: settings(mode === "first" ? "production" : "preview"),
          mode,
          signoff: "https://github.com/Asymmetric-al/core/issues/1",
          confirmation: `rebuild ${ref}`,
          env: passwords,
          query: fake.query,
          run: fake.run,
          runCommand: spawnFixture(runCommand),
          requireDisposable: disposable(),
          log: silent,
        }),
      ).rejects.toThrow(new RegExp(`still pending[\\s\\S]*${pending}`));
      expect(fake.events).toContain("payload");
      expect(children).toEqual([]);
    },
  );
});

describe("Core surface hosts: the reviewed file, the write after the push, the read-back", () => {
  const HOSTS = {
    production: {
      donor_account: "donor.asymmetric.al",
      missionary: "missionary.asymmetric.al",
      staff: "admin.asymmetric.al",
    },
  };

  type HostPair = { surface: string; host: string };

  const PAIRS: [HostPair, HostPair, HostPair] = [
    { surface: "donor_account", host: "donor.asymmetric.al" },
    { surface: "missionary", host: "missionary.asymmetric.al" },
    { surface: "staff", host: "admin.asymmetric.al" },
  ];

  const isHostWrite = (call: { variables?: Record<string, string> }) =>
    Object.keys(call.variables ?? {}).some((key) =>
      key.startsWith("RELEASE_CORE_HOST_"),
    );

  function temporaryRoot() {
    const root = mkdtempSync(path.join(os.tmpdir(), "release-hosts-"));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));

    for (const directory of [
      "scripts/release",
      "supabase/migrations",
      "apps/admin/src/migrations",
    ]) {
      mkdirSync(path.join(root, directory), { recursive: true });
    }

    writeFileSync(path.join(root, "supabase/seed.sql"), "");

    return root;
  }

  function migrateHosts(
    options: {
      root?: string;
      surfaceHosts?: unknown;
      state?: Parameters<typeof fakeDatabase>[0];
      environment?: "production" | "preview";
    } = {},
  ) {
    const fake = fakeDatabase({
      cmsLogins: ["cms_owner", "cms_runtime"],
      ...options.state,
    });

    const runCommand = vi.fn((command: string, _args: string[]) => {
      fake.events.push(command === "bun" ? "payload" : "supabase");

      return { status: 0 };
    });

    const lines: string[] = [];
    let stopped: Error | null = null;

    try {
      const input = {
        ...timing,
        settings: settings(options.environment ?? "production"),
        env: passwords,
        root: options.root,
        query: fake.query,
        run: fake.run,
        runCommand: spawnFixture(runCommand),
        log: (line: string) => {
          lines.push(line);
        },
      };

      migrate(
        "surfaceHosts" in options
          ? { ...input, surfaceHosts: options.surfaceHosts }
          : input,
      );
    } catch (error) {
      assert.instanceOf(error, Error);
      stopped = error;
    }

    const rows = [...fake.db.coreSurfaceHosts].sort((a, b) =>
      a.surface.localeCompare(b.surface),
    );

    return { fake, runCommand, lines, stopped, rows };
  }

  function expectRefusedBeforePush(
    result: ReturnType<typeof migrateHosts>,
    pattern: RegExp,
  ) {
    expect(result.stopped).toBeInstanceOf(ReleaseStopError);
    expect(result.stopped?.message).toMatch(pattern);
    expect(result.stopped?.message).toMatch(
      /scripts\/release\/core-surface-hosts\.json/,
    );
    expect(result.stopped?.message).toMatch(/nothing was migrated/i);
    expect(result.runCommand).not.toHaveBeenCalled();
    expect(result.fake.run).not.toHaveBeenCalled();
  }

  it("refuses before the push a missing environment entry or an invalid production entry", () => {
    expect.assertions(24);
    expectRefusedBeforePush(
      migrateHosts({ surfaceHosts: {} }),
      /no Core surface hosts for the production release/,
    );
    expectRefusedBeforePush(
      migrateHosts({ surfaceHosts: { production: "donor.asymmetric.al" } }),
      /production/,
    );
    expectRefusedBeforePush(
      migrateHosts({ surfaceHosts: { production: "no-core-surface-hosts" } }),
      /production/,
    );
    expectRefusedBeforePush(
      migrateHosts({ environment: "preview", surfaceHosts: HOSTS }),
      /no Core surface hosts for the preview release/,
    );
  });

  it("runs the database-only preview release through migrate, gates and record-heads without touching the host table", () => {
    const result = migrateHosts({
      environment: "preview",
      state: { coreSurfaceHostsTable: false, cmsLogins: [] },
    });

    expect(result.stopped).toBeNull();
    expect(result.lines).toContainEqual(
      expect.stringMatching(/preview.*no Core surface hosts/i),
    );
    expect(
      result.fake.query.mock.calls.some(([call]) =>
        call.sql.includes("private.core_surface_hosts"),
      ),
    ).toBe(false);
    expect(result.fake.events).toEqual([
      "supabase",
      "role password",
      "role password",
      "payload",
      "re-screen tally",
    ]);
    const entries = [["schema:public", "public"]];
    const replay = buildFingerprint(entries);

    const replayFingerprintFile = path.join(
      temporaryRoot(),
      "fingerprint.json",
    );

    writeFileSync(replayFingerprintFile, JSON.stringify(replay));
    const target = settings("preview");
    expect(
      gates({
        settings: target,
        replayFingerprintFile,
        query: () => entries,
        catalogGates: () => ({ ok: true, report: "passed" }),
        log: silent,
      }).digest,
    ).toBe(replay.digest);
    recordHeads({
      settings: target,
      query: result.fake.query,
      run: result.fake.run,
      log: silent,
    });
    expect(
      result.fake.run.mock.calls.flatMap(
        ([call]) => call.variables?.RELEASE_LEDGER ?? [],
      ),
    ).toEqual(["supabase", "payload"]);
  });

  it.each([
    [
      "a missing surface",
      { donor_account: "donor.asymmetric.al", staff: "admin.asymmetric.al" },
      /missionary/,
    ],
    [
      "an extra surface",
      { ...HOSTS.production, operations: "ops.asymmetric.al" },
      /operations/,
    ],
  ])("refuses before the push %s", (_label, entry, pattern) => {
    expect.assertions(6);
    expectRefusedBeforePush(
      migrateHosts({ surfaceHosts: { production: entry } }),
      pattern,
    );
  });

  it.each([
    "",
    "   ",
    "localhost:3130",
    "127.0.0.1",
    "http://admin.asymmetric.al",
    "https://admin.asymmetric.al",
    "Admin.asymmetric.al",
    "admin.asymmetric.al.",
    "admin..example",
    "admin.-x.example",
    "admin.x-.example",
    `${"a".repeat(64)}.example`,
    ["a".repeat(63), "b".repeat(63), "c".repeat(63), "d".repeat(62)].join("."),
    "admin.asymmetric.al/",
    "admin.asymmetric.al:443",
    "admin",
    42,
    null,
  ])(
    "refuses before the push a wrong staff host (%j), naming the surface",
    (host) => {
      expect.assertions(6);
      expectRefusedBeforePush(
        migrateHosts({
          surfaceHosts: { production: { ...HOSTS.production, staff: host } },
        }),
        /staff/,
      );
    },
  );

  it("writes exactly the file's three pairs after the push in one transaction, and reads them back before the CMS role passwords", () => {
    const result = migrateHosts({
      surfaceHosts: HOSTS,
      state: { cmsLogins: [] },
    });

    expect(result.stopped).toBeNull();
    expect(result.rows).toEqual(PAIRS);

    const writes = result.fake.run.mock.calls.filter(([call]) =>
      isHostWrite(call),
    );

    expect(writes).toHaveLength(1);
    const write1 = writes[0];
    assert.isDefined(write1);
    const [write] = write1;
    expect(write.variables).toEqual({
      RELEASE_CORE_HOST_DONOR_ACCOUNT: "donor.asymmetric.al",
      RELEASE_CORE_HOST_MISSIONARY: "missionary.asymmetric.al",
      RELEASE_CORE_HOST_STAFF: "admin.asymmetric.al",
    });
    expect(write.sql).toMatch(
      /BEGIN;[\s\S]*INSERT INTO private\.core_surface_hosts[\s\S]*ON CONFLICT \(surface\) DO UPDATE[\s\S]*COMMIT;/,
    );
    const events = result.fake.events;
    expect(events.indexOf("core surface hosts")).toBe(
      events.indexOf("supabase") + 1,
    );
    expect(events.indexOf("role password")).toBeGreaterThan(
      events.indexOf("core surface hosts"),
    );

    const writtenAt =
      result.fake.run.mock.invocationCallOrder[
        result.fake.run.mock.calls.findIndex(([call]) => isHostWrite(call))
      ];

    assert.isDefined(writtenAt);

    const readsAfter = result.fake.query.mock.calls.filter(([call], index) => {
      const readAt = result.fake.query.mock.invocationCallOrder[index];

      return (
        call.sql.includes("FROM private.core_surface_hosts") &&
        readAt !== undefined &&
        readAt > writtenAt
      );
    });

    expect(readsAfter.length).toBeGreaterThan(0);
    expect(
      result.lines.find((line) =>
        line.includes("Core surface hosts: verified"),
      ),
    ).toMatch(
      /donor_account donor\.asymmetric\.al.*missionary missionary\.asymmetric\.al.*staff admin\.asymmetric\.al/,
    );
  });

  it("stops after the push, before the CMS role passwords, Payload and the deployment, when private.core_surface_hosts does not exist after the migrations", () => {
    const result = migrateHosts({
      surfaceHosts: HOSTS,
      state: { coreSurfaceHostsTable: false },
    });

    expect(result.stopped).toBeInstanceOf(ReleaseStopError);
    expect(result.stopped?.message).toMatch(
      /private\.core_surface_hosts does not exist after the migrations/,
    );
    expect(result.stopped?.message).toMatch(/nothing was deployed/i);
    expect(result.fake.events).toEqual(["supabase"]);
  });

  it.each([
    [
      "a write that changed no row",
      { hostWriteLost: true },
      /donor_account.*give\.asymmetric\.al/,
    ],
    [
      "a lost write over two correct pairs",
      { hostWriteLost: true, coreSurfaceHosts: PAIRS.slice(0, 2) },
      /staff: expected .*found no row/,
    ],
    [
      "a lost write over an empty table",
      { hostWriteLost: true, coreSurfaceHosts: [] },
      /donor_account: expected .*found no row.*missionary: expected .*found no row.*staff: expected .*found no row/,
    ],
    [
      "a row the file does not name",
      {
        hostWriteLost: true,
        coreSurfaceHosts: [
          ...PAIRS,
          { surface: "operations", host: "ops.asymmetric.al" },
        ],
      },
      /operations/,
    ],
    [
      "two rows for one surface",
      {
        hostWriteLost: true,
        coreSurfaceHosts: [
          ...PAIRS,
          { surface: "staff", host: "other.asymmetric.al" },
        ],
      },
      /staff/,
    ],
  ])(
    "stops before the CMS role passwords and Payload when the read-back differs from the file: %s",
    (_label, state, pattern) => {
      const result = migrateHosts({ surfaceHosts: HOSTS, state });
      expect(result.stopped).toBeInstanceOf(ReleaseStopError);
      expect(result.stopped?.message).toMatch(
        /private\.core_surface_hosts did not read back as written/,
      );
      expect(result.stopped?.message).toMatch(pattern);
      expect(result.fake.events).toEqual(["supabase", "core surface hosts"]);
      expect(
        result.lines.filter((line) => line.includes("moved from")),
      ).toEqual([]);
    },
  );

  it("runs again after a release that stopped between the push and the write: preflight reads no surface-host row", () => {
    const result = migrateHosts({
      surfaceHosts: HOSTS,
      state: { coreSurfaceHosts: [] },
    });

    expect(result.stopped).toBeNull();
    expect(result.rows).toEqual(PAIRS);

    const loopback = fakeDatabase({
      environment: "production",
      coreSurfaceHosts: [{ surface: "staff", host: "localhost:3130" }],
    });

    expect(() =>
      preflight({
        settings: settings(),
        query: loopback.query,
        log: silent,
      }),
    ).not.toThrow();
  });

  const ACCOUNT_ZONE = "donor.asymmetric.al";

  const WITH_ZONE = {
    production: { ...HOSTS.production, donor_account_zone: ACCOUNT_ZONE },
  };

  const ZONED_PAIRS = PAIRS.map((pair) =>
    pair.surface === "donor_account"
      ? { ...pair, account_zone: ACCOUNT_ZONE }
      : pair,
  );

  it("writes the donor account zone the file names with the hosts, reads it back, and says what changes for donors", () => {
    const result = migrateHosts({
      surfaceHosts: WITH_ZONE,
      state: { coreSurfaceHosts: [...PAIRS] },
    });

    expect(result.stopped).toBeNull();
    expect(result.rows).toEqual(ZONED_PAIRS);

    const [write] = result.fake.run.mock.calls
      .filter(([call]) => isHostWrite(call))
      .map(([call]) => call);

    expect(write?.variables).toMatchObject({
      RELEASE_CORE_HOST_DONOR_ACCOUNT: "donor.asymmetric.al",
      RELEASE_CORE_ACCOUNT_ZONE: ACCOUNT_ZONE,
    });
    expect(write?.sql).toContain(
      String.raw`\getenv account_zone RELEASE_CORE_ACCOUNT_ZONE`,
    );
    expect(result.lines).toContainEqual(
      expect.stringMatching(
        /verified donor_account donor\.asymmetric\.al with the account zone donor\.asymmetric\.al/,
      ),
    );
    expect(result.lines).toContainEqual(
      expect.stringMatching(
        /account zone written: new donor links lead below donor\.asymmetric\.al/,
      ),
    );

    const unchanged = migrateHosts({
      surfaceHosts: WITH_ZONE,
      state: { coreSurfaceHosts: [...ZONED_PAIRS] },
    });

    expect(unchanged.stopped).toBeNull();
    expect(
      unchanged.lines.filter((line) => line.includes("account zone written")),
    ).toEqual([]);
  });

  it("takes the donor account zone out when the file no longer names it, and says which links end", () => {
    const result = migrateHosts({
      surfaceHosts: HOSTS,
      state: { coreSurfaceHosts: [...ZONED_PAIRS] },
    });

    expect(result.stopped).toBeNull();
    expect(result.rows).toEqual(PAIRS);

    const [write] = result.fake.run.mock.calls
      .filter(([call]) => isHostWrite(call))
      .map(([call]) => call);

    expect(write?.variables).not.toHaveProperty("RELEASE_CORE_ACCOUNT_ZONE");
    expect(write?.sql).toContain("('donor_account', :'donor_account', NULL)");
    expect(result.lines).toContainEqual(
      expect.stringMatching(
        /account zone taken out: links issued below donor\.asymmetric\.al stop working/,
      ),
    );
  });

  it.each([
    [1, "1 donor account has a login of its own, and its donor"],
    [12, "12 donor accounts have a login of their own, and their donors"],
  ])(
    "keeps the donor account zone while %i donor accounts have a login of their own, and writes nothing",
    (donorLogins, words) => {
      const moved = ZONED_PAIRS.map((pair) =>
        pair.surface === "staff"
          ? { ...pair, host: "old-admin.asymmetric.al" }
          : pair,
      );

      const result = migrateHosts({
        surfaceHosts: HOSTS,
        state: { donorLogins, coreSurfaceHosts: moved },
      });

      expect(result.stopped?.message).toContain(
        `This release would take the donor account zone ${ACCOUNT_ZONE} away, but ${words} could not sign in without it. Nothing was written to private.core_surface_hosts.`,
      );
      expect(result.stopped?.message).toContain("donor_account_zone");
      expect(result.stopped?.message).not.toMatch(
        /Could not write|may or may not be live|donor_logins_bound/,
      );
      expect(result.rows).toEqual(moved);
    },
  );

  it("changes one donor account zone for another, or writes the first one, with donor logins there, and takes a zone out while none is bound", () => {
    for (const [file, donorLogins, before, after] of [
      [
        {
          production: {
            ...HOSTS.production,
            donor_account_zone: "account.asymmetric.al",
          },
        },
        3,
        ZONED_PAIRS,
        "account.asymmetric.al",
      ],
      [WITH_ZONE, 3, PAIRS, ACCOUNT_ZONE],
      [HOSTS, 3, PAIRS, null],
      [HOSTS, 0, ZONED_PAIRS, null],
    ] as const) {
      const result = migrateHosts({
        surfaceHosts: file,
        state: { donorLogins, coreSurfaceHosts: [...before] },
      });

      expect(result.stopped).toBeNull();
      expect(
        result.rows.find(({ surface }) => surface === "donor_account")
          ?.account_zone ?? null,
      ).toBe(after);
    }
  });

  it("stops when the donor account zone does not read back as the file has it", () => {
    for (const [file, rows, pattern] of [
      [
        WITH_ZONE,
        PAIRS,
        /donor_account: expected the account zone donor\.asymmetric\.al, found none/,
      ],
      [
        HOSTS,
        ZONED_PAIRS,
        /donor_account: expected no account zone, found donor\.asymmetric\.al/,
      ],
    ] as const) {
      const result = migrateHosts({
        surfaceHosts: file,
        state: { hostWriteLost: true, coreSurfaceHosts: [...rows] },
      });

      expect(result.stopped?.message).toMatch(
        /private\.core_surface_hosts did not read back as written/,
      );
      expect(result.stopped?.message).toMatch(pattern);
    }
  });

  it("takes a donor account zone apart from the shared donor host as well", () => {
    const zone = "account.asymmetric.al";

    const result = migrateHosts({
      surfaceHosts: {
        production: { ...HOSTS.production, donor_account_zone: zone },
      },
      state: { coreSurfaceHosts: [...PAIRS] },
    });

    expect(result.stopped).toBeNull();
    expect(result.rows).toContainEqual({
      surface: "donor_account",
      host: "donor.asymmetric.al",
      account_zone: zone,
    });
  });

  it.each([
    "",
    null,
    42,
    "https://account.asymmetric.al",
    "account.asymmetric.al:443",
    "Account.asymmetric.al",
    "account",
    "account.localhost",
    ["a".repeat(63), "b".repeat(63), "c".repeat(61), "d"].join("."),
    "asymmetric.al",
    "admin.asymmetric.al",
    "missionary.asymmetric.al",
    "donor.example.org",
    "donor.notasymmetric.al",
    "donor.asymmetric.al.example.org",
  ])("refuses before the push a wrong donor account zone (%j)", (zone) => {
    expect.assertions(6);
    expectRefusedBeforePush(
      migrateHosts({
        surfaceHosts: {
          production: { ...HOSTS.production, donor_account_zone: zone },
        },
      }),
      /donor_account_zone/,
    );
  });

  it("says below which names a donor account zone may stand", () => {
    const { stopped } = migrateHosts({
      surfaceHosts: {
        production: {
          ...HOSTS.production,
          donor_account_zone: "donor.example.org",
        },
      },
    });

    expect(stopped?.message).toContain(
      'donor_account_zone: host "donor.example.org" must end in .asymmetric.al or .asymmetrical.org',
    );
  });

  it.each([
    "donor.asymmetric.al",
    "development-donor.asymmetric.al",
    "account.asymmetrical.org",
    "asymmetric.al",
    "asymmetrical.org",
    "donor.example.org",
    "donor.notasymmetric.al",
    "donor.asymmetric.al:443",
    "account.localhost",
    "account.localhost:3005",
  ])(
    "takes the donor account zone %s only if the donor app serves it, with a local one refused",
    (zone) => {
      const served = donorAccountZone({ DONOR_ACCOUNT_ZONE: zone });

      const { stopped } = migrateHosts({
        surfaceHosts: {
          production: { ...HOSTS.production, donor_account_zone: zone },
        },
        state: { coreSurfaceHosts: [...PAIRS] },
      });

      expect(stopped === null).toBe(
        served !== null && !served.host.endsWith(".localhost"),
      );
    },
  );

  it("knows the same Core names as the donor app", () => {
    expect(ACCOUNT_ZONE_SUFFIXES).toEqual(CORE_SUFFIXES);
  });

  const OLD_STAFF = [
    { surface: "donor_account", host: "donor.asymmetric.al" },
    { surface: "missionary", host: "missionary.asymmetric.al" },
    { surface: "staff", host: "old-admin.asymmetric.al" },
  ];

  const WRITE = "<the host write ran>";
  const CLAIMS_A_MOVE = /moved from|stops working|stopped working/;

  type MoveFake = ReturnType<typeof fakeDatabase>;

  function moveStaff(
    options: {
      run?: (
        call: Parameters<MoveFake["run"]>[0],
      ) => ReturnType<MoveFake["run"]> | undefined;
      query?: (
        call: Parameters<MoveFake["query"]>[0],
      ) => ReturnType<MoveFake["query"]> | undefined;
    } = {},
  ) {
    const fake = fakeDatabase({ coreSurfaceHosts: [...OLD_STAFF] });
    const lines: string[] = [];
    let written = false;

    const run = vi.fn((call: Parameters<typeof fake.run>[0]) => {
      if (isHostWrite(call)) {
        lines.push(WRITE);
      }

      const result = options.run?.(call) ?? fake.run(call);

      if (isHostWrite(call)) {
        written = true;
      }

      return result;
    });

    const query = vi.fn(
      (call: Parameters<typeof fake.query>[0]) =>
        (written ? options.query?.(call) : undefined) ?? fake.query(call),
    );

    let stopped: Error | null = null;

    try {
      writeCoreSurfaceHosts({
        settings: settings(),
        hosts: PAIRS,
        query,
        run,
        log: (line: string) => {
          lines.push(line);
        },
      });
    } catch (error) {
      assert.instanceOf(error, Error);
      stopped = error;
    }

    return { fake, lines, stopped, writeAt: lines.indexOf(WRITE) };
  }

  it("says a moved host is planned before the write, and reports it moved only after the write commits and reads back", () => {
    const moved = moveStaff();
    expect(moved.stopped).toBeNull();
    expect(moved.writeAt).toBeGreaterThan(-1);
    const before = moved.lines.slice(0, moved.writeAt);
    expect(before).toContainEqual(
      expect.stringMatching(
        /staff: a move from old-admin\.asymmetric\.al to admin\.asymmetric\.al is planned/,
      ),
    );
    expect(before.join("\n")).not.toMatch(CLAIMS_A_MOVE);
    const after = moved.lines.slice(moved.writeAt + 1);

    const verifiedAt = after.findIndex((line) =>
      line.includes("Core surface hosts: verified"),
    );

    const notes = after.filter((line) => line.includes("moved from"));
    expect(notes).toEqual([
      expect.stringMatching(
        /staff moved from old-admin\.asymmetric\.al to admin\.asymmetric\.al: every link, landing and pending invitation issued on old-admin\.asymmetric\.al stops working/,
      ),
    ]);
    const [move] = notes;
    assert.isDefined(move);
    expect(after.indexOf(move)).toBeGreaterThan(verifiedAt);
    expect(verifiedAt).toBeGreaterThan(-1);

    const unchanged = migrateHosts({
      surfaceHosts: HOSTS,
      state: { coreSurfaceHosts: [...PAIRS] },
    });

    expect(unchanged.stopped).toBeNull();
    expect(
      unchanged.lines.filter((line) => /planned|moved from/.test(line)),
    ).toEqual([]);
  });

  it("claims no move when the write fails, and tells the operator to read the mapping before acting on it", () => {
    const failed = moveStaff({
      run: (call) => {
        if (isHostWrite(call)) {
          throw new Error(
            "write the Core surface hosts: psql exited 3. ERROR:  canceling statement due to lock timeout",
          );
        }
      },
    });

    expect(failed.stopped).toBeInstanceOf(ReleaseStopError);
    const message = failed.stopped?.message ?? "";
    expect(message).toMatch(/^Could not write the Core surface hosts: /);
    expect(message).toMatch(/lock timeout/);
    expect(message).toMatch(
      /staff from old-admin\.asymmetric\.al to admin\.asymmetric\.al/,
    );
    expect(message).toMatch(/whether the write committed is not known/i);
    expect(message).toContain(
      "SELECT surface, host, account_zone FROM private.core_surface_hosts ORDER BY surface;",
    );
    expect(message).toMatch(/before acting on/);
    expect(message).toMatch(/start a fresh dispatch/);
    expect(failed.lines.join("\n")).not.toMatch(CLAIMS_A_MOVE);
    expect(failed.fake.db.coreSurfaceHosts).toEqual(OLD_STAFF);
  });

  it("says a write whose read-back cannot connect may already be live and is unverified, with the same fresh-dispatch recovery", () => {
    const unread = moveStaff({
      query: (call) => {
        if (call.sql.includes("private.core_surface_hosts")) {
          throw new Error(
            'check whether private.core_surface_hosts exists: psql exited 2. psql: error: connection to server at "aws-0-us-east-1.pooler.supabase.com" failed: Connection refused',
          );
        }
      },
    });

    expect(unread.stopped).toBeInstanceOf(ReleaseStopError);
    const message = unread.stopped?.message ?? "";
    expect(message).not.toMatch(/Could not write/);
    expect(message).toMatch(/read-back failed/);
    expect(message).toMatch(/Connection refused/);
    expect(message).toMatch(/may already be live and is unverified/);
    expect(message).toMatch(
      /staff from old-admin\.asymmetric\.al to admin\.asymmetric\.al/,
    );
    expect(message).toContain(
      "start a fresh dispatch of the release workflow from branch production (operation release) rather than GitHub's Re-run",
    );
    expect(unread.lines.join("\n")).not.toMatch(CLAIMS_A_MOVE);
  });

  it.each([
    ["a missing surface", PAIRS.slice(0, 2)],
    ["a repeated surface", [PAIRS[0], PAIRS[1], PAIRS[1]]],
    [
      "a surface the table does not hold",
      [
        PAIRS[0],
        PAIRS[1],
        { surface: "staff', 'x'); --", host: "admin.asymmetric.al" },
      ],
    ],
    ["a fourth pair", [...PAIRS, { surface: "staff", host: "x.example" }]],
  ])(
    "the write refuses hosts with %s before it reads or writes the database",
    (_label, hosts) => {
      const fake = fakeDatabase({});
      expect(() => {
        writeCoreSurfaceHosts({
          settings: settings(),
          hosts,
          query: fake.query,
          run: fake.run,
          log: silent,
        });
      }).toThrow(/must name each of donor_account, missionary, staff once/);
      expect(fake.query).not.toHaveBeenCalled();
      expect(fake.run).not.toHaveBeenCalled();
    },
  );

  it("writes exactly the trio read from the release root", () => {
    const root = temporaryRoot();

    const longest = [
      "a".repeat(63),
      "b".repeat(63),
      "c".repeat(63),
      "d".repeat(61),
    ].join(".");

    const production = {
      donor_account: "give.example",
      missionary: "work.example",
      staff: longest,
    };

    writeFileSync(
      path.join(root, "scripts/release/core-surface-hosts.json"),
      JSON.stringify({ production }),
    );
    const result = migrateHosts({ root });
    expect(result.stopped).toBeNull();
    expect(
      result.fake.run.mock.calls
        .filter(([call]) => isHostWrite(call))
        .map(([call]) => call.variables),
    ).toEqual([
      {
        RELEASE_CORE_HOST_DONOR_ACCOUNT: "give.example",
        RELEASE_CORE_HOST_MISSIONARY: "work.example",
        RELEASE_CORE_HOST_STAFF: longest,
      },
    ]);
  });

  it.each([
    ["missing", null, /ENOENT/],
    ["malformed", "{", /not JSON/],
  ] as const)(
    "refuses a %s host file at the release root",
    (_label, content, pattern) => {
      expect.assertions(6);
      const root = temporaryRoot();

      if (content !== null) {
        writeFileSync(
          path.join(root, "scripts/release/core-surface-hosts.json"),
          content,
        );
      }

      expectRefusedBeforePush(migrateHosts({ root }), pattern);
    },
  );

  it("the repository's file maps each surface to the production domain the release promotes for its app", () => {
    const file: unknown = JSON.parse(
      readFileSync("scripts/release/core-surface-hosts.json", "utf-8"),
    );

    assert(isJsonObject(file) && "production" in file, "a production host map");
    expect(file.production).toEqual({
      donor_account: PRODUCTION_HOSTS.donor,
      missionary: PRODUCTION_HOSTS.missionary,
      staff: PRODUCTION_HOSTS.admin,
    });
    const result = migrateHosts();
    expect(result.stopped).toBeNull();
    expect(result.rows).toEqual(PAIRS);
  });
});
