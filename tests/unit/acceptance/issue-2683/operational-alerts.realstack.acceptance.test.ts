import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
} from "vitest";

import { readBoolean, readColumn } from "../../../fixtures/pg-results";
import { runCli } from "../../../../scripts/ops/operational-alerts.mts";
import { connectAlertDatabase } from "../../../../scripts/ops/operational-alerts/database.mts";
import {
  BACKUP,
  RESPONSIBLE,
  SECRETS,
  alertConfig,
  startCapture,
} from "../../scripts/operational-alerts-capture";
import type { Capture } from "../../scripts/operational-alerts-capture";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";
import { postingKit } from "../issue-2681/donor-giving-posting-harness";
import { readCommand, readRow, readText } from "../issue-2681/postgres-result";
import { copyOfDatabase } from "../shared/database-copy";

const ROOT = path.resolve(import.meta.dirname, "../../../..");
const LONG = 120_000;
const DONOR = "Ada Lovelace";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const OPERATION = `
  INSERT INTO public.donation_saga_outbox
    (id, tenant_id, donation_id, amount, currency, idempotency_key, kind, request_kind, provider_account_ref,
     livemode, request_params, request_digest, status, attempt_count, max_attempts, first_sent_at,
     send_deadline, parked_at, park_reason, outcome_unknown)
  SELECT o.id, $2, o.donation, 1050, 'usd',
         'gift:' || o.donation || ':' || o.request || CASE o.request WHEN 'refund' THEN ':' || o.id ELSE '' END,
         'provider_request', o.request, 'acct_A1', false, o.params,
         encode(sha256(convert_to(o.params::text, 'UTF8')), 'hex'), 'parked', 1, 5,
         now() - interval '3 days', now() - interval '3 days' + interval '23 hours', now() - interval '2 days', 'outcome_unknown', true
    FROM (SELECT $1::uuid AS id, $3::uuid AS donation, 'REQUEST' AS request, PARAMS AS params) AS o`;

const REFUND = OPERATION.replace("REQUEST", "refund").replace(
  "PARAMS",
  `jsonb_build_object('payment_intent', 'pi_A1', 'amount', 1050,
     'metadata', jsonb_build_object('asym_operation', $1::uuid, 'asym_intake', $3::uuid))`,
);

const CANCEL = OPERATION.replace("REQUEST", "cancel_payment").replace(
  "PARAMS",
  `jsonb_build_object('payment_intent', 'pi_A1', 'cancellation_reason', 'abandoned')`,
);

const EVENT = `
  INSERT INTO public.stripe_connect_events
    (id, tenant_id, stripe_event_id, event_type, livemode, provider_account_id, event_created_at,
     payload_sha256, raw_payload, processing_status, received_at, next_attempt_at, dead_letter_at, last_error_message)
  VALUES ($1, $2, 'evt_' || replace($3::text, '-', ''), 'payment_intent.succeeded', false, 'acct_A1', now(),
     repeat('a', 64), '{}', 'STATUS', now() - interval 'AGE', now() - interval 'AGE', DEAD, '${DONOR}')`;

const event = (status: string, age: string) =>
  EVENT.replace("STATUS", status)
    .replaceAll("AGE", age)
    .replace("DEAD", status === "dead_letter" ? "now()" : "NULL");

const GIFT_ROW = `
  INSERT INTO public.donations
    (id, tenant_id, notes, amount, currency, status, intake_format, is_anonymous,
     stripe_payment_intent_id, completed_at, legal_entity_id, payment_account_binding_id,
     provider_account_ref, livemode)
  VALUES ($1, $2, '${DONOR}', 1050, 'usd', 'completed', 'line_based', false,
     'pi_' || replace($3::text, '-', ''), now() - interval 'AGE',
     GENERATION)`;

const GIFT = GIFT_ROW.replace(
  "GENERATION",
  "gen_random_uuid(), gen_random_uuid(), 'acct_test', false",
);

const OLD_GIFT = GIFT_ROW.replace(
  "GENERATION",
  "NULL, NULL, NULL, NULL",
).replace("'line_based', false", "'legacy_header', NULL");

const DISPATCH = `
  INSERT INTO public.workflow_dispatch_requests
    (id, tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, status,
     created_at, next_attempt_at, dead_letter_at, last_error_message)
  VALUES ($1, $2, 'email', 'inbound', 'message', $3::uuid::text, $3::uuid::text, 'STATUS',
     now() - interval 'AGE', now() - interval 'AGE', DEAD, '${DONOR}')`;

const dispatch = (status: string, age: string) =>
  DISPATCH.replace("STATUS", status)
    .replaceAll("AGE", age)
    .replace("DEAD", status === "dead_letter" ? "now()" : "NULL");

const mail = (status: string) => `
  INSERT INTO public.email_send_logs
    (id, tenant_id, idempotency_key, correlation_id, status, requested_at, claimed_at)
  VALUES ($1, $2, $3::text, $3::text, '${status}', now() - interval '2 hours', now() - interval '2 hours')`;

const frozenMail = (
  status: "pending" | "submitting",
  age: string,
  retryDelay = "NULL",
) => `
  WITH mail AS (
    INSERT INTO public.email_send_logs
      (id, tenant_id, idempotency_key, correlation_id, status, requested_at, claimed_at, purpose,
       source_kind, source_id, recipient_kind, recipient_id, consent, request_digest)
    VALUES ($1, $2, $3::uuid::text, $3::uuid::text, '${status}', now() - interval '${age}',
       ${status === "submitting" ? `now() - interval '${age}'` : "NULL"}, 'support_reply',
       'support_reply', $3::uuid, 'conversation', $3::uuid, '{}', repeat('a', 64))
  )
  INSERT INTO private.mail_frozen_messages
    (id, tenant_id, send_log_id, environment, envelope_version, artifact_version, renderer_version,
     request_sha256, recipient_ref, profile_ref, connection_sha256, credential_sha256, key_id, sealed,
     calls, answered, unanswered, last_answer, retry_delay_ms, created_at, expires_at)
  SELECT $3::uuid, $2, $1, 'test', 'envelope@1', 'reply@1', 'renderer@1', repeat('a', 64), 'recipient',
         'profile', repeat('a', 64), repeat('a', 64), 'key', '${DONOR}', c.calls, c.calls, c.calls,
         CASE c.calls WHEN 1 THEN 'provider_5xx' END, ${retryDelay},
         now() - interval '${age}', now() - interval '${age}' + interval '23 hours'
    FROM (SELECT ${status === "submitting" ? 1 : 0} AS calls) AS c`;

const settlement = (read: string, binding = "active", failed = "NULL") => `
  WITH account AS (
    INSERT INTO public.payment_provider_accounts
      (tenant_id, legal_entity_id, provider_account_id, livemode, onboarding_intent_id, confirmed_at)
    VALUES ($2, $3::uuid, 'acct_' || replace($3::uuid::text, '-', ''), false, $3::uuid, now())
  ), binding AS (
    INSERT INTO public.payment_account_bindings
      (tenant_id, legal_entity_id, version, status, provider_account_ref, livemode)
    VALUES ($2, $3::uuid, 1, '${binding}', 'acct_' || replace($3::uuid::text, '-', ''), false)
  )
  INSERT INTO private.settlement_accounts
    (id, tenant_id, legal_entity_id, provider_account_id, livemode, last_read_at, last_complete_pass_at,
     last_failure_at, last_failure_class)
  SELECT $1, $2, $3::uuid, 'acct_' || replace($3::uuid::text, '-', ''), false, now() - interval '${read}',
         now() - interval '2 days', f.at, CASE WHEN f.at IS NOT NULL THEN 'access_lost' END
    FROM (SELECT (${failed})::timestamptz AS at) AS f`;

const pdfBatch = (status: string, age: string) => `
  INSERT INTO public.pdf_template_batches (id, tenant_id, template_id, status, created_at, updated_at)
  VALUES ($1, $2, $3, '${status}', now() - interval '${age}', now() - interval '${age}')`;

const PUBLISH = `
  INSERT INTO public.publish_intents
    (id, tenant_id, site_id, requested_by, assignment_id, resolved_reach, navigation_doc_id,
     navigation_updated_at, expected_nav_head_revision, status, created_at, expires_at)
  VALUES ($1, $2, $3, $3, $3, 'listed', $3, now(), 0, 'pending', now() - interval 'AGE',
     now() - interval 'AGE' + interval '5 minutes')`;

const CASE = `
  INSERT INTO public.payment_event_cases
    (id, tenant_id, kind, payment_object_id, provenance, provider_account_ref, livemode, provider_object)
  VALUES ($1, $2, 'KIND', 'pi_' || replace($3::text, '-', ''), 'reconciliation', 'acct_A1', false, '{}')`;

const JOURNAL = `
  INSERT INTO private.outside_journal_records (kind, subject_id, organization_id, recorded_at)
  SELECT 'monthly_gift_stopped', $3, $2, now() - interval 'AGE' WHERE $1::uuid IS NOT NULL`;

const BROKEN: [string, string, string, string][] = [
  [
    "a collected gift with no gift to review",
    "gift_not_staged",
    GIFT.replace("AGE", "2 hours"),
    "public.donations",
  ],
  [
    "a refund nobody knows the result of",
    "refund_uncertain",
    REFUND,
    "public.donation_saga_outbox",
  ],
  [
    "a refund missing in Core",
    "refund_uncertain",
    CASE.replace("KIND", "refund_missing_in_core"),
    "public.payment_event_cases",
  ],
  [
    "a request with an unknown result",
    "provider_uncertain",
    CANCEL,
    "public.donation_saga_outbox",
  ],
  [
    "a payment that fits no gift",
    "provider_uncertain",
    CASE.replace("KIND", "unmatched_payment"),
    "public.payment_event_cases",
  ],
  [
    "a provider message that stopped",
    "payment_events_stuck",
    event("dead_letter", "1 minute"),
    "public.stripe_connect_events",
  ],
  [
    "a provider message nobody took",
    "payment_events_stuck",
    event("received", "2 hours"),
    "public.stripe_connect_events",
  ],
  [
    "a message that waits for days",
    "payment_events_stuck",
    event("deferred", "2 days"),
    "public.stripe_connect_events",
  ],
  [
    "a mail delivery whose outcome is unknown",
    "mail_uncertain",
    mail("unknown"),
    "public.email_send_logs",
  ],
  [
    "a sealed message nobody took",
    "jobs_overdue",
    frozenMail("pending", "2 hours"),
    "public.email_send_logs",
  ],
  [
    "a sealed message nobody took before its time ran out",
    "jobs_overdue",
    frozenMail("pending", "30 hours"),
    "public.email_send_logs",
  ],
  [
    "a sealed message whose next try is long overdue",
    "jobs_overdue",
    frozenMail("submitting", "3 hours", "3600000"),
    "public.email_send_logs",
  ],
  [
    "a settlement account nobody reads any more",
    "jobs_overdue",
    settlement("25 hours"),
    "private.settlement_accounts",
  ],
  [
    "a settlement account whose reads fail",
    "jobs_failed",
    settlement("10 minutes", "active", "now() - interval '10 minutes'"),
    "private.settlement_accounts",
  ],
  [
    "a PDF batch that stopped",
    "jobs_overdue",
    pdfBatch("running", "2 hours"),
    "public.pdf_template_batches",
  ],
  [
    "a failed PDF batch",
    "jobs_failed",
    pdfBatch("failed", "2 minutes"),
    "public.pdf_template_batches",
  ],
  [
    "a stuck job",
    "jobs_overdue",
    dispatch("pending", "2 hours"),
    "public.workflow_dispatch_requests",
  ],
  [
    "a job that gave up",
    "jobs_failed",
    dispatch("dead_letter", "1 minute"),
    "public.workflow_dispatch_requests",
  ],
  [
    "an unfinished publication",
    "publication_failed",
    PUBLISH.replaceAll("AGE", "1 hour"),
    "public.publish_intents",
  ],
  [
    "an unwritten journal record",
    "journal_unwritten",
    JOURNAL.replace("AGE", "2 hours"),
    "private.outside_journal_records",
  ],
];

const HARMLESS: [string, string][] = [
  ["a gift paid a minute ago", GIFT.replace("AGE", "1 minute")],
  [
    "a gift in the closed format from before gifts were reviewed",
    OLD_GIFT.replace("AGE", "1 year"),
  ],
  ["a message that just came", event("received", "10 minutes")],
  ["a mail delivery already confirmed", mail("sent")],
  ["a sealed message from just now", frozenMail("pending", "10 minutes")],
  [
    "a sealed message the provider asked to try later",
    frozenMail("submitting", "3 hours", "14400000"),
  ],
  ["a settlement account read today", settlement("20 hours")],
  [
    "a disconnected settlement account",
    settlement("3 days", "disconnected", "now() - interval '1 day'"),
  ],
  ["a PDF batch making progress", pdfBatch("running", "4 minutes")],
  ["a canceled PDF batch", pdfBatch("canceled", "2 hours")],
  ["a job between two runs", dispatch("pending", "40 minutes")],
  ["a publication under way", PUBLISH.replaceAll("AGE", "4 minutes")],
  ["a fresh journal record", JOURNAL.replace("AGE", "5 minutes")],
];

const WATCHED = new Set([
  ...BROKEN.map((entry) => entry[3]),
  "private.field_account_gift_work",
  "private.file_removals",
  "private.import_batches",
  "private.mail_frozen_messages",
  "private.settlement_accounts",
  "public.contribution_refund_attempts",
  "public.email_send_logs",
  "public.gift_receipt_files",
  "public.media_purge_runs",
  "public.payment_account_bindings",
  "public.payment_provider_accounts",
  "public.recurring_provider_ops",
]);

describe.skipIf(!ADMIN_URL)(
  "AL-2683: operations alerts on the real schema",
  { timeout: LONG },
  () => {
    let copy: Awaited<ReturnType<typeof copyOfDatabase>>;
    let db: Client;
    let capture: Capture;
    let folder = "";
    let file = "";

    const tenant = randomUUID();
    const lines: string[] = [];

    const plant = async (sql: string, record: string = randomUUID()) => {
      await db.query("SET session_replication_role = replica");

      try {
        await db.query(sql, [record, tenant, randomUUID()]);
      } finally {
        await db.query("RESET session_replication_role");
      }

      return record;
    };

    const empty = async (table: string) => {
      await db.query("SET session_replication_role = replica");

      try {
        await db.query(`DELETE FROM ${table}`);
      } finally {
        await db.query("RESET session_replication_role");
      }
    };

    const run = (command: string, ...args: string[]) =>
      runCli([command, "--config", file, ...args], {
        env: { ...SECRETS, NODE_ENV: "test", DATABASE: copy.url },
        log: (text) => {
          lines.push(text);
        },
      });

    const check = () => run("check", "--apply");

    beforeAll(async () => {
      copy = await copyOfDatabase();
      db = new Client({ connectionString: copy.url });
      await db.connect();

      for (const table of WATCHED) {
        await empty(table);
      }

      await db.query(
        "INSERT INTO public.tenants (id, name, slug) VALUES ($1, 'Alerts', $1::uuid::text)",
        [tenant],
      );
      await db.query("TRUNCATE supabase_migrations.schema_migrations");
      await db.query(
        "INSERT INTO supabase_migrations.schema_migrations (version) VALUES ('29990101000000')",
      );
      await db.query(
        "SELECT platform.record_migration_head('supabase', '29990101000000')",
      );

      const { rows } = await db.query(
        "SELECT to_regclass('cms.payload_migrations') IS NOT NULL AS present",
      );

      if (readBoolean(readColumn(rows[0], "present"))) {
        await db.query(
          `SELECT platform.record_migration_head('payload', max(name COLLATE "C"))
             FROM cms.payload_migrations WHERE batch >= 0 HAVING count(*) > 0`,
        );
      }
    }, LONG);

    beforeEach(async () => {
      capture = await startCapture();
      capture.holdCopy(new Date());
      capture.holdJournal(new Date());
      folder = await mkdtemp(path.join(tmpdir(), "alerts-real-"));
      file = path.join(folder, "alerts.json");
      await writeFile(
        file,
        JSON.stringify(alertConfig(capture.origin, path.join(folder, "state"))),
      );

      for (const job of [
        "database_backup",
        "stored_file_copy",
        "outside_journal_write",
        "restore_rehearsal",
      ]) {
        await run("record", "--job", job, "--result", "success");
      }

      await run("confirm");
      capture.takeMails();
      lines.length = 0;
    });

    afterEach(async () => {
      await capture.close();
      await rm(folder, { recursive: true, force: true });
    });

    afterAll(async () => {
      await db?.end();
      await copy?.drop();
    });

    it("finds nothing in a healthy database", async () => {
      const exitCode = await check();
      expect(lines.join("\n")).toContain("No problem is open.");
      expect(exitCode).toBe(0);
      expect(capture.mails).toEqual([]);
    });

    it.each(BROKEN)(
      "tells both people about %s, and that it is over",
      async (_name, code, sql, table) => {
        const record = await plant(sql);

        try {
          await expect(check()).resolves.toBe(1);
          expect(capture.mails.map(({ to }) => to).sort()).toEqual([
            BACKUP,
            RESPONSIBLE,
          ]);

          for (const { text } of capture.mails) {
            expect(text.match(/\[\w+\]/g)).toEqual([`[${code}]`]);
            expect(text).toContain("1 record in 1 organization since ");
            expect(text).not.toContain(DONOR);
            expect(text).not.toContain(tenant);
            expect(text).not.toContain(record);
          }

          await run("list", "--check", code);
          expect(lines.at(-1)).toContain(`organization ${tenant}, record `);
          expect(lines.at(-1)).not.toContain(DONOR);
          await check();
          expect(capture.mails).toHaveLength(2);
        } finally {
          await empty(table);
        }

        await check();
        await expect(check()).resolves.toBe(0);
        expect(capture.mails).toHaveLength(4);
        expect(capture.mails[3]?.text).toContain(`[${code}]`);
        expect(capture.mails[3]?.text).toContain("RECOVERED");
      },
    );

    it.each(HARMLESS)("does not report %s", async (_name, sql) => {
      await plant(sql);

      try {
        await expect(check()).resolves.toBe(0);
      } finally {
        for (const table of WATCHED) {
          await empty(table);
        }
      }
    });

    it("does not report the settlement account of a suspended organization", async () => {
      await plant(
        settlement("3 days", "active", "now() - interval '10 minutes'"),
      );

      try {
        await db.query("SET session_replication_role = replica");
        await db.query(
          "UPDATE public.tenants SET status = 'suspended' WHERE id = $1",
          [tenant],
        );
        await expect(check()).resolves.toBe(0);
        await db.query(
          "UPDATE public.tenants SET status = 'active' WHERE id = $1",
          [tenant],
        );
        await expect(check()).resolves.toBe(1);
      } finally {
        await db.query(
          "UPDATE public.tenants SET status = 'active' WHERE id = $1",
          [tenant],
        );
        await db.query("RESET session_replication_role");
        await empty("private.settlement_accounts");
      }
    });

    it("counts work on a PDF in a batch as progress on the batch", async () => {
      const batch = await plant(pdfBatch("running", "2 hours"));

      try {
        await plant(
          `INSERT INTO public.pdf_template_batch_jobs (batch_id, tenant_id, id, status)
           VALUES ($1, $2, $3, 'running')`,
          batch,
        );
        await expect(check()).resolves.toBe(0);
      } finally {
        await empty("public.pdf_template_batch_jobs");
        await empty("public.pdf_template_batches");
      }
    });

    it("does not report a publication that a later one replaced", async () => {
      const first = await plant(PUBLISH.replaceAll("AGE", "1 hour"));
      const second = await plant(PUBLISH.replaceAll("AGE", "50 minutes"));

      try {
        await db.query("SET session_replication_role = replica");
        await db.query(
          `UPDATE public.publish_intents AS later
              SET site_id = i.site_id, navigation_doc_id = i.navigation_doc_id,
                  status = 'fulfilled', fulfilled_at = now(), fulfil_digest = repeat('a', 64)
             FROM public.publish_intents AS i WHERE later.id = $2 AND i.id = $1`,
          [first, second],
        );
        await expect(check()).resolves.toBe(0);
      } finally {
        await db.query("RESET session_replication_role");
        await empty("public.publish_intents");
      }
    });

    describe("receipt files of posted gifts", () => {
      let kit: ReturnType<typeof postingKit>;
      let world: Awaited<ReturnType<typeof kit.world>>;

      const inOne = async <T>(work: () => Promise<T>) => {
        await db.query("BEGIN");

        try {
          const result = await work();
          await db.query("COMMIT");

          return result;
        } catch (error) {
          await db.query("ROLLBACK");
          throw error;
        }
      };

      const change = async (sql: string, values: unknown[] = []) => {
        await db.query("SET session_replication_role = replica");

        try {
          return await db.query(sql, values);
        } finally {
          await db.query("RESET session_replication_role");
        }
      };

      const age = (interval: string) =>
        change(
          `WITH facts AS (
             UPDATE public.gift_receipt_facts SET created_at = now() - interval '${interval}'
           )
           UPDATE public.gift_receipt_files
              SET created_at = now() - interval '${interval}', updated_at = now() - interval '${interval}',
                  claimed_at = claimed_at - interval '${interval}',
                  next_attempt_at = next_attempt_at - interval '${interval}'`,
        );

      const receipt = async () => {
        const gift = await inOne(async () => {
          const staged = await kit.stage(world.A, world.admin);

          return (await kit.approve(staged)).posted_gift_id;
        });

        const { rows } = await db.query(
          `SELECT f.id AS facts, r.id AS file FROM public.gift_receipt_facts AS f
             JOIN public.gift_receipt_files AS r ON r.tenant_id = f.tenant_id AND r.facts_id = f.id
            WHERE f.posted_gift_id = $1 AND r.status = 'pending' AND r.pending_reason = 'awaiting_render'`,
          [gift],
        );

        expect(rows).toHaveLength(1);
        const row = readRow(rows[0]);

        return { gift, facts: readText(row.facts), fileId: readText(row.file) };
      };

      const claim = async () => {
        const { rows } = await db.query(
          "SELECT public.gift_receipt_file_claim(1, 4, '{}'::uuid[]) AS r",
        );

        const { rows: claimed } = readCommand(rows[0]);
        expect(claimed).toHaveLength(1);

        return readRow(Array.isArray(claimed) ? claimed[0] : null);
      };

      const fail = async (reason: string) => {
        const { id, claim_token: token } = await claim();
        await db.query("SELECT public.gift_receipt_file_fail($1, $2, $3)", [
          id,
          token,
          reason,
        ]);
        await change(
          "UPDATE public.gift_receipt_files SET next_attempt_at = NULL",
        );
      };

      const failForGood = async () => {
        for (let attempt = 0; attempt < 3; attempt += 1) {
          await fail("render_failed");
        }
      };

      const successor = (facts: string, reason: string) =>
        change(
          `INSERT INTO public.gift_receipt_facts
           SELECT (jsonb_populate_record(f, jsonb_build_object(
                    'id', gen_random_uuid(), 'facts_version', f.facts_version + 1, 'fact_reason', $2::text,
                    'created_at', now(),
                    'total_amount_cents', CASE $2::text WHEN 'void' THEN 0 ELSE f.total_amount_cents END,
                    'tax_deductible_amount_cents',
                      CASE $2::text WHEN 'void' THEN 0 ELSE f.tax_deductible_amount_cents END))).*
             FROM public.gift_receipt_facts AS f WHERE f.id = $1`,
          [facts, reason],
        );

      const reported = async (code: string) => {
        await expect(check()).resolves.toBe(1);
        expect(capture.mails).toHaveLength(2);

        for (const { text } of capture.mails) {
          expect(text.match(/\[\w+\]/g)).toEqual([`[${code}]`]);
          expect(text).toContain("1 record in 1 organization since ");
        }

        await run("list", "--check", code);

        return new RegExp(
          `organization ${world.A.tenant}, record ([0-9a-f-]{36})`,
        ).exec(lines.at(-1) ?? "")?.[1];
      };

      beforeAll(async () => {
        kit = postingKit(db);
        world = await inOne(() => kit.world());
        await db.query(
          `DO $$
           DECLARE guard name;
           BEGIN
             FOR guard IN SELECT tgname FROM pg_trigger
                           WHERE tgrelid = 'public.gift_receipt_facts'::regclass AND tgenabled = 'A'
             LOOP
               EXECUTE format('ALTER TABLE public.gift_receipt_facts ENABLE TRIGGER %I', guard);
             END LOOP;
           END $$`,
        );
      }, LONG);

      afterEach(async () => {
        for (const table of [
          "private.receipt_reissues",
          "public.gift_receipt_files",
          "public.gift_receipt_facts",
        ]) {
          await empty(table);
        }
      });

      it("reports a receipt nobody took", async () => {
        const { fileId } = await receipt();
        await expect(check()).resolves.toBe(0);
        await age("2 hours");
        await expect(reported("jobs_overdue")).resolves.toBe(fileId);
      });

      it("reports a receipt whose next try is long overdue", async () => {
        const { fileId } = await receipt();
        await fail("render_failed");
        await age("2 hours");
        await expect(reported("jobs_overdue")).resolves.toBe(fileId);
      });

      it("reports a receipt whose renderer died", async () => {
        const { fileId } = await receipt();
        await claim();
        await age("2 hours");
        await expect(reported("jobs_overdue")).resolves.toBe(fileId);
      });

      it("reports a receipt that has no file row", async () => {
        const { facts } = await receipt();
        await empty("public.gift_receipt_files");
        await expect(check()).resolves.toBe(0);
        await age("2 hours");
        await expect(reported("jobs_overdue")).resolves.toBe(facts);
      });

      it("reports a receipt that failed for good, until somebody starts it again", async () => {
        const { fileId } = await receipt();
        await failForGood();
        await expect(reported("jobs_failed")).resolves.toBe(fileId);
        await age("2 days");
        await db.query(
          `UPDATE public.gift_receipt_files
              SET pending_reason = 'awaiting_render', attempts = 0, updated_at = now()
            WHERE id = $1 AND pending_reason = 'render_failed'`,
          [fileId],
        );
        await check();
        await expect(check()).resolves.toBe(0);
      });

      it("reports a receipt whose layout no build knows", async () => {
        const { fileId } = await receipt();
        await fail("template_unknown");
        await expect(reported("jobs_failed")).resolves.toBe(fileId);
      });

      it("does not report a receipt held while rendering is off", async () => {
        await receipt();
        await db.query("SELECT public.gift_receipt_file_hold()");
        await age("3 days");
        await expect(check()).resolves.toBe(0);
      });

      it("does not report a receipt that waits for an answer about the gift", async () => {
        await receipt();
        await empty("public.gift_receipt_files");
        await change(
          "UPDATE public.gift_receipt_facts SET disclosure = 'waiting'",
        );
        await age("3 days");
        await expect(check()).resolves.toBe(0);
      });

      it("does not report a receipt whose gift changed since", async () => {
        const { gift } = await receipt();
        await change(
          `UPDATE public.donations SET refund_amount = 100
            WHERE id = (SELECT donation_id FROM public.posted_gifts WHERE id = $1)`,
          [gift],
        );
        await age("3 days");
        await expect(check()).resolves.toBe(0);
      });

      it("counts a long backlog without checking every receipt in it", async () => {
        const { gift } = await receipt();
        await change(
          `WITH gifts AS (
             INSERT INTO public.posted_gifts
             SELECT (jsonb_populate_record(g, jsonb_build_object('id', n.id, 'donation_id', n.id, 'staged_gift_id', n.id, 'source_occurrence_key', n.id))).*
               FROM public.posted_gifts AS g, LATERAL (SELECT md5('gift' || i)::uuid AS id FROM generate_series(1, 305) AS i) AS n
              WHERE g.id = $1
           ), facts AS (
             INSERT INTO public.gift_receipt_facts
             SELECT (jsonb_populate_record(f, jsonb_build_object(
                      'id', md5('gift' || i)::uuid, 'posted_gift_id', md5('gift' || i)::uuid, 'receipt_number', 9000 + i))).*
               FROM public.gift_receipt_facts AS f, generate_series(1, 305) AS i WHERE f.posted_gift_id = $1
           )
           INSERT INTO public.gift_receipt_files (tenant_id, facts_id, template_version)
           SELECT r.tenant_id, md5('gift' || i)::uuid, r.template_version
             FROM public.gift_receipt_files AS r, generate_series(1, 305) AS i`,
          [gift],
        );
        await age("2 hours");
        await expect(check()).resolves.toBe(1);
        expect(capture.mails[0]?.text).toContain("[jobs_overdue]");
        expect(capture.mails[0]?.text).toMatch(
          /\b[67] records in 1 organization/,
        );
      });

      it.each(["waiting", "failed", "rendering", "without a row"])(
        "does not report a replaced or void receipt that was %s",
        async (state) => {
          const { facts } = await receipt();
          const replaced = await receipt();

          if (state === "failed") {
            await change(
              "UPDATE public.gift_receipt_files SET pending_reason = 'render_failed', attempts = 3",
            );
          } else if (state === "rendering") {
            await change(
              `UPDATE public.gift_receipt_files
                  SET status = 'rendering', pending_reason = NULL, claim_token = gen_random_uuid(),
                      claimed_at = now(), prior_delivery_checked_at = now(), attempts = 1`,
            );
          } else if (state === "without a row") {
            await empty("public.gift_receipt_files");
          }

          await age("3 days");
          await expect(check()).resolves.toBe(1);
          await successor(facts, "void");
          await successor(replaced.facts, "correction");
          await check();
          await expect(check()).resolves.toBe(0);
        },
      );

      it.each(["waiting", "failed"])(
        "does not report a %s receipt that is being reissued",
        async (state) => {
          const { gift, facts } = await receipt();

          if (state === "failed") {
            await failForGood();
          }

          await age("3 days");
          await change(
            `INSERT INTO private.receipt_reissues (tenant_id, posted_gift_id, previous_facts_id)
             VALUES ($1, $2, $3)`,
            [world.A.tenant, gift, facts],
          );
          await expect(check()).resolves.toBe(0);
        },
      );
    });

    it("leaves out a failed job that a person settled, and no other", async () => {
      const settled = await plant(dispatch("dead_letter", "1 minute"));

      const config = alertConfig(capture.origin, path.join(folder, "state"));

      await writeFile(
        file,
        JSON.stringify({
          ...config,
          settled: [
            { check: "jobs_failed", record: settled, reason: "Sent by hand" },
          ],
        }),
      );

      try {
        await expect(check()).resolves.toBe(0);
        await plant(dispatch("dead_letter", "1 minute"));
        await expect(check()).resolves.toBe(1);
      } finally {
        await empty("public.workflow_dispatch_requests");
      }
    });

    it("reports a database that is behind the recorded migration", async () => {
      await db.query(
        "UPDATE supabase_migrations.schema_migrations SET version = '29980101000000'",
      );

      try {
        await expect(check()).resolves.toBe(1);
        expect(capture.mails[0]?.text).toContain("[schema_mismatch]");
      } finally {
        await db.query(
          "UPDATE supabase_migrations.schema_migrations SET version = '29990101000000'",
        );
      }
    });

    it("reports checks it could not run, and no recovery", async () => {
      await plant(GIFT.replace("AGE", "2 hours"));
      await check();
      capture.takeMails();
      await db.query("ALTER TABLE public.donations RENAME TO donations_away");

      try {
        await expect(check()).resolves.toBe(1);
        await expect(check()).resolves.toBe(1);
        expect(capture.mails).toEqual([]);
        expect(lines.at(-1)).toContain("[gift_not_staged]");
      } finally {
        await db.query("ALTER TABLE public.donations_away RENAME TO donations");
        await empty("public.donations");
      }
    });

    it("refuses a login that sees only part of the records", async () => {
      const role = `alerts_${randomUUID().slice(0, 8)}`;
      await db.query(`CREATE ROLE ${role} LOGIN PASSWORD 'partial'`);
      const address = new URL(copy.url);
      address.username = role;
      address.password = "partial";

      try {
        await expect(connectAlertDatabase(address.toString())).rejects.toThrow(
          "can't read every record",
        );
      } finally {
        await db.query(`DROP ROLE ${role}`);
      }
    });

    it("runs as a command", async () => {
      await plant(GIFT.replace("AGE", "2 hours"));

      const answer = await new Promise<{ code: unknown; out: string }>(
        (resolve) => {
          execFile(
            process.execPath,
            [
              "scripts/ops/operational-alerts.mts",
              "check",
              "--config",
              file,
              "--apply",
            ],
            {
              cwd: ROOT,
              encoding: "utf-8",
              env: { ...SECRETS, NODE_ENV: "test", DATABASE: copy.url },
            },
            (
              error: import("node:child_process").ExecFileException | null,
              stdout: string,
              stderr: string,
            ) => {
              resolve({ code: error?.code ?? 0, out: stdout + stderr });
            },
          );
        },
      );

      await empty("public.donations");
      expect(answer.out).toContain("[gift_not_staged]");
      expect(answer.code).toBe(1);
      expect(capture.mails).toHaveLength(2);
    });
  },
);
