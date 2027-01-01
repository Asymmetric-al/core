-- EXPAND-EXCEPTION: The replacement index exists first. No ON CONFLICT names the old key and older writers default to primary. issue=AL-1356
-- AL-1356. Independent menus and current destinations for immutable releases.
-- Recovery. A second run fails at ADD COLUMN. Repair a missing ledger entry
-- only if the following is true. Withdraw all footer menus before rollback.
-- Check begins
-- SELECT to_regclass('public.site_release_heads_live_menu_uidx') IS NOT NULL
--    AND to_regclass('public.site_release_heads_live_nav_uidx') IS NULL
--    AND to_regprocedure('public.web_studio_menu_placements(uuid,uuid,uuid)') IS NOT NULL
--    AND strpos(pg_get_functiondef('public.read_public_site(text)'::regprocedure), 'menu_purpose') > 0;
-- Check ends

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

ALTER TABLE public.site_release_heads ADD COLUMN menu_purpose text NOT NULL DEFAULT 'primary'
  CHECK (menu_purpose IN ('primary', 'footer') AND (doc_kind = 'navigation' OR menu_purpose = 'primary'));
CREATE UNIQUE INDEX site_release_heads_live_menu_uidx
  ON public.site_release_heads (site_id, locale, menu_purpose)
  WHERE doc_kind = 'navigation' AND status = 'live';
DROP INDEX public.site_release_heads_live_nav_uidx;

INSERT INTO public.field_policies (
  record_type, field_key, surface, visible, editable, exportable, sensitivity_category
)
SELECT 'site_release_heads', 'menu_purpose', surface, surface = 'mission_control', false, false, 'internal'
FROM unnest(ARRAY['mission_control','donor','missionary','public','export']) AS surface;

-- The page a menu link leads to. A typed address means the page that stands there now, or stood there last.
-- A typed link to Home belongs to no page: it stays a link to Home. The address /no-access also reads as one.
CREATE FUNCTION private.menu_link_page(
  p_release public.site_releases, p_link jsonb, OUT page_id uuid, OUT foreign_host boolean
)
LANGUAGE plpgsql STABLE SET search_path = ''
AS $page$
DECLARE
  link_host text := pg_catalog.substring(
    pg_catalog.lower(p_link->>'href') COLLATE "C", '^(?:https?:)?//+([^/:?#]+)');
  destination text;
BEGIN
  foreign_host := link_host IS NOT NULL AND NOT EXISTS (
    SELECT FROM public.site_domains d
     WHERE d.tenant_id = p_release.tenant_id AND d.site_id = p_release.site_id
       AND d.host = pg_catalog.rtrim(link_host, '.') AND d.state IN ('ready', 'active')
  );
  IF p_link ? 'pageId' THEN
    IF p_link->>'pageId' ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN
      page_id := (p_link->>'pageId')::uuid;
    END IF;
    RETURN;
  END IF;
  IF foreign_host THEN RETURN; END IF;
  SELECT candidate INTO destination
    FROM private.extract_core_links_from_body(
           p_release.tenant_id, pg_catalog.jsonb_build_object('href', p_link->>'href')) links
   CROSS JOIN LATERAL pg_catalog.unnest(links.page_paths) candidate
   ORDER BY pg_catalog.char_length(candidate) DESC LIMIT 1;
  IF destination IS NULL OR destination = '/' THEN RETURN; END IF;
  SELECT h.doc_id INTO page_id
    FROM public.site_release_heads h
   WHERE h.tenant_id = p_release.tenant_id AND h.site_id = p_release.site_id
     AND h.locale = p_release.locale AND h.doc_kind = 'page' AND h.status = 'live'
     AND h.path = destination
   LIMIT 1;
  IF page_id IS NULL THEN
    SELECT r.doc_id INTO page_id
      FROM public.site_releases r
     WHERE r.tenant_id = p_release.tenant_id AND r.site_id = p_release.site_id
       AND r.locale = p_release.locale AND r.doc_kind = 'page' AND r.path = destination
     ORDER BY r.published_at DESC, r.id DESC LIMIT 1;
  END IF;
END;
$page$;
REVOKE ALL ON FUNCTION private.menu_link_page(public.site_releases, jsonb) FROM PUBLIC;

CREATE FUNCTION private.public_menu_link(p_release public.site_releases, p_link jsonb)
RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = ''
AS $link$
DECLARE
  href text := p_link->>'href';
  target record;
  current_path text;
BEGIN
  IF pg_catalog.jsonb_typeof(p_link) IS DISTINCT FROM 'object' OR href IS NULL
     OR (href = '' AND p_link ? 'pageId') THEN
    RETURN NULL;
  END IF;
  SELECT * INTO target FROM private.menu_link_page(p_release, p_link);
  IF target.page_id IS NULL THEN
    RETURN CASE WHEN NOT p_link ? 'pageId' THEN p_link END;
  END IF;

  SELECT h.path INTO current_path
    FROM public.site_release_heads h
    JOIN public.site_releases r ON r.tenant_id = h.tenant_id AND r.id = h.release_id
   WHERE h.tenant_id = p_release.tenant_id AND h.site_id = p_release.site_id AND h.locale = p_release.locale
     AND h.doc_kind = 'page' AND h.doc_id = target.page_id AND h.status = 'live' AND r.reach = 'listed'
     AND private.site_release_servable(r.tenant_id, r.referenced_worker_ids || r.ministry_assignment_id,
                                       r.referenced_fund_ids || r.fund_id, r.reach);
  IF current_path IS NULL THEN RETURN NULL; END IF;
  -- A typed address follows its page too: an earlier address never redirects to Home.
  href := CASE WHEN target.foreign_host THEN '' ELSE COALESCE(pg_catalog.substring(href, '(?i)^https://[^/?#]+'), '') END || current_path
          || COALESCE(pg_catalog.substring(href, '[?#].*$'), '');
  RETURN pg_catalog.jsonb_set(p_link - 'pageId', '{href}', pg_catalog.to_jsonb(href));
END;
$link$;
REVOKE ALL ON FUNCTION private.public_menu_link(public.site_releases, jsonb) FROM PUBLIC;

CREATE FUNCTION private.public_menu_body(p_release public.site_releases, p_body jsonb)
RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = ''
AS $menu$
DECLARE
  item jsonb;
  link jsonb;
  children jsonb;
  result jsonb := '[]'::jsonb;
BEGIN
  FOR item IN SELECT * FROM pg_catalog.jsonb_path_query(p_body, '$.items[*]') LOOP
    IF pg_catalog.jsonb_typeof(item->'items') = 'array' THEN
      WITH visible AS MATERIALIZED (
        SELECT private.public_menu_link(p_release, v.child) AS child, v.ord
          FROM pg_catalog.jsonb_array_elements(item->'items') WITH ORDINALITY AS v(child, ord)
      )
      SELECT pg_catalog.jsonb_agg(child ORDER BY ord) INTO children FROM visible WHERE child->>'href' <> '';
      IF children IS NOT NULL THEN
        result := result || pg_catalog.jsonb_set(item - 'pageId', '{items}', children);
      END IF;
    ELSE
      link := private.public_menu_link(p_release, item);
      IF link IS NOT NULL THEN result := result || link; END IF;
    END IF;
  END LOOP;
  RETURN pg_catalog.jsonb_set(p_body, '{items}', result);
END;
$menu$;
REVOKE ALL ON FUNCTION private.public_menu_body(public.site_releases, jsonb) FROM PUBLIC;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DO $patch$
DECLARE
  target CONSTANT regprocedure := 'tenant_guard.fulfil_site_publish(uuid,uuid,uuid,uuid,text,jsonb,uuid[],uuid[],uuid[],uuid,timestamptz,jsonb,text,uuid[],uuid[],text[],text[],timestamptz)'::regprocedure;
  definition text := pg_catalog.pg_get_functiondef(target);
  before_text text;
  after_text text;
BEGIN
  before_text := $before$  v_nav_release_id UUID;$before$;
  after_text := $after$  v_nav_release_id UUID;
  v_menu_purpose text;
  v_conflict_label text;$after$;
  IF pg_catalog.array_length(pg_catalog.string_to_array(definition, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of % near %', target, before_text;
  END IF;
  definition := pg_catalog.replace(definition, before_text, after_text);
  before_text := $before$      v_menu_path text;$before$;
  after_text := $after$      v_menu_path text;
      v_menu_id text;$after$;
  IF pg_catalog.array_length(pg_catalog.string_to_array(definition, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of % near %', target, before_text;
  END IF;
  definition := pg_catalog.replace(definition, before_text, after_text);
  before_text := $before$      FOR v_href IN
        SELECT item ->> 'href'
          FROM pg_catalog.jsonb_path_query(p_navigation_body, '$.items[*]') AS menu(item)$before$;
  after_text := $after$      IF pg_catalog.jsonb_typeof(p_navigation_body->'items') IS DISTINCT FROM 'array'
         OR p_navigation_body ? 'footer' THEN
        RAISE EXCEPTION 'Publish one menu with a list of links.' USING ERRCODE = '22023';
      END IF;
      IF EXISTS (
        SELECT FROM pg_catalog.jsonb_array_elements(p_navigation_body->'items') AS top_item(item)
         WHERE pg_catalog.jsonb_typeof(item) IS DISTINCT FROM 'object'
            OR (item ? 'items' AND pg_catalog.jsonb_typeof(item->'items') IS DISTINCT FROM 'array')
      ) OR EXISTS (
        SELECT FROM pg_catalog.jsonb_path_query(p_navigation_body, '$.items[*].items[*]') AS child(item)
         WHERE pg_catalog.jsonb_typeof(item) IS DISTINCT FROM 'object' OR item ? 'items'
      ) THEN
        RAISE EXCEPTION 'A group can contain links only.' USING ERRCODE = '22023';
      END IF;
      v_menu_purpose := COALESCE(p_navigation_body->>'purpose', 'primary');
      IF v_menu_purpose NOT IN ('primary', 'footer') THEN
        RAISE EXCEPTION 'Choose Main menu or Footer menu.' USING ERRCODE = '22023';
      END IF;
      IF EXISTS (
        SELECT FROM public.site_release_heads h
         WHERE h.tenant_id = p_tenant_id AND h.site_id = v_intent.site_id AND h.locale = v_intent.locale
           AND h.doc_kind = 'navigation' AND h.doc_id = v_intent.navigation_doc_id
           AND h.status = 'live' AND h.menu_purpose <> v_menu_purpose
      ) THEN
        RAISE EXCEPTION 'A menu keeps its purpose. Create a new menu instead.'
          USING ERRCODE = '22023', HINT = 'navigation_purpose_taken';
      END IF;
      SELECT NULLIF(pg_catalog.btrim(r.body->>'label'), '') INTO v_conflict_label
        FROM public.site_release_heads h
        LEFT JOIN public.site_releases r ON r.tenant_id = h.tenant_id AND r.id = h.release_id
         AND r.site_id = h.site_id AND r.doc_kind = h.doc_kind AND r.doc_id = h.doc_id AND r.locale = h.locale
       WHERE h.tenant_id = p_tenant_id AND h.site_id = v_intent.site_id AND h.locale = v_intent.locale
         AND h.doc_kind = 'navigation' AND h.status = 'live' AND h.doc_id <> v_intent.navigation_doc_id
         AND h.menu_purpose = v_menu_purpose;
      IF FOUND THEN
        RAISE EXCEPTION 'This website already has a % menu%. Open it to change it.',
          CASE WHEN v_menu_purpose = 'footer' THEN 'footer' ELSE 'main' END,
          COALESCE(' called “' || v_conflict_label || '”', '')
          USING ERRCODE = '22023', HINT = 'navigation_purpose_taken';
      END IF;
      FOR v_href, v_menu_id IN
        SELECT item ->> 'href', item ->> 'pageId'
          FROM pg_catalog.jsonb_path_query(p_navigation_body, '$.items[*]') AS menu(item)
         WHERE item ? 'href'
        UNION ALL
        SELECT item ->> 'href', item ->> 'pageId'
          FROM pg_catalog.jsonb_path_query(p_navigation_body, '$.items[*].items[*]') AS child(item)$after$;
  IF pg_catalog.array_length(pg_catalog.string_to_array(definition, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of % near %', target, before_text;
  END IF;
  definition := pg_catalog.replace(definition, before_text, after_text);
  before_text := $before$        IF (v_menu_path = v_path AND v_reach = 'link_only') OR EXISTS ($before$;
  after_text := $after$        IF v_menu_id IS NOT NULL AND NOT (
          (v_menu_id = v_intent.page_doc_id::text AND v_menu_path = v_path) IS TRUE
          OR EXISTS (
            SELECT FROM public.site_release_heads h
             WHERE h.tenant_id = p_tenant_id AND h.site_id = v_intent.site_id AND h.locale = v_intent.locale
               AND h.doc_kind = 'page' AND h.status = 'live' AND h.doc_id::text = v_menu_id
               AND h.path = v_menu_path AND h.doc_id IS DISTINCT FROM v_intent.page_doc_id
          )
        ) THEN
          RAISE EXCEPTION 'This page moved or was taken down. Check the menu and publish again.'
            USING ERRCODE = '22023', HINT = 'navigation_page_moved';
        END IF;

        IF (v_menu_path = v_path AND v_reach = 'link_only') OR EXISTS ($after$;
  IF pg_catalog.array_length(pg_catalog.string_to_array(definition, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of % near %', target, before_text;
  END IF;
  definition := pg_catalog.replace(definition, before_text, after_text);
  before_text := $before$         SET release_id = v_nav_release_id,$before$;
  after_text := $after$         SET release_id = v_nav_release_id,
             menu_purpose = v_menu_purpose,$after$;
  IF pg_catalog.array_length(pg_catalog.string_to_array(definition, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of % near %', target, before_text;
  END IF;
  definition := pg_catalog.replace(definition, before_text, after_text);
  before_text := $before$        release_id, status, head_revision, updated_at
      )
      VALUES (
        p_tenant_id, v_intent.site_id, 'navigation', v_intent.navigation_doc_id, v_intent.locale, NULL,$before$;
  after_text := $after$        menu_purpose, release_id, status, head_revision, updated_at
      )
      VALUES (
        p_tenant_id, v_intent.site_id, 'navigation', v_intent.navigation_doc_id, v_intent.locale, NULL, v_menu_purpose,$after$;
  IF pg_catalog.array_length(pg_catalog.string_to_array(definition, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of % near %', target, before_text;
  END IF;
  definition := pg_catalog.replace(definition, before_text, after_text);
  EXECUTE definition;
END;
$patch$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DO $patch$
DECLARE
  target CONSTANT regprocedure := 'private.extract_screened_entries(text,text,jsonb)'::regprocedure;
  definition text := pg_catalog.pg_get_functiondef(target);
  before_text text;
  after_text text;
BEGIN
  before_text := $before$      FOR v_nav IN SELECT a.elem FROM pg_catalog.jsonb_array_elements(p_body->'items') AS a(elem) LOOP$before$;
  after_text := $after$      FOR v_nav IN
        SELECT a.elem FROM pg_catalog.jsonb_array_elements(p_body->'items') AS a(elem)
        UNION ALL
        SELECT c.elem FROM pg_catalog.jsonb_path_query(p_body, '$.items[*].items[*]') AS c(elem)
      LOOP$after$;
  IF pg_catalog.array_length(pg_catalog.string_to_array(definition, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of % near %', target, before_text;
  END IF;
  definition := pg_catalog.replace(definition, before_text, after_text);
  EXECUTE definition;
END;
$patch$;

DO $patch$
DECLARE
  target CONSTANT regprocedure := 'private.public_site_body(public.site_releases)'::regprocedure;
  definition text := pg_catalog.pg_get_functiondef(target);
  before_text text;
  after_text text;
BEGIN
  before_text := $before$  IF v_unavailable IS NULL THEN$before$;
  after_text := $after$  IF p_release.doc_kind = 'navigation' AND COALESCE(pg_catalog.cardinality(v_unavailable), 0) = 0 THEN
    RETURN private.public_menu_body(p_release, v_body);
  END IF;
  IF v_unavailable IS NULL THEN$after$;
  IF pg_catalog.array_length(pg_catalog.string_to_array(definition, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of % near %', target, before_text;
  END IF;
  definition := pg_catalog.replace(definition, before_text, after_text);
  before_text := $before$  RETURN v_body;
END;$before$;
  after_text := $after$  IF p_release.doc_kind = 'navigation' THEN
    RETURN private.public_menu_body(p_release, v_body);
  END IF;
  RETURN v_body;
END;$after$;
  IF pg_catalog.array_length(pg_catalog.string_to_array(definition, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of % near %', target, before_text;
  END IF;
  definition := pg_catalog.replace(definition, before_text, after_text);
  EXECUTE definition;
END;
$patch$;

DO $patch$
DECLARE
  target CONSTANT regprocedure := 'public.read_public_site(text)'::regprocedure;
  definition text := pg_catalog.pg_get_functiondef(target);
  before_text text;
  after_text text;
BEGIN
  before_text := $before$         (SELECT private.public_site_body(nav)$before$;
  after_text := $after$         (SELECT CASE WHEN menus ? 'footer'
                   THEN COALESCE(menus->'primary', '{}'::jsonb) || pg_catalog.jsonb_build_object('footer', menus->'footer')
                   ELSE menus->'primary' END
            FROM (
          SELECT pg_catalog.jsonb_object_agg(h.menu_purpose, private.public_site_body(nav)) AS menus$after$;
  IF pg_catalog.array_length(pg_catalog.string_to_array(definition, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of % near %', target, before_text;
  END IF;
  definition := pg_catalog.replace(definition, before_text, after_text);
  before_text := $before$                   'listed'
                 )),$before$;
  after_text := $after$                   'listed'
                 )
            ) shown),$after$;
  IF pg_catalog.array_length(pg_catalog.string_to_array(definition, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of % near %', target, before_text;
  END IF;
  definition := pg_catalog.replace(definition, before_text, after_text);
  EXECUTE definition;
END;
$patch$;

DO $patch$
DECLARE
  target CONSTANT regprocedure := 'public.web_studio_release_standing(uuid,uuid[])'::regprocedure;
  definition text := pg_catalog.pg_get_functiondef(target);
  before_text text;
  after_text text;
BEGIN
  before_text := $before$         pg_catalog.cardinality(s.hosts) > 0
           AND l.locale = 'en'
           AND COALESCE(private.normalize_site_page_path(
                 CASE WHEN l.path = '/' THEN 'home' ELSE pg_catalog.substr(l.path, 2) END
               ) = l.path, false)
           AND private.site_release_servable(
                 r.tenant_id,
                 r.referenced_worker_ids || r.ministry_assignment_id,
                 r.referenced_fund_ids || r.fund_id,
                 r.reach
               ),
$before$;
  after_text := $after$         EXISTS (
           SELECT FROM pg_catalog.unnest(s.hosts) AS domain(host)
            CROSS JOIN LATERAL public.admit_public_request_v2(domain.host, l.path) AS admitted
            WHERE admitted.tenant_id = p_tenant_id AND admitted.site_id = l.site_id
              AND admitted.release_id = l.release_id
         ),
$after$;
  IF pg_catalog.array_length(pg_catalog.string_to_array(definition, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of % near %', target, before_text;
  END IF;
  definition := pg_catalog.replace(definition, before_text, after_text);
  EXECUTE definition;
END;
$patch$;

-- A link typed to an earlier address also leads to its page while that page is Home.
DO $patch$
DECLARE
  target CONSTANT regprocedure := 'public.web_studio_page_links(uuid,uuid,text[],uuid,uuid)'::regprocedure;
  definition text := pg_catalog.pg_get_functiondef(target);
  before_text text := $before$ AND h.doc_id=a.page_id AND h.status='live' AND h.path<>'/'$before$;
  after_text text := $after$ AND h.doc_id=a.page_id AND h.status='live'$after$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(definition, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of % near %', target, before_text;
  END IF;
  EXECUTE pg_catalog.replace(definition, before_text, after_text);
END;
$patch$;

CREATE FUNCTION public.web_studio_menu_placements(p_tenant_id uuid, p_site_id uuid, p_page_doc_id uuid)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $placements$
  SELECT (
    SELECT COALESCE(pg_catalog.jsonb_agg(h.doc_id ORDER BY h.doc_id), '[]'::jsonb)
      FROM public.site_release_heads AS h
      JOIN public.site_releases AS nav ON nav.tenant_id = h.tenant_id AND nav.id = h.release_id
      JOIN public.site_release_heads AS page
        ON page.tenant_id = h.tenant_id AND page.site_id = h.site_id AND page.locale = h.locale
       AND page.doc_kind = 'page' AND page.doc_id = p_page_doc_id AND page.status = 'live'
     WHERE h.tenant_id = p_tenant_id AND h.site_id = p_site_id AND h.locale = 'en'
       AND h.doc_kind = 'navigation' AND h.status = 'live' AND nav.doc_kind = 'navigation'
       AND private.site_release_servable(nav.tenant_id, nav.referenced_worker_ids, nav.referenced_fund_ids, 'listed')
       AND EXISTS (
         SELECT FROM public.site_domains AS d
          CROSS JOIN LATERAL public.admit_public_request(d.host, '/') AS home
          CROSS JOIN LATERAL public.admit_public_request_v2(d.host, page.path) AS admitted
          WHERE d.tenant_id = h.tenant_id AND d.site_id = h.site_id
            AND home.site_id = h.site_id AND home.tenant_id = h.tenant_id
            AND admitted.tenant_id = h.tenant_id AND admitted.site_id = h.site_id
            AND admitted.release_id = page.release_id
       )
       AND EXISTS (
         SELECT FROM (
           SELECT pg_catalog.jsonb_path_query(nav.body, '$.items[*]') AS link
           UNION ALL
           SELECT pg_catalog.jsonb_path_query(nav.body, '$.items[*].items[*]')
         ) AS links
          WHERE (SELECT leads_to.page_id FROM private.menu_link_page(nav, link) AS leads_to) = p_page_doc_id
            AND private.public_menu_link(nav, link) IS NOT NULL
            AND NOT EXISTS (
              SELECT FROM private.extract_core_links_from_body(
                nav.tenant_id, pg_catalog.jsonb_build_object('href', link->'href')) AS named
               WHERE named.fund_ids && private.unavailable_site_funds(nav)
            )
       )
  )
  WHERE p_tenant_id = authz.current_tenant_id() AND authz.assignment_holds('web_studio.edit')
    AND EXISTS (SELECT FROM public.sites WHERE tenant_id = p_tenant_id AND id = p_site_id);
$placements$;
REVOKE ALL ON FUNCTION public.web_studio_menu_placements(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.web_studio_menu_placements(uuid, uuid, uuid) TO authenticated;

COMMIT;
SELECT pg_notify('pgrst', 'reload schema');
