-- LOCK-REVIEWED: issue=AL-2671 The DO blocks replace two functions whose text reads public.posted_gifts and its lines. The blocks themselves read and lock no table.
-- AL-2671 (foundation review, R74): change requests on a posted gift that an
-- approver could only refuse.
--
-- 1. tenant_guard.read_contribution_change_approvals adds "giftChanged" to each
--    request: true for a request that waits and was made on an earlier revision
--    of the gift than the present one. Approving it is refused ("Gift revision
--    changed.", 40001), so Mission Control offers only its refusal and says
--    that the gift changed.
-- 2. tenant_guard.request_contribution_change refuses a new amount correction
--    that lowers the gift below the money on hold (a refund on its way, an open
--    dispute). It asks private.dispute_cash_margin, as
--    private.write_posted_correction does when the correction is approved, and
--    answers 22023 with a sentence for staff. The sentence does not say why the
--    money is on hold. A hold can begin after a request was made, so the rule at
--    approval stays. A repeated request still answers the request it made.
--
-- Both functions keep their signature, result, owner, grants, security,
-- volatility and settings. They are changed in place from the definition in
-- force, and the file stops if that is not the one expected.
--
-- Either order with the application: the running release ignores the new key,
-- and shows the new sentence as it shows every other 22023. The new application
-- on the old database offers what it offered before.
--
-- Locks: catalog only. No table is read, rewritten or locked.
--
-- Recovery. This file runs in one transaction. A second run stops at its first
-- block ("Unexpected definition") and changes nothing. It has committed when
-- this read-only check is true:
-- Check begins
-- SELECT pg_catalog.strpos(pg_catalog.pg_get_functiondef(
--          'tenant_guard.read_contribution_change_approvals(uuid,uuid,boolean)'::regprocedure),
--          'giftChanged') > 0 AS committed;
-- Check ends
--
-- Down: the rollback_ file of the same name.

BEGIN;
SET LOCAL lock_timeout = '5s';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DO $patch$
DECLARE
  target CONSTANT regprocedure := 'tenant_guard.read_contribution_change_approvals(uuid,uuid,boolean)'::regprocedure;
  before CONSTANT text := $old$ AND 'contributions.approve_corrections'=ANY(v_caps))
    ORDER BY r.created_at DESC,r.id DESC)$old$;
  after CONSTANT text := $new$ AND 'contributions.approve_corrections'=ANY(v_caps),
    'giftChanged',r.status='decision_pending' AND r.expected_revision IS DISTINCT FROM private.posted_action_revision(v_ctx.tenant_id,v_gift.id)::text)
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
  before CONSTANT text := $old$    RAISE EXCEPTION 'Gift already voided.' USING ERRCODE='55000';
  END IF;
$old$;
  after CONSTANT text := $new$    RAISE EXCEPTION 'Gift already voided.' USING ERRCODE='55000';
  END IF;
  IF p_action='amount_correction'
     AND private.proposed_cents(p_proposal)<private.posted_gift_present_cents(v_ctx.tenant_id,p_gift_id)
     AND (SELECT private.dispute_cash_margin(g.tenant_id,g.donation_id,NULL,NULL,NULL,private.proposed_cents(p_proposal))
            FROM public.posted_gifts g WHERE g.tenant_id=v_ctx.tenant_id AND g.id=p_gift_id)<0 THEN
    RAISE EXCEPTION 'Some of this gift is on hold, so its amount cannot be lowered this far now. You can correct it when the hold ends.' USING ERRCODE='22023';
  END IF;
$new$;
  definition text := pg_catalog.pg_get_functiondef(target);
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, before)) <> 2
     OR pg_catalog.strpos(definition, after) <> 0 THEN
    RAISE EXCEPTION 'Unexpected definition of %', target;
  END IF;
  EXECUTE pg_catalog.replace(definition, before, after);
END
$patch$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

NOTIFY pgrst, 'reload schema';

COMMIT;
