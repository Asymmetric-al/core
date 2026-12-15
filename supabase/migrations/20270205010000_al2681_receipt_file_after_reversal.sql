-- EXPAND-EXCEPTION: The revokes restate existing exclusions. PUBLIC, anon, authenticated, service_role and tenant_guard lack EXECUTE on private.gift_receipt_files_seed(); PUBLIC, anon, authenticated and tenant_guard lack EXECUTE on public.gift_receipt_file_claim(integer), public.gift_receipt_file_finish(uuid,uuid,text,bigint) and public.gift_receipt_file_hold(), and the same transaction restates each one's service_role grant. Signatures, owners and grants stay unchanged for the running release, and the claim overload is new. issue=AL-2681
-- AL-2681 / AL-2671: the receipt file for a gift whose money went back. The
-- file worker renders only the file the one current-receipt decision admits,
-- on the template that follows the facts version, with frozen proof of an
-- earlier delivery. Nothing is mailed: no mail row is read for sending,
-- opened, claimed or sent here.
--
-- What changes:
-- - private.receipt_file_template(facts_version): 1 for version 1, 2 above it.
--   Immutable. A version-1 file stays on template 1, so the previous worker
--   still renders every first receipt.
-- - private.receipt_prior_delivery_event(tenant, facts): the id of an
--   email.delivered event, with no failed, bounced, suppressed or complained
--   event for the same message, of a purpose 'receipt' log of the same staged
--   gift whose recipient is the facts' donor and whose metadata pins a facts
--   row of the same posted gift, same donor, lower version (across a void too).
-- - private.receipt_file_admitted(row): the one rule for "this file is the
--   current one": the row's template is receipt_file_template(version), the
--   facts are not a void, and private.current_receipt_source answers current
--   for exactly these facts, or answers unsafe_projection while these facts are
--   the newest facts of that gift in the row's organization. The second branch
--   keeps today's file for a first receipt whose worker is not published: the
--   claim hands out the publication-safe worker label as it does today, and no
--   label task, mail or decision change is made here. Nothing else is admitted
--   (pending_reissue, inconsistent, withdrawn, out of scope or none).
-- - Seed trigger (replaced whole): no row for a void; the template follows the
--   version. It does not call the decision: at trigger time the stage and the
--   donation have not moved yet.
-- - public.gift_receipt_file_claim(p_limit, p_max_template) (new overload):
--   today's claim with the repair seeding a non-void head's own template only
--   where that head has neither that row nor a ready row; the pick admitting
--   only admitted rows up to p_max_template; template-2 evidence frozen once,
--   at the first claim, in the same UPDATE that sets the claim token; and
--   replaces_prior (boolean) in the JSON of a template-2 row only.
-- - public.gift_receipt_file_claim(p_limit) (replaced whole): the previous
--   worker's call, now claim(p_limit, 1).
-- - finish and hold: each is written out whole, behind a guard that refuses
--   the file unless today's fragment occurs exactly once, and a check after the
--   replace that the new definition is byte for byte today's definition with
--   that fragment replaced. Both now ask receipt_file_admitted instead of their
--   own two tests; owner, SECURITY DEFINER and grants are unchanged. (They are
--   not built by EXECUTE of the replaced text: the lock check cannot read a
--   dynamic statement that names public.gift_receipt_facts.)
--
-- Bounded cost of rows that are never admitted (a head whose ledger disagrees,
-- a withdrawn head, an out-of-scope head): the pick reads at most p_limit + 64
-- candidates per call and asks the decision once for each, cheap tests first.
-- A candidate refused by the decision is deferred with next_attempt_at =
-- now() + 30 minutes (the fail cooldown's column and length).
--
-- Order of the pick (both claims): rows never deferred first, then rows by the
-- time their deferral ends, oldest first (next_attempt_at NULLS FIRST), then
-- created_at and id. Before, eligible rows were taken by created_at and id
-- alone; now a row whose render failed or whose decision refused it, once its
-- cooldown has passed, comes after every eligible row that was never deferred,
-- so a block of rows refused once does not stand again in front of a row
-- that was never asked.
--
-- Bound: let a be the never-admitted and b the admitted eligible rows that sort
-- ahead of an admitted row R, with no posting and no other worker in between.
-- A call that does not reach R either returns p_limit admitted rows from ahead
-- of it or reads its whole p_limit + 64 window with fewer than p_limit
-- admitted, so it defers at least 65 refused rows. R is therefore returned by
-- call floor(a / 65) + floor(b / p_limit) + 1 at the latest. For a row never
-- deferred only never-deferred rows sort ahead of it: with p_limit 1 and 70
-- refused rows older than it, the second call returns it. A row that becomes
-- admitted after a deferral is eligible again 30 minutes after it was refused;
-- from then the same count holds over the eligible rows that sort ahead of it
-- (the never-deferred rows and the rows whose deferral ended earlier).
--
-- Where the strict rule withholds more than before: a head whose ledger
-- disagrees with its receipt facts (decision 'inconsistent') gets no file, where
-- it got one before. Run docs/ops/release-job.md's receipt-file census first.
--
-- Old files: a ready template-1 file of a version-2-or-later head is kept as it
-- is; neither this file nor the claim's repair gives it a template-2 sibling.
-- A template-1 row of a void or later version that is pending is never claimed
-- again; one in flight at the migration gets stale_claim at finish, its object
-- untouched.
--
-- Previous release against this SQL: its worker calls hold() (marks admitted
-- waiting rows, as before) and claim(1) (template-1 rows of current version-1
-- heads only, today's JSON keys); files for versions 2 and later wait pending
-- until this release deploys. Readers are unchanged.
--
-- Locks (one transaction, lock_timeout 5s, as 20270186010000 does):
-- - ALTER TABLE ... ADD COLUMN (two nullable columns, no default): ACCESS
--   EXCLUSIVE on public.gift_receipt_files, metadata only, no rewrite.
-- - ADD CONSTRAINT ... CHECK NOT VALID: ACCESS EXCLUSIVE, no scan.
-- - VALIDATE CONSTRAINT: SHARE UPDATE EXCLUSIVE alone, but in this transaction
--   the ACCESS EXCLUSIVE lock of the first statement is still held, so the
--   validating scan of the file table runs under it. public.gift_receipt_files
--   is not one of the large tables of scripts/lib/migration-locks.mjs (one row
--   per facts version). A posting during the scan waits at most the seed
--   trigger's own 1s lock timeout, then skips the row with a WARNING; the next
--   claim's repair seeds it.
-- - CREATE FUNCTION / CREATE OR REPLACE FUNCTION and the grants: catalog locks
--   only.
--
-- Down: run rollback_20270205010000_al2681_receipt_file_after_reversal.sql,
-- after rolling the application back first. It drops the evidence check
-- gift_receipt_files_prior_delivery_check (so re-applying this migration can
-- add and validate it cleanly), keeps the two columns and every row, and adds
-- AND r.template_version = 1 to the restored claim's picked query. The
-- previous worker therefore renders template-1 files only and leaves pending
-- and recoverable stale rendering template-2 rows untouched (never parking
-- them as template_unknown or leaving them rendering without evidence), so
-- template-1 rows behind them are never blocked and re-applying this
-- migration claims those template-2 rows with no hand repair. The restored
-- claim's give-up UPDATE is unchanged: a stale rendering template-2 row that
-- already exhausted its retry budget moves to pending/render_failed while
-- keeping its frozen check time, which the re-applied check accepts.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.gift_receipt_files
  ADD COLUMN IF NOT EXISTS prior_delivery_event_id uuid,
  ADD COLUMN IF NOT EXISTS prior_delivery_checked_at timestamptz;

ALTER TABLE public.gift_receipt_files
  ADD CONSTRAINT gift_receipt_files_prior_delivery_check CHECK (
    (prior_delivery_event_id IS NULL OR prior_delivery_checked_at IS NOT NULL)
    AND (template_version < 2 OR status = 'pending' OR prior_delivery_checked_at IS NOT NULL)
  ) NOT VALID;

ALTER TABLE public.gift_receipt_files
  VALIDATE CONSTRAINT gift_receipt_files_prior_delivery_check;

CREATE FUNCTION private.receipt_file_template(p_facts_version integer)
RETURNS integer
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT CASE WHEN p_facts_version > 1 THEN 2 ELSE 1 END
$$;

ALTER FUNCTION private.receipt_file_template(integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.receipt_file_template(integer)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.receipt_prior_delivery_event(p_tenant uuid, p_facts uuid)
RETURNS uuid
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT e.id
    FROM public.gift_receipt_facts AS f
    JOIN public.posted_gifts AS g
      ON (g.tenant_id, g.id) = (f.tenant_id, f.posted_gift_id)
    JOIN public.gift_receipt_facts AS p
      ON (p.tenant_id, p.posted_gift_id) = (f.tenant_id, f.posted_gift_id)
     AND p.facts_version < f.facts_version
     AND p.donor_id = f.donor_id
    JOIN public.email_send_logs AS l
      ON l.tenant_id = f.tenant_id
     AND l.purpose = 'receipt'
     AND l.source_kind = 'staged_gift'
     AND l.source_id = g.staged_gift_id
     AND l.staged_gift_id = g.staged_gift_id
     AND l.recipient_kind = 'donor'
     AND l.recipient_id = f.donor_id
     AND l.resend_message_id IS NOT NULL
     AND l.metadata ->> 'receipt_facts_id' = p.id::text
    JOIN public.email_events AS e
      ON (e.tenant_id, e.resend_message_id) = (l.tenant_id, l.resend_message_id)
     AND e.event_type = 'email.delivered'
   WHERE (f.tenant_id, f.id) = (p_tenant, p_facts)
     AND NOT EXISTS (
           SELECT 1
             FROM public.email_events AS x
            WHERE (x.tenant_id, x.resend_message_id) = (e.tenant_id, e.resend_message_id)
              AND x.event_type IN ('email.failed', 'email.bounced', 'email.suppressed', 'email.complained')
         )
   ORDER BY e.occurred_at, e.id
   LIMIT 1
$$;

ALTER FUNCTION private.receipt_prior_delivery_event(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.receipt_prior_delivery_event(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.receipt_file_admitted(r public.gift_receipt_files)
RETURNS boolean
LANGUAGE plpgsql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_facts public.gift_receipt_facts%ROWTYPE;
  v_source record;
BEGIN
  SELECT f.* INTO v_facts
    FROM public.gift_receipt_facts AS f
   WHERE (f.tenant_id, f.id) = (r.tenant_id, r.facts_id);

  IF NOT FOUND
     OR v_facts.fact_reason = 'void'
     OR r.template_version IS DISTINCT FROM private.receipt_file_template(v_facts.facts_version) THEN
    RETURN false;
  END IF;

  SELECT s.decision, s.facts_id INTO v_source
    FROM private.current_receipt_source(r.tenant_id, v_facts.posted_gift_id) AS s;

  RETURN (v_source.decision = 'current' AND v_source.facts_id = r.facts_id)
      OR (
           v_source.decision = 'unsafe_projection'
           AND NOT EXISTS (
                 SELECT 1
                   FROM public.gift_receipt_facts AS n
                  WHERE n.tenant_id = r.tenant_id
                    AND n.posted_gift_id = v_facts.posted_gift_id
                    AND n.facts_version > v_facts.facts_version
               )
         );
END;
$$;

ALTER FUNCTION private.receipt_file_admitted(public.gift_receipt_files) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.receipt_file_admitted(public.gift_receipt_files)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE OR REPLACE FUNCTION private.gift_receipt_files_seed()
RETURNS trigger
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER
SET search_path = ''
SET lock_timeout = '1s'
AS $$
BEGIN
  IF NEW.fact_reason = 'void' THEN
    RETURN NULL;
  END IF;

  BEGIN
    INSERT INTO public.gift_receipt_files (tenant_id, facts_id, template_version)
    VALUES (NEW.tenant_id, NEW.id, private.receipt_file_template(NEW.facts_version))
    ON CONFLICT ON CONSTRAINT gift_receipt_files_facts_template_key DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'gift_receipt_files_seed skipped facts row % (%): the next claim seeds it', NEW.id, SQLSTATE;
  END;
  RETURN NULL;
END;
$$;

ALTER FUNCTION private.gift_receipt_files_seed() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.gift_receipt_files_seed()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION public.gift_receipt_file_claim(p_limit integer, p_max_template integer)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_rows JSONB;
  v_row public.gift_receipt_files%ROWTYPE;
  v_ids UUID[] := '{}';
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 25 THEN
    RAISE EXCEPTION 'gift_receipt_file_claim: p_limit must be between 1 and 25'
      USING ERRCODE = '22023';
  END IF;

  IF p_max_template IS NULL OR p_max_template < 1 OR p_max_template > 2 THEN
    RAISE EXCEPTION 'gift_receipt_file_claim: p_max_template must be 1 or 2'
      USING ERRCODE = '22023';
  END IF;

  PERFORM private.process_receipt_reissues(p_limit);

  INSERT INTO public.gift_receipt_files (tenant_id, facts_id, template_version)
  SELECT f.tenant_id, f.id, private.receipt_file_template(f.facts_version)
    FROM public.gift_receipt_facts AS f
   WHERE f.fact_reason <> 'void'
     AND NOT EXISTS (
           SELECT 1
             FROM public.gift_receipt_files AS r
            WHERE r.tenant_id = f.tenant_id
              AND r.facts_id = f.id
              AND (r.status = 'ready'
                   OR r.template_version = private.receipt_file_template(f.facts_version))
         )
     AND NOT EXISTS (
           SELECT 1
             FROM public.gift_receipt_facts AS n
            WHERE n.tenant_id = f.tenant_id
              AND n.posted_gift_id = f.posted_gift_id
              AND n.facts_version > f.facts_version
         )
   ORDER BY f.created_at, f.id
   LIMIT 200
  ON CONFLICT ON CONSTRAINT gift_receipt_files_facts_template_key DO NOTHING;

  UPDATE public.gift_receipt_files AS r
     SET status = 'pending',
         pending_reason = 'render_failed',
         claim_token = NULL,
         claimed_at = NULL,
         updated_at = pg_catalog.now()
   WHERE r.status = 'rendering'
     AND r.claimed_at < pg_catalog.now() - INTERVAL '10 minutes'
     AND r.attempts >= 3
     AND (
           r.attempts >= 6
           OR NOT EXISTS (
                SELECT 1
                  FROM storage.objects AS o
                 WHERE o.bucket_id = 'gift-files'
                   AND o.name = r.storage_key
              )
         );

  FOR v_row IN
    SELECT r.*
      FROM public.gift_receipt_files AS r
      JOIN public.gift_receipt_facts AS f
        ON f.tenant_id = r.tenant_id
       AND f.id = r.facts_id
     WHERE r.status <> 'ready'
       AND f.fact_reason <> 'void'
       AND r.template_version = private.receipt_file_template(f.facts_version)
       AND r.template_version <= p_max_template
       AND NOT EXISTS (SELECT 1 FROM private.receipt_reissues q
                        WHERE q.tenant_id=f.tenant_id AND q.previous_facts_id=f.id)
       AND (r.next_attempt_at IS NULL OR r.next_attempt_at <= pg_catalog.clock_timestamp())
       AND (
             r.status = 'pending'
             OR r.claimed_at < pg_catalog.now() - INTERVAL '10 minutes'
           )
       AND (
             (
               r.attempts < 3
               AND (
                     r.status = 'rendering'
                     OR r.pending_reason IN ('awaiting_render', 'renderer_not_configured')
                   )
             )
             OR (
                  r.status = 'rendering'
                  AND r.attempts < 6
                  AND EXISTS (
                        SELECT 1
                          FROM storage.objects AS o
                         WHERE o.bucket_id = 'gift-files'
                           AND o.name = r.storage_key
                      )
                )
           )
       AND NOT EXISTS (
             SELECT 1
               FROM public.gift_receipt_facts AS n
              WHERE n.tenant_id = f.tenant_id
                AND n.posted_gift_id = f.posted_gift_id
                AND n.facts_version > f.facts_version
           )
     ORDER BY r.next_attempt_at NULLS FIRST, r.created_at, r.id
     LIMIT p_limit + 64
     FOR UPDATE OF r SKIP LOCKED
  LOOP
    EXIT WHEN pg_catalog.cardinality(v_ids) >= p_limit;

    IF private.receipt_file_admitted(v_row) THEN
      v_ids := v_ids || v_row.id;
    ELSE
      UPDATE public.gift_receipt_files AS r
         SET next_attempt_at = pg_catalog.now() + INTERVAL '30 minutes',
             updated_at = pg_catalog.now()
       WHERE r.id = v_row.id;
    END IF;
  END LOOP;

  WITH claimed AS (
    UPDATE public.gift_receipt_files AS r
       SET status = 'rendering',
           pending_reason = NULL,
           claim_token = pg_catalog.gen_random_uuid(),
           claimed_at = pg_catalog.now(),
           attempts = r.attempts + 1,
           updated_at = pg_catalog.now(),
           prior_delivery_event_id = CASE
             WHEN r.template_version >= 2 AND r.prior_delivery_checked_at IS NULL
               THEN private.receipt_prior_delivery_event(r.tenant_id, r.facts_id)
             ELSE r.prior_delivery_event_id
           END,
           prior_delivery_checked_at = CASE
             WHEN r.template_version >= 2 AND r.prior_delivery_checked_at IS NULL
               THEN pg_catalog.clock_timestamp()
             ELSE r.prior_delivery_checked_at
           END
     WHERE r.id = ANY (v_ids)
    RETURNING r.id, r.tenant_id, r.facts_id, r.template_version, r.storage_key,
              r.claim_token, r.attempts, r.created_at, r.prior_delivery_event_id
  )
  SELECT COALESCE(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'id', c.id,
               'tenant_id', c.tenant_id,
               'template_version', c.template_version,
               'storage_key', c.storage_key,
               'claim_token', c.claim_token,
               'attempt', c.attempts,
               'stored', EXISTS (
                 SELECT 1
                   FROM storage.objects AS o
                  WHERE o.bucket_id = 'gift-files'
                    AND o.name = c.storage_key
               ),
               'facts', pg_catalog.jsonb_build_object(
                 'receipt_number', f.receipt_number,
                 'facts_version', f.facts_version,
                 'fact_reason', f.fact_reason,
                 'donor_legal_name', f.donor_legal_name,
                 'donor_address', f.donor_address,
                 'issuer_legal_name', f.issuer_legal_name,
                 'issuer_country_code', f.issuer_country_code,
                 'issuer_tax_id', f.issuer_tax_id,
                 'currency', f.currency,
                 'gift_date', f.gift_date,
                 'total_amount_cents', f.total_amount_cents,
                 'tax_deductible_amount_cents', f.tax_deductible_amount_cents,
                 'issued_at', f.issued_at
               ),
               'lines', (
                 SELECT COALESCE(
                          pg_catalog.jsonb_agg(
                            pg_catalog.jsonb_build_object(
                              'line_number', (e.line ->> 'line_number')::INTEGER,
                              'amount_cents', (e.line ->> 'amount_cents')::BIGINT,
                              'kind', CASE
                                        WHEN e.line ->> 'missionary_id' IS NOT NULL
                                          OR fd.missionary_id IS NOT NULL THEN 'worker'
                                        WHEN COALESCE((e.line ->> 'is_fee_cover')::BOOLEAN, false) THEN 'fee'
                                        ELSE 'organization'
                                      END,
                              'name', CASE
                                        WHEN e.line ->> 'missionary_id' IS NOT NULL
                                          THEN private.receipt_worker_label(c.tenant_id,(e.line ->> 'missionary_id')::uuid,e.line ->> 'label')
                                        WHEN fd.missionary_id IS NOT NULL
                                          THEN private.worker_published_name(c.tenant_id, fd.missionary_id)
                                        ELSE e.line ->> 'label'
                                      END,
                              'restriction_class', CASE
                                                     WHEN e.line ->> 'missionary_id' IS NOT NULL
                                                       OR fd.missionary_id IS NOT NULL
                                                       OR COALESCE((e.line ->> 'is_fee_cover')::BOOLEAN, false) THEN NULL
                                                     WHEN e.line ? 'restriction_class' THEN e.line ->> 'restriction_class'
                                                     WHEN fd.fund_kind = 'organization' THEN fd.restriction_class
                                                     ELSE NULL
                                                   END
                            )
                            ORDER BY (e.line ->> 'line_number')::INTEGER
                          ),
                          '[]'::JSONB
                        )
                   FROM pg_catalog.jsonb_array_elements(f.lines_snapshot) AS e(line)
                   LEFT JOIN public.funds AS fd
                     ON fd.tenant_id = c.tenant_id
                    AND fd.id = NULLIF(e.line ->> 'fund_id', '')::UUID
               )
             ) || CASE
                    WHEN c.template_version >= 2
                      THEN pg_catalog.jsonb_build_object('replaces_prior', c.prior_delivery_event_id IS NOT NULL)
                    ELSE '{}'::JSONB
                  END
             ORDER BY c.created_at, c.id
           ),
           '[]'::JSONB
         )
    INTO v_rows
    FROM claimed AS c
    JOIN public.gift_receipt_facts AS f
      ON f.tenant_id = c.tenant_id
     AND f.id = c.facts_id;

  RETURN pg_catalog.jsonb_build_object('rows', v_rows);
END;
$$;

ALTER FUNCTION public.gift_receipt_file_claim(integer, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.gift_receipt_file_claim(integer, integer)
  FROM PUBLIC, anon, authenticated, tenant_guard;
GRANT EXECUTE ON FUNCTION public.gift_receipt_file_claim(integer, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.gift_receipt_file_claim(p_limit integer)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  RETURN public.gift_receipt_file_claim(p_limit, 1);
END;
$$;

ALTER FUNCTION public.gift_receipt_file_claim(integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.gift_receipt_file_claim(integer)
  FROM PUBLIC, anon, authenticated, tenant_guard;
GRANT EXECUTE ON FUNCTION public.gift_receipt_file_claim(integer) TO service_role;

DO $guard$
DECLARE
  source text := pg_catalog.pg_get_functiondef('public.gift_receipt_file_finish(uuid,uuid,text,bigint)'::regprocedure);
  before_text constant text := $old$  IF EXISTS (SELECT 1 FROM private.receipt_reissues q
             WHERE q.tenant_id=v_row.tenant_id AND q.previous_facts_id=v_row.facts_id)
     OR EXISTS (SELECT 1 FROM public.gift_receipt_facts f JOIN public.gift_receipt_facts n
                 ON (n.tenant_id,n.posted_gift_id)=(f.tenant_id,f.posted_gift_id) AND n.facts_version>f.facts_version
                WHERE f.id=v_row.facts_id AND f.tenant_id=v_row.tenant_id) THEN
    RETURN pg_catalog.jsonb_build_object('outcome','stale_claim');
  END IF;$old$;
  after_text constant text := $new$  IF NOT private.receipt_file_admitted(v_row) THEN
    RETURN pg_catalog.jsonb_build_object('outcome','stale_claim');
  END IF;$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of public.gift_receipt_file_finish(uuid,uuid,text,bigint)';
  END IF;
  PERFORM pg_catalog.set_config('al2681.finish_expected', pg_catalog.replace(source, before_text, after_text), true);
END $guard$;

CREATE OR REPLACE FUNCTION public.gift_receipt_file_finish(p_file_id uuid, p_claim_token uuid, p_sha256 text, p_byte_size bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_row public.gift_receipt_files%ROWTYPE;
  v_object_size TEXT;
  v_object_found BOOLEAN;
BEGIN
  IF p_file_id IS NULL OR p_claim_token IS NULL
     OR p_sha256 IS NULL OR p_sha256 !~ '^[0-9a-f]{64}$'
     OR p_byte_size IS NULL OR p_byte_size < 1 THEN
    RAISE EXCEPTION 'gift_receipt_file_finish: invalid input'
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_row
    FROM public.gift_receipt_files AS r
   WHERE r.id = p_file_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  IF NOT private.receipt_file_admitted(v_row) THEN
    RETURN pg_catalog.jsonb_build_object('outcome','stale_claim');
  END IF;
  IF v_row.status = 'ready' THEN
    IF v_row.sha256 = p_sha256 AND v_row.byte_size = p_byte_size THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'already_ready');
    END IF;
    RAISE EXCEPTION 'gift_receipt_file_hash_conflict'
      USING ERRCODE = '23514',
            DETAIL = 'A ready receipt file keeps the hash of the bytes first stored.';
  END IF;

  IF v_row.status <> 'rendering' OR v_row.claim_token IS DISTINCT FROM p_claim_token THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale_claim');
  END IF;

  SELECT true, o.metadata ->> 'size'
    INTO v_object_found, v_object_size
    FROM storage.objects AS o
   WHERE o.bucket_id = 'gift-files'
     AND o.name = v_row.storage_key;

  IF v_object_found IS NOT TRUE
     OR v_object_size IS NULL
     OR v_object_size <> p_byte_size::TEXT THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'object_mismatch');
  END IF;

  UPDATE public.gift_receipt_files AS r
     SET status = 'ready',
         pending_reason = NULL,
         claim_token = NULL,
         claimed_at = NULL,
         sha256 = p_sha256,
         byte_size = p_byte_size,
         rendered_at = pg_catalog.now(),
         updated_at = pg_catalog.now()
   WHERE r.id = v_row.id;

  RETURN pg_catalog.jsonb_build_object('outcome', 'ready');
END;
$function$;

DO $verify$
BEGIN
  IF pg_catalog.pg_get_functiondef('public.gift_receipt_file_finish(uuid,uuid,text,bigint)'::regprocedure)
     IS DISTINCT FROM pg_catalog.current_setting('al2681.finish_expected') THEN
    RAISE EXCEPTION 'The new definition of public.gift_receipt_file_finish(uuid,uuid,text,bigint) is not the patched text';
  END IF;
  PERFORM pg_catalog.set_config('al2681.finish_expected', '', true);
END $verify$;

ALTER FUNCTION public.gift_receipt_file_finish(uuid, uuid, text, bigint) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.gift_receipt_file_finish(uuid, uuid, text, bigint)
  FROM PUBLIC, anon, authenticated, tenant_guard;
GRANT EXECUTE ON FUNCTION public.gift_receipt_file_finish(uuid, uuid, text, bigint) TO service_role;

DO $guard$
DECLARE
  source text := pg_catalog.pg_get_functiondef('public.gift_receipt_file_hold()'::regprocedure);
  before_text constant text := $old$     AND NOT EXISTS (
       SELECT 1 FROM private.receipt_reissues q
        WHERE q.previous_facts_id = r.facts_id
     )
     AND NOT EXISTS (
       SELECT 1 FROM public.gift_receipt_facts cur
       JOIN public.gift_receipt_facts newer
         ON (newer.tenant_id, newer.posted_gift_id) = (cur.tenant_id, cur.posted_gift_id)
        AND newer.facts_version > cur.facts_version
        WHERE (cur.tenant_id, cur.id) = (r.tenant_id, r.facts_id)
     );$old$;
  after_text constant text := $new$     AND private.receipt_file_admitted(r);$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of public.gift_receipt_file_hold()';
  END IF;
  PERFORM pg_catalog.set_config('al2681.hold_expected', pg_catalog.replace(source, before_text, after_text), true);
END $guard$;

CREATE OR REPLACE FUNCTION public.gift_receipt_file_hold()
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_held INTEGER;
BEGIN
  PERFORM private.process_receipt_reissues(10);
  UPDATE public.gift_receipt_files AS r
     SET pending_reason = 'renderer_not_configured',
         updated_at = pg_catalog.now()
   WHERE r.status = 'pending'
     AND r.pending_reason = 'awaiting_render'
     AND private.receipt_file_admitted(r);
  GET DIAGNOSTICS v_held = ROW_COUNT;

  RETURN pg_catalog.jsonb_build_object('held', v_held);
END;
$function$;

DO $verify$
BEGIN
  IF pg_catalog.pg_get_functiondef('public.gift_receipt_file_hold()'::regprocedure)
     IS DISTINCT FROM pg_catalog.current_setting('al2681.hold_expected') THEN
    RAISE EXCEPTION 'The new definition of public.gift_receipt_file_hold() is not the patched text';
  END IF;
  PERFORM pg_catalog.set_config('al2681.hold_expected', '', true);
END $verify$;

ALTER FUNCTION public.gift_receipt_file_hold() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.gift_receipt_file_hold()
  FROM PUBLIC, anon, authenticated, tenant_guard;
GRANT EXECUTE ON FUNCTION public.gift_receipt_file_hold() TO service_role;

COMMIT;
