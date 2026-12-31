import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import type { Client } from "pg";
import { expect, test } from "vitest";

import { POSTGRES_IMAGE } from "../../../../scripts/api-contract/stack.mjs";
import { requireDisposableDatabase } from "../../../../scripts/lib/environment-marker.mjs";
import {
  isLoopbackDatabaseUrl,
  psqlConnection,
} from "../../../../scripts/lib/psql.mjs";
import { guideOrg, member } from "../issue-2147/starting-guide-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  inTx,
  role,
} from "../issue-2681/wp8a-rest1-harness";
import type { Staff } from "../issue-2681/wp8a-rest1-harness";
import { committed, connected } from "../issue-2683/outside-journal-bench";

const CHECK = readFileSync("scripts/sql/check-in-restore.sql", "utf-8");

type Copy = { name: string; db: Client };

async function checkpoint(db: Client) {
  const { rows } = await db.query<{ checkpoint: unknown }>(CHECK);
  const value = rows[0]?.checkpoint;

  return rows.length === 1 && Buffer.isBuffer(value) && value.length === 32
    ? value
    : null;
}

async function compare(source: Copy | null, copy: Copy) {
  if (!source || source.name === copy.name) {
    return "missing independent source";
  }

  const final = await checkpoint(source.db);
  const recovered = await checkpoint(copy.db);

  if (!final || !recovered) {
    return "incomplete isolation or evidence";
  }

  return final.equals(recovered) ? "matched" : "stale copy";
}

function databaseUrl(name: string) {
  const url = new URL(ADMIN_URL);
  url.pathname = `/${name}`;

  return url.href;
}

function archive(name: string, input?: Buffer) {
  const { connection, env } = psqlConnection(databaseUrl(name));
  const tool = input ? "pg_restore" : "pg_dump";
  const options = input ? ["--single-transaction"] : ["--format=custom"];

  const result = spawnSync(
    "docker",
    [
      "run",
      "--rm",
      "--network",
      "host",
      "--interactive",
      "-e",
      "PGPASSWORD",
      POSTGRES_IMAGE,
      tool,
      "--no-password",
      "--dbname",
      connection,
      ...options,
    ],
    {
      env,
      input,
      maxBuffer: 32 * 1024 * 1024,
      stdio: ["pipe", "pipe", "pipe"],
    },
  );

  if (result.status !== 0) {
    const detail = result.stderr?.includes("server version mismatch")
      ? " (server version mismatch)"
      : "";

    throw new Error(`${tool} failed on the disposable database${detail}`);
  }

  return result.stdout;
}

async function scratchDatabases() {
  if (
    !isLoopbackDatabaseUrl(ADMIN_URL) ||
    new URL(ADMIN_URL).port === "54322"
  ) {
    throw new Error("Use an isolated local database");
  }

  requireDisposableDatabase({ databaseUrl: ADMIN_URL });
  const template = new URL(ADMIN_URL).pathname.slice(1);

  if (!/^[a-zA-Z0-9_]+$/.test(template)) {
    throw new Error("Expected a simple disposable database name");
  }

  const admin = await connected(databaseUrl("template1"));
  const created: string[] = [];
  const clients: Client[] = [];

  async function isolate(name: string) {
    await admin.query(`ALTER DATABASE ${name} ALLOW_CONNECTIONS false`);
  }

  async function create(dump?: Buffer) {
    const name = `al2141_${randomBytes(8).toString("hex")}`;
    await admin.query(
      `CREATE DATABASE ${name} TEMPLATE "${dump ? "template0" : template}" CONNECTION LIMIT 0`,
    );
    created.push(name);

    if (dump) {
      archive(name, dump);
    }

    const db = await connected(databaseUrl(name));
    clients.push(db);

    if (dump) {
      await isolate(name);
    }

    return { name, db };
  }

  async function release(source: Copy | null, copy: Copy) {
    const status = await compare(source, copy);

    if (status === "matched") {
      await admin.query(`ALTER DATABASE ${copy.name} ALLOW_CONNECTIONS true`);
    }

    return status;
  }

  async function close() {
    try {
      for (const db of clients) {
        await db.end();
      }

      for (const name of created) {
        await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
      }
    } finally {
      await admin.end();
    }
  }

  return { create, isolate, release, close };
}

async function draft(db: Client, who: Staff, remaining = "10 days") {
  const body = randomUUID();
  const revision = randomUUID();
  const operation = randomUUID();

  const { rows } = await db.query<{ deadline: string }>(
    `insert into private.check_in_drafts
       (tenant_id, user_id, body, revision, operation_id, operation_days, saved_at, kept_until)
     values ($1, $2, $3, $4, $5, 90, now() + $6::interval - interval '2160 hours', now() + $6::interval)
     returning kept_until::text as deadline`,
    [who.tenant, who.user, body, revision, operation, remaining],
  );

  return { who, body, revision, operation, deadline: rows[0]?.deadline };
}

type Draft = Awaited<ReturnType<typeof draft>>;

async function probe<T>(name: string, work: (db: Client) => Promise<T>) {
  const db = await connected(databaseUrl(name));

  try {
    return await committed(db, () => work(db));
  } finally {
    await db.end();
  }
}

async function read(db: Client, { who, body, revision, deadline }: Draft) {
  const result = await asCaller(
    db,
    who,
    `select case
       when r = '{"outcome":"not_offered"}'::jsonb then 'absent'
       when r->>'outcome' = 'offered' and r->>'read_only' = 'true'
         and r#>>'{draft,body}' = $2 and r#>>'{draft,revision}' = $3
         and (r#>>'{draft,kept_until}')::timestamptz = $4 then 'retained'
       else 'unexpected' end as result
       from public.read_check_in_draft($1) r`,
    [who.tenant, body, revision, deadline],
  );

  return result.ok ? result.rows[0]?.result : result.code;
}

async function clear(db: Client, { who, revision }: Draft, operation: string) {
  const result = await asCaller(
    db,
    who,
    `select r->>'outcome' as outcome, r->'draft' = 'null'::jsonb and r ? 'blank_revision' as blank
       from public.save_check_in_draft($1, '', $2, $3) r`,
    [who.tenant, revision, operation],
  );

  return result.ok ? result.rows[0] : result.code;
}

async function cleanup(db: Client) {
  await role(db, "service_role");

  const { rows } = await db.query<{ deleted: number }>(
    "select public.delete_expired_check_in_drafts() as deleted",
  );

  await role(db, null);

  return rows[0]?.deleted;
}

async function beforeBackup(db: Client) {
  const initial = await db.query<{ empty: boolean }>(
    `select not exists (select from private.check_in_drafts)
        and not exists (select from private.check_in_draft_operations)
        and not exists (select from private.check_in_draft_period) as empty`,
  );

  expect(initial.rows).toEqual([{ empty: true }]);
  await db.query("delete from auth.sessions");
  const org = await guideOrg(db);
  const another = () => member(db, org.tenant, "missionary");
  const unaffected = await draft(db, (await guideOrg(db)).missionary);
  const usedId = randomUUID();

  await db.query(
    `insert into private.check_in_draft_operations (tenant_id, user_id, draft_id, operation_id, expires_at)
     select tenant_id, user_id, draft_id, $2, kept_until - interval '1 day'
       from private.check_in_drafts where revision = $1`,
    [unaffected.revision, usedId],
  );

  return {
    cleared: await draft(db, org.missionary),
    revoked: await draft(db, await another()),
    changed: await draft(db, await another()),
    expired: await draft(db, await another(), "5 seconds"),
    unaffected,
    usedId,
    clearId: randomUUID(),
  };
}

type Writers = Awaited<ReturnType<typeof beforeBackup>>;

async function laterDecisions(db: Client, writers: Writers) {
  const { cleared, clearId, revoked, changed } = writers;
  await expect(clear(db, cleared, clearId)).resolves.toEqual({
    outcome: "saved",
    blank: true,
  });
  await db.query(
    "update authz.memberships set revoked_at = now(), is_active = false where id = $1",
    [revoked.who.assignment],
  );
  await db.query("update authz.memberships set role = 'donor' where id = $1", [
    changed.who.assignment,
  ]);
  await db.query("delete from auth.sessions");
}

async function rejectDrift(source: Copy, candidate: Copy, writers: Writers) {
  const { db } = candidate;
  const { cleared, unaffected, changed } = writers;

  await inTx(db, async () => {
    await expect(read(db, unaffected)).resolves.toBe("retained");
    await expect(compare(source, candidate)).resolves.toBe(
      "incomplete isolation or evidence",
    );
  });

  for (const [sql, key] of [
    [
      "update private.check_in_drafts set kept_until = kept_until + interval '1 second' where revision = $1",
      unaffected.revision,
    ],
    [
      "update private.check_in_drafts set body = gen_random_uuid()::text where revision = $1",
      unaffected.revision,
    ],
    [
      "update private.check_in_draft_operations set operation_id = gen_random_uuid() where operation_id = $1",
      cleared.operation,
    ],
    [
      "delete from private.check_in_draft_operations where operation_id = $1",
      writers.usedId,
    ],
    [
      "update authz.memberships set role = 'missionary' where id = $1",
      changed.who.assignment,
    ],
    [
      "update public.tenants set status = 'suspended' where id = $1",
      unaffected.who.tenant,
    ],
    [
      "insert into auth.users (id, email) values ($1, gen_random_uuid()::text || '@example.test')",
      randomUUID(),
    ],
  ] as const) {
    await inTx(db, async () => {
      const change = await db.query(sql, [key]);
      expect(change.rowCount).toBe(1);
      await expect(compare(source, candidate)).resolves.toBe("stale copy");
    });
  }
}

async function verifyRecovery(db: Client, writers: Writers) {
  const { cleared, clearId, revoked, changed, expired, unaffected } = writers;
  await expect(read(db, cleared)).resolves.toBe("absent");

  const receipt = await db.query<{ intact: boolean }>(
    `select d.body = '' and d.operation_id = $3 and d.expected_revision = $4
       and d.kept_until = $5 and r.expires_at = $5 and r.operation_id = $6 as intact
       from private.check_in_drafts d
       join private.check_in_draft_operations r using (tenant_id, user_id, draft_id)
      where d.tenant_id = $1 and d.user_id = $2`,
    [
      cleared.who.tenant,
      cleared.who.user,
      clearId,
      cleared.revision,
      cleared.deadline,
      cleared.operation,
    ],
  );

  expect(receipt.rows).toEqual([{ intact: true }]);
  await expect(clear(db, cleared, clearId)).resolves.toEqual({
    outcome: "saved",
    blank: true,
  });

  for (const lost of [revoked, changed]) {
    await expect(read(db, lost)).resolves.toBe("42501");
    await expect(clear(db, lost, randomUUID())).resolves.toBe("42501");
  }

  await expect(read(db, expired)).resolves.toBe("absent");
  await expect(clear(db, expired, randomUUID())).resolves.toMatchObject({
    outcome: "not_offered",
  });
  await expect(read(db, unaffected)).resolves.toBe("retained");
  await expect(clear(db, unaffected, writers.usedId)).resolves.toMatchObject({
    outcome: "conflict",
  });
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

test.skipIf(!ADMIN_URL)(
  "AC28-Q22: hold a pre-clear restore and admit only the verified final copy without a period",
  { timeout: 240_000 },
  async () => {
    const scratch = await scratchDatabases();

    try {
      const source = await scratch.create();
      const writers = await beforeBackup(source.db);

      await expect(
        inTx(source.db, () => read(source.db, writers.expired)),
      ).resolves.toBe("retained");
      const backup = archive(source.name);
      await committed(source.db, () => laterDecisions(source.db, writers));
      const old = await scratch.create(backup);

      await expect(
        inTx(old.db, () => read(old.db, writers.cleared)),
      ).resolves.toBe("retained");
      await expect(scratch.release(null, old)).resolves.toBe(
        "missing independent source",
      );
      await expect(scratch.release(old, old)).resolves.toBe(
        "missing independent source",
      );
      await expect(scratch.release(source, old)).resolves.toBe(
        "incomplete isolation or evidence",
      );

      await source.db.query("select pg_sleep_until($1::timestamptz)", [
        writers.expired.deadline,
      ]);
      const final = archive(source.name);
      const lingering = await connected(databaseUrl(source.name));

      try {
        await scratch.isolate(source.name);
        await expect(compare(source, old)).resolves.toBe(
          "incomplete isolation or evidence",
        );
      } finally {
        await lingering.end();
      }

      await expect(scratch.release(source, old)).resolves.toBe("stale copy");
      await expect(
        probe(old.name, (db) => read(db, writers.cleared)),
      ).rejects.toMatchObject({ code: "55000" });
      await expect(
        probe(old.name, (db) => clear(db, writers.cleared, writers.clearId)),
      ).rejects.toMatchObject({ code: "55000" });
      await expect(probe(old.name, cleanup)).rejects.toMatchObject({
        code: "55000",
      });

      const candidate = await scratch.create(final);
      await rejectDrift(source, candidate, writers);
      await expect(scratch.release(source, candidate)).resolves.toBe("matched");
      await probe(candidate.name, (db) => verifyRecovery(db, writers));
      await expect(probe(candidate.name, cleanup)).resolves.toBe(1);
      await expect(probe(candidate.name, cleanup)).resolves.toBe(0);
      await expect(
        probe(candidate.name, (db) => read(db, writers.unaffected)),
      ).resolves.toBe("retained");
    } finally {
      await scratch.close();
    }
  },
);
