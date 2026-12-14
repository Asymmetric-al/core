-- EXPAND-EXCEPTION: The revokes restate existing exclusions. PUBLIC, anon, authenticated and service_role lack EXECUTE on the replay and refundable helpers and read access to the private view, and authenticated lacks EXECUTE on the line reader. The same transaction restores the service_role and tenant_guard grants. issue=AL-2681
-- AL-2681 / AL-2671. The effective posted-gift view sums each line's entries
-- by tenant, gift and line, and replays gift-level history only for a live
-- gift that has a gift-level entry. The replay loop moves to a helper that
-- can leave named entries out; the two-argument replay passes none. The line
-- reader looks up each line by gift, and it and the refundable balances key
-- the fee entry lookup by gift. Rows, column types, owners and grants stay.
--
-- Down restores the view, the replay and both readers from 20270120010000
-- and removes the three-argument replay.
-- Down begins
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
-- SET LOCAL statement_timeout = '30s';
--
-- CREATE OR REPLACE FUNCTION private.historic_designated_balances(p_tenant uuid,p_gift uuid)
-- RETURNS TABLE(line_id uuid,cents bigint) LANGUAGE plpgsql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
-- DECLARE ids uuid[]; original bigint[]; balances bigint[]; weights bigint[]; e record; at_line integer; total bigint; target bigint;
-- BEGIN
--  SELECT array_agg(l.id ORDER BY l.line_number),array_agg(l.amount ORDER BY l.line_number) INTO ids,original
--  FROM public.posted_gift_lines l WHERE l.tenant_id=p_tenant AND l.posted_gift_id=p_gift AND NOT l.is_fee_cover;
--  IF ids IS NULL THEN RETURN; END IF;
--  balances:=original;
--  FOR e IN SELECT events.* FROM (
--    SELECT f.posted_gift_line_id,f.amount_delta_cents,f.created_at,f.effective_at,f.id,false AS finish
--    FROM public.posted_gift_entries f WHERE f.tenant_id=p_tenant AND f.posted_gift_id=p_gift
--      AND (f.posted_gift_line_id IS NULL OR f.posted_gift_line_id=ANY(ids))
--    UNION ALL SELECT NULL::uuid,0::bigint,NULL::timestamptz,NULL::timestamptz,NULL::uuid,true
--  ) events ORDER BY events.finish,events.created_at,events.effective_at,events.posted_gift_line_id NULLS FIRST,events.id LOOP
--    IF e.posted_gift_line_id IS NOT NULL THEN
--      at_line:=array_position(ids,e.posted_gift_line_id);
--      balances[at_line]:=balances[at_line]+e.amount_delta_cents;
--      CONTINUE;
--    END IF;
--    IF e.finish AND 0<=ALL(balances) THEN EXIT; END IF;
--    SELECT greatest(0,sum(b)+e.amount_delta_cents)::bigint,array_agg(greatest(b,0) ORDER BY n)
--    INTO target,weights FROM unnest(balances) WITH ORDINALITY t(b,n);
--    IF 0=ALL(weights) THEN weights:=original; END IF;
--    SELECT sum(w) INTO total FROM unnest(weights) w;
--    SELECT array_agg((base+(rank<=extra)::int)::bigint ORDER BY n) INTO balances FROM (
--      SELECT s.*,row_number() OVER(ORDER BY remainder DESC,w DESC,n) AS rank,target-sum(base) OVER() AS extra
--      FROM (SELECT n,w,div(target::numeric*w,total) AS base,mod(target::numeric*w,total) AS remainder
--         FROM unnest(weights) WITH ORDINALITY a(w,n)) s
--    ) apportioned;
--  END LOOP;
--  RETURN QUERY SELECT ids[n],balances[n] FROM generate_subscripts(ids,1) n;
-- END $$;
-- ALTER FUNCTION private.historic_designated_balances(uuid,uuid) OWNER TO postgres;
-- REVOKE ALL ON FUNCTION private.historic_designated_balances(uuid,uuid)
--   FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
--
-- CREATE OR REPLACE VIEW private.posted_gift_current_lines AS
-- WITH direct AS (
--  SELECT e.tenant_id,e.posted_gift_id,e.posted_gift_line_id,sum(e.amount_delta_cents) AS change
--  FROM public.posted_gift_entries e WHERE e.posted_gift_line_id IS NOT NULL GROUP BY e.tenant_id,e.posted_gift_id,e.posted_gift_line_id
-- ), historical AS (
--  SELECT e.tenant_id,e.posted_gift_id FROM public.posted_gift_entries e WHERE e.posted_gift_line_id IS NULL GROUP BY e.tenant_id,e.posted_gift_id
-- ), replay AS (
--  SELECT h.tenant_id,h.posted_gift_id,b.line_id,b.cents FROM historical h CROSS JOIN LATERAL private.historic_designated_balances(h.tenant_id,h.posted_gift_id) b
-- )
-- -- The line ID is unique. Keep its projection below caller joins while allowing
-- -- tenant and donor filters to reach the underlying tables.
-- SELECT DISTINCT g.tenant_id,g.id AS posted_gift_id,l.fund_id,l.missionary_id,g.legal_entity_id,g.donor_id,g.gift_date,g.currency,
--  CASE WHEN st.is_void THEN 0::bigint ELSE coalesce(r.cents,greatest(0,l.amount+coalesce(d.change,0))::bigint) END AS effective_amount_cents,
--  g.recorded_outside_asym,l.id AS posted_gift_line_id,l.line_number,
--  CASE WHEN l.missionary_id IS NULL THEN l.designation WHEN l.designation IS NOT NULL THEN private.safe_receipt_designation(l.tenant_id,l.missionary_id,l.designation) END AS designation,
--  st.is_anonymous,st.is_void,st.successor_id,st.revision
--  FROM public.posted_gifts g JOIN private.posted_gift_line_targets l ON l.tenant_id=g.tenant_id AND l.posted_gift_id=g.id AND NOT l.is_fee_cover
--  JOIN LATERAL (
--    SELECT rs.is_anonymous, rs.is_void, rs.successor_id, rs.revision
--      FROM private.posted_gift_revision_state rs
--     WHERE rs.tenant_id=g.tenant_id AND rs.posted_gift_id=g.id
--     LIMIT 1
--  ) st ON true
--  LEFT JOIN direct d ON d.tenant_id=l.tenant_id AND d.posted_gift_id=l.posted_gift_id AND d.posted_gift_line_id=l.id
--  LEFT JOIN replay r ON r.tenant_id=l.tenant_id AND r.posted_gift_id=l.posted_gift_id AND r.line_id=l.id;
-- ALTER VIEW private.posted_gift_current_lines OWNER TO postgres;
-- REVOKE ALL ON private.posted_gift_current_lines
--   FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
--
-- CREATE OR REPLACE FUNCTION public.line_based_gift_lines(p_tenant_id uuid, p_donation_ids uuid[])
--  RETURNS TABLE(donation_id uuid, line_number integer, fund_id uuid, fund_name text, missionary_id uuid, worker_public_name text, is_fee_cover boolean, amount bigint)
--  LANGUAGE sql
--  STABLE PARALLEL UNSAFE SECURITY DEFINER
--  SET search_path TO ''
-- AS $function$
--   WITH requested AS (
--     SELECT DISTINCT id AS donation_id
--       FROM pg_catalog.unnest(COALESCE(p_donation_ids, ARRAY[]::UUID[])) AS u(id)
--   ),
--   posted_hits AS (
--     SELECT g.donation_id, g.id AS posted_gift_id
--       FROM public.posted_gifts AS g
--       JOIN requested AS r
--         ON r.donation_id = g.donation_id
--      WHERE g.tenant_id = p_tenant_id
--   ),
--   staged_hits AS (
--     SELECT sg.donation_id, sg.id AS staged_gift_id
--       FROM public.staged_gifts AS sg
--       JOIN requested AS r
--         ON r.donation_id = sg.donation_id
--      WHERE sg.tenant_id = p_tenant_id
--        AND NOT EXISTS (
--          SELECT 1
--            FROM posted_hits AS ph
--           WHERE ph.donation_id = sg.donation_id
--        )
--        AND EXISTS (
--          SELECT 1
--            FROM public.staged_gift_allocations AS sa
--           WHERE sa.tenant_id = p_tenant_id
--             AND sa.staged_gift_id = sg.id
--        )
--   ),
--   combined AS (
--     SELECT ph.donation_id,
--            pl.line_number,
--            pl.fund_id,
--            COALESCE(effective.designation,f.name) AS fund_name,
--            pl.missionary_id,
--            CASE
--              WHEN pl.missionary_id IS NOT NULL
--              THEN private.worker_public_name_for(p_tenant_id, pl.missionary_id)
--            END AS worker_public_name,
--            pl.is_fee_cover,
--            CASE WHEN state.is_void THEN 0::bigint WHEN pl.is_fee_cover THEN
--            greatest(0,pl.amount+coalesce((SELECT sum(e.amount_delta_cents) FROM public.posted_gift_entries e WHERE e.tenant_id=pl.tenant_id AND e.posted_gift_line_id=pl.id),0))::bigint
--            ELSE effective.effective_amount_cents END AS amount
--       FROM posted_hits AS ph
--       JOIN private.posted_gift_revision_state state ON state.tenant_id=p_tenant_id AND state.posted_gift_id=ph.posted_gift_id
--       JOIN private.posted_gift_line_targets AS pl
--         ON pl.tenant_id = p_tenant_id
--        AND pl.posted_gift_id = ph.posted_gift_id
--       LEFT JOIN private.posted_gift_current_lines AS effective
--         ON effective.tenant_id=pl.tenant_id AND effective.posted_gift_id=pl.posted_gift_id AND effective.posted_gift_line_id=pl.id
--       LEFT JOIN public.funds AS f
--         ON f.tenant_id = p_tenant_id
--        AND f.id = pl.fund_id
--
--     UNION ALL
--
--     SELECT sh.donation_id,
--            COALESCE(
--              sa.line_number,
--              pg_catalog.row_number() OVER (
--                PARTITION BY sh.donation_id
--                ORDER BY sa.line_number NULLS LAST, sa.created_at, sa.id
--              )::INTEGER
--            ) AS line_number,
--            sa.fund_id,
--            f.name AS fund_name,
--            sa.missionary_id,
--            CASE
--              WHEN sa.missionary_id IS NOT NULL
--              THEN private.worker_public_name_for(p_tenant_id, sa.missionary_id)
--            END AS worker_public_name,
--            COALESCE(sa.is_fee_cover, f.system_purpose = 'fee_cover', FALSE) AS is_fee_cover,
--            sa.amount
--       FROM staged_hits AS sh
--       JOIN public.staged_gift_allocations AS sa
--         ON sa.tenant_id = p_tenant_id
--        AND sa.staged_gift_id = sh.staged_gift_id
--       LEFT JOIN public.funds AS f
--         ON f.tenant_id = p_tenant_id
--        AND f.id = sa.fund_id
--
--     UNION ALL
--
--     SELECT l.donation_id,
--            l.line_number,
--            l.fund_id,
--            f.name AS fund_name,
--            l.missionary_id,
--            CASE
--              WHEN l.missionary_id IS NOT NULL
--              THEN private.worker_public_name_for(p_tenant_id, l.missionary_id)
--            END AS worker_public_name,
--            l.is_fee_cover,
--            l.amount
--       FROM public.donation_intake_lines AS l
--       JOIN requested AS r
--         ON r.donation_id = l.donation_id
--       LEFT JOIN public.funds AS f
--         ON f.tenant_id = l.tenant_id
--        AND f.id = l.fund_id
--      WHERE l.tenant_id = p_tenant_id
--        AND NOT EXISTS (
--          SELECT 1
--            FROM posted_hits AS ph
--           WHERE ph.donation_id = l.donation_id
--        )
--        AND NOT EXISTS (
--          SELECT 1
--            FROM staged_hits AS sh
--           WHERE sh.donation_id = l.donation_id
--        )
--   )
--   SELECT c.donation_id,
--          c.line_number,
--          c.fund_id,
--          c.fund_name,
--          c.missionary_id,
--          c.worker_public_name,
--          c.is_fee_cover,
--          c.amount
--     FROM combined AS c
--    ORDER BY c.donation_id, c.line_number;
-- $function$;
-- ALTER FUNCTION public.line_based_gift_lines(uuid,uuid[]) OWNER TO postgres;
-- REVOKE ALL ON FUNCTION public.line_based_gift_lines(uuid,uuid[])
--   FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
-- GRANT EXECUTE ON FUNCTION public.line_based_gift_lines(uuid,uuid[]) TO service_role;
--
-- CREATE OR REPLACE FUNCTION private.posted_refundable_balances(p_tenant uuid,p_gift uuid)
-- RETURNS TABLE(tenant_id uuid,posted_gift_id uuid,posted_gift_line_id uuid,line_number integer,cents bigint)
-- LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
--  SELECT v.tenant_id,v.posted_gift_id,v.posted_gift_line_id,v.line_number,v.effective_amount_cents FROM private.posted_gift_current_lines v
--  WHERE v.tenant_id=p_tenant AND v.posted_gift_id=p_gift
--  UNION ALL SELECT l.tenant_id,l.posted_gift_id,l.id,l.line_number,CASE WHEN st.is_void THEN 0 ELSE greatest(0,l.amount+coalesce((
--    SELECT sum(e.amount_delta_cents) FROM public.posted_gift_entries e WHERE e.tenant_id=l.tenant_id AND e.posted_gift_line_id=l.id),0))::bigint END
--  FROM public.posted_gift_lines l JOIN private.posted_gift_revision_state st ON st.tenant_id=l.tenant_id AND st.posted_gift_id=l.posted_gift_id
--  WHERE l.tenant_id=p_tenant AND l.posted_gift_id=p_gift AND l.is_fee_cover
-- $$;
-- ALTER FUNCTION private.posted_refundable_balances(uuid,uuid) OWNER TO postgres;
-- REVOKE ALL ON FUNCTION private.posted_refundable_balances(uuid,uuid)
--   FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
-- GRANT EXECUTE ON FUNCTION private.posted_refundable_balances(uuid,uuid) TO tenant_guard;
--
-- DROP FUNCTION private.historic_designated_balances(uuid,uuid,uuid[]);
--
-- NOTIFY pgrst, 'reload schema';
-- COMMIT;
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- A caller that needs the balances from before its own insert names the new
-- entry IDs. Only the replayed event stream leaves them out.
CREATE FUNCTION private.historic_designated_balances(p_tenant uuid,p_gift uuid,p_excluded_entries uuid[])
RETURNS TABLE(line_id uuid,cents bigint) LANGUAGE plpgsql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
DECLARE ids uuid[]; original bigint[]; balances bigint[]; weights bigint[]; e record; at_line integer; total bigint; target bigint;
BEGIN
 IF p_excluded_entries IS NULL OR pg_catalog.array_position(p_excluded_entries, NULL) IS NOT NULL THEN
   RAISE EXCEPTION 'Pass an empty array when no entry is excluded, with no null elements.' USING ERRCODE='22004';
 END IF;
 SELECT array_agg(l.id ORDER BY l.line_number),array_agg(l.amount ORDER BY l.line_number) INTO ids,original
 FROM public.posted_gift_lines l WHERE l.tenant_id=p_tenant AND l.posted_gift_id=p_gift AND NOT l.is_fee_cover;
 IF ids IS NULL THEN RETURN; END IF;
 balances:=original;
 FOR e IN SELECT events.* FROM (
   SELECT f.posted_gift_line_id,f.amount_delta_cents,f.created_at,f.effective_at,f.id,false AS finish
   FROM public.posted_gift_entries f WHERE f.tenant_id=p_tenant AND f.posted_gift_id=p_gift
     AND (f.posted_gift_line_id IS NULL OR f.posted_gift_line_id=ANY(ids))
     AND f.id<>ALL(p_excluded_entries)
   UNION ALL SELECT NULL::uuid,0::bigint,NULL::timestamptz,NULL::timestamptz,NULL::uuid,true
 ) events ORDER BY events.finish,events.created_at,events.effective_at,events.posted_gift_line_id NULLS FIRST,events.id LOOP
   IF e.posted_gift_line_id IS NOT NULL THEN
     at_line:=array_position(ids,e.posted_gift_line_id);
     balances[at_line]:=balances[at_line]+e.amount_delta_cents;
     CONTINUE;
   END IF;
   IF e.finish AND 0<=ALL(balances) THEN EXIT; END IF;
   SELECT greatest(0,sum(b)+e.amount_delta_cents)::bigint,array_agg(greatest(b,0) ORDER BY n)
   INTO target,weights FROM unnest(balances) WITH ORDINALITY t(b,n);
   IF 0=ALL(weights) THEN weights:=original; END IF;
   SELECT sum(w) INTO total FROM unnest(weights) w;
   SELECT array_agg((base+(rank<=extra)::int)::bigint ORDER BY n) INTO balances FROM (
     SELECT s.*,row_number() OVER(ORDER BY remainder DESC,w DESC,n) AS rank,target-sum(base) OVER() AS extra
     FROM (SELECT n,w,div(target::numeric*w,total) AS base,mod(target::numeric*w,total) AS remainder
        FROM unnest(weights) WITH ORDINALITY a(w,n)) s
   ) apportioned;
 END LOOP;
 RETURN QUERY SELECT ids[n],balances[n] FROM generate_subscripts(ids,1) n;
END $$;
ALTER FUNCTION private.historic_designated_balances(uuid,uuid,uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.historic_designated_balances(uuid,uuid,uuid[])
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE OR REPLACE FUNCTION private.historic_designated_balances(p_tenant uuid,p_gift uuid)
RETURNS TABLE(line_id uuid,cents bigint) LANGUAGE plpgsql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
BEGIN
 RETURN QUERY SELECT b.line_id,b.cents FROM private.historic_designated_balances(p_tenant,p_gift,'{}'::uuid[]) b;
END $$;
ALTER FUNCTION private.historic_designated_balances(uuid,uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.historic_designated_balances(uuid,uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

-- Each line reads only its own entries. Gift-level history is replayed for a
-- live gift that has a gift-level entry, and OFFSET 0 keeps that gate ahead of
-- the replay call.
CREATE OR REPLACE VIEW private.posted_gift_current_lines AS
SELECT DISTINCT g.tenant_id,g.id AS posted_gift_id,l.fund_id,l.missionary_id,g.legal_entity_id,g.donor_id,g.gift_date,g.currency,
 CASE WHEN st.is_void THEN 0::bigint ELSE coalesce(r.cents,greatest(0,l.amount+coalesce(d.change,0))::bigint) END AS effective_amount_cents,
 g.recorded_outside_asym,l.id AS posted_gift_line_id,l.line_number,
 CASE WHEN l.missionary_id IS NULL THEN l.designation WHEN l.designation IS NOT NULL THEN private.safe_receipt_designation(l.tenant_id,l.missionary_id,l.designation) END AS designation,
 st.is_anonymous,st.is_void,st.successor_id,st.revision
 FROM public.posted_gifts g JOIN private.posted_gift_line_targets l ON l.tenant_id=g.tenant_id AND l.posted_gift_id=g.id AND NOT l.is_fee_cover
 JOIN LATERAL (
   SELECT rs.is_anonymous, rs.is_void, rs.successor_id, rs.revision
     FROM private.posted_gift_revision_state rs
    WHERE rs.tenant_id=g.tenant_id AND rs.posted_gift_id=g.id
    LIMIT 1
 ) st ON true
 CROSS JOIN LATERAL (
   SELECT sum(e.amount_delta_cents) AS change
     FROM public.posted_gift_entries e
    WHERE e.tenant_id=l.tenant_id AND e.posted_gift_id=l.posted_gift_id AND e.posted_gift_line_id=l.id
 ) d
 LEFT JOIN LATERAL (
   SELECT b.cents
     FROM private.historic_designated_balances(l.tenant_id,l.posted_gift_id) b
    WHERE NOT st.is_void
      AND EXISTS (
        SELECT 1 FROM public.posted_gift_entries h
         WHERE h.tenant_id=l.tenant_id AND h.posted_gift_id=l.posted_gift_id AND h.posted_gift_line_id IS NULL
      )
      AND b.line_id=l.id
   OFFSET 0
 ) r ON true;
ALTER VIEW private.posted_gift_current_lines OWNER TO postgres;
REVOKE ALL ON private.posted_gift_current_lines
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE OR REPLACE FUNCTION public.line_based_gift_lines(p_tenant_id uuid, p_donation_ids uuid[])
 RETURNS TABLE(donation_id uuid, line_number integer, fund_id uuid, fund_name text, missionary_id uuid, worker_public_name text, is_fee_cover boolean, amount bigint)
 LANGUAGE sql
 STABLE PARALLEL UNSAFE SECURITY DEFINER
 SET search_path TO ''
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
ALTER FUNCTION public.line_based_gift_lines(uuid,uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.line_based_gift_lines(uuid,uuid[])
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.line_based_gift_lines(uuid,uuid[]) TO service_role;

CREATE OR REPLACE FUNCTION private.posted_refundable_balances(p_tenant uuid,p_gift uuid)
RETURNS TABLE(tenant_id uuid,posted_gift_id uuid,posted_gift_line_id uuid,line_number integer,cents bigint)
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
 SELECT v.tenant_id,v.posted_gift_id,v.posted_gift_line_id,v.line_number,v.effective_amount_cents FROM private.posted_gift_current_lines v
 WHERE v.tenant_id=p_tenant AND v.posted_gift_id=p_gift
 UNION ALL SELECT l.tenant_id,l.posted_gift_id,l.id,l.line_number,CASE WHEN st.is_void THEN 0 ELSE greatest(0,l.amount+coalesce((
   SELECT sum(e.amount_delta_cents) FROM public.posted_gift_entries e WHERE e.tenant_id=l.tenant_id AND e.posted_gift_id=l.posted_gift_id
     AND e.posted_gift_line_id=l.id),0))::bigint END
 FROM public.posted_gift_lines l JOIN private.posted_gift_revision_state st ON st.tenant_id=l.tenant_id AND st.posted_gift_id=l.posted_gift_id
 WHERE l.tenant_id=p_tenant AND l.posted_gift_id=p_gift AND l.is_fee_cover
$$;
ALTER FUNCTION private.posted_refundable_balances(uuid,uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.posted_refundable_balances(uuid,uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.posted_refundable_balances(uuid,uuid) TO tenant_guard;

NOTIFY pgrst, 'reload schema';
COMMIT;
