-- EXPAND-EXCEPTION: Replaces tenant_guard.read_contribution_change_approvals in place with the same signature, marks, owner and grants and every existing key of its answer. The SELECT revoke on public.posted_gift_entries is followed in this transaction by a grant of every column the running release reads: no app, package, view or caller-rights function reads the other three (entry_reason, actor_user_id, actor_assignment_id). The final REVOKE removes only this transaction's temporary CREATE grant on the tenant_guard schema. issue=AL-2671
-- AL-2671 / R30c: return a posted gift's change history through
-- read_contribution_change_approvals, and align posted_gift_entries column
-- privileges with posted_gift_successors finance/administrator access.
--
-- 1. private.posted_gift_change_history(tenant, gift) answers
--    {history, historyTruncated}: one item for each correction
--    (posted_gift_successors, with its amount from posted_gift_entries) and one
--    for each other movement of money, such as a refund, dispute or
--    reinstatement the payment provider reported, newest first, at most 100.
--    It answers NULL unless the request's own assignment is finance or a tenant
--    administrator of that tenant, the rule the posted_gift_successors policy
--    uses.
--    A correction's entry has the source_key '<successor id>' (older entries)
--    or '<successor id>:<line id>'; the part before ':' names the successor in
--    both, whatever the entry's kind. A refund's or dispute's is
--    '<source>/<line id>'. An entry that names no successor is its own item, so
--    the items add up to the gift's current amount.
--    Items follow entry_number, the order the ledger wrote them in, because an
--    entry is stamped with its transaction's start and a correction with the
--    clock.
--    A fund or designation tied to a worker goes through
--    private.safe_receipt_designation, so a restricted worker appears only
--    under the public name. The author's name needs a membership in the tenant,
--    as in public.support_member_names. Items carry no donor, user, assignment,
--    source key or provider reference.
-- 2. private.posted_gift_is_corrected(tenant, gift) answers only whether any
--    correction exists.
-- 3. tenant_guard.read_contribution_change_approvals adds four keys to its
--    answer: history, historyTruncated, corrected and originalAmountCents.
--    Every other key and every check is unchanged.
-- 4. authenticated selects public.posted_gift_entries by column.
--
-- Locks: catalog rows only, for the functions and the table's grants. No table
-- row is read or written. lock_timeout = '5s' stops rather than queue behind
-- traffic.
--
-- Recovery. If the connection is lost, run:
--   SELECT to_regprocedure('private.posted_gift_change_history(uuid,uuid)') IS NOT NULL
--      AND position('posted_gift_change_history' in pg_catalog.pg_get_functiondef(
--            'tenant_guard.read_contribution_change_approvals(uuid,uuid,boolean)'::regprocedure)) > 0
--      AND NOT has_column_privilege('authenticated','public.posted_gift_entries','entry_reason','SELECT')
--      AS committed;
-- false: nothing was applied, run the file again. true: it committed; running
-- it again changes nothing.
--
-- Down: rollback_20270329010000_al2671_r30c_gift_change_history.sql

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION private.posted_gift_is_corrected(p_tenant uuid, p_gift uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT EXISTS (SELECT 1 FROM public.posted_gift_successors s
    WHERE s.tenant_id=p_tenant AND p_tenant=authz.request_tenant_id() AND s.posted_gift_id=p_gift)
$function$;

CREATE OR REPLACE FUNCTION private.posted_gift_change_history(p_tenant uuid, p_gift uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_answer jsonb;
BEGIN
  IF (p_tenant=authz.request_tenant_id() AND authz.staff_read()
      AND (authz.assignment_is('staff',ARRAY['finance']::authz.staff_role[]) OR authz.assignment_is_tenant_admin())) IS NOT TRUE THEN
    RETURN NULL;
  END IF;
  WITH entries AS (
    SELECT e.id,e.entry_kind,e.amount_delta_cents,e.created_at,e.entry_number,
           pg_catalog.split_part(e.source_key,':',1) AS successor_id,pg_catalog.split_part(e.source_key,'/',1) AS source
      FROM public.posted_gift_entries e WHERE e.tenant_id=p_tenant AND e.posted_gift_id=p_gift
  ), corrected AS (
    SELECT e.successor_id,pg_catalog.sum(e.amount_delta_cents) AS cents,pg_catalog.min(e.entry_number) AS entry_number FROM entries e GROUP BY e.successor_id
  ), changes AS (
    SELECT s.id,s.created_at AS at,s.revision,s.action AS kind,
           CASE WHEN s.action IN ('amount_correction','imported_void') THEN COALESCE(c.cents,0) END AS cents,
           s.posted_gift_line_id AS line_id,s.previous_fund_id,s.fund_id,s.designation,s.is_anonymous,s.reason,s.actor_user_id,c.entry_number
      FROM public.posted_gift_successors s LEFT JOIN corrected c ON c.successor_id=s.id::text
     WHERE s.tenant_id=p_tenant AND s.posted_gift_id=p_gift
    UNION ALL
    SELECT (pg_catalog.array_agg(e.id ORDER BY e.id))[1],pg_catalog.min(e.created_at),NULL,e.entry_kind,
           pg_catalog.sum(e.amount_delta_cents),NULL,NULL,NULL,NULL,NULL,NULL,NULL,pg_catalog.min(e.entry_number)
      FROM entries e
     WHERE NOT EXISTS (SELECT 1 FROM public.posted_gift_successors s
       WHERE s.tenant_id=p_tenant AND s.posted_gift_id=p_gift AND s.id::text=e.successor_id)
     GROUP BY e.entry_kind,e.source
  ), placed AS (
    SELECT c.*,CASE WHEN c.entry_number IS NULL THEN c.at
             ELSE pg_catalog.max(c.at) OVER (PARTITION BY c.entry_number IS NULL ORDER BY c.entry_number) END AS placed_at
      FROM changes c
  ), newest AS (
    SELECT c.*,pg_catalog.row_number() OVER (ORDER BY c.placed_at DESC,c.entry_number DESC NULLS LAST,c.revision DESC NULLS LAST,c.id DESC) AS place
      FROM placed c ORDER BY place LIMIT 101
  ), line_workers AS (
    SELECT l.id AS line_id,l.missionary_id AS worker_id FROM public.posted_gift_lines l
     WHERE l.tenant_id=p_tenant AND l.posted_gift_id=p_gift AND l.missionary_id IS NOT NULL
    UNION
    SELECT l.id,f.missionary_id FROM public.posted_gift_lines l
      JOIN public.funds f ON f.tenant_id=l.tenant_id AND f.id=l.fund_id AND f.missionary_id IS NOT NULL
     WHERE l.tenant_id=p_tenant AND l.posted_gift_id=p_gift
    UNION
    SELECT s.posted_gift_line_id,f.missionary_id FROM public.posted_gift_successors s
      JOIN public.funds f ON f.tenant_id=s.tenant_id AND f.id IN (s.fund_id,s.previous_fund_id) AND f.missionary_id IS NOT NULL
     WHERE s.tenant_id=p_tenant AND s.posted_gift_id=p_gift
  ), items AS (
    SELECT n.place,pg_catalog.jsonb_build_object('id',n.id,'at',n.at,'kind',n.kind,'deltaCents',n.cents,
      'lineNumber',l.line_number,
      'fromFund',CASE WHEN n.kind<>'fund_correction' THEN NULL
        WHEN was.id IS NULL THEN private.worker_public_name_for(p_tenant,l.missionary_id)
        WHEN was.missionary_id IS NULL THEN was.name
        ELSE private.safe_receipt_designation(p_tenant,was.missionary_id,was.name) END,
      'toFund',CASE WHEN became.missionary_id IS NULL THEN became.name
        ELSE private.safe_receipt_designation(p_tenant,became.missionary_id,became.name) END,
      'designation',CASE WHEN hidden.found THEN hidden.name ELSE n.designation END,
      'anonymous',n.is_anonymous,'reason',n.reason,
      'author',(SELECT NULLIF(pg_catalog.btrim(pg_catalog.concat_ws(' ',p.first_name,p.last_name)),'') FROM public.profiles p
        WHERE p.user_id=n.actor_user_id
          AND EXISTS (SELECT 1 FROM authz.memberships m WHERE m.user_id=p.user_id AND m.tenant_id=p_tenant))) AS item
      FROM newest n
      LEFT JOIN public.posted_gift_lines l ON l.tenant_id=p_tenant AND l.id=n.line_id
      LEFT JOIN public.funds was ON was.tenant_id=p_tenant AND was.id=n.previous_fund_id
      LEFT JOIN public.funds became ON became.tenant_id=p_tenant AND became.id=n.fund_id
      LEFT JOIN LATERAL (
        SELECT true AS found,private.safe_receipt_designation(p_tenant,w.worker_id,n.designation) AS name
          FROM line_workers w WHERE w.line_id=n.line_id
           AND private.safe_receipt_designation(p_tenant,w.worker_id,n.designation) IS DISTINCT FROM n.designation
         ORDER BY w.worker_id LIMIT 1
      ) hidden ON n.designation IS NOT NULL
     WHERE n.place<=100
  )
  SELECT pg_catalog.jsonb_build_object(
    'history',COALESCE((SELECT pg_catalog.jsonb_agg(i.item ORDER BY i.place) FROM items i),'[]'::jsonb),
    'historyTruncated',(SELECT pg_catalog.count(*)>100 FROM newest)) INTO v_answer;
  RETURN v_answer;
END $function$;

ALTER FUNCTION private.posted_gift_is_corrected(uuid, uuid) OWNER TO postgres;
ALTER FUNCTION private.posted_gift_change_history(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.posted_gift_is_corrected(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.posted_gift_change_history(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.posted_gift_is_corrected(uuid, uuid) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.posted_gift_change_history(uuid, uuid) TO tenant_guard;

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
  SELECT g.id,g.posting_kind,g.currency,g.legal_entity_id,g.amount INTO v_gift FROM public.posted_gifts g WHERE g.tenant_id=v_ctx.tenant_id AND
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
      AND EXISTS(SELECT 1 FROM private.staff_refund_activation f WHERE f.tenant_id=v_ctx.tenant_id),'requests',v_requests,
    'corrected',private.posted_gift_is_corrected(v_ctx.tenant_id,v_gift.id),'originalAmountCents',v_gift.amount)
    || COALESCE(private.posted_gift_change_history(v_ctx.tenant_id,v_gift.id),
      pg_catalog.jsonb_build_object('history',NULL,'historyTruncated',NULL));
END $function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

REVOKE SELECT ON TABLE public.posted_gift_entries FROM authenticated;
GRANT SELECT (
  id, tenant_id, posted_gift_id, posted_gift_line_id, legal_entity_id, currency, entry_kind,
  amount_delta_cents, source_key, effective_at, created_at, entry_number
) ON TABLE public.posted_gift_entries TO authenticated;

SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
COMMIT;
