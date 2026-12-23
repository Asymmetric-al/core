-- AL-2671 (foundation review FR-123): a donor's monthly gift to a worker's
-- fund is named by the worker's public name, never by the stored fund name.
--
-- private.recurring_donor_page builds the monthly gifts that
-- public.donor_recurring_commitments and
-- public.donor_live_recurring_commitments return to a signed-in donor. A
-- line to a fund was labelled with public.funds.name, also when the fund
-- belongs to a worker. Staff type that name, so a restricted or high-risk
-- worker's name in it reached the donor. public.donor_fund_label, which the
-- donor's gift list uses, names a worker's fund by the worker's public name,
-- and 'Missionary support' for a worker marked do-not-publish or without a
-- public name (D-411, plan WP5 "one name projection").
--
-- A line to a worker's fund now follows that rule. The page runs as
-- tenant_guard, which may not execute public.donor_fund_label, nor read a
-- whole funds row, so the rule is applied here through
-- private.worker_public_name_in_tenant, the projection the page already uses
-- for a line to a worker and which checks the entered tenant. Giving the
-- guard public.worker_public_name instead would let it name a worker of any
-- tenant.
--
-- A fund without a worker keeps its own name. Every other column, the order,
-- the paging, the signature, owner, marks and grants are unchanged.
--
-- Locks: metadata only, on the one replaced function. No row is read or
-- written. lock_timeout = '5s' stops rather than queue behind traffic.
--
-- Recovery. A second run does not fail: CREATE OR REPLACE FUNCTION writes the
-- same definition again and changes nothing else, so after a run lost between
-- its COMMIT and its ledger row a fresh dispatch is safe. This file has
-- committed when this read-only check is true (false, never an error, before
-- it has):
--   SELECT position('f.missionary_id IS NOT NULL' IN pg_catalog.pg_get_functiondef(
--            'private.recurring_donor_page(uuid,uuid,integer,uuid,boolean)'::regprocedure)) > 0
--     AS committed;
-- To repair the ledger instead, follow docs/ops/release-job.md, "If the
-- migration committed but its ledger row is missing", with this check and
-- this file's version, 20270322010000.
--
-- Down: rollback_20270322010000_al2671_recurring_donor_fund_masking.sql
-- restores the definition in force before this file, as 20270313070000 wrote
-- it.

BEGIN;
SET LOCAL lock_timeout = '5s';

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
    'ctrl_state',CASE WHEN c.ctrl_state='quarantined' THEN 'quarantined'
                      WHEN b.status NOT IN ('active','restricted') OR c.livemode THEN 'control_lost'
                      ELSE c.ctrl_state END,
    'can_request_stop',NOT c.livemode AND g.commitment_status IN ('active','past_due')
      AND c.ctrl_state IN ('managed','control_lost') AND b.status IN ('active','restricted','disconnected')
      AND EXISTS (SELECT 1 FROM public.recurring_execution_legs leg
                   WHERE leg.tenant_id=p_tenant AND leg.cohort_id=c.id AND leg.is_current AND leg.sub_id IS NOT NULL),
    'can_edit',b.status='active' AND NOT c.livemode AND c.ctrl_state='managed' AND g.commitment_status IN ('active','past_due'),
    'currency',g.currency,'cover_fees',g.cover_fees,'amount_cents',lines.total,'lines',lines.items,
    'giving_tz',e.giving_tz,'anchor_date',e.anchor_date,
    'next_date',skips.facts->'next_date','following_date',skips.facts->'following_date',
    'skip',skips.facts->'skip','skipped_dates',skips.facts->'skipped_dates',
    'can_skip',b.status='active' AND NOT c.livemode AND c.ctrl_state='managed' AND g.commitment_status IN ('active','past_due')
      AND skips.facts->>'next_date' IS NOT NULL
      AND coalesce(skips.facts#>>'{skip,state}','failed')='failed'
      AND private.share_lock_tenant(p_tenant)='active',
    'invoice_status',(SELECT i.invoice_status FROM public.recurring_invoices i WHERE i.tenant_id=p_tenant AND i.group_id=g.id
        ORDER BY (i.invoice_status='payment_failed') DESC,i.period_start DESC NULLS LAST,i.created_at DESC,i.id LIMIT 1),
    'card_change',card.outcome,
    'pm_brand',c.pm_brand,'pm_last4',c.pm_last4,'pm_exp_month',c.pm_exp_month,'pm_exp_year',c.pm_exp_year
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
      ELSE 'pending' END AS outcome
      FROM public.recurring_provider_ops o
     WHERE o.tenant_id=p_tenant AND o.group_id=g.id AND o.cohort_id=c.id
       AND o.request_kind='set_payment_method'
     ORDER BY o.cohort_seq DESC LIMIT 1
  ) card ON true
  CROSS JOIN LATERAL (
    SELECT private.recurring_skip_facts(p_tenant,c.id,
      CASE WHEN g.commitment_status IN ('active','past_due') THEN private.recurring_next_date(p_tenant,c.id) END) AS facts
  ) skips
  JOIN LATERAL (
    SELECT giving_tz,anchor_date FROM public.recurring_schedule_epochs
    WHERE tenant_id=p_tenant AND cohort_id=c.id ORDER BY epoch_num DESC LIMIT 1
  ) e ON true
  JOIN LATERAL (
    SELECT sum(t.amount_cents) AS total,jsonb_agg(jsonb_build_object(
      'line_id',l.id,'amount_cents',t.amount_cents,'is_fee_cover',l.is_fee_cover,
      'label',CASE WHEN l.is_fee_cover THEN 'Processing fees'
                   WHEN f.missionary_id IS NOT NULL THEN coalesce((
                     SELECT nullif(private.worker_public_name_in_tenant(p_tenant,m.id),'')
                     FROM public.missionaries m
                     JOIN public.parties party ON (party.tenant_id,party.id)=(m.tenant_id,m.party_id)
                     WHERE m.tenant_id=p_tenant AND m.id=f.missionary_id AND NOT party.do_not_publish),'Missionary support')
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
