-- AL-2681 / AL-2671. Keep private.donor_giving equal to what its rebuild
-- computes after every ledger change. One AFTER INSERT statement trigger on
-- each of posted_gifts, posted_gift_lines, posted_gift_entries and
-- posted_gift_successors hands its transition rows, by organization, to one
-- private maintainer. No reader moves to the table, no row is backfilled and
-- nothing a posting, refund, dispute or correction books changes.
--
-- One reducer gives every gift's parts, for the rebuild and the maintainer
-- alike. For each affected gift the maintainer reduces the gift as it was
-- before the statement, leaving out only that statement's rows of the table
-- it inserted into, including inside the historical replay, and as it is
-- now. Changed contributions are summed per donor and currency and added to
-- the stored row under its lock, never clamped: a negative result stops the
-- statement. A key that is missing or not ready is filled from the whole
-- ledger under the same lock and its delta is not added again; so is a key
-- whose before image the replay cannot give, a new line on a gift with
-- historical entries. The last gift of each audience is kept from the stored
-- winner and the changed gifts; when the winner stops counting, the donor's
-- gifts are searched newest first, 100 at a time.
--
-- Locks: a command's own locks come first and stay as they are. Each
-- statement then creates any missing row with a unique insert that ignores
-- conflicts and locks its rows in (organization, donor, currency) order, the
-- order the rebuild uses. The rebuild now writes only rows it has locked:
-- when its ledger read finds a currency it did not lock, it releases what it
-- locked and starts the batch again with that key. Creating the triggers
-- takes SHARE ROW EXCLUSIVE on the four ledger tables, bounded by a short
-- lock wait.
--
-- A stored row can be trusted only while these triggers have existed without
-- a break since it was filled. Creating them therefore marks every stored row
-- not ready, under the same locks, so that no ledger write falls in between:
-- the first write to a key, or a rebuild, fills it from the whole ledger. On
-- a first apply the table is empty. After a Down and a second apply, this is
-- what keeps a later change from being added to a figure that missed the
-- writes made while the triggers were gone.
--
-- A rebuild that is still open could hold rows this file cannot see. The
-- lock on the stored table, taken before the triggers are created and bounded
-- by the same short lock wait, waits for it to end, so its rows are marked
-- too. A rebuild that starts later waits for this file to commit; it always
-- writes to the stored table before it reads the ledger, so it then reads
-- with the triggers in place.
--
-- Down drops the triggers, the new functions and their row type, and
-- restores the reducer and the rebuild from 20270183010000.
-- Down begins
-- BEGIN;
-- SET LOCAL lock_timeout = '2s';
-- SET LOCAL statement_timeout = '30s';
--
-- DROP TRIGGER posted_gift_successors_donor_giving ON public.posted_gift_successors;
-- DROP TRIGGER posted_gift_entries_donor_giving ON public.posted_gift_entries;
-- DROP TRIGGER posted_gift_lines_donor_giving ON public.posted_gift_lines;
-- DROP TRIGGER posted_gifts_donor_giving ON public.posted_gifts;
-- DROP FUNCTION private.donor_giving_after_successors();
-- DROP FUNCTION private.donor_giving_after_entries();
-- DROP FUNCTION private.donor_giving_after_lines();
-- DROP FUNCTION private.donor_giving_after_gifts();
-- DROP FUNCTION private.maintain_donor_giving(uuid,uuid[],uuid[],uuid[],uuid[],uuid[]);
-- DROP TYPE private.donor_giving_change;
-- DROP FUNCTION private.donor_giving_last_gift(uuid,uuid,text,boolean);
--
-- CREATE OR REPLACE FUNCTION private.compute_donor_giving_snapshot(p_tenant_id uuid, p_donor_ids uuid[])
-- RETURNS TABLE(
--   donor_id uuid,
--   currency text,
--   designated_cents bigint,
--   fee_cover_cents bigint,
--   gift_count bigint,
--   named_designated_cents bigint,
--   named_fee_cover_cents bigint,
--   named_gift_count bigint,
--   last_gift_date date,
--   last_gift_id uuid,
--   last_designated_cents bigint,
--   last_fee_cover_cents bigint,
--   named_last_gift_date date,
--   named_last_gift_id uuid,
--   named_last_designated_cents bigint,
--   named_last_fee_cover_cents bigint
-- )
-- LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = '' AS $$
--   WITH gifts AS MATERIALIZED (
--     SELECT g.donor_id, g.currency, g.id, g.gift_date, state.is_anonymous,
--            CASE WHEN state.is_void THEN 0::bigint ELSE designated.cents END AS designated,
--            CASE WHEN state.is_void THEN 0::bigint ELSE fee.cents END AS fee_cover
--       FROM public.posted_gifts AS g
--       JOIN LATERAL (
--         SELECT rs.is_anonymous, rs.is_void
--           FROM private.posted_gift_revision_state AS rs
--          WHERE rs.tenant_id = g.tenant_id AND rs.posted_gift_id = g.id
--          LIMIT 1
--       ) AS state ON true
--       CROSS JOIN LATERAL (
--         SELECT COALESCE(pg_catalog.sum(v.effective_amount_cents), 0)::bigint AS cents
--           FROM private.posted_gift_current_lines AS v
--          WHERE v.tenant_id = g.tenant_id AND v.posted_gift_id = g.id
--       ) AS designated
--       CROSS JOIN LATERAL (
--         SELECT COALESCE(pg_catalog.sum(GREATEST(0, l.amount + COALESCE((
--                  SELECT pg_catalog.sum(e.amount_delta_cents)
--                    FROM public.posted_gift_entries AS e
--                   WHERE e.tenant_id = l.tenant_id AND e.posted_gift_id = l.posted_gift_id
--                     AND e.posted_gift_line_id = l.id), 0))), 0)::bigint AS cents
--           FROM public.posted_gift_lines AS l
--          WHERE l.tenant_id = g.tenant_id AND l.posted_gift_id = g.id AND l.is_fee_cover
--       ) AS fee
--      WHERE g.tenant_id = p_tenant_id
--        AND g.donor_id = ANY (p_donor_ids)
--   ), counted AS (
--     SELECT gifts.*, gifts.designated + gifts.fee_cover > 0 AS positive
--       FROM gifts
--   ), totals AS (
--     SELECT c.donor_id, c.currency,
--            COALESCE(pg_catalog.sum(c.designated) FILTER (WHERE c.positive), 0)::bigint AS designated_cents,
--            COALESCE(pg_catalog.sum(c.fee_cover) FILTER (WHERE c.positive), 0)::bigint AS fee_cover_cents,
--            pg_catalog.count(*) FILTER (WHERE c.positive) AS gift_count,
--            COALESCE(pg_catalog.sum(c.designated) FILTER (WHERE c.positive AND NOT c.is_anonymous), 0)::bigint
--              AS named_designated_cents,
--            COALESCE(pg_catalog.sum(c.fee_cover) FILTER (WHERE c.positive AND NOT c.is_anonymous), 0)::bigint
--              AS named_fee_cover_cents,
--            pg_catalog.count(*) FILTER (WHERE c.positive AND NOT c.is_anonymous) AS named_gift_count
--       FROM counted AS c
--      GROUP BY c.donor_id, c.currency
--   ), last_all AS (
--     SELECT DISTINCT ON (c.donor_id, c.currency) c.donor_id, c.currency, c.gift_date, c.id, c.designated, c.fee_cover
--       FROM counted AS c
--      WHERE c.positive
--      ORDER BY c.donor_id, c.currency, c.gift_date DESC, c.id DESC
--   ), last_named AS (
--     SELECT DISTINCT ON (c.donor_id, c.currency) c.donor_id, c.currency, c.gift_date, c.id, c.designated, c.fee_cover
--       FROM counted AS c
--      WHERE c.positive AND NOT c.is_anonymous
--      ORDER BY c.donor_id, c.currency, c.gift_date DESC, c.id DESC
--   )
--   SELECT t.donor_id, t.currency,
--          t.designated_cents, t.fee_cover_cents, t.gift_count,
--          t.named_designated_cents, t.named_fee_cover_cents, t.named_gift_count,
--          a.gift_date, a.id, a.designated, a.fee_cover,
--          n.gift_date, n.id, n.designated, n.fee_cover
--     FROM totals AS t
--     LEFT JOIN last_all AS a ON a.donor_id = t.donor_id AND a.currency = t.currency
--     LEFT JOIN last_named AS n ON n.donor_id = t.donor_id AND n.currency = t.currency
-- $$;
--
-- CREATE OR REPLACE FUNCTION private.rebuild_donor_giving(
--   p_tenant_id uuid,
--   p_after_donor_id uuid DEFAULT NULL,
--   p_batch_size integer DEFAULT 200
-- )
-- RETURNS uuid
-- LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER
-- SET search_path = ''
-- SET plan_cache_mode = force_custom_plan
-- AS $$
-- DECLARE
--   v_donors uuid[];
-- BEGIN
--   IF p_tenant_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.tenants AS t WHERE t.id = p_tenant_id) THEN
--     RAISE EXCEPTION 'Name an existing organization to rebuild.' USING ERRCODE = '22023';
--   END IF;
--
--   IF p_batch_size IS NULL OR p_batch_size < 1 OR p_batch_size > 1000 THEN
--     RAISE EXCEPTION 'The batch size must be between 1 and 1000.' USING ERRCODE = '22023';
--   END IF;
--
--   SELECT pg_catalog.array_agg(k.id ORDER BY k.id) INTO v_donors
--     FROM (
--       SELECT d.id
--         FROM public.donors AS d
--        WHERE d.tenant_id = p_tenant_id
--          AND (p_after_donor_id IS NULL OR d.id > p_after_donor_id)
--        ORDER BY d.id
--        LIMIT p_batch_size
--     ) AS k;
--
--   IF v_donors IS NULL THEN
--     RETURN NULL;
--   END IF;
--
--   INSERT INTO private.donor_giving (tenant_id, donor_id, currency)
--   SELECT p_tenant_id, k.donor_id, k.currency
--     FROM (
--       SELECT u.donor_id, e.currency
--         FROM pg_catalog.unnest(v_donors) AS u(donor_id)
--        CROSS JOIN (
--          SELECT DISTINCT le.currency FROM public.legal_entities AS le WHERE le.tenant_id = p_tenant_id
--        ) AS e
--       UNION
--       SELECT g.donor_id, g.currency
--         FROM public.posted_gifts AS g
--        WHERE g.tenant_id = p_tenant_id AND g.donor_id = ANY (v_donors)
--     ) AS k
--    ORDER BY k.donor_id, k.currency
--   ON CONFLICT (tenant_id, donor_id, currency) DO NOTHING;
--
--   PERFORM 1
--      FROM private.donor_giving AS dg
--     WHERE dg.tenant_id = p_tenant_id AND dg.donor_id = ANY (v_donors)
--     ORDER BY dg.donor_id, dg.currency
--       FOR UPDATE;
--
--   WITH snapshot AS MATERIALIZED (
--     SELECT s.*
--       FROM private.compute_donor_giving_snapshot(p_tenant_id, v_donors) AS s
--   ), keys AS (
--     SELECT dg.donor_id, dg.currency
--       FROM private.donor_giving AS dg
--      WHERE dg.tenant_id = p_tenant_id AND dg.donor_id = ANY (v_donors)
--     UNION
--     SELECT s.donor_id, s.currency FROM snapshot AS s
--   )
--   INSERT INTO private.donor_giving AS dg (
--     tenant_id, donor_id, currency,
--     designated_cents, fee_cover_cents, gift_count,
--     named_designated_cents, named_fee_cover_cents, named_gift_count,
--     last_gift_date, last_gift_id, last_designated_cents, last_fee_cover_cents,
--     named_last_gift_date, named_last_gift_id, named_last_designated_cents, named_last_fee_cover_cents,
--     ready, updated_at
--   )
--   SELECT p_tenant_id, k.donor_id, k.currency,
--          COALESCE(s.designated_cents, 0), COALESCE(s.fee_cover_cents, 0), COALESCE(s.gift_count, 0),
--          COALESCE(s.named_designated_cents, 0), COALESCE(s.named_fee_cover_cents, 0), COALESCE(s.named_gift_count, 0),
--          s.last_gift_date, s.last_gift_id, s.last_designated_cents, s.last_fee_cover_cents,
--          s.named_last_gift_date, s.named_last_gift_id, s.named_last_designated_cents, s.named_last_fee_cover_cents,
--          true, pg_catalog.clock_timestamp()
--     FROM keys AS k
--     LEFT JOIN snapshot AS s ON s.donor_id = k.donor_id AND s.currency = k.currency
--    ORDER BY k.donor_id, k.currency
--   ON CONFLICT (tenant_id, donor_id, currency) DO UPDATE SET
--     designated_cents = EXCLUDED.designated_cents,
--     fee_cover_cents = EXCLUDED.fee_cover_cents,
--     gift_count = EXCLUDED.gift_count,
--     named_designated_cents = EXCLUDED.named_designated_cents,
--     named_fee_cover_cents = EXCLUDED.named_fee_cover_cents,
--     named_gift_count = EXCLUDED.named_gift_count,
--     last_gift_date = EXCLUDED.last_gift_date,
--     last_gift_id = EXCLUDED.last_gift_id,
--     last_designated_cents = EXCLUDED.last_designated_cents,
--     last_fee_cover_cents = EXCLUDED.last_fee_cover_cents,
--     named_last_gift_date = EXCLUDED.named_last_gift_date,
--     named_last_gift_id = EXCLUDED.named_last_gift_id,
--     named_last_designated_cents = EXCLUDED.named_last_designated_cents,
--     named_last_fee_cover_cents = EXCLUDED.named_last_fee_cover_cents,
--     ready = true,
--     updated_at = EXCLUDED.updated_at;
--
--   RETURN v_donors[pg_catalog.array_length(v_donors, 1)];
-- END $$;
--
-- DROP FUNCTION private.donor_giving_gift_parts(uuid,uuid[],uuid[],uuid[],uuid[],uuid[]);
-- COMMIT;
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

-- One row per named gift of one organization: its donor, currency, date,
-- anonymity and effective parts, both zero when the gift is void. Each array
-- leaves out rows of its own table only: new gifts, lines, entries or
-- successors. Entries are left out of the line sums, the gift's balance, the
-- test for historical entries and the replay itself; successors are left out
-- of the void and anonymity in force. replayed says the historical replay
-- gave the designated lines.
CREATE FUNCTION private.donor_giving_gift_parts(
  p_tenant_id uuid,
  p_gift_ids uuid[],
  p_excluded_gifts uuid[],
  p_excluded_lines uuid[],
  p_excluded_entries uuid[],
  p_excluded_successors uuid[]
)
RETURNS TABLE(
  posted_gift_id uuid,
  donor_id uuid,
  currency text,
  gift_date date,
  is_anonymous boolean,
  designated_cents bigint,
  fee_cover_cents bigint,
  replayed boolean
)
LANGUAGE plpgsql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  IF p_tenant_id IS NULL
     OR p_gift_ids IS NULL OR pg_catalog.array_position(p_gift_ids, NULL) IS NOT NULL
     OR p_excluded_gifts IS NULL OR pg_catalog.array_position(p_excluded_gifts, NULL) IS NOT NULL
     OR p_excluded_lines IS NULL OR pg_catalog.array_position(p_excluded_lines, NULL) IS NOT NULL
     OR p_excluded_entries IS NULL OR pg_catalog.array_position(p_excluded_entries, NULL) IS NOT NULL
     OR p_excluded_successors IS NULL OR pg_catalog.array_position(p_excluded_successors, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'Name the organization and pass arrays with no null element.' USING ERRCODE = '22004';
  END IF;

  RETURN QUERY
  SELECT g.id, g.donor_id, g.currency, g.gift_date, state.is_anonymous,
         CASE WHEN state.is_void THEN 0::bigint ELSE parts.designated END,
         CASE WHEN state.is_void THEN 0::bigint ELSE parts.fee_cover END,
         state.replay
    FROM public.posted_gifts AS g
    CROSS JOIN LATERAL (
      SELECT COALESCE(last_change.action = 'imported_void', false)
               OR COALESCE(g.amount + ledger.delta <= 0, false) AS is_void,
             COALESCE(visibility.is_anonymous, g.is_anonymous) AS is_anonymous,
             COALESCE(ledger.history, false)
               AND NOT (COALESCE(last_change.action = 'imported_void', false)
                        OR COALESCE(g.amount + ledger.delta <= 0, false)) AS replay
        FROM (
          SELECT pg_catalog.sum(e.amount_delta_cents) AS delta,
                 pg_catalog.bool_or(e.posted_gift_line_id IS NULL) AS history
            FROM public.posted_gift_entries AS e
           WHERE e.tenant_id = g.tenant_id AND e.posted_gift_id = g.id
             AND e.id <> ALL (p_excluded_entries)
        ) AS ledger
        LEFT JOIN LATERAL (
          SELECT s.action
            FROM public.posted_gift_successors AS s
           WHERE s.tenant_id = g.tenant_id AND s.posted_gift_id = g.id
             AND s.id <> ALL (p_excluded_successors)
           ORDER BY s.revision DESC
           LIMIT 1
        ) AS last_change ON true
        LEFT JOIN LATERAL (
          SELECT s.is_anonymous
            FROM public.posted_gift_successors AS s
           WHERE s.tenant_id = g.tenant_id AND s.posted_gift_id = g.id
             AND s.action = 'anonymity_correction'
             AND s.id <> ALL (p_excluded_successors)
           ORDER BY s.revision DESC
           LIMIT 1
        ) AS visibility ON true
    ) AS state
    LEFT JOIN LATERAL (
      SELECT pg_catalog.array_agg(b.line_id) AS line_ids, pg_catalog.array_agg(b.cents) AS cents
        FROM private.historic_designated_balances(g.tenant_id, g.id, p_excluded_entries) AS b
       WHERE state.replay
    ) AS history ON true
    CROSS JOIN LATERAL (
      SELECT COALESCE(pg_catalog.sum(COALESCE(
               history.cents[pg_catalog.array_position(history.line_ids, l.id)],
               GREATEST(0, l.amount + COALESCE(line_entries.delta, 0)))) FILTER (WHERE NOT l.is_fee_cover), 0)::bigint
               AS designated,
             COALESCE(pg_catalog.sum(GREATEST(0, l.amount + COALESCE(line_entries.delta, 0)))
               FILTER (WHERE l.is_fee_cover), 0)::bigint AS fee_cover
        FROM public.posted_gift_lines AS l
        CROSS JOIN LATERAL (
          SELECT pg_catalog.sum(e.amount_delta_cents) AS delta
            FROM public.posted_gift_entries AS e
           WHERE e.tenant_id = l.tenant_id AND e.posted_gift_id = l.posted_gift_id
             AND e.posted_gift_line_id = l.id
             AND e.id <> ALL (p_excluded_entries)
        ) AS line_entries
       WHERE l.tenant_id = g.tenant_id AND l.posted_gift_id = g.id
         AND l.id <> ALL (p_excluded_lines)
    ) AS parts
   WHERE g.tenant_id = p_tenant_id
     AND g.id = ANY (p_gift_ids)
     AND g.id <> ALL (p_excluded_gifts);
END $$;
ALTER FUNCTION private.donor_giving_gift_parts(uuid,uuid[],uuid[],uuid[],uuid[],uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.donor_giving_gift_parts(uuid,uuid[],uuid[],uuid[],uuid[],uuid[])
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

-- The reducer the rebuild and the maintainer share: the named donors' gifts
-- in one organization, reduced by private.donor_giving_gift_parts with
-- nothing left out.
CREATE OR REPLACE FUNCTION private.compute_donor_giving_snapshot(p_tenant_id uuid, p_donor_ids uuid[])
RETURNS TABLE(
  donor_id uuid,
  currency text,
  designated_cents bigint,
  fee_cover_cents bigint,
  gift_count bigint,
  named_designated_cents bigint,
  named_fee_cover_cents bigint,
  named_gift_count bigint,
  last_gift_date date,
  last_gift_id uuid,
  last_designated_cents bigint,
  last_fee_cover_cents bigint,
  named_last_gift_date date,
  named_last_gift_id uuid,
  named_last_designated_cents bigint,
  named_last_fee_cover_cents bigint
)
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = '' AS $$
  WITH gifts AS MATERIALIZED (
    SELECT p.donor_id, p.currency, p.posted_gift_id AS id, p.gift_date, p.is_anonymous,
           p.designated_cents AS designated, p.fee_cover_cents AS fee_cover
      FROM private.donor_giving_gift_parts(
             p_tenant_id,
             ARRAY(
               SELECT g.id
                 FROM public.posted_gifts AS g
                WHERE g.tenant_id = p_tenant_id
                  AND g.donor_id = ANY (p_donor_ids)
             ),
             '{}'::uuid[], '{}'::uuid[], '{}'::uuid[], '{}'::uuid[]
           ) AS p
  ), counted AS (
    SELECT gifts.*, gifts.designated + gifts.fee_cover > 0 AS positive
      FROM gifts
  ), totals AS (
    SELECT c.donor_id, c.currency,
           COALESCE(pg_catalog.sum(c.designated) FILTER (WHERE c.positive), 0)::bigint AS designated_cents,
           COALESCE(pg_catalog.sum(c.fee_cover) FILTER (WHERE c.positive), 0)::bigint AS fee_cover_cents,
           pg_catalog.count(*) FILTER (WHERE c.positive) AS gift_count,
           COALESCE(pg_catalog.sum(c.designated) FILTER (WHERE c.positive AND NOT c.is_anonymous), 0)::bigint
             AS named_designated_cents,
           COALESCE(pg_catalog.sum(c.fee_cover) FILTER (WHERE c.positive AND NOT c.is_anonymous), 0)::bigint
             AS named_fee_cover_cents,
           pg_catalog.count(*) FILTER (WHERE c.positive AND NOT c.is_anonymous) AS named_gift_count
      FROM counted AS c
     GROUP BY c.donor_id, c.currency
  ), last_all AS (
    SELECT DISTINCT ON (c.donor_id, c.currency) c.donor_id, c.currency, c.gift_date, c.id, c.designated, c.fee_cover
      FROM counted AS c
     WHERE c.positive
     ORDER BY c.donor_id, c.currency, c.gift_date DESC, c.id DESC
  ), last_named AS (
    SELECT DISTINCT ON (c.donor_id, c.currency) c.donor_id, c.currency, c.gift_date, c.id, c.designated, c.fee_cover
      FROM counted AS c
     WHERE c.positive AND NOT c.is_anonymous
     ORDER BY c.donor_id, c.currency, c.gift_date DESC, c.id DESC
  )
  SELECT t.donor_id, t.currency,
         t.designated_cents, t.fee_cover_cents, t.gift_count,
         t.named_designated_cents, t.named_fee_cover_cents, t.named_gift_count,
         a.gift_date, a.id, a.designated, a.fee_cover,
         n.gift_date, n.id, n.designated, n.fee_cover
    FROM totals AS t
    LEFT JOIN last_all AS a ON a.donor_id = t.donor_id AND a.currency = t.currency
    LEFT JOIN last_named AS n ON n.donor_id = t.donor_id AND n.currency = t.currency
$$;

-- One batch of one organization's donors after p_after_donor_id, in donor ID
-- order. Each donor gets a row for every currency of the organization's legal
-- entities and every currency it has given in. The batch's rows are locked in
-- (donor, currency) order before any gift is read, then replaced from the
-- ledger by a later statement, which sees what a writer committed while the
-- lock waited. Only locked rows are written: if that read finds a currency
-- the batch did not lock, the attempt is undone, which releases its locks,
-- and the batch starts again with that key among the rest. Returns the
-- batch's greatest donor ID, or NULL when no donor is left.
CREATE OR REPLACE FUNCTION private.rebuild_donor_giving(
  p_tenant_id uuid,
  p_after_donor_id uuid DEFAULT NULL,
  p_batch_size integer DEFAULT 200
)
RETURNS uuid
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER
SET search_path = ''
SET plan_cache_mode = force_custom_plan
AS $$
DECLARE
  v_donors uuid[];
  v_found_donors uuid[] := '{}';
  v_found_currencies text[] := '{}';
  v_locked_donors uuid[];
  v_locked_currencies text[];
  v_missing_donors uuid[];
  v_missing_currencies text[];
  v_attempt integer := 0;
BEGIN
  IF p_tenant_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.tenants AS t WHERE t.id = p_tenant_id) THEN
    RAISE EXCEPTION 'Name an existing organization to rebuild.' USING ERRCODE = '22023';
  END IF;

  IF p_batch_size IS NULL OR p_batch_size < 1 OR p_batch_size > 1000 THEN
    RAISE EXCEPTION 'The batch size must be between 1 and 1000.' USING ERRCODE = '22023';
  END IF;

  SELECT pg_catalog.array_agg(k.id ORDER BY k.id) INTO v_donors
    FROM (
      SELECT d.id
        FROM public.donors AS d
       WHERE d.tenant_id = p_tenant_id
         AND (p_after_donor_id IS NULL OR d.id > p_after_donor_id)
       ORDER BY d.id
       LIMIT p_batch_size
    ) AS k;

  IF v_donors IS NULL THEN
    RETURN NULL;
  END IF;

  LOOP
    v_attempt := v_attempt + 1;
    v_missing_donors := NULL;
    v_missing_currencies := NULL;

    BEGIN
      INSERT INTO private.donor_giving (tenant_id, donor_id, currency)
      SELECT p_tenant_id, k.donor_id, k.currency
        FROM (
          SELECT u.donor_id, e.currency
            FROM pg_catalog.unnest(v_donors) AS u(donor_id)
           CROSS JOIN (
             SELECT DISTINCT le.currency FROM public.legal_entities AS le WHERE le.tenant_id = p_tenant_id
           ) AS e
          UNION
          SELECT g.donor_id, g.currency
            FROM public.posted_gifts AS g
           WHERE g.tenant_id = p_tenant_id AND g.donor_id = ANY (v_donors)
          UNION
          SELECT f.donor_id, f.currency
            FROM ROWS FROM (pg_catalog.unnest(v_found_donors), pg_catalog.unnest(v_found_currencies))
                   AS f(donor_id, currency)
        ) AS k
       ORDER BY k.donor_id, k.currency
      ON CONFLICT (tenant_id, donor_id, currency) DO NOTHING;

      SELECT pg_catalog.array_agg(l.donor_id ORDER BY l.donor_id, l.currency),
             pg_catalog.array_agg(l.currency ORDER BY l.donor_id, l.currency)
        INTO v_locked_donors, v_locked_currencies
        FROM (
          SELECT dg.donor_id, dg.currency
            FROM private.donor_giving AS dg
           WHERE dg.tenant_id = p_tenant_id AND dg.donor_id = ANY (v_donors)
           ORDER BY dg.donor_id, dg.currency
             FOR UPDATE
        ) AS l;

      WITH locked AS (
        SELECT k.donor_id, k.currency
          FROM ROWS FROM (pg_catalog.unnest(v_locked_donors), pg_catalog.unnest(v_locked_currencies))
                 AS k(donor_id, currency)
      ), snapshot AS MATERIALIZED (
        SELECT s.*
          FROM private.compute_donor_giving_snapshot(p_tenant_id, v_donors) AS s
      ), missing AS (
        SELECT s.donor_id, s.currency FROM snapshot AS s
        EXCEPT
        SELECT k.donor_id, k.currency FROM locked AS k
      ), written AS (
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
          FROM locked AS k
          LEFT JOIN snapshot AS s ON s.donor_id = k.donor_id AND s.currency = k.currency
         WHERE dg.tenant_id = p_tenant_id AND dg.donor_id = k.donor_id AND dg.currency = k.currency
           AND NOT EXISTS (SELECT 1 FROM missing)
        RETURNING 1
      )
      SELECT pg_catalog.array_agg(m.donor_id ORDER BY m.donor_id, m.currency),
             pg_catalog.array_agg(m.currency ORDER BY m.donor_id, m.currency)
        INTO v_missing_donors, v_missing_currencies
        FROM missing AS m;

      IF v_missing_donors IS NOT NULL THEN
        RAISE EXCEPTION 'A currency appeared after the batch was locked.' USING ERRCODE = 'DG001';
      END IF;

      EXIT;
    EXCEPTION WHEN SQLSTATE 'DG001' THEN
      IF v_attempt >= 5 THEN
        RAISE EXCEPTION 'New currencies kept appearing in this batch; run it again.' USING ERRCODE = '40001';
      END IF;

      v_found_donors := v_found_donors || v_missing_donors;
      v_found_currencies := v_found_currencies || v_missing_currencies;
    END;
  END LOOP;

  RETURN v_donors[pg_catalog.array_length(v_donors, 1)];
END $$;

-- The newest counted gift of one donor in one currency, all gifts or named
-- gifts only: the donor's gifts are read newest first, 100 keys at a time by
-- (gift date, gift ID), each batch reduced, and the search goes on strictly
-- below the batch's last key. No row when none counts.
CREATE FUNCTION private.donor_giving_last_gift(
  p_tenant_id uuid,
  p_donor_id uuid,
  p_currency text,
  p_named boolean
)
RETURNS TABLE(gift_date date, gift_id uuid, designated_cents bigint, fee_cover_cents bigint)
LANGUAGE plpgsql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_batch uuid[];
  v_after_date date;
  v_after_id uuid;
  v_low_date date;
  v_low_id uuid;
BEGIN
  IF p_tenant_id IS NULL OR p_donor_id IS NULL OR p_currency IS NULL OR p_named IS NULL THEN
    RAISE EXCEPTION 'Name the organization, donor, currency and audience.' USING ERRCODE = '22004';
  END IF;

  LOOP
    SELECT pg_catalog.array_agg(k.id ORDER BY k.gift_date DESC, k.id DESC),
           (pg_catalog.array_agg(k.gift_date ORDER BY k.gift_date, k.id))[1],
           (pg_catalog.array_agg(k.id ORDER BY k.gift_date, k.id))[1]
      INTO v_batch, v_low_date, v_low_id
      FROM (
        SELECT g.id, g.gift_date
          FROM public.posted_gifts AS g
         WHERE g.tenant_id = p_tenant_id
           AND g.donor_id = p_donor_id
           AND g.currency = p_currency
           AND (v_after_id IS NULL OR (g.gift_date, g.id) < (v_after_date, v_after_id))
         ORDER BY g.gift_date DESC, g.id DESC
         LIMIT 100
      ) AS k;

    IF v_batch IS NULL THEN
      RETURN;
    END IF;

    RETURN QUERY
    SELECT p.gift_date, p.posted_gift_id, p.designated_cents, p.fee_cover_cents
      FROM private.donor_giving_gift_parts(
             p_tenant_id, v_batch, '{}'::uuid[], '{}'::uuid[], '{}'::uuid[], '{}'::uuid[]) AS p
     WHERE p.designated_cents + p.fee_cover_cents > 0
       AND (NOT p_named OR NOT p.is_anonymous)
     ORDER BY p.gift_date DESC, p.posted_gift_id DESC
     LIMIT 1;

    IF FOUND THEN
      RETURN;
    END IF;

    v_after_date := v_low_date;
    v_after_id := v_low_id;
  END LOOP;
END $$;
ALTER FUNCTION private.donor_giving_last_gift(uuid,uuid,text,boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.donor_giving_last_gift(uuid,uuid,text,boolean)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

-- One changed gift as the maintainer carries it: its key, date and parts
-- now, whether it counts for all gifts and for named gifts now, the change
-- in each summed figure, and whether its before image is untrusted.
CREATE TYPE private.donor_giving_change AS (
  posted_gift_id uuid,
  donor_id uuid,
  currency text,
  gift_date date,
  designated_cents bigint,
  fee_cover_cents bigint,
  counts boolean,
  named boolean,
  designated_delta bigint,
  fee_cover_delta bigint,
  gift_count_delta bigint,
  named_designated_delta bigint,
  named_fee_cover_delta bigint,
  named_gift_count_delta bigint,
  inexact boolean
);
ALTER TYPE private.donor_giving_change OWNER TO postgres;

-- Applies one statement's ledger rows for one organization. p_gift_ids names
-- the gifts the statement touched; the other arrays name its new rows, each
-- of its own table. Each gift's contribution before the statement and now
-- comes from private.donor_giving_gift_parts; unchanged gifts are skipped.
-- The affected rows are created if missing and locked in (donor, currency)
-- order. A row that is not ready, or that a gift's before image cannot be
-- trusted for, is filled from the whole ledger; a ready row gets the summed
-- delta and its last gifts. Nothing is clamped.
CREATE FUNCTION private.maintain_donor_giving(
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
END $$;
ALTER FUNCTION private.maintain_donor_giving(uuid,uuid[],uuid[],uuid[],uuid[],uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.maintain_donor_giving(uuid,uuid[],uuid[],uuid[],uuid[],uuid[])
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

-- The four trigger entries. Each reads only its own transition rows, groups
-- them by organization in ID order and passes its new rows as its own kind.
CREATE FUNCTION private.donor_giving_after_gifts()
RETURNS trigger
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT n.tenant_id, pg_catalog.array_agg(n.id) AS gifts
      FROM new_rows AS n
     GROUP BY n.tenant_id
     ORDER BY n.tenant_id
  LOOP
    PERFORM private.maintain_donor_giving(
      r.tenant_id, r.gifts, r.gifts, '{}'::uuid[], '{}'::uuid[], '{}'::uuid[]);
  END LOOP;

  RETURN NULL;
END $$;
ALTER FUNCTION private.donor_giving_after_gifts() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.donor_giving_after_gifts()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.donor_giving_after_lines()
RETURNS trigger
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT n.tenant_id, pg_catalog.array_agg(DISTINCT n.posted_gift_id) AS gifts, pg_catalog.array_agg(n.id) AS lines
      FROM new_rows AS n
     GROUP BY n.tenant_id
     ORDER BY n.tenant_id
  LOOP
    PERFORM private.maintain_donor_giving(
      r.tenant_id, r.gifts, '{}'::uuid[], r.lines, '{}'::uuid[], '{}'::uuid[]);
  END LOOP;

  RETURN NULL;
END $$;
ALTER FUNCTION private.donor_giving_after_lines() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.donor_giving_after_lines()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.donor_giving_after_entries()
RETURNS trigger
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT n.tenant_id, pg_catalog.array_agg(DISTINCT n.posted_gift_id) AS gifts, pg_catalog.array_agg(n.id) AS entries
      FROM new_rows AS n
     GROUP BY n.tenant_id
     ORDER BY n.tenant_id
  LOOP
    PERFORM private.maintain_donor_giving(
      r.tenant_id, r.gifts, '{}'::uuid[], '{}'::uuid[], r.entries, '{}'::uuid[]);
  END LOOP;

  RETURN NULL;
END $$;
ALTER FUNCTION private.donor_giving_after_entries() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.donor_giving_after_entries()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.donor_giving_after_successors()
RETURNS trigger
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT n.tenant_id, pg_catalog.array_agg(DISTINCT n.posted_gift_id) AS gifts, pg_catalog.array_agg(n.id) AS successors
      FROM new_rows AS n
     GROUP BY n.tenant_id
     ORDER BY n.tenant_id
  LOOP
    PERFORM private.maintain_donor_giving(
      r.tenant_id, r.gifts, '{}'::uuid[], '{}'::uuid[], '{}'::uuid[], r.successors);
  END LOOP;

  RETURN NULL;
END $$;
ALTER FUNCTION private.donor_giving_after_successors() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.donor_giving_after_successors()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

LOCK TABLE private.donor_giving IN SHARE ROW EXCLUSIVE MODE;

CREATE TRIGGER posted_gifts_donor_giving
  AFTER INSERT ON public.posted_gifts
  REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION private.donor_giving_after_gifts();

CREATE TRIGGER posted_gift_lines_donor_giving
  AFTER INSERT ON public.posted_gift_lines
  REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION private.donor_giving_after_lines();

CREATE TRIGGER posted_gift_entries_donor_giving
  AFTER INSERT ON public.posted_gift_entries
  REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION private.donor_giving_after_entries();

CREATE TRIGGER posted_gift_successors_donor_giving
  AFTER INSERT ON public.posted_gift_successors
  REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION private.donor_giving_after_successors();

UPDATE private.donor_giving SET ready = false WHERE ready;

COMMIT;
