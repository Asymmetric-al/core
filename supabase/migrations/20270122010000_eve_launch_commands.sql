-- AL-2681 (the Eve human commands, pull request C). Eve's launch steps and
-- the approval-budget emergency grant run on the caller's own session, and
-- the launch watchdog and the retention run act on one stored row at a time
-- in that row's organization. None of the commands takes an organization or
-- an actor: the organization is the request's (authz.request_tenant_id(),
-- which the server sets from the selected assignment), the actor is the
-- session's caller, and a worker's organization is read from the stored row.
--
-- 1. Four postgres-owned helpers in private, none executable by a signed-in,
--    anonymous or service user: eve_governance_policy_status() (the global
--    policy status) and eve_operational_budget_id(scope type, scope id) (the
--    global budget's id, locked FOR SHARE) and eve_policy_permission_held(
--    tenant, profile, permission) (an active Eve policy permission), each
--    for tenant_guard; and eve_launch_operator_profile(tenant, operator),
--    which only its owner executes: it refuses (42501) unless
--    authz.caller_assignment(tenant, 'staff') finds the operator's one live
--    staff assignment in the request's own active organization (the one
--    x-asym-assignment names, when it names one) under a current staff
--    session, and that assignment holds eve.manage; it answers the
--    caller's profile. When the operator has a live staff row there but
--    authz.caller_tenant_ids() leaves the organization out (the staff
--    session has ended), the refusal carries the hint SESSION_EXPIRED.
-- 1a. public.is_eve_launch_safe_text is replaced in place with its marks
--    (IMMUTABLE, search_path ''), owner and grants, and also refuses a
--    compact JSON web token (eyJ..., three dot-separated parts), as the
--    server's launch text check does; its length counts code points, as the
--    server's schema library does; tenant_guard may execute it.
-- 1b. Three postgres-owned helpers check a launch manifest in the database:
--    private.eve_launch_value_ok(kind, value) (the server's manifest schema,
--    strict: every key, identifier, format and safe text; a runbook path
--    passes the launch text check, contains a non-whitespace character and
--    is at most 300 code points) and
--    private.eve_launch_canonical(kind, value) (the compact JSON text the
--    server hashes), which only their owner executes, and
--    private.eve_launch_manifest_check(document, time), for tenant_guard,
--    which answers {valid: false} or {valid: true, contentHash, evaluation}:
--    the document's SHA-256 and its readiness at that time, derived as the
--    server's evaluator derives it.
-- 1c. private.eve_launch_runtime_attestations (RLS forced, no grant) holds
--    what the server attests about the deployment it runs, written by
--    public.attest_eve_launch_runtime(tenant, manifest, operator, target),
--    for service_role, and spent once, within five minutes, by the
--    activation of that manifest by that operator in that organization.
-- 1d. private.eve_launch_manifest_tenant(manifest) and
--    private.eve_budget_override_identity_used(identity), for tenant_guard,
--    see a row in any organization.
-- 2. private.eve_release_stop(tenant, mode, expected version, reason, actor,
--    actor profile, actor role, launch), postgres-owned, for tenant_guard:
--    'disable' and 'emergency_off' check the reason, lock the global
--    governance row, refuse a changed version (40001
--    stale_eve_governance_state), stop release (emergency off also sets the
--    all_automation and active_runs switches), audit launch.safety_control
--    in the organization given, and roll back every active launch, whatever
--    its organization, citing that audit row; 'canary_expired' expires the
--    named launch only when it is that organization's, active and past its
--    deadline, as the old watchdog did (emergency off, launch.canary_expired
--    by eve-launch-watchdog, the launch and its manifest rolled back), and
--    answers {expired}.
-- 3. public.set_eve_release_safety_control, kept for the older build, is
--    replaced in place with its marks (VOLATILE, PARALLEL UNSAFE, SECURITY
--    DEFINER, search_path ''), owner and grants: it refuses 'clear_emergency'
--    (invalid_eve_release_safety_control) and hands emergency off and disable,
--    after its old checks, to private.eve_release_stop. public.
--    expire_eve_launch_canaries(), which takes no argument, and
--    public.assert_eve_launch_profile and public.is_eve_launch_safe_text stay
--    unchanged.
-- 4. Dropped: the service-key launch functions create_eve_launch_manifest,
--    grant_eve_launch_permission, review_eve_launch_manifest,
--    activate_eve_launch_manifest and close_eve_launch_canary (each took the
--    organization and the actor as arguments), expire_eve_launch_manifests
--    (integer), has_eve_launch_permission, and the two service-key budget
--    emergency grants, apply_eve_budget_emergency_override (16 arguments,
--    20261223070000) and create_eve_budget_emergency_override (15 arguments,
--    20260718015747), which no build calls.
-- 5. tenant_guard gains SELECT, INSERT and DELETE on eve_launch_manifests,
--    SELECT (id, tenant_id) on eve_launch_records, SELECT and INSERT on
--    eve_budget_emergency_overrides, and INSERT of the nine columns the
--    budget grant writes on eve_policy_decisions; each of the four tables
--    gets the guard policy tenant_guard_isolation.
-- 6. Guard commands. Human (tenant_guard.begin_human_command(<tenant>,
--    'eve.manage') first, EXECUTE for authenticated):
--    create_eve_launch_manifest(tenant, manifest, document, content hash)
--    refuses (22023) a document the manifest check does not accept and a
--    content hash that is not the document's, derives the evaluation and
--    the manifest's status in the database, stores both positive integral
--    versions regardless of JSON decimal spelling, and writes the
--    launch.manifest_created audit row and the manifest as the old
--    function did, the caller as actor with the role 'admin'; engage_eve_emergency_off(tenant, expected version, reason)
--    calls private.eve_release_stop; apply_eve_budget_emergency_override(
--    tenant, identity, scope type, scope id, requests, USD micros, input
--    tokens, output tokens, expiry, reason) needs the caller's active
--    budget.emergency_override permission in the organization (42501
--    eve_budget_override_permission_required); an identity already used is
--    settled first, before the scope and the limits are checked: it answers
--    {overrideId} to a repeat with the same contents and refuses (23505
--    eve_budget_override_identity_reused) one used with other contents, by
--    another person or in another organization, writing nothing; a new
--    identity, with a safe reason, writes the grant with its policy decision
--    and an audit row that names the identity and the reason. Worker (tenant_guard.enter first,
--    EXECUTE for service_role): expire_eve_launch_canary(tenant, launch) and
--    expire_eve_launch_manifest(tenant, manifest), each refusing (42501) a
--    row of another organization; the manifest is removed only when its
--    retention ended, its status allows it, and no active hold of its
--    organization covers the launch_manifest category, and one already gone
--    answers {removed: false, gone: true}. Expiry waits up to two seconds
--    for the category-hold lock, then tries to lock the manifest without
--    waiting. Either contention answers busy for a manifest of this tenant.
-- 7. Platform commands (platform.require_operator() first, postgres-owned,
--    EXECUTE for authenticated), each then requiring
--    private.eve_launch_operator_profile: set_eve_release_control(tenant,
--    'disable' | 'clear_emergency', expected version, reason);
--    grant_eve_launch_permission(tenant, profile, permission, enabled,
--    reason), whose grantee must be an operator with a live row in the
--    organization (P0002 missing_eve_launch_grantee);
--    review_eve_launch_manifest (release.review) and
--    activate_eve_launch_manifest and close_eve_launch_canary
--    (release.activate), as the old functions did, except that activation
--    samples the wall clock after locking governance and the manifest, uses
--    that instant for all freshness checks and writes, spends the attestation,
--    requires its target to be the manifest's, and evaluates the stored
--    document again (every evidence item still fresh, the hash still the
--    document's), with the SQLSTATEs the
--    server maps: 22023 invalid, P0002 missing, 42501 permission, 55000 not
--    ready, blocked, target mismatch, incomplete reviews or a reviewer who
--    is not independent, 40001 stale. Each audits in the organization, the
--    caller as actor with the role 'super_admin'.
-- 8. Public wrappers (SECURITY INVOKER, postgres-owned, authenticated only)
--    of the same names pass authz.request_tenant_id() and the caller's
--    arguments: create_eve_launch_manifest(uuid, jsonb, text),
--    engage_eve_emergency_off(bigint, text),
--    apply_eve_budget_emergency_override(uuid, text, text, bigint, bigint,
--    bigint, bigint, timestamptz, text), set_eve_release_control(text,
--    bigint, text), grant_eve_launch_permission(uuid, text, boolean, text),
--    review_eve_launch_manifest(uuid, text, text, text),
--    activate_eve_launch_manifest(uuid, text, uuid, bigint, text),
--    close_eve_launch_canary(uuid, text, jsonb, text).
-- 9. For service_role: the invoker lists due_eve_launch_canaries(limit, 1 to
--    100) and expired_eve_launch_manifests(limit, 1 to 1000, held rows
--    left out), each answering (id, tenant_id), and the worker wrappers
--    expire_eve_launch_canary(launch) and expire_eve_launch_manifest(
--    manifest), which read the organization from the stored row and answer
--    {outcome: 'unknown_anchor'} when there is none.
-- 10. public.apply_eve_model_budget_override is replaced in place with its
--    marks (VOLATILE, PARALLEL UNSAFE, SECURITY DEFINER, search_path ''),
--    owner and grants: after its null check it first takes a transaction
--    advisory lock on its identity, so a retry sent while the first call is
--    still open waits for it and then answers its receipt, instead of
--    taking the emergency-off branch.
-- 11. The service key keeps SELECT alone on eve_launch_manifests,
--    eve_launch_permission_grants, eve_launch_records and
--    eve_launch_reviews, whatever it held before (hosted Supabase's default
--    privileges gave it ALL when they were made): every privilege is
--    revoked, then SELECT is granted. Mission Control's launch page and the
--    watchdog's list read them (packages/api/src/eve/launch-readiness/
--    store.ts).
--
-- Observed PostgreSQL 17 locks (guarded by SET LOCAL lock_timeout = '5s'):
--   - ACCESS EXCLUSIVE on public.eve_launch_manifests,
--     public.eve_launch_records, public.eve_budget_emergency_overrides and
--     public.eve_policy_decisions, from CREATE POLICY; no row is read or
--     written
--   - ACCESS EXCLUSIVE on the nine dropped functions, and ACCESS EXCLUSIVE
--     and SHARE UPDATE EXCLUSIVE on the new functions whose owner or comment
--     is set; SHARE UPDATE EXCLUSIVE on
--     public.set_eve_release_safety_control, whose comment is set; no lock
--     on public.apply_eve_model_budget_override or
--     public.is_eve_launch_safe_text, whose CREATE OR REPLACE rewrites its
--     catalog row only
--   - ACCESS EXCLUSIVE on the new private.eve_launch_runtime_attestations,
--     which no other session can see yet, and SHARE ROW EXCLUSIVE and
--     ACCESS SHARE on public.tenants for its foreign key (ON DELETE
--     RESTRICT, as the catalog gate requires), which hold writes to
--     organizations, not reads, until the migration commits; no row is read
--   - ACCESS SHARE on public.eve_governance_state,
--     public.eve_policy_permission_grants and public.eve_retention_holds,
--     which the new SQL-language bodies are checked against (the two that
--     read public.eve_launch_manifests and
--     public.eve_budget_emergency_overrides lock nothing those policies do
--     not)
--   - no lock on a table for the GRANT and REVOKE statements
-- The policy decisions table is written whenever Eve consults its policy, so
-- run this when Eve is quiet; if the lock limit stops it, nothing is applied
-- and it can run again. It has run when
--   SELECT to_regprocedure('public.due_eve_launch_canaries(integer)') IS NOT NULL;
-- answers true.
--
-- Between this migration and the promotion of apps/admin and the assistant
-- runtime, the older build, command by command:
--   - creating a manifest, granting a launch permission, reviewing,
--     activating and closing a canary answer an error and write nothing (the
--     functions it calls are gone), so no launch can start in that window;
--   - emergency off works as before, through the kept
--     set_eve_release_safety_control, and rolls back every active launch;
--   - disabling release works as before;
--   - clearing emergency off is refused (invalid_eve_release_safety_control)
--     and changes nothing: an emergency off engaged in the window stays on
--     until the new build's operator clears it;
--   - the launch watchdog works as before through the kept
--     expire_eve_launch_canaries(), so an active launch whose canary ends
--     still fails closed;
--   - the retention run's launch-manifest step fails (the function it calls
--     is gone) and its other steps run; the manifests it would have removed
--     are removed by the first run after the promotion;
--   - an approval-budget emergency grant answers an error and writes
--     nothing; a model-policy emergency allowance works, now serialized on
--     its identity;
--   - the launch page and the budget pages read as before.
--
-- Down, an operator's last resort, only after the build that calls these
-- commands is rolled back. Rows written meanwhile stay. It restores every
-- dropped function as it was, the safety control's clear path and the model
-- allowance without its lock, and gives the service key back what the four
-- launch tables held under the hosted default privileges: INSERT, UPDATE
-- and DELETE beside SELECT (a replay without those defaults gains DELETE on
-- the grants, reviews and records). As written:
--   BEGIN;
--   SET LOCAL lock_timeout = '5s';
--   DROP FUNCTION public.expire_eve_launch_manifest(uuid);
--   DROP FUNCTION public.expire_eve_launch_canary(uuid);
--   DROP FUNCTION public.expired_eve_launch_manifests(integer);
--   DROP FUNCTION public.due_eve_launch_canaries(integer);
--   DROP FUNCTION public.close_eve_launch_canary(uuid, text, jsonb, text);
--   DROP FUNCTION public.activate_eve_launch_manifest(uuid, text, uuid, bigint, text);
--   DROP FUNCTION public.review_eve_launch_manifest(uuid, text, text, text);
--   DROP FUNCTION public.grant_eve_launch_permission(uuid, text, boolean, text);
--   DROP FUNCTION public.set_eve_release_control(text, bigint, text);
--   DROP FUNCTION public.apply_eve_budget_emergency_override(uuid, text, text, bigint, bigint, bigint, bigint, timestamptz, text);
--   DROP FUNCTION public.engage_eve_emergency_off(bigint, text);
--   DROP FUNCTION public.create_eve_launch_manifest(uuid, jsonb, text);
--   DROP FUNCTION platform.close_eve_launch_canary(uuid, uuid, text, jsonb, text);
--   DROP FUNCTION platform.activate_eve_launch_manifest(uuid, uuid, text, uuid, bigint, text);
--   DROP FUNCTION platform.review_eve_launch_manifest(uuid, uuid, text, text, text);
--   DROP FUNCTION platform.grant_eve_launch_permission(uuid, uuid, text, boolean, text);
--   DROP FUNCTION platform.set_eve_release_control(uuid, text, bigint, text);
--   SET LOCAL ROLE tenant_guard;
--   DROP FUNCTION tenant_guard.expire_eve_launch_manifest(uuid, uuid);
--   DROP FUNCTION tenant_guard.expire_eve_launch_canary(uuid, uuid);
--   DROP FUNCTION tenant_guard.apply_eve_budget_emergency_override(uuid, uuid, text, text, bigint, bigint, bigint, bigint, timestamptz, text);
--   DROP FUNCTION tenant_guard.engage_eve_emergency_off(uuid, bigint, text);
--   DROP FUNCTION tenant_guard.create_eve_launch_manifest(uuid, uuid, jsonb, text);
--   RESET ROLE;
--   DROP POLICY tenant_guard_isolation ON public.eve_launch_manifests;
--   DROP POLICY tenant_guard_isolation ON public.eve_launch_records;
--   DROP POLICY tenant_guard_isolation ON public.eve_budget_emergency_overrides;
--   DROP POLICY tenant_guard_isolation ON public.eve_policy_decisions;
--   REVOKE SELECT, INSERT, DELETE ON TABLE public.eve_launch_manifests FROM tenant_guard;
--   REVOKE SELECT (id, tenant_id) ON TABLE public.eve_launch_records FROM tenant_guard;
--   REVOKE SELECT, INSERT ON TABLE public.eve_budget_emergency_overrides FROM tenant_guard;
--   REVOKE INSERT (tenant_id, actor_profile_id, action_id, target_key, trust_zone,
--     write_class, decision, reason, budget_id) ON TABLE public.eve_policy_decisions FROM tenant_guard;
--   <20260718102000_eve_final_launch_verification.sql lines 140-149, 162-642
--     and 692-715, verbatim: has_eve_launch_permission, create, grant,
--     review, activate, the safety control as it was, close, and
--     expire_eve_launch_manifests>
--   <the same file, lines 718-724, 726, 728-733 and 735, verbatim: their
--     REVOKE and GRANT statements>
--   <the same file, lines 739-740, verbatim: the activation's comment>
--   COMMENT ON FUNCTION public.set_eve_release_safety_control(uuid, text, bigint, text, uuid, text, uuid, text, text, text) IS NULL;
--   <20261223070000_eve_grants_apply_once.sql lines 68-166, 327 and 329,
--     verbatim: apply_eve_budget_emergency_override, its owner and grants>
--   <the same file, lines 168-323 with CREATE OR REPLACE for CREATE,
--     verbatim: apply_eve_model_budget_override as it was>
--   <20260718015747_eve_approval_budget_policy.sql lines 587-655, 665 and
--     670, verbatim: create_eve_budget_emergency_override and its grants>
--   DROP FUNCTION private.eve_budget_override_identity_used(uuid);
--   DROP FUNCTION private.try_lock_eve_launch_manifest(uuid,uuid);
--   DROP FUNCTION private.eve_launch_manifest_tenant(uuid);
--   DROP FUNCTION public.attest_eve_launch_runtime(uuid, uuid, uuid, jsonb);
--   DROP TABLE private.eve_launch_runtime_attestations;
--   DROP FUNCTION private.eve_launch_manifest_check(jsonb, timestamptz);
--   DROP FUNCTION private.eve_launch_canonical(text, jsonb);
--   DROP FUNCTION private.eve_launch_value_ok(text, jsonb);
--   REVOKE EXECUTE ON FUNCTION public.is_eve_launch_safe_text(text) FROM tenant_guard;
--   <20260718102000_eve_final_launch_verification.sql lines 151-157,
--     verbatim: is_eve_launch_safe_text as it was>
--   DROP FUNCTION private.eve_release_stop(uuid, text, bigint, text, text, uuid, text, uuid);
--   DROP FUNCTION private.eve_launch_operator_profile(uuid, uuid);
--   DROP FUNCTION private.eve_policy_permission_held(uuid, uuid, text);
--   DROP FUNCTION private.eve_operational_budget_id(text, text);
--   DROP FUNCTION private.eve_governance_policy_status();
--   GRANT INSERT, UPDATE, DELETE ON TABLE public.eve_launch_permission_grants,
--     public.eve_launch_reviews, public.eve_launch_records,
--     public.eve_launch_manifests TO service_role;
--   COMMIT;
--   SELECT pg_notify('pgrst', 'reload schema');

BEGIN;
SET LOCAL lock_timeout = '5s';

-- 1. What the guard and the platform commands read through postgres.
CREATE FUNCTION private.eve_governance_policy_status()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT g.policy_status
    FROM public.eve_governance_state AS g
   WHERE g.id = 'global';
$$;

COMMENT ON FUNCTION private.eve_governance_policy_status() IS
  'The global Eve governance state''s policy status. For tenant_guard''s Eve '
  'human commands only (AL-2681).';

ALTER FUNCTION private.eve_governance_policy_status() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.eve_governance_policy_status() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.eve_governance_policy_status() TO tenant_guard;

CREATE FUNCTION private.eve_operational_budget_id(
  p_scope_type TEXT,
  p_scope_id TEXT
)
RETURNS UUID
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_budget UUID;
BEGIN
  SELECT b.id INTO v_budget
    FROM public.eve_operational_budgets AS b
   WHERE b.scope_type = p_scope_type
     AND b.scope_id = p_scope_id
   FOR SHARE;
  RETURN v_budget;
END;
$$;

COMMENT ON FUNCTION private.eve_operational_budget_id(TEXT, TEXT) IS
  'The global Eve operational budget of a scope, locked FOR SHARE until the '
  'transaction ends, or null. For tenant_guard''s Eve human commands only '
  '(AL-2681).';

ALTER FUNCTION private.eve_operational_budget_id(TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.eve_operational_budget_id(TEXT, TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.eve_operational_budget_id(TEXT, TEXT) TO tenant_guard;

CREATE FUNCTION private.eve_policy_permission_held(
  p_tenant_id UUID,
  p_profile_id UUID,
  p_permission TEXT
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.eve_policy_permission_grants AS g
     WHERE g.tenant_id = p_tenant_id
       AND g.profile_id = p_profile_id
       AND g.permission = p_permission
       AND g.is_active
  );
$$;

COMMENT ON FUNCTION private.eve_policy_permission_held(UUID, UUID, TEXT) IS
  'Whether a profile holds an active Eve policy permission in the '
  'organization. For tenant_guard''s Eve human commands only (AL-2681).';

ALTER FUNCTION private.eve_policy_permission_held(UUID, UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.eve_policy_permission_held(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.eve_policy_permission_held(UUID, UUID, TEXT) TO tenant_guard;

CREATE FUNCTION private.eve_launch_operator_profile(
  p_tenant_id UUID,
  p_operator UUID
)
RETURNS UUID
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_assignment UUID;
  v_profile UUID;
BEGIN
  IF p_tenant_id IS NULL OR p_operator IS NULL THEN
    RAISE EXCEPTION 'eve: the organization asked for must be the request''s own organization'
      USING ERRCODE = '42501';
  END IF;

  BEGIN
    v_assignment := authz.caller_assignment(p_tenant_id, 'staff');
  EXCEPTION WHEN invalid_text_representation THEN
    v_assignment := NULL;
  END;

  IF v_assignment IS NULL
     AND EXISTS (
       SELECT 1
         FROM authz.memberships AS m
         JOIN public.tenants AS t ON t.id = m.tenant_id AND t.status = 'active'
        WHERE m.user_id = p_operator
          AND m.tenant_id = p_tenant_id
          AND m.role = 'staff'
          AND m.is_active
          AND m.revoked_at IS NULL
     )
     AND NOT EXISTS (
       SELECT 1 FROM authz.caller_tenant_ids() AS live(id) WHERE live.id = p_tenant_id
     ) THEN
    RAISE EXCEPTION 'Staff verification required.' USING ERRCODE = '42501', HINT = 'SESSION_EXPIRED';
  END IF;

  IF v_assignment IS NULL
     OR NOT EXISTS (
       SELECT 1
         FROM authz.memberships AS m
        WHERE m.id = v_assignment
          AND m.user_id = p_operator
     )
     OR NOT ('eve.manage' = ANY (authz.assignment_capabilities(v_assignment))) THEN
    RAISE EXCEPTION 'eve: the request has no live staff assignment of the caller in its own organization that holds eve.manage under a current session'
      USING ERRCODE = '42501';
  END IF;

  v_profile := private.caller_profile_id();
  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'eve: the caller has no profile' USING ERRCODE = '42501';
  END IF;
  RETURN v_profile;
END;
$$;

COMMENT ON FUNCTION private.eve_launch_operator_profile(UUID, UUID) IS
  'For the Eve launch platform commands (AL-2681): refuses (42501) unless '
  'authz.caller_assignment finds the operator''s one live staff assignment in '
  'the request''s own active organization (the one x-asym-assignment names, '
  'when it names one) under a current staff session, and that assignment '
  'holds eve.manage, with the hint SESSION_EXPIRED when the operator''s staff '
  'session there has ended; answers the caller''s profile. Only its owner '
  'executes it.';

ALTER FUNCTION private.eve_launch_operator_profile(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.eve_launch_operator_profile(UUID, UUID) FROM PUBLIC, anon, authenticated, service_role;

-- 1a. The launch text check refuses a compact JSON web token too.
CREATE OR REPLACE FUNCTION public.is_eve_launch_safe_text(p_value TEXT)
RETURNS BOOLEAN
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT p_value IS NOT NULL
    AND char_length(btrim(p_value)) BETWEEN 1 AND 500
    AND lower(p_value) !~ '(-----begin [^-]*private key-----|(password|secret|api[_ -]?key|private[_ -]?key|access[_ -]?token|raw[_ -]?prompt|chain[_ -]?of[_ -]?thought)["'']?[[:space:]]*[:=]|(sk_(live|test)|whsec|ghp|github_pat)_[a-z0-9_-]{8,}|eyj[a-z0-9_-]{8,}\.[a-z0-9_-]{8,}\.[a-z0-9_-]{8,})';
$$;

GRANT EXECUTE ON FUNCTION public.is_eve_launch_safe_text(TEXT) TO tenant_guard;

-- 1b. The launch manifest, checked, hashed and evaluated in the database.
CREATE FUNCTION private.eve_launch_value_ok(p_kind TEXT, p_value JSONB)
RETURNS BOOLEAN
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v_type TEXT := pg_catalog.jsonb_typeof(p_value);
  v_text TEXT;
  v_number NUMERIC;
  v_entry JSONB;
BEGIN
  IF v_type = 'string' THEN
    v_text := p_value #>> '{}';
  END IF;
  IF p_kind = 'text' THEN
    RETURN COALESCE(
      public.is_eve_launch_safe_text(v_text)
      AND v_text !~ '^[[:space:]   -     　﻿]|[[:space:]   -     　﻿]$',
      FALSE);
  ELSIF p_kind = 'time' THEN
    RETURN COALESCE(
      v_text ~ '^(?:(?:[0-9][0-9][2468][048]|[0-9][0-9][13579][26]|[0-9][0-9]0[48]|[02468][048]00|[13579][26]00)-02-29|[0-9]{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12][0-9]|3[01])|(?:0[469]|11)-(?:0[1-9]|[12][0-9]|30)|(?:02)-(?:0[1-9]|1[0-9]|2[0-8])))T(?:[01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](?:\.[0-9]+)?(?:Z|[+-](?:0[0-9]|1[0-5]):[0-5][0-9])$'
      AND v_text !~ '^0000',
      FALSE);
  ELSIF p_kind = 'integer' THEN
    IF v_type IS DISTINCT FROM 'number' THEN
      RETURN FALSE;
    END IF;
    v_number := p_value::NUMERIC;
    RETURN v_number = pg_catalog.trunc(v_number)
      AND v_number BETWEEN 1 AND 9007199254740991;
  END IF;
  IF v_type IS DISTINCT FROM 'object' THEN
    RETURN FALSE;
  END IF;
  IF p_kind = 'target' THEN
    RETURN COALESCE(
      (SELECT pg_catalog.array_agg(k ORDER BY k COLLATE "C") FROM pg_catalog.jsonb_object_keys(p_value) AS k)
        = ARRAY['deploymentId', 'environment', 'evalConfigRevision', 'governanceStateVersion',
                'migrationVersion', 'modelPolicyRevision', 'policyVersion', 'revision']
      AND pg_catalog.jsonb_typeof(p_value -> 'deploymentId') = 'string'
      AND (p_value ->> 'deploymentId') ~ '^[A-Za-z0-9._:-]{1,200}$'
      AND pg_catalog.jsonb_typeof(p_value -> 'environment') = 'string'
      AND (p_value ->> 'environment') IN ('development', 'preview', 'staging', 'production')
      AND pg_catalog.jsonb_typeof(p_value -> 'evalConfigRevision') = 'string'
      AND (p_value ->> 'evalConfigRevision') ~ '^[0-9a-f]{64}$'
      AND private.eve_launch_value_ok('integer', p_value -> 'governanceStateVersion')
      AND pg_catalog.jsonb_typeof(p_value -> 'migrationVersion') = 'string'
      AND (p_value ->> 'migrationVersion') ~ '^[0-9]{14}_[a-z0-9_]{1,100}$'
      AND pg_catalog.jsonb_typeof(p_value -> 'modelPolicyRevision') = 'string'
      AND (p_value ->> 'modelPolicyRevision') ~ '^[0-9a-f]{64}$'
      AND private.eve_launch_value_ok('integer', p_value -> 'policyVersion')
      AND pg_catalog.jsonb_typeof(p_value -> 'revision') = 'string'
      AND (p_value ->> 'revision') ~ '^[0-9a-f]{40}$',
      FALSE);
  ELSIF p_kind = 'evidence' THEN
    RETURN COALESCE(
      (SELECT pg_catalog.array_agg(k ORDER BY k COLLATE "C") FROM pg_catalog.jsonb_object_keys(p_value) AS k)
        = ARRAY['digest', 'expiresAt', 'kind', 'observedAt', 'reference', 'result', 'summary', 'target']
      AND pg_catalog.jsonb_typeof(p_value -> 'digest') = 'string'
      AND (p_value ->> 'digest') ~ '^[0-9a-f]{64}$'
      AND private.eve_launch_value_ok('time', p_value -> 'expiresAt')
      AND pg_catalog.jsonb_typeof(p_value -> 'kind') = 'string'
      AND (p_value ->> 'kind') IN ('audit_event', 'ci_check', 'deployment_probe',
                                   'operator_exercise', 'runbook_check', 'test_report')
      AND private.eve_launch_value_ok('time', p_value -> 'observedAt')
      AND private.eve_launch_value_ok('text', p_value -> 'reference')
      AND pg_catalog.jsonb_typeof(p_value -> 'result') = 'string'
      AND (p_value ->> 'result') IN ('failed', 'passed')
      AND private.eve_launch_value_ok('text', p_value -> 'summary')
      AND private.eve_launch_value_ok('target', p_value -> 'target'),
      FALSE);
  ELSIF p_kind <> 'manifest' THEN
    RETURN FALSE;
  END IF;
  IF NOT COALESCE(
       (SELECT pg_catalog.array_agg(k ORDER BY k COLLATE "C") FROM pg_catalog.jsonb_object_keys(p_value) AS k)
         = ARRAY['composition', 'expiresAt', 'generatedAt', 'observations', 'reversal',
                 'runbooks', 'schemaVersion', 'slices', 'target']
       AND private.eve_launch_value_ok('time', p_value -> 'expiresAt')
       AND private.eve_launch_value_ok('time', p_value -> 'generatedAt')
       AND p_value -> 'schemaVersion' = '"eve-launch-manifest-v1"'::JSONB
       AND private.eve_launch_value_ok('target', p_value -> 'target')
       AND pg_catalog.jsonb_typeof(p_value -> 'composition') = 'array'
       AND pg_catalog.jsonb_typeof(p_value -> 'observations') = 'array'
       AND pg_catalog.jsonb_typeof(p_value -> 'reversal') = 'array'
       AND pg_catalog.jsonb_typeof(p_value -> 'runbooks') = 'array'
       AND pg_catalog.jsonb_typeof(p_value -> 'slices') = 'array',
       FALSE) THEN
    RETURN FALSE;
  END IF;
  IF pg_catalog.jsonb_array_length(p_value -> 'observations') > 20 THEN
    RETURN FALSE;
  END IF;
  FOR v_entry IN SELECT o FROM pg_catalog.jsonb_array_elements(p_value -> 'observations') AS o LOOP
    IF NOT private.eve_launch_value_ok('text', v_entry) THEN
      RETURN FALSE;
    END IF;
  END LOOP;
  FOR v_entry IN SELECT c FROM pg_catalog.jsonb_array_elements(p_value -> 'composition') AS c LOOP
    IF NOT COALESCE(
         pg_catalog.jsonb_typeof(v_entry) = 'object'
         AND (SELECT pg_catalog.array_agg(k ORDER BY k COLLATE "C") FROM pg_catalog.jsonb_object_keys(v_entry) AS k)
           = ARRAY['checkId', 'evidence']
         AND pg_catalog.jsonb_typeof(v_entry -> 'checkId') = 'string'
         AND (v_entry ->> 'checkId') IN (
           'identity_and_tenant_isolation', 'audit_redaction_and_replay',
           'evals_models_budgets_and_approvals', 'protected_areas_and_sensitive_files',
           'sandbox_and_network_containment', 'release_off_trigger_suppression',
           'kill_switches_and_active_run_stop', 'runtime_and_session_durability',
           'admin_workspace_and_global_panel', 'github_review_pr_and_merge_controls',
           'subagents_context_and_workflows', 'monitors_memory_and_notifications',
           'retention_holds_and_expiry', 'deployment_runtime_compatibility',
           'observability_and_operator_access')
         AND private.eve_launch_value_ok('evidence', v_entry -> 'evidence'),
         FALSE) THEN
      RETURN FALSE;
    END IF;
  END LOOP;
  FOR v_entry IN SELECT r FROM pg_catalog.jsonb_array_elements(p_value -> 'reversal') AS r LOOP
    IF NOT COALESCE(
         pg_catalog.jsonb_typeof(v_entry) = 'object'
         AND (SELECT pg_catalog.array_agg(k ORDER BY k COLLATE "C") FROM pg_catalog.jsonb_object_keys(v_entry) AS k)
           = ARRAY['checkId', 'evidence']
         AND pg_catalog.jsonb_typeof(v_entry -> 'checkId') = 'string'
         AND (v_entry ->> 'checkId') IN (
           'emergency_off', 'all_automation_stop', 'active_run_termination',
           'force_approval', 'notification_pause', 'provider_and_credential_disable',
           'deployment_rollback', 'model_policy_rollback', 'data_recovery')
         AND private.eve_launch_value_ok('evidence', v_entry -> 'evidence'),
         FALSE) THEN
      RETURN FALSE;
    END IF;
  END LOOP;
  FOR v_entry IN SELECT r FROM pg_catalog.jsonb_array_elements(p_value -> 'runbooks') AS r LOOP
    IF NOT COALESCE(
         pg_catalog.jsonb_typeof(v_entry) = 'object'
         AND (SELECT pg_catalog.array_agg(k ORDER BY k COLLATE "C") FROM pg_catalog.jsonb_object_keys(v_entry) AS k)
           = ARRAY['evidence', 'owner', 'path', 'runbookId']
         AND private.eve_launch_value_ok('evidence', v_entry -> 'evidence')
         AND private.eve_launch_value_ok('text', v_entry -> 'owner')
         AND pg_catalog.jsonb_typeof(v_entry -> 'path') = 'string'
         AND pg_catalog.char_length(v_entry ->> 'path') BETWEEN 1 AND 300
         -- Match String.trim() blankness without trimming a nonblank stored path.
         AND (v_entry ->> 'path') COLLATE "C" ~ U&'[^\0009-\000D\0020\00A0\1680\2000-\200A\2028\2029\202F\205F\3000\FEFF]'
         AND public.is_eve_launch_safe_text(v_entry ->> 'path')
         AND pg_catalog.jsonb_typeof(v_entry -> 'runbookId') = 'string'
         AND (v_entry ->> 'runbookId') IN (
           'activation', 'approvals_and_budgets', 'audit_and_replay',
           'emergency_and_kill_switches', 'notifications', 'retention_and_holds',
           'rollback_and_recovery', 'state_inspection'),
         FALSE) THEN
      RETURN FALSE;
    END IF;
  END LOOP;
  FOR v_entry IN SELECT s FROM pg_catalog.jsonb_array_elements(p_value -> 'slices') AS s LOOP
    IF NOT COALESCE(
         pg_catalog.jsonb_typeof(v_entry) = 'object'
         AND (SELECT pg_catalog.array_agg(k ORDER BY k COLLATE "C") FROM pg_catalog.jsonb_object_keys(v_entry) AS k)
           = ARRAY['acceptanceEvidence', 'implementationRevision', 'operationalEvidence',
                   'responsibleReviewer', 'runbookId', 'sliceId', 'status']
         AND private.eve_launch_value_ok('evidence', v_entry -> 'acceptanceEvidence')
         AND pg_catalog.jsonb_typeof(v_entry -> 'implementationRevision') = 'string'
         AND (v_entry ->> 'implementationRevision') ~ '^[0-9a-f]{40}$'
         AND private.eve_launch_value_ok('evidence', v_entry -> 'operationalEvidence')
         AND private.eve_launch_value_ok('text', v_entry -> 'responsibleReviewer')
         AND pg_catalog.jsonb_typeof(v_entry -> 'runbookId') = 'string'
         AND (v_entry ->> 'runbookId') IN (
           'activation', 'approvals_and_budgets', 'audit_and_replay',
           'emergency_and_kill_switches', 'notifications', 'retention_and_holds',
           'rollback_and_recovery', 'state_inspection')
         AND pg_catalog.jsonb_typeof(v_entry -> 'sliceId') = 'string'
         AND (v_entry ->> 'sliceId') IN (
           '417', '418', '419', '420', '421', '422', '423', '424', '425', '426',
           '427', '428', '429', '430', '431', '432', '433', '434', '435', '436')
         AND pg_catalog.jsonb_typeof(v_entry -> 'status') = 'string'
         AND (v_entry ->> 'status') IN ('draft_only', 'implemented', 'open_work'),
         FALSE) THEN
      RETURN FALSE;
    END IF;
  END LOOP;
  RETURN TRUE;
END;
$$;

COMMENT ON FUNCTION private.eve_launch_value_ok(TEXT, JSONB) IS
  'Whether a launch manifest, or one of its parts (target, evidence, text, '
  'time, integer), has the shape the server''s manifest schema accepts '
  '(AL-2681). Only its owner executes it.';

ALTER FUNCTION private.eve_launch_value_ok(TEXT, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.eve_launch_value_ok(TEXT, JSONB) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.eve_launch_canonical(p_kind TEXT, p_value JSONB)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
BEGIN
  IF p_kind = 'target' THEN
    RETURN '{"deploymentId":' || pg_catalog.to_json(p_value ->> 'deploymentId')::TEXT
      || ',"environment":' || pg_catalog.to_json(p_value ->> 'environment')::TEXT
      || ',"evalConfigRevision":' || pg_catalog.to_json(p_value ->> 'evalConfigRevision')::TEXT
      || ',"governanceStateVersion":' || ((p_value ->> 'governanceStateVersion')::NUMERIC)::BIGINT::TEXT
      || ',"migrationVersion":' || pg_catalog.to_json(p_value ->> 'migrationVersion')::TEXT
      || ',"modelPolicyRevision":' || pg_catalog.to_json(p_value ->> 'modelPolicyRevision')::TEXT
      || ',"policyVersion":' || ((p_value ->> 'policyVersion')::NUMERIC)::BIGINT::TEXT
      || ',"revision":' || pg_catalog.to_json(p_value ->> 'revision')::TEXT
      || '}';
  ELSIF p_kind = 'evidence' THEN
    RETURN '{"digest":' || pg_catalog.to_json(p_value ->> 'digest')::TEXT
      || ',"expiresAt":' || pg_catalog.to_json(p_value ->> 'expiresAt')::TEXT
      || ',"kind":' || pg_catalog.to_json(p_value ->> 'kind')::TEXT
      || ',"observedAt":' || pg_catalog.to_json(p_value ->> 'observedAt')::TEXT
      || ',"reference":' || pg_catalog.to_json(p_value ->> 'reference')::TEXT
      || ',"result":' || pg_catalog.to_json(p_value ->> 'result')::TEXT
      || ',"summary":' || pg_catalog.to_json(p_value ->> 'summary')::TEXT
      || ',"target":' || private.eve_launch_canonical('target', p_value -> 'target')
      || '}';
  ELSIF p_kind = 'manifest' THEN
    RETURN '{"composition":[' || COALESCE((
        SELECT pg_catalog.string_agg(
                 '{"checkId":' || pg_catalog.to_json(e ->> 'checkId')::TEXT
                 || ',"evidence":' || private.eve_launch_canonical('evidence', e -> 'evidence') || '}',
                 ',' ORDER BY (e ->> 'checkId') COLLATE "C", n)
          FROM pg_catalog.jsonb_array_elements(p_value -> 'composition') WITH ORDINALITY AS a(e, n)), '')
      || '],"expiresAt":' || pg_catalog.to_json(p_value ->> 'expiresAt')::TEXT
      || ',"generatedAt":' || pg_catalog.to_json(p_value ->> 'generatedAt')::TEXT
      || ',"observations":[' || COALESCE((
        SELECT pg_catalog.string_agg(pg_catalog.to_json(e #>> '{}')::TEXT, ',' ORDER BY n)
          FROM pg_catalog.jsonb_array_elements(p_value -> 'observations') WITH ORDINALITY AS a(e, n)), '')
      || '],"reversal":[' || COALESCE((
        SELECT pg_catalog.string_agg(
                 '{"checkId":' || pg_catalog.to_json(e ->> 'checkId')::TEXT
                 || ',"evidence":' || private.eve_launch_canonical('evidence', e -> 'evidence') || '}',
                 ',' ORDER BY (e ->> 'checkId') COLLATE "C", n)
          FROM pg_catalog.jsonb_array_elements(p_value -> 'reversal') WITH ORDINALITY AS a(e, n)), '')
      || '],"runbooks":[' || COALESCE((
        SELECT pg_catalog.string_agg(
                 '{"evidence":' || private.eve_launch_canonical('evidence', e -> 'evidence')
                 || ',"owner":' || pg_catalog.to_json(e ->> 'owner')::TEXT
                 || ',"path":' || pg_catalog.to_json(e ->> 'path')::TEXT
                 || ',"runbookId":' || pg_catalog.to_json(e ->> 'runbookId')::TEXT || '}',
                 ',' ORDER BY (e ->> 'runbookId') COLLATE "C", n)
          FROM pg_catalog.jsonb_array_elements(p_value -> 'runbooks') WITH ORDINALITY AS a(e, n)), '')
      || '],"schemaVersion":"eve-launch-manifest-v1","slices":[' || COALESCE((
        SELECT pg_catalog.string_agg(
                 '{"acceptanceEvidence":' || private.eve_launch_canonical('evidence', e -> 'acceptanceEvidence')
                 || ',"implementationRevision":' || pg_catalog.to_json(e ->> 'implementationRevision')::TEXT
                 || ',"operationalEvidence":' || private.eve_launch_canonical('evidence', e -> 'operationalEvidence')
                 || ',"responsibleReviewer":' || pg_catalog.to_json(e ->> 'responsibleReviewer')::TEXT
                 || ',"runbookId":' || pg_catalog.to_json(e ->> 'runbookId')::TEXT
                 || ',"sliceId":' || pg_catalog.to_json(e ->> 'sliceId')::TEXT
                 || ',"status":' || pg_catalog.to_json(e ->> 'status')::TEXT || '}',
                 ',' ORDER BY (e ->> 'sliceId') COLLATE "C", n)
          FROM pg_catalog.jsonb_array_elements(p_value -> 'slices') WITH ORDINALITY AS a(e, n)), '')
      || '],"target":' || private.eve_launch_canonical('target', p_value -> 'target')
      || '}';
  END IF;
  RETURN NULL;
END;
$$;

COMMENT ON FUNCTION private.eve_launch_canonical(TEXT, JSONB) IS
  'The compact JSON text the server hashes for a checked launch manifest (or '
  'its target or evidence): keys in schema order, each list sorted by its '
  'identifier (AL-2681). Only its owner executes it.';

ALTER FUNCTION private.eve_launch_canonical(TEXT, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.eve_launch_canonical(TEXT, JSONB) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.eve_launch_manifest_check(
  p_document JSONB,
  p_now TIMESTAMPTZ
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_generated TIMESTAMPTZ;
  v_expires TIMESTAMPTZ;
  v_blockers TEXT[];
BEGIN
  IF p_now IS NULL OR NOT private.eve_launch_value_ok('manifest', p_document) THEN
    RETURN pg_catalog.jsonb_build_object('valid', FALSE);
  END IF;
  v_generated := (p_document ->> 'generatedAt')::TIMESTAMPTZ;
  v_expires := (p_document ->> 'expiresAt')::TIMESTAMPTZ;
  WITH evidence(label, item) AS (
    SELECT 'slice_acceptance:' || (s ->> 'sliceId'), s -> 'acceptanceEvidence'
      FROM pg_catalog.jsonb_array_elements(p_document -> 'slices') AS s
    UNION ALL
    SELECT 'slice_operational:' || (s ->> 'sliceId'), s -> 'operationalEvidence'
      FROM pg_catalog.jsonb_array_elements(p_document -> 'slices') AS s
    UNION ALL
    SELECT 'composition:' || (c ->> 'checkId'), c -> 'evidence'
      FROM pg_catalog.jsonb_array_elements(p_document -> 'composition') AS c
    UNION ALL
    SELECT 'reversal:' || (c ->> 'checkId'), c -> 'evidence'
      FROM pg_catalog.jsonb_array_elements(p_document -> 'reversal') AS c
    UNION ALL
    SELECT 'runbook:' || (r ->> 'runbookId'), r -> 'evidence'
      FROM pg_catalog.jsonb_array_elements(p_document -> 'runbooks') AS r
  ), timed AS (
    SELECT label, item,
           (item ->> 'observedAt')::TIMESTAMPTZ AS observed,
           (item ->> 'expiresAt')::TIMESTAMPTZ AS expires
      FROM evidence
  ), sections(label, expected, actual) AS (
    SELECT 'slice',
           ARRAY['417', '418', '419', '420', '421', '422', '423', '424', '425', '426',
                 '427', '428', '429', '430', '431', '432', '433', '434', '435', '436'],
           ARRAY(SELECT s ->> 'sliceId' FROM pg_catalog.jsonb_array_elements(p_document -> 'slices') AS s)
    UNION ALL
    SELECT 'composition',
           ARRAY['identity_and_tenant_isolation', 'audit_redaction_and_replay',
                 'evals_models_budgets_and_approvals', 'protected_areas_and_sensitive_files',
                 'sandbox_and_network_containment', 'release_off_trigger_suppression',
                 'kill_switches_and_active_run_stop', 'runtime_and_session_durability',
                 'admin_workspace_and_global_panel', 'github_review_pr_and_merge_controls',
                 'subagents_context_and_workflows', 'monitors_memory_and_notifications',
                 'retention_holds_and_expiry', 'deployment_runtime_compatibility',
                 'observability_and_operator_access'],
           ARRAY(SELECT c ->> 'checkId' FROM pg_catalog.jsonb_array_elements(p_document -> 'composition') AS c)
    UNION ALL
    SELECT 'reversal',
           ARRAY['emergency_off', 'all_automation_stop', 'active_run_termination',
                 'force_approval', 'notification_pause', 'provider_and_credential_disable',
                 'deployment_rollback', 'model_policy_rollback', 'data_recovery'],
           ARRAY(SELECT c ->> 'checkId' FROM pg_catalog.jsonb_array_elements(p_document -> 'reversal') AS c)
    UNION ALL
    SELECT 'runbook',
           ARRAY['activation', 'approvals_and_budgets', 'audit_and_replay',
                 'emergency_and_kill_switches', 'notifications', 'retention_and_holds',
                 'rollback_and_recovery', 'state_inspection'],
           ARRAY(SELECT r ->> 'runbookId' FROM pg_catalog.jsonb_array_elements(p_document -> 'runbooks') AS r)
  ), found(blocker) AS (
    SELECT 'manifest_generated_time_invalid' WHERE v_generated > p_now
    UNION ALL
    SELECT 'manifest_expired' WHERE v_expires <= p_now
    UNION ALL
    SELECT 'manifest_freshness_window_too_long' WHERE v_expires - v_generated > INTERVAL '24 hours'
    UNION ALL
    SELECT x.label || '_contains_duplicates' FROM sections AS x
     WHERE pg_catalog.cardinality(x.actual) <> (SELECT pg_catalog.count(DISTINCT a) FROM pg_catalog.unnest(x.actual) AS a)
    UNION ALL
    SELECT x.label || '_missing:' || e FROM sections AS x, pg_catalog.unnest(x.expected) AS e
     WHERE NOT (e = ANY (x.actual))
    UNION ALL
    SELECT x.label || '_unexpected:' || a FROM sections AS x, pg_catalog.unnest(x.actual) AS a
     WHERE NOT (a = ANY (x.expected))
    UNION ALL
    SELECT 'slice_not_implemented:' || (s ->> 'sliceId')
      FROM pg_catalog.jsonb_array_elements(p_document -> 'slices') AS s
     WHERE s ->> 'status' <> 'implemented'
    UNION ALL
    SELECT 'slice_revision_mismatch:' || (s ->> 'sliceId')
      FROM pg_catalog.jsonb_array_elements(p_document -> 'slices') AS s
     WHERE s ->> 'implementationRevision' <> p_document -> 'target' ->> 'revision'
    UNION ALL
    SELECT 'runbook_path_mismatch:' || (r ->> 'runbookId')
      FROM pg_catalog.jsonb_array_elements(p_document -> 'runbooks') AS r
     WHERE r ->> 'path' IS DISTINCT FROM CASE r ->> 'runbookId'
             WHEN 'emergency_and_kill_switches' THEN 'docs/guides/operations/eve-emergency.md'
             WHEN 'rollback_and_recovery' THEN 'docs/guides/operations/eve-emergency.md'
             WHEN 'notifications' THEN 'docs/guides/operations/eve-operator-notifications.md'
             ELSE 'docs/guides/operations/eve-launch.md'
           END
    UNION ALL
    SELECT t.label || '_failed' FROM timed AS t WHERE t.item ->> 'result' <> 'passed'
    UNION ALL
    SELECT t.label || '_target_mismatch' FROM timed AS t WHERE t.item -> 'target' <> p_document -> 'target'
    UNION ALL
    SELECT t.label || '_invalid_observation_time' FROM timed AS t WHERE t.observed > p_now
    UNION ALL
    SELECT t.label || '_observed_after_manifest_generation' FROM timed AS t WHERE t.observed > v_generated
    UNION ALL
    SELECT t.label || '_observation_stale' FROM timed AS t WHERE t.observed < p_now - INTERVAL '24 hours'
    UNION ALL
    SELECT t.label || '_stale' FROM timed AS t WHERE t.expires <= p_now
    UNION ALL
    SELECT t.label || '_freshness_window_too_long' FROM timed AS t WHERE t.expires - t.observed > INTERVAL '24 hours'
  )
  SELECT pg_catalog.array_agg(DISTINCT f.blocker COLLATE "C" ORDER BY f.blocker COLLATE "C")
    INTO v_blockers
    FROM found AS f;
  RETURN pg_catalog.jsonb_build_object(
    'valid', TRUE,
    'contentHash', pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
      private.eve_launch_canonical('manifest', p_document), 'UTF8')), 'hex'),
    'evaluation', pg_catalog.jsonb_build_object(
      'blockers', pg_catalog.to_jsonb(COALESCE(v_blockers, ARRAY[]::TEXT[])),
      'evaluatedAt', pg_catalog.to_char(p_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'evidenceCount', pg_catalog.jsonb_array_length(p_document -> 'slices') * 2
        + pg_catalog.jsonb_array_length(p_document -> 'composition')
        + pg_catalog.jsonb_array_length(p_document -> 'reversal')
        + pg_catalog.jsonb_array_length(p_document -> 'runbooks'),
      'ready', v_blockers IS NULL
    )
  );
END;
$$;

COMMENT ON FUNCTION private.eve_launch_manifest_check(JSONB, TIMESTAMPTZ) IS
  'Checks a launch manifest against the server''s schema and answers '
  '{valid: false}, or {valid: true, contentHash, evaluation}: the SHA-256 of '
  'its canonical text, and its readiness at the time given, derived here as '
  'the server''s evaluator derives it (every slice, check and runbook present '
  'once, every evidence item passed, bound to the target and fresh). For the '
  'launch commands only (AL-2681).';

ALTER FUNCTION private.eve_launch_manifest_check(JSONB, TIMESTAMPTZ) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.eve_launch_manifest_check(JSONB, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.eve_launch_manifest_check(JSONB, TIMESTAMPTZ) TO tenant_guard;

-- 1c. What the server attests about the deployment it runs, for one
-- activation: written with the service key, read and spent by the
-- activation command alone.
CREATE TABLE private.eve_launch_runtime_attestations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  manifest_id UUID NOT NULL,
  operator_id UUID NOT NULL,
  target JSONB NOT NULL,
  attested_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  consumed_at TIMESTAMPTZ
);
ALTER TABLE private.eve_launch_runtime_attestations OWNER TO postgres;
ALTER TABLE private.eve_launch_runtime_attestations ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.eve_launch_runtime_attestations FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.eve_launch_runtime_attestations FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.attest_eve_launch_runtime(
  p_tenant_id UUID,
  p_manifest_id UUID,
  p_operator_id UUID,
  p_target JSONB
)
RETURNS UUID
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_id UUID;
BEGIN
  IF p_tenant_id IS NULL OR p_manifest_id IS NULL OR p_operator_id IS NULL
     OR NOT private.eve_launch_value_ok('target', p_target) THEN
    RAISE EXCEPTION 'invalid_eve_launch_runtime_attestation' USING ERRCODE = '22023';
  END IF;
  INSERT INTO private.eve_launch_runtime_attestations (tenant_id, manifest_id, operator_id, target)
  VALUES (p_tenant_id, p_manifest_id, p_operator_id, p_target)
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

COMMENT ON FUNCTION public.attest_eve_launch_runtime(UUID, UUID, UUID, JSONB) IS
  'The server records the launch target of the deployment it runs, for one '
  'activation of one manifest by one operator in one organization; the '
  'activation command spends it within five minutes (AL-2681).';

ALTER FUNCTION public.attest_eve_launch_runtime(UUID, UUID, UUID, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.attest_eve_launch_runtime(UUID, UUID, UUID, JSONB) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.attest_eve_launch_runtime(UUID, UUID, UUID, JSONB) TO service_role;

-- 1d. Whether a row exists in any organization, for the worker and the
-- budget grant, whose own reads see one organization.
CREATE FUNCTION private.eve_launch_manifest_tenant(p_manifest_id UUID)
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT m.tenant_id FROM public.eve_launch_manifests AS m WHERE m.id = p_manifest_id;
$$;

COMMENT ON FUNCTION private.eve_launch_manifest_tenant(UUID) IS
  'The organization of a launch manifest, or null when there is none. For '
  'tenant_guard''s manifest expiry only (AL-2681).';

ALTER FUNCTION private.eve_launch_manifest_tenant(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.eve_launch_manifest_tenant(UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.eve_launch_manifest_tenant(UUID) TO tenant_guard;

CREATE FUNCTION private.try_lock_eve_launch_manifest(p_tenant_id UUID, p_manifest_id UUID)
RETURNS BOOLEAN
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.eve_launch_manifests AS m
    WHERE m.id = p_manifest_id AND m.tenant_id = p_tenant_id
    FOR UPDATE SKIP LOCKED
  );
$$;
ALTER FUNCTION private.try_lock_eve_launch_manifest(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.try_lock_eve_launch_manifest(UUID, UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.try_lock_eve_launch_manifest(UUID, UUID) TO tenant_guard;

CREATE FUNCTION private.eve_budget_override_identity_used(p_override_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.eve_budget_emergency_overrides AS o WHERE o.id = p_override_id
  );
$$;

COMMENT ON FUNCTION private.eve_budget_override_identity_used(UUID) IS
  'Whether a budget emergency grant identity is used in any organization. For '
  'tenant_guard''s budget emergency grant only (AL-2681).';

ALTER FUNCTION private.eve_budget_override_identity_used(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.eve_budget_override_identity_used(UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.eve_budget_override_identity_used(UUID) TO tenant_guard;

-- 2. The one way Eve is stopped: emergency off, disable, a canary's expiry.
CREATE FUNCTION private.eve_release_stop(
  p_tenant_id UUID,
  p_mode TEXT,
  p_expected_state_version BIGINT,
  p_reason TEXT,
  p_actor_id TEXT,
  p_actor_profile_id UUID,
  p_actor_role TEXT,
  p_launch_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  governance public.eve_governance_state%ROWTYPE;
  launch public.eve_launch_records%ROWTYPE;
  next_switches JSONB;
  v_audit UUID;
BEGIN
  IF p_tenant_id IS NULL
     OR p_mode IS NULL
     OR p_mode NOT IN ('disable', 'emergency_off', 'canary_expired') THEN
    RAISE EXCEPTION 'invalid_eve_release_safety_control' USING ERRCODE = '22023';
  END IF;

  IF p_mode = 'canary_expired' THEN
    SELECT * INTO governance FROM public.eve_governance_state
     WHERE id = 'global' FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'missing_eve_governance_state' USING ERRCODE = 'P0002';
    END IF;
    SELECT * INTO launch FROM public.eve_launch_records AS l
     WHERE l.id = p_launch_id
       AND l.tenant_id = p_tenant_id
       AND l.status = 'active'
       AND l.canary_deadline <= pg_catalog.now()
     FOR UPDATE;
    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object('expired', FALSE);
    END IF;
    UPDATE public.eve_governance_state SET
      release_enabled = FALSE, emergency_off = TRUE,
      kill_switch_state = pg_catalog.jsonb_set(
        pg_catalog.jsonb_set(kill_switch_state, '{all_automation}', 'true'::JSONB, FALSE),
        '{active_runs}', 'true'::JSONB, FALSE
      ),
      state_version = state_version + 1, updated_at = pg_catalog.now()
    WHERE id = 'global' RETURNING * INTO governance;
    INSERT INTO public.eve_audit_events (
      tenant_id, actor_id, identity_mode, initiator_type, initiator_id,
      policy_id, policy_status, governance_state_version, action, target,
      result, model_role, evidence_summary, change_summary, decision_summary,
      debug_metadata, redaction_version
    ) VALUES (
      launch.tenant_id, 'eve-launch-watchdog', 'service', 'schedule',
      launch.id::TEXT, 'eve-final-launch-v1', governance.policy_status,
      governance.state_version, 'launch.canary_expired', 'launch:' || launch.id,
      'failed', 'not_used',
      pg_catalog.jsonb_build_object('reason', 'canary_deadline_expired')::TEXT,
      pg_catalog.jsonb_build_object('releaseEnabled', FALSE, 'emergencyOff', TRUE)::TEXT,
      'The bounded canary expired, so Eve failed closed through emergency-off.',
      pg_catalog.jsonb_build_object('operation', 'expire_eve_launch_canary'), 'eve-audit-v1'
    ) RETURNING id INTO v_audit;
    UPDATE public.eve_launch_records SET
      status = 'rolled_back',
      canary_results = pg_catalog.jsonb_build_object('deadlineExpired', TRUE),
      close_audit_id = v_audit, closed_at = pg_catalog.now()
    WHERE id = launch.id;
    UPDATE public.eve_launch_manifests SET status = 'rolled_back'
    WHERE id = launch.manifest_id;
    RETURN pg_catalog.jsonb_build_object('expired', TRUE);
  END IF;

  IF NOT public.is_eve_launch_safe_text(p_reason) THEN
    RAISE EXCEPTION 'invalid_eve_release_safety_control' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO governance FROM public.eve_governance_state
   WHERE id = 'global' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'missing_eve_governance_state' USING ERRCODE = 'P0002';
  END IF;
  IF governance.state_version IS DISTINCT FROM p_expected_state_version THEN
    RAISE EXCEPTION 'stale_eve_governance_state' USING ERRCODE = '40001';
  END IF;
  next_switches := governance.kill_switch_state;
  IF p_mode = 'emergency_off' THEN
    next_switches := pg_catalog.jsonb_set(next_switches, '{all_automation}', 'true'::JSONB, FALSE);
    next_switches := pg_catalog.jsonb_set(next_switches, '{active_runs}', 'true'::JSONB, FALSE);
  END IF;
  UPDATE public.eve_governance_state SET
    release_enabled = FALSE,
    emergency_off = CASE WHEN p_mode = 'emergency_off' THEN TRUE ELSE emergency_off END,
    kill_switch_state = next_switches,
    state_version = state_version + 1,
    updated_by_profile_id = p_actor_profile_id,
    updated_at = pg_catalog.now()
  WHERE id = 'global' RETURNING * INTO governance;
  INSERT INTO public.eve_audit_events (
    tenant_id, actor_id, actor_profile_id, actor_role, identity_mode,
    initiator_type, initiator_id, policy_id, policy_status,
    governance_state_version, action, target, result, model_role,
    evidence_summary, change_summary, decision_summary, debug_metadata,
    redaction_version
  ) VALUES (
    p_tenant_id, p_actor_id, p_actor_profile_id, p_actor_role,
    'admin', 'authenticated_admin', p_actor_id, 'eve-final-launch-v1',
    governance.policy_status, governance.state_version,
    'launch.safety_control', 'eve:global', 'succeeded', 'not_used',
    pg_catalog.jsonb_build_object('mode', p_mode, 'reason', pg_catalog.btrim(p_reason))::TEXT,
    pg_catalog.jsonb_build_object(
      'releaseEnabled', governance.release_enabled,
      'emergencyOff', governance.emergency_off,
      'stateVersion', governance.state_version
    )::TEXT,
    'An authorized human used the existing Eve stop or emergency boundary.',
    pg_catalog.jsonb_build_object('operation', 'eve_release_stop'), 'eve-audit-v1'
  ) RETURNING id INTO v_audit;
  UPDATE public.eve_launch_manifests SET status = 'rolled_back'
  WHERE id IN (
    SELECT l.manifest_id FROM public.eve_launch_records AS l
    WHERE l.status = 'active'
  ) AND status = 'active';
  UPDATE public.eve_launch_records SET
    status = 'rolled_back', closed_at = pg_catalog.now(),
    close_audit_id = v_audit,
    canary_results = pg_catalog.jsonb_build_object('safetyControlTriggered', TRUE)
  WHERE status = 'active';
  RETURN pg_catalog.jsonb_build_object('stateVersion', governance.state_version);
END;
$$;

COMMENT ON FUNCTION private.eve_release_stop(UUID, TEXT, BIGINT, TEXT, TEXT, UUID, TEXT, UUID) IS
  'Stops Eve for the whole platform (AL-2681): disable or emergency off, '
  'checked against the governance version and audited in the organization '
  'given, rolling back every active launch; or the expiry of one due canary '
  'of that organization. Called by the guard''s emergency off and canary '
  'expiry, the platform release control, and the older build''s '
  'public.set_eve_release_safety_control.';

ALTER FUNCTION private.eve_release_stop(UUID, TEXT, BIGINT, TEXT, TEXT, UUID, TEXT, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.eve_release_stop(UUID, TEXT, BIGINT, TEXT, TEXT, UUID, TEXT, UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.eve_release_stop(UUID, TEXT, BIGINT, TEXT, TEXT, UUID, TEXT, UUID) TO tenant_guard;

-- 3. The older build's safety control keeps emergency off and disable only.
CREATE OR REPLACE FUNCTION public.set_eve_release_safety_control(
  p_tenant_id UUID, p_mode TEXT, p_expected_state_version BIGINT,
  p_reason TEXT, p_audit_id UUID, p_actor_id TEXT, p_actor_profile_id UUID,
  p_actor_role TEXT, p_initiator_type TEXT, p_initiator_id TEXT
) RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF auth.role() <> 'service_role' THEN RAISE EXCEPTION 'eve_launch_service_role_required'; END IF;
  IF p_mode NOT IN ('disable', 'emergency_off')
    OR NOT public.is_eve_launch_safe_text(p_reason)
  THEN RAISE EXCEPTION 'invalid_eve_release_safety_control'; END IF;
  PERFORM public.assert_eve_launch_profile(p_tenant_id, p_actor_profile_id, p_actor_role);
  IF p_mode = 'emergency_off' THEN
    IF p_actor_role NOT IN ('admin', 'super_admin') THEN RAISE EXCEPTION 'eve_launch_safety_permission_required'; END IF;
  ELSIF p_actor_role <> 'super_admin' THEN
    RAISE EXCEPTION 'eve_launch_safety_permission_required';
  END IF;
  RETURN private.eve_release_stop(
    p_tenant_id, p_mode, p_expected_state_version, p_reason, p_actor_id,
    p_actor_profile_id, p_actor_role, NULL
  );
END;
$$;

COMMENT ON FUNCTION public.set_eve_release_safety_control(UUID, TEXT, BIGINT, TEXT, UUID, TEXT, UUID, TEXT, TEXT, TEXT) IS
  'Kept for the build before AL-2681 C until it is gone: emergency off and '
  'disable through private.eve_release_stop. Clearing emergency off is now '
  'the platform command set_eve_release_control alone.';

-- 4. The old launch functions and the old budget grants go.
DROP FUNCTION public.create_eve_launch_manifest(UUID, UUID, JSONB, JSONB, TEXT, UUID, TEXT, UUID, TEXT, TEXT, TEXT);
DROP FUNCTION public.grant_eve_launch_permission(UUID, UUID, TEXT, BOOLEAN, TEXT, UUID, TEXT, UUID, TEXT, TEXT, TEXT);
DROP FUNCTION public.review_eve_launch_manifest(UUID, UUID, TEXT, TEXT, TEXT, UUID, TEXT, UUID, TEXT, TEXT, TEXT);
DROP FUNCTION public.activate_eve_launch_manifest(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, BIGINT, TEXT, TEXT, BIGINT, TEXT, UUID, TEXT, UUID, TEXT, TEXT, TEXT);
DROP FUNCTION public.close_eve_launch_canary(UUID, UUID, TEXT, JSONB, TEXT, UUID, TEXT, UUID, TEXT, TEXT, TEXT);
DROP FUNCTION public.expire_eve_launch_manifests(INTEGER);
DROP FUNCTION public.has_eve_launch_permission(UUID, UUID, TEXT);
DROP FUNCTION public.apply_eve_budget_emergency_override(UUID, TEXT, TEXT, BIGINT, BIGINT, BIGINT, BIGINT, TIMESTAMPTZ, TEXT, UUID, TEXT, UUID, TEXT, UUID, TEXT, TEXT);
DROP FUNCTION public.create_eve_budget_emergency_override(TEXT, TEXT, BIGINT, BIGINT, BIGINT, BIGINT, TIMESTAMPTZ, TEXT, UUID, TEXT, UUID, TEXT, UUID, TEXT, TEXT);

-- 5. What the guard may do for the commands, and the policies that admit it.
GRANT SELECT, INSERT, DELETE ON TABLE public.eve_launch_manifests TO tenant_guard;
GRANT SELECT (id, tenant_id) ON TABLE public.eve_launch_records TO tenant_guard;
GRANT SELECT, INSERT ON TABLE public.eve_budget_emergency_overrides TO tenant_guard;
GRANT INSERT (tenant_id, actor_profile_id, action_id, target_key, trust_zone,
    write_class, decision, reason, budget_id)
  ON TABLE public.eve_policy_decisions TO tenant_guard;

CREATE POLICY tenant_guard_isolation
  ON public.eve_launch_manifests
  FOR ALL
  TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE POLICY tenant_guard_isolation
  ON public.eve_launch_records
  FOR ALL
  TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE POLICY tenant_guard_isolation
  ON public.eve_budget_emergency_overrides
  FOR ALL
  TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE POLICY tenant_guard_isolation
  ON public.eve_policy_decisions
  FOR ALL
  TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

-- 6. The guard's commands.
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.create_eve_launch_manifest(
  p_tenant_id UUID,
  p_manifest_id UUID,
  p_document JSONB,
  p_content_hash TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_profile UUID;
  v_version BIGINT;
  v_status TEXT;
  v_check JSONB;
  v_evaluation JSONB;
  v_ready BOOLEAN;
  v_result TEXT;
  v_audit UUID;
  v_manifest public.eve_launch_manifests%ROWTYPE;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'eve.manage');
  v_profile := private.caller_profile_id();
  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'eve: the caller has no profile' USING ERRCODE = '42501';
  END IF;
  v_check := private.eve_launch_manifest_check(p_document, pg_catalog.now());
  IF p_manifest_id IS NULL OR (v_check ->> 'valid')::BOOLEAN IS NOT TRUE THEN
    RAISE EXCEPTION 'invalid_eve_launch_manifest' USING ERRCODE = '22023';
  END IF;
  IF p_content_hash IS DISTINCT FROM v_check ->> 'contentHash' THEN
    RAISE EXCEPTION 'eve_launch_manifest_hash_mismatch' USING ERRCODE = '22023';
  END IF;
  v_evaluation := v_check -> 'evaluation';
  v_version := private.eve_governance_version();
  v_status := COALESCE(private.eve_governance_policy_status(), 'unavailable');
  v_ready := (v_evaluation ->> 'ready')::BOOLEAN;
  v_result := CASE WHEN v_ready THEN 'succeeded' ELSE 'blocked' END;

  INSERT INTO public.eve_audit_events (
    tenant_id, actor_id, actor_profile_id, actor_role, identity_mode,
    initiator_type, initiator_id, policy_id, policy_status,
    governance_state_version, action, target, result, tool_name, model_role,
    evidence_summary, change_summary, decision_summary, debug_metadata,
    redaction_version
  ) VALUES (
    v_ctx.tenant_id, v_ctx.actor_id::TEXT, v_profile, 'admin',
    'admin', 'authenticated_admin', v_ctx.actor_id::TEXT, 'eve-final-launch-v1',
    v_status, v_version,
    'launch.manifest_created',
    'launch-target:' || (p_document -> 'target' ->> 'environment') || ':' ||
      (p_document -> 'target' ->> 'deploymentId'),
    v_result,
    'eve_launch_control', 'not_used',
    pg_catalog.jsonb_build_object(
      'blockers', v_evaluation -> 'blockers', 'contentHash', p_content_hash,
      'evidenceCount', v_evaluation -> 'evidenceCount',
      'ready', v_evaluation -> 'ready',
      'revision', p_document -> 'target' -> 'revision'
    )::TEXT,
    pg_catalog.jsonb_build_object('stateChanged', FALSE)::TEXT,
    'launch.manifest_created ' || v_result
      || '. Rationale: An authorized human performed an Eve launch review step. '
      || 'Policy: eve-final-launch-v1 (' || v_status || '). '
      || 'Risk: Production autonomy release boundary. '
      || 'Follow-up: Keep the release switch off or use the emergency control path.',
    '{}'::JSONB, 'eve-audit-v1'
  ) RETURNING id INTO v_audit;

  INSERT INTO public.eve_launch_manifests (
    id, tenant_id, status, content_hash, environment, revision, deployment_id,
    migration_version, governance_state_version, policy_version,
    model_policy_revision, eval_config_revision, generated_at, expires_at,
    document, evaluation, audit_id, created_by_profile_id,
    retention_expires_at
  ) VALUES (
    p_manifest_id, v_ctx.tenant_id,
    CASE WHEN v_ready THEN 'evidence_passed' ELSE 'not_ready' END,
    p_content_hash, p_document -> 'target' ->> 'environment',
    p_document -> 'target' ->> 'revision',
    p_document -> 'target' ->> 'deploymentId',
    p_document -> 'target' ->> 'migrationVersion',
    (p_document -> 'target' ->> 'governanceStateVersion')::NUMERIC::BIGINT,
    (p_document -> 'target' ->> 'policyVersion')::NUMERIC::BIGINT,
    p_document -> 'target' ->> 'modelPolicyRevision',
    p_document -> 'target' ->> 'evalConfigRevision',
    (p_document ->> 'generatedAt')::TIMESTAMPTZ,
    (p_document ->> 'expiresAt')::TIMESTAMPTZ,
    p_document, v_evaluation, v_audit, v_profile,
    pg_catalog.now() + INTERVAL '365 days'
  ) RETURNING * INTO v_manifest;

  RETURN pg_catalog.to_jsonb(v_manifest);
END;
$$;

CREATE FUNCTION tenant_guard.engage_eve_emergency_off(
  p_tenant_id UUID,
  p_expected_state_version BIGINT,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_profile UUID;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'eve.manage');
  v_profile := private.caller_profile_id();
  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'eve: the caller has no profile' USING ERRCODE = '42501';
  END IF;
  RETURN private.eve_release_stop(
    v_ctx.tenant_id, 'emergency_off', p_expected_state_version, p_reason,
    v_ctx.actor_id::TEXT, v_profile, 'admin', NULL
  );
END;
$$;

CREATE FUNCTION tenant_guard.apply_eve_budget_emergency_override(
  p_tenant_id UUID,
  p_override_id UUID,
  p_scope_type TEXT,
  p_scope_id TEXT,
  p_additional_requests BIGINT,
  p_additional_usd_micros BIGINT,
  p_additional_input_tokens BIGINT,
  p_additional_output_tokens BIGINT,
  p_expires_at TIMESTAMPTZ,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_profile UUID;
  v_budget UUID;
  first_grant public.eve_budget_emergency_overrides%ROWTYPE;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'eve.manage');
  v_profile := private.caller_profile_id();
  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'eve: the caller has no profile' USING ERRCODE = '42501';
  END IF;
  IF p_override_id IS NULL THEN
    RAISE EXCEPTION 'invalid_eve_budget_emergency_override' USING ERRCODE = '22023';
  END IF;
  IF NOT private.eve_policy_permission_held(v_ctx.tenant_id, v_profile, 'budget.emergency_override') THEN
    RAISE EXCEPTION 'eve_budget_override_permission_required' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('eve_budget_emergency_override:' || p_override_id::TEXT, 0)
  );

  IF private.eve_budget_override_identity_used(p_override_id) THEN
    SELECT * INTO first_grant FROM public.eve_budget_emergency_overrides AS o
     WHERE o.id = p_override_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'eve_budget_override_identity_reused' USING ERRCODE = '23505';
    END IF;
    v_budget := private.eve_operational_budget_id(p_scope_type, p_scope_id);
  ELSE
    v_budget := private.eve_operational_budget_id(p_scope_type, p_scope_id);
    IF v_budget IS NULL THEN
      RAISE EXCEPTION 'missing_eve_operational_budget' USING ERRCODE = 'P0002';
    END IF;
    IF p_expires_at IS NULL
       OR p_expires_at <= pg_catalog.now() OR p_expires_at > pg_catalog.now() + INTERVAL '24 hours'
       OR p_additional_requests IS NULL OR p_additional_requests NOT BETWEEN 0 AND 1000
       OR p_additional_usd_micros IS NULL OR p_additional_usd_micros NOT BETWEEN 0 AND 100000000
       OR p_additional_input_tokens IS NULL OR p_additional_input_tokens NOT BETWEEN 0 AND 2000000
       OR p_additional_output_tokens IS NULL OR p_additional_output_tokens NOT BETWEEN 0 AND 2000000
       OR p_additional_requests + p_additional_usd_micros + p_additional_input_tokens + p_additional_output_tokens <= 0
       OR NOT public.is_eve_launch_safe_text(p_reason)
    THEN
      RAISE EXCEPTION 'invalid_eve_budget_emergency_override' USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.eve_budget_emergency_overrides (
      id, tenant_id, budget_id, additional_requests, additional_usd_micros,
      additional_input_tokens, additional_output_tokens, reason, expires_at,
      created_by_profile_id
    ) VALUES (
      p_override_id, v_ctx.tenant_id, v_budget, p_additional_requests,
      p_additional_usd_micros, p_additional_input_tokens,
      p_additional_output_tokens, pg_catalog.btrim(p_reason), p_expires_at,
      v_profile
    )
    ON CONFLICT (id) DO NOTHING;
    IF FOUND THEN
      INSERT INTO public.eve_policy_decisions (
        tenant_id, actor_profile_id, action_id, target_key, trust_zone,
        write_class, decision, reason, budget_id
      ) VALUES (
        v_ctx.tenant_id, v_profile, 'budget.emergency_override',
        p_scope_type || ':' || p_scope_id, 'product_admin', 'operational',
        'override', 'permissioned_bounded_emergency_override', v_budget
      );
      INSERT INTO public.eve_audit_events (
        tenant_id, actor_id, actor_profile_id, actor_role, identity_mode,
        initiator_type, initiator_id, policy_id, policy_status, action, target,
        result, model_role, evidence_summary, change_summary, decision_summary,
        debug_metadata, redaction_version
      ) VALUES (
        v_ctx.tenant_id, v_ctx.actor_id::TEXT, v_profile, 'admin', 'admin',
        'authenticated_admin', v_ctx.actor_id::TEXT, 'eve-approval-budget',
        'override', 'budget.emergency_override',
        'budget:' || p_scope_type || ':' || p_scope_id, 'succeeded', 'not_used',
        pg_catalog.jsonb_build_object(
          'trustZone', 'product_admin', 'writeClass', 'operational',
          'reason', 'permissioned_bounded_emergency_override',
          'overrideId', p_override_id,
          'justification', pg_catalog.btrim(p_reason)
        )::TEXT,
        pg_catalog.jsonb_build_object('decision', 'override')::TEXT,
        'budget.emergency_override succeeded. Rationale: '
          || 'permissioned_bounded_emergency_override. Policy: '
          || 'eve-approval-budget (override).',
        pg_catalog.jsonb_build_object(
          'source', 'eve_approval_budget_rpc', 'trustZone', 'product_admin',
          'writeClass', 'operational'
        ),
        'eve-audit-v1'
      );
      RETURN pg_catalog.jsonb_build_object('overrideId', p_override_id);
    END IF;
    SELECT * INTO first_grant FROM public.eve_budget_emergency_overrides AS o
     WHERE o.id = p_override_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'eve_budget_override_identity_reused' USING ERRCODE = '23505';
    END IF;
  END IF;

  IF first_grant.tenant_id IS DISTINCT FROM v_ctx.tenant_id
     OR first_grant.created_by_profile_id IS DISTINCT FROM v_profile
     OR first_grant.budget_id IS DISTINCT FROM v_budget
     OR first_grant.additional_requests IS DISTINCT FROM p_additional_requests
     OR first_grant.additional_usd_micros IS DISTINCT FROM p_additional_usd_micros
     OR first_grant.additional_input_tokens IS DISTINCT FROM p_additional_input_tokens
     OR first_grant.additional_output_tokens IS DISTINCT FROM p_additional_output_tokens
     OR first_grant.expires_at IS DISTINCT FROM p_expires_at
     OR first_grant.reason IS DISTINCT FROM pg_catalog.btrim(p_reason)
  THEN
    RAISE EXCEPTION 'eve_budget_override_identity_reused' USING ERRCODE = '23505';
  END IF;
  RETURN pg_catalog.jsonb_build_object('overrideId', p_override_id);
END;
$$;

CREATE FUNCTION tenant_guard.expire_eve_launch_canary(
  p_tenant_id UUID,
  p_launch_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_answer JSONB;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  IF NOT EXISTS (
    SELECT 1 FROM public.eve_launch_records AS l WHERE l.id = p_launch_id
  ) THEN
    RAISE EXCEPTION 'expire_eve_launch_canary: launch not found'
      USING ERRCODE = '42501';
  END IF;
  v_answer := private.eve_release_stop(
    tenant_guard.current_tenant_id(), 'canary_expired', NULL, NULL, NULL,
    NULL, NULL, p_launch_id
  );
  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'launch_id', p_launch_id,
    'expired', COALESCE((v_answer ->> 'expired')::BOOLEAN, FALSE)
  );
END;
$$;

CREATE FUNCTION tenant_guard.expire_eve_launch_manifest(
  p_tenant_id UUID,
  p_manifest_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_timeout TEXT;
  v_busy BOOLEAN;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_busy := FALSE;
  v_timeout := pg_catalog.current_setting('lock_timeout');
  PERFORM pg_catalog.set_config('lock_timeout', '2s', TRUE);
  BEGIN
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('eve_retention:record_hold_expiry', 0));
  EXCEPTION WHEN lock_not_available THEN
    v_busy := TRUE;
  END;
  PERFORM pg_catalog.set_config('lock_timeout', v_timeout, TRUE);

  IF v_busy OR NOT private.try_lock_eve_launch_manifest(tenant_guard.current_tenant_id(), p_manifest_id) THEN
    IF EXISTS (SELECT 1 FROM public.eve_launch_manifests AS m WHERE m.id = p_manifest_id) THEN
      RETURN pg_catalog.jsonb_build_object(
        'tenant_id', tenant_guard.current_tenant_id(), 'manifest_id', p_manifest_id,
        'removed', FALSE, 'busy', TRUE
      );
    END IF;
    IF private.eve_launch_manifest_tenant(p_manifest_id) IS NULL THEN
      RETURN pg_catalog.jsonb_build_object(
        'tenant_id', tenant_guard.current_tenant_id(), 'manifest_id', p_manifest_id,
        'removed', FALSE, 'gone', TRUE
      );
    END IF;
    RAISE EXCEPTION 'expire_eve_launch_manifest: manifest not found' USING ERRCODE = '42501';
  END IF;
  DELETE FROM public.eve_launch_manifests AS m
   WHERE m.id = p_manifest_id
     AND m.retention_expires_at <= pg_catalog.clock_timestamp()
     AND m.status IN ('not_ready', 'evidence_passed', 'completed', 'rolled_back', 'expired')
     AND NOT EXISTS (
       SELECT 1
         FROM public.eve_retention_holds AS h
        WHERE h.tenant_id = tenant_guard.current_tenant_id()
          AND h.status = 'active'
          AND h.scope_type = 'category'
          AND h.target_id = m.retention_category
     );
  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'tenant_id', tenant_guard.current_tenant_id(),
      'manifest_id', p_manifest_id,
      'removed', TRUE
    );
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'manifest_id', p_manifest_id,
    'removed', FALSE
  );
END;
$$;

REVOKE ALL ON FUNCTION
  tenant_guard.create_eve_launch_manifest(UUID, UUID, JSONB, TEXT),
  tenant_guard.engage_eve_emergency_off(UUID, BIGINT, TEXT),
  tenant_guard.apply_eve_budget_emergency_override(UUID, UUID, TEXT, TEXT, BIGINT, BIGINT, BIGINT, BIGINT, TIMESTAMPTZ, TEXT),
  tenant_guard.expire_eve_launch_canary(UUID, UUID),
  tenant_guard.expire_eve_launch_manifest(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
  tenant_guard.create_eve_launch_manifest(UUID, UUID, JSONB, TEXT),
  tenant_guard.engage_eve_emergency_off(UUID, BIGINT, TEXT),
  tenant_guard.apply_eve_budget_emergency_override(UUID, UUID, TEXT, TEXT, BIGINT, BIGINT, BIGINT, BIGINT, TIMESTAMPTZ, TEXT)
  TO authenticated;

GRANT EXECUTE ON FUNCTION
  tenant_guard.expire_eve_launch_canary(UUID, UUID),
  tenant_guard.expire_eve_launch_manifest(UUID, UUID)
  TO service_role;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

-- 7. The platform commands.
CREATE FUNCTION platform.set_eve_release_control(
  p_tenant_id UUID,
  p_mode TEXT,
  p_expected_state_version BIGINT,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_operator UUID := platform.require_operator();
  v_profile UUID;
  governance public.eve_governance_state%ROWTYPE;
BEGIN
  v_profile := private.eve_launch_operator_profile(p_tenant_id, v_operator);
  IF p_mode IS NULL OR p_mode NOT IN ('disable', 'clear_emergency') THEN
    RAISE EXCEPTION 'invalid_eve_release_safety_control' USING ERRCODE = '22023';
  END IF;
  IF p_mode = 'disable' THEN
    RETURN private.eve_release_stop(
      p_tenant_id, 'disable', p_expected_state_version, p_reason,
      v_operator::TEXT, v_profile, 'super_admin', NULL
    );
  END IF;
  IF NOT public.is_eve_launch_safe_text(p_reason) THEN
    RAISE EXCEPTION 'invalid_eve_release_safety_control' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO governance FROM public.eve_governance_state
   WHERE id = 'global' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'missing_eve_governance_state' USING ERRCODE = 'P0002';
  END IF;
  IF governance.state_version IS DISTINCT FROM p_expected_state_version THEN
    RAISE EXCEPTION 'stale_eve_governance_state' USING ERRCODE = '40001';
  END IF;
  UPDATE public.eve_governance_state SET
    release_enabled = FALSE,
    emergency_off = FALSE,
    state_version = state_version + 1,
    updated_by_profile_id = v_profile,
    updated_at = pg_catalog.now()
  WHERE id = 'global' RETURNING * INTO governance;
  INSERT INTO public.eve_audit_events (
    tenant_id, actor_id, actor_profile_id, actor_role, identity_mode,
    initiator_type, initiator_id, policy_id, policy_status,
    governance_state_version, action, target, result, model_role,
    evidence_summary, change_summary, decision_summary, debug_metadata,
    redaction_version
  ) VALUES (
    p_tenant_id, v_operator::TEXT, v_profile, 'super_admin',
    'admin', 'authenticated_admin', v_operator::TEXT, 'eve-final-launch-v1',
    governance.policy_status, governance.state_version,
    'launch.safety_control', 'eve:global', 'succeeded', 'not_used',
    pg_catalog.jsonb_build_object('mode', p_mode, 'reason', pg_catalog.btrim(p_reason))::TEXT,
    pg_catalog.jsonb_build_object(
      'releaseEnabled', governance.release_enabled,
      'emergencyOff', governance.emergency_off,
      'stateVersion', governance.state_version
    )::TEXT,
    'An authorized human used the existing Eve stop or emergency boundary.',
    pg_catalog.jsonb_build_object('operation', 'set_eve_release_control'), 'eve-audit-v1'
  );
  RETURN pg_catalog.jsonb_build_object('stateVersion', governance.state_version);
END;
$$;

CREATE FUNCTION platform.grant_eve_launch_permission(
  p_tenant_id UUID,
  p_profile_id UUID,
  p_permission TEXT,
  p_enabled BOOLEAN,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_operator UUID := platform.require_operator();
  v_profile UUID;
BEGIN
  v_profile := private.eve_launch_operator_profile(p_tenant_id, v_operator);
  IF p_profile_id IS NULL OR p_permission IS NULL
     OR p_permission NOT IN ('release.review', 'release.activate')
     OR p_enabled IS NULL OR NOT public.is_eve_launch_safe_text(p_reason) THEN
    RAISE EXCEPTION 'invalid_eve_launch_permission' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (
    SELECT 1
      FROM public.profiles AS p
      JOIN authz.memberships AS m ON m.user_id = p.user_id
     WHERE p.id = p_profile_id
       AND m.tenant_id = p_tenant_id
       AND m.is_active
       AND m.revoked_at IS NULL
       AND private.is_platform_operator(p.user_id)
  ) THEN
    RAISE EXCEPTION 'missing_eve_launch_grantee' USING ERRCODE = 'P0002';
  END IF;
  INSERT INTO public.eve_launch_permission_grants (
    tenant_id, profile_id, permission, is_active, granted_by_profile_id, reason
  ) VALUES (
    p_tenant_id, p_profile_id, p_permission, p_enabled, v_profile, pg_catalog.btrim(p_reason)
  ) ON CONFLICT (tenant_id, profile_id, permission) DO UPDATE SET
    is_active = EXCLUDED.is_active,
    granted_by_profile_id = EXCLUDED.granted_by_profile_id,
    reason = EXCLUDED.reason,
    updated_at = pg_catalog.now();
  INSERT INTO public.eve_audit_events (
    tenant_id, actor_id, actor_profile_id, actor_role, identity_mode,
    initiator_type, initiator_id, policy_id, policy_status, action, target,
    result, model_role, evidence_summary, change_summary, decision_summary,
    debug_metadata, redaction_version
  ) VALUES (
    p_tenant_id, v_operator::TEXT, v_profile, 'super_admin',
    'admin', 'authenticated_admin', v_operator::TEXT, 'eve-final-launch-v1',
    'permission_checked', 'launch.permission_set',
    'launch_permission:' || p_permission || ':' || p_profile_id,
    'succeeded', 'not_used',
    pg_catalog.jsonb_build_object('permission', p_permission, 'reason', pg_catalog.btrim(p_reason))::TEXT,
    pg_catalog.jsonb_build_object('enabled', p_enabled)::TEXT,
    'A platform owner deliberately changed a dedicated Eve launch permission.',
    pg_catalog.jsonb_build_object('operation', 'grant_eve_launch_permission'), 'eve-audit-v1'
  );
  RETURN pg_catalog.jsonb_build_object(
    'profileId', p_profile_id,
    'permission', p_permission,
    'enabled', p_enabled
  );
END;
$$;

CREATE FUNCTION platform.review_eve_launch_manifest(
  p_tenant_id UUID,
  p_manifest_id UUID,
  p_reviewer_role TEXT,
  p_decision TEXT,
  p_summary TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_operator UUID := platform.require_operator();
  v_profile UUID;
  v_audit UUID;
  manifest public.eve_launch_manifests%ROWTYPE;
  approval_count INTEGER;
  role_count INTEGER;
  rejection_count INTEGER;
  review_created_at TIMESTAMPTZ;
BEGIN
  v_profile := private.eve_launch_operator_profile(p_tenant_id, v_operator);
  IF p_reviewer_role IS NULL OR p_reviewer_role NOT IN ('release', 'security')
     OR p_decision IS NULL OR p_decision NOT IN ('approved', 'rejected')
     OR NOT public.is_eve_launch_safe_text(p_summary) THEN
    RAISE EXCEPTION 'invalid_eve_launch_review' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.eve_launch_permission_grants AS g
     WHERE g.tenant_id = p_tenant_id AND g.profile_id = v_profile
       AND g.permission = 'release.review' AND g.is_active
  ) THEN
    RAISE EXCEPTION 'eve_launch_review_permission_required' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO manifest FROM public.eve_launch_manifests AS m
   WHERE m.id = p_manifest_id AND m.tenant_id = p_tenant_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'missing_eve_launch_manifest' USING ERRCODE = 'P0002';
  END IF;
  IF v_profile = manifest.created_by_profile_id THEN
    RAISE EXCEPTION 'eve_launch_reviewer_not_independent' USING ERRCODE = '55000';
  END IF;
  IF manifest.status NOT IN ('evidence_passed', 'ready')
     OR manifest.expires_at <= pg_catalog.now()
     OR (manifest.evaluation ->> 'ready')::BOOLEAN IS NOT TRUE THEN
    RAISE EXCEPTION 'eve_launch_not_ready' USING ERRCODE = '55000';
  END IF;
  INSERT INTO public.eve_audit_events (
    tenant_id, actor_id, actor_profile_id, actor_role, identity_mode,
    initiator_type, initiator_id, policy_id, policy_status,
    governance_state_version, action, target, result, model_role,
    evidence_summary, change_summary, decision_summary, debug_metadata,
    redaction_version
  ) VALUES (
    p_tenant_id, v_operator::TEXT, v_profile, 'super_admin',
    'admin', 'authenticated_admin', v_operator::TEXT, 'eve-final-launch-v1',
    'reviewed', manifest.governance_state_version, 'launch.manifest_reviewed',
    'launch_manifest:' || p_manifest_id,
    CASE WHEN p_decision = 'approved' THEN 'succeeded' ELSE 'blocked' END,
    'not_used', pg_catalog.jsonb_build_object('reviewerRole', p_reviewer_role)::TEXT,
    pg_catalog.jsonb_build_object('decision', p_decision)::TEXT,
    'A permissioned human reviewed target-bound launch evidence.',
    pg_catalog.jsonb_build_object('summary', pg_catalog.btrim(p_summary)), 'eve-audit-v1'
  ) RETURNING id INTO v_audit;
  INSERT INTO public.eve_launch_reviews (
    tenant_id, manifest_id, reviewer_profile_id, reviewer_role, decision,
    summary, audit_id
  ) VALUES (
    p_tenant_id, p_manifest_id, v_profile, p_reviewer_role,
    p_decision, pg_catalog.btrim(p_summary), v_audit
  ) ON CONFLICT (manifest_id, reviewer_profile_id) DO UPDATE SET
    reviewer_role = EXCLUDED.reviewer_role,
    decision = EXCLUDED.decision,
    summary = EXCLUDED.summary,
    audit_id = EXCLUDED.audit_id,
    updated_at = pg_catalog.now()
  RETURNING created_at INTO review_created_at;
  SELECT
    pg_catalog.count(*) FILTER (WHERE r.decision = 'approved'),
    pg_catalog.count(DISTINCT r.reviewer_role) FILTER (WHERE r.decision = 'approved'),
    pg_catalog.count(*) FILTER (WHERE r.decision = 'rejected')
  INTO approval_count, role_count, rejection_count
  FROM public.eve_launch_reviews AS r WHERE r.manifest_id = p_manifest_id;
  UPDATE public.eve_launch_manifests SET
    status = CASE
      WHEN rejection_count = 0 AND approval_count >= 2 AND role_count = 2 THEN 'ready'
      WHEN rejection_count > 0 THEN 'not_ready'
      ELSE 'evidence_passed'
    END
  WHERE id = p_manifest_id;
  RETURN pg_catalog.jsonb_build_object(
    'manifestId', p_manifest_id,
    'reviewerProfileId', v_profile,
    'reviewerRole', p_reviewer_role,
    'decision', p_decision,
    'summary', pg_catalog.btrim(p_summary),
    'createdAt', review_created_at
  );
END;
$$;

CREATE FUNCTION platform.activate_eve_launch_manifest(
  p_tenant_id UUID,
  p_manifest_id UUID,
  p_content_hash TEXT,
  p_attestation_id UUID,
  p_expected_state_version BIGINT,
  p_justification TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_operator UUID := platform.require_operator();
  v_profile UUID;
  v_audit UUID;
  manifest public.eve_launch_manifests%ROWTYPE;
  governance public.eve_governance_state%ROWTYPE;
  runtime private.eve_launch_runtime_attestations%ROWTYPE;
  v_check JSONB;
  v_now TIMESTAMPTZ;
  launch_id UUID := gen_random_uuid();
  review_count INTEGER;
  review_role_count INTEGER;
BEGIN
  v_profile := private.eve_launch_operator_profile(p_tenant_id, v_operator);
  IF NOT public.is_eve_launch_safe_text(p_justification) THEN
    RAISE EXCEPTION 'invalid_eve_launch_activation' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.eve_launch_permission_grants AS g
     WHERE g.tenant_id = p_tenant_id AND g.profile_id = v_profile
       AND g.permission = 'release.activate' AND g.is_active
  ) THEN
    RAISE EXCEPTION 'eve_launch_activation_permission_required' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO governance FROM public.eve_governance_state
   WHERE id = 'global' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'missing_eve_governance_state' USING ERRCODE = 'P0002';
  END IF;
  SELECT * INTO manifest FROM public.eve_launch_manifests AS m
   WHERE m.id = p_manifest_id AND m.tenant_id = p_tenant_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'missing_eve_launch_manifest' USING ERRCODE = 'P0002';
  END IF;
  v_now := pg_catalog.clock_timestamp();
  v_check := private.eve_launch_manifest_check(manifest.document, v_now);
  IF manifest.status <> 'ready' OR manifest.expires_at <= v_now
     OR (manifest.evaluation ->> 'ready')::BOOLEAN IS NOT TRUE
     OR (v_check ->> 'valid')::BOOLEAN IS NOT TRUE
     OR (v_check -> 'evaluation' ->> 'ready')::BOOLEAN IS NOT TRUE
     OR manifest.content_hash IS DISTINCT FROM v_check ->> 'contentHash' THEN
    RAISE EXCEPTION 'eve_launch_not_ready' USING ERRCODE = '55000';
  END IF;
  UPDATE private.eve_launch_runtime_attestations AS a SET consumed_at = v_now
   WHERE a.id = p_attestation_id
     AND a.tenant_id = p_tenant_id
     AND a.manifest_id = p_manifest_id
     AND a.operator_id = v_operator
     AND a.consumed_at IS NULL
     AND a.attested_at > v_now - INTERVAL '5 minutes'
  RETURNING a.* INTO runtime;
  IF NOT FOUND
     OR manifest.content_hash IS DISTINCT FROM p_content_hash
     OR runtime.target IS DISTINCT FROM manifest.document -> 'target' THEN
    RAISE EXCEPTION 'eve_launch_target_mismatch' USING ERRCODE = '55000';
  END IF;
  SELECT pg_catalog.count(*), pg_catalog.count(DISTINCT r.reviewer_role)
    INTO review_count, review_role_count
    FROM public.eve_launch_reviews AS r
   WHERE r.manifest_id = p_manifest_id AND r.decision = 'approved';
  IF review_count < 2 OR review_role_count <> 2 OR EXISTS (
    SELECT 1 FROM public.eve_launch_reviews AS r
     WHERE r.manifest_id = p_manifest_id AND r.decision = 'rejected'
  ) THEN
    RAISE EXCEPTION 'eve_launch_reviews_incomplete' USING ERRCODE = '55000';
  END IF;
  IF governance.state_version IS DISTINCT FROM p_expected_state_version
     OR manifest.governance_state_version IS DISTINCT FROM governance.state_version THEN
    RAISE EXCEPTION 'stale_eve_governance_state' USING ERRCODE = '40001';
  END IF;
  IF governance.release_enabled OR governance.emergency_off
     OR governance.policy_status IS DISTINCT FROM 'ready'
     OR COALESCE((governance.kill_switch_state ->> 'all_automation')::BOOLEAN, TRUE)
     OR COALESCE((governance.kill_switch_state ->> 'active_runs')::BOOLEAN, TRUE)
     OR COALESCE((governance.kill_switch_state ->> 'github_actions')::BOOLEAN, TRUE)
     OR COALESCE((governance.kill_switch_state ->> 'production_writes')::BOOLEAN, TRUE)
     OR COALESCE((governance.kill_switch_state ->> 'sandbox_networking')::BOOLEAN, TRUE)
     OR COALESCE((governance.kill_switch_state ->> 'dynamic_workflows')::BOOLEAN, TRUE)
     OR COALESCE((governance.kill_switch_state ->> 'model_policy_changes')::BOOLEAN, TRUE) THEN
    RAISE EXCEPTION 'eve_launch_blocked' USING ERRCODE = '55000';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.eve_model_policies AS p
     WHERE p.scope_type = 'platform' AND p.tenant_id IS NULL
       AND p.status = 'active' AND p.eval_status = 'passed'
       AND p.version = manifest.policy_version
       AND p.policy_hash = manifest.model_policy_revision
  ) THEN
    RAISE EXCEPTION 'eve_launch_target_mismatch' USING ERRCODE = '55000';
  END IF;
  UPDATE public.eve_governance_state SET
    release_enabled = TRUE,
    state_version = state_version + 1,
    updated_by_profile_id = v_profile,
    updated_at = v_now
  WHERE id = 'global' RETURNING * INTO governance;
  INSERT INTO public.eve_audit_events (
    tenant_id, actor_id, actor_profile_id, actor_role, identity_mode,
    initiator_type, initiator_id, policy_id, policy_status,
    governance_state_version, action, target, result, model_role,
    evidence_summary, change_summary, decision_summary, debug_metadata,
    redaction_version, created_at, expires_at
  ) VALUES (
    p_tenant_id, v_operator::TEXT, v_profile, 'super_admin',
    'admin', 'authenticated_admin', v_operator::TEXT, 'eve-final-launch-v1',
    governance.policy_status, governance.state_version, 'launch.activated',
    'launch_manifest:' || p_manifest_id, 'succeeded', 'not_used',
    pg_catalog.jsonb_build_object(
      'manifestId', p_manifest_id, 'contentHash', p_content_hash,
      'environment', manifest.environment, 'revision', manifest.revision,
      'deploymentId', manifest.deployment_id, 'attestationId', p_attestation_id, 'justification', pg_catalog.btrim(p_justification)
    )::TEXT,
    pg_catalog.jsonb_build_object('releaseEnabled', TRUE, 'stateVersion', governance.state_version)::TEXT,
    'A permissioned human activated the existing Eve release switch for one reviewed target.',
    pg_catalog.jsonb_build_object('operation', 'activate_eve_launch_manifest'), 'eve-audit-v1', v_now, v_now + INTERVAL '180 days'
  ) RETURNING id INTO v_audit;
  INSERT INTO public.eve_launch_records (
    id, tenant_id, manifest_id, status, activated_by_profile_id,
    activation_audit_id, activated_at, created_at, canary_deadline
  ) VALUES (
    launch_id, p_tenant_id, p_manifest_id, 'active', v_profile,
    v_audit, v_now, v_now, v_now + INTERVAL '15 minutes'
  );
  UPDATE public.eve_launch_manifests SET status = 'active' WHERE id = p_manifest_id;
  RETURN pg_catalog.jsonb_build_object('launchId', launch_id, 'stateVersion', governance.state_version);
END;
$$;

CREATE FUNCTION platform.close_eve_launch_canary(
  p_tenant_id UUID,
  p_launch_id UUID,
  p_status TEXT,
  p_results JSONB,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_operator UUID := platform.require_operator();
  v_profile UUID;
  v_audit UUID;
  launch public.eve_launch_records%ROWTYPE;
  governance public.eve_governance_state%ROWTYPE;
  required_keys CONSTANT TEXT[] := ARRAY[
    'state_visible', 'trigger_gate_current', 'audit_recorded',
    'budget_enforced', 'notification_safe', 'non_destructive_canary'
  ];
  key TEXT;
  v_closed TEXT;
BEGIN
  v_profile := private.eve_launch_operator_profile(p_tenant_id, v_operator);
  IF p_status IS NULL OR p_status NOT IN ('completed', 'failed')
     OR p_results IS NULL OR pg_catalog.jsonb_typeof(p_results) <> 'object'
     OR NOT (p_results ?& required_keys) OR p_results - required_keys <> '{}'::JSONB
     OR NOT public.is_eve_launch_safe_text(p_reason) THEN
    RAISE EXCEPTION 'invalid_eve_launch_canary' USING ERRCODE = '22023';
  END IF;
  FOREACH key IN ARRAY required_keys LOOP
    IF pg_catalog.jsonb_typeof(p_results -> key) <> 'boolean' THEN
      RAISE EXCEPTION 'invalid_eve_launch_canary' USING ERRCODE = '22023';
    END IF;
  END LOOP;
  IF NOT EXISTS (
    SELECT 1 FROM public.eve_launch_permission_grants AS g
     WHERE g.tenant_id = p_tenant_id AND g.profile_id = v_profile
       AND g.permission = 'release.activate' AND g.is_active
  ) THEN
    RAISE EXCEPTION 'eve_launch_activation_permission_required' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO governance FROM public.eve_governance_state
   WHERE id = 'global' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'missing_eve_governance_state' USING ERRCODE = 'P0002';
  END IF;
  SELECT * INTO launch FROM public.eve_launch_records AS l
   WHERE l.id = p_launch_id AND l.tenant_id = p_tenant_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'missing_eve_launch_record' USING ERRCODE = 'P0002';
  END IF;
  IF launch.status <> 'active' THEN
    RAISE EXCEPTION 'stale_eve_launch_manifest' USING ERRCODE = '40001';
  END IF;
  IF p_status = 'completed' AND (
    launch.canary_deadline <= pg_catalog.clock_timestamp() OR EXISTS (
      SELECT 1 FROM pg_catalog.jsonb_each(p_results) AS item WHERE item.value <> 'true'::JSONB
    )
  ) THEN
    RAISE EXCEPTION 'eve_launch_not_ready' USING ERRCODE = '55000';
  END IF;
  IF p_status = 'completed' AND (
    governance.release_enabled IS DISTINCT FROM TRUE
    OR governance.emergency_off IS DISTINCT FROM FALSE
    OR governance.policy_status IS DISTINCT FROM 'ready'
    OR COALESCE((governance.kill_switch_state ->> 'all_automation')::BOOLEAN, TRUE)
    OR COALESCE((governance.kill_switch_state ->> 'active_runs')::BOOLEAN, TRUE)
    OR COALESCE((governance.kill_switch_state ->> 'github_actions')::BOOLEAN, TRUE)
    OR COALESCE((governance.kill_switch_state ->> 'production_writes')::BOOLEAN, TRUE)
    OR COALESCE((governance.kill_switch_state ->> 'sandbox_networking')::BOOLEAN, TRUE)
    OR COALESCE((governance.kill_switch_state ->> 'dynamic_workflows')::BOOLEAN, TRUE)
    OR COALESCE((governance.kill_switch_state ->> 'model_policy_changes')::BOOLEAN, TRUE)
  ) THEN
    RAISE EXCEPTION 'eve_launch_blocked' USING ERRCODE = '55000';
  END IF;
  IF p_status = 'failed' THEN
    UPDATE public.eve_governance_state SET
      release_enabled = FALSE, emergency_off = TRUE,
      kill_switch_state = pg_catalog.jsonb_set(
        pg_catalog.jsonb_set(kill_switch_state, '{all_automation}', 'true'::JSONB, FALSE),
        '{active_runs}', 'true'::JSONB, FALSE
      ),
      state_version = state_version + 1,
      updated_by_profile_id = v_profile,
      updated_at = pg_catalog.now()
    WHERE id = 'global' RETURNING * INTO governance;
  END IF;
  v_closed := CASE WHEN p_status = 'completed' THEN 'completed' ELSE 'rolled_back' END;
  INSERT INTO public.eve_audit_events (
    tenant_id, actor_id, actor_profile_id, actor_role, identity_mode,
    initiator_type, initiator_id, policy_id, policy_status,
    governance_state_version, action, target, result, model_role,
    evidence_summary, change_summary, decision_summary, debug_metadata,
    redaction_version
  ) VALUES (
    p_tenant_id, v_operator::TEXT, v_profile, 'super_admin',
    'admin', 'authenticated_admin', v_operator::TEXT, 'eve-final-launch-v1',
    governance.policy_status, governance.state_version, 'launch.canary_closed',
    'launch:' || p_launch_id,
    CASE WHEN p_status = 'completed' THEN 'succeeded' ELSE 'failed' END,
    'not_used',
    pg_catalog.jsonb_build_object('results', p_results, 'reason', pg_catalog.btrim(p_reason))::TEXT,
    pg_catalog.jsonb_build_object(
      'launchStatus', v_closed,
      'releaseEnabled', governance.release_enabled,
      'emergencyOff', governance.emergency_off
    )::TEXT,
    'The bounded post-activation canary was closed through the fail-safe launch boundary.',
    pg_catalog.jsonb_build_object('operation', 'close_eve_launch_canary'), 'eve-audit-v1'
  ) RETURNING id INTO v_audit;
  UPDATE public.eve_launch_records SET
    status = v_closed, canary_results = p_results,
    close_audit_id = v_audit, closed_at = pg_catalog.now()
  WHERE id = p_launch_id;
  UPDATE public.eve_launch_manifests SET status = v_closed
  WHERE id = launch.manifest_id;
  RETURN pg_catalog.jsonb_build_object('launchId', p_launch_id, 'status', v_closed);
END;
$$;

ALTER FUNCTION platform.set_eve_release_control(UUID, TEXT, BIGINT, TEXT) OWNER TO postgres;
ALTER FUNCTION platform.grant_eve_launch_permission(UUID, UUID, TEXT, BOOLEAN, TEXT) OWNER TO postgres;
ALTER FUNCTION platform.review_eve_launch_manifest(UUID, UUID, TEXT, TEXT, TEXT) OWNER TO postgres;
ALTER FUNCTION platform.activate_eve_launch_manifest(UUID, UUID, TEXT, UUID, BIGINT, TEXT) OWNER TO postgres;
ALTER FUNCTION platform.close_eve_launch_canary(UUID, UUID, TEXT, JSONB, TEXT) OWNER TO postgres;

REVOKE ALL ON FUNCTION
  platform.set_eve_release_control(UUID, TEXT, BIGINT, TEXT),
  platform.grant_eve_launch_permission(UUID, UUID, TEXT, BOOLEAN, TEXT),
  platform.review_eve_launch_manifest(UUID, UUID, TEXT, TEXT, TEXT),
  platform.activate_eve_launch_manifest(UUID, UUID, TEXT, UUID, BIGINT, TEXT),
  platform.close_eve_launch_canary(UUID, UUID, TEXT, JSONB, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
  platform.set_eve_release_control(UUID, TEXT, BIGINT, TEXT),
  platform.grant_eve_launch_permission(UUID, UUID, TEXT, BOOLEAN, TEXT),
  platform.review_eve_launch_manifest(UUID, UUID, TEXT, TEXT, TEXT),
  platform.activate_eve_launch_manifest(UUID, UUID, TEXT, UUID, BIGINT, TEXT),
  platform.close_eve_launch_canary(UUID, UUID, TEXT, JSONB, TEXT)
  TO authenticated;

-- 8. The public wrappers of the human and platform commands.
CREATE FUNCTION public.create_eve_launch_manifest(
  p_manifest_id UUID,
  p_document JSONB,
  p_content_hash TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.create_eve_launch_manifest(
    authz.request_tenant_id(), p_manifest_id, p_document, p_content_hash
  );
$$;

CREATE FUNCTION public.engage_eve_emergency_off(
  p_expected_state_version BIGINT,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.engage_eve_emergency_off(
    authz.request_tenant_id(), p_expected_state_version, p_reason
  );
$$;

CREATE FUNCTION public.apply_eve_budget_emergency_override(
  p_override_id UUID,
  p_scope_type TEXT,
  p_scope_id TEXT,
  p_additional_requests BIGINT,
  p_additional_usd_micros BIGINT,
  p_additional_input_tokens BIGINT,
  p_additional_output_tokens BIGINT,
  p_expires_at TIMESTAMPTZ,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.apply_eve_budget_emergency_override(
    authz.request_tenant_id(), p_override_id, p_scope_type, p_scope_id,
    p_additional_requests, p_additional_usd_micros, p_additional_input_tokens,
    p_additional_output_tokens, p_expires_at, p_reason
  );
$$;

CREATE FUNCTION public.set_eve_release_control(
  p_mode TEXT,
  p_expected_state_version BIGINT,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT platform.set_eve_release_control(
    authz.request_tenant_id(), p_mode, p_expected_state_version, p_reason
  );
$$;

CREATE FUNCTION public.grant_eve_launch_permission(
  p_profile_id UUID,
  p_permission TEXT,
  p_enabled BOOLEAN,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT platform.grant_eve_launch_permission(
    authz.request_tenant_id(), p_profile_id, p_permission, p_enabled, p_reason
  );
$$;

CREATE FUNCTION public.review_eve_launch_manifest(
  p_manifest_id UUID,
  p_reviewer_role TEXT,
  p_decision TEXT,
  p_summary TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT platform.review_eve_launch_manifest(
    authz.request_tenant_id(), p_manifest_id, p_reviewer_role, p_decision, p_summary
  );
$$;

CREATE FUNCTION public.activate_eve_launch_manifest(
  p_manifest_id UUID,
  p_content_hash TEXT,
  p_attestation_id UUID,
  p_expected_state_version BIGINT,
  p_justification TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT platform.activate_eve_launch_manifest(
    authz.request_tenant_id(), p_manifest_id, p_content_hash, p_attestation_id,
    p_expected_state_version, p_justification
  );
$$;

CREATE FUNCTION public.close_eve_launch_canary(
  p_launch_id UUID,
  p_status TEXT,
  p_results JSONB,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT platform.close_eve_launch_canary(
    authz.request_tenant_id(), p_launch_id, p_status, p_results, p_reason
  );
$$;

ALTER FUNCTION public.create_eve_launch_manifest(UUID, JSONB, TEXT) OWNER TO postgres;
ALTER FUNCTION public.engage_eve_emergency_off(BIGINT, TEXT) OWNER TO postgres;
ALTER FUNCTION public.apply_eve_budget_emergency_override(UUID, TEXT, TEXT, BIGINT, BIGINT, BIGINT, BIGINT, TIMESTAMPTZ, TEXT) OWNER TO postgres;
ALTER FUNCTION public.set_eve_release_control(TEXT, BIGINT, TEXT) OWNER TO postgres;
ALTER FUNCTION public.grant_eve_launch_permission(UUID, TEXT, BOOLEAN, TEXT) OWNER TO postgres;
ALTER FUNCTION public.review_eve_launch_manifest(UUID, TEXT, TEXT, TEXT) OWNER TO postgres;
ALTER FUNCTION public.activate_eve_launch_manifest(UUID, TEXT, UUID, BIGINT, TEXT) OWNER TO postgres;
ALTER FUNCTION public.close_eve_launch_canary(UUID, TEXT, JSONB, TEXT) OWNER TO postgres;

REVOKE ALL ON FUNCTION
  public.create_eve_launch_manifest(UUID, JSONB, TEXT),
  public.engage_eve_emergency_off(BIGINT, TEXT),
  public.apply_eve_budget_emergency_override(UUID, TEXT, TEXT, BIGINT, BIGINT, BIGINT, BIGINT, TIMESTAMPTZ, TEXT),
  public.set_eve_release_control(TEXT, BIGINT, TEXT),
  public.grant_eve_launch_permission(UUID, TEXT, BOOLEAN, TEXT),
  public.review_eve_launch_manifest(UUID, TEXT, TEXT, TEXT),
  public.activate_eve_launch_manifest(UUID, TEXT, UUID, BIGINT, TEXT),
  public.close_eve_launch_canary(UUID, TEXT, JSONB, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
  public.create_eve_launch_manifest(UUID, JSONB, TEXT),
  public.engage_eve_emergency_off(BIGINT, TEXT),
  public.apply_eve_budget_emergency_override(UUID, TEXT, TEXT, BIGINT, BIGINT, BIGINT, BIGINT, TIMESTAMPTZ, TEXT),
  public.set_eve_release_control(TEXT, BIGINT, TEXT),
  public.grant_eve_launch_permission(UUID, TEXT, BOOLEAN, TEXT),
  public.review_eve_launch_manifest(UUID, TEXT, TEXT, TEXT),
  public.activate_eve_launch_manifest(UUID, TEXT, UUID, BIGINT, TEXT),
  public.close_eve_launch_canary(UUID, TEXT, JSONB, TEXT)
  TO authenticated;

COMMENT ON FUNCTION public.create_eve_launch_manifest(UUID, JSONB, TEXT) IS
  'Eve human command (eve.manage): records a launch manifest and its audit '
  'event in the request''s organization (AL-2681).';
COMMENT ON FUNCTION public.engage_eve_emergency_off(BIGINT, TEXT) IS
  'Eve human command (eve.manage): engages emergency off for the whole '
  'platform and rolls back every active launch, audited in the request''s '
  'organization (AL-2681).';
COMMENT ON FUNCTION public.apply_eve_budget_emergency_override(UUID, TEXT, TEXT, BIGINT, BIGINT, BIGINT, BIGINT, TIMESTAMPTZ, TEXT) IS
  'Eve human command (eve.manage and budget.emergency_override): applies a '
  'bounded emergency budget grant once per identity in the request''s '
  'organization (AL-2681).';
COMMENT ON FUNCTION public.set_eve_release_control(TEXT, BIGINT, TEXT) IS
  'Platform command (operator, two factors, eve.manage in the request''s '
  'organization): disables release or clears emergency off (AL-2681).';
COMMENT ON FUNCTION public.grant_eve_launch_permission(UUID, TEXT, BOOLEAN, TEXT) IS
  'Platform command: sets an operator''s launch permission in the request''s '
  'organization (AL-2681).';
COMMENT ON FUNCTION public.review_eve_launch_manifest(UUID, TEXT, TEXT, TEXT) IS
  'Platform command (release.review): reviews a launch manifest of the '
  'request''s organization (AL-2681).';
COMMENT ON FUNCTION public.activate_eve_launch_manifest(UUID, TEXT, UUID, BIGINT, TEXT) IS
  'Platform command (release.activate): the sole atomic human activation '
  'path for the Eve release switch; requires current evidence and '
  'independent reviews (AL-2681).';
COMMENT ON FUNCTION public.close_eve_launch_canary(UUID, TEXT, JSONB, TEXT) IS
  'Platform command (release.activate): closes a launch''s canary in the '
  'request''s organization (AL-2681).';

-- 9. The watchdog's and the retention run's lists and worker wrappers.
CREATE FUNCTION public.due_eve_launch_canaries(p_limit INTEGER)
RETURNS TABLE (id UUID, tenant_id UUID)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT l.id, l.tenant_id
    FROM public.eve_launch_records AS l
   WHERE l.status = 'active'
     AND l.canary_deadline <= pg_catalog.now()
   ORDER BY l.canary_deadline, l.id
   LIMIT LEAST(GREATEST(COALESCE(p_limit, 1), 1), 100);
$$;

CREATE FUNCTION public.expired_eve_launch_manifests(p_limit INTEGER)
RETURNS TABLE (id UUID, tenant_id UUID)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT m.id, m.tenant_id
    FROM public.eve_launch_manifests AS m
   WHERE m.retention_expires_at <= pg_catalog.now()
     AND m.status IN ('not_ready', 'evidence_passed', 'completed', 'rolled_back', 'expired')
     AND NOT EXISTS (
       SELECT 1
         FROM public.eve_retention_holds AS h
        WHERE h.tenant_id = m.tenant_id
          AND h.status = 'active'
          AND h.scope_type = 'category'
          AND h.target_id = m.retention_category
     )
   ORDER BY m.retention_expires_at, m.id
   LIMIT LEAST(GREATEST(COALESCE(p_limit, 1), 1), 1000);
$$;

CREATE FUNCTION public.expire_eve_launch_canary(p_launch_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant UUID;
BEGIN
  SELECT l.tenant_id INTO v_tenant FROM public.eve_launch_records AS l WHERE l.id = p_launch_id;

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor', 'launch_id', p_launch_id);
  END IF;

  RETURN tenant_guard.expire_eve_launch_canary(v_tenant, p_launch_id);
END;
$$;

CREATE FUNCTION public.expire_eve_launch_manifest(p_manifest_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant UUID;
BEGIN
  SELECT m.tenant_id INTO v_tenant FROM public.eve_launch_manifests AS m WHERE m.id = p_manifest_id;

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor', 'manifest_id', p_manifest_id);
  END IF;

  RETURN tenant_guard.expire_eve_launch_manifest(v_tenant, p_manifest_id);
END;
$$;

ALTER FUNCTION public.due_eve_launch_canaries(INTEGER) OWNER TO postgres;
ALTER FUNCTION public.expired_eve_launch_manifests(INTEGER) OWNER TO postgres;
ALTER FUNCTION public.expire_eve_launch_canary(UUID) OWNER TO postgres;
ALTER FUNCTION public.expire_eve_launch_manifest(UUID) OWNER TO postgres;

REVOKE ALL ON FUNCTION
  public.due_eve_launch_canaries(INTEGER),
  public.expired_eve_launch_manifests(INTEGER),
  public.expire_eve_launch_canary(UUID),
  public.expire_eve_launch_manifest(UUID)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
  public.due_eve_launch_canaries(INTEGER),
  public.expired_eve_launch_manifests(INTEGER),
  public.expire_eve_launch_canary(UUID),
  public.expire_eve_launch_manifest(UUID)
  TO service_role;

COMMENT ON FUNCTION public.due_eve_launch_canaries(INTEGER) IS
  'The active launches whose canary deadline has passed, with their '
  'organization, for the launch watchdog (AL-2681).';
COMMENT ON FUNCTION public.expired_eve_launch_manifests(INTEGER) IS
  'The launch manifests whose retention ended and that no hold of their '
  'organization covers, with their organization, for the retention run '
  '(AL-2681).';
COMMENT ON FUNCTION public.expire_eve_launch_canary(UUID) IS
  'Worker wrapper (AL-2681): expires one due canary in its own organization.';
COMMENT ON FUNCTION public.expire_eve_launch_manifest(UUID) IS
  'Worker wrapper (AL-2681): removes one expired launch manifest in its own '
  'organization, unless a hold of that organization covers it.';

-- 10. A model-policy emergency allowance waits on its identity first.
CREATE OR REPLACE FUNCTION public.apply_eve_model_budget_override(
    p_override_id UUID,
    p_policy_id UUID,
    p_scope_type TEXT,
    p_scope_id TEXT,
    p_additional_usd_micros BIGINT,
    p_additional_input_tokens BIGINT,
    p_additional_output_tokens BIGINT,
    p_additional_requests BIGINT,
    p_expires_at TIMESTAMPTZ,
    p_reason TEXT,
    p_audit_id UUID,
    p_actor_id TEXT,
    p_actor_profile_id UUID,
    p_actor_role TEXT,
    p_tenant_id UUID,
    p_initiator_type TEXT,
    p_initiator_id TEXT
)
RETURNS UUID
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    governance public.eve_governance_state%ROWTYPE;
    active_policy public.eve_model_policies%ROWTYPE;
    first_grant public.eve_model_budget_overrides%ROWTYPE;
BEGIN
    IF p_override_id IS NULL THEN
        RAISE EXCEPTION 'invalid_eve_model_budget_override';
    END IF;
    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended('eve_model_budget_override:' || p_override_id::TEXT, 0)
    );

    SELECT * INTO first_grant FROM public.eve_model_budget_overrides
    WHERE id = p_override_id;
    IF NOT FOUND THEN
        governance := public.assert_eve_model_policy_change_allowed();

        IF governance.emergency_off
            OR (governance.kill_switch_state ->> 'all_automation')::BOOLEAN
            OR (governance.kill_switch_state ->> 'model_policy_changes')::BOOLEAN
        THEN
            PERFORM public.append_eve_model_policy_audit(
                p_audit_id, p_tenant_id, p_actor_id, p_actor_profile_id, p_actor_role,
                p_initiator_type, p_initiator_id, governance.policy_status, governance.state_version,
                'model_policy.budget_override', p_scope_type || ':' || p_scope_id, 'blocked',
                pg_catalog.jsonb_build_object(
                    'governanceStateVersion', governance.state_version,
                    'emergencyOff', governance.emergency_off,
                    'killSwitchState', governance.kill_switch_state,
                    'stateUnchanged', TRUE
                ),
                pg_catalog.jsonb_build_object(
                    'policyMutationApplied', FALSE,
                    'overrideMutationApplied', FALSE,
                    'governanceMutationApplied', FALSE
                ),
                'Persisted Eve governance state blocked the budget override before any state mutation'
            );
            RETURN NULL;
        END IF;

        SELECT * INTO active_policy
        FROM public.eve_model_policies
        WHERE id = p_policy_id AND status = 'active'
        FOR SHARE;

        IF NOT FOUND THEN RAISE EXCEPTION 'missing_eve_model_policy'; END IF;
        IF p_scope_type NOT IN ('role', 'subagent') OR pg_catalog.btrim(p_scope_id) = '' THEN
            RAISE EXCEPTION 'invalid_eve_model_budget_override_scope';
        END IF;
        IF p_expires_at <= pg_catalog.now() OR pg_catalog.char_length(p_reason) NOT BETWEEN 1 AND 2000 THEN
            RAISE EXCEPTION 'invalid_eve_model_budget_override';
        END IF;
        IF p_expires_at > pg_catalog.now() + INTERVAL '24 hours'
            OR p_additional_usd_micros > 100000000
            OR p_additional_input_tokens > 2000000
            OR p_additional_output_tokens > 2000000
            OR p_additional_requests > 1000
        THEN
            RAISE EXCEPTION 'eve_model_budget_override_limit_exceeded';
        END IF;
        IF LEAST(p_additional_usd_micros, p_additional_input_tokens, p_additional_output_tokens, p_additional_requests) < 0
            OR p_additional_usd_micros + p_additional_input_tokens + p_additional_output_tokens + p_additional_requests <= 0
        THEN
            RAISE EXCEPTION 'invalid_eve_model_budget_override';
        END IF;
        IF p_scope_type = 'role' AND NOT (active_policy.policy -> 'roles' ? p_scope_id) THEN
            RAISE EXCEPTION 'invalid_eve_model_budget_override_scope';
        END IF;
        IF p_scope_type = 'subagent' AND NOT (active_policy.policy -> 'subagentOverrides' ? p_scope_id) THEN
            RAISE EXCEPTION 'invalid_eve_model_budget_override_scope';
        END IF;

        INSERT INTO public.eve_model_budget_overrides (
            id, policy_id, scope_type, scope_id, additional_usd_micros,
            additional_input_tokens, additional_output_tokens, additional_requests,
            reason, expires_at, created_by_profile_id
        ) VALUES (
            p_override_id, p_policy_id, p_scope_type, p_scope_id, p_additional_usd_micros,
            p_additional_input_tokens, p_additional_output_tokens, p_additional_requests,
            p_reason, p_expires_at, p_actor_profile_id
        )
        ON CONFLICT (id) DO NOTHING;

        IF FOUND THEN
            PERFORM public.append_eve_model_policy_audit(
                p_audit_id, p_tenant_id, p_actor_id, p_actor_profile_id, p_actor_role,
                p_initiator_type, p_initiator_id, 'active', governance.state_version,
                'model_policy.budget_override', p_scope_type || ':' || p_scope_id, 'succeeded',
                pg_catalog.jsonb_build_object('reason', p_reason, 'expiresAt', p_expires_at),
                pg_catalog.jsonb_build_object(
                    'overrideId', p_override_id,
                    'additionalUsdMicros', p_additional_usd_micros,
                    'additionalInputTokens', p_additional_input_tokens,
                    'additionalOutputTokens', p_additional_output_tokens,
                    'additionalRequests', p_additional_requests
                ),
                'An authorized AI-settings manager granted a bounded, expiring emergency budget override'
            );
            RETURN p_override_id;
        END IF;

        SELECT * INTO STRICT first_grant FROM public.eve_model_budget_overrides
        WHERE id = p_override_id;
    END IF;

    IF first_grant.created_by_profile_id IS DISTINCT FROM p_actor_profile_id
        OR first_grant.policy_id IS DISTINCT FROM p_policy_id
        OR first_grant.scope_type IS DISTINCT FROM p_scope_type
        OR first_grant.scope_id IS DISTINCT FROM p_scope_id
        OR first_grant.additional_usd_micros IS DISTINCT FROM p_additional_usd_micros
        OR first_grant.additional_input_tokens IS DISTINCT FROM p_additional_input_tokens
        OR first_grant.additional_output_tokens IS DISTINCT FROM p_additional_output_tokens
        OR first_grant.additional_requests IS DISTINCT FROM p_additional_requests
        OR first_grant.expires_at IS DISTINCT FROM p_expires_at
        OR first_grant.reason IS DISTINCT FROM p_reason
        OR NOT EXISTS (
            SELECT 1 FROM public.eve_audit_events AS audit
            WHERE audit.action = 'model_policy.budget_override'
              AND audit.result = 'succeeded'
              AND audit.tenant_id IS NOT DISTINCT FROM p_tenant_id
              AND audit.actor_profile_id = p_actor_profile_id
              AND audit.target = p_scope_type || ':' || p_scope_id
              AND CASE
                    WHEN audit.policy_id = 'eve-model-policy'
                    THEN (audit.change_summary::JSONB ->> 'overrideId') = p_override_id::TEXT
                    ELSE FALSE
                  END
        )
    THEN
        RAISE EXCEPTION 'eve_model_budget_override_identity_reused';
    END IF;
    RETURN p_override_id;
END;
$$;

-- 11. The service key keeps reads of the four launch tables.
REVOKE ALL ON TABLE
  public.eve_launch_manifests,
  public.eve_launch_permission_grants,
  public.eve_launch_records,
  public.eve_launch_reviews
  FROM service_role;
GRANT SELECT ON TABLE
  public.eve_launch_manifests,
  public.eve_launch_permission_grants,
  public.eve_launch_records,
  public.eve_launch_reviews
  TO service_role;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
