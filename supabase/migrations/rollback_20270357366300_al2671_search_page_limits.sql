-- AL-2671 FR-76. Restore the exact search bodies from 20270357365600.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.search_donor_ids(p_tenant_id uuid, p_term text, p_limit integer)
RETURNS TABLE (id uuid) LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  WITH term AS MATERIALIZED (
    SELECT s.plain, s.pattern FROM authz.search_term(p_term) AS s
  )
  SELECT d.id
    FROM public.donors AS d
   CROSS JOIN term
   WHERE d.tenant_id = p_tenant_id
     AND (SELECT authz.assignment_is('staff'))
     AND (
       authz.search_matches(d.name, term.plain, term.pattern)
       OR authz.search_matches(d.email, term.plain, term.pattern)
       OR authz.search_matches(d.organization, term.plain, term.pattern)
     )
   ORDER BY d.id
   LIMIT p_limit
$$;

CREATE OR REPLACE FUNCTION public.search_support_tickets(
  p_tenant_id uuid, p_term text, p_tags text[], p_queue_id text, p_status text, p_after_id uuid, p_limit integer)
RETURNS SETOF public.support_tickets LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  WITH term AS MATERIALIZED (
    SELECT s.plain, s.pattern FROM authz.search_term(p_term) AS s
  )
  SELECT t.*
    FROM (
      SELECT asked.*
        FROM public.support_tickets AS asked
       WHERE asked.tenant_id = p_tenant_id
         AND (p_queue_id IS NULL OR asked.queue_id = p_queue_id)
         AND (p_status IS NULL OR asked.status = p_status)
         AND (p_after_id IS NULL OR asked.id > p_after_id)
       ORDER BY asked.id
      OFFSET 0
    ) AS t
    LEFT JOIN term ON true
   WHERE authz.search_matches(t.subject, term.plain, term.pattern)
      OR authz.search_matches(t.summary, term.plain, term.pattern)
      OR authz.search_matches(t.contact_name_snapshot, term.plain, term.pattern)
      OR authz.search_matches(t.contact_email_snapshot, term.plain, term.pattern)
      OR t.tags OPERATOR(pg_catalog.&&) p_tags
   ORDER BY t.id
   LIMIT p_limit
$$;

COMMIT;
