-- Trim whitespace on donor name and fall through on blank profile email in
-- public.donor_annual_activity(integer) to match buildDonorPortalSnapshot.
-- No table, schema, or execute-grant change; only the reader's name and email
-- expressions change.
-- Down (restore the P7 body from 20270119010000_wp8b_3_p7_annual_export.sql),
-- run as the migrating postgres role:
-- BEGIN;
-- SET LOCAL ROLE postgres;
-- SET LOCAL lock_timeout = '5s';
-- SET LOCAL statement_timeout = '30s';
-- CREATE OR REPLACE FUNCTION public.donor_annual_activity(p_year integer)
-- RETURNS TABLE(page_number bigint, gift_count bigint, donor_name text, donor_email text, gifts jsonb)
-- LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
-- AS $function$
--   WITH matches AS MATERIALIZED (
--     SELECT d.id, d.tenant_id,
--            coalesce(nullif(d.name,''), nullif(p.display_name,''), nullif(p.full_name,''),
--                     nullif(pg_catalog.concat_ws(' ',p.first_name,p.last_name),''), p.email, 'Donor') AS name,
--            coalesce(p.email,d.email) AS email
--       FROM public.account_links a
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
-- After Down, supabase_migrations.schema_migrations still records 20270131010000
-- as applied. Keep releases paused until either: (a) while 20270131010000 is the
-- newest version in the ledger (docs/ops/release-job.md, "Applying it again after
-- a rollback", lines 1242-1287), mark it reverted with:
--   SUPABASE_CLI_FORCE_PINNED=1 bun run supabase -- migration repair \
--     --status reverted 20270131010000 --db-url "$DB" --yes
-- before dispatching Release again; or (b) if a later migration is already
-- recorded, leave the ledger untouched and restore the function via a forward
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
  ), worker_names AS NOT MATERIALIZED (
    SELECT m.tenant_id, m.id, party.do_not_publish,
           CASE WHEN NOT party.do_not_publish THEN public.worker_public_name(m) END AS name
      FROM public.missionaries m
      JOIN public.parties party ON (party.tenant_id,party.id)=(m.tenant_id,m.party_id)
  ), fund_names AS NOT MATERIALIZED (
    SELECT f.tenant_id, f.id,
           CASE WHEN f.missionary_id IS NULL THEN f.name
                ELSE coalesce(nullif(w.name,''),'Project') END AS name
      FROM public.funds f
      LEFT JOIN worker_names w ON (w.tenant_id,w.id)=(f.tenant_id,f.missionary_id)
  ), activity AS (
    SELECT d.id, d.gift_date::date AS date, upper(d.currency) AS currency,
           d.amount::bigint AS gross,
           CASE WHEN lower(d.status)='refunded' THEN d.amount ELSE coalesce(d.refund_amount,0) END::bigint AS refunded,
           CASE WHEN d.fund_id IS NOT NULL THEN coalesce(nullif(f.name,''),'Designated fund')
                WHEN d.missionary_id IS NOT NULL THEN coalesce(nullif(m.name,''),'Project')
                ELSE 'General fund' END AS designation,
           'legacy'::text AS source
      FROM owner o JOIN public.donations d ON (d.tenant_id,d.donor_id)=(o.tenant_id,o.id)
      LEFT JOIN fund_names f ON (f.tenant_id,f.id)=(d.tenant_id,d.fund_id)
      LEFT JOIN worker_names m ON (m.tenant_id,m.id)=(d.tenant_id,d.missionary_id)
     WHERE d.intake_format='legacy_header'
       AND lower(d.status) IN ('completed','succeeded','success','refunded')
       AND d.gift_date >= pg_catalog.make_date(p_year,1,1) AND d.gift_date < pg_catalog.make_date(p_year+1,1,1)
       AND NOT EXISTS (SELECT 1 FROM public.posted_gifts g WHERE (g.tenant_id,g.donation_id)=(d.tenant_id,d.id))
    UNION ALL
    SELECT coalesce(g.donation_id,g.id), g.gift_date, upper(g.currency), g.amount,
           coalesce((SELECT -sum(e.amount_delta_cents)::bigint FROM public.posted_gift_entries e
                      WHERE (e.tenant_id,e.posted_gift_id)=(g.tenant_id,g.id)
                        AND e.entry_kind IN ('refund_reversal','refund_reinstatement')),0),
           coalesce((SELECT string_agg(
                        CASE WHEN l.missionary_id IS NULL THEN coalesce(l.designation,nullif(f.name,''),'Designated fund')
                             WHEN m.do_not_publish IS FALSE THEN coalesce(
                               CASE WHEN l.designation IS NOT NULL THEN
                                 nullif(private.safe_receipt_designation(l.tenant_id,l.missionary_id,l.designation),'') END,
                               nullif(m.name,''),'Project')
                             ELSE 'Project' END, ', ' ORDER BY l.line_number)
                       FROM private.posted_gift_line_targets l
                       LEFT JOIN fund_names f ON (f.tenant_id,f.id)=(l.tenant_id,l.fund_id)
                       LEFT JOIN worker_names m ON (m.tenant_id,m.id)=(l.tenant_id,l.missionary_id)
                      WHERE (l.tenant_id,l.posted_gift_id)=(g.tenant_id,g.id) AND NOT l.is_fee_cover),'General fund'),
           CASE WHEN g.recorded_outside_asym THEN 'previous_system'
                WHEN g.posting_kind='import' THEN 'import' ELSE 'posted' END
      FROM owner o JOIN public.posted_gifts g ON (g.tenant_id,g.donor_id)=(o.tenant_id,o.id)
     WHERE g.gift_date >= pg_catalog.make_date(p_year,1,1) AND g.gift_date < pg_catalog.make_date(p_year+1,1,1)
       AND NOT EXISTS (
         SELECT 1 FROM public.posted_gift_successors s
          WHERE (s.tenant_id,s.posted_gift_id)=(g.tenant_id,g.id)
            AND s.action='imported_void'
       )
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
REVOKE ALL ON FUNCTION public.donor_annual_activity(integer) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.donor_annual_activity(integer) TO authenticated;
COMMIT;
SELECT pg_catalog.pg_notify('pgrst','reload schema');
