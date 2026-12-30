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

CREATE OR REPLACE FUNCTION authz.staff_named_merges(p_tenant_id uuid)
RETURNS TABLE (id uuid) ROWS 10
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = ''
AS $chain$
  -- Work backwards from visible survivors through visible predecessors.
  -- A pointer with no complete visible path never qualifies. The outer
  -- CASE expressions avoid starting the walk for unmerged rows.
  WITH RECURSIVE named_merges(id) AS (
    SELECT src.id
      FROM public.parties AS src
      JOIN LATERAL (
        SELECT final.id FROM public.parties AS final
         WHERE final.tenant_id = p_tenant_id AND final.id = src.merged_into_party_id
           AND final.merged_into_party_id IS NULL AND final.security_level IN ('standard','sensitive')
         OFFSET 0
      ) AS dest ON true
     WHERE src.tenant_id = p_tenant_id AND src.merged_into_party_id IS NOT NULL
       AND src.tenant_id = (SELECT authz.current_tenant_id())
       AND (SELECT authz.assignment_is('staff'))
       AND (SELECT authz.assignment_holds('admin.crm.manage'))
       AND src.security_level IN ('standard','sensitive')
    UNION ALL
    SELECT src.id
      FROM named_merges AS dest
      JOIN public.parties AS src ON src.tenant_id = p_tenant_id AND src.merged_into_party_id = dest.id
     WHERE src.merged_into_party_id IS NOT NULL AND src.security_level IN ('standard','sensitive')
  )
  SELECT n.id FROM named_merges AS n
$chain$;

CREATE OR REPLACE FUNCTION authz.staff_party_phone(p_phone text, p_mobile text, p_work text)
RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE SECURITY INVOKER
RETURN COALESCE(
  NULLIF(pg_catalog.btrim(p_phone, U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF'), ''),
  NULLIF(pg_catalog.btrim(p_mobile, U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF'), ''),
  NULLIF(pg_catalog.btrim(p_work, U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF'), '')
);

REVOKE ALL ON FUNCTION authz.staff_named_merges(uuid), authz.staff_party_phone(text, text, text)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION authz.staff_named_merges(uuid), authz.staff_party_phone(text, text, text) TO authenticated;

-- p_join_touch selects the plan for the same last_touch_at value. The
-- default defers donor probes until after the page limit. Sorting or
-- filtering by this timestamp can instead read the donor times once.
CREATE OR REPLACE FUNCTION public.crm_party_rows(p_tenant_id uuid, p_term text DEFAULT NULL, p_join_touch boolean DEFAULT false)
RETURNS TABLE (
  tenant_id uuid, party_id uuid, party_kind text, org_type text,
  display_name text, lifecycle_status text, tags text[], donor_id uuid,
  email text, phone text, location text, has_login boolean, is_worker boolean, worker_id uuid,
  household_party_id uuid, household_name text, member_count bigint, contact_count bigint,
  last_touch_at timestamptz, created_at timestamptz
)
LANGUAGE sql STABLE SECURITY INVOKER
AS $rows$
  SELECT p.tenant_id, p.id, p.party_kind,
         (SELECT o.org_type FROM public.org_profiles AS o
           WHERE o.tenant_id = p.tenant_id AND o.id = p.id),
         shown.name,
         CASE WHEN p.merged_into_party_id IS NOT NULL THEN 'merged'
              WHEN p.import_archived_at IS NOT NULL THEN 'archived'
              ELSE p.lifecycle_status END,
         CASE WHEN shown.named THEN p.tags END,
         CASE WHEN shown.named THEN
           (SELECT d.id FROM public.donors AS d WHERE d.tenant_id = p.tenant_id AND d.party_id = p.id)
         END,
         CASE WHEN shown.named THEN
           (SELECT d.email FROM public.donors AS d WHERE d.tenant_id = p.tenant_id AND d.party_id = p.id)
         END,
         CASE WHEN shown.named THEN
           (SELECT authz.staff_party_phone(d.phone, d.mobile, d.work_phone)
              FROM public.donors AS d WHERE d.tenant_id = p.tenant_id AND d.party_id = p.id)
         END,
         CASE WHEN shown.named THEN
           (SELECT d.location FROM public.donors AS d WHERE d.tenant_id = p.tenant_id AND d.party_id = p.id)
         END,
         -- PostgREST supplies the tenant as a column. Use the same selected tenant
         -- here and for merges so PostgreSQL can hash each set once per query.
         p.id IN (SELECT a.party_id FROM public.account_links AS a WHERE a.tenant_id = (SELECT authz.current_tenant_id())),
         p.id IN (SELECT w.party_id FROM public.missionaries AS w WHERE w.tenant_id = (SELECT authz.current_tenant_id())),
         (SELECT w.id FROM public.missionaries AS w
           WHERE w.tenant_id = p.tenant_id AND w.party_id = p.id),
         CASE WHEN shown.named THEN
           (SELECT m.household_id FROM public.household_members AS m
             WHERE m.tenant_id = p.tenant_id AND m.member_party_id = p.id
               AND m.started_at <= pg_catalog.now() AND (m.ended_at IS NULL OR m.ended_at > pg_catalog.now()))
         END,
         CASE WHEN shown.named THEN
           (SELECT authz.staff_party_name(h.display_name, h.public_alias,
                     CASE WHEN h.merged_into_party_id IS NULL THEN h.security_level
                          WHEN h.id IN (SELECT n.id FROM authz.staff_named_merges((SELECT authz.current_tenant_id())) AS n)
                          THEN h.security_level ELSE 'restricted' END)
              FROM public.household_members AS m
              JOIN public.parties AS h ON h.tenant_id = m.tenant_id AND h.id = m.household_id
             WHERE m.tenant_id = p.tenant_id AND m.member_party_id = p.id
               AND m.started_at <= pg_catalog.now() AND (m.ended_at IS NULL OR m.ended_at > pg_catalog.now()))
         END,
         CASE WHEN p.party_kind = 'household' THEN
           (SELECT pg_catalog.count(*) FROM public.household_members AS hm
              JOIN public.parties AS member
                ON member.tenant_id = hm.tenant_id AND member.id = hm.member_party_id
             WHERE hm.tenant_id = p.tenant_id AND hm.household_id = p.id
               AND hm.started_at <= pg_catalog.now() AND (hm.ended_at IS NULL OR hm.ended_at > pg_catalog.now())
               AND member.security_level IN ('standard','sensitive')
               AND CASE WHEN member.merged_into_party_id IS NULL THEN true
                        ELSE member.id IN (SELECT n.id FROM authz.staff_named_merges((SELECT authz.current_tenant_id())) AS n) END)
         END,
         CASE WHEN p.party_kind = 'org' THEN
           (SELECT pg_catalog.count(*) FROM public.org_contacts AS c
             WHERE c.tenant_id = p.tenant_id AND c.org_party_id = p.id
               AND c.started_at <= pg_catalog.now() AND (c.ended_at IS NULL OR c.ended_at > pg_catalog.now()))
         END,
         GREATEST(p.updated_at, CASE WHEN p_join_touch THEN touch.updated_at ELSE
           (SELECT d.updated_at FROM public.donors AS d WHERE d.tenant_id = p.tenant_id AND d.party_id = p.id)
         END), p.created_at
    FROM (
      SELECT t.plain, t.pattern,
             CASE WHEN p_term ~ '^[+0-9() ./-]+$' THEN
               pg_catalog.regexp_replace(p_term, '[^0-9]', '', 'g')
             ELSE '' END AS digits
        FROM authz.search_term(p_term) AS t
       OFFSET 0
    ) AS term
   CROSS JOIN public.parties AS p
    -- A donor contributes a candidate ID on a contact match and, when
    -- requested, a timestamp. Both uses share one pass over the source.
    LEFT JOIN LATERAL (
      SELECT donor.tenant_id, donor.party_id, donor.updated_at, hit.found
        FROM public.donors AS donor
       CROSS JOIN LATERAL (
         SELECT CASE WHEN p_term IS NOT NULL THEN
           authz.staff_party_phone(donor.phone, donor.mobile, donor.work_phone)
         END AS phone OFFSET 0
       ) AS preferred
       CROSS JOIN LATERAL (
         SELECT p_term IS NOT NULL AND (
           authz.search_matches(donor.email, term.plain, term.pattern)
           OR authz.search_matches(preferred.phone, term.plain, term.pattern)
           OR (pg_catalog.char_length(term.digits) >= 2 AND
               pg_catalog.strpos(pg_catalog.regexp_replace(preferred.phone, '[^0-9]', '', 'g'), term.digits) > 0)
         ) AS found OFFSET 0
       ) AS hit
       WHERE donor.tenant_id = p_tenant_id AND (p_join_touch OR p_term IS NOT NULL)
         AND (p_join_touch OR hit.found)
       OFFSET 0
    ) AS touch ON touch.tenant_id = p.tenant_id AND touch.party_id = p.id
    -- Reuse the merge set across row fields. Evaluate the visible name
    -- once per party, including when search_matches is inlined.
   CROSS JOIN LATERAL (
     SELECT CASE WHEN p.merged_into_party_id IS NULL THEN p.security_level
                 WHEN p.id IN (SELECT n.id FROM authz.staff_named_merges((SELECT authz.current_tenant_id())) AS n)
                 THEN p.security_level ELSE 'restricted' END AS level OFFSET 0
   ) AS effective
   CROSS JOIN LATERAL (
     -- Keep the shown sort value within the cursor limit even after JSON escaping.
     SELECT pg_catalog.left(authz.staff_party_name(p.display_name, p.public_alias, effective.level), 200) AS name,
            effective.level IN ('standard', 'sensitive') AS named OFFSET 0
   ) AS shown
   WHERE p.tenant_id = p_tenant_id
     AND (p_term IS NULL OR pg_catalog.char_length(p_term) <= 100)
     AND p.tenant_id = (SELECT authz.current_tenant_id())
     AND (SELECT authz.assignment_is('staff'))
     AND (SELECT authz.assignment_holds('admin.crm.manage'))
     AND (p_term IS NULL
          OR authz.search_matches(shown.name, term.plain, term.pattern)
          OR (shown.named AND (touch.found OR ((p.party_kind = 'org') IS TRUE AND EXISTS (
             SELECT 1
               FROM public.org_profiles AS org
              WHERE org.tenant_id = p.tenant_id AND org.id = p.id
                AND authz.search_matches(org.legal_name, term.plain, term.pattern)
          )))))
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
    'orgTypes', ARRAY(SELECT DISTINCT s.org_type FROM scoped AS s WHERE s.party_kind = 'org' ORDER BY 1),
    'lifecycleStatuses', ARRAY(SELECT DISTINCT s.lifecycle_status FROM scoped AS s ORDER BY 1),
    'tags', ARRAY(SELECT DISTINCT t.tag FROM scoped AS s CROSS JOIN pg_catalog.unnest(s.tags) AS t(tag)
                   WHERE pg_catalog.btrim(t.tag) <> '' ORDER BY 1 LIMIT 500)
  )
$facets$;

REVOKE ALL ON FUNCTION public.crm_party_rows(uuid, text, boolean), public.crm_party_facets(uuid, text, text)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.crm_party_rows(uuid, text, boolean), public.crm_party_facets(uuid, text, text)
  TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
