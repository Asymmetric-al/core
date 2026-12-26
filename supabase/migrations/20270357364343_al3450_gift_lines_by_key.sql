-- AL-3450: the readers of posted gift lines read each asked gift by its key.
--
-- public.staff_posted_contribution_rows (the staff Contributions list, the gift
-- detail and the person record) and public.line_based_gift_lines (the same
-- screens and the donor portal) answer for the gifts of one page. Both are
-- LANGUAGE sql, so PostgreSQL plans them without knowing the organization: it
-- expects the average number of gifts per organization. For an organization with
-- many more gifts than the average it often chose to read every gift of that
-- organization, and with a small average it did so again for each gift asked
-- for. The answer was right, but its cost grew with the ledger. Fresh statistics
-- and vacuum do not prevent it: a vacuumed table makes that plan look cheaper.
--
-- The merge queue once counted 3,003 rows read for one page. It logged the
-- count, not the plan: that this plan caused it is inferred from reproducing it.
--
-- Now the reads of a gift, its staged gift and its intake row, and the reads of
-- their lines in line_based_gift_lines, are LATERAL subqueries for one gift. That
-- includes the gifts without an intake row that
-- 20270357364342_al2671_r66_imported_gift_corrections.sql added, which are asked
-- for by their own id. LIMIT or OFFSET 0 keeps the planner from merging a
-- subquery into a join over the organization's rows. Each LIMIT 1 is on a unique
-- key or asks only whether a row exists, so it leaves nothing out. In
-- staff_posted_contribution_rows, correction_cents and line_count stay the
-- correlated subqueries they were, keyed by posted_gift_id.
--
-- The condition amount > 0 is always true (posted_gifts_amount_check). No index
-- holds the amount, so a read through any index led by tenant_id, not only the
-- covering posted_gifts_report_idx (20270347520000), has to visit the table for
-- each gift. From an average of about 1.5 posted gifts per organization that
-- costs more than the unique key of the one gift, so the planner takes the key.
-- Below about 1.5 the index paths cost the same and it can take either.
--
-- staged_gifts has no index on (tenant_id, donation_id), only a unique one on
-- donation_id. An average of up to about 1.5 waiting gifts per organization can
-- still make the planner read an index led by tenant_id there. Above that, and
-- measured from 2, it takes the unique key.
--
-- staff_posted_contribution_rows now sets jit = off, as line_based_gift_lines
-- does since 20270357356500. Without the organization's statistics the LATERAL
-- plan has a higher estimated cost, above jit_above_cost, and compiling it took
-- far longer than running it.
--
-- The bodies are the ones in force with only these reads changed, and the file
-- stops if the ones in force are not those. Rows, signatures, owners, grants,
-- SECURITY DEFINER, search_path and every other setting stay the same. No table
-- or index changes.
--
-- Locks: functions take catalog locks only.
--
-- Recovery. This file runs in one transaction. A second run stops at its first
-- block ("Unexpected definition") and changes nothing. It has committed when
-- this read-only check is true:
-- Check begins
-- SELECT pg_catalog.strpos(p.prosrc, 'AND p.amount > 0') > 0 AS committed
--   FROM pg_catalog.pg_proc AS p
--  WHERE p.oid = pg_catalog.to_regprocedure('public.line_based_gift_lines(uuid,uuid[])');
-- Check ends
-- Version: 20270357364343.
--
-- Down: the rollback_ file of the same name.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $check$
BEGIN
  IF (SELECT pg_catalog.md5(p.prosrc)
        FROM pg_catalog.pg_proc AS p
       WHERE p.oid = pg_catalog.to_regprocedure('public.line_based_gift_lines(uuid,uuid[])'))
     IS DISTINCT FROM 'bb2b9f0c2f347a9676384e8f1a07cd17' THEN
    RAISE EXCEPTION 'Unexpected definition of public.line_based_gift_lines(uuid,uuid[])';
  END IF;

  IF (SELECT pg_catalog.md5(p.prosrc)
        FROM pg_catalog.pg_proc AS p
       WHERE p.oid = pg_catalog.to_regprocedure('public.staff_posted_contribution_rows(uuid,uuid[])'))
     IS DISTINCT FROM 'f0112abf7c490a17fd14538420c0dfd2' THEN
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
    SELECT r.donation_id, g.id AS posted_gift_id
      FROM requested AS r
      CROSS JOIN LATERAL (
        SELECT p.id
          FROM public.posted_gifts AS p
         WHERE p.tenant_id = p_tenant_id
           AND p.donation_id = r.donation_id
           -- Always true. No index holds the amount, so reading the whole
           -- organization through one costs more than this one gift.
           AND p.amount > 0
         LIMIT 1
      ) AS g
    UNION ALL
    SELECT g.id, g.id
      FROM requested AS r
      CROSS JOIN LATERAL (
        SELECT p.id
          FROM public.posted_gifts AS p
         WHERE p.tenant_id = p_tenant_id
           AND p.id = r.donation_id
           AND p.donation_id IS NULL
           AND p.amount > 0
         LIMIT 1
      ) AS g
  ),
  staged_hits AS (
    SELECT r.donation_id, sg.id AS staged_gift_id
      FROM requested AS r
      CROSS JOIN LATERAL (
        SELECT s.id
          FROM public.staged_gifts AS s
         WHERE s.tenant_id = p_tenant_id
           AND s.donation_id = r.donation_id
         LIMIT 1
      ) AS sg
      CROSS JOIN LATERAL (
        SELECT 1
          FROM public.staged_gift_allocations AS a
         WHERE a.tenant_id = p_tenant_id
           AND a.staged_gift_id = sg.id
         LIMIT 1
      ) AS allocated
     WHERE NOT EXISTS (
         SELECT 1
           FROM posted_hits AS ph
          WHERE ph.donation_id = r.donation_id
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
      CROSS JOIN LATERAL (
        SELECT rs.is_void
          FROM private.posted_gift_revision_state AS rs
         WHERE rs.tenant_id = p_tenant_id
           AND rs.posted_gift_id = ph.posted_gift_id
         LIMIT 1
      ) AS state
      CROSS JOIN LATERAL (
        SELECT t.*
          FROM private.posted_gift_line_targets AS t
         WHERE t.tenant_id = p_tenant_id
           AND t.posted_gift_id = ph.posted_gift_id
        OFFSET 0
      ) AS pl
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
      CROSS JOIN LATERAL (
        SELECT a.id, a.line_number, a.fund_id, a.missionary_id, a.is_fee_cover,
               a.amount, a.created_at
          FROM public.staged_gift_allocations AS a
         WHERE a.tenant_id = p_tenant_id
           AND a.staged_gift_id = sh.staged_gift_id
        OFFSET 0
      ) AS sa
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
      FROM requested AS r
      CROSS JOIN LATERAL (
        SELECT i.donation_id, i.line_number, i.fund_id, i.missionary_id,
               i.is_fee_cover, i.amount
          FROM public.donation_intake_lines AS i
         WHERE i.tenant_id = p_tenant_id
           AND i.donation_id = r.donation_id
        OFFSET 0
      ) AS l
      LEFT JOIN public.funds AS f
        ON f.tenant_id = p_tenant_id
       AND f.id = l.fund_id
     WHERE NOT EXISTS (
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
SET jit = off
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
      CROSS JOIN (
        SELECT DISTINCT u.id
          FROM pg_catalog.unnest(p_donation_ids) AS u(id)
      ) AS asked
      CROSS JOIN LATERAL (
        SELECT p.tenant_id, p.donation_id, p.id
          FROM public.posted_gifts AS p
         WHERE p.tenant_id = c.tenant_id
           AND p.donation_id = asked.id
           -- Always true. No index holds the amount, so reading the whole
           -- organization through one costs more than this one gift.
           AND p.amount > 0
         LIMIT 1
      ) AS g
      CROSS JOIN LATERAL (
        SELECT 1
          FROM public.donations AS dn
         WHERE dn.tenant_id = g.tenant_id
           AND dn.id = g.donation_id
           AND dn.intake_format = 'line_based'
         LIMIT 1
      ) AS d
     WHERE c.tenant_id = p_tenant_id
    UNION ALL
    SELECT g.tenant_id,
           g.id,
           g.id,
           c.user_id,
           c.approver,
           c.requester
      FROM caller AS c
      CROSS JOIN (
        SELECT DISTINCT u.id
          FROM pg_catalog.unnest(p_donation_ids) AS u(id)
      ) AS asked
      CROSS JOIN LATERAL (
        SELECT p.tenant_id, p.id
          FROM public.posted_gifts AS p
         WHERE p.tenant_id = c.tenant_id
           AND p.id = asked.id
           AND p.donation_id IS NULL
           AND p.amount > 0
         LIMIT 1
      ) AS g
     WHERE c.tenant_id = p_tenant_id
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
