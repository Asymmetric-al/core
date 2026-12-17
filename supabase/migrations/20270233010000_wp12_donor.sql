-- AL-2685 / AL-2671. Linked donors manage their own monthly gifts on their own sign-in.
-- EXPAND-EXCEPTION: revoke only the temporary schema CREATE grant used to install guard-owned functions. issue=AL-2685
-- Keep all six invoker wrappers and the original command grants. Each guard
-- command checks the selected donor assignment and resolves its own link.
-- Locks: installing the setup expiry trigger takes SHARE ROW EXCLUSIVE on recurring_groups.
-- No table rewrite or change to existing gifts.
-- The previous application reads pledges and calls none of the stubs.
--
-- Read-only check:
-- Check begins
-- SELECT has_function_privilege('authenticated','public.cancel_recurring(uuid,uuid,integer,text)','EXECUTE')
--    AND NOT has_function_privilege('service_role','public.cancel_recurring(uuid,uuid,integer,text)','EXECUTE')
--    AND (SELECT count(*) = 6
--           FROM pg_catalog.pg_proc AS g
--           JOIN pg_catalog.pg_proc AS w ON w.proname=g.proname AND w.proargtypes=g.proargtypes
--          WHERE g.pronamespace='tenant_guard'::regnamespace AND w.pronamespace='public'::regnamespace
--            AND g.proowner='tenant_guard'::regrole AND g.prosecdef AND NOT w.prosecdef
--            AND g.proname IN ('donor_recurring_commitments','change_recurring_amount',
--              'prepare_recurring_pm_setup','attach_recurring_setup','set_recurring_pm','cancel_recurring')
--            AND pg_catalog.strpos(g.prosrc,'private.recurring_donor(')>0);
-- Check ends
-- Expected: true.
--
-- Down: disable monthly checkout, drain in-flight starts and restore the intake stubs
-- with rollback_20270235010000_wp12_intake.sql. Revert the portal before running
-- rollback_20270233010000_wp12_donor.sql as the migrating role. With live commitments repair forward.

BEGIN;
SET LOCAL lock_timeout = '5s';
CREATE FUNCTION private.recurring_donor(p_tenant uuid, p_user_id uuid, p_assignment uuid)
RETURNS uuid LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_donor uuid;
BEGIN
  IF private.share_lock_tenant(p_tenant) IS DISTINCT FROM 'active'
     OR NOT private.lock_donor_assignment(p_tenant,p_user_id) THEN
    RAISE EXCEPTION 'Donor assignment required' USING ERRCODE='42501';
  END IF;
  -- The assignment lock covers all live donor rows for this user. Recheck
  -- the selected row under that lock before consulting the account link.
  IF NOT EXISTS (SELECT 1 FROM authz.memberships m
       WHERE m.tenant_id=p_tenant AND m.user_id=p_user_id AND m.id=p_assignment
         AND m.role='donor' AND m.is_active AND m.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'Donor assignment required' USING ERRCODE='42501';
  END IF;
  v_donor := (SELECT d.id
    FROM public.account_links a JOIN public.donors d ON d.tenant_id=a.tenant_id AND d.party_id=a.party_id
    WHERE a.tenant_id=p_tenant AND a.user_id=p_user_id);
  RETURN v_donor;
END;
$$;

CREATE FUNCTION private.recurring_next_date(p_tenant uuid, p_cohort uuid)
RETURNS date LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
  WITH epoch AS (
    SELECT anchor_day, anchor_date, (now() AT TIME ZONE giving_tz)::date AS today
    FROM public.recurring_schedule_epochs
    WHERE tenant_id=p_tenant AND cohort_id=p_cohort ORDER BY epoch_num DESC LIMIT 1
  )
  SELECT min(due) FROM epoch CROSS JOIN LATERAL (
    SELECT least(m::date + (anchor_day-1), (m + interval '1 month')::date - 1) AS due
    FROM generate_series(date_trunc('month',today::timestamp),date_trunc('month',today::timestamp)+interval '2 months',interval '1 month') m
  ) dates WHERE due>today AND due>anchor_date
$$;

CREATE FUNCTION private.lock_recurring_cohort(p_tenant uuid, p_donor uuid, p_group uuid, p_stop boolean DEFAULT false)
RETURNS public.recurring_cohorts LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  c public.recurring_cohorts;
  v_binding text;
BEGIN
  SELECT b.status INTO STRICT v_binding
    FROM public.payment_account_bindings b
    JOIN public.recurring_groups g ON g.tenant_id=b.tenant_id AND g.binding_id=b.id
    WHERE g.tenant_id=p_tenant AND g.id=p_group AND g.donor_id=p_donor AND NOT g.needs_proof
    FOR SHARE OF b;
  SELECT c1.* INTO STRICT c FROM public.recurring_groups g
    JOIN public.recurring_cohorts c1 ON c1.tenant_id=g.tenant_id AND c1.group_id=g.id
      AND c1.binding_id=g.binding_id AND c1.provider_account_id=g.provider_account_id AND c1.livemode=g.livemode
    WHERE g.tenant_id=p_tenant AND g.id=p_group AND g.donor_id=p_donor AND NOT g.needs_proof
    FOR UPDATE OF g,c1;
  -- A disconnected account can still charge the donor. Only a stop can
  -- be recorded, and it must never become a sendable provider request.
  IF v_binding='disconnected' AND c.ctrl_state='managed' THEN
    c.ctrl_state := 'control_lost';
  END IF;
  IF c.livemode OR v_binding NOT IN ('active','restricted','disconnected')
     OR (c.ctrl_state<>'managed' AND NOT (p_stop AND c.ctrl_state='control_lost')) THEN
    RAISE EXCEPTION 'Payment account unavailable' USING ERRCODE='55000';
  END IF;
  RETURN c;
END;
$$;

-- The binding and gift are already locked. Stops and exact replays remain
-- available when the worker may cancel but cannot send a new edit.
CREATE FUNCTION private.require_recurring_edit(p_tenant uuid, p_group uuid)
RETURNS void LANGUAGE plpgsql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT FROM public.recurring_groups g
    JOIN public.payment_account_bindings b ON b.tenant_id=g.tenant_id AND b.id=g.binding_id
    WHERE g.tenant_id=p_tenant AND g.id=p_group
      AND g.commitment_status IN ('active','past_due') AND b.status='active'
  ) THEN
    RAISE EXCEPTION 'Monthly gift cannot be edited' USING ERRCODE='55000';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION private.require_recurring_edit(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Preparation and attachment both lock the group. Invalidate unused setups
-- in the revision writer's transaction, leaving applied setups for replays.
CREATE FUNCTION private.expire_recurring_setups()
RETURNS trigger LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  UPDATE public.recurring_pm_setups s SET status='expired',updated_at=clock_timestamp()
    FROM public.recurring_cohorts c
    WHERE c.tenant_id=NEW.tenant_id AND c.group_id=NEW.id
      AND s.tenant_id=c.tenant_id AND s.cohort_id=c.id AND s.status='created';
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.expire_recurring_setups() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER expire_recurring_setups AFTER UPDATE OF commitment_revision ON public.recurring_groups
  FOR EACH ROW WHEN (OLD.commitment_revision IS DISTINCT FROM NEW.commitment_revision)
  EXECUTE FUNCTION private.expire_recurring_setups();

CREATE FUNCTION private.queue_recurring_change(p_tenant uuid, p_user_id uuid, p_donor uuid, p_group uuid, p_rev integer, p_key text, p_kind text, p_change jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  g public.recurring_groups;
  c public.recurring_cohorts;
  op public.recurring_provider_ops;
  v_key text;
  v_request jsonb;
  v_sub text;
  v_leg uuid;
  v_idem text;
  v_term integer;
  v_effective date;
  v_total bigint;
  v_fee bigint;
  v_item jsonb;
  v_line uuid;
  v_setup uuid;
  v_answer jsonb;
  v_rev integer;
  v_stop uuid;
  v_record_only boolean;
BEGIN
  c := private.lock_recurring_cohort(p_tenant,p_donor,p_group,p_kind='cancel_subscription');
  v_record_only := c.ctrl_state='control_lost';
  SELECT * INTO STRICT g FROM public.recurring_groups WHERE tenant_id=p_tenant AND id=p_group;
  IF p_key IS NULL OR length(btrim(p_key)) NOT BETWEEN 1 AND 200 OR p_rev IS NULL THEN
    RAISE EXCEPTION 'Missing request key or revision' USING ERRCODE='22023';
  END IF;
  v_key := encode(sha256(convert_to(p_user_id::text||':'||p_key,'UTF8')),'hex');
  v_request := jsonb_build_object('revision',p_rev+1,'change',p_change);
  SELECT * INTO op FROM public.recurring_provider_ops
    WHERE tenant_id=p_tenant AND cohort_id=c.id AND key_digest=v_key;
  IF FOUND THEN
    IF op.request_kind<>p_kind OR (op.req_params->'change') IS DISTINCT FROM p_change
       OR (op.req_params->>'revision')::integer IS DISTINCT FROM p_rev+1 THEN
      RAISE EXCEPTION 'Request key reused' USING ERRCODE='40001';
    END IF;
    IF v_record_only THEN
      IF op.status<>'parked' OR op.park_reason IS DISTINCT FROM 'binding_disconnected' THEN
        RAISE EXCEPTION 'recurring_cancel_unsendable' USING ERRCODE='55000';
      END IF;
    ELSIF p_kind='cancel_subscription' THEN
      PERFORM private.recurring_resend_cancel(p_tenant,c.id);
      SELECT * INTO STRICT op FROM public.recurring_provider_ops WHERE tenant_id=p_tenant AND id=op.id;
    ELSE
      PERFORM private.recurring_require_sendable(p_tenant,c.id,op.id);
    END IF;
  ELSIF p_kind='cancel_subscription' AND g.commitment_status='stop_pending' THEN
    IF v_record_only THEN
      SELECT id INTO v_stop FROM public.recurring_provider_ops
       WHERE tenant_id=p_tenant AND cohort_id=c.id AND request_kind='cancel_subscription'
         AND status='parked' AND park_reason='binding_disconnected';
      IF NOT FOUND THEN
        RAISE EXCEPTION 'recurring_cancel_unsendable' USING ERRCODE='55000';
      END IF;
    ELSE
      v_stop := private.recurring_resend_cancel(p_tenant,c.id);
    END IF;
    SELECT * INTO STRICT op FROM public.recurring_provider_ops
      WHERE tenant_id=p_tenant AND id=v_stop;
    v_rev := g.commitment_revision;
  ELSE
    IF g.commitment_revision<>p_rev OR g.commitment_status NOT IN ('active','past_due') THEN
      RAISE EXCEPTION 'Monthly gift changed' USING ERRCODE='40001';
    END IF;
    SELECT id,sub_id INTO STRICT v_leg,v_sub FROM public.recurring_execution_legs
      WHERE tenant_id=p_tenant AND cohort_id=c.id AND is_current AND sub_id IS NOT NULL
        AND provider_account_id=c.provider_account_id AND livemode=c.livemode;
    v_idem := 'rec:'||p_group;
    v_request := v_request || jsonb_build_object('sub_id',v_sub);
    IF p_kind<>'cancel_subscription' THEN
      PERFORM private.require_recurring_edit(p_tenant,p_group);
      PERFORM private.recurring_require_sendable(p_tenant,c.id,NULL);
    END IF;
    IF p_kind='update_item_amount' THEN
      v_line := (p_change->>'line_id')::uuid;
      IF EXISTS (SELECT FROM public.recurring_provider_ops o
                  WHERE o.tenant_id=p_tenant AND o.cohort_id=c.id AND o.request_kind=p_kind
                    AND (o.status IN ('queued','sending','retry_wait') OR o.unknown_out)) THEN
        RAISE EXCEPTION 'recurring_change_unsendable' USING ERRCODE='55000';
      END IF;
      IF (SELECT b.active_cents FROM public.recurring_item_bindings b
           WHERE b.tenant_id=p_tenant AND b.leg_id=v_leg AND b.line_id=v_line AND b.is_current) = (p_change->>'cents')::bigint THEN
        RAISE EXCEPTION 'Amount unchanged' USING ERRCODE='22023';
      END IF;
      v_fee := (p_change->>'fee')::bigint;
      v_effective := private.recurring_next_date(p_tenant,c.id);
      SELECT max(term_rev)+1 INTO v_term FROM public.recurring_line_terms WHERE tenant_id=p_tenant AND group_id=p_group;
      WITH latest AS (
        SELECT DISTINCT ON (l.id) l.id,l.is_fee_cover,l.fund_id,l.missionary_id,t.version_num,
          CASE WHEN l.is_fee_cover THEN v_fee WHEN l.id=v_line THEN (p_change->>'cents')::bigint ELSE b.active_cents END AS amount,
          t.amount_cents <> b.active_cents AS unconfirmed,
          b.item_id
        FROM public.recurring_lines l
        JOIN public.recurring_line_terms t ON t.tenant_id=l.tenant_id AND t.group_id=l.group_id AND t.line_id=l.id
        LEFT JOIN public.recurring_item_bindings b ON b.tenant_id=l.tenant_id AND b.line_id=l.id AND b.leg_id=v_leg AND b.is_current
        WHERE l.tenant_id=p_tenant AND l.group_id=p_group AND l.status='active'
        ORDER BY l.id,t.version_num DESC
      ), changed AS (
        INSERT INTO public.recurring_line_terms
          (tenant_id,group_id,line_id,term_rev,version_num,fund_id,missionary_id,is_fee_cover,amount_cents,effective_date,by_kind,by_user_id)
        SELECT p_tenant,p_group,id,v_term,version_num+1,fund_id,missionary_id,is_fee_cover,amount,v_effective,'donor',p_user_id
          -- A later revision must not inherit an earlier failed proposal on a sibling.
          -- Carry the confirmed cents forward without sending that item again.
          FROM latest WHERE ((id=v_line OR unconfirmed) AND NOT is_fee_cover OR is_fee_cover AND g.cover_fees)
            AND item_id IS NOT NULL AND amount BETWEEN 1 AND 99999999
        RETURNING line_id,amount_cents,is_fee_cover
      )
      SELECT (SELECT CASE WHEN bool_and(item_id IS NOT NULL) THEN sum(amount) END FROM latest WHERE NOT is_fee_cover),
        jsonb_agg(jsonb_build_object('item_id',l.item_id,'line_id',x.line_id,'amount_cents',x.amount_cents) ORDER BY x.is_fee_cover)
          FILTER (WHERE x.line_id=v_line OR x.is_fee_cover)
        INTO v_total,v_item FROM changed x JOIN latest l ON l.id=x.line_id;
      IF v_effective IS NULL OR v_total IS NULL OR v_fee IS DISTINCT FROM (CASE WHEN g.cover_fees THEN round((v_total+30)/0.971)::bigint-v_total ELSE 0 END)
         OR v_total+v_fee NOT BETWEEN 50 AND 99999999 OR jsonb_array_length(v_item) IS DISTINCT FROM (CASE WHEN g.cover_fees THEN 2 ELSE 1 END) THEN
        RAISE EXCEPTION 'Invalid monthly amount or line' USING ERRCODE='22023';
      END IF;
      v_idem := v_idem||':rev:'||(p_rev+1)||':update_amount';
      v_request := v_request||jsonb_build_object('items',v_item,'currency',g.currency,'term_rev',v_term,
        'effective_date',v_effective,'new_total_cents',v_total+v_fee,'proration_behavior','none');
    ELSIF p_kind='set_payment_method' THEN
      v_setup := (p_change->>'setup_id')::uuid;
      UPDATE public.recurring_pm_setups SET status='applied',updated_at=now()
        WHERE tenant_id=p_tenant AND id=v_setup AND cohort_id=c.id AND binding_id=c.binding_id
          AND provider_account_id=c.provider_account_id AND livemode=c.livemode AND customer_id=c.customer_id
          AND req_user_id=p_user_id AND status='created' AND setup_intent_id=p_change->>'setup_intent_id'
          AND created_at>clock_timestamp()-interval '1 hour';
      IF NOT FOUND OR (p_change->>'pm_id' ~ '^pm_[a-zA-Z0-9]+$') IS NOT TRUE THEN
        RAISE EXCEPTION 'Unknown card setup' USING ERRCODE='P0002';
      END IF;
      v_idem := v_idem||':pm:'||v_setup||':set_pm';
      v_request := v_request||p_change||jsonb_build_object('proration_behavior','none');
    ELSIF p_kind='cancel_subscription' THEN
      UPDATE public.recurring_groups SET cancel_at=now(),cancel_kind='donor',cancel_user_id=p_user_id,commitment_status='stop_pending'
        WHERE tenant_id=p_tenant AND id=p_group;
      v_idem := v_idem||':cancel';
      v_request := v_request||jsonb_build_object('invoice_now',false,'prorate',false);
    ELSE
      RAISE EXCEPTION 'Invalid operation' USING ERRCODE='22023';
    END IF;
    UPDATE public.recurring_groups SET commitment_revision=commitment_revision+1,updated_at=now() WHERE tenant_id=p_tenant AND id=p_group;
    UPDATE public.recurring_cohorts SET cohort_rev=cohort_rev+1,updated_at=now() WHERE tenant_id=p_tenant AND id=c.id;
    INSERT INTO public.recurring_provider_ops
      (tenant_id,group_id,cohort_id,cohort_seq,binding_id,provider_account_id,livemode,request_kind,idem_key,key_digest,req_params,req_digest,status,attempts,max_attempts,next_at,unknown_out,park_reason,parked_at)
    SELECT p_tenant,p_group,c.id,coalesce(max(cohort_seq),0)+1,c.binding_id,c.provider_account_id,c.livemode,
      p_kind,v_idem,v_key,v_request,encode(sha256(convert_to(v_request::text,'UTF8')),'hex'),
      CASE WHEN v_record_only THEN 'parked' ELSE 'queued' END,0,8,now(),false,
      CASE WHEN v_record_only THEN 'binding_disconnected' END,
      CASE WHEN v_record_only THEN clock_timestamp() END
    FROM public.recurring_provider_ops WHERE tenant_id=p_tenant AND cohort_id=c.id
    RETURNING * INTO op;
  END IF;
  v_answer := jsonb_build_object('outcome',op.status,'group_id',p_group,'revision',COALESCE(v_rev,p_rev+1),'op_id',op.id);
  IF p_kind='update_item_amount' THEN
    RETURN v_answer||jsonb_build_object('term_rev',op.req_params->'term_rev','effective_date',op.req_params->'effective_date','new_total_cents',op.req_params->'new_total_cents');
  ELSIF p_kind='cancel_subscription' THEN
    RETURN v_answer||jsonb_build_object('status',CASE WHEN g.commitment_status='cancelled' THEN 'cancelled' ELSE 'stop_pending' END);
  END IF;
  RETURN v_answer;
END;
$$;

REVOKE ALL ON FUNCTION private.recurring_donor(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.recurring_next_date(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.lock_recurring_cohort(uuid, uuid, uuid, boolean) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.queue_recurring_change(uuid, uuid, uuid, uuid, integer, text, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- Page only the linked donor's groups before computing line and card details.
CREATE FUNCTION private.recurring_donor_page(p_tenant uuid, p_donor uuid, p_limit integer, p_after uuid, p_after_current boolean)
RETURNS jsonb LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
  WITH visible AS NOT MATERIALIZED (
    SELECT r.*,r.commitment_status IN ('active','past_due','stop_pending') AS current_gift
      FROM public.recurring_groups r
     WHERE r.tenant_id=p_tenant AND r.donor_id=p_donor AND NOT r.needs_proof
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'group_id',g.id,'status',g.commitment_status,'revision',g.commitment_revision,
    'stop_failed',g.commitment_status='stop_pending' AND EXISTS (
      SELECT FROM public.recurring_provider_ops o
       WHERE o.tenant_id=p_tenant AND o.cohort_id=c.id AND o.request_kind='cancel_subscription'
         AND o.status IN ('dead_letter','refused','abandoned','parked')
         AND NOT (o.status='parked' AND o.park_reason IS NOT DISTINCT FROM 'binding_disconnected'
                  AND (c.ctrl_state<>'managed' OR b.status='disconnected'))),
    'amount_change',(SELECT CASE
      WHEN o.unknown_out OR o.status='parked' THEN 'uncertain'
      WHEN o.status IN ('dead_letter','refused','abandoned') THEN 'failed'
      WHEN o.status<>'linked' THEN 'pending' END
      FROM public.recurring_provider_ops o
      WHERE o.tenant_id=p_tenant AND o.cohort_id=c.id AND o.request_kind='update_item_amount'
      ORDER BY o.cohort_seq DESC LIMIT 1),
    'ctrl_state',CASE WHEN b.status NOT IN ('active','restricted') OR c.livemode THEN 'control_lost' ELSE c.ctrl_state END,
    'can_request_stop',NOT c.livemode AND g.commitment_status IN ('active','past_due')
      AND c.ctrl_state IN ('managed','control_lost') AND b.status IN ('active','restricted','disconnected')
      AND EXISTS (SELECT 1 FROM public.recurring_execution_legs leg
                   WHERE leg.tenant_id=p_tenant AND leg.cohort_id=c.id AND leg.is_current AND leg.sub_id IS NOT NULL),
    'can_edit',b.status='active' AND NOT c.livemode AND c.ctrl_state='managed' AND g.commitment_status IN ('active','past_due'),
    'currency',g.currency,'cover_fees',g.cover_fees,'amount_cents',lines.total,'lines',lines.items,
    'giving_tz',e.giving_tz,'anchor_date',e.anchor_date,
    'next_date',CASE WHEN g.commitment_status IN ('active','past_due') THEN private.recurring_next_date(p_tenant,c.id) END,
    'invoice_status',(SELECT i.invoice_status FROM public.recurring_invoices i WHERE i.tenant_id=p_tenant AND i.group_id=g.id
        ORDER BY (i.invoice_status='payment_failed') DESC,i.period_start DESC NULLS LAST,i.created_at DESC,i.id LIMIT 1),
    'card_change',card.outcome,
    -- A confirmed replacement leaves the previous card summary on the cohort.
    'pm_brand',CASE WHEN card.replaced IS NOT TRUE THEN c.pm_brand END,
    'pm_last4',CASE WHEN card.replaced IS NOT TRUE THEN c.pm_last4 END,
    'pm_exp_month',CASE WHEN card.replaced IS NOT TRUE THEN c.pm_exp_month END,
    'pm_exp_year',CASE WHEN card.replaced IS NOT TRUE THEN c.pm_exp_year END
  ) ORDER BY g.current_gift DESC,g.created_at DESC,g.id DESC),'[]'::jsonb)
  FROM (
    SELECT v.* FROM visible v
     WHERE p_after IS NULL OR (v.current_gift,v.created_at,v.id) < (
       SELECT coalesce(p_after_current,a.current_gift),a.created_at,a.id FROM visible a WHERE a.id=p_after
     )
     ORDER BY v.current_gift DESC,v.created_at DESC,v.id DESC
     LIMIT least(greatest(coalesce(p_limit,50),1),100)
  ) g
  JOIN public.recurring_cohorts c ON c.tenant_id=p_tenant AND c.group_id=g.id AND c.binding_id=g.binding_id
    AND c.provider_account_id=g.provider_account_id AND c.livemode=g.livemode
  JOIN public.payment_account_bindings b ON b.tenant_id=p_tenant AND b.id=c.binding_id
  LEFT JOIN LATERAL (
    SELECT CASE
      WHEN o.unknown_out OR o.status='parked' THEN 'uncertain'
      WHEN o.status='linked' THEN 'succeeded'
      WHEN o.status IN ('refused','dead_letter','abandoned') THEN 'failed'
      ELSE 'pending' END AS outcome,
      bool_or(o.status='linked') OVER () AS replaced
      FROM public.recurring_provider_ops o
     WHERE o.tenant_id=p_tenant AND o.group_id=g.id AND o.cohort_id=c.id
       AND o.request_kind='set_payment_method'
     ORDER BY o.cohort_seq DESC LIMIT 1
  ) card ON true
  JOIN LATERAL (
    SELECT giving_tz,anchor_date FROM public.recurring_schedule_epochs
    WHERE tenant_id=p_tenant AND cohort_id=c.id ORDER BY epoch_num DESC LIMIT 1
  ) e ON true
  JOIN LATERAL (
    SELECT sum(t.amount_cents) AS total,jsonb_agg(jsonb_build_object(
      'line_id',l.id,'amount_cents',t.amount_cents,'is_fee_cover',l.is_fee_cover,
      'label',CASE WHEN l.is_fee_cover THEN 'Processing fees'
                   WHEN l.fund_id IS NOT NULL THEN coalesce(f.name,'Fund')
                   ELSE coalesce(private.worker_public_name_in_tenant(p_tenant,l.missionary_id),'Missionary support') END
    ) ORDER BY l.line_num) AS items
    FROM public.recurring_lines l
    LEFT JOIN public.funds f ON f.tenant_id=p_tenant AND f.id=l.fund_id
    JOIN LATERAL (
      SELECT coalesce(i.active_cents,v.amount_cents) AS amount_cents
      FROM public.recurring_line_terms v
      LEFT JOIN public.recurring_execution_legs x ON x.tenant_id=v.tenant_id AND x.cohort_id=c.id AND x.is_current
      LEFT JOIN public.recurring_item_bindings i ON i.tenant_id=v.tenant_id AND i.leg_id=x.id AND i.line_id=v.line_id AND i.is_current
      WHERE v.tenant_id=p_tenant AND v.group_id=g.id AND v.line_id=l.id AND v.by_kind='intake'
      ORDER BY v.version_num DESC LIMIT 1
    ) t ON true
    WHERE l.tenant_id=p_tenant AND l.group_id=g.id
  ) lines ON lines.total IS NOT NULL;
$$;
REVOKE ALL ON FUNCTION private.recurring_donor_page(uuid, uuid, integer, uuid, boolean) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION private.recurring_donor(uuid, uuid, uuid),
  private.recurring_donor_page(uuid, uuid, integer, uuid, boolean),
  private.recurring_next_date(uuid, uuid),
  private.lock_recurring_cohort(uuid, uuid, uuid, boolean),
  private.require_recurring_edit(uuid, uuid),
  private.queue_recurring_change(uuid, uuid, uuid, uuid, integer, text, text, jsonb),
  private.recurring_require_sendable(uuid, uuid, uuid) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.donor_recurring_commitments(p_tenant uuid, p_limit integer DEFAULT 50)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_donor uuid;
  v_after uuid;
  v_after_current boolean;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant, NULL);
  IF v_ctx.role IS DISTINCT FROM 'donor' THEN
    RAISE EXCEPTION 'Donor assignment required' USING ERRCODE='42501';
  END IF;
  v_donor := private.recurring_donor(p_tenant, v_ctx.actor_id, v_ctx.assignment_id);
  IF v_donor IS NULL THEN
    RETURN '[]'::jsonb;
  END IF;
  v_after := (nullif(pg_catalog.current_setting('request.headers',true),'')::jsonb->>'x-asym-recurring-after')::uuid;
  v_after_current := (nullif(pg_catalog.current_setting('request.headers',true),'')::jsonb->>'x-asym-recurring-current')::boolean;
  RETURN private.recurring_donor_page(p_tenant, v_donor, p_limit, v_after, v_after_current);
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.change_recurring_amount(p_tenant uuid, p_group uuid, p_line uuid, p_cents bigint, p_fee bigint, p_rev integer, p_key text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_donor uuid;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant, NULL);
  IF v_ctx.role IS DISTINCT FROM 'donor' THEN
    RAISE EXCEPTION 'Donor assignment required' USING ERRCODE='42501';
  END IF;
  v_donor := private.recurring_donor(p_tenant, v_ctx.actor_id, v_ctx.assignment_id);
  IF v_donor IS NULL THEN
    RAISE EXCEPTION 'Unknown gift' USING ERRCODE='P0002';
  END IF;
  RETURN private.queue_recurring_change(p_tenant,v_ctx.actor_id,v_donor,p_group,p_rev,p_key,
    'update_item_amount',jsonb_build_object('line_id',p_line,'cents',p_cents,'fee',p_fee));
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.prepare_recurring_pm_setup(p_tenant uuid, p_group uuid, p_rev integer)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_donor uuid;
  c public.recurring_cohorts;
  v_setup uuid;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant, NULL);
  IF v_ctx.role IS DISTINCT FROM 'donor' THEN
    RAISE EXCEPTION 'Donor assignment required' USING ERRCODE='42501';
  END IF;
  v_donor := private.recurring_donor(p_tenant, v_ctx.actor_id, v_ctx.assignment_id);
  IF v_donor IS NULL THEN
    RAISE EXCEPTION 'Unknown gift' USING ERRCODE='P0002';
  END IF;
  c := private.lock_recurring_cohort(p_tenant,v_donor,p_group);
  IF c.customer_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.recurring_groups WHERE tenant_id=p_tenant AND id=p_group
        AND commitment_revision=p_rev AND commitment_status IN ('active','past_due')
  ) THEN
    PERFORM private.require_recurring_edit(p_tenant,p_group);
    SELECT id INTO v_setup FROM public.recurring_pm_setups WHERE tenant_id=p_tenant AND cohort_id=c.id
      AND binding_id=c.binding_id AND provider_account_id=c.provider_account_id AND livemode=c.livemode
      AND req_user_id=v_ctx.actor_id AND customer_id=c.customer_id AND status='created'
      AND created_at>clock_timestamp()-interval '1 hour' ORDER BY created_at DESC LIMIT 1;
    IF NOT FOUND THEN
      INSERT INTO public.recurring_pm_setups(tenant_id,cohort_id,binding_id,provider_account_id,livemode,customer_id,req_user_id,status,created_at)
      VALUES(p_tenant,c.id,c.binding_id,c.provider_account_id,c.livemode,c.customer_id,v_ctx.actor_id,'created',clock_timestamp())
      RETURNING id INTO v_setup;
    END IF;
  ELSE
    SELECT s.id INTO v_setup FROM public.recurring_pm_setups s
      JOIN public.recurring_provider_ops o ON o.tenant_id=s.tenant_id AND o.cohort_id=s.cohort_id
        AND o.request_kind='set_payment_method' AND o.req_params->>'setup_id'=s.id::text
      WHERE s.tenant_id=p_tenant AND s.cohort_id=c.id AND s.req_user_id=v_ctx.actor_id
        AND s.binding_id=c.binding_id AND s.provider_account_id=c.provider_account_id AND s.livemode=c.livemode
        AND s.customer_id=c.customer_id AND s.status='applied' AND o.req_params->>'revision'=(p_rev+1)::text;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Monthly gift changed' USING ERRCODE='40001';
    END IF;
  END IF;
  RETURN jsonb_build_object('setup_id',v_setup,'group_id',p_group,'cohort_id',c.id,'provider_account_id',c.provider_account_id,
    'livemode',c.livemode,'customer_id',c.customer_id,'revision',p_rev);
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.attach_recurring_setup(p_tenant uuid, p_setup uuid, p_setup_intent_id text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_donor uuid;
  v_group uuid;
  c public.recurring_cohorts;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant, NULL);
  IF v_ctx.role IS DISTINCT FROM 'donor' THEN
    RAISE EXCEPTION 'Donor assignment required' USING ERRCODE='42501';
  END IF;
  v_donor := private.recurring_donor(p_tenant, v_ctx.actor_id, v_ctx.assignment_id);
  IF v_donor IS NULL THEN
    RAISE EXCEPTION 'Unknown setup' USING ERRCODE='P0002';
  END IF;
  SELECT co.group_id INTO STRICT v_group FROM public.recurring_pm_setups s
    JOIN public.recurring_cohorts co ON co.tenant_id=s.tenant_id AND co.id=s.cohort_id
    WHERE s.tenant_id=p_tenant AND s.id=p_setup AND s.req_user_id=v_ctx.actor_id;
  c := private.lock_recurring_cohort(p_tenant,v_donor,v_group);
  PERFORM private.require_recurring_edit(p_tenant,v_group);
  UPDATE public.recurring_pm_setups SET setup_intent_id=p_setup_intent_id,updated_at=clock_timestamp()
    WHERE tenant_id=p_tenant AND id=p_setup AND req_user_id=v_ctx.actor_id AND status='created'
      AND cohort_id=c.id AND binding_id=c.binding_id AND customer_id=c.customer_id AND provider_account_id=c.provider_account_id
      AND livemode=c.livemode AND created_at>clock_timestamp()-interval '1 hour'
      AND (setup_intent_id IS NULL OR setup_intent_id=p_setup_intent_id) AND p_setup_intent_id IS NOT NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Card setup changed or expired' USING ERRCODE='40001';
  END IF;
  RETURN jsonb_build_object('setup_id',p_setup,'setup_intent_id',p_setup_intent_id);
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.set_recurring_pm(p_tenant uuid, p_group uuid, p_setup uuid, p_pm_id text, p_card jsonb, p_rev integer, p_key text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_donor uuid;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant, NULL);
  IF v_ctx.role IS DISTINCT FROM 'donor' THEN
    RAISE EXCEPTION 'Donor assignment required' USING ERRCODE='42501';
  END IF;
  v_donor := private.recurring_donor(p_tenant, v_ctx.actor_id, v_ctx.assignment_id);
  IF v_donor IS NULL THEN
    RAISE EXCEPTION 'Unknown gift' USING ERRCODE='P0002';
  END IF;
  RETURN private.queue_recurring_change(p_tenant,v_ctx.actor_id,v_donor,p_group,p_rev,p_key,
    'set_payment_method',jsonb_build_object('setup_id',p_setup,'setup_intent_id',p_card->>'setup_intent_id','pm_id',p_pm_id,'card',p_card-'setup_intent_id'));
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.cancel_recurring(p_tenant uuid, p_group uuid, p_rev integer, p_key text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_donor uuid;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant, NULL);
  IF v_ctx.role IS DISTINCT FROM 'donor' THEN
    RAISE EXCEPTION 'Donor assignment required' USING ERRCODE='42501';
  END IF;
  v_donor := private.recurring_donor(p_tenant, v_ctx.actor_id, v_ctx.assignment_id);
  IF v_donor IS NULL THEN
    RAISE EXCEPTION 'Unknown gift' USING ERRCODE='P0002';
  END IF;
  RETURN private.queue_recurring_change(p_tenant,v_ctx.actor_id,v_donor,p_group,p_rev,p_key,
    'cancel_subscription','{}'::jsonb);
END;
$$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

UPDATE public.field_policies
   SET visible = true
 WHERE tenant_id IS NULL
   AND surface = 'donor'
   AND (record_type, field_key) IN (('recurring_groups', 'commitment_status'), ('recurring_groups', 'commitment_revision'), ('recurring_invoices', 'invoice_status'));
COMMIT;
