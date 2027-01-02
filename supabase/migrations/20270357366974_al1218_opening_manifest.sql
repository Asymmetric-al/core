-- AL-1218, D17 and ADR-0106. Finance prepares the opening of one Legal Entity
-- and currency whose Field Accounts have no earlier position. Core works out
-- every fact that it holds from before the first day, and Finance states what
-- Core can't see. The manifest keeps both apart, with a written zero for each
-- account.
--
-- Preparing starts nothing. No balance, gift or account changes here, and
-- private.field_accounts_started_at still answers nothing. #1221 starts the
-- accounts, after private.field_account_opening_manifest_faults has worked
-- everything out again.
--
-- An opening from earlier balances stays closed. The table refuses that basis
-- until Phase 29 keeps private files, staff can stage them for import, and #628
-- protects the people in them.
--
-- Recovery. A second run stops at CREATE TABLE (42P07) and changes nothing.
-- SELECT to_regclass('private.field_account_opening_manifests') IS NOT NULL;
-- Down: rollback_20270357366974_al1218_opening_manifest.sql before use only.
-- Grants: docs/security/function-execute-grants/al-1218-opening-manifest.md.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE private.field_account_opening_manifests (
  id UUID NOT NULL DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  currency TEXT NOT NULL REFERENCES public.currency_metadata(code) ON DELETE RESTRICT,
  version BIGINT NOT NULL,
  state TEXT NOT NULL,
  basis TEXT,
  through_date DATE,
  time_zone TEXT,
  boundary_at TIMESTAMPTZ,
  content TEXT,
  manifest_sha256 TEXT,
  recorded_at TIMESTAMPTZ NOT NULL,
  recorded_by UUID NOT NULL,
  recorded_by_assignment_id UUID NOT NULL,
  command_id UUID NOT NULL,
  written_in XID8 NOT NULL DEFAULT pg_current_xact_id(),
  CONSTRAINT field_account_opening_manifests_pkey PRIMARY KEY (id),
  CONSTRAINT field_account_opening_manifests_version_key
    UNIQUE (tenant_id, legal_entity_id, currency, version),
  CONSTRAINT field_account_opening_manifests_scope_key
    UNIQUE (tenant_id, legal_entity_id, currency, id),
  CONSTRAINT field_account_opening_manifests_command_key UNIQUE (tenant_id, command_id),
  CONSTRAINT field_account_opening_manifests_version_check
    CHECK (version BETWEEN 1 AND 9007199254740991),
  CONSTRAINT field_account_opening_manifests_state_check CHECK (state IN ('prepared', 'withdrawn')),
  CONSTRAINT field_account_opening_manifests_basis_check CHECK (basis = 'no_prior_position'),
  CONSTRAINT field_account_opening_manifests_whole_check CHECK (
    num_nonnulls(basis, through_date, time_zone, boundary_at, content, manifest_sha256)
      = CASE state WHEN 'prepared' THEN 6 ELSE 0 END),
  CONSTRAINT field_account_opening_manifests_digest_check
    CHECK (manifest_sha256 = encode(sha256(convert_to(content, 'UTF8')), 'hex')),
  CONSTRAINT field_account_opening_manifests_legal_entity_fk
    FOREIGN KEY (tenant_id, legal_entity_id)
    REFERENCES public.legal_entities(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT field_account_opening_manifests_recorded_by_fk
    FOREIGN KEY (tenant_id, recorded_by_assignment_id)
    REFERENCES authz.memberships(tenant_id, id) ON DELETE RESTRICT
);

-- Zero is the only position that can be stated without evidence.
CREATE TABLE private.field_account_opening_manifest_positions (
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  currency TEXT NOT NULL,
  manifest_id UUID NOT NULL,
  field_account_id UUID NOT NULL,
  position_minor BIGINT NOT NULL,
  CONSTRAINT field_account_opening_manifest_positions_pkey
    PRIMARY KEY (tenant_id, manifest_id, field_account_id),
  CONSTRAINT field_account_opening_manifest_positions_zero_check CHECK (position_minor = 0),
  CONSTRAINT field_account_opening_manifest_positions_manifest_fk
    FOREIGN KEY (tenant_id, legal_entity_id, currency, manifest_id)
    REFERENCES private.field_account_opening_manifests(tenant_id, legal_entity_id, currency, id)
    ON DELETE RESTRICT,
  CONSTRAINT field_account_opening_manifest_positions_account_fk
    FOREIGN KEY (tenant_id, legal_entity_id, currency, field_account_id)
    REFERENCES private.field_accounts(tenant_id, legal_entity_id, currency, id) ON DELETE RESTRICT
);

ALTER TABLE private.field_account_opening_manifests OWNER TO postgres;
ALTER TABLE private.field_account_opening_manifests ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.field_account_opening_manifests FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.field_account_opening_manifests
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.field_account_opening_manifests TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.field_account_opening_manifests
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

ALTER TABLE private.field_account_opening_manifest_positions OWNER TO postgres;
ALTER TABLE private.field_account_opening_manifest_positions ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.field_account_opening_manifest_positions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.field_account_opening_manifest_positions
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.field_account_opening_manifest_positions TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.field_account_opening_manifest_positions
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

-- A manifest is whole when it commits, and closed from then on. A position can
-- only join the manifest that the same transaction wrote.
CREATE FUNCTION private.field_account_opening_position_belongs()
RETURNS TRIGGER LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM private.field_account_opening_manifests AS m
     WHERE m.tenant_id = NEW.tenant_id AND m.id = NEW.manifest_id
       AND m.written_in = pg_catalog.pg_current_xact_id()
  ) THEN
    RAISE EXCEPTION 'field_account_opening_manifest_closed' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION private.field_account_opening_position_belongs() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_account_opening_position_belongs()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

-- This check runs when the transaction commits. The caller is the signed-in
-- role again by then, and that role can't read this schema, so the check runs as
-- its owner. It reads the positions of the new manifest and nothing else, and
-- its answer names no row.
CREATE FUNCTION private.field_account_opening_manifest_whole()
RETURNS TRIGGER LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF (SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'fieldAccountId', p.field_account_id, 'positionMinor', p.position_minor::TEXT)
             ORDER BY p.field_account_id)
        FROM private.field_account_opening_manifest_positions AS p
       WHERE p.tenant_id = NEW.tenant_id AND p.manifest_id = NEW.id
     ) IS DISTINCT FROM NEW.content::JSONB -> 'positions' THEN
    RAISE EXCEPTION 'field_account_opening_manifest_incomplete' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;
ALTER FUNCTION private.field_account_opening_manifest_whole() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_account_opening_manifest_whole()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE CONSTRAINT TRIGGER field_account_opening_manifests_whole
  AFTER INSERT ON private.field_account_opening_manifests
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION private.field_account_opening_manifest_whole();
ALTER TABLE private.field_account_opening_manifests
  ENABLE ALWAYS TRIGGER field_account_opening_manifests_whole;
CREATE TRIGGER field_account_opening_manifests_no_mutate
  BEFORE UPDATE OR DELETE ON private.field_account_opening_manifests
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.field_account_opening_manifests
  ENABLE ALWAYS TRIGGER field_account_opening_manifests_no_mutate;
CREATE TRIGGER field_account_opening_manifests_no_truncate
  BEFORE TRUNCATE ON private.field_account_opening_manifests
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.field_account_opening_manifests
  ENABLE ALWAYS TRIGGER field_account_opening_manifests_no_truncate;

CREATE TRIGGER field_account_opening_manifest_positions_belongs
  BEFORE INSERT ON private.field_account_opening_manifest_positions
  FOR EACH ROW EXECUTE FUNCTION private.field_account_opening_position_belongs();
ALTER TABLE private.field_account_opening_manifest_positions
  ENABLE ALWAYS TRIGGER field_account_opening_manifest_positions_belongs;
CREATE TRIGGER field_account_opening_manifest_positions_no_mutate
  BEFORE UPDATE OR DELETE ON private.field_account_opening_manifest_positions
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.field_account_opening_manifest_positions
  ENABLE ALWAYS TRIGGER field_account_opening_manifest_positions_no_mutate;
CREATE TRIGGER field_account_opening_manifest_positions_no_truncate
  BEFORE TRUNCATE ON private.field_account_opening_manifest_positions
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.field_account_opening_manifest_positions
  ENABLE ALWAYS TRIGGER field_account_opening_manifest_positions_no_truncate;

-- What Finance states. It goes into the manifest word for word, so a changed
-- text is a changed manifest.
CREATE FUNCTION private.field_account_opening_statement()
RETURNS TEXT LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT 'Outside Asym, this legal entity has nothing from before the first day to bring into '
    'these Field Accounts: no unspent support, no overspent account, and no reimbursement or '
    'pay that is still owed. Every field account can open at zero.';
$$;
ALTER FUNCTION private.field_account_opening_statement() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_account_opening_statement()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

-- Every fact about support that Core holds from before the first day, each with
-- one D17 disposition. "Before" is the rule of private.settle_field_account_gift:
-- posted before the day began, or dated before it in the entity's zone.
--
-- A gift is judged by every place it ever had. It was support if one of them
-- counted for a Field Account then, or belongs to a worker and was never linked.
-- Its original line and amount stand for it, so a later refund changes nothing
-- here. A payment that Core received and made no gift of stays unresolved until
-- its case is closed or a gift is staged for it. Where no legal entity is known
-- for a payment, it counts for each one.
CREATE FUNCTION private.field_account_earlier_facts(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT, p_through_date DATE, p_time_zone TEXT
)
RETURNS TABLE (
  family TEXT, fact_id UUID, disposition TEXT, reason TEXT,
  fund_id UUID, amount_minor BIGINT, happened_on DATE
)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  WITH environment AS MATERIALIZED (
    SELECT (private.environment_kind() IN ('disposable', 'shared')) IS TRUE AS counts_tests
  ), gifts AS MATERIALIZED (
    SELECT g.id, g.posted_at, b.livemode, d.day
      FROM public.posted_gifts AS g
      LEFT JOIN public.staged_gifts AS s ON s.tenant_id = g.tenant_id AND s.id = g.staged_gift_id
      LEFT JOIN public.payment_account_bindings AS b
        ON b.tenant_id = g.tenant_id AND b.id = g.payment_account_binding_id
     CROSS JOIN LATERAL (
       SELECT COALESCE((s.paid_at AT TIME ZONE p_time_zone)::DATE, g.gift_date) AS day
     ) AS d
     WHERE g.tenant_id = p_tenant_id AND g.legal_entity_id = p_legal_entity_id
       AND g.currency = p_currency
       AND (g.posted_at < p_through_date::TIMESTAMP AT TIME ZONE p_time_zone
            OR d.day < p_through_date)
  ), lines AS MATERIALIZED (
    SELECT l.id, l.fund_id, l.missionary_id, l.is_fee_cover, l.amount, g.posted_at, g.livemode, g.day
      FROM gifts AS g
      JOIN public.posted_gift_lines AS l ON l.tenant_id = p_tenant_id AND l.posted_gift_id = g.id
  ), places AS (
    SELECT l.id AS line_id, l.fund_id, l.missionary_id, l.posted_at AS since
      FROM lines AS l WHERE NOT l.is_fee_cover
    UNION ALL
    SELECT v.posted_gift_line_id, v.fund_id, NULL, v.created_at
      FROM gifts AS g
      JOIN public.posted_gift_successors AS v
        ON v.tenant_id = p_tenant_id AND v.posted_gift_id = g.id
     WHERE v.action = 'fund_correction'
  ), links AS (
    SELECT k.fund_id, k.missionary_id, k.support_assignment_id, k.effective_from,
           pg_catalog.lead(k.effective_from, 1, 'infinity') OVER (
             PARTITION BY k.fund_id, k.missionary_id ORDER BY k.version) AS effective_to
      FROM private.field_support_sources AS k
     WHERE k.tenant_id = p_tenant_id AND k.legal_entity_id = p_legal_entity_id
  ), judged AS (
    SELECT p.line_id,
           pg_catalog.bool_or(k.support_assignment_id IS NOT NULL OR (
             k.effective_from IS NULL AND COALESCE(p.missionary_id, f.missionary_id) IS NOT NULL
           )) AS was_support,
           pg_catalog.bool_or(k.effective_from IS NOT NULL) AS was_linked
      FROM places AS p
      LEFT JOIN public.funds AS f ON f.tenant_id = p_tenant_id AND f.id = p.fund_id
      LEFT JOIN links AS k
        ON COALESCE(k.fund_id, k.missionary_id) = COALESCE(p.fund_id, p.missionary_id)
       AND (k.fund_id IS NULL) = (p.fund_id IS NULL)
       AND p.since >= k.effective_from AND p.since < k.effective_to
     GROUP BY p.line_id
  ), accounts AS (
    -- One provider account belongs to one legal entity.
    SELECT a.provider_account_id, a.livemode, a.legal_entity_id
      FROM public.payment_provider_accounts AS a WHERE a.tenant_id = p_tenant_id
  ), messages AS (
    SELECT e.id FROM public.stripe_connect_events AS e
     WHERE e.tenant_id = p_tenant_id
       AND e.event_type IN ('payment_intent.succeeded', 'invoice.paid')
       AND e.processing_status IN ('received', 'processing', 'failed')
    UNION ALL
    SELECT e.id FROM public.stripe_connect_events AS e
     WHERE e.tenant_id = p_tenant_id
       AND e.event_type IN ('payment_intent.succeeded', 'invoice.paid')
       AND e.processing_status = 'dead_letter'
    UNION ALL
    SELECT e.id FROM public.stripe_connect_events AS e
     WHERE e.tenant_id = p_tenant_id
       AND e.event_type = 'payment_intent.succeeded'
       AND e.processing_status = 'processed'
       AND e.processing_outcome ->> 'effect' = 'succeeded'
       AND e.processing_outcome ->> 'outcome' IS DISTINCT FROM 'applied'
  ), found AS (
    SELECT 'gift_lines' AS family, l.id AS fact_id, l.livemode,
           CASE WHEN l.is_fee_cover THEN 'fee_cover'
                WHEN j.was_support THEN 'earlier_support'
                WHEN j.was_linked THEN 'link_stopped'
                ELSE 'not_linked' END AS reason,
           l.fund_id, l.amount AS amount_minor, l.day AS happened_on
      FROM lines AS l
      LEFT JOIN judged AS j ON j.line_id = l.id
    UNION ALL
    SELECT 'staged_gifts', s.id, d.livemode,
           CASE WHEN s.status IN ('refunded', 'voided') THEN 'returned_before_posting'
                ELSE 'gift_not_posted' END,
           NULL, s.amount,
           COALESCE((s.paid_at AT TIME ZONE p_time_zone)::DATE, s.gift_date,
                    (s.created_at AT TIME ZONE p_time_zone)::DATE)
      FROM public.staged_gifts AS s
      JOIN public.donations AS d ON d.id = s.donation_id
     WHERE s.tenant_id = p_tenant_id AND s.currency = p_currency
       AND COALESCE(s.legal_entity_id, p_legal_entity_id) = p_legal_entity_id
       AND s.status <> 'failed'
       AND NOT EXISTS (
         SELECT 1 FROM public.posted_gifts AS g
          WHERE g.tenant_id = s.tenant_id AND g.staged_gift_id = s.id)
    UNION ALL
    SELECT 'payments', d.id, d.livemode,
           CASE d.status WHEN 'refunded' THEN 'returned_before_posting' ELSE 'gift_not_posted' END,
           NULL, d.amount, d.gift_date
      FROM public.donations AS d
     WHERE d.tenant_id = p_tenant_id AND d.currency = p_currency
       AND COALESCE(d.legal_entity_id, p_legal_entity_id) = p_legal_entity_id
       AND COALESCE(d.status, 'pending') NOT IN ('pending', 'processing', 'failed', 'abandoned')
       AND NOT EXISTS (SELECT 1 FROM public.staged_gifts AS s WHERE s.donation_id = d.id)
       AND NOT EXISTS (
         SELECT 1 FROM public.posted_gifts AS g
          WHERE g.tenant_id = d.tenant_id AND g.donation_id = d.id)
    UNION ALL
    -- The money and the day of a case are those of private.accounting_gifts_held.
    SELECT 'payment_cases', c.id, COALESCE(c.livemode, e.livemode), 'payment_open', NULL, NULL,
           COALESCE(d.gift_date, (COALESCE(
             e.event_created_at,
             CASE WHEN pg_catalog.jsonb_typeof(c.provider_object -> 'paid_at') = 'number'
                   AND (c.provider_object ->> 'paid_at') ~ '^[1-9][0-9]{0,10}$'
                  THEN pg_catalog.to_timestamp((c.provider_object ->> 'paid_at')::DOUBLE PRECISION) END,
             c.created_at) AT TIME ZONE p_time_zone)::DATE)
      FROM public.payment_event_cases AS c
      LEFT JOIN public.stripe_connect_events AS e ON e.tenant_id = c.tenant_id AND e.id = c.event_id
      LEFT JOIN public.donations AS d
        ON d.tenant_id = c.tenant_id AND d.id = c.donation_id
       AND c.kind IN ('refund_missing_in_core', 'refund_mismatch',
                      'dispute_missing_in_core', 'dispute_mismatch')
      LEFT JOIN accounts AS a
        ON a.provider_account_id = COALESCE(c.provider_account_ref, e.provider_account_id)
       AND a.livemode = COALESCE(c.livemode, e.livemode)
     WHERE c.tenant_id = p_tenant_id AND c.resolved_at IS NULL
       AND COALESCE(c.legal_entity_id, a.legal_entity_id, p_legal_entity_id) = p_legal_entity_id
       AND CASE c.provenance WHEN 'event' THEN e.event_type = 'payment_intent.succeeded'
                ELSE c.kind <> 'effect_missing_at_provider' END
    UNION ALL
    SELECT 'monthly_payment_cases', c.id, e.livemode, 'payment_open', NULL, NULL,
           (private.staged_gift_paid_at(e.tenant_id, NULL, e.stripe_event_id, NULL)
             AT TIME ZONE p_time_zone)::DATE
      FROM public.recurring_invoice_cases AS c
      JOIN public.recurring_invoices AS i ON i.tenant_id = c.tenant_id AND i.id = c.inv_row_id
      JOIN public.recurring_groups AS r ON r.tenant_id = i.tenant_id AND r.id = i.group_id
      JOIN public.stripe_connect_events AS e ON e.tenant_id = c.tenant_id AND e.id = c.event_id
     WHERE c.tenant_id = p_tenant_id AND c.resolved_at IS NULL AND c.paid_cents > 0
       AND r.legal_entity_id = p_legal_entity_id
    UNION ALL
    SELECT 'payment_messages', e.id, e.livemode, 'payment_open', NULL, NULL,
           (private.staged_gift_paid_at(e.tenant_id, NULL, e.stripe_event_id, NULL)
             AT TIME ZONE p_time_zone)::DATE
      FROM messages AS m
      JOIN public.stripe_connect_events AS e ON e.tenant_id = p_tenant_id AND e.id = m.id
      LEFT JOIN accounts AS a
        ON a.provider_account_id = e.provider_account_id AND a.livemode = e.livemode
     WHERE COALESCE(a.legal_entity_id, p_legal_entity_id) = p_legal_entity_id
       AND NOT EXISTS (
         SELECT 1 FROM public.payment_event_cases AS c
          WHERE c.tenant_id = p_tenant_id AND c.event_id = e.id)
       AND NOT EXISTS (
         SELECT 1 FROM public.payment_event_cases AS c
          WHERE c.tenant_id = p_tenant_id AND c.id::TEXT = e.processing_outcome ->> 'case_id')
       AND NOT EXISTS (
         SELECT 1 FROM public.recurring_invoice_cases AS c
          WHERE c.tenant_id = p_tenant_id AND c.event_id = e.id)
       AND NOT EXISTS (
         SELECT 1 FROM public.donations AS d
           JOIN public.staged_gifts AS s ON s.donation_id = d.id
          WHERE d.tenant_id = p_tenant_id AND d.intake_format = 'line_based'
            AND d.provider_account_ref = e.provider_account_id AND d.livemode = e.livemode
            AND d.stripe_payment_intent_id = e.raw_payload #>> '{data,object,id}')
    UNION ALL
    SELECT 'reimbursement_payments', o.id, NULL,
           CASE WHEN EXISTS (
             SELECT 1 FROM private.external_payment_occurrences AS c
              WHERE c.tenant_id = o.tenant_id AND c.corrects_id = o.id
           ) THEN 'corrected_record' ELSE 'reimbursement_paid' END,
           NULL, o.amount_minor, o.happened_on
      FROM private.external_payment_occurrences AS o
     WHERE o.tenant_id = p_tenant_id AND o.legal_entity_id = p_legal_entity_id
       AND o.currency = p_currency
  )
  SELECT f.family, f.fact_id,
         CASE WHEN r.reason IN ('earlier_support', 'gift_not_posted', 'payment_open', 'reimbursement_paid')
              THEN 'unresolved' ELSE 'intentional_exclusion' END,
         r.reason, f.fund_id, f.amount_minor, f.happened_on
    FROM found AS f
   CROSS JOIN environment AS n
   CROSS JOIN LATERAL (
     SELECT CASE WHEN f.livemode IS FALSE AND NOT n.counts_tests THEN 'test_payment'
                 ELSE f.reason END AS reason
   ) AS r
   -- A gift that was posted before the day is earlier, whatever its date says.
   WHERE (f.family = 'gift_lines' OR f.happened_on < p_through_date)
     -- A test payment that never became a gift moved nothing.
     AND NOT (r.reason = 'test_payment' AND f.amount_minor IS NULL);
$$;
ALTER FUNCTION private.field_account_earlier_facts(UUID, UUID, TEXT, DATE, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_account_earlier_facts(UUID, UUID, TEXT, DATE, TEXT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

-- One snapshot for the whole answer: STABLE reads everything as of the calling
-- statement. The answer has causes or a content, never both.
CREATE FUNCTION private.field_account_opening_package(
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
    SELECT * FROM private.field_account_earlier_facts(
      p_tenant_id, p_legal_entity_id, p_currency, p_through_date, time_zone)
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
                    'facts', (SELECT pg_catalog.count(*) FROM facts AS f WHERE f.family = n.name))
                  ORDER BY n.place)
             FROM pg_catalog.unnest(ARRAY[
               'gift_lines', 'staged_gifts', 'payments', 'payment_cases', 'monthly_payment_cases',
               'payment_messages', 'reimbursement_payments'
             ]) WITH ORDINALITY AS n(name, place)
         ), (
           SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                    'family', d.family, 'disposition', d.disposition, 'reason', d.reason,
                    'fundId', d.fund_id, 'facts', d.facts, 'amountMinor', d.amount_minor::TEXT,
                    'factsSha256', d.facts_sha256)
                  ORDER BY d.family COLLATE "C", d.reason COLLATE "C", d.fund_id), '[]'::JSONB)
             FROM (SELECT f.family, f.disposition, f.reason, f.fund_id,
                          pg_catalog.count(*) AS facts, pg_catalog.sum(f.amount_minor) AS amount_minor,
                          pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
                            pg_catalog.string_agg(f.fact_id::TEXT || ' ' || f.amount_minor::TEXT, E'\n'
                              ORDER BY f.fact_id), 'UTF8')), 'hex') AS facts_sha256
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
ALTER FUNCTION private.field_account_opening_package(UUID, UUID, TEXT, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_account_opening_package(UUID, UUID, TEXT, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.field_account_opening_package(UUID, UUID, TEXT, DATE)
  TO tenant_guard;

-- For the start (#1221). It works the whole cohort out again and returns what
-- is wrong with this manifest, or nothing. Call it as a statement of its own,
-- after private.hold_field_account_gifts and before anything is written: that
-- hold also keeps Finance from replacing or withdrawing the manifest meanwhile.
CREATE FUNCTION private.field_account_opening_manifest_faults(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT,
  p_manifest_id UUID, p_manifest_sha256 TEXT
)
RETURNS TEXT[] LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_latest private.field_account_opening_manifests;
  v_package RECORD;
BEGIN
  IF p_tenant_id IS NULL OR p_tenant_id::TEXT IS DISTINCT FROM
     pg_catalog.current_setting('app.current_tenant_id', TRUE) THEN
    RAISE EXCEPTION 'field_account_opening_manifest_faults: another organization is entered'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_latest
    FROM private.field_account_opening_manifests AS m
   WHERE m.tenant_id = p_tenant_id AND m.legal_entity_id = p_legal_entity_id
     AND m.currency = p_currency
   ORDER BY m.version DESC LIMIT 1;

  IF (v_latest.state = 'prepared' AND v_latest.id = p_manifest_id
      AND v_latest.manifest_sha256 = p_manifest_sha256) IS NOT TRUE THEN
    RETURN ARRAY['manifest_not_current'];
  END IF;

  SELECT * INTO v_package
    FROM private.field_account_opening_package(
      p_tenant_id, p_legal_entity_id, p_currency, v_latest.through_date);

  IF v_package.causes IS NOT NULL THEN
    RETURN ARRAY(SELECT c.value ->> 'code'
                   FROM pg_catalog.jsonb_array_elements(v_package.causes) WITH ORDINALITY AS c
                  ORDER BY c.ordinality);
  ELSIF (v_package.content = v_latest.content
         AND v_package.boundary_at = v_latest.boundary_at) IS NOT TRUE THEN
    RETURN ARRAY['manifest_differs'];
  END IF;

  RETURN ARRAY[]::TEXT[];
END;
$$;
ALTER FUNCTION private.field_account_opening_manifest_faults(UUID, UUID, TEXT, UUID, TEXT)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_account_opening_manifest_faults(UUID, UUID, TEXT, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.field_account_opening_manifest_faults(UUID, UUID, TEXT, UUID, TEXT)
  TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.review_field_account_opening(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT, p_through_date DATE
)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_version BIGINT;
  v_package RECORD;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'field_accounts.prepare_opening');
  IF (p_currency ~ '^[a-z]{3}$' AND p_through_date BETWEEN DATE '2000-01-01' AND DATE '9999-12-31')
     IS NOT TRUE THEN
    RAISE EXCEPTION 'field_account_opening_invalid' USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'field_accounts.prepare_opening');
  PERFORM 1 FROM authz.assignment_legal_entity_grants AS g
   WHERE g.tenant_id = v_ctx.tenant_id AND g.assignment_id = v_ctx.assignment_id
     AND g.withdrawn_at IS NULL ORDER BY g.id FOR SHARE;
  IF (p_legal_entity_id = ANY (authz.assignment_legal_entities(v_ctx.assignment_id))) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  SELECT COALESCE(pg_catalog.max(m.version), 0) INTO v_version
    FROM private.field_account_opening_manifests AS m
   WHERE m.tenant_id = v_ctx.tenant_id AND m.legal_entity_id = p_legal_entity_id
     AND m.currency = p_currency;
  SELECT * INTO v_package
    FROM private.field_account_opening_package(
      v_ctx.tenant_id, p_legal_entity_id, p_currency, p_through_date);

  IF v_package.causes IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'blocked', 'causes', v_package.causes);
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'reviewed',
    'version', v_version,
    'throughDate', pg_catalog.to_char(p_through_date, 'YYYY-MM-DD'),
    'timeZone', v_package.time_zone,
    'accounts', (
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'id', a.id, 'name', s.label, 'positionMinor', p.value ->> 'positionMinor')
             ORDER BY pg_catalog.lower(s.label), a.id)
        FROM pg_catalog.jsonb_array_elements(v_package.content::JSONB -> 'positions') AS p
        JOIN private.field_accounts AS a
          ON a.tenant_id = v_ctx.tenant_id AND a.id = (p.value ->> 'fieldAccountId')::UUID
        JOIN private.field_support_assignments AS s
          ON s.tenant_id = a.tenant_id AND s.id = a.support_assignment_id),
    -- A worker's fund can carry a protected name, so it has none here.
    'leftOut', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'reason', d.reason, 'fundId', d.fund_id,
               'fundName', CASE WHEN f.missionary_id IS NULL THEN f.name END,
               'facts', d.facts, 'amountMinor', d.amount_minor::TEXT)
             ORDER BY d.reason COLLATE "C", d.amount_minor DESC, d.fund_id), '[]'::JSONB)
        FROM (SELECT e.value ->> 'reason' AS reason, (e.value ->> 'fundId')::UUID AS fund_id,
                     pg_catalog.sum((e.value ->> 'facts')::BIGINT) AS facts,
                     pg_catalog.sum((e.value ->> 'amountMinor')::BIGINT) AS amount_minor
                FROM pg_catalog.jsonb_array_elements(v_package.content::JSONB -> 'dispositions') AS e
               GROUP BY 1, 2) AS d
        LEFT JOIN public.funds AS f ON f.tenant_id = v_ctx.tenant_id AND f.id = d.fund_id),
    'carriedForward', pg_catalog.jsonb_build_object(
      'reimbursements', v_package.content::JSONB #> '{carriedForward,reimbursements}',
      'amountMinor', v_package.content::JSONB #> '{carriedForward,amountMinor}'),
    'statement', v_package.content::JSONB ->> 'statement',
    'reviewedSha256', pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(v_package.content, 'UTF8')), 'hex')
  );
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.review_field_account_opening(UUID, UUID, TEXT, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.review_field_account_opening(UUID, UUID, TEXT, DATE)
  TO authenticated;

CREATE FUNCTION tenant_guard.save_field_account_opening(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT, p_expected_version BIGINT,
  p_state TEXT, p_through_date DATE, p_reviewed_sha256 TEXT, p_stated BOOLEAN,
  p_command_id UUID, p_correlation_id UUID
)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_prior private.field_account_opening_manifests;
  v_latest private.field_account_opening_manifests;
  v_package RECORD;
  v_saved private.field_account_opening_manifests;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'field_accounts.prepare_opening');
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;
  IF (p_currency ~ '^[a-z]{3}$' AND p_expected_version BETWEEN 0 AND 9007199254740990
      AND p_command_id IS NOT NULL AND p_correlation_id IS NOT NULL
      AND CASE p_state
            WHEN 'prepared' THEN p_stated AND p_reviewed_sha256 ~ '^[0-9a-f]{64}$'
              AND p_through_date BETWEEN DATE '2000-01-01' AND DATE '9999-12-31'
            WHEN 'withdrawn' THEN
              pg_catalog.num_nonnulls(p_through_date, p_reviewed_sha256, p_stated) = 0
          END) IS NOT TRUE THEN
    RAISE EXCEPTION 'field_account_opening_invalid' USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'field_accounts.prepare_opening');
  PERFORM 1 FROM authz.assignment_legal_entity_grants AS g
   WHERE g.tenant_id = v_ctx.tenant_id AND g.assignment_id = v_ctx.assignment_id
     AND g.withdrawn_at IS NULL ORDER BY g.id FOR SHARE;
  IF (p_legal_entity_id = ANY (authz.assignment_legal_entities(v_ctx.assignment_id))) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  -- The start (#1221), new accounts and links take this lock too. So the list
  -- of accounts stands still here, and a manifest stands still while it starts.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'field_accounts:' || v_ctx.tenant_id::TEXT || ':' || p_legal_entity_id::TEXT, 0));

  SELECT * INTO v_latest FROM private.field_account_opening_manifests AS m
   WHERE m.tenant_id = v_ctx.tenant_id AND m.legal_entity_id = p_legal_entity_id
     AND m.currency = p_currency
   ORDER BY m.version DESC LIMIT 1;
  SELECT * INTO v_prior FROM private.field_account_opening_manifests AS m
   WHERE m.tenant_id = v_ctx.tenant_id AND m.command_id = p_command_id;

  IF FOUND THEN
    IF (v_prior.recorded_by, v_prior.recorded_by_assignment_id, v_prior.legal_entity_id, v_prior.currency)
       IS DISTINCT FROM (v_ctx.actor_id, v_ctx.assignment_id, p_legal_entity_id, p_currency) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
    ELSIF (v_prior.version, v_prior.state, v_prior.through_date, v_prior.manifest_sha256)
       IS DISTINCT FROM (p_expected_version + 1, p_state, p_through_date, p_reviewed_sha256) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay', 'version', v_prior.version, 'state', v_prior.state,
      'manifestId', v_prior.id, 'manifestSha256', v_prior.manifest_sha256,
      'superseded', v_latest.version > v_prior.version);
  END IF;

  IF COALESCE(v_latest.version, 0) <> p_expected_version
     OR (p_state = 'withdrawn' AND v_latest.state IS DISTINCT FROM 'prepared') THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END IF;

  IF p_state = 'prepared' THEN
    SELECT * INTO v_package
      FROM private.field_account_opening_package(
        v_ctx.tenant_id, p_legal_entity_id, p_currency, p_through_date);
    IF v_package.causes IS NOT NULL THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'blocked', 'causes', v_package.causes);
    ELSIF p_reviewed_sha256 <> pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(v_package.content, 'UTF8')), 'hex') THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
    END IF;
  END IF;

  INSERT INTO private.field_account_opening_manifests (
    tenant_id, legal_entity_id, currency, version, state, basis, through_date, time_zone,
    boundary_at, content, manifest_sha256, recorded_at, recorded_by, recorded_by_assignment_id,
    command_id
  ) VALUES (
    v_ctx.tenant_id, p_legal_entity_id, p_currency, p_expected_version + 1, p_state,
    CASE p_state WHEN 'prepared' THEN 'no_prior_position' END, p_through_date,
    CASE p_state WHEN 'prepared' THEN v_package.time_zone END,
    CASE p_state WHEN 'prepared' THEN v_package.boundary_at END,
    CASE p_state WHEN 'prepared' THEN v_package.content END, p_reviewed_sha256,
    pg_catalog.clock_timestamp(), v_ctx.actor_id, v_ctx.assignment_id, p_command_id
  ) ON CONFLICT ON CONSTRAINT field_account_opening_manifests_command_key DO NOTHING
  RETURNING * INTO v_saved;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  INSERT INTO private.field_account_opening_manifest_positions (
    tenant_id, legal_entity_id, currency, manifest_id, field_account_id, position_minor
  )
  SELECT v_saved.tenant_id, v_saved.legal_entity_id, v_saved.currency, v_saved.id,
         (p.value ->> 'fieldAccountId')::UUID, (p.value ->> 'positionMinor')::BIGINT
    FROM pg_catalog.jsonb_array_elements(v_saved.content::JSONB -> 'positions') AS p;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (v_ctx.tenant_id, v_ctx.actor_id, 'field_account_opening_' || p_state, 'legal_entity',
          p_legal_entity_id::TEXT, pg_catalog.jsonb_build_object(
            'assignment_id', v_ctx.assignment_id, 'command_id', p_command_id,
            'correlation_id', p_correlation_id, 'currency', p_currency,
            'version', v_saved.version, 'manifest_id', v_saved.id,
            'through_date', v_saved.through_date, 'manifest_sha256', v_saved.manifest_sha256));

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied', 'version', v_saved.version, 'state', v_saved.state,
    'manifestId', v_saved.id, 'manifestSha256', v_saved.manifest_sha256, 'superseded', FALSE);
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.save_field_account_opening(
  UUID, UUID, TEXT, BIGINT, TEXT, DATE, TEXT, BOOLEAN, UUID, UUID
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.save_field_account_opening(
  UUID, UUID, TEXT, BIGINT, TEXT, DATE, TEXT, BOOLEAN, UUID, UUID
) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.review_field_account_opening(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT, p_through_date DATE
)
RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT tenant_guard.review_field_account_opening(
    p_tenant_id, p_legal_entity_id, p_currency, p_through_date);
$$;
ALTER FUNCTION public.review_field_account_opening(UUID, UUID, TEXT, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.review_field_account_opening(UUID, UUID, TEXT, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.review_field_account_opening(UUID, UUID, TEXT, DATE)
  TO authenticated;

CREATE FUNCTION public.save_field_account_opening(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT, p_expected_version BIGINT,
  p_state TEXT, p_through_date DATE, p_reviewed_sha256 TEXT, p_stated BOOLEAN,
  p_command_id UUID, p_correlation_id UUID
)
RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT tenant_guard.save_field_account_opening(
    p_tenant_id, p_legal_entity_id, p_currency, p_expected_version, p_state, p_through_date,
    p_reviewed_sha256, p_stated, p_command_id, p_correlation_id);
$$;
ALTER FUNCTION public.save_field_account_opening(
  UUID, UUID, TEXT, BIGINT, TEXT, DATE, TEXT, BOOLEAN, UUID, UUID
) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.save_field_account_opening(
  UUID, UUID, TEXT, BIGINT, TEXT, DATE, TEXT, BOOLEAN, UUID, UUID
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_field_account_opening(
  UUID, UUID, TEXT, BIGINT, TEXT, DATE, TEXT, BOOLEAN, UUID, UUID
) TO authenticated;

-- Another branch may have added its own capability to this function first. Add
-- one line to the text that is there, and stop if that text isn't recognized.
DO $capability$
DECLARE
  v_anchor CONSTANT TEXT := E'      (''staff_finance'', ''field_accounts.manage_publication''),\n';
  v_line CONSTANT TEXT := E'      (''staff_finance'', ''field_accounts.prepare_opening''),\n';
  v_text TEXT := pg_catalog.pg_get_functiondef('authz.assignment_capabilities(uuid)'::REGPROCEDURE);
BEGIN
  IF pg_catalog.length(v_text) - pg_catalog.length(pg_catalog.replace(v_text, v_anchor, ''))
       <> pg_catalog.length(v_anchor)
     OR pg_catalog.strpos(v_text, v_line) > 0 THEN
    RAISE EXCEPTION 'authz.assignment_capabilities has another text than expected'
      USING ERRCODE = '55000';
  END IF;
  EXECUTE pg_catalog.replace(v_text, v_anchor, v_anchor || v_line);
END;
$capability$;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
