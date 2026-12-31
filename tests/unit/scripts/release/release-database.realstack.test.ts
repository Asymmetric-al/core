// Real-stack tests of the release job's database steps. They need a
// disposable Postgres: set RELEASE_IT_ADMIN_DATABASE_URL (see
// support/test-database.ts). The WP1.1 SQL is replaced by a stub of the
// contract the release code assumes.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";

import { afterAll, assert, describe, expect, it, test, vi } from "vitest";

import { psqlConnection } from "../../../../scripts/lib/psql.mjs";
import {
  readAppliedMigrations,
  readSupabaseLedger,
} from "../../../../scripts/release/lib/ledgers.mjs";
import { runPsql } from "../../../../scripts/release/lib/postgres.mjs";
import { scramSha256Verifier } from "../../../../scripts/release/lib/scram.mjs";
import { listSourceMigrations } from "../../../../scripts/release/migration-heads.mjs";
import {
  countPublishedLogins,
  readReleaseHealth,
  readReleaseSettings,
  replaceSeededLoginPasswords,
  readStateAfterFailedReset,
  setCmsRolePasswords,
  writeCoreSurfaceHosts,
} from "../../../../scripts/release/release-database.mjs";
import {
  CONTRACT_STUB_SQL,
  IN_MIGRATE_JOB,
  LEDGER_SQL,
  MARK_DISPOSABLE_SQL,
  adminDatabaseUrl,
  createDatabase,
  dropDatabase,
  psql,
} from "./support/test-database";

const ref = "wp13rtestprojectrefx";

function isMigrationName(value: unknown): value is string {
  return typeof value === "string";
}

const listed = listSourceMigrations({ root: process.cwd() });
const sourceSupabase = listed.supabase;
const sourcePayload = listed.payload;

assert(sourceSupabase.every(isMigrationName), "a Supabase migration version");

assert(sourcePayload.every(isMigrationName), "a Payload migration name");

const source = { supabase: sourceSupabase, payload: sourcePayload };
const created: string[] = [];

function database(label: string, { contract = true, marker = true } = {}) {
  const db = createDatabase(label);
  created.push(db.name);
  psql(db.url, LEDGER_SQL);

  if (contract) {
    psql(db.url, CONTRACT_STUB_SQL);
  }

  if (contract && marker) {
    psql(db.url, MARK_DISPOSABLE_SQL);
  }

  return db;
}

function applyLedgers(url: string, supabase: string[], payload: string[]) {
  const values = (list: string[], render: (v: string) => string) =>
    list.length ? list.map(render).join(",") : null;

  const s = values(supabase, (v) => `('${v}')`);
  const p = values(payload, (v) => `('${v}', 1)`);

  if (s) {
    psql(
      url,
      `INSERT INTO supabase_migrations.schema_migrations (version) VALUES ${s};`,
    );
  }

  if (p) {
    psql(url, `INSERT INTO cms.payload_migrations (name, batch) VALUES ${p};`);
  }
}

function step(name: string, url: string, extra: Record<string, string> = {}) {
  const result = spawnSync(
    process.execPath,
    ["scripts/release/release-database.mjs", name],
    {
      encoding: "utf-8",
      shell: false,
      env: {
        ...process.env,
        RELEASE_ENVIRONMENT: "preview",
        RELEASE_SUPABASE_PROJECT_REF: ref,
        RELEASE_DATABASE_URL: url,
        RELEASE_ALLOW_LOOPBACK_DATABASE: "1",
        ...extra,
      },
    },
  );

  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

afterAll(() => {
  for (const name of created) {
    dropDatabase(name);
  }
});

test.runIf(IN_MIGRATE_JOB && !adminDatabaseUrl)(
  "the migrate job sets RELEASE_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(adminDatabaseUrl).not.toBe(""),
);

describe.skipIf(!adminDatabaseUrl)(
  "release database steps (real stack)",
  // Each test spawns node and psql several times; slow on loaded hosts.
  { timeout: 180_000 },
  () => {
    // Review K3: while postgres's defaults in public grant anon or
    // authenticated, migrate would create everything new there open to both.
    const OPEN_DEFAULTS_SQL = `DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
    END $$;
    ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT SELECT ON TABLES TO anon;`;

    const settingsFor = (url: string) =>
      readReleaseSettings({
        RELEASE_ENVIRONMENT: "preview",
        RELEASE_SUPABASE_PROJECT_REF: ref,
        RELEASE_DATABASE_URL: url,
        RELEASE_ALLOW_LOOPBACK_DATABASE: "1",
      });

    it("refuses the LOGIN role's Supabase and Payload existence checks until it has schema usage", () => {
      const db = database("ledger_reader");
      const reader = `wp13r_reader_${randomBytes(4).toString("hex")}`;
      const versions = ["20261101000000", "20261102000000"];
      applyLedgers(db.url, versions, []);
      const readerUrl = new URL(db.url);
      readerUrl.username = reader;
      readerUrl.password = randomBytes(32).toString("hex");
      readerUrl.searchParams.delete("password");
      const input = { databaseUrl: readerUrl.toString() };
      runPsql({
        databaseUrl: db.url,
        sql: `\\getenv verifier RELEASE_ROLE_VERIFIER\nCREATE ROLE ${reader} LOGIN PASSWORD :'verifier';`,
        variables: {
          RELEASE_ROLE_VERIFIER: scramSha256Verifier(readerUrl.password),
        },
      });

      try {
        expect(psql(input.databaseUrl, "SELECT current_user")).toBe(reader);
        expect(
          psql(
            input.databaseUrl,
            "SELECT has_schema_privilege('supabase_migrations', 'USAGE')",
          ),
        ).toBe("f");
        expect(() => {
          readSupabaseLedger(input);
        }).toThrow(
          /^Could not check for the Supabase ledger\. The database refused the read\.$/,
        );
        psql(
          db.url,
          `
          GRANT USAGE ON SCHEMA supabase_migrations TO ${reader};
          GRANT SELECT ON supabase_migrations.schema_migrations TO ${reader};
        `,
        );
        expect(
          psql(
            db.url,
            `SELECT has_schema_privilege('${reader}', 'cms', 'USAGE')`,
          ),
        ).toBe("f");
        expect(readSupabaseLedger(input)).toEqual(versions);
        expect(() => readAppliedMigrations(input)).toThrow(
          /^Could not check for the migration ledgers\. The database refused the read\.$/,
        );
        psql(db.url, `GRANT USAGE ON SCHEMA cms TO ${reader}`);
        expect(() => readAppliedMigrations(input)).toThrow(
          /^Could not read the Payload ledger\. The database refused the read\.$/,
        );
      } finally {
        psql(db.url, `DROP OWNED BY ${reader}; DROP ROLE ${reader}`);
      }
    });

    it("refuses at preflight a database whose postgres defaults in public are open to anon", () => {
      const db = database("defaults_open");
      applyLedgers(db.url, source.supabase, source.payload);
      psql(db.url, OPEN_DEFAULTS_SQL);
      const result = step("preflight", db.url);
      expect(result.status).toBe(1);
      expect(result.output).toMatch(/default privileges.*anon/i);
    });

    it("refuses a global grant inherited by new public tables without a schema default", () => {
      const db = database("global_default");
      applyLedgers(db.url, source.supabase, source.payload);
      psql(db.url, "SELECT platform.advance_environment('production')");

      for (const ledger of ["supabase", "payload"] as const) {
        psql(
          db.url,
          `SELECT platform.record_migration_head('${ledger}', '${source[ledger].at(-1)}')`,
        );
      }

      psql(db.url, OPEN_DEFAULTS_SQL.replace(" IN SCHEMA public", ""));
      psql(db.url, "CREATE TABLE public.inherits_default (id integer)");
      expect(
        psql(
          db.url,
          "SELECT has_table_privilege('anon', 'public.inherits_default', 'SELECT')",
        ),
      ).toBe("t");
      expect(
        psql(
          db.url,
          "SELECT count(*) FROM pg_default_acl WHERE defaclnamespace = 'public'::regnamespace",
        ),
      ).toBe("0");
      const policy = { RELEASE_ENVIRONMENT: "production" };
      const result = step("preflight", db.url, policy);
      expect(result.status).toBe(1);
      expect(result.output).toMatch(/global.*IN SCHEMA public/is);
      expect(result.output).toMatch(
        /ALTER DEFAULT PRIVILEGES FOR ROLE postgres.*REVOKE/is,
      );
      expect(result.output).toMatch(/first-rebuild.*only.*no head/is);
      expect(result.output).not.toMatch(
        /a rebuild stopped|rebuild the database/i,
      );
      psql(
        db.url,
        "ALTER DEFAULT PRIVILEGES FOR ROLE postgres REVOKE SELECT ON TABLES FROM anon",
      );
      expect(step("preflight", db.url, policy).status).toBe(0);
    });

    it.each(["", "IN SCHEMA public"])(
      "refuses a default table grant to PUBLIC (scope: %j)",
      (scope) => {
        const db = database("public_grantee");
        applyLedgers(db.url, source.supabase, source.payload);
        const defaults = `ALTER DEFAULT PRIVILEGES FOR ROLE postgres ${scope}`;
        psql(db.url, `${defaults} GRANT SELECT ON TABLES TO PUBLIC`);
        const result = step("preflight", db.url);
        expect(result.status).toBe(1);
        expect(result.output).toMatch(/anon, authenticated, or PUBLIC/);
        psql(db.url, `${defaults} REVOKE SELECT ON TABLES FROM PUBLIC`);
        expect(step("preflight", db.url).status).toBe(0);
      },
    );

    it("reads the marker and those defaults after a failed reset, with and without the platform schema", () => {
      const marked = database("after_reset_marked");
      expect(
        readStateAfterFailedReset({ settings: settingsFor(marked.url) }),
      ).toEqual({ marker: "disposable", open: false });
      const bare = database("after_reset_bare", { contract: false });
      psql(bare.url, OPEN_DEFAULTS_SQL);
      expect(
        readStateAfterFailedReset({ settings: settingsFor(bare.url) }),
      ).toEqual({ marker: null, open: true });
    });

    it("missing health does not erase a recorded head or a protected marker", () => {
      for (const marker of ["shared", null]) {
        const db = database("partial_contract", { marker: false });
        psql(db.url, "DROP FUNCTION public.platform_health()");

        if (marker) {
          psql(
            db.url,
            "INSERT INTO platform.environment(kind) VALUES ('shared')",
          );
        } else {
          psql(
            db.url,
            `SELECT platform.record_migration_head('supabase','${source.supabase.at(-1)}')`,
          );
        }

        const result = step("first-rebuild", db.url, {
          RELEASE_ENVIRONMENT: "production",
          RELEASE_CENSUS_SIGNOFF:
            "https://github.com/Asymmetric-al/core/issues/2671",
          RELEASE_CONFIRMATION: `rebuild ${ref}`,
          RELEASE_SEED_LOGIN_PASSWORD: "",
        });

        expect(result.status).toBe(1);
        expect(result.output).toMatch(
          marker ? /marked shared/ : /recorded head/i,
        );
      }
    });

    it("passes preflight on an up-to-date disposable database", () => {
      const db = database("preflight_ok");
      applyLedgers(db.url, source.supabase, source.payload);
      const result = step("preflight", db.url);
      expect(result.output).toContain("is marked disposable");
      expect(result.status).toBe(0);
    });

    it.each([
      ["disposable", ["supabase", "payload"], "census", /recorded head/i],
      ["disposable", ["supabase"], "census", /recorded head/i],
      ["disposable", ["payload"], "census", /recorded head/i],
      [null, ["payload"], "census", /recorded head/i],
      ["shared", [], "census", /marked shared/],
      ["production", [], "census", /marked production/],
      ["disposable", [], "empty-project", /census.*link/i],
      [null, [], "empty-project", /census.*link/i],
      [null, [], "census", /RELEASE_SEED_LOGIN_PASSWORD/],
      ["disposable", [], "census", /RELEASE_SEED_LOGIN_PASSWORD/],
    ] as const)(
      "first-rebuild guard: marker=%s heads=%j signoff=%s",
      (marker, ledgers, signoff, expected) => {
        const db = database("first_guard", { marker: false });

        if (marker) {
          psql(
            db.url,
            `INSERT INTO platform.environment (kind) VALUES ('${marker}')`,
          );
        }

        for (const ledger of ledgers) {
          psql(
            db.url,
            `SELECT platform.record_migration_head('${ledger}', '${source[ledger].at(-1)}')`,
          );
        }

        const result = step("first-rebuild", db.url, {
          RELEASE_ENVIRONMENT: "production",
          RELEASE_SEED_LOGIN_PASSWORD: "",
          RELEASE_CONFIRMATION: `rebuild ${ref}`,
          RELEASE_CENSUS_SIGNOFF:
            signoff === "census"
              ? "https://github.com/Asymmetric-al/core/issues/2671"
              : signoff,
        });

        expect(result.status).toBe(1);
        expect(result.output).toMatch(expected);
      },
    );

    it.each([false, true])(
      "empty-project without any ledger: marker present=%s",
      (marked) => {
        const db = createDatabase("empty_guard");
        created.push(db.name);

        if (marked) {
          psql(
            db.url,
            "CREATE SCHEMA platform; CREATE TABLE platform.environment(kind text); INSERT INTO platform.environment VALUES ('disposable')",
          );
        }

        const result = step("first-rebuild", db.url, {
          RELEASE_ENVIRONMENT: "production",
          RELEASE_CONFIRMATION: `rebuild ${ref}`,
          RELEASE_CENSUS_SIGNOFF: "empty-project",
          RELEASE_SEED_LOGIN_PASSWORD: "",
        });

        expect(result.status).toBe(1);
        expect(result.output).toMatch(
          marked
            ? /not empty.*census sign-off link/i
            : /RELEASE_SEED_LOGIN_PASSWORD.*nothing was reset/s,
        );
      },
    );

    it("the missing Payload ledger is pending; first-only preflight refuses until the first head is recorded", () => {
      const db = database("before_payload");
      applyLedgers(db.url, source.supabase, []);
      psql(db.url, "DROP TABLE cms.payload_migrations;");
      expect(
        readStateAfterFailedReset({ settings: settingsFor(db.url) }),
      ).toEqual({ marker: "disposable", open: false });

      const refused = step("preflight", db.url, {
        RELEASE_ENVIRONMENT: "production",
      });

      expect(refused.status).toBe(1);
      expect(refused.output).toMatch(/no recorded head.*first-rebuild/s);
      psql(
        db.url,
        `SELECT platform.record_migration_head('supabase', '${source.supabase.at(-1)}')`,
      );

      const result = step("preflight", db.url, {
        RELEASE_ENVIRONMENT: "production",
      });

      expect(result.status).toBe(0);
      expect(result.output).toContain(
        `payload: ${source.payload.length} pending, database head none`,
      );
    });

    it("stops a release that carries an out-of-order migration, naming it", () => {
      const db = database("out_of_order");
      const skipped = source.supabase[10];
      applyLedgers(
        db.url,
        source.supabase.filter((version) => version !== skipped),
        source.payload,
      );
      const result = step("preflight", db.url);
      expect(result.status).toBe(1);
      expect(result.output).toMatch(/out of order/);
      expect(result.output).toContain(skipped);
      expect(result.output).not.toContain("postgres:postgres");
    });

    it("stops a release that carries a Payload migration behind the Payload ledger's head, naming it (836 c, B4-P1-2b)", () => {
      const db = database("payload_out_of_order");
      const behind = source.payload[2];
      applyLedgers(
        db.url,
        source.supabase,
        source.payload.filter((name) => name !== behind),
      );
      const result = step("preflight", db.url);
      expect(result.status).toBe(1);
      expect(result.output).toContain(
        `1 payload migration(s) out of order: ${behind} precede the database head ${source.payload.at(-1)}`,
      );
      expect(result.output).toMatch(/nothing was migrated or deployed/);
      expect(result.output).not.toContain("postgres:postgres");
    });

    it("refuses a database with no marker, and one with no health function", () => {
      const unmarked = database("unmarked", { marker: false });
      expect(step("preflight", unmarked.url).output).toMatch(
        /no environment marker/,
      );
      const bare = database("bare", { contract: false });
      expect(step("preflight", bare.url).output).toMatch(/predates WP1/);
    });

    it("records the database's heads and reads them back through the health function", () => {
      const db = database("heads");
      applyLedgers(db.url, source.supabase, source.payload);
      const result = step("record-heads", db.url);
      expect(result.status).toBe(0);

      const settings = readReleaseSettings({
        RELEASE_ENVIRONMENT: "preview",
        RELEASE_SUPABASE_PROJECT_REF: ref,
        RELEASE_DATABASE_URL: db.url,
        RELEASE_ALLOW_LOOPBACK_DATABASE: "1",
      });

      expect(readReleaseHealth({ databaseUrl: settings.databaseUrl })).toEqual({
        environment: "disposable",
        heads: {
          supabase: source.supabase.at(-1),
          payload: source.payload.at(-1),
        },
      });
    });

    it("moves the marker forward on confirmation and refuses to move it back", () => {
      const db = database("marker");
      expect(
        step("set-marker", db.url, {
          RELEASE_MARKER: "shared",
          RELEASE_CONFIRMATION: `${ref}:shared`,
        }).status,
      ).toBe(0);

      const back = step("set-marker", db.url, {
        RELEASE_MARKER: "disposable",
        RELEASE_CONFIRMATION: `${ref}:disposable`,
      });

      expect(back.status).toBe(1);
      expect(back.output).toMatch(/forward only/);
      expect(psql(db.url, "SELECT kind FROM platform.environment;")).toBe(
        "shared",
      );
    });

    it("sets login role passwords as SCRAM verifiers and proves each role can log in", () => {
      const db = database("roles");
      const suffix = randomBytes(3).toString("hex");
      const owner = `wp13r_owner_${suffix}`;
      const runtime = `wp13r_runtime_${suffix}`;
      psql(db.url, `CREATE ROLE ${owner} LOGIN; CREATE ROLE ${runtime} LOGIN;`);

      try {
        const settings = readReleaseSettings({
          RELEASE_ENVIRONMENT: "preview",
          RELEASE_SUPABASE_PROJECT_REF: ref,
          RELEASE_DATABASE_URL: db.url,
          RELEASE_ALLOW_LOOPBACK_DATABASE: "1",
        });

        const env = {
          WP13R_OWNER_PASSWORD: randomBytes(24).toString("base64url"),
          WP13R_RUNTIME_PASSWORD: randomBytes(24).toString("base64url"),
        };

        const log: string[] = [];
        setCmsRolePasswords({
          settings,
          env,
          roles: {
            [owner]: "WP13R_OWNER_PASSWORD",
            [runtime]: "WP13R_RUNTIME_PASSWORD",
          },
          log: (line: string) => {
            log.push(line);
          },
        });
        expect(log).toHaveLength(2);

        const verifier = (role: string) =>
          psql(
            adminDatabaseUrl,
            `SELECT rolpassword FROM pg_authid WHERE rolname = '${role}';`,
          );

        const stored = verifier(owner);
        expect(stored.startsWith("SCRAM-SHA-256$4096:")).toBe(true);
        expect(stored).not.toContain(env.WP13R_OWNER_PASSWORD);

        // WP1.6: a secret that already logs in changes nothing, so a hosted
        // pooler never holds a stale verifier; a rotated secret is set once.
        const roles = {
          [owner]: "WP13R_OWNER_PASSWORD",
          [runtime]: "WP13R_RUNTIME_PASSWORD",
        };

        const runtimeStored = verifier(runtime);
        const again: string[] = [];
        setCmsRolePasswords({
          settings,
          env,
          roles,
          log: (line: string) => {
            again.push(line);
          },
        });
        expect(again).toEqual([
          `The ${owner} password already logs in; nothing changed.`,
          `The ${runtime} password already logs in; nothing changed.`,
        ]);
        expect(verifier(owner)).toBe(stored);
        expect(verifier(runtime)).toBe(runtimeStored);

        const rotated = {
          ...env,
          WP13R_OWNER_PASSWORD: randomBytes(24).toString("base64url"),
        };

        const rotation: string[] = [];
        let clock = 0;
        setCmsRolePasswords({
          settings,
          env: rotated,
          now: () => (clock += 600),
          roles,
          log: (line: string) => {
            rotation.push(line);
          },
        });
        expect(rotation).toEqual([
          expect.stringMatching(
            new RegExp(
              `^Set the ${owner} password; it logged in on attempt 1, \\d+ s after the change\\.$`,
            ),
          ),
          `The ${runtime} password already logs in; nothing changed.`,
        ]);
        expect(verifier(owner)).not.toBe(stored);
        expect(verifier(runtime)).toBe(runtimeStored);
      } finally {
        psql(
          adminDatabaseUrl,
          `DROP ROLE IF EXISTS ${owner}; DROP ROLE IF EXISTS ${runtime};`,
        );
      }
    });

    // Council round 2, A5 (record D-24). Supabase's auth.users is reduced to
    // the columns the step reads and writes.
    it("gives each login holding the seed's published password the release password, as an Argon2id verifier, and no other login", () => {
      const db = database("logins");
      psql(
        db.url,
        `CREATE SCHEMA extensions; CREATE EXTENSION pgcrypto WITH SCHEMA extensions;
         CREATE SCHEMA auth;
         CREATE TABLE auth.users (id int PRIMARY KEY, encrypted_password text, updated_at timestamptz);
         INSERT INTO auth.users VALUES
           (1, extensions.crypt('demo-password', extensions.gen_salt('bf')), NULL),
           (2, extensions.crypt('someone-else', extensions.gen_salt('bf')), NULL),
           (3, '', NULL),
           (4, '$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHQ$aGFzaGhhc2g', NULL);`,
      );

      const settings = readReleaseSettings({
        RELEASE_ENVIRONMENT: "preview",
        RELEASE_SUPABASE_PROJECT_REF: ref,
        RELEASE_DATABASE_URL: db.url,
        RELEASE_ALLOW_LOOPBACK_DATABASE: "1",
      });

      const password = randomBytes(30).toString("base64url");
      // Council round 3, lens 2 I2: the release preflight counts such logins.
      expect(countPublishedLogins({ settings })).toBe(1);

      const before = psql(
        db.url,
        "SELECT string_agg(id || '=' || encrypted_password, ',' ORDER BY id) FROM auth.users WHERE id <> 1;",
      );

      expect(
        replaceSeededLoginPasswords({ settings, password, log: () => {} }),
      ).toEqual({ seeded_logins: 1, published: 0 });

      const seeded = psql(
        db.url,
        "SELECT encrypted_password FROM auth.users WHERE id = 1;",
      );

      expect(seeded).toMatch(/^\$argon2id\$v=19\$/);
      expect(seeded).not.toContain(password);
      expect(
        psql(
          db.url,
          "SELECT string_agg(id || '=' || encrypted_password, ',' ORDER BY id) FROM auth.users WHERE id <> 1;",
        ),
      ).toBe(before);
      // A second pass finds nothing left to replace.
      expect(
        replaceSeededLoginPasswords({ settings, password, log: () => {} }),
      ).toEqual({ seeded_logins: 0, published: 0 });
      expect(countPublishedLogins({ settings })).toBe(0);
    });

    it("AL-2679: refuses at preflight, naming each, a presentation with no Site and one under another tenant than its Site's, and changes nothing", () => {
      const db = database("presentations");
      applyLedgers(db.url, source.supabase, source.payload);
      const t1 = "00000000-0000-0000-0000-000000000001";
      const t2 = "00000000-0000-0000-0000-000000000002";
      const s1 = "ffbeafc8-f85f-a2c9-5493-d62f5003e3b8";
      const s2 = "5b53f899-8988-6455-fb3d-bb9fe896184c";
      const loose = "0b0f4a52-38b4-4c55-a1d2-2b2a3e9f0c11";
      psql(
        db.url,
        `CREATE TABLE public.sites (id uuid PRIMARY KEY, tenant_id uuid NOT NULL);
         CREATE TABLE cms.site_presentations (id uuid PRIMARY KEY, tenant varchar NOT NULL);
         INSERT INTO public.sites VALUES ('${s1}', '${t1}'), ('${s2}', '${t2}');
         INSERT INTO cms.site_presentations VALUES ('${s1}', '${t1}'), ('${s2}', '${t1}'), ('${loose}', '${t2}');`,
      );

      const rows = () =>
        psql(
          db.url,
          "SELECT string_agg(id || '=' || tenant, ',' ORDER BY id) FROM cms.site_presentations;",
        );

      const before = rows();
      const refused = step("preflight", db.url);
      expect(refused.status).toBe(1);
      expect(refused.output).toContain(loose);
      expect(refused.output).toMatch(new RegExp(`${s2}[^;]*${t1}[^;]*${t2}`));
      expect(rows()).toBe(before);
      psql(
        db.url,
        `DELETE FROM cms.site_presentations WHERE id IN ('${s2}', '${loose}');`,
      );
      expect(step("preflight", db.url).status).toBe(0);
    });
  },
);

describe.skipIf(!adminDatabaseUrl)(
  "Core surface hosts on a real database",
  { timeout: 180_000 },
  () => {
    const migration = (name: string) =>
      readFileSync(`supabase/migrations/${name}`, "utf-8");

    const extract = (text: string, pattern: RegExp) => {
      const found = pattern.exec(text)?.[0];

      if (!found) {
        throw new Error(`no match for ${pattern}`);
      }

      return found;
    };

    const TABLE_SQL = extract(
      migration("20261212010100_n5_2_core_link_hosts.sql"),
      /CREATE TABLE private\.core_surface_hosts \([\s\S]*?\nALTER TABLE private\.core_surface_hosts FORCE ROW LEVEL SECURITY;/,
    );

    const ZONE_SQL = extract(
      migration("20270357366721_al2671_donor_account_links.sql"),
      /ALTER TABLE private\.core_surface_hosts\n {2}ADD COLUMN account_zone[\s\S]*?;/,
    );

    const DONOR_LOGINS_SQL = extract(
      migration("20270357366795_al2671_donor_logins.sql"),
      /CREATE TABLE private\.donor_logins \([\s\S]*?\n\);/,
    );

    const DONOR_LOGIN_TRIGGER_SQL = [
      extract(
        migration("20270357366796_al2671_donor_login_release.sql"),
        /CREATE OR REPLACE FUNCTION private\.keep_donor_login_address\(\)[\s\S]*?\n\$\$;/,
      ),
      extract(
        migration("20270357366795_al2671_donor_logins.sql"),
        /CREATE TRIGGER keep_donor_login_address[\s\S]*?;/,
      ),
    ].join("\n");

    const TENANT = "00000000-0000-4000-8000-0000000000a1";
    const LOGIN = "00000000-0000-4000-8000-0000000000d1";
    const RESERVED = `${"a".repeat(32)}@donor-login.invalid`;
    const CREATE_LOGIN = `INSERT INTO auth.users (id, email) VALUES ('${LOGIN}', '${RESERVED}');`;

    const GUARD_SQL = extract(
      migration("20270127010000_wp3c_invitation_dispatch_activate.sql"),
      /CREATE OR REPLACE FUNCTION private\.check_member_invitation_accept_host\(\)[\s\S]*?\$\$;/,
    );

    const TRIGGER_SQL = extract(
      migration("20270114010000_wp3c_invitation_dispatch.sql"),
      /CREATE TRIGGER check_member_invitation_accept_host[\s\S]*?;/,
    );

    const HOSTS = [
      { surface: "donor_account", host: "donor.asymmetric.al" },
      { surface: "missionary", host: "missionary.asymmetric.al" },
      { surface: "staff", host: "admin.asymmetric.al" },
    ];

    const WRITTEN =
      "donor_account=donor.asymmetric.al,missionary=missionary.asymmetric.al,staff=admin.asymmetric.al";

    function hostDatabase(label: string, { table = true } = {}) {
      const db = database(label);
      psql(db.url, "CREATE SCHEMA IF NOT EXISTS private;");

      if (table) {
        psql(db.url, TABLE_SQL);
        psql(db.url, ZONE_SQL);
      }

      return db;
    }

    const settingsOf = (url: string) =>
      readReleaseSettings({
        RELEASE_ENVIRONMENT: "production",
        RELEASE_SUPABASE_PROJECT_REF: ref,
        RELEASE_DATABASE_URL: url,
        RELEASE_ALLOW_LOOPBACK_DATABASE: "1",
      });

    const rows = (url: string) =>
      psql(
        url,
        "SELECT string_agg(surface || '=' || host, ',' ORDER BY surface) FROM private.core_surface_hosts;",
      );

    it("writes the three pairs over an empty table and over a moved host, and reads them back", () => {
      const db = hostDatabase("hosts_write");
      const lines: string[] = [];

      const log = (line: string) => {
        lines.push(line);
      };

      writeCoreSurfaceHosts({
        settings: settingsOf(db.url),
        hosts: HOSTS,
        log,
      });
      expect(rows(db.url)).toBe(WRITTEN);

      psql(
        db.url,
        "UPDATE private.core_surface_hosts SET host = 'old-admin.asymmetric.al' WHERE surface = 'staff';",
      );
      writeCoreSurfaceHosts({
        settings: settingsOf(db.url),
        hosts: HOSTS,
        log,
      });
      expect(rows(db.url)).toBe(WRITTEN);
      expect(lines.filter((line) => /planned|moved from/.test(line))).toEqual([
        expect.stringMatching(
          /staff: a move from old-admin\.asymmetric\.al to admin\.asymmetric\.al is planned/,
        ),
        expect.stringMatching(
          /staff moved from old-admin\.asymmetric\.al to admin\.asymmetric\.al/,
        ),
      ]);
    });

    it("writes the donor account zone with the hosts, and takes it out when the file no longer names it", () => {
      const db = hostDatabase("hosts_zone");

      const zone = () =>
        psql(
          db.url,
          "SELECT string_agg(surface || '=' || coalesce(account_zone, '-'), ',' ORDER BY surface) FROM private.core_surface_hosts;",
        );

      const write = (hosts: { surface: string; host: string }[]) => {
        writeCoreSurfaceHosts({
          settings: settingsOf(db.url),
          hosts,
          log: () => {},
        });
      };

      write(
        HOSTS.map((pair) =>
          pair.surface === "donor_account"
            ? { ...pair, accountZone: "account.asymmetric.al" }
            : pair,
        ),
      );
      expect(zone()).toBe(
        "donor_account=account.asymmetric.al,missionary=-,staff=-",
      );
      expect(rows(db.url)).toBe(WRITTEN);
      write(HOSTS);
      expect(zone()).toBe("donor_account=-,missionary=-,staff=-");
    });

    function reservedLogin(label: string) {
      const db = hostDatabase(label);
      psql(
        db.url,
        `CREATE SCHEMA IF NOT EXISTS auth;
         CREATE SCHEMA IF NOT EXISTS authz;
         CREATE TABLE IF NOT EXISTS auth.users (id uuid PRIMARY KEY);
         ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email text,
           ADD COLUMN IF NOT EXISTS email_change text;
         CREATE TABLE IF NOT EXISTS public.tenants (id uuid PRIMARY KEY);
         CREATE TABLE public.account_links (user_id uuid, tenant_id uuid);
         CREATE TABLE authz.memberships (user_id uuid, tenant_id uuid, role text, is_active boolean);
         CREATE FUNCTION public.normalize_email(value text) RETURNS text LANGUAGE sql IMMUTABLE AS 'SELECT lower(value)';
         CREATE FUNCTION private.is_platform_operator(value uuid) RETURNS boolean LANGUAGE sql STABLE AS 'SELECT false';
         ${DONOR_LOGINS_SQL}
         ${DONOR_LOGIN_TRIGGER_SQL}
         INSERT INTO public.tenants (id) VALUES ('${TENANT}');
         INSERT INTO private.donor_logins (tenant_id, mailbox, login_address)
         VALUES ('${TENANT}', 'giver@example.test', '${RESERVED}');`,
      );

      const write = (
        zone: string | null,
        run: typeof runPsql = runPsql,
      ): void => {
        writeCoreSurfaceHosts({
          settings: settingsOf(db.url),
          hosts: HOSTS.map((pair) =>
            zone !== null && pair.surface === "donor_account"
              ? { ...pair, accountZone: zone }
              : pair,
          ),
          run,
          log: () => {},
        });
      };

      write("account.asymmetric.al");

      return {
        url: db.url,
        write,
        zone: () =>
          psql(
            db.url,
            "SELECT coalesce(account_zone, '-') || ' ' || xmin FROM private.core_surface_hosts WHERE surface = 'donor_account';",
          ),
        bound: () =>
          psql(
            db.url,
            "SELECT count(*) FROM private.donor_logins WHERE user_id IS NOT NULL;",
          ),
      };
    }

    const waitUntil = (condition: string) => `DO $$ BEGIN
      FOR i IN 1..400 LOOP
        IF ${condition} THEN RETURN; END IF;
        PERFORM pg_sleep(0.05);
      END LOOP;
      RAISE EXCEPTION 'the other side never came';
    END $$;`;

    const SOMEONE_WAITS_FOR_ME = `EXISTS (SELECT 1 FROM pg_locks AS l
      WHERE NOT l.granted AND pg_backend_pid() = ANY (pg_blocking_pids(l.pid)))`;

    const RELEASE_HAS_WRITTEN = `EXISTS (SELECT 1 FROM pg_locks AS l
      WHERE l.locktype = 'advisory' AND l.objid = 2671 AND l.granted
        AND l.database = (SELECT oid FROM pg_database WHERE datname = current_database()))`;

    function secondConnection(url: string, sql: string) {
      const { connection, env } = psqlConnection(url);

      const child = spawn(
        "psql",
        [connection, "-X", "-q", "-v", "ON_ERROR_STOP=1", "-f", "-"],
        { env, stdio: ["pipe", "ignore", "pipe"] },
      );

      let output = "";
      child.stderr.setEncoding("utf-8").on("data", (part: string) => {
        output += part;
      });
      child.stdin.end(sql);
      const closed = once(child, "close");

      return {
        said: (text: string) =>
          vi.waitFor(
            () => {
              expect(output).toContain(text);
            },
            { timeout: 20_000 },
          ),
        end: async () => {
          await closed;

          return output;
        },
      };
    }

    it("keeps the donor account zone while a donor login is bound, and takes it out when none is", () => {
      const db = reservedLogin("hosts_donor_logins");
      psql(db.url, CREATE_LOGIN);
      expect(db.bound()).toBe("1");
      const before = db.zone();
      expect(before).toMatch(/^account\.asymmetric\.al /);
      expect(() => {
        db.write(null);
      }).toThrow(
        /^This release would take the donor account zone account\.asymmetric\.al away, but 1 donor account has a login of its own/,
      );
      expect(db.zone()).toBe(before);
      db.write("give.asymmetric.al");
      expect(db.zone()).toMatch(/^give\.asymmetric\.al /);
      psql(db.url, "UPDATE private.donor_logins SET user_id = NULL;");
      db.write(null);
      expect(db.zone()).toMatch(/^- /);
    });

    it("waits for a first donor login that is being created, and then keeps the zone", async () => {
      const db = reservedLogin("hosts_login_first");
      const before = db.zone();

      const signIn = secondConnection(
        db.url,
        `BEGIN;
         ${CREATE_LOGIN}
         DO $$ BEGIN RAISE NOTICE 'login created'; END $$;
         ${waitUntil(SOMEONE_WAITS_FOR_ME)}
         COMMIT;`,
      );

      await signIn.said("login created");
      expect(() => {
        db.write(null);
      }).toThrow(/but 1 donor account has a login of its own/);
      await expect(signIn.end()).resolves.not.toContain("ERROR");
      expect(db.zone()).toBe(before);
      expect(db.bound()).toBe("1");
    });

    it("writes nothing and names the lock timeout when a first donor login stays open too long", async () => {
      const db = reservedLogin("hosts_login_open");
      const before = db.zone();

      const signIn = secondConnection(
        db.url,
        `BEGIN;
         ${CREATE_LOGIN}
         DO $$ BEGIN RAISE NOTICE 'login created'; END $$;
         ${waitUntil(SOMEONE_WAITS_FOR_ME)}
         ${waitUntil(`NOT ${SOMEONE_WAITS_FOR_ME}`)}
         COMMIT;`,
      );

      await signIn.said("login created");
      expect(() => {
        db.write(null);
      }).toThrow(
        /^Could not write the Core surface hosts: .*ERROR: {2}canceling statement due to lock timeout/,
      );
      await expect(signIn.end()).resolves.not.toContain("ERROR");
      expect(db.zone()).toBe(before);
      expect(db.bound()).toBe("1");
    });

    it("holds up a change of the zone by hand as well while a first donor login is being created", async () => {
      const db = reservedLogin("hosts_zone_by_hand");

      const signIn = secondConnection(
        db.url,
        `BEGIN;
         ${CREATE_LOGIN}
         DO $$ BEGIN RAISE NOTICE 'login created'; END $$;
         ${waitUntil(SOMEONE_WAITS_FOR_ME)}
         COMMIT;`,
      );

      await signIn.said("login created");
      psql(
        db.url,
        "UPDATE private.core_surface_hosts SET account_zone = 'give.asymmetric.al' WHERE surface = 'donor_account';",
      );
      await expect(signIn.end()).resolves.not.toContain("ERROR");
      expect(db.bound()).toBe("1");
    });

    it("makes a first donor login wait while it takes the zone away, and that login is then refused", async () => {
      const db = reservedLogin("hosts_release_first");

      const signIn = secondConnection(
        db.url,
        `DO $$ BEGIN RAISE NOTICE 'ready to sign in'; END $$;
         ${waitUntil(RELEASE_HAS_WRITTEN)}
         ${CREATE_LOGIN}`,
      );

      await signIn.said("ready to sign in");

      db.write(null, (options: { databaseUrl: string; sql: string }) =>
        runPsql({
          ...options,
          sql: options.sql.replace(
            /COMMIT;$/,
            () =>
              `SELECT pg_advisory_xact_lock(2671);\n${waitUntil(SOMEONE_WAITS_FOR_ME)}\nCOMMIT;`,
          ),
        }),
      );
      await expect(signIn.end()).resolves.toMatch(
        /ERROR: {2}donor_login_needs_an_account_zone/,
      );
      expect(db.zone()).toMatch(/^- /);
      expect(db.bound()).toBe("0");
      expect(psql(db.url, "SELECT count(*) FROM auth.users;")).toBe("0");
    });

    it("stops when the table does not exist, and writes all three pairs or none", () => {
      const absent = hostDatabase("hosts_absent", { table: false });
      expect(() => {
        writeCoreSurfaceHosts({
          settings: settingsOf(absent.url),
          hosts: HOSTS,
          log: () => {},
        });
      }).toThrow(
        /private\.core_surface_hosts does not exist after the migrations/,
      );

      const db = hostDatabase("hosts_atomic");
      psql(
        db.url,
        "INSERT INTO private.core_surface_hosts (surface, host) VALUES ('donor_account', 'old-donor.example'), ('missionary', 'old-missionary.example'), ('staff', 'old-admin.example');",
      );
      expect(() => {
        writeCoreSurfaceHosts({
          settings: settingsOf(db.url),
          hosts: [
            ...HOSTS.slice(0, 2),
            { surface: "staff", host: "Not_A_Host" },
          ],
          log: () => {},
        });
      }).toThrow(/core_surface_hosts_host_check/);
      expect(rows(db.url)).toBe(
        "donor_account=old-donor.example,missionary=old-missionary.example,staff=old-admin.example",
      );
    });

    it("a pending invitation issued under the old staff host can no longer be accepted once the write moves the host; one issued under the new host can", () => {
      const db = hostDatabase("hosts_invitation");
      psql(
        db.url,
        `CREATE TABLE public.membership_invitations (
           id int PRIMARY KEY, role text NOT NULL, issuance_host text,
           issuance_key uuid, status text NOT NULL);
         ${GUARD_SQL}
         ${TRIGGER_SQL}
         INSERT INTO private.core_surface_hosts VALUES
           ('donor_account', 'donor.asymmetric.al'),
           ('missionary', 'missionary.asymmetric.al'),
           ('staff', 'old-admin.asymmetric.al');
         INSERT INTO public.membership_invitations VALUES
           (1, 'staff', 'old-admin.asymmetric.al', gen_random_uuid(), 'issued'),
           (2, 'staff', 'admin.asymmetric.al', gen_random_uuid(), 'issued');`,
      );

      const accept = (id: number) =>
        psql(
          db.url,
          `UPDATE public.membership_invitations SET status = 'accepted' WHERE id = ${id};`,
        );

      psql(
        db.url,
        "BEGIN; UPDATE public.membership_invitations SET status = 'accepted' WHERE id = 1; ROLLBACK;",
      );
      writeCoreSurfaceHosts({
        settings: settingsOf(db.url),
        hosts: HOSTS,
        log: () => {},
      });
      expect(() => accept(1)).toThrow(
        /Invitation is invalid or no longer available/,
      );
      accept(2);
      expect(
        psql(
          db.url,
          "SELECT string_agg(id || '=' || status, ',' ORDER BY id) FROM public.membership_invitations;",
        ),
      ).toBe("1=issued,2=accepted");
    });
  },
);
