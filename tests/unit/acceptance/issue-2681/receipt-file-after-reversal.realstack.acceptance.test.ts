import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { z } from "zod";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { isRecord } from "../../../../packages/api/src/shared/json-coerce";
import {
  isLoopbackDatabaseUrl,
  psqlConnection,
} from "../../../../scripts/lib/psql.mjs";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  claimEvent,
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
  storeEvent,
  worker,
} from "./wp8a-rest2a-harness";
import type { Line, Row, Side } from "./wp8a-rest2a-harness";
import { readInteger, readRow } from "./postgres-result";
import type { Tables } from "@asym/database/types";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const MIGRATION = "20270205010000_al2681_receipt_file_after_reversal.sql";
const ROLLBACK = `rollback_${MIGRATION}`;
const HASH = "c".repeat(64);

const SENTENCE_KEYS = [
  "attempt",
  "claim_token",
  "facts",
  "id",
  "lines",
  "replaces_prior",
  "storage_key",
  "stored",
  "template_version",
  "tenant_id",
];

const STATEMENT_KEYS = [...SENTENCE_KEYS, "follows_a_receipt"].sort();
const TODAY_KEYS = SENTENCE_KEYS.filter((k) => k !== "replaces_prior");

const claimSchema = z.looseObject({
  id: z.string(),
  tenant_id: z.string(),
  template_version: z.int(),
  storage_key: z.string(),
  claim_token: z.string(),
  attempt: z.int(),
  stored: z.boolean(),
  replaces_prior: z.boolean().optional(),
  facts: z.looseObject({}),
  lines: z.array(z.looseObject({})),
});

type Claimed = z.infer<typeof claimSchema>;

const claimBatch = z.object({ rows: z.array(claimSchema) });

function record(value: unknown): Row {
  if (!isRecord(value)) {
    throw new Error("Expected a JSON object");
  }

  return Object.fromEntries(Object.entries(value));
}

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

  const name = `${prefix}-rfile-${randomUUID()}`;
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

function transactionBody(file: string) {
  const sql = readFileSync(path.resolve("supabase/migrations", file), "utf-8");
  const body = /^BEGIN;\r?\n([\s\S]+)^COMMIT;\s*$/m.exec(sql);

  if (!body) {
    throw new Error(`${file} runs in one transaction`);
  }

  return must(body[1]);
}

const rollbackBody = () => transactionBody(ROLLBACK);

const CATALOG_FUNCTIONS = `
  ('public','gift_receipt_file_claim'),('public','gift_receipt_file_finish'),
  ('public','gift_receipt_file_fail'),('public','gift_receipt_file_hold'),
  ('private','gift_receipt_files_seed'),('private','gift_receipt_files_ready_frozen'),
  ('private','receipt_file_template'),('private','receipt_file_admitted'),
  ('private','receipt_prior_delivery_event')`;

async function catalogOf(client: Client) {
  return (
    await client.query<{
      sig: string;
      def: string;
      owner: string;
      volatile: string;
      parallel: string;
      secdef: boolean;
      config: string[] | null;
      acl: string[] | null;
    }>(
      `select n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' sig, pg_get_userbyid(p.proowner) owner,
              p.provolatile volatile, p.proparallel parallel, p.prosecdef secdef,
              p.proconfig config, p.proacl::text[] acl, pg_get_functiondef(p.oid) def
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where (n.nspname, p.proname) in (${CATALOG_FUNCTIONS})
        order by sig`,
    )
  ).rows;
}

function kit(c: Client, newest: number) {
  async function rpcTry(sql: string, args: unknown[] = []) {
    await role(c, null);
    await c.query(
      "select pg_catalog.set_config('app.current_tenant_id','',true)",
    );
    await role(c, "service_role");

    try {
      return await attempt(c, sql, args);
    } finally {
      await role(c, null);
    }
  }

  async function rpc(sql: string, args: unknown[] = []) {
    const r = await rpcTry(sql, args);

    if (!r.ok) {
      throw new Error(`${r.code} ${r.message}`);
    }

    return record(at(r.rows, 0).r);
  }

  async function stage(side: Side, surname: string, missionary?: string) {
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
      { amount: 3900, missionary },
      { amount: 100, fund: await feeFund(c, side), fee: true },
    ];

    const intake = await giftIntake(c, side, {
      lines,
      contact: { email, first: "Ada", last: surname },
    });

    const { pi } = await pay(c, intake);
    const row = await giftOf(c, intake.donationId);
    expect(row?.donor_id).toBe(donor);

    return {
      side,
      admin,
      finance,
      donor,
      pi,
      donation: intake.donationId,
      stageId: String(row?.id),
    };
  }

  type Stage = Awaited<ReturnType<typeof stage>>;

  async function post(s: Stage) {
    const { rev } = at(
      (
        await c.query<{ rev: string }>(
          "select updated_at::text rev from public.staged_gifts where id=$1",
          [s.stageId],
        )
      ).rows,
      0,
    );

    const result = await asCaller(
      c,
      s.finance,
      "select public.approve_and_post_staged_gift($1,$2,$3,$4,$5) r",
      [
        s.side.tenant,
        s.stageId,
        rev,
        randomUUID(),
        "Post receipt file fixture",
      ],
    );

    expect(result.ok, result.message).toBe(true);

    return { ...s, gift: String(record(at(result.rows, 0).r).posted_gift_id) };
  }

  type Gift = Awaited<ReturnType<typeof post>>;

  async function autoPost(s: Stage): Promise<Gift> {
    outcomeOf(
      await asCaller(
        c,
        s.admin,
        "select public.set_auto_posting_enabled($1,true,$2) r",
        [s.side.tenant, "Enable automatic posting"],
      ),
    );

    const posted = await rpc("select public.auto_post_staged_gift($1) r", [
      s.stageId,
    ]);

    expect(posted).toMatchObject({ outcome: "posted" });
    outcomeOf(
      await asCaller(
        c,
        s.admin,
        "select public.set_auto_posting_enabled($1,false,$2) r",
        [s.side.tenant, "Disable automatic posting"],
      ),
    );

    return { ...s, gift: String(posted.posted_gift_id) };
  }

  async function resolveHolds(s: Stage) {
    const { rows } = await c.query<Pick<Tables<"staged_gift_holds">, "id">>(
      "select id from public.staged_gift_holds where tenant_id=$1 and staged_gift_id=$2 and resolved_at is null order by id",
      [s.side.tenant, s.stageId],
    );

    for (const hold of rows) {
      outcomeOf(
        await asCaller(
          c,
          s.finance,
          "select public.resolve_gift_hold($1,$2,$3) r",
          [s.side.tenant, hold.id, "Reviewed pre-post hold"],
        ),
      );
    }
  }

  async function unpublish(
    missionary: string,
    name: string,
    alias: string | null,
    hidden: boolean,
    legacy = false,
  ) {
    const sql = `update public.parties set display_name=$2, public_alias=$3, do_not_publish=$4
        where id=(select party_id from public.missionaries where id=$1)`;

    const args = [missionary, name, alias, hidden];

    await (legacy ? replica(c, sql, args) : c.query(sql, args));
  }

  async function safeLines(g: Gift, version: number) {
    return at(
      (
        await c.query<{ l: Row[] }>(
          `select private.publication_safe_receipt_lines(f.tenant_id, f.lines_snapshot) l
             from public.gift_receipt_facts f
            where f.tenant_id=$1 and f.posted_gift_id=$2 and f.facts_version=$3`,
          [g.side.tenant, g.gift, version],
        )
      ).rows,
      0,
    ).l;
  }

  async function change(
    s: Stage,
    kind: "dispute" | "refund",
    amount: number,
    status: string,
    id = (kind === "refund" ? "re_" : "dp_") + randomUUID().replaceAll("-", ""),
  ) {
    const refundType = status === "failed" ? "refund.failed" : "refund.updated";
    const type = kind === "dispute" ? "charge.dispute.updated" : refundType;

    const event = await storeEvent(c, s.side, {
      type,
      payload: (base) => ({
        ...base,
        data: {
          object: {
            object: kind,
            id,
            amount,
            status,
            currency: "usd",
            livemode: false,
            payment_intent: s.pi,
          },
        },
      }),
    });

    const claimed = await claimEvent(c, event.id);
    await expect(
      rpc("select public.defer_payment_event($1,$2) r", [
        event.id,
        claimed.attempt,
      ]),
    ).resolves.toMatchObject({ outcome: "deferred" });

    const work = await rpc(`select public.claim_deferred_${kind}($1) r`, [
      event.id,
    ]);

    expect(work.claimed).toBe(true);
    await rpc(`select public.reduce_deferred_${kind}($1,$2) r`, [
      event.id,
      work.attempt,
    ]);

    return id;
  }

  async function facts(g: Gift) {
    return (
      await c.query<{ id: string; v: number; reason: string; total: number }>(
        `select id, facts_version v, fact_reason reason, total_amount_cents::int total
           from public.gift_receipt_facts where tenant_id=$1 and posted_gift_id=$2
          order by facts_version`,
        [g.side.tenant, g.gift],
      )
    ).rows;
  }

  async function head(g: Gift) {
    const all = await facts(g);

    return at(all, all.length - 1);
  }

  async function files(g: Gift) {
    return (
      await c.query<Row>(
        `select r.id, r.facts_id, f.facts_version v, r.template_version t, r.status,
                r.pending_reason, r.attempts, r.sha256, r.byte_size::int size,
                to_jsonb(r)->>'prior_delivery_event_id' event, to_jsonb(r)->>'prior_delivery_checked_at' checked,
                r.next_attempt_at::text next_at, r.storage_key key
           from public.gift_receipt_files r
           join public.gift_receipt_facts f on (f.tenant_id,f.id)=(r.tenant_id,r.facts_id)
          where f.tenant_id=$1 and f.posted_gift_id=$2
          order by f.facts_version, r.template_version`,
        [g.side.tenant, g.gift],
      )
    ).rows;
  }

  async function claim(limit: number, max?: number) {
    return claimBatch.parse(
      max === undefined
        ? await rpc("select public.gift_receipt_file_claim($1) r", [limit])
        : await rpc("select public.gift_receipt_file_claim($1,$2) r", [
            limit,
            max,
          ]),
    ).rows;
  }

  const finish = (id: string, token: string, size: number) =>
    rpc("select public.gift_receipt_file_finish($1,$2,$3,$4) r", [
      id,
      token,
      HASH,
      size,
    ]);

  const fail = (id: string, token: string, reason = "render_failed") =>
    rpc("select public.gift_receipt_file_fail($1,$2,$3) r", [
      id,
      token,
      reason,
    ]);

  const hold = () => rpc("select public.gift_receipt_file_hold() r");

  async function store(key: string, size: number) {
    await c.query(
      `insert into storage.objects (bucket_id, name, metadata)
       values ('gift-files', $1, jsonb_build_object('size', $2::int, 'mimetype', 'application/pdf'))`,
      [key, size],
    );
  }

  async function ready(row: Claimed, size = 512) {
    await store(row.storage_key, size);
    await expect(finish(row.id, row.claim_token, size)).resolves.toEqual({
      outcome: "ready",
    });
  }

  async function first(tenant: string) {
    await c.query(
      "update public.gift_receipt_files set created_at = timestamptz '2000-01-01', next_attempt_at = null where tenant_id=$1 and status <> 'ready'",
      [tenant],
    );
  }

  async function claimOne(tenant: string, max: number | null = newest) {
    await first(tenant);
    const rows = await claim(1, max ?? undefined);
    expect(rows).toHaveLength(1);
    expect(at(rows, 0).tenant_id).toBe(tenant);

    return at(rows, 0);
  }

  async function deliver(
    g: Gift,
    factsId: string | null,
    events: string[],
    recipient = g.donor,
    options: { purpose?: string; eventTenant?: string } = {},
  ) {
    const message = `msg_${randomUUID()}`;
    const key = `receipt-fixture/${randomUUID()}`;
    await replica(
      c,
      `insert into public.email_send_logs (
         tenant_id, idempotency_key, correlation_id, purpose, source_kind, source_id,
         staged_gift_id, recipient_kind, recipient_id, status, consent, request_digest,
         metadata, resend_message_id, sent_at)
       values ($1,$2,$2,$8,'staged_gift',$3,$3,'donor',$4,'sent','{"allowed":true}'::jsonb,$5,
               case when $6::text is null then '{}'::jsonb else jsonb_build_object('receipt_facts_id',$6::text) end,
               $7, clock_timestamp())`,
      [
        g.side.tenant,
        key,
        g.stageId,
        recipient,
        HASH,
        factsId,
        message,
        options.purpose ?? "receipt",
      ],
    );

    const eventIds: (string | null)[] = [];

    for (const type of events) {
      const inserted = await c.query<{ id: string }>(
        `insert into public.email_events (tenant_id, resend_event_id, resend_message_id, event_type, occurred_at)
         values ($1,$2,$3,$4,clock_timestamp())
         returning id`,
        [
          options.eventTenant ?? g.side.tenant,
          `evt_${randomUUID()}`,
          message,
          type,
        ],
      );

      eventIds.push(inserted.rows[0]?.id ?? null);
    }

    return { message, eventIds };
  }

  async function lateEvent(g: Gift, message: string, type: string) {
    await c.query(
      `insert into public.email_events (tenant_id, resend_event_id, resend_message_id, event_type, occurred_at)
       values ($1,$2,$3,$4,clock_timestamp())`,
      [g.side.tenant, `evt_${randomUUID()}`, message, type],
    );
  }

  async function control(side: Side, max: number | null = newest) {
    const g = await post(await stage(side, "Control"));
    const row = await claimOne(side.tenant, max);
    await ready(row);

    return g;
  }

  async function tenantState(tenant: string) {
    const q = async (sql: string) => (await c.query<Row>(sql, [tenant])).rows;

    return {
      facts: await q(
        "select id, facts_version, fact_reason from public.gift_receipt_facts where tenant_id=$1 order by id",
      ),
      files: await q(
        `select r.id, r.facts_id, r.template_version, r.status, r.pending_reason, r.attempts, r.sha256,
                to_jsonb(r)->>'prior_delivery_event_id' prior_delivery_event_id,
                to_jsonb(r)->>'prior_delivery_checked_at' prior_delivery_checked_at, r.next_attempt_at::text
           from public.gift_receipt_files r where r.tenant_id=$1 order by r.id`,
      ),
      objects: await q(
        "select name, metadata from storage.objects where bucket_id='gift-files' and name like $1::text || '/%' order by name",
      ),
      logs: await q(
        "select id, purpose, status from public.email_send_logs where tenant_id=$1 order by id",
      ),
    };
  }

  async function logCount(tenant: string) {
    return at(
      (
        await c.query<{ n: number }>(
          "select count(*)::int n from public.email_send_logs where tenant_id=$1",
          [tenant],
        )
      ).rows,
      0,
    ).n;
  }

  async function withhold(missionary: string) {
    await c.query(
      `update public.parties set security_level='restricted', public_alias='Field partner', do_not_publish=true
        where id=(select party_id from public.missionaries where id=$1)`,
      [missionary],
    );
  }

  async function disagree(factsId: string) {
    await c.query(
      `insert into public.gift_receipt_facts
       select (jsonb_populate_record(null::public.gift_receipt_facts,
         to_jsonb(f)||jsonb_build_object('id',gen_random_uuid(),'facts_version',f.facts_version+1,'fact_reason','correction',
           'total_amount_cents',f.total_amount_cents-100,'tax_deductible_amount_cents',f.tax_deductible_amount_cents-100))).*
         from public.gift_receipt_facts f where id=$1`,
      [factsId],
    );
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

  return {
    rpc,
    rpcTry,
    stage,
    post,
    autoPost,
    resolveHolds,
    unpublish,
    safeLines,
    change,
    facts,
    head,
    files,
    claim,
    claimOne,
    finish,
    fail,
    hold,
    store,
    ready,
    first,
    deliver,
    lateEvent,
    control,
    tenantState,
    logCount,
    withhold,
    disagree,
    decision,
  };
}

describe.skipIf(!ADMIN_URL)(
  "the receipt file for a gift whose money went back: versioned template, frozen delivery evidence, one current-receipt decision (real stack, two organizations)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const k = kit(db, 4);
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function parkForeignQueue(excludeTenants: string[] = []) {
      await role(db, null);

      await db.query(
        `update private.receipt_reissue_rollout
            set finished = true
          where not finished`,
      );

      await db.query(
        `update private.receipt_reissues
            set completed_at = now()
          where completed_at is null
            and not (tenant_id = any($1::uuid[]))`,
        [excludeTenants],
      );

      await db.query(
        `insert into public.gift_receipt_files
           (tenant_id, facts_id, template_version, status, pending_reason)
         select f.tenant_id, f.id, private.receipt_file_template(f), 'pending', 'render_failed'
           from public.gift_receipt_facts f
          where f.fact_reason <> 'void'
            and not (f.tenant_id = any($1::uuid[]))
            and not exists (
              select 1 from public.gift_receipt_files r
               where r.tenant_id = f.tenant_id
                 and r.facts_id = f.id
                 and (r.status = 'ready'
                      or r.template_version = private.receipt_file_template(f))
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

      await db.query(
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

    async function world() {
      await parkForeignQueue();
      const { A, B } = await seedTwoTenants(db);
      const control = await k.control(B);
      const before = await k.tenantState(B.tenant);

      const unchanged = async () => {
        await expect(k.tenantState(B.tenant)).resolves.toEqual(before);
        expect(before.logs).toEqual([]);
      };

      return { A, B, control, unchanged };
    }

    async function issuedBefore(gifts: { gift: string }[]) {
      const ids = gifts.map((g) => g.gift);
      await role(db, null);
      await db.query("set constraints all immediate");
      await db.query(
        "alter table public.gift_receipt_facts disable trigger gift_receipt_facts_no_mutate",
      );
      await db.query(
        "update public.gift_receipt_facts set disclosure = 'older' where posted_gift_id = any($1::uuid[])",
        [ids],
      );
      await db.query(
        "alter table public.gift_receipt_facts enable always trigger gift_receipt_facts_no_mutate",
      );
      await db.query(
        `update public.gift_receipt_files r set template_version = private.receipt_file_template(f)
           from public.gift_receipt_facts f where f.id = r.facts_id and f.posted_gift_id = any($1::uuid[])`,
        [ids],
      );
    }

    async function noNewMail(tenant: string, evidence: number) {
      await expect(k.logCount(tenant)).resolves.toBe(evidence);
    }

    async function calls() {
      return Object.fromEntries(
        (
          await db.query<{ funcname: string; calls: number }>(
            `select funcname, calls::int from pg_stat_xact_user_functions
              where schemaname='private' and funcname in ('receipt_file_admitted','current_receipt_source')`,
          )
        ).rows.map((r) => [r.funcname, r.calls]),
      );
    }

    async function counted<T>(fn: () => Promise<T>) {
      const before = await calls();
      await fn();
      const after = await calls();

      return {
        admitted:
          (after.receipt_file_admitted ?? 0) -
          (before.receipt_file_admitted ?? 0),
        decided:
          (after.current_receipt_source ?? 0) -
          (before.current_receipt_source ?? 0),
      };
    }

    async function blockedGifts(side: Side, count: number) {
      const blocked: string[] = [];

      for (let n = 0; n < count; n++) {
        const g = await k.post(await k.stage(side, `Blocked${n}`));
        await k.disagree(at(await k.facts(g), 0).id);
        blocked.push(String(at(await k.files(g), 1).id));
      }

      await db.query(
        "update public.gift_receipt_files set created_at = timestamptz '2000-01-01' where id = any($1::uuid[])",
        [blocked],
      );

      return blocked;
    }

    it("keeps the six file functions on the service role alone and the four helpers on the owner alone, adds two nullable columns behind a validated check", () =>
      inTx(db, async () => {
        const fns = (
          await db.query(
            `select p.oid::regprocedure::text collate "C" sig, p.prosecdef definer, p.provolatile v,
                    p.proconfig config, pg_get_userbyid(p.proowner) owner,
                    array(select r from unnest(array['anon','authenticated','service_role','tenant_guard']) r
                           where has_function_privilege(r, p.oid, 'EXECUTE') order by r) callers,
                    has_function_privilege('public', p.oid, 'EXECUTE') public_call
               from pg_proc p join pg_namespace n on n.oid=p.pronamespace
              where (n.nspname,p.proname) in (${CATALOG_FUNCTIONS})
              order by p.oid::regprocedure::text collate "C"`,
          )
        ).rows;

        const svc = { callers: ["service_role"], public_call: false };
        const none = { callers: [], public_call: false };
        const searchPath = ['search_path=""'];

        expect(fns).toEqual([
          {
            sig: "gift_receipt_file_claim(integer)",
            definer: true,
            v: "v",
            config: searchPath,
            owner: "postgres",
            ...svc,
          },
          {
            sig: "gift_receipt_file_claim(integer,integer)",
            definer: true,
            v: "v",
            config: searchPath,
            owner: "postgres",
            ...svc,
          },
          {
            sig: "gift_receipt_file_claim(integer,integer,uuid[])",
            definer: true,
            v: "v",
            config: searchPath,
            owner: "postgres",
            ...svc,
          },
          {
            sig: "gift_receipt_file_fail(uuid,uuid,text)",
            definer: true,
            v: "v",
            config: searchPath,
            owner: "postgres",
            ...svc,
          },
          {
            sig: "gift_receipt_file_finish(uuid,uuid,text,bigint)",
            definer: true,
            v: "v",
            config: searchPath,
            owner: "postgres",
            ...svc,
          },
          {
            sig: "gift_receipt_file_hold()",
            definer: true,
            v: "v",
            config: searchPath,
            owner: "postgres",
            ...svc,
          },
          {
            sig: "private.gift_receipt_files_ready_frozen()",
            definer: true,
            v: "v",
            config: searchPath,
            owner: "postgres",
            ...none,
          },
          {
            sig: "private.gift_receipt_files_seed()",
            definer: true,
            v: "v",
            config: [...searchPath, "lock_timeout=1s"],
            owner: "postgres",
            ...none,
          },
          {
            sig: "private.receipt_file_admitted(gift_receipt_files)",
            definer: false,
            v: "s",
            config: searchPath,
            owner: "postgres",
            ...none,
          },
          {
            sig: "private.receipt_file_template(gift_receipt_facts)",
            definer: false,
            v: "i",
            config: searchPath,
            owner: "postgres",
            ...none,
          },
          {
            sig: "private.receipt_file_template(integer)",
            definer: false,
            v: "i",
            config: searchPath,
            owner: "postgres",
            ...none,
          },
          {
            sig: "private.receipt_prior_delivery_event(uuid,uuid)",
            definer: false,
            v: "s",
            config: searchPath,
            owner: "postgres",
            ...none,
          },
        ]);

        expect(
          (
            await db.query(
              `select attname, format_type(atttypid, atttypmod) type, attnotnull
                 from pg_attribute where attrelid='public.gift_receipt_files'::regclass
                  and attname like 'prior\\_delivery\\_%' order by attname`,
            )
          ).rows,
        ).toEqual([
          {
            attname: "prior_delivery_checked_at",
            type: "timestamp with time zone",
            attnotnull: false,
          },
          {
            attname: "prior_delivery_event_id",
            type: "uuid",
            attnotnull: false,
          },
        ]);

        const expectedDefinition: unknown = expect.stringMatching(
          /prior_delivery_event_id IS NULL.*prior_delivery_checked_at IS NOT NULL.*template_version < 2.*status = 'pending'/s,
        );

        expect(
          (
            await db.query(
              `select convalidated, pg_get_constraintdef(oid) def from pg_constraint
                where conrelid='public.gift_receipt_files'::regclass
                  and conname='gift_receipt_files_prior_delivery_check'`,
            )
          ).rows,
        ).toEqual([
          {
            convalidated: true,
            def: expectedDefinition,
          },
        ]);
        expect(
          (
            await db.query(
              "select private.receipt_file_template(1) one, private.receipt_file_template(2) two, private.receipt_file_template(9) nine",
            )
          ).rows,
        ).toEqual([{ one: 1, two: 2, nine: 2 }]);
      }));

    it("refuses a template outside 1 to 4, and the one-argument claim of the previous release returns only template-1 rows of current version-1 heads with today's keys, all from receipts issued before the statement", () =>
      inTx(db, async () => {
        const { A, unchanged } = await world();

        for (const max of [0, 5, null]) {
          await expect(
            k.rpcTry("select public.gift_receipt_file_claim($1,$2) r", [
              1,
              max,
            ]),
          ).resolves.toMatchObject({ ok: false, code: "22023" });
        }

        const fresh = await k.post(await k.stage(A, "Fresh"));
        const returned = await k.post(await k.stage(A, "Returned"));
        await issuedBefore([fresh, returned]);
        await k.change(returned, "refund", 3000, "succeeded");
        expect((await k.files(returned)).map((r) => [r.v, r.t])).toEqual([
          [1, 1],
          [2, 2],
        ]);

        await k.first(A.tenant);
        const old = await k.claim(25);
        expect(old).toHaveLength(1);
        expect(Object.keys(at(old, 0)).sort()).toEqual(TODAY_KEYS);
        expect(old[0]).toMatchObject({
          template_version: 1,
          tenant_id: A.tenant,
        });
        expect(at(await k.files(fresh), 0).id).toBe(at(old, 0).id);
        await expect(k.claim(25)).resolves.toEqual([]);
        expect((await k.files(returned))[1]).toMatchObject({
          t: 2,
          status: "pending",
          attempts: 0,
          checked: null,
        });

        const fresh2 = await k.claim(25, 4);
        expect(fresh2).toHaveLength(1);
        expect(Object.keys(at(fresh2, 0)).sort()).toEqual(SENTENCE_KEYS);
        expect(fresh2[0]).toMatchObject({
          template_version: 2,
          replaces_prior: false,
          facts: { facts_version: 2, fact_reason: "refund" },
        });
        await noNewMail(A.tenant, 0);
        await unchanged();
      }));

    it("03 a returned gift's version 2 is neutral after an acceptance alone, a bounce, another donor's delivery, another organization's delivered event for the same message id or a delivered updated-receipt log, says it replaces the earlier receipt after a matched delivery, and a late delivery changes neither the frozen choice nor the ready file metadata and hash", () =>
      inTx(db, async () => {
        const { A, B, unchanged } = await world();
        const accepted = await k.post(await k.stage(A, "Accepted"));
        const delivered = await k.post(await k.stage(A, "Delivered"));
        const bounced = await k.post(await k.stage(A, "Bounced"));
        const foreign = await k.post(await k.stage(A, "Foreign"));
        const crossOrg = await k.post(await k.stage(A, "CrossOrg"));
        const updated = await k.post(await k.stage(A, "Updated"));

        const other = await existingDonor(db, A, {
          name: "Another Giver",
          email: `${randomUUID()}@example.test`,
        });

        const v1 = async (g: typeof accepted) => at(await k.facts(g), 0).id;

        const { message: acceptedMessage } = await k.deliver(
          accepted,
          await v1(accepted),
          ["email.sent"],
        );

        const deliveredProof = await k.deliver(delivered, await v1(delivered), [
          "email.sent",
          "email.delivered",
        ]);

        await k.deliver(bounced, await v1(bounced), [
          "email.delivered",
          "email.bounced",
        ]);
        await k.deliver(foreign, await v1(foreign), ["email.delivered"], other);
        await k.deliver(foreign, null, ["email.delivered"]);
        await k.deliver(
          crossOrg,
          await v1(crossOrg),
          ["email.delivered"],
          crossOrg.donor,
          { eventTenant: B.tenant },
        );
        await k.deliver(
          updated,
          await v1(updated),
          ["email.sent", "email.delivered"],
          updated.donor,
          { purpose: "updated_receipt" },
        );

        for (const g of [
          accepted,
          delivered,
          bounced,
          foreign,
          crossOrg,
          updated,
        ]) {
          await k.change(g, "refund", 3000, "succeeded");
        }

        await k.first(A.tenant);
        const rows = await k.claim(25, 4);
        const byFile = new Map(rows.map((r) => [r.id, r]));

        const claimedFor = async (g: typeof accepted) => {
          const [, two] = await k.files(g);
          expect(two).toMatchObject({ v: 2, t: 4, status: "rendering" });

          return must(byFile.get(String(must(two).id)));
        };

        expect(rows).toHaveLength(6);
        expect((await claimedFor(accepted)).replaces_prior).toBe(false);
        expect((await claimedFor(delivered)).replaces_prior).toBe(true);
        expect((await claimedFor(bounced)).replaces_prior).toBe(false);
        expect((await claimedFor(foreign)).replaces_prior).toBe(false);
        expect((await claimedFor(crossOrg)).replaces_prior).toBe(false);
        expect((await claimedFor(updated)).replaces_prior).toBe(false);
        expect((await k.files(crossOrg))[1]).toMatchObject({ event: null });
        expect((await k.files(updated))[1]).toMatchObject({ event: null });
        expect((await claimedFor(delivered)).facts).toMatchObject({
          facts_version: 2,
          fact_reason: "refund",
          total_amount_cents: 7000,
          tax_deductible_amount_cents: 7000,
        });
        expect(at(await k.files(delivered), 1).event).toBe(
          must(at(deliveredProof.eventIds, 1)),
        );
        const checkedAt: unknown = expect.any(String);

        expect((await k.files(accepted))[1]).toMatchObject({
          event: null,
          checked: checkedAt,
        });

        const neutral = await claimedFor(accepted);
        const frozen = at(await k.files(accepted), 1);
        await k.lateEvent(accepted, acceptedMessage, "email.delivered");
        await expect(
          k.fail(neutral.id, neutral.claim_token),
        ).resolves.toMatchObject({
          outcome: "pending",
        });
        expect((await k.files(accepted))[1]).toMatchObject({
          status: "pending",
          event: null,
          checked: frozen.checked,
        });

        const again = await k.claimOne(A.tenant);
        expect(again).toMatchObject({ id: neutral.id, replaces_prior: false });
        await k.ready(again);
        const done = at(await k.files(accepted), 1);
        expect(done).toMatchObject({
          status: "ready",
          sha256: HASH,
          event: null,
          checked: frozen.checked,
        });

        await k.lateEvent(accepted, acceptedMessage, "email.delivered");
        expect(
          (await k.claim(25, 4)).filter((r) => r.id === neutral.id),
        ).toEqual([]);
        expect((await k.files(accepted))[1]).toEqual(done);
        await noNewMail(A.tenant, 7);
        await unchanged();
      }));

    it("04 two partial returns to zero: the void is never seeded, repaired, claimed or held, and the earlier files and objects stay byte for byte", () =>
      inTx(db, async () => {
        const { A, unchanged } = await world();
        const g = await k.post(await k.stage(A, "Zero"));
        await k.ready(await k.claimOne(A.tenant));
        await k.change(g, "refund", 3000, "succeeded");
        const two = await k.claimOne(A.tenant);
        expect(two).toMatchObject({
          template_version: 4,
          replaces_prior: false,
        });
        await k.ready(two);
        const before = await k.tenantState(A.tenant);

        await k.change(g, "refund", 7000, "succeeded");
        expect((await k.facts(g)).map((f) => [f.v, f.reason, f.total])).toEqual(
          [
            [1, "initial", 10_000],
            [2, "refund", 7000],
            [3, "void", 0],
          ],
        );
        await expect(k.decision(g)).resolves.toBe("withdrawn");

        const keep = (s: typeof before) => ({
          files: s.files,
          objects: s.objects,
          logs: s.logs,
        });

        expect(keep(await k.tenantState(A.tenant))).toEqual(keep(before));

        await expect(k.claim(25, 4)).resolves.toEqual([]);
        await expect(k.hold()).resolves.toEqual({ held: 0 });
        expect(keep(await k.tenantState(A.tenant))).toEqual(keep(before));
        expect((await k.files(g)).map((r) => [r.v, r.t, r.status])).toEqual([
          [1, 3, "ready"],
          [2, 4, "ready"],
        ]);

        const swept = await k.rpc(
          "select public.mail_delivery_sweep(200,'receipt','staged_gift') r",
        );

        expect(JSON.stringify(swept)).not.toContain(g.stageId);
        await noNewMail(A.tenant, 0);
        await unchanged();
      }));

    it("05 a full return before posting leaves no facts and no file row", () =>
      inTx(db, async () => {
        const { A, unchanged } = await world();
        const s = await k.stage(A, "Unposted");
        await k.change(s, "refund", 10_000, "succeeded");
        expect((await giftOf(db, s.donation))?.status).toBe("refunded");
        expect(
          readInteger(
            readRow(
              (
                await db.query(
                  `select count(*)::int n from public.gift_receipt_files r
                 join public.gift_receipt_facts f on (f.tenant_id,f.id)=(r.tenant_id,r.facts_id)
                 join public.posted_gifts p on (p.tenant_id,p.id)=(f.tenant_id,f.posted_gift_id)
                where p.donation_id=$1`,
                  [s.donation],
                )
              ).rows[0],
            ).n,
          ),
        ).toBe(0);
        expect(
          readInteger(
            readRow(
              (
                await db.query(
                  "select count(*)::int n from public.posted_gifts where tenant_id=$1 and donation_id=$2",
                  [A.tenant, s.donation],
                )
              ).rows[0],
            ).n,
          ),
        ).toBe(0);
        await expect(k.claim(25, 4)).resolves.toEqual([]);
        await noNewMail(A.tenant, 0);
        await unchanged();
      }));

    it("11 a return before posting, by staff or automatic posting, gives one net version 1 on template 3 and no gross row", () =>
      inTx(db, async () => {
        const { A, unchanged } = await world();
        const human = await k.stage(A, "NetHuman");
        await k.change(human, "refund", 3000, "succeeded");
        const humanGift = await k.post(human);

        const auto = await k.stage(A, "NetAuto");
        await k.change(auto, "refund", 3000, "succeeded");
        outcomeOf(
          await asCaller(
            db,
            auto.admin,
            "select public.set_auto_posting_enabled($1,true,$2) r",
            [A.tenant, "Enable automatic posting"],
          ),
        );

        const autoRes = await k.rpc(
          "select public.auto_post_staged_gift($1) r",
          [auto.stageId],
        );

        expect(autoRes).toMatchObject({ outcome: "posted" });
        const autoGift = { ...auto, gift: String(autoRes.posted_gift_id) };

        for (const g of [humanGift, autoGift]) {
          expect(
            (await k.facts(g)).map((f) => [f.v, f.reason, f.total]),
          ).toEqual([[1, "initial", 7000]]);
          expect((await k.files(g)).map((r) => [r.v, r.t, r.status])).toEqual([
            [1, 3, "pending"],
          ]);
        }

        await k.first(A.tenant);
        const rows = await k.claim(25, 4);
        expect(rows.map((r) => r.template_version)).toEqual([3, 3]);
        expect(rows.every((r) => r.facts.total_amount_cents === 7000)).toBe(
          true,
        );
        expect(
          rows.map((r) => [r.follows_a_receipt, r.replaces_prior]),
        ).toEqual([
          [false, false],
          [false, false],
        ]);
        await noNewMail(A.tenant, 0);
        await unchanged();
      }));

    it("08 a lost dispute to zero then a booked win: no void file, and version 3 on template 4 says it replaces the delivered version 1", () =>
      inTx(db, async () => {
        const { A, unchanged } = await world();
        const g = await k.post(await k.stage(A, "Dispute"));
        await k.ready(await k.claimOne(A.tenant));
        await k.deliver(g, at(await k.facts(g), 0).id, ["email.delivered"]);
        const id = await k.change(g, "dispute", 10_000, "lost");
        expect((await k.files(g)).map((r) => [r.v, r.t])).toEqual([[1, 3]]);
        await expect(k.claim(25, 4)).resolves.toEqual([]);
        await k.change(g, "dispute", 10_000, "won", id);
        expect((await k.facts(g)).map((f) => [f.v, f.reason])).toEqual([
          [1, "initial"],
          [2, "void"],
          [3, "dispute"],
        ]);
        expect((await k.files(g)).map((r) => [r.v, r.t])).toEqual([
          [1, 3],
          [3, 4],
        ]);
        const three = await k.claimOne(A.tenant);
        expect(three).toMatchObject({
          template_version: 4,
          replaces_prior: true,
          facts: { facts_version: 3, total_amount_cents: 10_000 },
        });
        await noNewMail(A.tenant, 1);
        await unchanged();
      }));

    it("12 a restriction and a refund in either order with a claim between claim only the latest safe head, and a locked file table neither waits past its timeout nor loses the head", async () => {
      await inTx(db, async () => {
        const { A, unchanged } = await world();

        for (const order of ["restrict-first", "refund-first"]) {
          const missionary = await worker(db, A, "standard");
          const g = await k.post(await k.stage(A, `Order${order}`, missionary));
          await k.ready(await k.claimOne(A.tenant));

          await (order === "restrict-first"
            ? k.withhold(missionary)
            : k.change(g, "refund", 3000, "succeeded"));

          const between = await k.claimOne(A.tenant);
          expect(between.facts.facts_version).toBe(2);

          await (order === "restrict-first"
            ? k.change(g, "refund", 3000, "succeeded")
            : k.withhold(missionary));

          await k.first(A.tenant);
          const last = await k.claim(25, 4);
          const top = await k.head(g);
          expect(top).toMatchObject({ v: 3 });
          expect(last).toHaveLength(1);
          expect(at(last, 0).facts.facts_version).toBe(3);
          expect(
            at(last, 0)
              .lines.filter((l) => l.kind === "worker")
              .map((l) => l.name),
          ).toEqual([null]);
          await expect(
            k.finish(between.id, between.claim_token, 512),
          ).resolves.toEqual({
            outcome: "stale_claim",
          });
          await k.ready(at(last, 0));
          await expect(k.claim(25, 4)).resolves.toEqual([]);
        }

        await noNewMail(A.tenant, 0);
        await unchanged();
      });

      const other = new Client({ connectionString: ADMIN_URL });
      await other.connect();

      try {
        await inTx(db, async () => {
          const { A, B } = await seedTwoTenants(db);
          const s = await k.stage(A, "Locked");
          await other.query("BEGIN");
          await other.query("SET LOCAL lock_timeout = '5s'");
          await other.query(
            "LOCK TABLE public.gift_receipt_files IN SHARE MODE",
          );
          await db.query("SET LOCAL statement_timeout = '5s'");
          const g = await k.post(s);
          await k.change(g, "refund", 3000, "succeeded");
          await other.query("ROLLBACK");
          await db.query("SET LOCAL statement_timeout = 0");
          expect((await k.facts(g)).map((f) => f.v)).toEqual([1, 2]);
          await expect(k.files(g)).resolves.toEqual([]);

          await parkForeignQueue([A.tenant, B.tenant]);
          await k.post(await k.stage(B, "Control"));
          await db.query(
            "update public.gift_receipt_files set created_at = timestamptz '2999-01-01' where tenant_id=$1",
            [B.tenant],
          );
          const before = await k.tenantState(B.tenant);
          const rows = await k.claim(1, 4);
          expect(rows).toHaveLength(1);
          const repaired = at(rows, 0);
          expect(repaired).toMatchObject({
            template_version: 4,
            facts: { facts_version: 2 },
          });
          expect((await k.files(g)).map((r) => [r.v, r.t])).toEqual([[2, 4]]);
          const after = await k.tenantState(B.tenant);
          expect(after.facts).toEqual(before.facts);
          expect(after.objects).toEqual(before.objects);
          expect(after.logs).toEqual([]);
          expect(after.files).toEqual(before.files);
          await noNewMail(A.tenant, 0);
        });
      } finally {
        await other.query("ROLLBACK").catch(() => null);
        await other.end();
      }
    }, 240_000);

    it("13 a restriction alone gives version 2 on template 4, with the sentence only where version 1 was delivered", () =>
      inTx(db, async () => {
        const { A, unchanged } = await world();
        const missionary = await worker(db, A, "standard");
        const proved = await k.post(await k.stage(A, "Proved", missionary));
        const plain = await k.post(await k.stage(A, "Plain", missionary));
        await k.deliver(proved, at(await k.facts(proved), 0).id, [
          "email.delivered",
        ]);
        await k.withhold(missionary);
        await k.first(A.tenant);
        const rows = await k.claim(25, 4);
        expect(rows).toHaveLength(2);

        const cases: [typeof proved, boolean][] = [
          [proved, true],
          [plain, false],
        ];

        for (const [g, replaces] of cases) {
          const files = await k.files(g);
          expect(files.map((r) => [r.v, r.t])).toEqual([
            [1, 3],
            [2, 4],
          ]);
          const row = rows.find((r) => r.id === at(files, 1).id);
          expect(row).toMatchObject({
            template_version: 4,
            replaces_prior: replaces,
            facts: { facts_version: 2, fact_reason: "worker_restricted" },
          });
        }

        await noNewMail(A.tenant, 1);
        await unchanged();
      }));

    it("19 renderer off holds only admitted files; a failed render keeps the frozen evidence; an interrupted upload is finished from the stored bytes on the same row; no older file stands in", () =>
      inTx(db, async () => {
        const { A, unchanged } = await world();
        const g = await k.post(await k.stage(A, "Renderer"));
        await k.ready(await k.claimOne(A.tenant));
        const one = at(await k.files(g), 0);

        const deliveredProof = await k.deliver(g, String(one.facts_id), [
          "email.delivered",
        ]);

        await k.change(g, "refund", 2500, "succeeded");

        const bad = await k.post(await k.stage(A, "Disagrees"));
        await k.disagree(at(await k.facts(bad), 0).id);

        await expect(k.hold()).resolves.toMatchObject({ held: 1 });
        expect((await k.files(g))[1]).toMatchObject({
          t: 4,
          pending_reason: "renderer_not_configured",
        });
        expect(
          (await k.files(bad)).map((r) => [r.v, r.pending_reason]),
        ).toEqual([
          [1, "awaiting_render"],
          [2, "awaiting_render"],
        ]);

        const claimed = await k.claimOne(A.tenant);
        expect(claimed).toMatchObject({
          template_version: 4,
          replaces_prior: true,
          stored: false,
          attempt: 1,
        });
        const frozen = at(await k.files(g), 1);
        expect(frozen.event).toBe(must(at(deliveredProof.eventIds, 0)));
        await expect(
          k.fail(claimed.id, claimed.claim_token),
        ).resolves.toMatchObject({
          outcome: "pending",
        });
        expect((await k.files(g))[1]).toMatchObject({
          status: "pending",
          event: frozen.event,
          checked: frozen.checked,
        });

        const retry = await k.claimOne(A.tenant);
        expect(retry).toMatchObject({ id: claimed.id, attempt: 2 });
        await k.store(retry.storage_key, 777);
        await db.query(
          "update public.gift_receipt_files set claimed_at = now() - interval '11 minutes' where id=$1",
          [retry.id],
        );
        const recovered = await k.claimOne(A.tenant);
        expect(recovered).toMatchObject({
          id: claimed.id,
          stored: true,
          attempt: 3,
          replaces_prior: true,
        });
        await expect(
          k.finish(recovered.id, recovered.claim_token, 777),
        ).resolves.toEqual({ outcome: "ready" });
        expect((await k.files(g))[0]).toEqual(one);
        expect((await k.files(g))[1]).toMatchObject({
          status: "ready",
          size: 777,
          event: frozen.event,
          checked: frozen.checked,
        });
        await expect(k.claim(25, 4)).resolves.toEqual([]);
        await noNewMail(A.tenant, 1);
        await unchanged();
      }));

    it("a gift whose ledger disagrees with its receipt facts gets no file: never claimed or held, and an in-flight claim is refused at finish", () =>
      inTx(db, async () => {
        const { A, unchanged } = await world();
        const copied = await k.post(await k.stage(A, "Copied"));
        await k.disagree(at(await k.facts(copied), 0).id);
        await expect(k.decision(copied)).resolves.toBe("inconsistent");

        const drifted = await k.post(await k.stage(A, "Drifted"));
        const inflight = await k.claimOne(A.tenant);
        expect(at(await k.files(drifted), 0).id).toBe(inflight.id);
        await replica(
          db,
          "update public.donations set refund_amount = 500 where tenant_id=$1 and id=$2",
          [A.tenant, drifted.donation],
        );
        await expect(k.decision(drifted)).resolves.toBe("inconsistent");
        await k.store(inflight.storage_key, 512);
        await expect(
          k.finish(inflight.id, inflight.claim_token, 512),
        ).resolves.toEqual({
          outcome: "stale_claim",
        });

        await k.first(A.tenant);
        await expect(k.claim(25, 4)).resolves.toEqual([]);
        await expect(k.hold()).resolves.toEqual({ held: 0 });
        const nextAttemptAt: unknown = expect.any(String);

        expect((await k.files(copied))[1]).toMatchObject({
          t: 2,
          status: "pending",
          pending_reason: "awaiting_render",
          next_at: nextAttemptAt,
        });

        const census = (
          await db.query(
            `select s.decision::text, count(*)::int heads
               from public.posted_gifts g
               cross join lateral private.current_receipt_source(g.tenant_id, g.id) s
              where g.tenant_id = $1 group by 1 order by 1`,
            [A.tenant],
          )
        ).rows;

        expect(census).toEqual([{ decision: "inconsistent", heads: 2 }]);
        await noNewMail(A.tenant, 0);
        await unchanged();
      }));

    it("50 never-admitted rows ahead of one admitted row: one claim returns the admitted row with 51 decision evaluations (bound: limit + 64), and the next claim evaluates none of them", async () => {
      await inTx(db, async () => {
        await db.query("SET LOCAL track_functions = 'pl'");
        const { A, unchanged } = await world();
        const blocked: string[] = [];

        for (let n = 0; n < 50; n++) {
          const g = await k.post(await k.stage(A, `Blocked${n}`));
          await k.disagree(at(await k.facts(g), 0).id);
          blocked.push(String(at(await k.files(g), 1).id));
        }

        const good = await k.post(await k.stage(A, "Admitted"));
        const goodFile = String(at(await k.files(good), 0).id);
        await db.query(
          "update public.gift_receipt_files set created_at = timestamptz '2000-01-01' where id = any($1::uuid[])",
          [blocked],
        );
        await db.query(
          "update public.gift_receipt_files set created_at = timestamptz '2000-01-02' where id = $1",
          [goodFile],
        );

        let rows: Claimed[] = [];

        const firstCall = await counted(async () => {
          rows = await k.claim(1, 4);
        });

        expect(rows.map((r) => r.id)).toEqual([goodFile]);
        expect(firstCall).toEqual({ admitted: 51, decided: 51 });
        expect(firstCall.admitted).toBeLessThanOrEqual(1 + 64);

        const secondCall = await counted(async () => {
          await expect(k.claim(25, 4)).resolves.toEqual([]);
        });

        expect(secondCall).toEqual({ admitted: 0, decided: 0 });
        expect(
          readInteger(
            readRow(
              (
                await db.query(
                  "select count(*)::int n from public.gift_receipt_files where id = any($1::uuid[]) and status='pending' and next_attempt_at > now()",
                  [blocked],
                )
              ).rows[0],
            ).n,
          ),
        ).toBe(50);
        await noNewMail(A.tenant, 0);
        await unchanged();
      });
    }, 600_000);

    it("a first receipt for an unpublished worker (hidden with no alias or with an alias, posted automatically or by staff, or restricted with no alias as legacy data the alias rule now refuses) is claimed as today with the publication-safe lines, never names the worker, finishes ready, and is held while the renderer is off", () =>
      inTx(db, async () => {
        const { A, unchanged } = await world();

        const fixtures: {
          n: number;
          level: "standard" | "restricted";
          alias: string | null;
          hidden: boolean;
          auto: boolean;
        }[] = [
          { n: 0, level: "standard", alias: null, hidden: true, auto: true },
          { n: 1, level: "standard", alias: null, hidden: true, auto: false },
          {
            n: 2,
            level: "standard",
            alias: "Quiet Alias 2",
            hidden: true,
            auto: true,
          },
          {
            n: 3,
            level: "restricted",
            alias: null,
            hidden: false,
            auto: false,
          },
        ];

        const gifts = [];

        for (const f of fixtures) {
          const missionary = await worker(db, A, f.level);
          const name = `Hidden Worker ${f.n}`;
          await k.unpublish(
            missionary,
            name,
            f.alias,
            f.hidden,
            f.level === "restricted",
          );
          const s = await k.stage(A, `Unpublished${f.n}`, missionary);
          await k.resolveHolds(s);
          const g = f.auto ? await k.autoPost(s) : await k.post(s);
          await expect(k.decision(g)).resolves.toBe("unsafe_projection");
          gifts.push({ ...f, g, name });
        }

        await k.first(A.tenant);
        const rows = await k.claim(25, 4);
        expect(rows).toHaveLength(4);

        const verifyHiddenIdentity = (
          row: Claimed,
          name: string,
          alias: string | null,
        ) => {
          expect(JSON.stringify(row)).not.toContain(name);

          if (!alias) {
            return;
          }

          expect(JSON.stringify(row)).not.toContain(alias);
        };

        for (const { n, g, name, alias } of gifts) {
          const row = must(
            rows.find(
              (r) => r.facts.donor_legal_name === `Ada Unpublished${n}`,
            ),
          );

          const safe = await k.safeLines(g, 1);
          expect(row).toMatchObject({
            tenant_id: A.tenant,
            template_version: 3,
            facts: { facts_version: 1, fact_reason: "initial" },
          });
          expect(Object.keys(row).sort()).toEqual(STATEMENT_KEYS);
          expect(
            row.lines.map((l) => [
              l.line_number,
              l.kind === "worker" ? (l.name ?? "Project") : l.name,
            ]),
          ).toEqual(safe.map((l) => [l.line_number, l.label ?? null]));
          expect(
            safe.filter((l) => Boolean(l.missionary_id)).map((l) => l.label),
          ).toEqual(["Project"]);
          verifyHiddenIdentity(row, name, alias);

          await k.ready(row);
          expect((await k.files(g)).map((r) => [r.v, r.t, r.status])).toEqual([
            [1, 3, "ready"],
          ]);
        }

        const missionary = await worker(db, A, "standard");
        await k.unpublish(missionary, "Hidden Worker 4", null, true);
        const held = await k.post(await k.stage(A, "Unpublished4", missionary));
        await expect(k.decision(held)).resolves.toBe("unsafe_projection");
        await expect(k.hold()).resolves.toEqual({ held: 1 });
        expect(at(await k.files(held), 0)).toMatchObject({
          status: "pending",
          pending_reason: "renderer_not_configured",
        });
        await noNewMail(A.tenant, 0);
        await unchanged();
      }));

    it("a version-2 head with a waiting label task and a head whose ledger disagrees are still withheld beside a claimable first receipt for an unpublished worker: neither is claimed or parked", () =>
      inTx(db, async () => {
        const { A, unchanged } = await world();

        const waitingWorker = await worker(db, A, "standard");
        const pool = [];

        for (let n = 0; n < 12; n++) {
          pool.push(
            await k.post(await k.stage(A, `Waiting${n}`, waitingWorker)),
          );
        }

        await k.first(A.tenant);
        const firsts = await k.claim(25, 4);
        expect(firsts).toHaveLength(12);

        for (const row of firsts) {
          await k.ready(row);
        }

        const ordered = [...pool].sort(
          (a, b) => Number(a.gift > b.gift) - Number(a.gift < b.gift),
        );

        const fillers = ordered.slice(0, 10);
        const waiting = ordered.slice(10);

        for (const g of waiting) {
          await k.change(g, "refund", 3000, "succeeded");
        }

        await k.unpublish(waitingWorker, "Waiting Worker", null, true);

        for (const g of fillers) {
          await k.change(g, "refund", 10_000, "succeeded");
        }

        for (const g of waiting) {
          await expect(k.decision(g)).resolves.toBe("pending_reissue");
        }

        const copied = await k.post(await k.stage(A, "Copied"));
        await k.disagree(at(await k.facts(copied), 0).id);
        await expect(k.decision(copied)).resolves.toBe("inconsistent");

        const missionary = await worker(db, A, "standard");
        await k.unpublish(missionary, "Hidden Worker", null, true);

        const unsafe = await k.post(
          await k.stage(A, "Unpublished", missionary),
        );

        await expect(k.decision(unsafe)).resolves.toBe("unsafe_projection");

        const fileStates = async (g: Parameters<typeof k.files>[0]) =>
          (await k.files(g)).map((r) => [
            r.v,
            r.t,
            r.status,
            r.pending_reason,
            r.attempts,
            r.next_at,
          ]);

        await expect(k.hold()).resolves.toEqual({ held: 1 });
        expect(at(await k.files(unsafe), 0)).toMatchObject({
          status: "pending",
          pending_reason: "renderer_not_configured",
          attempts: 0,
        });

        for (const g of waiting) {
          await expect(k.decision(g)).resolves.toBe("pending_reissue");
          await expect(fileStates(g)).resolves.toEqual([
            [1, 3, "ready", null, 1, null],
            [2, 4, "pending", "awaiting_render", 0, null],
          ]);
        }

        expect(
          (await k.files(copied)).map((r) => [
            r.status,
            r.pending_reason,
            r.attempts,
          ]),
        ).toEqual([
          ["pending", "awaiting_render", 0],
          ["pending", "awaiting_render", 0],
        ]);

        await k.first(A.tenant);
        const rows = await k.claim(1, 4);
        expect(rows).toHaveLength(1);

        const stillWaiting = (
          await db.query<{ posted_gift_id: string }>(
            `select posted_gift_id from private.receipt_reissues
              where tenant_id=$1 and completed_at is null and previous_facts_id is not null`,
            [A.tenant],
          )
        ).rows.map((r) => r.posted_gift_id);

        expect(stillWaiting).toHaveLength(1);
        const left = must(waiting.find((g) => g.gift === at(stillWaiting, 0)));
        await expect(k.decision(left)).resolves.toBe("pending_reissue");
        await expect(fileStates(left)).resolves.toEqual([
          [1, 3, "ready", null, 1, null],
          [2, 4, "pending", "awaiting_render", 0, null],
        ]);
        expect(
          (await k.files(copied)).map((r) => [
            r.status,
            r.pending_reason,
            r.attempts,
          ]),
        ).toEqual([
          ["pending", "awaiting_render", 0],
          ["pending", "awaiting_render", 0],
        ]);

        const withheld = [
          String(at(await k.files(left), 1).id),
          ...(await k.files(copied)).map((r) => String(r.id)),
        ];

        const more = await k.claim(25, 4);
        const claimedIds = [...rows, ...more].map((r) => r.id);
        expect(claimedIds).toContain(String(at(await k.files(unsafe), 0).id));

        for (const id of withheld) {
          expect(claimedIds).not.toContain(id);
        }

        expect((await k.files(left))[1]).toMatchObject({
          status: "pending",
          pending_reason: "awaiting_render",
          attempts: 0,
        });
        await noNewMail(A.tenant, 0);
        await unchanged();
      }));

    it("70 never-admitted rows older than one admitted row: the first claim evaluates 65 and returns nothing, the second evaluates 6 and returns the admitted row; once every deferral has passed, a new admitted row is returned by the next claim after 1 evaluation, ahead of the 70 deferred rows", async () => {
      await inTx(db, async () => {
        await db.query("SET LOCAL track_functions = 'pl'");
        const { A, unchanged } = await world();
        const blocked = await blockedGifts(A, 70);
        const good = await k.post(await k.stage(A, "Admitted"));
        const goodFile = String(at(await k.files(good), 0).id);
        await db.query(
          "update public.gift_receipt_files set created_at = timestamptz '2000-01-02' where id = $1",
          [goodFile],
        );

        let rows: Claimed[] = [];

        const firstCall = await counted(async () => {
          rows = await k.claim(1, 4);
        });

        expect(rows).toEqual([]);
        expect(firstCall).toEqual({ admitted: 65, decided: 65 });

        const secondCall = await counted(async () => {
          rows = await k.claim(1, 4);
        });

        expect(rows.map((r) => r.id)).toEqual([goodFile]);
        expect(secondCall).toEqual({ admitted: 6, decided: 6 });
        expect(
          readInteger(
            readRow(
              (
                await db.query(
                  "select count(*)::int n from public.gift_receipt_files where id = any($1::uuid[]) and status='pending' and next_attempt_at > now()",
                  [blocked],
                )
              ).rows[0],
            ).n,
          ),
        ).toBe(70);

        await db.query(
          "update public.gift_receipt_files set next_attempt_at = now() - interval '1 minute' where id = any($1::uuid[])",
          [blocked],
        );
        const fresh = await k.post(await k.stage(A, "Fresh"));
        const freshFile = String(at(await k.files(fresh), 0).id);

        const thirdCall = await counted(async () => {
          rows = await k.claim(1, 4);
        });

        expect(rows.map((r) => r.id)).toEqual([freshFile]);
        expect(thirdCall).toEqual({ admitted: 1, decided: 1 });
        await noNewMail(A.tenant, 0);
        await unchanged();
      });
    }, 600_000);

    it("on a replay: the migration seeds nothing beside a ready template-1 file of a later version, refuses an in-flight old claim at finish with its object untouched, never claims a void row, leaves the other organization and all mail unchanged; its rollback restores the previous catalog with template_version = 1 added to the claim pick, drops the check, leaves pending and stale rendering template-2 rows untouched while the previous claim makes a later template-1 receipt, parks an exhausted stale rendering template-2 row, and applying the migration again restores and validates the check so the two-argument claim takes both template-2 rows", async () => {
      const replay = await openReplay(ADMIN_URL, MIGRATION);
      const c = new Client({ connectionString: replay.url });

      try {
        await c.connect();
        const r = kit(c, 2);
        const before = await catalogOf(c);
        await c.query("BEGIN");
        const { A, B } = await seedTwoTenants(c);
        await r.control(B, null);

        const historical = await r.post(await r.stage(A, "Historical"));
        await r.ready(await r.claimOne(A.tenant, null));
        await r.change(historical, "refund", 3000, "succeeded");
        const oldTwo = await r.claimOne(A.tenant, null);
        expect(oldTwo).toMatchObject({ template_version: 1 });
        await r.ready(oldTwo);

        const flight = await r.post(await r.stage(A, "InFlight"));
        await r.ready(await r.claimOne(A.tenant, null));
        await r.change(flight, "refund", 3000, "succeeded");
        const inFlight = await r.claimOne(A.tenant, null);
        await r.store(inFlight.storage_key, 512);

        const voided = await r.post(await r.stage(A, "Voided"));
        await r.ready(await r.claimOne(A.tenant, null));
        await r.change(voided, "refund", 10_000, "succeeded");
        const voidRows = await r.files(voided);
        expect(voidRows.map((x) => [x.v, x.t, x.status])).toEqual([
          [1, 1, "ready"],
          [2, 1, "pending"],
        ]);
        const historicalRows = await r.files(historical);
        const otherBefore = await r.tenantState(B.tenant);
        const objectsBefore = (await r.tenantState(A.tenant)).objects;
        expect(otherBefore.logs).toEqual([]);
        await expect(r.logCount(A.tenant)).resolves.toBe(0);
        await c.query("COMMIT");

        replay.apply(MIGRATION);
        const after = await catalogOf(c);
        await c.query("BEGIN");

        await expect(r.files(historical)).resolves.toEqual(historicalRows);
        await expect(r.files(voided)).resolves.toEqual(voidRows);
        await expect(
          r.finish(inFlight.id, inFlight.claim_token, 512),
        ).resolves.toEqual({
          outcome: "stale_claim",
        });

        await r.first(A.tenant);
        const claimed = await r.claim(25, 2);
        expect(claimed).toHaveLength(1);
        expect(claimed[0]).toMatchObject({
          template_version: 2,
          replaces_prior: false,
          facts: { facts_version: 2 },
        });
        expect((await r.files(flight)).map((x) => [x.v, x.t])).toEqual([
          [1, 1],
          [2, 1],
          [2, 2],
        ]);
        await expect(r.hold()).resolves.toEqual({ held: 0 });
        await expect(r.claim(25, 1)).resolves.toEqual([]);
        await expect(r.files(historical)).resolves.toEqual(historicalRows);
        await expect(r.files(voided)).resolves.toEqual(voidRows);
        await expect(r.tenantState(B.tenant)).resolves.toEqual(otherBefore);
        expect((await r.tenantState(A.tenant)).objects).toEqual(objectsBefore);
        await expect(r.logCount(A.tenant)).resolves.toBe(0);
        await c.query("ROLLBACK");

        await c.query("BEGIN");

        try {
          const check = async () =>
            (
              await c.query<{ convalidated: boolean }>(
                "select convalidated from pg_constraint where conrelid='public.gift_receipt_files'::regclass and conname='gift_receipt_files_prior_delivery_check'",
              )
            ).rows;

          const fileRow = async (id: string) =>
            at(
              (
                await c.query<Row>(
                  `select id, template_version t, status, pending_reason,
                          claim_token, claimed_at::text claimed_at, attempts,
                          to_jsonb(r)->>'prior_delivery_event_id' event,
                          to_jsonb(r)->>'prior_delivery_checked_at' checked
                     from public.gift_receipt_files r
                    where id = $1`,
                  [id],
                )
              ).rows,
              0,
            );

          const pendingTwo = await r.post(await r.stage(A, "PendingTwo"));
          await r.ready(await r.claimOne(A.tenant, null));
          await r.change(pendingTwo, "refund", 3000, "succeeded");
          const renderingTwo = await r.post(await r.stage(A, "RenderingTwo"));
          await r.ready(await r.claimOne(A.tenant, null));
          await r.change(renderingTwo, "refund", 3000, "succeeded");
          const exhaustedTwo = await r.post(await r.stage(A, "ExhaustedTwo"));
          await r.ready(await r.claimOne(A.tenant, null));
          await r.change(exhaustedTwo, "refund", 3000, "succeeded");
          const later = await r.post(await r.stage(A, "Later"));

          const two = at(await r.files(pendingTwo), 1);
          const staleRow = at(await r.files(renderingTwo), 1);
          const exhaustedRow = at(await r.files(exhaustedTwo), 1);
          const firstReceipt = at(await r.files(later), 0);

          await c.query(
            "update public.gift_receipt_files set created_at = timestamptz '1990-01-02', next_attempt_at = null where id = $1",
            [staleRow.id],
          );
          await c.query(
            "update public.gift_receipt_files set created_at = timestamptz '1990-01-02 12:00:00Z', next_attempt_at = null where id = $1",
            [exhaustedRow.id],
          );
          const claimedBeforeDown = await r.claim(2, 2);
          expect(
            claimedBeforeDown.map((x) => [
              x.id,
              x.template_version,
              x.attempt,
              x.replaces_prior,
            ]),
          ).toEqual([
            [staleRow.id, 2, 1, false],
            [exhaustedRow.id, 2, 1, false],
          ]);
          const staleClaim = at(claimedBeforeDown, 0);
          const exhaustedClaim = at(claimedBeforeDown, 1);

          await c.query(
            "update public.gift_receipt_files set created_at = timestamptz '1990-01-01', next_attempt_at = null where id = $1",
            [two.id],
          );
          await c.query(
            "update public.gift_receipt_files set claimed_at = now() - interval '11 minutes' where id = $1",
            [staleRow.id],
          );
          await c.query(
            "update public.gift_receipt_files set attempts = 3, claimed_at = now() - interval '11 minutes' where id = $1",
            [exhaustedRow.id],
          );
          await c.query(
            "update public.gift_receipt_files set created_at = timestamptz '1990-01-03', next_attempt_at = null where id = $1",
            [firstReceipt.id],
          );

          await expect(fileRow(String(two.id))).resolves.toMatchObject({
            t: 2,
            status: "pending",
            pending_reason: "awaiting_render",
            claim_token: null,
            claimed_at: null,
            attempts: 0,
            event: null,
            checked: null,
          });
          const staleBefore = await fileRow(String(staleRow.id));
          const checkedAt: unknown = expect.any(String);

          expect(staleBefore).toMatchObject({
            t: 2,
            status: "rendering",
            pending_reason: null,
            claim_token: staleClaim.claim_token,
            attempts: 1,
            event: null,
            checked: checkedAt,
          });
          const exhaustedBefore = await fileRow(String(exhaustedRow.id));
          const recheckedAt: unknown = expect.any(String);

          expect(exhaustedBefore).toMatchObject({
            t: 2,
            status: "rendering",
            pending_reason: null,
            claim_token: exhaustedClaim.claim_token,
            attempts: 3,
            event: null,
            checked: recheckedAt,
          });
          await expect(check()).resolves.toEqual([{ convalidated: true }]);

          const searchPath = readRow(
            (await c.query("select current_setting('search_path') p")).rows[0],
          ).p;

          await c.query(rollbackBody());
          const rolledBackCatalog = await catalogOf(c);
          await expect(check()).resolves.toEqual([]);
          expect(
            readInteger(
              readRow(
                (
                  await c.query(
                    "select count(*)::int n from pg_attribute where attrelid='public.gift_receipt_files'::regclass and attname like 'prior\\_delivery\\_%'",
                  )
                ).rows[0],
              ).n,
            ),
          ).toBe(2);

          const handed = await r.claim(1);
          expect(handed.map((x) => [x.id, x.template_version])).toEqual([
            [firstReceipt.id, 1],
          ]);
          await r.ready(at(handed, 0));
          await expect(fileRow(String(two.id))).resolves.toMatchObject({
            t: 2,
            status: "pending",
            pending_reason: "awaiting_render",
            claim_token: null,
            claimed_at: null,
            attempts: 0,
            event: null,
            checked: null,
          });
          await expect(fileRow(String(staleRow.id))).resolves.toMatchObject({
            t: 2,
            status: "rendering",
            pending_reason: null,
            claim_token: staleClaim.claim_token,
            attempts: 1,
            event: null,
            checked: staleBefore.checked,
          });
          await expect(fileRow(String(exhaustedRow.id))).resolves.toMatchObject(
            {
              t: 2,
              status: "pending",
              pending_reason: "render_failed",
              claim_token: null,
              claimed_at: null,
              attempts: 3,
              event: null,
              checked: exhaustedBefore.checked,
            },
          );

          let matchedClaim = false;

          const expectedAfterRollback = before.map((row) => {
            if (row.sig !== "public.gift_receipt_file_claim(p_limit integer)") {
              return row;
            }

            matchedClaim = true;
            const def = row.def;
            const anchor = "     WHERE r.status <> 'ready'\n";
            const parts = def.split(anchor);
            expect(parts).toHaveLength(2);

            return {
              ...row,
              def: `${parts[0]}${anchor}       AND r.template_version = 1\n${parts[1]}`,
            };
          });

          expect(matchedClaim).toBe(true);
          expect(rolledBackCatalog).toEqual(expectedAfterRollback);

          await c.query(transactionBody(MIGRATION));
          await c.query("select set_config('search_path', $1, true)", [
            searchPath,
          ]);
          await expect(check()).resolves.toEqual([{ convalidated: true }]);
          await expect(catalogOf(c)).resolves.toEqual(after);

          const reclaimed = await r.claim(2, 2);
          expect(
            reclaimed.map((x) => [
              x.id,
              x.template_version,
              x.attempt,
              x.replaces_prior,
            ]),
          ).toEqual([
            [two.id, 2, 1, false],
            [staleRow.id, 2, 2, false],
          ]);
          const finalCheckTime: unknown = expect.any(String);

          await expect(fileRow(String(two.id))).resolves.toMatchObject({
            status: "rendering",
            attempts: 1,
            event: null,
            checked: finalCheckTime,
          });
          await expect(fileRow(String(staleRow.id))).resolves.toMatchObject({
            status: "rendering",
            attempts: 2,
            event: null,
            checked: staleBefore.checked,
          });
          await expect(fileRow(String(exhaustedRow.id))).resolves.toMatchObject(
            {
              status: "pending",
              pending_reason: "render_failed",
              attempts: 3,
              checked: exhaustedBefore.checked,
            },
          );
          await r.ready(at(reclaimed, 0));
          await r.ready(at(reclaimed, 1));
          await expect(r.tenantState(B.tenant)).resolves.toEqual(otherBefore);
          await expect(r.logCount(A.tenant)).resolves.toBe(0);
        } finally {
          await c.query("ROLLBACK");
        }

        await expect(catalogOf(c)).resolves.toEqual(after);
      } finally {
        try {
          await c.end();
        } finally {
          await replay.close();
        }
      }
    }, 900_000);
  },
);
