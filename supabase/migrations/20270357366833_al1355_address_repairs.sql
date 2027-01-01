-- AL-1355. The existing address book arbitrates all claims. Receipts remember
-- confirmations, never source spellings. Only explicit withdrawals have a
-- replacement and only while the exact resulting head revision still stands.
--
-- Recovery. A second run fails at ADD COLUMN. Check the receipt table, the
-- revision column and the two commands before repairing the ledger. On an
-- unused installation run the companion rollback. Preserve live reservations
-- and receipts and correct forward once either command has succeeded.
-- Check begins
-- SELECT to_regclass('private.site_address_receipts') IS NOT NULL
--   AND EXISTS (SELECT FROM pg_catalog.pg_attribute WHERE attrelid=to_regclass('private.site_page_addresses')
--                AND attname='revision' AND NOT attisdropped)
--   AND to_regprocedure('public.repair_site_address(uuid,uuid,text,uuid,uuid,uuid)') IS NOT NULL
--   AND to_regprocedure('public.withdraw_site_page_to(uuid,uuid,uuid,text,uuid,uuid)') IS NOT NULL;
-- Check ends

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

ALTER TABLE private.site_page_addresses ADD COLUMN revision uuid;

CREATE TABLE private.site_address_receipts (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  site_id uuid NOT NULL,
  locale text NOT NULL CHECK (locale = 'en'),
  kind text NOT NULL CHECK (kind IN ('repair','replacement')),
  request_key uuid NOT NULL,
  actor_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  fingerprint bytea NOT NULL,
  target_page_id uuid,
  target_release_id uuid,
  head_id uuid,
  head_revision bigint,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  FOREIGN KEY (tenant_id, site_id) REFERENCES public.sites (tenant_id, id) ON DELETE CASCADE,
  UNIQUE (tenant_id, site_id, locale, kind, request_key),
  UNIQUE (tenant_id, site_id, locale, head_id, head_revision),
  CHECK ((target_page_id IS NULL) = (target_release_id IS NULL)),
  CHECK ((kind = 'repair' AND head_id IS NULL AND head_revision IS NULL) OR
         (kind = 'replacement' AND target_page_id IS NOT NULL AND head_id IS NOT NULL AND head_revision IS NOT NULL))
);
ALTER TABLE private.site_address_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.site_address_receipts FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.site_address_receipts FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.valid_old_site_path(p_path text)
RETURNS boolean LANGUAGE sql IMMUTABLE STRICT SECURITY INVOKER SET search_path = '' AS $$
  SELECT p_path <> '/' AND p_path NOT LIKE '/index/%'
     AND private.normalize_site_page_path(pg_catalog.substr(p_path, 2)) = (p_path COLLATE "C");
$$;

-- The live ordinary pages of a website. Nothing is screened for names here.
CREATE FUNCTION private.unscreened_address_pages(p_tenant_id uuid, p_site_id uuid, p_release_id uuid)
RETURNS TABLE (page_id uuid, release_id uuid, title text, path text, reach text)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT h.doc_id, h.release_id, COALESCE(NULLIF(pg_catalog.btrim(r.body->>'title'),''),h.path), h.path, r.reach
    FROM public.site_release_heads AS h
    JOIN public.site_releases AS r
      ON r.tenant_id=h.tenant_id AND r.site_id=h.site_id AND r.locale=h.locale
     AND r.id=h.release_id AND r.doc_kind=h.doc_kind AND r.doc_id=h.doc_id AND r.path=h.path
     AND r.subject_kind IN ('standard','article')
    JOIN private.site_page_addresses AS a
      ON a.tenant_id=h.tenant_id AND a.site_id=h.site_id AND a.locale=h.locale AND a.page_id=h.doc_id
     AND a.kind='page' AND a.left_at IS NULL AND a.path=h.path
   WHERE h.tenant_id=p_tenant_id AND h.site_id=p_site_id AND h.locale='en'
     AND h.doc_kind='page' AND h.status='live' AND private.valid_old_site_path(h.path)
     AND (p_release_id IS NULL OR h.release_id=p_release_id);
$$;

-- Whether one of these releases may be named and offered. The name check reads
-- the whole page, so a list asks only for the few pages it is about to show.
CREATE FUNCTION private.address_page_allowed(p_tenant_id uuid, p_release_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT FROM public.site_releases AS r
     WHERE r.tenant_id=p_tenant_id AND r.id=p_release_id
       AND private.site_release_servable(r.tenant_id, r.referenced_worker_ids || r.ministry_assignment_id,
                                         r.referenced_fund_ids || r.fund_id, r.reach)
       AND pg_catalog.cardinality(private.screen_publish_withheld_names(r.tenant_id,r.path,r.body,NULL))=0
  );
$$;

-- Resolve a single choice against its committed release.
CREATE FUNCTION private.address_pages(p_tenant_id uuid, p_site_id uuid, p_release_id uuid)
RETURNS TABLE (page_id uuid, release_id uuid, title text, path text, reach text)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT d.* FROM private.unscreened_address_pages(p_tenant_id,p_site_id,p_release_id) AS d
   WHERE p_release_id IS NOT NULL AND private.address_page_allowed(p_tenant_id,p_release_id);
$$;

REVOKE ALL ON FUNCTION private.valid_old_site_path(text), private.unscreened_address_pages(uuid,uuid,uuid),
  private.address_page_allowed(uuid,uuid), private.address_pages(uuid,uuid,uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

-- Both publishing and a new repair can collide with the same reservation.
-- Only a visible ordinary address can use the usual page-owner explanation.
CREATE FUNCTION private.checked_page_address_owner(p_tenant_id uuid, p_site_id uuid, p_path text, p_publishing boolean)
RETURNS text LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_owner record;
BEGIN
  SELECT a.kind,d.title INTO v_owner
    FROM private.site_page_addresses AS a
    JOIN public.site_release_heads AS h
      ON h.tenant_id=a.tenant_id AND h.site_id=a.site_id AND h.locale=a.locale
     AND h.doc_kind='page' AND h.doc_id=a.page_id AND h.status='live'
    JOIN LATERAL private.address_pages(a.tenant_id,a.site_id,h.release_id) AS d
      ON d.page_id=a.page_id AND d.reach='listed'
   WHERE a.tenant_id=p_tenant_id AND a.site_id=p_site_id AND a.locale='en'
     AND a.path_key=pg_catalog.sha256(pg_catalog.convert_to(p_path,'UTF8')) AND a.path=p_path
     AND pg_catalog.cardinality(private.screen_publish_withheld_names(a.tenant_id,p_path,NULL,NULL))=0;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This address is reserved. Choose another web address.'
      USING ERRCODE='23505', HINT='address_reserved';
  END IF;
  IF v_owner.kind='repair' AND p_publishing THEN
    RAISE EXCEPTION '“%” is an old link to “%”. Choose another web address for this page.',p_path,v_owner.title
      USING ERRCODE='23505', HINT='address_reserved';
  ELSIF v_owner.kind='repair' THEN
    RAISE EXCEPTION '“%” leads to “%”. Open that page and choose Change under Old web addresses.',p_path,v_owner.title
      USING ERRCODE='23505', HINT='address_reserved';
  END IF;
  RETURN v_owner.title;
END;
$$;
REVOKE ALL ON FUNCTION private.checked_page_address_owner(uuid,uuid,text,boolean)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION public.web_studio_address_source(p_tenant_id uuid, p_site_id uuid, p_release_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p_tenant_id=authz.current_tenant_id() AND authz.assignment_holds('web_studio.publish')
     AND EXISTS (SELECT FROM public.sites WHERE tenant_id=p_tenant_id AND id=p_site_id AND status='active')
     AND p_release_id IS NOT NULL AND EXISTS (SELECT FROM private.address_pages(p_tenant_id,p_site_id,p_release_id));
$$;

CREATE FUNCTION public.web_studio_address_targets(
  p_tenant_id uuid, p_site_id uuid, p_page_doc_id uuid, p_search text, p_offset integer
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_tenant_id IS DISTINCT FROM authz.current_tenant_id()
     OR authz.assignment_holds('web_studio.publish') IS NOT TRUE
     OR NOT EXISTS (SELECT FROM public.sites WHERE tenant_id=p_tenant_id AND id=p_site_id AND status='active') THEN
    RAISE EXCEPTION 'You cannot choose a page on this website.' USING ERRCODE='42501';
  END IF;
  IF p_offset IS NULL OR p_offset < 0 OR p_search IS NULL OR pg_catalog.char_length(p_search)>200 THEN
    RAISE EXCEPTION 'Check the title or address and search again.' USING ERRCODE='22023';
  END IF;

  RETURN (
    WITH found AS (
      SELECT d.title,d.path,d.release_id FROM private.unscreened_address_pages(p_tenant_id,p_site_id,NULL) AS d
       WHERE d.reach='listed' AND d.page_id IS DISTINCT FROM p_page_doc_id
         AND pg_catalog.strpos(pg_catalog.lower(d.title || ' ' || d.path), pg_catalog.lower(pg_catalog.btrim(p_search)))>0
       -- OFFSET keeps this order fixed, so the check below stops at the sixth page it allows.
       ORDER BY d.path COLLATE "C" OFFSET 0
    ), matches AS (
      SELECT f.* FROM found AS f WHERE private.address_page_allowed(p_tenant_id,f.release_id)
       ORDER BY f.path COLLATE "C" LIMIT 6 OFFSET p_offset
    ), numbered AS (
      SELECT *, pg_catalog.row_number() OVER (ORDER BY path COLLATE "C") AS position FROM matches
    )
    SELECT pg_catalog.jsonb_build_object(
      'pages',COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'title',title, 'path',path, 'releaseId',release_id) ORDER BY position) FILTER (WHERE position<=5),'[]'::jsonb),
      'more',pg_catalog.count(*)>5) FROM numbered
  );
END;
$$;

CREATE FUNCTION public.web_studio_old_addresses(
  p_tenant_id uuid, p_site_id uuid, p_page_doc_id uuid, p_offset integer
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_tenant_id IS DISTINCT FROM authz.current_tenant_id()
     OR authz.assignment_holds('web_studio.publish') IS NOT TRUE
     OR NOT EXISTS (SELECT FROM public.sites WHERE tenant_id=p_tenant_id AND id=p_site_id AND status='active') THEN
    RAISE EXCEPTION 'You cannot check old addresses on this website.' USING ERRCODE='42501';
  END IF;
  IF p_offset IS NULL OR p_offset < 0 OR p_page_doc_id IS NULL THEN
    RAISE EXCEPTION 'Choose a page on this website.' USING ERRCODE='22023';
  END IF;

  RETURN (
    WITH history AS MATERIALIZED (
      SELECT CASE WHEN private.valid_old_site_path(a.path)
                   AND pg_catalog.cardinality(private.screen_publish_withheld_names(a.tenant_id,a.path,NULL,NULL))=0
                  THEN a.path END AS path, a.revision
        FROM private.site_page_addresses AS a
       WHERE a.tenant_id=p_tenant_id AND a.site_id=p_site_id AND a.locale='en'
         AND a.page_id=p_page_doc_id AND (a.kind='repair' OR a.left_at IS NOT NULL)
    ), visible AS (
      SELECT path, revision FROM history WHERE path IS NOT NULL ORDER BY path LIMIT 21 OFFSET p_offset
    ), numbered AS (
      SELECT *, pg_catalog.row_number() OVER (ORDER BY path) AS position FROM visible
    )
    SELECT pg_catalog.jsonb_build_object(
      'rows',COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'path',path,'revision',revision) ORDER BY position) FILTER (WHERE position<=20),'[]'::jsonb),
      'hidden',(SELECT pg_catalog.count(*) FROM history WHERE path IS NULL),
      'more',pg_catalog.count(*)>20) FROM numbered
  );
END;
$$;
REVOKE ALL ON FUNCTION public.web_studio_address_source(uuid,uuid,uuid),
  public.web_studio_address_targets(uuid,uuid,uuid,text,integer), public.web_studio_old_addresses(uuid,uuid,uuid,integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.web_studio_address_source(uuid,uuid,uuid),
  public.web_studio_address_targets(uuid,uuid,uuid,text,integer), public.web_studio_old_addresses(uuid,uuid,uuid,integer)
  TO authenticated;

-- The command role cannot read the private book. Only these two checked
-- commands reach this transaction, using the context resolved by the guard.
CREATE FUNCTION private.apply_site_address(
  p_ctx tenant_guard.command_context, p_site_id uuid, p_kind text, p_request_key uuid,
  p_target_release_id uuid, p_path text, p_revision uuid, p_doc_id uuid, p_reason text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '5s' AS $$
DECLARE
  v_previous private.site_address_receipts%ROWTYPE;
  v_key bytea;
  v_fingerprint bytea;
  v_page uuid;
  v_old_page uuid;
  v_release_id uuid;
  v_current boolean;
  v_owner_title text;
  v_result jsonb;
  v_head_id uuid;
  v_head_revision bigint;
BEGIN
  IF p_ctx.tenant_id IS DISTINCT FROM NULLIF(pg_catalog.current_setting('app.current_tenant_id',true),'')::uuid
     OR p_ctx.tenant_id IS DISTINCT FROM authz.current_tenant_id()
     OR authz.assignment_holds('web_studio.publish') IS NOT TRUE THEN
    RAISE EXCEPTION 'You cannot publish on this website.' USING ERRCODE='42501';
  END IF;

  PERFORM 1 FROM public.sites
   WHERE tenant_id=p_ctx.tenant_id AND id=p_site_id AND status='active' FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Choose a website you can publish on.' USING ERRCODE='42501';
  END IF;

  IF p_request_key IS NULL OR (p_kind='repair' AND
       (private.valid_old_site_path(p_path) IS NOT TRUE OR (p_target_release_id IS NULL AND p_revision IS NULL)))
     OR (p_kind='replacement' AND (p_doc_id IS NULL OR p_target_release_id IS NULL)) THEN
    RAISE EXCEPTION 'Check the old address and choose a listed page on this website.' USING ERRCODE='22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('site_publish:' || p_site_id::text,0));
  v_key := pg_catalog.sha256(pg_catalog.convert_to(p_path,'UTF8'));
  v_fingerprint := pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.jsonb_build_array(
    p_doc_id, private.normalize_safety_text(p_reason), v_key, p_revision, p_target_release_id
  )::text,'UTF8'));

  SELECT x.* INTO v_previous FROM private.site_address_receipts AS x
   WHERE x.tenant_id=p_ctx.tenant_id AND x.site_id=p_site_id AND x.locale='en'
     AND x.kind=p_kind AND x.request_key=p_request_key;
  IF FOUND THEN
    IF v_previous.actor_id IS DISTINCT FROM p_ctx.actor_id
       OR v_previous.assignment_id IS DISTINCT FROM p_ctx.assignment_id
       OR v_previous.fingerprint IS DISTINCT FROM v_fingerprint THEN
      RAISE EXCEPTION 'This confirmation has already been used. Review the change again.'
        USING ERRCODE='23505', HINT='request_key_used';
    END IF;
    -- A repeat is current only while staff can find this repair and it opens the
    -- chosen page. The page may have moved or been published again. It must still
    -- be listed. One page is looked up at a time, so no other page is checked.
    IF p_kind='repair' THEN
      SELECT a.page_id INTO v_page FROM private.site_page_addresses AS a
       WHERE a.tenant_id=p_ctx.tenant_id AND a.site_id=p_site_id AND a.locale='en' AND a.path_key=v_key
         AND a.kind='repair' AND a.revision=p_request_key AND (a.page_id IS NULL OR a.path=p_path);
      v_current := FOUND;
      IF v_page IS NOT NULL THEN
        SELECT h.release_id INTO v_release_id FROM public.site_release_heads AS h
         WHERE h.tenant_id=p_ctx.tenant_id AND h.site_id=p_site_id AND h.locale='en'
           AND h.doc_kind='page' AND h.doc_id=v_page AND h.status='live';
        v_current := FOUND
          AND pg_catalog.cardinality(private.screen_publish_withheld_names(p_ctx.tenant_id,p_path,NULL,NULL))=0
          AND EXISTS (SELECT FROM private.address_pages(p_ctx.tenant_id,p_site_id,v_release_id) AS d
                       WHERE d.page_id=v_page AND d.reach='listed');
      END IF;
      RETURN pg_catalog.jsonb_build_object('revision',p_request_key,'current',v_current);
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'status','withdrawn','head_id',v_previous.head_id,'head_revision',v_previous.head_revision,
      'withdrawn_release_id',p_request_key,'already_withdrawn',true
    );
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('site_publish_screen:' || p_ctx.tenant_id::text,0)
  );

  IF p_kind='repair' AND pg_catalog.cardinality(
      private.screen_publish_withheld_names(p_ctx.tenant_id,p_path,NULL,NULL)) IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'This address cannot be used. Choose a different address.' USING ERRCODE='22023';
  END IF;

  -- A plain withdrawal takes the head lock without taking the publish lock.
  -- A parent move gives the source a new release, so lock its head by page.
  -- The destination must still be the exact release that was chosen. Check
  -- eligibility against a fresh snapshot once both are locked.
  PERFORM 1 FROM public.site_release_heads
   WHERE tenant_id=p_ctx.tenant_id AND site_id=p_site_id AND locale='en' AND doc_kind='page'
     AND (release_id=p_target_release_id OR (p_kind='replacement' AND doc_id=p_doc_id))
   ORDER BY id FOR SHARE;

  IF p_kind='replacement' THEN
    -- Accept the live release only if copies alone lead back to the one the
    -- publisher confirmed. A new version of the page breaks that chain.
    -- Reserve only the next revision of the locked source. The guard calls
    -- the normal withdrawal and verifies its actual revision before commit.
    SELECT h.id,h.head_revision+1 INTO v_head_id,v_head_revision
      FROM public.site_release_heads AS h
      CROSS JOIN LATERAL private.address_pages(h.tenant_id,h.site_id,h.release_id) AS s
     WHERE h.tenant_id=p_ctx.tenant_id AND h.site_id=p_site_id AND h.locale='en'
       AND h.doc_kind='page' AND h.doc_id=p_doc_id AND h.status='live' AND s.page_id=h.doc_id
       AND private.site_page_follows_release(h.tenant_id,h.site_id,h.doc_id,h.locale,h.release_id,p_request_key);
    IF NOT FOUND THEN
      RAISE EXCEPTION 'The page changed. Review the current page before withdrawing it.'
        USING ERRCODE='40001', HINT='live_release_changed';
    END IF;
    v_result := pg_catalog.jsonb_build_object('head_id',v_head_id,'head_revision',v_head_revision);
  END IF;

  IF p_target_release_id IS NOT NULL THEN
    SELECT d.page_id INTO v_page FROM private.address_pages(p_ctx.tenant_id,p_site_id,p_target_release_id) AS d
     WHERE d.reach='listed' AND d.page_id IS DISTINCT FROM p_doc_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'The destination changed or is unavailable. Choose a listed page again.'
        USING ERRCODE='40001', HINT='destination_changed';
    END IF;
  END IF;

  IF p_kind='repair' THEN
    IF p_revision IS NULL THEN
      -- A page taken offline for safety has no readable address in the book. It
      -- returns below its parent, so nothing may take that address meanwhile.
      IF EXISTS (SELECT FROM public.site_release_heads AS h
                  WHERE h.tenant_id=p_ctx.tenant_id AND h.site_id=p_site_id AND h.locale='en'
                    AND h.doc_kind='page' AND h.status='withdrawn' AND h.path IS NULL
                    AND private.site_page_branch_base(h.tenant_id,h.site_id,h.doc_id)=p_path) THEN
        RAISE EXCEPTION 'This address is reserved. Choose another web address.'
          USING ERRCODE='23505', HINT='address_reserved';
      END IF;

      INSERT INTO private.site_page_addresses
        (tenant_id,site_id,locale,path_key,path,page_id,kind,reach,left_at,revision)
      SELECT p_ctx.tenant_id,p_site_id,'en',v_key,p_path,v_page,'repair','listed',pg_catalog.now(),p_request_key
       WHERE NOT EXISTS (SELECT FROM public.site_releases AS r
                          WHERE r.tenant_id=p_ctx.tenant_id AND r.site_id=p_site_id AND r.locale='en'
                            AND r.doc_kind='page' AND r.path=(p_path COLLATE "C"))
      ON CONFLICT (tenant_id,site_id,locale,path_key) DO NOTHING;
      IF NOT FOUND THEN
        v_owner_title := private.checked_page_address_owner(p_ctx.tenant_id,p_site_id,p_path,false);
        RAISE EXCEPTION '“%” belongs to “%”. Choose another web address.',p_path,v_owner_title
          USING ERRCODE='23505', HINT='address_reserved';
      END IF;
    ELSE
      SELECT page_id INTO v_old_page FROM private.site_page_addresses
       WHERE tenant_id=p_ctx.tenant_id AND site_id=p_site_id AND locale='en' AND path_key=v_key
         AND kind='repair' AND path=p_path AND page_id IS NOT NULL AND revision=p_revision FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'This address changed. Return to old addresses and review it again.' USING ERRCODE='40001';
      END IF;
      UPDATE private.site_page_addresses
         SET page_id=v_page, path=CASE WHEN v_page IS NOT NULL THEN p_path END, revision=p_request_key
       WHERE tenant_id=p_ctx.tenant_id AND site_id=p_site_id AND locale='en' AND path_key=v_key;
    END IF;
    v_result := pg_catalog.jsonb_build_object('revision',p_request_key,'current',true);
  END IF;

  INSERT INTO private.site_address_receipts
    (tenant_id,site_id,locale,kind,request_key,actor_id,assignment_id,fingerprint,
     target_page_id,target_release_id,head_id,head_revision)
  VALUES (p_ctx.tenant_id,p_site_id,'en',p_kind,p_request_key,p_ctx.actor_id,p_ctx.assignment_id,v_fingerprint,
          v_page,p_target_release_id,v_head_id,v_head_revision);

  INSERT INTO public.audit_logs (tenant_id,user_id,action,resource_type,resource_id,details)
  VALUES (p_ctx.tenant_id,p_ctx.actor_id,
          CASE WHEN p_kind='repair' THEN 'site_address.repaired' ELSE 'site_address.replaced' END,
          'site_address',p_request_key::text,
          pg_catalog.jsonb_build_object(
            'assignment_id',p_ctx.assignment_id,'site_id',p_site_id,'locale','en',
            'path_key',v_key,'previous_revision',p_revision,'previous_page_id',v_old_page,
            'source_page_id',p_doc_id,'head_id',v_head_id,'head_revision',v_head_revision,
            'target_release_id',p_target_release_id,'target_page_id',v_page
          ));
  RETURN v_result;
END;
$$;
REVOKE ALL ON FUNCTION private.apply_site_address(tenant_guard.command_context,uuid,text,uuid,uuid,text,uuid,uuid,text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.apply_site_address(tenant_guard.command_context,uuid,text,uuid,uuid,text,uuid,uuid,text)
  TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.repair_site_address(
  p_tenant_id uuid, p_site_id uuid, p_path text, p_target_release_id uuid, p_revision uuid, p_request_key uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '5s' AS $$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id,'web_studio.publish');
  PERFORM tenant_guard.lock_live_assignment(v_ctx,'web_studio.publish');
  RETURN private.apply_site_address(v_ctx,p_site_id,'repair',p_request_key,p_target_release_id,p_path,p_revision,NULL,NULL);
END;
$$;

CREATE FUNCTION tenant_guard.withdraw_site_page_to(
  p_tenant_id uuid, p_site_id uuid, p_doc_id uuid, p_reason text, p_expected_release_id uuid, p_target_release_id uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '5s' AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_choice jsonb;
  v_result jsonb;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id,'web_studio.publish');
  PERFORM tenant_guard.lock_live_assignment(v_ctx,'web_studio.publish');
  v_choice := private.apply_site_address(v_ctx,p_site_id,'replacement',p_expected_release_id,p_target_release_id,NULL,NULL,p_doc_id,p_reason);
  IF v_choice ? 'already_withdrawn' THEN
    RETURN v_choice;
  END IF;

  v_result := tenant_guard.withdraw_site_release(
    v_ctx.tenant_id,p_site_id,'page',p_doc_id,'en',p_reason,p_expected_release_id
  );
  IF (v_result->>'head_id') IS DISTINCT FROM (v_choice->>'head_id')
     OR (v_result->>'head_revision') IS DISTINCT FROM (v_choice->>'head_revision')
     OR (v_result->>'withdrawn_release_id') IS DISTINCT FROM p_expected_release_id::text
     OR (v_result->>'status') IS DISTINCT FROM 'withdrawn' THEN
    RAISE EXCEPTION 'The page changed. Review the current page before withdrawing it.'
      USING ERRCODE='40001', HINT='live_release_changed';
  END IF;
  RETURN v_result;
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.repair_site_address(uuid,uuid,text,uuid,uuid,uuid),
  tenant_guard.withdraw_site_page_to(uuid,uuid,uuid,text,uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.repair_site_address(uuid,uuid,text,uuid,uuid,uuid),
  tenant_guard.withdraw_site_page_to(uuid,uuid,uuid,text,uuid,uuid) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.repair_site_address(
  p_tenant_id uuid, p_site_id uuid, p_path text, p_target_release_id uuid, p_revision uuid, p_request_key uuid
) RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  SELECT tenant_guard.repair_site_address(p_tenant_id,p_site_id,p_path,p_target_release_id,p_revision,p_request_key);
$$;

CREATE FUNCTION public.withdraw_site_page_to(
  p_tenant_id uuid, p_site_id uuid, p_doc_id uuid, p_reason text, p_expected_release_id uuid, p_target_release_id uuid
) RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  SELECT tenant_guard.withdraw_site_page_to(p_tenant_id,p_site_id,p_doc_id,p_reason,p_expected_release_id,p_target_release_id);
$$;
REVOKE ALL ON FUNCTION public.repair_site_address(uuid,uuid,text,uuid,uuid,uuid),
  public.withdraw_site_page_to(uuid,uuid,uuid,text,uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.repair_site_address(uuid,uuid,text,uuid,uuid,uuid),
  public.withdraw_site_page_to(uuid,uuid,uuid,text,uuid,uuid) TO authenticated;

-- Retire a former ordinary path even when the new release is a worker or
-- project. A safety scrub clears all readable spellings, including repairs.
-- A prior withdrawal without a destination cannot confirm one with a
-- destination or vice versa. The old command and public answers stay intact.
-- The editor's link check answers for a whole draft at once. Match the rules
-- of read_public_old_address below, so that a repaired address and that of a
-- withdrawn page with a chosen destination count as reachable in one step.
-- Both only redirect for now, so the answer marks them. Publishing keeps such a
-- link as it was typed. It then opens the page again once that is back. The
-- public menu looks for the page behind a repaired address at every visit and
-- leaves the link out while that page is away. It also leads to Home, where no
-- old address redirects, so the answer names Home as a destination too. A page
-- that returns learns which of the addresses are its own.

DO $patch$
DECLARE
  part record;
  definition text;
BEGIN
  FOR part IN SELECT * FROM (VALUES
    ('public.web_studio_page_links(uuid,uuid,text[],uuid,uuid)'::regprocedure,
     $old$  v_links jsonb;
$old$,
     $new$  v_links jsonb;
  v_redirects jsonb;
$new$),
    ('public.web_studio_page_links(uuid,uuid,text[],uuid,uuid)'::regprocedure,
     $old$    SELECT source.path AS spelling,h.path AS destination
$old$,
     $new$    SELECT source.path AS spelling,h.path AS destination,
           CASE WHEN a.kind='repair' THEN 'repair' WHEN page.status<>'live' THEN 'replacement' END AS redirect
$new$),
    ('public.web_studio_page_links(uuid,uuid,text[],uuid,uuid)'::regprocedure,
     $old$  SELECT pg_catalog.jsonb_object_agg(m.spelling,m.destination) INTO v_links
$old$,
     $new$  SELECT pg_catalog.jsonb_object_agg(m.spelling,m.destination),
         pg_catalog.jsonb_object_agg(m.spelling,m.redirect) FILTER (WHERE m.redirect IS NOT NULL)
    INTO v_links,v_redirects
$new$),
    ('public.web_studio_page_links(uuid,uuid,text[],uuid,uuid)'::regprocedure,
     $old$    'links',COALESCE(v_links,'{}'::jsonb),
$old$,
     $new$    'links',COALESCE(v_links,'{}'::jsonb),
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
$new$),
    ('public.web_studio_page_links(uuid,uuid,text[],uuid,uuid)'::regprocedure,
     $old$        ON a.tenant_id=p_tenant_id AND a.site_id=p_site_id AND a.locale='en' AND a.kind='page'
       AND a.path_key=pg_catalog.sha256(pg_catalog.convert_to(source.path,'UTF8')) AND a.left_at IS NOT NULL
      JOIN public.site_release_heads h
        ON h.tenant_id=a.tenant_id AND h.site_id=a.site_id AND h.locale=a.locale
       AND h.doc_kind='page' AND h.doc_id=a.page_id AND h.status='live'$old$,
     $new$        ON a.tenant_id=p_tenant_id AND a.site_id=p_site_id AND a.locale='en'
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
       AND h.status='live' AND h.path<>(source.path COLLATE "C")$new$),
    ('public.web_studio_page_links(uuid,uuid,text[],uuid,uuid)'::regprocedure,
     $old$       AND (r.reach='listed' OR a.reach='link_only')
     WHERE private.site_release_servable($old$,
     $new$       AND (r.reach='listed' OR (a.kind='page' AND page.status='live' AND a.reach='link_only'))
     WHERE private.valid_old_site_path(source.path) AND (h.path='/' OR private.valid_old_site_path(h.path))
       AND private.site_release_servable($new$),
    ('public.web_studio_page_links(uuid,uuid,text[],uuid,uuid)'::regprocedure,
     $old$     SELECT FROM private.screened_address_lines(m.spelling) AS l(line)
$old$,
     $new$     SELECT FROM pg_catalog.unnest(ARRAY[m.spelling,m.destination]) AS shown(address)
      CROSS JOIN LATERAL private.screened_address_lines(shown.address) AS l(line)
$new$),
    ('private.menu_link_page(public.site_releases,jsonb)'::regprocedure,
     $old$     ORDER BY r.published_at DESC, r.id DESC LIMIT 1;
  END IF;
$old$,
     $new$     ORDER BY r.published_at DESC, r.id DESC LIMIT 1;
  END IF;
  IF page_id IS NULL THEN
    SELECT a.page_id INTO page_id
      FROM private.site_page_addresses a
     WHERE a.tenant_id = p_release.tenant_id AND a.site_id = p_release.site_id AND a.locale = p_release.locale
       AND a.path_key = pg_catalog.sha256(pg_catalog.convert_to(destination, 'UTF8'));
    -- An all-null result marks a reserved address without a page.
    IF FOUND AND page_id IS NULL THEN foreign_host := NULL; END IF;
  END IF;
$new$),
    ('private.public_menu_link(public.site_releases,jsonb)'::regprocedure,
     $old$  IF target.page_id IS NULL THEN$old$,
     $new$  IF target IS NULL THEN RETURN NULL; END IF;
  IF target.page_id IS NULL THEN$new$),
    ('private.record_site_page_address()'::regprocedure,
     $old$AND page_id = OLD.doc_id AND kind = 'page';$old$,
     $new$AND page_id = OLD.doc_id;$new$),
    ('private.record_site_page_address()'::regprocedure,
     $old$  IF NOT FOUND THEN
    RETURN NULL;
  END IF;$old$,
     $new$  IF NOT FOUND THEN
    UPDATE private.site_page_addresses SET left_at = pg_catalog.now()
     WHERE tenant_id = NEW.tenant_id AND site_id = NEW.site_id AND locale = NEW.locale
       AND page_id = NEW.doc_id AND kind = 'page' AND left_at IS NULL
       AND path_key <> pg_catalog.sha256(pg_catalog.convert_to(NEW.path, 'UTF8'));
    RETURN NULL;
  END IF;$new$),
    ('private.check_site_page_address()'::regprocedure,
     $old$  SELECT h.path, NULLIF$old$,
     $new$  PERFORM private.checked_page_address_owner(NEW.tenant_id,NEW.site_id,NEW.path,true);

  SELECT h.path, NULLIF$new$),
    ('private.site_withdrawal_receipt(uuid,uuid,uuid,uuid,uuid,text)'::regprocedure,
     $old$AS a
   WHERE a.tenant_id = p_tenant_id$old$,
     $new$AS a
    LEFT JOIN private.site_address_receipts AS x
      ON x.tenant_id=a.tenant_id AND x.site_id=(a.details->>'site_id')::uuid AND x.locale='en'
     AND x.kind='replacement' AND x.request_key=p_release_id AND x.head_id=p_head_id
   WHERE a.tenant_id = p_tenant_id$new$),
    ('private.site_withdrawal_receipt(uuid,uuid,uuid,uuid,uuid,text)'::regprocedure,
     $old$(a.details->>'head_revision')::bigint
  )$old$,
     $new$(a.details->>'head_revision')::bigint
  ) || CASE WHEN x.target_release_id IS NULL THEN '{}'::jsonb
            ELSE pg_catalog.jsonb_build_object('replacement_release_id',x.target_release_id) END$new$),
    ('private.site_withdrawal_receipt(uuid,uuid,uuid,uuid,uuid,text)'::regprocedure,
     $old$     AND a.details ? 'reason' AND$old$,
     $new$     AND (p_reason IS NULL OR x.target_release_id IS NULL)
     AND a.details ? 'reason' AND$new$)
  ) AS changes(target,anchor,replacement) LOOP
    definition := pg_catalog.pg_get_functiondef(part.target);
    IF pg_catalog.cardinality(pg_catalog.string_to_array(definition,part.anchor)) <> 2 THEN
      RAISE EXCEPTION 'Expected one matching section in %',part.target;
    END IF;
    EXECUTE pg_catalog.replace(definition,part.anchor,part.replacement);
  END LOOP;
END;
$patch$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DO $patch$
DECLARE
  part record;
  definition text;
BEGIN
  FOR part IN SELECT * FROM (VALUES
    ('tenant_guard.read_site_publish_result(uuid,uuid,uuid,text,boolean)'::regprocedure,
     $old$      IF v_receipt IS NOT NULL THEN
        RETURN pg_catalog.jsonb_build_object($old$,
     $new$      IF v_receipt IS NOT NULL THEN
        IF (v_receipt->>'replacement_release_id') IS DISTINCT FROM p_request_fingerprint THEN
          RAISE EXCEPTION 'Review the chosen destination again.' USING ERRCODE='23505', HINT='request_key_used';
        END IF;
        RETURN pg_catalog.jsonb_build_object($new$)
  ) AS changes(target,anchor,replacement) LOOP
    definition := pg_catalog.pg_get_functiondef(part.target);
    IF pg_catalog.cardinality(pg_catalog.string_to_array(definition,part.anchor)) <> 2 THEN
      RAISE EXCEPTION 'Expected one matching section in %',part.target;
    END IF;
    EXECUTE pg_catalog.replace(definition,part.anchor,part.replacement);
  END LOOP;
END;
$patch$;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

-- One indexed source match and one current destination. A repair never
-- inherits its target's replacement. A replacement belongs to the particular
-- manual withdrawal, so publishing the source again retires it immediately.
-- After erasure only the digest and assignment survive. Screen the visitor's
-- spelling today. A removed repair has no page to join. Each step uses one
-- unique key, so an unknown address ends at the book, also in a database that
-- has no statistics yet.
CREATE OR REPLACE FUNCTION public.read_public_old_address(p_host text, p_path text)
RETURNS TABLE(path text, site_id uuid, generation bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_site record;
  v_address record;
  v_source record;
  v_page record;
BEGIN
  IF private.valid_old_site_path(p_path) IS NOT TRUE THEN
    RETURN;
  END IF;

  SELECT n.tenant_id, n.site_id, n.generation INTO v_site
    FROM public.admit_public_request_v2(p_host,NULL) AS n;

  SELECT a.page_id, a.kind, a.reach INTO v_address
    FROM private.site_page_addresses AS a
   WHERE a.tenant_id=v_site.tenant_id AND a.site_id=v_site.site_id AND a.locale='en'
     AND a.path_key=pg_catalog.sha256(pg_catalog.convert_to(p_path,'UTF8')) AND a.page_id IS NOT NULL;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  SELECT CASE WHEN h.status='live' THEN h.doc_id ELSE x.target_page_id END AS target_id,
         v_address.kind='page' AND h.status='live' AND v_address.reach='link_only' AS allow_link_only
    INTO v_source
    FROM public.site_release_heads AS h
    LEFT JOIN private.site_address_receipts AS x
      ON v_address.kind='page' AND h.status='withdrawn' AND h.withdrawal_cause='manual' AND h.path IS NOT NULL
     AND x.tenant_id=h.tenant_id AND x.site_id=h.site_id AND x.locale=h.locale
     AND x.kind='replacement' AND x.head_id=h.id AND x.head_revision=h.head_revision
   WHERE h.tenant_id=v_site.tenant_id AND h.site_id=v_site.site_id AND h.locale='en'
     AND h.doc_kind='page' AND h.doc_id=v_address.page_id;

  SELECT h.path, h.release_id INTO v_page
    FROM public.site_release_heads AS h
    JOIN public.site_releases AS r
      ON r.tenant_id=h.tenant_id AND r.site_id=h.site_id AND r.locale=h.locale
     AND r.id=h.release_id AND r.doc_id=h.doc_id AND r.doc_kind=h.doc_kind AND r.path=h.path
     AND r.subject_kind IN ('standard','article')
   WHERE h.tenant_id=v_site.tenant_id AND h.site_id=v_site.site_id AND h.locale='en'
     AND h.doc_kind='page' AND h.doc_id=v_source.target_id AND h.status='live'
     AND h.path<>(p_path COLLATE "C") AND h.path<>'/';
  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF private.valid_old_site_path(v_page.path) IS NOT TRUE OR
     pg_catalog.cardinality(private.screen_publish_withheld_names(v_site.tenant_id,p_path,NULL,NULL)) IS DISTINCT FROM 0 OR
     pg_catalog.cardinality(private.screen_publish_withheld_names(v_site.tenant_id,v_page.path,NULL,NULL)) IS DISTINCT FROM 0 THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT v_page.path,n.site_id,n.generation
    FROM public.admit_public_request_v2(p_host,v_page.path) AS n
   WHERE n.tenant_id=v_site.tenant_id AND n.site_id=v_site.site_id
     AND n.generation=v_site.generation AND n.release_id=v_page.release_id
     AND (n.listed OR v_source.allow_link_only);
END;
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;
