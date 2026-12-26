-- AL-2671: a missionary's older gifts are read in one pass.
--
--   * public.missionary_own_legacy_gifts(), replaced: it called
--     private.legacy_gift_worker_view and the naming rule once for each gift,
--     and the database planned the statements inside them again on every call.
--     5,000 gifts took seconds. It now reads the gifts, their corrections, the
--     partners and the funds as sets: the naming rule runs once for each
--     partner, the fund rule once for each fund, and the split rule only for a
--     gift that a correction split. The rules of the view stay as they are, and
--     the answer is the same row for row. JIT is off for the call, because
--     compiling the statement costs more than running it.
--   * private.donor_named_to_worker(public.donors, uuid), replaced: the same
--     rule in PL/pgSQL, which keeps the plan of the rule it calls. All its
--     readers gain.
--
-- The moved gifts and the partners are looked up by their keys alone, all keys
-- in one array, and the organization is checked on each row found. OFFSET 0
-- keeps the two steps apart. The table is so read once, whatever its statistics
-- say. Looked up one by one, statistics from before the gifts, or that counted
-- no live gift, led to plans that read a whole index again for each moved gift.
--
-- private.legacy_gift_worker_view stays: public.missionary_own_legacy_gifts was
-- one of its callers, and the tests hold the two answers against each other.
-- Signatures, owners, grants and search paths stay. No row is written. Both
-- releases of the application work with either text.
--
-- Locks: metadata only on the two functions.
--
-- Recovery. This file runs in one transaction. A second run fails at its first
-- check ("Unexpected definition of ...") and changes nothing, because the
-- functions are no longer the texts it expects. The check is true only once this
-- file has committed. Then follow docs/ops/release-job.md, "If the migration
-- committed but its ledger row is missing".
-- Check begins
-- SELECT pg_catalog.strpos(p.prosrc, 'shown_fund AS MATERIALIZED') > 0 AS committed
--   FROM pg_catalog.pg_proc AS p
--  WHERE p.oid = pg_catalog.to_regprocedure('public.missionary_own_legacy_gifts()');
-- Check ends
-- Version: 20270357366407.
--
-- Grants: docs/security/function-execute-grants/al-2671-missionary-older-gifts.md.
-- Down: rollback_20270357366407_al2671_missionary_older_gifts.sql.

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $check$
DECLARE
  v_expected record;
BEGIN
  FOR v_expected IN
    SELECT *
      FROM (VALUES
        ('private.donor_named_to_worker(public.donors,uuid)', 'f4d625162f41d7de0097e5b0d73cea89'),
        ('public.missionary_own_legacy_gifts()', '0c90f6fc1044c7ad7322ec7257f895d5')
      ) AS e(signature, digest)
  LOOP
    IF (SELECT pg_catalog.md5(p.prosrc)
          FROM pg_catalog.pg_proc AS p
         WHERE p.oid = pg_catalog.to_regprocedure(v_expected.signature)) IS DISTINCT FROM v_expected.digest THEN
      RAISE EXCEPTION 'Unexpected definition of %', v_expected.signature;
    END IF;
  END LOOP;
END
$check$;

CREATE OR REPLACE FUNCTION private.donor_named_to_worker(
  p_donor public.donors,
  p_worker_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
PARALLEL SAFE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  RETURN p_worker_id IS NOT NULL
     AND p_donor.id IS NOT NULL
     AND p_donor.ministry_assignment_id IS NOT DISTINCT FROM p_worker_id
     AND public.donor_is_restricted_party(p_donor) IS FALSE
     AND COALESCE(
           pg_catalog.jsonb_typeof(p_donor.giving_preferences) = 'object'
           AND pg_catalog.jsonb_typeof(p_donor.giving_preferences -> 'defaultAnonymousToRecipient') = 'boolean'
           AND (p_donor.giving_preferences ->> 'defaultAnonymousToRecipient') = 'false',
           FALSE
         );
END;
$$;

CREATE OR REPLACE FUNCTION public.missionary_own_legacy_gifts()
RETURNS TABLE(
  id UUID,
  tenant_id UUID,
  donor_id UUID,
  amount BIGINT,
  refund_amount BIGINT,
  fund_id UUID,
  missionary_id UUID,
  currency TEXT,
  status TEXT,
  donation_type TEXT,
  is_recurring BOOLEAN,
  gift_date DATE,
  created_at TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
SET jit = off
AS $$
DECLARE
  v_scope RECORD;
BEGIN
  SELECT s.out_tenant_id AS tenant_id,
         s.out_worker_id AS worker_id
    INTO v_scope
    FROM private.require_caller_missionary_worker() AS s;

  RETURN QUERY
  WITH gift AS MATERIALIZED (
    SELECT stored.id, stored.donor_id, stored.amount, stored.refund_amount, stored.fund_id,
           stored.missionary_id, stored.status, stored.currency, stored.is_anonymous,
           stored.donation_type, stored.is_recurring, stored.gift_date, stored.created_at
      FROM public.donations AS stored
     WHERE stored.tenant_id = v_scope.tenant_id
       AND stored.missionary_id = v_scope.worker_id
       AND stored.intake_format = 'legacy_header'
    UNION ALL
    SELECT moved.id, moved.donor_id, moved.amount, moved.refund_amount, moved.fund_id,
           moved.missionary_id, moved.status, moved.currency, moved.is_anonymous,
           moved.donation_type, moved.is_recurring, moved.gift_date, moved.created_at
      FROM (
        SELECT g.*
          FROM public.donations AS g
         WHERE g.id = ANY (ARRAY(
           SELECT DISTINCT adj.donation_id
             FROM public.contribution_adjustments AS adj
            WHERE adj.tenant_id = v_scope.tenant_id
              AND adj.status = 'applied'
              AND (
                adj.effective_values -> 'missionaryId' = pg_catalog.to_jsonb(v_scope.worker_id::TEXT)
                OR adj.effective_values -> 'designationLines' @> pg_catalog.jsonb_build_array(
                  pg_catalog.jsonb_build_object('missionaryId', v_scope.worker_id::TEXT)
                )
              )
         ))
        OFFSET 0
      ) AS moved
     WHERE moved.tenant_id = v_scope.tenant_id
       AND moved.missionary_id IS DISTINCT FROM v_scope.worker_id
       AND moved.intake_format = 'legacy_header'
  ),
  corrected AS MATERIALIZED (
    SELECT g.*,
           CASE
             WHEN EXISTS (
               SELECT 1
                 FROM public.contribution_adjustments AS adj
                WHERE adj.tenant_id = v_scope.tenant_id
                  AND adj.donation_id = g.id
                  AND adj.status = 'applied'
             ) THEN (
               SELECT ARRAY[
                        (pg_catalog.array_agg(a.ev -> 'amountCents' ORDER BY a.created_at DESC, a.id DESC)
                           FILTER (WHERE a.ev ? 'amountCents'))[1],
                        (pg_catalog.array_agg(a.ev -> 'fundId' ORDER BY a.created_at DESC, a.id DESC)
                           FILTER (WHERE a.ev ? 'fundId'))[1],
                        (pg_catalog.array_agg(a.ev -> 'missionaryId' ORDER BY a.created_at DESC, a.id DESC)
                           FILTER (WHERE a.ev ? 'missionaryId'))[1],
                        (pg_catalog.array_agg(a.ev -> 'paymentStatus' ORDER BY a.created_at DESC, a.id DESC)
                           FILTER (WHERE a.ev ? 'paymentStatus'))[1],
                        (pg_catalog.array_agg(a.ev -> 'currency' ORDER BY a.created_at DESC, a.id DESC)
                           FILTER (WHERE a.ev ? 'currency'))[1],
                        (pg_catalog.array_agg(a.ev -> 'designationLines' ORDER BY a.created_at DESC, a.id DESC)
                           FILTER (WHERE a.ev ? 'designationLines'))[1]
                      ]
                 FROM (
                   SELECT adj.id, adj.created_at,
                          CASE
                            WHEN pg_catalog.jsonb_typeof(adj.effective_values) = 'object' THEN adj.effective_values
                            ELSE '{}'::JSONB
                          END AS ev
                     FROM public.contribution_adjustments AS adj
                    WHERE adj.tenant_id = v_scope.tenant_id
                      AND adj.donation_id = g.id
                      AND adj.status = 'applied'
                 ) AS a
             )
           END AS latest
      FROM gift AS g
  ),
  effective AS (
    SELECT g.id, g.donor_id, g.missionary_id, g.is_anonymous, g.donation_type, g.is_recurring,
           g.gift_date, g.created_at,
           GREATEST(0, COALESCE(g.refund_amount, 0)) AS refund,
           CASE
             WHEN l.amount_value IS NULL THEN COALESCE(g.amount, 0)
             WHEN pg_catalog.jsonb_typeof(l.amount_value) = 'number'
               THEN pg_catalog.round((l.amount_value #>> '{}')::NUMERIC)::BIGINT
             ELSE 0
           END AS amount,
           CASE
             WHEN l.fund_value IS NULL THEN g.fund_id::TEXT
             WHEN pg_catalog.jsonb_typeof(l.fund_value) = 'string' THEN l.fund_value #>> '{}'
           END AS fund,
           CASE
             WHEN l.worker_value IS NULL THEN g.missionary_id::TEXT
             WHEN pg_catalog.jsonb_typeof(l.worker_value) = 'string' THEN l.worker_value #>> '{}'
           END AS worker,
           CASE
             WHEN l.status_value IS NULL THEN g.status
             WHEN pg_catalog.jsonb_typeof(l.status_value) = 'string' THEN l.status_value #>> '{}'
           END AS status,
           CASE
             WHEN l.currency_value IS NULL THEN g.currency
             WHEN pg_catalog.jsonb_typeof(l.currency_value) = 'string'
                  AND EXISTS (
                    SELECT 1
                      FROM public.currency_metadata AS m
                     WHERE m.code = pg_catalog.lower(pg_catalog.btrim(l.currency_value #>> '{}'))
                  )
               THEN pg_catalog.lower(pg_catalog.btrim(l.currency_value #>> '{}'))
           END AS currency,
           CASE
             WHEN pg_catalog.jsonb_typeof(l.lines_value) = 'array'
                  AND pg_catalog.jsonb_array_length(l.lines_value) > 0 THEN l.lines_value
           END AS lines
      FROM corrected AS g
      CROSS JOIN LATERAL (
        SELECT g.latest[1] AS amount_value,
               g.latest[2] AS fund_value,
               g.latest[3] AS worker_value,
               g.latest[4] AS status_value,
               g.latest[5] AS currency_value,
               g.latest[6] AS lines_value
      ) AS l
  ),
  money AS MATERIALIZED (
    SELECT e.*,
           pg_catalog.lower(pg_catalog.btrim(COALESCE(e.status, ''))) IN ('completed', 'succeeded', 'success') AS settled,
           GREATEST(0, e.amount - e.refund) AS net,
           LEAST(e.refund, GREATEST(0, e.amount)) AS refund_applied
      FROM effective AS e
  ),
  divided AS MATERIALIZED (
    SELECT m.*, share.net_share, share.refund_share, share.own_fund
      FROM money AS m
      CROSS JOIN LATERAL (
        SELECT private.legacy_split_share(m.net, split.weights, split.mine) AS net_share,
               CASE
                 WHEN m.refund_applied = 0 THEN 0
                 ELSE private.legacy_split_share(m.refund_applied, split.weights, split.mine)
               END AS refund_share,
               split.own_fund
          FROM (
            SELECT pg_catalog.array_agg(d.weight ORDER BY d.ord) AS weights,
                   pg_catalog.array_agg(d.mine ORDER BY d.ord) AS mine,
                   CASE
                     WHEN pg_catalog.count(DISTINCT d.fund) FILTER (WHERE d.mine) = 1
                       THEN pg_catalog.min(d.fund) FILTER (WHERE d.mine)
                   END AS own_fund
              FROM (
                SELECT line.ord,
                       CASE
                         WHEN pg_catalog.jsonb_typeof(line.value -> 'amountCents') = 'number'
                           THEN GREATEST(0, (line.value ->> 'amountCents')::NUMERIC)
                         ELSE 0
                       END AS weight,
                       COALESCE(
                         pg_catalog.jsonb_typeof(line.value -> 'missionaryId') = 'string'
                         AND line.value ->> 'missionaryId' = v_scope.worker_id::TEXT,
                         FALSE
                       ) AS mine,
                       CASE
                         WHEN pg_catalog.jsonb_typeof(line.value -> 'fundId') = 'string'
                           THEN line.value ->> 'fundId'
                       END AS fund
                  FROM pg_catalog.jsonb_array_elements(m.lines) WITH ORDINALITY AS line(value, ord)
              ) AS d
            HAVING pg_catalog.bool_or(d.mine)
          ) AS split
      ) AS share
     WHERE m.lines IS NOT NULL
  ),
  own AS MATERIALIZED (
    SELECT m.*, m.net AS net_share, m.refund_applied AS refund_share, m.fund AS own_fund
      FROM money AS m
     WHERE m.lines IS NULL
       AND m.worker = v_scope.worker_id::TEXT
    UNION ALL
    SELECT d.*
      FROM divided AS d
     WHERE NOT (d.settled AND d.net > 0 AND d.net_share = 0)
  ),
  partner AS MATERIALIZED (
    SELECT giver.record
      FROM (
        SELECT donor AS record
          FROM public.donors AS donor
         WHERE donor.id = ANY (ARRAY(
           SELECT DISTINCT o.donor_id
             FROM own AS o
            WHERE o.missionary_id = v_scope.worker_id
              AND o.is_anonymous IS NOT TRUE
         ))
        OFFSET 0
      ) AS giver
     WHERE (giver.record).tenant_id = v_scope.tenant_id
  ),
  named AS MATERIALIZED (
    SELECT (p.record).id AS id
      FROM partner AS p
     WHERE private.donor_named_to_worker(p.record, v_scope.worker_id)
  ),
  shown_fund AS MATERIALIZED (
    SELECT f.own_fund,
           private.legacy_visible_fund_id(v_scope.tenant_id, f.own_fund, v_scope.worker_id) AS id
      FROM (SELECT DISTINCT o.own_fund FROM own AS o WHERE o.own_fund IS NOT NULL) AS f
  )
  SELECT o.id,
         v_scope.tenant_id,
         CASE
           WHEN o.missionary_id = v_scope.worker_id
                AND o.is_anonymous IS NOT TRUE
                AND o.donor_id IN (SELECT n.id FROM named AS n)
             THEN o.donor_id
         END,
         o.net_share + o.refund_share,
         o.refund_share,
         shown_fund.id,
         CASE WHEN o.missionary_id = v_scope.worker_id THEN o.missionary_id END,
         o.currency,
         CASE WHEN o.settled THEN 'completed' ELSE o.status END,
         o.donation_type,
         o.is_recurring,
         o.gift_date,
         o.created_at
    FROM own AS o
    LEFT JOIN shown_fund
      ON shown_fund.own_fund = o.own_fund;
END;
$$;

NOTIFY pgrst, 'reload schema';

COMMIT;
