-- Rollback of 20270357364343_al3450_gift_lines_by_key.sql: puts the
-- bodies of 20270357364342_al2671_r66_imported_gift_corrections.sql back,
-- and with them the settings before it (staff_posted_contribution_rows without
-- jit = off). It stops if the bodies in force are not those 20270357364343 wrote.
--
-- Roll it back in either order with the application: both bodies answer the
-- same rows.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $check$
BEGIN
  IF (SELECT pg_catalog.md5(p.prosrc)
        FROM pg_catalog.pg_proc AS p
       WHERE p.oid = pg_catalog.to_regprocedure('public.line_based_gift_lines(uuid,uuid[])'))
     IS DISTINCT FROM '68c8a55fe1eeb0aef59495fdb19c4f39' THEN
    RAISE EXCEPTION 'Unexpected definition of public.line_based_gift_lines(uuid,uuid[])';
  END IF;

  IF (SELECT pg_catalog.md5(p.prosrc)
        FROM pg_catalog.pg_proc AS p
       WHERE p.oid = pg_catalog.to_regprocedure('public.staff_posted_contribution_rows(uuid,uuid[])'))
     IS DISTINCT FROM 'a6584ed613b73bff92e2ebe524e1c0b9' THEN
    RAISE EXCEPTION 'Unexpected definition of public.staff_posted_contribution_rows(uuid,uuid[])';
  END IF;
END
$check$;

CREATE OR REPLACE FUNCTION public.line_based_gift_lines(p_tenant_id uuid, p_donation_ids uuid[])
RETURNS TABLE(
  donation_id uuid,
  line_number integer,
  fund_id uuid,
  fund_name text,
  missionary_id uuid,
  worker_public_name text,
  is_fee_cover boolean,
  amount bigint
)
LANGUAGE sql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
SET join_collapse_limit = 12
SET jit = off
AS $function$
  WITH requested AS (
    SELECT DISTINCT id AS donation_id
      FROM pg_catalog.unnest(COALESCE(p_donation_ids, ARRAY[]::UUID[])) AS u(id)
  ),
  posted_hits AS (
    SELECT g.donation_id, g.id AS posted_gift_id
      FROM public.posted_gifts AS g
      JOIN requested AS r
        ON r.donation_id = g.donation_id
     WHERE g.tenant_id = p_tenant_id
    UNION ALL
    SELECT g.id, g.id
      FROM public.posted_gifts AS g
      JOIN requested AS r
        ON r.donation_id = g.id
     WHERE g.tenant_id = p_tenant_id
       AND g.donation_id IS NULL
  ),
  staged_hits AS (
    SELECT sg.donation_id, sg.id AS staged_gift_id
      FROM public.staged_gifts AS sg
      JOIN requested AS r
        ON r.donation_id = sg.donation_id
     WHERE sg.tenant_id = p_tenant_id
       AND NOT EXISTS (
         SELECT 1
           FROM posted_hits AS ph
          WHERE ph.donation_id = sg.donation_id
       )
       AND EXISTS (
         SELECT 1
           FROM public.staged_gift_allocations AS sa
          WHERE sa.tenant_id = p_tenant_id
            AND sa.staged_gift_id = sg.id
       )
  ),
  combined AS (
    SELECT ph.donation_id,
           pl.line_number,
           pl.fund_id,
           COALESCE(effective.designation,f.name) AS fund_name,
           pl.missionary_id,
           CASE
             WHEN pl.missionary_id IS NOT NULL
             THEN private.worker_public_name_for(p_tenant_id, pl.missionary_id)
           END AS worker_public_name,
           pl.is_fee_cover,
           CASE WHEN state.is_void THEN 0::bigint WHEN pl.is_fee_cover THEN
           greatest(0,pl.amount+coalesce((SELECT sum(e.amount_delta_cents) FROM public.posted_gift_entries e
             WHERE e.tenant_id=pl.tenant_id AND e.posted_gift_id=pl.posted_gift_id AND e.posted_gift_line_id=pl.id),0))::bigint
           ELSE effective.effective_amount_cents END AS amount
      FROM posted_hits AS ph
      JOIN private.posted_gift_revision_state state ON state.tenant_id=p_tenant_id AND state.posted_gift_id=ph.posted_gift_id
      JOIN private.posted_gift_line_targets AS pl
        ON pl.tenant_id = p_tenant_id
       AND pl.posted_gift_id = ph.posted_gift_id
      LEFT JOIN LATERAL (
        SELECT v.designation, v.effective_amount_cents
          FROM private.posted_gift_current_lines AS v
         WHERE v.tenant_id=pl.tenant_id AND v.posted_gift_id=pl.posted_gift_id AND v.posted_gift_line_id=pl.id
        OFFSET 0
      ) AS effective ON true
      LEFT JOIN public.funds AS f
        ON f.tenant_id = p_tenant_id
       AND f.id = pl.fund_id

    UNION ALL

    SELECT sh.donation_id,
           COALESCE(
             sa.line_number,
             pg_catalog.row_number() OVER (
               PARTITION BY sh.donation_id
               ORDER BY sa.line_number NULLS LAST, sa.created_at, sa.id
             )::INTEGER
           ) AS line_number,
           sa.fund_id,
           f.name AS fund_name,
           sa.missionary_id,
           CASE
             WHEN sa.missionary_id IS NOT NULL
             THEN private.worker_public_name_for(p_tenant_id, sa.missionary_id)
           END AS worker_public_name,
           COALESCE(sa.is_fee_cover, f.system_purpose = 'fee_cover', FALSE) AS is_fee_cover,
           sa.amount
      FROM staged_hits AS sh
      JOIN public.staged_gift_allocations AS sa
        ON sa.tenant_id = p_tenant_id
       AND sa.staged_gift_id = sh.staged_gift_id
      LEFT JOIN public.funds AS f
        ON f.tenant_id = p_tenant_id
       AND f.id = sa.fund_id

    UNION ALL

    SELECT l.donation_id,
           l.line_number,
           l.fund_id,
           f.name AS fund_name,
           l.missionary_id,
           CASE
             WHEN l.missionary_id IS NOT NULL
             THEN private.worker_public_name_for(p_tenant_id, l.missionary_id)
           END AS worker_public_name,
           l.is_fee_cover,
           l.amount
      FROM public.donation_intake_lines AS l
      JOIN requested AS r
        ON r.donation_id = l.donation_id
      LEFT JOIN public.funds AS f
        ON f.tenant_id = l.tenant_id
       AND f.id = l.fund_id
     WHERE l.tenant_id = p_tenant_id
       AND NOT EXISTS (
         SELECT 1
           FROM posted_hits AS ph
          WHERE ph.donation_id = l.donation_id
       )
       AND NOT EXISTS (
         SELECT 1
           FROM staged_hits AS sh
          WHERE sh.donation_id = l.donation_id
       )
  )
  SELECT c.donation_id,
         c.line_number,
         c.fund_id,
         c.fund_name,
         c.missionary_id,
         c.worker_public_name,
         c.is_fee_cover,
         c.amount
    FROM combined AS c
   ORDER BY c.donation_id, c.line_number;
$function$;

CREATE OR REPLACE FUNCTION public.staff_posted_contribution_rows(p_tenant_id uuid, p_donation_ids uuid[])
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
    UNION ALL
    SELECT g.tenant_id,
           g.id,
           g.id,
           c.user_id,
           c.approver,
           c.requester
      FROM caller AS c
      JOIN public.posted_gifts AS g
        ON g.tenant_id = c.tenant_id
     WHERE c.tenant_id = p_tenant_id
       AND g.donation_id IS NULL
       AND g.id = ANY (p_donation_ids)
  ),
  projected AS MATERIALIZED (
    SELECT l.donation_id,
           pg_catalog.jsonb_agg(
             (pg_catalog.to_jsonb(l) - 'donation_id')
               || pg_catalog.jsonb_build_object('correction_cents', (
                    SELECT COALESCE(pg_catalog.sum(e.amount_delta_cents), 0)
                      FROM gifts AS g
                      JOIN public.posted_gift_lines AS pl
                        ON pl.tenant_id = g.tenant_id
                       AND pl.posted_gift_id = g.id
                       AND pl.line_number = l.line_number
                      JOIN public.posted_gift_entries AS e
                        ON e.tenant_id = g.tenant_id
                       AND e.posted_gift_id = g.id
                       AND e.entry_kind = 'correction_delta'
                     WHERE g.donation_id = l.donation_id
                       AND (e.posted_gift_line_id = pl.id
                            OR (e.posted_gift_line_id IS NULL
                                AND NOT EXISTS (
                                  SELECT 1
                                    FROM public.posted_gift_lines AS earlier
                                   WHERE earlier.tenant_id = pl.tenant_id
                                     AND earlier.posted_gift_id = pl.posted_gift_id
                                     AND earlier.line_number < pl.line_number
                                )
                                AND NOT EXISTS (
                                  SELECT 1
                                    FROM public.posted_gift_successors AS s
                                   WHERE s.tenant_id = e.tenant_id
                                     AND s.posted_gift_id = e.posted_gift_id
                                     AND s.action = 'imported_void'
                                     AND s.id::text = e.source_key
                                )))
                  ))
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

COMMIT;
