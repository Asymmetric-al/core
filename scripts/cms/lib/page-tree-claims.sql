-- One snapshot of the flat schema. Do not rank multiple latest versions.
WITH drafts AS (
  SELECT p.id AS page, CASE WHEN p.id IS NULL THEN v.version_tenant ELSE p.tenant END AS tenant,
         p.site_id AS site, p.slug AS stored, v.id AS version,
         CASE WHEN v.id IS NULL THEN p.slug ELSE nullif(v.version_slug,'') END AS slug,
         -- Payload's tree migration gives a stored spelling priority when the latest slug is null.
         v.version_slug IS NOT NULL AND bool_or(v.id IS NOT NULL AND v.version_slug IS NULL) OVER (
           PARTITION BY p.tenant, p.site_id, coalesce(v.version_slug,p.slug)
         ) AS displaced,
         CASE
           WHEN p.id IS NULL THEN 'missing page'
           WHEN v.id IS NULL THEN 'missing latest version'
           WHEN count(*) OVER (PARTITION BY p.id) > 1 THEN 'multiple latest versions'
           WHEN v.id IS NOT NULL AND (v.version_tenant IS DISTINCT FROM p.tenant
                                  OR v.version_site_id IS DISTINCT FROM p.site_id)
             THEN 'version belongs to another site'
         END AS issue
    FROM cms.pages p
    FULL JOIN (SELECT * FROM cms._pages_v WHERE latest) v ON v.parent_id = p.id
), releases AS (
  SELECT r.*, h.path AS head_path,
         (h.status = 'live' AND h.release_id = r.id AND h.path IS NOT DISTINCT FROM r.path) IS TRUE AS live
    FROM public.site_releases r
    LEFT JOIN public.site_release_heads h
      ON (h.tenant_id,h.site_id,h.locale,h.doc_kind,h.doc_id)
       = (r.tenant_id,r.site_id,r.locale,r.doc_kind,r.doc_id)
), current_paths AS (
  -- Match the backfill in 20270357366769. Home can be the last path even though it never stays reserved.
  SELECT DISTINCT ON (r.tenant_id,r.site_id,r.doc_id)
         r.tenant_id, r.site_id, r.doc_id, coalesce(r.head_path,r.path) AS path
    FROM releases r
   WHERE r.doc_kind = 'page' AND r.locale = 'en' AND r.subject_kind IN ('standard','article')
     AND NOT EXISTS (
       SELECT FROM releases x
        WHERE (x.tenant_id,x.site_id,x.locale,x.path) = (r.tenant_id,r.site_id,r.locale,r.path)
          AND x.doc_kind = 'page' AND x.live AND x.subject_kind NOT IN ('standard','article')
     )
   ORDER BY r.tenant_id,r.site_id,r.doc_id,r.published_at DESC,r.id DESC
), documents AS (
  SELECT tenant, site_id AS site, 'en' AS locale, 'page:' || id AS source,
         jsonb_build_array(layout,content) AS body, false AS menu, false AS live
    FROM cms.pages
  UNION ALL
  SELECT version_tenant, version_site_id, 'en', 'version:' || id,
         jsonb_build_array(version_layout,version_content), false, false
    FROM cms._pages_v WHERE latest
  UNION ALL
  SELECT tenant_id::text, site_id, locale, 'release:' || id, body, doc_kind = 'navigation', live
    FROM releases WHERE live
), claims(tenant,site,locale,kind,source,page,path,live,issue,"subjectKind") AS (
  SELECT tenant, site, 'en', 'draft', coalesce(version,page)::text, page::text,
         CASE WHEN slug = 'home' THEN '/' ELSE '/' || slug END, false, issue, NULL::text
    FROM drafts
  UNION ALL
  SELECT DISTINCT tenant, site, 'en', 'stored', page::text, page::text,
         CASE WHEN stored = 'home' THEN '/' ELSE '/' || stored END, false, NULL, NULL::text
    FROM drafts WHERE stored IS NOT NULL AND stored IS DISTINCT FROM slug
  UNION ALL
  SELECT tenant_id::text, site_id, locale, 'release', id::text, doc_id::text, path, live, NULL, subject_kind::text
    FROM releases WHERE doc_kind = 'page'
  UNION ALL
  SELECT tenant_id::text, site_id, locale, 'head', id::text, doc_id::text, path, true, 'unmatched live head', NULL
    FROM public.site_release_heads h WHERE status = 'live'
     AND NOT EXISTS (SELECT FROM releases r WHERE r.id = h.release_id AND r.live)
  UNION ALL
  SELECT n.tenant, n.site_id, 'en', 'menu', i.id, i.page_id::text,
         CASE WHEN i.href ~ '[^[:space:]]' THEN i.href END, false,
         CASE WHEN i.page_id IS NOT NULL AND i.href ~ '[^[:space:]]' THEN 'multiple menu targets' END, NULL
    FROM cms.navigation_items i LEFT JOIN cms.navigation n ON n.id = i._parent_id
   WHERE i.page_id IS NOT NULL OR i.href ~ '[^[:space:]]'
  UNION ALL
  SELECT d.tenant, d.site, d.locale, 'literal',
         d.source || ':' || row_number() OVER (PARTITION BY d.source ORDER BY obj.ordinal, link.ordinal),
         NULL, link.value #>> '{}', d.live, NULL, NULL
    FROM documents d
    CROSS JOIN LATERAL jsonb_path_query(d.body, 'strict $.** ? (@.type() == "object")')
      WITH ORDINALITY AS obj(entry, ordinal)
    CROSS JOIN LATERAL jsonb_each(obj.entry) WITH ORDINALITY AS link(key, value, ordinal)
   WHERE NOT d.menu AND link.key IN ('primaryCtaHref', 'buttonHref', 'href', 'url')
     AND jsonb_typeof(link.value) = 'string' AND link.value #>> '{}' ~ '[^[:space:]]'
  UNION ALL
  SELECT d.tenant, d.site, d.locale, 'menu', d.source || ':' || link.ordinal,
         link.entry ->> 'pageId', CASE WHEN link.entry ->> 'href' ~ '[^[:space:]]' THEN link.entry ->> 'href' END,
         d.live, NULL, NULL
    FROM documents d
    CROSS JOIN LATERAL jsonb_path_query(d.body,
      'strict $.** ? (@.type() == "object") ? (exists (@.href) || exists (@.pageId))')
      WITH ORDINALITY AS link(entry, ordinal)
   WHERE d.menu AND (link.entry ->> 'pageId' ~ '[^[:space:]]' OR link.entry ->> 'href' ~ '[^[:space:]]')
), scoped AS (
  SELECT c.*, s.id IS NOT NULL AS known, p.path AS "currentPath",
         c.kind = 'draft' AND c.source IN (SELECT version::text FROM drafts WHERE displaced) AS displaced
    FROM claims c LEFT JOIN public.sites s ON s.id = c.site AND s.tenant_id::text = c.tenant
    LEFT JOIN current_paths p ON c.kind = 'draft' AND p.tenant_id = s.tenant_id
      AND p.site_id = s.id AND p.doc_id::text = c.page
)
SELECT jsonb_build_object(
  'treeInstalled', pg_catalog.to_regclass('private.site_page_addresses') IS NOT NULL
    OR EXISTS (SELECT FROM pg_catalog.pg_attribute
      WHERE NOT attisdropped AND (
        (attrelid = 'cms.pages'::regclass AND attname = 'parent_page_id')
        OR (attrelid = pg_catalog.to_regclass('public.publish_intents') AND attname = 'branch_digest')
      )),
  'closedTenants', coalesce((SELECT jsonb_agg(id ORDER BY id) FROM public.tenants WHERE status = 'closed'), '[]'),
  'pages', (SELECT count(*) FROM cms.pages),
  'total', (SELECT count(*) FROM claims),
  'sites', coalesce((SELECT jsonb_agg(jsonb_build_object('tenant', tenant_id, 'site', id) ORDER BY id)
                       FROM public.sites), '[]'),
  'claims', coalesce((SELECT jsonb_agg(to_jsonb(c) ORDER BY tenant, site, locale, kind, source)
                        FROM scoped c), '[]')
) AS inventory;
