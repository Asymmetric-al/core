-- AL-2671 lane T-B10: a donor's annual giving statement does the work of that
-- donor's own gifts, not of every worker in the database.
--
-- public.donor_annual_activity(integer) built worker_names over every worker
-- of every organization and fund_names over every fund, NOT MATERIALIZED, and
-- joined them to the donor's gifts. A SQL function's plan does not know
-- p_year, so it expects about one gift. While the database holds fewer than
-- about 20 workers the planner joins each gift to the whole worker set again,
-- and public.worker_public_name, a SECURITY DEFINER SQL function that is
-- never inlined, runs once or twice per gift for every worker in the
-- database not marked do-not-publish. On the seed's nine workers, none so
-- marked, 1,001 gifts made 18,018 calls (16,016 when one of the nine is
-- marked), 11 to 22 seconds on a loaded host, past the authenticated role's
-- 8 s statement_timeout (SQLSTATE 57014). With more workers the plan looks
-- names up per gift rather than per worker, so the work still grows with the
-- gifts: 10,000 gifts, a third to one of 50 funds and a third to one of 50
-- workers, made 5,001 calls and took 9.3 s.
--
-- This replaces the body only. The signature, result columns, owner, grant
-- and marks (STABLE, PARALLEL UNSAFE, SECURITY DEFINER, search_path = '') are
-- develop's. Every input returns the same rows as develop's definition, in
-- the same order wherever a gift's (date, id) is unique; for an exact tie of
-- date and gift id neither definition defines an order (the download already
-- rejects a duplicate gift id, packages/api/src/donor-portal/annual-activity.ts).
--
-- The donor's legacy gifts and posted gifts for the year are read first, as
-- develop reads them, MATERIALIZED. Every other table is then read once, in
-- the donor's organization, for an array of the ids those gifts name
-- (id = ANY(ARRAY(...))): the posted gifts that record a legacy gift, the
-- imported_void successors, the refund entries, the posted gifts'
-- non-fee-cover lines (from the line-target view without its worker column,
-- so the view joins no fund to each line), the lines that name a worker
-- themselves, the funds, the workers and their parties. What one read needs
-- from another goes through one-row jsonb maps read by key: which legacy
-- gifts are posted, which posted gifts are voided, each posted gift's
-- refunded amount, worker names, fund names with each fund's worker, and
-- each posted gift's line designations. A line's worker is the one it names
-- when it has no fund, else its corrected fund's (the rule of
-- private.line_worker_id). So whatever row estimates the planner works from,
-- no table is read again for each gift or line, and public.worker_public_name
-- runs once per publishable worker shown. Two per-line reads stay as on
-- develop: the line-target view's own lookup of each line's corrections, and
-- private.safe_receipt_designation for a line that carries its own label.
-- The filters, the refund sum, the money expressions and the paging are
-- develop's; the filters and the refund sum are now read through the maps.
--
-- No table, index, grant or caller changes: CREATE OR REPLACE keeps the
-- function's owner and its EXECUTE grants (postgres and authenticated only).
-- Locks: the function's catalog row only; a statement already running keeps
-- the definition it started with.
--
-- Check begins
-- SELECT pg_catalog.pg_get_functiondef('public.donor_annual_activity(integer)'::regprocedure)
--          LIKE '%worker_names AS MATERIALIZED%' AS names_once;
-- Check ends
--
-- Down (restores the 20270131010000 definition), run as the migrating
-- postgres role:
-- Down begins
-- BEGIN;
-- SET LOCAL ROLE postgres;
-- SET LOCAL lock_timeout = '5s';
-- SET LOCAL statement_timeout = '30s';
--
-- CREATE OR REPLACE FUNCTION public.donor_annual_activity(p_year integer)
-- RETURNS TABLE(page_number bigint, gift_count bigint, donor_name text, donor_email text, gifts jsonb)
-- LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
-- AS $function$
--   WITH ws(chars) AS (
--     VALUES (E' \t\n\r\f\u000b\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff')
--   ), matches AS MATERIALIZED (
--     SELECT d.id, d.tenant_id,
--            coalesce(
--              nullif(pg_catalog.btrim(d.name, ws.chars),''),
--              nullif(pg_catalog.btrim(p.display_name, ws.chars),''),
--              nullif(pg_catalog.btrim(p.full_name, ws.chars),''),
--              nullif(pg_catalog.btrim(pg_catalog.concat_ws(' ',nullif(pg_catalog.btrim(p.first_name, ws.chars),''),nullif(pg_catalog.btrim(p.last_name, ws.chars),'')), ws.chars),''),
--              nullif(pg_catalog.btrim(p.email, ws.chars),''),
--              'Donor'
--            ) AS name,
--            coalesce(nullif(pg_catalog.btrim(p.email, ws.chars),''), nullif(pg_catalog.btrim(d.email, ws.chars),'')) AS email
--       FROM ws
--       CROSS JOIN public.account_links a
--       JOIN public.profiles p ON p.user_id=a.user_id
--       JOIN public.donors d ON (d.tenant_id,d.party_id)=(a.tenant_id,a.party_id)
--      WHERE a.user_id=(SELECT auth.uid())
--        AND a.tenant_id=(SELECT authz.current_tenant_id())
--        AND (SELECT authz.assignment_is('donor'))
--        AND p_year BETWEEN 2000 AND extract(year FROM CURRENT_DATE)::integer+1
--   ), owner AS (
--     SELECT * FROM matches WHERE (SELECT count(*) FROM matches)=1
--   ), worker_names AS NOT MATERIALIZED (
--     SELECT m.tenant_id, m.id, party.do_not_publish,
--            CASE WHEN NOT party.do_not_publish THEN public.worker_public_name(m) END AS name
--       FROM public.missionaries m
--       JOIN public.parties party ON (party.tenant_id,party.id)=(m.tenant_id,m.party_id)
--   ), fund_names AS NOT MATERIALIZED (
--     SELECT f.tenant_id, f.id,
--            CASE WHEN f.missionary_id IS NULL THEN f.name
--                 ELSE coalesce(nullif(w.name,''),'Project') END AS name
--       FROM public.funds f
--       LEFT JOIN worker_names w ON (w.tenant_id,w.id)=(f.tenant_id,f.missionary_id)
--   ), activity AS (
--     SELECT d.id, d.gift_date::date AS date, upper(d.currency) AS currency,
--            d.amount::bigint AS gross,
--            CASE WHEN lower(d.status)='refunded' THEN d.amount ELSE coalesce(d.refund_amount,0) END::bigint AS refunded,
--            CASE WHEN d.fund_id IS NOT NULL THEN coalesce(nullif(f.name,''),'Designated fund')
--                 WHEN d.missionary_id IS NOT NULL THEN coalesce(nullif(m.name,''),'Project')
--                 ELSE 'General fund' END AS designation,
--            'legacy'::text AS source
--       FROM owner o JOIN public.donations d ON (d.tenant_id,d.donor_id)=(o.tenant_id,o.id)
--       LEFT JOIN fund_names f ON (f.tenant_id,f.id)=(d.tenant_id,d.fund_id)
--       LEFT JOIN worker_names m ON (m.tenant_id,m.id)=(d.tenant_id,d.missionary_id)
--      WHERE d.intake_format='legacy_header'
--        AND lower(d.status) IN ('completed','succeeded','success','refunded')
--        AND d.gift_date >= pg_catalog.make_date(p_year,1,1) AND d.gift_date < pg_catalog.make_date(p_year+1,1,1)
--        AND NOT EXISTS (SELECT 1 FROM public.posted_gifts g WHERE (g.tenant_id,g.donation_id)=(d.tenant_id,d.id))
--     UNION ALL
--     SELECT coalesce(g.donation_id,g.id), g.gift_date, upper(g.currency), g.amount,
--            coalesce((SELECT -sum(e.amount_delta_cents)::bigint FROM public.posted_gift_entries e
--                       WHERE (e.tenant_id,e.posted_gift_id)=(g.tenant_id,g.id)
--                         AND e.entry_kind IN ('refund_reversal','refund_reinstatement')),0),
--            coalesce((SELECT string_agg(
--                         CASE WHEN l.missionary_id IS NULL THEN coalesce(l.designation,nullif(f.name,''),'Designated fund')
--                              WHEN m.do_not_publish IS FALSE THEN coalesce(
--                                CASE WHEN l.designation IS NOT NULL THEN
--                                  nullif(private.safe_receipt_designation(l.tenant_id,l.missionary_id,l.designation),'') END,
--                                nullif(m.name,''),'Project')
--                              ELSE 'Project' END, ', ' ORDER BY l.line_number)
--                        FROM private.posted_gift_line_targets l
--                        LEFT JOIN fund_names f ON (f.tenant_id,f.id)=(l.tenant_id,l.fund_id)
--                        LEFT JOIN worker_names m ON (m.tenant_id,m.id)=(l.tenant_id,l.missionary_id)
--                       WHERE (l.tenant_id,l.posted_gift_id)=(g.tenant_id,g.id) AND NOT l.is_fee_cover),'General fund'),
--            CASE WHEN g.recorded_outside_asym THEN 'previous_system'
--                 WHEN g.posting_kind='import' THEN 'import' ELSE 'posted' END
--       FROM owner o JOIN public.posted_gifts g ON (g.tenant_id,g.donor_id)=(o.tenant_id,o.id)
--      WHERE g.gift_date >= pg_catalog.make_date(p_year,1,1) AND g.gift_date < pg_catalog.make_date(p_year+1,1,1)
--        AND NOT EXISTS (
--          SELECT 1 FROM public.posted_gift_successors s
--           WHERE (s.tenant_id,s.posted_gift_id)=(g.tenant_id,g.id)
--             AND s.action='imported_void'
--        )
--   ), numbered AS (
--     SELECT (row_number() OVER (ORDER BY a.date,a.id)-1)/500+1 AS page,
--            count(*) OVER () AS total, a.date, a.id, to_jsonb(a) AS gift
--       FROM activity a
--   ), pages AS (
--     SELECT page, max(total) AS total, jsonb_agg(gift ORDER BY date,id) AS items
--       FROM numbered GROUP BY page
--   )
--   SELECT coalesce(p.page,1), coalesce(p.total,0), o.name, o.email, coalesce(p.items,'[]'::jsonb)
--     FROM owner o LEFT JOIN pages p ON true ORDER BY p.page;
-- $function$;
-- ALTER FUNCTION public.donor_annual_activity(integer) OWNER TO postgres;
-- REVOKE ALL ON FUNCTION public.donor_annual_activity(integer) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
-- GRANT EXECUTE ON FUNCTION public.donor_annual_activity(integer) TO authenticated;
-- COMMIT;
-- SELECT pg_catalog.pg_notify('pgrst','reload schema');
-- Down ends
-- After Down, supabase_migrations.schema_migrations still records
-- 20270150010000 as applied. While it is the newest version in the ledger
-- (docs/ops/release-job.md, "Applying it again after a rollback"), mark it
-- reverted with:
--   SUPABASE_CLI_FORCE_PINNED=1 bun run supabase -- migration repair \
--     --status reverted 20270150010000 --db-url "$DB" --yes
-- before dispatching Release again; if a later migration is already recorded,
-- leave the ledger untouched and restore the function with a forward
-- migration.
BEGIN;
SET LOCAL ROLE postgres;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE OR REPLACE FUNCTION public.donor_annual_activity(p_year integer)
RETURNS TABLE(page_number bigint, gift_count bigint, donor_name text, donor_email text, gifts jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $function$
  WITH ws(chars) AS (
    VALUES (E' \t\n\r\f\u000b\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff')
  ), matches AS MATERIALIZED (
    SELECT d.id, d.tenant_id,
           coalesce(
             nullif(pg_catalog.btrim(d.name, ws.chars),''),
             nullif(pg_catalog.btrim(p.display_name, ws.chars),''),
             nullif(pg_catalog.btrim(p.full_name, ws.chars),''),
             nullif(pg_catalog.btrim(pg_catalog.concat_ws(' ',nullif(pg_catalog.btrim(p.first_name, ws.chars),''),nullif(pg_catalog.btrim(p.last_name, ws.chars),'')), ws.chars),''),
             nullif(pg_catalog.btrim(p.email, ws.chars),''),
             'Donor'
           ) AS name,
           coalesce(nullif(pg_catalog.btrim(p.email, ws.chars),''), nullif(pg_catalog.btrim(d.email, ws.chars),'')) AS email
      FROM ws
      CROSS JOIN public.account_links a
      JOIN public.profiles p ON p.user_id=a.user_id
      JOIN public.donors d ON (d.tenant_id,d.party_id)=(a.tenant_id,a.party_id)
     WHERE a.user_id=(SELECT auth.uid())
       AND a.tenant_id=(SELECT authz.current_tenant_id())
       AND (SELECT authz.assignment_is('donor'))
       AND p_year BETWEEN 2000 AND extract(year FROM CURRENT_DATE)::integer+1
  ), owner AS (
    SELECT * FROM matches WHERE (SELECT count(*) FROM matches)=1
  ), legacy_rows AS MATERIALIZED (
    SELECT d.id, d.tenant_id, d.gift_date, d.currency, d.amount, d.status, d.refund_amount, d.fund_id, d.missionary_id
      FROM owner o JOIN public.donations d ON (d.tenant_id,d.donor_id)=(o.tenant_id,o.id)
     WHERE d.intake_format='legacy_header'
       AND lower(d.status) IN ('completed','succeeded','success','refunded')
       AND d.gift_date >= pg_catalog.make_date(p_year,1,1) AND d.gift_date < pg_catalog.make_date(p_year+1,1,1)
  ), posted_donations AS MATERIALIZED (
    -- One row: the keys are those gifts a posted gift records. Read once, in
    -- place of a search of the posted gifts for each gift.
    SELECT coalesce(jsonb_object_agg(g.donation_id::text, true),'{}') AS map
      FROM public.posted_gifts g
     WHERE g.tenant_id=(SELECT o.tenant_id FROM owner o)
       AND g.donation_id=ANY(ARRAY(SELECT d.id FROM legacy_rows d))
  ), legacy AS MATERIALIZED (
    SELECT d.id, d.tenant_id, d.gift_date, d.currency, d.amount, d.status, d.refund_amount, d.fund_id, d.missionary_id
      FROM legacy_rows d
     WHERE NOT ((SELECT m.map FROM posted_donations m) ? d.id::text)
  ), posted_rows AS MATERIALIZED (
    SELECT g.id, g.tenant_id, g.donation_id, g.gift_date, g.currency, g.amount, g.recorded_outside_asym, g.posting_kind
      FROM owner o JOIN public.posted_gifts g ON (g.tenant_id,g.donor_id)=(o.tenant_id,o.id)
     WHERE g.gift_date >= pg_catalog.make_date(p_year,1,1) AND g.gift_date < pg_catalog.make_date(p_year+1,1,1)
  ), voided AS MATERIALIZED (
    -- One row: the keys are those posted gifts an imported_void successor
    -- voids.
    SELECT coalesce(jsonb_object_agg(s.posted_gift_id::text, true),'{}') AS map
      FROM public.posted_gift_successors s
     WHERE s.tenant_id=(SELECT o.tenant_id FROM owner o)
       AND s.posted_gift_id=ANY(ARRAY(SELECT g.id FROM posted_rows g))
       AND s.action='imported_void'
  ), posted AS MATERIALIZED (
    SELECT g.id, g.tenant_id, g.donation_id, g.gift_date, g.currency, g.amount, g.recorded_outside_asym, g.posting_kind
      FROM posted_rows g
     WHERE NOT ((SELECT v.map FROM voided v) ? g.id::text)
  ), refunds AS MATERIALIZED (
    -- One row: a map from posted gift id to the refunded amount, the same sum
    -- of refund entries as before, taken in one read of the entries.
    SELECT coalesce(jsonb_object_agg(x.posted_gift_id::text, x.refunded),'{}') AS map
      FROM (
        SELECT e.posted_gift_id, -sum(e.amount_delta_cents)::bigint AS refunded
          FROM public.posted_gift_entries e
         WHERE e.tenant_id=(SELECT o.tenant_id FROM owner o)
           AND e.posted_gift_id=ANY(ARRAY(SELECT g.id FROM posted g))
           AND e.entry_kind IN ('refund_reversal','refund_reinstatement')
         GROUP BY e.posted_gift_id
      ) x
  ), lines AS MATERIALIZED (
    -- The line-target view without its worker column, so the view joins no
    -- fund to each line.
    SELECT l.tenant_id, l.posted_gift_id, l.id, l.line_number, l.fund_id, l.designation
      FROM private.posted_gift_line_targets l
     WHERE l.tenant_id=(SELECT o.tenant_id FROM owner o)
       AND l.posted_gift_id=ANY(ARRAY(SELECT g.id FROM posted g))
       AND NOT l.is_fee_cover
  ), line_workers AS MATERIALIZED (
    -- One row: a map from line id to the worker a line names itself. A line
    -- names a worker or a fund, never both (the table's target check).
    SELECT coalesce(jsonb_object_agg(r.id::text, r.missionary_id),'{}') AS map
      FROM public.posted_gift_lines r
     WHERE r.tenant_id=(SELECT o.tenant_id FROM owner o)
       AND r.posted_gift_id=ANY(ARRAY(SELECT g.id FROM posted g))
       AND r.missionary_id IS NOT NULL
  ), fund_rows AS MATERIALIZED (
    SELECT f.id, f.missionary_id, f.name
      FROM public.funds f
     WHERE f.tenant_id=(SELECT o.tenant_id FROM owner o)
       AND f.id=ANY(ARRAY(SELECT x.fund_id FROM legacy x WHERE x.fund_id IS NOT NULL
                          UNION SELECT x.fund_id FROM lines x WHERE x.fund_id IS NOT NULL))
  ), worker_rows AS MATERIALIZED (
    -- The workers the gifts name, the workers lines without a fund name, and
    -- the workers of the funds.
    SELECT m
      FROM public.missionaries m
     WHERE m.tenant_id=(SELECT o.tenant_id FROM owner o)
       AND m.id=ANY(ARRAY(SELECT x.missionary_id FROM legacy x WHERE x.missionary_id IS NOT NULL
                          UNION SELECT ((SELECT w.map FROM line_workers w) ->> x.id::text)::uuid FROM lines x WHERE x.fund_id IS NULL
                          UNION SELECT x.missionary_id FROM fund_rows x WHERE x.missionary_id IS NOT NULL))
  ), publishable AS MATERIALIZED (
    -- One row: a map from party id to whether it may be published.
    SELECT coalesce(jsonb_object_agg(pt.id::text, NOT pt.do_not_publish),'{}') AS map
      FROM public.parties pt
     WHERE pt.tenant_id=(SELECT o.tenant_id FROM owner o)
       AND pt.id=ANY(ARRAY(SELECT (w.m).party_id FROM worker_rows w))
  ), worker_names AS MATERIALIZED (
    -- One row: a map from worker id to public name ('' when it has none) for
    -- each publishable worker the statement names. A worker marked
    -- do-not-publish is absent from the map and its name never runs.
    SELECT coalesce(jsonb_object_agg((w.m).id::text, coalesce(public.worker_public_name(w.m),'')),'{}') AS map
      FROM worker_rows w
     WHERE ((SELECT p.map FROM publishable p) -> (w.m).party_id::text)='true'::jsonb
  ), fund_names AS MATERIALIZED (
    -- One row: a map from fund id to the name a gift to that fund shows and
    -- the fund's worker.
    SELECT coalesce(jsonb_object_agg(f.id::text, jsonb_build_object(
             'name', CASE WHEN f.missionary_id IS NULL THEN f.name
                          ELSE coalesce(nullif((SELECT w.map FROM worker_names w) ->> f.missionary_id::text,''),'Project') END,
             'worker', f.missionary_id)),'{}') AS map
      FROM fund_rows f
  ), line_designations AS MATERIALIZED (
    -- One row: a map from posted gift id to its lines' designations. A line's
    -- worker is the one it names when it has no fund, else its (corrected)
    -- fund's: private.line_worker_id's rule.
    SELECT coalesce(jsonb_object_agg(x.posted_gift_id::text, x.designation),'{}') AS map
      FROM (
        SELECT l.posted_gift_id,
               string_agg(
                 CASE WHEN l.missionary_id IS NULL THEN coalesce(l.designation,nullif((SELECT f.map FROM fund_names f) -> l.fund_id::text ->> 'name',''),'Designated fund')
                      WHEN (SELECT w.map FROM worker_names w) ->> l.missionary_id::text IS NOT NULL THEN coalesce(
                        CASE WHEN l.designation IS NOT NULL THEN
                          nullif(private.safe_receipt_designation(l.tenant_id,l.missionary_id,l.designation),'') END,
                        nullif((SELECT w.map FROM worker_names w) ->> l.missionary_id::text,''),'Project')
                      ELSE 'Project' END, ', ' ORDER BY l.line_number) AS designation
          FROM (SELECT x.tenant_id, x.posted_gift_id, x.line_number, x.fund_id, x.designation,
                       CASE WHEN x.fund_id IS NULL THEN ((SELECT w.map FROM line_workers w) ->> x.id::text)::uuid
                            ELSE ((SELECT f.map FROM fund_names f) -> x.fund_id::text ->> 'worker')::uuid END AS missionary_id
                  FROM lines x) l
         GROUP BY l.tenant_id, l.posted_gift_id
      ) x
  ), activity AS (
    SELECT d.id, d.gift_date::date AS date, upper(d.currency) AS currency,
           d.amount::bigint AS gross,
           CASE WHEN lower(d.status)='refunded' THEN d.amount ELSE coalesce(d.refund_amount,0) END::bigint AS refunded,
           CASE WHEN d.fund_id IS NOT NULL THEN coalesce(nullif((SELECT f.map FROM fund_names f) -> d.fund_id::text ->> 'name',''),'Designated fund')
                WHEN d.missionary_id IS NOT NULL THEN coalesce(nullif((SELECT w.map FROM worker_names w) ->> d.missionary_id::text,''),'Project')
                ELSE 'General fund' END AS designation,
           'legacy'::text AS source
      FROM legacy d
    UNION ALL
    SELECT coalesce(g.donation_id,g.id), g.gift_date, upper(g.currency), g.amount,
           coalesce(((SELECT r.map FROM refunds r) ->> g.id::text)::bigint,0),
           coalesce((SELECT n.map FROM line_designations n) ->> g.id::text,'General fund'),
           CASE WHEN g.recorded_outside_asym THEN 'previous_system'
                WHEN g.posting_kind='import' THEN 'import' ELSE 'posted' END
      FROM posted g
  ), numbered AS (
    SELECT (row_number() OVER (ORDER BY a.date,a.id)-1)/500+1 AS page,
           count(*) OVER () AS total, a.date, a.id, to_jsonb(a) AS gift
      FROM activity a
  ), pages AS (
    SELECT page, max(total) AS total, jsonb_agg(gift ORDER BY date,id) AS items
      FROM numbered GROUP BY page
  )
  SELECT coalesce(p.page,1), coalesce(p.total,0), o.name, o.email, coalesce(p.items,'[]'::jsonb)
    FROM owner o LEFT JOIN pages p ON true ORDER BY p.page;
$function$;
ALTER FUNCTION public.donor_annual_activity(integer) OWNER TO postgres;
COMMIT;
SELECT pg_catalog.pg_notify('pgrst','reload schema');
