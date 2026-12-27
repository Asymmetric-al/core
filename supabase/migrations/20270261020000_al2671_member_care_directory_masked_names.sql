-- AL-2671 (foundation review FR-38, the directory part; privacy finding
-- SP-02 b): Care's directory names a restricted or high-risk worker by the
-- staff directory's rule.
--
-- Two staff readers answer "who are this organization's workers":
-- public.admin_missionary_directory_rows (every staff member with
-- admin.dashboard.access) and public.member_care_directory_rows (care.access
-- holders). For a worker whose Party is restricted or high_risk, the staff
-- directory returns no full_name and names the worker by
-- private.worker_public_name_for, the public alias. The care directory
-- returned the worker's login profile first_name, last_name, full_name and
-- display_name with no security-level check. The plan clears no staff role
-- by sub-role: Security Clearance is a capability of its own, "separate from
-- care-data access (a role may hold both, but granting one never grants the
-- other)" (Phase 10 PRD A7), and WP14's acceptance is that no query open to
-- staff without clearance returns a restricted worker's legal name. Until
-- WP14, staff holding safety.restrict_publication read it through
-- public.reveal_worker_identity, which asks a reason and writes an audit row.
--
-- public.member_care_directory_rows now returns NULL first_name, last_name
-- and full_name for a restricted or high-risk worker, and names that worker
-- by private.worker_public_name_for, exactly as the staff directory does.
-- Every other column, the care.access gate, the tenant check, the order, the
-- limit and total_count are unchanged; so are the signature, owner, marks
-- and grants. Standard and sensitive workers are unchanged. location, region
-- and mission_field stay as the staff directory has them (SP-02 c, deferred
-- to WP14).
--
-- Locks: metadata only, on the one replaced function. No row is read or
-- written. lock_timeout = '5s' stops rather than queue behind traffic.
--
-- Recovery. A second run does not fail: CREATE OR REPLACE FUNCTION and
-- COMMENT ON FUNCTION write the same definition and comment again and change
-- nothing else, so after a run lost between its COMMIT and its ledger row a
-- fresh dispatch is safe. This file has committed when this read-only check
-- is true (false, never an error, before it has):
--   SELECT position('worker_public_name_for' IN pg_catalog.pg_get_functiondef(
--            'public.member_care_directory_rows(uuid,uuid,integer)'::regprocedure)) > 0
--     AS committed;
-- To repair the ledger instead, follow docs/ops/release-job.md, "If the
-- migration committed but its ledger row is missing", with this check and
-- this file's version, 20270261020000.
--
-- Down: rollback_20270261020000_al2671_member_care_directory_masked_names.sql
-- restores the definition and comment in force before this file, as
-- 20270134010000 wrote the function and 20261127090400 commented it.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.member_care_directory_rows(p_tenant_id uuid, p_personnel_id uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 250)
 RETURNS TABLE(id uuid, location text, timezone text, health_status text, last_check_in timestamp with time zone, manual_attention boolean, region text, mission_field text, health_signals jsonb, birth_date date, first_name text, last_name text, full_name text, display_name text, avatar_url text, total_count bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_current_tenant UUID;
  v_has_care BOOLEAN;
  v_limit INTEGER;
BEGIN
  IF p_tenant_id IS NULL THEN
    RETURN;
  END IF;

  BEGIN
    v_current_tenant := authz.current_tenant_id();
    v_has_care := authz.assignment_holds('care.access');
  EXCEPTION WHEN invalid_text_representation THEN
    RETURN;
  END;

  IF v_current_tenant IS DISTINCT FROM p_tenant_id OR v_has_care IS NOT TRUE THEN
    RETURN;
  END IF;

  v_limit := LEAST(GREATEST(COALESCE(p_limit, 250), 1), 250);

  RETURN QUERY
    SELECT
      m.id,
      m.location,
      m.timezone,
      m.health_status,
      m.last_check_in,
      m.manual_attention,
      m.region,
      m.mission_field,
      m.health_signals,
      m.birth_date,
      CASE WHEN pa.security_level IN ('restricted', 'high_risk') THEN NULL::TEXT ELSE p.first_name END,
      CASE WHEN pa.security_level IN ('restricted', 'high_risk') THEN NULL::TEXT ELSE p.last_name END,
      CASE WHEN pa.security_level IN ('restricted', 'high_risk') THEN NULL::TEXT ELSE p.full_name END,
      CASE
        WHEN pa.security_level IN ('restricted', 'high_risk') THEN private.worker_public_name_for(m.tenant_id, m.id)
        WHEN p.id IS NULL THEN pa.display_name
        ELSE p.display_name
      END,
      p.avatar_url,
      pg_catalog.count(*) OVER ()::BIGINT AS total_count
    FROM public.missionaries AS m
    LEFT JOIN public.parties AS pa
      ON pa.tenant_id = m.tenant_id
     AND pa.id = m.party_id
    LEFT JOIN LATERAL (
      SELECT
        pr.id,
        pr.first_name,
        pr.last_name,
        pr.full_name,
        pr.display_name,
        pr.avatar_url
      FROM public.account_links AS al
      JOIN public.profiles AS pr
        ON pr.user_id = al.user_id
      WHERE al.tenant_id = m.tenant_id
        AND al.party_id = m.party_id
      ORDER BY al.created_at ASC, al.id ASC
      LIMIT 1
    ) AS p ON TRUE
    WHERE m.tenant_id = p_tenant_id
      AND (p_personnel_id IS NULL OR m.id = p_personnel_id)
    ORDER BY m.created_at DESC, m.id DESC
    LIMIT v_limit;
END;
$function$;

COMMENT ON FUNCTION public.member_care_directory_rows(uuid, uuid, integer) IS
  'Member Care directory and detail reader (AL-2677 WP4b part 1; W4b-R4; AL-2678 WP5 rest part B; AL-2671 FR-38). Requires active tenant scope matching p_tenant_id and care.access on the selected assignment; returns 0 rows and no count otherwise. A worker with no profile row is named by its Party''s display_name. A restricted or high-risk worker has no first_name, last_name or full_name and is named by private.worker_public_name_for, as in public.admin_missionary_directory_rows.';

COMMIT;
