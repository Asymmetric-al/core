-- Rollback of 20270323510000_al2547_chunk_lease.sql. Run
-- rollback_20270323511000_al2547_expired_lease_index.sql first, and only after
-- the build that calls the lease is rolled back.
-- It refuses while a lease is recorded: dropping the table would forget which
-- chunks are complete, and a job could write them again.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE public.workflow_chunk_leases IN ACCESS EXCLUSIVE MODE;
DO $empty$
BEGIN
  IF EXISTS (SELECT FROM public.workflow_chunk_leases) THEN
    RAISE EXCEPTION 'Chunk leases are recorded. Keep the table and repair forward.';
  END IF;
END;
$empty$;

DROP TRIGGER workflow_chunk_request_deadline ON public.workflow_dispatch_requests;
DROP FUNCTION private.set_chunk_request_deadline();
DROP FUNCTION public.claim_workflow_chunk(uuid, uuid, integer, bigint, integer, integer, boolean);
DROP FUNCTION public.renew_workflow_chunk(uuid, uuid, bigint, integer);
DROP FUNCTION public.complete_workflow_chunk(uuid, uuid, bigint, jsonb, boolean);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.claim_workflow_chunk(uuid, uuid, integer, bigint, integer, integer, boolean);
DROP FUNCTION tenant_guard.renew_workflow_chunk(uuid, uuid, bigint, integer);
DROP FUNCTION tenant_guard.complete_workflow_chunk(uuid, uuid, bigint, jsonb, boolean);
RESET ROLE;

DO $allowlist$
DECLARE
  v_rule text;
  v_branch text := $branch$ OR ((workflow_name = 'workflows/chunk.requested'::text) AND (status = 'pending'::text) AND (dispatch_attempts = 0) AND (context = jsonb_build_object('planRevision', (context -> 'planRevision'::text), 'chunk', (context -> 'chunk'::text))) AND (jsonb_typeof((context -> 'planRevision'::text)) = 'number'::text) AND (jsonb_typeof((context -> 'chunk'::text)) = 'number'::text) AND ((context ->> 'planRevision'::text) ~ '^[1-9][0-9]{0,8}$'::text) AND ((context ->> 'chunk'::text) ~ '^[1-9][0-9]{0,8}$'::text) AND (idempotency_key = ((((((('workflow-chunk/'::text || subject_type) || '/'::text) || subject_id) || '/'::text) || (context ->> 'planRevision'::text)) || '/'::text) || (context ->> 'chunk'::text))) AND (strpos((subject_type || subject_id), '/'::text) = 0))$branch$;
BEGIN
  SELECT pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid) INTO STRICT v_rule
    FROM pg_catalog.pg_policy AS p
   WHERE p.polrelid = 'public.workflow_dispatch_requests'::pg_catalog.regclass
     AND p.polname = 'tenant_guard_dispatch_insert_allowlist';

  IF pg_catalog.cardinality(pg_catalog.string_to_array(v_rule, v_branch)) <> 2 THEN
    RAISE EXCEPTION 'Unexpected dispatch insert policy';
  END IF;

  EXECUTE 'ALTER POLICY tenant_guard_dispatch_insert_allowlist ON public.workflow_dispatch_requests WITH CHECK ('
    || pg_catalog.replace(v_rule, v_branch, '') || ')';
END;
$allowlist$;

DELETE FROM public.field_policies
 WHERE tenant_id IS NULL
   AND record_type = 'workflow_chunk_leases';

DROP TABLE public.workflow_chunk_leases;

NOTIFY pgrst, 'reload schema';
COMMIT;
