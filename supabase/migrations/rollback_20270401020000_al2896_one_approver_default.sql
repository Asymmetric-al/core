-- Rollback of 20270401020000_al2896_one_approver_default.sql (AL-2896).
-- Restores the previous rule in private.posted_action_needs_approval (an
-- organization with no saved policy asks for approval of every change, and
-- one_approver asks for none), its copy in
-- tenant_guard.request_contribution_change, the
-- tenant_guard.set_contribution_approval_policy that takes no lock on the
-- organization, the separation_of_duties column default and the
-- no_approval_required policy of a newly provisioned organization. No row is
-- changed: a policy saved while the migration was applied keeps its mode.
BEGIN;
SET LOCAL lock_timeout='5s';

DO $patch$
DECLARE
  routine constant regprocedure := 'platform.provision_tenant(text,text,text,text,text,text,text)'::regprocedure;
  before_text constant text := $old$  VALUES (v_tenant, 'one_approver');$old$;
  after_text constant text := $new$  VALUES (v_tenant, 'no_approval_required');$new$;
  definition constant text := pg_catalog.pg_get_functiondef(routine);
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(definition,before_text),1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of %',routine;
  END IF;
  EXECUTE pg_catalog.replace(definition,before_text,after_text);
END $patch$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DO $patch$
DECLARE
  routine constant regprocedure := 'tenant_guard.request_contribution_change(uuid,uuid,text,jsonb,text,boolean,uuid,boolean)'::regprocedure;
  before_text constant text := $old$    v_required := private.posted_action_needs_approval(v_ctx.tenant_id,p_action);
    RETURN pg_catalog.jsonb_build_object('status',CASE WHEN v_required THEN$old$;
  after_text constant text := $new$    SELECT p_action=ANY(p.stronger_approval_categories) OR
      (p.ownership_mode='separation_of_duties' AND NOT p_action=ANY(p.suppressed_gates))
      INTO v_required FROM public.contribution_approval_policies p WHERE p.tenant_id=v_ctx.tenant_id FOR SHARE;
    RETURN pg_catalog.jsonb_build_object('status',CASE WHEN COALESCE(v_required,true) THEN$new$;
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
  before_text constant text := $old$  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_ctx.tenant_id::text,2896));
  INSERT INTO public.contribution_approval_policies(tenant_id,ownership_mode,stronger_approval_categories,suppressed_gates,updated_by)$old$;
  after_text constant text := $new$  INSERT INTO public.contribution_approval_policies(tenant_id,ownership_mode,stronger_approval_categories,suppressed_gates,updated_by)$new$;
  definition constant text := pg_catalog.pg_get_functiondef(routine);
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(definition,before_text),1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of %',routine;
  END IF;
  EXECUTE pg_catalog.replace(definition,before_text,after_text);
END $patch$;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE FUNCTION private.posted_action_needs_approval(p_tenant uuid,p_action text)
RETURNS boolean LANGUAGE sql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
 SELECT coalesce((SELECT p_action=ANY(p.stronger_approval_categories) OR
   (p.ownership_mode='separation_of_duties' AND NOT p_action=ANY(p.suppressed_gates))
   FROM public.contribution_approval_policies p WHERE p.tenant_id=p_tenant FOR SHARE),true)
$$;
REVOKE ALL ON FUNCTION private.posted_action_needs_approval(uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.posted_action_needs_approval(uuid,text) TO tenant_guard;

ALTER TABLE public.contribution_approval_policies ALTER COLUMN ownership_mode SET DEFAULT 'separation_of_duties';
COMMIT;
