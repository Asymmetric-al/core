-- AL-2687 (WP14; Phase 10 PRD A10): a worker's protection is never lowered
-- without the worker's recorded agreement.
--
-- tenant_guard.lift_worker_restriction, replaced with the same signature, owner
-- and grants. It now refuses to lower a level, or to end the do-not-publish
-- that a country hold set, unless lower_worker_protection recorded the
-- agreement in the same transaction. The hold is worker_countries.hold_level,
-- not an open review, so a new country or policy does not end it. Ending any other do-not-publish and
-- confirming the same level work as before.
--
-- The running release calls this command to lower a level. Until its page asks
-- for the agreement, staff get a refusal there (55000, WORKER_CONSENT_REQUIRED)
-- and the worker stays protected. Ship it with the page that calls
-- lower_worker_protection.
--
-- Recovery. The file is one transaction. A second run stops at its first check
-- and changes nothing. This file has committed when this read-only check is true:
-- Check begins
-- SELECT pg_catalog.strpos(p.prosrc, 'worker_lowering_consents') > 0 AS committed
--   FROM pg_catalog.pg_proc AS p
--  WHERE p.oid = pg_catalog.to_regprocedure('tenant_guard.lift_worker_restriction(uuid,uuid,text,boolean,text)');
-- Check ends
-- Then follow the steps of docs/ops/release-job.md, "If the migration
-- committed but its ledger row is missing", with this check and this file's
-- version in place of the section's own.
--
-- Down: the rollback_ file of the same name.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $check$
BEGIN
  IF (SELECT pg_catalog.md5(p.prosrc)
        FROM pg_catalog.pg_proc AS p
       WHERE p.oid = pg_catalog.to_regprocedure('tenant_guard.lift_worker_restriction(uuid,uuid,text,boolean,text)')) IS DISTINCT FROM '2676a80e468710160d7733ddef99899f' THEN
    RAISE EXCEPTION 'Unexpected definition of tenant_guard.lift_worker_restriction(uuid,uuid,text,boolean,text)';
  END IF;
END
$check$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.lift_worker_restriction(p_tenant_id uuid, p_party_id uuid, p_security_level text, p_clear_do_not_publish boolean, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_request_tenant_id UUID;
  v_tenant_status TEXT;
  v_assignment RECORD;
  v_assignment_found BOOLEAN;
  v_reason TEXT;
  v_party RECORD;
  v_levels TEXT[];
  v_after RECORD;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'safety.restrict_publication');

  BEGIN
    v_request_tenant_id := authz.request_tenant_id();
  EXCEPTION WHEN invalid_text_representation THEN
    v_request_tenant_id := NULL;
  END;
  IF v_request_tenant_id IS NULL OR v_request_tenant_id IS DISTINCT FROM v_ctx.tenant_id THEN
    RAISE EXCEPTION 'tenant_guard: request tenant scope is required and must match command tenant'
      USING ERRCODE = '42501';
  END IF;

  v_tenant_status := private.share_lock_tenant(v_ctx.tenant_id);
  SELECT m.user_id, m.tenant_id, m.is_active, m.revoked_at
    INTO v_assignment
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = v_ctx.assignment_id
     FOR SHARE;
  v_assignment_found := FOUND;
  IF (v_tenant_status = 'active') IS NOT TRUE
     OR (
       v_assignment_found
       AND v_assignment.user_id = v_ctx.actor_id
       AND v_assignment.tenant_id = v_ctx.tenant_id
       AND v_assignment.is_active
       AND v_assignment.revoked_at IS NULL
     ) IS NOT TRUE
     OR ('safety.restrict_publication' = ANY (authz.assignment_capabilities(v_ctx.assignment_id))) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: the caller no longer holds the authority this command requires'
      USING ERRCODE = '42501';
  END IF;

  v_reason := private.normalize_safety_text(p_reason);
  IF v_reason IS NULL THEN
    RAISE EXCEPTION 'A reason is required' USING ERRCODE = '22023';
  END IF;
  v_levels := ARRAY['standard', 'sensitive', 'restricted', 'high_risk'];
  IF p_security_level IS NOT NULL AND NOT (p_security_level = ANY (v_levels)) THEN
    RAISE EXCEPTION 'Unknown security level' USING ERRCODE = '22023';
  END IF;
  IF p_security_level IS NULL AND p_clear_do_not_publish IS NOT TRUE THEN
    RAISE EXCEPTION 'Nothing to change' USING ERRCODE = '22023';
  END IF;

  SELECT p.id, p.security_level, p.security_level_source, p.do_not_publish
    INTO v_party
    FROM public.parties AS p
   WHERE p.id = p_party_id
     AND p.tenant_id = v_ctx.tenant_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No Party with that id in this organization' USING ERRCODE = 'P0002';
  END IF;
  IF p_security_level IS NOT NULL
     AND pg_catalog.array_position(v_levels, p_security_level) > pg_catalog.array_position(v_levels, v_party.security_level) THEN
    RAISE EXCEPTION 'Raising a level is restrict_worker_publication''s' USING ERRCODE = '22023';
  END IF;
  IF ((p_security_level IS NOT NULL
       AND private.security_level_rank(p_security_level) < private.security_level_rank(v_party.security_level))
      OR (p_clear_do_not_publish AND v_party.do_not_publish AND EXISTS (
            SELECT 1 FROM private.worker_countries AS h
             WHERE h.tenant_id = v_ctx.tenant_id AND h.party_id = v_party.id
               AND h.hold_level IS NOT NULL)))
     AND NOT EXISTS (
       SELECT 1 FROM private.worker_lowering_consents AS c
        WHERE c.tenant_id = v_ctx.tenant_id
          AND c.party_id = v_party.id
          AND c.transaction_id = pg_catalog.pg_current_xact_id()
          AND c.used_at IS NULL
          AND c.from_level = v_party.security_level
          AND c.to_level = p_security_level
          AND c.clears_do_not_publish = (p_clear_do_not_publish IS TRUE)
     ) THEN
    RAISE EXCEPTION 'Lowering a worker''s protection needs the worker''s recorded agreement'
      USING ERRCODE = '55000', HINT = 'WORKER_CONSENT_REQUIRED';
  END IF;

  UPDATE public.parties AS p
     SET security_level = COALESCE(p_security_level, p.security_level),
         security_level_source = CASE WHEN p_security_level IS NULL THEN p.security_level_source ELSE 'manual' END,
         do_not_publish = CASE WHEN p_clear_do_not_publish THEN false ELSE p.do_not_publish END,
         updated_at = pg_catalog.now()
   WHERE p.id = v_party.id
  RETURNING p.security_level, p.security_level_source, p.do_not_publish INTO v_after;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'worker_restriction_lifted',
    'party',
    v_party.id::TEXT,
    pg_catalog.jsonb_build_object(
      'reason', v_reason,
      'assignment_id', v_ctx.assignment_id,
      'before', pg_catalog.jsonb_build_object(
        'security_level', v_party.security_level,
        'security_level_source', v_party.security_level_source,
        'do_not_publish', v_party.do_not_publish
      ),
      'after', pg_catalog.jsonb_build_object(
        'security_level', v_after.security_level,
        'security_level_source', v_after.security_level_source,
        'do_not_publish', v_after.do_not_publish
      )
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'party_id', v_party.id,
    'security_level', v_after.security_level,
    'security_level_source', v_after.security_level_source,
    'do_not_publish', v_after.do_not_publish
  );
END;
$function$;
COMMENT ON FUNCTION tenant_guard.lift_worker_restriction(uuid,uuid,text,boolean,text) IS
  'Human command (plan 5.4, AL-2678): lowers a worker''s level or clears do-not-publish. Needs safety.restrict_publication and a reason. Since AL-2687 it lowers a level, or ends a country hold, only for lower_worker_protection.';

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
