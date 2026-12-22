/**
 * WP1 (AL-2674): Payload's database roles, plan 7.2 and the "Payload
 * confinement" row of section 13.
 *
 * The static checks always run. The real-stack checks run against the migrated
 * disposable database named by TENANT_GUARD_IT_ADMIN_DATABASE_URL (a superuser
 * URL, as in CI's `migrate` job, which runs this suite) and skip without it,
 * except in that job, where a missing URL fails. They set a random
 * password on both roles for the run, as local and CI setups do, and clear it
 * afterwards; the migration itself never sets one.
 */
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { Client, Pool } from "pg";
import { z } from "zod";
import {
  assert,
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  test,
} from "vitest";

import { resolvePayloadDatabaseConfig } from "../../../apps/admin/src/cms/payload-database-config";
import { readPayloadPoolVerdict } from "../../../apps/admin/src/cms/payload-pool-verdict";
import { resolveCmsMigrationDatabaseUrl } from "../../../scripts/cms/lib/migration-connection.mjs";
import { requireDisposableDatabase } from "../../../scripts/lib/environment-marker.mjs";
import {
  requireDisposableAdmin,
  setDisposableRolePassword,
} from "../acceptance/issue-2679/disposable-cluster";
import { IN_MIGRATE_JOB } from "../helpers/migrate-jobs";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";
const MIGRATIONS_DIR = path.join(process.cwd(), "supabase", "migrations");

const ROLE_MIGRATION = readdirSync(MIGRATIONS_DIR).find((name) =>
  /^\d{14}_cms_database_roles\.sql$/.test(name),
);

const PROBE = `cms_role_probe_${randomBytes(4).toString("hex")}`;

const INSUFFICIENT_PRIVILEGE = "42501";
const TOO_MANY_CONNECTIONS = "53300";

function roleMigrationSql() {
  expect(ROLE_MIGRATION, "the CMS role migration exists").toBeDefined();

  assert.isDefined(ROLE_MIGRATION);

  return readFileSync(path.join(MIGRATIONS_DIR, ROLE_MIGRATION), "utf-8");
}

function loginUrl(role: string, password: string) {
  const url = new URL(ADMIN_URL);
  url.username = role;
  url.password = password;

  return url.toString();
}

function databaseUrl(database: string, login?: [string, string]) {
  const url = new URL(ADMIN_URL);
  url.pathname = `/${database}`;

  if (login) {
    const [username, password] = login;
    url.username = username;
    url.password = password;
  }

  return url.toString();
}

/**
 * The role migration with its two roles renamed, so that a case can start
 * from a cluster where they do not exist, or plant a state, without touching
 * the cms_owner and cms_runtime that other suites on this cluster use.
 */
function renamedRoleMigrationSql(prefix: string) {
  return roleMigrationSql()
    .replaceAll("cms_runtime", `${prefix}_runtime`)
    .replaceAll("cms_owner", `${prefix}_owner`);
}

/** Drops throwaway databases, then throwaway roles, ignoring what is gone. */
async function dropAll(
  admin: Client,
  databases: string[],
  roles: string[] = [],
) {
  for (const name of databases) {
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  }

  for (const name of roles) {
    await admin.query(`DROP ROLE IF EXISTS ${name}`);
  }
}

async function errorCode(
  run: () =>
    | Promise<void>
    | Promise<import("pg").QueryResult>
    | Promise<Client>,
) {
  try {
    await run();
  } catch (error) {
    const result = z.object({ code: z.string() }).safeParse(error);

    return result.success ? result.data.code : "no-code";
  }

  return "succeeded";
}

function queryCode(client: Client, statement: string) {
  return errorCode(() => client.query(statement));
}

function failureMessages(result: PromiseSettledResult<unknown>): string[] {
  if (result.status === "fulfilled") {
    return [];
  }

  const reason: unknown = result.reason;

  if (reason instanceof Error) {
    return [reason.message];
  }

  return [String(reason)];
}

describe("CMS role migration source", () => {
  it("creates both login roles and the runtime connection limit", () => {
    const sql = roleMigrationSql();
    expect(sql).toMatch(/CREATE ROLE %I LOGIN/);
    expect(sql).toMatch(/ARRAY\['cms_owner', 'cms_runtime'\]/);
    expect(sql).toMatch(/ALTER ROLE cms_runtime[^;]*CONNECTION LIMIT 10;/);
  });

  it("holds no password: the release job and local setups set them", () => {
    const code = roleMigrationSql()
      .split("\n")
      .filter((line) => !line.trim().startsWith("--"))
      .join("\n");

    expect(code).not.toMatch(/\bPASSWORD\b/i);
  });
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "CMS database roles (real stack; it sets cluster-wide role passwords, so it runs only on a local cluster of its own)",
  () => {
    const admin = new Client({ connectionString: ADMIN_URL });
    const ownerPassword = randomBytes(24).toString("hex");
    const runtimePassword = randomBytes(24).toString("hex");
    let owner: Client;
    let runtime: Client;

    beforeAll(async () => {
      requireDisposableAdmin(ADMIN_URL);
      await admin.connect();
      await setDisposableRolePassword({
        adminUrl: ADMIN_URL,
        client: admin,
        role: "cms_owner",
        password: ownerPassword,
      });
      await setDisposableRolePassword({
        adminUrl: ADMIN_URL,
        client: admin,
        role: "cms_runtime",
        password: runtimePassword,
      });
      owner = new Client({
        connectionString: loginUrl("cms_owner", ownerPassword),
      });
      runtime = new Client({
        connectionString: loginUrl("cms_runtime", runtimePassword),
      });
      await owner.connect();
      await runtime.connect();
      // A table that cms_owner creates, as a Payload migration would.
      await owner.query(
        `CREATE TABLE cms.${PROBE} (id serial PRIMARY KEY, note text)`,
      );
    });

    afterAll(async () => {
      await owner?.query(`DROP TABLE IF EXISTS cms.${PROBE}`).catch(() => {});
      await runtime?.end().catch(() => {});
      await owner?.end().catch(() => {});

      for (const role of ["cms_owner", "cms_runtime"]) {
        await setDisposableRolePassword({
          adminUrl: ADMIN_URL,
          client: admin,
          role,
          password: null,
        }).catch(() => {});
      }

      await admin.end();
    });

    it("gives both roles login and nothing privileged", async () => {
      const { rows } = await admin.query(
        `SELECT rolname, rolcanlogin, rolsuper, rolcreaterole, rolcreatedb,
              rolreplication, rolbypassrls, rolconnlimit,
              (SELECT count(*)::int FROM pg_auth_members m WHERE m.member = r.oid) AS memberships
         FROM pg_roles r
        WHERE rolname IN ('cms_owner', 'cms_runtime')
        ORDER BY rolname`,
      );

      expect(rows).toEqual([
        {
          rolname: "cms_owner",
          rolcanlogin: true,
          rolsuper: false,
          rolcreaterole: false,
          rolcreatedb: false,
          rolreplication: false,
          rolbypassrls: false,
          rolconnlimit: 2,
          memberships: 0,
        },
        {
          rolname: "cms_runtime",
          rolcanlogin: true,
          rolsuper: false,
          rolcreaterole: false,
          rolcreatedb: false,
          rolreplication: false,
          rolbypassrls: false,
          rolconnlimit: 10,
          memberships: 0,
        },
      ]);
    });

    it("makes cms_owner the owner of schema cms and of everything in it", async () => {
      const { rows } = await admin.query(
        `SELECT pg_get_userbyid(nspowner) AS owner FROM pg_namespace WHERE nspname = 'cms'`,
      );

      expect(rows).toEqual([{ owner: "cms_owner" }]);

      const strays = await admin.query(
        `SELECT c.relname, pg_get_userbyid(c.relowner) AS owner
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'cms' AND c.relowner <> 'cms_owner'::regrole`,
      );

      expect(strays.rows).toEqual([]);
    });

    it("closes schema cms to anon, authenticated and service_role (plan 7.1)", async () => {
      const { rows } = await admin.query(
        `SELECT r.rolname,
              has_schema_privilege(r.oid, 'cms', 'USAGE') AS usage,
              has_schema_privilege(r.oid, 'cms', 'CREATE') AS create
         FROM pg_roles r
        WHERE r.rolname IN ('anon', 'authenticated', 'service_role')
        ORDER BY r.rolname`,
      );

      expect(rows).toEqual(
        ["anon", "authenticated", "service_role"].map((rolname) => ({
          rolname,
          usage: false,
          create: false,
        })),
      );
    });

    it("leaves no grant or default privilege in cms for the API roles or PUBLIC", async () => {
      const { rows } = await admin.query(
        `WITH api(grantee) AS (
         SELECT 0::oid
         UNION ALL SELECT oid FROM pg_roles
          WHERE rolname IN ('anon', 'authenticated', 'service_role')
       )
       SELECT 'schema' AS kind, n.nspname::text AS name
         FROM pg_namespace n CROSS JOIN LATERAL aclexplode(n.nspacl) a
        WHERE n.nspname = 'cms' AND a.grantee IN (SELECT grantee FROM api)
       UNION ALL
       SELECT 'relation', c.relname::text
         FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
        WHERE c.relnamespace = 'cms'::regnamespace
          AND a.grantee IN (SELECT grantee FROM api)
       UNION ALL
       SELECT 'default ' || d.defaclobjtype::text,
              pg_get_userbyid(d.defaclrole)::text
         FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) a
        WHERE (d.defaclnamespace = 'cms'::regnamespace
               OR d.defaclrole = 'cms_owner'::regrole)
          AND a.grantee IN (SELECT grantee FROM api)`,
      );

      expect(rows).toEqual([]);
    });

    it("refuses each API role a read of a cms table", async () => {
      for (const role of ["anon", "authenticated", "service_role"]) {
        const code = await errorCode(async () => {
          await admin.query("BEGIN");

          try {
            await admin.query(`SET LOCAL ROLE ${role}`);
            await admin.query(`SELECT 1 FROM cms.${PROBE}`);
          } finally {
            await admin.query("ROLLBACK");
          }
        });

        expect(code, role).toBe(INSUFFICIENT_PRIVILEGE);
      }
    });

    it("keeps the Payload migration ledger read-only for cms_runtime", async (context) => {
      const { rows } = await admin.query(
        "SELECT to_regclass('cms.payload_migrations') IS NOT NULL AS present",
      );

      // The ledger exists once Payload's own migrations have run.
      const { present } = z.object({ present: z.boolean() }).parse(rows[0]);

      if (!present) {
        context.skip();
      }

      const privileges = await admin.query(
        `SELECT p AS privilege,
              has_table_privilege('cms_runtime', 'cms.payload_migrations', p) AS held
         FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) AS p`,
      );

      expect(privileges.rows).toEqual([
        { privilege: "SELECT", held: true },
        { privilege: "INSERT", held: false },
        { privilege: "UPDATE", held: false },
        { privilege: "DELETE", held: false },
      ]);
      await expect(
        errorCode(() =>
          runtime.query(
            "INSERT INTO cms.payload_migrations (name, batch) VALUES ('forged', 99)",
          ),
        ),
      ).resolves.toBe(INSUFFICIENT_PRIVILEGE);
    });

    it("connects Payload's runtime as current_user = cms_runtime", async () => {
      const { rows } = await runtime.query(
        "SELECT current_user, session_user, current_setting('is_superuser') AS su",
      );

      expect(rows).toEqual([
        { current_user: "cms_runtime", session_user: "cms_runtime", su: "off" },
      ]);
    });

    describe("the admin app's Payload pool on a protected deployment (832, T-B6)", () => {
      const SWITCH = `${PROBE}_switch`;

      const protectedPool = (connectionString: string) =>
        new Pool(
          resolvePayloadDatabaseConfig({
            PAYLOAD_DATABASE_URI: connectionString,
            VERCEL_ENV: "production",
          }).pool,
        );

      const withRole = (url: string, role: string) => {
        const target = new URL(url);
        target.searchParams.set("options", `-c role=${role}`);

        return target.toString();
      };

      async function firstQuery(connectionString: string) {
        const pool = protectedPool(connectionString);

        try {
          const { rows } = await pool.query(
            "SELECT current_user, session_user",
          );

          return z
            .array(
              z.looseObject({
                current_user: z.string(),
                session_user: z.string(),
              }),
            )
            .parse(rows);
        } catch (error) {
          if (!(error instanceof Error)) {
            throw error;
          }

          return error;
        } finally {
          await pool.end();
        }
      }

      beforeAll(async () => {
        await admin.query(`CREATE ROLE ${SWITCH} NOLOGIN`);
        await admin.query(`GRANT ${SWITCH} TO cms_runtime`);
      });

      afterAll(async () => {
        await admin.query(`REVOKE ${SWITCH} FROM cms_runtime`).catch(() => {});
        await admin.query(`DROP ROLE IF EXISTS ${SWITCH}`).catch(() => {});
      });

      it("serves a session that logs in and runs as cms_runtime", async () => {
        await expect(
          firstQuery(loginUrl("cms_runtime", runtimePassword)),
        ).resolves.toEqual([
          { current_user: "cms_runtime", session_user: "cms_runtime" },
        ]);
      });

      it.each([
        ["names postgres", () => ADMIN_URL, "postgres"],
        [
          "names cms_owner (a local stack)",
          () => loginUrl("cms_owner", ownerPassword),
          "cms_owner",
        ],
        [
          "keeps cms_runtime as the user and switches the role with options=-c role=",
          () => withRole(loginUrl("cms_runtime", runtimePassword), SWITCH),
          "another role",
        ],
      ])(
        "refuses a URI that %s before any query runs, naming no address or password",
        async (_case, uri, role) => {
          const refused = await firstQuery(uri());
          expect(refused).toBeInstanceOf(Error);
          assert.instanceOf(refused, Error);
          expect(refused).toHaveProperty("code", "non-runtime-session-role");
          const message = refused.message;
          expect(message).toContain(role);
          expect(refused.cause).toBeUndefined();

          for (const secret of [
            SWITCH,
            ownerPassword,
            runtimePassword,
            new URL(ADMIN_URL).host,
            new URL(ADMIN_URL).hostname,
          ]) {
            expect(message).not.toContain(secret);
          }
        },
      );

      it.each([
        [
          "runtime",
          "a cms_runtime login",
          () => loginUrl("cms_runtime", runtimePassword),
        ],
        [
          "refused",
          "a cms_runtime login whose options switch the session role",
          () => withRole(loginUrl("cms_runtime", runtimePassword), SWITCH),
        ],
        [
          "refused",
          "a cms_owner login",
          () => loginUrl("cms_owner", ownerPassword),
        ],
        [
          "unavailable",
          "an address where nothing listens",
          () => {
            const closed = new URL(loginUrl("cms_runtime", runtimePassword));
            closed.port = "1";

            return closed.toString();
          },
        ],
      ])(
        "gives the verdict %s for %s, from a live connection of the protected pool",
        async (verdict, _case, uri) => {
          const pool = protectedPool(uri());

          try {
            await expect(readPayloadPoolVerdict(pool)).resolves.toBe(verdict);
          } finally {
            await pool.end();
          }
        },
      );

      it("refuses the switched session although its URI names cms_runtime, so the verdict is the connection's and not the URI's", async () => {
        const switched = withRole(
          loginUrl("cms_runtime", runtimePassword),
          SWITCH,
        );

        expect(
          resolvePayloadDatabaseConfig({
            PAYLOAD_DATABASE_URI: switched,
            VERCEL_ENV: "production",
          }).loginRole,
        ).toBe("cms_runtime");
        const pool = protectedPool(switched);

        try {
          await expect(readPayloadPoolVerdict(pool)).resolves.toBe("refused");
        } finally {
          await pool.end();
        }
      });

      it("refuses cms_runtime asking for a role it may not take, before any query runs", async () => {
        const refused = await firstQuery(
          withRole(loginUrl("cms_runtime", runtimePassword), "cms_owner"),
        );

        expect(refused).toBeInstanceOf(Error);
        assert.instanceOf(refused, Error);
        expect(refused.message).toMatch(
          /permission denied to set role "cms_owner"/,
        );
      });
    });

    it("refuses cms_runtime a select from public.donors", async () => {
      await expect(
        errorCode(() => runtime.query("SELECT 1 FROM public.donors")),
      ).resolves.toBe(INSUFFICIENT_PRIVILEGE);
    });

    it("refuses cms_runtime a new table, in cms or in public, and a new schema", async () => {
      for (const statement of [
        "CREATE TABLE cms.cms_runtime_probe (id int)",
        "CREATE TABLE public.cms_runtime_probe (id int)",
        "CREATE SCHEMA cms_runtime_probe",
      ]) {
        await expect(queryCode(runtime, statement), statement).resolves.toBe(
          INSUFFICIENT_PRIVILEGE,
        );
      }
    });

    it("refuses cms_runtime a dropped column, a dropped table and a truncate", async () => {
      for (const statement of [
        `ALTER TABLE cms.${PROBE} DROP COLUMN note`,
        `DROP TABLE cms.${PROBE}`,
        `TRUNCATE cms.${PROBE}`,
        `CREATE INDEX ON cms.${PROBE} (note)`,
      ]) {
        await expect(queryCode(runtime, statement), statement).resolves.toBe(
          INSUFFICIENT_PRIVILEGE,
        );
      }

      const { rows } = await admin.query(
        `SELECT count(*)::int AS columns FROM pg_attribute
        WHERE attrelid = 'cms.${PROBE}'::regclass AND attname = 'note' AND NOT attisdropped`,
      );

      expect(rows).toEqual([{ columns: 1 }]);
    });

    it("lets cms_runtime read and write rows in tables that later Payload migrations create", async () => {
      await runtime.query(`INSERT INTO cms.${PROBE} (note) VALUES ('a')`);
      await runtime.query(`UPDATE cms.${PROBE} SET note = 'b'`);
      const { rows } = await runtime.query(`SELECT note FROM cms.${PROBE}`);
      expect(rows).toEqual([{ note: "b" }]);
      await runtime.query(`DELETE FROM cms.${PROBE}`);
    });

    it("keeps cms_owner inside cms: no public.donors, no table in public, no new schema", async () => {
      await expect(
        errorCode(() => owner.query("SELECT 1 FROM public.donors")),
      ).resolves.toBe(INSUFFICIENT_PRIVILEGE);

      for (const statement of [
        "CREATE TABLE public.cms_owner_probe (id int)",
        "CREATE SCHEMA cms_owner_probe",
      ]) {
        await expect(queryCode(owner, statement), statement).resolves.toBe(
          INSUFFICIENT_PRIVILEGE,
        );
      }
    });

    it("applies to several databases of one cluster at once", async () => {
      // Roles, their comments and their memberships sit in catalogs that every
      // database of a cluster shares. The real-stack suites that build their own
      // database apply the whole chain in parallel on one cluster, so a statement
      // that rewrites those catalogs when nothing has changed makes concurrent
      // applications fail with "tuple concurrently updated".
      const sql = roleMigrationSql();
      const names = Array.from({ length: 4 }, (_, i) => `${PROBE}_conc_${i}`);
      const clients: Client[] = [];

      try {
        for (const name of names) {
          await admin.query(`CREATE DATABASE ${name} TEMPLATE template0`);
          const url = new URL(ADMIN_URL);
          url.pathname = `/${name}`;
          const client = new Client({ connectionString: url.toString() });
          await client.connect();
          clients.push(client);
        }

        for (let round = 0; round < 3; round += 1) {
          const results = await Promise.allSettled(
            clients.map((client) => client.query(sql)),
          );

          const failures = results.flatMap(failureMessages);

          expect(failures, `round ${round}`).toEqual([]);
        }
      } finally {
        await Promise.all(
          clients.map((client) => client.end().catch(() => undefined)),
        );

        for (const name of names) {
          await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
        }
      }
    }, 120_000);

    // Council round 2, A2b. The roles are renamed so that they do not exist
    // when the four databases race to create them.
    it("applies to several databases of one cluster at once when the roles do not exist yet", async () => {
      const prefix = `${PROBE}_fresh`;
      const sql = renamedRoleMigrationSql(prefix);
      const names = Array.from({ length: 4 }, (_, i) => `${prefix}_db_${i}`);
      const clients: Client[] = [];

      try {
        for (const name of names) {
          await admin.query(`CREATE DATABASE ${name} TEMPLATE template0`);
          const client = new Client({ connectionString: databaseUrl(name) });
          await client.connect();
          clients.push(client);
        }

        const results = await Promise.allSettled(
          clients.map((client) => client.query(sql)),
        );

        expect(results.flatMap(failureMessages)).toEqual([]);

        const { rows } = await admin.query(
          `SELECT rolname FROM pg_roles WHERE rolname LIKE $1 ORDER BY 1`,
          [`${prefix}\\_%`],
        );

        const roles = z.array(z.object({ rolname: z.string() })).parse(rows);
        expect(roles.map((row) => row.rolname)).toEqual([
          `${prefix}_owner`,
          `${prefix}_runtime`,
        ]);
      } finally {
        await Promise.all(
          clients.map((client) => client.end().catch(() => undefined)),
        );
        await dropAll(admin, names, [`${prefix}_owner`, `${prefix}_runtime`]);
      }
    }, 120_000);

    // Council round 2, A2a. Hosted Supabase's postgres holds CREATEROLE but is
    // not a superuser. On Postgres 16 and later the roles it creates give it
    // an ADMIN-only membership, without INHERIT or SET, and handing the schema
    // to the owner role needs SET.
    it("applies as a runner that holds CREATEROLE, owns the database and is not a superuser", async () => {
      const prefix = `${PROBE}_hosted`;
      const runner = `${prefix}_runner`;
      const password = randomBytes(24).toString("hex");
      const database = `${prefix}_db`;

      const client = new Client({
        connectionString: databaseUrl(database, [runner, password]),
      });

      try {
        await admin.query(
          `CREATE ROLE ${runner} LOGIN CREATEROLE NOSUPERUSER PASSWORD ${admin.escapeLiteral(password)}`,
        );
        await admin.query(
          `CREATE DATABASE ${database} OWNER ${runner} TEMPLATE template0`,
        );
        await client.connect();
        const sql = renamedRoleMigrationSql(prefix);

        await expect(
          errorCode(() => client.query(sql)),
          "first application",
        ).resolves.toBe("succeeded");
        await expect(
          errorCode(() => client.query(sql)),
          "again application",
        ).resolves.toBe("succeeded");

        const { rows } = await client.query(
          `SELECT pg_has_role(current_user, $1, 'USAGE') AS usage,
                pg_has_role(current_user, $1, 'SET') AS set,
                (SELECT pg_get_userbyid(nspowner) FROM pg_namespace
                  WHERE nspname = 'cms') AS schema_owner`,
          [`${prefix}_owner`],
        );

        expect(rows).toEqual([
          { usage: true, set: true, schema_owner: `${prefix}_owner` },
        ]);
      } finally {
        await client.end().catch(() => undefined);
        await dropAll(
          admin,
          [database],
          [`${prefix}_owner`, `${prefix}_runtime`, runner],
        );
      }
    }, 120_000);

    // Council round 2, A2c.
    it("refuses a CMS role that another role is a member of", async () => {
      const prefix = `${PROBE}_member`;
      const database = `${prefix}_db`;
      const client = new Client({ connectionString: databaseUrl(database) });

      try {
        await admin.query(`CREATE ROLE ${prefix}_owner LOGIN NOINHERIT`);
        await admin.query(`CREATE ROLE ${prefix}_runtime LOGIN NOINHERIT`);
        await admin.query(`CREATE ROLE ${prefix}_other NOLOGIN`);
        await admin.query(`GRANT ${prefix}_runtime TO ${prefix}_other`);
        await admin.query(`CREATE DATABASE ${database} TEMPLATE template0`);
        await client.connect();
        await expect(
          client.query(renamedRoleMigrationSql(prefix)),
        ).rejects.toThrow(
          `role ${prefix}_runtime has a member other than the migration runner`,
        );
      } finally {
        await client.end().catch(() => undefined);
        await dropAll(
          admin,
          [database],
          [`${prefix}_other`, `${prefix}_owner`, `${prefix}_runtime`],
        );
      }
    }, 120_000);

    // Council round 2, A7c: Payload's rollback and reset commands read the
    // environment marker first. On a loopback database they migrate as the
    // run-time login with `-c role=cms_owner`, and cms_owner cannot read
    // `platform`, so the marker has to be read without that role.
    it("reads a loopback migration target's marker without the cms_owner session role", async () => {
      // The cause: as cms_owner the marker cannot be read.
      const asOwner = await errorCode(async () => {
        await admin.query("BEGIN");

        try {
          await admin.query("SET LOCAL ROLE cms_owner");
          await admin.query("SELECT platform.environment_kind()");
        } finally {
          await admin.query("ROLLBACK");
        }
      });

      expect(asOwner).toBe(INSUFFICIENT_PRIVILEGE);

      // So the migration URL cannot read it (psql also takes the URL's
      // `-c+role` literally and fails to connect), and the marker URL can.
      const { databaseUrl: migrationUrl, markerUrl } =
        resolveCmsMigrationDatabaseUrl({
          NODE_ENV: "test",
          PAYLOAD_DATABASE_URI: ADMIN_URL,
        });

      expect(migrationUrl).toContain("role%3Dcms_owner");
      expect(() =>
        requireDisposableDatabase({
          databaseUrl: migrationUrl,
          action: "probe",
        }),
      ).toThrow(/could not read the environment marker/);
      expect(
        requireDisposableDatabase({ databaseUrl: markerUrl, action: "probe" }),
      ).toMatchObject({ ok: true, kind: "disposable" });
    });

    it("stops the eleventh cms_runtime connection at the role's limit", async () => {
      const extra: Client[] = [];

      try {
        // One runtime connection is already open.
        for (let index = 0; index < 9; index += 1) {
          const client = new Client({
            connectionString: loginUrl("cms_runtime", runtimePassword),
          });

          await client.connect();
          extra.push(client);
        }

        const eleventh = new Client({
          connectionString: loginUrl("cms_runtime", runtimePassword),
        });

        await expect(errorCode(() => eleventh.connect())).resolves.toBe(
          TOO_MANY_CONNECTIONS,
        );
        await eleventh.end().catch(() => {});
      } finally {
        await Promise.all(extra.map((client) => client.end()));
      }
    });
  },
);
