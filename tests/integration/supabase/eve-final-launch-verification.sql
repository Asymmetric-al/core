-- Destructive-state-safe local proof for #437, on the launch commands of
-- AL-2681 (20270101010000_eve_launch_commands). Every mutation is rolled back.
-- The full launch, step by step, runs in
-- tests/unit/acceptance/issue-2681/eve-human-commands-c.realstack.acceptance.test.ts.
\set ON_ERROR_STOP on

BEGIN;

DO $proof$
DECLARE
  v_jwt CONSTANT TEXT := 'eyJ' || repeat('a', 12) || '.' || repeat('b', 12) || '.' || repeat('c', 12);
  v_incomplete CONSTANT JSONB := jsonb_build_object(
    'schemaVersion', 'eve-launch-manifest-v1',
    'generatedAt', to_char(now() - INTERVAL '1 minute', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'expiresAt', to_char(now() + INTERVAL '1 hour', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'target', jsonb_build_object(
      'environment', 'production', 'revision', repeat('b', 40),
      'deploymentId', 'dpl-proof',
      'migrationVersion', '20270101010000_eve_launch_commands',
      'governanceStateVersion', 1, 'policyVersion', 1,
      'modelPolicyRevision', repeat('d', 64),
      'evalConfigRevision', repeat('c', 64)
    )
  );
  v_signature TEXT;
BEGIN
  FOREACH v_signature IN ARRAY ARRAY[
    'public.create_eve_launch_manifest(uuid, uuid, jsonb, jsonb, text, uuid, text, uuid, text, text, text)',
    'public.create_eve_launch_manifest(uuid, jsonb, jsonb, text)',
    'public.grant_eve_launch_permission(uuid, uuid, text, boolean, text, uuid, text, uuid, text, text, text)',
    'public.review_eve_launch_manifest(uuid, uuid, text, text, text, uuid, text, uuid, text, text, text)',
    'public.activate_eve_launch_manifest(uuid, uuid, text, text, text, text, text, bigint, text, text, bigint, text, uuid, text, uuid, text, text, text)',
    'public.activate_eve_launch_manifest(uuid, text, text, text, text, text, bigint, text, text, bigint, text)',
    'public.close_eve_launch_canary(uuid, uuid, text, jsonb, text, uuid, text, uuid, text, text, text)'
  ] LOOP
    IF to_regprocedure(v_signature) IS NOT NULL THEN
      RAISE EXCEPTION 'proof_failed_old_launch_function_present: %', v_signature;
    END IF;
  END LOOP;

  IF (private.eve_launch_manifest_check(v_incomplete, now()) ->> 'valid')::BOOLEAN IS NOT FALSE THEN
    RAISE EXCEPTION 'proof_failed_incomplete_manifest_accepted';
  END IF;

  IF public.is_eve_launch_safe_text(v_jwt)
     OR public.is_eve_launch_safe_text('Approved by ' || v_jwt)
     OR NOT public.is_eve_launch_safe_text('Release evidence verified.') THEN
    RAISE EXCEPTION 'proof_failed_launch_text_check';
  END IF;

  IF has_function_privilege('service_role', 'public.create_eve_launch_manifest(uuid, jsonb, text)', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.activate_eve_launch_manifest(uuid, text, uuid, bigint, text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.attest_eve_launch_runtime(uuid, uuid, uuid, jsonb)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.attest_eve_launch_runtime(uuid, uuid, uuid, jsonb)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.attest_eve_launch_runtime(uuid, uuid, uuid, jsonb)', 'EXECUTE')
     OR has_table_privilege('service_role', 'private.eve_launch_runtime_attestations', 'SELECT')
     OR has_table_privilege('authenticated', 'private.eve_launch_runtime_attestations', 'SELECT') THEN
    RAISE EXCEPTION 'proof_failed_launch_privileges';
  END IF;
END;
$proof$;

ROLLBACK;

SELECT 'eve_final_launch_verification_proof_passed' AS result;
