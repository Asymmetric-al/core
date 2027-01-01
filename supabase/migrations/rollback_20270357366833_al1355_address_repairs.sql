-- AL-1355. Only reverse an unused installation. A live repair, tombstone or
-- withdrawal receipt must survive a release rollback. Correct forward there.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE private.site_page_addresses, private.site_address_receipts IN ACCESS EXCLUSIVE MODE;
DO $guard$
BEGIN
  IF EXISTS (SELECT FROM private.site_address_receipts)
     OR EXISTS (SELECT FROM private.site_page_addresses WHERE kind='repair') THEN
    RAISE EXCEPTION 'Keep address reservations and confirmation receipts. Correct forward.';
  END IF;
END;
$guard$;

DO $restore$
DECLARE
  part record;
  definition text;
BEGIN
  FOR part IN SELECT * FROM (VALUES
    ('public.web_studio_page_links(uuid,uuid,text[],uuid,uuid)'::regprocedure,
     $old$    'links',COALESCE(v_links,'{}'::jsonb),
    'redirects',COALESCE(v_redirects,'{}'::jsonb),
    'returning',COALESCE((
      SELECT pg_catalog.jsonb_object_agg(source.path,a.kind)
        FROM pg_catalog.unnest(p_paths) AS source(path)
        JOIN private.site_page_addresses a
          ON a.tenant_id=p_tenant_id AND a.site_id=p_site_id AND a.locale='en'
         AND a.page_id=p_page_doc_id AND a.path_key=pg_catalog.sha256(pg_catalog.convert_to(source.path,'UTF8'))
         AND a.path=source.path
        JOIN public.site_release_heads page
          ON page.tenant_id=a.tenant_id AND page.site_id=a.site_id AND page.locale=a.locale
         AND page.doc_kind='page' AND page.doc_id=a.page_id AND page.status='withdrawn'
         AND page.withdrawal_cause='manual' AND page.path IS NOT NULL
       WHERE p_page_doc_id IS NOT NULL AND private.valid_old_site_path(source.path)
         AND (pg_catalog.cardinality(v_names)=0 OR NOT EXISTS (
           SELECT FROM private.screened_address_lines(source.path) AS l(line)
            WHERE EXISTS (SELECT FROM pg_catalog.unnest(v_names) n(pattern) WHERE pg_catalog.strpos(l.line,n.pattern)>0)
         ))
    ),'{}'::jsonb),
$old$,
     $new$    'links',COALESCE(v_links,'{}'::jsonb),
$new$),
    ('public.web_studio_page_links(uuid,uuid,text[],uuid,uuid)'::regprocedure,
     $old$  SELECT pg_catalog.jsonb_object_agg(m.spelling,m.destination),
         pg_catalog.jsonb_object_agg(m.spelling,m.redirect) FILTER (WHERE m.redirect IS NOT NULL)
    INTO v_links,v_redirects
$old$,
     $new$  SELECT pg_catalog.jsonb_object_agg(m.spelling,m.destination) INTO v_links
$new$),
    ('public.web_studio_page_links(uuid,uuid,text[],uuid,uuid)'::regprocedure,
     $old$    SELECT source.path AS spelling,h.path AS destination,
           CASE WHEN a.kind='repair' THEN 'repair' WHEN page.status<>'live' THEN 'replacement' END AS redirect
$old$,
     $new$    SELECT source.path AS spelling,h.path AS destination
$new$),
    ('public.web_studio_page_links(uuid,uuid,text[],uuid,uuid)'::regprocedure,
     $old$  v_links jsonb;
  v_redirects jsonb;
$old$,
     $new$  v_links jsonb;
$new$),
    ('public.web_studio_page_links(uuid,uuid,text[],uuid,uuid)'::regprocedure,
     $old$     SELECT FROM pg_catalog.unnest(ARRAY[m.spelling,m.destination]) AS shown(address)
      CROSS JOIN LATERAL private.screened_address_lines(shown.address) AS l(line)
$old$,
     $new$     SELECT FROM private.screened_address_lines(m.spelling) AS l(line)
$new$),
    ('public.web_studio_page_links(uuid,uuid,text[],uuid,uuid)'::regprocedure,
     $old$       AND (r.reach='listed' OR (a.kind='page' AND page.status='live' AND a.reach='link_only'))
     WHERE private.valid_old_site_path(source.path) AND (h.path='/' OR private.valid_old_site_path(h.path))
       AND private.site_release_servable($old$,
     $new$       AND (r.reach='listed' OR a.reach='link_only')
     WHERE private.site_release_servable($new$),
    ('public.web_studio_page_links(uuid,uuid,text[],uuid,uuid)'::regprocedure,
     $old$        ON a.tenant_id=p_tenant_id AND a.site_id=p_site_id AND a.locale='en'
       AND a.path_key=pg_catalog.sha256(pg_catalog.convert_to(source.path,'UTF8'))
      JOIN public.site_release_heads page
        ON page.tenant_id=a.tenant_id AND page.site_id=a.site_id AND page.locale=a.locale
       AND page.doc_kind='page' AND page.doc_id=a.page_id
      LEFT JOIN private.site_address_receipts chosen
        ON a.kind='page' AND page.status='withdrawn' AND page.withdrawal_cause='manual' AND page.path IS NOT NULL
       AND page.doc_id IS DISTINCT FROM p_page_doc_id
       AND chosen.tenant_id=a.tenant_id AND chosen.site_id=a.site_id AND chosen.locale=a.locale
       AND chosen.kind='replacement' AND chosen.head_id=page.id AND chosen.head_revision=page.head_revision
      JOIN public.site_release_heads h
        ON h.tenant_id=a.tenant_id AND h.site_id=a.site_id AND h.locale=a.locale AND h.doc_kind='page'
       AND h.doc_id=CASE WHEN page.status='live' THEN a.page_id ELSE chosen.target_page_id END
       AND h.status='live' AND h.path<>(source.path COLLATE "C")$old$,
     $new$        ON a.tenant_id=p_tenant_id AND a.site_id=p_site_id AND a.locale='en' AND a.kind='page'
       AND a.path_key=pg_catalog.sha256(pg_catalog.convert_to(source.path,'UTF8')) AND a.left_at IS NOT NULL
      JOIN public.site_release_heads h
        ON h.tenant_id=a.tenant_id AND h.site_id=a.site_id AND h.locale=a.locale
       AND h.doc_kind='page' AND h.doc_id=a.page_id AND h.status='live'$new$),
    ('private.site_withdrawal_receipt(uuid,uuid,uuid,uuid,uuid,text)'::regprocedure,
     $old$     AND (p_reason IS NULL OR x.target_release_id IS NULL)
     AND a.details ? 'reason' AND$old$,
     $new$     AND a.details ? 'reason' AND$new$),
    ('private.site_withdrawal_receipt(uuid,uuid,uuid,uuid,uuid,text)'::regprocedure,
     $old$(a.details->>'head_revision')::bigint
  ) || CASE WHEN x.target_release_id IS NULL THEN '{}'::jsonb
            ELSE pg_catalog.jsonb_build_object('replacement_release_id',x.target_release_id) END$old$,
     $new$(a.details->>'head_revision')::bigint
  )$new$),
    ('private.site_withdrawal_receipt(uuid,uuid,uuid,uuid,uuid,text)'::regprocedure,
     $old$AS a
    LEFT JOIN private.site_address_receipts AS x
      ON x.tenant_id=a.tenant_id AND x.site_id=(a.details->>'site_id')::uuid AND x.locale='en'
     AND x.kind='replacement' AND x.request_key=p_release_id AND x.head_id=p_head_id
   WHERE a.tenant_id = p_tenant_id$old$,
     $new$AS a
   WHERE a.tenant_id = p_tenant_id$new$),
    ('private.check_site_page_address()'::regprocedure,
     $old$  PERFORM private.checked_page_address_owner(NEW.tenant_id,NEW.site_id,NEW.path,true);

  SELECT h.path, NULLIF$old$,
     $new$  SELECT h.path, NULLIF$new$),
    ('private.menu_link_page(public.site_releases,jsonb)'::regprocedure,
     $old$     ORDER BY r.published_at DESC, r.id DESC LIMIT 1;
  END IF;
  IF page_id IS NULL THEN
    SELECT a.page_id INTO page_id
      FROM private.site_page_addresses a
     WHERE a.tenant_id = p_release.tenant_id AND a.site_id = p_release.site_id AND a.locale = p_release.locale
       AND a.path_key = pg_catalog.sha256(pg_catalog.convert_to(destination, 'UTF8'));
    -- An all-null result marks a reserved address without a page.
    IF FOUND AND page_id IS NULL THEN foreign_host := NULL; END IF;
  END IF;
$old$,
     $new$     ORDER BY r.published_at DESC, r.id DESC LIMIT 1;
  END IF;
$new$),
    ('private.public_menu_link(public.site_releases,jsonb)'::regprocedure,
     $old$  IF target IS NULL THEN RETURN NULL; END IF;
  IF target.page_id IS NULL THEN$old$,
     $new$  IF target.page_id IS NULL THEN$new$),
    ('private.record_site_page_address()'::regprocedure,
     $old$  IF NOT FOUND THEN
    UPDATE private.site_page_addresses SET left_at = pg_catalog.now()
     WHERE tenant_id = NEW.tenant_id AND site_id = NEW.site_id AND locale = NEW.locale
       AND page_id = NEW.doc_id AND kind = 'page' AND left_at IS NULL
       AND path_key <> pg_catalog.sha256(pg_catalog.convert_to(NEW.path, 'UTF8'));
    RETURN NULL;
  END IF;$old$,
     $new$  IF NOT FOUND THEN
    RETURN NULL;
  END IF;$new$),
    ('private.record_site_page_address()'::regprocedure,
     $old$AND page_id = OLD.doc_id;$old$,
     $new$AND page_id = OLD.doc_id AND kind = 'page';$new$)
  ) AS changes(target,anchor,replacement) LOOP
    definition := pg_catalog.pg_get_functiondef(part.target);
    IF pg_catalog.cardinality(pg_catalog.string_to_array(definition,part.anchor)) <> 2 THEN
      RAISE EXCEPTION 'Expected one matching section in %',part.target;
    END IF;
    EXECUTE pg_catalog.replace(definition,part.anchor,part.replacement);
  END LOOP;
END;
$restore$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DO $restore$
DECLARE
  part record;
  definition text;
BEGIN
  FOR part IN SELECT * FROM (VALUES
    ('tenant_guard.read_site_publish_result(uuid,uuid,uuid,text,boolean)'::regprocedure,
     $old$      IF v_receipt IS NOT NULL THEN
        IF (v_receipt->>'replacement_release_id') IS DISTINCT FROM p_request_fingerprint THEN
          RAISE EXCEPTION 'Review the chosen destination again.' USING ERRCODE='23505', HINT='request_key_used';
        END IF;
        RETURN pg_catalog.jsonb_build_object($old$,
     $new$      IF v_receipt IS NOT NULL THEN
        RETURN pg_catalog.jsonb_build_object($new$)
  ) AS changes(target,anchor,replacement) LOOP
    definition := pg_catalog.pg_get_functiondef(part.target);
    IF pg_catalog.cardinality(pg_catalog.string_to_array(definition,part.anchor)) <> 2 THEN
      RAISE EXCEPTION 'Expected one matching section in %',part.target;
    END IF;
    EXECUTE pg_catalog.replace(definition,part.anchor,part.replacement);
  END LOOP;
END;
$restore$;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE FUNCTION public.read_public_old_address(p_host text, p_path text)
RETURNS TABLE(path text, site_id uuid, generation bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_page record;
BEGIN
  IF p_path IS NULL OR p_path = '/' OR
     private.normalize_site_page_path(pg_catalog.substr(p_path, 2)) IS DISTINCT FROM (p_path COLLATE "C") THEN
    RETURN;
  END IF;

  SELECT n.tenant_id, n.site_id, n.generation, a.reach, h.path, h.release_id
    INTO v_page
    FROM public.admit_public_request_v2(p_host, NULL) AS n
    JOIN private.site_page_addresses AS a
      ON a.tenant_id = n.tenant_id AND a.site_id = n.site_id AND a.locale = 'en'
     AND a.path_key = pg_catalog.sha256(pg_catalog.convert_to(p_path, 'UTF8'))
     AND a.kind = 'page'
    JOIN public.site_release_heads AS h
      ON h.tenant_id = a.tenant_id AND h.site_id = a.site_id AND h.locale = a.locale
     AND h.doc_kind = 'page' AND h.doc_id = a.page_id AND h.status = 'live'
     AND h.path <> (p_path COLLATE "C") AND h.path <> '/'
    JOIN public.site_releases AS r
      ON r.tenant_id = h.tenant_id AND r.site_id = h.site_id AND r.locale = h.locale
     AND r.id = h.release_id AND r.doc_id = h.doc_id AND r.doc_kind = h.doc_kind AND r.path = h.path
     AND r.subject_kind IN ('standard', 'article');

  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF pg_catalog.cardinality(private.screen_publish_withheld_names(v_page.tenant_id, p_path, NULL, NULL)) <> 0 THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT v_page.path, n.site_id, n.generation
    FROM public.admit_public_request_v2(p_host, v_page.path) AS n
   WHERE n.tenant_id = v_page.tenant_id AND n.site_id = v_page.site_id
     AND n.generation = v_page.generation AND n.release_id = v_page.release_id
     AND (n.listed OR v_page.reach = 'link_only');
END;
$$;

DROP FUNCTION public.withdraw_site_page_to(uuid,uuid,uuid,text,uuid,uuid);
DROP FUNCTION public.repair_site_address(uuid,uuid,text,uuid,uuid,uuid);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.withdraw_site_page_to(uuid,uuid,uuid,text,uuid,uuid);
DROP FUNCTION tenant_guard.repair_site_address(uuid,uuid,text,uuid,uuid,uuid);
RESET ROLE;
DROP FUNCTION private.apply_site_address(tenant_guard.command_context,uuid,text,uuid,uuid,text,uuid,uuid,text);
DROP FUNCTION public.web_studio_address_source(uuid,uuid,uuid);
DROP FUNCTION public.web_studio_address_targets(uuid,uuid,uuid,text,integer);
DROP FUNCTION public.web_studio_old_addresses(uuid,uuid,uuid,integer);
DROP FUNCTION private.checked_page_address_owner(uuid,uuid,text,boolean);
DROP FUNCTION private.address_pages(uuid,uuid,uuid);
DROP FUNCTION private.address_page_allowed(uuid,uuid);
DROP FUNCTION private.unscreened_address_pages(uuid,uuid,uuid);
DROP FUNCTION private.valid_old_site_path(text);
DROP TABLE private.site_address_receipts;
ALTER TABLE private.site_page_addresses DROP COLUMN revision;

NOTIFY pgrst, 'reload schema';
COMMIT;
