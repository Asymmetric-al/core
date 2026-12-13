-- AL-2681 WP8 posted-row parity: caller-scoped batched reader for posted
-- line-based contribution rows across Mission Control Contributions Hub,
-- CRM donor gift history, CRM timeline, and Contribution Detail.
--
-- Depends on:
--   20270120010000_wp8c2_staff_actions.sql (line_based_gift_lines, posted_gift_successors, contribution_change_gift_history, posted_gift_lines, posted_gifts)
--   20270126010000_wp8c2_7a_late_bot_followups.sql (reviewed-revision posted change requests)
--   current authz.staff_read / authz.assignment_holds / authz.request_assignment_id / authz.current_tenant_id / authz.current_user_id session gates
--
-- Locks:
--   CREATE OR REPLACE FUNCTION + ALTER FUNCTION OWNER + REVOKE/GRANT only
--   (bounded by SET LOCAL lock_timeout = '5s'). Zero table DDL, zero index DDL,
--   zero table grant changes, zero RLS policy changes.
--
-- Recovery (20270163010000):
--   Read-only check:
-- Check begins
-- SELECT to_regprocedure('public.staff_posted_contribution_rows(uuid,uuid[])') IS NOT NULL;
-- Check ends
--
-- Down: roll back the application first so no reader calls
-- public.staff_posted_contribution_rows(uuid, uuid[]), then run
-- rollback_20270163010000_wp8_staff_posted_contribution_rows.sql as the
-- migrating postgres role (or execute the block below):
-- Down begins
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
-- DROP FUNCTION IF EXISTS public.staff_posted_contribution_rows(uuid, uuid[]);
-- NOTIFY pgrst, 'reload schema';
-- COMMIT;
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.staff_posted_contribution_rows(
  p_tenant_id uuid,
  p_donation_ids uuid[]
)
RETURNS TABLE(
  donation_id uuid,
  correction_state text,
  line_count integer,
  lines jsonb
)
LANGUAGE sql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $function$
  WITH caller AS MATERIALIZED (
    SELECT authz.current_tenant_id() AS tenant_id,
           authz.current_user_id() AS user_id,
           authz.assignment_holds('contributions.approve_corrections') AS approver,
           authz.assignment_holds('contributions.request_corrections') AS requester
     WHERE authz.staff_read()
       AND (
         authz.assignment_holds('admin.gifts.manage')
         OR authz.assignment_holds('admin.crm.manage')
       )
       AND authz.request_assignment_id() IS NOT NULL
       AND pg_catalog.cardinality(p_donation_ids) BETWEEN 1 AND 100
  ),
  gifts AS MATERIALIZED (
    SELECT g.tenant_id,
           g.donation_id,
           g.id,
           c.user_id,
           c.approver,
           c.requester
      FROM caller AS c
      JOIN public.posted_gifts AS g
        ON g.tenant_id = c.tenant_id
      JOIN public.donations AS d
        ON d.tenant_id = g.tenant_id
       AND d.id = g.donation_id
       AND d.intake_format = 'line_based'
     WHERE c.tenant_id = p_tenant_id
       AND g.donation_id = ANY (p_donation_ids)
  ),
  projected AS MATERIALIZED (
    SELECT l.donation_id,
           pg_catalog.jsonb_agg(
             pg_catalog.to_jsonb(l) - 'donation_id'
             ORDER BY l.line_number
           ) AS lines
      FROM (
        SELECT g.tenant_id,
               pg_catalog.array_agg(g.donation_id) AS donation_ids
          FROM gifts AS g
         GROUP BY g.tenant_id
      ) AS req
      CROSS JOIN LATERAL public.line_based_gift_lines(req.tenant_id, req.donation_ids) AS l
     GROUP BY l.donation_id
  )
  SELECT g.donation_id,
         CASE
           WHEN EXISTS (
             SELECT 1
               FROM public.contribution_correction_requests AS r
              WHERE r.tenant_id = g.tenant_id
                AND r.posted_gift_id = g.id
                AND r.status = 'decision_pending'
                AND r.action_type <> 'refund'
                AND (
                  g.approver
                  OR (g.requester AND r.requested_by_profile_id = g.user_id)
                )
           ) THEN 'pending'
           WHEN EXISTS (
             SELECT 1
               FROM public.posted_gift_successors AS s
              WHERE s.tenant_id = g.tenant_id
                AND s.posted_gift_id = g.id
           ) THEN 'applied'
           ELSE 'none'
         END AS correction_state,
         (
           SELECT pg_catalog.count(*)::integer
             FROM public.posted_gift_lines AS l
            WHERE l.tenant_id = g.tenant_id
              AND l.posted_gift_id = g.id
         ) AS line_count,
         p.lines
    FROM gifts AS g
    LEFT JOIN projected AS p
      ON p.donation_id = g.donation_id
   ORDER BY g.donation_id;
$function$;

ALTER FUNCTION public.staff_posted_contribution_rows(uuid, uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.staff_posted_contribution_rows(uuid, uuid[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.staff_posted_contribution_rows(uuid, uuid[]) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
