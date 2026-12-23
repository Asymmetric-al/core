-- LOCK-REVIEWED: issue=AL-2671 Up takes SHARE ROW EXCLUSIVE on posted_gifts, posted_gift_lines, posted_gift_successors and posted_gift_entries, waiting at most its 2s lock wait for ledger writers already open, then ACCESS EXCLUSIVE on private.giving_month, and holds them only until this file commits. It adds one nullable column with no default and a NOT VALID check, replaces four functions and adds one. No scan, no rewrite, no row changed.
-- AL-2671 / FR-41. private.giving_month keeps, beside its gross gift count,
-- the number of gifts whose designated part is above zero: the count the
-- Mission Control home trend and the Contributions summary show.
--
-- Both screens show net designated giving and count the gifts they total, so
-- a gift counts on them when its designated part is above zero. The owner kept
-- that count (FR-41). private.giving_month.gift_count keeps G1 decision A, as
-- private.donor_giving does: a gift counts when designated plus fee cover is
-- above zero. The two differ for a gift whose designated lines a staff refund
-- returned while its covered fee was kept: gift_count counts it, the screens do
-- not. The screens therefore cannot read gift_count, and no count can be
-- worked out from summed cents, so each bucket now keeps both counts.
--
-- What changes:
--
-- 1. private.giving_month.designated_gift_count bigint, null allowed, no
--    default: the bucket's gifts whose designated part is above zero. Null
--    means the count is not known: every row present when this file runs was
--    kept without it and is null. A null count stays null when a delta is
--    added; only a fill from the whole ledger gives it a value. The check
--    giving_month_designated_gift_count_check keeps every later write between
--    zero and the bucket's gift_count (a gift whose designated part is above
--    zero always counts in gift_count). It is added NOT VALID so no row is
--    read under the locks; every row it skips is null, which it allows.
-- 2. private.compute_giving_month_figures(uuid, text, date, smallint): the
--    bucket reducer, now with the fourth figure, in the same single pass over
--    the bucket's gifts. private.compute_giving_month_bucket keeps its
--    signature, marks, owner and grants and returns its three figures from
--    it, so its caller private.import_giving_overflow is unchanged.
-- 3. private.maintain_giving_month: a change's designated count delta is
--    whether the gift's designated part counts after the statement less
--    whether it counted before. Both come from the change row
--    private.maintain_donor_giving already hands over: after, the gift's
--    designated cents when it counts; before, that less its designated delta,
--    which is exactly what it added before. The deltas are summed per bucket
--    and added under the same row lock, in the same order, refused with 23514
--    below zero, as the other three. A bucket filled from the whole ledger
--    (not ready, or holding an untrusted change) takes the count from the
--    reducer.
-- 4. private.rebuild_giving_month_bucket fills the count with the other three.
-- 5. private.check_giving_month_coverage, the bucket law, recomputes the count
--    on its own, from the designated part private.posted_gift_current_lines
--    gives each gift, and compares it with the other figures; a bucket whose
--    count is null is not ready. private.record_giving_month_coverage
--    (20270270010000) therefore records an organization only once every bucket
--    has its count, and the readers of 20270270010000 read a null count as not
--    ready and keep the old path.
--
-- After the release the months backfill (scripts/db/backfill-donor-giving.mjs
-- --months) rebuilds every bucket of every organization, which fills the
-- count, then records the organization when its law is complete
-- (docs/ops/release-job.md). Until then the readers keep the old path.
--
-- Locks: the four ledger tables are locked in the order the writers take them,
-- as 20270211010000 locked them. Each lock waits for every open transaction
-- that has written to its table, at most the 2s lock wait; on a busy database
-- the file stops there with 55P03, changes nothing and is run again. Once the
-- file holds them, every transaction that wrote a ledger row before has ended,
-- and every later ledger write waits until this file commits and then runs the
-- new upkeep, so no gift is written under the previous upkeep after a bucket
-- can hold a count. A writer that holds a later ledger table and then asks for
-- an earlier one while the file waits ends one of the two with 40P01, which is
-- run again. The column and check then take ACCESS EXCLUSIVE on
-- private.giving_month, which waits for a month rebuild or bucket law already
-- open there; neither writes a ledger table, so neither waits on this file.
--
-- Recovery. A run lost between its COMMIT and its ledger row stops on the next
-- run at ADD COLUMN (42701), rolling back. This file has committed when this
-- read-only check returns true (false before it):
-- Check begins
--   SELECT pg_catalog.to_regprocedure('private.compute_giving_month_figures(uuid,text,date,smallint)') IS NOT NULL AS committed;
-- Check ends
-- Version: 20270270008000.
--
-- Down: rollback_20270270008000_al2671_giving_month_designated_count.sql
-- restores the four functions as 20270211010000 wrote them and drops the
-- reducer, the check and the column. Roll 20270270010000 back first: its
-- readers read the column. A second Up adds the column null again, so the
-- months backfill must run again after any Down and Up of this file.

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

LOCK TABLE public.posted_gifts IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.posted_gift_lines IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.posted_gift_successors IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.posted_gift_entries IN SHARE ROW EXCLUSIVE MODE;

ALTER TABLE private.giving_month ADD COLUMN designated_gift_count bigint;
ALTER TABLE private.giving_month ADD CONSTRAINT giving_month_designated_gift_count_check
  CHECK (designated_gift_count IS NULL OR designated_gift_count BETWEEN 0 AND gift_count) NOT VALID;

-- One bucket's four figures from the ledger: designated and fee cover cents and
-- the gifts whose two parts together are above zero (G1 decision A), and among
-- them the gifts whose designated part is above zero.
CREATE FUNCTION private.compute_giving_month_figures(
  p_tenant_id uuid,
  p_currency text,
  p_month_start date,
  p_shard smallint
)
RETURNS TABLE(
  designated_cents bigint,
  fee_cover_cents bigint,
  gift_count bigint,
  designated_gift_count bigint
)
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
         pg_catalog.count(*) FILTER (WHERE p.designated_cents + p.fee_cover_cents > 0),
         pg_catalog.count(*)
           FILTER (WHERE p.designated_cents > 0 AND p.designated_cents + p.fee_cover_cents > 0)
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
ALTER FUNCTION private.compute_giving_month_figures(uuid,text,date,smallint) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.compute_giving_month_figures(uuid,text,date,smallint)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

-- One bucket's first three figures, from the reducer above.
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
  RETURN QUERY
  SELECT f.designated_cents, f.fee_cover_cents, f.gift_count
    FROM private.compute_giving_month_figures(p_tenant_id, p_currency, p_month_start, p_shard) AS f;
END $$;

-- Applies one statement's gift changes, as private.maintain_donor_giving has
-- worked them out, to the month buckets of one organization, as
-- 20270211010000 wrote it, and now the designated gift count too: a change
-- adds one when the gift's designated part counts after the statement and did
-- not before, and takes one away for the reverse. A ready bucket whose count
-- is null keeps it null.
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
  v_designated_gifts bigint[];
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
         pg_catalog.array_agg(b.designated_gifts ORDER BY b.currency, b.month_start, b.shard),
         pg_catalog.array_agg(b.inexact ORDER BY b.currency, b.month_start, b.shard)
    INTO v_currencies, v_months, v_shards, v_designated, v_fee_cover, v_gifts, v_designated_gifts, v_inexact
    FROM (
      SELECT c.currency,
             pg_catalog.date_trunc('month', c.gift_date::timestamp)::date AS month_start,
             private.giving_month_shard(c.donor_id) AS shard,
             pg_catalog.sum(c.designated_delta)::bigint AS designated,
             pg_catalog.sum(c.fee_cover_delta)::bigint AS fee_cover,
             pg_catalog.sum(c.gift_count_delta)::bigint AS gifts,
             pg_catalog.sum(
               (CASE WHEN c.counts THEN c.designated_cents ELSE 0 END > 0)::integer
               - (CASE WHEN c.counts THEN c.designated_cents ELSE 0 END - c.designated_delta > 0)::integer
             )::bigint AS designated_gifts,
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
    SELECT k.currency, k.month_start, k.shard, k.designated, k.fee_cover, k.gifts, k.designated_gifts, k.inexact,
           gm.ready, gm.designated_cents, gm.fee_cover_cents, gm.gift_count, gm.designated_gift_count
      FROM ROWS FROM (pg_catalog.unnest(v_currencies), pg_catalog.unnest(v_months), pg_catalog.unnest(v_shards),
                      pg_catalog.unnest(v_designated), pg_catalog.unnest(v_fee_cover), pg_catalog.unnest(v_gifts),
                      pg_catalog.unnest(v_designated_gifts), pg_catalog.unnest(v_inexact))
           AS k(currency, month_start, shard, designated, fee_cover, gifts, designated_gifts, inexact)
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
        designated_gift_count = b.designated_gift_count,
        ready = true,
        updated_at = pg_catalog.clock_timestamp()
        FROM private.compute_giving_month_figures(
               p_tenant_id, v_bucket.currency, v_bucket.month_start, v_bucket.shard) AS b
       WHERE gm.tenant_id = p_tenant_id AND gm.currency = v_bucket.currency
         AND gm.month_start = v_bucket.month_start AND gm.shard = v_bucket.shard;
    ELSE
      IF v_bucket.designated_cents + v_bucket.designated < 0
         OR v_bucket.fee_cover_cents + v_bucket.fee_cover < 0
         OR v_bucket.gift_count + v_bucket.gifts < 0
         OR v_bucket.designated_gift_count + v_bucket.designated_gifts < 0 THEN
        RAISE EXCEPTION 'A giving month figure would fall below zero.' USING ERRCODE = '23514';
      END IF;

      UPDATE private.giving_month AS gm SET
        designated_cents = gm.designated_cents + v_bucket.designated,
        fee_cover_cents = gm.fee_cover_cents + v_bucket.fee_cover,
        gift_count = gm.gift_count + v_bucket.gifts,
        designated_gift_count = gm.designated_gift_count + v_bucket.designated_gifts,
        updated_at = pg_catalog.clock_timestamp()
       WHERE gm.tenant_id = p_tenant_id AND gm.currency = v_bucket.currency
         AND gm.month_start = v_bucket.month_start AND gm.shard = v_bucket.shard;
    END IF;
  END LOOP;
END $$;

-- Rebuilds one bucket, as 20270211010000 wrote it, filling the designated gift
-- count with the other figures.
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
      designated_gift_count = b.designated_gift_count,
      ready = true,
      updated_at = pg_catalog.clock_timestamp()
      FROM private.compute_giving_month_figures(p_tenant_id, p_currency, p_month_start, p_shard) AS b
     WHERE gm.tenant_id = p_tenant_id AND gm.currency = p_currency
       AND gm.month_start = p_month_start AND gm.shard = p_shard;
  ELSE
    DELETE FROM private.giving_month AS gm
     WHERE gm.tenant_id = p_tenant_id AND gm.currency = p_currency
       AND gm.month_start = p_month_start AND gm.shard = p_shard;
  END IF;
END $$;

-- The bucket law, as 20270211010000 wrote it, comparing the designated gift
-- count too. A bucket whose count is null is not ready.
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
           pg_catalog.count(*)::bigint AS n,
           pg_catalog.count(*) FILTER (WHERE p.d > 0)::bigint AS nd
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
           COALESCE(t.nd, 0)::bigint AS designated_gift_count,
           true AS ready
      FROM keys AS k
      LEFT JOIN totals AS t
        ON t.currency = k.currency AND t.month_start = k.month_start AND t.shard = k.shard
  ), stored AS MATERIALIZED (
    SELECT s.currency, s.month_start, s.shard, s.designated_cents, s.fee_cover_cents, s.gift_count,
           s.designated_gift_count, s.ready AND s.designated_gift_count IS NOT NULL AS ready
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

COMMIT;
