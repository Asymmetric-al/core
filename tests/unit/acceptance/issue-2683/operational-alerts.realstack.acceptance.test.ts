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
  "private.settlement_accounts",
  "public.contribution_refund_attempts",
  "public.email_send_logs",
  "public.gift_receipt_files",
  "public.media_purge_runs",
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
        env: { ...SECRETS, DATABASE: copy.url },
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
              env: { ...SECRETS, DATABASE: copy.url },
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
