-- Rollback of 20270357365800_al2671_r74_correction_requests.sql: puts
-- tenant_guard.read_contribution_change_approvals and
-- tenant_guard.request_contribution_change back as they were before it.
--
-- Roll it back in either order with the application. Without "giftChanged" the
-- application offers both decisions on every waiting request, and approving one
-- that was made before the gift changed is refused, as before.

BEGIN;
SET LOCAL lock_timeout = '5s';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DO $patch$
DECLARE
  target CONSTANT regprocedure := 'tenant_guard.read_contribution_change_approvals(uuid,uuid,boolean)'::regprocedure;
  before CONSTANT text := $old$ AND 'contributions.approve_corrections'=ANY(v_caps),
    'giftChanged',r.status='decision_pending' AND r.expected_revision IS DISTINCT FROM private.posted_action_revision(v_ctx.tenant_id,v_gift.id)::text)
    ORDER BY r.created_at DESC,r.id DESC)$old$;
  after CONSTANT text := $new$ AND 'contributions.approve_corrections'=ANY(v_caps))
    ORDER BY r.created_at DESC,r.id DESC)$new$;
  definition text := pg_catalog.pg_get_functiondef(target);
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, before)) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of %', target;
  END IF;
  EXECUTE pg_catalog.replace(definition, before, after);
END
$patch$;

DO $patch$
DECLARE
  target CONSTANT regprocedure := 'tenant_guard.request_contribution_change(uuid,uuid,text,jsonb,text,boolean,uuid,boolean)'::regprocedure;
  before CONSTANT text := $old$  IF p_action='amount_correction'
     AND private.proposed_cents(p_proposal)<private.posted_gift_present_cents(v_ctx.tenant_id,p_gift_id)
     AND (SELECT private.dispute_cash_margin(g.tenant_id,g.donation_id,NULL,NULL,NULL,private.proposed_cents(p_proposal))
            FROM public.posted_gifts g WHERE g.tenant_id=v_ctx.tenant_id AND g.id=p_gift_id)<0 THEN
    RAISE EXCEPTION 'Some of this gift is on hold, so its amount cannot be lowered this far now. You can correct it when the hold ends.' USING ERRCODE='22023';
  END IF;
$old$;
  definition text := pg_catalog.pg_get_functiondef(target);
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, before)) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of %', target;
  END IF;
  EXECUTE pg_catalog.replace(definition, before, '');
END
$patch$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

NOTIFY pgrst, 'reload schema';

COMMIT;
