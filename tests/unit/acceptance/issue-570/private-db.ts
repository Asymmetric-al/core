import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { Client } from "pg";
import { expect } from "vitest";
import { psqlConnection } from "../../../../scripts/lib/psql.mjs";
import { parseImportChunk } from "../../../../packages/api/src/admin/crm/imports/parse";
import { ADMIN_URL, backendPid } from "../issue-2678/harness";
import {
  commitImportRpc,
  issueImportUploadRpc,
  readImportBatchRpc,
  reverseImportChunkRpc,
  reverseImportRpc,
  seedImportWorld,
  stageImportChunkRpc,
  startImportDryRunRpc,
} from "../issue-2686/wp13-0-harness";
import { applyUntilSettled, claimFor, ok } from "../issue-2686/wp13-3-harness";
import { blockedOrSettled } from "../shared/postgres";
import { donor, party } from "./harness";

export const migrations = readdirSync("supabase/migrations")
  .filter((f) => /^\d{14}_.*\.sql$/.test(f))
  .sort();

export const files = migrations.filter((f) =>
  /_al570_(?:party_kind(?:_index)?|households_and_organizations)\.sql$/.test(f),
);

export const down = files.toReversed().map((f) => `rollback_${f}`);
export const fill = "select * from private.fill_party_kinds($1,$2)";

export const disable = `alter table public.donors disable trigger donors_record_party_kind;
  alter table private.import_bindings disable trigger import_bindings_record_party_kind;
  alter table public.missionaries disable trigger missionaries_record_party_kind`;

export const enable = `alter table public.donors enable trigger donors_record_party_kind;
  alter table private.import_bindings enable trigger import_bindings_record_party_kind;
  alter table public.missionaries enable trigger missionaries_record_party_kind`;

export function createPrivateDatabase() {
  const database = `acc570_${randomUUID().replaceAll("-", "")}`;
  const admin = new Client({ connectionString: ADMIN_URL });
  let db!: Client;
  let url = "";
  let tenant = "";
  let baseline: unknown;

  function replay(names: string[], bootstrap = false) {
    const { connection, env } = psqlConnection(url);

    const input = names
      .map((name) => {
        const include = `\\i supabase/migrations/${name}\n`;

        return name.endsWith("_foundation_1_schema.sql")
          ? `begin;\n${include}commit;\n`
          : `${include}reset role; discard all;\n`;
      })
      .join("");

    const result = spawnSync(
      process.env.PSQL_BIN || "psql",
      [connection, "-X", "-q", "-v", "ON_ERROR_STOP=1", "-f", "-"],
      {
        env,
        encoding: "utf-8",
        input:
          (bootstrap ? "\\i scripts/sql/supabase-compat-bootstrap.sql\n" : "") +
          input,
        stdio: ["pipe", "ignore", "pipe"],
        timeout: 120_000,
        maxBuffer: 8_000_000,
      },
    );

    return { status: result.status, error: result.stderr?.slice(-600) };
  }

  function apply(names: string[], bootstrap = false) {
    const result = replay(names, bootstrap);
    expect(result.status, result.error).toBe(0);
  }

  function refuses(word: string) {
    const result = replay(down);
    expect(result.status).toBe(3);
    expect(result.error).toContain(word);
  }

  async function catalog() {
    return (
      await db.query<{ entry: string }>(`with tables as (
      select oid,relnamespace::regnamespace::text schemaname,relname,relacl,relrowsecurity,relforcerowsecurity from pg_class
        where (relnamespace='public'::regnamespace
          and relname in ('parties','missionaries','donors','donations','households','household_members','org_profiles','org_contacts'))
          or (relnamespace='private'::regnamespace and relname='party_kind_donor_exclusions')
    )
    select entry from (
      select concat(schemaname,relname,relacl,relrowsecurity,relforcerowsecurity) entry from tables
      union all select concat(schemaname,relname,attname,atttypid::regtype,attnotnull,attacl,attgenerated,pg_get_expr(adbin,adrelid))
        from tables t join pg_attribute a on attrelid=t.oid left join pg_attrdef d on adrelid=t.oid and adnum=attnum where attnum>0 and not attisdropped
      union all select concat(schemaname,relname,conname,pg_get_constraintdef(c.oid),convalidated) from tables t join pg_constraint c on conrelid=t.oid
      union all select pg_get_indexdef(indexrelid) from tables join pg_index on indrelid=oid
      union all select pg_get_triggerdef(g.oid) from tables t join pg_trigger g on tgrelid=t.oid where not tgisinternal
      union all select p::text from pg_policies p join tables t on p.schemaname=t.schemaname and p.tablename=t.relname
      union all select concat(pg_get_functiondef(p.oid),proacl) from pg_proc p where proname like '%party_kind%' or proname in ('household_members_no_overlap','import_donor_type')
      union all select pg_get_triggerdef(oid) from pg_trigger where tgrelid='private.import_bindings'::regclass and not tgisinternal
      union all select concat(record_type,field_key,surface,visible,editable,exportable,sensitivity_category) from field_policies where record_type in(select relname from tables where schemaname='public')
      union all select typname from pg_type where typtype='e'
    ) entries order by entry collate "C"`)
    ).rows;
  }

  async function open() {
    await admin.connect();
    await admin.query(`create database ${database} template template0`);
    const target = new URL(ADMIN_URL ?? "");
    target.pathname = `/${database}`;
    url = target.toString();
    db = new Client({ connectionString: url });
    await db.connect();
    apply(
      migrations.filter((f) => !files[0] || f < files[0]),
      true,
    );
    baseline = await catalog();
    apply(files);
    tenant = randomUUID();
    await db.query(
      "insert into tenants(id,name,slug) values($1,'Example','example570')",
      [tenant],
    );
    await db.query(
      "insert into legal_entities(tenant_id,name,country_code,currency,legal_name) values($1,'Example','US','usd','Example')",
      [tenant],
    );
  }

  async function close() {
    await db?.end();
    await admin.query(`drop database if exists ${database} with (force)`);
    await admin.end();
  }

  async function race<T, U>(
    hold: () => Promise<T>,
    wait: (other: Client) => Promise<U>,
  ) {
    const other = new Client({ connectionString: url });
    await other.connect();

    try {
      const holder = await backendPid(db);
      const waiter = await backendPid(other);
      await db.query("begin");
      await hold();

      const settle = async () => {
        try {
          return { value: await wait(other) };
        } catch (error) {
          return { error };
        }
      };

      const attempt = settle();
      const blocked = await blockedOrSettled(db, attempt, waiter, holder);
      await db.query("commit");
      const answer = await attempt;
      expect(blocked, "the second writer must wait for the first").toBe(true);

      return answer;
    } finally {
      await db.query("rollback");
      await other.end();
    }
  }

  async function attemptJob(
    args: string[] = [],
    release?: () => Promise<void>,
  ) {
    const child = spawn(
      process.execPath,
      ["scripts/db/fill-party-kinds.mjs", ...args],
      {
        env: { ...process.env, BACKFILL_DATABASE_URL: url },
        timeout: 30_000,
      },
    );

    let stdout = "";
    let stderr = "";
    let released: Promise<void> | undefined;
    child.stdout.setEncoding("utf-8").on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.setEncoding("utf-8").on("data", (chunk: string) => {
      stderr += chunk;

      if (stderr.includes("retry") && !released) {
        released = release?.();
      }
    });
    await once(child, "close");
    await released;

    return {
      status: child.exitCode,
      stderr: stderr.trim(),
      lines: stdout.trim().split("\n"),
    };
  }

  async function runJob() {
    const out = await attemptJob();
    expect(out.status, out.stderr).toBe(0);

    return out.lines;
  }

  async function legacyOrganizations() {
    await db.query(disable);
    const ids: string[] = [];

    try {
      for (const type of ["church", "Foundation", "Organization"]) {
        const id = await party(db, null, tenant);
        ids.push(id);
        await db.query(donor, [tenant, id, type, " Secret legal name "]);
      }
    } finally {
      await db.query(enable);
    }

    return ids.toSorted();
  }

  return {
    get db() {
      return db;
    },
    get url() {
      return url;
    },
    get tenant() {
      return tenant;
    },
    get baseline() {
      return baseline;
    },
    open,
    close,
    replay,
    apply,
    refuses,
    catalog,
    race,
    attemptJob,
    runJob,
    legacyOrganizations,
  };
}

export async function stageAndCommitImport(
  db: Client,
  source: string,
  legacy: boolean,
) {
  const { A } = await seedImportWorld(db);

  const people = [
    {
      kind: "worker",
      source,
      external_id: "worker",
      legal_name: "Fixture",
      legal_entity_id: A.entity,
    },
    ...["individual", "church", "foundation", "organization", undefined].map(
      (type) => ({
        kind: "donor",
        source,
        external_id: type ?? "unknown",
        name: "Test",
        type,
      }),
    ),
  ];

  const { batch_id } = ok(
    await issueImportUploadRpc(db, A.admin, {
      p_source: source,
      p_request_id: randomUUID(),
    }),
  );

  ok(await startImportDryRunRpc(db, A.admin, { p_batch_id: batch_id }));

  const bytes = Buffer.from(
    people.map((row) => `${JSON.stringify(row)}\n`).join(""),
  );

  ok(
    await stageImportChunkRpc(
      db,
      parseImportChunk(await claimFor(db, "validate", batch_id), {
        bytes,
        eof: true,
      }),
    ),
  );

  const ready = ok(
    await readImportBatchRpc(db, A.admin, {
      p_batch_id: batch_id,
      p_after: 0,
    }),
  );

  expect(ready).toMatchObject({ state: "ready", errors: [] });
  ok(
    await commitImportRpc(db, A.admin, {
      p_batch_id: batch_id,
      p_digest: ready.digest,
      p_expected: ready.expected,
      p_reason: "Checked the file",
    }),
  );

  if (legacy) {
    await db.query(disable);
  }

  try {
    const { ticks } = await applyUntilSettled(db, batch_id);
    expect(ticks.map(ok).at(-1)?.state).toBe("committed");
  } finally {
    await db.query(enable);
  }

  return { A, batch_id, people };
}

export async function reverseWholeImport(
  db: Client,
  admin: Parameters<typeof reverseImportRpc>[1],
  batchId: string,
  count: number,
) {
  ok(
    await reverseImportRpc(db, admin, {
      p_batch_id: batchId,
      p_action: "reverse",
      p_reason: "Wrong file",
    }),
  );
  let state = "reversing";

  for (let i = 0; i < count + 1 && state === "reversing"; i += 1) {
    const claim = await claimFor(db, "reverse", batchId);
    state = ok(
      await reverseImportChunkRpc(db, {
        p_batch_id: batchId,
        p_attempt: claim.attempt,
      }),
    ).state;
  }

  expect(state).toBe("reversed");
}

export async function importFacts(db: Client, batchId: string) {
  return (
    await db.query<Record<string, string | null>>(
      `select b.external_id,p.party_kind,p.party_kind_source,o.org_type from private.import_bindings b
      join parties p on p.id=b.party_id left join org_profiles o on o.id=p.id where b.batch_id=$1 order by b.external_id`,
      [batchId],
    )
  ).rows;
}

export async function importBindings(db: Client, batchId: string) {
  return (
    await db.query<{ touched: boolean; archived: boolean }>(
      "select touched_at is not null touched,archived_at is not null archived from private.import_bindings where batch_id=$1",
      [batchId],
    )
  ).rows;
}
