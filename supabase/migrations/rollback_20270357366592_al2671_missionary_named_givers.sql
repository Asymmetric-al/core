-- Down for the migration of the same name, without rollback_.
-- Run it after the application release that calls the readers is no longer
-- serving. The release before it does not call them.
--
-- The two functions of 20270357366576 get back the texts that file wrote: a
-- missionary then decides about assigned partners only. Every removal stays in
-- force, also one of a giver who is not an assigned partner. When 20270357366576
-- is taken back as well, run this file first.

BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.missionary_removed_update_readers(p_donor_ids uuid[])
RETURNS TABLE (donor_id uuid)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
ROWS 100
SET search_path = ''
AS $function$
DECLARE
  v_tenant_id uuid;
  v_worker_id uuid;
BEGIN
  SELECT s.out_tenant_id, s.out_worker_id
    INTO v_tenant_id, v_worker_id
    FROM private.require_caller_missionary_worker() AS s;

  IF pg_catalog.cardinality(p_donor_ids) > 250 THEN
    RAISE EXCEPTION 'Ask about at most 250 partners at a time.'
      USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT donor.id
    FROM public.follows AS follow
    JOIN public.donors AS donor
      ON donor.tenant_id = follow.tenant_id
     AND donor.id = follow.donor_id
   WHERE follow.tenant_id = v_tenant_id
     AND follow.ministry_assignment_id = v_worker_id
     AND follow.status = 'removed'
     AND follow.donor_id = ANY (p_donor_ids)
     AND private.donor_named_to_worker(donor, v_worker_id)
     AND private.worker_may_know_removal(v_tenant_id, v_worker_id, donor.id);
END;
$function$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.set_partner_update_access(
  p_tenant_id uuid,
  p_donor_id uuid,
  p_removed boolean
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_worker uuid;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'partners.add');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'partners.add');
  v_worker := tenant_guard.own_ministry(v_ctx);

  IF p_removed IS NULL THEN
    RAISE EXCEPTION 'Say whether the partner is removed or let back in'
      USING ERRCODE = '22023';
  END IF;

  -- What is decided below about a removal still holds when it is written.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'update_reader:' || v_ctx.tenant_id::text || ':' || v_worker::text || ':' || p_donor_id::text, 0));

  IF NOT EXISTS (
    SELECT 1
      FROM public.donors AS donor
     WHERE donor.id = p_donor_id
       AND donor.tenant_id = v_ctx.tenant_id
       AND donor.ministry_assignment_id = v_worker
       AND private.donor_is_anonymous_to_recipient_by_id(v_ctx.tenant_id, donor.id) IS FALSE
       AND private.donor_is_restricted_by_id(v_ctx.tenant_id, donor.id) IS FALSE
  ) THEN
    RETURN NULL;
  END IF;

  -- To a missionary who may not know of a removal, the person is not removed, so
  -- letting them in is a repeat.
  IF p_removed OR private.worker_may_know_removal(v_ctx.tenant_id, v_worker, p_donor_id) THEN
    PERFORM tenant_guard.write_update_reader(v_ctx, v_worker, p_donor_id, p_removed, FALSE);
  END IF;

  RETURN TRUE;
END;
$function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION public.missionary_supporter_requests();
DROP FUNCTION public.missionary_supporter_recurring(uuid, uuid[], integer);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.missionary_supporter_recurring(uuid, uuid[], integer);
RESET ROLE;
DROP FUNCTION public.missionary_supporter_monthly(uuid[]);
DROP FUNCTION public.missionary_supporter_summary(timestamptz, date);
DROP FUNCTION public.missionary_supporter_gifts(uuid);
DROP FUNCTION public.missionary_supporter_recent_gifts();
DROP FUNCTION public.missionary_supporter_names(uuid[]);
DROP FUNCTION public.missionary_supporters(integer, integer);
DROP FUNCTION private.worker_seen_donors(uuid, uuid, uuid[]);
DROP FUNCTION private.worker_named_givers(uuid, uuid, uuid[]);

NOTIFY pgrst, 'reload schema';

COMMIT;
