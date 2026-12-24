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
  readBoolean,
  readColumn,
  readInteger,
  readRequiredRow,
  readRow,
  readRowId,
  readRows,
  readText,
} from "../../../fixtures/pg-results";
import { readCommand, readDueReceipts } from "./postgres-result";
import {
  ADMIN_URL,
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
  readFailure,
  requiredFixture,
  role,
  seedTwoTenants,
  staff,
  storeEvent,
  worker,
} from "./wp8a-rest2a-harness";
import { removeTwoTenants } from "./wp8a-p2r1a-harness";
import type { Fixture } from "./wp8a-p2r1a-harness";
import type { Line, Side, Staff } from "./wp8a-rest2a-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const GATES = "20270217010000_al2681_receipt_mail_gates.sql";
const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);

type Pins = {
  receipt_target: string;
  receipt_facts_id: string;
  receipt_facts_version: string;
  receipt_file_id: string;
  receipt_template_version: string;
  receipt_sha256: string;
};

type ReceiptMetadata = Partial<Pins> & { restriction_reissue?: string };

type OpenPatch = { submission_key?: string; recipient_id?: string };

function receiptTargets(value: unknown) {
  if (value === null || value === undefined) {
    return value;
  }

  if (!Array.isArray(value)) {
    throw new TypeError("Expected receipt targets");
  }

  return readRows(value);
}

function downSql(file: string) {
  const sql = readFileSync(path.resolve("supabase/migrations", file), "utf-8");

  const match =
    /^-- Down begins\r?\n-- BEGIN;\r?\n([\s\S]+?)\r?\n-- COMMIT;\r?\n-- Down ends$/m.exec(
      sql,
    );

  expect(match, `${file} must carry an inline Down block`).not.toBeNull();

  return requiredFixture(match?.[1]).replaceAll(/^-- ?/gm, "");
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

  const name = `${prefix}-gates-${randomUUID()}`;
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
        timeout: 900_000,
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
        include(path.join(directory, requiredFixture(files[foundation]))),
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
                ('private', 'process_receipt_reissues'),
                ('private', 'due_receipt_reissues'),
                ('private', 'due_receipt_targets'),
                ('private', 'receipt_target_admission'),
                ('private', 'register_receipt_target_delivery'),
                ('private', 'check_reissued_receipt_open'),
                ('private', 'register_reissued_receipt_delivery'),
                ('authz', 'receipt_target_withhold'),
                ('authz', 'reissued_receipt_owed'),
                ('authz', 'receipt_target_log_current'),
                ('public', 'receipt_attempt_can_project'),
                ('public', 'mail_delivery_sweep'),
                ('public', 'mail_delivery_claim'))
        order by sig`,
    )
  ).rows;

  const triggers = (
    await client.query(
      `select tgname name, pg_get_triggerdef(oid) def
         from pg_trigger
        where tgrelid = 'public.email_send_logs'::regclass and not tgisinternal
        order by tgname`,
    )
  ).rows;

  return { functions, triggers };
}

describe.skipIf(!ADMIN_URL)(
  "a queued receipt mail opens, claims and closes only against its exact current version (real stack, two organizations; D-18, AL-2681 RC1-9: each fixture gift's first target is held as one posted before the hold lifted, and a target a later money fact writes is released)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function call(fn: string, args: unknown[]) {
      await db.query("SAVEPOINT gates_rpc");

      try {
        await db.query("SET LOCAL ROLE service_role");

        const { rows } = await db.query(
          `SELECT public.${fn}(${args.map((_, i) => `$${i + 1}`).join(",")}) AS r`,
          args,
        );

        await db.query("RESET ROLE");
        await db.query("RELEASE SAVEPOINT gates_rpc");

        return readRow(rows[0]).r;
      } catch (error) {
        await db.query("ROLLBACK TO SAVEPOINT gates_rpc");
        await db.query("RELEASE SAVEPOINT gates_rpc");
        throw error;
      }
    }

    async function tryCall(fn: string, args: unknown[]) {
      try {
        return { ok: true, r: await call(fn, args) };
      } catch (error) {
        const { code, message } = readFailure(error);

        return { ok: false, code, message };
      }
    }

    async function serviceRpc(sql: string, args: unknown[]) {
      await role(db, null);
      await db.query(
        "select pg_catalog.set_config('app.current_tenant_id','',true)",
      );
      await role(db, "service_role");

      try {
        const r = await attempt(db, sql, args);

        if (!r.ok) {
          throw new Error(`${r.code} ${r.message}`);
        }

        return readCommand(r.rows[0]);
      } finally {
        await role(db, null);
      }
    }

    async function stage(side: Side, surname: string, lines?: Line[]) {
      const admin = await staff(db, side, "admin");
      const finance = await staff(db, side, "finance");

      await db.query("update public.legal_entities set tax_id=$2 where id=$1", [
        side.entity,
        "99-0011223",
      ]);

      outcomeOf(
        await asCaller(
          db,
          admin,
          "select public.set_auto_posting_enabled($1,$2,$3) r",
          [side.tenant, false, "Configure posting lane"],
        ),
      );

      const email = `${randomUUID()}@example.test`;

      await existingDonor(db, side, {
        name: `Ada ${surname}`,
        email,
      });

      const intake = await giftIntake(db, side, {
        lines: lines ?? [
          { amount: 6000 },
          { amount: 3900 },
          { amount: 100, fund: await feeFund(db, side), fee: true },
        ],
        contact: { email, first: "Ada", last: surname },
      });

      const { pi } = await pay(db, intake);
      const stageId = readRowId(await giftOf(db, intake.donationId));

      const rev = readText(
        readColumn(
          (
            await db.query(
              "select updated_at::text rev from public.staged_gifts where id=$1",
              [stageId],
            )
          ).rows[0],
          "rev",
        ),
      );

      const approved = await asCaller(
        db,
        finance,
        "select public.approve_and_post_staged_gift($1,$2,$3,$4,$5) r",
        [side.tenant, stageId, rev, randomUUID(), "Post mail gate fixture"],
      );

      expect(approved.ok, approved.message).toBe(true);
      await role(db, null);

      const gift = readText(
        readColumn(approved.rows[0], "r", "posted_gift_id"),
      );

      await db.query(
        "update private.receipt_reissues set mail_disposition='held' where tenant_id=$1 and posted_gift_id=$2 and previous_facts_id is null and mail_disposition is null",
        [side.tenant, gift],
      );

      const donor = readText(
        readColumn(
          (
            await db.query(
              "select donor_id from public.staged_gifts where id=$1",
              [stageId],
            )
          ).rows[0],
          "donor_id",
        ),
      );

      return {
        side,
        admin,
        donor,
        pi,
        donation: intake.donationId,
        stageId,
        gift,
      };
    }

    type Stage = Awaited<ReturnType<typeof stage>>;

    async function refund(s: Stage, amount: number) {
      const id = `re_${randomUUID().replaceAll("-", "")}`;

      const event = await storeEvent(db, s.side, {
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

      const c = await claimEvent(db, event.id);

      const deferred = await serviceRpc(
        "select public.defer_payment_event($1,$2) r",
        [event.id, c.attempt],
      );

      expect(deferred).toMatchObject({ outcome: "deferred" });

      const claimed = await serviceRpc(
        "select public.claim_deferred_refund($1) r",
        [event.id],
      );

      expect(claimed.claimed).toBe(true);
      await serviceRpc("select public.reduce_deferred_refund($1,$2) r", [
        event.id,
        claimed.attempt,
      ]);
    }

    async function missionaryParty(side: Side) {
      const missionary = await worker(db, side, "standard");

      const party = readText(
        readColumn(
          (
            await db.query(
              "select party_id from public.missionaries where tenant_id=$1 and id=$2",
              [side.tenant, missionary],
            )
          ).rows[0],
          "party_id",
        ),
      );

      return { missionary, party };
    }

    const restrict = (party: string) =>
      db.query("update public.parties set do_not_publish=true where id=$1", [
        party,
      ]);

    async function facts(s: Stage) {
      const { rows } = await db.query(
        "select id, facts_version v, fact_reason reason from public.gift_receipt_facts where tenant_id=$1 and posted_gift_id=$2 order by facts_version",
        [s.side.tenant, s.gift],
      );

      return readRows(rows).map((row) => ({
        ...row,
        id: readText(row.id),
        v: readInteger(row.v),
        reason: readText(row.reason),
      }));
    }

    async function queue(s: Stage) {
      const { rows } = await db.query(
        `select q.previous_facts_id is not null label_row, n.facts_version succ,
                  q.mail_reason reason, q.mail_disposition disposition,
                  q.primary_delivery_id delivery
             from private.receipt_reissues q
             left join public.gift_receipt_facts p
               on p.tenant_id = q.tenant_id and p.id = q.previous_facts_id
             left join public.gift_receipt_facts n
               on n.tenant_id = q.tenant_id and n.id = q.successor_facts_id
            where q.tenant_id = $1 and q.posted_gift_id = $2
            order by q.previous_facts_id is not null, p.facts_version nulls first, n.facts_version`,
        [s.side.tenant, s.gift],
      );

      return readRows(rows);
    }

    async function tenantState(tenant: string) {
      return {
        queue: (
          await db.query(
            "select id, successor_facts_id, mail_reason, mail_disposition, primary_delivery_id from private.receipt_reissues where tenant_id=$1 order by id",
            [tenant],
          )
        ).rows,
        logs: (
          await db.query(
            "select id, status, error_code from public.email_send_logs where tenant_id=$1 order by id",
            [tenant],
          )
        ).rows,
      };
    }

    async function markFileReady(factsId: string, sha = HASH_A) {
      await db.query(
        `update public.gift_receipt_files
            set status='ready', pending_reason=null, sha256=$2, byte_size=64, rendered_at=clock_timestamp(),
                prior_delivery_checked_at=coalesce(prior_delivery_checked_at, clock_timestamp())
          where facts_id=$1`,
        [factsId, sha],
      );
    }

    function release(factsId: string) {
      return db.query(
        "update private.receipt_reissues set mail_disposition=null where successor_facts_id=$1 and previous_facts_id is null",
        [factsId],
      );
    }

    const hold = (factsId: string) =>
      db.query(
        "update private.receipt_reissues set mail_disposition='held' where successor_facts_id=$1 and previous_facts_id is null",
        [factsId],
      );

    async function control(side: Side) {
      const s = await stage(side, "Control");
      const v1 = readRequiredRow((await facts(s))[0]);
      await markFileReady(v1.id);
      await release(v1.id);

      return { s, before: await tenantState(side.tenant) };
    }

    async function pinsOf(factsId: string): Promise<Pins> {
      const row = (
        await db.query(
          `select f.facts_version::text v, r.id::text file, r.template_version::text t, r.sha256
             from public.gift_receipt_facts f
             join public.gift_receipt_files r on r.tenant_id = f.tenant_id and r.facts_id = f.id
            where f.id=$1 and r.status='ready'`,
          [factsId],
        )
      ).rows;

      expect(row).toHaveLength(1);
      const pins = readRow(row[0]);

      return {
        receipt_target: factsId,
        receipt_facts_id: factsId,
        receipt_facts_version: readText(pins.v),
        receipt_file_id: readText(pins.file),
        receipt_template_version: readText(pins.t),
        receipt_sha256: readText(pins.sha256),
      };
    }

    async function sweep() {
      return readCommand(
        (
          await db.query(
            "select public.mail_delivery_sweep(200,'receipt','staged_gift') r",
          )
        ).rows[0],
      );
    }

    const openTarget = (
      s: Stage,
      factsId: string,
      metadata: ReceiptMetadata,
      patch: OpenPatch = {},
    ) =>
      tryCall("mail_delivery_open_anchored", [
        s.side.tenant,
        s.stageId,
        {
          purpose: "receipt",
          source_kind: "staged_gift",
          source_id: s.stageId,
          staged_gift_id: s.stageId,
          recipient_kind: "donor",
          recipient_id: s.donor,
          submission_key: `receipt-reissue/${factsId}`,
          consent: { allowed: true },
          sender_ready: true,
          request_digest: HASH_A,
          metadata,
          ...patch,
        },
      ]);

    const claim = (s: Stage, id: string) =>
      call("mail_delivery_claim_anchored", [
        s.side.tenant,
        id,
        s.stageId,
        HASH_A,
        { allowed: true },
        null,
        null,
        false,
      ]);

    const settleSent = (s: Stage, id: string, claimedAt: string) =>
      call("mail_delivery_settle_anchored", [
        s.side.tenant,
        id,
        s.stageId,
        "sent",
        `msg-${randomUUID()}`,
        null,
        null,
        claimedAt,
      ]);

    async function plainLog(s: Stage, factsId: string) {
      return readRow(
        (
          await db.query(
            `insert into public.email_send_logs (
             tenant_id, idempotency_key, correlation_id, purpose, source_kind, source_id,
             staged_gift_id, recipient_kind, recipient_id, status, consent, request_digest, metadata
           )
           values ($1, $2, gen_random_uuid()::text, 'receipt', 'staged_gift', $3, $3, 'donor', $4, 'pending',
                   '{"allowed":true}'::jsonb, $5, jsonb_build_object('receipt_facts_id', $6::text))
           returning id, status, error_code`,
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

    async function missedByCancel(id: string) {
      expect(
        (
          await db.query(
            "select status, error_code from public.email_send_logs where id=$1",
            [id],
          )
        ).rows[0],
      ).toEqual({ status: "not_sent", error_code: "receipt_superseded" });
      await db.query(
        "update public.email_send_logs set status='pending', error_code=null where id=$1",
        [id],
      );
    }

    async function inSavepoint<T>(name: string, fn: () => Promise<T>) {
      await db.query(`savepoint ${name}`);

      try {
        return await fn();
      } finally {
        await db.query(`rollback to savepoint ${name}`);
        await db.query(`release savepoint ${name}`);
      }
    }

    it("keeps the first receipt owed through two label reissues when the mail sweep runs between them (D-18, AL-2681 RC1-9: the gift's first target is released, because a held one no longer hands its reason to a label reissue)", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const other = await control(B);
        const one = await missionaryParty(A);
        const two = await missionaryParty(A);

        const s = await stage(A, "TwoLabels", [
          { amount: 5000, missionary: one.missionary },
          { amount: 4900, missionary: two.missionary },
          { amount: 100, fund: await feeFund(db, A), fee: true },
        ]);

        await release(readRequiredRow((await facts(s))[0]).id);

        await restrict(one.party);
        await db.query("select private.process_receipt_reissues(25)");
        const v2 = readRequiredRow((await facts(s))[1]);
        expect(v2.reason).toBe("worker_restricted");
        await markFileReady(v2.id);

        await restrict(two.party);
        await sweep();

        const afterSweep = await queue(s);
        expect(afterSweep).toEqual([
          {
            label_row: false,
            succ: 1,
            reason: "first",
            disposition: "superseded",
            delivery: null,
          },
          {
            label_row: true,
            succ: 2,
            reason: "first",
            disposition: null,
            delivery: null,
          },
          {
            label_row: true,
            succ: null,
            reason: "label",
            disposition: null,
            delivery: null,
          },
        ]);

        await db.query("select private.process_receipt_reissues(25)");
        const v3 = readRequiredRow((await facts(s))[2]);
        expect(v3.reason).toBe("worker_restricted");

        const afterReissue = await queue(s);
        expect(afterReissue).toEqual([
          {
            label_row: false,
            succ: 1,
            reason: "first",
            disposition: "superseded",
            delivery: null,
          },
          {
            label_row: true,
            succ: 2,
            reason: "first",
            disposition: "superseded",
            delivery: null,
          },
          {
            label_row: true,
            succ: 3,
            reason: "first",
            disposition: null,
            delivery: null,
          },
        ]);
        const otherAfter = await tenantState(B.tenant);
        expect(otherAfter).toEqual(other.before);
      }));

    async function restrictedStage(side: Side, surname: string) {
      const { missionary, party } = await missionaryParty(side);

      const s = await stage(side, surname, [
        { amount: 6000 },
        { amount: 3900, missionary },
        { amount: 100, fund: await feeFund(db, side), fee: true },
      ]);

      return { s, party };
    }

    async function mailRun(s: Stage) {
      const swept = await sweep();

      for (const entry of readDueReceipts(swept.reissues)) {
        if (entry.staged_gift_id === s.stageId) {
          await openTarget(s, entry.facts_id, {
            restriction_reissue: entry.facts_id,
            receipt_facts_id: entry.facts_id,
          });
        }
      }

      for (const t of receiptTargets(swept.targets) ?? []) {
        if (t.staged_gift_id === s.stageId) {
          const factsId = readText(t.facts_id);
          await openTarget(s, factsId, {
            receipt_target: factsId,
            receipt_facts_id: factsId,
            receipt_facts_version: String(t.facts_version),
            receipt_file_id: readText(t.file_id),
            receipt_template_version: String(t.template_version),
            receipt_sha256: readText(t.sha256),
          });
        }
      }

      const pending = readRows(
        (
          await db.query(
            "select id, metadata->>'receipt_facts_id' facts from public.email_send_logs where tenant_id=$1 and staged_gift_id=$2 and status='pending' order by id",
            [s.side.tenant, s.stageId],
          )
        ).rows,
      );

      const sent: (string | null)[] = [];

      for (const log of pending) {
        const id = readRowId(log);
        const claimed = readRow(await claim(s, id));

        if (claimed.claimed === true) {
          await settleSent(s, id, readText(claimed.claimed_at));
          sent.push(log.facts === null ? null : readText(log.facts));
        }
      }

      return sent;
    }

    async function fileOf(factsId: string) {
      return (
        await db.query(
          "select id from public.gift_receipt_files where facts_id=$1 and status='ready'",
          [factsId],
        )
      ).rows.map(readRowId);
    }

    async function mailedFirst(s: Stage, factsId: string) {
      const first = await plainLog(s, factsId);

      await db.query(
        "update public.email_send_logs set status='sent', sent_at=clock_timestamp() where id=$1",
        [readRowId(first)],
      );
    }

    it.each([
      ["no earlier receipt was mailed", false],
      ["the first receipt was mailed before the refund", true],
    ])(
      "mails the receipt owed after a partial refund exactly once, on the last safe version, when the gift's labels need a reissue (%s)",
      (_name, mailedBefore) =>
        inTx(db, async () => {
          const { A, B } = await seedTwoTenants(db);
          const other = await control(B);
          const { s, party } = await restrictedStage(A, "LabelMoney");
          const [v1] = await facts(s);

          if (mailedBefore) {
            await mailedFirst(s, readRequiredRow(v1).id);
          }

          await restrict(party);
          await refund(s, 3000);
          await db.query("select private.process_receipt_reissues(25)");
          const versions = await facts(s);
          const v2 = readRequiredRow(versions[1]);
          const v3 = readRequiredRow(versions[2]);
          expect([v2.reason, v3.reason]).toEqual([
            "refund",
            "worker_restricted",
          ]);
          await markFileReady(v3.id);

          const sent = await mailRun(s);
          expect(sent).toEqual([v3.id]);
          const files = await fileOf(v3.id);
          expect(files).toHaveLength(1);
          const secondRun = await mailRun(s);
          expect(secondRun).toEqual([]);
          const thirdRun = await mailRun(s);
          expect(thirdRun).toEqual([]);
          const otherAfter = await tenantState(B.tenant);
          expect(otherAfter).toEqual(other.before);
        }),
    );

    it.each([
      [
        "claim before the label pass",
        { claimed: false, withheld: true, error_code: "receipt_superseded" },
      ],
      ["label pass before the claim", null],
    ])(
      "still mails the money receipt exactly once when a restriction lands after its target opened (%s)",
      (order, expectedEarlyClaim) =>
        inTx(db, async () => {
          const { A, B } = await seedTwoTenants(db);
          const other = await control(B);
          const { s, party } = await restrictedStage(A, "LabelRace");
          await refund(s, 3000);
          const v2 = readRequiredRow((await facts(s))[1]);
          await markFileReady(v2.id);

          const opened = await openTarget(s, v2.id, await pinsOf(v2.id));
          expect(opened.ok, JSON.stringify(opened)).toBe(true);
          const id = readRowId(opened.r);

          await restrict(party);

          const earlyClaim =
            order === "claim before the label pass" ? await claim(s, id) : null;

          expect({ earlyClaim }).toMatchObject({
            earlyClaim: expectedEarlyClaim,
          });

          await db.query("select private.process_receipt_reissues(25)");
          const v3 = readRequiredRow((await facts(s))[2]);
          expect(v3.reason).toBe("worker_restricted");
          await markFileReady(v3.id);

          const sent = await mailRun(s);
          expect(sent).toEqual([v3.id]);
          expect(
            (
              await db.query(
                "select status, error_code from public.email_send_logs where id=$1",
                [id],
              )
            ).rows,
          ).toEqual([{ status: "not_sent", error_code: "receipt_superseded" }]);
          const secondRun = await mailRun(s);
          expect(secondRun).toEqual([]);
          const otherAfter = await tenantState(B.tenant);
          expect(otherAfter).toEqual(other.before);
        }),
    );

    it("never mails a held money receipt through a label reissue: the label row keeps the label reason and the gift's history still decides", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const other = await control(B);
        const { s, party } = await restrictedStage(A, "LabelHeld");
        await refund(s, 3000);
        const v2 = readRequiredRow((await facts(s))[1]);
        await hold(v2.id);

        await restrict(party);
        await db.query("select private.process_receipt_reissues(25)");
        const v3 = readRequiredRow((await facts(s))[2]);
        await markFileReady(v3.id);

        expect(
          (await queue(s)).map((r) => [r.label_row, r.succ, r.reason]),
        ).toEqual([
          [false, 1, "first"],
          [false, 2, "money"],
          [true, 3, "label"],
        ]);
        const sent = await mailRun(s);
        expect(sent).toEqual([]);
        const secondRun = await mailRun(s);
        expect(secondRun).toEqual([]);
        const otherAfter = await tenantState(B.tenant);
        expect(otherAfter).toEqual(other.before);
      }));

    async function correctGift(
      s: Stage,
      kind: "amount_correction" | "designation_correction",
      payload:
        | { amountCents: number }
        | { lineId: string; designation: string },
    ) {
      const revision = readInteger(
        readColumn(
          (
            await db.query(
              "select revision from private.posted_gift_revision_state where tenant_id=$1 and posted_gift_id=$2",
              [s.side.tenant, s.gift],
            )
          ).rows[0],
          "revision",
        ),
      );

      const result = await asCaller(
        db,
        s.admin,
        "select public.correct_posted_gift($1,$2,$3,$4,$5,'Correct posted gift',true) r",
        [s.gift, revision, randomUUID(), kind, payload],
      );

      expect(result.ok, result.message).toBe(true);
      await role(db, null);
    }

    async function redesignateFirstLine(s: Stage) {
      const line = readRowId(
        (
          await db.query(
            "select id from public.posted_gift_lines where posted_gift_id=$1 and line_number=1",
            [s.gift],
          )
        ).rows[0],
      );

      await correctGift(s, "designation_correction", {
        lineId: line,
        designation: "Updated mission designation",
      });
    }

    async function approvalPolicy(s: Stage) {
      const policy = await asCaller(
        db,
        s.admin,
        "select public.set_contribution_approval_policy($1,'{}','{}',$2,true) r",
        ["one_approver", "Finance policy"],
      );

      expect(policy.ok, policy.message).toBe(true);
      await role(db, null);
    }

    it("keeps the money receipt owed through a correction that leaves the total while its opened target was never claimed, and mails only the safe last version once", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const other = await control(B);
        const { s, party } = await restrictedStage(A, "CorrectAfterOpen");
        await approvalPolicy(s);
        await refund(s, 3000);
        const v2 = readRequiredRow((await facts(s))[1]);
        await markFileReady(v2.id);

        const opened = await openTarget(s, v2.id, await pinsOf(v2.id));
        expect(opened.ok, JSON.stringify(opened)).toBe(true);
        const id = readRowId(opened.r);

        await redesignateFirstLine(s);
        const v3 = readRequiredRow((await facts(s))[2]);
        expect(v3.reason).toBe("correction");

        expect(
          (await queue(s))
            .filter((r) => !readBoolean(r.label_row))
            .map((r) => [r.succ, r.reason]),
        ).toEqual([
          [1, "first"],
          [2, "money"],
          [3, "money"],
        ]);

        await restrict(party);
        await db.query("select private.process_receipt_reissues(25)");
        const v4 = readRequiredRow((await facts(s))[3]);
        expect(v4.reason).toBe("worker_restricted");
        await markFileReady(v4.id);

        const sent = await mailRun(s);
        expect(sent).toEqual([v4.id]);
        expect(
          (
            await db.query(
              "select status, error_code from public.email_send_logs where id=$1",
              [id],
            )
          ).rows,
        ).toEqual([{ status: "not_sent", error_code: "receipt_superseded" }]);
        const secondRun = await mailRun(s);
        expect(secondRun).toEqual([]);
        const otherAfter = await tenantState(B.tenant);
        expect(otherAfter).toEqual(other.before);
      }));

    it("does not carry a held amount correction whose exact version was already mailed into a later correction that leaves the total, so a label change after it parks for staff", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const other = await control(B);
        const { s, party } = await restrictedStage(A, "HeldAmountMailed");
        await approvalPolicy(s);
        await correctGift(s, "amount_correction", { amountCents: 9000 });
        const v2 = readRequiredRow((await facts(s))[1]);
        expect(v2.reason).toBe("correction");
        await hold(v2.id);
        await markFileReady(v2.id);

        const ordinary = await plainLog(s, v2.id);
        expect(ordinary.status).toBe("pending");
        const ordinaryId = readRowId(ordinary);
        const claimed = readRow(await claim(s, ordinaryId));
        expect(claimed).toMatchObject({ claimed: true });
        await settleSent(s, ordinaryId, readText(claimed.claimed_at));

        await redesignateFirstLine(s);
        const v3 = readRequiredRow((await facts(s))[2]);
        expect(v3.reason).toBe("correction");

        expect(
          (await queue(s))
            .filter((r) => !readBoolean(r.label_row))
            .map((r) => [r.succ, r.reason]),
        ).toEqual([
          [1, "first"],
          [2, "money"],
          [3, "source_correction"],
        ]);

        await restrict(party);
        await db.query("select private.process_receipt_reissues(25)");
        const v4 = readRequiredRow((await facts(s))[3]);
        expect(v4.reason).toBe("worker_restricted");
        await markFileReady(v4.id);

        const sent = await mailRun(s);
        expect(sent).toEqual([]);
        const secondRun = await mailRun(s);
        expect(secondRun).toEqual([]);
        const otherAfter = await tenantState(B.tenant);
        expect(otherAfter).toEqual(other.before);
      }));

    it("closes a held target a void skipped and a finished label row a money fact overtook, lists neither and sends nothing (D-18, AL-2681 RC1-9: the overtaken gift's first target is released, because a held one no longer hands its reason to a label reissue)", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const other = await control(B);
        const voided = await stage(A, "VoidSkipped");
        await refund(voided, 10_000);
        const versions = await facts(voided);
        const v1 = readRequiredRow(versions[0]);
        const v2 = readRequiredRow(versions[1]);
        expect(v2.reason).toBe("void");

        await db.query(
          "update private.receipt_reissues set mail_disposition='held' where successor_facts_id=$1",
          [v1.id],
        );

        const { missionary, party } = await missionaryParty(A);

        const overtaken = await stage(A, "Overtaken", [
          { amount: 6000 },
          { amount: 3900, missionary },
          { amount: 100, fund: await feeFund(db, A), fee: true },
        ]);

        await release(readRequiredRow((await facts(overtaken))[0]).id);

        await restrict(party);
        await db.query("select private.process_receipt_reissues(25)");
        await refund(overtaken, 2000);

        expect(
          (await queue(overtaken)).map((r) => [
            r.label_row,
            r.succ,
            r.reason,
            r.disposition,
          ]),
        ).toEqual([
          [false, 1, "first", "superseded"],
          [false, 3, "money", null],
          [true, 2, "first", null],
        ]);

        const swept = await sweep();
        const mine = new Set([voided.stageId, overtaken.stageId]);

        expect(swept.targets).toEqual(
          expect.not.arrayContaining([
            expect.objectContaining({ staged_gift_id: voided.stageId }),
          ]),
        );
        expect(
          (receiptTargets(swept.targets) ?? []).filter((t) =>
            mine.has(readText(t.staged_gift_id)),
          ),
        ).toEqual([]);
        expect(
          (await queue(voided)).map((r) => [r.succ, r.disposition]),
        ).toEqual([[1, "not_due"]]);
        expect(
          (await queue(overtaken)).map((r) => [r.succ, r.disposition]),
        ).toEqual([
          [1, "superseded"],
          [3, null],
          [2, "ineligible"],
        ]);
        expect(
          readColumn(
            (
              await db.query(
                "select count(*)::int n from public.email_send_logs where tenant_id=$1",
                [A.tenant],
              )
            ).rows[0],
            "n",
          ),
        ).toBe(0);
        const otherAfter = await tenantState(B.tenant);
        expect(otherAfter).toEqual(other.before);
      }));

    it("lists a released current target once with its exact pins, and never a held, overtaken or unrendered one", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const other = await control(B);
        const ready = await stage(A, "Ready");
        const r1 = readRequiredRow((await facts(ready))[0]);
        await markFileReady(r1.id);

        const held = await stage(A, "Held");
        const h1 = readRequiredRow((await facts(held))[0]);
        await markFileReady(h1.id);

        const unrendered = await stage(A, "Unrendered");
        const u1 = readRequiredRow((await facts(unrendered))[0]);
        await release(u1.id);

        const overtaken = await stage(A, "OvertakenTarget");
        const o1 = readRequiredRow((await facts(overtaken))[0]);
        await markFileReady(o1.id);
        await refund(overtaken, 3000);
        const o2 = readRequiredRow((await facts(overtaken))[1]);
        await release(o1.id);

        expect((await sweep()).targets).toEqual(
          expect.not.arrayContaining([
            expect.objectContaining({ staged_gift_id: ready.stageId }),
          ]),
        );

        await release(r1.id);
        const pins = await pinsOf(r1.id);
        const first = await sweep();
        const second = await sweep();

        for (const swept of [first, second]) {
          const mine = (receiptTargets(swept.targets) ?? []).filter(
            (t) => t.tenant_id === A.tenant,
          );

          expect(mine).toEqual([
            {
              tenant_id: A.tenant,
              staged_gift_id: ready.stageId,
              posted_gift_id: ready.gift,
              donor_id: ready.donor,
              mail_reason: "first",
              facts_id: r1.id,
              facts_version: 1,
              file_id: pins.receipt_file_id,
              template_version: 3,
              sha256: HASH_A,
            },
          ]);
          expect(swept.reissues).not.toContainEqual(
            expect.objectContaining({ staged_gift_id: ready.stageId }),
          );
        }

        expect(
          (await queue(overtaken)).map((r) => [r.succ, r.disposition]),
        ).toEqual([
          [1, "superseded"],
          [2, null],
        ]);
        expect(o2.reason).toBe("refund");
        expect(readRow((await queue(ready))[0]).disposition).toBeNull();
        expect(readRow((await queue(held))[0]).disposition).toBe("held");
        expect(readRow((await queue(unrendered))[0]).disposition).toBeNull();
        const otherAfter = await tenantState(B.tenant);
        expect(otherAfter).toEqual(other.before);
      }));

    it("opens a released target only with every pin exact and links the delivery, and refuses a held, a wrong and an old-shaped open", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const other = await control(B);
        const s = await stage(A, "Opens");
        const v1 = readRequiredRow((await facts(s))[0]);
        await markFileReady(v1.id);
        const pins = await pinsOf(v1.id);

        const held = await openTarget(s, v1.id, pins);
        expect(held).toMatchObject({
          ok: false,
          code: "40001",
        });

        await release(v1.id);

        const wrong: [string, ReceiptMetadata, OpenPatch?][] = [
          ["no pins", { receipt_target: v1.id }],
          ["facts version", { ...pins, receipt_facts_version: "2" }],
          ["file", { ...pins, receipt_file_id: randomUUID() }],
          ["template", { ...pins, receipt_template_version: "2" }],
          ["digest", { ...pins, receipt_sha256: HASH_B }],
          ["facts id", { ...pins, receipt_facts_id: randomUUID() }],
          ["two markers", { ...pins, restriction_reissue: v1.id }],
          [
            "old-shaped open",
            { restriction_reissue: v1.id, receipt_facts_id: v1.id },
          ],
          [
            "another key",
            pins,
            { submission_key: `receipt-reissue/${randomUUID()}` },
          ],
          ["another recipient", pins, { recipient_id: other.s.donor }],
        ];

        for (const [why, metadata, patch] of wrong) {
          const denied = await openTarget(s, v1.id, metadata, patch);
          expect(denied, why).toMatchObject({ ok: false });
        }

        expect(
          readColumn(
            (
              await db.query(
                "select count(*)::int n from public.email_send_logs where tenant_id=$1",
                [A.tenant],
              )
            ).rows[0],
            "n",
          ),
        ).toBe(0);

        const opened = await openTarget(s, v1.id, pins);
        expect(opened.ok, JSON.stringify(opened)).toBe(true);
        const id = readRowId(opened.r);

        const openedQueue = await queue(s);
        expect(openedQueue).toEqual([
          {
            label_row: false,
            succ: 1,
            reason: "first",
            disposition: "opened",
            delivery: id,
          },
        ]);

        const replay = await openTarget(s, v1.id, pins);
        expect(replay).toMatchObject({ ok: true, r: { id } });
        expect(
          readColumn(
            (
              await db.query(
                "select count(*)::int n from public.email_send_logs where tenant_id=$1",
                [A.tenant],
              )
            ).rows[0],
            "n",
          ),
        ).toBe(1);
        expect(
          receiptTargets((await sweep()).targets)?.filter(
            (t) => t.tenant_id === A.tenant,
          ),
        ).toEqual([]);
        const otherAfter = await tenantState(B.tenant);
        expect(otherAfter).toEqual(other.before);
      }));

    it("claims a pinned current receipt after a partial return, withholds a superseded, withdrawn or altered one, and still withholds the old unpinned send (D-18, AL-2681 RC1-9: the money target is held while the old unpinned send is made)", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const other = await control(B);
        const s = await stage(A, "Claims");
        await refund(s, 3000);
        const versions = await facts(s);
        const v1 = readRequiredRow(versions[0]);
        const v2 = readRequiredRow(versions[1]);
        expect(v2.reason).toBe("refund");
        await markFileReady(v2.id);
        const pins = await pinsOf(v2.id);
        await hold(v2.id);

        const legacy = await plainLog(s, v2.id);
        expect(legacy.status).toBe("pending");
        const legacyClaim = await claim(s, readRowId(legacy));
        expect(legacyClaim).toMatchObject({
          claimed: false,
          withheld: true,
          error_code: "receipt_superseded",
        });

        await release(v2.id);

        const opened = await openTarget(s, v2.id, pins);
        expect(opened.ok, JSON.stringify(opened)).toBe(true);
        const id = readRowId(opened.r);

        await inSavepoint("claim_current", async () => {
          const current = await claim(s, id);
          expect(current).toMatchObject({
            claimed: true,
            status: "submitting",
            submission_key: `receipt-reissue/${v2.id}`,
          });
        });

        await inSavepoint("claim_altered", async () => {
          await db.query(
            "update public.email_send_logs set metadata = metadata || jsonb_build_object('receipt_sha256', $2::text) where id=$1",
            [id, HASH_B],
          );
          const altered = await claim(s, id);
          expect(altered).toMatchObject({
            claimed: false,
            withheld: true,
            error_code: "receipt_proof_failed",
          });
        });

        await inSavepoint("claim_superseded", async () => {
          await refund(s, 1000);
          await missedByCancel(id);
          const superseded = await claim(s, id);
          expect(superseded).toMatchObject({
            claimed: false,
            withheld: true,
            status: "not_sent",
            error_code: "receipt_superseded",
          });
        });

        await inSavepoint("claim_withdrawn", async () => {
          await refund(s, 7000);
          expect(readRequiredRow((await facts(s)).at(-1)).reason).toBe("void");
          await missedByCancel(id);
          const withdrawn = await claim(s, id);
          expect(withdrawn).toMatchObject({
            claimed: false,
            withheld: true,
            status: "not_sent",
            error_code: "receipt_not_due",
          });
        });

        expect(v1.v).toBe(1);
        const otherAfter = await tenantState(B.tenant);
        expect(otherAfter).toEqual(other.before);
      }));

    it("shows a settled current receipt over an earlier sent version, and never a late one that a newer version overtook", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const other = await control(B);
        const s = await stage(A, "Projects");
        const v1 = readRequiredRow((await facts(s))[0]);

        const firstId = readRowId(await plainLog(s, v1.id));
        const firstClaim = readRow(await claim(s, firstId));
        expect(firstClaim).toMatchObject({ claimed: true });
        await settleSent(s, firstId, readText(firstClaim.claimed_at));

        const shown = async () =>
          readRow(
            (
              await db.query(
                "select receipt_status, receipt_send_log_id from public.staged_gifts where id=$1",
                [s.stageId],
              )
            ).rows[0],
          );

        const original = await shown();
        expect(original).toEqual({
          receipt_status: "sent",
          receipt_send_log_id: firstId,
        });

        await refund(s, 3000);
        const v2 = readRequiredRow((await facts(s))[1]);
        await markFileReady(v2.id);
        await release(v2.id);
        const opened = await openTarget(s, v2.id, await pinsOf(v2.id));
        expect(opened.ok, JSON.stringify(opened)).toBe(true);
        const id = readRowId(opened.r);
        const claimed = readRow(await claim(s, id));
        expect(claimed).toMatchObject({ claimed: true });

        await inSavepoint("late_superseded", async () => {
          await refund(s, 1000);
          await settleSent(s, id, readText(claimed.claimed_at));
          const late = await shown();
          expect(late).toEqual({
            receipt_status: "sent",
            receipt_send_log_id: firstId,
          });
        });

        await settleSent(s, id, readText(claimed.claimed_at));
        const settled = await shown();
        expect(settled).toEqual({
          receipt_status: "sent",
          receipt_send_log_id: id,
        });
        const otherAfter = await tenantState(B.tenant);
        expect(otherAfter).toEqual(other.before);
      }));

    it("refuses a plain staff send while a released target owns the receipt, and keeps it while the target is held", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const other = await control(B);
        const s = await stage(A, "PlainSend");
        const v1 = readRequiredRow((await facts(s))[0]);
        await markFileReady(v1.id);

        await inSavepoint("held_plain", async () => {
          const held = await plainLog(s, v1.id);
          expect(held).toMatchObject({
            status: "pending",
            error_code: null,
          });
        });

        await release(v1.id);
        const released = await plainLog(s, v1.id);
        expect(released).toMatchObject({
          status: "not_sent",
          error_code: "receipt_delivery_requires_review",
        });
        const otherAfter = await tenantState(B.tenant);
        expect(otherAfter).toEqual(other.before);
      }));

    async function setPolicy(who: Staff) {
      return await asCaller(
        db,
        who,
        "select public.set_contribution_approval_policy($1,'{}','{}',$2,true) r",
        ["one_approver", "Finance policy"],
      );
    }

    async function designationCorrection(s: Stage) {
      expect((await setPolicy(s.admin)).ok).toBe(true);

      const line = readRowId(
        (
          await db.query(
            "select id from public.posted_gift_lines where posted_gift_id=$1 and line_number=1",
            [s.gift],
          )
        ).rows[0],
      );

      const revision = readInteger(
        readColumn(
          (
            await db.query(
              "select revision from private.posted_gift_revision_state where tenant_id=$1 and posted_gift_id=$2",
              [s.side.tenant, s.gift],
            )
          ).rows[0],
          "revision",
        ),
      );

      const corrected = await asCaller(
        db,
        s.admin,
        "select public.correct_posted_gift($1,$2,$3,'designation_correction',$4,'Change designation',true) r",
        [
          s.gift,
          revision,
          randomUUID(),
          { lineId: line, designation: "Updated mission designation" },
        ],
      );

      expect(corrected.ok, corrected.message).toBe(true);
      await role(db, null);
    }

    it("keeps an unsent first or money receipt owed through a correction that leaves the total, and hands an unsent source correction to a label reissue", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const other = await control(B);
        const unsent = await stage(A, "SameTotal");
        await designationCorrection(unsent);

        expect(
          (await queue(unsent)).map((r) => [r.succ, r.reason, r.disposition]),
        ).toEqual([
          [1, "first", "superseded"],
          [2, "first", null],
        ]);

        const returned = await stage(A, "ReturnedThenCorrected");
        await refund(returned, 2000);
        await designationCorrection(returned);

        expect(
          (await queue(returned)).map((r) => [r.succ, r.reason, r.disposition]),
        ).toEqual([
          [1, "first", "superseded"],
          [2, "money", "superseded"],
          [3, "money", null],
        ]);

        const { missionary, party } = await missionaryParty(A);

        const sourceOnly = await stage(A, "SourceToLabel", [
          { amount: 6000 },
          { amount: 3900, missionary },
          { amount: 100, fund: await feeFund(db, A), fee: true },
        ]);

        await db.query(
          "update private.receipt_reissues set mail_reason='source_correction', mail_disposition='held' where tenant_id=$1 and posted_gift_id=$2 and previous_facts_id is null",
          [A.tenant, sourceOnly.gift],
        );
        await restrict(party);
        await db.query("select private.process_receipt_reissues(25)");

        expect(
          (await queue(sourceOnly)).map((r) => [
            r.label_row,
            r.succ,
            r.reason,
            r.disposition,
          ]),
        ).toEqual([
          [false, 1, "source_correction", "superseded"],
          [true, 2, "source_correction", null],
        ]);
        const otherAfter = await tenantState(B.tenant);
        expect(otherAfter).toEqual(other.before);
      }));

    it("records no target for a money fact on a staff-recorded gift outside the online receipt scope", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const other = await control(B);
        const s = await stage(A, "OutOfScope");
        const manual = randomUUID();

        await db.query(
          `insert into public.posted_gifts(id,tenant_id,source_occurrence_key,posting_kind,donor_id,legal_entity_id,amount,currency,gift_date,receipt_eligibility,posted_by_mode)
           select $1,tenant_id,$1::uuid::text,'manual',donor_id,legal_entity_id,amount,currency,gift_date,'eligible','human'
             from public.posted_gifts where id=$2`,
          [manual, s.gift],
        );

        for (const [version, reason, total] of [
          [1, "initial", 10_000],
          [2, "refund", 8000],
        ]) {
          await db.query(
            `insert into public.gift_receipt_facts(tenant_id,posted_gift_id,legal_entity_id,donor_id,receipt_number,facts_version,fact_reason,
               donor_legal_name,donor_address,issuer_legal_name,issuer_country_code,issuer_tax_id,currency,gift_date,
               total_amount_cents,tax_deductible_amount_cents,lines_snapshot,issued_at)
             select tenant_id,$1,legal_entity_id,donor_id,900000000,$2,$3,donor_legal_name,donor_address,issuer_legal_name,
                    issuer_country_code,issuer_tax_id,currency,gift_date,$4,least(tax_deductible_amount_cents,$4),lines_snapshot,issued_at
               from public.gift_receipt_facts where posted_gift_id=$5 and facts_version=1`,
            [manual, version, reason, total, s.gift],
          );
        }

        expect(
          readColumn(
            (
              await db.query(
                "select count(*)::int n from private.receipt_reissues where tenant_id=$1 and posted_gift_id=$2",
                [A.tenant, manual],
              )
            ).rows[0],
            "n",
          ),
        ).toBe(0);
        const otherAfter = await tenantState(B.tenant);
        expect(otherAfter).toEqual(other.before);
      }));

    async function committed<T>(fn: () => Promise<T>) {
      await db.query("BEGIN");

      try {
        const out = await fn();
        await db.query("COMMIT");

        return out;
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }
    }

    async function raced(
      fn: (fx: Fixture, s1: Client, s2: Client) => Promise<void>,
    ) {
      const fx = await committed(() => seedTwoTenants(db));
      const s1 = new Client({ connectionString: ADMIN_URL });
      const s2 = new Client({ connectionString: ADMIN_URL });

      try {
        await Promise.all([s1.connect(), s2.connect()]);
        await fn(fx, s1, s2);
      } finally {
        await Promise.allSettled([
          s1.query("ROLLBACK").catch(() => undefined),
          s2.query("ROLLBACK").catch(() => undefined),
        ]);
        await Promise.allSettled([s1.end(), s2.end()]);
        await db.query("ROLLBACK").catch(() => undefined);
        await committed(async () => {
          const tenants = [fx.A.tenant, fx.B.tenant];
          await db.query("SET LOCAL session_replication_role = replica");
          await db.query(
            "update private.receipt_reissues set mail_disposition='ineligible' where tenant_id = any($1::uuid[]) and successor_facts_id is not null",
            [tenants],
          );
          await db.query(
            "update public.email_send_logs set status='not_sent', error_code='test_settled' where tenant_id = any($1::uuid[]) and status in ('pending','submitting')",
            [tenants],
          );
        });
        await removeTwoTenants(db, fx);
      }
    }

    const claimIn = (client: Client, s: Stage, id: string) =>
      launch(
        client,
        "select public.mail_delivery_claim_anchored($1,$2,$3,$4,$5,$6,$7,$8) r",
        [
          s.side.tenant,
          id,
          s.stageId,
          HASH_A,
          { allowed: true },
          null,
          null,
          false,
        ],
      );

    async function openedTarget(side: Side, surname: string, lines?: Line[]) {
      return await committed(async () => {
        const s = await stage(side, surname, lines);
        const v1 = readRequiredRow((await facts(s))[0]);
        await markFileReady(v1.id);
        await release(v1.id);
        const opened = await openTarget(s, v1.id, await pinsOf(v1.id));
        expect(opened.ok, JSON.stringify(opened)).toBe(true);

        return { s, id: readRowId(opened.r) };
      });
    }

    it(
      "withholds a pinned receipt whose label a restriction withdraws while the claim waits for its file",
      () =>
        raced(async ({ A, B }, s1, s2) => {
          const other = await committed(() => control(B));

          const { missionary, party } = await committed(() =>
            missionaryParty(A),
          );

          const fee = await committed(() => feeFund(db, A));

          const { s, id } = await openedTarget(A, "Withdrawn", [
            { amount: 6000 },
            { amount: 3900, missionary },
            { amount: 100, fund: fee, fee: true },
          ]);

          await s1.query("BEGIN");
          await s1.query(
            "update public.parties set do_not_publish=true where id=$1",
            [party],
          );

          await s2.query("SET ROLE service_role");
          const pid = await pidOf(s2);
          const claiming = claimIn(s2, s, id);
          const waited = await blockedBy(db, pid);

          await s1.query("COMMIT");
          const answer = await claiming;

          expect(answer.ok, JSON.stringify(answer)).toBe(true);
          expect(answer.ok && readColumn(answer.rows[0], "r")).toMatchObject({
            claimed: false,
            withheld: true,
            status: "not_sent",
            error_code: "receipt_superseded",
          });
          expect(waited).toBe(true);
          const otherAfter = await tenantState(B.tenant);
          expect(otherAfter).toEqual(other.before);
        }),
      120_000,
    );

    it(
      "keeps the first receipt owed when the second label request commits between the sweep's page and its classification (D-18, AL-2681 RC1-9: the raced gift's first target is released, because a held one no longer hands its reason to a label reissue; the earlier gift stays held so its classification still reads the locked donation)",
      () =>
        raced(async ({ A, B }, s1, s2) => {
          const other = await committed(() => control(B));
          const one = await committed(() => missionaryParty(A));
          const two = await committed(() => missionaryParty(A));
          const three = await committed(() => missionaryParty(A));
          const fee = await committed(() => feeFund(db, A));

          const earlier = await committed(() =>
            stage(A, "EarlierLabel", [
              { amount: 6000 },
              { amount: 3900, missionary: three.missionary },
              { amount: 100, fund: fee, fee: true },
            ]),
          );

          const s = await committed(() =>
            stage(A, "RacedLabels", [
              { amount: 5000, missionary: one.missionary },
              { amount: 4900, missionary: two.missionary },
              { amount: 100, fund: fee, fee: true },
            ]),
          );

          await committed(
            async () => await release(readRequiredRow((await facts(s))[0]).id),
          );

          await committed(async () => {
            await restrict(three.party);
            await restrict(one.party);
            await db.query("select private.process_receipt_reissues(1000)");

            for (const gift of [earlier, s]) {
              const v2 = readRequiredRow((await facts(gift))[1]);
              expect(v2.reason).toBe("worker_restricted");
              await markFileReady(v2.id);
            }

            await db.query(
              "update private.receipt_reissues set requested_at = requested_at - interval '1 hour' where posted_gift_id=$1 and previous_facts_id is not null",
              [earlier.gift],
            );
          });

          await s1.query("BEGIN");
          await s1.query(
            "LOCK TABLE public.donations IN ACCESS EXCLUSIVE MODE",
          );
          const pid = await pidOf(s2);

          const sweeping = launch(
            s2,
            "select private.due_receipt_reissues(1000) r",
          );

          const waited = await blockedBy(db, pid);

          await s1.query(
            "update public.parties set do_not_publish=true where id=$1",
            [two.party],
          );
          await s1.query("COMMIT");
          const swept = await sweeping;

          expect(waited).toBe(true);
          expect(swept.ok, JSON.stringify(swept)).toBe(true);
          await committed(() =>
            db.query("select private.process_receipt_reissues(1000)"),
          );

          const v3 = readRequiredRow((await facts(s))[2]);
          expect(v3.reason).toBe("worker_restricted");
          const afterSweep = await queue(s);
          expect(afterSweep).toEqual([
            {
              label_row: false,
              succ: 1,
              reason: "first",
              disposition: "superseded",
              delivery: null,
            },
            {
              label_row: true,
              succ: 2,
              reason: "first",
              disposition: "superseded",
              delivery: null,
            },
            {
              label_row: true,
              succ: 3,
              reason: "first",
              disposition: null,
              delivery: null,
            },
          ]);
          const otherAfter = await tenantState(B.tenant);
          expect(otherAfter).toEqual(other.before);
        }),
      120_000,
    );

    it(
      "refuses a claim whose admission wait carried it past the 23-hour cutoff",
      () =>
        raced(async ({ A, B }, s1, s2) => {
          const other = await committed(() => control(B));
          const { s, id } = await openedTarget(A, "LateClaim");

          await committed(async () => {
            await db.query("SET LOCAL session_replication_role = replica");
            await db.query(
              "update public.email_send_logs set requested_at = clock_timestamp() - interval '23 hours' + interval '8 seconds' where id=$1",
              [id],
            );
          });

          await s1.query("BEGIN");
          await s1.query(
            "select pg_advisory_xact_lock(hashtextextended($1::text, 2681))",
            [s.gift],
          );
          await s2.query("SET ROLE service_role");
          const pid = await pidOf(s2);
          const claiming = claimIn(s2, s, id);
          const waited = await blockedBy(db, pid);

          await new Promise<void>((resolve) => {
            setTimeout(resolve, 10_000);
          });
          await s1.query("ROLLBACK");
          const answer = await claiming;

          expect(waited).toBe(true);
          expect(answer.ok, JSON.stringify(answer)).toBe(true);
          expect(answer.ok && readColumn(answer.rows[0], "r")).toMatchObject({
            claimed: false,
            status: "pending",
          });
          expect(
            (
              await db.query(
                "select status, claimed_at from public.email_send_logs where id=$1",
                [id],
              )
            ).rows,
          ).toEqual([{ status: "pending", claimed_at: null }]);
          const otherAfter = await tenantState(B.tenant);
          expect(otherAfter).toEqual(other.before);
        }),
      120_000,
    );

    it("restores every replaced function and trigger exactly when rolled back", async () => {
      expect(readdirSync(path.resolve("supabase/migrations"))).toContain(GATES);
      const replay = await openReplay(ADMIN_URL, GATES);
      const client = new Client({ connectionString: replay.url });

      try {
        await client.connect();
        const before = await catalogOf(client);
        replay.apply(GATES);
        const after = await catalogOf(client);
        expect(after).not.toEqual(before);
        await client.query(`BEGIN;\n${downSql(GATES)}\nCOMMIT;`);
        const restored = await catalogOf(client);
        expect(restored).toEqual(before);
      } finally {
        await client.end();
        await replay.close();
      }
    }, 1_200_000);
  },
);
