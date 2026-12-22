-- AL-3339 / ISM-29. A monthly gift attributed by an email match shows its
-- linked donor an unverified gift they can stop, and nothing more
-- (target architecture, WP12: "A gift attributed by an email match", and its
-- acceptance line). Until now such a gift was hidden from the donor and its
-- stop was refused.
--
-- 1. private.lock_recurring_cohort admits a group whose needs_proof is set
--    only for a stop (p_stop). Every other donor command still finds no
--    such gift (P0002). The tenant, the linked donor and the binding and
--    control checks are unchanged, so a stop on a disconnected account is
--    still recorded and parked, never sent.
-- 2. private.recurring_donor_page lists such a gift with only its id,
--    status, revision, control state, whether a stop can be requested,
--    whether a stop failed, and unverified = true. No amount, line, date,
--    invoice or card detail appears.
--
-- needs_proof itself is unchanged: a stop does not prove the gift. Clearing
-- it needs the one-time mailbox code, which is not built yet.
-- Both functions keep their signatures, owner, attributes and grants.
-- Locks: none on a table; CREATE OR REPLACE of two private functions.
--
-- Read-only check:
-- Check begins
-- SELECT pg_catalog.strpos(pg_catalog.pg_get_functiondef(
--          'private.lock_recurring_cohort(uuid,uuid,uuid,boolean)'::regprocedure),
--          '(p_stop OR NOT g.needs_proof)') > 0
--    AND pg_catalog.strpos(pg_catalog.pg_get_functiondef(
--          'private.recurring_donor_page(uuid,uuid,integer,uuid,boolean)'::regprocedure),
--          '''unverified'',true') > 0;
-- Check ends
-- Expected: true.
--
-- Down: rollback_20270255020000_al3339_unverified_monthly_stop.sql restores
-- both earlier bodies, hiding gifts awaiting proof again. A stop recorded
-- meanwhile stays recorded.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION private.lock_recurring_cohort(p_tenant uuid, p_donor uuid, p_group uuid, p_stop boolean DEFAULT false)
RETURNS public.recurring_cohorts LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  c public.recurring_cohorts;
  v_binding text;
BEGIN
  -- A gift awaiting proof admits its linked donor's stop and nothing else.
  SELECT b.status INTO STRICT v_binding
    FROM public.payment_account_bindings b
    JOIN public.recurring_groups g ON g.tenant_id=b.tenant_id AND g.binding_id=b.id
    WHERE g.tenant_id=p_tenant AND g.id=p_group AND g.donor_id=p_donor AND (p_stop OR NOT g.needs_proof)
    FOR SHARE OF b;
  SELECT c1.* INTO STRICT c FROM public.recurring_groups g
    JOIN public.recurring_cohorts c1 ON c1.tenant_id=g.tenant_id AND c1.group_id=g.id
      AND c1.binding_id=g.binding_id AND c1.provider_account_id=g.provider_account_id AND c1.livemode=g.livemode
    WHERE g.tenant_id=p_tenant AND g.id=p_group AND g.donor_id=p_donor AND (p_stop OR NOT g.needs_proof)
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

CREATE OR REPLACE FUNCTION private.recurring_donor_page(p_tenant uuid, p_donor uuid, p_limit integer, p_after uuid, p_after_current boolean)
RETURNS jsonb LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
  WITH visible AS NOT MATERIALIZED (
    SELECT r.*,r.commitment_status IN ('active','past_due','stop_pending') AS current_gift
      FROM public.recurring_groups r
     WHERE r.tenant_id=p_tenant AND r.donor_id=p_donor
  )
  -- A gift awaiting proof answers only these keys: no amount, line, date,
  -- invoice or card, until a mailbox code proves the donor gave it.
  SELECT coalesce(jsonb_agg(CASE WHEN r.needs_proof THEN jsonb_build_object(
      'group_id',r.o->'group_id','status',r.o->'status','revision',r.o->'revision',
      'ctrl_state',r.o->'ctrl_state','unverified',true,
      'can_request_stop',r.o->'can_request_stop','stop_failed',r.o->'stop_failed')
    ELSE r.o END ORDER BY r.current_gift DESC,r.created_at DESC,r.id DESC),'[]'::jsonb)
  FROM (SELECT g.needs_proof,g.current_gift,g.created_at,g.id,jsonb_build_object(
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
  ) AS o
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
  ) lines ON lines.total IS NOT NULL) r;
$$;

COMMIT;
