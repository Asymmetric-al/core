-- AL-2681 / AL-2671. The owner's check that private.donor_giving is complete
-- for one organization, the gate every later reader of the table waits for.
-- The table is filled by scripts/db/backfill-donor-giving.mjs, run by the
-- release operator after the release in bounded committed batches of
-- private.rebuild_donor_giving; this migration changes no row.
--
-- The check recomputes every expected row from the posted ledger on its own:
-- void and anonymity from private.posted_gift_revision_state, designated
-- parts from the effective lines of private.posted_gift_current_lines, and
-- the fee cover part from each fee line's balance, summed once per gift. It
-- never calls the reducer the triggers and the rebuild share, so a defect in
-- that reducer cannot agree with itself here. The expected keys are every
-- donor of the organization in every currency of its legal entities, and
-- every (donor, currency) of its posted gifts. A missing key is not a zero:
-- it counts as missing.
--
-- It compares the expected rows with the stored rows both ways (EXCEPT ALL)
-- over all sixteen figure columns and ready = true, and returns one row of
-- counts: no name, no donor and no amount leaves it. Coverage is complete
-- exactly when no key is missing, extra, not ready or different.
--
-- The row type the maintainer passes changes in is closed to every role but
-- its owner.
--
-- Down drops the check and gives the row type back its default USAGE for
-- PUBLIC.
-- Down begins
-- BEGIN;
-- SET LOCAL lock_timeout = '2s';
-- SET LOCAL statement_timeout = '30s';
--
-- DROP FUNCTION private.check_donor_giving_coverage(uuid);
-- GRANT USAGE ON TYPE private.donor_giving_change TO PUBLIC;
-- COMMIT;
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

REVOKE ALL ON TYPE private.donor_giving_change
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.check_donor_giving_coverage(p_tenant_id uuid)
RETURNS TABLE(
  complete boolean,
  expected_keys bigint,
  stored_keys bigint,
  missing_keys bigint,
  extra_keys bigint,
  unready_keys bigint,
  mismatched_keys bigint
)
LANGUAGE plpgsql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  IF p_tenant_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.tenants AS t WHERE t.id = p_tenant_id) THEN
    RAISE EXCEPTION 'Name an existing organization to check.' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  WITH gifts AS MATERIALIZED (
    SELECT g.id, g.donor_id, g.currency, g.gift_date, st.is_void, st.is_anonymous
      FROM public.posted_gifts AS g
      JOIN private.posted_gift_revision_state AS st
        ON st.tenant_id = g.tenant_id AND st.posted_gift_id = g.id
     WHERE g.tenant_id = p_tenant_id
  ), designated AS MATERIALIZED (
    SELECT v.posted_gift_id, pg_catalog.sum(v.effective_amount_cents)::bigint AS cents
      FROM private.posted_gift_current_lines AS v
     WHERE v.tenant_id = p_tenant_id
     GROUP BY v.posted_gift_id
  ), line_changes AS MATERIALIZED (
    SELECT e.posted_gift_line_id, pg_catalog.sum(e.amount_delta_cents) AS change
      FROM public.posted_gift_entries AS e
     WHERE e.tenant_id = p_tenant_id AND e.posted_gift_line_id IS NOT NULL
     GROUP BY e.posted_gift_line_id
  ), fees AS MATERIALIZED (
    SELECT l.posted_gift_id,
           pg_catalog.sum(GREATEST(0, l.amount + COALESCE(c.change, 0)))::bigint AS cents
      FROM public.posted_gift_lines AS l
      LEFT JOIN line_changes AS c ON c.posted_gift_line_id = l.id
     WHERE l.tenant_id = p_tenant_id AND l.is_fee_cover
     GROUP BY l.posted_gift_id
  ), parts AS MATERIALIZED (
    SELECT g.id, g.donor_id, g.currency, g.gift_date, g.is_anonymous,
           CASE WHEN g.is_void THEN 0::bigint ELSE COALESCE(d.cents, 0) END AS d,
           CASE WHEN g.is_void THEN 0::bigint ELSE COALESCE(f.cents, 0) END AS f
      FROM gifts AS g
      LEFT JOIN designated AS d ON d.posted_gift_id = g.id
      LEFT JOIN fees AS f ON f.posted_gift_id = g.id
  ), positive AS MATERIALIZED (
    SELECT p.* FROM parts AS p WHERE p.d + p.f > 0
  ), totals AS (
    SELECT p.donor_id, p.currency,
           pg_catalog.sum(p.d)::bigint AS d,
           pg_catalog.sum(p.f)::bigint AS f,
           pg_catalog.count(*)::bigint AS n,
           COALESCE(pg_catalog.sum(p.d) FILTER (WHERE NOT p.is_anonymous), 0)::bigint AS nd,
           COALESCE(pg_catalog.sum(p.f) FILTER (WHERE NOT p.is_anonymous), 0)::bigint AS nf,
           pg_catalog.count(*) FILTER (WHERE NOT p.is_anonymous)::bigint AS nn
      FROM positive AS p
     GROUP BY p.donor_id, p.currency
  ), last_all AS (
    SELECT DISTINCT ON (p.donor_id, p.currency) p.donor_id, p.currency, p.gift_date, p.id, p.d, p.f
      FROM positive AS p
     ORDER BY p.donor_id, p.currency, p.gift_date DESC, p.id DESC
  ), last_named AS (
    SELECT DISTINCT ON (p.donor_id, p.currency) p.donor_id, p.currency, p.gift_date, p.id, p.d, p.f
      FROM positive AS p
     WHERE NOT p.is_anonymous
     ORDER BY p.donor_id, p.currency, p.gift_date DESC, p.id DESC
  ), keys AS (
    SELECT dn.id AS donor_id, le.currency
      FROM public.donors AS dn
     CROSS JOIN (
       SELECT DISTINCT e.currency FROM public.legal_entities AS e WHERE e.tenant_id = p_tenant_id
     ) AS le
     WHERE dn.tenant_id = p_tenant_id
    UNION
    SELECT g.donor_id, g.currency FROM gifts AS g
  ), expected AS MATERIALIZED (
    SELECT k.donor_id, k.currency,
           COALESCE(t.d, 0)::bigint AS designated_cents,
           COALESCE(t.f, 0)::bigint AS fee_cover_cents,
           COALESCE(t.n, 0)::bigint AS gift_count,
           COALESCE(t.nd, 0)::bigint AS named_designated_cents,
           COALESCE(t.nf, 0)::bigint AS named_fee_cover_cents,
           COALESCE(t.nn, 0)::bigint AS named_gift_count,
           a.gift_date AS last_gift_date, a.id AS last_gift_id,
           a.d AS last_designated_cents, a.f AS last_fee_cover_cents,
           n.gift_date AS named_last_gift_date, n.id AS named_last_gift_id,
           n.d AS named_last_designated_cents, n.f AS named_last_fee_cover_cents,
           true AS ready
      FROM keys AS k
      LEFT JOIN totals AS t ON t.donor_id = k.donor_id AND t.currency = k.currency
      LEFT JOIN last_all AS a ON a.donor_id = k.donor_id AND a.currency = k.currency
      LEFT JOIN last_named AS n ON n.donor_id = k.donor_id AND n.currency = k.currency
  ), stored AS MATERIALIZED (
    SELECT s.donor_id, s.currency,
           s.designated_cents, s.fee_cover_cents, s.gift_count,
           s.named_designated_cents, s.named_fee_cover_cents, s.named_gift_count,
           s.last_gift_date, s.last_gift_id, s.last_designated_cents, s.last_fee_cover_cents,
           s.named_last_gift_date, s.named_last_gift_id, s.named_last_designated_cents, s.named_last_fee_cover_cents,
           s.ready
      FROM private.donor_giving AS s
     WHERE s.tenant_id = p_tenant_id
  ), differing AS (
    SELECT DISTINCT x.donor_id, x.currency
      FROM (
        (TABLE expected EXCEPT ALL TABLE stored)
        UNION ALL
        (TABLE stored EXCEPT ALL TABLE expected)
      ) AS x
  ), counts AS (
    SELECT (SELECT pg_catalog.count(*) FROM expected)::bigint AS expected_count,
           (SELECT pg_catalog.count(*) FROM stored)::bigint AS stored_count,
           (SELECT pg_catalog.count(*) FROM expected AS e
             WHERE NOT EXISTS (
               SELECT 1 FROM stored AS s WHERE s.donor_id = e.donor_id AND s.currency = e.currency))::bigint
             AS missing_count,
           (SELECT pg_catalog.count(*) FROM stored AS s
             WHERE NOT EXISTS (
               SELECT 1 FROM expected AS e WHERE e.donor_id = s.donor_id AND e.currency = s.currency))::bigint
             AS extra_count,
           (SELECT pg_catalog.count(*) FROM stored AS s
             WHERE NOT s.ready
               AND EXISTS (
                 SELECT 1 FROM expected AS e WHERE e.donor_id = s.donor_id AND e.currency = s.currency))::bigint
             AS unready_count,
           (SELECT pg_catalog.count(*) FROM differing AS x
             WHERE EXISTS (
                     SELECT 1 FROM stored AS s
                      WHERE s.donor_id = x.donor_id AND s.currency = x.currency AND s.ready)
               AND EXISTS (
                     SELECT 1 FROM expected AS e WHERE e.donor_id = x.donor_id AND e.currency = x.currency))::bigint
             AS mismatched_count
  )
  SELECT c.missing_count = 0 AND c.extra_count = 0 AND c.unready_count = 0 AND c.mismatched_count = 0,
         c.expected_count, c.stored_count, c.missing_count, c.extra_count, c.unready_count, c.mismatched_count
    FROM counts AS c;
END $$;
ALTER FUNCTION private.check_donor_giving_coverage(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.check_donor_giving_coverage(uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

COMMIT;
