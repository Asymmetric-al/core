-- AL-2681 / AL-2671. A private giving summary per donor and currency, kept
-- apart from the immutable ledger, with a scoped reducer over the effective
-- posted gifts and an owner-only rebuild that pages donors by key. The table
-- is created empty with its four sort indexes. No trigger maintains it and no
-- job fills it yet, and no reader uses it.
--
-- A gift's designated part is the sum of its effective non-fee lines and its
-- fee cover part is its fee line's balance, both zero when the gift is void.
-- A gift counts once in its currency when the two parts together are
-- positive. An anonymous gift counts in the all-gift columns only. The last
-- gift is the greatest (gift date, gift ID) among the counted gifts, with that
-- gift's own parts. Only posted gifts are summed here.
--
-- The composite donor key is created validated: the table is new and empty,
-- so the check reads no row, and the catalog gate refuses a same-tenant key
-- left NOT VALID.
--
-- Down drops both functions and the table, with its keys and indexes.
-- Down begins
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
-- SET LOCAL statement_timeout = '30s';
--
-- DROP FUNCTION private.rebuild_donor_giving(uuid,uuid,integer);
-- DROP FUNCTION private.compute_donor_giving_snapshot(uuid,uuid[]);
-- DROP TABLE private.donor_giving;
-- COMMIT;
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE private.donor_giving (
  tenant_id uuid NOT NULL
    CONSTRAINT donor_giving_tenant_id_fkey REFERENCES public.tenants(id) ON DELETE RESTRICT,
  donor_id uuid NOT NULL,
  currency text NOT NULL
    CONSTRAINT donor_giving_currency_check CHECK (currency ~ '^[a-z]{3}$'),
  designated_cents bigint NOT NULL DEFAULT 0
    CONSTRAINT donor_giving_designated_check CHECK (designated_cents >= 0),
  fee_cover_cents bigint NOT NULL DEFAULT 0
    CONSTRAINT donor_giving_fee_cover_check CHECK (fee_cover_cents >= 0),
  gift_count bigint NOT NULL DEFAULT 0
    CONSTRAINT donor_giving_gift_count_check CHECK (gift_count >= 0),
  named_designated_cents bigint NOT NULL DEFAULT 0
    CONSTRAINT donor_giving_named_designated_check
      CHECK (named_designated_cents >= 0 AND named_designated_cents <= designated_cents),
  named_fee_cover_cents bigint NOT NULL DEFAULT 0
    CONSTRAINT donor_giving_named_fee_cover_check
      CHECK (named_fee_cover_cents >= 0 AND named_fee_cover_cents <= fee_cover_cents),
  named_gift_count bigint NOT NULL DEFAULT 0
    CONSTRAINT donor_giving_named_gift_count_check
      CHECK (named_gift_count >= 0 AND named_gift_count <= gift_count),
  last_gift_date date,
  last_gift_id uuid,
  last_designated_cents bigint,
  last_fee_cover_cents bigint,
  named_last_gift_date date,
  named_last_gift_id uuid,
  named_last_designated_cents bigint,
  named_last_fee_cover_cents bigint,
  ready boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT donor_giving_pkey PRIMARY KEY (tenant_id, donor_id, currency),
  CONSTRAINT donor_giving_donor_fkey FOREIGN KEY (tenant_id, donor_id)
    REFERENCES public.donors(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT donor_giving_last_gift_check CHECK (
    CASE WHEN gift_count = 0 THEN
      last_gift_date IS NULL AND last_gift_id IS NULL
      AND last_designated_cents IS NULL AND last_fee_cover_cents IS NULL
    ELSE
      last_gift_date IS NOT NULL AND pg_catalog.isfinite(last_gift_date) AND last_gift_id IS NOT NULL
      AND last_designated_cents IS NOT NULL AND last_designated_cents >= 0
      AND last_fee_cover_cents IS NOT NULL AND last_fee_cover_cents >= 0
    END),
  CONSTRAINT donor_giving_named_last_gift_check CHECK (
    CASE WHEN named_gift_count = 0 THEN
      named_last_gift_date IS NULL AND named_last_gift_id IS NULL
      AND named_last_designated_cents IS NULL AND named_last_fee_cover_cents IS NULL
    ELSE
      named_last_gift_date IS NOT NULL AND pg_catalog.isfinite(named_last_gift_date)
      AND named_last_gift_id IS NOT NULL
      AND named_last_designated_cents IS NOT NULL AND named_last_designated_cents >= 0
      AND named_last_fee_cover_cents IS NOT NULL AND named_last_fee_cover_cents >= 0
    END),
  CONSTRAINT donor_giving_last_gift_order_check CHECK (
    named_last_gift_date IS NULL OR last_gift_date IS NULL OR named_last_gift_date <= last_gift_date)
);

-- Each sort reads one organization and currency. The key expression is the
-- one a reader compares and orders by, and the donor ID breaks ties.
CREATE INDEX donor_giving_given_idx ON private.donor_giving
  (tenant_id, currency, (designated_cents + fee_cover_cents) ASC NULLS FIRST, donor_id ASC);
CREATE INDEX donor_giving_named_given_idx ON private.donor_giving
  (tenant_id, currency, (named_designated_cents + named_fee_cover_cents) ASC NULLS FIRST, donor_id ASC);
CREATE INDEX donor_giving_last_gift_idx ON private.donor_giving
  (tenant_id, currency, (COALESCE(last_gift_date, '-infinity'::date)) ASC NULLS FIRST, donor_id ASC);
CREATE INDEX donor_giving_named_last_gift_idx ON private.donor_giving
  (tenant_id, currency, (COALESCE(named_last_gift_date, '-infinity'::date)) ASC NULLS FIRST, donor_id ASC);

ALTER TABLE private.donor_giving OWNER TO postgres;
ALTER TABLE private.donor_giving ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.donor_giving FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.donor_giving
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

-- One row per donor and currency in which the donor has a posted gift, for
-- the named donors of one organization. A donor whose gifts there are all
-- void or fully refunded gets zeros and no last gift.
CREATE FUNCTION private.compute_donor_giving_snapshot(p_tenant_id uuid, p_donor_ids uuid[])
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
    SELECT g.donor_id, g.currency, g.id, g.gift_date, state.is_anonymous,
           CASE WHEN state.is_void THEN 0::bigint ELSE designated.cents END AS designated,
           CASE WHEN state.is_void THEN 0::bigint ELSE fee.cents END AS fee_cover
      FROM public.posted_gifts AS g
      JOIN LATERAL (
        SELECT rs.is_anonymous, rs.is_void
          FROM private.posted_gift_revision_state AS rs
         WHERE rs.tenant_id = g.tenant_id AND rs.posted_gift_id = g.id
         LIMIT 1
      ) AS state ON true
      CROSS JOIN LATERAL (
        SELECT COALESCE(pg_catalog.sum(v.effective_amount_cents), 0)::bigint AS cents
          FROM private.posted_gift_current_lines AS v
         WHERE v.tenant_id = g.tenant_id AND v.posted_gift_id = g.id
      ) AS designated
      CROSS JOIN LATERAL (
        SELECT COALESCE(pg_catalog.sum(GREATEST(0, l.amount + COALESCE((
                 SELECT pg_catalog.sum(e.amount_delta_cents)
                   FROM public.posted_gift_entries AS e
                  WHERE e.tenant_id = l.tenant_id AND e.posted_gift_id = l.posted_gift_id
                    AND e.posted_gift_line_id = l.id), 0))), 0)::bigint AS cents
          FROM public.posted_gift_lines AS l
         WHERE l.tenant_id = g.tenant_id AND l.posted_gift_id = g.id AND l.is_fee_cover
      ) AS fee
     WHERE g.tenant_id = p_tenant_id
       AND g.donor_id = ANY (p_donor_ids)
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
ALTER FUNCTION private.compute_donor_giving_snapshot(uuid,uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.compute_donor_giving_snapshot(uuid,uuid[])
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

-- One batch of one organization's donors after p_after_donor_id, in donor ID
-- order. Each donor gets a row for every currency of the organization's legal
-- entities and every currency it has given in. The batch's rows are locked in
-- (donor, currency) order before any gift is read, then replaced from the
-- ledger by a later statement, which sees what a writer committed while the
-- lock waited. Returns the batch's greatest donor ID, or NULL when no donor
-- is left.
CREATE FUNCTION private.rebuild_donor_giving(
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
    ) AS k
   ORDER BY k.donor_id, k.currency
  ON CONFLICT (tenant_id, donor_id, currency) DO NOTHING;

  PERFORM 1
     FROM private.donor_giving AS dg
    WHERE dg.tenant_id = p_tenant_id AND dg.donor_id = ANY (v_donors)
    ORDER BY dg.donor_id, dg.currency
      FOR UPDATE;

  WITH snapshot AS MATERIALIZED (
    SELECT s.*
      FROM private.compute_donor_giving_snapshot(p_tenant_id, v_donors) AS s
  ), keys AS (
    SELECT dg.donor_id, dg.currency
      FROM private.donor_giving AS dg
     WHERE dg.tenant_id = p_tenant_id AND dg.donor_id = ANY (v_donors)
    UNION
    SELECT s.donor_id, s.currency FROM snapshot AS s
  )
  INSERT INTO private.donor_giving AS dg (
    tenant_id, donor_id, currency,
    designated_cents, fee_cover_cents, gift_count,
    named_designated_cents, named_fee_cover_cents, named_gift_count,
    last_gift_date, last_gift_id, last_designated_cents, last_fee_cover_cents,
    named_last_gift_date, named_last_gift_id, named_last_designated_cents, named_last_fee_cover_cents,
    ready, updated_at
  )
  SELECT p_tenant_id, k.donor_id, k.currency,
         COALESCE(s.designated_cents, 0), COALESCE(s.fee_cover_cents, 0), COALESCE(s.gift_count, 0),
         COALESCE(s.named_designated_cents, 0), COALESCE(s.named_fee_cover_cents, 0), COALESCE(s.named_gift_count, 0),
         s.last_gift_date, s.last_gift_id, s.last_designated_cents, s.last_fee_cover_cents,
         s.named_last_gift_date, s.named_last_gift_id, s.named_last_designated_cents, s.named_last_fee_cover_cents,
         true, pg_catalog.clock_timestamp()
    FROM keys AS k
    LEFT JOIN snapshot AS s ON s.donor_id = k.donor_id AND s.currency = k.currency
   ORDER BY k.donor_id, k.currency
  ON CONFLICT (tenant_id, donor_id, currency) DO UPDATE SET
    designated_cents = EXCLUDED.designated_cents,
    fee_cover_cents = EXCLUDED.fee_cover_cents,
    gift_count = EXCLUDED.gift_count,
    named_designated_cents = EXCLUDED.named_designated_cents,
    named_fee_cover_cents = EXCLUDED.named_fee_cover_cents,
    named_gift_count = EXCLUDED.named_gift_count,
    last_gift_date = EXCLUDED.last_gift_date,
    last_gift_id = EXCLUDED.last_gift_id,
    last_designated_cents = EXCLUDED.last_designated_cents,
    last_fee_cover_cents = EXCLUDED.last_fee_cover_cents,
    named_last_gift_date = EXCLUDED.named_last_gift_date,
    named_last_gift_id = EXCLUDED.named_last_gift_id,
    named_last_designated_cents = EXCLUDED.named_last_designated_cents,
    named_last_fee_cover_cents = EXCLUDED.named_last_fee_cover_cents,
    ready = true,
    updated_at = EXCLUDED.updated_at;

  RETURN v_donors[pg_catalog.array_length(v_donors, 1)];
END $$;
ALTER FUNCTION private.rebuild_donor_giving(uuid,uuid,integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.rebuild_donor_giving(uuid,uuid,integer)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

COMMIT;
