-- AL-2683, WP10 (FR-84): the read behind the operators' screen that suspends,
-- reactivates and closes organizations. No earlier command lists them.
--   platform.operator_organizations(text, integer)   platform command: id, name,
--     slug and status of the organizations whose name or slug holds the search,
--     or whose ID it is, by name. It reads public.tenants only, never
--     public.audit_logs: an operator reads an organization's audit log only
--     under a support grant (ADR-0228).
--   public.operator_organizations(text, integer)     Data API wrapper.
-- Both refuse (42501) unless the caller passes the shared operator check.
-- Neither writes a row.
--
-- Locks: catalog locks on the two new functions only.
--
-- Recovery. A run lost between its COMMIT and its ledger row stops on the next
-- run at its first CREATE (42723) and changes nothing. This file has committed
-- when this read-only check is true: SELECT
-- to_regprocedure('public.operator_organizations(text,integer)') IS NOT NULL.
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and version 20270357366960.
--
-- Down: rollback_20270357366960_al2683_operator_organizations.sql, after the
-- build that calls it is rolled back.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION platform.operator_organizations(p_search text, p_limit integer)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_operator uuid := platform.require_operator();
  v_search text := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_search, '')));
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 100 THEN
    RAISE EXCEPTION 'platform: the organization limit must be from 1 to 100'
      USING ERRCODE = '22023';
  END IF;

  IF pg_catalog.char_length(v_search) > 200 THEN
    RAISE EXCEPTION 'platform: the organization search must be at most 200 characters'
      USING ERRCODE = '22023';
  END IF;

  RETURN (
    WITH found AS MATERIALIZED (
      SELECT t.id, t.name, t.slug, t.status,
             pg_catalog.row_number() OVER (ORDER BY pg_catalog.lower(t.name), t.id) AS place
        FROM public.tenants AS t
       WHERE v_search = ''
          OR pg_catalog.strpos(pg_catalog.lower(t.name), v_search) > 0
          OR pg_catalog.strpos(pg_catalog.lower(t.slug), v_search) > 0
          OR t.id::text = v_search
       ORDER BY place
       LIMIT p_limit + 1
    )
    SELECT pg_catalog.jsonb_build_object(
             'organizations', COALESCE(
               pg_catalog.jsonb_agg(
                 pg_catalog.jsonb_build_object(
                   'id', f.id,
                   'name', f.name,
                   'slug', f.slug,
                   'status', f.status)
                 ORDER BY f.place) FILTER (WHERE f.place <= p_limit),
               '[]'::jsonb),
             'more', pg_catalog.count(*) > p_limit)
      FROM found AS f
  );
END;
$$;

COMMENT ON FUNCTION platform.operator_organizations(text, integer) IS
  'Platform command (AL-2683 FR-84): id, name, slug and status of the organizations that match a search, by name, at most p_limit (1 to 100), and whether more match. Reads public.tenants only, never an audit log. Refuses (42501) unless the caller passes the shared operator check.';

ALTER FUNCTION platform.operator_organizations(text, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION platform.operator_organizations(text, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION platform.operator_organizations(text, integer) TO authenticated;

CREATE FUNCTION public.operator_organizations(p_search text, p_limit integer)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT platform.operator_organizations(p_search, p_limit);
$$;

COMMENT ON FUNCTION public.operator_organizations(text, integer) IS
  'Wrapper of platform.operator_organizations(text, integer) for the Data API (AL-2683 FR-84), on the operator''s own token. EXECUTE for authenticated only.';

ALTER FUNCTION public.operator_organizations(text, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.operator_organizations(text, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.operator_organizations(text, integer) TO authenticated;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
