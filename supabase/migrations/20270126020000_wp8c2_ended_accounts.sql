-- Compare ended test-mode bindings. Deploy the migration before the worker.
-- Creating the private cursor and policy takes ACCESS EXCLUSIVE on those new
-- relations. The FKs take SHARE ROW EXCLUSIVE on tenants and payment_account_bindings.
-- Function DDL locks catalog objects. No existing payment or event is rewritten.
-- Runtime takes FOR UPDATE on the account before the binding's FOR SHARE and cursor's FOR UPDATE.
-- The account lock also serializes insertion of a new binding through its nondeferrable FK.
-- Down pauses this work while retaining cursor positions, staff tasks and signed evidence.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS private.ended_payment_policy (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  tail_days integer NOT NULL CHECK (tail_days > 0)
);
INSERT INTO private.ended_payment_policy(singleton,tail_days) VALUES (true,30) ON CONFLICT DO NOTHING;

-- One operator-owned value applies to every binding. Workers may read only that policy row.
ALTER TABLE private.ended_payment_policy ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS read_ended_payment_policy ON private.ended_payment_policy;
CREATE POLICY read_ended_payment_policy ON private.ended_payment_policy FOR SELECT TO tenant_guard,service_role USING (singleton);

CREATE TABLE IF NOT EXISTS private.ended_payment_cursors (
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  binding_id uuid PRIMARY KEY,
  checked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  cursor text,
  window_from bigint,
  prefer_target boolean NOT NULL DEFAULT false,
  last_position text,
  ticket uuid,
  lease_until timestamptz,
  target_donation uuid,
  target_intent text,
  access_lost boolean NOT NULL DEFAULT false,
  handoff_position text,
  finished boolean NOT NULL DEFAULT false,
  FOREIGN KEY (tenant_id,binding_id) REFERENCES public.payment_account_bindings(tenant_id,id)
);
ALTER TABLE private.ended_payment_cursors ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.ended_payment_cursors FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ended_comparison_binding ON private.ended_payment_cursors;
CREATE POLICY ended_comparison_binding ON private.ended_payment_cursors TO tenant_guard
 USING(tenant_id=(SELECT tenant_guard.current_tenant_id())) WITH CHECK(tenant_id=(SELECT tenant_guard.current_tenant_id()));
REVOKE ALL ON private.ended_payment_policy,private.ended_payment_cursors FROM PUBLIC,anon,authenticated,service_role,tenant_guard;
GRANT SELECT ON private.ended_payment_policy TO tenant_guard,service_role;
GRANT SELECT,INSERT,UPDATE ON private.ended_payment_cursors TO tenant_guard;
GRANT SELECT (tenant_id,binding_id,checked_at,lease_until,access_lost,finished) ON private.ended_payment_cursors TO service_role;

CREATE TABLE IF NOT EXISTS private.ended_payment_handoffs (
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  binding_id uuid NOT NULL,
  payment_intent text NOT NULL CHECK (payment_intent ~ '^pi_[A-Za-z0-9]+$'),
  handed_off_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  PRIMARY KEY (binding_id,payment_intent),
  FOREIGN KEY (tenant_id,binding_id) REFERENCES public.payment_account_bindings(tenant_id,id)
);
ALTER TABLE private.ended_payment_handoffs ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.ended_payment_handoffs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ended_payment_handoff_binding ON private.ended_payment_handoffs;
CREATE POLICY ended_payment_handoff_binding ON private.ended_payment_handoffs TO tenant_guard
 USING(tenant_id=(SELECT tenant_guard.current_tenant_id())) WITH CHECK(tenant_id=(SELECT tenant_guard.current_tenant_id()));
REVOKE ALL ON private.ended_payment_handoffs FROM PUBLIC,anon,authenticated,service_role,tenant_guard;
GRANT SELECT,INSERT ON private.ended_payment_handoffs TO tenant_guard;

-- A failed debit can later succeed. Only a terminal signed observation or a
-- settled intake removes a known intent. The binding, account and mode travel together.
CREATE OR REPLACE FUNCTION private.unresolved_ended_payments(
 p_tenant uuid,p_binding uuid,p_after text,p_limit integer)
RETURNS TABLE(seek_key text,donation_id uuid,case_id uuid,intent text)
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
 WITH binding AS (
   SELECT b.* FROM public.payment_account_bindings b WHERE b.tenant_id=p_tenant AND b.id=p_binding
 ), intakes AS (
   SELECT d.tenant_id,d.id,d.stripe_payment_intent_id,d.status FROM public.donations d JOIN binding b
     ON d.tenant_id=b.tenant_id AND d.payment_account_binding_id=b.id AND d.legal_entity_id=b.legal_entity_id
     AND d.provider_account_ref=b.provider_account_ref AND d.livemode=b.livemode
   WHERE d.intake_format='line_based'
 ), candidates(donation_id,case_id,pi) AS (
   SELECT d.id,NULL::uuid,d.stripe_payment_intent_id FROM intakes d
   UNION ALL
   SELECT d.id,NULL::uuid,o.provider_object_id FROM intakes d JOIN public.donation_saga_outbox o ON o.donation_id=d.id
     JOIN binding b ON b.tenant_id=o.tenant_id AND b.provider_account_ref=o.provider_account_ref AND b.livemode=o.livemode
   WHERE o.request_kind='create_payment'
   UNION ALL
   SELECT d.id,NULL::uuid,e.processing_outcome->>'payment_object_id'
     FROM intakes d
     JOIN public.donation_saga_outbox o ON o.tenant_id=d.tenant_id AND o.donation_id=d.id
     JOIN public.payment_repair_cases rc ON rc.tenant_id=o.tenant_id AND rc.operation_id=o.id AND rc.donation_id=d.id
     JOIN binding b ON b.tenant_id=o.tenant_id AND b.provider_account_ref=o.provider_account_ref AND b.livemode=o.livemode
     JOIN public.stripe_connect_events e ON e.tenant_id=b.tenant_id AND e.provider_account_id=b.provider_account_ref AND e.livemode=b.livemode
    WHERE o.kind='provider_request' AND o.request_kind='create_payment'
      AND rc.resolved_at IS NULL
      AND e.processing_status='processed'
      AND e.processing_outcome->>'outcome'='case_evidence'
      AND e.processing_outcome->>'case_id'=rc.id::text
      AND e.processing_outcome->>'donation_id'=d.id::text
      AND e.processing_outcome->>'payment_object_id'=e.raw_payload#>>'{data,object,id}'
   UNION ALL
   SELECT c.donation_id,c.id,c.payment_object_id FROM binding b
     JOIN public.payment_event_cases c ON c.tenant_id=b.tenant_id AND c.resolved_at IS NULL
     LEFT JOIN public.stripe_connect_events e ON e.tenant_id=c.tenant_id AND e.id=c.event_id
   WHERE ((c.provenance='event' AND e.provider_account_id=b.provider_account_ref AND e.livemode=b.livemode)
      OR (c.provenance='reconciliation' AND c.provider_account_ref=b.provider_account_ref AND c.livemode=b.livemode))
     AND (EXISTS(SELECT 1 FROM intakes d WHERE d.id=c.donation_id)
       OR (c.donation_id IS NULL AND NOT EXISTS(
         SELECT 1 FROM public.payment_account_bindings other WHERE other.tenant_id=b.tenant_id
         AND other.provider_account_ref=b.provider_account_ref AND other.livemode=b.livemode AND other.id<>b.id
         AND (other.status<>'disconnected' OR other.created_at>b.created_at
           OR (other.created_at=b.created_at AND other.id>b.id)))))
 ), outstanding AS (
   SELECT DISTINCT ON (c.pi) c.donation_id,c.case_id,c.pi FROM candidates c
   WHERE c.pi ~ '^pi_[A-Za-z0-9]+$'
     AND NOT EXISTS(SELECT 1 FROM private.ended_payment_handoffs h WHERE h.tenant_id=p_tenant
       AND h.binding_id=p_binding AND h.payment_intent=c.pi)
     AND NOT EXISTS(SELECT 1 FROM intakes d WHERE d.stripe_payment_intent_id=c.pi AND d.status IN ('completed','refunded'))
     AND NOT EXISTS(SELECT 1 FROM public.payment_observations o JOIN intakes d ON d.id=o.donation_id
       JOIN binding b ON o.tenant_id=b.tenant_id AND o.provider_account_ref=b.provider_account_ref AND o.livemode=b.livemode
       WHERE o.payment_object_id=c.pi AND o.effect_kind IN ('succeeded','canceled'))
   ORDER BY c.pi,c.donation_id NULLS LAST,c.case_id NULLS LAST
 ), ordered AS (
   SELECT (CASE WHEN u.donation_id IS NULL THEN '1/' ELSE '0/' END)||u.pi AS position,
     u.donation_id,u.case_id,u.pi FROM outstanding u
 )
 SELECT o.position,o.donation_id,o.case_id,o.pi FROM ordered o
 WHERE p_after IS NULL OR o.position>p_after ORDER BY o.position LIMIT p_limit
$$;
REVOKE ALL ON FUNCTION private.unresolved_ended_payments(uuid,uuid,text,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.unresolved_ended_payments(uuid,uuid,text,integer) TO tenant_guard;

-- Serializing on the binding also serializes opening its access task. A completed
-- handoff is historical evidence even if staff later resolve the linked task.
CREATE OR REPLACE FUNCTION private.ended_payment_finance_task(p_tenant uuid,p_binding uuid,p_donation uuid,p_intent text,p_case uuid DEFAULT NULL)
RETURNS void LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
DECLARE task uuid; target text:=coalesce(p_donation,p_case,p_binding)::text;
  kind text:=CASE WHEN p_intent IS NULL THEN 'ended_payment_access_lost' ELSE 'ended_payment_unresolved' END;
  subject text:=CASE WHEN p_intent IS NULL THEN 'payment_account_binding' WHEN p_donation IS NULL THEN 'payment_event_case' ELSE 'donation' END;
BEGIN
 IF EXISTS(SELECT 1 FROM public.mission_control_task_links l JOIN public.mission_control_tasks t
    ON t.tenant_id=l.tenant_id AND t.id=l.task_id WHERE l.tenant_id=p_tenant AND (
       (l.record_type='payment_event_case' AND l.record_id=p_case::text AND t.status IN ('open','in_progress'))
       OR (l.record_type=subject AND l.record_id=target AND ((l.relationship=kind AND (p_intent IS NULL OR l.metadata->>'payment_intent'=p_intent))
        OR (p_intent IS NULL AND l.metadata->>'access_lost'='true'
          AND t.status IN ('open','in_progress')))))) THEN RETURN; END IF;
 INSERT INTO public.mission_control_tasks(tenant_id,title,description,status,urgency,source_module,issue_type,created_by_kind)
 VALUES (p_tenant,CASE WHEN p_intent IS NULL THEN 'Ended payment account cannot be read' ELSE 'Review an unresolved payment' END,
  CASE WHEN p_intent IS NULL THEN 'Scheduled provider reads have stopped for this binding.'
       ELSE 'The comparison period ended before signed evidence settled this payment. Review the original intake and provider evidence.' END,
  'open','high','payments',kind,'system') RETURNING id INTO task;
 INSERT INTO public.mission_control_task_links(tenant_id,task_id,record_type,record_id,relationship,metadata)
 VALUES(p_tenant,task,subject,target,kind,jsonb_strip_nulls(jsonb_build_object('binding_id',p_binding,'payment_intent',p_intent)));
END $$;
REVOKE ALL ON FUNCTION private.ended_payment_finance_task(uuid,uuid,uuid,text,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.ended_payment_finance_task(uuid,uuid,uuid,text,uuid) TO tenant_guard;
CREATE OR REPLACE FUNCTION private.compare_bound_payment(
  p_tenant_id uuid,p_account_id uuid,p_account text,p_binding uuid,p_target_donation uuid,v_payment jsonb,p_listed_at timestamptz)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
DECLARE
  v_pi TEXT;
  v_status TEXT;
  v_received BIGINT;
  v_currency TEXT;
  v_since TIMESTAMPTZ;
  v_intake RECORD;
  v_found BOOLEAN;
  v_core_paid BOOLEAN;
  v_kind TEXT;
  v_case UUID;
  v_task UUID;
  v_now timestamptz:=clock_timestamp();
  v_paid_seen timestamptz;
BEGIN
    IF (pg_catalog.jsonb_typeof(v_payment) = 'object'
        AND pg_catalog.jsonb_typeof(v_payment -> 'livemode') = 'boolean') IS NOT TRUE THEN
      RAISE EXCEPTION 'comparison_page_malformed'
        USING ERRCODE = '22023',
              DETAIL = 'Every payment states its mode.';
    END IF;

    IF (v_payment -> 'livemode') <> 'false'::JSONB THEN
      RAISE EXCEPTION 'live_mode_refused'
        USING ERRCODE = '22023',
              DETAIL = 'A live-mode payment is never compared.';
    END IF;

    IF ((v_payment ->> 'object') = 'payment_intent'
        AND (v_payment ->> 'id') ~ '^pi_[A-Za-z0-9]+$'
        AND pg_catalog.jsonb_typeof(v_payment -> 'status') = 'string'
        AND pg_catalog.jsonb_typeof(v_payment -> 'amount') = 'number'
        AND (v_payment ->> 'amount') ~ '^(0|[1-9][0-9]{0,17})$'
        AND pg_catalog.jsonb_typeof(v_payment -> 'amount_received') = 'number'
        AND (v_payment ->> 'amount_received') ~ '^(0|[1-9][0-9]{0,17})$'
        AND (v_payment ->> 'currency') ~ '^[a-z]{3}$'
        AND pg_catalog.jsonb_typeof(v_payment -> 'created') = 'number'
        AND (v_payment ->> 'created') ~ '^(0|[1-9][0-9]{0,10})$'
        AND (pg_catalog.jsonb_typeof(v_payment -> 'paid_at') IS NULL
             OR pg_catalog.jsonb_typeof(v_payment -> 'paid_at') = 'null'
             OR (pg_catalog.jsonb_typeof(v_payment -> 'paid_at') = 'number'
                 AND (v_payment ->> 'paid_at') ~ '^(0|[1-9][0-9]{0,10})$'))) IS NOT TRUE THEN
      RAISE EXCEPTION 'comparison_page_malformed'
        USING ERRCODE = '22023',
              DETAIL = 'A payment is a PaymentIntent with a status, an integer amount and amount received, a currency, a creation time and, when it has one, the time it was paid.';
    END IF;

    v_pi := v_payment ->> 'id';
    v_status := v_payment ->> 'status';
    v_received := (v_payment ->> 'amount_received')::BIGINT;
    v_currency := v_payment ->> 'currency';
    v_since := COALESCE(
                 pg_catalog.to_timestamp((v_payment ->> 'paid_at')::DOUBLE PRECISION),
                 pg_catalog.to_timestamp((v_payment ->> 'created')::DOUBLE PRECISION)
               );

    SELECT d.id, d.legal_entity_id, d.status, d.amount, d.currency
      INTO v_intake
      FROM public.donations AS d
     WHERE d.tenant_id = p_tenant_id
       AND d.provider_account_ref = p_account
       AND d.livemode = false
       AND d.payment_account_binding_id = p_binding
       AND (d.stripe_payment_intent_id = v_pi OR (p_target_donation IS NOT NULL AND d.id=p_target_donation AND d.stripe_payment_intent_id IS NULL));
    v_found := FOUND;

    v_core_paid := v_found AND (
      v_intake.status = 'completed'
      OR EXISTS (
           SELECT 1
             FROM public.payment_observations AS p
            WHERE p.tenant_id = p_tenant_id
              AND p.donation_id = v_intake.id
              AND p.effect_kind = 'succeeded'
         )
      OR EXISTS (
           SELECT 1
             FROM public.payment_event_cases AS c
            WHERE c.tenant_id = p_tenant_id
              AND c.donation_id = v_intake.id
              AND c.kind IN ('paid_after_abandon', 'paid_while_parked')
         )
    );

    v_kind := NULL;
    IF v_status = 'succeeded' THEN
      IF NOT v_found THEN
        v_kind := 'unmatched_payment';
      ELSIF v_received <> v_intake.amount OR v_currency <> v_intake.currency THEN
        v_kind := 'amount_mismatch';
      ELSIF NOT v_core_paid AND v_since <= v_now - INTERVAL '1 hour' THEN
        v_kind := 'effect_missing_in_core';
      END IF;
    ELSIF v_core_paid THEN
      SELECT LEAST(
               (SELECT pg_catalog.min(p.created_at)
                  FROM public.payment_observations AS p
                 WHERE p.tenant_id = p_tenant_id
                   AND p.donation_id = v_intake.id
                   AND p.effect_kind = 'succeeded'),
               (SELECT pg_catalog.min(c.created_at)
                  FROM public.payment_event_cases AS c
                 WHERE c.tenant_id = p_tenant_id
                   AND c.donation_id = v_intake.id
                   AND c.kind IN ('paid_after_abandon', 'paid_while_parked'))
             )
        INTO v_paid_seen;
      IF v_paid_seen IS NULL
         OR v_paid_seen < p_listed_at THEN
        v_kind := 'effect_missing_at_provider';
      END IF;
    END IF;

    IF v_kind IS NULL OR (v_kind='unmatched_payment' AND EXISTS(
      SELECT 1 FROM public.payment_event_cases c JOIN public.stripe_connect_events e ON e.tenant_id=c.tenant_id AND e.id=c.event_id
      WHERE c.tenant_id=p_tenant_id AND c.provenance='event' AND c.resolved_at IS NULL
        AND c.payment_object_id=v_pi AND e.provider_account_id=p_account AND NOT e.livemode
    )) THEN RETURN NULL; END IF;

    v_case := NULL;
    INSERT INTO public.payment_event_cases (
      tenant_id, kind, event_id, payment_object_id, donation_id, legal_entity_id,
      provenance, provider_account_ref, livemode, provider_object
    )
    VALUES (
      p_tenant_id, v_kind, NULL, v_pi,
      CASE WHEN v_found THEN v_intake.id END,
      CASE WHEN v_found THEN v_intake.legal_entity_id END,
      'reconciliation', p_account, false,
      pg_catalog.jsonb_build_object(
        'id', v_payment -> 'id',
        'object', v_payment -> 'object',
        'status', v_payment -> 'status',
        'amount', v_payment -> 'amount',
        'amount_received', v_payment -> 'amount_received',
        'currency', v_payment -> 'currency',
        'livemode', v_payment -> 'livemode',
        'created', v_payment -> 'created',
        'paid_at', v_payment -> 'paid_at'
      )
    )
    ON CONFLICT (tenant_id, provider_account_ref, livemode, payment_object_id, kind)
      WHERE provenance = 'reconciliation' AND resolved_at IS NULL
      DO NOTHING
    RETURNING id INTO v_case;

    IF v_case IS NULL THEN RETURN NULL; END IF;

    INSERT INTO public.mission_control_tasks (
      tenant_id, title, description, status, urgency, source_module, issue_type, created_by_kind
    )
    VALUES (
      p_tenant_id,
      CASE v_kind
        WHEN 'unmatched_payment' THEN 'Payment at Stripe with no gift in Core'
        WHEN 'amount_mismatch' THEN 'Payment amount differs between Stripe and Core'
        WHEN 'effect_missing_in_core' THEN 'Payment succeeded at Stripe but not in Core'
        ELSE 'Gift paid in Core but not at Stripe'
      END,
      pg_catalog.format(
        'The scheduled comparison read PaymentIntent %s on account %s (test mode) as %s, %s %s, and found case %s for intake %s. Nothing was changed.',
        v_pi, p_account, v_status, v_received, v_currency,
        v_kind, COALESCE(v_intake.id::TEXT, 'none')
      ),
      'open',
      'high',
      'payments',
      'payment_comparison_case',
      'system'
    )
    RETURNING id INTO v_task;

    INSERT INTO public.mission_control_task_links (
      tenant_id, task_id, record_type, record_id, relationship, metadata
    )
    VALUES (
      p_tenant_id, v_task, 'payment_event_case', v_case::TEXT, 'payment_event_case_opened',
      pg_catalog.jsonb_build_object(
        'kind', v_kind,
        'provenance', 'reconciliation',
        'account_id', p_account_id,
        'provider_account_id', p_account,
        'payment_object_id', v_pi,
        'donation_id', CASE WHEN v_found THEN v_intake.id END,
        'compared_at', v_now
      )
    );

    RETURN jsonb_build_object('case_id',v_case,'task_id',v_task,'kind',v_kind,'payment_object_id',v_pi);
END $$;
REVOKE ALL ON FUNCTION private.compare_bound_payment(uuid,uuid,text,uuid,uuid,jsonb,timestamptz) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.compare_bound_payment(uuid,uuid,text,uuid,uuid,jsonb,timestamptz) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
CREATE OR REPLACE FUNCTION tenant_guard.compare_provider_payments(p_tenant_id uuid, p_account_id uuid, p_page jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_account RECORD;
  v_payment JSONB;
  v_binding uuid;
  v_evidence jsonb;
  v_opened JSONB;
  v_compared INTEGER;
  v_complete BOOLEAN;
  v_cursor TEXT;
  v_now TIMESTAMPTZ;
  v_page_from TIMESTAMPTZ;
  v_window_from TIMESTAMPTZ;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001',
            DETAIL = 'Comparing payments runs only at READ COMMITTED.';
  END IF;

  SELECT a.id, a.provider_account_id, a.livemode, a.payments_cursor, a.payments_window_from
    INTO v_account
    FROM public.payment_provider_accounts AS a
   WHERE a.id = p_account_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'tenant_guard: payment provider account not found in entered tenant'
      USING ERRCODE = '42501';
  END IF;

  IF v_account.livemode IS NOT FALSE THEN
    RAISE EXCEPTION 'live_mode_refused'
      USING ERRCODE = '22023',
            DETAIL = 'Only a test-mode account is compared.';
  END IF;

  SELECT b.id INTO v_binding FROM public.payment_account_bindings b
   WHERE b.tenant_id=p_tenant_id AND b.provider_account_ref=v_account.provider_account_id AND b.livemode=v_account.livemode
     AND b.status IN ('pending','active','restricted') FOR SHARE;
  IF NOT FOUND OR (p_page?'binding_id' AND p_page->>'binding_id' IS DISTINCT FROM v_binding::text)
     OR EXISTS(SELECT 1 FROM public.payment_account_bindings other WHERE other.tenant_id=p_tenant_id
        AND other.provider_account_ref=v_account.provider_account_id AND other.livemode=v_account.livemode AND other.id<>v_binding) THEN
     RETURN jsonb_build_object('outcome','no_binding');
  END IF;

  IF (pg_catalog.jsonb_typeof(p_page) = 'object'
      AND pg_catalog.jsonb_typeof(p_page -> 'payments') = 'array'
      AND pg_catalog.jsonb_array_length(p_page -> 'payments') <= 100
      AND pg_catalog.jsonb_typeof(p_page -> 'complete') = 'boolean'
      AND (pg_catalog.jsonb_typeof(p_page -> 'next_cursor') = 'null'
           OR (pg_catalog.jsonb_typeof(p_page -> 'next_cursor') = 'string'
               AND (p_page ->> 'next_cursor') ~ '^pi_[A-Za-z0-9]+$'))
      AND ((p_page -> 'complete') = 'true'::JSONB
           OR pg_catalog.jsonb_typeof(p_page -> 'next_cursor') = 'string')
      AND pg_catalog.jsonb_typeof(p_page -> 'listed_at') = 'number'
      AND (pg_catalog.jsonb_typeof(p_page -> 'created_gte') IS NULL
           OR pg_catalog.jsonb_typeof(p_page -> 'created_gte') = 'null'
           OR (pg_catalog.jsonb_typeof(p_page -> 'created_gte') = 'number'
               AND (p_page ->> 'created_gte') ~ '^(0|[1-9][0-9]{0,10})$'))
      AND (pg_catalog.jsonb_typeof(p_page -> 'starting_after') IS NULL
           OR pg_catalog.jsonb_typeof(p_page -> 'starting_after') = 'null'
           OR (pg_catalog.jsonb_typeof(p_page -> 'starting_after') = 'string'
               AND (p_page ->> 'starting_after') ~ '^pi_[A-Za-z0-9]+$'))) IS NOT TRUE THEN
    RAISE EXCEPTION 'comparison_page_malformed'
      USING ERRCODE = '22023',
            DETAIL = 'A page holds at most 100 payments, a complete flag and a cursor that is null or a PaymentIntent; a page that is not complete names its cursor; every page says when it was listed; a page that names the bound it was listed from names whole seconds; a page that names the cursor it continued from names null or a PaymentIntent.';
  END IF;

  IF pg_catalog.jsonb_typeof(p_page -> 'starting_after') IS NOT NULL
     AND (p_page ->> 'starting_after') IS DISTINCT FROM v_account.payments_cursor THEN
    RAISE EXCEPTION 'comparison_cursor_changed'
      USING ERRCODE = '22023',
            DETAIL = 'A page continues a pass only from the cursor this database holds for it.';
  END IF;

  v_page_from := CASE
                   WHEN pg_catalog.jsonb_typeof(p_page -> 'created_gte') = 'number'
                   THEN pg_catalog.to_timestamp((p_page ->> 'created_gte')::DOUBLE PRECISION)
                 END;

  IF v_account.payments_cursor IS NOT NULL
     AND v_account.payments_window_from IS NOT NULL
     AND v_page_from IS NOT NULL
     AND v_page_from <> v_account.payments_window_from THEN
    RAISE EXCEPTION 'comparison_window_changed'
      USING ERRCODE = '22023',
            DETAIL = 'A page of a pass in progress is listed from the bound the pass began with.';
  END IF;

  v_window_from := CASE
                     WHEN v_account.payments_cursor IS NULL THEN v_page_from
                     ELSE COALESCE(v_account.payments_window_from, v_page_from)
                   END;

  v_opened := '[]'::JSONB;
  v_compared := 0;
  v_complete := (p_page ->> 'complete')::BOOLEAN;
  v_cursor := CASE WHEN v_complete THEN NULL ELSE p_page ->> 'next_cursor' END;
  v_now := pg_catalog.clock_timestamp();

  FOR v_payment IN
    SELECT value FROM pg_catalog.jsonb_array_elements(p_page -> 'payments')
  LOOP
    v_evidence:=private.compare_bound_payment(p_tenant_id,p_account_id,v_account.provider_account_id,
      v_binding,NULL,v_payment,to_timestamp((p_page->>'listed_at')::double precision));
    IF v_evidence IS NOT NULL THEN v_opened:=v_opened||jsonb_build_array(v_evidence); END IF;
    v_compared:=v_compared+1;
  END LOOP;

  UPDATE public.payment_provider_accounts
     SET payments_cursor = v_cursor,
         payments_window_from = CASE WHEN v_complete THEN NULL ELSE v_window_from END,
         payments_compared_at = CASE WHEN v_complete THEN v_now ELSE payments_compared_at END
   WHERE id = v_account.id;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'compared',
    'compared', v_compared,
    'opened', v_opened,
    'complete', v_complete,
    'payments_cursor', v_cursor,
    'tenant_id', tenant_guard.current_tenant_id()
  );
END;
$function$;
CREATE OR REPLACE FUNCTION tenant_guard.reconcile_payment_account(p_tenant_id uuid, p_account_id uuid, p_snapshot jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_account RECORD;
  v_binding RECORD;
  v_ended uuid;
  v_can_compare boolean;
  v_target TEXT;
  v_task UUID;
  v_window_from BIGINT;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001',
            DETAIL = 'Reconciling an account runs only at READ COMMITTED.';
  END IF;

  SELECT a.id, a.legal_entity_id, a.provider_account_id, a.livemode, a.payments_cursor,
         a.payments_window_from
    INTO v_account
    FROM public.payment_provider_accounts AS a
   WHERE a.id = p_account_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'tenant_guard: payment provider account not found in entered tenant'
      USING ERRCODE = '42501';
  END IF;

  v_window_from := EXTRACT(EPOCH FROM v_account.payments_window_from)::BIGINT;

  IF (p_snapshot ->> 'id' = v_account.provider_account_id
      AND pg_catalog.jsonb_typeof(p_snapshot -> 'livemode') = 'boolean'
      AND (p_snapshot ->> 'livemode')::BOOLEAN = v_account.livemode) IS NOT TRUE THEN
    RAISE EXCEPTION 'snapshot_mismatch'
      USING ERRCODE = '22023',
            DETAIL = 'The reading does not name this account and mode.';
  END IF;

  UPDATE public.payment_provider_accounts
     SET reconciled_at = pg_catalog.clock_timestamp()
   WHERE id = v_account.id;

  SELECT b.id, b.status
    INTO v_binding
    FROM public.payment_account_bindings AS b
   WHERE b.tenant_id = p_tenant_id
     AND b.legal_entity_id = v_account.legal_entity_id
     AND b.provider_account_ref = v_account.provider_account_id
     AND b.livemode = v_account.livemode
     AND b.status IN ('pending', 'active', 'restricted')
     FOR SHARE;

  IF NOT FOUND THEN
    -- A permanent loss can arrive after the live-account work was listed.
    IF p_snapshot->'access_lost'='true'::jsonb OR p_snapshot->'closed'='true'::jsonb THEN
      FOR v_ended IN SELECT b.id FROM public.payment_account_bindings b WHERE b.tenant_id=p_tenant_id
        AND b.legal_entity_id=v_account.legal_entity_id AND b.provider_account_ref=v_account.provider_account_id
        AND b.livemode=v_account.livemode AND b.status='disconnected' ORDER BY b.id FOR SHARE LOOP
        INSERT INTO private.ended_payment_cursors(tenant_id,binding_id,access_lost) VALUES(p_tenant_id,v_ended,true)
        ON CONFLICT(binding_id) DO UPDATE SET access_lost=true,ticket=NULL,lease_until=NULL,checked_at=clock_timestamp();
        PERFORM private.ended_payment_finance_task(p_tenant_id,v_ended,NULL,NULL);
      END LOOP;
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'no_binding',
      'account_id', p_account_id,
      'payments_cursor', v_account.payments_cursor,
      'payments_window_from', v_window_from,
      'tenant_id', tenant_guard.current_tenant_id()
    );
  END IF;

  SELECT NOT EXISTS(SELECT 1 FROM public.payment_account_bindings other WHERE other.tenant_id=p_tenant_id
    AND other.provider_account_ref=v_account.provider_account_id AND other.livemode=v_account.livemode AND other.id<>v_binding.id)
    INTO v_can_compare;

  IF (p_snapshot -> 'read_failed') = 'true'::JSONB THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'read_failed',
      'binding_status', v_binding.status, 'binding_id', v_binding.id, 'compare_payments', v_can_compare,
      'payments_cursor', v_account.payments_cursor,
      'payments_window_from', v_window_from,
      'tenant_id', tenant_guard.current_tenant_id()
    );
  END IF;

  IF COALESCE(p_snapshot ->> 'closed', 'false') = 'true'
     OR (p_snapshot -> 'access_lost') = 'true'::JSONB THEN
    v_target := 'disconnected';
  ELSIF p_snapshot ->> 'card_payments_status' = 'active' THEN
    v_target := 'active';
  ELSIF v_binding.status IN ('active', 'restricted') THEN
    v_target := 'restricted';
  ELSE
    v_target := 'pending';
  END IF;

  IF v_target = v_binding.status THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'in_line',
      'binding_status', v_binding.status, 'binding_id', v_binding.id, 'compare_payments', v_can_compare,
      'payments_cursor', v_account.payments_cursor,
      'payments_window_from', v_window_from,
      'tenant_id', tenant_guard.current_tenant_id()
    );
  END IF;

  SELECT l.task_id
    INTO v_task
    FROM public.mission_control_task_links AS l
    JOIN public.mission_control_tasks AS t
      ON t.id = l.task_id
   WHERE l.tenant_id = p_tenant_id
     AND l.record_type = 'payment_account_binding'
     AND l.record_id = v_binding.id::TEXT
     AND t.issue_type = 'payment_account_drift'
     AND t.status IN ('open', 'in_progress')
   ORDER BY t.created_at, t.id
   LIMIT 1;

  IF FOUND THEN
    IF v_target='disconnected' AND NOT EXISTS (
      SELECT 1 FROM public.mission_control_task_links l WHERE l.tenant_id=p_tenant_id AND l.task_id=v_task
        AND l.record_type='payment_account_binding' AND l.record_id=v_binding.id::text AND l.metadata->>'access_lost'='true'
    ) THEN
      INSERT INTO public.mission_control_task_links(tenant_id,task_id,record_type,record_id,relationship,metadata)
      VALUES(p_tenant_id,v_task,'payment_account_binding',v_binding.id::text,'payment_account_access_lost',
        jsonb_build_object('access_lost',true,'provider_account_id',v_account.provider_account_id));
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'already_flagged',
      'task_id', v_task,
      'observed', v_target,
      'binding_status', v_binding.status, 'binding_id', v_binding.id, 'compare_payments', v_can_compare,
      'payments_cursor', v_account.payments_cursor,
      'payments_window_from', v_window_from,
      'tenant_id', tenant_guard.current_tenant_id()
    );
  END IF;

  INSERT INTO public.mission_control_tasks (
    tenant_id,
    title,
    description,
    status,
    urgency,
    source_module,
    issue_type,
    created_by_kind
  )
  VALUES (
    p_tenant_id,
    'Payment account differs from its binding',
    pg_catalog.format(
      'The provider reads account %s (livemode %s) as %s while its binding is %s. Nothing changed: the binding moves only with the account''s own events.',
      v_account.provider_account_id, v_account.livemode, v_target, v_binding.status
    ),
    'open',
    'high',
    'payments',
    'payment_account_drift',
    'system'
  )
  RETURNING id INTO v_task;

  INSERT INTO public.mission_control_task_links (
    tenant_id, task_id, record_type, record_id, relationship, metadata
  )
  VALUES (
    p_tenant_id, v_task, 'payment_account_binding', v_binding.id::TEXT, 'payment_account_drift',
    pg_catalog.jsonb_build_object(
      'observed', v_target,
      'binding_status', v_binding.status, 'binding_id', v_binding.id, 'compare_payments', v_can_compare,
      'provider_account_id', v_account.provider_account_id,
      'access_lost', v_target='disconnected'
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'drift_flagged',
    'task_id', v_task,
    'observed', v_target,
    'binding_status', v_binding.status, 'binding_id', v_binding.id, 'compare_payments', v_can_compare,
    'payments_cursor', v_account.payments_cursor,
    'payments_window_from', v_window_from,
    'tenant_id', tenant_guard.current_tenant_id()
  );
END;
$function$;
CREATE OR REPLACE FUNCTION tenant_guard.ended_payment_comparison(p_tenant_id uuid,p_binding_id uuid,p_reply jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
DECLARE
 account_row public.payment_provider_accounts%ROWTYPE;
 binding public.payment_account_bindings%ROWTYPE;
 state private.ended_payment_cursors%ROWTYPE;
 expires timestamptz;
 read_period interval;
 target record;
 payment jsonb;
 task_count integer;
 page_size integer;
 next_cursor text;
 now_at timestamptz;
 was_lost boolean;
BEGIN
 PERFORM tenant_guard.enter(p_tenant_id);
 task_count:=0;
 IF pg_catalog.current_setting('transaction_isolation')<>'read committed' THEN
   RAISE EXCEPTION 'read_committed_required' USING ERRCODE='25001';
 END IF;
 SELECT a.* INTO account_row FROM public.payment_provider_accounts a
 JOIN public.payment_account_bindings b ON b.tenant_id=a.tenant_id AND b.legal_entity_id=a.legal_entity_id
   AND b.provider_account_ref=a.provider_account_id AND b.livemode=a.livemode
 WHERE b.tenant_id=p_tenant_id AND b.id=p_binding_id AND NOT a.livemode FOR UPDATE OF a;
 IF NOT FOUND THEN RETURN jsonb_build_object('outcome','unavailable'); END IF;
 SELECT b.* INTO binding FROM public.payment_account_bindings b WHERE b.id=p_binding_id AND b.tenant_id=p_tenant_id
   AND b.legal_entity_id=account_row.legal_entity_id AND b.provider_account_ref=account_row.provider_account_id
   AND b.livemode=account_row.livemode AND b.status='disconnected' FOR SHARE;
 IF NOT FOUND THEN RETURN jsonb_build_object('outcome','unavailable'); END IF;

 INSERT INTO private.ended_payment_cursors(tenant_id,binding_id) VALUES(p_tenant_id,p_binding_id)
 ON CONFLICT (binding_id) DO NOTHING;
 SELECT s.* INTO STRICT state FROM private.ended_payment_cursors s WHERE s.tenant_id=p_tenant_id AND s.binding_id=p_binding_id FOR UPDATE;
 now_at:=clock_timestamp();
 SELECT make_interval(days=>p.tail_days) INTO STRICT read_period FROM private.ended_payment_policy p WHERE p.singleton;

 expires:=binding.disconnected_at+read_period;
 IF state.finished THEN RETURN jsonb_build_object('outcome','expired'); END IF;
 IF expires IS NULL OR now_at>=expires THEN
   IF p_reply IS NOT NULL AND state.ticket IS NOT NULL AND state.ticket::text=p_reply->>'ticket' THEN
     IF p_reply->>'account' IS DISTINCT FROM binding.provider_account_ref THEN
       RAISE EXCEPTION 'comparison_account_changed' USING ERRCODE='22023';
     END IF;
     IF p_reply->'access_lost'='true'::jsonb AND NOT state.access_lost THEN
       PERFORM private.ended_payment_finance_task(p_tenant_id,p_binding_id,NULL,NULL);
       state.access_lost:=true;
     END IF;
   END IF;
   FOR target IN SELECT u.* FROM private.unresolved_ended_payments(p_tenant_id,p_binding_id,NULL,25) u LOOP
     PERFORM private.ended_payment_finance_task(p_tenant_id,p_binding_id,target.donation_id,target.intent,target.case_id);
     INSERT INTO private.ended_payment_handoffs(tenant_id,binding_id,payment_intent)
       VALUES(p_tenant_id,p_binding_id,target.intent) ON CONFLICT DO NOTHING;
     state.handoff_position:=target.seek_key;
     task_count:=task_count+1;
   END LOOP;
   UPDATE private.ended_payment_cursors SET finished=(task_count<25), ticket=NULL,lease_until=NULL,
     access_lost=state.access_lost,
     checked_at=now_at,handoff_position=state.handoff_position WHERE binding_id=p_binding_id;
   RETURN jsonb_build_object('outcome','expired','reviewed',task_count);
 END IF;

 -- A later binding on this provider identity owns its own reads. Confirmed
 -- account closure or an earlier access-loss report also stops provider I/O.
 IF NOT state.access_lost THEN
   SELECT EXISTS(SELECT 1 FROM public.payment_account_bindings other WHERE other.tenant_id=p_tenant_id
       AND other.id<>binding.id AND other.provider_account_ref=binding.provider_account_ref AND other.livemode=binding.livemode
       AND (other.status<>'disconnected' OR other.created_at>binding.created_at
         OR (other.created_at=binding.created_at AND other.id>binding.id)))
     OR EXISTS(SELECT 1 FROM public.mission_control_task_links l WHERE l.tenant_id=p_tenant_id
       AND l.record_type='payment_account_binding' AND l.record_id=binding.id::text
       AND (l.relationship='ended_payment_access_lost' OR l.metadata->>'access_lost'='true'))
     INTO was_lost;
   IF was_lost THEN
     PERFORM private.ended_payment_finance_task(p_tenant_id,p_binding_id,NULL,NULL);
     UPDATE private.ended_payment_cursors SET access_lost=true,ticket=NULL,lease_until=NULL,checked_at=now_at WHERE binding_id=p_binding_id;
     RETURN jsonb_build_object('outcome','access_lost');
   END IF;
 END IF;
 IF state.access_lost THEN RETURN jsonb_build_object('outcome','access_lost'); END IF;

 IF p_reply IS NULL THEN
   IF state.lease_until>now_at THEN RETURN jsonb_build_object('outcome','busy'); END IF;
   state.target_intent:=NULL; state.target_donation:=NULL;
   IF state.prefer_target THEN
     SELECT u.donation_id,u.intent INTO state.target_donation,state.target_intent
       FROM private.unresolved_ended_payments(p_tenant_id,p_binding_id,state.last_position,1) u;
     IF NOT FOUND AND state.last_position IS NOT NULL THEN
       SELECT u.donation_id,u.intent INTO state.target_donation,state.target_intent
         FROM private.unresolved_ended_payments(p_tenant_id,p_binding_id,NULL,1) u;
     END IF;
   END IF;
   -- The provider list uses the existing rolling creation window. Keep its
   -- lower bound stable until the last page, independently of targeted reads.
   state.window_from:=coalesce(state.window_from,floor(extract(epoch from now_at-read_period))::bigint);
   state.ticket:=gen_random_uuid();
   UPDATE private.ended_payment_cursors SET checked_at=now_at,ticket=state.ticket,lease_until=now_at+interval '45 seconds',
     target_intent=state.target_intent,target_donation=state.target_donation,window_from=state.window_from,
     prefer_target=(state.target_intent IS NULL) WHERE binding_id=p_binding_id;
   RETURN jsonb_build_object('outcome','read','kind',CASE WHEN state.target_intent IS NULL THEN 'page' ELSE 'intent' END,
     'ticket',state.ticket,'account',binding.provider_account_ref,'payment_intent',state.target_intent,
     'cursor',state.cursor,'created_gte',state.window_from,'expires_at',expires);
 END IF;

 IF state.ticket IS NULL OR state.ticket::text IS DISTINCT FROM p_reply->>'ticket' THEN RETURN jsonb_build_object('outcome','stale'); END IF;
 IF p_reply->>'account' IS DISTINCT FROM binding.provider_account_ref THEN RAISE EXCEPTION 'comparison_account_changed' USING ERRCODE='22023'; END IF;
 IF p_reply->'access_lost'='true'::jsonb THEN
   PERFORM private.ended_payment_finance_task(p_tenant_id,p_binding_id,NULL,NULL);
   UPDATE private.ended_payment_cursors SET access_lost=true,ticket=NULL,lease_until=NULL,checked_at=now_at WHERE binding_id=p_binding_id;
   RETURN jsonb_build_object('outcome','access_lost');
 END IF;
 IF jsonb_typeof(p_reply->'payments') IS DISTINCT FROM 'array' OR jsonb_typeof(p_reply->'has_more') IS DISTINCT FROM 'boolean'
     OR jsonb_typeof(p_reply->'listed_at') IS DISTINCT FROM 'number' THEN RAISE EXCEPTION 'comparison_page_malformed' USING ERRCODE='22023'; END IF;
 page_size:=jsonb_array_length(p_reply->'payments');
 IF page_size>100 OR (p_reply->'has_more'='true' AND page_size=0)
   OR (state.target_intent IS NOT NULL AND (p_reply->'has_more'='true' OR page_size>1 OR
     (page_size=0 AND p_reply->'missing' IS DISTINCT FROM 'true'::jsonb))) THEN
   RAISE EXCEPTION 'comparison_page_malformed' USING ERRCODE='22023';
 END IF;
 FOR payment IN SELECT value FROM pg_catalog.jsonb_array_elements(p_reply->'payments') LOOP
   IF state.target_intent IS NOT NULL AND payment->>'id' IS DISTINCT FROM state.target_intent THEN
     RAISE EXCEPTION 'comparison_target_changed' USING ERRCODE='22023';
   END IF;
   IF state.target_intent IS NULL AND (payment->>'created')::bigint<state.window_from THEN
     RAISE EXCEPTION 'comparison_window_changed' USING ERRCODE='22023';
   END IF;
   PERFORM private.compare_bound_payment(p_tenant_id,account_row.id,binding.provider_account_ref,p_binding_id,
     state.target_donation,payment,to_timestamp((p_reply->>'listed_at')::double precision));
 END LOOP;
 IF state.target_intent IS NULL AND p_reply->'has_more'='true' THEN
   next_cursor:=p_reply#>>'{payments,-1,id}';
   IF next_cursor IS NOT DISTINCT FROM state.cursor THEN RAISE EXCEPTION 'comparison_cursor_unchanged' USING ERRCODE='22023'; END IF;
 END IF;
 UPDATE private.ended_payment_cursors SET checked_at=now_at,ticket=NULL,lease_until=NULL,
   cursor=CASE WHEN state.target_intent IS NULL THEN next_cursor ELSE state.cursor END,
   window_from=CASE WHEN state.target_intent IS NULL AND next_cursor IS NULL THEN NULL ELSE state.window_from END,
   last_position=CASE WHEN state.target_intent IS NULL THEN state.last_position
     ELSE (CASE WHEN state.target_donation IS NULL THEN '1/' ELSE '0/' END)||state.target_intent END
 WHERE binding_id=p_binding_id;
 RETURN jsonb_build_object('outcome','recorded');
END $$;
REVOKE ALL ON FUNCTION tenant_guard.ended_payment_comparison(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.ended_payment_comparison(uuid,uuid,jsonb) TO service_role;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE FUNCTION public.ended_payment_comparison(p_binding_id uuid,p_reply jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
DECLARE tenant uuid;
BEGIN
 SELECT b.tenant_id INTO tenant FROM public.payment_account_bindings b WHERE b.id=p_binding_id;
 IF NOT FOUND THEN RETURN jsonb_build_object('outcome','unavailable'); END IF;
 RETURN tenant_guard.ended_payment_comparison(tenant,p_binding_id,p_reply);
END $$;
REVOKE ALL ON FUNCTION public.ended_payment_comparison(uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.ended_payment_comparison(uuid,jsonb) TO service_role;
CREATE OR REPLACE FUNCTION public.money_due_work(p_limit integer)
 RETURNS TABLE(kind text, id uuid, tenant_id uuid, detail text)
 LANGUAGE sql VOLATILE PARALLEL UNSAFE SECURITY INVOKER
 SET search_path TO ''
BEGIN ATOMIC
  (SELECT 'dispute_event'::text,e.id,e.tenant_id,e.event_type FROM public.stripe_connect_events e
    WHERE pg_catalog.has_function_privilege('service_role','public.claim_deferred_dispute(uuid)','EXECUTE')
      AND e.processing_status='deferred' AND e.event_type LIKE 'charge.dispute.%'
      AND e.processing_outcome->>'outcome' IS DISTINCT FROM 'needs_review'
      AND (NOT coalesce(e.processing_outcome ? 'dispute_attempt',false) OR e.next_attempt_at<=pg_catalog.clock_timestamp())
    ORDER BY e.next_attempt_at NULLS FIRST,e.received_at,e.id LIMIT p_limit)
  UNION ALL
  (SELECT 'refund_event'::text,e.id,e.tenant_id,e.event_type FROM public.stripe_connect_events e
   WHERE e.processing_status='deferred' AND (e.event_type LIKE 'refund.%' OR e.event_type LIKE 'charge.refund%')
    AND pg_catalog.has_function_privilege('service_role','public.claim_deferred_refund(uuid)','EXECUTE')
    AND e.processing_outcome->>'outcome' IS DISTINCT FROM 'needs_review'
    AND (NOT COALESCE(e.processing_outcome ? 'refund_attempt',false) OR e.next_attempt_at<=pg_catalog.clock_timestamp())
   ORDER BY e.next_attempt_at NULLS FIRST,e.received_at,e.id LIMIT p_limit)
  UNION ALL
  (SELECT CASE WHEN o.request_kind='refund' THEN 'refund_operation' ELSE 'operation' END, o.id, o.tenant_id, o.request_kind
     FROM public.donation_saga_outbox AS o
    WHERE o.kind = 'provider_request'
      AND ((o.status = 'queued' AND o.next_attempt_at <= pg_catalog.clock_timestamp() - INTERVAL '2 minutes')
           OR (o.status = 'retry_wait' AND o.next_attempt_at <= pg_catalog.clock_timestamp())
           OR (o.status = 'sending' AND o.lease_expires_at < pg_catalog.clock_timestamp()))
      AND (
        o.attempt_count >= o.max_attempts
        OR (o.first_sent_at IS NOT NULL
            AND o.send_deadline <= pg_catalog.clock_timestamp() + INTERVAL '900 seconds')
        OR ((o.request_kind <> 'create_payment'
             OR EXISTS (
               SELECT 1
                 FROM public.tenants AS t
                WHERE t.id = o.tenant_id
                  AND t.status = 'active'
             ))
            AND EXISTS (
              SELECT 1
                FROM public.donations AS d
                JOIN public.payment_account_bindings AS b
                  ON b.tenant_id = d.tenant_id
                 AND b.id = d.payment_account_binding_id
               WHERE d.tenant_id = o.tenant_id
                 AND d.id = o.donation_id
                 AND (b.status='active' OR (o.request_kind='refund' AND b.status='restricted'))
            ))
      )
    ORDER BY o.next_attempt_at, o.id
    LIMIT p_limit)
  UNION ALL
  (SELECT 'unpaid'::TEXT, d.id, d.tenant_id, NULL::TEXT
     FROM public.donations AS d
    WHERE d.intake_format = 'line_based'
      AND d.status IN ('pending', 'failed')
      AND d.created_at <= pg_catalog.clock_timestamp() - INTERVAL '7 days'
    ORDER BY d.created_at, d.id
    LIMIT p_limit)
  UNION ALL
  (SELECT CASE WHEN e.event_type LIKE 'v2.core.account%' THEN 'account_event' ELSE 'payment_event' END,
          e.id,
          e.tenant_id,
          CASE WHEN e.event_type LIKE 'v2.core.account%'
               THEN e.event_type || '|' || e.provider_account_id
               ELSE e.event_type END
     FROM public.stripe_connect_events AS e
    WHERE e.tenant_id IS NOT NULL
      AND ((e.processing_status = 'received' AND e.received_at <= pg_catalog.clock_timestamp() - INTERVAL '2 minutes')
           OR (e.processing_status = 'failed' AND e.next_attempt_at <= pg_catalog.clock_timestamp())
           OR (e.processing_status = 'processing' AND e.lease_expires_at < pg_catalog.clock_timestamp()))
    ORDER BY e.received_at, e.id
    LIMIT p_limit)
  UNION ALL
  (SELECT 'auto_post'::TEXT, g.id, g.tenant_id, NULL::TEXT
     FROM public.staged_gifts AS g
     JOIN public.contribution_approval_policies AS cp
       ON cp.tenant_id = g.tenant_id
      AND cp.auto_posting_enabled
     JOIN public.donations AS d
       ON d.tenant_id = g.tenant_id
      AND d.id = g.donation_id
    WHERE NOT EXISTS(SELECT 1 FROM public.gift_disputes c WHERE c.tenant_id=g.tenant_id AND c.donation_id=g.donation_id AND c.status='open')
      AND g.intake_format = 'line_based'
      AND g.status NOT IN ('posted', 'refunded', 'voided', 'failed')
      AND g.donor_id IS NOT NULL
      AND d.status = 'completed'
      AND (COALESCE(d.refund_amount,0)=0 OR private.preposted_refund_matches(d.tenant_id,d.id))
      AND EXISTS (
        SELECT 1
          FROM public.tenants AS t
         WHERE t.id = g.tenant_id
           AND t.status = 'active'
      )
      AND NOT EXISTS (
        SELECT 1
          FROM public.posted_gifts AS p
         WHERE p.tenant_id = g.tenant_id
           AND (p.staged_gift_id = g.id OR p.donation_id = g.donation_id)
      )
      AND NOT EXISTS (
        SELECT 1
          FROM public.staged_gift_holds AS h
         WHERE h.tenant_id = g.tenant_id
           AND h.staged_gift_id = g.id
      )
      AND NOT EXISTS (
        SELECT 1
          FROM public.contribution_refund_attempts AS r
         WHERE r.tenant_id = g.tenant_id
           AND r.donation_id = g.donation_id
           AND (
             r.state = 'claimed'
             OR (
               r.state = 'finalized'
               AND COALESCE(r.provider_outcome ->> 'status', '') NOT IN ('failed', 'canceled')
               AND NOT (coalesce(r.provider_outcome->>'status','') IN ('local_update_failed','succeeded')
                 AND private.preposted_attempt_matches(r.tenant_id,r.donation_id,r.provider_reference_id,r.requested_amount))
             )
           )
      )
      AND NOT (
        d.stripe_payment_intent_id IS NOT NULL
        AND EXISTS (
          SELECT 1
            FROM public.stripe_connect_events AS e
           WHERE e.tenant_id = g.tenant_id
             AND e.processing_status NOT IN ('processed', 'ignored')
             AND e.provider_account_id = d.provider_account_ref
             AND e.livemode = d.livemode
             AND (
               e.event_type LIKE 'charge.refund%'
               OR e.event_type LIKE 'refund.%'
               OR e.event_type LIKE 'charge.dispute.%'
             )
             AND e.raw_payload -> 'data' -> 'object' ->> 'payment_intent' = d.stripe_payment_intent_id
        )
      )
      AND NOT EXISTS (
        SELECT 1
          FROM public.mission_control_task_links AS l
          JOIN public.mission_control_tasks AS mt
            ON mt.id = l.task_id
           AND mt.tenant_id = l.tenant_id
         WHERE l.tenant_id = g.tenant_id
           AND l.record_type = 'donation'
           AND l.record_id = g.donation_id::TEXT
           AND mt.issue_type = 'payment_event_deferred'
           AND mt.status NOT IN ('resolved', 'closed', 'completed')
      )
      AND g.amount = (
        SELECT pg_catalog.sum(a.amount)
          FROM public.staged_gift_allocations AS a
         WHERE a.tenant_id = g.tenant_id
           AND a.staged_gift_id = g.id
      )
    ORDER BY g.created_at, g.id
    LIMIT p_limit)
  UNION ALL
  (SELECT w.kind, w.id, w.tenant_id, w.detail
     FROM (
       (SELECT 'account'::text AS kind, a.id, a.tenant_id, a.provider_account_id AS detail, a.reconciled_at AS sort_at
          FROM public.payment_provider_accounts a
          JOIN public.payment_account_bindings b ON b.tenant_id=a.tenant_id AND b.legal_entity_id=a.legal_entity_id
            AND b.provider_account_ref=a.provider_account_id AND b.livemode=a.livemode
         WHERE NOT a.livemode AND b.status IN ('pending','active','restricted')
         ORDER BY a.reconciled_at NULLS FIRST, b.id
         LIMIT p_limit)
       UNION ALL
       (SELECT 'ended_account'::text AS kind, b.id, a.tenant_id, NULL::text AS detail, s.checked_at AS sort_at
          FROM public.payment_provider_accounts a
          JOIN public.payment_account_bindings b ON b.tenant_id=a.tenant_id AND b.legal_entity_id=a.legal_entity_id
            AND b.provider_account_ref=a.provider_account_id AND b.livemode=a.livemode
          LEFT JOIN private.ended_payment_cursors s ON s.tenant_id=b.tenant_id AND s.binding_id=b.id
         WHERE NOT a.livemode AND b.status='disconnected' AND NOT coalesce(s.finished,false)
           AND pg_catalog.has_function_privilege('service_role','public.ended_payment_comparison(uuid,jsonb)','EXECUTE')
           AND ((NOT coalesce(s.access_lost,false) AND (s.lease_until IS NULL OR s.lease_until<=pg_catalog.clock_timestamp()))
             OR b.disconnected_at IS NULL OR b.disconnected_at+
             pg_catalog.make_interval(days=>(SELECT p.tail_days FROM private.ended_payment_policy p WHERE p.singleton))<=pg_catalog.clock_timestamp())
         ORDER BY s.checked_at NULLS FIRST, b.id
         LIMIT p_limit)
     ) AS w
    ORDER BY w.sort_at NULLS FIRST, w.id);
END;
NOTIFY pgrst,'reload schema';
COMMIT;
