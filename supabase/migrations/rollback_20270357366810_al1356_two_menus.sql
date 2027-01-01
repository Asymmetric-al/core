-- AL-1356. Revert later patches first. Refuse to discard live footer publication.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

-- The strongest lock of this file comes first, so no menu goes live between the check and the change.
LOCK TABLE public.site_release_heads IN ACCESS EXCLUSIVE MODE;
DO $guard$
BEGIN
  IF EXISTS (SELECT FROM public.site_release_heads WHERE status='live' AND menu_purpose='footer') THEN
    RAISE EXCEPTION 'Withdraw all footer menus before rolling back.';
  END IF;
  -- The version before reads and checks only the top level of a menu.
  IF EXISTS (
    SELECT FROM public.site_release_heads h
      JOIN public.site_releases r ON r.tenant_id = h.tenant_id AND r.id = h.release_id
     WHERE h.status = 'live' AND h.doc_kind = 'navigation'
       AND pg_catalog.jsonb_path_exists(r.body, '$.items[*].items')
  ) THEN
    RAISE EXCEPTION 'Publish every live menu without groups before rolling back.';
  END IF;
END;
$guard$;

DROP FUNCTION public.web_studio_menu_placements(uuid, uuid, uuid);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DO $patch$
DECLARE
  target CONSTANT regprocedure := 'tenant_guard.fulfil_site_publish(uuid,uuid,uuid,uuid,text,jsonb,uuid[],uuid[],uuid[],uuid,timestamptz,jsonb,text,uuid[],uuid[],text[],text[],timestamptz)'::regprocedure;
  definition text := pg_catalog.pg_get_functiondef(target);
  before_text text;
  after_text text;
BEGIN
  before_text := $before$        menu_purpose, release_id, status, head_revision, updated_at
      )
      VALUES (
        p_tenant_id, v_intent.site_id, 'navigation', v_intent.navigation_doc_id, v_intent.locale, NULL, v_menu_purpose,$before$;
  after_text := $after$        release_id, status, head_revision, updated_at
      )
      VALUES (
        p_tenant_id, v_intent.site_id, 'navigation', v_intent.navigation_doc_id, v_intent.locale, NULL,$after$;
  IF pg_catalog.array_length(pg_catalog.string_to_array(definition, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of % near %', target, before_text;
  END IF;
  definition := pg_catalog.replace(definition, before_text, after_text);
  before_text := $before$         SET release_id = v_nav_release_id,
             menu_purpose = v_menu_purpose,$before$;
  after_text := $after$         SET release_id = v_nav_release_id,$after$;
  IF pg_catalog.array_length(pg_catalog.string_to_array(definition, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of % near %', target, before_text;
  END IF;
  definition := pg_catalog.replace(definition, before_text, after_text);
  before_text := $before$        IF v_menu_id IS NOT NULL AND NOT (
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

        IF (v_menu_path = v_path AND v_reach = 'link_only') OR EXISTS ($before$;
  after_text := $after$        IF (v_menu_path = v_path AND v_reach = 'link_only') OR EXISTS ($after$;
  IF pg_catalog.array_length(pg_catalog.string_to_array(definition, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of % near %', target, before_text;
  END IF;
  definition := pg_catalog.replace(definition, before_text, after_text);
  before_text := $before$      IF pg_catalog.jsonb_typeof(p_navigation_body->'items') IS DISTINCT FROM 'array'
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
          FROM pg_catalog.jsonb_path_query(p_navigation_body, '$.items[*].items[*]') AS child(item)$before$;
  after_text := $after$      FOR v_href IN
        SELECT item ->> 'href'
          FROM pg_catalog.jsonb_path_query(p_navigation_body, '$.items[*]') AS menu(item)$after$;
  IF pg_catalog.array_length(pg_catalog.string_to_array(definition, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of % near %', target, before_text;
  END IF;
  definition := pg_catalog.replace(definition, before_text, after_text);
  before_text := $before$      v_menu_path text;
      v_menu_id text;$before$;
  after_text := $after$      v_menu_path text;$after$;
  IF pg_catalog.array_length(pg_catalog.string_to_array(definition, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of % near %', target, before_text;
  END IF;
  definition := pg_catalog.replace(definition, before_text, after_text);
  before_text := $before$  v_nav_release_id UUID;
  v_menu_purpose text;
  v_conflict_label text;$before$;
  after_text := $after$  v_nav_release_id UUID;$after$;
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
  before_text := $before$      FOR v_nav IN
        SELECT a.elem FROM pg_catalog.jsonb_array_elements(p_body->'items') AS a(elem)
        UNION ALL
        SELECT c.elem FROM pg_catalog.jsonb_path_query(p_body, '$.items[*].items[*]') AS c(elem)
      LOOP$before$;
  after_text := $after$      FOR v_nav IN SELECT a.elem FROM pg_catalog.jsonb_array_elements(p_body->'items') AS a(elem) LOOP$after$;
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
  before_text := $before$  IF p_release.doc_kind = 'navigation' THEN
    RETURN private.public_menu_body(p_release, v_body);
  END IF;
  RETURN v_body;
END;$before$;
  after_text := $after$  RETURN v_body;
END;$after$;
  IF pg_catalog.array_length(pg_catalog.string_to_array(definition, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of % near %', target, before_text;
  END IF;
  definition := pg_catalog.replace(definition, before_text, after_text);
  before_text := $before$  IF p_release.doc_kind = 'navigation' AND COALESCE(pg_catalog.cardinality(v_unavailable), 0) = 0 THEN
    RETURN private.public_menu_body(p_release, v_body);
  END IF;
  IF v_unavailable IS NULL THEN$before$;
  after_text := $after$  IF v_unavailable IS NULL THEN$after$;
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
  before_text := $before$                   'listed'
                 )
            ) shown),$before$;
  after_text := $after$                   'listed'
                 )),$after$;
  IF pg_catalog.array_length(pg_catalog.string_to_array(definition, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of % near %', target, before_text;
  END IF;
  definition := pg_catalog.replace(definition, before_text, after_text);
  before_text := $before$         (SELECT CASE WHEN menus ? 'footer'
                   THEN COALESCE(menus->'primary', '{}'::jsonb) || pg_catalog.jsonb_build_object('footer', menus->'footer')
                   ELSE menus->'primary' END
            FROM (
          SELECT pg_catalog.jsonb_object_agg(h.menu_purpose, private.public_site_body(nav)) AS menus$before$;
  after_text := $after$         (SELECT private.public_site_body(nav)$after$;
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
  before_text := $before$         EXISTS (
           SELECT FROM pg_catalog.unnest(s.hosts) AS domain(host)
            CROSS JOIN LATERAL public.admit_public_request_v2(domain.host, l.path) AS admitted
            WHERE admitted.tenant_id = p_tenant_id AND admitted.site_id = l.site_id
              AND admitted.release_id = l.release_id
         ),
$before$;
  after_text := $after$         pg_catalog.cardinality(s.hosts) > 0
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
$after$;
  IF pg_catalog.array_length(pg_catalog.string_to_array(definition, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of % near %', target, before_text;
  END IF;
  definition := pg_catalog.replace(definition, before_text, after_text);
  EXECUTE definition;
END;
$patch$;

DO $patch$
DECLARE
  target CONSTANT regprocedure := 'public.web_studio_page_links(uuid,uuid,text[],uuid,uuid)'::regprocedure;
  definition text := pg_catalog.pg_get_functiondef(target);
  before_text text := $before$ AND h.doc_id=a.page_id AND h.status='live'$before$;
  after_text text := $after$ AND h.doc_id=a.page_id AND h.status='live' AND h.path<>'/'$after$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(definition, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of % near %', target, before_text;
  END IF;
  EXECUTE pg_catalog.replace(definition, before_text, after_text);
END;
$patch$;

DROP FUNCTION private.public_menu_body(public.site_releases, jsonb);
DROP FUNCTION private.public_menu_link(public.site_releases, jsonb);
DROP FUNCTION private.menu_link_page(public.site_releases, jsonb);
CREATE UNIQUE INDEX site_release_heads_live_nav_uidx ON public.site_release_heads (site_id, locale)
  WHERE doc_kind = 'navigation' AND status = 'live';
DROP INDEX public.site_release_heads_live_menu_uidx;
ALTER TABLE public.site_release_heads DROP COLUMN menu_purpose;
DELETE FROM public.field_policies WHERE tenant_id IS NULL AND record_type = 'site_release_heads' AND field_key = 'menu_purpose';

COMMIT;
SELECT pg_notify('pgrst', 'reload schema');
