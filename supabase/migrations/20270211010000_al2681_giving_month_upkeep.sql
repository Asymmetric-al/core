-- LOCK-REVIEWED: issue=AL-2681 Up takes SHARE ROW EXCLUSIVE on posted_gifts, posted_gift_lines, posted_gift_successors and posted_gift_entries, waiting at most its 2s lock wait for ledger writers already open, and holds them only until this file commits, which replaces one function and creates empty objects. No scan, no rewrite, no row changed.
-- AL-2681 / AL-2671. Monthly giving per organization, currency, calendar
-- month and shard, kept by the database in private.giving_month. The table
-- is created empty. It is a copy that can always be rebuilt from the posted
-- ledger, never a source of truth, and no request role can read or write it.
--
-- NOT TRUSTED YET: private.giving_month is not to be trusted, and no reader
-- may use it, until the months backfill (the --months mode of
-- scripts/db/backfill-donor-giving.mjs) has ended with coverage complete
-- after the release. That is the program's standing rule: no reader before
-- coverage. Until then a month that no write has touched since this file ran
-- is missing, and private.check_giving_month_coverage says so.
--
-- A bucket is one (currency, month, shard). The month is the first day of the
-- gift's own gift_date month, read as a date with no time zone; a refund,
-- dispute, correction or void books against the gift's original month, never
-- the month it happens in. The shard is the first byte of the donor ID modulo
-- 16, so one donor's gifts in a month always share a bucket and sixteen
-- unrelated donors can post in the same month without waiting on one row.
-- Each bucket holds the designated part, the fee cover part and the number of
-- counted gifts, summed as private.donor_giving sums them: a gift counts when
-- its two parts together are positive. No donor, name or anonymity is held,
-- so organization totals include anonymous gifts.
--
-- Single pass: the upkeep is one call at the end of
-- private.maintain_donor_giving, which the four ledger statement triggers
-- already run, with the per-gift changes that function has already worked
-- out. No new trigger and no second reduction of a gift. That function is
-- replaced whole, every mark restated; its owner and grants are kept by
-- PostgreSQL. Before the replacement this file takes SHARE ROW EXCLUSIVE on
-- the four ledger tables, in the order the writers take them (posted_gifts,
-- posted_gift_lines, posted_gift_successors, posted_gift_entries), then on
-- private.donor_giving. Each lock waits for every open transaction that has
-- written to its table, at most the 2s lock wait; on a busy database the
-- file stops there with 55P03, changes nothing and is run again. Once the
-- file holds them, every transaction that wrote a ledger row before has
-- ended, and every later ledger write waits until this file commits and then
-- runs the new body, so no gift is written under the previous body after a
-- bucket can exist. A writer that holds a later ledger table and then asks for an
-- earlier one while the file waits ends one of the two with 40P01, which is
-- run again. Creating the table with its key to public.tenants also takes
-- SHARE ROW EXCLUSIVE on public.tenants, behind the same lock wait, until
-- this file commits: an update or delete of an organization waits for the
-- file, while reads and FOR SHARE and FOR UPDATE row locks on it go on.
--
-- Upkeep: the changed buckets are created if missing (not ready) and locked
-- one at a time in (currency, month, shard) order, each created and locked
-- before the next is touched, after the donor giving rows the same statement
-- locked in (donor, currency) order. The rebuild creates and locks its
-- buckets the same way, so the lock order is the same for every writer and
-- for the rebuild: no statement holds a bucket it created while it waits for
-- one that sorts before it. A bucket that is not ready, or that a
-- gift's before image cannot be trusted for, is filled from the whole ledger
-- under its lock and the statement's delta is not added again. A ready bucket
-- gets the summed delta; a result below zero stops the statement with 23514,
-- never clamped. A bucket emptied by a full refund or a void stays as a ready
-- row at zero.
--
-- Rebuild: the owner's private.rebuild_giving_month walks one organization's
-- buckets in (currency, month, shard) order, from the posted gifts and the
-- stored rows, a few at a time; private.rebuild_giving_month_bucket creates
-- and locks the bucket's row, then in a later statement fills it from the
-- ledger, or deletes it when the bucket has no posted gift. The row lock is
-- the only coordination: no advisory lock.
--
-- The bucket law, private.check_giving_month_coverage, recomputes every
-- bucket from the posted ledger on its own, never through the reducer the
-- upkeep and the rebuild share, and compares both ways. It returns counts
-- only.
--
-- Down restores private.maintain_donor_giving from 20270187010000 and drops
-- the six new functions and the table. It takes no lock on a ledger table:
-- dropping the table takes ACCESS EXCLUSIVE on public.tenants, which waits,
-- at most the same 2s, for every open transaction that holds any lock on
-- that table, and every writer that has written a ledger row holds one, from
-- that row's key to public.tenants. So no writer is inside the body the Down
-- removes when the Down commits. A later Up creates the table empty
-- again, so the months backfill must run again after any Down and Up of this
-- file or of 20270187010000.
--
-- Roll this file back before 20270187010000, and apply them again in the
-- order 20270187010000, then this file. private.maintain_giving_month takes
-- that file's row type private.donor_giving_change, so while this file's
-- objects exist the Down of 20270187010000 stops with 2BP01 ("cannot drop
-- type private.donor_giving_change because other objects depend on it") and
-- changes nothing; this file's Up applied before 20270187010000 stops with
-- 42704 because the type does not exist. Applying 20270187010000 again
-- creates its row type with USAGE for PUBLIC, the default for a new type,
-- until 20270196010000, which takes it away, is applied again too.
-- Down begins
-- BEGIN;
-- SET LOCAL lock_timeout = '2s';
-- SET LOCAL statement_timeout = '30s';
--
-- LOCK TABLE private.donor_giving IN SHARE ROW EXCLUSIVE MODE;
--
-- CREATE OR REPLACE FUNCTION private.maintain_donor_giving(
--   p_tenant_id uuid,
--   p_gift_ids uuid[],
--   p_new_gifts uuid[],
--   p_new_lines uuid[],
--   p_new_entries uuid[],
--   p_new_successors uuid[]
-- )
-- RETURNS void
-- LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = '' AS $$
-- DECLARE
--   v_changes private.donor_giving_change[];
--   v_keys bigint;
--   v_locked bigint;
--   v_init_donors uuid[];
--   v_init_currencies text[];
--   v_key record;
--   v_row private.donor_giving%ROWTYPE;
--   v_delta record;
--   v_last record;
--   v_named_last record;
-- BEGIN
--   IF p_tenant_id IS NULL
--      OR p_gift_ids IS NULL OR pg_catalog.array_position(p_gift_ids, NULL) IS NOT NULL THEN
--     RAISE EXCEPTION 'Name the organization and its changed gifts.' USING ERRCODE = '22004';
--   END IF;
--
--   IF pg_catalog.cardinality(p_gift_ids) = 0 THEN
--     RETURN;
--   END IF;
--
--   WITH before AS MATERIALIZED (
--     SELECT b.*
--       FROM private.donor_giving_gift_parts(
--              p_tenant_id, p_gift_ids, p_new_gifts, p_new_lines, p_new_entries, p_new_successors) AS b
--   ), after AS MATERIALIZED (
--     SELECT a.*
--       FROM private.donor_giving_gift_parts(
--              p_tenant_id, p_gift_ids, '{}'::uuid[], '{}'::uuid[], '{}'::uuid[], '{}'::uuid[]) AS a
--   ), compared AS (
--     SELECT a.posted_gift_id, a.donor_id, a.currency, a.gift_date,
--            a.designated_cents, a.fee_cover_cents,
--            a.designated_cents + a.fee_cover_cents > 0 AS counts,
--            a.designated_cents + a.fee_cover_cents > 0 AND NOT a.is_anonymous AS named,
--            COALESCE(b.designated_cents + b.fee_cover_cents > 0, false) AS counted,
--            COALESCE(b.designated_cents + b.fee_cover_cents > 0 AND NOT b.is_anonymous, false) AS was_named,
--            COALESCE(b.designated_cents, 0) AS before_designated,
--            COALESCE(b.fee_cover_cents, 0) AS before_fee_cover,
--            pg_catalog.cardinality(p_new_lines) > 0 AND COALESCE(b.replayed, false) AS inexact
--       FROM after AS a
--       LEFT JOIN before AS b ON b.posted_gift_id = a.posted_gift_id
--   ), changed AS (
--     SELECT c.posted_gift_id, c.donor_id, c.currency, c.gift_date,
--            c.designated_cents, c.fee_cover_cents, c.counts, c.named,
--            CASE WHEN c.counts THEN c.designated_cents ELSE 0 END
--              - CASE WHEN c.counted THEN c.before_designated ELSE 0 END AS designated_delta,
--            CASE WHEN c.counts THEN c.fee_cover_cents ELSE 0 END
--              - CASE WHEN c.counted THEN c.before_fee_cover ELSE 0 END AS fee_cover_delta,
--            (c.counts::integer - c.counted::integer)::bigint AS gift_count_delta,
--            CASE WHEN c.named THEN c.designated_cents ELSE 0 END
--              - CASE WHEN c.was_named THEN c.before_designated ELSE 0 END AS named_designated_delta,
--            CASE WHEN c.named THEN c.fee_cover_cents ELSE 0 END
--              - CASE WHEN c.was_named THEN c.before_fee_cover ELSE 0 END AS named_fee_cover_delta,
--            (c.named::integer - c.was_named::integer)::bigint AS named_gift_count_delta,
--            c.inexact
--       FROM compared AS c
--      WHERE c.inexact
--         OR (c.counts, c.named) IS DISTINCT FROM (c.counted, c.was_named)
--         OR (c.counts AND (c.designated_cents, c.fee_cover_cents)
--                          IS DISTINCT FROM (c.before_designated, c.before_fee_cover))
--   )
--   SELECT pg_catalog.array_agg(
--            ROW(c.posted_gift_id, c.donor_id, c.currency, c.gift_date,
--                c.designated_cents, c.fee_cover_cents, c.counts, c.named,
--                c.designated_delta, c.fee_cover_delta, c.gift_count_delta,
--                c.named_designated_delta, c.named_fee_cover_delta, c.named_gift_count_delta,
--                c.inexact)::private.donor_giving_change
--            ORDER BY c.donor_id, c.currency, c.posted_gift_id)
--     INTO v_changes
--     FROM changed AS c;
--
--   IF v_changes IS NULL THEN
--     RETURN;
--   END IF;
--
--   INSERT INTO private.donor_giving (tenant_id, donor_id, currency)
--   SELECT DISTINCT p_tenant_id, c.donor_id, c.currency
--     FROM pg_catalog.unnest(v_changes) AS c
--    ORDER BY 2, 3
--   ON CONFLICT (tenant_id, donor_id, currency) DO NOTHING;
--
--   SELECT pg_catalog.count(DISTINCT (c.donor_id, c.currency)) INTO v_keys
--     FROM pg_catalog.unnest(v_changes) AS c;
--
--   SELECT pg_catalog.count(*) INTO v_locked
--     FROM (
--       SELECT 1
--         FROM private.donor_giving AS dg
--        WHERE dg.tenant_id = p_tenant_id
--          AND (dg.donor_id, dg.currency) IN (SELECT c.donor_id, c.currency FROM pg_catalog.unnest(v_changes) AS c)
--        ORDER BY dg.donor_id, dg.currency
--          FOR UPDATE
--     ) AS l;
--
--   IF v_locked <> v_keys THEN
--     RAISE EXCEPTION 'A donor giving row is missing after it was created.' USING ERRCODE = '55000';
--   END IF;
--
--   SELECT pg_catalog.array_agg(dg.donor_id ORDER BY dg.donor_id, dg.currency),
--          pg_catalog.array_agg(dg.currency ORDER BY dg.donor_id, dg.currency)
--     INTO v_init_donors, v_init_currencies
--     FROM private.donor_giving AS dg
--    WHERE dg.tenant_id = p_tenant_id
--      AND (dg.donor_id, dg.currency) IN (SELECT c.donor_id, c.currency FROM pg_catalog.unnest(v_changes) AS c)
--      AND (NOT dg.ready OR EXISTS (
--            SELECT 1 FROM pg_catalog.unnest(v_changes) AS c
--             WHERE c.donor_id = dg.donor_id AND c.currency = dg.currency AND c.inexact));
--
--   IF v_init_donors IS NOT NULL THEN
--     UPDATE private.donor_giving AS dg SET
--       designated_cents = COALESCE(s.designated_cents, 0),
--       fee_cover_cents = COALESCE(s.fee_cover_cents, 0),
--       gift_count = COALESCE(s.gift_count, 0),
--       named_designated_cents = COALESCE(s.named_designated_cents, 0),
--       named_fee_cover_cents = COALESCE(s.named_fee_cover_cents, 0),
--       named_gift_count = COALESCE(s.named_gift_count, 0),
--       last_gift_date = s.last_gift_date,
--       last_gift_id = s.last_gift_id,
--       last_designated_cents = s.last_designated_cents,
--       last_fee_cover_cents = s.last_fee_cover_cents,
--       named_last_gift_date = s.named_last_gift_date,
--       named_last_gift_id = s.named_last_gift_id,
--       named_last_designated_cents = s.named_last_designated_cents,
--       named_last_fee_cover_cents = s.named_last_fee_cover_cents,
--       ready = true,
--       updated_at = pg_catalog.clock_timestamp()
--       FROM ROWS FROM (pg_catalog.unnest(v_init_donors), pg_catalog.unnest(v_init_currencies)) AS k(donor_id, currency)
--       LEFT JOIN private.compute_donor_giving_snapshot(p_tenant_id, v_init_donors) AS s
--         ON s.donor_id = k.donor_id AND s.currency = k.currency
--      WHERE dg.tenant_id = p_tenant_id AND dg.donor_id = k.donor_id AND dg.currency = k.currency;
--   END IF;
--
--   FOR v_key IN
--     SELECT DISTINCT c.donor_id, c.currency
--       FROM pg_catalog.unnest(v_changes) AS c
--      WHERE NOT EXISTS (
--        SELECT 1
--          FROM ROWS FROM (pg_catalog.unnest(v_init_donors), pg_catalog.unnest(v_init_currencies)) AS k(donor_id, currency)
--         WHERE k.donor_id = c.donor_id AND k.currency = c.currency)
--      ORDER BY c.donor_id, c.currency
--   LOOP
--     SELECT * INTO STRICT v_row
--       FROM private.donor_giving AS dg
--      WHERE dg.tenant_id = p_tenant_id AND dg.donor_id = v_key.donor_id AND dg.currency = v_key.currency;
--
--     SELECT pg_catalog.sum(c.designated_delta)::bigint AS designated,
--            pg_catalog.sum(c.fee_cover_delta)::bigint AS fee_cover,
--            pg_catalog.sum(c.gift_count_delta)::bigint AS gifts,
--            pg_catalog.sum(c.named_designated_delta)::bigint AS named_designated,
--            pg_catalog.sum(c.named_fee_cover_delta)::bigint AS named_fee_cover,
--            pg_catalog.sum(c.named_gift_count_delta)::bigint AS named_gifts,
--            pg_catalog.bool_or(c.posted_gift_id = v_row.last_gift_id AND NOT c.counts) AS lost,
--            pg_catalog.bool_or(c.posted_gift_id = v_row.named_last_gift_id AND NOT c.named) AS named_lost
--       INTO v_delta
--       FROM pg_catalog.unnest(v_changes) AS c
--      WHERE c.donor_id = v_key.donor_id AND c.currency = v_key.currency;
--
--     IF v_row.designated_cents + v_delta.designated < 0
--        OR v_row.fee_cover_cents + v_delta.fee_cover < 0
--        OR v_row.gift_count + v_delta.gifts < 0
--        OR v_row.named_designated_cents + v_delta.named_designated < 0
--        OR v_row.named_fee_cover_cents + v_delta.named_fee_cover < 0
--        OR v_row.named_gift_count + v_delta.named_gifts < 0 THEN
--       RAISE EXCEPTION 'A donor giving figure would fall below zero.' USING ERRCODE = '23514';
--     END IF;
--
--     IF v_delta.lost THEN
--       SELECT w.gift_date, w.gift_id, w.designated_cents, w.fee_cover_cents INTO v_last
--         FROM private.donor_giving_last_gift(p_tenant_id, v_key.donor_id, v_key.currency, false) AS w;
--     ELSE
--       SELECT w.gift_date, w.gift_id, w.designated_cents, w.fee_cover_cents INTO v_last
--         FROM (
--           SELECT v_row.last_gift_date AS gift_date, v_row.last_gift_id AS gift_id,
--                  COALESCE(c.designated_cents, v_row.last_designated_cents) AS designated_cents,
--                  COALESCE(c.fee_cover_cents, v_row.last_fee_cover_cents) AS fee_cover_cents
--             FROM (SELECT 1) AS stored
--             LEFT JOIN pg_catalog.unnest(v_changes) AS c ON c.posted_gift_id = v_row.last_gift_id
--            WHERE v_row.last_gift_id IS NOT NULL
--           UNION ALL
--           SELECT c.gift_date, c.posted_gift_id, c.designated_cents, c.fee_cover_cents
--             FROM pg_catalog.unnest(v_changes) AS c
--            WHERE c.donor_id = v_key.donor_id AND c.currency = v_key.currency AND c.counts
--         ) AS w
--        ORDER BY w.gift_date DESC, w.gift_id DESC
--        LIMIT 1;
--     END IF;
--
--     IF v_delta.named_lost THEN
--       SELECT w.gift_date, w.gift_id, w.designated_cents, w.fee_cover_cents INTO v_named_last
--         FROM private.donor_giving_last_gift(p_tenant_id, v_key.donor_id, v_key.currency, true) AS w;
--     ELSE
--       SELECT w.gift_date, w.gift_id, w.designated_cents, w.fee_cover_cents INTO v_named_last
--         FROM (
--           SELECT v_row.named_last_gift_date AS gift_date, v_row.named_last_gift_id AS gift_id,
--                  COALESCE(c.designated_cents, v_row.named_last_designated_cents) AS designated_cents,
--                  COALESCE(c.fee_cover_cents, v_row.named_last_fee_cover_cents) AS fee_cover_cents
--             FROM (SELECT 1) AS stored
--             LEFT JOIN pg_catalog.unnest(v_changes) AS c ON c.posted_gift_id = v_row.named_last_gift_id
--            WHERE v_row.named_last_gift_id IS NOT NULL
--           UNION ALL
--           SELECT c.gift_date, c.posted_gift_id, c.designated_cents, c.fee_cover_cents
--             FROM pg_catalog.unnest(v_changes) AS c
--            WHERE c.donor_id = v_key.donor_id AND c.currency = v_key.currency AND c.named
--         ) AS w
--        ORDER BY w.gift_date DESC, w.gift_id DESC
--        LIMIT 1;
--     END IF;
--
--     UPDATE private.donor_giving AS dg SET
--       designated_cents = dg.designated_cents + v_delta.designated,
--       fee_cover_cents = dg.fee_cover_cents + v_delta.fee_cover,
--       gift_count = dg.gift_count + v_delta.gifts,
--       named_designated_cents = dg.named_designated_cents + v_delta.named_designated,
--       named_fee_cover_cents = dg.named_fee_cover_cents + v_delta.named_fee_cover,
--       named_gift_count = dg.named_gift_count + v_delta.named_gifts,
--       last_gift_date = v_last.gift_date,
--       last_gift_id = v_last.gift_id,
--       last_designated_cents = v_last.designated_cents,
--       last_fee_cover_cents = v_last.fee_cover_cents,
--       named_last_gift_date = v_named_last.gift_date,
--       named_last_gift_id = v_named_last.gift_id,
--       named_last_designated_cents = v_named_last.designated_cents,
--       named_last_fee_cover_cents = v_named_last.fee_cover_cents,
--       updated_at = pg_catalog.clock_timestamp()
--      WHERE dg.tenant_id = p_tenant_id AND dg.donor_id = v_key.donor_id AND dg.currency = v_key.currency;
--   END LOOP;
-- END $$;
--
-- DROP FUNCTION private.check_giving_month_coverage(uuid);
-- DROP FUNCTION private.rebuild_giving_month(uuid,text,date,smallint,integer);
-- DROP FUNCTION private.rebuild_giving_month_bucket(uuid,text,date,smallint);
-- DROP FUNCTION private.maintain_giving_month(uuid,private.donor_giving_change[]);
-- DROP FUNCTION private.compute_giving_month_bucket(uuid,text,date,smallint);
-- DROP FUNCTION private.giving_month_shard(uuid);
-- DROP TABLE private.giving_month;
-- COMMIT;
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE private.giving_month (
  tenant_id uuid NOT NULL
    CONSTRAINT giving_month_tenant_id_fkey REFERENCES public.tenants(id) ON DELETE RESTRICT,
  currency text NOT NULL
    CONSTRAINT giving_month_currency_check CHECK (currency ~ '^[a-z]{3}$'),
  month_start date NOT NULL
    CONSTRAINT giving_month_start_check
      CHECK (pg_catalog.isfinite(month_start) AND EXTRACT(DAY FROM month_start) = 1),
  shard smallint NOT NULL
    CONSTRAINT giving_month_shard_check CHECK (shard BETWEEN 0 AND 15),
  designated_cents bigint NOT NULL DEFAULT 0
    CONSTRAINT giving_month_designated_check CHECK (designated_cents >= 0),
  fee_cover_cents bigint NOT NULL DEFAULT 0
    CONSTRAINT giving_month_fee_cover_check CHECK (fee_cover_cents >= 0),
  gift_count bigint NOT NULL DEFAULT 0
    CONSTRAINT giving_month_gift_count_check CHECK (gift_count >= 0),
  ready boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT giving_month_count_balance_check CHECK (
    (gift_count = 0 AND designated_cents = 0 AND fee_cover_cents = 0)
    OR (gift_count > 0 AND designated_cents + fee_cover_cents >= gift_count)
  ),
  CONSTRAINT giving_month_pkey PRIMARY KEY (tenant_id, currency, month_start, shard)
);
ALTER TABLE private.giving_month OWNER TO postgres;
ALTER TABLE private.giving_month ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.giving_month FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.giving_month
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

-- The shard of a donor's gifts: the first byte of the donor ID modulo 16.
CREATE FUNCTION private.giving_month_shard(p_donor_id uuid)
RETURNS smallint
LANGUAGE sql IMMUTABLE STRICT PARALLEL UNSAFE SECURITY INVOKER SET search_path = '' AS $$
  SELECT (pg_catalog.get_byte(pg_catalog.uuid_send(p_donor_id), 0) % 16)::smallint
$$;
ALTER FUNCTION private.giving_month_shard(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.giving_month_shard(uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

-- One bucket's figures from the whole posted ledger, through the reducer the
-- donor giving upkeep and rebuild share: the gifts of the month (a half-open
-- range of gift dates) in the currency and shard, summed where they count.
CREATE FUNCTION private.compute_giving_month_bucket(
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
ALTER FUNCTION private.compute_giving_month_bucket(uuid,text,date,smallint) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.compute_giving_month_bucket(uuid,text,date,smallint)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

-- Applies one statement's gift changes, as private.maintain_donor_giving has
-- worked them out, to the month buckets of one organization. Only changes to
-- a summed figure, or with an untrusted before image, take part. The buckets
-- are created if missing and locked one at a time in (currency, month, shard)
-- order, as the rebuild does, so the statement never holds a bucket it
-- created while it waits for one that sorts before it; a row deleted by a
-- rebuild between the insert and the lock is created again once. A bucket that
-- is not ready, or that holds an untrusted change, is filled from the whole
-- ledger and its delta is not added; a ready bucket gets the summed delta,
-- refused with 23514 below zero.
CREATE FUNCTION private.maintain_giving_month(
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
ALTER FUNCTION private.maintain_giving_month(uuid,private.donor_giving_change[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.maintain_giving_month(uuid,private.donor_giving_change[])
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

-- Rebuilds one bucket. Its row is created if missing and locked first; a
-- later statement, which sees every writer that committed while the lock
-- waited, fills it from the ledger, or deletes it when the bucket has no
-- posted gift. A writer that comes after waits on the row and adds its delta
-- to the rebuilt figure.
CREATE FUNCTION private.rebuild_giving_month_bucket(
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
ALTER FUNCTION private.rebuild_giving_month_bucket(uuid,text,date,smallint) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.rebuild_giving_month_bucket(uuid,text,date,smallint)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

-- One batch of one organization's buckets strictly after the cursor, in
-- (currency, month, shard) order: every bucket a posted gift falls in and
-- every stored row. Each is rebuilt in that order. Returns the last bucket
-- rebuilt, or no row when none is left. The cursor is all three values or
-- none.
CREATE FUNCTION private.rebuild_giving_month(
  p_tenant_id uuid,
  p_after_currency text DEFAULT NULL,
  p_after_month date DEFAULT NULL,
  p_after_shard smallint DEFAULT NULL,
  p_batch_size integer DEFAULT 1
)
RETURNS TABLE(currency text, month_start date, shard smallint)
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_key record;
  v_last_currency text;
  v_last_month date;
  v_last_shard smallint;
BEGIN
  IF p_tenant_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.tenants AS t WHERE t.id = p_tenant_id) THEN
    RAISE EXCEPTION 'Name an existing organization to rebuild.' USING ERRCODE = '22023';
  END IF;

  IF p_batch_size IS NULL OR p_batch_size < 1 OR p_batch_size > 16 THEN
    RAISE EXCEPTION 'The batch size must be between 1 and 16.' USING ERRCODE = '22023';
  END IF;

  IF NOT ((p_after_currency IS NULL AND p_after_month IS NULL AND p_after_shard IS NULL)
          OR (p_after_currency IS NOT NULL AND p_after_month IS NOT NULL AND p_after_shard IS NOT NULL)) THEN
    RAISE EXCEPTION 'Give the whole cursor (currency, month and shard) or none of it.' USING ERRCODE = '22023';
  END IF;

  IF p_after_month IS NOT NULL
     AND (NOT pg_catalog.isfinite(p_after_month) OR EXTRACT(DAY FROM p_after_month) <> 1) THEN
    RAISE EXCEPTION 'The cursor month must be the first day of a month.' USING ERRCODE = '22023';
  END IF;

  IF p_after_shard IS NOT NULL AND (p_after_shard < 0 OR p_after_shard > 15) THEN
    RAISE EXCEPTION 'The cursor shard must be between 0 and 15.' USING ERRCODE = '22023';
  END IF;

  FOR v_key IN
    SELECT k.currency, k.month_start, k.shard
      FROM (
        SELECT g.currency,
               pg_catalog.date_trunc('month', g.gift_date::timestamp)::date AS month_start,
               private.giving_month_shard(g.donor_id) AS shard
          FROM public.posted_gifts AS g
         WHERE g.tenant_id = p_tenant_id
           AND (p_after_currency IS NULL
                OR g.currency > p_after_currency
                OR (g.currency = p_after_currency AND g.gift_date >= p_after_month))
        UNION
        SELECT gm.currency, gm.month_start, gm.shard
          FROM private.giving_month AS gm
         WHERE gm.tenant_id = p_tenant_id
      ) AS k
     WHERE p_after_currency IS NULL
        OR (k.currency, k.month_start, k.shard) > (p_after_currency, p_after_month, p_after_shard)
     ORDER BY k.currency, k.month_start, k.shard
     LIMIT p_batch_size
  LOOP
    PERFORM private.rebuild_giving_month_bucket(p_tenant_id, v_key.currency, v_key.month_start, v_key.shard);
    v_last_currency := v_key.currency;
    v_last_month := v_key.month_start;
    v_last_shard := v_key.shard;
  END LOOP;

  IF v_last_currency IS NOT NULL THEN
    currency := v_last_currency;
    month_start := v_last_month;
    shard := v_last_shard;
    RETURN NEXT;
  END IF;
END $$;
ALTER FUNCTION private.rebuild_giving_month(uuid,text,date,smallint,integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.rebuild_giving_month(uuid,text,date,smallint,integer)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

-- The bucket law. Every bucket is recomputed from the posted ledger on its
-- own, as private.check_donor_giving_coverage recomputes donor rows: void and
-- anonymity from private.posted_gift_revision_state, designated parts from
-- private.posted_gift_current_lines, the fee cover part from each fee line's
-- balance summed once per gift, and the shard from the donor ID's first byte.
-- It never calls the reducer the upkeep and the rebuild share. The expected
-- buckets are every (currency, month, shard) of the organization's posted
-- gifts, so a month emptied by refunds or a void is expected at zero, ready.
-- Expected and stored rows are compared both ways (EXCEPT ALL) over the three
-- figures and ready = true. One row of counts leaves it, nothing else.
CREATE FUNCTION private.check_giving_month_coverage(p_tenant_id uuid)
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
ALTER FUNCTION private.check_giving_month_coverage(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.check_giving_month_coverage(uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

-- Ledger writers that are already open finish before the maintainer is
-- replaced, the tables taken in the order the writers take them; a later
-- writer waits for this file and runs the new body.
LOCK TABLE public.posted_gifts IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.posted_gift_lines IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.posted_gift_successors IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.posted_gift_entries IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE private.donor_giving IN SHARE ROW EXCLUSIVE MODE;

-- private.maintain_donor_giving as 20270187010000 created it, replaced whole
-- with every mark restated, plus one last step: the same changes go to the
-- month buckets, after the donor giving rows are locked and written.
CREATE OR REPLACE FUNCTION private.maintain_donor_giving(
  p_tenant_id uuid,
  p_gift_ids uuid[],
  p_new_gifts uuid[],
  p_new_lines uuid[],
  p_new_entries uuid[],
  p_new_successors uuid[]
)
RETURNS void
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_changes private.donor_giving_change[];
  v_keys bigint;
  v_locked bigint;
  v_init_donors uuid[];
  v_init_currencies text[];
  v_key record;
  v_row private.donor_giving%ROWTYPE;
  v_delta record;
  v_last record;
  v_named_last record;
BEGIN
  IF p_tenant_id IS NULL
     OR p_gift_ids IS NULL OR pg_catalog.array_position(p_gift_ids, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'Name the organization and its changed gifts.' USING ERRCODE = '22004';
  END IF;

  IF pg_catalog.cardinality(p_gift_ids) = 0 THEN
    RETURN;
  END IF;

  WITH before AS MATERIALIZED (
    SELECT b.*
      FROM private.donor_giving_gift_parts(
             p_tenant_id, p_gift_ids, p_new_gifts, p_new_lines, p_new_entries, p_new_successors) AS b
  ), after AS MATERIALIZED (
    SELECT a.*
      FROM private.donor_giving_gift_parts(
             p_tenant_id, p_gift_ids, '{}'::uuid[], '{}'::uuid[], '{}'::uuid[], '{}'::uuid[]) AS a
  ), compared AS (
    SELECT a.posted_gift_id, a.donor_id, a.currency, a.gift_date,
           a.designated_cents, a.fee_cover_cents,
           a.designated_cents + a.fee_cover_cents > 0 AS counts,
           a.designated_cents + a.fee_cover_cents > 0 AND NOT a.is_anonymous AS named,
           COALESCE(b.designated_cents + b.fee_cover_cents > 0, false) AS counted,
           COALESCE(b.designated_cents + b.fee_cover_cents > 0 AND NOT b.is_anonymous, false) AS was_named,
           COALESCE(b.designated_cents, 0) AS before_designated,
           COALESCE(b.fee_cover_cents, 0) AS before_fee_cover,
           pg_catalog.cardinality(p_new_lines) > 0 AND COALESCE(b.replayed, false) AS inexact
      FROM after AS a
      LEFT JOIN before AS b ON b.posted_gift_id = a.posted_gift_id
  ), changed AS (
    SELECT c.posted_gift_id, c.donor_id, c.currency, c.gift_date,
           c.designated_cents, c.fee_cover_cents, c.counts, c.named,
           CASE WHEN c.counts THEN c.designated_cents ELSE 0 END
             - CASE WHEN c.counted THEN c.before_designated ELSE 0 END AS designated_delta,
           CASE WHEN c.counts THEN c.fee_cover_cents ELSE 0 END
             - CASE WHEN c.counted THEN c.before_fee_cover ELSE 0 END AS fee_cover_delta,
           (c.counts::integer - c.counted::integer)::bigint AS gift_count_delta,
           CASE WHEN c.named THEN c.designated_cents ELSE 0 END
             - CASE WHEN c.was_named THEN c.before_designated ELSE 0 END AS named_designated_delta,
           CASE WHEN c.named THEN c.fee_cover_cents ELSE 0 END
             - CASE WHEN c.was_named THEN c.before_fee_cover ELSE 0 END AS named_fee_cover_delta,
           (c.named::integer - c.was_named::integer)::bigint AS named_gift_count_delta,
           c.inexact
      FROM compared AS c
     WHERE c.inexact
        OR (c.counts, c.named) IS DISTINCT FROM (c.counted, c.was_named)
        OR (c.counts AND (c.designated_cents, c.fee_cover_cents)
                         IS DISTINCT FROM (c.before_designated, c.before_fee_cover))
  )
  SELECT pg_catalog.array_agg(
           ROW(c.posted_gift_id, c.donor_id, c.currency, c.gift_date,
               c.designated_cents, c.fee_cover_cents, c.counts, c.named,
               c.designated_delta, c.fee_cover_delta, c.gift_count_delta,
               c.named_designated_delta, c.named_fee_cover_delta, c.named_gift_count_delta,
               c.inexact)::private.donor_giving_change
           ORDER BY c.donor_id, c.currency, c.posted_gift_id)
    INTO v_changes
    FROM changed AS c;

  IF v_changes IS NULL THEN
    RETURN;
  END IF;

  INSERT INTO private.donor_giving (tenant_id, donor_id, currency)
  SELECT DISTINCT p_tenant_id, c.donor_id, c.currency
    FROM pg_catalog.unnest(v_changes) AS c
   ORDER BY 2, 3
  ON CONFLICT (tenant_id, donor_id, currency) DO NOTHING;

  SELECT pg_catalog.count(DISTINCT (c.donor_id, c.currency)) INTO v_keys
    FROM pg_catalog.unnest(v_changes) AS c;

  SELECT pg_catalog.count(*) INTO v_locked
    FROM (
      SELECT 1
        FROM private.donor_giving AS dg
       WHERE dg.tenant_id = p_tenant_id
         AND (dg.donor_id, dg.currency) IN (SELECT c.donor_id, c.currency FROM pg_catalog.unnest(v_changes) AS c)
       ORDER BY dg.donor_id, dg.currency
         FOR UPDATE
    ) AS l;

  IF v_locked <> v_keys THEN
    RAISE EXCEPTION 'A donor giving row is missing after it was created.' USING ERRCODE = '55000';
  END IF;

  SELECT pg_catalog.array_agg(dg.donor_id ORDER BY dg.donor_id, dg.currency),
         pg_catalog.array_agg(dg.currency ORDER BY dg.donor_id, dg.currency)
    INTO v_init_donors, v_init_currencies
    FROM private.donor_giving AS dg
   WHERE dg.tenant_id = p_tenant_id
     AND (dg.donor_id, dg.currency) IN (SELECT c.donor_id, c.currency FROM pg_catalog.unnest(v_changes) AS c)
     AND (NOT dg.ready OR EXISTS (
           SELECT 1 FROM pg_catalog.unnest(v_changes) AS c
            WHERE c.donor_id = dg.donor_id AND c.currency = dg.currency AND c.inexact));

  IF v_init_donors IS NOT NULL THEN
    UPDATE private.donor_giving AS dg SET
      designated_cents = COALESCE(s.designated_cents, 0),
      fee_cover_cents = COALESCE(s.fee_cover_cents, 0),
      gift_count = COALESCE(s.gift_count, 0),
      named_designated_cents = COALESCE(s.named_designated_cents, 0),
      named_fee_cover_cents = COALESCE(s.named_fee_cover_cents, 0),
      named_gift_count = COALESCE(s.named_gift_count, 0),
      last_gift_date = s.last_gift_date,
      last_gift_id = s.last_gift_id,
      last_designated_cents = s.last_designated_cents,
      last_fee_cover_cents = s.last_fee_cover_cents,
      named_last_gift_date = s.named_last_gift_date,
      named_last_gift_id = s.named_last_gift_id,
      named_last_designated_cents = s.named_last_designated_cents,
      named_last_fee_cover_cents = s.named_last_fee_cover_cents,
      ready = true,
      updated_at = pg_catalog.clock_timestamp()
      FROM ROWS FROM (pg_catalog.unnest(v_init_donors), pg_catalog.unnest(v_init_currencies)) AS k(donor_id, currency)
      LEFT JOIN private.compute_donor_giving_snapshot(p_tenant_id, v_init_donors) AS s
        ON s.donor_id = k.donor_id AND s.currency = k.currency
     WHERE dg.tenant_id = p_tenant_id AND dg.donor_id = k.donor_id AND dg.currency = k.currency;
  END IF;

  FOR v_key IN
    SELECT DISTINCT c.donor_id, c.currency
      FROM pg_catalog.unnest(v_changes) AS c
     WHERE NOT EXISTS (
       SELECT 1
         FROM ROWS FROM (pg_catalog.unnest(v_init_donors), pg_catalog.unnest(v_init_currencies)) AS k(donor_id, currency)
        WHERE k.donor_id = c.donor_id AND k.currency = c.currency)
     ORDER BY c.donor_id, c.currency
  LOOP
    SELECT * INTO STRICT v_row
      FROM private.donor_giving AS dg
     WHERE dg.tenant_id = p_tenant_id AND dg.donor_id = v_key.donor_id AND dg.currency = v_key.currency;

    SELECT pg_catalog.sum(c.designated_delta)::bigint AS designated,
           pg_catalog.sum(c.fee_cover_delta)::bigint AS fee_cover,
           pg_catalog.sum(c.gift_count_delta)::bigint AS gifts,
           pg_catalog.sum(c.named_designated_delta)::bigint AS named_designated,
           pg_catalog.sum(c.named_fee_cover_delta)::bigint AS named_fee_cover,
           pg_catalog.sum(c.named_gift_count_delta)::bigint AS named_gifts,
           pg_catalog.bool_or(c.posted_gift_id = v_row.last_gift_id AND NOT c.counts) AS lost,
           pg_catalog.bool_or(c.posted_gift_id = v_row.named_last_gift_id AND NOT c.named) AS named_lost
      INTO v_delta
      FROM pg_catalog.unnest(v_changes) AS c
     WHERE c.donor_id = v_key.donor_id AND c.currency = v_key.currency;

    IF v_row.designated_cents + v_delta.designated < 0
       OR v_row.fee_cover_cents + v_delta.fee_cover < 0
       OR v_row.gift_count + v_delta.gifts < 0
       OR v_row.named_designated_cents + v_delta.named_designated < 0
       OR v_row.named_fee_cover_cents + v_delta.named_fee_cover < 0
       OR v_row.named_gift_count + v_delta.named_gifts < 0 THEN
      RAISE EXCEPTION 'A donor giving figure would fall below zero.' USING ERRCODE = '23514';
    END IF;

    IF v_delta.lost THEN
      SELECT w.gift_date, w.gift_id, w.designated_cents, w.fee_cover_cents INTO v_last
        FROM private.donor_giving_last_gift(p_tenant_id, v_key.donor_id, v_key.currency, false) AS w;
    ELSE
      SELECT w.gift_date, w.gift_id, w.designated_cents, w.fee_cover_cents INTO v_last
        FROM (
          SELECT v_row.last_gift_date AS gift_date, v_row.last_gift_id AS gift_id,
                 COALESCE(c.designated_cents, v_row.last_designated_cents) AS designated_cents,
                 COALESCE(c.fee_cover_cents, v_row.last_fee_cover_cents) AS fee_cover_cents
            FROM (SELECT 1) AS stored
            LEFT JOIN pg_catalog.unnest(v_changes) AS c ON c.posted_gift_id = v_row.last_gift_id
           WHERE v_row.last_gift_id IS NOT NULL
          UNION ALL
          SELECT c.gift_date, c.posted_gift_id, c.designated_cents, c.fee_cover_cents
            FROM pg_catalog.unnest(v_changes) AS c
           WHERE c.donor_id = v_key.donor_id AND c.currency = v_key.currency AND c.counts
        ) AS w
       ORDER BY w.gift_date DESC, w.gift_id DESC
       LIMIT 1;
    END IF;

    IF v_delta.named_lost THEN
      SELECT w.gift_date, w.gift_id, w.designated_cents, w.fee_cover_cents INTO v_named_last
        FROM private.donor_giving_last_gift(p_tenant_id, v_key.donor_id, v_key.currency, true) AS w;
    ELSE
      SELECT w.gift_date, w.gift_id, w.designated_cents, w.fee_cover_cents INTO v_named_last
        FROM (
          SELECT v_row.named_last_gift_date AS gift_date, v_row.named_last_gift_id AS gift_id,
                 COALESCE(c.designated_cents, v_row.named_last_designated_cents) AS designated_cents,
                 COALESCE(c.fee_cover_cents, v_row.named_last_fee_cover_cents) AS fee_cover_cents
            FROM (SELECT 1) AS stored
            LEFT JOIN pg_catalog.unnest(v_changes) AS c ON c.posted_gift_id = v_row.named_last_gift_id
           WHERE v_row.named_last_gift_id IS NOT NULL
          UNION ALL
          SELECT c.gift_date, c.posted_gift_id, c.designated_cents, c.fee_cover_cents
            FROM pg_catalog.unnest(v_changes) AS c
           WHERE c.donor_id = v_key.donor_id AND c.currency = v_key.currency AND c.named
        ) AS w
       ORDER BY w.gift_date DESC, w.gift_id DESC
       LIMIT 1;
    END IF;

    UPDATE private.donor_giving AS dg SET
      designated_cents = dg.designated_cents + v_delta.designated,
      fee_cover_cents = dg.fee_cover_cents + v_delta.fee_cover,
      gift_count = dg.gift_count + v_delta.gifts,
      named_designated_cents = dg.named_designated_cents + v_delta.named_designated,
      named_fee_cover_cents = dg.named_fee_cover_cents + v_delta.named_fee_cover,
      named_gift_count = dg.named_gift_count + v_delta.named_gifts,
      last_gift_date = v_last.gift_date,
      last_gift_id = v_last.gift_id,
      last_designated_cents = v_last.designated_cents,
      last_fee_cover_cents = v_last.fee_cover_cents,
      named_last_gift_date = v_named_last.gift_date,
      named_last_gift_id = v_named_last.gift_id,
      named_last_designated_cents = v_named_last.designated_cents,
      named_last_fee_cover_cents = v_named_last.fee_cover_cents,
      updated_at = pg_catalog.clock_timestamp()
     WHERE dg.tenant_id = p_tenant_id AND dg.donor_id = v_key.donor_id AND dg.currency = v_key.currency;
  END LOOP;

  PERFORM private.maintain_giving_month(p_tenant_id, v_changes);
END $$;

COMMIT;
