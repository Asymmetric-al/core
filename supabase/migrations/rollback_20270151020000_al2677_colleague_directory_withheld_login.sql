-- Restore the 20270138010000 definition of public.missionary_tenant_directory,
-- which returns the linked login of every worker whatever the worker's
-- publication. Run it as the migrating postgres role. Owner, grants and marks
-- stay as they are.
BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.missionary_tenant_directory(
  p_limit INTEGER DEFAULT 20,
  p_offset INTEGER DEFAULT 0
)
RETURNS TABLE(
  id UUID,
  linked_user_id UUID,
  display_name TEXT
)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_tenant_id UUID;
  v_role authz.membership_role;
  v_assignment_id UUID;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'missionary directory requires authentication'
      USING ERRCODE = '42501';
  END IF;

  SELECT r.membership_id, r.tenant_id, r.role
    INTO v_assignment_id, v_tenant_id, v_role
    FROM authz.request_assignment() AS r;

  IF v_assignment_id IS NULL
     OR v_tenant_id IS NULL
     OR v_role IS DISTINCT FROM 'missionary'::authz.membership_role THEN
    RAISE EXCEPTION 'active missionary assignment required'
      USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM public.tenants AS t
     WHERE t.id = v_tenant_id
       AND t.status = 'active'
  ) THEN
    RAISE EXCEPTION 'tenant is not active'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT m.id,
         link.user_id AS linked_user_id,
         private.worker_public_name_for(m.tenant_id, m.id) AS display_name
    FROM public.missionaries AS m
    LEFT JOIN LATERAL (
      SELECT al.user_id
        FROM public.account_links AS al
       WHERE al.tenant_id = m.tenant_id
         AND al.party_id = m.party_id
       ORDER BY al.created_at, al.user_id
       LIMIT 1
    ) AS link ON TRUE
   WHERE m.tenant_id = v_tenant_id
   ORDER BY m.created_at, m.id
   LIMIT GREATEST(0, LEAST(COALESCE(p_limit, 20), 200))
   OFFSET GREATEST(0, COALESCE(p_offset, 0));
END;
$$;

REVOKE ALL ON FUNCTION public.missionary_tenant_directory(INTEGER, INTEGER)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.missionary_tenant_directory(INTEGER, INTEGER)
  TO authenticated;

COMMIT;
