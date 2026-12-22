import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { Client } from "pg";
import {
  afterAll,
  assert,
  beforeAll,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";

import { readColumn, readInteger } from "../../../fixtures/pg-results";
import { listSourceMigrations } from "../../../../scripts/release/migration-heads.mjs";
import { CMS_ROLES } from "../../../../scripts/release/release-database.mjs";
import {
  compareRestoredDatabase,
  dumpDatabase,
  restoreIntoNewServer,
} from "../../../../scripts/verify/backup-restore-proof.mjs";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";

const ROOT = path.resolve(import.meta.dirname, "../../../..");
const SCRIPT = "scripts/verify/backup-restore-proof.mjs";
const LONG = 300_000;

const { supabase: supabaseMigrations } = listSourceMigrations({ root: ROOT });

const databaseOn = (url: string, name: string) => {
  const address = new URL(url);
  address.pathname = `/${name}`;

  return address.toString();
};

const nameOf = (url: string) => new URL(url).pathname.slice(1);

const uniqueName = () => `al2683_${randomBytes(6).toString("hex")}`;

async function run(url: string, sql: string, values: string[] = []) {
  const db = new Client({ connectionString: url });
  await db.connect();

  try {
    return await db.query(sql, values);
  } finally {
    await db.end();
  }
}

async function copyOf(url: string) {
  const name = uniqueName();
  await run(
    databaseOn(url, "template1"),
    `CREATE DATABASE ${name} TEMPLATE "${nameOf(url)}"`,
  );

  return databaseOn(url, name);
}

const rehearsalContainers = () =>
  execFileSync(
    "docker",
    ["ps", "-a", "--filter", "name=asym-rehearsal-", "--format", "{{.Names}}"],
    { encoding: "utf-8" },
  )
    .split("\n")
    .filter(Boolean);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2683: a dump of the migrated and seeded database, restored into a new server",
  { timeout: LONG },
  () => {
    let source = "";
    let restored: Awaited<ReturnType<typeof restoreIntoNewServer>> | undefined;

    const damaged = async (sql: string) => {
      assert.isDefined(restored);
      const copy = await copyOf(restored.url);
      await run(copy, sql);

      return compareRestoredDatabase({ source, restored: copy });
    };

    beforeAll(async () => {
      source = await copyOf(ADMIN_URL);
      await run(
        source,
        `INSERT INTO supabase_migrations.schema_migrations (version)
         SELECT unnest($1::text[]) ON CONFLICT DO NOTHING`,
        [`{${supabaseMigrations.join(",")}}`],
      );
      await run(
        source,
        `CREATE POLICY al2683_grouped ON public.crm_notes FOR SELECT USING (
           author_profile_id IS NOT NULL
           AND (visibility = 'standard' OR linked_record_id IS NULL))`,
      );

      const dump = dumpDatabase(source);

      try {
        restored = await restoreIntoNewServer(dump);
      } finally {
        dump.remove();
      }
    }, LONG);

    afterAll(async () => {
      restored?.stop();

      if (source) {
        await run(
          ADMIN_URL,
          `DROP DATABASE IF EXISTS ${nameOf(source)} WITH (FORCE)`,
        );
      }
    }, LONG);

    it("passes, and names the heads, the tables and the roles that need a password", () => {
      const result = spawnSync(
        process.execPath,
        [SCRIPT, "--database-url-env", "REHEARSAL_SOURCE_URL"],
        {
          cwd: ROOT,
          encoding: "utf-8",
          env: { ...process.env, REHEARSAL_SOURCE_URL: source },
        },
      );

      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("Status: PASSED");
      expect(result.stdout).toContain(
        `Supabase migration head: ${supabaseMigrations.at(-1)} (${supabaseMigrations.length} applied)`,
      );
      expect(result.stdout).toMatch(
        /^Payload migration head: \d{8}_\d{6}_\w+ \(\d+ applied\)$/m,
      );
      expect(result.stdout).toMatch(/^Tables compared: \d{3,} \(\d+ rows\)$/m);
      expect(result.stdout).toContain(
        `Custom roles that need a new password: ${Object.keys(CMS_ROLES).join(", ")}`,
      );
      expect(result.stdout).toContain("This is not the hosted rehearsal");
    });

    it("fails when a table is missing, and names it", async () => {
      const outcome = await damaged("DROP TABLE public.crm_notes");

      expect(outcome.status).toBe("failed");
      expect(outcome.problems.join("\n")).toMatch(
        /only in the source[^]*relation public\.crm_notes\n/,
      );
      expect(outcome.problems).toContainEqual(
        expect.stringMatching(
          /^public\.crm_notes: \d+ rows? in the source, no table in the restored copy$/,
        ),
      );
    });

    it("fails when a row is missing, and says how many each side holds", async () => {
      const { rows } = await run(
        source,
        "SELECT count(*)::int AS held FROM public.parties",
      );

      const held = readInteger(readColumn(rows[0], "held"));

      const outcome = await damaged(
        `SET session_replication_role = replica;
         DELETE FROM public.parties WHERE ctid = (SELECT min(ctid) FROM public.parties)`,
      );

      expect(outcome).toMatchObject({
        status: "failed",
        problems: [
          `public.parties: ${held} rows in the source, ${held - 1} in the restored copy`,
        ],
      });
    });

    it("fails when a migration is missing, and names it", async () => {
      const outcome = await damaged(
        `DELETE FROM supabase_migrations.schema_migrations
         WHERE version = (SELECT max(version) FROM supabase_migrations.schema_migrations)`,
      );

      expect(outcome.status).toBe("failed");
      expect(outcome.problems).toContain(
        `Supabase migrations only in the source: ${supabaseMigrations.at(-1)}`,
      );
    });

    it("fails when a rule is grouped in another way", async () => {
      const outcome = await damaged(
        `ALTER POLICY al2683_grouped ON public.crm_notes USING (
           (author_profile_id IS NOT NULL AND visibility = 'standard')
           OR linked_record_id IS NULL)`,
      );

      expect(outcome.problems).toEqual([
        expect.stringContaining("policy public.crm_notes.al2683_grouped"),
      ]);
    });

    it("fails when a table of auth or storage lost its trigger or its row security", async () => {
      const [trigger, rowSecurity] = await Promise.all([
        damaged("DROP TRIGGER on_auth_user_created ON auth.users"),
        damaged("ALTER TABLE storage.objects DISABLE ROW LEVEL SECURITY"),
      ]);

      expect(trigger.problems).toEqual([
        expect.stringContaining("trigger auth.users.on_auth_user_created"),
      ]);
      expect(rowSecurity.problems).toEqual([
        expect.stringContaining("relation storage.objects"),
      ]);
    });

    it("fails when an extension is missing, and when a role lost an attribute or a membership", async () => {
      assert.isDefined(restored);

      try {
        const outcome = await damaged(
          `DROP EXTENSION "uuid-ossp";
           ALTER ROLE service_role NOBYPASSRLS;
           REVOKE tenant_guard FROM postgres`,
        );

        expect(outcome.status).toBe("failed");
        expect(outcome.problems.join("\n")).toContain("extension uuid-ossp");
        expect(outcome.problems.join("\n")).toContain("role service_role");
        expect(outcome.problems.join("\n")).toContain(
          "membership of postgres in tenant_guard",
        );
      } finally {
        await run(
          restored.url,
          `ALTER ROLE service_role BYPASSRLS;
           GRANT tenant_guard TO postgres WITH INHERIT FALSE, SET TRUE`,
        );
      }
    });

    it("leaves no container and no dump, and reports no result, when it is interrupted", async () => {
      const folder = await mkdtemp(path.join(tmpdir(), "al2683-"));
      const before = new Set(rehearsalContainers());
      let started: string[] = [];
      let report = "";

      try {
        const child = spawn(
          process.execPath,
          [SCRIPT, "--database-url-env", "REHEARSAL_SOURCE_URL"],
          {
            cwd: ROOT,
            detached: true,
            stdio: ["ignore", "pipe", "ignore"],
            env: {
              ...process.env,
              REHEARSAL_SOURCE_URL: source,
              TMPDIR: folder,
            },
          },
        );

        child.stdout.on("data", (chunk: Buffer) => {
          report += chunk.toString();
        });

        const closed = once(child, "close");
        await vi.waitFor(
          () => {
            started = rehearsalContainers().filter((name) => !before.has(name));
            expect(started).not.toEqual([]);
          },
          { timeout: 120_000, interval: 200 },
        );
        assert.isDefined(child.pid);
        process.kill(-child.pid, "SIGINT");

        await closed;
        expect(child.exitCode).toBe(130);
        expect(report).toBe("");
        expect(rehearsalContainers()).not.toContain(started[0]);
        await expect(readdir(folder)).resolves.toEqual([]);
      } finally {
        for (const name of started) {
          execFileSync("docker", ["rm", "-f", "-v", name]);
        }

        await rm(folder, { recursive: true, force: true });
      }
    });

    it("fails when the restored copy lost a grant or part of a rule", async () => {
      const [grant, check] = await Promise.all([
        damaged("REVOKE SELECT ON public.profiles FROM service_role"),
        damaged(
          `ALTER TABLE public.eve_launch_reviews DROP CONSTRAINT eve_launch_reviews_summary_check;
           ALTER TABLE public.eve_launch_reviews ADD CONSTRAINT eve_launch_reviews_summary_check
             CHECK (char_length(btrim(summary)) >= 1)`,
        ),
      ]);

      expect(grant.problems).toEqual([
        expect.stringContaining("relation public.profiles"),
      ]);
      expect(check.problems).toEqual([
        expect.stringContaining(
          "constraint public.eve_launch_reviews.eve_launch_reviews_summary_check",
        ),
      ]);
    });
  },
);
