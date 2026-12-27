import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { requireDisposableDatabase } from "../../../../scripts/lib/environment-marker.mjs";
import {
  isLoopbackDatabaseUrl,
  psqlConnection,
} from "../../../../scripts/lib/psql.mjs";
import {
  ADMIN_URL,
  GUARD_TEST_REVOKES,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  blockedBy,
  claimEvent,
  existingDonor,
  feeFund,
  giftIntake,
  giftOf,
  inTx,
  launch,
  outcomeOf,
  pay,
  pidOf,
  removeTwoTenants,
  role,
  seedTwoTenants,
  staff,
  storeEvent,
  worker,
} from "./wp8a-rest2a-harness";
import type { Line, Side } from "./wp8a-rest2a-harness";
import {
  readCommand,
  readDueReceipts,
  readInteger,
  readRow,
  readRowId,
  readStagedGift,
  readText,
} from "./postgres-result";
import type { Tables } from "@asym/database/types";

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new TypeError("Missing required fixture value");
  }

  return value;
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const WRITERS = "20270191010000_al2681_receipt_obligation_writers.sql";
const INHERITANCE = "20270192010000_al2681_receipt_label_inheritance.sql";
const HASH_A = "a".repeat(64);

const BOOK_REFUND =
  "select private.book_gift_effect($1,$2,$3,$4,$5,null,'refund',false)";

type QueueRow = {
  label_row: boolean;
  prev: number | null;
  succ: number | null;
  fact: string | null;
  reason: string;
  disposition: string | null;
  completed: boolean;
};

const mailOnly = (
  succ: number,
  fact: string,
  reason: string,
  disposition: string | null,
): QueueRow => ({
  label_row: false,
  prev: null,
  succ,
  fact,
  reason,
  disposition,
  completed: true,
});

const labelRow = (
  prev: number,
  succ: number | null,
  reason = "label",
  completed = true,
): QueueRow => ({
  label_row: true,
  prev,
  succ,
  fact: succ === null ? null : "worker_restricted",
  reason,
  disposition: null,
  completed,
});

function downSql(file: string) {
  const sql = readFileSync(path.resolve("supabase/migrations", file), "utf-8");

  const match =
    /^-- Down begins\r?\n-- BEGIN;\r?\n([\s\S]+?)\r?\n-- COMMIT;\r?\n-- Down ends$/m.exec(
      sql,
    );

  expect(match, `${file} must carry an inline Down block`).not.toBeNull();

  return must(must(match)[1]).replaceAll(/^-- ?/gm, "");
}

async function openReplay(adminUrl: string, stopBefore: string) {
  if (!isLoopbackDatabaseUrl(adminUrl)) {
    throw new Error("A local database is required for migration replay");
  }

  requireDisposableDatabase({
    databaseUrl: adminUrl,
    psqlBin: process.env.PSQL_BIN?.trim() || "psql",
    action:
      "replay migrations, whose roles migration alters roles of the whole cluster, beside",
  });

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

  const name = `${prefix}-inherit-${randomUUID()}`;
  url.pathname = `/${name}`;
  const { connection, env } = psqlConnection(url.href);

  const include = (filePath: string) =>
    `\\i '${filePath.replaceAll("\\", "/").replaceAll("'", "''")}'`;

  const runScript = (script: string) => {
    const result = spawnSync(
      process.env.PSQL_BIN || "psql",
      [connection, "-Xq", "-v", "ON_ERROR_STOP=1", "-f", "-"],
      {
        encoding: "utf-8",
        env,
        input: script,
        timeout: 300_000,
        killSignal: "SIGTERM",
      },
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
        await admin.query(`DROP DATABASE "${name}"`);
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
        include(path.join(directory, must(files[foundation]))),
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

async function catalogOf(client: Client) {
  const functions = (
    await client.query(
      `select p.oid::regprocedure::text sig, pg_get_userbyid(p.proowner) owner,
              p.provolatile volatile, p.proparallel parallel, p.prosecdef secdef,
              p.proconfig config, p.proacl::text[] acl, pg_get_functiondef(p.oid) def
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where (n.nspname, p.proname) in (
                ('private', 'queue_financial_receipt_reissue'),
                ('private', 'register_reissued_receipt_delivery'),
                ('private', 'check_reissued_receipt_open'),
                ('private', 'process_receipt_reissues'),
                ('private', 'book_gift_effect'),
                ('public', 'receipt_file_reissue_pending'))
        order by sig`,
    )
  ).rows;

  const triggers = (
    await client.query(
      `select tgname name, pg_get_triggerdef(oid) def
         from pg_trigger
        where tgrelid = 'public.gift_receipt_facts'::regclass and not tgisinternal
        order by tgname`,
    )
  ).rows;

  const corrections = (
    await client.query(
      `select c.relrowsecurity rls, c.relforcerowsecurity forced, c.relacl::text[] acl,
              (select array_agg(pg_get_constraintdef(k.oid) order by k.conname)
                 from pg_constraint k where k.conrelid = c.oid) keys,
              (select count(*)::int from pg_policy p where p.polrelid = c.oid) policies
         from pg_class c
        where c.oid = 'private.refund_receipt_corrections'::regclass`,
    )
  ).rows;

  return { functions, triggers, corrections };
}

describe.skipIf(!ADMIN_URL)(
  "a label reissue takes over the receipt owed for its predecessor, and money writes stop filling the old corrections table (real stack, two organizations; D-18, AL-2681 RC1-9: new mail-only targets are released, not held)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function rpcOn(client: Client, sql: string, args: unknown[]) {
      await role(client, null);
      await client.query(
        "select pg_catalog.set_config('app.current_tenant_id','',true)",
      );
      await role(client, "service_role");

      try {
        const r = await attempt(client, sql, args);

        if (!r.ok) {
          throw new Error(`${r.code} ${r.message}`);
        }

        return readCommand(r.rows[0]);
      } finally {
        await role(client, null);
      }
    }

    async function missionaryPartyOn(client: Client, side: Side) {
      const missionary = await worker(client, side, "standard");

      const party = readText(
        readRow(
          (
            await client.query(
              "select party_id from public.missionaries where tenant_id=$1 and id=$2",
              [side.tenant, missionary],
            )
          ).rows[0],
        ).party_id,
      );

      return { missionary, party };
    }

    async function stageOn(
      client: Client,
      side: Side,
      surname: string,
      missionary?: string,
    ) {
      const admin = await staff(client, side, "admin");
      const finance = await staff(client, side, "finance");

      await client.query(
        "update public.legal_entities set tax_id=$2 where id=$1",
        [side.entity, "99-0011223"],
      );

      outcomeOf(
        await asCaller(
          client,
          admin,
          "select public.set_auto_posting_enabled($1,$2,$3) r",
          [side.tenant, false, "Configure posting lane"],
        ),
      );

      const email = `${randomUUID()}@example.test`;

      const donor = await existingDonor(client, side, {
        name: `Ada ${surname}`,
        email,
      });

      const lines: Line[] = [
        { amount: 6000 },
        { amount: 3900, missionary },
        { amount: 100, fund: await feeFund(client, side), fee: true },
      ];

      const intake = await giftIntake(client, side, {
        lines,
        contact: { email, first: "Ada", last: surname },
      });

      const { pi } = await pay(client, intake);
      const row = readStagedGift(await giftOf(client, intake.donationId));

      const rev = readText(
        readRow(
          (
            await client.query(
              "select updated_at::text rev from public.staged_gifts where id=$1",
              [row.id],
            )
          ).rows[0],
        ).rev,
      );

      const approved = await asCaller(
        client,
        finance,
        "select public.approve_and_post_staged_gift($1,$2,$3,$4,$5) r",
        [side.tenant, row.id, rev, randomUUID(), "Post label fixture"],
      );

      expect(approved.ok, approved.message).toBe(true);
      await role(client, null);

      return {
        side,
        admin,
        donor,
        pi,
        donation: intake.donationId,
        stageId: row.id,
        gift: readText(readCommand(approved.rows[0]).posted_gift_id),
      };
    }

    type Stage = Awaited<ReturnType<typeof stageOn>>;

    async function providerRefundOn(client: Client, s: Stage, amount: number) {
      const id = `re_${randomUUID().replaceAll("-", "")}`;

      const event = await storeEvent(client, s.side, {
        type: "refund.updated",
        payload: (base) => ({
          ...base,
          data: {
            object: {
              object: "refund",
              id,
              amount,
              status: "succeeded",
              currency: "usd",
              livemode: false,
              payment_intent: s.pi,
            },
          },
        }),
      });

      const c = await claimEvent(client, event.id);
      await expect(
        rpcOn(client, "select public.defer_payment_event($1,$2) r", [
          event.id,
          c.attempt,
        ]),
      ).resolves.toMatchObject({ outcome: "deferred" });

      const claimed = await rpcOn(
        client,
        "select public.claim_deferred_refund($1) r",
        [event.id],
      );

      expect(claimed.claimed).toBe(true);
      await rpcOn(client, "select public.reduce_deferred_refund($1,$2) r", [
        event.id,
        claimed.attempt,
      ]);
    }

    async function restrictOn(client: Client, party: string) {
      await client.query(
        "update public.parties set do_not_publish=true where id=$1",
        [party],
      );
    }

    async function queueOfOn(client: Client, s: Stage): Promise<QueueRow[]> {
      return (
        await client.query<QueueRow>(
          `select q.previous_facts_id is not null label_row, p.facts_version prev,
                  n.facts_version succ, n.fact_reason fact, q.mail_reason reason,
                  q.mail_disposition disposition, q.completed_at is not null completed
             from private.receipt_reissues q
             left join public.gift_receipt_facts p
               on p.tenant_id = q.tenant_id and p.id = q.previous_facts_id
             left join public.gift_receipt_facts n
               on n.tenant_id = q.tenant_id and n.id = q.successor_facts_id
            where q.tenant_id = $1 and q.posted_gift_id = $2
            order by q.previous_facts_id is not null, p.facts_version, n.facts_version`,
          [s.side.tenant, s.gift],
        )
      ).rows;
    }

    const missionaryParty = (side: Side) => missionaryPartyOn(db, side);

    const stage = (side: Side, surname: string, missionary?: string) =>
      stageOn(db, side, surname, missionary);

    const providerRefund = (s: Stage, amount: number) =>
      providerRefundOn(db, s, amount);

    const restrict = (party: string) => restrictOn(db, party);

    async function factsOf(s: Stage) {
      return (
        await db.query<{ id: string; reason: string }>(
          "select id, fact_reason reason from public.gift_receipt_facts where tenant_id=$1 and posted_gift_id=$2 order by facts_version",
          [s.side.tenant, s.gift],
        )
      ).rows;
    }

    const queueOf = (s: Stage) => queueOfOn(db, s);

    async function corrections(...tenants: string[]) {
      return readInteger(
        readRow(
          (
            await db.query(
              "select count(*)::int n from private.refund_receipt_corrections where tenant_id=any($1::uuid[])",
              [tenants],
            )
          ).rows[0],
        ).n,
      );
    }

    async function logsOf(...tenants: string[]) {
      return readInteger(
        readRow(
          (
            await db.query(
              "select count(*)::int n from public.email_send_logs where tenant_id=any($1::uuid[])",
              [tenants],
            )
          ).rows[0],
        ).n,
      );
    }

    async function markFileReady(factsId: string) {
      await db.query(
        `update public.gift_receipt_files
            set status='ready', pending_reason=null, sha256=$2, byte_size=64, rendered_at=clock_timestamp(),
                prior_delivery_checked_at=coalesce(prior_delivery_checked_at, clock_timestamp())
          where facts_id=$1`,
        [factsId, HASH_A],
      );
    }

    async function receiptLog(client: Client, s: Stage, factsId: string) {
      return readRowId(
        (
          await client.query(
            `insert into public.email_send_logs (
             tenant_id, idempotency_key, correlation_id, purpose, source_kind, source_id,
             staged_gift_id, recipient_kind, recipient_id, status, consent, request_digest, metadata
           )
           values ($1, $2, gen_random_uuid()::text, 'receipt', 'staged_gift', $3, $3, 'donor', $4, 'pending',
                   '{"allowed":true}'::jsonb, $5, jsonb_build_object('receipt_facts_id', $6::text))
           returning id`,
            [
              s.side.tenant,
              `donation-receipt/${randomUUID()}`,
              s.stageId,
              s.donor,
              HASH_A,
              factsId,
            ],
          )
        ).rows[0],
      );
    }

    const forgeOpen = (s: Stage, facts: string, key = facts) =>
      attempt(
        db,
        `insert into public.email_send_logs (
           tenant_id, idempotency_key, correlation_id, purpose, source_kind, source_id,
           staged_gift_id, recipient_kind, recipient_id, status, consent, request_digest, metadata
         )
         values ($1, $2, gen_random_uuid()::text, 'receipt', 'staged_gift', $3, $3, 'donor', $4, 'pending',
                 '{"allowed":true}'::jsonb, $5,
                 jsonb_build_object('restriction_reissue', $6::text, 'receipt_facts_id', $6::text))
         returning status, error_code`,
        [
          s.side.tenant,
          `receipt-reissue/${key}`,
          s.stageId,
          s.donor,
          HASH_A,
          facts,
        ],
      );

    async function inSavepoint<T>(name: string, fn: () => Promise<T>) {
      await db.query(`savepoint ${name}`);

      try {
        return await fn();
      } finally {
        await db.query(`rollback to savepoint ${name}`);
        await db.query(`release savepoint ${name}`);
      }
    }

    async function labelPath(s: Stage, predecessor: string, successor: string) {
      const due = readDueReceipts(
        readRow(
          (await db.query("select private.due_receipt_reissues(200) due"))
            .rows[0],
        ).due,
      ).filter((entry) => entry.staged_gift_id === s.stageId);

      const afterDue = (
        await db.query(
          "select mail_disposition from private.receipt_reissues where successor_facts_id=$1",
          [successor],
        )
      ).rows;

      const opened = await inSavepoint("label_open", async () => {
        const open = await forgeOpen(s, successor);

        const row = (
          await db.query(
            "select mail_disposition from private.receipt_reissues where successor_facts_id=$1",
            [successor],
          )
        ).rows;

        return { open: { ok: open.ok, code: open.code }, row };
      });

      const predecessorOpen = await inSavepoint("label_pred", async () => {
        const r = await forgeOpen(s, predecessor);

        return { ok: r.ok, code: r.code };
      });

      const wrongKey = await inSavepoint("label_key", async () => {
        const r = await forgeOpen(s, successor, randomUUID());

        return { ok: r.ok, code: r.code };
      });

      const plainSend = await inSavepoint(
        "label_plain",
        async () =>
          (
            await db.query<
              Pick<Tables<"email_send_logs">, "status" | "error_code">
            >(
              "select status, error_code from public.email_send_logs where id=$1",
              [await receiptLog(db, s, successor)],
            )
          ).rows,
      );

      return {
        due,
        afterDue,
        opened,
        refusals: { predecessorOpen, wrongKey, plainSend },
      };
    }

    async function expectBaseLabelOutcome(
      s: Stage,
      predecessor: string,
      successor: string,
      inherited: string,
      delivery: { due: number; code?: string; disposition: string },
      basePath = delivery,
    ) {
      await markFileReady(successor);

      const beforeRow = (
        await db.query(
          "select mail_reason, mail_disposition from private.receipt_reissues where successor_facts_id=$1 and previous_facts_id=$2",
          [successor, predecessor],
        )
      ).rows;

      expect(beforeRow).toEqual([
        { mail_reason: inherited, mail_disposition: null },
      ]);

      const withReason = await inSavepoint("inherited_label", () =>
        labelPath(s, predecessor, successor),
      );

      expect(withReason.due).toHaveLength(delivery.due);
      expect(withReason.opened.open).toEqual({
        ok: delivery.code === undefined,
        code: delivery.code,
      });
      expect(withReason.opened.row).toEqual([
        { mail_disposition: delivery.disposition },
      ]);

      expect(
        (
          await db.query(
            "select mail_reason, mail_disposition from private.receipt_reissues where successor_facts_id=$1 and previous_facts_id=$2",
            [successor, predecessor],
          )
        ).rows,
      ).toEqual(beforeRow);

      const base = await inSavepoint("base_label", async () => {
        const reset = await db.query(
          "update private.receipt_reissues set mail_reason='label' where successor_facts_id=$1 and previous_facts_id=$2 and mail_reason=$3 and mail_disposition is null",
          [successor, predecessor, inherited],
        );

        expect(reset.rowCount).toBe(1);

        return await labelPath(s, predecessor, successor);
      });

      expect(
        withReason.refusals.plainSend,
        "a plain send of the inherited label receipt is refused for review",
      ).toEqual([
        { status: "not_sent", error_code: "receipt_delivery_requires_review" },
      ]);

      expect(base.due).toHaveLength(basePath.due);
      expect(base.opened.open).toEqual({
        ok: basePath.code === undefined,
        code: basePath.code,
      });
      expect(base.opened.row).toEqual([
        { mail_disposition: basePath.disposition },
      ]);

      const samePath = basePath === delivery;

      expect(samePath ? base : base.refusals).toEqual(
        samePath ? withReason : withReason.refusals,
      );
    }

    it("hands an unsent first receipt to the label reissue and leaves the label mail path as it is", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const { missionary, party } = await missionaryParty(A);
        const s = await stage(A, "InheritsFirst", missionary);
        await restrict(party);

        await expect(queueOf(s)).resolves.toEqual([
          mailOnly(1, "initial", "first", null),
          labelRow(1, null, "label", false),
        ]);

        await db.query("select private.process_receipt_reissues(25)");
        const [v1, v2] = await factsOf(s);
        expect(must(v2).reason).toBe("worker_restricted");

        await expect(queueOf(s)).resolves.toEqual([
          mailOnly(1, "initial", "first", "superseded"),
          labelRow(1, 2, "first"),
        ]);

        await expectBaseLabelOutcome(s, must(v1).id, must(v2).id, "first", {
          due: 1,
          disposition: "opened",
        });
        await expect(corrections(A.tenant, B.tenant)).resolves.toBe(0);
        await expect(logsOf(A.tenant, B.tenant)).resolves.toBe(0);
      }));

    it("hands an unsent money receipt to the label reissue, which mails it automatically even after an earlier sent receipt, while a plain label row there still parks for staff, and writes no old correction row (D-18, AL-2681 RC1-9 design scenario 12: the safe last version inherits the money debt after earlier acceptance, where this case used to park the inherited money receipt for staff)", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const { missionary, party } = await missionaryParty(A);
        const s = await stage(A, "InheritsMoney", missionary);
        const [v1] = await factsOf(s);
        const sent = await receiptLog(db, s, must(v1).id);

        await db.query(
          "update public.email_send_logs set status='sent' where id=$1",
          [sent],
        );
        await providerRefund(s, 2000);
        await expect(corrections(A.tenant, B.tenant)).resolves.toBe(0);

        await expect(queueOf(s)).resolves.toEqual([
          mailOnly(1, "initial", "first", "superseded"),
          mailOnly(2, "refund", "money", null),
        ]);

        await restrict(party);
        await db.query("select private.process_receipt_reissues(25)");
        const [, v2, v3] = await factsOf(s);
        expect(must(v3).reason).toBe("worker_restricted");

        await expect(queueOf(s)).resolves.toEqual([
          mailOnly(1, "initial", "first", "superseded"),
          mailOnly(2, "refund", "money", "superseded"),
          labelRow(2, 3, "money"),
        ]);

        await expectBaseLabelOutcome(
          s,
          must(v2).id,
          must(v3).id,
          "money",
          { due: 1, disposition: "opened" },
          { due: 0, code: "40001", disposition: "staff" },
        );
        await expect(corrections(A.tenant, B.tenant)).resolves.toBe(0);
        await expect(logsOf(A.tenant, B.tenant)).resolves.toBe(1);
      }));

    it("keeps the money reason when a refund overtakes a waiting label task", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const { missionary, party } = await missionaryParty(A);
        const s = await stage(A, "Overtaken", missionary);
        await restrict(party);
        await providerRefund(s, 2000);

        await expect(queueOf(s)).resolves.toEqual([
          mailOnly(1, "initial", "first", "superseded"),
          mailOnly(2, "refund", "money", null),
          labelRow(1, null, "label", false),
          labelRow(2, null, "label", false),
        ]);

        await db.query("select private.process_receipt_reissues(25)");

        await expect(queueOf(s)).resolves.toEqual([
          mailOnly(1, "initial", "first", "superseded"),
          mailOnly(2, "refund", "money", "superseded"),
          labelRow(1, null),
          labelRow(2, 3, "money"),
        ]);
        await expect(corrections(A.tenant, B.tenant)).resolves.toBe(0);
        await expect(logsOf(A.tenant, B.tenant)).resolves.toBe(0);
      }));

    async function committedSetup<T>(build: () => Promise<T>): Promise<T> {
      await db.query("BEGIN");

      try {
        const built = await build();

        for (const statement of GUARD_TEST_REVOKES) {
          await db.query(statement);
        }

        await db.query("COMMIT");

        return built;
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }
    }

    it("leaves the label task for the next pass, without waiting, while another session holds the predecessor's receipt row", async () => {
      const fx = await seedTwoTenants(db);
      const s1 = new Client({ connectionString: ADMIN_URL });
      const s2 = new Client({ connectionString: ADMIN_URL });

      try {
        await Promise.all([s1.connect(), s2.connect()]);

        const s = await committedSetup(async () => {
          const { missionary, party } = await missionaryParty(fx.A);
          const staged = await stage(fx.A, "BusyTarget", missionary);
          await restrict(party);

          return staged;
        });

        const [v1] = await factsOf(s);

        await s1.query("BEGIN");
        await s1.query(
          "select 1 from private.receipt_reissues where successor_facts_id=$1 for update",
          [must(v1).id],
        );

        await s2.query("BEGIN");
        await s2.query("SET LOCAL lock_timeout = '2s'");

        const pass = await launch(
          s2,
          "select private.process_receipt_reissues(25)",
        );

        expect(pass.ok, pass.ok ? undefined : pass.message).toBe(true);
        await s2.query("COMMIT");

        await expect(factsOf(s)).resolves.toHaveLength(1);
        await expect(queueOf(s)).resolves.toEqual([
          mailOnly(1, "initial", "first", null),
          labelRow(1, null, "label", false),
        ]);

        await s1.query("ROLLBACK");
        await db.query("select private.process_receipt_reissues(25)");

        await expect(queueOf(s)).resolves.toEqual([
          mailOnly(1, "initial", "first", "superseded"),
          labelRow(1, 2, "first"),
        ]);
        await expect(corrections(fx.A.tenant, fx.B.tenant)).resolves.toBe(0);
        await expect(logsOf(fx.A.tenant, fx.B.tenant)).resolves.toBe(0);
      } finally {
        await Promise.allSettled([
          s1.query("ROLLBACK").catch(() => undefined),
          s2.query("ROLLBACK").catch(() => undefined),
        ]);
        await Promise.allSettled([s1.end(), s2.end()]);
        await removeTwoTenants(db, fx);
      }
    });

    async function committedPair(names: [string, string]) {
      const fx = await seedTwoTenants(db);

      try {
        return await committedSetup(async () => {
          const { missionary, party } = await missionaryParty(fx.A);
          const s = await stage(fx.A, names[0], missionary);
          const other = await stage(fx.B, names[1]);

          return { fx, s, other, party };
        });
      } catch (error) {
        await removeTwoTenants(db, fx);
        throw error;
      }
    }

    async function startMoneyWrite(
      client: Client,
      s: Stage,
      amount = 2000,
      waits?: { lock: string; statement?: string },
    ) {
      const timeout = waits ?? { lock: "10s" };
      await client.query("BEGIN");

      await client.query(
        "select pg_catalog.set_config('lock_timeout', $1, true)",
        [timeout.lock],
      );

      if (timeout.statement !== undefined) {
        await client.query(
          "select pg_catalog.set_config('statement_timeout', $1, true)",
          [timeout.statement],
        );
      }

      await client.query(
        "select pg_catalog.set_config('app.current_tenant_id',$1,true)",
        [s.side.tenant],
      );

      return await launch(client, BOOK_REFUND, [
        s.side.tenant,
        s.gift,
        s.donation,
        `re_${randomUUID().replaceAll("-", "")}`,
        amount,
      ]);
    }

    async function otherGiftNotBlocked(s3: Client, other: Stage) {
      const write = await startMoneyWrite(s3, other, 1000);
      expect(write.ok, write.ok ? undefined : write.message).toBe(true);
      await s3.query("COMMIT");
    }

    it.each(["label pass first", "money write first"] as const)(
      "serialises the label pass and a money write on one gift without a deadlock or a wait past the timeout (%s), and never blocks another gift",
      async (order) => {
        let fx: Awaited<ReturnType<typeof seedTwoTenants>> | undefined;
        const s1 = new Client({ connectionString: ADMIN_URL });
        const s2 = new Client({ connectionString: ADMIN_URL });
        const s3 = new Client({ connectionString: ADMIN_URL });

        try {
          await Promise.all([s1.connect(), s2.connect(), s3.connect()]);
          const [pid1, pid2] = await Promise.all([pidOf(s1), pidOf(s2)]);
          const pair = await committedPair(["PassRace", "PassOther"]);
          fx = pair.fx;
          const { s, other } = pair;
          await restrict(pair.party);

          const processLabelsThenWrite = async () => {
            await s1.query("BEGIN");
            await s1.query("SET LOCAL lock_timeout = '10s'");

            const pass = await launch(
              s1,
              "select private.process_receipt_reissues(25)",
            );

            expect(pass.ok, pass.ok ? undefined : pass.message).toBe(true);
            const write = startMoneyWrite(s2, s);
            await expect(blockedBy(db, pid2)).resolves.toBe(true);
            await otherGiftNotBlocked(s3, other);
            await s1.query("COMMIT");
            const done = await write;
            expect(done.ok, done.ok ? undefined : done.message).toBe(true);
            await s2.query("COMMIT");

            await expect(queueOf(s)).resolves.toEqual([
              mailOnly(1, "initial", "first", "superseded"),
              mailOnly(3, "refund", "money", null),
              labelRow(1, 2, "first"),
            ]);
          };

          const writeThenProcessLabels = async () => {
            const write = await startMoneyWrite(s2, s);
            expect(write.ok, write.ok ? undefined : write.message).toBe(true);
            await s1.query("BEGIN");
            await s1.query("SET LOCAL lock_timeout = '10s'");

            const pass = launch(
              s1,
              "select private.process_receipt_reissues(25)",
            );

            await expect(blockedBy(db, pid1)).resolves.toBe(true);
            await otherGiftNotBlocked(s3, other);
            await s2.query("COMMIT");
            const done = await pass;
            expect(done.ok, done.ok ? undefined : done.message).toBe(true);
            await s1.query("COMMIT");
            await db.query("select private.process_receipt_reissues(25)");

            await expect(queueOf(s)).resolves.toEqual([
              mailOnly(1, "initial", "first", "superseded"),
              mailOnly(2, "refund", "money", "superseded"),
              labelRow(1, null),
              labelRow(2, 3, "money"),
            ]);
          };

          await (order === "label pass first"
            ? processLabelsThenWrite()
            : writeThenProcessLabels());

          await expect(corrections(fx.A.tenant, fx.B.tenant)).resolves.toBe(0);
          await expect(logsOf(fx.A.tenant, fx.B.tenant)).resolves.toBe(0);
        } finally {
          await Promise.allSettled(
            [s1, s2, s3].map((c) => c.query("ROLLBACK").catch(() => undefined)),
          );
          await Promise.allSettled([s1.end(), s2.end(), s3.end()]);

          if (fx) {
            await removeTwoTenants(db, fx);
          }
        }
      },
    );

    it.each(["log holder first", "money write first"] as const)(
      "keeps the lock on the gift's receipt logs: a money write fails with 55P03 while another session holds them, waits for nobody, and records no old correction row (%s; D-18, AL-2681 RC1-9: the gift's first target is held as one posted before the hold lifted, so another suite's mail sweep never locks it)",
      async (order) => {
        let fx: Awaited<ReturnType<typeof seedTwoTenants>> | undefined;
        const s1 = new Client({ connectionString: ADMIN_URL });
        const s2 = new Client({ connectionString: ADMIN_URL });
        const s3 = new Client({ connectionString: ADMIN_URL });

        try {
          await Promise.all([s1.connect(), s2.connect(), s3.connect()]);
          const pid1 = await pidOf(s1);
          const pair = await committedPair(["LogRace", "LogOther"]);
          fx = pair.fx;
          const { s, other } = pair;
          const [v1] = await factsOf(s);
          await db.query(
            "update private.receipt_reissues set mail_disposition='held' where successor_facts_id=$1 and previous_facts_id is null and mail_disposition is null",
            [must(v1).id],
          );
          const log = await receiptLog(db, s, must(v1).id);

          await db.query(
            "update public.email_send_logs set status='submitting' where id=$1",
            [log],
          );

          const settle = (client: Client) =>
            launch(
              client,
              "update public.email_send_logs set status='sent' where id=$1",
              [log],
            );

          const settleThenWrite = async () => {
            await s1.query("BEGIN");
            const held = await settle(s1);
            expect(held.ok, held.ok ? undefined : held.message).toBe(true);

            const refused = await startMoneyWrite(s2, s, 2000, {
              lock: "0",
              statement: "2s",
            });

            expect(
              refused,
              "with no lock timeout and a two-second statement limit, only a NOWAIT refusal gives 55P03; a wait would end in 57014",
            ).toMatchObject({ ok: false, code: "55P03" });
            await s2.query("ROLLBACK");
            await otherGiftNotBlocked(s3, other);
            await s1.query("COMMIT");

            const retried = await startMoneyWrite(s2, s);
            expect(retried.ok, retried.ok ? undefined : retried.message).toBe(
              true,
            );
            await s2.query("COMMIT");
          };

          const writeThenSettle = async () => {
            const write = await startMoneyWrite(s2, s);
            expect(write.ok, write.ok ? undefined : write.message).toBe(true);
            await s1.query("BEGIN");
            await s1.query("SET LOCAL lock_timeout = '10s'");
            const pending = settle(s1);
            await expect(blockedBy(db, pid1)).resolves.toBe(true);
            await otherGiftNotBlocked(s3, other);
            await s2.query("COMMIT");
            const done = await pending;
            expect(done.ok, done.ok ? undefined : done.message).toBe(true);
            await s1.query("COMMIT");
          };

          await (order === "log holder first"
            ? settleThenWrite()
            : writeThenSettle());

          expect(
            (
              await db.query(
                "select status from public.email_send_logs where id=$1",
                [log],
              )
            ).rows,
          ).toEqual([{ status: "sent" }]);
          await expect(queueOf(s)).resolves.toEqual([
            mailOnly(1, "initial", "first", "superseded"),
            mailOnly(2, "refund", "money", null),
          ]);
          await expect(corrections(fx.A.tenant, fx.B.tenant)).resolves.toBe(0);
          await expect(logsOf(fx.A.tenant, fx.B.tenant)).resolves.toBe(1);
        } finally {
          await Promise.allSettled(
            [s1, s2, s3].map((c) => c.query("ROLLBACK").catch(() => undefined)),
          );
          await Promise.allSettled([s1.end(), s2.end(), s3.end()]);

          if (fx) {
            await removeTwoTenants(db, fx);
          }
        }
      },
    );

    describe("migration Downs restore the earlier catalog and clean up rows as their SQL states", () => {
      let replay: Awaited<ReturnType<typeof openReplay>> | undefined;
      let client: Client;
      let base: Awaited<ReturnType<typeof catalogOf>>;
      let writers: Awaited<ReturnType<typeof catalogOf>>;
      let inheritance: Awaited<ReturnType<typeof catalogOf>>;

      beforeAll(async () => {
        replay = await openReplay(ADMIN_URL, WRITERS);
        client = new Client({ connectionString: replay.url });
        await client.connect();
        base = await catalogOf(client);
        replay.apply(WRITERS);
        writers = await catalogOf(client);
        replay.apply(INHERITANCE);
        inheritance = await catalogOf(client);
      }, 900_000);

      afterAll(async () => {
        await client?.end().catch(() => undefined);
        await replay?.close();
      });

      it("restores the exact earlier catalog when both Downs run in a transaction that rolls back", async () => {
        expect(writers).not.toEqual(base);
        expect(inheritance).not.toEqual(writers);
        expect(inheritance.corrections).toEqual(base.corrections);

        try {
          await client.query("BEGIN");
          await client.query(downSql(INHERITANCE));
          await expect(catalogOf(client)).resolves.toEqual(writers);
          await client.query(downSql(WRITERS));
          await expect(catalogOf(client)).resolves.toEqual(base);
        } finally {
          await client.query("ROLLBACK").catch(() => undefined);
        }

        await expect(catalogOf(client)).resolves.toEqual(inheritance);
      });

      it("resets inherited label reasons to label and leaves superseded targets superseded on the second Down, then removes all no-predecessor targets on the first Down", async () => {
        await client.query("BEGIN");
        let heldFirst: Stage;
        let heldMoney: Stage;
        let heldSource: Stage;
        let inheritedFirst: Stage;
        let inheritedMoney: Stage;
        let controlB: Stage;

        try {
          const { A, B } = await seedTwoTenants(client);

          heldFirst = await stageOn(client, A, "DownFirst");

          heldMoney = await stageOn(client, A, "DownMoney");
          await providerRefundOn(client, heldMoney, 2000);

          heldSource = await stageOn(client, A, "DownSource");

          const policy = await asCaller(
            client,
            heldSource.admin,
            "select public.set_contribution_approval_policy($1,'{}','{}',$2,true) r",
            ["one_approver", "Finance policy"],
          );

          expect(policy.ok, policy.message).toBe(true);

          const rev = readInteger(
            readRow(
              (
                await client.query(
                  "select revision from private.posted_gift_revision_state where tenant_id=$1 and posted_gift_id=$2",
                  [A.tenant, heldSource.gift],
                )
              ).rows[0],
            ).revision,
          );

          const line = readRowId(
            (
              await client.query(
                "select id from public.posted_gift_lines where posted_gift_id=$1 and line_number=1",
                [heldSource.gift],
              )
            ).rows[0],
          );

          const correction = await asCaller(
            client,
            heldSource.admin,
            "select public.correct_posted_gift($1,$2,$3,'designation_correction',$4,'Change designation',true) r",
            [
              heldSource.gift,
              rev,
              randomUUID(),
              { lineId: line, designation: "Down designation" },
            ],
          );

          expect(correction.ok, correction.message).toBe(true);

          const firstWorker = await missionaryPartyOn(client, A);
          inheritedFirst = await stageOn(
            client,
            A,
            "DownInheritFirst",
            firstWorker.missionary,
          );
          await restrictOn(client, firstWorker.party);
          await client.query("select private.process_receipt_reissues(25)");

          const moneyWorker = await missionaryPartyOn(client, A);
          inheritedMoney = await stageOn(
            client,
            A,
            "DownInheritMoney",
            moneyWorker.missionary,
          );
          await providerRefundOn(client, inheritedMoney, 2000);
          await restrictOn(client, moneyWorker.party);
          await client.query("select private.process_receipt_reissues(25)");

          controlB = await stageOn(client, B, "DownControlB");

          for (const statement of GUARD_TEST_REVOKES) {
            await client.query(statement);
          }

          await client.query("COMMIT");
        } catch (error) {
          await client.query("ROLLBACK").catch(() => undefined);
          throw error;
        }

        const snapshotQueues = async () => ({
          heldFirst: await queueOfOn(client, heldFirst),
          heldMoney: await queueOfOn(client, heldMoney),
          heldSource: await queueOfOn(client, heldSource),
          inheritedFirst: await queueOfOn(client, inheritedFirst),
          inheritedMoney: await queueOfOn(client, inheritedMoney),
          controlB: await queueOfOn(client, controlB),
        });

        const counts = async () =>
          (
            await client.query<{
              no_predecessor: number;
              label_rows: number;
              inherited_labels: number;
            }>(
              `select count(*) filter (where previous_facts_id is null)::int no_predecessor,
                      count(*) filter (where previous_facts_id is not null)::int label_rows,
                      count(*) filter (where previous_facts_id is not null and mail_reason <> 'label')::int inherited_labels
                 from private.receipt_reissues`,
            )
          ).rows[0];

        const before = await snapshotQueues();

        expect(before).toEqual({
          heldFirst: [mailOnly(1, "initial", "first", "held")],
          heldMoney: [
            mailOnly(1, "initial", "first", "superseded"),
            mailOnly(2, "refund", "money", "held"),
          ],
          heldSource: [
            mailOnly(1, "initial", "first", "superseded"),
            mailOnly(2, "correction", "source_correction", "held"),
          ],
          inheritedFirst: [
            mailOnly(1, "initial", "first", "superseded"),
            labelRow(1, 2, "first"),
          ],
          inheritedMoney: [
            mailOnly(1, "initial", "first", "superseded"),
            mailOnly(2, "refund", "money", "superseded"),
            labelRow(2, 3, "money"),
          ],
          controlB: [mailOnly(1, "initial", "first", "held")],
        });
        await expect(counts()).resolves.toEqual({
          no_predecessor: 9,
          label_rows: 2,
          inherited_labels: 2,
        });

        try {
          await client.query("BEGIN");
          await client.query(downSql(INHERITANCE));
          await expect(catalogOf(client)).resolves.toEqual(writers);
          await expect(snapshotQueues()).resolves.toEqual({
            heldFirst: [mailOnly(1, "initial", "first", "held")],
            heldMoney: [
              mailOnly(1, "initial", "first", "superseded"),
              mailOnly(2, "refund", "money", "held"),
            ],
            heldSource: [
              mailOnly(1, "initial", "first", "superseded"),
              mailOnly(2, "correction", "source_correction", "held"),
            ],
            inheritedFirst: [
              mailOnly(1, "initial", "first", "superseded"),
              labelRow(1, 2, "label"),
            ],
            inheritedMoney: [
              mailOnly(1, "initial", "first", "superseded"),
              mailOnly(2, "refund", "money", "superseded"),
              labelRow(2, 3, "label"),
            ],
            controlB: [mailOnly(1, "initial", "first", "held")],
          });
          await expect(counts()).resolves.toEqual({
            no_predecessor: 9,
            label_rows: 2,
            inherited_labels: 0,
          });
        } finally {
          await client.query("ROLLBACK").catch(() => undefined);
        }

        await expect(catalogOf(client)).resolves.toEqual(inheritance);
        await expect(snapshotQueues()).resolves.toEqual(before);

        try {
          await client.query("BEGIN");
          await client.query(downSql(INHERITANCE));
          await expect(catalogOf(client)).resolves.toEqual(writers);
          await client.query(downSql(WRITERS));
          await expect(catalogOf(client)).resolves.toEqual(base);
          await expect(snapshotQueues()).resolves.toEqual({
            heldFirst: [],
            heldMoney: [],
            heldSource: [],
            inheritedFirst: [labelRow(1, 2, "label")],
            inheritedMoney: [labelRow(2, 3, "label")],
            controlB: [],
          });
          await expect(counts()).resolves.toEqual({
            no_predecessor: 0,
            label_rows: 2,
            inherited_labels: 0,
          });
        } finally {
          await client.query("ROLLBACK").catch(() => undefined);
        }

        await expect(catalogOf(client)).resolves.toEqual(inheritance);
        await expect(snapshotQueues()).resolves.toEqual(before);
      });
    });
  },
);
