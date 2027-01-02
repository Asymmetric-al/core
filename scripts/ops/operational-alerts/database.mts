import { Client } from "pg";
import { z } from "zod";

const OVERDUE = "statement_timestamp() - interval '90 minutes'";

const LATEST_RECEIPT = `
  f.fact_reason <> 'void'
  AND NOT EXISTS (SELECT FROM public.gift_receipt_facts AS n
                   WHERE n.tenant_id = f.tenant_id AND n.posted_gift_id = f.posted_gift_id
                     AND n.facts_version > f.facts_version)
  AND NOT EXISTS (SELECT FROM private.receipt_reissues AS q
                   WHERE q.tenant_id = f.tenant_id AND q.previous_facts_id = f.id)`;

const RECEIPTS_CHECKED = 300;

const owedReceipts = (work: string) => `
    SELECT w.tenant_id AS organization, w.record, w.since
      FROM (SELECT c.*, row_number() OVER (ORDER BY c.since, c.record) AS place FROM (${work}) AS c OFFSET 0) AS w
     WHERE CASE WHEN w.place > ${RECEIPTS_CHECKED} THEN true ELSE EXISTS (
             SELECT FROM private.current_receipt_source(w.tenant_id, w.posted_gift_id) AS s
              WHERE (s.decision = 'current' AND s.facts_id = w.facts_id) OR s.decision = 'unsafe_projection') END`;

const receiptFiles = (state: string) =>
  owedReceipts(`
      SELECT f.tenant_id, f.posted_gift_id, f.id AS facts_id, r.id::text AS record,
             greatest(r.updated_at, r.next_attempt_at) AS since
        FROM public.gift_receipt_files AS r
        JOIN public.gift_receipt_facts AS f ON f.tenant_id = r.tenant_id AND f.id = r.facts_id
       WHERE ${state}
         AND r.template_version = private.receipt_file_template(f)
         AND ${LATEST_RECEIPT}`);

const RECEIPTS_WITHOUT_FILE = owedReceipts(`
      SELECT f.tenant_id, f.posted_gift_id, f.id AS facts_id, f.id::text AS record, f.created_at AS since
        FROM public.gift_receipt_facts AS f
       WHERE f.created_at < ${OVERDUE}
         AND private.receipt_file_template(f) IS NOT NULL
         AND NOT EXISTS (SELECT FROM public.gift_receipt_files AS r
                          WHERE r.tenant_id = f.tenant_id AND r.facts_id = f.id
                            AND (r.status = 'ready' OR r.template_version = private.receipt_file_template(f)))
         AND ${LATEST_RECEIPT}`);

const SETTLEMENT_IS_READ = `
  NOT a.livemode
  AND EXISTS (SELECT FROM public.tenants AS t WHERE t.id = a.tenant_id AND t.status = 'active')
  AND EXISTS (SELECT FROM public.payment_account_bindings AS b
               WHERE b.tenant_id = a.tenant_id AND b.legal_entity_id = a.legal_entity_id
                 AND b.provider_account_ref = a.provider_account_id AND b.livemode = a.livemode
                 AND b.status IN ('pending', 'active', 'restricted'))`;

const QUERIES = {
  gift_not_staged: `
    SELECT d.tenant_id AS organization, d.id::text AS record,
           coalesce(d.completed_at, d.processed_at, d.updated_at, d.created_at) AS since
      FROM public.donations AS d
     WHERE d.status = 'completed'
       AND d.intake_format = 'line_based'
       AND coalesce(d.completed_at, d.processed_at, d.updated_at, d.created_at, '-infinity')
           < statement_timestamp() - interval '30 minutes'
       AND NOT EXISTS (SELECT FROM public.staged_gifts AS s WHERE s.tenant_id = d.tenant_id AND s.donation_id = d.id)
       AND NOT EXISTS (SELECT FROM public.posted_gifts AS p WHERE p.tenant_id = d.tenant_id AND p.donation_id = d.id)`,
  refund_uncertain: `
    SELECT o.tenant_id AS organization, o.id::text AS record, coalesce(o.parked_at, o.first_sent_at, o.created_at) AS since
      FROM public.donation_saga_outbox AS o
     WHERE o.kind = 'provider_request' AND o.request_kind = 'refund'
       AND (o.status IN ('parked', 'dead_letter')
         OR (o.status IN ('queued', 'sending', 'retry_wait')
             AND coalesce(o.lease_expires_at, o.next_attempt_at, o.created_at) < ${OVERDUE}))
    UNION ALL
    SELECT a.tenant_id, a.id::text, a.claimed_at
      FROM public.contribution_refund_attempts AS a
     WHERE a.state = 'claimed' AND a.claimed_at < ${OVERDUE}
    UNION ALL
    SELECT c.tenant_id, c.id::text, c.created_at
      FROM public.payment_event_cases AS c
     WHERE c.resolved_at IS NULL AND c.kind IN ('refund_missing_in_core', 'refund_mismatch')`,
  provider_uncertain: `
    SELECT o.tenant_id AS organization, o.id::text AS record, coalesce(o.parked_at, o.first_sent_at, o.created_at) AS since
      FROM public.donation_saga_outbox AS o
     WHERE o.kind = 'provider_request' AND o.request_kind <> 'refund'
       AND (o.status IN ('parked', 'dead_letter')
         OR (o.status IN ('queued', 'sending', 'retry_wait')
             AND coalesce(o.lease_expires_at, o.next_attempt_at, o.created_at) < ${OVERDUE}
             AND (o.request_kind <> 'create_payment' OR o.first_sent_at IS NOT NULL
               OR EXISTS (SELECT FROM public.tenants AS t WHERE t.id = o.tenant_id AND t.status = 'active'))))
    UNION ALL
    SELECT r.tenant_id, r.id::text, coalesce(r.parked_at, r.sent_at, r.created_at)
      FROM public.recurring_provider_ops AS r
     WHERE r.status IN ('parked', 'dead_letter')
        OR (r.status IN ('queued', 'retry_wait') AND r.next_at < ${OVERDUE})
        OR (r.status = 'linked' AND r.request_kind = 'pause_collection' AND r.next_at < ${OVERDUE})
        OR (r.status = 'sending' AND coalesce(r.lease_at, r.next_at) < ${OVERDUE})
    UNION ALL
    SELECT c.tenant_id, c.id::text, c.created_at
      FROM public.payment_event_cases AS c
     WHERE c.resolved_at IS NULL AND c.kind NOT IN ('refund_missing_in_core', 'refund_mismatch')`,
  payment_events_stuck: `
    SELECT e.tenant_id AS organization, e.id::text AS record, e.received_at AS since
      FROM public.stripe_connect_events AS e
     WHERE (e.processing_status = 'dead_letter'
            AND e.processing_outcome ->> 'outcome' IS DISTINCT FROM 'operation_contradiction')
        OR (e.processing_status = 'received' AND e.received_at < ${OVERDUE})
        OR (e.processing_status IN ('failed', 'processing')
            AND coalesce(e.lease_expires_at, e.next_attempt_at, e.received_at) < ${OVERDUE})
        OR (e.processing_status = 'deferred'
            AND (e.process_attempts >= e.max_attempts
              OR private.provider_message_stopped(e)
              OR coalesce(e.next_attempt_at, e.received_at) < statement_timestamp() - interval '1 day'))`,
  mail_uncertain: `
    SELECT m.tenant_id AS organization, m.id::text AS record, coalesce(m.claimed_at, m.requested_at) AS since
      FROM public.email_send_logs AS m
     WHERE m.status = 'unknown'`,
  jobs_overdue: `
    SELECT w.tenant_id AS organization, w.id::text AS record, w.created_at AS since
      FROM public.workflow_dispatch_requests AS w
     WHERE (w.status IN ('pending', 'failed') AND coalesce(w.next_attempt_at, w.created_at) < ${OVERDUE})
        OR (w.status = 'processing' AND coalesce(w.lease_expires_at, w.updated_at) < ${OVERDUE})
        OR (w.status = 'dispatched' AND w.lease_expires_at < ${OVERDUE})
    UNION ALL
    SELECT b.tenant_id, b.id::text, b.created_at
      FROM private.import_batches AS b
      JOIN public.tenants AS t ON t.id = b.tenant_id AND t.status = 'active'
     WHERE b.state IN ('validating', 'committing', 'reversing') AND NOT b.held
       AND coalesce(greatest(b.lease_until, b.next_at), b.created_at) < ${OVERDUE}
    UNION ALL
    SELECT m.tenant_id, m.id::text, coalesce(m.claimed_at, m.requested_at)
      FROM public.email_send_logs AS m
      LEFT JOIN private.mail_frozen_messages AS z ON z.tenant_id = m.tenant_id AND z.send_log_id = m.id
     WHERE (m.status = 'submitting'
            AND coalesce(m.claimed_at, m.requested_at)
                + coalesce(z.retry_delay_ms, 0) * interval '1 millisecond' < ${OVERDUE})
        OR (m.status = 'pending' AND z.sealed IS NOT NULL AND m.requested_at < ${OVERDUE})
    UNION ALL
    SELECT b.tenant_id, b.id::text, b.updated_at
      FROM public.pdf_template_batches AS b
     WHERE b.status IN ('queued', 'running') AND b.updated_at < ${OVERDUE}
       AND NOT EXISTS (SELECT FROM public.pdf_template_batch_jobs AS j
                        WHERE j.tenant_id = b.tenant_id AND j.batch_id = b.id AND j.updated_at >= ${OVERDUE})
    UNION ALL
    ${receiptFiles(`
             (r.status = 'rendering' OR (r.status = 'pending' AND r.pending_reason = 'awaiting_render'))
         AND greatest(r.updated_at, r.next_attempt_at) < ${OVERDUE}`)}
    UNION ALL
    ${RECEIPTS_WITHOUT_FILE}
    UNION ALL
    SELECT a.tenant_id, a.id::text, a.last_read_at
      FROM private.settlement_accounts AS a
     WHERE a.last_read_at < statement_timestamp() - interval '1 day' AND ${SETTLEMENT_IS_READ}
    UNION ALL
    SELECT r.tenant_id, r.file_id::text, r.queued_at
      FROM private.file_removals AS r
     WHERE greatest(r.next_at, r.lease_until) < ${OVERDUE}
    UNION ALL
    SELECT g.tenant_id, g.posted_gift_id::text, g.first_seen
      FROM private.field_account_gift_work AS g
     WHERE g.next_attempt < ${OVERDUE}
    UNION ALL
    SELECT NULL, p.id::text, p.started_at
      FROM public.media_purge_runs AS p
     WHERE p.status = 'running' AND p.expires_at < ${OVERDUE}`,
  jobs_failed: `
    SELECT w.tenant_id AS organization, w.id::text AS record, coalesce(w.dead_letter_at, w.updated_at) AS since
      FROM public.workflow_dispatch_requests AS w
     WHERE w.status = 'dead_letter'
    UNION ALL
    SELECT b.tenant_id, b.id::text, b.updated_at
      FROM public.pdf_template_batches AS b
     WHERE b.status = 'failed'
    UNION ALL
    ${receiptFiles("r.status = 'pending' AND r.pending_reason IN ('render_failed', 'template_unknown')")}
    UNION ALL
    SELECT NULL, last.id::text, last.started_at
      FROM (SELECT p.id, p.status, p.started_at FROM public.media_purge_runs AS p
             WHERE p.status <> 'running' ORDER BY p.started_at DESC, p.id DESC LIMIT 1) AS last
     WHERE last.status = 'failed'
    UNION ALL
    SELECT a.tenant_id, a.id::text, a.last_failure_at
      FROM private.settlement_accounts AS a
     WHERE a.last_failure_at > coalesce(a.last_complete_pass_at, '-infinity')
       AND coalesce(a.last_complete_pass_at, '-infinity') < statement_timestamp() - interval '1 day'
       AND ${SETTLEMENT_IS_READ}`,
  publication_failed: `
    SELECT i.tenant_id AS organization, i.id::text AS record, i.created_at AS since
      FROM public.publish_intents AS i
     WHERE i.status = 'pending' AND i.expires_at < statement_timestamp() - interval '15 minutes'
       AND NOT EXISTS (
         SELECT FROM public.publish_intents AS later
          WHERE later.tenant_id = i.tenant_id AND later.site_id = i.site_id AND later.locale = i.locale
            AND later.status = 'fulfilled' AND later.fulfilled_at > i.created_at
            AND (i.page_doc_id IS NULL OR later.page_doc_id = i.page_doc_id)
            AND (i.navigation_doc_id IS NULL OR later.navigation_doc_id = i.navigation_doc_id))`,
  journal_unwritten: `
    SELECT j.organization_id AS organization, j.record_id::text AS record, j.recorded_at AS since
      FROM private.outside_journal_records AS j
     WHERE j."position" IS NULL AND j.recorded_at < statement_timestamp() - interval '1 hour'`,
} as const;

export type DatabaseCheck = keyof typeof QUERIES;

export const isDatabaseCheck = (value: string): value is DatabaseCheck =>
  Object.hasOwn(QUERIES, value);

export const DATABASE_CHECKS = Object.keys(QUERIES).filter(isDatabaseCheck);

export interface Heads {
  expected: string | null;
  applied: string | null;
}

export interface AlertDatabase {
  summary: (
    check: DatabaseCheck,
    settled: readonly string[],
  ) => Promise<{ count: number; organizations: number; since: Date | null }>;
  records: (
    check: DatabaseCheck,
    settled: readonly string[],
  ) => Promise<
    { organization: string | null; record: string; since: Date | null }[]
  >;
  heads: () => Promise<{ supabase: Heads; payload: Heads }>;
  close: () => Promise<void>;
}

const unsettled = (check: DatabaseCheck) =>
  `SELECT * FROM (${QUERIES[check]}) AS found WHERE found.record <> ALL ($1::text[])`;

const count = z.coerce.number().int().nonnegative();
const moment = z.date().nullable();

const LISTED = 50;

export async function connectAlertDatabase(
  databaseUrl: string,
): Promise<AlertDatabase> {
  const db = new Client({
    connectionString: databaseUrl,
    connectionTimeoutMillis: 10_000,
    query_timeout: 30_000,
    application_name: "operational-alerts",
  });

  db.on("error", () => undefined);
  await db.connect();

  const read = async <T,>(
    row: z.ZodType<T>,
    sql: string,
    values: unknown[] = [],
  ) => z.array(row).parse((await db.query(sql, values)).rows);

  const one = async <T,>(
    row: z.ZodType<T>,
    sql: string,
    values: unknown[] = [],
  ) => z.tuple([row]).parse(await read(row, sql, values))[0];

  try {
    await db.query(
      `SET default_transaction_read_only = on; SET statement_timeout = '20s';
       SET lock_timeout = '2s'; SET search_path = pg_catalog`,
    );

    const { sees_all: seesAll } = await one(
      z.object({ sees_all: z.boolean() }),
      `SELECT rolsuper OR rolbypassrls AS sees_all FROM pg_roles WHERE rolname = current_user`,
    );

    if (!seesAll) {
      throw new Error("The database login can't read every record.");
    }
  } catch (error) {
    await db.end().catch(() => undefined);
    throw error;
  }

  return {
    summary: (check, settled) =>
      one(
        z.object({ count, organizations: count, since: moment }),
        `SELECT count(*) AS count, count(DISTINCT organization) AS organizations,
                min(since) FILTER (WHERE isfinite(since)) AS since
           FROM (${unsettled(check)}) AS open`,
        [settled],
      ),
    records: (check, settled) =>
      read(
        z.object({
          organization: z.string().nullable(),
          record: z.string(),
          since: moment,
        }),
        `SELECT organization, record, CASE WHEN isfinite(since) THEN since END AS since
           FROM (${unsettled(check)}) AS open ORDER BY open.since, record LIMIT ${LISTED}`,
        [settled],
      ),
    async heads() {
      const head = z.string().nullable();

      const { health } = await one(
        z.object({
          health: z.object({
            expected_heads: z.object({
              supabase: head.default(null),
              payload: head.default(null),
            }),
            applied_heads: z.object({ supabase: head }),
          }),
        }),
        "SELECT public.platform_health() AS health",
      );

      const { present } = await one(
        z.object({ present: z.boolean() }),
        "SELECT to_regclass('cms.payload_migrations') IS NOT NULL AS present",
      );

      const payload = present
        ? await one(
            z.object({ applied: head }),
            `SELECT max(name COLLATE "C") AS applied FROM cms.payload_migrations WHERE batch >= 0`,
          )
        : { applied: null };

      return {
        supabase: {
          expected: health.expected_heads.supabase,
          applied: health.applied_heads.supabase,
        },
        payload: {
          expected: health.expected_heads.payload,
          applied: payload.applied,
        },
      };
    },
    close: () => db.end(),
  };
}
