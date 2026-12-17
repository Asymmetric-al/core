-- EXPAND-EXCEPTION: The revokes restate default exclusions on six functions this file creates. PUBLIC, anon, authenticated, service_role and tenant_guard lack EXECUTE on the three private functions; the three authz functions are granted to service_role and tenant_guard in the same transaction. The eight replaced functions keep their signatures, owners and grants, so the running release keeps working. issue=AL-2681
-- AL-2681 / AL-2671: open, claim and dispose of a queued receipt mail against
-- its exact current version. The release hold stays closed: the producers
-- still write every new target as held, and nothing here releases one.
--
-- private.receipt_target_admission(tenant, facts): for one facts version, its
-- gift, staged gift and the staged gift's donor, whether it is the gift's head,
-- whether the head is a void, the current receipt source decision, and, only
-- when the version is current, its admitted ready file (id, template, digest).
--
-- private.due_receipt_targets(limit), read by public.mail_delivery_sweep as the
-- new key targets (the old worker drops an unknown key): first it closes, with
-- SKIP LOCKED, mail-only rows not yet linked to a delivery whose facts are no
-- longer the head, as not_due when the head is a void and superseded otherwise;
-- then it lists released rows (no disposition, due now) whose facts are current
-- with an admitted ready file, with the exact pins. Listing changes nothing. A
-- held row is never listed.
--
-- private.due_receipt_reissues: a label row whose successor already has a
-- waiting label request is left alone (neither listed nor marked), so the next
-- label reissue still inherits its unsent first or money reason, also when that
-- request commits after the page is read. A finished label row whose successor
-- a newer fact overtook is closed as ineligible. A label row that carries a
-- first or money reason follows the target rules instead of the gift's
-- history: it is listed while its successor is the current head with an
-- admitted ready file, and otherwise left for a later sweep. A money receipt
-- stays owed after an earlier delivery; a first receipt does not, so a first
-- reason still parks for staff once a receipt went out and waits while one is
-- in flight.
--
-- private.register_reissued_receipt_delivery opens such a row under the gift
-- lock only while that holds, the recipient is the gift's donor and, for a
-- first reason, no receipt went out or is in flight; a label row
-- with the label or source_correction reason keeps every earlier check.
--
-- A log with metadata receipt_target opens a target (trigger open_receipt_target,
-- private.register_receipt_target_delivery): under the gift lock it refuses
-- (40001) unless the row is a released mail-only target, the key is
-- receipt-reissue/<facts>, the recipient is the gift's donor, the version is
-- current with an admitted ready file and the pins receipt_facts_id,
-- receipt_facts_version, receipt_file_id, receipt_template_version and
-- receipt_sha256 match it; then it links the log as the row's primary delivery
-- and marks the row opened. private.check_reissued_receipt_open refuses a plain
-- send of a version a released or opened target owns
-- (receipt_delivery_requires_review); a held target still lets it through.
--
-- public.mail_delivery_claim, for a target log only, replaces the refund, legacy
-- adjustment and history checks with authz.receipt_target_withhold under the
-- gift lock and a share lock on the version's file rows, so a restriction that
-- holds the file commits first and is seen: receipt_proof_failed when the link
-- or a pin no longer matches, receipt_superseded when a newer version or a label
-- reissue overtook it, receipt_not_due when the head is a void or the version
-- is no longer current. It then reads the clock again: a log past its 23 hours
-- by then is not claimed, and claimed_at takes that later time.
-- An unpinned log keeps every check it had, so the legacy drain is unchanged,
-- except one: a label reissue log whose opened row carries a first or money
-- reason and whose version is the current head with an admitted file, and, for
-- a first reason, no other receipt went out or is in flight
-- (authz.reissued_receipt_owed, under the gift lock and the file share lock)
-- skips the earlier-delivery and refund history vetoes, because it carries the
-- receipt owed after money went back.
-- public.receipt_attempt_can_project lets a target log show on the gift only
-- while its version is the current head (authz.receipt_target_log_current).
--
-- private.queue_financial_receipt_reissue: refund, dispute and correction apply
-- the initial scope test (eligible, online intake, not recorded outside, no
-- import batch). A correction that keeps the total carries an unsent first or
-- money reason instead of source_correction. private.process_receipt_reissues
-- finds the predecessor's target within the task's tenant and gift, and also
-- carries an unsent source_correction reason. A first or money reason moves
-- only from a released row: a held row keeps it, so nothing held becomes
-- mailable through a label row. It also moves from an opened row whose
-- receipt-reissue/<facts> log was never claimed (pending, or not_sent before
-- any claim): that log can no longer be sent once the label reissue commits.
--
-- private.book_gift_effect keeps locking the gift's receipt logs FOR NO KEY
-- UPDATE NOWAIT: an unpinned log has no fencing yet.
--
-- Locks: CREATE TRIGGER takes SHARE ROW EXCLUSIVE on public.email_send_logs for
-- the catalog change only; no row is read or written by this file. The other
-- statements lock only the functions they create or replace.
--
-- Down: run as the migrating postgres role after the application has stopped
-- opening logs with metadata receipt_target. Rows already linked or closed keep
-- their values, which the earlier definitions accept.
-- Down begins
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
-- DROP TRIGGER IF EXISTS open_receipt_target ON public.email_send_logs;
-- CREATE OR REPLACE FUNCTION public.mail_delivery_claim(p_tenant_id uuid, p_id uuid, p_request_digest text, p_consent jsonb DEFAULT NULL::jsonb, p_refusal_message text DEFAULT NULL::text, p_withhold text DEFAULT NULL::text, p_take_up boolean DEFAULT false)
--  RETURNS jsonb
--  LANGUAGE plpgsql
--  SET search_path TO ''
-- AS $function$
-- DECLARE
--   v_row public.email_send_logs%ROWTYPE;
--   v_now TIMESTAMPTZ;
--   v_repeat BOOLEAN;
--   v_error TEXT;
--   v_withhold TEXT := p_withhold;
--   v_donation UUID;
--   v_gift_status TEXT;
--   v_receipt_status TEXT;
--   v_snapshot_adjustment UUID;
--   v_donor uuid;
--   v_fully_refunded boolean;
--   v_corrected_payment TEXT;
-- BEGIN
--   IF (p_consent IS NOT NULL AND (
--     pg_catalog.jsonb_typeof(p_consent) IS DISTINCT FROM 'object'
--     OR pg_catalog.jsonb_typeof(p_consent->'allowed') IS DISTINCT FROM 'boolean'
--   )) OR (
--     p_withhold IS NOT NULL AND p_withhold NOT IN ('gift_refunded', 'gift_not_posted')
--   ) THEN
--     RAISE EXCEPTION 'mail_request_invalid'
--       USING ERRCODE = '22023';
--   END IF;
--
--   SELECT l.* INTO v_row
--     FROM public.email_send_logs AS l
--    WHERE l.tenant_id = p_tenant_id
--      AND l.id = p_id
--      AND l.purpose IS NOT NULL
--      FOR UPDATE;
--   IF NOT FOUND THEN
--     RAISE EXCEPTION 'mail_record_not_found'
--       USING ERRCODE = '42501';
--   END IF;
--
--   IF v_row.resend_of IS NOT NULL AND authz.reconciled_receipt_parent_accepted(p_tenant_id,v_row.id) THEN
--     v_withhold := 'receipt_already_accepted';
--   END IF;
--   IF v_row.purpose = 'updated_receipt' THEN
--     SELECT g.donation_id, s.adjustment_id INTO v_donation, v_snapshot_adjustment
--       FROM public.staged_gifts AS g
--       JOIN public.contribution_receipt_snapshots AS s
--         ON s.tenant_id = g.tenant_id AND s.donation_id = g.donation_id
--        AND s.id = v_row.source_id AND s.kind = 'email'
--      WHERE g.tenant_id = p_tenant_id AND g.id = v_row.staged_gift_id
--        AND v_row.source_kind = 'receipt_snapshot';
--     IF NOT FOUND OR NOT public.check_correction_receipt_claim_current(
--          p_tenant_id, v_donation, v_snapshot_adjustment, v_row.source_id) THEN
--       v_withhold := 'receipt_superseded';
--     END IF;
--   END IF;
--
--   IF v_row.purpose IN ('receipt','updated_receipt') AND v_row.staged_gift_id IS NOT NULL THEN
--     -- Lock the donation before the staged gift, also for an ordinary receipt.
--     v_fully_refunded := public.mail_receipt_donation_refunded(v_row.id);
--     SELECT g.donation_id, g.status, g.receipt_status, g.donor_id INTO v_donation, v_gift_status, v_receipt_status, v_donor
--       FROM public.staged_gifts AS g
--      WHERE g.tenant_id = p_tenant_id
--        AND g.id = v_row.staged_gift_id
--        FOR NO KEY UPDATE;
--     -- A changed digest already ends as unknown below, including an abandoned take-up.
--     IF (NOT FOUND OR v_row.recipient_kind IS DISTINCT FROM 'donor' OR v_donor IS DISTINCT FROM v_row.recipient_id)
--        AND p_request_digest IS NOT DISTINCT FROM v_row.request_digest THEN
--       v_withhold := 'receipt_recipient_changed';
--     END IF;
--   END IF;
--
--   v_now := pg_catalog.clock_timestamp();
--
--   IF NOT (
--     v_row.requested_at > v_now - INTERVAL '23 hours'
--     AND (
--       v_row.status = 'pending'
--       OR (
--         v_row.status = 'submitting'
--         AND v_row.claimed_at < v_now - INTERVAL '10 minutes'
--       )
--     )
--   ) THEN
--     RETURN pg_catalog.jsonb_build_object(
--       'id', v_row.id, 'claimed', false, 'status', v_row.status,
--       'error_code', v_row.error_code, 'message_id', v_row.resend_message_id
--     );
--   END IF;
--
--   v_repeat := v_row.status = 'submitting';
--
--   IF v_donation IS NOT NULL THEN
--     SELECT a.effective_values->>'paymentStatus' INTO v_corrected_payment
--       FROM public.contribution_adjustments AS a
--      WHERE a.tenant_id = p_tenant_id AND a.donation_id = v_donation
--        AND a.status = 'applied' AND a.effective_values->>'paymentStatus' IS NOT NULL
--      ORDER BY a.created_at DESC, a.id DESC LIMIT 1;
--   END IF;
--   IF (v_fully_refunded OR v_gift_status = 'refunded' OR v_corrected_payment = 'refunded')
--      AND (v_row.purpose = 'receipt' OR NOT public.receipt_donor_has_accepted(p_tenant_id,v_row.staged_gift_id,v_donor)) THEN
--     v_withhold := 'gift_refunded';
--   END IF;
--
--   IF v_withhold IS NULL AND v_row.metadata ? 'restriction_reissue' AND NOT authz.reissued_receipt_still_due(p_tenant_id,v_row.id) THEN
--     v_withhold:='receipt_delivery_requires_review';
--   END IF;
--   IF v_withhold IS NULL AND v_row.purpose='receipt' AND authz.receipt_version_obsolete(p_tenant_id,v_row.staged_gift_id,
--        v_row.metadata->>'receipt_facts_id') THEN
--     v_withhold:='receipt_superseded';
--   END IF;
--
--   IF v_withhold IS NULL AND v_row.purpose = 'receipt' AND v_donation IS NOT NULL AND EXISTS (
--     SELECT 1 FROM public.contribution_adjustments AS a
--      WHERE a.tenant_id = p_tenant_id AND a.donation_id = v_donation AND a.status = 'applied'
--        AND a.receipt_decision IN ('replace_first','follow_up') AND a.receipt_action IN ('email','pdf')
--        AND NOT EXISTS (
--          SELECT 1 FROM public.contribution_adjustments AS completion
--           WHERE (completion.tenant_id,completion.donation_id)=(a.tenant_id,a.donation_id)
--             AND completion.status='applied' AND completion.receipt_decision='not_due'
--             AND completion.effective_values->>'paymentStatus' IN ('completed','succeeded','success')
--             AND (completion.created_at,completion.id)>(a.created_at,a.id)
--             AND completion.created_at<=v_row.requested_at)
--   ) THEN
--     v_withhold := 'receipt_superseded';
--   END IF;
--
--   IF v_withhold IS NULL AND v_row.purpose = 'receipt' AND v_donation IS NOT NULL AND EXISTS (
--     SELECT 1
--       FROM public.contribution_receipt_snapshots AS s
--       JOIN public.contribution_adjustments AS a
--         ON a.tenant_id = s.tenant_id
--        AND a.id = s.adjustment_id
--      WHERE s.tenant_id = p_tenant_id
--        AND s.donation_id = v_donation
--        AND a.donation_id = v_donation
--        AND a.status = 'applied'
--   ) THEN
--     v_withhold := 'receipt_superseded';
--   END IF;
--
--   IF v_row.purpose='receipt' AND v_donation IS NOT NULL
--      AND (v_withhold IS NULL OR v_withhold='gift_refunded') AND EXISTS (
--        SELECT 1 FROM public.posted_gifts g JOIN public.gift_receipt_facts f
--          ON f.tenant_id=g.tenant_id AND f.posted_gift_id=g.id
--         WHERE g.tenant_id=p_tenant_id AND g.donation_id=v_donation AND f.facts_version>1
--           AND f.fact_reason IN ('refund','dispute','void')) THEN
--     v_withhold:='receipt_superseded';
--   END IF;
--   IF v_withhold IS NOT NULL THEN
--     UPDATE public.email_send_logs AS l
--        SET status = CASE WHEN v_repeat THEN 'unknown' ELSE 'not_sent' END,
--            error_code = v_withhold,
--            error_message = NULL
--      WHERE l.id = v_row.id
--     RETURNING l.* INTO v_row;
--     RETURN pg_catalog.jsonb_build_object(
--       'id', v_row.id, 'claimed', false, 'withheld', true,
--       'status', v_row.status, 'error_code', v_row.error_code,
--       'message_id', v_row.resend_message_id
--     );
--   END IF;
--
--   IF p_request_digest IS DISTINCT FROM v_row.request_digest THEN
--     UPDATE public.email_send_logs AS l
--        SET status = 'unknown',
--            error_code = 'request_changed',
--            error_message = NULL
--      WHERE l.id = v_row.id
--     RETURNING l.* INTO v_row;
--     RETURN pg_catalog.jsonb_build_object(
--       'id', v_row.id, 'claimed', false, 'status', v_row.status,
--       'error_code', v_row.error_code, 'message_id', v_row.resend_message_id
--     );
--   END IF;
--
--   IF (p_consent->>'allowed')::BOOLEAN IS FALSE THEN
--     v_error := CASE
--       WHEN v_repeat THEN 'refused_after_call'
--       ELSE COALESCE(p_consent->>'reason', 'consent_refused')
--     END;
--     UPDATE public.email_send_logs AS l
--        SET status = CASE WHEN v_repeat THEN 'unknown' ELSE 'suppressed' END,
--            error_code = v_error,
--            error_message = NULL,
--            consent = p_consent || pg_catalog.jsonb_build_object('at_open', l.consent)
--      WHERE l.id = v_row.id
--     RETURNING l.* INTO v_row;
--     IF NOT v_repeat AND v_row.staged_gift_id IS NOT NULL THEN
--       UPDATE public.staged_gifts AS g
--          SET receipt_status = 'suppressed',
--              receipt_send_log_id = NULL,
--              last_error_code = v_error,
--              last_error_message = NULLIF(p_refusal_message, ''),
--              updated_at = pg_catalog.clock_timestamp()
--        WHERE g.tenant_id = p_tenant_id
--          AND g.id = v_row.staged_gift_id
--          AND g.receipt_status IS DISTINCT FROM 'sent'
--          AND public.receipt_attempt_can_project(v_row.id,g.receipt_send_log_id)
--          AND g.last_error_code IS DISTINCT FROM 'email.failed';
--     END IF;
--     RETURN pg_catalog.jsonb_build_object(
--       'id', v_row.id, 'claimed', false, 'refused', true,
--       'status', v_row.status, 'error_code', v_row.error_code,
--       'message_id', v_row.resend_message_id
--     );
--   END IF;
--
--   UPDATE public.email_send_logs AS l
--      SET status = 'submitting',
--          claimed_at = v_now,
--          retry_count = l.retry_count + CASE WHEN v_repeat THEN 1 ELSE 0 END
--    WHERE l.id = v_row.id
--   RETURNING l.* INTO v_row;
--
--   RETURN pg_catalog.jsonb_build_object(
--     'id', v_row.id, 'claimed', true, 'status', v_row.status,
--     'repeat', v_repeat, 'submission_key', v_row.idempotency_key,
--     'address_format', v_row.metadata->'address_format',
--     'claimed_at', v_row.claimed_at
--   );
-- END;
-- $function$;
-- CREATE OR REPLACE FUNCTION public.receipt_attempt_can_project(p_candidate uuid, p_current uuid)
--  RETURNS boolean
--  LANGUAGE sql
--  STABLE
--  SET search_path TO ''
-- AS $function$
--   SELECT p_current IS NULL OR p_current = p_candidate OR EXISTS (
--     SELECT 1 FROM public.email_send_logs AS incoming
--     JOIN public.email_send_logs AS prior ON prior.tenant_id = incoming.tenant_id
--     LEFT JOIN public.contribution_receipt_snapshots AS ns
--       ON ns.tenant_id = incoming.tenant_id AND ns.id = incoming.source_id AND incoming.purpose = 'updated_receipt'
--     LEFT JOIN public.contribution_receipt_snapshots AS os
--       ON os.tenant_id = prior.tenant_id AND os.id = prior.source_id AND prior.purpose = 'updated_receipt'
--     LEFT JOIN public.contribution_adjustments AS na ON na.tenant_id = ns.tenant_id AND na.id = ns.adjustment_id
--     LEFT JOIN public.contribution_adjustments AS oa ON oa.tenant_id = os.tenant_id AND oa.id = os.adjustment_id
--     WHERE incoming.id = p_candidate AND prior.id = p_current
--       AND CASE
--         WHEN prior.purpose IS NULL THEN true
--         WHEN prior.staged_gift_id IS DISTINCT FROM incoming.staged_gift_id THEN false
--         WHEN incoming.source_id = prior.source_id AND incoming.source_kind = prior.source_kind THEN
--           EXISTS (
--             WITH RECURSIVE parents(id) AS (
--               SELECT incoming.resend_of
--               UNION
--               SELECT l.resend_of FROM public.email_send_logs AS l JOIN parents ON parents.id = l.id
--                WHERE l.tenant_id = incoming.tenant_id AND l.resend_of IS NOT NULL
--             )
--             SELECT 1 FROM parents WHERE id = prior.id
--           )
--         WHEN ns.id IS NOT NULL AND os.id IS NOT NULL THEN
--           (COALESCE(na.created_at,ns.created_at),COALESCE(na.id,ns.id)) >
--           (COALESCE(oa.created_at,os.created_at),COALESCE(oa.id,os.id))
--         ELSE ns.id IS NOT NULL AND prior.purpose = 'receipt'
--       END
--   );
-- $function$;
-- CREATE OR REPLACE FUNCTION public.mail_delivery_sweep(p_limit integer, p_purpose text, p_source_kind text)
--  RETURNS jsonb
--  LANGUAGE plpgsql
--  SECURITY DEFINER
--  SET search_path TO ''
-- AS $function$
-- DECLARE
--   v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
--   v_expired INTEGER;
--   v_batch INTEGER;
--   v_purged INTEGER := 0;
--   v_rows JSONB;
-- BEGIN
--   UPDATE public.email_send_logs AS l
--      SET status = 'unknown',
--          error_code = CASE l.status
--            WHEN 'submitting' THEN 'outcome_unknown'
--            ELSE 'not_taken_up'
--          END,
--          error_message = NULL
--    WHERE l.purpose IS NOT NULL
--      AND l.status IN ('pending', 'submitting')
--      AND l.requested_at <= v_now - INTERVAL '23 hours';
--   GET DIAGNOSTICS v_expired = ROW_COUNT;
--
--   LOOP
--     DELETE FROM private.mail_event_holds AS h
--      WHERE h.id IN (
--        SELECT o.id
--          FROM private.mail_event_holds AS o
--         WHERE o.received_at < v_now - INTERVAL '90 days'
--         ORDER BY o.received_at, o.id
--         LIMIT 500
--           FOR UPDATE SKIP LOCKED
--      );
--     GET DIAGNOSTICS v_batch = ROW_COUNT;
--     v_purged := v_purged + v_batch;
--     EXIT WHEN v_batch < 500
--            OR pg_catalog.clock_timestamp() - v_now > INTERVAL '3 seconds';
--   END LOOP;
--
--   SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(w) ORDER BY w.requested_at, w.id), '[]'::JSONB)
--     INTO v_rows
--     FROM (
--       SELECT l.id, l.tenant_id, l.purpose, l.source_kind, l.source_id,
--              l.staged_gift_id, l.recipient_kind, l.recipient_id,
--              l.idempotency_key AS submission_key, l.status, l.requested_at,
--              l.resend_of
--         FROM public.email_send_logs AS l
--        WHERE l.purpose = p_purpose
--          AND l.source_kind = p_source_kind
--          AND (
--            (l.status = 'pending' AND l.requested_at < v_now - INTERVAL '2 minutes')
--            OR (l.status = 'submitting' AND l.claimed_at < v_now - INTERVAL '10 minutes')
--          )
--        ORDER BY l.requested_at, l.id
--        LIMIT GREATEST(COALESCE(p_limit, 25), 0)
--     ) AS w;
--
--   RETURN pg_catalog.jsonb_build_object(
--     'expired', v_expired, 'purged', v_purged, 'rows', v_rows,
--     'reissues', CASE WHEN p_purpose='receipt' AND p_source_kind='staged_gift'
--        THEN private.due_receipt_reissues(GREATEST(0,LEAST(p_limit,200)))
--        ELSE '[]'::jsonb END
--   );
-- END;
-- $function$;
-- CREATE OR REPLACE FUNCTION private.due_receipt_reissues(p_limit integer)
--  RETURNS jsonb
--  LANGUAGE plpgsql
--  SET search_path TO ''
-- AS $function$
-- DECLARE
--   task record;
--   decision text;
--   due jsonb := '[]'::jsonb;
-- BEGIN
--   FOR task IN
--     SELECT q.id, q.tenant_id, q.successor_facts_id, g.staged_gift_id, f.donor_id
--       FROM private.receipt_reissues q
--       JOIN public.posted_gifts g ON (g.tenant_id, g.id) = (q.tenant_id, q.posted_gift_id)
--       JOIN public.gift_receipt_facts f ON (f.tenant_id, f.id) = (q.tenant_id, q.successor_facts_id)
--      WHERE q.previous_facts_id IS NOT NULL
--        AND (q.mail_disposition IS NULL OR q.mail_disposition = 'uncertain')
--        AND EXISTS (
--          SELECT 1
--            FROM public.gift_receipt_files r
--           WHERE (r.tenant_id, r.facts_id) = (f.tenant_id, f.id)
--             AND r.status = 'ready'
--        )
--      ORDER BY (q.mail_disposition IS NOT DISTINCT FROM 'uncertain'), q.requested_at, q.previous_facts_id, q.id
--      LIMIT p_limit
--      FOR UPDATE OF q SKIP LOCKED
--   LOOP
--     IF authz.receipt_version_obsolete(task.tenant_id, task.staged_gift_id, task.successor_facts_id::text) THEN
--       decision := 'ineligible';
--     ELSE
--       decision := private.reissue_delivery_disposition(task.tenant_id, task.staged_gift_id, task.donor_id);
--     END IF;
--     IF decision = 'automatic' THEN
--       due := due || pg_catalog.jsonb_build_object(
--         'tenant_id', task.tenant_id,
--         'staged_gift_id', task.staged_gift_id,
--         'facts_id', task.successor_facts_id
--       );
--       UPDATE private.receipt_reissues
--          SET mail_disposition = NULL,
--              requested_at = pg_catalog.clock_timestamp()
--        WHERE id = task.id;
--     ELSIF decision = 'uncertain' THEN
--       UPDATE private.receipt_reissues
--          SET mail_disposition = 'uncertain',
--              requested_at = pg_catalog.clock_timestamp()
--        WHERE id = task.id;
--     ELSE
--       UPDATE private.receipt_reissues
--          SET mail_disposition = COALESCE(decision, 'ineligible')
--        WHERE id = task.id;
--     END IF;
--   END LOOP;
--   RETURN due;
-- END $function$;
-- CREATE OR REPLACE FUNCTION private.process_receipt_reissues(p_limit integer)
--  RETURNS void
--  LANGUAGE plpgsql
--  SET search_path TO ''
-- AS $function$
-- DECLARE
--   candidate record;
--   fact public.gift_receipt_facts%ROWTYPE;
--   task private.receipt_reissues%ROWTYPE;
--   owed private.receipt_reissues%ROWTYPE;
--   next_id uuid;
-- BEGIN
--   PERFORM private.scan_receipt_reissue_rollout();
--   FOR candidate IN
--     SELECT q.id, q.posted_gift_id
--       FROM private.receipt_reissues q
--      WHERE q.completed_at IS NULL
--        AND q.previous_facts_id IS NOT NULL
--      ORDER BY q.posted_gift_id, q.previous_facts_id, q.id
--      LIMIT p_limit
--   LOOP
--     PERFORM pg_catalog.pg_advisory_xact_lock(
--       pg_catalog.hashtextextended(candidate.posted_gift_id::text, 2681)
--     );
--     SELECT q.*
--       INTO task
--       FROM private.receipt_reissues q
--      WHERE q.id = candidate.id
--        AND q.completed_at IS NULL
--        AND q.previous_facts_id IS NOT NULL
--        FOR UPDATE SKIP LOCKED;
--     IF NOT FOUND THEN
--       CONTINUE;
--     END IF;
--     SELECT o.*
--       INTO owed
--       FROM private.receipt_reissues o
--      WHERE o.successor_facts_id = task.previous_facts_id
--        FOR UPDATE SKIP LOCKED;
--     IF NOT FOUND AND EXISTS (
--       SELECT 1
--         FROM private.receipt_reissues o
--        WHERE o.successor_facts_id = task.previous_facts_id
--     ) THEN
--       CONTINUE;
--     END IF;
--     SELECT f.*
--       INTO STRICT fact
--       FROM public.gift_receipt_facts f
--      WHERE (f.tenant_id, f.posted_gift_id) = (task.tenant_id, task.posted_gift_id)
--      ORDER BY f.facts_version DESC
--      LIMIT 1;
--     IF fact.id <> task.previous_facts_id THEN
--       IF private.receipt_facts_need_reissue(fact) THEN
--         INSERT INTO private.receipt_reissues(tenant_id, posted_gift_id, previous_facts_id)
--           VALUES (fact.tenant_id, fact.posted_gift_id, fact.id)
--           ON CONFLICT DO NOTHING;
--       END IF;
--       UPDATE private.receipt_reissues
--          SET completed_at = pg_catalog.clock_timestamp()
--        WHERE id = task.id;
--       CONTINUE;
--     END IF;
--     INSERT INTO public.gift_receipt_facts(
--       tenant_id, posted_gift_id, legal_entity_id, donor_id, receipt_number,
--       facts_version, fact_reason, donor_legal_name, donor_address,
--       issuer_legal_name, issuer_country_code, issuer_tax_id, currency,
--       gift_date, total_amount_cents, tax_deductible_amount_cents,
--       issued_at, lines_snapshot
--     )
--     VALUES (
--       fact.tenant_id, fact.posted_gift_id, fact.legal_entity_id, fact.donor_id, fact.receipt_number,
--       fact.facts_version + 1, 'worker_restricted', fact.donor_legal_name, fact.donor_address,
--       fact.issuer_legal_name, fact.issuer_country_code, fact.issuer_tax_id, fact.currency,
--       fact.gift_date, fact.total_amount_cents, fact.tax_deductible_amount_cents,
--       fact.issued_at, private.publication_safe_receipt_lines(fact.tenant_id, fact.lines_snapshot)
--     )
--     RETURNING id INTO next_id;
--     IF owed.id IS NOT NULL
--        AND owed.mail_reason IN ('first', 'money')
--        AND owed.primary_delivery_id IS NULL
--        AND (owed.mail_disposition IS NULL
--             OR owed.mail_disposition IN ('held', 'automatic', 'uncertain', 'staff', 'review')) THEN
--       UPDATE private.receipt_reissues
--          SET successor_facts_id = next_id,
--              completed_at = pg_catalog.clock_timestamp(),
--              mail_reason = owed.mail_reason
--        WHERE id = task.id;
--       UPDATE private.receipt_reissues
--          SET mail_disposition = 'superseded'
--        WHERE id = owed.id;
--     ELSE
--       UPDATE private.receipt_reissues
--          SET successor_facts_id = next_id,
--              completed_at = pg_catalog.clock_timestamp()
--        WHERE id = task.id;
--     END IF;
--   END LOOP;
-- END $function$;
-- CREATE OR REPLACE FUNCTION private.queue_financial_receipt_reissue()
--  RETURNS trigger
--  LANGUAGE plpgsql
--  SECURITY DEFINER
--  SET search_path TO ''
-- AS $function$
-- DECLARE
--   gift public.posted_gifts%ROWTYPE;
--   prior_total bigint;
--   reason text;
-- BEGIN
--   IF NEW.fact_reason IN ('correction', 'refund', 'dispute') THEN
--   IF private.receipt_facts_need_reissue(NEW) THEN
--     INSERT INTO private.receipt_reissues(tenant_id,posted_gift_id,previous_facts_id)
--       VALUES(NEW.tenant_id,NEW.posted_gift_id,NEW.id) ON CONFLICT DO NOTHING;
--   END IF;
--   END IF;
--
--   IF NEW.fact_reason = 'initial' THEN
--     SELECT g.*
--       INTO gift
--       FROM public.posted_gifts g
--      WHERE (g.tenant_id, g.id) = (NEW.tenant_id, NEW.posted_gift_id);
--     IF FOUND
--        AND gift.receipt_eligibility = 'eligible'
--        AND gift.posting_kind = 'online_intake'
--        AND gift.recorded_outside_asym IS FALSE
--        AND gift.import_batch_id IS NULL
--        AND NEW.total_amount_cents > 0 THEN
--       reason := 'first';
--     END IF;
--   ELSIF NEW.fact_reason IN ('refund', 'dispute') THEN
--     IF NEW.total_amount_cents > 0 THEN
--       reason := 'money';
--     END IF;
--   ELSIF NEW.fact_reason = 'correction' THEN
--     SELECT f.total_amount_cents
--       INTO prior_total
--       FROM public.gift_receipt_facts f
--      WHERE (f.tenant_id, f.posted_gift_id) = (NEW.tenant_id, NEW.posted_gift_id)
--        AND f.facts_version < NEW.facts_version
--      ORDER BY f.facts_version DESC
--      LIMIT 1;
--     reason := CASE
--       WHEN prior_total IS DISTINCT FROM NEW.total_amount_cents THEN 'money'
--       ELSE 'source_correction'
--     END;
--   END IF;
--
--   IF NEW.fact_reason = 'void' OR (reason IS NOT NULL AND NEW.fact_reason <> 'initial') THEN
--     UPDATE private.receipt_reissues q
--        SET mail_disposition = CASE WHEN NEW.fact_reason = 'void' THEN 'not_due' ELSE 'superseded' END
--      WHERE q.id IN (
--        SELECT o.id
--          FROM private.receipt_reissues o
--         WHERE (o.tenant_id, o.posted_gift_id) = (NEW.tenant_id, NEW.posted_gift_id)
--           AND o.previous_facts_id IS NULL
--           AND o.successor_facts_id IS DISTINCT FROM NEW.id
--           AND o.primary_delivery_id IS NULL
--           AND (o.mail_disposition IS NULL
--                OR o.mail_disposition IN ('held', 'automatic', 'uncertain', 'staff', 'review'))
--         ORDER BY o.id
--           FOR UPDATE SKIP LOCKED
--      );
--   END IF;
--
--   IF reason IS NOT NULL THEN
--     INSERT INTO private.receipt_reissues(
--       tenant_id, posted_gift_id, previous_facts_id, successor_facts_id,
--       completed_at, mail_reason, mail_disposition
--     )
--     VALUES (
--       NEW.tenant_id, NEW.posted_gift_id, NULL, NEW.id,
--       pg_catalog.clock_timestamp(), reason, 'held'
--     )
--     ON CONFLICT (successor_facts_id) DO NOTHING;
--   END IF;
--
--   RETURN NEW;
-- END $function$;
-- CREATE OR REPLACE FUNCTION private.check_reissued_receipt_open()
--  RETURNS trigger
--  LANGUAGE plpgsql
--  SECURITY DEFINER
--  SET search_path TO ''
-- AS $function$
-- BEGIN
--   IF NEW.status='pending' AND NEW.metadata ? 'restriction_reissue'
--      AND NEW.metadata->>'receipt_file_refusal'='corrected_receipt_file_unavailable' THEN
--     NEW.status:='not_sent';
--     NEW.error_code:='corrected_receipt_file_unavailable';
--     NEW.error_message:='The corrected receipt has no verified PDF for this adjustment. No email was sent.';
--   ELSIF NEW.status='pending' AND NEW.metadata ? 'restriction_reissue'
--      AND NEW.metadata->>'receipt_file_refusal'='receipt_file_not_ready' THEN
--     NEW.status:='not_sent';
--     NEW.error_code:='receipt_file_not_ready';
--     NEW.error_message:='The reissued receipt PDF could not be verified. No email was sent.';
--   ELSIF NEW.status='pending' AND NOT (NEW.metadata ? 'restriction_reissue') AND
--      NOT (NEW.resend_of IS NOT NULL AND (NEW.metadata->>'reviewed_receipt') IS NOT DISTINCT FROM 'true') AND EXISTS (
--       SELECT 1 FROM private.receipt_reissues q JOIN public.posted_gifts g ON (g.tenant_id,g.id)=(q.tenant_id,q.posted_gift_id)
--         WHERE g.tenant_id=NEW.tenant_id AND g.staged_gift_id=NEW.staged_gift_id
--           AND q.previous_facts_id IS NOT NULL
--           AND q.successor_facts_id::text=NEW.metadata->>'receipt_facts_id') THEN
--     NEW.status:='not_sent'; NEW.error_code:='receipt_delivery_requires_review';
--   END IF;
--   RETURN NEW;
-- END $function$;
-- CREATE OR REPLACE FUNCTION private.register_reissued_receipt_delivery() RETURNS trigger
-- LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = '' AS $$
-- DECLARE
--   target private.receipt_reissues%ROWTYPE;
-- BEGIN
--   IF NEW.status = 'not_sent' AND NEW.error_code = 'sender_missing' THEN
--     RAISE EXCEPTION 'Sender is not connected for receipt reissue.' USING ERRCODE = '40001';
--   END IF;
--   SELECT q.*
--     INTO target
--     FROM private.receipt_reissues q
--     JOIN public.posted_gifts g ON (g.tenant_id, g.id) = (q.tenant_id, q.posted_gift_id)
--    WHERE q.tenant_id = NEW.tenant_id
--      AND q.successor_facts_id::text = NEW.metadata->>'restriction_reissue'
--      AND g.staged_gift_id = NEW.staged_gift_id
--      FOR UPDATE OF q;
--   IF NOT FOUND
--      OR target.previous_facts_id IS NULL
--      OR target.mail_disposition IS NOT DISTINCT FROM 'held'
--      OR NEW.idempotency_key IS DISTINCT FROM 'receipt-reissue/' || target.successor_facts_id::text
--      OR (NEW.status IN ('pending', 'submitting') AND NEW.metadata->>'receipt_facts_id' IS DISTINCT FROM target.successor_facts_id::text)
--      OR authz.receipt_version_obsolete(NEW.tenant_id, NEW.staged_gift_id, target.successor_facts_id::text)
--      OR EXISTS (
--        SELECT 1
--          FROM public.gift_receipt_facts f
--         WHERE (f.tenant_id, f.posted_gift_id) = (target.tenant_id, target.posted_gift_id)
--           AND f.facts_version > (
--             SELECT a.facts_version
--               FROM public.gift_receipt_facts a
--              WHERE a.id = target.successor_facts_id
--           )
--      )
--      OR private.reissue_delivery_disposition(NEW.tenant_id, NEW.staged_gift_id, NEW.recipient_id) IS DISTINCT FROM 'automatic' THEN
--     RAISE EXCEPTION 'Receipt reissue is no longer due.' USING ERRCODE = '40001';
--   END IF;
--   UPDATE private.receipt_reissues
--      SET mail_disposition = 'opened'
--    WHERE id = target.id;
--   RETURN NEW;
-- END $$;
-- ALTER FUNCTION private.register_reissued_receipt_delivery() OWNER TO postgres;
-- REVOKE ALL ON FUNCTION private.register_reissued_receipt_delivery() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
-- DROP FUNCTION IF EXISTS authz.reissued_receipt_owed(uuid, uuid);
-- DROP FUNCTION IF EXISTS authz.receipt_target_withhold(uuid, uuid);
-- DROP FUNCTION IF EXISTS authz.receipt_target_log_current(uuid, uuid);
-- DROP FUNCTION IF EXISTS private.register_receipt_target_delivery();
-- DROP FUNCTION IF EXISTS private.due_receipt_targets(integer);
-- DROP FUNCTION IF EXISTS private.receipt_target_admission(uuid, uuid);
-- COMMIT;
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.receipt_target_admission(p_tenant uuid, p_facts uuid)
RETURNS TABLE(
  posted_gift_id uuid,
  staged_gift_id uuid,
  donor_id uuid,
  facts_version integer,
  is_head boolean,
  head_void boolean,
  decision text,
  is_current boolean,
  file_id uuid,
  template_version integer,
  sha256 text
)
LANGUAGE plpgsql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  fact public.gift_receipt_facts%ROWTYPE;
  head public.gift_receipt_facts%ROWTYPE;
  src record;
BEGIN
  SELECT f.* INTO fact
    FROM public.gift_receipt_facts f
   WHERE (f.tenant_id, f.id) = (p_tenant, p_facts);
  IF NOT FOUND THEN
    RETURN;
  END IF;
  SELECT f.* INTO head
    FROM public.gift_receipt_facts f
   WHERE (f.tenant_id, f.posted_gift_id) = (p_tenant, fact.posted_gift_id)
   ORDER BY f.facts_version DESC
   LIMIT 1;
  SELECT g.staged_gift_id, s.donor_id
    INTO staged_gift_id, donor_id
    FROM public.posted_gifts g
    LEFT JOIN public.staged_gifts s ON (s.tenant_id, s.id) = (g.tenant_id, g.staged_gift_id)
   WHERE (g.tenant_id, g.id) = (p_tenant, fact.posted_gift_id);
  posted_gift_id := fact.posted_gift_id;
  facts_version := fact.facts_version;
  is_head := head.id = fact.id;
  head_void := head.fact_reason = 'void';
  is_current := false;
  IF is_head THEN
    SELECT s.decision::text AS decision, s.facts_id
      INTO src
      FROM private.current_receipt_source(p_tenant, fact.posted_gift_id) s;
    decision := src.decision;
    is_current := src.decision = 'current' AND src.facts_id = fact.id;
  END IF;
  IF is_current THEN
    SELECT r.id, r.template_version, r.sha256
      INTO file_id, template_version, sha256
      FROM public.gift_receipt_files r
     WHERE (r.tenant_id, r.facts_id) = (p_tenant, fact.id)
       AND r.status = 'ready'
       AND r.sha256 IS NOT NULL
       AND r.template_version = private.receipt_file_template(fact.facts_version)
       AND private.receipt_file_admitted(r)
     ORDER BY r.id
     LIMIT 1;
  END IF;
  RETURN NEXT;
END $$;
ALTER FUNCTION private.receipt_target_admission(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.receipt_target_admission(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE OR REPLACE FUNCTION private.queue_financial_receipt_reissue() RETURNS trigger
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  gift public.posted_gifts%ROWTYPE;
  in_scope boolean;
  prior_total bigint;
  carried text;
  reason text;
BEGIN
  IF NEW.fact_reason IN ('correction', 'refund', 'dispute') THEN
  IF private.receipt_facts_need_reissue(NEW) THEN
    INSERT INTO private.receipt_reissues(tenant_id,posted_gift_id,previous_facts_id)
      VALUES(NEW.tenant_id,NEW.posted_gift_id,NEW.id) ON CONFLICT DO NOTHING;
  END IF;
  END IF;

  SELECT g.*
    INTO gift
    FROM public.posted_gifts g
   WHERE (g.tenant_id, g.id) = (NEW.tenant_id, NEW.posted_gift_id);
  in_scope := FOUND
    AND gift.receipt_eligibility = 'eligible'
    AND gift.posting_kind = 'online_intake'
    AND gift.recorded_outside_asym IS FALSE
    AND gift.import_batch_id IS NULL;

  IF NEW.fact_reason = 'initial' THEN
    IF in_scope AND NEW.total_amount_cents > 0 THEN
      reason := 'first';
    END IF;
  ELSIF NEW.fact_reason IN ('refund', 'dispute') THEN
    IF in_scope AND NEW.total_amount_cents > 0 THEN
      reason := 'money';
    END IF;
  ELSIF NEW.fact_reason = 'correction' AND in_scope THEN
    SELECT f.total_amount_cents
      INTO prior_total
      FROM public.gift_receipt_facts f
     WHERE (f.tenant_id, f.posted_gift_id) = (NEW.tenant_id, NEW.posted_gift_id)
       AND f.facts_version < NEW.facts_version
     ORDER BY f.facts_version DESC
     LIMIT 1;
    IF prior_total IS DISTINCT FROM NEW.total_amount_cents THEN
      reason := 'money';
    ELSE
      SELECT o.mail_reason
        INTO carried
        FROM private.receipt_reissues o
       WHERE (o.tenant_id, o.posted_gift_id) = (NEW.tenant_id, NEW.posted_gift_id)
         AND o.successor_facts_id IS DISTINCT FROM NEW.id
         AND o.mail_reason IN ('first', 'money')
         AND o.primary_delivery_id IS NULL
         AND (o.mail_disposition IS NULL
              OR o.mail_disposition IN ('held', 'automatic', 'uncertain', 'staff', 'review'))
       ORDER BY o.mail_reason = 'money' DESC, o.id
       LIMIT 1;
      reason := COALESCE(carried, 'source_correction');
    END IF;
  END IF;

  IF NEW.fact_reason = 'void' OR (reason IS NOT NULL AND NEW.fact_reason <> 'initial') THEN
    UPDATE private.receipt_reissues q
       SET mail_disposition = CASE WHEN NEW.fact_reason = 'void' THEN 'not_due' ELSE 'superseded' END
     WHERE q.id IN (
       SELECT o.id
         FROM private.receipt_reissues o
        WHERE (o.tenant_id, o.posted_gift_id) = (NEW.tenant_id, NEW.posted_gift_id)
          AND o.previous_facts_id IS NULL
          AND o.successor_facts_id IS DISTINCT FROM NEW.id
          AND o.primary_delivery_id IS NULL
          AND (o.mail_disposition IS NULL
               OR o.mail_disposition IN ('held', 'automatic', 'uncertain', 'staff', 'review'))
        ORDER BY o.id
          FOR UPDATE SKIP LOCKED
     );
  END IF;

  IF reason IS NOT NULL THEN
    INSERT INTO private.receipt_reissues(
      tenant_id, posted_gift_id, previous_facts_id, successor_facts_id,
      completed_at, mail_reason, mail_disposition
    )
    VALUES (
      NEW.tenant_id, NEW.posted_gift_id, NULL, NEW.id,
      pg_catalog.clock_timestamp(), reason, 'held'
    )
    ON CONFLICT (successor_facts_id) DO NOTHING;
  END IF;

  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION private.process_receipt_reissues(p_limit integer) RETURNS void
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  candidate record;
  fact public.gift_receipt_facts%ROWTYPE;
  task private.receipt_reissues%ROWTYPE;
  owed private.receipt_reissues%ROWTYPE;
  next_id uuid;
BEGIN
  PERFORM private.scan_receipt_reissue_rollout();
  FOR candidate IN
    SELECT q.id, q.posted_gift_id
      FROM private.receipt_reissues q
     WHERE q.completed_at IS NULL
       AND q.previous_facts_id IS NOT NULL
     ORDER BY q.posted_gift_id, q.previous_facts_id, q.id
     LIMIT p_limit
  LOOP
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(candidate.posted_gift_id::text, 2681)
    );
    SELECT q.*
      INTO task
      FROM private.receipt_reissues q
     WHERE q.id = candidate.id
       AND q.completed_at IS NULL
       AND q.previous_facts_id IS NOT NULL
       FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN
      CONTINUE;
    END IF;
    SELECT o.*
      INTO owed
      FROM private.receipt_reissues o
     WHERE (o.tenant_id, o.posted_gift_id) = (task.tenant_id, task.posted_gift_id)
       AND o.successor_facts_id = task.previous_facts_id
       FOR UPDATE SKIP LOCKED;
    IF NOT FOUND AND EXISTS (
      SELECT 1
        FROM private.receipt_reissues o
       WHERE (o.tenant_id, o.posted_gift_id) = (task.tenant_id, task.posted_gift_id)
         AND o.successor_facts_id = task.previous_facts_id
    ) THEN
      CONTINUE;
    END IF;
    SELECT f.*
      INTO STRICT fact
      FROM public.gift_receipt_facts f
     WHERE (f.tenant_id, f.posted_gift_id) = (task.tenant_id, task.posted_gift_id)
     ORDER BY f.facts_version DESC
     LIMIT 1;
    IF fact.id <> task.previous_facts_id THEN
      IF private.receipt_facts_need_reissue(fact) THEN
        INSERT INTO private.receipt_reissues(tenant_id, posted_gift_id, previous_facts_id)
          VALUES (fact.tenant_id, fact.posted_gift_id, fact.id)
          ON CONFLICT DO NOTHING;
      END IF;
      UPDATE private.receipt_reissues
         SET completed_at = pg_catalog.clock_timestamp()
       WHERE id = task.id;
      CONTINUE;
    END IF;
    INSERT INTO public.gift_receipt_facts(
      tenant_id, posted_gift_id, legal_entity_id, donor_id, receipt_number,
      facts_version, fact_reason, donor_legal_name, donor_address,
      issuer_legal_name, issuer_country_code, issuer_tax_id, currency,
      gift_date, total_amount_cents, tax_deductible_amount_cents,
      issued_at, lines_snapshot
    )
    VALUES (
      fact.tenant_id, fact.posted_gift_id, fact.legal_entity_id, fact.donor_id, fact.receipt_number,
      fact.facts_version + 1, 'worker_restricted', fact.donor_legal_name, fact.donor_address,
      fact.issuer_legal_name, fact.issuer_country_code, fact.issuer_tax_id, fact.currency,
      fact.gift_date, fact.total_amount_cents, fact.tax_deductible_amount_cents,
      fact.issued_at, private.publication_safe_receipt_lines(fact.tenant_id, fact.lines_snapshot)
    )
    RETURNING id INTO next_id;
    IF owed.id IS NOT NULL
       AND ((owed.mail_reason = 'source_correction'
             AND owed.primary_delivery_id IS NULL
             AND (owed.mail_disposition IS NULL
                  OR owed.mail_disposition IN ('held', 'automatic', 'uncertain', 'staff', 'review')))
            OR (owed.mail_reason IN ('first', 'money')
                AND owed.primary_delivery_id IS NULL
                AND (owed.mail_disposition IS NULL
                     OR owed.mail_disposition IN ('automatic', 'uncertain', 'staff', 'review')))
            OR (owed.mail_reason IN ('first', 'money')
                AND owed.mail_disposition = 'opened'
                AND NOT EXISTS (
                  SELECT 1
                    FROM public.email_send_logs l
                   WHERE l.tenant_id = owed.tenant_id
                     AND l.idempotency_key = 'receipt-reissue/' || owed.successor_facts_id::text
                     AND (l.status NOT IN ('pending', 'not_sent')
                          OR l.claimed_at IS NOT NULL
                          OR l.sent_at IS NOT NULL)
                ))) THEN
      UPDATE private.receipt_reissues
         SET successor_facts_id = next_id,
             completed_at = pg_catalog.clock_timestamp(),
             mail_reason = owed.mail_reason
       WHERE id = task.id;
      UPDATE private.receipt_reissues
         SET mail_disposition = 'superseded'
       WHERE id = owed.id;
    ELSE
      UPDATE private.receipt_reissues
         SET successor_facts_id = next_id,
             completed_at = pg_catalog.clock_timestamp()
       WHERE id = task.id;
    END IF;
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION private.due_receipt_reissues(p_limit integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  task record;
  decision text;
  admission record;
  due jsonb := '[]'::jsonb;
BEGIN
  UPDATE private.receipt_reissues q
     SET mail_disposition = 'ineligible'
   WHERE q.id IN (
     SELECT o.id
       FROM private.receipt_reissues o
      WHERE o.previous_facts_id IS NOT NULL
        AND o.successor_facts_id IS NOT NULL
        AND o.primary_delivery_id IS NULL
        AND (o.mail_disposition IS NULL OR o.mail_disposition = 'uncertain')
        AND EXISTS (
          SELECT 1
            FROM public.gift_receipt_facts s
            JOIN public.gift_receipt_facts n
              ON (n.tenant_id, n.posted_gift_id) = (s.tenant_id, s.posted_gift_id)
             AND n.facts_version > s.facts_version
           WHERE (s.tenant_id, s.id) = (o.tenant_id, o.successor_facts_id)
        )
        AND NOT EXISTS (
          SELECT 1
            FROM private.receipt_reissues w
           WHERE (w.tenant_id, w.posted_gift_id) = (o.tenant_id, o.posted_gift_id)
             AND w.previous_facts_id = o.successor_facts_id
             AND w.completed_at IS NULL
        )
      ORDER BY o.id
      LIMIT GREATEST(COALESCE(p_limit, 0), 0)
        FOR UPDATE SKIP LOCKED
   );
  FOR task IN
    SELECT q.id, q.tenant_id, q.posted_gift_id, q.successor_facts_id, q.mail_reason, g.staged_gift_id, f.donor_id
      FROM private.receipt_reissues q
      JOIN public.posted_gifts g ON (g.tenant_id, g.id) = (q.tenant_id, q.posted_gift_id)
      JOIN public.gift_receipt_facts f ON (f.tenant_id, f.id) = (q.tenant_id, q.successor_facts_id)
     WHERE q.previous_facts_id IS NOT NULL
       AND (q.mail_disposition IS NULL OR q.mail_disposition = 'uncertain')
       AND EXISTS (
         SELECT 1
           FROM public.gift_receipt_files r
          WHERE (r.tenant_id, r.facts_id) = (f.tenant_id, f.id)
            AND r.status = 'ready'
       )
       AND NOT EXISTS (
         SELECT 1
           FROM private.receipt_reissues w
          WHERE (w.tenant_id, w.posted_gift_id) = (q.tenant_id, q.posted_gift_id)
            AND w.previous_facts_id = q.successor_facts_id
            AND w.completed_at IS NULL
       )
     ORDER BY (q.mail_disposition IS NOT DISTINCT FROM 'uncertain'), q.requested_at, q.previous_facts_id, q.id
     LIMIT p_limit
     FOR UPDATE OF q SKIP LOCKED
  LOOP
    IF authz.receipt_version_obsolete(task.tenant_id, task.staged_gift_id, task.successor_facts_id::text) THEN
      IF EXISTS (
        SELECT 1
          FROM private.receipt_reissues w
         WHERE (w.tenant_id, w.posted_gift_id) = (task.tenant_id, task.posted_gift_id)
           AND w.previous_facts_id = task.successor_facts_id
           AND w.completed_at IS NULL
      ) THEN
        CONTINUE;
      END IF;
      decision := 'ineligible';
    ELSIF task.mail_reason IN ('first', 'money') THEN
      decision := NULL;
      IF task.mail_reason = 'first' THEN
        decision := private.reissue_delivery_disposition(task.tenant_id, task.staged_gift_id, task.donor_id);
        IF decision NOT IN ('staff', 'uncertain') THEN
          decision := NULL;
        END IF;
      END IF;
      IF decision IS NULL THEN
        SELECT a.* INTO admission
          FROM private.receipt_target_admission(task.tenant_id, task.successor_facts_id) a;
        IF admission.is_current IS NOT TRUE
           OR admission.file_id IS NULL
           OR admission.staged_gift_id IS DISTINCT FROM task.staged_gift_id THEN
          CONTINUE;
        END IF;
        decision := 'automatic';
      END IF;
    ELSE
      decision := private.reissue_delivery_disposition(task.tenant_id, task.staged_gift_id, task.donor_id);
    END IF;
    IF decision = 'automatic' THEN
      due := due || pg_catalog.jsonb_build_object(
        'tenant_id', task.tenant_id,
        'staged_gift_id', task.staged_gift_id,
        'facts_id', task.successor_facts_id
      );
      UPDATE private.receipt_reissues
         SET mail_disposition = NULL,
             requested_at = pg_catalog.clock_timestamp()
       WHERE id = task.id;
    ELSIF decision = 'uncertain' THEN
      UPDATE private.receipt_reissues
         SET mail_disposition = 'uncertain',
             requested_at = pg_catalog.clock_timestamp()
       WHERE id = task.id;
    ELSE
      UPDATE private.receipt_reissues
         SET mail_disposition = COALESCE(decision, 'ineligible')
       WHERE id = task.id;
    END IF;
  END LOOP;
  RETURN due;
END $$;

CREATE FUNCTION private.due_receipt_targets(p_limit integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  task record;
  admission record;
  wanted integer := GREATEST(COALESCE(p_limit, 0), 0);
  due jsonb := '[]'::jsonb;
BEGIN
  UPDATE private.receipt_reissues q
     SET mail_disposition = CASE
       WHEN EXISTS (
         SELECT 1
           FROM public.gift_receipt_facts h
          WHERE (h.tenant_id, h.posted_gift_id) = (q.tenant_id, q.posted_gift_id)
            AND h.fact_reason = 'void'
            AND NOT EXISTS (
              SELECT 1
                FROM public.gift_receipt_facts n
               WHERE (n.tenant_id, n.posted_gift_id) = (h.tenant_id, h.posted_gift_id)
                 AND n.facts_version > h.facts_version
            )
       ) THEN 'not_due'
       ELSE 'superseded'
     END
   WHERE q.id IN (
     SELECT o.id
       FROM private.receipt_reissues o
      WHERE o.previous_facts_id IS NULL
        AND o.successor_facts_id IS NOT NULL
        AND o.primary_delivery_id IS NULL
        AND (o.mail_disposition IS NULL
             OR o.mail_disposition IN ('held', 'automatic', 'uncertain', 'staff', 'review'))
        AND EXISTS (
          SELECT 1
            FROM public.gift_receipt_facts s
            JOIN public.gift_receipt_facts n
              ON (n.tenant_id, n.posted_gift_id) = (s.tenant_id, s.posted_gift_id)
             AND n.facts_version > s.facts_version
           WHERE (s.tenant_id, s.id) = (o.tenant_id, o.successor_facts_id)
        )
      ORDER BY o.id
      LIMIT wanted
        FOR UPDATE SKIP LOCKED
   );
  IF wanted = 0 THEN
    RETURN due;
  END IF;
  FOR task IN
    SELECT q.id, q.tenant_id, q.successor_facts_id, q.mail_reason
      FROM private.receipt_reissues q
     WHERE q.previous_facts_id IS NULL
       AND q.successor_facts_id IS NOT NULL
       AND q.primary_delivery_id IS NULL
       AND q.mail_disposition IS NULL
       AND (q.next_attempt_at IS NULL OR q.next_attempt_at <= pg_catalog.clock_timestamp())
     ORDER BY q.next_attempt_at NULLS FIRST, q.id
       FOR UPDATE OF q SKIP LOCKED
  LOOP
    SELECT a.* INTO admission
      FROM private.receipt_target_admission(task.tenant_id, task.successor_facts_id) a;
    IF admission.is_current IS TRUE
       AND admission.file_id IS NOT NULL
       AND admission.staged_gift_id IS NOT NULL THEN
      due := due || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
        'tenant_id', task.tenant_id,
        'staged_gift_id', admission.staged_gift_id,
        'posted_gift_id', admission.posted_gift_id,
        'donor_id', admission.donor_id,
        'mail_reason', task.mail_reason,
        'facts_id', task.successor_facts_id,
        'facts_version', admission.facts_version,
        'file_id', admission.file_id,
        'template_version', admission.template_version,
        'sha256', admission.sha256
      ));
      EXIT WHEN pg_catalog.jsonb_array_length(due) >= wanted;
    END IF;
  END LOOP;
  RETURN due;
END $$;
ALTER FUNCTION private.due_receipt_targets(integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.due_receipt_targets(integer) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE OR REPLACE FUNCTION public.mail_delivery_sweep(p_limit integer, p_purpose text, p_source_kind text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_expired INTEGER;
  v_batch INTEGER;
  v_purged INTEGER := 0;
  v_rows JSONB;
BEGIN
  UPDATE public.email_send_logs AS l
     SET status = 'unknown',
         error_code = CASE l.status
           WHEN 'submitting' THEN 'outcome_unknown'
           ELSE 'not_taken_up'
         END,
         error_message = NULL
   WHERE l.purpose IS NOT NULL
     AND l.status IN ('pending', 'submitting')
     AND l.requested_at <= v_now - INTERVAL '23 hours';
  GET DIAGNOSTICS v_expired = ROW_COUNT;

  LOOP
    DELETE FROM private.mail_event_holds AS h
     WHERE h.id IN (
       SELECT o.id
         FROM private.mail_event_holds AS o
        WHERE o.received_at < v_now - INTERVAL '90 days'
        ORDER BY o.received_at, o.id
        LIMIT 500
          FOR UPDATE SKIP LOCKED
     );
    GET DIAGNOSTICS v_batch = ROW_COUNT;
    v_purged := v_purged + v_batch;
    EXIT WHEN v_batch < 500
           OR pg_catalog.clock_timestamp() - v_now > INTERVAL '3 seconds';
  END LOOP;

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(w) ORDER BY w.requested_at, w.id), '[]'::JSONB)
    INTO v_rows
    FROM (
      SELECT l.id, l.tenant_id, l.purpose, l.source_kind, l.source_id,
             l.staged_gift_id, l.recipient_kind, l.recipient_id,
             l.idempotency_key AS submission_key, l.status, l.requested_at,
             l.resend_of
        FROM public.email_send_logs AS l
       WHERE l.purpose = p_purpose
         AND l.source_kind = p_source_kind
         AND (
           (l.status = 'pending' AND l.requested_at < v_now - INTERVAL '2 minutes')
           OR (l.status = 'submitting' AND l.claimed_at < v_now - INTERVAL '10 minutes')
         )
       ORDER BY l.requested_at, l.id
       LIMIT GREATEST(COALESCE(p_limit, 25), 0)
    ) AS w;

  RETURN pg_catalog.jsonb_build_object(
    'expired', v_expired, 'purged', v_purged, 'rows', v_rows,
    'reissues', CASE WHEN p_purpose='receipt' AND p_source_kind='staged_gift'
       THEN private.due_receipt_reissues(GREATEST(0,LEAST(p_limit,200)))
       ELSE '[]'::jsonb END,
    'targets', CASE WHEN p_purpose='receipt' AND p_source_kind='staged_gift'
       THEN private.due_receipt_targets(GREATEST(0,LEAST(p_limit,200)))
       ELSE '[]'::jsonb END
  );
END;
$function$;

CREATE FUNCTION private.register_receipt_target_delivery() RETURNS trigger
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  target private.receipt_reissues%ROWTYPE;
  admission record;
BEGIN
  IF NEW.metadata ? 'restriction_reissue' OR NEW.resend_of IS NOT NULL THEN
    RAISE EXCEPTION 'A queued receipt mail opens only on its own key.' USING ERRCODE = '40001';
  END IF;
  IF NEW.status = 'not_sent' AND NEW.error_code = 'sender_missing' THEN
    RAISE EXCEPTION 'Sender is not connected for receipt mail.' USING ERRCODE = '40001';
  END IF;
  SELECT q.*
    INTO target
    FROM private.receipt_reissues q
    JOIN public.posted_gifts g ON (g.tenant_id, g.id) = (q.tenant_id, q.posted_gift_id)
   WHERE q.tenant_id = NEW.tenant_id
     AND q.successor_facts_id::text = NEW.metadata->>'receipt_target'
     AND g.staged_gift_id = NEW.staged_gift_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Receipt mail is no longer due.' USING ERRCODE = '40001';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(target.posted_gift_id::text, 2681)
  );
  SELECT q.*
    INTO target
    FROM private.receipt_reissues q
   WHERE q.id = target.id
     FOR UPDATE;
  SELECT a.* INTO admission
    FROM private.receipt_target_admission(NEW.tenant_id, target.successor_facts_id) a;
  IF target.previous_facts_id IS NOT NULL
     OR target.mail_disposition IS NOT NULL
     OR target.primary_delivery_id IS NOT NULL
     OR NEW.idempotency_key IS DISTINCT FROM 'receipt-reissue/' || target.successor_facts_id::text
     OR NEW.recipient_kind IS DISTINCT FROM 'donor'
     OR NEW.recipient_id IS DISTINCT FROM admission.donor_id
     OR admission.is_current IS NOT TRUE
     OR admission.file_id IS NULL
     OR NEW.metadata->>'receipt_facts_id' IS DISTINCT FROM target.successor_facts_id::text
     OR NEW.metadata->>'receipt_facts_version' IS DISTINCT FROM admission.facts_version::text
     OR NEW.metadata->>'receipt_file_id' IS DISTINCT FROM admission.file_id::text
     OR NEW.metadata->>'receipt_template_version' IS DISTINCT FROM admission.template_version::text
     OR NEW.metadata->>'receipt_sha256' IS DISTINCT FROM admission.sha256 THEN
    RAISE EXCEPTION 'Receipt mail is no longer due.' USING ERRCODE = '40001';
  END IF;
  UPDATE private.receipt_reissues
     SET primary_delivery_id = NEW.id,
         mail_disposition = 'opened'
   WHERE id = target.id;
  RETURN NULL;
END $$;
ALTER FUNCTION private.register_receipt_target_delivery() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.register_receipt_target_delivery() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER open_receipt_target
  AFTER INSERT ON public.email_send_logs
  FOR EACH ROW
  WHEN (NEW.purpose = 'receipt' AND NEW.metadata ? 'receipt_target')
  EXECUTE FUNCTION private.register_receipt_target_delivery();

CREATE OR REPLACE FUNCTION private.check_reissued_receipt_open() RETURNS trigger
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.status='pending' AND NEW.metadata ? 'restriction_reissue'
     AND NEW.metadata->>'receipt_file_refusal'='corrected_receipt_file_unavailable' THEN
    NEW.status:='not_sent';
    NEW.error_code:='corrected_receipt_file_unavailable';
    NEW.error_message:='The corrected receipt has no verified PDF for this adjustment. No email was sent.';
  ELSIF NEW.status='pending' AND NEW.metadata ? 'restriction_reissue'
     AND NEW.metadata->>'receipt_file_refusal'='receipt_file_not_ready' THEN
    NEW.status:='not_sent';
    NEW.error_code:='receipt_file_not_ready';
    NEW.error_message:='The reissued receipt PDF could not be verified. No email was sent.';
  ELSIF NEW.status='pending' AND NOT (NEW.metadata ? 'restriction_reissue') AND NOT (NEW.metadata ? 'receipt_target') AND
     NOT (NEW.resend_of IS NOT NULL AND (NEW.metadata->>'reviewed_receipt') IS NOT DISTINCT FROM 'true') AND EXISTS (
      SELECT 1 FROM private.receipt_reissues q JOIN public.posted_gifts g ON (g.tenant_id,g.id)=(q.tenant_id,q.posted_gift_id)
        WHERE g.tenant_id=NEW.tenant_id AND g.staged_gift_id=NEW.staged_gift_id
          AND (q.previous_facts_id IS NOT NULL OR q.mail_disposition IS NULL OR q.mail_disposition = 'opened')
          AND q.successor_facts_id::text=NEW.metadata->>'receipt_facts_id') THEN
    NEW.status:='not_sent'; NEW.error_code:='receipt_delivery_requires_review';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION authz.receipt_target_log_current(p_tenant uuid, p_log uuid) RETURNS boolean
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.email_send_logs l
      JOIN public.posted_gifts g
        ON (g.tenant_id, g.staged_gift_id) = (l.tenant_id, l.staged_gift_id)
      JOIN public.gift_receipt_facts f
        ON (f.tenant_id, f.posted_gift_id) = (g.tenant_id, g.id)
     WHERE (l.tenant_id, l.id) = (p_tenant, p_log)
       AND l.purpose = 'receipt'
       AND f.id::text = l.metadata->>'receipt_target'
       AND f.fact_reason <> 'void'
       AND NOT EXISTS (
         SELECT 1
           FROM public.gift_receipt_facts n
          WHERE (n.tenant_id, n.posted_gift_id) = (f.tenant_id, f.posted_gift_id)
            AND n.facts_version > f.facts_version
       )
  )
$$;
ALTER FUNCTION authz.receipt_target_log_current(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION authz.receipt_target_log_current(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION authz.receipt_target_log_current(uuid, uuid) TO service_role, tenant_guard;

CREATE OR REPLACE FUNCTION public.receipt_attempt_can_project(p_candidate uuid, p_current uuid) RETURNS boolean
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = '' AS $$
  SELECT CASE
    WHEN EXISTS (
      SELECT 1 FROM public.email_send_logs AS t
       WHERE t.id = p_candidate AND t.purpose = 'receipt' AND t.metadata ? 'receipt_target'
    ) THEN
      p_current IS NOT DISTINCT FROM p_candidate OR COALESCE((
        SELECT authz.receipt_target_log_current(t.tenant_id, t.id)
          FROM public.email_send_logs AS t
         WHERE t.id = p_candidate
      ), false)
    ELSE p_current IS NULL OR p_current = p_candidate OR EXISTS (
    SELECT 1 FROM public.email_send_logs AS incoming
    JOIN public.email_send_logs AS prior ON prior.tenant_id = incoming.tenant_id
    LEFT JOIN public.contribution_receipt_snapshots AS ns
      ON ns.tenant_id = incoming.tenant_id AND ns.id = incoming.source_id AND incoming.purpose = 'updated_receipt'
    LEFT JOIN public.contribution_receipt_snapshots AS os
      ON os.tenant_id = prior.tenant_id AND os.id = prior.source_id AND prior.purpose = 'updated_receipt'
    LEFT JOIN public.contribution_adjustments AS na ON na.tenant_id = ns.tenant_id AND na.id = ns.adjustment_id
    LEFT JOIN public.contribution_adjustments AS oa ON oa.tenant_id = os.tenant_id AND oa.id = os.adjustment_id
    WHERE incoming.id = p_candidate AND prior.id = p_current
      AND CASE
        WHEN prior.purpose IS NULL THEN true
        WHEN prior.staged_gift_id IS DISTINCT FROM incoming.staged_gift_id THEN false
        WHEN incoming.source_id = prior.source_id AND incoming.source_kind = prior.source_kind THEN
          EXISTS (
            WITH RECURSIVE parents(id) AS (
              SELECT incoming.resend_of
              UNION
              SELECT l.resend_of FROM public.email_send_logs AS l JOIN parents ON parents.id = l.id
               WHERE l.tenant_id = incoming.tenant_id AND l.resend_of IS NOT NULL
            )
            SELECT 1 FROM parents WHERE id = prior.id
          )
        WHEN ns.id IS NOT NULL AND os.id IS NOT NULL THEN
          (COALESCE(na.created_at,ns.created_at),COALESCE(na.id,ns.id)) >
          (COALESCE(oa.created_at,os.created_at),COALESCE(oa.id,os.id))
        ELSE ns.id IS NOT NULL AND prior.purpose = 'receipt'
      END
    )
  END;
$$;

CREATE FUNCTION authz.receipt_target_withhold(p_tenant uuid, p_log uuid) RETURNS text
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  mail public.email_send_logs%ROWTYPE;
  target private.receipt_reissues%ROWTYPE;
  admission record;
BEGIN
  SELECT l.* INTO mail
    FROM public.email_send_logs l
   WHERE (l.tenant_id, l.id) = (p_tenant, p_log);
  SELECT q.* INTO target
    FROM private.receipt_reissues q
   WHERE (q.tenant_id, q.primary_delivery_id) = (p_tenant, p_log);
  IF mail.id IS NULL
     OR target.id IS NULL
     OR target.previous_facts_id IS NOT NULL
     OR target.successor_facts_id::text IS DISTINCT FROM mail.metadata->>'receipt_target' THEN
    RETURN 'receipt_proof_failed';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(target.posted_gift_id::text, 2681)
  );
  PERFORM r.id
     FROM public.gift_receipt_files r
    WHERE (r.tenant_id, r.facts_id) = (p_tenant, target.successor_facts_id)
    ORDER BY r.id
      FOR SHARE;
  SELECT a.* INTO admission
    FROM private.receipt_target_admission(p_tenant, target.successor_facts_id) a;
  IF admission.facts_version IS NULL OR admission.staged_gift_id IS DISTINCT FROM mail.staged_gift_id THEN
    RETURN 'receipt_proof_failed';
  END IF;
  IF admission.is_head IS NOT TRUE THEN
    RETURN CASE WHEN admission.head_void THEN 'receipt_not_due' ELSE 'receipt_superseded' END;
  END IF;
  IF admission.decision = 'pending_reissue' THEN
    RETURN 'receipt_superseded';
  END IF;
  IF admission.is_current IS NOT TRUE OR admission.file_id IS NULL THEN
    RETURN 'receipt_not_due';
  END IF;
  IF mail.idempotency_key IS DISTINCT FROM 'receipt-reissue/' || target.successor_facts_id::text
     OR mail.metadata->>'receipt_facts_id' IS DISTINCT FROM target.successor_facts_id::text
     OR mail.metadata->>'receipt_facts_version' IS DISTINCT FROM admission.facts_version::text
     OR mail.metadata->>'receipt_file_id' IS DISTINCT FROM admission.file_id::text
     OR mail.metadata->>'receipt_template_version' IS DISTINCT FROM admission.template_version::text
     OR mail.metadata->>'receipt_sha256' IS DISTINCT FROM admission.sha256 THEN
    RETURN 'receipt_proof_failed';
  END IF;
  RETURN NULL;
END $$;
ALTER FUNCTION authz.receipt_target_withhold(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION authz.receipt_target_withhold(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION authz.receipt_target_withhold(uuid, uuid) TO service_role, tenant_guard;

CREATE FUNCTION authz.reissued_receipt_owed(p_tenant uuid, p_log uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  mail public.email_send_logs%ROWTYPE;
  target private.receipt_reissues%ROWTYPE;
  admission record;
BEGIN
  SELECT l.* INTO mail
    FROM public.email_send_logs l
   WHERE (l.tenant_id, l.id) = (p_tenant, p_log);
  IF mail.id IS NULL OR mail.purpose IS DISTINCT FROM 'receipt' OR NOT (mail.metadata ? 'restriction_reissue') THEN
    RETURN false;
  END IF;
  SELECT q.* INTO target
    FROM private.receipt_reissues q
    JOIN public.posted_gifts g ON (g.tenant_id, g.id) = (q.tenant_id, q.posted_gift_id)
   WHERE q.tenant_id = p_tenant
     AND q.previous_facts_id IS NOT NULL
     AND q.successor_facts_id::text = mail.metadata->>'restriction_reissue'
     AND g.staged_gift_id = mail.staged_gift_id;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(target.posted_gift_id::text, 2681)
  );
  SELECT q.* INTO target
    FROM private.receipt_reissues q
   WHERE q.id = target.id;
  IF target.mail_reason NOT IN ('first', 'money')
     OR target.mail_disposition IS DISTINCT FROM 'opened'
     OR mail.idempotency_key IS DISTINCT FROM 'receipt-reissue/' || target.successor_facts_id::text
     OR mail.metadata->>'receipt_facts_id' IS DISTINCT FROM target.successor_facts_id::text
     OR (target.mail_reason = 'first' AND NOT authz.reissued_receipt_still_due(p_tenant, p_log)) THEN
    RETURN false;
  END IF;
  PERFORM r.id
     FROM public.gift_receipt_files r
    WHERE (r.tenant_id, r.facts_id) = (p_tenant, target.successor_facts_id)
    ORDER BY r.id
      FOR SHARE;
  SELECT a.* INTO admission
    FROM private.receipt_target_admission(p_tenant, target.successor_facts_id) a;
  RETURN admission.is_current IS TRUE
     AND admission.file_id IS NOT NULL
     AND admission.staged_gift_id IS NOT DISTINCT FROM mail.staged_gift_id
     AND mail.recipient_kind IS NOT DISTINCT FROM 'donor'
     AND mail.recipient_id IS NOT DISTINCT FROM admission.donor_id;
END $$;
ALTER FUNCTION authz.reissued_receipt_owed(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION authz.reissued_receipt_owed(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION authz.reissued_receipt_owed(uuid, uuid) TO service_role, tenant_guard;

CREATE OR REPLACE FUNCTION private.register_reissued_receipt_delivery() RETURNS trigger
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  target private.receipt_reissues%ROWTYPE;
  admission record;
BEGIN
  IF NEW.status = 'not_sent' AND NEW.error_code = 'sender_missing' THEN
    RAISE EXCEPTION 'Sender is not connected for receipt reissue.' USING ERRCODE = '40001';
  END IF;
  SELECT q.*
    INTO target
    FROM private.receipt_reissues q
    JOIN public.posted_gifts g ON (g.tenant_id, g.id) = (q.tenant_id, q.posted_gift_id)
   WHERE q.tenant_id = NEW.tenant_id
     AND q.successor_facts_id::text = NEW.metadata->>'restriction_reissue'
     AND g.staged_gift_id = NEW.staged_gift_id
     FOR UPDATE OF q;
  IF NOT FOUND
     OR target.previous_facts_id IS NULL
     OR target.mail_disposition IS NOT DISTINCT FROM 'held'
     OR NEW.idempotency_key IS DISTINCT FROM 'receipt-reissue/' || target.successor_facts_id::text
     OR (NEW.status IN ('pending', 'submitting') AND NEW.metadata->>'receipt_facts_id' IS DISTINCT FROM target.successor_facts_id::text) THEN
    RAISE EXCEPTION 'Receipt reissue is no longer due.' USING ERRCODE = '40001';
  END IF;
  IF target.mail_reason IN ('first', 'money') THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(target.posted_gift_id::text, 2681)
    );
    SELECT a.* INTO admission
      FROM private.receipt_target_admission(NEW.tenant_id, target.successor_facts_id) a;
    IF NEW.recipient_kind IS DISTINCT FROM 'donor'
       OR NEW.recipient_id IS DISTINCT FROM admission.donor_id
       OR admission.is_current IS NOT TRUE
       OR admission.file_id IS NULL
       OR (target.mail_reason = 'first'
           AND private.reissue_delivery_disposition(NEW.tenant_id, NEW.staged_gift_id, NEW.recipient_id) IN ('staff', 'uncertain')) THEN
      RAISE EXCEPTION 'Receipt reissue is no longer due.' USING ERRCODE = '40001';
    END IF;
  ELSIF authz.receipt_version_obsolete(NEW.tenant_id, NEW.staged_gift_id, target.successor_facts_id::text)
     OR EXISTS (
       SELECT 1
         FROM public.gift_receipt_facts f
        WHERE (f.tenant_id, f.posted_gift_id) = (target.tenant_id, target.posted_gift_id)
          AND f.facts_version > (
            SELECT a.facts_version
              FROM public.gift_receipt_facts a
             WHERE a.id = target.successor_facts_id
          )
     )
     OR private.reissue_delivery_disposition(NEW.tenant_id, NEW.staged_gift_id, NEW.recipient_id) IS DISTINCT FROM 'automatic' THEN
    RAISE EXCEPTION 'Receipt reissue is no longer due.' USING ERRCODE = '40001';
  END IF;
  UPDATE private.receipt_reissues
     SET mail_disposition = 'opened'
   WHERE id = target.id;
  RETURN NEW;
END $$;
ALTER FUNCTION private.register_reissued_receipt_delivery() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.register_reissued_receipt_delivery() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE OR REPLACE FUNCTION public.mail_delivery_claim(p_tenant_id uuid, p_id uuid, p_request_digest text, p_consent jsonb DEFAULT NULL::jsonb, p_refusal_message text DEFAULT NULL::text, p_withhold text DEFAULT NULL::text, p_take_up boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $function$
DECLARE
  v_row public.email_send_logs%ROWTYPE;
  v_now TIMESTAMPTZ;
  v_repeat BOOLEAN;
  v_error TEXT;
  v_withhold TEXT := p_withhold;
  v_donation UUID;
  v_gift_status TEXT;
  v_receipt_status TEXT;
  v_snapshot_adjustment UUID;
  v_donor uuid;
  v_fully_refunded boolean;
  v_corrected_payment TEXT;
  v_owed boolean := false;
BEGIN
  IF (p_consent IS NOT NULL AND (
    pg_catalog.jsonb_typeof(p_consent) IS DISTINCT FROM 'object'
    OR pg_catalog.jsonb_typeof(p_consent->'allowed') IS DISTINCT FROM 'boolean'
  )) OR (
    p_withhold IS NOT NULL AND p_withhold NOT IN ('gift_refunded', 'gift_not_posted')
  ) THEN
    RAISE EXCEPTION 'mail_request_invalid'
      USING ERRCODE = '22023';
  END IF;

  SELECT l.* INTO v_row
    FROM public.email_send_logs AS l
   WHERE l.tenant_id = p_tenant_id
     AND l.id = p_id
     AND l.purpose IS NOT NULL
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'mail_record_not_found'
      USING ERRCODE = '42501';
  END IF;

  IF v_row.resend_of IS NOT NULL AND authz.reconciled_receipt_parent_accepted(p_tenant_id,v_row.id) THEN
    v_withhold := 'receipt_already_accepted';
  END IF;
  IF v_row.purpose = 'updated_receipt' THEN
    SELECT g.donation_id, s.adjustment_id INTO v_donation, v_snapshot_adjustment
      FROM public.staged_gifts AS g
      JOIN public.contribution_receipt_snapshots AS s
        ON s.tenant_id = g.tenant_id AND s.donation_id = g.donation_id
       AND s.id = v_row.source_id AND s.kind = 'email'
     WHERE g.tenant_id = p_tenant_id AND g.id = v_row.staged_gift_id
       AND v_row.source_kind = 'receipt_snapshot';
    IF NOT FOUND OR NOT public.check_correction_receipt_claim_current(
         p_tenant_id, v_donation, v_snapshot_adjustment, v_row.source_id) THEN
      v_withhold := 'receipt_superseded';
    END IF;
  END IF;

  IF v_row.purpose IN ('receipt','updated_receipt') AND v_row.staged_gift_id IS NOT NULL THEN
    -- Lock the donation before the staged gift, also for an ordinary receipt.
    v_fully_refunded := public.mail_receipt_donation_refunded(v_row.id);
    SELECT g.donation_id, g.status, g.receipt_status, g.donor_id INTO v_donation, v_gift_status, v_receipt_status, v_donor
      FROM public.staged_gifts AS g
     WHERE g.tenant_id = p_tenant_id
       AND g.id = v_row.staged_gift_id
       FOR NO KEY UPDATE;
    -- A changed digest already ends as unknown below, including an abandoned take-up.
    IF (NOT FOUND OR v_row.recipient_kind IS DISTINCT FROM 'donor' OR v_donor IS DISTINCT FROM v_row.recipient_id)
       AND p_request_digest IS NOT DISTINCT FROM v_row.request_digest THEN
      v_withhold := 'receipt_recipient_changed';
    END IF;
  END IF;

  v_now := pg_catalog.clock_timestamp();

  IF NOT (
    v_row.requested_at > v_now - INTERVAL '23 hours'
    AND (
      v_row.status = 'pending'
      OR (
        v_row.status = 'submitting'
        AND v_row.claimed_at < v_now - INTERVAL '10 minutes'
      )
    )
  ) THEN
    RETURN pg_catalog.jsonb_build_object(
      'id', v_row.id, 'claimed', false, 'status', v_row.status,
      'error_code', v_row.error_code, 'message_id', v_row.resend_message_id
    );
  END IF;

  v_repeat := v_row.status = 'submitting';

  IF v_row.purpose = 'receipt' AND v_row.metadata ? 'receipt_target' THEN
    IF v_withhold IS NULL THEN
      v_withhold := authz.receipt_target_withhold(p_tenant_id, v_row.id);
    END IF;
    v_now := pg_catalog.clock_timestamp();
    IF v_withhold IS NULL AND v_row.requested_at <= v_now - INTERVAL '23 hours' THEN
      RETURN pg_catalog.jsonb_build_object(
        'id', v_row.id, 'claimed', false, 'status', v_row.status,
        'error_code', v_row.error_code, 'message_id', v_row.resend_message_id
      );
    END IF;
  ELSE
    IF v_donation IS NOT NULL THEN
      SELECT a.effective_values->>'paymentStatus' INTO v_corrected_payment
        FROM public.contribution_adjustments AS a
       WHERE a.tenant_id = p_tenant_id AND a.donation_id = v_donation
         AND a.status = 'applied' AND a.effective_values->>'paymentStatus' IS NOT NULL
       ORDER BY a.created_at DESC, a.id DESC LIMIT 1;
    END IF;
    IF (v_fully_refunded OR v_gift_status = 'refunded' OR v_corrected_payment = 'refunded')
       AND (v_row.purpose = 'receipt' OR NOT public.receipt_donor_has_accepted(p_tenant_id,v_row.staged_gift_id,v_donor)) THEN
      v_withhold := 'gift_refunded';
    END IF;

    IF v_withhold IS NULL AND v_row.purpose = 'receipt' AND v_row.metadata ? 'restriction_reissue' THEN
      v_owed := authz.reissued_receipt_owed(p_tenant_id, v_row.id);
      v_now := pg_catalog.clock_timestamp();
      IF v_row.requested_at <= v_now - INTERVAL '23 hours' THEN
        RETURN pg_catalog.jsonb_build_object(
          'id', v_row.id, 'claimed', false, 'status', v_row.status,
          'error_code', v_row.error_code, 'message_id', v_row.resend_message_id
        );
      END IF;
    END IF;

    IF v_withhold IS NULL AND v_row.metadata ? 'restriction_reissue' AND NOT v_owed AND NOT authz.reissued_receipt_still_due(p_tenant_id,v_row.id) THEN
      v_withhold:='receipt_delivery_requires_review';
    END IF;
    IF v_withhold IS NULL AND v_row.purpose='receipt' AND authz.receipt_version_obsolete(p_tenant_id,v_row.staged_gift_id,
         v_row.metadata->>'receipt_facts_id') THEN
      v_withhold:='receipt_superseded';
    END IF;

    IF v_withhold IS NULL AND v_row.purpose = 'receipt' AND v_donation IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.contribution_adjustments AS a
       WHERE a.tenant_id = p_tenant_id AND a.donation_id = v_donation AND a.status = 'applied'
         AND a.receipt_decision IN ('replace_first','follow_up') AND a.receipt_action IN ('email','pdf')
         AND NOT EXISTS (
           SELECT 1 FROM public.contribution_adjustments AS completion
            WHERE (completion.tenant_id,completion.donation_id)=(a.tenant_id,a.donation_id)
              AND completion.status='applied' AND completion.receipt_decision='not_due'
              AND completion.effective_values->>'paymentStatus' IN ('completed','succeeded','success')
              AND (completion.created_at,completion.id)>(a.created_at,a.id)
              AND completion.created_at<=v_row.requested_at)
    ) THEN
      v_withhold := 'receipt_superseded';
    END IF;

    IF v_withhold IS NULL AND v_row.purpose = 'receipt' AND v_donation IS NOT NULL AND EXISTS (
      SELECT 1
        FROM public.contribution_receipt_snapshots AS s
        JOIN public.contribution_adjustments AS a
          ON a.tenant_id = s.tenant_id
         AND a.id = s.adjustment_id
       WHERE s.tenant_id = p_tenant_id
         AND s.donation_id = v_donation
         AND a.donation_id = v_donation
         AND a.status = 'applied'
    ) THEN
      v_withhold := 'receipt_superseded';
    END IF;

    IF v_row.purpose='receipt' AND v_donation IS NOT NULL AND NOT v_owed
       AND (v_withhold IS NULL OR v_withhold='gift_refunded') AND EXISTS (
         SELECT 1 FROM public.posted_gifts g JOIN public.gift_receipt_facts f
           ON f.tenant_id=g.tenant_id AND f.posted_gift_id=g.id
          WHERE g.tenant_id=p_tenant_id AND g.donation_id=v_donation AND f.facts_version>1
            AND f.fact_reason IN ('refund','dispute','void')) THEN
      v_withhold:='receipt_superseded';
    END IF;
  END IF;
  IF v_withhold IS NOT NULL THEN
    UPDATE public.email_send_logs AS l
       SET status = CASE WHEN v_repeat THEN 'unknown' ELSE 'not_sent' END,
           error_code = v_withhold,
           error_message = NULL
     WHERE l.id = v_row.id
    RETURNING l.* INTO v_row;
    RETURN pg_catalog.jsonb_build_object(
      'id', v_row.id, 'claimed', false, 'withheld', true,
      'status', v_row.status, 'error_code', v_row.error_code,
      'message_id', v_row.resend_message_id
    );
  END IF;

  IF p_request_digest IS DISTINCT FROM v_row.request_digest THEN
    UPDATE public.email_send_logs AS l
       SET status = 'unknown',
           error_code = 'request_changed',
           error_message = NULL
     WHERE l.id = v_row.id
    RETURNING l.* INTO v_row;
    RETURN pg_catalog.jsonb_build_object(
      'id', v_row.id, 'claimed', false, 'status', v_row.status,
      'error_code', v_row.error_code, 'message_id', v_row.resend_message_id
    );
  END IF;

  IF (p_consent->>'allowed')::BOOLEAN IS FALSE THEN
    v_error := CASE
      WHEN v_repeat THEN 'refused_after_call'
      ELSE COALESCE(p_consent->>'reason', 'consent_refused')
    END;
    UPDATE public.email_send_logs AS l
       SET status = CASE WHEN v_repeat THEN 'unknown' ELSE 'suppressed' END,
           error_code = v_error,
           error_message = NULL,
           consent = p_consent || pg_catalog.jsonb_build_object('at_open', l.consent)
     WHERE l.id = v_row.id
    RETURNING l.* INTO v_row;
    IF NOT v_repeat AND v_row.staged_gift_id IS NOT NULL THEN
      UPDATE public.staged_gifts AS g
         SET receipt_status = 'suppressed',
             receipt_send_log_id = NULL,
             last_error_code = v_error,
             last_error_message = NULLIF(p_refusal_message, ''),
             updated_at = pg_catalog.clock_timestamp()
       WHERE g.tenant_id = p_tenant_id
         AND g.id = v_row.staged_gift_id
         AND g.receipt_status IS DISTINCT FROM 'sent'
         AND public.receipt_attempt_can_project(v_row.id,g.receipt_send_log_id)
         AND g.last_error_code IS DISTINCT FROM 'email.failed';
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'id', v_row.id, 'claimed', false, 'refused', true,
      'status', v_row.status, 'error_code', v_row.error_code,
      'message_id', v_row.resend_message_id
    );
  END IF;

  UPDATE public.email_send_logs AS l
     SET status = 'submitting',
         claimed_at = v_now,
         retry_count = l.retry_count + CASE WHEN v_repeat THEN 1 ELSE 0 END
   WHERE l.id = v_row.id
  RETURNING l.* INTO v_row;

  RETURN pg_catalog.jsonb_build_object(
    'id', v_row.id, 'claimed', true, 'status', v_row.status,
    'repeat', v_repeat, 'submission_key', v_row.idempotency_key,
    'address_format', v_row.metadata->'address_format',
    'claimed_at', v_row.claimed_at
  );
END;
$function$;

COMMIT;
