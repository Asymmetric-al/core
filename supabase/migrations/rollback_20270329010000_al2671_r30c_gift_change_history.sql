-- Down for 20270329010000_al2671_r30c_gift_change_history.sql (AL-2671 / R30c).
--
-- Restores tenant_guard.read_contribution_change_approvals as 20270254010000
-- wrote it, drops the two private readers, and returns public.posted_gift_entries
-- to its earlier table grants. The table's grants are revoked and granted again
-- in their original order, so its recorded privileges match the earlier ones
-- exactly. No row is read or written.

BEGIN;
SET LOCAL lock_timeout = '5s';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.read_contribution_change_approvals(p_tenant_id uuid, p_gift_id uuid, p_by_donation boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_caps text[];
  v_gift record;
  v_requests jsonb;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id,'admin.gifts.manage');
  IF tenant_guard.request_assignment_id() IS NULL THEN
    RAISE EXCEPTION 'Active assignment required.' USING ERRCODE='42501';
  END IF;
  PERFORM tenant_guard.lock_live_assignment(v_ctx,'admin.gifts.manage');
  v_caps := authz.assignment_capabilities(v_ctx.assignment_id);
  IF NOT (v_caps && ARRAY['contributions.request_corrections','contributions.approve_corrections','contributions.apply_corrections','contributions.run_refunds']) THEN
    RAISE EXCEPTION 'Contribution request access required.' USING ERRCODE='42501';
  END IF;
  SELECT g.id,g.posting_kind,g.currency,g.legal_entity_id INTO v_gift FROM public.posted_gifts g WHERE g.tenant_id=v_ctx.tenant_id AND
    ((p_by_donation AND g.donation_id=p_gift_id) OR (NOT p_by_donation AND g.id=p_gift_id));
  IF NOT FOUND THEN RAISE EXCEPTION 'Posted gift not found.' USING ERRCODE='P0002'; END IF;
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id',r.id,'action',r.action_type,'proposal',r.payload,
    'reason',r.reason,'status',pg_catalog.substr(r.status,10),'decisionReason',r.decision_reason,
    'canDecide',r.status='decision_pending' AND r.requested_by_profile_id IS DISTINCT FROM v_ctx.actor_id AND 'contributions.approve_corrections'=ANY(v_caps))
    ORDER BY r.created_at DESC,r.id DESC),'[]'::jsonb) INTO v_requests
    FROM public.contribution_correction_requests r WHERE r.tenant_id=v_ctx.tenant_id AND r.posted_gift_id=v_gift.id
      AND (r.requested_by_profile_id=v_ctx.actor_id OR 'contributions.approve_corrections'=ANY(v_caps));
  RETURN pg_catalog.jsonb_build_object('giftId',v_gift.id,'currency',v_gift.currency,'imported',v_gift.posting_kind='import',
    'revision', private.posted_action_revision(v_ctx.tenant_id,v_gift.id),
    'lines', (SELECT coalesce(jsonb_agg(jsonb_build_object('id',l.id,'number',l.line_number) ORDER BY l.line_number),'[]'::jsonb)
      FROM public.posted_gift_lines l WHERE l.tenant_id=v_ctx.tenant_id AND l.posted_gift_id=v_gift.id AND NOT l.is_fee_cover),
    'directActions',(SELECT coalesce(jsonb_agg(a.action),'[]'::jsonb) FROM pg_catalog.unnest(ARRAY['amount_correction','designation_correction','fund_correction','anonymity_correction','imported_void','refund']) a(action)
      WHERE NOT private.posted_action_needs_approval(v_ctx.tenant_id,a.action)
        AND (a.action<>'imported_void' OR v_gift.posting_kind='import')
        AND CASE WHEN a.action='refund' THEN 'contributions.run_refunds'=ANY(v_caps) AND v_gift.posting_kind='online_intake'
          AND EXISTS(SELECT 1 FROM private.staff_refund_activation f WHERE f.tenant_id=v_ctx.tenant_id)
          ELSE 'contributions.apply_corrections'=ANY(v_caps) END),
    'funds', CASE WHEN v_caps && ARRAY['contributions.request_corrections','contributions.apply_corrections'] THEN (SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id',f.id,'name',f.name) ORDER BY f.name,f.id),'[]'::jsonb) FROM public.funds f WHERE f.tenant_id=v_ctx.tenant_id AND f.legal_entity_id=v_gift.legal_entity_id AND f.currency=v_gift.currency AND f.is_active AND f.public_visibility<>'hidden' AND NOT f.is_reserved_fee_cover) ELSE '[]'::jsonb END,
    'canRequest','contributions.request_corrections'=ANY(v_caps),
    'canRefund','contributions.run_refunds'=ANY(v_caps) AND v_gift.posting_kind='online_intake'
      AND EXISTS(SELECT 1 FROM private.staff_refund_activation f WHERE f.tenant_id=v_ctx.tenant_id),'requests',v_requests);
END $function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION IF EXISTS private.posted_gift_change_history(uuid, uuid);
DROP FUNCTION IF EXISTS private.posted_gift_is_corrected(uuid, uuid);

REVOKE ALL ON TABLE public.posted_gift_entries FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT ON TABLE public.posted_gift_entries TO authenticated;
GRANT SELECT ON TABLE public.posted_gift_entries TO service_role;
GRANT SELECT, INSERT ON TABLE public.posted_gift_entries TO tenant_guard;

SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
COMMIT;
