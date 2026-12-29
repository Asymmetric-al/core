-- AL-1354. Read the ordered live, listed ancestor trail for a nested public
-- page on an admitted website host. One uncached read per request, zero headers
-- or cookies, screened with the same servability and withheld-name functions
-- used across public site admission and publishing.
--
-- Recovery. A second run fails at CREATE FUNCTION because the function already
-- exists. Confirm the signature and grants with the check below before
-- repairing the ledger. On an isolated replay only, drop
-- public.read_public_page_trail(text, text) before applying again.
-- Check begins
-- SELECT to_regprocedure('public.read_public_page_trail(text,text)') IS NOT NULL
--    AND NOT has_function_privilege('public', 'public.read_public_page_trail(text,text)', 'EXECUTE')
--    AND has_function_privilege('anon', 'public.read_public_page_trail(text,text)', 'EXECUTE')
--    AND has_function_privilege('authenticated', 'public.read_public_page_trail(text,text)', 'EXECUTE');
-- Check ends

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE FUNCTION public.read_public_page_trail(p_host text, p_path text)
RETURNS TABLE(path text, title text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_parts text[];
  v_depth integer;
BEGIN
  IF p_path IS NULL OR p_path = '/' OR
     pg_catalog.strpos(pg_catalog.substr(p_path, 2), '/') = 0 OR
     private.normalize_site_page_path(pg_catalog.substr(p_path, 2)) IS DISTINCT FROM (p_path COLLATE "C") THEN
    RETURN;
  END IF;

  v_parts := pg_catalog.string_to_array(pg_catalog.substr(p_path, 2), '/');
  v_depth := COALESCE(pg_catalog.array_length(v_parts, 1), 0);

  IF v_depth < 2 THEN
    RETURN;
  END IF;

  RETURN QUERY
  WITH ancestors AS (
    SELECT gs.depth,
           ('/' || pg_catalog.array_to_string(v_parts[1:gs.depth], '/')) COLLATE "C" AS ancestor_path
      FROM pg_catalog.generate_series(1, v_depth - 1) AS gs(depth)
  )
  SELECT h.path,
         pg_catalog.btrim(r.body->>'title') AS title
    FROM public.admit_public_request_v2(p_host, NULL) AS n
    JOIN ancestors AS a
      ON n.tenant_id IS NOT NULL
    JOIN public.site_release_heads AS h
      ON h.tenant_id = n.tenant_id
     AND h.site_id = n.site_id
     AND h.locale = 'en'
     AND h.doc_kind = 'page'
     AND h.status = 'live'
     AND h.path = a.ancestor_path
    JOIN public.site_releases AS r
      ON r.tenant_id = h.tenant_id
     AND r.id = h.release_id
     AND r.site_id = h.site_id
     AND r.doc_id = h.doc_id
     AND r.doc_kind = 'page'
     AND r.locale = 'en'
     AND r.path = h.path
     AND r.subject_kind = 'standard'
     AND r.reach = 'listed'
   WHERE NULLIF(pg_catalog.btrim(r.body->>'title'), '') IS NOT NULL
     AND private.site_release_servable(
           r.tenant_id,
           r.referenced_worker_ids,
           r.referenced_fund_ids,
           'listed'
         )
     AND pg_catalog.cardinality(
           private.screen_publish_withheld_names(
             r.tenant_id,
             h.path,
             pg_catalog.jsonb_build_object('title', r.body->>'title'),
             NULL
           )
         ) = 0
   ORDER BY a.depth ASC;
END;
$$;

REVOKE ALL ON FUNCTION public.read_public_page_trail(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.read_public_page_trail(text, text) TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
