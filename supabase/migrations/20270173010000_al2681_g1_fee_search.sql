-- EXPAND-EXCEPTION: The revokes restate existing exclusions. authenticated and service_role lack EXECUTE on the private helper and service_role lacks EXECUTE on donor search. The same transaction restores the authenticated search grant. issue=AL-2681
-- AL-2681 / AL-2671 G1 piece 1. The entry FK binds a line to its tenant
-- and gift. Supply both leading index keys and retain the exact line check.
-- Compute the bound substring pattern once for the four CRM fields. Keep
-- the caller checks, matched set, profile cardinality and posted totals.
--
-- Down restores the bodies from 20261231030000 and 20270143010000.
-- Down begins
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
-- SET LOCAL statement_timeout = '30s';
--
-- CREATE OR REPLACE FUNCTION private.refund_fee_balance(p_tenant uuid,p_gift uuid)
-- RETURNS bigint LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
--  SELECT COALESCE(sum(l.amount+COALESCE((SELECT sum(e.amount_delta_cents) FROM public.posted_gift_entries e
--    WHERE e.tenant_id=l.tenant_id AND e.posted_gift_line_id=l.id),0)),0)::bigint
--  FROM public.posted_gift_lines l WHERE l.tenant_id=p_tenant AND l.posted_gift_id=p_gift AND l.is_fee_cover
-- $$;
-- ALTER FUNCTION private.refund_fee_balance(uuid,uuid) OWNER TO postgres;
-- REVOKE ALL ON FUNCTION private.refund_fee_balance(uuid,uuid)
--   FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
--
-- CREATE OR REPLACE FUNCTION public.search_crm_donors(p_tenant_id uuid, p_term text)
--  RETURNS TABLE(tenant_id uuid, id uuid, profile_id uuid, missionary_id uuid, name text, email text, phone text, avatar_url text, location text, type text, status text, total_given bigint, last_gift_date timestamp with time zone, tags text[], organization text, title text, notes text, created_at timestamp with time zone, updated_at timestamp with time zone, ministry_assignment_id uuid)
--  LANGUAGE sql
--  STABLE PARALLEL UNSAFE SECURITY INVOKER
--  SET search_path TO ''
-- AS $function$
--   WITH matched AS MATERIALIZED (
--     SELECT d.tenant_id, d.id, d.party_id, d.missionary_id, d.name,
--            d.email, d.phone, d.avatar_url, d.location, d.type,
--            d.status, d.total_given, d.last_gift_date, d.tags, d.organization,
--            d.title, d.notes, d.created_at, d.updated_at, d.ministry_assignment_id
--       FROM public.donors AS d
--      WHERE d.tenant_id = p_tenant_id
--        AND d.tenant_id = (SELECT authz.current_tenant_id())
--        AND (SELECT authz.assignment_is('staff'))
--        AND (
--          pg_catalog.lower(d.name) LIKE '%' || pg_catalog.lower(p_term) || '%'
--          OR pg_catalog.lower(d.email) LIKE '%' || pg_catalog.lower(p_term) || '%'
--          OR pg_catalog.lower(d.organization) LIKE '%' || pg_catalog.lower(p_term) || '%'
--          OR pg_catalog.lower(d.phone) LIKE '%' || pg_catalog.lower(p_term) || '%'
--        )
--   ),
--   posted AS (
--     SELECT s.donor_id, s.posted_cents, s.last_posted_at
--       FROM public.crm_donor_posted_summaries(
--              p_tenant_id,
--              ARRAY(SELECT m.id FROM matched AS m)
--            ) AS s
--   )
--   SELECT m.tenant_id, m.id,
--          (SELECT CASE WHEN pg_catalog.count(*) = 1 THEN (pg_catalog.array_agg(al.user_id))[1] END
--             FROM public.account_links AS al
--            WHERE al.tenant_id = m.tenant_id
--              AND al.party_id = m.party_id) AS profile_id,
--          m.missionary_id, m.name,
--          m.email, m.phone, m.avatar_url, m.location, m.type,
--          m.status,
--          (COALESCE(m.total_given, 0)::BIGINT + COALESCE(p.posted_cents, 0)::BIGINT)::BIGINT AS total_given,
--          GREATEST(m.last_gift_date, p.last_posted_at) AS last_gift_date,
--          m.tags, m.organization, m.title, m.notes, m.created_at, m.updated_at,
--          m.ministry_assignment_id
--     FROM matched AS m
--     LEFT JOIN posted AS p
--       ON p.donor_id = m.id;
-- $function$;
-- ALTER FUNCTION public.search_crm_donors(uuid,text) OWNER TO postgres;
-- REVOKE ALL ON FUNCTION public.search_crm_donors(uuid,text)
--   FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
-- GRANT EXECUTE ON FUNCTION public.search_crm_donors(uuid,text) TO authenticated;
--
-- NOTIFY pgrst, 'reload schema';
-- COMMIT;
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE OR REPLACE FUNCTION private.refund_fee_balance(p_tenant uuid,p_gift uuid)
RETURNS bigint LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
 SELECT COALESCE(sum(l.amount+COALESCE((SELECT sum(e.amount_delta_cents) FROM public.posted_gift_entries e
   WHERE e.tenant_id=l.tenant_id AND e.posted_gift_id=l.posted_gift_id
     AND e.posted_gift_line_id=l.id),0)),0)::bigint
 FROM public.posted_gift_lines l WHERE l.tenant_id=p_tenant AND l.posted_gift_id=p_gift AND l.is_fee_cover
$$;
ALTER FUNCTION private.refund_fee_balance(uuid,uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.refund_fee_balance(uuid,uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE OR REPLACE FUNCTION public.search_crm_donors(p_tenant_id uuid, p_term text)
 RETURNS TABLE(tenant_id uuid, id uuid, profile_id uuid, missionary_id uuid, name text, email text, phone text, avatar_url text, location text, type text, status text, total_given bigint, last_gift_date timestamp with time zone, tags text[], organization text, title text, notes text, created_at timestamp with time zone, updated_at timestamp with time zone, ministry_assignment_id uuid)
 LANGUAGE sql
 STABLE PARALLEL UNSAFE SECURITY INVOKER
 SET search_path TO ''
AS $function$
  WITH pattern AS MATERIALIZED (
    SELECT '%' || pg_catalog.lower(p_term) || '%' AS p
  ), matched AS MATERIALIZED (
    SELECT d.tenant_id, d.id, d.party_id, d.missionary_id, d.name,
           d.email, d.phone, d.avatar_url, d.location, d.type,
           d.status, d.total_given, d.last_gift_date, d.tags, d.organization,
           d.title, d.notes, d.created_at, d.updated_at, d.ministry_assignment_id
      FROM public.donors AS d
     CROSS JOIN pattern
     WHERE d.tenant_id = p_tenant_id
       AND d.tenant_id = (SELECT authz.current_tenant_id())
       AND (SELECT authz.assignment_is('staff'))
       AND (
         pg_catalog.lower(d.name) LIKE pattern.p
         OR pg_catalog.lower(d.email) LIKE pattern.p
         OR pg_catalog.lower(d.organization) LIKE pattern.p
         OR pg_catalog.lower(d.phone) LIKE pattern.p
       )
  ),
  posted AS (
    SELECT s.donor_id, s.posted_cents, s.last_posted_at
      FROM public.crm_donor_posted_summaries(
             p_tenant_id,
             ARRAY(SELECT m.id FROM matched AS m)
           ) AS s
  )
  SELECT m.tenant_id, m.id,
         (SELECT CASE WHEN pg_catalog.count(*) = 1 THEN (pg_catalog.array_agg(al.user_id))[1] END
            FROM public.account_links AS al
           WHERE al.tenant_id = m.tenant_id
             AND al.party_id = m.party_id) AS profile_id,
         m.missionary_id, m.name,
         m.email, m.phone, m.avatar_url, m.location, m.type,
         m.status,
         (COALESCE(m.total_given, 0)::BIGINT + COALESCE(p.posted_cents, 0)::BIGINT)::BIGINT AS total_given,
         GREATEST(m.last_gift_date, p.last_posted_at) AS last_gift_date,
         m.tags, m.organization, m.title, m.notes, m.created_at, m.updated_at,
         m.ministry_assignment_id
    FROM matched AS m
    LEFT JOIN posted AS p
      ON p.donor_id = m.id;
$function$;
ALTER FUNCTION public.search_crm_donors(uuid,text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.search_crm_donors(uuid,text)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.search_crm_donors(uuid,text) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
