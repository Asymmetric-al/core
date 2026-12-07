-- AL-2681 WP8b P6a: release restriction-aware receipt readers and workers after this file.
-- The legacy service-role claim and the anchored tenant-guard claim resolve their
-- receipt predicates in authz. Those predicates read private evidence as their owner.
-- Before locking the donation, a receipt follow-up takes KEY SHARE on the latest childless attempt if it qualifies as a parent.
-- A restriction locks open staged gifts in UUID order, then worker Parties in UUID order.
-- It queues the immutable predecessor without locking the posted gift. The file worker
-- takes the posted-gift version lock separately and does not take Party row locks.
-- The WP8c Piece 7a financial claim (20270120010000) must already be installed.
-- Building the partial designation GIN index takes SHARE on gift_receipt_facts.
-- Each file claim or hold budgets 3.5 seconds for historical discovery, independently of its render limit.
-- Existing table locks: ACCESS EXCLUSIVE on gift_receipt_files (cooldown) and on
-- gift_receipt_facts when extending its legacy reason CHECK, SHARE UPDATE EXCLUSIVE for
-- CHECK validation. Trigger installation takes SHARE ROW EXCLUSIVE on public.parties,
-- email_send_logs and gift_receipt_facts. Foreign keys also take SHARE ROW EXCLUSIVE on
-- public.tenants, gift_receipt_facts and email_send_logs. Backfill takes ROW SHARE on
-- staged_gifts and parties for ordered tuple locks, and ROW EXCLUSIVE on staged_gift_holds
-- and staged_gifts when recording a hold. Rollback drains the two work/evidence tables
-- under ACCESS EXCLUSIVE and holds SHARE on gift_receipt_files and gift_receipt_facts
-- until rollback commits. Routine replacements retain catalog marks and ACLs.
-- One local receipt manager may attest to a verified provider case. Stored events are
-- verified in SQL. A later acceptance cancels an unsubmitted authorized resend.
-- A rollback with work, evidence or issued versions pauses the new workers and keeps
-- this schema. Older readers still withhold unsafe print evidence; keep mail disabled.
-- On a pristine schema only, drain commands and workers before running the inline Down.
-- Every line of a void receipt must carry a numeric zero, including fee lines.
-- Financial successors withhold correction mail. A label-only reissue admits a later
-- correction and email snapshot. Retry advances the snapshot time but leaves the adjustment time intact.
-- Down:
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
-- LOCK TABLE private.receipt_resend_authorizations,private.receipt_reissues IN ACCESS EXCLUSIVE MODE;
-- LOCK TABLE public.gift_receipt_files,public.gift_receipt_facts IN SHARE MODE;
-- DO $guard$
-- BEGIN
--   IF EXISTS(SELECT 1 FROM private.receipt_resend_authorizations) OR EXISTS(SELECT 1 FROM private.receipt_reissues)
--     OR (to_regprocedure('private.serialize_receipt_fact_version()') IS NULL AND EXISTS(SELECT 1 FROM public.gift_receipt_facts WHERE fact_reason='worker_restricted'))
--     OR EXISTS(SELECT 1 FROM public.gift_receipt_files WHERE next_attempt_at IS NOT NULL) THEN
--     RAISE EXCEPTION 'Receipt reissue work or evidence is retained. Keep the schema and pause its workers.' USING ERRCODE='55000';
--   END IF;
-- END $guard$;
-- DO $edit$
-- DECLARE
--   source text := pg_catalog.pg_get_functiondef('public.check_correction_receipt_claim_current(uuid,uuid,uuid,uuid)'::regprocedure);
--   before_text constant text := $old$state.successor_id IS NOT NULL OR EXISTS (
--         SELECT 1 FROM public.gift_receipt_facts f
--         LEFT JOIN private.receipt_reissues r ON (r.tenant_id,r.successor_facts_id)=(f.tenant_id,f.id)
--         WHERE (f.tenant_id,f.posted_gift_id)=(g.tenant_id,g.id) AND f.facts_version>1
--           AND (f.fact_reason<>'worker_restricted' OR NOT EXISTS (
--             SELECT 1 FROM public.contribution_receipt_snapshots s
--             JOIN public.contribution_adjustments a
--               ON (a.tenant_id,a.donation_id,a.id)=(s.tenant_id,s.donation_id,s.adjustment_id)
--             WHERE (s.tenant_id,s.donation_id,s.id)=(g.tenant_id,g.donation_id,p_snapshot_id)
--               AND s.created_at>COALESCE(r.completed_at,f.created_at)
--               AND a.id=p_adjustment_id AND a.created_at>COALESCE(r.completed_at,f.created_at)
--           ))
--       )$old$;
--   after_text constant text := $new$state.revision>0$new$;
-- BEGIN
--   IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
--     RAISE EXCEPTION 'Unexpected definition of public.check_correction_receipt_claim_current(uuid,uuid,uuid,uuid)';
--   END IF;
--   EXECUTE pg_catalog.replace(source, before_text, after_text);
-- END $edit$;

-- DO $edit$
-- DECLARE
--   source text := pg_catalog.pg_get_functiondef('private.serialize_receipt_fact_version()'::regprocedure);
--   before_text constant text := $old$  IF NEW.fact_reason='void' AND EXISTS (
--     SELECT 1 FROM pg_catalog.jsonb_array_elements(NEW.lines_snapshot) AS line
--      WHERE (line->'amount_cents') IS DISTINCT FROM '0'::jsonb
--   ) THEN
--     RAISE EXCEPTION 'Every void receipt line must have a zero amount.' USING ERRCODE='23514';
--   END IF;
--   IF NEW.facts_version=1 AND prior.id IS NOT NULL THEN$old$;
--   after_text constant text := $new$  IF NEW.facts_version=1 AND prior.id IS NOT NULL THEN$new$;
-- BEGIN
--   IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
--     RAISE EXCEPTION 'Unexpected definition of private.serialize_receipt_fact_version()';
--   END IF;
--   EXECUTE pg_catalog.replace(source, before_text, after_text);
-- END $edit$;

-- DO $edit$
-- DECLARE
--   source text := pg_catalog.pg_get_functiondef('private.require_mail_source(uuid,uuid,jsonb)'::regprocedure);
--   before_text constant text := $old$  IF v_parent IS NULL AND v_purpose IN ('receipt','updated_receipt')
--      AND (p_request->>'follow_up')::boolean THEN
--     PERFORM 1 FROM public.email_send_logs parent
--       WHERE parent.tenant_id=p_tenant_id AND parent.status IN ('failed','not_sent','suppressed')
--         AND parent.id=(
--           SELECT leaf.id FROM public.email_send_logs leaf
--            WHERE (leaf.tenant_id,leaf.purpose,leaf.source_kind,leaf.source_id)=(p_tenant_id,v_purpose,v_kind,p_id)
--              AND NOT EXISTS (SELECT 1 FROM public.email_send_logs child
--                WHERE (child.tenant_id,child.resend_of)=(leaf.tenant_id,leaf.id))
--            ORDER BY leaf.requested_at DESC,leaf.id DESC LIMIT 1
--         )
--       FOR KEY SHARE OF parent;
--   END IF;
--   -- Lock the donation before taking shared locks on the staged gift and donor.
--   IF v_gift IS NOT NULL THEN
--     SELECT d.id INTO v_donation$old$;
--   after_text constant text := $new$  -- Delivery operations can update the gift after reading it. Serialize on its
--   -- donation first so that two readers never have to upgrade shared gift locks.
--   IF v_gift IS NOT NULL THEN
--     SELECT d.id INTO v_donation$new$;
-- BEGIN
--   IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
--     RAISE EXCEPTION 'Unexpected definition of private.require_mail_source(uuid,uuid,jsonb)';
--   END IF;
--   EXECUTE pg_catalog.replace(source, before_text, after_text);
-- END $edit$;
-- DO $edit$
-- DECLARE
--   source text := pg_catalog.pg_get_functiondef('public.mail_delivery_open(uuid,jsonb)'::regprocedure);
--   before_text constant text := $old$    SELECT
--       p_tenant_id,
--       v_key,
--       pg_catalog.gen_random_uuid()::TEXT,
--       v_status,
--       1,
--       COALESCE(p_request->>'message_type', 'transactional'),
--       NULLIF(p_request->>'template_id', ''),
--       NULLIF(p_request->>'template_version_id', '')::UUID,
--       v_requested_at,
--       v_error,
--       CASE WHEN v_status = 'not_sent' THEN 'No sender is connected for this organization.' END,
--       0,
--       COALESCE(p_request->'metadata', '{}'::JSONB),
--       v_purpose,
--       v_source_kind,
--       v_source_id,
--       v_gift,
--       v_recipient_kind,
--       v_recipient_id,
--       NULLIF(p_request->>'artifact_id', '')::UUID,
--       v_consent,
--       v_resend_of,
--       p_request->>'request_digest'
--     WHERE v_gift IS NULL OR NOT EXISTS (
--       SELECT 1 FROM public.email_send_logs l
--        WHERE l.tenant_id=p_tenant_id AND l.idempotency_key=v_key
--     )$old$;
--   after_text constant text := $new$    VALUES (
--       p_tenant_id,
--       v_key,
--       pg_catalog.gen_random_uuid()::TEXT,
--       v_status,
--       1,
--       COALESCE(p_request->>'message_type', 'transactional'),
--       NULLIF(p_request->>'template_id', ''),
--       NULLIF(p_request->>'template_version_id', '')::UUID,
--       v_requested_at,
--       v_error,
--       CASE WHEN v_status = 'not_sent' THEN 'No sender is connected for this organization.' END,
--       0,
--       COALESCE(p_request->'metadata', '{}'::JSONB),
--       v_purpose,
--       v_source_kind,
--       v_source_id,
--       v_gift,
--       v_recipient_kind,
--       v_recipient_id,
--       NULLIF(p_request->>'artifact_id', '')::UUID,
--       v_consent,
--       v_resend_of,
--       p_request->>'request_digest'
--     )$new$;
-- BEGIN
--   IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
--     RAISE EXCEPTION 'Unexpected definition of public.mail_delivery_open(uuid,jsonb)';
--   END IF;
--   EXECUTE pg_catalog.replace(source, before_text, after_text);
-- END $edit$;

-- DO $edit$
-- DECLARE
--   source text := pg_catalog.pg_get_functiondef('private.mail_delivery_apply_status(uuid,uuid,text,text,timestamptz,text)'::regprocedure);
--   before_text constant text := $old$NULLIF(v_evidence.failure_reason,'')$old$;
--   after_text constant text := $new$NULLIF(COALESCE(v_evidence.failure_reason,
--           CASE WHEN v_type='email.failed' AND v_evidence.occurred_at=v_occurred THEN v_reason END,
--           CASE WHEN v_initial_code='email.failed' THEN v_initial_reason END),'')$new$;
-- BEGIN
--   IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
--     RAISE EXCEPTION 'Unexpected definition of private.mail_delivery_apply_status(uuid,uuid,text,text,timestamptz,text)';
--   END IF;
--   EXECUTE pg_catalog.replace(source, before_text, after_text);
-- END $edit$;

-- DO $edit$
-- DECLARE
--   source text := pg_catalog.pg_get_functiondef('public.mail_delivery_apply_event(jsonb)'::regprocedure);
--   before_text constant text := $old$  IF v_duplicate AND v_type='email.failed' AND NOT v_sign_in AND v_failure_reason IS NOT NULL THEN
--     UPDATE public.email_events e SET failure_reason=v_failure_reason WHERE e.tenant_id=v_row.tenant_id
--       AND e.resend_message_id=v_message AND e.event_type=v_type AND e.resend_event_id IN (v_event,v_legacy)
--       AND e.occurred_at=v_occurred AND e.failure_reason IS NULL;
--   END IF;

--   PERFORM private.mail_delivery_apply_status($old$;
--   after_text constant text := $new$  PERFORM private.mail_delivery_apply_status($new$;
-- BEGIN
--   IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
--     RAISE EXCEPTION 'Unexpected definition of public.mail_delivery_apply_event(jsonb)';
--   END IF;
--   EXECUTE pg_catalog.replace(source, before_text, after_text);
-- END $edit$;

-- DO $edit$
-- DECLARE
--   source text := pg_catalog.pg_get_functiondef('public.claim_correction_receipt_snapshot(uuid,uuid,uuid,text,jsonb,boolean,integer)'::regprocedure);
--   before_text constant text := $old$AND NOT public.receipt_donor_has_accepted(p_tenant_id,g.id,g.donor_id)$old$;
--   after_text constant text := $new$AND g.receipt_status IS DISTINCT FROM 'sent'$new$;
-- BEGIN
--   IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
--     RAISE EXCEPTION 'Unexpected definition of public.claim_correction_receipt_snapshot(uuid,uuid,uuid,text,jsonb,boolean,integer)';
--   END IF;
--   EXECUTE pg_catalog.replace(source, before_text, after_text);
-- END $edit$;

-- DO $edit$
-- DECLARE
--   source text := pg_catalog.pg_get_functiondef('public.mail_delivery_claim(uuid,uuid,text,jsonb,text,text,boolean)'::regprocedure);
--   before_text constant text := $old$(v_row.purpose = 'receipt' OR NOT public.receipt_donor_has_accepted(p_tenant_id,v_row.staged_gift_id,v_donor))$old$;
--   after_text constant text := $new$(v_row.purpose = 'receipt' OR v_receipt_status IS DISTINCT FROM 'sent')$new$;
-- BEGIN
--   IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
--     RAISE EXCEPTION 'Unexpected definition of public.mail_delivery_claim(uuid,uuid,text,jsonb,text,text,boolean)';
--   END IF;
--   EXECUTE pg_catalog.replace(source, before_text, after_text);
-- END $edit$;

-- DROP FUNCTION public.receipt_donor_has_accepted(uuid,uuid,uuid);

-- DO $edit$
-- DECLARE
--   source text := pg_catalog.pg_get_functiondef('public.gift_receipt_file_hold()'::regprocedure);
--   before_text constant text := $old$  PERFORM private.process_receipt_reissues(10);
--   UPDATE public.gift_receipt_files AS r
--      SET pending_reason = 'renderer_not_configured',
--          updated_at = pg_catalog.now()
--    WHERE r.status = 'pending'
--      AND r.pending_reason = 'awaiting_render'
--      AND NOT EXISTS (
--        SELECT 1 FROM private.receipt_reissues q
--         WHERE q.previous_facts_id = r.facts_id
--      )
--      AND NOT EXISTS (
--        SELECT 1 FROM public.gift_receipt_facts cur
--        JOIN public.gift_receipt_facts newer
--          ON (newer.tenant_id, newer.posted_gift_id) = (cur.tenant_id, cur.posted_gift_id)
--         AND newer.facts_version > cur.facts_version
--         WHERE (cur.tenant_id, cur.id) = (r.tenant_id, r.facts_id)
--      );$old$;
--   after_text constant text := $new$  UPDATE public.gift_receipt_files AS r
--      SET pending_reason = 'renderer_not_configured',
--          updated_at = pg_catalog.now()
--    WHERE r.status = 'pending'
--      AND r.pending_reason = 'awaiting_render';$new$;
-- BEGIN
--   IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
--     RAISE EXCEPTION 'Unexpected definition of public.gift_receipt_file_hold()';
--   END IF;
--   EXECUTE pg_catalog.replace(source, before_text, after_text);
-- END $edit$;

-- DROP TRIGGER check_reissue_open ON public.email_send_logs;
-- DROP FUNCTION private.check_reissued_receipt_open();

-- DO $edit$
-- DECLARE
--   source text := pg_catalog.pg_get_functiondef('public.mail_delivery_claim(uuid,uuid,text,jsonb,text,text,boolean)'::regprocedure);
--   before_text constant text := $old$  IF v_withhold IS NULL AND v_row.metadata ? 'restriction_reissue' AND NOT authz.reissued_receipt_still_due(p_tenant_id,v_row.id) THEN
--     v_withhold:='receipt_delivery_requires_review';
--   END IF;
--   IF v_withhold IS NULL AND v_row.purpose='receipt' AND authz.receipt_version_obsolete$old$;
--   after_text constant text := $new$  IF v_withhold IS NULL AND v_row.purpose='receipt' AND authz.receipt_version_obsolete$new$;
-- BEGIN
--   IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
--     RAISE EXCEPTION 'Unexpected definition of public.mail_delivery_claim(uuid,uuid,text,jsonb,text,text,boolean)';
--   END IF;
--   EXECUTE pg_catalog.replace(source, before_text, after_text);
-- END $edit$;

-- DROP FUNCTION authz.reissued_receipt_still_due(uuid,uuid);

-- DROP FUNCTION public.receipt_file_reissue_pending(public.gift_receipt_files);

-- DO $edit$
-- DECLARE
--   source text := pg_catalog.pg_get_functiondef('public.mail_delivery_claim(uuid,uuid,text,jsonb,text,text,boolean)'::regprocedure);
--   before_text constant text := $old$  IF v_withhold IS NULL AND v_row.purpose='receipt' AND authz.receipt_version_obsolete(p_tenant_id,v_row.staged_gift_id,
--        v_row.metadata->>'receipt_facts_id') THEN
--     v_withhold:='receipt_superseded';
--   END IF;

--   IF v_withhold IS NULL AND v_row.purpose = 'receipt' AND v_donation IS NOT NULL AND EXISTS (
--     SELECT 1 FROM public.contribution_adjustments AS a$old$;
--   after_text constant text := $new$  IF v_withhold IS NULL AND v_row.purpose = 'receipt' AND v_donation IS NOT NULL AND EXISTS (
--     SELECT 1 FROM public.contribution_adjustments AS a$new$;
-- BEGIN
--   IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
--     RAISE EXCEPTION 'Unexpected definition of public.mail_delivery_claim(uuid,uuid,text,jsonb,text,text,boolean)';
--   END IF;
--   EXECUTE pg_catalog.replace(source, before_text, after_text);
-- END $edit$;

-- DO $edit$
-- DECLARE
--   source text := pg_catalog.pg_get_functiondef('public.mail_delivery_sweep(integer,text,text)'::regprocedure);
--   before_text constant text := $old$'expired', v_expired, 'purged', v_purged, 'rows', v_rows,
--     'reissues', CASE WHEN p_purpose='receipt' AND p_source_kind='staged_gift'
--        THEN private.due_receipt_reissues(GREATEST(0,LEAST(p_limit,200)))
--        ELSE '[]'::jsonb END$old$;
--   after_text constant text := $new$'expired', v_expired, 'purged', v_purged, 'rows', v_rows$new$;
-- BEGIN
--   IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
--     RAISE EXCEPTION 'Unexpected definition of public.mail_delivery_sweep(integer,text,text)';
--   END IF;
--   EXECUTE pg_catalog.replace(source, before_text, after_text);
-- END $edit$;

-- DROP TRIGGER open_reissue_delivery ON public.email_send_logs;
-- DROP FUNCTION private.register_reissued_receipt_delivery(),private.due_receipt_reissues(integer),authz.receipt_version_obsolete(uuid,uuid,text),private.reissue_delivery_disposition(uuid,uuid,uuid);

-- DO $edit$
-- DECLARE
--   source text := pg_catalog.pg_get_functiondef('public.mail_delivery_claim(uuid,uuid,text,jsonb,text,text,boolean)'::regprocedure);
--   before_text constant text := $old$  IF v_row.resend_of IS NOT NULL AND authz.reconciled_receipt_parent_accepted(p_tenant_id,v_row.id) THEN
--     v_withhold := 'receipt_already_accepted';
--   END IF;
--   IF v_row.purpose = 'updated_receipt' THEN$old$;
--   after_text constant text := $new$  IF v_row.purpose = 'updated_receipt' THEN$new$;
-- BEGIN
--   IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
--     RAISE EXCEPTION 'Unexpected definition of public.mail_delivery_claim(uuid,uuid,text,jsonb,text,text,boolean)';
--   END IF;
--   EXECUTE pg_catalog.replace(source, before_text, after_text);
-- END $edit$;

-- DO $edit$
-- DECLARE
--   source text := pg_catalog.pg_get_functiondef('public.mail_delivery_open(uuid,jsonb)'::regprocedure);
--   before_text constant text := $old$    IF COALESCE((p_request->>'reconciled')::boolean,false) AND
--        (v_prior.status <> 'unknown' OR NOT public.receipt_resend_authorized(p_tenant_id,v_prior.id,v_gift)) THEN
--       RAISE EXCEPTION 'Receipt delivery changed. Review its provider outcome.' USING ERRCODE='40001';
--     END IF;
--     IF v_prior.status IN ('pending','submitting') OR (v_prior.status='unknown' AND
--        NOT COALESCE((p_request->>'reconciled')::boolean,false)) THEN$old$;
--   after_text constant text := $new$    IF v_prior.status IN ('pending', 'submitting') THEN$new$;
-- BEGIN
--   IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
--     RAISE EXCEPTION 'Unexpected definition of public.mail_delivery_open(uuid,jsonb)';
--   END IF;
--   EXECUTE pg_catalog.replace(source, before_text, after_text);
-- END $edit$;

-- DO $edit$
-- DECLARE
--   source text := pg_catalog.pg_get_functiondef('public.mail_delivery_open(uuid,jsonb)'::regprocedure);
--   before_text constant text := $old$       AND l.source_id = v_source_id FOR SHARE;
--     IF NOT FOUND THEN$old$;
--   after_text constant text := $new$       AND l.source_id = v_source_id;
--     IF NOT FOUND THEN$new$;
-- BEGIN
--   IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
--     RAISE EXCEPTION 'Unexpected definition of public.mail_delivery_open(uuid,jsonb)';
--   END IF;
--   EXECUTE pg_catalog.replace(source, before_text, after_text);
-- END $edit$;

-- DROP FUNCTION public.receipt_resend_authorized(uuid,uuid,uuid);
-- DROP TRIGGER consume_receipt_resend_authorization ON public.email_send_logs;
-- DROP FUNCTION private.consume_receipt_resend_authorization(),authz.reconciled_receipt_parent_accepted(uuid,uuid);
-- DROP FUNCTION public.authorize_receipt_resend(uuid,uuid,text,text,text);
-- SET LOCAL ROLE tenant_guard;
-- DROP FUNCTION tenant_guard.authorize_receipt_resend(uuid,uuid,text,text,text);
-- RESET ROLE;
-- DROP FUNCTION private.record_receipt_non_delivery(uuid,uuid,text,text,text,uuid,uuid);
-- DROP TABLE private.receipt_resend_authorizations;

-- DO $edit$
-- DECLARE
--   source text := pg_catalog.pg_get_functiondef(to_regprocedure('private.posted_receipt_claim_current(uuid,uuid)'));
--   before_text constant text := $old$CASE WHEN f.fact_reason='worker_restricted' THEN COALESCE(private.receipt_worker_label(f.tenant_id,worker.id,l->>'label'),'Project')
--                  ELSE private.safe_receipt_designation(f.tenant_id,worker.id,l->>'label') END$old$;
--   after_text constant text := $new$private.safe_receipt_designation(f.tenant_id,worker.id,l->>'label')$new$;
-- BEGIN
--   IF source IS NULL THEN RETURN; END IF;
--   IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
--     RAISE EXCEPTION 'Unexpected definition of private.posted_receipt_claim_current(uuid,uuid)';
--   END IF;
--   EXECUTE pg_catalog.replace(source, before_text, after_text);
-- END $edit$;

-- DROP TRIGGER receipt_financial_projection ON public.gift_receipt_facts;
-- DROP FUNCTION private.queue_financial_receipt_reissue();

-- DO $edit$
-- DECLARE
--   source text := pg_catalog.pg_get_functiondef('public.gift_receipt_file_finish(uuid,uuid,text,bigint)'::regprocedure);
--   before_text constant text := $old$  IF EXISTS (SELECT 1 FROM private.receipt_reissues q
--              WHERE q.tenant_id=v_row.tenant_id AND q.previous_facts_id=v_row.facts_id)
--      OR EXISTS (SELECT 1 FROM public.gift_receipt_facts f JOIN public.gift_receipt_facts n
--                  ON (n.tenant_id,n.posted_gift_id)=(f.tenant_id,f.posted_gift_id) AND n.facts_version>f.facts_version
--                 WHERE f.id=v_row.facts_id AND f.tenant_id=v_row.tenant_id) THEN
--     RETURN pg_catalog.jsonb_build_object('outcome','stale_claim');
--   END IF;
--   IF v_row.status = 'ready' THEN$old$;
--   after_text constant text := $new$  IF v_row.status = 'ready' THEN$new$;
-- BEGIN
--   IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
--     RAISE EXCEPTION 'Unexpected definition of public.gift_receipt_file_finish(uuid,uuid,text,bigint)';
--   END IF;
--   EXECUTE pg_catalog.replace(source, before_text, after_text);
-- END $edit$;

-- DO $edit$
-- DECLARE
--   source text := pg_catalog.pg_get_functiondef('public.gift_receipt_file_claim(integer)'::regprocedure);
--   before_text constant text := $old$     WHERE r.status <> 'ready'
--        AND NOT EXISTS (SELECT 1 FROM private.receipt_reissues q
--                         WHERE q.tenant_id=f.tenant_id AND q.previous_facts_id=f.id)$old$;
--   after_text constant text := $new$     WHERE r.status <> 'ready'$new$;
-- BEGIN
--   IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
--     RAISE EXCEPTION 'Unexpected definition of public.gift_receipt_file_claim(integer)';
--   END IF;
--   EXECUTE pg_catalog.replace(source, before_text, after_text);
-- END $edit$;

-- DO $edit$
-- DECLARE
--   source text := pg_catalog.pg_get_functiondef('public.gift_receipt_file_claim(integer)'::regprocedure);
--   before_text constant text := $old$  PERFORM private.process_receipt_reissues(p_limit);

--   INSERT INTO public.gift_receipt_files (tenant_id, facts_id)$old$;
--   after_text constant text := $new$  INSERT INTO public.gift_receipt_files (tenant_id, facts_id)$new$;
-- BEGIN
--   IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
--     RAISE EXCEPTION 'Unexpected definition of public.gift_receipt_file_claim(integer)';
--   END IF;
--   EXECUTE pg_catalog.replace(source, before_text, after_text);
-- END $edit$;

-- DROP FUNCTION private.process_receipt_reissues(integer);
-- DROP FUNCTION private.scan_receipt_reissue_rollout(integer);

-- DROP TRIGGER receipt_publication_change ON public.parties;
-- DROP FUNCTION private.enqueue_worker_receipt_reissues();
-- DROP INDEX public.receipt_worker_designations;

-- DROP FUNCTION private.receipt_facts_need_reissue(public.gift_receipt_facts);
-- DROP FUNCTION public.receipt_file_frozen_projection(public.gift_receipt_files);
-- DROP FUNCTION private.receipt_projection_digest(uuid,jsonb);
-- DROP FUNCTION private.publication_safe_receipt_lines(uuid,jsonb);
-- DO $edit$
-- DECLARE source text := pg_get_functiondef('public.gift_receipt_file_claim(integer)'::regprocedure);
--   old_text constant text := $old$THEN private.receipt_worker_label(c.tenant_id,(e.line ->> 'missionary_id')::uuid,e.line ->> 'label')$old$;
-- BEGIN
--   IF array_length(string_to_array(source,old_text),1)<>2 THEN
--     RAISE EXCEPTION 'Unexpected worker label in public.gift_receipt_file_claim(integer)';
--   END IF;
--   EXECUTE replace(source,old_text,$new$THEN private.worker_published_name(
--                                                  c.tenant_id,
--                                                  NULLIF(e.line ->> 'missionary_id', '')::UUID
--                                                )$new$);
-- END $edit$;
-- DROP FUNCTION private.receipt_worker_label(uuid,uuid,text);

-- DROP TABLE private.receipt_reissue_rollout, private.receipt_reissues;
-- DO $check$
-- BEGIN
--   IF to_regprocedure('private.serialize_receipt_fact_version()') IS NULL THEN
--     ALTER TABLE public.gift_receipt_facts DROP CONSTRAINT gift_receipt_facts_reason_check,
--       ADD CONSTRAINT gift_receipt_facts_reason_check CHECK (fact_reason IN ('initial','correction','refund','dispute','void'));
--   END IF;
-- END $check$;

-- -- Existing human review evidence remains valid across rollback.

-- DO $edit$
-- DECLARE
--   source text := pg_catalog.pg_get_functiondef('tenant_guard.money_apply_payment_event(uuid)'::regprocedure);
--   before_text constant text := $old$        PERFORM p.id FROM public.parties p
--          WHERE p.tenant_id=v_intake.tenant_id AND p.id IN (
--            SELECT m.party_id FROM public.donation_intake_lines l
--            JOIN public.missionaries m ON m.tenant_id=l.tenant_id
--              AND m.id=private.line_worker_id(l.tenant_id,l.missionary_id,l.fund_id)
--            WHERE l.tenant_id=v_intake.tenant_id AND l.donation_id=v_intake.id)
--          ORDER BY p.id FOR SHARE OF p;
--         SELECT COALESCE(pg_catalog.array_agg(DISTINCT w.missionary_id), ARRAY[]::UUID[])$old$;
--   after_text constant text := $new$        SELECT COALESCE(pg_catalog.array_agg(DISTINCT w.missionary_id), ARRAY[]::UUID[])$new$;
-- BEGIN
--   IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
--     RAISE EXCEPTION 'Unexpected definition of tenant_guard.money_apply_payment_event(uuid)';
--   END IF;
--   EXECUTE pg_catalog.replace(source, before_text, after_text);
-- END $edit$;

-- GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
-- SET LOCAL ROLE tenant_guard;

-- DO $edit$
-- DECLARE
--   source text := pg_catalog.pg_get_functiondef('tenant_guard.resolve_gift_hold(uuid,uuid,text)'::regprocedure);
--   before_text constant text := $old$  PERFORM pg_catalog.set_config('app.gift_hold_resolution', '', true);

--   IF v_hold.reason = 'restricted_worker' THEN
--     PERFORM private.hold_restricted_gift_lines(v_ctx.tenant_id, v_hold.staged_gift_id, false);
--   END IF;

--   SELECT pg_catalog.count(*)$old$;
--   after_text constant text := $new$  PERFORM pg_catalog.set_config('app.gift_hold_resolution', '', true);

--   SELECT pg_catalog.count(*)$new$;
-- BEGIN
--   IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
--     RAISE EXCEPTION 'Unexpected definition of tenant_guard.resolve_gift_hold(uuid,uuid,text)';
--   END IF;
--   EXECUTE pg_catalog.replace(source, before_text, after_text);
-- END $edit$;

-- DO $edit$
-- DECLARE
--   source text := pg_catalog.pg_get_functiondef('tenant_guard.review_staged_gift_allocations(uuid,uuid,jsonb,timestamptz,text)'::regprocedure);
--   before_text constant text := $old$  PERFORM private.hold_restricted_gift_lines(v_ctx.tenant_id,p_staged_gift_id,true);
--   v_profile_id := private.caller_profile_id();$old$;
--   after_text constant text := $new$  v_profile_id := private.caller_profile_id();$new$;
-- BEGIN
--   IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
--     RAISE EXCEPTION 'Unexpected definition of tenant_guard.review_staged_gift_allocations(uuid,uuid,jsonb,timestamptz,text)';
--   END IF;
--   EXECUTE pg_catalog.replace(source, before_text, after_text);
-- END $edit$;

-- DO $edit$
-- DECLARE
--   source text := pg_catalog.pg_get_functiondef('tenant_guard.set_worker_identity(uuid,uuid,text,text,text,text,text,text,text)'::regprocedure);
--   before_text constant text := $old$  IF p_security_level IS NOT NULL AND p_security_level NOT IN ('standard','sensitive')
--      AND v_party.security_level IS DISTINCT FROM p_security_level THEN
--     FOREACH v_gift_id IN ARRAY v_open_gifts LOOP
--       PERFORM private.hold_restricted_gift_lines(p_tenant_id,v_gift_id,true);
--     END LOOP;
--   END IF;
--   RETURN pg_catalog.jsonb_build_object($old$;
--   after_text constant text := $new$  RETURN pg_catalog.jsonb_build_object($new$;
-- BEGIN
--   IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
--     RAISE EXCEPTION 'Unexpected definition of tenant_guard.set_worker_identity(uuid,uuid,text,text,text,text,text,text,text)';
--   END IF;
--   EXECUTE pg_catalog.replace(source, before_text, after_text);
-- END $edit$;

-- DO $edit$
-- DECLARE
--   source text := pg_catalog.pg_get_functiondef('tenant_guard.set_worker_identity(uuid,uuid,text,text,text,text,text,text,text)'::regprocedure);
--   before_text constant text := $old$  FOR attempt IN 1..5 LOOP
--     BEGIN
--       SELECT COALESCE(array_agg(g.id ORDER BY g.id),'{}'::uuid[]) INTO v_open_gifts
--         FROM (SELECT s.id FROM public.staged_gifts s
--                WHERE s.tenant_id=p_tenant_id AND s.id IN (SELECT private.open_gifts_for_worker_party(p_tenant_id,p_party_id))
--                ORDER BY s.id FOR UPDATE OF s) g;
--       PERFORM p.id FROM public.parties p WHERE p.tenant_id=p_tenant_id
--        AND (p.id=p_party_id OR p.id IN (
--          SELECT m.party_id FROM public.staged_gift_allocations a
--          LEFT JOIN public.funds f ON (f.tenant_id,f.id)=(a.tenant_id,a.fund_id)
--          JOIN public.missionaries m ON (m.tenant_id,m.id)=(a.tenant_id,COALESCE(a.missionary_id,f.missionary_id))
--          WHERE a.tenant_id=p_tenant_id AND a.staged_gift_id=ANY(v_open_gifts)))
--        ORDER BY p.id FOR UPDATE OF p;
--       IF EXISTS (SELECT 1 FROM private.open_gifts_for_worker_party(p_tenant_id,p_party_id) id
--                   WHERE NOT (id = ANY(v_open_gifts))) THEN
--         RAISE EXCEPTION 'Worker gift set changed' USING ERRCODE='P6001';
--       END IF;
--       EXIT;
--     EXCEPTION WHEN SQLSTATE 'P6001' THEN
--       IF attempt=5 THEN RAISE EXCEPTION 'Worker gifts changed during restriction. Retry.' USING ERRCODE='40001'; END IF;
--     END;
--   END LOOP;
--   SELECT p.id, p.security_level, p.security_level_source, p.public_alias, p.do_not_publish$old$;
--   after_text constant text := $new$  SELECT p.id, p.security_level, p.security_level_source, p.public_alias, p.do_not_publish$new$;
-- BEGIN
--   IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
--     RAISE EXCEPTION 'Unexpected definition of tenant_guard.set_worker_identity(uuid,uuid,text,text,text,text,text,text,text)';
--   END IF;
--   EXECUTE pg_catalog.replace(source, before_text, after_text);
-- END $edit$;

-- DO $edit$
-- DECLARE
--   source text := pg_catalog.pg_get_functiondef('tenant_guard.set_worker_identity(uuid,uuid,text,text,text,text,text,text,text)'::regprocedure);
--   before_text constant text := $old$  v_party RECORD;
--   v_open_gifts uuid[];
--   v_gift_id uuid;$old$;
--   after_text constant text := $new$  v_party RECORD;$new$;
-- BEGIN
--   IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
--     RAISE EXCEPTION 'Unexpected definition of tenant_guard.set_worker_identity(uuid,uuid,text,text,text,text,text,text,text)';
--   END IF;
--   EXECUTE pg_catalog.replace(source, before_text, after_text);
-- END $edit$;

-- DO $edit$
-- DECLARE
--   source text := pg_catalog.pg_get_functiondef('tenant_guard.restrict_worker_publication(uuid,uuid,text,text,boolean,text)'::regprocedure);
--   before_text constant text := $old$  IF p_security_level IS NOT NULL AND p_security_level NOT IN ('standard','sensitive')
--      AND v_party.security_level IS DISTINCT FROM p_security_level THEN
--     FOREACH v_gift_id IN ARRAY v_open_gifts LOOP
--       PERFORM private.hold_restricted_gift_lines(p_tenant_id,v_gift_id,true);
--     END LOOP;
--   END IF;
--   RETURN pg_catalog.jsonb_build_object($old$;
--   after_text constant text := $new$  RETURN pg_catalog.jsonb_build_object($new$;
-- BEGIN
--   IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
--     RAISE EXCEPTION 'Unexpected definition of tenant_guard.restrict_worker_publication(uuid,uuid,text,text,boolean,text)';
--   END IF;
--   EXECUTE pg_catalog.replace(source, before_text, after_text);
-- END $edit$;

-- DO $edit$
-- DECLARE
--   source text := pg_catalog.pg_get_functiondef('tenant_guard.restrict_worker_publication(uuid,uuid,text,text,boolean,text)'::regprocedure);
--   before_text constant text := $old$  FOR attempt IN 1..5 LOOP
--     BEGIN
--       SELECT COALESCE(array_agg(g.id ORDER BY g.id),'{}'::uuid[]) INTO v_open_gifts
--         FROM (SELECT s.id FROM public.staged_gifts s
--                WHERE s.tenant_id=p_tenant_id AND s.id IN (SELECT private.open_gifts_for_worker_party(p_tenant_id,p_party_id))
--                ORDER BY s.id FOR UPDATE OF s) g;
--       PERFORM p.id FROM public.parties p WHERE p.tenant_id=p_tenant_id
--        AND (p.id=p_party_id OR p.id IN (
--          SELECT m.party_id FROM public.staged_gift_allocations a
--          LEFT JOIN public.funds f ON (f.tenant_id,f.id)=(a.tenant_id,a.fund_id)
--          JOIN public.missionaries m ON (m.tenant_id,m.id)=(a.tenant_id,COALESCE(a.missionary_id,f.missionary_id))
--          WHERE a.tenant_id=p_tenant_id AND a.staged_gift_id=ANY(v_open_gifts)))
--        ORDER BY p.id FOR UPDATE OF p;
--       IF EXISTS (SELECT 1 FROM private.open_gifts_for_worker_party(p_tenant_id,p_party_id) id
--                   WHERE NOT (id = ANY(v_open_gifts))) THEN
--         RAISE EXCEPTION 'Worker gift set changed' USING ERRCODE='P6001';
--       END IF;
--       EXIT;
--     EXCEPTION WHEN SQLSTATE 'P6001' THEN
--       IF attempt=5 THEN RAISE EXCEPTION 'Worker gifts changed during restriction. Retry.' USING ERRCODE='40001'; END IF;
--     END;
--   END LOOP;
--   SELECT p.id, p.security_level, p.security_level_source, p.public_alias, p.do_not_publish$old$;
--   after_text constant text := $new$  SELECT p.id, p.security_level, p.security_level_source, p.public_alias, p.do_not_publish$new$;
-- BEGIN
--   IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
--     RAISE EXCEPTION 'Unexpected definition of tenant_guard.restrict_worker_publication(uuid,uuid,text,text,boolean,text)';
--   END IF;
--   EXECUTE pg_catalog.replace(source, before_text, after_text);
-- END $edit$;

-- DO $edit$
-- DECLARE
--   source text := pg_catalog.pg_get_functiondef('tenant_guard.restrict_worker_publication(uuid,uuid,text,text,boolean,text)'::regprocedure);
--   before_text constant text := $old$  v_party RECORD;
--   v_open_gifts uuid[];
--   v_gift_id uuid;$old$;
--   after_text constant text := $new$  v_party RECORD;$new$;
-- BEGIN
--   IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
--     RAISE EXCEPTION 'Unexpected definition of tenant_guard.restrict_worker_publication(uuid,uuid,text,text,boolean,text)';
--   END IF;
--   EXECUTE pg_catalog.replace(source, before_text, after_text);
-- END $edit$;

-- RESET ROLE;
-- REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

-- DROP FUNCTION private.hold_restricted_gift_lines(uuid,uuid,boolean);
-- DROP FUNCTION private.open_gifts_for_worker_party(uuid,uuid);

-- DO $edit$
-- DECLARE
--   source text := pg_catalog.pg_get_functiondef('public.mail_delivery_settle(uuid,uuid,text,text,text,text,timestamptz)'::regprocedure);
--   before_text constant text := $old$  IF p_outcome = 'preflight_failed' THEN
--     IF v_own AND v_row.purpose = 'receipt' AND v_row.retry_count = 0 AND v_row.resend_message_id IS NULL THEN
--       UPDATE public.email_send_logs SET status='pending', claimed_at=NULL
--        WHERE id=v_row.id RETURNING * INTO v_row;
--     END IF;
--     RETURN pg_catalog.jsonb_build_object('id',v_row.id,'status',v_row.status,'current_claim',v_current_claim);
--   END IF;

--   IF p_outcome = 'sent' THEN$old$;
--   after_text constant text := $new$  IF p_outcome = 'sent' THEN$new$;
-- BEGIN
--   IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
--     RAISE EXCEPTION 'Unexpected definition of public.mail_delivery_settle(uuid,uuid,text,text,text,text,timestamptz)';
--   END IF;
--   EXECUTE pg_catalog.replace(source, before_text, after_text);
-- END $edit$;

-- DO $edit$
-- DECLARE
--   source text := pg_catalog.pg_get_functiondef('public.mail_delivery_settle(uuid,uuid,text,text,text,text,timestamptz)'::regprocedure);
--   before_text constant text := $old$p_outcome NOT IN ('sent', 'failed', 'uncertain', 'unknown', 'preflight_failed')$old$;
--   after_text constant text := $new$p_outcome NOT IN ('sent', 'failed', 'uncertain', 'unknown')$new$;
-- BEGIN
--   IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
--     RAISE EXCEPTION 'Unexpected definition of public.mail_delivery_settle(uuid,uuid,text,text,text,text,timestamptz)';
--   END IF;
--   EXECUTE pg_catalog.replace(source, before_text, after_text);
-- END $edit$;

-- DO $edit$
-- DECLARE
--   source text := pg_catalog.pg_get_functiondef('public.mail_delivery_claim(uuid,uuid,text,jsonb,text,text,boolean)'::regprocedure);
--   before_text constant text := $old$SELECT 1 FROM public.contribution_adjustments AS a
--      WHERE a.tenant_id = p_tenant_id AND a.donation_id = v_donation AND a.status = 'applied'
--        AND a.receipt_decision IN ('replace_first','follow_up') AND a.receipt_action IN ('email','pdf')
--        AND NOT EXISTS (
--          SELECT 1 FROM public.contribution_adjustments AS completion
--           WHERE (completion.tenant_id,completion.donation_id)=(a.tenant_id,a.donation_id)
--             AND completion.status='applied' AND completion.receipt_decision='not_due'
--             AND completion.effective_values->>'paymentStatus' IN ('completed','succeeded','success')
--             AND (completion.created_at,completion.id)>(a.created_at,a.id)
--             AND completion.created_at<=v_row.requested_at)$old$;
--   after_text constant text := $new$SELECT 1 FROM (
--       SELECT a.receipt_decision,a.receipt_action FROM public.contribution_adjustments AS a
--        WHERE a.tenant_id=p_tenant_id AND a.donation_id=v_donation AND a.status='applied'
--        ORDER BY a.created_at DESC,a.id DESC LIMIT 1
--     ) AS latest WHERE latest.receipt_decision IN ('replace_first','follow_up') AND latest.receipt_action IN ('email','pdf')$new$;
-- BEGIN
--   IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
--     RAISE EXCEPTION 'Unexpected definition of public.mail_delivery_claim(uuid,uuid,text,jsonb,text,text,boolean)';
--   END IF;
--   EXECUTE pg_catalog.replace(source, before_text, after_text);
-- END $edit$;

-- DO $edit$
-- DECLARE
--   source text := pg_catalog.pg_get_functiondef('public.gift_receipt_file_fail(uuid,uuid,text)'::regprocedure);
--   before_text constant text := $old$pending_reason = v_reason,
--          next_attempt_at = CASE WHEN v_reason='awaiting_render'
--            THEN pg_catalog.clock_timestamp() + interval '30 minutes' END,$old$;
--   after_text constant text := $new$pending_reason = v_reason,$new$;
-- BEGIN
--   IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
--     RAISE EXCEPTION 'Unexpected definition of public.gift_receipt_file_fail(uuid,uuid,text)';
--   END IF;
--   EXECUTE pg_catalog.replace(source, before_text, after_text);
-- END $edit$;

-- DO $edit$
-- DECLARE
--   source text := pg_catalog.pg_get_functiondef('public.gift_receipt_file_claim(integer)'::regprocedure);
--   before_text constant text := $old$WHERE r.status <> 'ready'
--        AND (r.next_attempt_at IS NULL OR r.next_attempt_at <= pg_catalog.clock_timestamp())
--        AND ($old$;
--   after_text constant text := $new$WHERE r.status <> 'ready'
--        AND ($new$;
-- BEGIN
--   IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
--     RAISE EXCEPTION 'Unexpected definition of public.gift_receipt_file_claim(integer)';
--   END IF;
--   EXECUTE pg_catalog.replace(source, before_text, after_text);
-- END $edit$;

-- ALTER TABLE public.gift_receipt_files DROP COLUMN next_attempt_at;
-- COMMIT;

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.receipt_worker_label(p_tenant uuid,p_worker uuid,p_frozen text) RETURNS text
LANGUAGE plpgsql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
BEGIN
  RETURN (SELECT CASE WHEN NOT p.do_not_publish THEN private.safe_receipt_designation(
          p_tenant,p_worker,COALESCE(p_frozen,private.worker_published_name(p_tenant,p_worker))) END
    FROM public.missionaries m JOIN public.parties p ON (p.tenant_id,p.id)=(m.tenant_id,m.party_id)
    WHERE (m.tenant_id,m.id)=(p_tenant,p_worker));
END $$;
REVOKE ALL ON FUNCTION private.receipt_worker_label(uuid,uuid,text) FROM PUBLIC,anon,authenticated,service_role,tenant_guard;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef(to_regprocedure('private.posted_receipt_claim_current(uuid,uuid)'));
  before_text constant text := $old$private.safe_receipt_designation(f.tenant_id,worker.id,l->>'label')$old$;
  after_text constant text := $new$CASE WHEN f.fact_reason='worker_restricted' THEN COALESCE(private.receipt_worker_label(f.tenant_id,worker.id,l->>'label'),'Project')
                 ELSE private.safe_receipt_designation(f.tenant_id,worker.id,l->>'label') END$new$;
BEGIN
  IF source IS NULL THEN
    RAISE EXCEPTION 'Missing WP8c Piece 7a prerequisite private.posted_receipt_claim_current(uuid,uuid)';
  END IF;
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
    RAISE EXCEPTION 'Unexpected WP8c Piece 7a definition of private.posted_receipt_claim_current(uuid,uuid)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

ALTER TABLE public.gift_receipt_files ADD COLUMN next_attempt_at timestamptz;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('public.gift_receipt_file_claim(integer)'::regprocedure);
  before_text constant text := $old$WHERE r.status <> 'ready'
       AND ($old$;
  after_text constant text := $new$WHERE r.status <> 'ready'
       AND (r.next_attempt_at IS NULL OR r.next_attempt_at <= pg_catalog.clock_timestamp())
       AND ($new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of public.gift_receipt_file_claim(integer)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('public.gift_receipt_file_fail(uuid,uuid,text)'::regprocedure);
  before_text constant text := $old$pending_reason = v_reason,$old$;
  after_text constant text := $new$pending_reason = v_reason,
         next_attempt_at = CASE WHEN v_reason='awaiting_render'
           THEN pg_catalog.clock_timestamp() + interval '30 minutes' END,$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of public.gift_receipt_file_fail(uuid,uuid,text)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('public.mail_delivery_claim(uuid,uuid,text,jsonb,text,text,boolean)'::regprocedure);
  before_text constant text := $old$SELECT 1 FROM (
      SELECT a.receipt_decision,a.receipt_action FROM public.contribution_adjustments AS a
       WHERE a.tenant_id=p_tenant_id AND a.donation_id=v_donation AND a.status='applied'
       ORDER BY a.created_at DESC,a.id DESC LIMIT 1
    ) AS latest WHERE latest.receipt_decision IN ('replace_first','follow_up') AND latest.receipt_action IN ('email','pdf')$old$;
  after_text constant text := $new$SELECT 1 FROM public.contribution_adjustments AS a
     WHERE a.tenant_id = p_tenant_id AND a.donation_id = v_donation AND a.status = 'applied'
       AND a.receipt_decision IN ('replace_first','follow_up') AND a.receipt_action IN ('email','pdf')
       AND NOT EXISTS (
         SELECT 1 FROM public.contribution_adjustments AS completion
          WHERE (completion.tenant_id,completion.donation_id)=(a.tenant_id,a.donation_id)
            AND completion.status='applied' AND completion.receipt_decision='not_due'
            AND completion.effective_values->>'paymentStatus' IN ('completed','succeeded','success')
            AND (completion.created_at,completion.id)>(a.created_at,a.id)
            AND completion.created_at<=v_row.requested_at)$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of public.mail_delivery_claim(uuid,uuid,text,jsonb,text,text,boolean)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('public.mail_delivery_settle(uuid,uuid,text,text,text,text,timestamptz)'::regprocedure);
  before_text constant text := $old$p_outcome NOT IN ('sent', 'failed', 'uncertain', 'unknown')$old$;
  after_text constant text := $new$p_outcome NOT IN ('sent', 'failed', 'uncertain', 'unknown', 'preflight_failed')$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of public.mail_delivery_settle(uuid,uuid,text,text,text,text,timestamptz)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('public.mail_delivery_settle(uuid,uuid,text,text,text,text,timestamptz)'::regprocedure);
  before_text constant text := $old$  IF p_outcome = 'sent' THEN$old$;
  after_text constant text := $new$  IF p_outcome = 'preflight_failed' THEN
    IF v_own AND v_row.purpose = 'receipt' AND v_row.retry_count = 0 AND v_row.resend_message_id IS NULL THEN
      UPDATE public.email_send_logs SET status='pending', claimed_at=NULL
       WHERE id=v_row.id RETURNING * INTO v_row;
    END IF;
    RETURN pg_catalog.jsonb_build_object('id',v_row.id,'status',v_row.status,'current_claim',v_current_claim);
  END IF;

  IF p_outcome = 'sent' THEN$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of public.mail_delivery_settle(uuid,uuid,text,text,text,text,timestamptz)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

CREATE FUNCTION private.open_gifts_for_worker_party(p_tenant uuid,p_party uuid)
RETURNS SETOF uuid LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
  SELECT g.id FROM public.staged_gifts g
   WHERE g.tenant_id=p_tenant AND g.status IN ('received','needs_review','ready_to_post')
     AND g.intake_format='line_based' AND EXISTS (
       SELECT 1 FROM public.staged_gift_allocations a
       LEFT JOIN public.funds f ON (f.tenant_id,f.id)=(a.tenant_id,a.fund_id)
       JOIN public.missionaries m ON (m.tenant_id,m.id)=(a.tenant_id,COALESCE(a.missionary_id,f.missionary_id))
       WHERE (a.tenant_id,a.staged_gift_id)=(g.tenant_id,g.id) AND m.party_id=p_party)
$$;
CREATE FUNCTION private.hold_restricted_gift_lines(p_tenant uuid,p_gift uuid,p_changed boolean)
RETURNS void LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
DECLARE
  gift record;
  workers uuid[];
BEGIN
  SELECT donation_id,legal_entity_id INTO gift FROM public.staged_gifts
   WHERE tenant_id=p_tenant AND id=p_gift AND intake_format='line_based'
     AND status IN ('received','needs_review','ready_to_post') FOR NO KEY UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  PERFORM p.id FROM public.parties p WHERE p.tenant_id=p_tenant AND p.id IN (
    SELECT m.party_id FROM public.staged_gift_allocations a
    LEFT JOIN public.funds f ON (f.tenant_id,f.id)=(a.tenant_id,a.fund_id)
    JOIN public.missionaries m ON (m.tenant_id,m.id)=(a.tenant_id,COALESCE(a.missionary_id,f.missionary_id))
    WHERE (a.tenant_id,a.staged_gift_id)=(p_tenant,p_gift))
    ORDER BY p.id FOR SHARE OF p;
  SELECT array_agg(DISTINCT m.id ORDER BY m.id) INTO workers FROM public.staged_gift_allocations a
    LEFT JOIN public.funds f ON (f.tenant_id,f.id)=(a.tenant_id,a.fund_id)
    JOIN public.missionaries m ON (m.tenant_id,m.id)=(a.tenant_id,COALESCE(a.missionary_id,f.missionary_id))
    JOIN public.parties p ON (p.tenant_id,p.id)=(m.tenant_id,m.party_id)
    WHERE (a.tenant_id,a.staged_gift_id)=(p_tenant,p_gift) AND p.security_level NOT IN ('standard','sensitive');
  IF workers IS NULL OR (NOT p_changed AND EXISTS (
    SELECT 1 FROM public.staged_gift_holds h WHERE (h.tenant_id,h.staged_gift_id)=(p_tenant,p_gift)
    AND h.reason='restricted_worker' AND h.resolved_at IS NOT NULL AND h.details->'missionary_ids' @> to_jsonb(workers)
  )) THEN RETURN; END IF;
  INSERT INTO public.staged_gift_holds(tenant_id,staged_gift_id,donation_id,legal_entity_id,reason,details)
  VALUES (p_tenant,p_gift,gift.donation_id,gift.legal_entity_id,'restricted_worker',jsonb_build_object('missionary_ids',workers))
  ON CONFLICT (tenant_id,staged_gift_id,reason) WHERE resolved_at IS NULL DO NOTHING;
  UPDATE public.staged_gifts SET review_reason='held',updated_at=clock_timestamp()
   WHERE tenant_id=p_tenant AND id=p_gift AND review_reason IS DISTINCT FROM 'held';
END;
$$;
REVOKE ALL ON FUNCTION private.open_gifts_for_worker_party(uuid,uuid),private.hold_restricted_gift_lines(uuid,uuid,boolean) FROM PUBLIC, anon, authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.open_gifts_for_worker_party(uuid,uuid),private.hold_restricted_gift_lines(uuid,uuid,boolean) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('tenant_guard.restrict_worker_publication(uuid,uuid,text,text,boolean,text)'::regprocedure);
  before_text constant text := $old$  v_party RECORD;$old$;
  after_text constant text := $new$  v_party RECORD;
  v_open_gifts uuid[];
  v_gift_id uuid;$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of tenant_guard.restrict_worker_publication(uuid,uuid,text,text,boolean,text)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('tenant_guard.restrict_worker_publication(uuid,uuid,text,text,boolean,text)'::regprocedure);
  before_text constant text := $old$  SELECT p.id, p.security_level, p.security_level_source, p.public_alias, p.do_not_publish$old$;
  after_text constant text := $new$  FOR attempt IN 1..5 LOOP
    BEGIN
      SELECT COALESCE(array_agg(g.id ORDER BY g.id),'{}'::uuid[]) INTO v_open_gifts
        FROM (SELECT s.id FROM public.staged_gifts s
               WHERE s.tenant_id=p_tenant_id AND s.id IN (SELECT private.open_gifts_for_worker_party(p_tenant_id,p_party_id))
               ORDER BY s.id FOR UPDATE OF s) g;
      PERFORM p.id FROM public.parties p WHERE p.tenant_id=p_tenant_id
       AND (p.id=p_party_id OR p.id IN (
         SELECT m.party_id FROM public.staged_gift_allocations a
         LEFT JOIN public.funds f ON (f.tenant_id,f.id)=(a.tenant_id,a.fund_id)
         JOIN public.missionaries m ON (m.tenant_id,m.id)=(a.tenant_id,COALESCE(a.missionary_id,f.missionary_id))
         WHERE a.tenant_id=p_tenant_id AND a.staged_gift_id=ANY(v_open_gifts)))
       ORDER BY p.id FOR UPDATE OF p;
      IF EXISTS (SELECT 1 FROM private.open_gifts_for_worker_party(p_tenant_id,p_party_id) id
                  WHERE NOT (id = ANY(v_open_gifts))) THEN
        RAISE EXCEPTION 'Worker gift set changed' USING ERRCODE='P6001';
      END IF;
      EXIT;
    EXCEPTION WHEN SQLSTATE 'P6001' THEN
      IF attempt=5 THEN RAISE EXCEPTION 'Worker gifts changed during restriction. Retry.' USING ERRCODE='40001'; END IF;
    END;
  END LOOP;
  SELECT p.id, p.security_level, p.security_level_source, p.public_alias, p.do_not_publish$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of tenant_guard.restrict_worker_publication(uuid,uuid,text,text,boolean,text)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('tenant_guard.restrict_worker_publication(uuid,uuid,text,text,boolean,text)'::regprocedure);
  before_text constant text := $old$  RETURN pg_catalog.jsonb_build_object($old$;
  after_text constant text := $new$  IF p_security_level IS NOT NULL AND p_security_level NOT IN ('standard','sensitive')
     AND v_party.security_level IS DISTINCT FROM p_security_level THEN
    FOREACH v_gift_id IN ARRAY v_open_gifts LOOP
      PERFORM private.hold_restricted_gift_lines(p_tenant_id,v_gift_id,true);
    END LOOP;
  END IF;
  RETURN pg_catalog.jsonb_build_object($new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of tenant_guard.restrict_worker_publication(uuid,uuid,text,text,boolean,text)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('tenant_guard.set_worker_identity(uuid,uuid,text,text,text,text,text,text,text)'::regprocedure);
  before_text constant text := $old$  v_party RECORD;$old$;
  after_text constant text := $new$  v_party RECORD;
  v_open_gifts uuid[];
  v_gift_id uuid;$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of tenant_guard.set_worker_identity(uuid,uuid,text,text,text,text,text,text,text)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('tenant_guard.set_worker_identity(uuid,uuid,text,text,text,text,text,text,text)'::regprocedure);
  before_text constant text := $old$  SELECT p.id, p.security_level, p.security_level_source, p.public_alias, p.do_not_publish$old$;
  after_text constant text := $new$  FOR attempt IN 1..5 LOOP
    BEGIN
      SELECT COALESCE(array_agg(g.id ORDER BY g.id),'{}'::uuid[]) INTO v_open_gifts
        FROM (SELECT s.id FROM public.staged_gifts s
               WHERE s.tenant_id=p_tenant_id AND s.id IN (SELECT private.open_gifts_for_worker_party(p_tenant_id,p_party_id))
               ORDER BY s.id FOR UPDATE OF s) g;
      PERFORM p.id FROM public.parties p WHERE p.tenant_id=p_tenant_id
       AND (p.id=p_party_id OR p.id IN (
         SELECT m.party_id FROM public.staged_gift_allocations a
         LEFT JOIN public.funds f ON (f.tenant_id,f.id)=(a.tenant_id,a.fund_id)
         JOIN public.missionaries m ON (m.tenant_id,m.id)=(a.tenant_id,COALESCE(a.missionary_id,f.missionary_id))
         WHERE a.tenant_id=p_tenant_id AND a.staged_gift_id=ANY(v_open_gifts)))
       ORDER BY p.id FOR UPDATE OF p;
      IF EXISTS (SELECT 1 FROM private.open_gifts_for_worker_party(p_tenant_id,p_party_id) id
                  WHERE NOT (id = ANY(v_open_gifts))) THEN
        RAISE EXCEPTION 'Worker gift set changed' USING ERRCODE='P6001';
      END IF;
      EXIT;
    EXCEPTION WHEN SQLSTATE 'P6001' THEN
      IF attempt=5 THEN RAISE EXCEPTION 'Worker gifts changed during restriction. Retry.' USING ERRCODE='40001'; END IF;
    END;
  END LOOP;
  SELECT p.id, p.security_level, p.security_level_source, p.public_alias, p.do_not_publish$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of tenant_guard.set_worker_identity(uuid,uuid,text,text,text,text,text,text,text)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('tenant_guard.set_worker_identity(uuid,uuid,text,text,text,text,text,text,text)'::regprocedure);
  before_text constant text := $old$  RETURN pg_catalog.jsonb_build_object($old$;
  after_text constant text := $new$  IF p_security_level IS NOT NULL AND p_security_level NOT IN ('standard','sensitive')
     AND v_party.security_level IS DISTINCT FROM p_security_level THEN
    FOREACH v_gift_id IN ARRAY v_open_gifts LOOP
      PERFORM private.hold_restricted_gift_lines(p_tenant_id,v_gift_id,true);
    END LOOP;
  END IF;
  RETURN pg_catalog.jsonb_build_object($new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of tenant_guard.set_worker_identity(uuid,uuid,text,text,text,text,text,text,text)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('tenant_guard.review_staged_gift_allocations(uuid,uuid,jsonb,timestamptz,text)'::regprocedure);
  before_text constant text := $old$  v_profile_id := private.caller_profile_id();$old$;
  after_text constant text := $new$  PERFORM private.hold_restricted_gift_lines(v_ctx.tenant_id,p_staged_gift_id,true);
  v_profile_id := private.caller_profile_id();$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of tenant_guard.review_staged_gift_allocations(uuid,uuid,jsonb,timestamptz,text)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('tenant_guard.resolve_gift_hold(uuid,uuid,text)'::regprocedure);
  before_text constant text := $old$  PERFORM pg_catalog.set_config('app.gift_hold_resolution', '', true);

  SELECT pg_catalog.count(*)$old$;
  after_text constant text := $new$  PERFORM pg_catalog.set_config('app.gift_hold_resolution', '', true);

  IF v_hold.reason = 'restricted_worker' THEN
    PERFORM private.hold_restricted_gift_lines(v_ctx.tenant_id, v_hold.staged_gift_id, false);
  END IF;

  SELECT pg_catalog.count(*)$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of tenant_guard.resolve_gift_hold(uuid,uuid,text)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('tenant_guard.money_apply_payment_event(uuid)'::regprocedure);
  before_text constant text := $old$        SELECT COALESCE(pg_catalog.array_agg(DISTINCT w.missionary_id), ARRAY[]::UUID[])$old$;
  after_text constant text := $new$        PERFORM p.id FROM public.parties p
         WHERE p.tenant_id=v_intake.tenant_id AND p.id IN (
           SELECT m.party_id FROM public.donation_intake_lines l
           JOIN public.missionaries m ON m.tenant_id=l.tenant_id
             AND m.id=private.line_worker_id(l.tenant_id,l.missionary_id,l.fund_id)
           WHERE l.tenant_id=v_intake.tenant_id AND l.donation_id=v_intake.id)
         ORDER BY p.id FOR SHARE OF p;
        SELECT COALESCE(pg_catalog.array_agg(DISTINCT w.missionary_id), ARRAY[]::UUID[])$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of tenant_guard.money_apply_payment_event(uuid)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

DO $backfill$
DECLARE gift record;
BEGIN
  PERFORM g.id FROM public.staged_gifts g
   WHERE g.intake_format='line_based' AND g.status IN ('received','needs_review','ready_to_post')
     AND EXISTS(SELECT 1 FROM public.staged_gift_allocations a
       LEFT JOIN public.funds f ON (f.tenant_id,f.id)=(a.tenant_id,a.fund_id)
       JOIN public.missionaries m ON (m.tenant_id,m.id)=(a.tenant_id,COALESCE(a.missionary_id,f.missionary_id))
       JOIN public.parties p ON (p.tenant_id,p.id)=(m.tenant_id,m.party_id)
       WHERE (a.tenant_id,a.staged_gift_id)=(g.tenant_id,g.id) AND p.security_level NOT IN ('standard','sensitive'))
   ORDER BY g.id FOR UPDATE OF g;
  FOR gift IN SELECT DISTINCT g.id,g.tenant_id FROM public.staged_gifts g JOIN public.staged_gift_allocations a
    ON (a.tenant_id,a.staged_gift_id)=(g.tenant_id,g.id)
    LEFT JOIN public.funds f ON (f.tenant_id,f.id)=(a.tenant_id,a.fund_id)
    JOIN public.missionaries m ON (m.tenant_id,m.id)=(a.tenant_id,COALESCE(a.missionary_id,f.missionary_id))
    JOIN public.parties p ON (p.tenant_id,p.id)=(m.tenant_id,m.party_id)
    WHERE g.intake_format='line_based' AND g.status IN ('received','needs_review','ready_to_post')
      AND p.security_level NOT IN ('standard','sensitive') ORDER BY g.id LOOP
    SET LOCAL ROLE tenant_guard;
    PERFORM pg_catalog.set_config('app.current_tenant_id',gift.tenant_id::text,true);
    PERFORM private.hold_restricted_gift_lines(gift.tenant_id,gift.id,false);
    RESET ROLE;
  END LOOP;
  PERFORM pg_catalog.set_config('app.current_tenant_id','',true);
END $backfill$;

DO $check$
BEGIN
  IF position('worker_restricted' IN pg_catalog.pg_get_constraintdef((
      SELECT oid FROM pg_catalog.pg_constraint WHERE conrelid='public.gift_receipt_facts'::regclass
      AND conname='gift_receipt_facts_reason_check'))) = 0 THEN
    ALTER TABLE public.gift_receipt_facts DROP CONSTRAINT gift_receipt_facts_reason_check,
      ADD CONSTRAINT gift_receipt_facts_reason_check CHECK (fact_reason IN
      ('initial','correction','refund','dispute','void','worker_restricted')) NOT VALID;
    ALTER TABLE public.gift_receipt_facts VALIDATE CONSTRAINT gift_receipt_facts_reason_check;
  END IF;
END $check$;
CREATE TABLE private.receipt_reissues (
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  posted_gift_id uuid NOT NULL,
  previous_facts_id uuid PRIMARY KEY,
  successor_facts_id uuid UNIQUE,
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  completed_at timestamptz,
  mail_disposition text CHECK (mail_disposition IN ('automatic','staff','uncertain','ineligible','opened')),
  FOREIGN KEY (tenant_id,previous_facts_id) REFERENCES public.gift_receipt_facts(tenant_id,id),
  FOREIGN KEY (tenant_id,successor_facts_id) REFERENCES public.gift_receipt_facts(tenant_id,id)
);
CREATE INDEX receipt_reissues_waiting ON private.receipt_reissues(requested_at,previous_facts_id) WHERE completed_at IS NULL;
CREATE INDEX receipt_reissues_gift ON private.receipt_reissues(tenant_id,posted_gift_id);
CREATE TABLE private.receipt_reissue_rollout (
  singleton boolean PRIMARY KEY CHECK (singleton),
  last_id uuid,
  ceiling uuid,
  finished boolean NOT NULL DEFAULT false
);
INSERT INTO private.receipt_reissue_rollout(singleton,ceiling)
  VALUES(true,(SELECT id FROM public.gift_receipt_facts ORDER BY id DESC LIMIT 1));
ALTER TABLE private.receipt_reissues ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE private.receipt_reissue_rollout ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
REVOKE ALL ON private.receipt_reissues,private.receipt_reissue_rollout FROM PUBLIC,anon,authenticated,service_role,tenant_guard;

DO $edit$
DECLARE source text := pg_get_functiondef('public.gift_receipt_file_claim(integer)'::regprocedure);
  old_text constant text := $old$THEN private.worker_published_name(
                                                 c.tenant_id,
                                                 NULLIF(e.line ->> 'missionary_id', '')::UUID
                                               )$old$;
BEGIN
  IF array_length(string_to_array(source,old_text),1)<>2 THEN
    RAISE EXCEPTION 'Unexpected worker label in public.gift_receipt_file_claim(integer)';
  END IF;
  EXECUTE replace(source,old_text,$new$THEN private.receipt_worker_label(c.tenant_id,(e.line ->> 'missionary_id')::uuid,e.line ->> 'label')$new$);
END $edit$;

CREATE FUNCTION private.publication_safe_receipt_lines(p_tenant uuid,p_lines jsonb) RETURNS jsonb
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
  SELECT jsonb_agg(CASE WHEN worker.id IS NULL THEN l.line ELSE
    jsonb_set(l.line,'{label}',to_jsonb(COALESCE(private.receipt_worker_label(p_tenant,worker.id,
      CASE WHEN l.line->>'missionary_id' IS NOT NULL THEN l.line->>'label' END),'Project'))) END ORDER BY l.n)
    FROM jsonb_array_elements(p_lines) WITH ORDINALITY AS l(line,n)
    LEFT JOIN public.funds f ON (f.tenant_id,f.id)=(p_tenant,NULLIF(l.line->>'fund_id','')::uuid)
    CROSS JOIN LATERAL (SELECT COALESCE(NULLIF(l.line->>'missionary_id','')::uuid,f.missionary_id) AS id) worker
$$;
CREATE FUNCTION private.receipt_projection_digest(p_tenant uuid,projected jsonb) RETURNS text
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
  SELECT encode(sha256(convert_to('['||string_agg('[' || (l.line->>'line_number')::integer || ',' ||
        to_json(l.line->>'label')::text || ']',',' ORDER BY (l.line->>'line_number')::integer)||']','UTF8')),'hex')
    FROM jsonb_array_elements(projected) l(line)
    LEFT JOIN public.funds f ON (f.tenant_id,f.id)=(p_tenant,NULLIF(l.line->>'fund_id','')::uuid)
    WHERE COALESCE(NULLIF(l.line->>'missionary_id','')::uuid,f.missionary_id) IS NOT NULL;
$$;
REVOKE ALL ON FUNCTION private.receipt_projection_digest(uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role,tenant_guard;

CREATE FUNCTION public.receipt_file_frozen_projection(file public.gift_receipt_files) RETURNS text
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
  SELECT private.receipt_projection_digest(f.tenant_id,private.publication_safe_receipt_lines(f.tenant_id,f.lines_snapshot))
    FROM public.gift_receipt_files r JOIN public.gift_receipt_facts f ON (f.tenant_id,f.id)=(r.tenant_id,r.facts_id)
    WHERE (r.tenant_id,r.id,r.storage_key)=(file.tenant_id,file.id,file.storage_key) AND r.status='ready'
$$;
REVOKE ALL ON FUNCTION public.receipt_file_frozen_projection(public.gift_receipt_files) FROM PUBLIC,anon,authenticated,tenant_guard;
GRANT EXECUTE ON FUNCTION public.receipt_file_frozen_projection(public.gift_receipt_files) TO service_role;

CREATE FUNCTION private.receipt_facts_need_reissue(fact public.gift_receipt_facts) RETURNS boolean
LANGUAGE plpgsql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
DECLARE projected jsonb := private.publication_safe_receipt_lines(fact.tenant_id,fact.lines_snapshot);
  labels text;
BEGIN
  IF fact.fact_reason='void' THEN RETURN false; END IF;
  labels := private.receipt_projection_digest(fact.tenant_id,projected);
  IF labels IS NULL THEN RETURN false; END IF;
  RETURN projected IS DISTINCT FROM fact.lines_snapshot OR EXISTS (
    SELECT 1 FROM public.gift_receipt_files r LEFT JOIN storage.objects o ON o.bucket_id='gift-files' AND o.name COLLATE "C"=r.storage_key
    WHERE (r.tenant_id,r.facts_id)=(fact.tenant_id,fact.id) AND (r.status='ready' OR (r.status='rendering' AND o.id IS NOT NULL))
      AND COALESCE(to_jsonb(o)->'user_metadata'->>'receiptProjection', o.metadata->>'receiptProjection')
          IS DISTINCT FROM labels);
END $$;
REVOKE ALL ON FUNCTION private.publication_safe_receipt_lines(uuid,jsonb),private.receipt_facts_need_reissue(public.gift_receipt_facts) FROM PUBLIC,anon,authenticated,service_role,tenant_guard;

CREATE INDEX receipt_worker_designations ON public.gift_receipt_facts USING gin(lines_snapshot jsonb_path_ops)
  WHERE fact_reason<>'void';

CREATE FUNCTION private.enqueue_worker_receipt_reissues() RETURNS trigger
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
DECLARE receipt public.gift_receipt_facts%ROWTYPE; worker_ids uuid[];
BEGIN
  IF (OLD.do_not_publish OR OLD.security_level IN ('restricted','high_risk'))
     AND COALESCE(CASE WHEN NOT OLD.do_not_publish THEN private.normalize_safety_text(OLD.public_alias) END,'Project')
         IS NOT DISTINCT FROM COALESCE(CASE WHEN NOT NEW.do_not_publish THEN private.normalize_safety_text(NEW.public_alias) END,'Project') THEN
    RETURN NEW;
  END IF;
  SELECT array_agg(m.id) INTO worker_ids FROM public.missionaries m
    WHERE (m.tenant_id,m.party_id)=(NEW.tenant_id,NEW.id);
  IF worker_ids IS NULL THEN RETURN NEW; END IF;
  FOR receipt IN
    WITH selectors AS (
      SELECT jsonb_build_object('missionary_id',id) AS match,NULL::uuid AS fund_id FROM unnest(worker_ids) AS w(id)
      UNION ALL
      SELECT jsonb_build_object('fund_id',fund.id),fund.id FROM public.funds fund
       WHERE fund.tenant_id=NEW.tenant_id AND fund.missionary_id=ANY(worker_ids)
    ), candidates AS MATERIALIZED (
      SELECT DISTINCT candidate.id FROM selectors s CROSS JOIN LATERAL (
        SELECT x.id,x.tenant_id,x.lines_snapshot FROM public.gift_receipt_facts x
         WHERE x.fact_reason<>'void' AND x.lines_snapshot @> jsonb_build_array(s.match)
         OFFSET 0
      ) candidate WHERE candidate.tenant_id=NEW.tenant_id AND (s.fund_id IS NULL OR EXISTS (
        SELECT 1 FROM jsonb_array_elements(candidate.lines_snapshot) l
         WHERE l->>'fund_id'=s.fund_id::text AND NULLIF(l->>'missionary_id','') IS NULL))
    )
    SELECT f.* FROM candidates c JOIN public.gift_receipt_facts f ON f.id=c.id AND f.tenant_id=NEW.tenant_id
    WHERE NOT EXISTS (SELECT 1 FROM public.gift_receipt_facts n WHERE (n.tenant_id,n.posted_gift_id)=(f.tenant_id,f.posted_gift_id) AND n.facts_version>f.facts_version)
    ORDER BY f.id
  LOOP
    PERFORM r.id FROM public.gift_receipt_files r WHERE (r.tenant_id,r.facts_id)=(receipt.tenant_id,receipt.id)
      ORDER BY r.id FOR NO KEY UPDATE;
    IF private.receipt_facts_need_reissue(receipt) OR EXISTS (
      SELECT 1 FROM private.receipt_reissues q WHERE q.previous_facts_id=receipt.id AND q.completed_at IS NULL) THEN
      INSERT INTO private.receipt_reissues(tenant_id,posted_gift_id,previous_facts_id)
        VALUES(receipt.tenant_id,receipt.posted_gift_id,receipt.id)
        ON CONFLICT(previous_facts_id) DO UPDATE SET completed_at=NULL;
    END IF;
  END LOOP;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.enqueue_worker_receipt_reissues() FROM PUBLIC,anon,authenticated,service_role,tenant_guard;
CREATE TRIGGER receipt_publication_change AFTER UPDATE OF security_level,do_not_publish,public_alias ON public.parties
 FOR EACH ROW WHEN ((NEW.do_not_publish OR NEW.security_level IN ('restricted','high_risk'))
   AND (OLD.security_level,OLD.do_not_publish,OLD.public_alias) IS DISTINCT FROM
       (NEW.security_level,NEW.do_not_publish,NEW.public_alias))
 EXECUTE FUNCTION private.enqueue_worker_receipt_reissues();

CREATE FUNCTION private.scan_receipt_reissue_rollout(p_limit integer DEFAULT NULL) RETURNS void
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
DECLARE cursor_row private.receipt_reissue_rollout%ROWTYPE;
  fact public.gift_receipt_facts%ROWTYPE;
  deadline timestamptz := clock_timestamp() + interval '3500 milliseconds';
  timed_out boolean := false;
  n integer := 0;
BEGIN
  SELECT * INTO cursor_row FROM private.receipt_reissue_rollout WHERE singleton AND NOT finished FOR UPDATE SKIP LOCKED;
  IF FOUND THEN
    FOR fact IN SELECT f.* FROM public.gift_receipt_facts f WHERE f.id<=cursor_row.ceiling
       AND f.id>=COALESCE(cursor_row.last_id,'00000000-0000-0000-0000-000000000000'::uuid)
       AND f.id IS DISTINCT FROM cursor_row.last_id ORDER BY f.id LIMIT p_limit LOOP
      IF NOT EXISTS(SELECT 1 FROM public.gift_receipt_facts newer WHERE
          (newer.tenant_id,newer.posted_gift_id)=(fact.tenant_id,fact.posted_gift_id) AND newer.facts_version>fact.facts_version)
        AND private.receipt_facts_need_reissue(fact) THEN
        INSERT INTO private.receipt_reissues(tenant_id,posted_gift_id,previous_facts_id)
          VALUES(fact.tenant_id,fact.posted_gift_id,fact.id) ON CONFLICT DO NOTHING;
      END IF;
      cursor_row.last_id:=fact.id;
      n:=n+1;
      IF clock_timestamp()>=deadline THEN
        timed_out:=true;
        EXIT;
      END IF;
    END LOOP;
    UPDATE private.receipt_reissue_rollout SET last_id=cursor_row.last_id,finished=(cursor_row.last_id IS NOT DISTINCT FROM cursor_row.ceiling OR (NOT timed_out AND (p_limit IS NULL OR n<p_limit))) WHERE singleton;
  END IF;
END $$;
REVOKE ALL ON FUNCTION private.scan_receipt_reissue_rollout(integer) FROM PUBLIC,anon,authenticated,service_role,tenant_guard;

CREATE FUNCTION private.process_receipt_reissues(p_limit integer) RETURNS void
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
DECLARE
  fact public.gift_receipt_facts%ROWTYPE;
  task private.receipt_reissues%ROWTYPE;
  next_id uuid;
BEGIN
  PERFORM private.scan_receipt_reissue_rollout();
  FOR task IN SELECT q.* FROM private.receipt_reissues q WHERE q.completed_at IS NULL
       ORDER BY q.posted_gift_id,q.previous_facts_id LIMIT p_limit FOR UPDATE SKIP LOCKED LOOP
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(task.posted_gift_id::text,2681));
    SELECT f.* INTO STRICT fact FROM public.gift_receipt_facts f
      WHERE (f.tenant_id,f.posted_gift_id)=(task.tenant_id,task.posted_gift_id) ORDER BY f.facts_version DESC LIMIT 1;
    IF fact.id<>task.previous_facts_id THEN
      IF private.receipt_facts_need_reissue(fact) THEN
        INSERT INTO private.receipt_reissues(tenant_id,posted_gift_id,previous_facts_id)
          VALUES(fact.tenant_id,fact.posted_gift_id,fact.id) ON CONFLICT DO NOTHING;
      END IF;
      UPDATE private.receipt_reissues SET completed_at=clock_timestamp() WHERE previous_facts_id=task.previous_facts_id;
      CONTINUE;
    END IF;
    INSERT INTO public.gift_receipt_facts(tenant_id,posted_gift_id,legal_entity_id,donor_id,receipt_number,facts_version,fact_reason,
        donor_legal_name,donor_address,issuer_legal_name,issuer_country_code,issuer_tax_id,currency,gift_date,
        total_amount_cents,tax_deductible_amount_cents,issued_at,lines_snapshot)
    VALUES(fact.tenant_id,fact.posted_gift_id,fact.legal_entity_id,fact.donor_id,fact.receipt_number,fact.facts_version+1,'worker_restricted',
        fact.donor_legal_name,fact.donor_address,fact.issuer_legal_name,fact.issuer_country_code,fact.issuer_tax_id,fact.currency,fact.gift_date,
        fact.total_amount_cents,fact.tax_deductible_amount_cents,fact.issued_at,private.publication_safe_receipt_lines(fact.tenant_id,fact.lines_snapshot))
    RETURNING id INTO next_id;
    UPDATE private.receipt_reissues SET successor_facts_id=next_id,completed_at=clock_timestamp() WHERE previous_facts_id=task.previous_facts_id;
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION private.process_receipt_reissues(integer) FROM PUBLIC,anon,authenticated,service_role,tenant_guard;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('public.gift_receipt_file_claim(integer)'::regprocedure);
  before_text constant text := $old$  INSERT INTO public.gift_receipt_files (tenant_id, facts_id)$old$;
  after_text constant text := $new$  PERFORM private.process_receipt_reissues(p_limit);

  INSERT INTO public.gift_receipt_files (tenant_id, facts_id)$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of public.gift_receipt_file_claim(integer)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('public.gift_receipt_file_claim(integer)'::regprocedure);
  before_text constant text := $old$     WHERE r.status <> 'ready'$old$;
  after_text constant text := $new$     WHERE r.status <> 'ready'
       AND NOT EXISTS (SELECT 1 FROM private.receipt_reissues q
                        WHERE q.tenant_id=f.tenant_id AND q.previous_facts_id=f.id)$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of public.gift_receipt_file_claim(integer)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('public.gift_receipt_file_finish(uuid,uuid,text,bigint)'::regprocedure);
  before_text constant text := $old$  IF v_row.status = 'ready' THEN$old$;
  after_text constant text := $new$  IF EXISTS (SELECT 1 FROM private.receipt_reissues q
             WHERE q.tenant_id=v_row.tenant_id AND q.previous_facts_id=v_row.facts_id)
     OR EXISTS (SELECT 1 FROM public.gift_receipt_facts f JOIN public.gift_receipt_facts n
                 ON (n.tenant_id,n.posted_gift_id)=(f.tenant_id,f.posted_gift_id) AND n.facts_version>f.facts_version
                WHERE f.id=v_row.facts_id AND f.tenant_id=v_row.tenant_id) THEN
    RETURN pg_catalog.jsonb_build_object('outcome','stale_claim');
  END IF;
  IF v_row.status = 'ready' THEN$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of public.gift_receipt_file_finish(uuid,uuid,text,bigint)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

CREATE FUNCTION private.queue_financial_receipt_reissue() RETURNS trigger
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF private.receipt_facts_need_reissue(NEW) THEN
    INSERT INTO private.receipt_reissues(tenant_id,posted_gift_id,previous_facts_id)
      VALUES(NEW.tenant_id,NEW.posted_gift_id,NEW.id) ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.queue_financial_receipt_reissue() FROM PUBLIC,anon,authenticated,service_role,tenant_guard;
CREATE TRIGGER receipt_financial_projection AFTER INSERT ON public.gift_receipt_facts FOR EACH ROW
 WHEN (NEW.fact_reason IN ('correction','refund','dispute')) EXECUTE FUNCTION private.queue_financial_receipt_reissue();



CREATE TABLE private.receipt_resend_authorizations (
  parent_id uuid PRIMARY KEY REFERENCES public.email_send_logs(id),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT, staged_gift_id uuid NOT NULL, donor_id uuid NOT NULL,
  actor_id uuid NOT NULL, assignment_id uuid NOT NULL,
  evidence_kind text NOT NULL CHECK (evidence_kind IN ('provider_case','provider_event')),
  evidence_ref text NOT NULL, provider_identifier text NOT NULL,
  authorized_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  child_id uuid UNIQUE
);
ALTER TABLE private.receipt_resend_authorizations ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
REVOKE ALL ON private.receipt_resend_authorizations FROM PUBLIC,anon,authenticated,service_role,tenant_guard;

CREATE FUNCTION private.record_receipt_non_delivery(p_tenant_id uuid,p_delivery_id uuid,p_identifier text,p_kind text,p_reference text,
                                              p_actor uuid,p_assignment uuid)
RETURNS boolean LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
DECLARE delivery public.email_send_logs%ROWTYPE;
BEGIN
  IF p_actor IS DISTINCT FROM auth.uid() OR pg_catalog.current_setting('app.current_tenant_id',true) IS DISTINCT FROM p_tenant_id::text THEN
    RAISE EXCEPTION 'Receipt manager context changed.' USING ERRCODE='42501';
  END IF;
  PERFORM m.id FROM authz.memberships m WHERE (m.id,m.tenant_id,m.user_id)=(p_assignment,p_tenant_id,p_actor)
    AND m.is_active AND m.revoked_at IS NULL AND m.role='staff' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active staff assignment required.' USING ERRCODE='42501'; END IF;
  SELECT l.* INTO delivery FROM public.email_send_logs l JOIN public.staged_gifts g ON (g.tenant_id,g.id)=(l.tenant_id,l.staged_gift_id)
   WHERE l.tenant_id=p_tenant_id AND l.id=p_delivery_id AND l.purpose IN ('receipt','updated_receipt')
     AND l.recipient_kind='donor' AND l.recipient_id=g.donor_id AND l.status='unknown'
   FOR UPDATE OF l;
  IF NOT FOUND OR p_identifier IS NULL OR (p_identifier IS DISTINCT FROM delivery.idempotency_key AND
       p_identifier IS DISTINCT FROM delivery.resend_message_id) THEN
    RAISE EXCEPTION 'No matching unknown receipt delivery.' USING ERRCODE='P0002';
  END IF;
  IF p_kind IS NULL OR p_kind NOT IN ('provider_event','provider_case') OR p_reference IS NULL
     OR p_reference COLLATE "C" !~ '^[A-Za-z0-9][A-Za-z0-9_./:-]{1,159}$' THEN
    RAISE EXCEPTION 'Provider non-delivery evidence is required.' USING ERRCODE='22023';
  END IF;
  IF p_kind='provider_event' AND NOT EXISTS(SELECT 1 FROM public.email_events e WHERE e.tenant_id=p_tenant_id
       AND e.resend_event_id=p_reference AND e.resend_message_id=delivery.resend_message_id
       AND e.event_type IN ('email.failed','email.bounced','email.suppressed')) THEN
    RAISE EXCEPTION 'Provider event does not establish non-delivery.' USING ERRCODE='22023';
  END IF;
  IF EXISTS (SELECT 1 FROM public.email_send_logs newer WHERE newer.id<>delivery.id
       AND (newer.tenant_id,newer.staged_gift_id)=(p_tenant_id,delivery.staged_gift_id)
       AND newer.purpose IN ('receipt','updated_receipt') AND
       (newer.resend_of=delivery.id OR ((newer.requested_at,newer.id)>(delivery.requested_at,delivery.id)
        AND newer.id IS DISTINCT FROM delivery.resend_of))) THEN
    RAISE EXCEPTION 'Review the current receipt delivery.' USING ERRCODE='40001';
  END IF;
  INSERT INTO private.receipt_resend_authorizations(parent_id,tenant_id,staged_gift_id,donor_id,actor_id,assignment_id,
    evidence_kind,evidence_ref,provider_identifier)
    VALUES (p_delivery_id,p_tenant_id,delivery.staged_gift_id,delivery.recipient_id,p_actor,p_assignment,p_kind,p_reference,p_identifier)
    ON CONFLICT (parent_id) DO NOTHING;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION private.record_receipt_non_delivery(uuid,uuid,text,text,text,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.record_receipt_non_delivery(uuid,uuid,text,text,text,uuid,uuid) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
CREATE FUNCTION tenant_guard.authorize_receipt_resend(p_tenant_id uuid,p_delivery_id uuid,p_identifier text,p_kind text,p_reference text)
RETURNS boolean LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
DECLARE ctx tenant_guard.command_context;
BEGIN
  ctx:=tenant_guard.begin_human_command(p_tenant_id,'contributions.manage_receipts');
  IF ctx.role IS DISTINCT FROM 'staff' OR authz.request_tenant_id() IS DISTINCT FROM ctx.tenant_id
     OR (NULLIF(pg_catalog.current_setting('request.headers',true),'')::jsonb->>'x-asym-assignment') IS DISTINCT FROM ctx.assignment_id::text THEN
    RAISE EXCEPTION 'An active receipt manager assignment is required.' USING ERRCODE='42501';
  END IF;
  RETURN private.record_receipt_non_delivery(ctx.tenant_id,p_delivery_id,p_identifier,p_kind,p_reference,ctx.actor_id,ctx.assignment_id);
END $$;
REVOKE ALL ON FUNCTION tenant_guard.authorize_receipt_resend(uuid,uuid,text,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.authorize_receipt_resend(uuid,uuid,text,text,text) TO authenticated;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
CREATE FUNCTION public.authorize_receipt_resend(p_tenant_id uuid,p_delivery_id uuid,p_identifier text,p_kind text,p_reference text)
RETURNS boolean LANGUAGE sql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
 SELECT tenant_guard.authorize_receipt_resend(p_tenant_id,p_delivery_id,p_identifier,p_kind,p_reference)
$$;
REVOKE ALL ON FUNCTION public.authorize_receipt_resend(uuid,uuid,text,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.authorize_receipt_resend(uuid,uuid,text,text,text) TO authenticated;

CREATE FUNCTION public.receipt_resend_authorized(p_tenant_id uuid,p_delivery_id uuid,p_gift_id uuid)
RETURNS boolean LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS (SELECT 1 FROM private.receipt_resend_authorizations a JOIN public.email_send_logs l ON l.id=a.parent_id
   JOIN public.staged_gifts g ON (g.tenant_id,g.id)=(a.tenant_id,a.staged_gift_id)
   WHERE a.tenant_id=p_tenant_id AND a.staged_gift_id=p_gift_id AND a.parent_id=p_delivery_id
     AND l.tenant_id=a.tenant_id AND l.status='unknown' AND a.donor_id=g.donor_id)
$$;
REVOKE ALL ON FUNCTION public.receipt_resend_authorized(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.receipt_resend_authorized(uuid,uuid,uuid) TO service_role,tenant_guard;

CREATE FUNCTION private.consume_receipt_resend_authorization() RETURNS trigger
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF EXISTS(SELECT 1 FROM public.email_send_logs p WHERE p.id=NEW.resend_of AND p.tenant_id=NEW.tenant_id AND p.status='unknown') THEN
    UPDATE private.receipt_resend_authorizations SET child_id=NEW.id
     WHERE parent_id=NEW.resend_of AND tenant_id=NEW.tenant_id AND child_id IS NULL AND donor_id=NEW.recipient_id AND staged_gift_id=NEW.staged_gift_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Review the unknown receipt before resending.' USING ERRCODE='42501'; END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.consume_receipt_resend_authorization() FROM PUBLIC,anon,authenticated,service_role,tenant_guard;
CREATE TRIGGER consume_receipt_resend_authorization AFTER INSERT ON public.email_send_logs FOR EACH ROW
 WHEN (NEW.resend_of IS NOT NULL AND NEW.purpose IN ('receipt','updated_receipt'))
 EXECUTE FUNCTION private.consume_receipt_resend_authorization();
CREATE FUNCTION authz.reconciled_receipt_parent_accepted(p_tenant uuid,p_child uuid)
RETURNS boolean LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
DECLARE state text;
BEGIN
  SELECT p.status INTO state FROM private.receipt_resend_authorizations a JOIN public.email_send_logs p
   ON (p.tenant_id,p.id)=(a.tenant_id,a.parent_id)
   WHERE a.child_id=p_child AND a.tenant_id=p_tenant FOR SHARE OF p;
  RETURN COALESCE(state IN ('sent','complained'),false);
END $$;
REVOKE ALL ON FUNCTION authz.reconciled_receipt_parent_accepted(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION authz.reconciled_receipt_parent_accepted(uuid,uuid) TO service_role,tenant_guard;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('public.mail_delivery_open(uuid,jsonb)'::regprocedure);
  before_text constant text := $old$       AND l.source_id = v_source_id;
    IF NOT FOUND THEN$old$;
  after_text constant text := $new$       AND l.source_id = v_source_id FOR SHARE;
    IF NOT FOUND THEN$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of public.mail_delivery_open(uuid,jsonb)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('public.mail_delivery_open(uuid,jsonb)'::regprocedure);
  before_text constant text := $old$    IF v_prior.status IN ('pending', 'submitting') THEN$old$;
  after_text constant text := $new$    IF COALESCE((p_request->>'reconciled')::boolean,false) AND
       (v_prior.status <> 'unknown' OR NOT public.receipt_resend_authorized(p_tenant_id,v_prior.id,v_gift)) THEN
      RAISE EXCEPTION 'Receipt delivery changed. Review its provider outcome.' USING ERRCODE='40001';
    END IF;
    IF v_prior.status IN ('pending','submitting') OR (v_prior.status='unknown' AND
       NOT COALESCE((p_request->>'reconciled')::boolean,false)) THEN$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of public.mail_delivery_open(uuid,jsonb)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('public.mail_delivery_claim(uuid,uuid,text,jsonb,text,text,boolean)'::regprocedure);
  before_text constant text := $old$  IF v_row.purpose = 'updated_receipt' THEN$old$;
  after_text constant text := $new$  IF v_row.resend_of IS NOT NULL AND authz.reconciled_receipt_parent_accepted(p_tenant_id,v_row.id) THEN
    v_withhold := 'receipt_already_accepted';
  END IF;
  IF v_row.purpose = 'updated_receipt' THEN$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of public.mail_delivery_claim(uuid,uuid,text,jsonb,text,text,boolean)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

CREATE FUNCTION private.reissue_delivery_disposition(p_tenant uuid,p_gift uuid,p_donor uuid)
RETURNS text LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
  SELECT CASE
    WHEN EXISTS (SELECT 1 FROM public.email_send_logs l WHERE (l.tenant_id,l.staged_gift_id)=(p_tenant,p_gift)
       AND l.purpose IN ('receipt','updated_receipt') AND (l.status IN ('sent','bounced','complained') OR l.sent_at IS NOT NULL))
      OR g.receipt_status='sent' THEN 'staff'
    WHEN EXISTS (SELECT 1 FROM public.email_send_logs l WHERE (l.tenant_id,l.staged_gift_id)=(p_tenant,p_gift)
       AND l.purpose IN ('receipt','updated_receipt') AND (l.status IN ('unknown','submitting') OR l.recipient_id IS DISTINCT FROM p_donor)) THEN 'uncertain'
    WHEN g.receipt_status NOT IN ('pending','failed') OR g.status<>'posted' OR g.donor_id IS DISTINCT FROM p_donor
       OR d.status='refunded' OR (d.refund_amount>0 AND d.refund_amount>=d.amount) THEN 'ineligible'
    WHEN g.receipt_status='failed' AND NOT EXISTS (SELECT 1 FROM public.email_send_logs l
       WHERE (l.tenant_id,l.staged_gift_id,l.recipient_id)=(p_tenant,p_gift,p_donor) AND l.purpose='receipt' AND l.status IN ('failed','not_sent')) THEN 'uncertain'
    ELSE 'automatic' END
    FROM public.staged_gifts g JOIN public.donations d ON (d.tenant_id,d.id)=(g.tenant_id,g.donation_id)
   WHERE g.tenant_id=p_tenant AND g.id=p_gift
$$;
CREATE FUNCTION private.due_receipt_reissues(p_limit integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
DECLARE task record; decision text; due jsonb:='[]'::jsonb;
BEGIN
  FOR task IN SELECT q.previous_facts_id,q.tenant_id,q.successor_facts_id,g.staged_gift_id,f.donor_id
      FROM private.receipt_reissues q JOIN public.posted_gifts g ON (g.tenant_id,g.id)=(q.tenant_id,q.posted_gift_id)
      JOIN public.gift_receipt_facts f ON (f.tenant_id,f.id)=(q.tenant_id,q.successor_facts_id)
      WHERE (q.mail_disposition IS NULL OR q.mail_disposition='uncertain')
        AND EXISTS(SELECT 1 FROM public.gift_receipt_files r WHERE (r.tenant_id,r.facts_id)=(f.tenant_id,f.id) AND r.status='ready')
      ORDER BY (q.mail_disposition IS NOT DISTINCT FROM 'uncertain'),q.requested_at,q.previous_facts_id LIMIT p_limit FOR UPDATE OF q SKIP LOCKED LOOP
    IF authz.receipt_version_obsolete(task.tenant_id,task.staged_gift_id,task.successor_facts_id::text) THEN
      decision:='ineligible';
    ELSE
      decision:=private.reissue_delivery_disposition(task.tenant_id,task.staged_gift_id,task.donor_id);
    END IF;
    IF decision='automatic' THEN
      due:=due||jsonb_build_object('tenant_id',task.tenant_id,'staged_gift_id',task.staged_gift_id,'facts_id',task.successor_facts_id);
      UPDATE private.receipt_reissues SET mail_disposition=NULL,requested_at=clock_timestamp() WHERE previous_facts_id=task.previous_facts_id;
    ELSIF decision='uncertain' THEN
      UPDATE private.receipt_reissues SET mail_disposition='uncertain',requested_at=clock_timestamp() WHERE previous_facts_id=task.previous_facts_id;
    ELSE
      UPDATE private.receipt_reissues SET mail_disposition=COALESCE(decision,'ineligible') WHERE previous_facts_id=task.previous_facts_id;
    END IF;
  END LOOP;
  RETURN due;
END $$;
CREATE FUNCTION authz.receipt_version_obsolete(p_tenant uuid,p_staged uuid,p_facts text)
RETURNS boolean LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
  SELECT EXISTS (SELECT 1 FROM public.posted_gifts g JOIN public.gift_receipt_facts f
    ON (f.tenant_id,f.posted_gift_id)=(g.tenant_id,g.id)
    WHERE g.tenant_id=p_tenant AND g.staged_gift_id=p_staged
      AND NOT EXISTS(SELECT 1 FROM public.gift_receipt_facts n WHERE (n.tenant_id,n.posted_gift_id)=(f.tenant_id,f.posted_gift_id) AND n.facts_version>f.facts_version)
      AND (EXISTS(SELECT 1 FROM private.receipt_reissues q WHERE q.previous_facts_id=f.id)
          OR f.fact_reason='void'
          OR ((p_facts IS NOT NULL OR f.fact_reason='worker_restricted') AND p_facts IS DISTINCT FROM f.id::text)))
$$;
REVOKE ALL ON FUNCTION private.reissue_delivery_disposition(uuid,uuid,uuid),private.due_receipt_reissues(integer),authz.receipt_version_obsolete(uuid,uuid,text) FROM PUBLIC,anon,authenticated,service_role,tenant_guard;
GRANT EXECUTE ON FUNCTION authz.receipt_version_obsolete(uuid,uuid,text) TO service_role,tenant_guard;

CREATE FUNCTION private.register_reissued_receipt_delivery() RETURNS trigger
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
DECLARE target private.receipt_reissues%ROWTYPE;
BEGIN
  IF NEW.status='not_sent' AND NEW.error_code='sender_missing' THEN
    RAISE EXCEPTION 'Sender is not connected for receipt reissue.' USING ERRCODE='40001';
  END IF;
  SELECT q.* INTO target
    FROM private.receipt_reissues q JOIN public.posted_gifts g ON (g.tenant_id,g.id)=(q.tenant_id,q.posted_gift_id)
    WHERE q.tenant_id=NEW.tenant_id AND q.successor_facts_id::text=NEW.metadata->>'restriction_reissue'
      AND g.staged_gift_id=NEW.staged_gift_id FOR UPDATE OF q;
  IF NOT FOUND OR NEW.idempotency_key IS DISTINCT FROM 'receipt-reissue/'||target.successor_facts_id::text
      OR (NEW.status IN ('pending','submitting') AND NEW.metadata->>'receipt_facts_id' IS DISTINCT FROM target.successor_facts_id::text)
      OR authz.receipt_version_obsolete(NEW.tenant_id,NEW.staged_gift_id,target.successor_facts_id::text)
      OR EXISTS(SELECT 1 FROM public.gift_receipt_facts f WHERE (f.tenant_id,f.posted_gift_id)=(target.tenant_id,target.posted_gift_id)
         AND f.facts_version>(SELECT a.facts_version FROM public.gift_receipt_facts a WHERE a.id=target.successor_facts_id))
      OR private.reissue_delivery_disposition(NEW.tenant_id,NEW.staged_gift_id,NEW.recipient_id) IS DISTINCT FROM 'automatic' THEN
    RAISE EXCEPTION 'Receipt reissue is no longer due.' USING ERRCODE='40001';
  END IF;
  UPDATE private.receipt_reissues SET mail_disposition='opened' WHERE previous_facts_id=target.previous_facts_id;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.register_reissued_receipt_delivery() FROM PUBLIC,anon,authenticated,service_role,tenant_guard;
CREATE TRIGGER open_reissue_delivery AFTER INSERT ON public.email_send_logs FOR EACH ROW
 WHEN (NEW.purpose='receipt' AND NEW.metadata ? 'restriction_reissue') EXECUTE FUNCTION private.register_reissued_receipt_delivery();

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('public.mail_delivery_sweep(integer,text,text)'::regprocedure);
  before_text constant text := $old$'expired', v_expired, 'purged', v_purged, 'rows', v_rows$old$;
  after_text constant text := $new$'expired', v_expired, 'purged', v_purged, 'rows', v_rows,
    'reissues', CASE WHEN p_purpose='receipt' AND p_source_kind='staged_gift'
       THEN private.due_receipt_reissues(GREATEST(0,LEAST(p_limit,200)))
       ELSE '[]'::jsonb END$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of public.mail_delivery_sweep(integer,text,text)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('public.mail_delivery_claim(uuid,uuid,text,jsonb,text,text,boolean)'::regprocedure);
  before_text constant text := $old$  IF v_withhold IS NULL AND v_row.purpose = 'receipt' AND v_donation IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.contribution_adjustments AS a$old$;
  after_text constant text := $new$  IF v_withhold IS NULL AND v_row.purpose='receipt' AND authz.receipt_version_obsolete(p_tenant_id,v_row.staged_gift_id,
       v_row.metadata->>'receipt_facts_id') THEN
    v_withhold:='receipt_superseded';
  END IF;

  IF v_withhold IS NULL AND v_row.purpose = 'receipt' AND v_donation IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.contribution_adjustments AS a$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of public.mail_delivery_claim(uuid,uuid,text,jsonb,text,text,boolean)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

CREATE FUNCTION public.receipt_file_reissue_pending(file public.gift_receipt_files)
RETURNS boolean LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS (SELECT 1 FROM public.gift_receipt_files r JOIN private.receipt_reissues q ON q.tenant_id=r.tenant_id
    AND (q.previous_facts_id=r.facts_id OR (q.successor_facts_id=r.facts_id AND r.status<>'ready'))
   WHERE (r.tenant_id,r.id,r.facts_id)=(file.tenant_id,file.id,file.facts_id))
$$;
REVOKE ALL ON FUNCTION public.receipt_file_reissue_pending(public.gift_receipt_files) FROM PUBLIC,anon,authenticated,tenant_guard;
GRANT EXECUTE ON FUNCTION public.receipt_file_reissue_pending(public.gift_receipt_files) TO service_role;

CREATE FUNCTION authz.reissued_receipt_still_due(p_tenant uuid,p_id uuid) RETURNS boolean
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
 SELECT NOT EXISTS(SELECT 1 FROM public.email_send_logs candidate JOIN public.email_send_logs other
   ON (other.tenant_id,other.staged_gift_id)=(candidate.tenant_id,candidate.staged_gift_id)
   WHERE candidate.id=p_id AND candidate.tenant_id=p_tenant AND candidate.metadata ? 'restriction_reissue'
     AND other.id<>candidate.id AND other.purpose IN ('receipt','updated_receipt')
     AND (other.sent_at IS NOT NULL OR other.status IN ('submitting','unknown','sent','bounced','complained')))
$$;
REVOKE ALL ON FUNCTION authz.reissued_receipt_still_due(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION authz.reissued_receipt_still_due(uuid,uuid) TO tenant_guard,service_role;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('public.mail_delivery_claim(uuid,uuid,text,jsonb,text,text,boolean)'::regprocedure);
  before_text constant text := $old$  IF v_withhold IS NULL AND v_row.purpose='receipt' AND authz.receipt_version_obsolete$old$;
  after_text constant text := $new$  IF v_withhold IS NULL AND v_row.metadata ? 'restriction_reissue' AND NOT authz.reissued_receipt_still_due(p_tenant_id,v_row.id) THEN
    v_withhold:='receipt_delivery_requires_review';
  END IF;
  IF v_withhold IS NULL AND v_row.purpose='receipt' AND authz.receipt_version_obsolete$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of public.mail_delivery_claim(uuid,uuid,text,jsonb,text,text,boolean)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

CREATE FUNCTION private.check_reissued_receipt_open() RETURNS trigger
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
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
  ELSIF NEW.status='pending' AND NOT (NEW.metadata ? 'restriction_reissue') AND
     NOT (NEW.resend_of IS NOT NULL AND (NEW.metadata->>'reviewed_receipt') IS NOT DISTINCT FROM 'true') AND EXISTS (
      SELECT 1 FROM private.receipt_reissues q JOIN public.posted_gifts g ON (g.tenant_id,g.id)=(q.tenant_id,q.posted_gift_id)
        WHERE g.tenant_id=NEW.tenant_id AND g.staged_gift_id=NEW.staged_gift_id
          AND q.successor_facts_id::text=NEW.metadata->>'receipt_facts_id') THEN
    NEW.status:='not_sent'; NEW.error_code:='receipt_delivery_requires_review';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.check_reissued_receipt_open() FROM PUBLIC,anon,authenticated,service_role,tenant_guard;
CREATE TRIGGER check_reissue_open BEFORE INSERT ON public.email_send_logs FOR EACH ROW
 WHEN (NEW.purpose='receipt') EXECUTE FUNCTION private.check_reissued_receipt_open();

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('public.gift_receipt_file_hold()'::regprocedure);
  before_text constant text := $old$  UPDATE public.gift_receipt_files AS r
     SET pending_reason = 'renderer_not_configured',
         updated_at = pg_catalog.now()
   WHERE r.status = 'pending'
     AND r.pending_reason = 'awaiting_render';$old$;
  after_text constant text := $new$  PERFORM private.process_receipt_reissues(10);
  UPDATE public.gift_receipt_files AS r
     SET pending_reason = 'renderer_not_configured',
         updated_at = pg_catalog.now()
   WHERE r.status = 'pending'
     AND r.pending_reason = 'awaiting_render'
     AND NOT EXISTS (
       SELECT 1 FROM private.receipt_reissues q
        WHERE q.previous_facts_id = r.facts_id
     )
     AND NOT EXISTS (
       SELECT 1 FROM public.gift_receipt_facts cur
       JOIN public.gift_receipt_facts newer
         ON (newer.tenant_id, newer.posted_gift_id) = (cur.tenant_id, cur.posted_gift_id)
        AND newer.facts_version > cur.facts_version
        WHERE (cur.tenant_id, cur.id) = (r.tenant_id, r.facts_id)
     );$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of public.gift_receipt_file_hold()';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

CREATE FUNCTION public.receipt_donor_has_accepted(p_tenant_id uuid,p_gift_id uuid,p_donor_id uuid)
RETURNS boolean LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM public.staged_gifts g WHERE (g.tenant_id,g.id,g.donor_id)=(p_tenant_id,p_gift_id,p_donor_id)
   AND (EXISTS(SELECT 1 FROM public.email_send_logs l WHERE (l.tenant_id,l.staged_gift_id,l.recipient_id)=(p_tenant_id,p_gift_id,p_donor_id)
          AND l.purpose IN ('receipt','updated_receipt') AND (l.sent_at IS NOT NULL OR l.status IN ('sent','complained','bounced')))
     OR (g.receipt_status='sent' AND NOT EXISTS(SELECT 1 FROM public.email_send_logs l
        WHERE (l.tenant_id,l.staged_gift_id)=(p_tenant_id,p_gift_id) AND l.purpose IN ('receipt','updated_receipt')
          AND l.recipient_id IS DISTINCT FROM p_donor_id))))
$$;
REVOKE ALL ON FUNCTION public.receipt_donor_has_accepted(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.receipt_donor_has_accepted(uuid,uuid,uuid) TO tenant_guard,service_role;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('public.mail_delivery_claim(uuid,uuid,text,jsonb,text,text,boolean)'::regprocedure);
  before_text constant text := $old$(v_row.purpose = 'receipt' OR v_receipt_status IS DISTINCT FROM 'sent')$old$;
  after_text constant text := $new$(v_row.purpose = 'receipt' OR NOT public.receipt_donor_has_accepted(p_tenant_id,v_row.staged_gift_id,v_donor))$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of public.mail_delivery_claim(uuid,uuid,text,jsonb,text,text,boolean)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('public.claim_correction_receipt_snapshot(uuid,uuid,uuid,text,jsonb,boolean,integer)'::regprocedure);
  before_text constant text := $old$AND g.receipt_status IS DISTINCT FROM 'sent'$old$;
  after_text constant text := $new$AND NOT public.receipt_donor_has_accepted(p_tenant_id,g.id,g.donor_id)$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of public.claim_correction_receipt_snapshot(uuid,uuid,uuid,text,jsonb,boolean,integer)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('public.mail_delivery_apply_event(jsonb)'::regprocedure);
  before_text constant text := $old$  PERFORM private.mail_delivery_apply_status($old$;
  after_text constant text := $new$  IF v_duplicate AND v_type='email.failed' AND NOT v_sign_in AND v_failure_reason IS NOT NULL THEN
    UPDATE public.email_events e SET failure_reason=v_failure_reason WHERE e.tenant_id=v_row.tenant_id
      AND e.resend_message_id=v_message AND e.event_type=v_type AND e.resend_event_id IN (v_event,v_legacy)
      AND e.occurred_at=v_occurred AND e.failure_reason IS NULL;
  END IF;

  PERFORM private.mail_delivery_apply_status($new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of public.mail_delivery_apply_event(jsonb)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('private.mail_delivery_apply_status(uuid,uuid,text,text,timestamptz,text)'::regprocedure);
  before_text constant text := $old$NULLIF(COALESCE(v_evidence.failure_reason,
          CASE WHEN v_type='email.failed' AND v_evidence.occurred_at=v_occurred THEN v_reason END,
          CASE WHEN v_initial_code='email.failed' THEN v_initial_reason END),'')$old$;
  after_text constant text := $new$NULLIF(v_evidence.failure_reason,'')$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of private.mail_delivery_apply_status(uuid,uuid,text,text,timestamptz,text)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('public.mail_delivery_open(uuid,jsonb)'::regprocedure);
  before_text constant text := $old$    VALUES (
      p_tenant_id,
      v_key,
      pg_catalog.gen_random_uuid()::TEXT,
      v_status,
      1,
      COALESCE(p_request->>'message_type', 'transactional'),
      NULLIF(p_request->>'template_id', ''),
      NULLIF(p_request->>'template_version_id', '')::UUID,
      v_requested_at,
      v_error,
      CASE WHEN v_status = 'not_sent' THEN 'No sender is connected for this organization.' END,
      0,
      COALESCE(p_request->'metadata', '{}'::JSONB),
      v_purpose,
      v_source_kind,
      v_source_id,
      v_gift,
      v_recipient_kind,
      v_recipient_id,
      NULLIF(p_request->>'artifact_id', '')::UUID,
      v_consent,
      v_resend_of,
      p_request->>'request_digest'
    )$old$;
  after_text constant text := $new$    SELECT
      p_tenant_id,
      v_key,
      pg_catalog.gen_random_uuid()::TEXT,
      v_status,
      1,
      COALESCE(p_request->>'message_type', 'transactional'),
      NULLIF(p_request->>'template_id', ''),
      NULLIF(p_request->>'template_version_id', '')::UUID,
      v_requested_at,
      v_error,
      CASE WHEN v_status = 'not_sent' THEN 'No sender is connected for this organization.' END,
      0,
      COALESCE(p_request->'metadata', '{}'::JSONB),
      v_purpose,
      v_source_kind,
      v_source_id,
      v_gift,
      v_recipient_kind,
      v_recipient_id,
      NULLIF(p_request->>'artifact_id', '')::UUID,
      v_consent,
      v_resend_of,
      p_request->>'request_digest'
    WHERE v_gift IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.email_send_logs l
       WHERE l.tenant_id=p_tenant_id AND l.idempotency_key=v_key
    )$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of public.mail_delivery_open(uuid,jsonb)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('private.require_mail_source(uuid,uuid,jsonb)'::regprocedure);
  before_text constant text := $old$  -- Delivery operations can update the gift after reading it. Serialize on its
  -- donation first so that two readers never have to upgrade shared gift locks.
  IF v_gift IS NOT NULL THEN
    SELECT d.id INTO v_donation$old$;
  after_text constant text := $new$  IF v_parent IS NULL AND v_purpose IN ('receipt','updated_receipt')
     AND (p_request->>'follow_up')::boolean THEN
    PERFORM 1 FROM public.email_send_logs parent
      WHERE parent.tenant_id=p_tenant_id AND parent.status IN ('failed','not_sent','suppressed')
        AND parent.id=(
          SELECT leaf.id FROM public.email_send_logs leaf
           WHERE (leaf.tenant_id,leaf.purpose,leaf.source_kind,leaf.source_id)=(p_tenant_id,v_purpose,v_kind,p_id)
             AND NOT EXISTS (SELECT 1 FROM public.email_send_logs child
               WHERE (child.tenant_id,child.resend_of)=(leaf.tenant_id,leaf.id))
           ORDER BY leaf.requested_at DESC,leaf.id DESC LIMIT 1
        )
      FOR KEY SHARE OF parent;
  END IF;
  -- Lock the donation before taking shared locks on the staged gift and donor.
  IF v_gift IS NOT NULL THEN
    SELECT d.id INTO v_donation$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of private.require_mail_source(uuid,uuid,jsonb)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('private.serialize_receipt_fact_version()'::regprocedure);
  before_text constant text := $old$  IF NEW.facts_version=1 AND prior.id IS NOT NULL THEN$old$;
  after_text constant text := $new$  IF NEW.fact_reason='void' AND EXISTS (
    SELECT 1 FROM pg_catalog.jsonb_array_elements(NEW.lines_snapshot) AS line
     WHERE (line->'amount_cents') IS DISTINCT FROM '0'::jsonb
  ) THEN
    RAISE EXCEPTION 'Every void receipt line must have a zero amount.' USING ERRCODE='23514';
  END IF;
  IF NEW.facts_version=1 AND prior.id IS NOT NULL THEN$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of private.serialize_receipt_fact_version()';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('public.check_correction_receipt_claim_current(uuid,uuid,uuid,uuid)'::regprocedure);
  before_text constant text := $old$state.revision>0$old$;
  after_text constant text := $new$state.successor_id IS NOT NULL OR EXISTS (
        SELECT 1 FROM public.gift_receipt_facts f
        LEFT JOIN private.receipt_reissues r ON (r.tenant_id,r.successor_facts_id)=(f.tenant_id,f.id)
        WHERE (f.tenant_id,f.posted_gift_id)=(g.tenant_id,g.id) AND f.facts_version>1
          AND (f.fact_reason<>'worker_restricted' OR NOT EXISTS (
            SELECT 1 FROM public.contribution_receipt_snapshots s
            JOIN public.contribution_adjustments a
              ON (a.tenant_id,a.donation_id,a.id)=(s.tenant_id,s.donation_id,s.adjustment_id)
            WHERE (s.tenant_id,s.donation_id,s.id)=(g.tenant_id,g.donation_id,p_snapshot_id)
              AND s.created_at>COALESCE(r.completed_at,f.created_at)
              AND a.id=p_adjustment_id AND a.created_at>COALESCE(r.completed_at,f.created_at)
          ))
      )$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text),1) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of public.check_correction_receipt_claim_current(uuid,uuid,uuid,uuid)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
COMMIT;
