-- AL-611. Staff lists use the caller's selected assignment and table policies.
-- Keep the SQL reader inlinable. A local SET would put a function scan between
-- the caller's order and limit and the underlying tables.
-- Recovery. A second run succeeds and changes nothing. This file has committed
-- if this returns true:
--   SELECT pg_catalog.count(*) = 2 FROM pg_catalog.pg_proc
--   WHERE pronamespace = 'public'::regnamespace AND proname IN ('crm_party_rows', 'crm_party_facets');
-- Down: rollback_20270357474000_al611_party_lists.sql

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.crm_party_rows(p_tenant_id uuid, p_term text DEFAULT NULL)
RETURNS TABLE (
  tenant_id uuid, party_id uuid, party_kind text, org_type text,
  display_name text, lifecycle_status text, tags text[], donor_id uuid,
  email text, phone text, location text, has_login boolean, is_worker boolean,
  household_party_id uuid, household_name text, member_count bigint, contact_count bigint,
  last_touch_at timestamptz, created_at timestamptz
)
LANGUAGE sql STABLE SECURITY INVOKER
AS $rows$
  SELECT p.tenant_id, p.id, p.party_kind, o.org_type, shown.name,
         CASE WHEN p.merged_into_party_id IS NOT NULL THEN 'merged'
              WHEN p.import_archived_at IS NOT NULL THEN 'archived'
              ELSE p.lifecycle_status END,
         CASE WHEN shown.named THEN p.tags END, d.id,
         CASE WHEN shown.named THEN d.email END,
         CASE WHEN shown.named THEN shown.phone END,
         CASE WHEN shown.named THEN d.location END,
         EXISTS (SELECT FROM public.account_links AS a
                  WHERE a.tenant_id = p.tenant_id AND a.party_id = p.id),
         EXISTS (SELECT FROM public.missionaries AS w
                  WHERE w.tenant_id = p.tenant_id AND w.party_id = p.id),
         m.household_id,
         (SELECT authz.staff_party_name(h.display_name, h.public_alias, h.security_level)
            FROM public.parties AS h WHERE h.tenant_id = p.tenant_id AND h.id = m.household_id),
         CASE WHEN p.party_kind = 'household' THEN
           (SELECT pg_catalog.count(*) FROM public.household_members AS hm
             WHERE hm.tenant_id = p.tenant_id AND hm.household_id = p.id AND hm.ended_at IS NULL)
         END,
         CASE WHEN p.party_kind = 'org' THEN
           (SELECT pg_catalog.count(*) FROM public.org_contacts AS c
             WHERE c.tenant_id = p.tenant_id AND c.org_party_id = p.id AND c.ended_at IS NULL)
         END,
         GREATEST(p.updated_at, d.updated_at), p.created_at
    FROM public.parties AS p
    LEFT JOIN public.donors AS d ON d.tenant_id = p.tenant_id AND d.party_id = p.id
    LEFT JOIN public.org_profiles AS o ON o.tenant_id = p.tenant_id AND o.id = p.id
    LEFT JOIN public.household_members AS m
      ON m.tenant_id = p.tenant_id AND m.member_party_id = p.id AND m.ended_at IS NULL
   CROSS JOIN LATERAL (
     SELECT authz.staff_party_name(p.display_name, p.public_alias, p.security_level) AS name,
            p.security_level IN ('standard', 'sensitive') AS named,
            COALESCE(NULLIF(pg_catalog.btrim(d.phone), ''), NULLIF(pg_catalog.btrim(d.mobile), ''),
                     NULLIF(pg_catalog.btrim(d.work_phone), '')) AS phone
   ) AS shown
   CROSS JOIN (SELECT s.plain, s.pattern FROM authz.search_term(p_term) AS s OFFSET 0) AS term
   WHERE p.tenant_id = p_tenant_id
     AND p.tenant_id = (SELECT authz.current_tenant_id())
     AND (SELECT authz.assignment_is('staff'))
     AND (SELECT authz.assignment_holds('admin.crm.manage'))
     AND (p_term IS NULL
          OR authz.search_matches(shown.name, term.plain, term.pattern)
          OR (shown.named AND (
            authz.search_matches(o.legal_name, term.plain, term.pattern)
            OR authz.search_matches(d.email, term.plain, term.pattern)
            OR authz.search_matches(shown.phone, term.plain, term.pattern)
          )))
$rows$;

CREATE OR REPLACE FUNCTION public.crm_party_facets(p_tenant_id uuid, p_kind text, p_org_type text)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER
AS $facets$
  WITH scoped AS MATERIALIZED (
    SELECT r.party_kind, r.org_type, r.lifecycle_status, r.tags
      FROM public.crm_party_rows(p_tenant_id) AS r
     WHERE (p_kind IS NULL OR r.party_kind = p_kind)
       AND (p_org_type IS NULL OR r.org_type = p_org_type)
  )
  SELECT pg_catalog.jsonb_build_object(
    'kinds', ARRAY(SELECT DISTINCT s.party_kind FROM scoped AS s ORDER BY 1),
    'orgTypes', ARRAY(SELECT DISTINCT s.org_type FROM scoped AS s WHERE s.org_type IS NOT NULL ORDER BY 1),
    'lifecycleStatuses', ARRAY(SELECT DISTINCT s.lifecycle_status FROM scoped AS s ORDER BY 1),
    'tags', ARRAY(SELECT DISTINCT t.tag FROM scoped AS s CROSS JOIN pg_catalog.unnest(s.tags) AS t(tag)
                   WHERE pg_catalog.btrim(t.tag) <> '' ORDER BY 1 LIMIT 500)
  )
$facets$;

REVOKE ALL ON FUNCTION public.crm_party_rows(uuid, text), public.crm_party_facets(uuid, text, text)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.crm_party_rows(uuid, text), public.crm_party_facets(uuid, text, text)
  TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
