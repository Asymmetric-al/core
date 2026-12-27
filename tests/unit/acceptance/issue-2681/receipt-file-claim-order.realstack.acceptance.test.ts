import { z } from "zod";
import { readRows } from "./postgres-result";
import { isRecord } from "../../../../packages/api/src/shared/json-coerce";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  isLoopbackDatabaseUrl,
  psqlConnection,
} from "../../../../scripts/lib/psql.mjs";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  existingDonor,
  feeFund,
  giftIntake,
  giftOf,
  inTx,
  outcomeOf,
  pay,
  replica,
  role,
  seedTwoTenants,
  staff,
} from "./wp8a-rest2a-harness";
import type { Line, Side } from "./wp8a-rest2a-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const MIGRATION = "20270212010000_al2681_receipt_file_claim_order.sql";
const ROLLBACK = `rollback_${MIGRATION}`;
const MIGRATION_PATH = path.resolve("supabase/migrations", MIGRATION);
const ROLLBACK_PATH = path.resolve("supabase/migrations", ROLLBACK);
const HASH = "d".repeat(64);

const INSPECTED_ROLES = [
  "anon",
  "authenticated",
  "authenticator",
  "cms_owner",
  "cms_runtime",
  "document_cutover_reader",
  "postgres",
  "public",
  "service_role",
  "tenant_guard",
] as const;

const claimSchema = z.looseObject({
  id: z.string(),
  tenant_id: z.string(),
  template_version: z.number().int(),
  storage_key: z.string(),
  claim_token: z.string(),
  attempt: z.number().int(),
  stored: z.boolean(),
  replaces_prior: z.boolean().optional(),
  facts: z.looseObject({}),
  lines: z.array(z.looseObject({})),
});

type Claimed = z.infer<typeof claimSchema>;

type CatalogRow = {
  sig: string;
  owner: string;
  secdef: boolean;
  volatile: string;
  parallel: string;
  strict: boolean;
  config: string[] | null;
  acl: string[] | null;
  privileges: Record<string, boolean>;
  def: string;
};

type CatalogMarks = Omit<CatalogRow, "def">;

function record(value: unknown) {
  if (!isRecord(value)) {
    throw new Error("Expected a JSON object");
  }

  return { ...value };
}

const readClaims = (value: unknown) =>
  z.array(claimSchema).parse(record(value).rows);

function at<T>(items: readonly T[], index: number): T {
  const item = items.at(index);

  if (item === undefined) {
    throw new Error(`No item at ${index}`);
  }

  return item;
}

function must<T>(value: T | undefined | null): T {
  if (value === undefined || value === null) {
    throw new Error("Missing value");
  }

  return value;
}

function transactionBody(file: string) {
  const sql = readFileSync(path.resolve("supabase/migrations", file), "utf-8");
  const body = /^BEGIN;\r?\n([\s\S]+)^COMMIT;\s*$/m.exec(sql);

  if (!body) {
    throw new Error(`${file} runs in one transaction`);
  }

  return must(body[1]);
}

async function openReplay(adminUrl: string, stopBefore: string) {
  if (!isLoopbackDatabaseUrl(adminUrl)) {
    throw new Error("A local database is required for migration replay");
  }

  const directory = path.resolve("supabase/migrations");

  const files = readdirSync(directory)
    .filter((file) => /^\d{14}_.+\.sql$/.test(file))
    .sort();

  const foundation = files.indexOf("20260214090000_foundation_1_schema.sql");
  const stop = files.indexOf(stopBefore);

  if (foundation === -1 || stop <= foundation) {
    throw new Error("Missing migration replay boundary");
  }

  const url = new URL(adminUrl);

  const prefix = url.pathname
    .slice(1)
    .replaceAll(/[^a-zA-Z0-9-]/g, "")
    .slice(0, 16);

  const name = `${prefix}-rorder-${randomUUID()}`;
  url.pathname = `/${name}`;
  const { connection, env } = psqlConnection(url.href);

  const include = (filePath: string) =>
    `\\i '${filePath.replaceAll("\\", "/").replaceAll("'", "''")}'`;

  const runScript = (script: string) => {
    const result = spawnSync(
      process.env.PSQL_BIN || "psql",
      [connection, "-Xq", "-v", "ON_ERROR_STOP=1", "-f", "-"],
      { encoding: "utf-8", env, input: script },
    );

    if (result.error) {
      throw result.error;
    }

    if (result.status !== 0) {
      throw new Error(result.stderr);
    }
  };

  const admin = new Client({ connectionString: adminUrl });
  await admin.connect();
  let created = false;

  const close = async () => {
    try {
      if (created) {
        await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`);
      }
    } finally {
      await admin.end();
    }
  };

  try {
    await admin.query(`CREATE DATABASE "${name}" TEMPLATE template0`);
    created = true;

    runScript(
      [
        "SET synchronous_commit = off;",
        include(path.resolve("scripts/sql/supabase-compat-bootstrap.sql")),
        include(path.resolve("scripts/sql/hosted-default-privileges.sql")),
        ...files
          .slice(0, foundation)
          .map((file) => include(path.join(directory, file))),
        "BEGIN;",
        include(path.join(directory, at(files, foundation))),
        "COMMIT;",
        ...files
          .slice(foundation + 1, stop)
          .map((file) => include(path.join(directory, file))),
        "",
      ].join("\n"),
    );

    return {
      url: url.href,
      apply: (file: string) =>
        runScript(`${include(path.join(directory, file))}\n`),
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}

async function claimCatalog(client: Client): Promise<CatalogRow[]> {
  return (
    await client.query<CatalogRow>(
      `select n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' as sig,
              pg_get_userbyid(p.proowner) as owner,
              p.prosecdef as secdef,
              p.provolatile as volatile,
              p.proparallel as parallel,
              p.proisstrict as strict,
              p.proconfig as config,
              p.proacl::text[] as acl,
              (
                select jsonb_object_agg(r, has_function_privilege(r, p.oid, 'EXECUTE'))
                  from unnest($1::text[]) as r
              ) as privileges,
              pg_get_functiondef(p.oid) as def
         from pg_proc p
         join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'
          and p.proname = 'gift_receipt_file_claim'
        order by sig`,
      [INSPECTED_ROLES],
    )
  ).rows;
}

function marksOnly(rows: readonly CatalogRow[]): CatalogMarks[] {
  return rows.map(({ def: _def, ...marks }) => marks);
}

async function parkForeignQueue(
  c: Client,
  template: string,
  excludeTenants: string[] = [],
) {
  await role(c, null);

  await c.query(
    `update private.receipt_reissue_rollout
        set finished = true
      where not finished`,
  );

  await c.query(
    `update private.receipt_reissues
        set completed_at = now()
      where completed_at is null
        and not (tenant_id = any($1::uuid[]))`,
    [excludeTenants],
  );

  await c.query(
    `insert into public.gift_receipt_files
       (tenant_id, facts_id, template_version, status, pending_reason)
     select f.tenant_id, f.id, ${template}, 'pending', 'render_failed'
       from public.gift_receipt_facts f
      where f.fact_reason <> 'void'
        and not (f.tenant_id = any($1::uuid[]))
        and not exists (
          select 1 from public.gift_receipt_files r
           where r.tenant_id = f.tenant_id
             and r.facts_id = f.id
             and (r.status = 'ready'
                  or r.template_version = ${template})
        )
        and not exists (
          select 1 from public.gift_receipt_facts n
           where n.tenant_id = f.tenant_id
             and n.posted_gift_id = f.posted_gift_id
             and n.facts_version > f.facts_version
        )
     on conflict on constraint gift_receipt_files_facts_template_key do nothing`,
    [excludeTenants],
  );

  await c.query(
    `update public.gift_receipt_files
        set status = 'pending',
            pending_reason = 'render_failed',
            claim_token = null,
            claimed_at = null,
            next_attempt_at = null
      where status <> 'ready'
        and not (tenant_id = any($1::uuid[]))`,
    [excludeTenants],
  );
}

function kit(c: Client, newest: number) {
  async function rpc(sql: string, args: unknown[] = []) {
    await role(c, null);
    await c.query(
      "select pg_catalog.set_config('app.current_tenant_id','',true)",
    );
    await role(c, "service_role");

    try {
      const r = await attempt(c, sql, args);

      if (!r.ok) {
        throw new Error(`${r.code} ${r.message}`);
      }

      return record(at(r.rows, 0).r);
    } finally {
      await role(c, null);
    }
  }

  async function postGift(side: Side, surname: string) {
    const admin = await staff(c, side, "admin");
    const finance = await staff(c, side, "finance");
    await c.query("update public.legal_entities set tax_id=$2 where id=$1", [
      side.entity,
      "99-0011223",
    ]);
    outcomeOf(
      await asCaller(
        c,
        admin,
        "select public.set_auto_posting_enabled($1,$2,$3) r",
        [side.tenant, false, "Configure posting lane"],
      ),
    );
    const email = `${randomUUID()}@example.test`;

    const donor = await existingDonor(c, side, {
      name: `Ada ${surname}`,
      email,
    });

    const lines: Line[] = [
      { amount: 6000 },
      { amount: 3900 },
      { amount: 100, fund: await feeFund(c, side), fee: true },
    ];

    const intake = await giftIntake(c, side, {
      lines,
      contact: { email, first: "Ada", last: surname },
    });

    await pay(c, intake);
    const staged = await giftOf(c, intake.donationId);
    expect(staged?.donor_id).toBe(donor);
    const stageId = String(staged?.id);

    const { rev } = at(
      (
        await c.query<{ rev: string }>(
          "select updated_at::text rev from public.staged_gifts where id=$1",
          [stageId],
        )
      ).rows,
      0,
    );

    const posted = await asCaller(
      c,
      finance,
      "select public.approve_and_post_staged_gift($1,$2,$3,$4,$5) r",
      [side.tenant, stageId, rev, randomUUID(), "Post claim order fixture"],
    );

    expect(posted.ok, posted.message).toBe(true);
    const gift = String(record(at(posted.rows, 0).r).posted_gift_id);

    const fileId = at(
      (
        await c.query<{ id: string }>(
          `select r.id
             from public.gift_receipt_files r
             join public.gift_receipt_facts f
               on (f.tenant_id, f.id) = (r.tenant_id, r.facts_id)
            where f.tenant_id = $1
              and f.posted_gift_id = $2
            order by f.facts_version, r.template_version`,
          [side.tenant, gift],
        )
      ).rows,
      0,
    ).id;

    return { side, donation: intake.donationId, gift, fileId };
  }

  type Gift = Awaited<ReturnType<typeof postGift>>;

  const claim = async (limit: number, max = newest) =>
    readClaims(
      await rpc("select public.gift_receipt_file_claim($1,$2) r", [limit, max]),
    );

  const fail = (id: string, token: string, reason = "render_failed") =>
    rpc("select public.gift_receipt_file_fail($1,$2,$3) r", [
      id,
      token,
      reason,
    ]);

  const finish = (id: string, token: string, size: number) =>
    rpc("select public.gift_receipt_file_finish($1,$2,$3,$4) r", [
      id,
      token,
      HASH,
      size,
    ]);

  async function ready(row: Claimed, size = 512) {
    await c.query(
      `insert into storage.objects (bucket_id, name, metadata)
       values ('gift-files', $1, jsonb_build_object('size', $2::int, 'mimetype', 'application/pdf'))`,
      [row.storage_key, size],
    );
    await expect(finish(row.id, row.claim_token, size)).resolves.toEqual({
      outcome: "ready",
    });
  }

  async function decision(g: Gift) {
    return at(
      (
        await c.query<{ decision: string }>(
          "select decision::text from private.current_receipt_source($1,$2)",
          [g.side.tenant, g.gift],
        )
      ).rows,
      0,
    ).decision;
  }

  async function fileState(fileId: string) {
    return at(
      (
        await c.query<{
          id: string;
          status: string;
          pending_reason: string | null;
          attempts: number;
          next_attempt_at: string | null;
        }>(
          `select id, status, pending_reason, attempts, next_attempt_at::text
             from public.gift_receipt_files
            where id = $1`,
          [fileId],
        )
      ).rows,
      0,
    );
  }

  async function makeFailedRetry(
    side: Side,
    surname: string,
    createdAt: string,
    retryAt: string,
  ) {
    const g = await postGift(side, surname);
    const first = await claim(1, newest);
    expect(first.map((row) => row.id)).toEqual([g.fileId]);
    expect(at(first, 0).attempt).toBe(1);
    await expect(
      fail(at(first, 0).id, at(first, 0).claim_token),
    ).resolves.toEqual({
      outcome: "pending",
      reason: "awaiting_render",
    });
    const nextAttempt: unknown = expect.any(String);

    await expect(fileState(g.fileId)).resolves.toMatchObject({
      status: "pending",
      pending_reason: "awaiting_render",
      attempts: 1,
      next_attempt_at: nextAttempt,
    });
    await c.query(
      `update public.gift_receipt_files
          set created_at = $2::timestamptz,
              next_attempt_at = $3::timestamptz
        where id = $1`,
      [g.fileId, createdAt, retryAt],
    );

    return g;
  }

  async function makeRefusedDue(
    side: Side,
    surname: string,
    createdAt: string,
    retryAt: string,
  ) {
    const g = await postGift(side, surname);
    await replica(
      c,
      "update public.donations set refund_amount = 500 where tenant_id = $1 and id = $2",
      [side.tenant, g.donation],
    );
    await expect(decision(g)).resolves.toBe("inconsistent");
    await expect(claim(1, newest)).resolves.toEqual([]);
    const nextAttempt: unknown = expect.any(String);

    await expect(fileState(g.fileId)).resolves.toMatchObject({
      status: "pending",
      pending_reason: "awaiting_render",
      attempts: 0,
      next_attempt_at: nextAttempt,
    });
    await replica(
      c,
      "update public.donations set refund_amount = 0 where tenant_id = $1 and id = $2",
      [side.tenant, g.donation],
    );
    await expect(decision(g)).resolves.toBe("current");
    await c.query(
      `update public.gift_receipt_files
          set created_at = $2::timestamptz,
              next_attempt_at = $3::timestamptz
        where id = $1`,
      [g.fileId, createdAt, retryAt],
    );

    return g;
  }

  async function makeFresh(side: Side, surname: string, createdAt: string) {
    const g = await postGift(side, surname);
    await c.query(
      `update public.gift_receipt_files
          set created_at = $2::timestamptz,
              next_attempt_at = null
        where id = $1`,
      [g.fileId, createdAt],
    );

    return g;
  }

  async function tenantSnapshot(tenant: string) {
    return readRows(
      (
        await c.query(
          `select id, status, pending_reason, attempts, sha256, next_attempt_at::text
           from public.gift_receipt_files
          where tenant_id = $1
          order by id`,
          [tenant],
        )
      ).rows,
    );
  }

  async function mailCount(tenant: string) {
    return at(
      (
        await c.query<{ n: number }>(
          "select count(*)::int n from public.email_send_logs where tenant_id = $1",
          [tenant],
        )
      ).rows,
      0,
    ).n;
  }

  return {
    postGift,
    claim,
    fail,
    ready,
    fileState,
    makeFailedRetry,
    makeRefusedDue,
    makeFresh,
    tenantSnapshot,
    mailCount,
  };
}

describe.skipIf(!ADMIN_URL)(
  "AL-2681 receipt file claim order: due render retries claim in turn ahead of newer files and behind older ones; admission-refused rows wait behind class 1 (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const k = kit(db, 4);

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function world() {
      await parkForeignQueue(db, "private.receipt_file_template(f)");
      const { A, B } = await seedTwoTenants(db);
      const controlGift = await k.postGift(B, "Control");
      const claimedControl = await k.claim(1, 4);
      expect(claimedControl.map((row) => row.id)).toEqual([controlGift.fileId]);
      await k.ready(at(claimedControl, 0));
      const beforeB = await k.tenantSnapshot(B.tenant);

      const unchanged = async () => {
        await expect(k.tenantSnapshot(B.tenant)).resolves.toEqual(beforeB);
        await expect(k.mailCount(A.tenant)).resolves.toBe(0);
        await expect(k.mailCount(B.tenant)).resolves.toBe(0);
      };

      return { A, B, unchanged };
    }

    it("claims a file whose render retry is due before a file created after its retry time", () =>
      inTx(db, async () => {
        const { A, unchanged } = await world();

        const retried = await k.makeFailedRetry(
          A,
          "Retried",
          "2000-01-01T00:00:00Z",
          "2000-01-02T00:00:00Z",
        );

        const later = await k.makeFresh(A, "Later", "2000-01-03T00:00:00Z");

        const first = await k.claim(1, 4);
        expect(first.map((row) => row.id)).toEqual([retried.fileId]);
        expect(at(first, 0).attempt).toBe(2);

        const second = await k.claim(1, 4);
        expect(second.map((row) => row.id)).toEqual([later.fileId]);
        expect(at(second, 0).attempt).toBe(1);

        await expect(k.claim(1, 4)).resolves.toEqual([]);
        await unchanged();
      }));

    it("claims a file created before a render retry's due time ahead of the due retry", () =>
      inTx(db, async () => {
        const { A, unchanged } = await world();

        const retried = await k.makeFailedRetry(
          A,
          "Retried",
          "1999-12-31T00:00:00Z",
          "2000-01-02T00:00:00Z",
        );

        const earlier = await k.makeFresh(A, "Earlier", "2000-01-01T00:00:00Z");
        const later = await k.makeFresh(A, "Later", "2000-01-03T00:00:00Z");

        const first = await k.claim(1, 4);
        expect(first.map((row) => row.id)).toEqual([earlier.fileId]);
        expect(at(first, 0).attempt).toBe(1);

        const second = await k.claim(1, 4);
        expect(second.map((row) => row.id)).toEqual([retried.fileId]);
        expect(at(second, 0).attempt).toBe(2);

        const third = await k.claim(1, 4);
        expect(third.map((row) => row.id)).toEqual([later.fileId]);
        expect(at(third, 0).attempt).toBe(1);

        await expect(k.claim(1, 4)).resolves.toEqual([]);
        await unchanged();
      }));

    it("does not claim a file refused by the admission check before a file never put off or a due render retry", () =>
      inTx(db, async () => {
        const { A, unchanged } = await world();

        const refused = await k.makeRefusedDue(
          A,
          "Refused",
          "1999-01-01T00:00:00Z",
          "2000-01-01T00:00:00Z",
        );

        await db.query(
          "update public.gift_receipt_files set next_attempt_at = clock_timestamp() + interval '1 hour' where id = $1",
          [refused.fileId],
        );

        const retried = await k.makeFailedRetry(
          A,
          "Retried",
          "1999-06-01T00:00:00Z",
          "2000-01-06T00:00:00Z",
        );

        await db.query(
          "update public.gift_receipt_files set next_attempt_at = timestamptz '2000-01-01T00:00:00Z' where id = $1",
          [refused.fileId],
        );

        const fresh = await k.makeFresh(A, "Fresh", "2000-01-05T00:00:00Z");

        const first = await k.claim(1, 4);
        expect(first.map((row) => row.id)).toEqual([fresh.fileId]);
        expect(at(first, 0).attempt).toBe(1);

        const second = await k.claim(1, 4);
        expect(second.map((row) => row.id)).toEqual([retried.fileId]);
        expect(at(second, 0).attempt).toBe(2);

        const third = await k.claim(1, 4);
        expect(third.map((row) => row.id)).toEqual([refused.fileId]);
        expect(at(third, 0).attempt).toBe(1);

        await expect(k.claim(1, 4)).resolves.toEqual([]);
        await unchanged();
      }));

    it("claims the refused file put off longer ago first once class 1 is empty", () =>
      inTx(db, async () => {
        const { A, unchanged } = await world();

        const refusedEarlier = await k.makeRefusedDue(
          A,
          "RefusedEarlier",
          "2000-01-10T00:00:00Z",
          "2000-01-01T00:00:00Z",
        );

        await db.query(
          "update public.gift_receipt_files set next_attempt_at = clock_timestamp() + interval '1 hour' where id = $1",
          [refusedEarlier.fileId],
        );

        const refusedLater = await k.makeRefusedDue(
          A,
          "RefusedLater",
          "2000-01-01T00:00:00Z",
          "2000-01-02T00:00:00Z",
        );

        await db.query(
          "update public.gift_receipt_files set next_attempt_at = timestamptz '2000-01-01T00:00:00Z' where id = $1",
          [refusedEarlier.fileId],
        );

        const first = await k.claim(1, 4);
        expect(first.map((row) => row.id)).toEqual([refusedEarlier.fileId]);

        const second = await k.claim(1, 4);
        expect(second.map((row) => row.id)).toEqual([refusedLater.fileId]);

        await expect(k.claim(1, 4)).resolves.toEqual([]);
        await unchanged();
      }));

    describe("replay, Down, and catalog marks", () => {
      let replay: Awaited<ReturnType<typeof openReplay>> | null = null;
      let client: Client | null = null;
      let beforeCatalog: CatalogRow[] = [];
      let afterCatalog: CatalogRow[] = [];

      beforeAll(async () => {
        if (!existsSync(MIGRATION_PATH) || !existsSync(ROLLBACK_PATH)) {
          return;
        }

        const opened = await openReplay(ADMIN_URL, MIGRATION);
        const c = new Client({ connectionString: opened.url });

        try {
          await c.connect();
          beforeCatalog = await claimCatalog(c);
          opened.apply(MIGRATION);
          afterCatalog = await claimCatalog(c);
          replay = opened;
          client = c;
        } catch (error) {
          try {
            await c.end();
          } finally {
            await opened.close();
          }

          throw error;
        }
      }, 900_000);

      afterAll(async () => {
        if (!replay) {
          return;
        }

        try {
          await client?.end();
        } finally {
          await replay.close();
          client = null;
          replay = null;
        }
      });

      it("on a replay: Down restores the 20270205010000 catalog text and marks, and re-applying the forward file gives the new order", async () => {
        expect(existsSync(MIGRATION_PATH)).toBe(true);
        expect(existsSync(ROLLBACK_PATH)).toBe(true);
        const c = must(client);
        const r = kit(c, 2);

        await c.query("BEGIN");

        try {
          const searchPath = at(
            (
              await c.query<{ p: string }>(
                "select current_setting('search_path') p",
              )
            ).rows,
            0,
          ).p;

          await c.query(transactionBody(ROLLBACK));
          const downCatalog = await claimCatalog(c);
          expect(downCatalog).toEqual(beforeCatalog);

          await c.query(transactionBody(MIGRATION));
          await c.query("select set_config('search_path', $1, true)", [
            searchPath,
          ]);
          await expect(claimCatalog(c)).resolves.toEqual(afterCatalog);

          await parkForeignQueue(
            c,
            "private.receipt_file_template(f.facts_version)",
          );
          const { A } = await seedTwoTenants(c);

          const retried = await r.makeFailedRetry(
            A,
            "ReplayRetried",
            "2000-01-01T00:00:00Z",
            "2000-01-02T00:00:00Z",
          );

          const later = await r.makeFresh(
            A,
            "ReplayLater",
            "2000-01-03T00:00:00Z",
          );

          const first = await r.claim(1, 2);
          expect(first.map((row) => row.id)).toEqual([retried.fileId]);
          expect(at(first, 0).attempt).toBe(2);

          const second = await r.claim(1, 2);
          expect(second.map((row) => row.id)).toEqual([later.fileId]);
          expect(at(second, 0).attempt).toBe(1);
        } finally {
          await c.query("ROLLBACK");
        }

        await expect(claimCatalog(c)).resolves.toEqual(afterCatalog);
      }, 900_000);

      it("keeps owner, security mode, search_path, volatility, parallel mark, and grants identical before and after the forward migration", async () => {
        const expectedPrivileges = {
          anon: false,
          authenticated: false,
          authenticator: false,
          cms_owner: false,
          cms_runtime: false,
          document_cutover_reader: false,
          postgres: true,
          public: false,
          service_role: true,
          tenant_guard: false,
        };

        const expectedMarks: CatalogMarks[] = [
          {
            sig: "public.gift_receipt_file_claim(p_limit integer)",
            owner: "postgres",
            secdef: true,
            volatile: "v",
            parallel: "u",
            strict: false,
            config: ['search_path=""'],
            acl: ["postgres=X/postgres", "service_role=X/postgres"],
            privileges: expectedPrivileges,
          },
          {
            sig: "public.gift_receipt_file_claim(p_limit integer, p_max_template integer)",
            owner: "postgres",
            secdef: true,
            volatile: "v",
            parallel: "u",
            strict: false,
            config: ['search_path=""'],
            acl: ["postgres=X/postgres", "service_role=X/postgres"],
            privileges: expectedPrivileges,
          },
        ];

        expect(marksOnly(await claimCatalog(db))).toEqual([
          ...expectedMarks,
          {
            ...at(expectedMarks, 1),
            sig: "public.gift_receipt_file_claim(p_limit integer, p_max_template integer, p_claimed uuid[])",
          },
        ]);
        expect(existsSync(MIGRATION_PATH)).toBe(true);
        expect(marksOnly(beforeCatalog)).toEqual(expectedMarks);
        expect(marksOnly(afterCatalog)).toEqual(marksOnly(beforeCatalog));
        expect(at(afterCatalog, 0).def).toBe(at(beforeCatalog, 0).def);
        expect(at(afterCatalog, 1).def).not.toBe(at(beforeCatalog, 1).def);
      });
    });
  },
);
