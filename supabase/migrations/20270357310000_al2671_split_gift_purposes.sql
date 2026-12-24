-- AL-2671 / FR-139: the donor's own readers say how much of a split gift was
-- given for each purpose.
--
-- The donor portal showed a gift split over two purposes as the whole amount
-- for the first. Its two readers did not carry what a true answer needs: the
-- gift page gives each line's amount after refunds only, and the yearly
-- activity gives the names of the lines without any amount.
--
-- "Given" is a line's posted amount with its corrections, voids and write-offs,
-- before refunds and disputes. That is what the portal and the yearly activity
-- already show as the original amount of a whole gift. An older entry that
-- names no line belongs to no purpose, so the lines then do not add up to the
-- gift, and the callers show the names without amounts.
--
-- Replaced in place, with the same signature, result columns, owner, grants,
-- security, volatility and search path:
-- 1. public.donor_portal_gift_page adds two keys to each entry of posted_lines:
--    given_amount_cents, and fee_cover_given_cents (the gift's fee cover, the
--    same on every line, as fee_cover_amount_cents is).
--    public.donor_own_gift_page passes them on and does not change.
-- 2. public.donor_annual_activity adds two keys to a gift that has money for
--    more than one purpose, and to no other gift: purposes, a list of name and
--    gross in line order, and fee_cover. The names are the ones designation
--    already joins, by the same rule. designation leaves out a line that a
--    correction brought to zero while another line has money.
--
-- Who may read what does not change: the same donor, the same gifts, the same
-- names. The running release ignores keys it does not know.
--
-- Locks: metadata only, on two functions. No table is locked and no row is
-- read or written.
--
-- Recovery. This file runs in one transaction and can run twice: the second run
-- replaces the two functions with the same definitions. The check is true only
-- once this file has committed. Then follow docs/ops/release-job.md, "If the
-- migration committed but its ledger row is missing".
-- Check begins
-- SELECT pg_catalog.strpos(pg_catalog.pg_get_functiondef(
--          'public.donor_portal_gift_page(uuid,uuid,uuid,text,integer)'::regprocedure),
--          'fee_cover_given_cents') > 0
--    AND pg_catalog.strpos(pg_catalog.pg_get_functiondef(
--          'public.donor_annual_activity(integer)'::regprocedure),
--          'line_corrections') > 0
--     AS committed;
-- Check ends
-- Version: 20270357310000.
--
-- Grants: docs/security/function-execute-grants/al-2671-split-gift-purposes.md.
-- Down: rollback_20270357310000_al2671_split_gift_purposes.sql.

BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.donor_portal_gift_page(p_tenant_id uuid, p_donor_id uuid, p_login_id uuid, p_after text, p_limit integer)
 RETURNS TABLE(gift_key text, donation jsonb, posted_lines jsonb, intakes_complete boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  WITH viewer AS (
    SELECT l.tenant_id,p_donor_id AS donor_id
    FROM public.account_links l
    JOIN public.donors d ON d.tenant_id=l.tenant_id AND d.party_id=l.party_id
    WHERE l.tenant_id=p_tenant_id AND l.user_id=p_login_id
    GROUP BY l.tenant_id HAVING count(*)=1 AND bool_and(d.id=p_donor_id)
  ), visible AS NOT MATERIALIZED (
    SELECT d.id,d.gift_date,d.status,d.intake_format
    FROM viewer v JOIN public.donations d ON d.tenant_id=v.tenant_id
    WHERE (d.donor_id=v.donor_id OR (d.donor_id IS NULL AND (
      EXISTS (SELECT 1 FROM public.staged_gifts s WHERE s.tenant_id=v.tenant_id
        AND s.donation_id=d.id AND s.donor_id=v.donor_id)
      OR (d.id IN (SELECT public.actor_gifts_without_donor(p_tenant_id,p_login_id))
        AND NOT EXISTS (SELECT 1 FROM public.staged_gifts s WHERE s.tenant_id=v.tenant_id
          AND s.donation_id=d.id AND s.donor_id IS NOT NULL AND s.donor_id<>v.donor_id)))))
      AND NOT EXISTS (SELECT 1 FROM public.staged_gift_holds h WHERE h.tenant_id=v.tenant_id
        AND h.donation_id=d.id AND h.resolved_at IS NULL AND h.reason IN ('name_mismatch','possible_duplicate'))
      AND NOT EXISTS (SELECT 1 FROM public.posted_gifts g WHERE g.tenant_id=v.tenant_id
        AND g.donation_id=d.id AND g.donor_id IS DISTINCT FROM v.donor_id)
  ), candidates AS MATERIALIZED (
    SELECT id,gift_date FROM visible
    WHERE intake_format='legacy_header' OR status IN ('processing','completed','failed','refunded')
    ORDER BY gift_date DESC,id LIMIT 251
  ), recent AS (
    SELECT * FROM candidates ORDER BY gift_date DESC,id LIMIT 250
  ), posted AS (
    SELECT g.id,g.donation_id FROM viewer v
    JOIN public.posted_gifts g ON g.tenant_id=v.tenant_id AND g.donor_id=v.donor_id
    WHERE g.donation_id IS NULL OR EXISTS (SELECT 1 FROM visible d WHERE d.id=g.donation_id)
  ), gift_keys AS (
    SELECT CASE WHEN coalesce(r.id,g.donation_id) IS NULL THEN 'p:'||g.id
                ELSE 'i:'||coalesce(r.id,g.donation_id) END AS key,
           r.id AS header_id,g.id AS posted_id,coalesce(r.id,g.donation_id) AS intake_id
    FROM recent r FULL JOIN posted g ON g.donation_id=r.id
  ), page AS MATERIALIZED (
    SELECT * FROM gift_keys WHERE key COLLATE "C" > p_after COLLATE "C"
    ORDER BY key COLLATE "C" LIMIT greatest(0,least(p_limit,100))
  ), balances AS MATERIALIZED (
    SELECT p.posted_id,st.is_void,
      CASE WHEN st.is_void THEN 0 ELSE private.refund_fee_balance(g.tenant_id,g.id) END AS fee_cover_amount_cents,
      coalesce((SELECT sum(c.amount_cents) FROM public.gift_disputes c
        WHERE c.tenant_id=g.tenant_id AND c.donation_id=g.donation_id AND c.loss_posted AND c.status='lost'),0)::bigint AS reversed_amount_cents
    FROM page p JOIN public.posted_gifts g ON g.tenant_id=p_tenant_id AND g.id=p.posted_id
    CROSS JOIN LATERAL (SELECT s.is_void FROM private.posted_gift_revision_state s
      WHERE s.tenant_id=g.tenant_id AND s.posted_gift_id=g.id LIMIT 1) st
  ), effective_lines AS MATERIALIZED (
    SELECT current_line.* FROM balances bal
    CROSS JOIN LATERAL (SELECT l.* FROM private.posted_gift_current_lines l
      WHERE l.tenant_id=p_tenant_id AND l.posted_gift_id=bal.posted_id OFFSET 0) current_line
  ), posted_labels AS MATERIALIZED (
    SELECT l.tenant_id,l.posted_gift_id,l.id,l.line_number,l.fund_id,l.missionary_id,l.is_fee_cover,l.amount,
      CASE WHEN coalesce(l.missionary_id,f.missionary_id) IS NULL THEN coalesce(l.designation,f.name)
           ELSE private.donor_worker_designation(l.tenant_id,coalesce(l.missionary_id,f.missionary_id),l.designation) END AS label
    FROM balances bal CROSS JOIN LATERAL (SELECT t.* FROM private.posted_gift_line_targets t
      WHERE t.tenant_id=p_tenant_id AND t.posted_gift_id=bal.posted_id OFFSET 0) l
    LEFT JOIN public.funds f ON (f.tenant_id,f.id)=(l.tenant_id,l.fund_id)
  ), given_lines AS MATERIALIZED (
    SELECT l.posted_gift_id,l.id,l.is_fee_cover,greatest(0,l.amount+coalesce((
      SELECT sum(e.amount_delta_cents) FROM public.posted_gift_entries e
      WHERE e.tenant_id=l.tenant_id AND e.posted_gift_id=l.posted_gift_id AND e.posted_gift_line_id=l.id
        AND e.entry_kind NOT IN ('refund_reversal','refund_reinstatement','dispute_reversal','dispute_reinstatement')),0))::bigint AS cents
    FROM posted_labels l
  ), detail_lines AS (
    SELECT l.donation_id,l.line_number,l.fund_id,safe.label AS fund_name,l.missionary_id,
      CASE WHEN l.missionary_id IS NOT NULL THEN safe.label END AS worker_public_name,l.is_fee_cover,l.amount
    FROM public.line_based_gift_lines(p_tenant_id,ARRAY(
      SELECT p.header_id FROM page p JOIN public.donations d ON d.tenant_id=p_tenant_id
      AND d.id=p.header_id WHERE p.posted_id IS NULL AND d.intake_format='line_based')) l
    LEFT JOIN public.funds f ON f.tenant_id=p_tenant_id AND f.id=l.fund_id
    CROSS JOIN LATERAL (SELECT CASE WHEN l.missionary_id IS NOT NULL THEN private.donor_worker_designation(p_tenant_id,l.missionary_id,NULL)
      ELSE public.donor_fund_label(f) END AS label) safe
    UNION ALL
    SELECT p.header_id,l.line_number,l.fund_id,l.label,l.missionary_id,
      CASE WHEN l.missionary_id IS NOT NULL THEN l.label END,l.is_fee_cover,
      CASE WHEN bal.is_void THEN 0::bigint WHEN l.is_fee_cover THEN greatest(0,l.amount+coalesce((
        SELECT sum(e.amount_delta_cents) FROM public.posted_gift_entries e
        WHERE e.tenant_id=l.tenant_id AND e.posted_gift_line_id=l.id),0))::bigint
        ELSE eff.effective_amount_cents END
    FROM posted_labels l JOIN page p ON p.posted_id=l.posted_gift_id
    JOIN public.donations d ON d.tenant_id=p_tenant_id AND d.id=p.header_id AND d.intake_format='line_based'
    JOIN balances bal ON bal.posted_id=l.posted_gift_id
    LEFT JOIN effective_lines eff ON eff.posted_gift_line_id=l.id
  ), details AS (
    SELECT l.donation_id,jsonb_agg(to_jsonb(l) ORDER BY l.line_number) AS lines
    FROM detail_lines l GROUP BY l.donation_id
  ), financial AS (
    SELECT g.id AS posted_gift_id,jsonb_agg(jsonb_build_object(
      'posted_gift_id',g.id,'tenant_id',g.tenant_id,'donation_id',g.donation_id,'donor_id',g.donor_id,
      'legal_entity_id',l.legal_entity_id,'gift_date',l.gift_date,'posted_at',g.posted_at,'currency',l.currency,
      'recorded_outside_asym',l.recorded_outside_asym,'is_anonymous',l.is_anonymous,
      'effective_amount_cents',l.effective_amount_cents,'fee_cover_amount_cents',bal.fee_cover_amount_cents,
      'reversed_amount_cents',bal.reversed_amount_cents,'refundedAmountCents',coalesce(d.refund_amount,0),
      'given_amount_cents',given.cents,'fee_cover_given_cents',coalesce(given_fee.cents,0),
      'fund_id',l.fund_id,'fund_name',pl.label,'missionary_id',l.missionary_id,
      'worker_public_name',CASE WHEN l.missionary_id IS NOT NULL THEN pl.label END)
      ORDER BY l.line_number) AS lines
    FROM effective_lines l JOIN public.posted_gifts g ON g.tenant_id=l.tenant_id AND g.id=l.posted_gift_id
    JOIN balances bal ON bal.posted_id=g.id
    JOIN posted_labels pl ON (pl.tenant_id,pl.id)=(l.tenant_id,l.posted_gift_line_id)
    JOIN given_lines given ON given.id=l.posted_gift_line_id
    LEFT JOIN given_lines given_fee ON given_fee.posted_gift_id=g.id AND given_fee.is_fee_cover
    LEFT JOIN public.donations d ON (d.tenant_id,d.id)=(g.tenant_id,g.donation_id)
    GROUP BY g.id
  )
  SELECT p.key,CASE WHEN d.id IS NOT NULL THEN jsonb_build_object(
    'id',d.id,'amount',d.amount,'refund_amount',d.refund_amount,'currency',d.currency,'status',d.status,
    'donation_type',d.donation_type,'payment_method',d.payment_method,'is_recurring',d.is_recurring,
    'recurring_interval',d.recurring_interval,'gift_date',d.gift_date,'created_at',d.created_at,
    'completed_at',d.completed_at,'processed_at',d.processed_at,'intake_format',d.intake_format,
    'stripe_payment_intent_id',d.stripe_payment_intent_id,'stripe_charge_id',d.stripe_charge_id,
    'fund',CASE WHEN f.id IS NOT NULL THEN jsonb_build_object('id',f.id,'name',CASE WHEN d.missionary_id IS NOT NULL THEN private.donor_worker_designation(d.tenant_id,d.missionary_id,NULL) ELSE public.donor_fund_label(f) END) END,
    'missionary',CASE WHEN m.id IS NOT NULL THEN jsonb_build_object('id',m.id,'worker_public_name',public.donor_worker_label(m),
      'worker_public_profile',public.worker_public_profile(m)) END,
    'lines',coalesce(dt.lines,'[]'),'staged_gift',CASE WHEN s.id IS NOT NULL THEN jsonb_build_object('status',s.status) END)
    END,coalesce(fin.lines,'[]'),(SELECT count(*)<=250 FROM candidates)
  FROM page p
  LEFT JOIN public.donations d ON d.tenant_id=p_tenant_id AND d.id=p.header_id
  LEFT JOIN public.funds f ON f.tenant_id=d.tenant_id AND f.id=d.fund_id
  LEFT JOIN public.missionaries m ON m.tenant_id=d.tenant_id AND m.id=d.missionary_id
  LEFT JOIN public.staged_gifts s ON s.tenant_id=d.tenant_id AND s.donation_id=d.id
  LEFT JOIN details dt ON dt.donation_id=d.id
  LEFT JOIN financial fin ON fin.posted_gift_id=p.posted_id
  ORDER BY p.key COLLATE "C"
$function$;

CREATE OR REPLACE FUNCTION public.donor_annual_activity(p_year integer)
 RETURNS TABLE(page_number bigint, gift_count bigint, donor_name text, donor_email text, gifts jsonb)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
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
             nullif(pg_catalog.btrim(login.email, ws.chars),''),
             'Donor'
           ) AS name,
           coalesce(nullif(pg_catalog.btrim(login.email, ws.chars),''), nullif(pg_catalog.btrim(d.email, ws.chars),'')) AS email
      FROM ws
      CROSS JOIN public.account_links a
      JOIN public.profiles p ON p.user_id=a.user_id
      JOIN public.donors d ON (d.tenant_id,d.party_id)=(a.tenant_id,a.party_id)
      CROSS JOIN LATERAL (SELECT private.login_current_email(a.user_id) AS email) login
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
  ), entry_sums AS MATERIALIZED (
    SELECT e.posted_gift_id, e.posted_gift_line_id,
           coalesce(sum(e.amount_delta_cents) FILTER (
             WHERE e.entry_kind IN ('correction_delta','void','write_off')), 0) AS correction,
           coalesce(-sum(e.amount_delta_cents) FILTER (
             WHERE e.entry_kind IN ('refund_reversal','refund_reinstatement',
                                    'dispute_reversal','dispute_reinstatement')), 0) AS reversed
      FROM public.posted_gift_entries e
     WHERE e.tenant_id=(SELECT o.tenant_id FROM owner o)
       AND e.posted_gift_id=ANY(ARRAY(SELECT g.id FROM posted g))
     GROUP BY e.posted_gift_id, e.posted_gift_line_id
  ), adjustments AS MATERIALIZED (
    -- One row: a map from posted gift id to its net correction delta (voids
    -- and write-offs with it, because that money was never given) and reversed
    -- amount (refunds and disputes, net of reinstatements), taken in one read
    -- of the entries.
    SELECT coalesce(jsonb_object_agg(x.posted_gift_id::text, jsonb_build_object(
             'correction', x.correction,
             'reversed', x.reversed)),'{}') AS map
      FROM (
        SELECT e.posted_gift_id,
               sum(e.correction)::bigint AS correction,
               sum(e.reversed)::bigint AS reversed
          FROM entry_sums e
         GROUP BY e.posted_gift_id
      ) x
  ), line_corrections AS MATERIALIZED (
    SELECT coalesce(jsonb_object_agg(e.posted_gift_line_id::text, e.correction),'{}') AS map
      FROM entry_sums e
     WHERE e.posted_gift_line_id IS NOT NULL AND e.correction<>0
  ), lines AS MATERIALIZED (
    -- The line-target view without its worker column, so the view joins no
    -- fund to each line.
    SELECT l.tenant_id, l.posted_gift_id, l.id, l.line_number, l.fund_id, l.designation, l.is_fee_cover,
           greatest(0, l.amount + coalesce(((SELECT c.map FROM line_corrections c) ->> l.id::text)::bigint, 0))::bigint AS gross
      FROM private.posted_gift_line_targets l
     WHERE l.tenant_id=(SELECT o.tenant_id FROM owner o)
       AND l.posted_gift_id=ANY(ARRAY(SELECT g.id FROM posted g))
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
    -- Legacy gifts and posted lines name a worker directly only without a
    -- fund. A fund's own worker still enters through fund_rows.
    SELECT m
      FROM public.missionaries m
     WHERE m.tenant_id=(SELECT o.tenant_id FROM owner o)
       AND m.id=ANY(ARRAY(SELECT x.missionary_id FROM legacy x WHERE x.fund_id IS NULL AND x.missionary_id IS NOT NULL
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
    SELECT coalesce(jsonb_object_agg(x.posted_gift_id::text, jsonb_build_object(
             'designation', x.designation,
             'split', x.split)),'{}') AS map
      FROM (
        SELECT n.posted_gift_id,
               coalesce(string_agg(n.name, ', ' ORDER BY n.line_number) FILTER (WHERE NOT n.is_fee_cover AND n.gross>0),
                        string_agg(n.name, ', ' ORDER BY n.line_number) FILTER (WHERE NOT n.is_fee_cover)) AS designation,
               CASE WHEN count(DISTINCT ROW(coalesce(n.missionary_id,n.fund_id), n.name)) FILTER (WHERE NOT n.is_fee_cover AND n.gross>0)>1
                    THEN jsonb_build_object(
                      'purposes', jsonb_agg(jsonb_build_object('name', n.name, 'gross', n.gross) ORDER BY n.line_number)
                        FILTER (WHERE NOT n.is_fee_cover AND n.gross>0),
                      'fee_cover', coalesce(sum(n.gross) FILTER (WHERE n.is_fee_cover), 0)) END AS split
          FROM (
            SELECT l.posted_gift_id, l.line_number, l.fund_id, l.missionary_id, l.is_fee_cover, l.gross,
                   CASE WHEN l.missionary_id IS NULL THEN coalesce(l.designation,nullif((SELECT f.map FROM fund_names f) -> l.fund_id::text ->> 'name',''),'Designated fund')
                        WHEN (SELECT w.map FROM worker_names w) ->> l.missionary_id::text IS NOT NULL THEN coalesce(
                          CASE WHEN l.designation IS NOT NULL THEN
                            nullif(private.safe_receipt_designation(l.tenant_id,l.missionary_id,l.designation),'') END,
                          nullif((SELECT w.map FROM worker_names w) ->> l.missionary_id::text,''),'Project')
                        ELSE 'Project' END AS name
              FROM (SELECT x.tenant_id, x.posted_gift_id, x.line_number, x.fund_id, x.designation, x.is_fee_cover, x.gross,
                           CASE WHEN x.fund_id IS NULL THEN ((SELECT w.map FROM line_workers w) ->> x.id::text)::uuid
                                ELSE ((SELECT f.map FROM fund_names f) -> x.fund_id::text ->> 'worker')::uuid END AS missionary_id
                      FROM lines x) l
          ) n
         GROUP BY n.posted_gift_id
      ) x
  ), posted_adjusted AS (
    SELECT g.id, g.donation_id, g.gift_date, g.currency, g.recorded_outside_asym, g.posting_kind,
           greatest(0::bigint, g.amount + coalesce(((SELECT a.map FROM adjustments a) -> g.id::text ->> 'correction')::bigint, 0::bigint)) AS gross,
           coalesce(((SELECT a.map FROM adjustments a) -> g.id::text ->> 'reversed')::bigint, 0::bigint) AS reversed
      FROM posted g
  ), activity AS (
    SELECT d.id, d.gift_date::date AS date, upper(d.currency) AS currency,
           d.amount::bigint AS gross,
           CASE WHEN lower(d.status)='refunded' THEN d.amount ELSE coalesce(d.refund_amount,0) END::bigint AS refunded,
           CASE WHEN d.fund_id IS NOT NULL THEN coalesce(nullif((SELECT f.map FROM fund_names f) -> d.fund_id::text ->> 'name',''),'Designated fund')
                WHEN d.missionary_id IS NOT NULL THEN coalesce(nullif((SELECT w.map FROM worker_names w) ->> d.missionary_id::text,''),'Project')
                ELSE 'General fund' END AS designation,
           'legacy'::text AS source,
           NULL::jsonb AS split
      FROM legacy d
    UNION ALL
    SELECT coalesce(g.donation_id,g.id), g.gift_date, upper(g.currency),
           g.gross,
           least(g.gross, greatest(0::bigint, g.reversed)),
           coalesce((SELECT n.map FROM line_designations n) -> g.id::text ->> 'designation','General fund'),
           CASE WHEN g.recorded_outside_asym THEN 'previous_system'
                WHEN g.posting_kind='import' THEN 'import' ELSE 'posted' END,
           nullif((SELECT n.map FROM line_designations n) -> g.id::text -> 'split','null'::jsonb)
      FROM posted_adjusted g
  ), numbered AS (
    SELECT (row_number() OVER (ORDER BY a.date,a.id)-1)/500+1 AS page,
           count(*) OVER () AS total, a.date, a.id, to_jsonb(a) - 'split' || coalesce(a.split,'{}') AS gift
      FROM activity a
  ), pages AS (
    SELECT page, max(total) AS total, jsonb_agg(gift ORDER BY date,id) AS items
      FROM numbered GROUP BY page
  )
  SELECT coalesce(p.page,1), coalesce(p.total,0), o.name, o.email, coalesce(p.items,'[]'::jsonb)
    FROM owner o LEFT JOIN pages p ON true ORDER BY p.page;
$function$;

COMMIT;
