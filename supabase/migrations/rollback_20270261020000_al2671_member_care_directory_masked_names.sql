-- Rollback of 20270261020000_al2671_member_care_directory_masked_names.sql:
-- public.member_care_directory_rows returns to the definition 20270134010000
-- wrote, with the comment 20261127090400 gave it, and with its owner, marks
-- and grants unchanged. Care's directory again returns a restricted or
-- high-risk worker's login profile first_name, last_name, full_name and
-- display_name. No row changes in either direction.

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
      p.first_name,
      p.last_name,
      p.full_name,
      CASE WHEN p.id IS NULL THEN pa.display_name ELSE p.display_name END,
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
  'Member Care directory and detail reader (AL-2677 WP4b part 1; W4b-R4; AL-2678 WP5 rest part B). Requires active tenant scope matching p_tenant_id and care.access on the selected assignment; returns 0 rows and no count otherwise. A worker with no profile row is named by its Party''s display_name.';

COMMIT;
