-- One snapshot of the flat schema. Do not rank multiple latest versions.
WITH drafts AS (
  SELECT p.id AS page, p.tenant, p.site_id AS site, p.slug AS stored,
         v.id AS version, coalesce(v.version_slug, p.slug) AS slug,
         CASE
           WHEN p.id IS NULL THEN 'missing page'
           WHEN v.id IS NULL THEN 'missing latest version'
           WHEN count(*) OVER (PARTITION BY p.id) > 1 THEN 'multiple latest versions'
           WHEN v.id IS NOT NULL AND (v.version_tenant IS DISTINCT FROM p.tenant
                                  OR v.version_site_id IS DISTINCT FROM p.site_id)
             THEN 'version belongs to another site'
           WHEN (v.id IS NOT NULL AND v.version_slug IS NULL)
                OR coalesce(v.version_slug,p.slug,'') = '' THEN 'missing draft address'
         END AS issue
    FROM cms.pages p
    FULL JOIN (SELECT * FROM cms._pages_v WHERE latest) v ON v.parent_id = p.id
), releases AS (
  SELECT r.*, h.id IS NOT NULL AS live
    FROM public.site_releases r
    LEFT JOIN public.site_release_heads h
      ON (h.tenant_id,h.site_id,h.locale,h.doc_kind,h.doc_id,h.release_id)
       = (r.tenant_id,r.site_id,r.locale,r.doc_kind,r.doc_id,r.id)
     AND h.status = 'live' AND h.path IS NOT DISTINCT FROM r.path
), documents AS (
  SELECT tenant, site_id AS site, 'en' AS locale, 'page:' || id AS source,
         jsonb_build_array(layout,content) AS body, false AS menu, false AS live, false AS archived,
         jsonb_build_object('family', family, 'missionaryId', missionary_id, 'fundId', fund_id) AS subject,
         EXISTS (SELECT FROM cms._pages_v v WHERE v.parent_id = p.id AND v.latest) AS superseded
    FROM cms.pages p
  UNION ALL
  SELECT version_tenant, version_site_id, 'en', 'version:' || id,
         jsonb_build_array(version_layout,version_content), false, false, false,
         jsonb_build_object('family', version_family, 'missionaryId', version_missionary_id, 'fundId', version_fund_id), false
    FROM cms._pages_v WHERE latest
  UNION ALL
  SELECT tenant_id::text, site_id, locale, 'release:' || id, body, doc_kind = 'navigation', live, NOT live, NULL, false
    FROM releases
), claims(tenant,site,locale,kind,source,page,path,live,issue,archived,cta,superseded,"subjectKind") AS (
  SELECT tenant, site, 'en', 'draft', coalesce(version,page)::text, page::text,
         CASE WHEN slug = 'home' THEN '/' ELSE '/' || slug END, false, issue, false, NULL::jsonb, false, NULL::text
    FROM drafts
  UNION ALL
  SELECT DISTINCT tenant, site, 'en', 'stored', page::text, page::text,
         CASE WHEN stored = 'home' THEN '/' ELSE '/' || stored END, false, NULL, false, NULL::jsonb, false, NULL::text
    FROM drafts WHERE stored IS NOT NULL AND stored IS DISTINCT FROM slug
  UNION ALL
  SELECT tenant_id::text, site_id, locale, 'release', id::text, doc_id::text, path, live, NULL, false, NULL, false, subject_kind::text
    FROM releases WHERE doc_kind = 'page'
  UNION ALL
  SELECT tenant_id::text, site_id, locale, 'head', id::text, doc_id::text, path, true, 'unmatched live head', false, NULL, false, NULL
    FROM public.site_release_heads h WHERE status = 'live'
     AND NOT EXISTS (SELECT FROM releases r WHERE r.id = h.release_id AND r.live)
  UNION ALL
  SELECT n.tenant, n.site_id, 'en', 'menu', i.id, i.page_id::text, nullif(i.href,''), false,
         CASE WHEN i.page_id IS NOT NULL AND nullif(i.href,'') IS NOT NULL THEN 'multiple menu targets' END, false, NULL, false, NULL
    FROM cms.navigation_items i LEFT JOIN cms.navigation n ON n.id = i._parent_id
  UNION ALL
  SELECT d.tenant, d.site, d.locale, 'literal',
         d.source || ':' || row_number() OVER (PARTITION BY d.source ORDER BY obj.ordinal, link.ordinal),
         NULL, link.value #>> '{}', d.live, NULL, d.archived,
         CASE WHEN link.key IN ('primaryCtaHref', 'buttonHref') THEN
           d.subject || jsonb_build_object('label', obj.entry ->> CASE link.key
             WHEN 'primaryCtaHref' THEN 'primaryCtaLabel' ELSE 'buttonLabel' END)
         END, d.superseded, NULL
    FROM documents d
    CROSS JOIN LATERAL jsonb_path_query(d.body, 'strict $.** ? (@.type() == "object")')
      WITH ORDINALITY AS obj(entry, ordinal)
    CROSS JOIN LATERAL jsonb_each(obj.entry) WITH ORDINALITY AS link(key, value, ordinal)
   WHERE NOT d.menu AND link.key IN ('primaryCtaHref', 'buttonHref', 'href', 'url')
     AND jsonb_typeof(link.value) = 'string'
  UNION ALL
  SELECT d.tenant, d.site, d.locale, 'menu', d.source || ':' || link.ordinal,
         link.entry ->> 'pageId', link.entry ->> 'href', d.live, NULL, d.archived, NULL, false, NULL
    FROM documents d
    CROSS JOIN LATERAL jsonb_path_query(d.body,
      'strict $.** ? (@.type() == "object") ? (exists (@.href) || exists (@.pageId))')
      WITH ORDINALITY AS link(entry, ordinal)
   WHERE d.menu
), scoped AS (
  SELECT c.*, s.id IS NOT NULL AS known
    FROM claims c LEFT JOIN public.sites s ON s.id = c.site AND s.tenant_id::text = c.tenant
)
SELECT jsonb_build_object(
  'treeInstalled', pg_catalog.to_regclass('private.site_page_addresses') IS NOT NULL
    OR EXISTS (SELECT FROM pg_catalog.pg_attribute
      WHERE NOT attisdropped AND (
        (attrelid = 'cms.pages'::regclass AND attname = 'parent_page_id')
        OR (attrelid = pg_catalog.to_regclass('public.publish_intents') AND attname = 'branch_digest')
      )),
  'pages', (SELECT count(*) FROM cms.pages),
  'total', (SELECT count(*) FROM claims),
  'sites', coalesce((SELECT jsonb_agg(jsonb_build_object('tenant', tenant_id, 'site', id) ORDER BY id)
                       FROM public.sites), '[]'),
  'claims', coalesce((SELECT jsonb_agg(to_jsonb(c) ORDER BY tenant, site, locale, kind, source)
                        FROM scoped c), '[]')
) AS inventory;
