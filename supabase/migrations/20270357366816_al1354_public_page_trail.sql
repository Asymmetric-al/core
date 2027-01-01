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
  v_above text[];
  v_site record;
BEGIN
  IF p_path IS NULL OR p_path = '/' OR
     pg_catalog.strpos(pg_catalog.substr(p_path, 2), '/') = 0 OR
     private.normalize_site_page_path(pg_catalog.substr(p_path, 2)) IS DISTINCT FROM (p_path COLLATE "C") THEN
    RETURN;
  END IF;

  v_parts := pg_catalog.string_to_array(pg_catalog.substr(p_path, 2), '/');
  v_above := ARRAY(
    SELECT '/' || pg_catalog.array_to_string(v_parts[1:depth], '/')
      FROM pg_catalog.generate_series(1, pg_catalog.cardinality(v_parts) - 1) AS depth
  );

  SELECT n.tenant_id, n.site_id INTO v_site
    FROM public.admit_public_request_v2(p_host, NULL) AS n;
  IF v_site.tenant_id IS NULL THEN
    RETURN;
  END IF;

  -- Find the pages above first. Otherwise a general plan may screen every page
  -- of the website for names before it keeps these few.
  RETURN QUERY
  WITH above AS MATERIALIZED (
    SELECT r.tenant_id, h.path, r.body->>'title' AS title, r.referenced_worker_ids, r.referenced_fund_ids
      FROM public.site_release_heads AS h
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
     WHERE h.tenant_id = v_site.tenant_id
       AND h.site_id = v_site.site_id
       AND h.locale = 'en'
       AND h.doc_kind = 'page'
       AND h.status = 'live'
       AND h.path = ANY (v_above)
  )
  SELECT a.path, pg_catalog.btrim(a.title)
    FROM above AS a
   WHERE NULLIF(pg_catalog.btrim(a.title), '') IS NOT NULL
     AND private.site_release_servable(a.tenant_id, a.referenced_worker_ids, a.referenced_fund_ids, 'listed')
     AND pg_catalog.cardinality(
           private.screen_publish_withheld_names(
             a.tenant_id,
             a.path,
             pg_catalog.jsonb_build_object('title', a.title),
             NULL
           )
         ) = 0
   ORDER BY pg_catalog.char_length(a.path);
END;
$$;

REVOKE ALL ON FUNCTION public.read_public_page_trail(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.read_public_page_trail(text, text) TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
