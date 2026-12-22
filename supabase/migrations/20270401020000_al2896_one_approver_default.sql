-- EXPAND-EXCEPTION: replaces private.posted_action_needs_approval in place, patches one statement of tenant_guard.request_contribution_change and one literal of platform.provision_tenant, and adds one lock to tenant_guard.set_contribution_approval_policy, keeping every signature, owner, mark and grant the running release calls; the one REVOKE removes only this transaction's temporary CREATE grant on the tenant_guard schema. issue=AL-2896
-- AL-2896: one approver is the approval policy of an organization that has
-- chosen none.
--
-- ADR-0245 and openspec/contracts/contribution-operations.md: under
-- one_approver a member of staff who holds contributions.approve_corrections
-- acts directly, and everyone else sends a request.
--
-- 1. private.posted_action_needs_approval is the one place the database
--    decides. With no saved policy it answers as one_approver. Under
--    one_approver it asks for approval unless the selected assignment holds
--    contributions.approve_corrections. The order of the rule is that of
--    correctionRequiresApproval in packages/api: a donor relink is never sent
--    for approval (D-18), a stronger category always is, a suppressed gate is
--    not, then the ownership mode decides. It asks for approval whenever it
--    cannot decide: no action, no selected assignment, or a tenant that is not
--    the one this transaction entered, whose policy row is not visible.
-- 2. tenant_guard.request_contribution_change asks that function instead of
--    repeating the rule. Only that statement changes, on the definition that is
--    installed; the migration stops if it does not find it exactly once.
-- 3. A stricter policy governs work that has not committed. An organization
--    with no saved policy has no row to lock, so the rule takes a shared lock
--    on the organization before it reads the policy, and
--    tenant_guard.set_contribution_approval_policy takes the exclusive one
--    before it saves. Both are held to the end of the transaction: a policy
--    waits for the direct changes that already started, and a change that
--    starts later waits for the policy and follows it. Key 2896 is used for
--    nothing else. The large-gift threshold and automatic posting commands need
--    no lock, because the row they create gives the same answer as no row. Only
--    the lock is added to the installed definition, checked as in 2.
-- 4. contribution_approval_policies.ownership_mode defaults to one_approver, so
--    saving the large-gift threshold or automatic posting for an organization
--    that chose no policy does not choose separation of duties for it.
-- 5. platform.provision_tenant saves one_approver for a new organization.
--
-- No row is changed: a policy an organization already has stays as it is.
-- Pending requests stay pending; nothing here runs one. The reason, the
-- confirmation and the audit row of each command are as they were.
--
-- Recovery probe: SELECT prosrc LIKE '%one_approver%' FROM pg_proc WHERE oid =
-- 'private.posted_action_needs_approval(uuid,text)'::regprocedure is true once
-- this has run. The file is one transaction and can be run again only after its
-- rollback.
-- Down: rollback_20270401020000_al2896_one_approver_default.sql.
BEGIN;
SET LOCAL lock_timeout='5s';

CREATE OR REPLACE FUNCTION private.posted_action_needs_approval(p_tenant uuid,p_action text)
RETURNS boolean LANGUAGE sql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
 SELECT pg_catalog.pg_advisory_xact_lock_shared(pg_catalog.hashtextextended(p_tenant::text,2896));
 SELECT coalesce(CASE
   WHEN p_action IS NULL OR p_tenant IS DISTINCT FROM tenant_guard.current_tenant_id() THEN true
   WHEN p_action='donor_relink' THEN false
   WHEN p_action=ANY(p.stronger_approval_categories) THEN true
   WHEN p_action=ANY(p.suppressed_gates) THEN false
   ELSE CASE coalesce(p.ownership_mode,'one_approver')
     WHEN 'no_approval_required' THEN false
     WHEN 'one_approver' THEN NOT 'contributions.approve_corrections'=ANY(authz.assignment_capabilities(tenant_guard.request_assignment_id()))
     ELSE true END
   END,true)
 FROM (VALUES (true)) one(present)
 LEFT JOIN LATERAL (SELECT c.ownership_mode,c.stronger_approval_categories,c.suppressed_gates
   FROM public.contribution_approval_policies c WHERE c.tenant_id=p_tenant FOR SHARE) p ON true
$$;
REVOKE ALL ON FUNCTION private.posted_action_needs_approval(uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.posted_action_needs_approval(uuid,text) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DO $patch$
DECLARE
  routine constant regprocedure := 'tenant_guard.request_contribution_change(uuid,uuid,text,jsonb,text,boolean,uuid,boolean)'::regprocedure;
  before_text constant text := $old$    SELECT p_action=ANY(p.stronger_approval_categories) OR
      (p.ownership_mode='separation_of_duties' AND NOT p_action=ANY(p.suppressed_gates))
      INTO v_required FROM public.contribution_approval_policies p WHERE p.tenant_id=v_ctx.tenant_id FOR SHARE;
    RETURN pg_catalog.jsonb_build_object('status',CASE WHEN COALESCE(v_required,true) THEN$old$;
  after_text constant text := $new$    v_required := private.posted_action_needs_approval(v_ctx.tenant_id,p_action);
    RETURN pg_catalog.jsonb_build_object('status',CASE WHEN v_required THEN$new$;
  definition constant text := pg_catalog.pg_get_functiondef(routine);
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(definition,before_text),1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of %',routine;
  END IF;
  EXECUTE pg_catalog.replace(definition,before_text,after_text);
END $patch$;
DO $patch$
DECLARE
  routine constant regprocedure := 'tenant_guard.set_contribution_approval_policy(uuid,text,text[],text[],text,boolean)'::regprocedure;
  before_text constant text := $old$  INSERT INTO public.contribution_approval_policies(tenant_id,ownership_mode,stronger_approval_categories,suppressed_gates,updated_by)$old$;
  after_text constant text := $new$  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_ctx.tenant_id::text,2896));
  INSERT INTO public.contribution_approval_policies(tenant_id,ownership_mode,stronger_approval_categories,suppressed_gates,updated_by)$new$;
  definition constant text := pg_catalog.pg_get_functiondef(routine);
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(definition,before_text),1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of %',routine;
  END IF;
  EXECUTE pg_catalog.replace(definition,before_text,after_text);
END $patch$;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DO $patch$
DECLARE
  routine constant regprocedure := 'platform.provision_tenant(text,text,text,text,text,text,text)'::regprocedure;
  before_text constant text := $old$  VALUES (v_tenant, 'no_approval_required');$old$;
  after_text constant text := $new$  VALUES (v_tenant, 'one_approver');$new$;
  definition constant text := pg_catalog.pg_get_functiondef(routine);
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(definition,before_text),1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of %',routine;
  END IF;
  EXECUTE pg_catalog.replace(definition,before_text,after_text);
END $patch$;

ALTER TABLE public.contribution_approval_policies ALTER COLUMN ownership_mode SET DEFAULT 'one_approver';
COMMIT;
