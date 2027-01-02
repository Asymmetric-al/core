-- AL-1218. The opening of Field Accounts tells nobody which worker a gift was for. Its
-- text named the fund of a worker by ID, so the review answered that ID, and the digest
-- of the text could confirm a guess. What was left out for workers is now one part for
-- each reason (how many and how much), and each family carries one factsSha256 over its
-- fact IDs and amounts rather than one digest per fund. Funds that belong to no worker
-- still keep their counts and sums.
--
-- An opening that was prepared before this file and left out a gift to the fund of a
-- worker has the earlier text. It no longer counts for a start (manifest_differs) until
-- Finance reviews and prepares it again.
--
-- Recovery. A second run writes the same text again and changes nothing else.
-- SELECT strpos(prosrc, 'w.missionary_id') > 0 FROM pg_proc
--  WHERE oid = 'private.field_account_opening_package'::REGPROC;
-- Down: rollback_20270357366977_al1218_opening_worker_funds.sql.
-- Grants: docs/security/function-execute-grants/al-1218-opening-manifest.md.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION private.field_account_opening_package(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT, p_through_date DATE,
  OUT causes JSONB, OUT time_zone TEXT, OUT boundary_at TIMESTAMPTZ, OUT content TEXT
)
RETURNS RECORD LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_positions JSONB;
  v_families JSONB;
  v_dispositions JSONB;
  v_control JSONB;
  v_carried JSONB;
BEGIN
  IF p_tenant_id IS NULL OR p_tenant_id::TEXT IS DISTINCT FROM
     pg_catalog.current_setting('app.current_tenant_id', TRUE) THEN
    RAISE EXCEPTION 'field_account_opening_package: another organization is entered'
      USING ERRCODE = '42501';
  END IF;

  SELECT le.tax_time_zone INTO time_zone
    FROM public.legal_entities AS le
   WHERE le.tenant_id = p_tenant_id AND le.id = p_legal_entity_id;
  boundary_at := p_through_date::TIMESTAMP AT TIME ZONE time_zone;

  SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'fieldAccountId', a.id, 'positionMinor', '0') ORDER BY a.id)
    INTO v_positions
    FROM private.field_accounts AS a
   WHERE a.tenant_id = p_tenant_id AND a.legal_entity_id = p_legal_entity_id
     AND a.currency = p_currency;

  SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'code', c.code, 'facts', NULL, 'earliestOn', NULL) ORDER BY c.place)
    INTO causes
    FROM (VALUES
      (1, 'accounts_missing', v_positions IS NULL),
      (2, 'already_started', EXISTS (
         SELECT 1 FROM private.field_accounts_started_at(
           p_tenant_id, p_legal_entity_id, p_currency) AS s WHERE s.started_at IS NOT NULL)),
      (3, 'accounts_in_use', EXISTS (
         SELECT 1 FROM private.field_account_occurrences AS o
          WHERE o.tenant_id = p_tenant_id AND o.legal_entity_id = p_legal_entity_id
            AND o.currency = p_currency)),
      (4, 'time_zone_missing', time_zone IS NULL),
      (5, 'day_not_begun', boundary_at > pg_catalog.clock_timestamp())
    ) AS c(place, code, held)
   WHERE c.held;

  IF causes IS NOT NULL THEN
    RETURN;
  END IF;

  WITH facts AS MATERIALIZED (
    -- A gift to a worker names no fund here: neither the answer nor the digest
    -- of the text may tell which worker it was for.
    SELECT f.family, f.fact_id, f.disposition, f.reason, f.amount_minor, f.happened_on,
           CASE WHEN w.missionary_id IS NULL THEN f.fund_id END AS fund_id
      FROM private.field_account_earlier_facts(
             p_tenant_id, p_legal_entity_id, p_currency, p_through_date, time_zone) AS f
      LEFT JOIN public.funds AS w ON w.tenant_id = p_tenant_id AND w.id = f.fund_id
  )
  SELECT (
           SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                    'code', c.reason, 'facts', c.facts,
                    'earliestOn', pg_catalog.to_char(c.earliest_on, 'YYYY-MM-DD'))
                  ORDER BY c.reason COLLATE "C")
             FROM (SELECT f.reason, pg_catalog.count(*) AS facts,
                          pg_catalog.min(f.happened_on) AS earliest_on
                     FROM facts AS f WHERE f.disposition = 'unresolved' GROUP BY f.reason) AS c
         ), (
           SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                    'name', n.name,
                    'facts', (SELECT pg_catalog.count(*) FROM facts AS f WHERE f.family = n.name),
                    'factsSha256', (
                      SELECT CASE WHEN pg_catalog.count(*) > 0 THEN
                               pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
                                 pg_catalog.string_agg(
                                   f.fact_id::TEXT || ' ' || COALESCE(f.amount_minor::TEXT, ''),
                                   E'\n' ORDER BY f.fact_id), 'UTF8')), 'hex')
                             END
                        FROM facts AS f WHERE f.family = n.name
                    ))
                  ORDER BY n.place)
             FROM pg_catalog.unnest(ARRAY[
               'gift_lines', 'staged_gifts', 'payments', 'payment_cases', 'monthly_payment_cases',
               'payment_messages', 'reimbursement_payments'
             ]) WITH ORDINALITY AS n(name, place)
         ), (
           SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                    'family', d.family, 'disposition', d.disposition, 'reason', d.reason,
                    'fundId', d.fund_id, 'facts', d.facts, 'amountMinor', d.amount_minor::TEXT)
                  ORDER BY d.family COLLATE "C", d.reason COLLATE "C", d.fund_id), '[]'::JSONB)
             FROM (SELECT f.family, f.disposition, f.reason, f.fund_id,
                          pg_catalog.count(*) AS facts, pg_catalog.sum(f.amount_minor) AS amount_minor
                     FROM facts AS f GROUP BY f.family, f.disposition, f.reason, f.fund_id) AS d
         ), (
           SELECT pg_catalog.jsonb_build_object(
                    'accounts', pg_catalog.jsonb_array_length(v_positions), 'positionMinor', '0',
                    'facts', pg_catalog.count(*),
                    'leftOutMinor', COALESCE(pg_catalog.sum(f.amount_minor), 0)::TEXT)
             FROM facts AS f
         )
    INTO causes, v_families, v_dispositions, v_control;

  IF causes IS NOT NULL THEN
    RETURN;
  END IF;

  -- Nothing was paid on these before the day, or the facts above would stop here.
  -- They keep their own identity and state. The opening pays and closes nothing.
  SELECT pg_catalog.jsonb_build_object(
           'reimbursements', pg_catalog.count(*),
           'amountMinor', COALESCE(pg_catalog.sum(o.amount_minor), 0)::TEXT,
           'reimbursementsSha256', pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
             COALESCE(pg_catalog.string_agg(o.id::TEXT || ' ' || o.amount_minor::TEXT, E'\n'
               ORDER BY o.id), ''), 'UTF8')), 'hex'))
    INTO v_carried
    FROM private.reimbursement_obligations AS o
   WHERE o.tenant_id = p_tenant_id AND o.legal_entity_id = p_legal_entity_id
     AND o.currency = p_currency AND o.recorded_at < boundary_at;

  content := pg_catalog.jsonb_build_object(
    'contract', 'field_account_opening_manifest@1',
    'basis', 'no_prior_position',
    'tenantId', p_tenant_id,
    'legalEntityId', p_legal_entity_id,
    'currency', p_currency,
    'throughDate', pg_catalog.to_char(p_through_date, 'YYYY-MM-DD'),
    'timeZone', time_zone,
    'boundaryAt', pg_catalog.to_char(boundary_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'positions', v_positions,
    'families', v_families,
    'dispositions', v_dispositions,
    'carriedForward', v_carried,
    'control', v_control,
    'statement', private.field_account_opening_statement()
  )::TEXT;
END;
$$;

COMMIT;
