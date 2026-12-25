-- AL-3339, ISM-11: a follower request is decided once.
--
-- tenant_guard.decide_follower_request (20270148010000) updated a request
-- whatever its status. A second decision turned an approved request into a
-- rejected one, or the reverse, could change its access level, and moved
-- resolved_at. The update now matches only a pending request. A request that was
-- already answered returns no row, as a missing one does, and the route answers
-- 404. Deleting a request is unchanged.
--
-- CREATE OR REPLACE keeps the signature, owner and grants. The public wrapper is
-- not replaced. The running release reads the same columns, and shows its error
-- for a second decision.
--
-- Locks: the file reads and changes no table.
--
-- Recovery. This file runs in one transaction. A second run fails at its first
-- check ("Unexpected definition of ...") and changes nothing. The check is true
-- only once this file has committed. Then follow docs/ops/release-job.md, "If the
-- migration committed but its ledger row is missing".
-- Check begins
-- SELECT pg_catalog.md5(p.prosrc) = '55db83f29d5867b68dd3cae6409533e8' AS committed FROM pg_catalog.pg_proc AS p WHERE p.oid = pg_catalog.to_regprocedure('tenant_guard.decide_follower_request(uuid,text,uuid,text,text)');
-- Check ends
-- Version: 20270357369000.
--
-- Grants: docs/security/function-execute-grants/al-3339-follower-decision-once.md.
-- Down: rollback_20270357369000_al3339_follower_decision_once.sql.

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $check$
BEGIN
  IF (SELECT pg_catalog.md5(p.prosrc)
        FROM pg_catalog.pg_proc AS p
       WHERE p.oid = pg_catalog.to_regprocedure('tenant_guard.decide_follower_request(uuid,text,uuid,text,text)'))
     IS DISTINCT FROM '1c5f107441a0d1de1e6e372fcdb15a3b' THEN
    RAISE EXCEPTION 'Unexpected definition of tenant_guard.decide_follower_request(uuid,text,uuid,text,text)';
  END IF;
END
$check$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.decide_follower_request(
  p_tenant_id UUID,
  p_operation TEXT,
  p_request_id UUID,
  p_status TEXT,
  p_access_level TEXT
)
RETURNS TABLE(
  id UUID,
  donor_id UUID,
  status TEXT,
  access_level TEXT,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ,
  donor_name TEXT,
  donor_avatar_url TEXT,
  donor_giving_preferences JSONB,
  donor_is_restricted_party BOOLEAN,
  donor_named_to_worker BOOLEAN
)
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_worker UUID;
  v_request public.follower_requests;
  v_donor_name TEXT;
  v_donor_avatar_url TEXT;
  v_is_restricted BOOLEAN;
  v_anon_pref BOOLEAN;
  v_visible BOOLEAN;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'partners.add');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'partners.add');
  v_worker := tenant_guard.own_ministry(v_ctx);

  IF p_operation = 'update' AND p_status IN ('approved', 'rejected') THEN
    UPDATE public.follower_requests AS request
       SET status = p_status,
           resolved_at = pg_catalog.now(),
           updated_at = pg_catalog.now(),
           access_level = CASE
             WHEN p_access_level IN ('view', 'comment') THEN p_access_level
             ELSE request.access_level
           END
     WHERE request.id = p_request_id
       AND request.tenant_id = p_tenant_id
       AND request.ministry_assignment_id = v_worker
       AND request.status = 'pending'
       AND EXISTS (
         SELECT 1
           FROM public.donors AS donor
          WHERE donor.id = request.donor_id
            AND donor.tenant_id = request.tenant_id
       )
    RETURNING request.* INTO v_request;
  ELSIF p_operation = 'delete' THEN
    DELETE FROM public.follower_requests AS request
     WHERE request.id = p_request_id
       AND request.tenant_id = p_tenant_id
       AND request.ministry_assignment_id = v_worker
       AND EXISTS (
         SELECT 1
           FROM public.donors AS donor
          WHERE donor.id = request.donor_id
            AND donor.tenant_id = request.tenant_id
       )
    RETURNING request.* INTO v_request;
  ELSE
    RAISE EXCEPTION 'invalid follower request operation' USING ERRCODE = '22023';
  END IF;

  IF v_request.id IS NULL THEN
    RETURN;
  END IF;

  SELECT donor.name,
         donor.avatar_url,
         private.donor_is_anonymous_to_recipient_by_id(p_tenant_id, donor.id),
         private.donor_is_restricted_by_id(p_tenant_id, donor.id)
    INTO v_donor_name,
         v_donor_avatar_url,
         v_anon_pref,
         v_is_restricted
    FROM public.donors AS donor
   WHERE donor.id = v_request.donor_id
     AND donor.tenant_id = v_request.tenant_id;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  v_visible := (v_is_restricted IS FALSE AND NOT v_anon_pref);

  RETURN QUERY
  SELECT v_request.id,
         CASE WHEN v_visible THEN v_request.donor_id ELSE NULL END,
         v_request.status,
         v_request.access_level,
         v_request.created_at,
         v_request.updated_at,
         CASE WHEN v_visible THEN v_donor_name ELSE NULL END,
         CASE WHEN v_visible THEN v_donor_avatar_url ELSE NULL END,
         NULL::JSONB,
         NULL::BOOLEAN,
         v_visible IS TRUE;
END;
$$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
