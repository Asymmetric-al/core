-- AL-2681 / AL-2671. Bind the existing staff receipt requests to the reviewed
-- facts and delivery. The schedule and the dispatch worker share a primary
-- key. A confirmed additional copy has one key per reviewed current parent.
-- The command records no address, file content or provider evidence in the
-- workflow. The original three fields remain valid for a pre-upgrade row.
-- A retry never authorizes a second copy. A later acceptance on the reviewed
-- chain satisfies this version without moving the key back to an older log.
--
-- Expand only. The command signatures are unchanged. An optional version in
-- the single command's JSON and in each batch item pins the reviewed head.
-- The one-argument reader remains available. New fields on private work are
-- nullable and carry no default. No delivery, receipt or dispatch is rewritten.
-- Locks: the metadata-only additions take a short exclusive lock on the
-- private queue. Reserve and open take the existing posted-gift lock.
-- A busy dispatch table can stop the final policy change. On lock timeout
-- this transaction rolls back. Retry the migration in a quiet window.
-- LOCK-REVIEWED: issue=AL-2681 The dynamic function definitions name posted_gifts, email_send_logs and workflow_dispatch_requests without running their bodies. Only the final policy change locks workflow_dispatch_requests exclusively, with a 5s lock timeout. No table scan or row rewrite follows before commit.
-- EXPAND-EXCEPTION: Revoke only this transaction's temporary schema CREATE grant to tenant_guard. issue=AL-2681
--
-- Read-only check:
-- Check begins
-- SELECT to_regprocedure('public.mail_delivery_receipt_request_anchored(uuid,uuid,uuid,text)') IS NOT NULL
--    AND to_regprocedure('public.staff_receipt_delivery_states(uuid[],boolean)') IS NOT NULL
--    AND NOT has_function_privilege('authenticated','public.mail_delivery_receipt_request_anchored(uuid,uuid,uuid,text)','EXECUTE');
-- Check ends
-- Expected: true.
--
-- Down begins
--   -- No statement. Retain receipt bindings, attempts and request keys on
--   -- rollback. Earlier clients still call the original signatures. Drain
--   -- versioned work with the compatible mail worker before rolling it back.
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

ALTER TABLE private.receipt_reissues
  ADD COLUMN active_dispatch_id uuid,
  ADD COLUMN reviewed_delivery_id uuid,
  ADD COLUMN dispatch_until timestamptz,
  ADD COLUMN dispatch_error text,
  ADD COLUMN failed_dispatch_id uuid;

CREATE OR REPLACE FUNCTION private.receipt_copy_parent(p_tenant_id uuid, p_staged_gift_id uuid)
RETURNS uuid LANGUAGE sql STABLE PARALLEL SAFE SECURITY INVOKER SET search_path = '' AS $$
  SELECT l.id
    FROM public.staged_gifts s
    JOIN public.posted_gifts g ON (g.tenant_id,g.staged_gift_id,g.donation_id) = (s.tenant_id,s.id,s.donation_id)
   CROSS JOIN LATERAL (
     SELECT f.id, f.facts_version, f.fact_reason, f.donor_id FROM public.gift_receipt_facts f
      WHERE (f.tenant_id,f.posted_gift_id) = (g.tenant_id,g.id)
      ORDER BY f.facts_version DESC LIMIT 1
   ) h
    JOIN public.email_send_logs l ON (l.tenant_id,l.staged_gift_id,l.recipient_id) = (s.tenant_id,s.id,s.donor_id)
   WHERE (s.tenant_id,s.id) = (p_tenant_id,p_staged_gift_id)
     AND h.fact_reason <> 'void' AND h.donor_id = s.donor_id
     AND (l.purpose,l.source_kind,l.source_id,l.recipient_kind) = ('receipt','staged_gift',s.id,'donor')
     AND NOT (l.status = 'not_sent' AND l.metadata->>'receipt_target' IS NULL
          AND COALESCE(l.error_code IN ('receipt_delivery_requires_review','receipt_superseded'),false))
     AND (l.metadata->>'receipt_facts_id' = h.id::text
          OR (l.status = 'suppressed' AND l.resend_of IS NULL
              AND h.fact_reason = 'worker_restricted'
              AND l.metadata->>'receipt_facts_id' IS NULL
              AND l.metadata->>'receipt_target' IS NULL
              AND l.metadata->>'restriction_reissue' = h.id::text
              AND l.idempotency_key = 'receipt-reissue/' || h.id::text)
          OR (h.facts_version = 1 AND l.metadata->>'receipt_facts_id' IS NULL))
     AND (l.metadata->>'receipt_facts_version' IS NULL OR l.metadata->>'receipt_facts_version' = h.facts_version::text)
     AND (l.metadata->>'receipt_target' IS NULL OR l.metadata->>'receipt_target' = h.id::text)
     AND NOT EXISTS (
       SELECT 1 FROM public.email_send_logs c
        WHERE (c.tenant_id,c.staged_gift_id,c.resend_of) = (l.tenant_id,l.staged_gift_id,l.id)
          AND c.purpose = 'receipt' AND c.recipient_id = l.recipient_id
          AND NOT (c.status = 'not_sent' AND c.metadata->>'receipt_target' IS NULL
               AND COALESCE(c.error_code IN ('receipt_delivery_requires_review','receipt_superseded'),false))
          AND (c.metadata->>'receipt_facts_id' = h.id::text
               OR (h.facts_version = 1 AND c.metadata->>'receipt_facts_id' IS NULL))
     )
   ORDER BY l.requested_at DESC, l.id DESC LIMIT 1
$$;

CREATE FUNCTION private.receipt_copy_chain(
  p_tenant uuid, p_stage uuid, p_leaf uuid, p_facts uuid, p_version integer
)
RETURNS TABLE(id uuid, status text, requested_at timestamptz)
LANGUAGE sql STABLE PARALLEL SAFE SECURITY INVOKER SET search_path = '' AS $$
  WITH RECURSIVE eligible AS NOT MATERIALIZED (
    SELECT l.id, l.resend_of, l.status, l.requested_at
      FROM public.email_send_logs l
      JOIN public.staged_gifts s ON (s.tenant_id,s.id,s.donor_id) = (l.tenant_id,l.staged_gift_id,l.recipient_id)
     WHERE (s.tenant_id,s.id) = (p_tenant,p_stage)
       AND (l.purpose,l.source_kind,l.source_id,l.recipient_kind) = ('receipt','staged_gift',p_stage,'donor')
       AND (l.metadata->>'receipt_facts_id' = p_facts::text
            OR (p_version = 1 AND l.metadata->>'receipt_facts_id' IS NULL))
       AND (l.metadata->>'receipt_facts_version' IS NULL OR l.metadata->>'receipt_facts_version' = p_version::text)
       AND (l.metadata->>'receipt_target' IS NULL OR l.metadata->>'receipt_target' = p_facts::text)
  ), chain AS (
    SELECT l.* FROM eligible l WHERE l.id = p_leaf
    UNION
    SELECT p.* FROM chain c JOIN eligible p ON p.id = c.resend_of
  )
  SELECT c.id, c.status, c.requested_at FROM chain c
$$;
ALTER FUNCTION private.receipt_copy_chain(uuid,uuid,uuid,uuid,integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.receipt_copy_chain(uuid,uuid,uuid,uuid,integer) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.unresolved_prior_receipt(p_tenant uuid, p_stage uuid, p_facts uuid)
RETURNS uuid LANGUAGE sql STABLE PARALLEL SAFE SECURITY INVOKER SET search_path = '' AS $$
  SELECT CASE WHEN l.status IN ('unknown','submitting')
                    AND l.metadata->>'receipt_facts_id' IS DISTINCT FROM p_facts::text
              THEN l.id END
    FROM public.email_send_logs l
    JOIN public.staged_gifts s ON (s.tenant_id,s.id,s.donor_id) = (l.tenant_id,l.staged_gift_id,l.recipient_id)
   WHERE (l.tenant_id,l.staged_gift_id) = (p_tenant,p_stage)
     AND l.purpose IN ('receipt','updated_receipt')
     AND NOT (l.status = 'not_sent' AND l.metadata->>'receipt_target' IS NULL
          AND COALESCE(l.error_code IN ('receipt_delivery_requires_review','receipt_superseded'),false))
   ORDER BY l.requested_at DESC,l.id DESC LIMIT 1
$$;
ALTER FUNCTION private.unresolved_prior_receipt(uuid,uuid,uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.unresolved_prior_receipt(uuid,uuid,uuid) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

DO $patch$
DECLARE
  target regprocedure := 'private.staff_receipt_delivery_state(uuid,uuid)'::regprocedure;
  body text := pg_catalog.pg_get_functiondef(target);
  original text[] := ARRAY[
    $old$  v_mail record;$old$,
    $old$SELECT q.mail_disposition, q.next_attempt_at, q.primary_delivery_id$old$,
    $old$SELECT l.status, l.error_code, l.requested_at$old$,
    $old$     AND (
       l.id = v_target.primary_delivery_id
       OR l.metadata->>'receipt_target' = v_head.id::text
       OR l.metadata->>'receipt_facts_id' = v_head.id::text
     )
   ORDER BY l.requested_at DESC, l.id DESC
   LIMIT 1;

  IF v_mail.status IS NOT NULL THEN
$old$,
    $old$      THEN 'needs_review'$old$,
    $old$  receipt_status := CASE state$old$
  ];
  revised text[] := ARRAY[
    $new$  v_mail record;
  v_accepted_attempt_at timestamptz;$new$,
    $new$SELECT q.mail_disposition, q.next_attempt_at, q.active_dispatch_id, q.dispatch_error, q.reason_code$new$,
    $new$SELECT l.status, l.error_code, l.requested_at, l.resend_of$new$,
    $new$     AND l.id = private.receipt_copy_parent(p_tenant,v_stage_id);

  IF v_mail.resend_of IS NOT NULL AND v_mail.status IN ('failed','not_sent','suppressed','unknown') THEN
    SELECT a.requested_at INTO v_accepted_attempt_at
      FROM private.receipt_copy_chain(p_tenant,v_stage_id,v_mail.resend_of,v_head.id,v_head.facts_version) a
     WHERE a.status = 'sent' ORDER BY a.requested_at DESC LIMIT 1;
    IF FOUND AND v_mail.status <> 'unknown' THEN
      v_mail.status := 'sent';
      v_mail.requested_at := v_accepted_attempt_at;
    END IF;
  END IF;

  IF v_target.active_dispatch_id IS NOT NULL THEN
    state := 'queued';
  ELSIF v_mail.status IS NULL AND v_head.facts_version > 1
     AND private.unresolved_prior_receipt(p_tenant,v_stage_id,v_head.id) IS NOT NULL THEN
    state := 'unknown';
    reason := 'previous_receipt_unresolved';
  ELSIF v_target.dispatch_error IS NOT NULL AND v_mail.status IS DISTINCT FROM 'unknown' THEN
    state := 'failed';
    reason := v_target.dispatch_error;
  ELSIF v_mail.status IS NOT NULL THEN
$new$,
    $new$      THEN COALESCE(v_target.reason_code,'needs_review')$new$,
    $new$  IF (v_mail.status = 'sent' AND state IN ('queued','failed'))
     OR (v_mail.status = 'unknown' AND v_accepted_attempt_at IS NOT NULL) THEN
    receipt_status := 'sent';
    attempted_at := COALESCE(v_accepted_attempt_at,v_mail.requested_at);
    RETURN NEXT;
    RETURN;
  END IF;
  receipt_status := CASE state$new$
  ];
BEGIN
  FOR i IN 1..pg_catalog.array_length(original, 1) LOOP
    IF pg_catalog.cardinality(pg_catalog.string_to_array(body, original[i])) <> 2 THEN
      RAISE EXCEPTION 'Unexpected definition of % at edit %', target, i;
    END IF;
    body := pg_catalog.replace(body, original[i], revised[i]);
  END LOOP;
  EXECUTE body;
END
$patch$;

CREATE FUNCTION public.staff_receipt_delivery_states(p_contribution_ids uuid[], p_include_attempts boolean)
RETURNS TABLE(contribution_id uuid, state text, receipt_status text, facts_version integer, receipt_number bigint,
              reason text, attempted_at timestamptz, next_attempt_at timestamptz, attempt_id uuid, can_retry_suppressed boolean)
LANGUAGE plpgsql STABLE PARALLEL UNSAFE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  tenant uuid := authz.current_tenant_id();
  manages boolean := authz.assignment_holds('contributions.manage_receipts');
BEGIN
  RETURN QUERY
    SELECT r.*, reviewed.id,
      CASE WHEN reviewed.id IS NOT NULL AND r.state = 'withheld' AND r.reason = 'contact_blocked'
        AND r.receipt_status = 'not_sent' THEN EXISTS (
        SELECT 1 FROM public.email_send_logs l
          JOIN public.donors d ON (d.tenant_id,d.id) = (l.tenant_id,l.recipient_id)
          CROSS JOIN LATERAL (
            SELECT public.mail_suppression_key(address.value) AS key
              FROM (VALUES (1,d.email), (2,(
                SELECT pg_catalog.max(p.email)
                  FROM public.account_links a LEFT JOIN public.profiles p ON p.id = a.user_id
                 WHERE (a.tenant_id,a.party_id) = (d.tenant_id,d.party_id)
                HAVING pg_catalog.count(*) = 1
              ))) address(priority,value)
             WHERE address.value = private.mail_bare_address(address.value)
               AND address.value = pg_catalog.normalize(address.value,'NFKC')
             ORDER BY address.priority LIMIT 1
          ) mailbox
         WHERE (l.tenant_id,l.id,l.staged_gift_id,l.recipient_id) = (tenant,reviewed.id,s.id,s.donor_id)
           AND l.status = 'suppressed' AND s.status = 'posted' AND d.do_not_contact IS NOT TRUE
           AND mailbox.key IS NOT NULL
           AND NOT EXISTS (
             SELECT 1 FROM public.email_suppressions e
              WHERE (e.tenant_id,e.email) = (tenant,mailbox.key)
             HAVING pg_catalog.count(*) > 50 OR pg_catalog.bool_or(e.suppression_type IN ('bounce','spam','manual'))
           )
           AND EXISTS (
             SELECT 1 FROM private.current_receipt_source(tenant,g.id) src
              WHERE src.decision = 'current' AND src.facts_id = f.id
           )
      ) END
      FROM public.staff_receipt_delivery_states(p_contribution_ids) r
      LEFT JOIN public.staged_gifts s ON (s.tenant_id,s.donation_id) = (tenant,r.contribution_id)
      LEFT JOIN public.posted_gifts g ON (g.tenant_id,g.staged_gift_id) = (tenant,s.id)
      LEFT JOIN public.gift_receipt_facts f ON (f.tenant_id,f.posted_gift_id,f.facts_version) = (tenant,g.id,r.facts_version)
      CROSS JOIN LATERAL (
        SELECT CASE WHEN p_include_attempts AND manages AND r.facts_version IS NOT NULL AND r.state <> 'not_due'
          THEN CASE WHEN r.reason = 'previous_receipt_unresolved'
            THEN private.unresolved_prior_receipt(tenant,s.id,f.id)
            ELSE private.receipt_copy_parent(tenant,s.id) END END AS id
        OFFSET 0
      ) reviewed;
END $$;
ALTER FUNCTION public.staff_receipt_delivery_states(uuid[],boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.staff_receipt_delivery_states(uuid[],boolean) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.staff_receipt_delivery_states(uuid[],boolean) TO authenticated;

CREATE FUNCTION private.receipt_request_projection(p_tenant uuid, p_donation uuid)
RETURNS jsonb LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY DEFINER SET search_path = '' AS $$
  SELECT pg_catalog.jsonb_build_object('state',r.state,'facts_version',r.facts_version)
    FROM public.staff_receipt_delivery_states(ARRAY[p_donation]) r
   WHERE p_tenant::text = pg_catalog.current_setting('app.current_tenant_id',true)
     AND p_tenant = authz.current_tenant_id() AND r.contribution_id = p_donation
$$;
ALTER FUNCTION private.receipt_request_projection(uuid,uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.receipt_request_projection(uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.receipt_request_projection(uuid,uuid) TO tenant_guard;


CREATE FUNCTION private.receipt_has_mailbox(p_tenant uuid, p_donor uuid)
RETURNS boolean LANGUAGE sql STABLE PARALLEL SAFE SECURITY INVOKER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.donors d
      LEFT JOIN LATERAL (
        SELECT (pg_catalog.array_agg(a.user_id))[1] AS profile_id
          FROM public.account_links a
         WHERE (a.tenant_id,a.party_id) = (d.tenant_id,d.party_id)
        HAVING pg_catalog.count(*) = 1
      ) link ON true
      LEFT JOIN public.profiles p ON p.id = link.profile_id
     CROSS JOIN LATERAL (VALUES (d.email), (p.email)) AS address(value)
     WHERE (d.tenant_id,d.id) = (p_tenant,p_donor)
       AND address.value = pg_catalog.normalize(address.value,'NFKC')
       AND address.value COLLATE "C" ~ '^[^@[:space:][:cntrl:]<>()\[\]\\,;:"。]+@[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)+$'
       AND address.value !~ U&'[\0080-\009F\00AD\200B-\200F\2028-\202E\2060-\206F\FEFF]'
  )
$$;
ALTER FUNCTION private.receipt_has_mailbox(uuid,uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.receipt_has_mailbox(uuid,uuid) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.reserve_receipt_request(
  p_ctx tenant_guard.command_context, p_donation uuid, p_stage uuid, p_parent uuid,
  p_dispatch uuid, p_review jsonb
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  tenant uuid := p_ctx.tenant_id;
  gift public.posted_gifts%ROWTYPE;
  src record;
  target private.receipt_reissues%ROWTYPE;
  leaf uuid;
  prior uuid;
  parent public.email_send_logs%ROWTYPE;
  intent text := 'primary';
  expected integer := (p_review->>'expectedFactsVersion')::integer;
  copy_requested boolean := COALESCE((p_review->>'copy')::boolean,false);
  has_evidence boolean := COALESCE(p_review ? 'kind',false);
BEGIN
  IF tenant IS NULL OR tenant::text IS DISTINCT FROM pg_catalog.current_setting('app.current_tenant_id',true)
     OR p_ctx.actor_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Receipt manager context changed.' USING ERRCODE='42501';
  END IF;
  SELECT g.* INTO gift FROM public.posted_gifts g JOIN public.staged_gifts s
    ON (s.tenant_id,s.id,s.donation_id,s.donor_id) = (g.tenant_id,g.staged_gift_id,g.donation_id,g.donor_id)
   WHERE (g.tenant_id,g.donation_id,g.staged_gift_id) = (tenant,p_donation,p_stage);
  IF NOT FOUND THEN
    IF EXISTS (SELECT 1 FROM public.staged_gifts s
      WHERE (s.tenant_id,s.id,s.donation_id,s.status)=(tenant,p_stage,p_donation,'refunded')) THEN
      RETURN '{"outcome":"not_due"}'::jsonb;
    END IF;
    RAISE EXCEPTION 'contribution_not_found' USING ERRCODE='P0002';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(gift.id::text,2681));
  SELECT * INTO src FROM private.current_receipt_source(tenant,gift.id);
  IF src.decision IS DISTINCT FROM 'current' THEN
    IF src.decision IN ('missing_facts','inconsistent','unsafe_projection','pending_reissue') THEN
      RAISE EXCEPTION 'corrected_receipt_file_unavailable' USING ERRCODE='23514';
    END IF;
    RETURN '{"outcome":"not_due"}'::jsonb;
  END IF;
  IF expected IS NOT NULL AND expected IS DISTINCT FROM src.facts_version THEN
    RAISE EXCEPTION 'Reload and review the current receipt delivery before sending another copy.' USING ERRCODE='40001';
  END IF;

  SELECT q.* INTO target FROM private.receipt_reissues q
   WHERE (q.tenant_id,q.posted_gift_id,q.successor_facts_id) = (tenant,gift.id,src.facts_id)
     FOR UPDATE;
  IF target.mail_disposition IN ('superseded','not_due','ineligible') THEN
    RAISE EXCEPTION 'corrected_receipt_file_unavailable' USING ERRCODE='23514';
  END IF;
  leaf := private.receipt_copy_parent(tenant,p_stage);
  IF leaf IS NULL AND src.facts_version > 1 THEN
    prior := private.unresolved_prior_receipt(tenant,p_stage,src.facts_id);
  END IF;
  IF copy_requested AND p_parent IS NULL THEN
    IF expected IS NOT NULL OR src.facts_version <> 1 THEN
      RAISE EXCEPTION 'Reload and review the current receipt delivery before sending another copy.' USING ERRCODE='40001';
    END IF;
    p_parent := leaf;
  END IF;
  IF p_parent IS NOT NULL THEN
    SELECT l.* INTO parent FROM public.email_send_logs l
     WHERE (l.tenant_id,l.id,l.staged_gift_id,l.recipient_id) = (tenant,p_parent,p_stage,gift.donor_id)
       AND l.recipient_kind='donor' AND l.purpose IN ('receipt','updated_receipt');
    IF NOT FOUND THEN
      RAISE EXCEPTION 'receipt_delivery_not_found' USING ERRCODE='P0002';
    END IF;
    IF parent.purpose = 'updated_receipt' THEN
      RAISE EXCEPTION 'corrected_receipt_file_unavailable' USING ERRCODE='23514';
    END IF;
    IF p_parent IS DISTINCT FROM leaf AND EXISTS (
      SELECT 1 FROM public.email_send_logs c
       WHERE (c.tenant_id,c.id,c.resend_of)=(tenant,leaf,p_parent) AND c.status IN ('pending','submitting')
    ) THEN RETURN '{"outcome":"in_progress"}'::jsonb; END IF;
    IF (parent.source_kind,parent.source_id) IS DISTINCT FROM ('staged_gift'::text,p_stage)
       OR (p_parent IS DISTINCT FROM leaf AND (p_parent IS DISTINCT FROM prior OR NOT has_evidence OR copy_requested)) THEN
      RAISE EXCEPTION 'Reload and review the current receipt delivery before sending another copy.' USING ERRCODE='40001';
    END IF;
    IF parent.status IN ('pending','submitting') THEN RETURN '{"outcome":"in_progress"}'::jsonb; END IF;
    IF parent.status IN ('bounced','complained') THEN RAISE EXCEPTION 'receipt_delivery_bounced' USING ERRCODE='23514'; END IF;
    IF p_parent = leaf THEN
      -- The original single command named an already-sent v1 delivery as its
      -- confirmation. Versioned callers must supply the choice they reviewed.
      IF p_review IS NULL AND src.facts_version = 1 AND parent.status = 'sent' THEN
        copy_requested := true;
      END IF;
      IF copy_requested IS DISTINCT FROM (parent.status = 'sent' OR EXISTS (
        SELECT 1 FROM private.receipt_copy_chain(tenant,p_stage,parent.resend_of,src.facts_id,src.facts_version) a
         WHERE a.status = 'sent'
      )) THEN
        RAISE EXCEPTION 'Reload and review the current receipt delivery before sending another copy.' USING ERRCODE='40001';
      END IF;
    END IF;
    IF has_evidence AND parent.status <> 'unknown' THEN
      RAISE EXCEPTION 'This delivery is no longer unknown. Reload the gift.' USING ERRCODE='40001';
    END IF;
    IF parent.status = 'unknown' AND NOT has_evidence
       AND (copy_requested OR NOT public.receipt_resend_authorized(tenant,p_parent,p_stage)) THEN
      RAISE EXCEPTION 'Delivery is unresolved. Review the provider outcome before sending another receipt.' USING ERRCODE='23514';
    END IF;
    intent := CASE WHEN p_parent = prior THEN 'resolve'
                   WHEN parent.status = 'unknown' AND copy_requested THEN 'reconcile_copy'
                   WHEN parent.status = 'unknown' THEN 'reconcile'
                   WHEN copy_requested THEN 'copy' ELSE 'retry' END;
  ELSIF prior IS NOT NULL OR leaf IS NOT NULL THEN
    SELECT l.* INTO parent FROM public.email_send_logs l WHERE (l.tenant_id,l.id) = (tenant,COALESCE(leaf,prior));
    IF parent.status IN ('bounced','complained') THEN RAISE EXCEPTION 'receipt_delivery_bounced' USING ERRCODE='23514'; END IF;
    IF parent.status = 'unknown' THEN
      RAISE EXCEPTION 'Delivery is unresolved. Review the provider outcome before sending another receipt.' USING ERRCODE='23514';
    END IF;
    IF parent.status IN ('pending','submitting') THEN RETURN '{"outcome":"in_progress"}'::jsonb; END IF;
    RAISE EXCEPTION 'Reload and review the current receipt delivery before sending another copy.' USING ERRCODE='40001';
  END IF;
  IF target.active_dispatch_id IS NOT NULL AND target.dispatch_until > pg_catalog.clock_timestamp() THEN
    RETURN '{"outcome":"in_progress"}'::jsonb;
  END IF;
  IF NOT private.receipt_has_mailbox(tenant,gift.donor_id) THEN
    RAISE EXCEPTION 'receipt_email_unavailable' USING ERRCODE='23514';
  END IF;
  IF has_evidence THEN
    PERFORM private.record_receipt_non_delivery(tenant,p_parent,p_review->>'identifier',
      p_review->>'kind',p_review->>'reference',p_ctx.actor_id,p_ctx.assignment_id);
    IF intent = 'reconcile_copy' AND NOT EXISTS (
      SELECT 1 FROM private.receipt_resend_authorizations a
       WHERE (a.tenant_id,a.staged_gift_id,a.donor_id,a.parent_id) = (tenant,p_stage,gift.donor_id,p_parent)
         AND (a.provider_identifier,a.evidence_kind,a.evidence_ref) =
             (p_review->>'identifier',p_review->>'kind',p_review->>'reference')
         AND a.child_id IS NULL
    ) THEN
      RAISE EXCEPTION 'receipt_resend_evidence_invalid' USING ERRCODE='22023';
    END IF;
  END IF;
  -- Older workers send a reviewed first receipt with the original donation
  -- key. Reserving the automatic key here would block that delivery.
  IF expected IS NULL AND intent = 'primary' AND src.facts_version = 1
     AND (target.id IS NULL OR (
       target.mail_reason = 'first' AND target.previous_facts_id IS NULL
       AND target.mail_disposition IN ('review','staff','held')
       AND target.primary_delivery_id IS NULL AND target.active_dispatch_id IS NULL
     )) THEN
    RETURN pg_catalog.jsonb_build_object(
      'legacyPrimary',true,'factsId',src.facts_id,'intent',intent
    );
  END IF;
  IF target.id IS NULL THEN
    INSERT INTO private.receipt_reissues(tenant_id,posted_gift_id,successor_facts_id,completed_at,mail_reason,mail_disposition)
    SELECT tenant,gift.id,f.id,pg_catalog.clock_timestamp(),
           CASE WHEN f.fact_reason='initial' THEN 'first' WHEN f.fact_reason IN ('refund','dispute') THEN 'money'
                ELSE 'source_correction' END,'staff'
      FROM public.gift_receipt_facts f
     WHERE (f.tenant_id,f.posted_gift_id,f.id,f.donor_id)=(tenant,gift.id,src.facts_id,gift.donor_id)
    RETURNING * INTO STRICT target;
  END IF;
  UPDATE private.receipt_reissues
     SET active_dispatch_id=p_dispatch, reviewed_delivery_id=p_parent,
         dispatch_until=pg_catalog.clock_timestamp()+interval '10 minutes', dispatch_error=NULL,
         mail_disposition=CASE WHEN intent IN ('primary','resolve') THEN NULL ELSE mail_disposition END,
         next_attempt_at=NULL, failure_count=0, reason_code=NULL
   WHERE (tenant_id,id)=(tenant,target.id);
  RETURN pg_catalog.jsonb_build_object(
    'factsId',src.facts_id,'factsVersion',src.facts_version,'donorId',gift.donor_id,
    'resendOf',p_parent,'intent',intent,'receiptReason',target.mail_reason
  );
END $$;
ALTER FUNCTION private.reserve_receipt_request(tenant_guard.command_context,uuid,uuid,uuid,uuid,jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.reserve_receipt_request(tenant_guard.command_context,uuid,uuid,uuid,uuid,jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.reserve_receipt_request(tenant_guard.command_context,uuid,uuid,uuid,uuid,jsonb) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.queue_receipt_resend(
  p_ctx tenant_guard.command_context, p_donation_id uuid, p_staged_gift_id uuid,
  p_resend_of uuid, p_request_key text, p_source_surface text, p_evidence jsonb
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_donation_found_id uuid;
  v_gift record;
  v_existing record;
  v_dispatch_id uuid := pg_catalog.gen_random_uuid();
  v_key text := 'receipt-resend/' || p_request_key;
  v_hash text := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
    pg_catalog.jsonb_build_array(p_donation_id,p_staged_gift_id,p_resend_of,p_ctx.assignment_id,p_source_surface,p_evidence - 'replayOnly')::text,'UTF8'
  )),'hex');
  v_context jsonb := pg_catalog.jsonb_build_object(
    'donationId',p_donation_id,'resendOf',p_resend_of,'requestedBy',p_ctx.assignment_id);
  binding jsonb;
BEGIN
  IF p_ctx.tenant_id IS NULL OR pg_catalog.current_setting('app.current_tenant_id',true) IS DISTINCT FROM p_ctx.tenant_id::text THEN
    RAISE EXCEPTION 'tenant_guard: tenant context mismatch' USING ERRCODE='42501';
  END IF;
  IF p_donation_id IS NULL OR p_staged_gift_id IS NULL THEN
    RAISE EXCEPTION 'receipt_resend_input_invalid' USING ERRCODE='22023';
  END IF;
  IF p_resend_of IS NULL AND p_evidence ? 'kind' THEN
    RAISE EXCEPTION 'receipt_resend_evidence_requires_parent' USING ERRCODE='22023';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_ctx.tenant_id::text || '/' || v_key,2681));
  SELECT w.id,w.product_area,w.workflow_name,w.subject_type,w.subject_id,w.context INTO v_existing
    FROM public.workflow_dispatch_requests w
   WHERE (w.tenant_id,w.idempotency_key) = (p_ctx.tenant_id,v_key);
  IF FOUND THEN
    IF v_existing.product_area = 'contributions' AND v_existing.workflow_name = 'contributions/receipt-resend.requested'
       AND v_existing.subject_type = 'staged_gift' AND v_existing.subject_id = p_staged_gift_id::text
       AND v_existing.context->>'donationId' = p_donation_id::text
       AND v_existing.context->>'requestedBy' = p_ctx.assignment_id::text
       AND (v_existing.context->>'requestHash' = v_hash
            OR (v_existing.context = v_context AND NOT COALESCE(p_evidence ? 'expectedFactsVersion',false))) THEN
      RETURN pg_catalog.jsonb_build_object('outcome','replay','dispatch_request_id',v_existing.id,
        'current',private.receipt_request_projection(p_ctx.tenant_id,p_donation_id));
    END IF;
    RAISE EXCEPTION 'receipt_resend_key_reused' USING ERRCODE='23505';
  END IF;

  IF p_evidence ? 'replayOnly' THEN
    RAISE EXCEPTION 'Reload and review the current receipt delivery before sending another copy.' USING ERRCODE='40001';
  END IF;
  SELECT d.id
    INTO v_donation_found_id
    FROM public.donations AS d
   WHERE d.tenant_id = p_ctx.tenant_id
     AND d.id = p_donation_id
     FOR SHARE;

  IF NOT FOUND THEN
    IF private.staged_gift_is_legacy(p_ctx.tenant_id, p_staged_gift_id) THEN
      RAISE EXCEPTION 'legacy_staged_gift_refused'
        USING ERRCODE = '23514';
    END IF;
    RAISE EXCEPTION 'contribution_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT g.id, g.donation_id, g.donor_id, g.status
    INTO v_gift
    FROM public.staged_gifts AS g
   WHERE g.tenant_id = p_ctx.tenant_id
     AND g.id = p_staged_gift_id
     AND g.donation_id = p_donation_id
     FOR SHARE;

  IF NOT FOUND THEN
    IF private.staged_gift_is_legacy(p_ctx.tenant_id, p_staged_gift_id) THEN
      RAISE EXCEPTION 'legacy_staged_gift_refused'
        USING ERRCODE = '23514';
    END IF;
    RAISE EXCEPTION 'contribution_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_gift.status NOT IN ('posted', 'refunded')
     OR (v_gift.status = 'refunded'
         AND NOT private.receipt_resend_has_source(p_ctx.tenant_id, p_staged_gift_id)) THEN
    RAISE EXCEPTION 'unposted_line_based_receipt'
      USING ERRCODE = '23514';
  END IF;

  binding := private.reserve_receipt_request(p_ctx,p_donation_id,p_staged_gift_id,p_resend_of,v_dispatch_id,p_evidence);
  IF binding ? 'outcome' THEN RETURN binding; END IF;
  IF NOT (binding ? 'legacyPrimary') THEN
    v_context := v_context || binding || pg_catalog.jsonb_build_object('requestHash',v_hash);
  END IF;
  INSERT INTO public.workflow_dispatch_requests (
    id, tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, context
  ) VALUES (
    v_dispatch_id,p_ctx.tenant_id,'contributions','contributions/receipt-resend.requested',
    'staged_gift',p_staged_gift_id::text,v_key,v_context
  );
  INSERT INTO public.audit_logs (tenant_id,user_id,action,resource_type,resource_id,details)
  VALUES (p_ctx.tenant_id,p_ctx.actor_id,'receipt_resend_requested','staged_gift',p_staged_gift_id::text,
    pg_catalog.jsonb_build_object('assignment_id',p_ctx.assignment_id,'donation_id',p_donation_id,
      'resend_of',binding->'resendOf','dispatch_request_id',v_dispatch_id,'source_surface',p_source_surface,
      'facts_id',binding->'factsId','intent',binding->'intent') ||
    CASE WHEN p_evidence ? 'kind' THEN pg_catalog.jsonb_build_object('evidence_kind',p_evidence->>'kind') ELSE '{}'::jsonb END);
  RETURN pg_catalog.jsonb_build_object('outcome','queued','tenant_id',p_ctx.tenant_id,
    'donation_id',p_donation_id,'staged_gift_id',p_staged_gift_id,'dispatch_request_id',v_dispatch_id);
END $$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.mail_delivery_open_anchored(p_tenant_id uuid, p_source_id uuid, p_request jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_answer jsonb;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  PERFORM private.require_mail_source(p_tenant_id,p_source_id,p_request);
  PERFORM pg_catalog.set_config('app.mail_receipt_gift',COALESCE(p_request->>'staged_gift_id',''),true);
  -- The previous worker has no dispatch id on the mail request. Once its
  -- original delivery exists, replay that key even after a failure. A new
  -- attempt requires staff to review the delivery and name it as the parent.
  IF p_request->>'purpose' = 'receipt' AND p_request->>'source_kind' = 'staged_gift'
     AND p_request->>'resend_of' IS NULL AND (p_request->>'follow_up')::boolean
     AND EXISTS (
       SELECT 1 FROM public.email_send_logs l
        WHERE (l.tenant_id,l.idempotency_key)=(p_tenant_id,p_request->>'submission_key')
          AND l.staged_gift_id=p_source_id AND l.resend_of IS NULL
     ) AND EXISTS (
       SELECT 1 FROM public.workflow_dispatch_requests w
        WHERE (w.tenant_id,w.subject_type,w.subject_id)=(p_tenant_id,'staged_gift',p_source_id::text)
          AND w.product_area='contributions' AND w.workflow_name='contributions/receipt-resend.requested'
          AND w.context->'resendOf'='null'::jsonb AND NOT (w.context ? 'factsId')
          AND p_request->>'submission_key' =
              'donation-receipt/' || p_tenant_id::text || '/' || (w.context->>'donationId') || '/' || p_source_id::text
     ) THEN
    p_request := p_request || '{"follow_up":false}'::jsonb;
  END IF;
  v_answer := public.mail_delivery_open(p_tenant_id,p_request);
  -- The older command may have returned a prior attempt by key or follow-up.
  -- Roll back every effect if its associated gift or recipient differs.
  PERFORM 1 FROM public.email_send_logs l WHERE l.tenant_id=p_tenant_id AND l.id=(v_answer->>'id')::uuid
    AND l.source_id=p_source_id AND l.source_kind=p_request->>'source_kind' AND l.purpose=p_request->>'purpose'
    AND l.recipient_kind=p_request->>'recipient_kind' AND l.recipient_id=(p_request->>'recipient_id')::uuid
    AND l.staged_gift_id IS NOT DISTINCT FROM (p_request->>'staged_gift_id')::uuid
    AND l.template_id IS NOT DISTINCT FROM p_request->>'template_id'
    AND l.template_version_id IS NOT DISTINCT FROM (p_request->>'template_version_id')::uuid
    AND l.artifact_id IS NULL
    AND (l.resend_of IS NULL OR EXISTS (
      SELECT 1 FROM public.email_send_logs parent
      WHERE (parent.id,parent.tenant_id,parent.purpose,parent.source_kind,parent.source_id,
             parent.recipient_kind,parent.recipient_id)
          = (l.resend_of,l.tenant_id,l.purpose,l.source_kind,l.source_id,l.recipient_kind,l.recipient_id)
        AND parent.staged_gift_id IS NOT DISTINCT FROM l.staged_gift_id));
  IF NOT FOUND THEN RAISE EXCEPTION 'mail_anchor_not_found' USING ERRCODE='42501'; END IF;
  PERFORM pg_catalog.set_config('app.mail_receipt_gift','',true);
  RETURN v_answer;
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.request_receipt_resend(p_tenant_id uuid, p_donation_id uuid, p_staged_gift_id uuid, p_resend_of uuid, p_request_key text, p_source_surface text, p_evidence jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_review jsonb;
  v_evidence_kind TEXT;
  v_evidence_reference TEXT;
  v_evidence_identifier TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'contributions.manage_receipts');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'contributions.manage_receipts');
  v_review := p_evidence;

  IF p_donation_id IS NULL OR p_staged_gift_id IS NULL THEN
    RAISE EXCEPTION 'receipt_resend_input_invalid'
      USING ERRCODE = '22023';
  END IF;

  IF p_request_key IS NULL
     OR (p_request_key COLLATE "C" ~ '^[A-Za-z0-9:_./-]{16,200}$') IS NOT TRUE THEN
    RAISE EXCEPTION 'receipt_resend_request_key_invalid'
      USING ERRCODE = '22023';
  END IF;

  IF p_source_surface IS NULL
     OR p_source_surface NOT IN ('contribution_hub', 'donor_crm_record') THEN
    RAISE EXCEPTION 'receipt_resend_source_surface_invalid'
      USING ERRCODE = '22023';
  END IF;

  IF p_evidence ? 'expectedFactsVersion' THEN
    IF pg_catalog.jsonb_typeof(p_evidence->'expectedFactsVersion') IS DISTINCT FROM 'number'
       OR (p_evidence->>'expectedFactsVersion') !~ '^[1-9][0-9]{0,8}$' THEN
      RAISE EXCEPTION 'receipt_resend_input_invalid' USING ERRCODE='22023';
    END IF;
    IF p_evidence ? 'replayOnly' AND p_evidence->'replayOnly' IS DISTINCT FROM 'true'::jsonb THEN
      RAISE EXCEPTION 'receipt_resend_input_invalid' USING ERRCODE='22023';
    END IF;
    IF p_evidence ? 'copy' AND (p_resend_of IS NULL
       OR pg_catalog.jsonb_typeof(p_evidence->'copy') IS DISTINCT FROM 'boolean') THEN
      RAISE EXCEPTION 'receipt_resend_input_invalid' USING ERRCODE='22023';
    END IF;
    p_evidence := NULLIF(p_evidence - 'expectedFactsVersion' - 'replayOnly' - 'copy','{}'::jsonb);
  END IF;
  IF p_evidence IS NOT NULL THEN
    IF p_resend_of IS NULL OR pg_catalog.jsonb_typeof(p_evidence) <> 'object' THEN
      RAISE EXCEPTION 'receipt_resend_evidence_invalid'
        USING ERRCODE = '22023';
    END IF;
    IF (p_evidence - 'kind' - 'reference' - 'identifier') <> '{}'::JSONB
       OR pg_catalog.jsonb_typeof(p_evidence -> 'kind') IS DISTINCT FROM 'string'
       OR pg_catalog.jsonb_typeof(p_evidence -> 'reference') IS DISTINCT FROM 'string'
       OR pg_catalog.jsonb_typeof(p_evidence -> 'identifier') IS DISTINCT FROM 'string' THEN
      RAISE EXCEPTION 'receipt_resend_evidence_invalid'
        USING ERRCODE = '22023';
    END IF;
    v_evidence_kind := p_evidence ->> 'kind';
    v_evidence_reference := p_evidence ->> 'reference';
    v_evidence_identifier := p_evidence ->> 'identifier';
    IF v_evidence_kind NOT IN ('provider_event', 'provider_case')
       OR pg_catalog.char_length(pg_catalog.btrim(v_evidence_reference)) = 0
       OR pg_catalog.char_length(pg_catalog.btrim(v_evidence_identifier)) = 0 THEN
      RAISE EXCEPTION 'receipt_resend_evidence_invalid'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  RETURN private.queue_receipt_resend(v_ctx,p_donation_id,p_staged_gift_id,p_resend_of,
    'single/' || p_request_key,p_source_surface,v_review);
END;
$function$;

DO $patch$
DECLARE
  target regprocedure := 'tenant_guard.request_receipt_resends(uuid,text,jsonb,text,text,jsonb,jsonb,jsonb)'::regprocedure;
  body text := pg_catalog.pg_get_functiondef(target);
  original text[] := ARRAY[
    $old$AND pg_catalog.jsonb_typeof(t.elem -> 'copy') <> 'boolean');$old$,
    $old$CASE WHEN (t.elem -> 'copy') = 'true'::JSONB THEN '{"copy": true}'::JSONB ELSE '{}'::JSONB END$old$,
    $old$CASE WHEN (bi.payload -> 'copy') = 'true'::JSONB THEN '{"copy": true}'::JSONB ELSE '{}'::JSONB END$old$,
    $old$         b.operation,$old$,
    $old$    IF v_batch.operation IS DISTINCT FROM 'resend_receipt'$old$,
    $old$ AS is_copy
        FROM pg_catalog.jsonb_array_elements(p_items)$old$,
    $old$|| CASE WHEN v_elem.is_copy$old$,
    $old$COALESCE((bi.payload -> 'copy') = 'true'::JSONB, FALSE) AS is_copy$old$,
    $old$        CASE WHEN v_item.is_copy
             THEN private.receipt_copy_parent(v_ctx.tenant_id, v_item.req_staged_gift_id)
        END,
        v_item_key,
        p_source_surface,
        NULL
      );$old$,
    $old$ELSIF v_queue_res ->> 'outcome' = 'in_progress' THEN
        v_item_status := 'skipped';
        v_skip_reason := 'in_progress';$old$,
    $old$        IF v_err_state = 'P0002' THEN$old$,
    $old$'taskId', bi.task_id$old$
  ];
  revised text[] := ARRAY[
    $new$AND pg_catalog.jsonb_typeof(t.elem -> 'copy') <> 'boolean')
      OR (t.elem ? 'expected_facts_version' AND
          (pg_catalog.jsonb_typeof(t.elem->'expected_facts_version') <> 'number'
           OR (t.elem->>'expected_facts_version') !~ '^[1-9][0-9]{0,8}$'))
      OR (t.elem ? 'resend_of' AND ((t.elem->>'resend_of') ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$') IS NOT TRUE);$new$,
    $new$CASE WHEN (t.elem -> 'copy') = 'true'::JSONB THEN '{"copy": true}'::JSONB ELSE '{}'::JSONB END
             || pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object('expected_facts_version',t.elem->'expected_facts_version','resend_of',t.elem->'resend_of'))$new$,
    $new$CASE WHEN (bi.payload -> 'copy') = 'true'::JSONB THEN '{"copy": true}'::JSONB ELSE '{}'::JSONB END
             || pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object('expected_facts_version',bi.payload->'expected_facts_version','resend_of',bi.payload->'resend_of'))$new$,
    $new$         b.operation, b.source_surface,$new$,
    $new$    IF EXISTS (
      SELECT 1 FROM public.contribution_operation_batch_items bi JOIN public.workflow_dispatch_requests w
        ON (w.tenant_id,w.id) = (bi.tenant_id,(bi.result->>'dispatch_request_id')::uuid)
       WHERE (bi.tenant_id,bi.batch_id) = (v_ctx.tenant_id,v_batch.id)
         AND w.context->>'requestedBy' IS DISTINCT FROM v_ctx.assignment_id::text
    ) THEN RAISE EXCEPTION 'contribution_batch_creator_required' USING ERRCODE='42501'; END IF;

    IF v_batch.operation IS DISTINCT FROM 'resend_receipt'
       OR v_batch.source_surface IS DISTINCT FROM p_source_surface$new$,
    $new$ AS is_copy,
             pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object('expected_facts_version',t.elem->'expected_facts_version','resend_of',t.elem->'resend_of')) AS review
        FROM pg_catalog.jsonb_array_elements(p_items)$new$,
    $new$|| v_elem.review || CASE WHEN v_elem.is_copy$new$,
    $new$bi.payload AS review$new$,
    $new$        (v_item.review->>'resend_of')::uuid,
        v_item_key,
        p_source_surface,
        pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
          'expectedFactsVersion',v_item.review->'expected_facts_version','copy',COALESCE(v_item.review->'copy','false'::jsonb)))
      );$new$,
    $new$ELSIF v_queue_res ->> 'outcome' IN ('not_due','in_progress') THEN
        v_item_status := 'skipped';
        v_skip_reason := v_queue_res ->> 'outcome';$new$,
    $new$        IF v_err_state='40001' OR v_err_msg='receipt_email_unavailable' THEN
          v_item_status := 'skipped';
          v_skip_reason := CASE WHEN v_err_state='40001' THEN 'receipt_changed' ELSE v_err_msg END;
        ELSIF v_err_state = 'P0002' THEN$new$,
    $new$'taskId', bi.task_id, 'current', CASE WHEN bi.status='succeeded'
                 THEN private.receipt_request_projection(v_ctx.tenant_id,bi.donation_id) END$new$
  ];
BEGIN
  FOR i IN 1..pg_catalog.array_length(original, 1) LOOP
    IF pg_catalog.cardinality(pg_catalog.string_to_array(body, original[i])) <> (ARRAY[2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 3])[i] THEN
      RAISE EXCEPTION 'Unexpected definition of % at edit %', target, i;
    END IF;
    body := pg_catalog.replace(body, original[i], revised[i]);
  END LOOP;
  EXECUTE body;
END
$patch$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION private.receipt_request_work(p_tenant uuid, p_stage uuid, p_dispatch uuid, p_failure text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  w public.workflow_dispatch_requests%ROWTYPE;
  q private.receipt_reissues%ROWTYPE;
  admission record;
  parent uuid;
  intent text;
  linked boolean;
  stopped text;
  existing record;
BEGIN
  IF p_tenant IS NULL OR p_tenant::text IS DISTINCT FROM pg_catalog.current_setting('app.current_tenant_id',true) THEN
    RAISE EXCEPTION 'Receipt mail context changed.' USING ERRCODE='42501';
  END IF;
  IF p_failure IS NOT NULL AND p_failure NOT IN ('receipt_preparation_failed','recipient_invalid','recipient_changed',
    'receipt_file_not_ready','sender_missing') THEN
    RAISE EXCEPTION 'Unknown receipt mail failure.' USING ERRCODE='22023';
  END IF;
  SELECT r.* INTO w FROM public.workflow_dispatch_requests r
   WHERE (r.tenant_id,r.id,r.product_area,r.workflow_name,r.subject_type,r.subject_id) =
     (p_tenant,p_dispatch,'contributions','contributions/receipt-resend.requested','staged_gift',p_stage::text)
     AND r.idempotency_key LIKE 'receipt-resend/%' AND r.schema_version=1;
  IF NOT FOUND THEN RETURN '{"outcome":"inactive"}'::jsonb; END IF;
  parent := (w.context->>'resendOf')::uuid;
  intent := w.context->>'intent';
  linked := intent IN ('copy','retry','reconcile','reconcile_copy');
  SELECT t.* INTO q FROM private.receipt_reissues t
    JOIN public.posted_gifts g ON (g.tenant_id,g.id)=(t.tenant_id,t.posted_gift_id)
   WHERE (t.tenant_id,t.successor_facts_id)=(p_tenant,(w.context->>'factsId')::uuid)
     AND (g.staged_gift_id,g.donation_id,g.donor_id)=(p_stage,(w.context->>'donationId')::uuid,(w.context->>'donorId')::uuid)
     AND t.mail_reason=w.context->>'receiptReason';
  IF NOT FOUND THEN RETURN '{"outcome":"inactive"}'::jsonb; END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(q.posted_gift_id::text,2681));
  SELECT t.* INTO q FROM private.receipt_reissues t WHERE (t.tenant_id,t.id)=(p_tenant,q.id) FOR UPDATE;
  IF p_failure IS NULL THEN
    SELECT l.id,l.status INTO existing FROM public.email_send_logs l
     WHERE l.tenant_id=p_tenant AND l.purpose='receipt' AND l.staged_gift_id=p_stage
       AND l.source_kind='staged_gift' AND l.source_id=p_stage AND l.recipient_id::text=w.context->>'donorId'
       AND l.metadata->>'receipt_target'=q.successor_facts_id::text
       AND l.idempotency_key='receipt-reissue/'||q.successor_facts_id::text||
         CASE WHEN linked THEN '/resend/'||parent::text ELSE '' END
       AND l.resend_of IS NOT DISTINCT FROM CASE WHEN linked THEN parent END;
    IF FOUND THEN
      RETURN pg_catalog.jsonb_build_object('log_id',existing.id,'outcome',CASE
        WHEN existing.status='sent' THEN 'already_sent'
        WHEN existing.status IN ('pending','submitting') THEN 'in_progress'
        ELSE existing.status END);
    END IF;
  END IF;
  IF q.active_dispatch_id IS DISTINCT FROM p_dispatch OR q.reviewed_delivery_id IS DISTINCT FROM parent THEN
    RETURN '{"outcome":"inactive"}'::jsonb;
  END IF;
  SELECT * INTO admission FROM private.receipt_target_admission(p_tenant,q.successor_facts_id);
  IF admission.is_head IS NOT TRUE OR admission.is_current IS NOT TRUE THEN
    stopped := CASE WHEN admission.head_void THEN 'not_due' ELSE 'superseded' END;
  ELSIF w.status='dead_letter' OR w.created_at <= pg_catalog.clock_timestamp()-interval '23 hours' THEN
    p_failure := 'receipt_request_expired';
  ELSIF admission.donor_id::text IS DISTINCT FROM w.context->>'donorId'
     OR admission.facts_version::text IS DISTINCT FROM w.context->>'factsVersion'
     OR admission.staged_gift_id IS DISTINCT FROM p_stage THEN
    p_failure := 'recipient_changed';
  ELSIF linked AND private.receipt_copy_parent(p_tenant,p_stage) IS DISTINCT FROM parent THEN
    stopped := 'superseded';
  ELSIF intent IN ('retry','reconcile','reconcile_copy') AND EXISTS (
    SELECT 1 FROM private.receipt_copy_chain(p_tenant,p_stage,parent,q.successor_facts_id,admission.facts_version) a
     WHERE a.status = 'sent' AND (intent <> 'reconcile_copy' OR a.id = parent)
  ) THEN
    stopped := 'already_sent';
    p_failure := NULL;
  ELSIF intent IN ('reconcile','reconcile_copy') AND NOT public.receipt_resend_authorized(p_tenant,parent,p_stage) THEN
    stopped := 'superseded';
  END IF;
  IF stopped IS NOT NULL OR p_failure IS NOT NULL THEN
    UPDATE private.receipt_reissues SET active_dispatch_id=NULL, dispatch_until=NULL, dispatch_error=p_failure,
      failed_dispatch_id=CASE WHEN p_failure IS NOT NULL THEN p_dispatch ELSE failed_dispatch_id END,
      mail_disposition=CASE WHEN p_failure IS NOT NULL AND intent IN ('primary','resolve') THEN 'review' ELSE mail_disposition END
     WHERE (tenant_id,id,active_dispatch_id)=(p_tenant,q.id,p_dispatch);
    RETURN pg_catalog.jsonb_build_object('outcome',COALESCE(stopped,'failed'));
  END IF;
  IF admission.file_id IS NULL THEN RETURN '{"outcome":"waiting"}'::jsonb; END IF;
  RETURN pg_catalog.jsonb_build_object('outcome','ready','tenant_id',p_tenant,'staged_gift_id',p_stage,
    'donor_id',admission.donor_id,'facts_id',q.successor_facts_id,'facts_version',admission.facts_version,
    'file_id',admission.file_id,'template_version',admission.template_version,'sha256',admission.sha256,
    'resend_of',CASE WHEN linked THEN parent END,'reconciled',intent IN ('reconcile','reconcile_copy'));
END $$;
ALTER FUNCTION private.receipt_request_work(uuid,uuid,uuid,text) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.receipt_request_work(uuid,uuid,uuid,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.receipt_request_work(uuid,uuid,uuid,text) TO tenant_guard;

CREATE FUNCTION tenant_guard.mail_delivery_receipt_request_anchored(p_tenant_id uuid,p_source_id uuid,p_dispatch_id uuid,p_failure_code text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  RETURN private.receipt_request_work(p_tenant_id,p_source_id,p_dispatch_id,p_failure_code);
END $$;
CREATE FUNCTION public.mail_delivery_receipt_request_anchored(p_expected_tenant_id uuid,p_source_id uuid,p_dispatch_id uuid,p_failure_code text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT s.tenant_id INTO v_tenant
    FROM tenant_guard.mail_gateway_anchors AS s
   WHERE s.tenant_id = p_expected_tenant_id
     AND s.id = p_source_id AND s.kind = 'staged_gift' AND s.purpose = 'receipt';
  IF v_tenant IS NULL THEN RAISE EXCEPTION 'mail_anchor_not_found' USING ERRCODE='42501'; END IF;
  RETURN tenant_guard.mail_delivery_receipt_request_anchored(v_tenant,p_source_id,p_dispatch_id,p_failure_code);
EXCEPTION WHEN insufficient_privilege THEN
  IF SQLERRM = 'tenant_guard: another tenant is already set in this transaction' THEN
    RAISE EXCEPTION 'mail_anchor_not_found' USING ERRCODE='42501';
  END IF;
  RAISE;
END $$;
REVOKE ALL ON FUNCTION public.mail_delivery_receipt_request_anchored(uuid,uuid,uuid,text),
  tenant_guard.mail_delivery_receipt_request_anchored(uuid,uuid,uuid,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mail_delivery_receipt_request_anchored(uuid,uuid,uuid,text),
  tenant_guard.mail_delivery_receipt_request_anchored(uuid,uuid,uuid,text) TO service_role;
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
ALTER FUNCTION tenant_guard.mail_delivery_receipt_request_anchored(uuid,uuid,uuid,text) OWNER TO tenant_guard;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DO $patch$
DECLARE
  target regprocedure := 'private.check_reissued_receipt_open()'::regprocedure;
  body text := pg_catalog.pg_get_functiondef(target);
  original text[] := ARRAY[
    $old$BEGIN
  IF NEW.status='pending'$old$
  ];
  revised text[] := ARRAY[
    $new$DECLARE
  task private.receipt_reissues%ROWTYPE;
  reviewed uuid;
  prior uuid;
BEGIN
  IF (NEW.metadata ? 'receipt_target' OR NEW.metadata ? 'restriction_reissue') AND NOT EXISTS (
    SELECT 1 FROM public.email_send_logs l
     WHERE (l.tenant_id,l.idempotency_key)=(NEW.tenant_id,NEW.idempotency_key)
  ) THEN
    SELECT q.* INTO task FROM private.receipt_reissues q JOIN public.posted_gifts g
      ON (g.tenant_id,g.id)=(q.tenant_id,q.posted_gift_id)
     WHERE q.tenant_id=NEW.tenant_id AND g.staged_gift_id=NEW.staged_gift_id
       AND q.successor_facts_id::text=COALESCE(NEW.metadata->>'receipt_target',NEW.metadata->>'restriction_reissue');
    IF NOT FOUND THEN RAISE EXCEPTION 'Receipt mail is no longer due.' USING ERRCODE='40001'; END IF;
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(task.posted_gift_id::text,2681));
    SELECT q.* INTO task FROM private.receipt_reissues q WHERE (q.tenant_id,q.id)=(NEW.tenant_id,task.id) FOR UPDATE;
    IF NEW.metadata ? 'restriction_reissue' AND task.active_dispatch_id IS NOT NULL THEN
      RAISE EXCEPTION 'Receipt reissue is no longer due.' USING ERRCODE='40001';
    END IF;
    IF NEW.resend_of IS NULL AND task.active_dispatch_id IS NOT NULL AND NOT (NEW.metadata ? 'receipt_dispatch_id') THEN
      NEW.metadata := NEW.metadata || pg_catalog.jsonb_build_object('receipt_dispatch_id',task.active_dispatch_id);
    END IF;
    reviewed := private.receipt_copy_parent(NEW.tenant_id,NEW.staged_gift_id);
    prior := private.unresolved_prior_receipt(NEW.tenant_id,NEW.staged_gift_id,task.successor_facts_id);
    IF (NEW.metadata ? 'receipt_dispatch_id' AND (task.active_dispatch_id IS NULL
         OR task.active_dispatch_id::text IS DISTINCT FROM NEW.metadata->>'receipt_dispatch_id'))
       OR (NEW.resend_of IS NULL AND reviewed IS NOT NULL)
       OR (NEW.resend_of IS NULL AND prior IS NOT NULL AND
           (task.reviewed_delivery_id IS DISTINCT FROM prior OR task.active_dispatch_id IS NULL
             OR NOT public.receipt_resend_authorized(NEW.tenant_id,prior,NEW.staged_gift_id)))
       OR (NEW.resend_of IS NOT NULL AND (
         task.active_dispatch_id IS NULL OR task.active_dispatch_id::text IS DISTINCT FROM NEW.metadata->>'receipt_dispatch_id'
         OR reviewed IS DISTINCT FROM NEW.resend_of OR task.reviewed_delivery_id IS DISTINCT FROM NEW.resend_of
         OR NOT EXISTS (SELECT 1 FROM public.email_send_logs p JOIN public.workflow_dispatch_requests w
           ON (w.tenant_id,w.id)=(p.tenant_id,task.active_dispatch_id)
           WHERE (p.tenant_id,p.id,p.recipient_id)=(NEW.tenant_id,NEW.resend_of,NEW.recipient_id)
             AND w.context->>'resendOf'=p.id::text AND w.context->>'factsId'=task.successor_facts_id::text
             AND w.context->>'factsVersion'=NEW.metadata->>'receipt_facts_version'
             AND w.context->>'donorId'=NEW.recipient_id::text
             AND ((w.context->>'intent'='copy' AND p.status IN ('sent','failed','not_sent','suppressed'))
               OR (w.context->>'intent'='reconcile_copy' AND p.status='unknown'
                 AND public.receipt_resend_authorized(NEW.tenant_id,p.id,NEW.staged_gift_id))
               OR (((w.context->>'intent'='reconcile' AND p.status='unknown')
                 OR (w.context->>'intent'='retry' AND p.status IN ('failed','not_sent','suppressed')))
                 AND NOT EXISTS (
                   SELECT 1 FROM private.receipt_copy_chain(NEW.tenant_id,NEW.staged_gift_id,p.resend_of,
                     task.successor_facts_id,(w.context->>'factsVersion')::integer) a WHERE a.status='sent'
                 ))))
       )) THEN
      RAISE EXCEPTION 'Receipt mail is no longer due.' USING ERRCODE='40001';
    END IF;
  END IF;
  IF NEW.status='pending'$new$
  ];
BEGIN
  FOR i IN 1..pg_catalog.array_length(original, 1) LOOP
    IF pg_catalog.cardinality(pg_catalog.string_to_array(body, original[i])) <> 2 THEN
      RAISE EXCEPTION 'Unexpected definition of % at edit %', target, i;
    END IF;
    body := pg_catalog.replace(body, original[i], revised[i]);
  END LOOP;
  EXECUTE body;
END
$patch$;

DO $patch$
DECLARE
  target regprocedure := 'private.register_receipt_target_delivery()'::regprocedure;
  body text := pg_catalog.pg_get_functiondef(target);
  original text[] := ARRAY[
    $old$IF NEW.metadata ? 'restriction_reissue' OR NEW.resend_of IS NOT NULL THEN$old$,
    $old$  IF target.previous_facts_id IS NOT NULL
     OR target.mail_disposition IS NOT NULL
     OR target.primary_delivery_id IS NOT NULL
     OR NEW.idempotency_key IS DISTINCT FROM 'receipt-reissue/' || target.successor_facts_id::text$old$,
    $old$  UPDATE private.receipt_reissues
     SET primary_delivery_id = NEW.id,
         mail_disposition = 'opened'
   WHERE id = target.id;$old$
  ];
  revised text[] := ARRAY[
    $new$IF NEW.metadata ? 'restriction_reissue' THEN$new$,
    $new$  IF (NEW.resend_of IS NULL AND (target.mail_disposition IS NOT NULL OR target.primary_delivery_id IS NOT NULL
          OR (target.previous_facts_id IS NOT NULL AND target.active_dispatch_id IS NULL)))
     OR NEW.idempotency_key IS DISTINCT FROM 'receipt-reissue/' || target.successor_facts_id::text
          || COALESCE('/resend/' || NEW.resend_of::text,'')$new$,
    $new$  IF NEW.resend_of IS NULL AND target.reviewed_delivery_id IS NOT NULL AND target.active_dispatch_id IS NOT NULL THEN
    UPDATE private.receipt_resend_authorizations SET child_id=NEW.id
     WHERE (tenant_id,parent_id,donor_id,staged_gift_id)=(NEW.tenant_id,target.reviewed_delivery_id,NEW.recipient_id,NEW.staged_gift_id)
       AND child_id IS NULL;
    IF NOT FOUND THEN RAISE EXCEPTION 'Receipt mail is no longer due.' USING ERRCODE='40001'; END IF;
  END IF;
  UPDATE private.receipt_reissues
     SET primary_delivery_id = CASE WHEN NEW.resend_of IS NULL THEN NEW.id ELSE primary_delivery_id END,
         mail_disposition='opened', active_dispatch_id=NULL, dispatch_until=NULL, dispatch_error=NULL
   WHERE (tenant_id,id) = (NEW.tenant_id,target.id);$new$
  ];
BEGIN
  FOR i IN 1..pg_catalog.array_length(original, 1) LOOP
    IF pg_catalog.cardinality(pg_catalog.string_to_array(body, original[i])) <> 2 THEN
      RAISE EXCEPTION 'Unexpected definition of % at edit %', target, i;
    END IF;
    body := pg_catalog.replace(body, original[i], revised[i]);
  END LOOP;
  EXECUTE body;
END
$patch$;

-- Claim already calls this check before locking the donation and staged gift.
-- Lock the reviewed logs in that same order as the provider event reducer.
CREATE OR REPLACE FUNCTION authz.reconciled_receipt_parent_accepted(p_tenant uuid,p_child uuid)
RETURNS boolean LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  state text;
  accepted boolean;
BEGIN
  SELECT p.status INTO state FROM private.receipt_resend_authorizations a JOIN public.email_send_logs p
    ON (p.tenant_id,p.id)=(a.tenant_id,a.parent_id)
   WHERE a.child_id=p_child AND a.tenant_id=p_tenant FOR SHARE OF p;
  IF state IN ('sent','complained') THEN RETURN true; END IF;

  SELECT pg_catalog.bool_or(locked.status='sent') INTO accepted FROM (
    SELECT p.status
      FROM public.email_send_logs c
      JOIN public.workflow_dispatch_requests w
        ON w.tenant_id=c.tenant_id AND w.id::text=c.metadata->>'receipt_dispatch_id'
       AND w.product_area='contributions' AND w.workflow_name='contributions/receipt-resend.requested'
       AND (w.subject_type,w.subject_id)=('staged_gift',c.staged_gift_id::text)
       AND w.context->>'factsId'=c.metadata->>'receipt_target' AND w.context->>'resendOf'=c.resend_of::text
       AND w.context->>'donorId'=c.recipient_id::text AND w.context->>'intent' IN ('retry','reconcile')
     CROSS JOIN LATERAL private.receipt_copy_chain(p_tenant,c.staged_gift_id,c.resend_of,
       (w.context->>'factsId')::uuid,(w.context->>'factsVersion')::integer) a
      JOIN public.email_send_logs p ON (p.tenant_id,p.id)=(p_tenant,a.id)
     WHERE (c.tenant_id,c.id,c.purpose)=(p_tenant,p_child,'receipt')
       FOR SHARE OF p
  ) locked;
  RETURN COALESCE(accepted,false);
END $$;

DO $patch$
DECLARE
  target regprocedure := 'authz.receipt_target_withhold(uuid,uuid)'::regprocedure;
  body text := pg_catalog.pg_get_functiondef(target);
  original text[] := ARRAY[
    $old$   WHERE (q.tenant_id, q.primary_delivery_id) = (p_tenant, p_log);$old$,
    $old$     OR target.previous_facts_id IS NOT NULL
$old$,
    $old$  IF mail.idempotency_key IS DISTINCT FROM 'receipt-reissue/' || target.successor_facts_id::text$old$
  ];
  revised text[] := ARRAY[
    $new$   WHERE q.tenant_id=p_tenant AND q.successor_facts_id::text=mail.metadata->>'receipt_target'
     AND ((mail.resend_of IS NULL AND q.primary_delivery_id=p_log)
       OR (mail.resend_of IS NOT NULL AND EXISTS (
         SELECT 1 FROM public.workflow_dispatch_requests w
          WHERE w.tenant_id=p_tenant AND w.id::text=mail.metadata->>'receipt_dispatch_id'
            AND w.product_area='contributions' AND w.workflow_name='contributions/receipt-resend.requested'
            AND (w.subject_type,w.subject_id)=('staged_gift',mail.staged_gift_id::text)
            AND w.context->>'factsId'=q.successor_facts_id::text AND w.context->>'resendOf'=mail.resend_of::text
            AND w.context->>'donorId'=mail.recipient_id::text
            AND w.context->>'factsVersion'=mail.metadata->>'receipt_facts_version'
            AND (w.context->>'intent' IN ('copy','retry','reconcile')
              OR (w.context->>'intent'='reconcile_copy' AND EXISTS (
                SELECT 1 FROM private.receipt_resend_authorizations a
                 WHERE (a.tenant_id,a.staged_gift_id,a.donor_id,a.parent_id,a.child_id)=
                       (p_tenant,mail.staged_gift_id,mail.recipient_id,mail.resend_of,mail.id)
              )))
       )));$new$,
    $new$$new$,
    $new$  IF mail.idempotency_key IS DISTINCT FROM 'receipt-reissue/' || target.successor_facts_id::text
        || COALESCE('/resend/' || mail.resend_of::text,'')
     OR mail.recipient_id IS DISTINCT FROM admission.donor_id
     OR (mail.resend_of IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public.email_send_logs p
        WHERE (p.tenant_id,p.id,p.staged_gift_id,p.recipient_id)=(p_tenant,mail.resend_of,mail.staged_gift_id,mail.recipient_id)
          AND p.status NOT IN ('bounced','complained','pending','submitting')
          AND (p.metadata->>'receipt_facts_id'=target.successor_facts_id::text
               OR (p.status='suppressed' AND p.resend_of IS NULL
                   AND target.previous_facts_id IS NOT NULL
                   AND (p.purpose,p.source_kind,p.source_id,p.recipient_kind)=('receipt','staged_gift',mail.staged_gift_id,'donor')
                   AND p.metadata->>'receipt_facts_id' IS NULL
                   AND p.metadata->>'receipt_target' IS NULL
                   AND p.metadata->>'restriction_reissue'=target.successor_facts_id::text
                   AND p.idempotency_key='receipt-reissue/' || target.successor_facts_id::text
                   AND (p.metadata->>'receipt_facts_version' IS NULL
                        OR p.metadata->>'receipt_facts_version'=admission.facts_version::text))
               OR (admission.facts_version=1 AND p.metadata->>'receipt_facts_id' IS NULL))
     ))$new$
  ];
BEGIN
  FOR i IN 1..pg_catalog.array_length(original, 1) LOOP
    IF pg_catalog.cardinality(pg_catalog.string_to_array(body, original[i])) <> 2 THEN
      RAISE EXCEPTION 'Unexpected definition of % at edit %', target, i;
    END IF;
    body := pg_catalog.replace(body, original[i], revised[i]);
  END LOOP;
  EXECUTE body;
END
$patch$;

-- Mark an unresolved predecessor on the first sweep. Once marked, it stays
-- out of the limited queue until the earlier delivery has a known outcome.
DO $patch$
DECLARE
  target regprocedure := 'private.due_receipt_reissues(integer)'::regprocedure;
  body text := pg_catalog.pg_get_functiondef(target);
  original text[] := ARRAY[
    $old$     WHERE q.previous_facts_id IS NOT NULL
       AND (q.mail_disposition IS NULL OR q.mail_disposition = 'uncertain')$old$,
    $old$    ELSIF task.mail_reason IN ('first', 'money') THEN$old$
  ];
  revised text[] := ARRAY[
    $new$     WHERE q.previous_facts_id IS NOT NULL
       AND (q.mail_disposition IS NULL OR q.mail_disposition = 'uncertain')
       AND q.active_dispatch_id IS NULL
       AND (q.mail_disposition IS NULL OR
            private.unresolved_prior_receipt(q.tenant_id,g.staged_gift_id,q.successor_facts_id) IS NULL)$new$,
    $new$    ELSIF private.unresolved_prior_receipt(task.tenant_id,task.staged_gift_id,task.successor_facts_id) IS NOT NULL THEN
      decision := 'uncertain';
    ELSIF task.mail_reason IN ('first', 'money') THEN$new$
  ];
BEGIN
  FOR i IN 1..pg_catalog.array_length(original, 1) LOOP
    IF pg_catalog.cardinality(pg_catalog.string_to_array(body, original[i])) <> 2 THEN
      RAISE EXCEPTION 'Unexpected definition of % at edit %', target, i;
    END IF;
    body := pg_catalog.replace(body, original[i], revised[i]);
  END LOOP;
  EXECUTE body;
END
$patch$;

DO $patch$
DECLARE
  target regprocedure := 'private.due_receipt_targets(integer)'::regprocedure;
  body text := pg_catalog.pg_get_functiondef(target);
  original text[] := ARRAY[
    $old$       AND q.mail_disposition IS NULL
       AND (q.next_attempt_at$old$,
    $old$       AND admission.staged_gift_id IS NOT NULL THEN$old$
  ];
  revised text[] := ARRAY[
    $new$       AND q.mail_disposition IS NULL AND q.active_dispatch_id IS NULL
       AND (q.next_attempt_at$new$,
    $new$       AND admission.staged_gift_id IS NOT NULL
       AND private.receipt_copy_parent(task.tenant_id,admission.staged_gift_id) IS NULL
       AND private.unresolved_prior_receipt(task.tenant_id,admission.staged_gift_id,task.successor_facts_id) IS NULL THEN$new$
  ];
BEGIN
  FOR i IN 1..pg_catalog.array_length(original, 1) LOOP
    IF pg_catalog.cardinality(pg_catalog.string_to_array(body, original[i])) <> 2 THEN
      RAISE EXCEPTION 'Unexpected definition of % at edit %', target, i;
    END IF;
    body := pg_catalog.replace(body, original[i], revised[i]);
  END LOOP;
  EXECUTE body;
END
$patch$;

CREATE FUNCTION private.due_receipt_requests(p_limit integer)
RETURNS jsonb LANGUAGE sql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = '' AS $$
  WITH due AS (
    SELECT q.id,q.tenant_id,q.active_dispatch_id,w.subject_id,w.context,
           (q.failure_count >= 3 OR w.status='dead_letter' OR w.created_at <= pg_catalog.clock_timestamp()-interval '23 hours') AS expired
      FROM private.receipt_reissues q
      JOIN public.workflow_dispatch_requests w ON (w.tenant_id,w.id)=(q.tenant_id,q.active_dispatch_id)
     WHERE q.active_dispatch_id IS NOT NULL AND q.dispatch_until <= pg_catalog.clock_timestamp()
       AND w.workflow_name='contributions/receipt-resend.requested' AND w.subject_type='staged_gift'
       AND (w.status IN ('dispatched','dead_letter') OR w.created_at <= pg_catalog.clock_timestamp()-interval '23 hours')
     ORDER BY q.dispatch_until,q.id LIMIT GREATEST(0,LEAST(p_limit,200)) FOR UPDATE OF q SKIP LOCKED
  ), reserved AS (
    UPDATE private.receipt_reissues q
       SET failure_count=LEAST(4,q.failure_count+1),
           active_dispatch_id=CASE WHEN NOT d.expired THEN d.active_dispatch_id END,
           dispatch_until=CASE WHEN NOT d.expired THEN pg_catalog.clock_timestamp()+pg_catalog.make_interval(mins=>30*(1<<q.failure_count)) END,
           dispatch_error=CASE WHEN d.expired THEN 'receipt_request_expired' END,
           failed_dispatch_id=CASE WHEN d.expired THEN d.active_dispatch_id ELSE q.failed_dispatch_id END,
           mail_disposition=CASE WHEN d.expired AND d.context->>'intent' IN ('primary','resolve')
             AND q.mail_disposition IS NULL THEN 'review' ELSE q.mail_disposition END
      FROM due d WHERE (q.tenant_id,q.id,q.active_dispatch_id)=(d.tenant_id,d.id,d.active_dispatch_id)
    RETURNING q.tenant_id,d.subject_id,q.active_dispatch_id
  )
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'tenant_id',tenant_id,'staged_gift_id',subject_id,'dispatch_id',active_dispatch_id
  )),'[]'::jsonb) FROM reserved WHERE active_dispatch_id IS NOT NULL
$$;
ALTER FUNCTION private.due_receipt_requests(integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.due_receipt_requests(integer) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
DO $patch$
DECLARE
  target regprocedure := 'public.mail_delivery_sweep(integer,text,text)'::regprocedure;
  body text := pg_catalog.pg_get_functiondef(target);
  original text[] := ARRAY[
    $old$     SET status = 'unknown',$old$,
    $old$    'targets', CASE WHEN p_purpose='receipt'$old$
  ];
  revised text[] := ARRAY[
    $new$     SET status = CASE WHEN l.status='pending' AND l.metadata ? 'receipt_target'
          AND l.retry_count=0 AND l.claimed_at IS NULL AND l.resend_message_id IS NULL
          THEN 'not_sent' ELSE 'unknown' END,$new$,
    $new$    'receipt_requests', CASE WHEN p_purpose='receipt' AND p_source_kind='staged_gift'
       THEN private.due_receipt_requests(p_limit) ELSE '[]'::jsonb END,
    'targets', CASE WHEN p_purpose='receipt'$new$
  ];
BEGIN
  FOR i IN 1..pg_catalog.array_length(original, 1) LOOP
    IF pg_catalog.cardinality(pg_catalog.string_to_array(body, original[i])) <> 2 THEN
      RAISE EXCEPTION 'Unexpected definition of % at edit %', target, i;
    END IF;
    body := pg_catalog.replace(body, original[i], revised[i]);
  END LOOP;
  EXECUTE body;
END
$patch$;

DO $patch$
DECLARE
  target regprocedure := 'authz.receipt_target_log_current(uuid,uuid)'::regprocedure;
  body text := pg_catalog.pg_get_functiondef(target);
  original text[] := ARRAY[
    $old$       AND f.fact_reason <> 'void'$old$
  ];
  revised text[] := ARRAY[
    $new$       AND f.fact_reason <> 'void'
       AND NOT EXISTS (
         SELECT 1 FROM public.email_send_logs c WHERE (c.tenant_id,c.resend_of)=(l.tenant_id,l.id)
           AND c.metadata->>'receipt_target'=f.id::text
       )$new$
  ];
BEGIN
  FOR i IN 1..pg_catalog.array_length(original, 1) LOOP
    IF pg_catalog.cardinality(pg_catalog.string_to_array(body, original[i])) <> 2 THEN
      RAISE EXCEPTION 'Unexpected definition of % at edit %', target, i;
    END IF;
    body := pg_catalog.replace(body, original[i], revised[i]);
  END LOOP;
  EXECUTE body;
END
$patch$;

DO $allowlist$
DECLARE
  rule text;
  original text := $old$(context = jsonb_build_object('donationId', (context ->> 'donationId'::text), 'resendOf', (context -> 'resendOf'::text), 'requestedBy', (context ->> 'requestedBy'::text)))$old$;
  extended text := $new$(
    context = jsonb_build_object('donationId',context->>'donationId','resendOf',context->'resendOf','requestedBy',context->>'requestedBy',
      'factsId',context->>'factsId','factsVersion',context->'factsVersion','donorId',context->>'donorId',
      'intent',context->>'intent','receiptReason',context->>'receiptReason','requestHash',context->>'requestHash')
    AND (context->>'factsId') ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
    AND (context->>'donorId') ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
    AND jsonb_typeof(context->'factsVersion')='number' AND (context->>'factsVersion') ~ '^[1-9][0-9]{0,9}$'
    AND (context->>'requestHash') ~ '^[0-9a-f]{64}$'
    AND context->>'intent' IN ('primary','copy','retry','reconcile','reconcile_copy','resolve')
    AND context->>'receiptReason' IN ('first','money','label','source_correction')
    AND (context->>'intent'='primary') = (context->>'resendOf' IS NULL)
  )$new$;
BEGIN
  SELECT pg_catalog.pg_get_expr(polwithcheck,polrelid) INTO STRICT rule
    FROM pg_catalog.pg_policy WHERE polrelid='public.workflow_dispatch_requests'::regclass
     AND polname='tenant_guard_dispatch_insert_allowlist';
  IF pg_catalog.cardinality(pg_catalog.string_to_array(rule,original)) <> 2 THEN
    RAISE EXCEPTION 'Unexpected receipt dispatch policy';
  END IF;
  EXECUTE 'ALTER POLICY tenant_guard_dispatch_insert_allowlist ON public.workflow_dispatch_requests WITH CHECK (' ||
    pg_catalog.replace(rule,original,'('||original||' OR '||extended||')') || ')';
END $allowlist$;

NOTIFY pgrst, 'reload schema';
COMMIT;
