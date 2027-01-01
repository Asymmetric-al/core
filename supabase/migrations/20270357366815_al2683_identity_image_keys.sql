-- AL-2683. Give the cleanup worker one bounded batch of names, including
-- files nested under a person's folder. A bucket listing alone cannot tell
-- which files the organization is entitled to remove. The lease, scope and
-- cutoff come from the same row used by finish_identity_obligation.
-- Takes no write lock on an existing table. Run before the cleanup worker.
--
-- Recovery. A second run stops on CREATE FUNCTION and changes nothing.
-- If the check is true, follow docs/ops/release-job.md, "If the migration
-- committed but its ledger row is missing".
-- Check begins
-- SELECT pg_catalog.to_regprocedure('public.identity_image_keys(uuid,uuid)') IS NOT NULL AS committed;
-- Check ends
-- Version: 20270357366815.
-- Down: rollback_20270357366815_al2683_identity_image_keys.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE FUNCTION public.identity_image_keys(p_id uuid, p_lease uuid)
RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT ARRAY(
    SELECT s.name
      FROM private.identity_obligations AS o
      JOIN storage.objects AS s ON s.bucket_id = o.bucket
     WHERE o.id = p_id AND o.lease = p_lease
       AND o.lease_until > pg_catalog.statement_timestamp()
       AND o.kind = 'remove_images' AND o.done_at IS NULL
       AND pg_catalog.starts_with(s.name, o.target)
       AND COALESCE(s.created_at, '-infinity') <= o.owed_at
     ORDER BY s.name
     LIMIT 100
  );
$$;
ALTER FUNCTION public.identity_image_keys(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.identity_image_keys(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.identity_image_keys(uuid, uuid) TO service_role;

COMMIT;
