-- Rollback of 20270270008000_al2671_giving_month_designated_count.sql:
-- private.compute_giving_month_bucket, private.maintain_giving_month,
-- private.rebuild_giving_month_bucket and private.check_giving_month_coverage
-- return to the bodies 20270211010000 wrote, with their owners, marks and
-- grants unchanged (CREATE OR REPLACE keeps them);
-- private.compute_giving_month_figures is dropped, and the column
-- private.giving_month.designated_gift_count with its check. The other figures
-- of every bucket are kept. Roll back 20270270010000 first: its readers read
-- the column. A second Up adds the column null again, so the months backfill
-- must run again before the readers read the kept months.
--
-- Locks: the four ledger tables are locked in the writers' order, as the Up
-- locks them, so every writer that wrote a ledger row under the Up's upkeep
-- has ended and every later writer runs the restored upkeep, which never names
-- the dropped column. The column drop then takes ACCESS EXCLUSIVE on
-- private.giving_month.

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

LOCK TABLE public.posted_gifts IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.posted_gift_lines IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.posted_gift_successors IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.posted_gift_entries IN SHARE ROW EXCLUSIVE MODE;

CREATE OR REPLACE FUNCTION private.compute_giving_month_bucket(
  p_tenant_id uuid,
  p_currency text,
  p_month_start date,
  p_shard smallint
)
RETURNS TABLE(designated_cents bigint, fee_cover_cents bigint, gift_count bigint)
LANGUAGE plpgsql STABLE PARALLEL UNSAFE SECURITY INVOKER
SET search_path = ''
SET plan_cache_mode = force_custom_plan
AS $$
BEGIN
  IF p_tenant_id IS NULL OR p_currency IS NULL OR p_month_start IS NULL OR p_shard IS NULL THEN
    RAISE EXCEPTION 'Name the organization, currency, month and shard.' USING ERRCODE = '22004';
  END IF;

  RETURN QUERY
  SELECT COALESCE(pg_catalog.sum(p.designated_cents)
           FILTER (WHERE p.designated_cents + p.fee_cover_cents > 0), 0)::bigint,
         COALESCE(pg_catalog.sum(p.fee_cover_cents)
           FILTER (WHERE p.designated_cents + p.fee_cover_cents > 0), 0)::bigint,
         pg_catalog.count(*) FILTER (WHERE p.designated_cents + p.fee_cover_cents > 0)
    FROM private.donor_giving_gift_parts(
           p_tenant_id,
           ARRAY(
             SELECT g.id
               FROM public.posted_gifts AS g
              WHERE g.tenant_id = p_tenant_id
                AND g.gift_date >= p_month_start
                AND g.gift_date < (p_month_start + INTERVAL '1 month')::date
                AND g.currency = p_currency
                AND private.giving_month_shard(g.donor_id) = p_shard
           ),
           '{}'::uuid[], '{}'::uuid[], '{}'::uuid[], '{}'::uuid[]
         ) AS p;
END $$;

CREATE OR REPLACE FUNCTION private.maintain_giving_month(
  p_tenant_id uuid,
  p_changes private.donor_giving_change[]
)
RETURNS void
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_currencies text[];
  v_months date[];
  v_shards smallint[];
  v_designated bigint[];
  v_fee_cover bigint[];
  v_gifts bigint[];
  v_inexact boolean[];
  v_attempt integer;
  v_bucket record;
BEGIN
  IF p_tenant_id IS NULL OR p_changes IS NULL THEN
    RAISE EXCEPTION 'Name the organization and its changed gifts.' USING ERRCODE = '22004';
  END IF;

  SELECT pg_catalog.array_agg(b.currency ORDER BY b.currency, b.month_start, b.shard),
         pg_catalog.array_agg(b.month_start ORDER BY b.currency, b.month_start, b.shard),
         pg_catalog.array_agg(b.shard ORDER BY b.currency, b.month_start, b.shard),
         pg_catalog.array_agg(b.designated ORDER BY b.currency, b.month_start, b.shard),
         pg_catalog.array_agg(b.fee_cover ORDER BY b.currency, b.month_start, b.shard),
         pg_catalog.array_agg(b.gifts ORDER BY b.currency, b.month_start, b.shard),
         pg_catalog.array_agg(b.inexact ORDER BY b.currency, b.month_start, b.shard)
    INTO v_currencies, v_months, v_shards, v_designated, v_fee_cover, v_gifts, v_inexact
    FROM (
      SELECT c.currency,
             pg_catalog.date_trunc('month', c.gift_date::timestamp)::date AS month_start,
             private.giving_month_shard(c.donor_id) AS shard,
             pg_catalog.sum(c.designated_delta)::bigint AS designated,
             pg_catalog.sum(c.fee_cover_delta)::bigint AS fee_cover,
             pg_catalog.sum(c.gift_count_delta)::bigint AS gifts,
             pg_catalog.bool_or(c.inexact) AS inexact
        FROM pg_catalog.unnest(p_changes) AS c
       WHERE c.inexact OR c.designated_delta <> 0 OR c.fee_cover_delta <> 0 OR c.gift_count_delta <> 0
       GROUP BY 1, 2, 3
    ) AS b;

  IF v_currencies IS NULL THEN
    RETURN;
  END IF;

  FOR i IN 1 .. pg_catalog.cardinality(v_currencies) LOOP
    v_attempt := 0;

    LOOP
      INSERT INTO private.giving_month (tenant_id, currency, month_start, shard)
      VALUES (p_tenant_id, v_currencies[i], v_months[i], v_shards[i])
      ON CONFLICT (tenant_id, currency, month_start, shard) DO NOTHING;

      PERFORM 1
         FROM private.giving_month AS gm
        WHERE gm.tenant_id = p_tenant_id AND gm.currency = v_currencies[i]
          AND gm.month_start = v_months[i] AND gm.shard = v_shards[i]
          FOR UPDATE;

      EXIT WHEN FOUND;

      v_attempt := v_attempt + 1;

      IF v_attempt > 1 THEN
        RAISE EXCEPTION 'A giving month row is missing after it was created.' USING ERRCODE = '55000';
      END IF;
    END LOOP;
  END LOOP;

  FOR v_bucket IN
    SELECT k.currency, k.month_start, k.shard, k.designated, k.fee_cover, k.gifts, k.inexact,
           gm.ready, gm.designated_cents, gm.fee_cover_cents, gm.gift_count
      FROM ROWS FROM (pg_catalog.unnest(v_currencies), pg_catalog.unnest(v_months), pg_catalog.unnest(v_shards),
                      pg_catalog.unnest(v_designated), pg_catalog.unnest(v_fee_cover), pg_catalog.unnest(v_gifts),
                      pg_catalog.unnest(v_inexact))
           AS k(currency, month_start, shard, designated, fee_cover, gifts, inexact)
      JOIN private.giving_month AS gm
        ON gm.tenant_id = p_tenant_id AND gm.currency = k.currency
       AND gm.month_start = k.month_start AND gm.shard = k.shard
     ORDER BY k.currency, k.month_start, k.shard
  LOOP
    IF v_bucket.inexact OR NOT v_bucket.ready THEN
      UPDATE private.giving_month AS gm SET
        designated_cents = b.designated_cents,
        fee_cover_cents = b.fee_cover_cents,
        gift_count = b.gift_count,
        ready = true,
        updated_at = pg_catalog.clock_timestamp()
        FROM private.compute_giving_month_bucket(
               p_tenant_id, v_bucket.currency, v_bucket.month_start, v_bucket.shard) AS b
       WHERE gm.tenant_id = p_tenant_id AND gm.currency = v_bucket.currency
         AND gm.month_start = v_bucket.month_start AND gm.shard = v_bucket.shard;
    ELSE
      IF v_bucket.designated_cents + v_bucket.designated < 0
         OR v_bucket.fee_cover_cents + v_bucket.fee_cover < 0
         OR v_bucket.gift_count + v_bucket.gifts < 0 THEN
        RAISE EXCEPTION 'A giving month figure would fall below zero.' USING ERRCODE = '23514';
      END IF;

      UPDATE private.giving_month AS gm SET
        designated_cents = gm.designated_cents + v_bucket.designated,
        fee_cover_cents = gm.fee_cover_cents + v_bucket.fee_cover,
        gift_count = gm.gift_count + v_bucket.gifts,
        updated_at = pg_catalog.clock_timestamp()
       WHERE gm.tenant_id = p_tenant_id AND gm.currency = v_bucket.currency
         AND gm.month_start = v_bucket.month_start AND gm.shard = v_bucket.shard;
    END IF;
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION private.rebuild_giving_month_bucket(
  p_tenant_id uuid,
  p_currency text,
  p_month_start date,
  p_shard smallint
)
RETURNS void
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER
SET search_path = ''
SET plan_cache_mode = force_custom_plan
AS $$
DECLARE
  v_attempt integer := 0;
BEGIN
  IF p_tenant_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.tenants AS t WHERE t.id = p_tenant_id) THEN
    RAISE EXCEPTION 'Name an existing organization to rebuild.' USING ERRCODE = '22023';
  END IF;

  IF p_currency IS NULL OR p_currency !~ '^[a-z]{3}$' THEN
    RAISE EXCEPTION 'Name a lowercase three-letter currency.' USING ERRCODE = '22023';
  END IF;

  IF p_month_start IS NULL OR NOT pg_catalog.isfinite(p_month_start)
     OR EXTRACT(DAY FROM p_month_start) <> 1 THEN
    RAISE EXCEPTION 'Name the first day of a month.' USING ERRCODE = '22023';
  END IF;

  IF p_shard IS NULL OR p_shard < 0 OR p_shard > 15 THEN
    RAISE EXCEPTION 'The shard must be between 0 and 15.' USING ERRCODE = '22023';
  END IF;

  LOOP
    INSERT INTO private.giving_month (tenant_id, currency, month_start, shard)
    VALUES (p_tenant_id, p_currency, p_month_start, p_shard)
    ON CONFLICT (tenant_id, currency, month_start, shard) DO NOTHING;

    PERFORM 1
       FROM private.giving_month AS gm
      WHERE gm.tenant_id = p_tenant_id AND gm.currency = p_currency
        AND gm.month_start = p_month_start AND gm.shard = p_shard
        FOR UPDATE;

    EXIT WHEN FOUND;

    v_attempt := v_attempt + 1;

    IF v_attempt > 1 THEN
      RAISE EXCEPTION 'A giving month row is missing after it was created.' USING ERRCODE = '55000';
    END IF;
  END LOOP;

  IF EXISTS (
    SELECT 1
      FROM public.posted_gifts AS g
     WHERE g.tenant_id = p_tenant_id
       AND g.gift_date >= p_month_start
       AND g.gift_date < (p_month_start + INTERVAL '1 month')::date
       AND g.currency = p_currency
       AND private.giving_month_shard(g.donor_id) = p_shard
  ) THEN
    UPDATE private.giving_month AS gm SET
      designated_cents = b.designated_cents,
      fee_cover_cents = b.fee_cover_cents,
      gift_count = b.gift_count,
      ready = true,
      updated_at = pg_catalog.clock_timestamp()
      FROM private.compute_giving_month_bucket(p_tenant_id, p_currency, p_month_start, p_shard) AS b
     WHERE gm.tenant_id = p_tenant_id AND gm.currency = p_currency
       AND gm.month_start = p_month_start AND gm.shard = p_shard;
  ELSE
    DELETE FROM private.giving_month AS gm
     WHERE gm.tenant_id = p_tenant_id AND gm.currency = p_currency
       AND gm.month_start = p_month_start AND gm.shard = p_shard;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION private.check_giving_month_coverage(p_tenant_id uuid)
RETURNS TABLE(
  complete boolean,
  expected_buckets bigint,
  stored_buckets bigint,
  missing_buckets bigint,
  extra_buckets bigint,
  unready_buckets bigint,
  mismatched_buckets bigint
)
LANGUAGE plpgsql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  IF p_tenant_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.tenants AS t WHERE t.id = p_tenant_id) THEN
    RAISE EXCEPTION 'Name an existing organization to check.' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  WITH gifts AS MATERIALIZED (
    SELECT g.id, g.currency, st.is_void,
           pg_catalog.date_trunc('month', g.gift_date::timestamp)::date AS month_start,
           (pg_catalog.get_byte(pg_catalog.uuid_send(g.donor_id), 0) % 16)::smallint AS shard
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
    SELECT g.currency, g.month_start, g.shard,
           CASE WHEN g.is_void THEN 0::bigint ELSE COALESCE(d.cents, 0) END AS d,
           CASE WHEN g.is_void THEN 0::bigint ELSE COALESCE(f.cents, 0) END AS f
      FROM gifts AS g
      LEFT JOIN designated AS d ON d.posted_gift_id = g.id
      LEFT JOIN fees AS f ON f.posted_gift_id = g.id
  ), totals AS (
    SELECT p.currency, p.month_start, p.shard,
           pg_catalog.sum(p.d)::bigint AS d,
           pg_catalog.sum(p.f)::bigint AS f,
           pg_catalog.count(*)::bigint AS n
      FROM parts AS p
     WHERE p.d + p.f > 0
     GROUP BY p.currency, p.month_start, p.shard
  ), keys AS (
    SELECT DISTINCT g.currency, g.month_start, g.shard FROM gifts AS g
  ), expected AS MATERIALIZED (
    SELECT k.currency, k.month_start, k.shard,
           COALESCE(t.d, 0)::bigint AS designated_cents,
           COALESCE(t.f, 0)::bigint AS fee_cover_cents,
           COALESCE(t.n, 0)::bigint AS gift_count,
           true AS ready
      FROM keys AS k
      LEFT JOIN totals AS t
        ON t.currency = k.currency AND t.month_start = k.month_start AND t.shard = k.shard
  ), stored AS MATERIALIZED (
    SELECT s.currency, s.month_start, s.shard, s.designated_cents, s.fee_cover_cents, s.gift_count, s.ready
      FROM private.giving_month AS s
     WHERE s.tenant_id = p_tenant_id
  ), differing AS (
    SELECT DISTINCT x.currency, x.month_start, x.shard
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
               SELECT 1 FROM stored AS s
                WHERE s.currency = e.currency AND s.month_start = e.month_start AND s.shard = e.shard))::bigint
             AS missing_count,
           (SELECT pg_catalog.count(*) FROM stored AS s
             WHERE NOT EXISTS (
               SELECT 1 FROM expected AS e
                WHERE e.currency = s.currency AND e.month_start = s.month_start AND e.shard = s.shard))::bigint
             AS extra_count,
           (SELECT pg_catalog.count(*) FROM stored AS s
             WHERE NOT s.ready
               AND EXISTS (
                 SELECT 1 FROM expected AS e
                  WHERE e.currency = s.currency AND e.month_start = s.month_start AND e.shard = s.shard))::bigint
             AS unready_count,
           (SELECT pg_catalog.count(*) FROM differing AS x
             WHERE EXISTS (
                     SELECT 1 FROM stored AS s
                      WHERE s.currency = x.currency AND s.month_start = x.month_start AND s.shard = x.shard
                        AND s.ready)
               AND EXISTS (
                     SELECT 1 FROM expected AS e
                      WHERE e.currency = x.currency AND e.month_start = x.month_start AND e.shard = x.shard))::bigint
             AS mismatched_count
  )
  SELECT c.missing_count = 0 AND c.extra_count = 0 AND c.unready_count = 0 AND c.mismatched_count = 0,
         c.expected_count, c.stored_count, c.missing_count, c.extra_count, c.unready_count, c.mismatched_count
    FROM counts AS c;
END $$;

DROP FUNCTION private.compute_giving_month_figures(uuid,text,date,smallint);

ALTER TABLE private.giving_month DROP CONSTRAINT giving_month_designated_gift_count_check;
ALTER TABLE private.giving_month DROP COLUMN designated_gift_count;

COMMIT;
