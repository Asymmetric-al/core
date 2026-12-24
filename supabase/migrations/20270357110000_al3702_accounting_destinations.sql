-- EXPAND-EXCEPTION: The function REVOKEs clear default PUBLIC grants on functions this file creates. The REVOKE CREATE removes this transaction's temporary CREATE grant on the tenant_guard schema. issue=AL-3702
-- AL-3702 (native fund accounting, tasks 1.1 and 1.2): where a Legal Entity's
-- books are kept, and how it starts keeping them in Core from nothing.
--
-- 1. private.accounting_destinations: the one record of an entity's books, on
--    the accounting root (#1041). One line per entity: each row names the row
--    it replaces and starts after it, so two never overlap and the line never
--    forks. No row is Not managed in Core, which is complete as it is. A Core
--    ledger row needs an approved preparation. #1047 and #1048 add the outside
--    company's own columns or tables and use the same line and the same lock.
-- 2. private.accounting_native_preparations and private.accounting_native_decisions:
--    what a person attested, and how it ended, approved or abandoned, once.
--    Nothing changes or removes a row of the three tables. A preparation
--    whose answers must change is abandoned and prepared again.
-- 3. private.accounting_books_state(...): the one answer to who keeps an
--    entity's books now. It reads the destination and nothing else.
-- 4. private.native_books_can_start(...): whether Native books may start at
--    all. It answers no. The slice that makes the books usable replaces it.
-- 5. private.accounting_earlier_activity(...): what Core already holds for the
--    entity. Any gift counts, posted or not, test payments included, unless its
--    payment was never made. Money that Core knows was collected but holds for
--    staff to decide counts as a gift, whatever they decided: a payment case that
--    reports received money, a recurring invoice case with money paid, and a
--    successful payment that Core applied to a gift it left unpaid. That agrees
--    with the rule for a paid gift in private.compare_bound_payment. One that
--    names no entity counts for every entity. Each case and event read uses an
--    index that starts with the tenant. The events are read last, only when
--    nothing else was found, and only for successful payments that Core did not
--    apply: an applied one always has its gift, which is read before it, with
--    the date and the entity Core gave it (index: 20270357105000). A payment is
--    dated as private.staged_gift_paid_at dates it: by its event, or by the
--    invoice's own payment time when that is earlier. A case found by comparing
--    with the provider is dated by the payment time the provider reported, and
--    by the day the case was opened when it reported none.
--    Core has no table yet for deposits, Field Accounts or accounting releases.
--    The slice that adds one adds it here.
-- 6. private.native_books_opening(...): checks the answers against a closed
--    list and writes the text that is attested and approved. Core had no fiscal
--    year for a Legal Entity; the first month of the year is stored with the
--    preparation, and that is all.
-- 7. private.native_books_refusal(...) and private.native_books_waiting_for(...):
--    why the entity cannot open from nothing, and what an open preparation still
--    waits for, in the order approval answers. Only prepare_native_books checks
--    that the opening is the start of this fiscal year or the next one: a
--    preparation still counts after the year turns.
-- 8. Four human commands with their public wrappers. read_accounting_books
--    needs accounting.view; prepare_native_books, abandon_native_books and
--    approve_native_books need accounting.manage_setup, which finance staff and
--    tenant administrators hold. Approval also needs a fresh identity proof
--    and, where the organization asks for two people (AL-2896), another person
--    than the one who attested.
--
-- Expand only: nothing is backfilled and no existing row changes.
--
-- Locks. A command locks, in this order: the tenant row FOR SHARE, the caller's
-- assignment FOR SHARE, then the advisory lock accounting_books:<tenant>.
-- Approval then takes the shared lock of the organization's approval policy (key
-- 2896, 20270268020000), so it follows a policy that is being saved, and a
-- policy waits for an approval that has begun. The foreign keys then take KEY
-- SHARE on the accounting root. Giving takes none of these beyond KEY SHARE on
-- the tenant, so a gift never waits for accounting. A gift that commits first
-- stops the approval. One that commits after it is outside the zero opening, and
-- read_accounting_books says so when that gift is dated before the opening.
-- This file itself takes SHARE ROW EXCLUSIVE on public.tenants and
-- public.accounting_roots while the empty tables are created. lock_timeout =
-- '5s' stops rather than queue behind traffic.
--
-- Recovery. A second run stops at the first CREATE TABLE (42P07) and changes
-- nothing. This file has committed when this read-only check is true:
--   SELECT to_regclass('private.accounting_destinations') IS NOT NULL;
-- Down: rollback_20270357110000_al3702_accounting_destinations.sql, which
-- refuses while any row exists.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE private.accounting_native_preparations (
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  preparation BIGINT NOT NULL
    CONSTRAINT accounting_native_preparations_number_check CHECK (preparation >= 1),
  fiscal_year_first_month INTEGER NOT NULL,
  opening_date DATE NOT NULL,
  content TEXT NOT NULL,
  content_sha256 TEXT NOT NULL,
  attested_at TIMESTAMPTZ NOT NULL,
  attested_by UUID NOT NULL,
  attested_by_assignment_id UUID NOT NULL,
  command_id UUID NOT NULL,
  PRIMARY KEY (tenant_id, legal_entity_id, preparation),
  CONSTRAINT accounting_native_preparations_command_key UNIQUE (tenant_id, command_id),
  CONSTRAINT accounting_native_preparations_content_key
    UNIQUE (tenant_id, legal_entity_id, preparation, content_sha256),
  CONSTRAINT accounting_native_preparations_opening_check CHECK (
    fiscal_year_first_month BETWEEN 1 AND 12
    AND EXTRACT(DAY FROM opening_date) = 1
    AND EXTRACT(MONTH FROM opening_date) = fiscal_year_first_month
  ),
  CONSTRAINT accounting_native_preparations_digest_check CHECK (
    content_sha256 = pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(content, 'UTF8')), 'hex')
  ),
  CONSTRAINT accounting_native_preparations_root_fk
    FOREIGN KEY (tenant_id, legal_entity_id)
    REFERENCES public.accounting_roots (tenant_id, legal_entity_id) ON DELETE RESTRICT
);

ALTER TABLE private.accounting_native_preparations OWNER TO postgres;
ALTER TABLE private.accounting_native_preparations ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.accounting_native_preparations FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.accounting_native_preparations
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.accounting_native_preparations TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.accounting_native_preparations
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER accounting_native_preparations_no_mutate
  BEFORE UPDATE OR DELETE ON private.accounting_native_preparations
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.accounting_native_preparations
  ENABLE ALWAYS TRIGGER accounting_native_preparations_no_mutate;

CREATE TRIGGER accounting_native_preparations_no_truncate
  BEFORE TRUNCATE ON private.accounting_native_preparations
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.accounting_native_preparations
  ENABLE ALWAYS TRIGGER accounting_native_preparations_no_truncate;

COMMENT ON TABLE private.accounting_native_preparations IS
  'What a person attested to open a Legal Entity''s Native books from nothing, one appended row per preparation. It opens nothing (AL-3702).';

CREATE TABLE private.accounting_native_decisions (
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  preparation BIGINT NOT NULL,
  outcome TEXT NOT NULL
    CONSTRAINT accounting_native_decisions_outcome_check
      CHECK (outcome IN ('approved', 'abandoned')),
  content_sha256 TEXT NOT NULL,
  reason TEXT NOT NULL
    CONSTRAINT accounting_native_decisions_reason_check CHECK (
      reason ~ '[^[:space:]]' AND pg_catalog.char_length(reason) <= 500
    ),
  decided_at TIMESTAMPTZ NOT NULL,
  decided_by UUID NOT NULL,
  decided_by_assignment_id UUID NOT NULL,
  command_id UUID NOT NULL,
  PRIMARY KEY (tenant_id, legal_entity_id, preparation),
  CONSTRAINT accounting_native_decisions_command_key UNIQUE (tenant_id, command_id),
  CONSTRAINT accounting_native_decisions_outcome_key
    UNIQUE (tenant_id, legal_entity_id, preparation, outcome),
  CONSTRAINT accounting_native_decisions_preparation_fk
    FOREIGN KEY (tenant_id, legal_entity_id, preparation, content_sha256)
    REFERENCES private.accounting_native_preparations
      (tenant_id, legal_entity_id, preparation, content_sha256) ON DELETE RESTRICT
);

ALTER TABLE private.accounting_native_decisions OWNER TO postgres;
ALTER TABLE private.accounting_native_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.accounting_native_decisions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.accounting_native_decisions
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.accounting_native_decisions TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.accounting_native_decisions
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER accounting_native_decisions_no_mutate
  BEFORE UPDATE OR DELETE ON private.accounting_native_decisions
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.accounting_native_decisions
  ENABLE ALWAYS TRIGGER accounting_native_decisions_no_mutate;

CREATE TRIGGER accounting_native_decisions_no_truncate
  BEFORE TRUNCATE ON private.accounting_native_decisions
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.accounting_native_decisions
  ENABLE ALWAYS TRIGGER accounting_native_decisions_no_truncate;

COMMENT ON TABLE private.accounting_native_decisions IS
  'How each preparation of Native books ended: approved or abandoned, once (AL-3702).';

CREATE TABLE private.accounting_destinations (
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  sequence BIGINT NOT NULL
    CONSTRAINT accounting_destinations_sequence_check CHECK (sequence >= 1),
  kind TEXT NOT NULL
    CONSTRAINT accounting_destinations_kind_check
      CHECK (kind IN ('quickbooks_online', 'xero', 'core_ledger')),
  effective_from TIMESTAMPTZ NOT NULL,
  replaces_sequence BIGINT,
  replaces_effective_from TIMESTAMPTZ,
  native_preparation BIGINT,
  native_outcome TEXT,
  PRIMARY KEY (tenant_id, legal_entity_id, sequence),
  CONSTRAINT accounting_destinations_start_key
    UNIQUE (tenant_id, legal_entity_id, sequence, effective_from),
  CONSTRAINT accounting_destinations_preparation_key
    UNIQUE (tenant_id, legal_entity_id, native_preparation),
  CONSTRAINT accounting_destinations_line_check CHECK (
    CASE WHEN sequence = 1
      THEN replaces_sequence IS NULL AND replaces_effective_from IS NULL
      ELSE (replaces_sequence = sequence - 1
            AND replaces_effective_from < effective_from) IS TRUE
    END
  ),
  CONSTRAINT accounting_destinations_native_check CHECK (
    CASE WHEN kind = 'core_ledger'
      THEN native_preparation IS NOT NULL AND (native_outcome = 'approved') IS TRUE
      ELSE native_preparation IS NULL AND native_outcome IS NULL
    END
  ),
  CONSTRAINT accounting_destinations_line_fk
    FOREIGN KEY (tenant_id, legal_entity_id, replaces_sequence, replaces_effective_from)
    REFERENCES private.accounting_destinations
      (tenant_id, legal_entity_id, sequence, effective_from) ON DELETE RESTRICT,
  CONSTRAINT accounting_destinations_approval_fk
    FOREIGN KEY (tenant_id, legal_entity_id, native_preparation, native_outcome)
    REFERENCES private.accounting_native_decisions
      (tenant_id, legal_entity_id, preparation, outcome) ON DELETE RESTRICT,
  CONSTRAINT accounting_destinations_root_fk
    FOREIGN KEY (tenant_id, legal_entity_id)
    REFERENCES public.accounting_roots (tenant_id, legal_entity_id) ON DELETE RESTRICT
);

ALTER TABLE private.accounting_destinations OWNER TO postgres;
ALTER TABLE private.accounting_destinations ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.accounting_destinations FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.accounting_destinations
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.accounting_destinations TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.accounting_destinations
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER accounting_destinations_no_mutate
  BEFORE UPDATE OR DELETE ON private.accounting_destinations
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.accounting_destinations
  ENABLE ALWAYS TRIGGER accounting_destinations_no_mutate;

CREATE TRIGGER accounting_destinations_no_truncate
  BEFORE TRUNCATE ON private.accounting_destinations
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.accounting_destinations
  ENABLE ALWAYS TRIGGER accounting_destinations_no_truncate;

COMMENT ON TABLE private.accounting_destinations IS
  'Where a Legal Entity''s books are kept: one dated line per entity, each row in force until the next one starts. A row is written only when its start is final: a replacement that is still scheduled stays in its own approval record until then. No row means Not managed in Core (AL-3702).';

CREATE FUNCTION private.accounting_books_state(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  OUT state TEXT,
  OUT sequence BIGINT,
  OUT kind TEXT,
  OUT effective_from TIMESTAMPTZ,
  OUT native_preparation BIGINT
)
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE
           WHEN d.kind IS NULL THEN 'not_managed'
           WHEN d.kind = 'core_ledger' THEN 'native'
           ELSE 'external'
         END,
         d.sequence, d.kind, d.effective_from, d.native_preparation
    FROM (SELECT 1) AS asked
    LEFT JOIN LATERAL (
      SELECT a.sequence, a.kind, a.effective_from, a.native_preparation
        FROM private.accounting_destinations AS a
       WHERE a.tenant_id = p_tenant_id
         AND a.legal_entity_id = p_legal_entity_id
         AND a.effective_from <= pg_catalog.clock_timestamp()
       ORDER BY a.sequence DESC
       LIMIT 1
    ) AS d ON TRUE;
$$;

ALTER FUNCTION private.accounting_books_state(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_books_state(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_books_state(UUID, UUID) TO tenant_guard;

CREATE FUNCTION private.native_books_can_start(p_tenant_id UUID, p_legal_entity_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT FALSE;
$$;

ALTER FUNCTION private.native_books_can_start(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_books_can_start(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_books_can_start(UUID, UUID) TO tenant_guard;

COMMENT ON FUNCTION private.native_books_can_start(UUID, UUID) IS
  'Whether a Legal Entity may start Native books. No, until Core has the entries, periods, close and reports to keep them, the confirmed policy covers U.S. dollars and field offices, and nothing from a restore is unresolved. The slice that delivers those replaces this function. Before the answer becomes yes, approve_native_books must release gifts dated on or after the opening date instead of refusing them, and must take the approver''s choice of how often releases are made (AL-3702).';

CREATE FUNCTION private.accounting_earlier_activity(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_dated_before DATE
)
RETURNS TEXT[]
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_before DATE := COALESCE(p_dated_before, 'infinity'::DATE);
  v_zone TEXT;
BEGIN
  IF p_tenant_id IS NULL OR p_tenant_id::TEXT IS DISTINCT FROM
     pg_catalog.current_setting('app.current_tenant_id', TRUE) THEN
    RAISE EXCEPTION 'accounting_earlier_activity: another organization is entered'
      USING ERRCODE = '42501';
  END IF;

  SELECT le.tax_time_zone INTO v_zone
    FROM public.legal_entities AS le
   WHERE le.tenant_id = p_tenant_id AND le.id = p_legal_entity_id;
  v_zone := COALESCE(v_zone, 'UTC');

  RETURN ARRAY(
    SELECT k.kind
      FROM (VALUES
        (1, 'gifts', EXISTS (
           SELECT 1 FROM public.posted_gifts AS g
            WHERE g.tenant_id = p_tenant_id
              AND g.legal_entity_id = p_legal_entity_id
              AND g.gift_date < v_before
         ) OR EXISTS (
           SELECT 1 FROM public.staged_gifts AS s
            WHERE s.tenant_id = p_tenant_id
              AND COALESCE(s.legal_entity_id, p_legal_entity_id) = p_legal_entity_id
              AND s.status <> 'failed'
              AND COALESCE(s.gift_date,
                    (COALESCE(s.paid_at, s.created_at) AT TIME ZONE v_zone)::DATE) < v_before
         ) OR EXISTS (
           SELECT 1 FROM public.donations AS d
            WHERE d.tenant_id = p_tenant_id
              AND COALESCE(d.legal_entity_id, p_legal_entity_id) = p_legal_entity_id
              AND COALESCE(d.status, '') NOT IN ('pending', 'failed', 'abandoned')
              AND d.gift_date < v_before
         ) OR EXISTS (
           -- A case found by the comparison with the provider reports money
           -- received, except the one that says the provider has no payment.
           SELECT 1
             FROM public.payment_event_cases AS c
             LEFT JOIN public.stripe_connect_events AS e
               ON e.tenant_id = c.tenant_id AND e.id = c.event_id
            WHERE c.tenant_id = p_tenant_id
              AND COALESCE(c.legal_entity_id, p_legal_entity_id) = p_legal_entity_id
              AND CASE c.provenance
                    WHEN 'event' THEN e.event_type = 'payment_intent.succeeded'
                    ELSE c.kind <> 'effect_missing_at_provider'
                  END
              AND (COALESCE(
                    e.event_created_at,
                    CASE
                      WHEN pg_catalog.jsonb_typeof(c.provider_object -> 'paid_at') = 'number'
                       AND (c.provider_object ->> 'paid_at') ~ '^[1-9][0-9]{0,10}$'
                      THEN pg_catalog.to_timestamp((c.provider_object ->> 'paid_at')::DOUBLE PRECISION)
                    END,
                    c.created_at) AT TIME ZONE v_zone)::DATE < v_before
         ) OR EXISTS (
           SELECT 1
             FROM public.recurring_invoice_cases AS c
             JOIN public.recurring_invoices AS i
               ON i.tenant_id = c.tenant_id AND i.id = c.inv_row_id
             JOIN public.recurring_groups AS r
               ON r.tenant_id = i.tenant_id AND r.id = i.group_id
             JOIN public.stripe_connect_events AS e
               ON e.tenant_id = c.tenant_id AND e.id = c.event_id
            WHERE c.tenant_id = p_tenant_id
              AND c.paid_cents > 0
              AND r.legal_entity_id = p_legal_entity_id
              AND (private.staged_gift_paid_at(e.tenant_id, NULL, e.stripe_event_id, NULL)
                    AT TIME ZONE v_zone)::DATE < v_before
         ) OR EXISTS (
           SELECT 1
             FROM public.stripe_connect_events AS e
             LEFT JOIN public.donations AS d
               ON d.tenant_id = e.tenant_id
              AND d.id = CASE
                    WHEN pg_catalog.pg_input_is_valid(e.processing_outcome ->> 'donation_id', 'uuid')
                    THEN (e.processing_outcome ->> 'donation_id')::UUID
                  END
            WHERE e.tenant_id = p_tenant_id
              AND e.event_type = 'payment_intent.succeeded'
              AND e.processing_status = 'processed'
              AND e.processing_outcome ->> 'effect' = 'succeeded'
              AND e.processing_outcome ->> 'outcome' IS DISTINCT FROM 'applied'
              AND COALESCE(d.legal_entity_id, p_legal_entity_id) = p_legal_entity_id
              AND (e.event_created_at AT TIME ZONE v_zone)::DATE < v_before
         )),
        (2, 'books', EXISTS (
           SELECT 1 FROM private.accounting_destinations AS b
            WHERE b.tenant_id = p_tenant_id AND b.legal_entity_id = p_legal_entity_id
         ))
      ) AS k(place, kind, held)
     WHERE k.held
     ORDER BY k.place
  );
END;
$$;

ALTER FUNCTION private.accounting_earlier_activity(UUID, UUID, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_earlier_activity(UUID, UUID, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_earlier_activity(UUID, UUID, DATE) TO tenant_guard;

COMMENT ON FUNCTION private.accounting_earlier_activity(UUID, UUID, DATE) IS
  'Which kinds of activity Core already holds for a Legal Entity of the entered organization, never a row. With a date, only gifts dated before it count (AL-3702).';

CREATE FUNCTION private.native_books_attestation()
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT 'On its opening date, this legal entity has no books outside Asym, and it has no '
    'money, property, debts or other obligations to bring into its books. Its books can '
    'open at zero.';
$$;

ALTER FUNCTION private.native_books_attestation() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_books_attestation()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_books_attestation() TO tenant_guard;

CREATE FUNCTION private.native_books_opening(
  p_legal_entity_id UUID,
  p_answers JSONB,
  OUT content TEXT,
  OUT opening_date DATE,
  OUT problem TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_month INTEGER;
BEGIN
  IF (pg_catalog.jsonb_typeof(p_answers) = 'object') IS NOT TRUE
     OR (SELECT pg_catalog.array_agg(k.name ORDER BY k.name COLLATE "C")
           FROM pg_catalog.jsonb_object_keys(p_answers) AS k(name)
        ) IS DISTINCT FROM ARRAY[
          'basis', 'currency', 'field_offices', 'fiscal_year_first_month',
          'foreign_items', 'opening_date', 'outside_books'
        ]
     OR (p_answers -> 'outside_books' IN ('"none"', '"exist"')
         AND p_answers -> 'basis' IN ('"accrual"', '"other"')
         AND p_answers -> 'currency' IN ('"usd"', '"other"')
         AND p_answers -> 'foreign_items' IN ('"none"', '"exist"')
         AND p_answers -> 'field_offices' IN ('"none"', '"all_usd"', '"not_confirmed"')
         AND p_answers ->> 'fiscal_year_first_month' ~ '^([1-9]|1[0-2])$'
         AND pg_catalog.jsonb_typeof(p_answers -> 'fiscal_year_first_month') = 'number'
         AND pg_catalog.jsonb_typeof(p_answers -> 'opening_date') = 'string'
         AND p_answers ->> 'opening_date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
         AND pg_catalog.pg_input_is_valid(p_answers ->> 'opening_date', 'date')) IS NOT TRUE
  THEN
    problem := 'answers_malformed';
    RETURN;
  END IF;

  problem := CASE
    WHEN p_answers ->> 'outside_books' = 'exist' THEN 'existing_books'
    WHEN p_answers ->> 'basis' = 'other' THEN 'basis_not_accrual'
    WHEN p_answers ->> 'currency' = 'other' THEN 'currency_not_usd'
    WHEN p_answers ->> 'foreign_items' = 'exist' THEN 'foreign_items'
    WHEN p_answers ->> 'field_offices' = 'not_confirmed' THEN 'field_office_not_confirmed'
  END;

  IF problem IS NOT NULL THEN
    RETURN;
  END IF;

  v_month := (p_answers ->> 'fiscal_year_first_month')::INTEGER;
  opening_date := (p_answers ->> 'opening_date')::DATE;

  IF EXTRACT(DAY FROM opening_date) <> 1 OR EXTRACT(MONTH FROM opening_date) <> v_month THEN
    problem := 'opening_date_not_fiscal_year_start';
    RETURN;
  END IF;

  content := pg_catalog.jsonb_build_object(
    'rules_version', 1,
    'legal_entity_id', p_legal_entity_id,
    'path', 'from_nothing',
    'opening', 'zero',
    'answers', p_answers,
    'earlier_activity', pg_catalog.jsonb_build_object(
      'gifts', 'none', 'deposits', 'none', 'field_accounts', 'none',
      'releases', 'none', 'books', 'none'
    ),
    'limits', pg_catalog.jsonb_build_array(
      'no_move_from_native_books_yet', 'no_year_close_with_offline_gifts_yet'
    ),
    'attestation', private.native_books_attestation(),
    'acceptance', 'I have the authority to approve this for our organization. I confirm that '
      'the statement above is true, and I approve that these books open at zero on that date.'
  )::TEXT;
END;
$$;

ALTER FUNCTION private.native_books_opening(UUID, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_books_opening(UUID, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_books_opening(UUID, JSONB) TO tenant_guard;

CREATE FUNCTION private.native_books_refusal(p_tenant_id UUID, p_legal_entity_id UUID)
RETURNS TEXT
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE
           WHEN b.state = 'native' THEN 'native_books_started'
           WHEN b.state = 'external' THEN 'external_books_current'
           WHEN pg_catalog.cardinality(
             private.accounting_earlier_activity(p_tenant_id, p_legal_entity_id, NULL)) > 0
             THEN 'earlier_activity'
         END
    FROM private.accounting_books_state(p_tenant_id, p_legal_entity_id) AS b;
$$;

ALTER FUNCTION private.native_books_refusal(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_books_refusal(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_books_refusal(UUID, UUID) TO tenant_guard;

CREATE FUNCTION private.native_books_waiting_for(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_preparation BIGINT,
  p_approver UUID
)
RETURNS TEXT[]
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.array_remove(ARRAY[
           private.native_books_refusal(p_tenant_id, p_legal_entity_id),
           CASE WHEN p.content IS DISTINCT FROM (
             SELECT o.content
               FROM private.native_books_opening(
                 p_legal_entity_id, p.content::JSONB -> 'answers') AS o
           ) THEN 'preparation_out_of_date' END,
           CASE WHEN p.opening_date > (
             SELECT (pg_catalog.clock_timestamp()
                     AT TIME ZONE COALESCE(le.tax_time_zone, 'UTC'))::DATE
               FROM public.legal_entities AS le
              WHERE le.tenant_id = p_tenant_id AND le.id = p_legal_entity_id
           ) THEN 'opening_date_not_reached' END,
           CASE WHEN p.attested_by = p_approver AND EXISTS (
             SELECT 1 FROM public.contribution_approval_policies AS c
              WHERE c.tenant_id = p_tenant_id
                AND c.ownership_mode = 'separation_of_duties'
           ) THEN 'second_person_needed' END,
           CASE WHEN private.native_books_can_start(p_tenant_id, p_legal_entity_id) IS NOT TRUE
             THEN 'books_not_usable_yet' END
         ], NULL)
    FROM private.accounting_native_preparations AS p
   WHERE p.tenant_id = p_tenant_id
     AND p.legal_entity_id = p_legal_entity_id
     AND p.preparation = p_preparation;
$$;

ALTER FUNCTION private.native_books_waiting_for(UUID, UUID, BIGINT, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_books_waiting_for(UUID, UUID, BIGINT, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_books_waiting_for(UUID, UUID, BIGINT, UUID) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.read_accounting_books(
  p_tenant_id UUID,
  p_legal_entity_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_entity UUID;
  v_problem TEXT;
  v_books RECORD;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.view');

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.accounting_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  ELSIF NOT EXISTS (
    SELECT 1 FROM public.accounting_roots AS r
     WHERE r.tenant_id = v_ctx.tenant_id AND r.legal_entity_id = v_entity
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'setup_not_started');
  END IF;

  SELECT * INTO v_books
    FROM private.accounting_books_state(v_ctx.tenant_id, v_entity);

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'state', v_books.state,
    'kind', v_books.kind,
    'effective_from', v_books.effective_from,
    'today', (
      SELECT (pg_catalog.clock_timestamp() AT TIME ZONE COALESCE(le.tax_time_zone, 'UTC'))::DATE
        FROM public.legal_entities AS le
       WHERE le.tenant_id = v_ctx.tenant_id AND le.id = v_entity
    ),
    'earlier_activity', private.accounting_earlier_activity(
      v_ctx.tenant_id, v_entity, (
        SELECT p.opening_date FROM private.accounting_native_preparations AS p
         WHERE p.tenant_id = v_ctx.tenant_id
           AND p.legal_entity_id = v_entity
           AND p.preparation = v_books.native_preparation
      )),
    'refusal', private.native_books_refusal(v_ctx.tenant_id, v_entity),
    'can_start', private.native_books_can_start(v_ctx.tenant_id, v_entity),
    'attestation', pg_catalog.jsonb_build_object(
      'text', private.native_books_attestation(),
      'sha256', pg_catalog.encode(pg_catalog.sha256(
        pg_catalog.convert_to(private.native_books_attestation(), 'UTF8')), 'hex')
    ),
    'preparations', (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'preparation', p.preparation,
                 'content', p.content::JSONB,
                 'content_sha256', p.content_sha256,
                 'attested_at', p.attested_at,
                 'attested_by_name', NULLIF(
                   private.profile_display_name(p.attested_by), p.attested_by::TEXT),
                 'waiting_for', CASE WHEN d.outcome IS NULL
                   THEN private.native_books_waiting_for(
                     v_ctx.tenant_id, v_entity, p.preparation, v_ctx.actor_id)
                   ELSE ARRAY[]::TEXT[] END,
                 'decision', CASE WHEN d.outcome IS NOT NULL
                   THEN pg_catalog.jsonb_build_object(
                     'outcome', d.outcome,
                     'reason', d.reason,
                     'decided_at', d.decided_at,
                     'decided_by_name', NULLIF(
                       private.profile_display_name(d.decided_by), d.decided_by::TEXT)
                   ) END
               ) ORDER BY p.preparation DESC
             ), '[]'::JSONB)
        FROM private.accounting_native_preparations AS p
        LEFT JOIN private.accounting_native_decisions AS d
          ON d.tenant_id = p.tenant_id
         AND d.legal_entity_id = p.legal_entity_id
         AND d.preparation = p.preparation
       WHERE p.tenant_id = v_ctx.tenant_id
         AND p.legal_entity_id = v_entity
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_accounting_books(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_accounting_books(UUID, UUID)
  TO authenticated;

CREATE FUNCTION tenant_guard.prepare_native_books(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_expected_preparation BIGINT,
  p_answers JSONB,
  p_attested BOOLEAN,
  p_attestation_sha256 TEXT,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_entity UUID;
  v_problem TEXT;
  v_last private.accounting_native_preparations;
  v_opening RECORD;
  v_digest TEXT;
  v_today DATE;
  v_year_start DATE;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF p_expected_preparation IS NULL
     OR p_attestation_sha256 IS NULL
     OR p_command_id IS NULL
     OR p_correlation_id IS NULL THEN
    RAISE EXCEPTION 'native_books_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.manage_setup');
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_books:' || v_ctx.tenant_id::TEXT, 0)
  );

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.accounting_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  ELSIF NOT EXISTS (
    SELECT 1 FROM public.accounting_roots AS r
     WHERE r.tenant_id = v_ctx.tenant_id AND r.legal_entity_id = v_entity
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'setup_not_started');
  END IF;

  SELECT * INTO v_last
    FROM private.accounting_native_preparations AS p
   WHERE p.tenant_id = v_ctx.tenant_id
     AND p.command_id = p_command_id;

  IF FOUND THEN
    IF (v_last.attested_by = v_ctx.actor_id
        AND v_last.legal_entity_id = v_entity
        AND v_last.preparation = p_expected_preparation + 1
        AND v_last.content::JSONB -> 'answers' = p_answers
        AND pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
              v_last.content::JSONB ->> 'attestation', 'UTF8')), 'hex') = p_attestation_sha256
        AND p_attested) IS NOT TRUE THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay',
      'tenant_id', v_ctx.tenant_id,
      'legal_entity_id', v_entity,
      'preparation', v_last.preparation
    );
  END IF;

  SELECT * INTO v_last
    FROM private.accounting_native_preparations AS p
   WHERE p.tenant_id = v_ctx.tenant_id
     AND p.legal_entity_id = v_entity
   ORDER BY p.preparation DESC
   LIMIT 1;

  IF p_expected_preparation <> COALESCE(v_last.preparation, 0)
     OR p_attestation_sha256 <> pg_catalog.encode(pg_catalog.sha256(
          pg_catalog.convert_to(private.native_books_attestation(), 'UTF8')), 'hex') THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END IF;

  v_problem := private.native_books_refusal(v_ctx.tenant_id, v_entity);

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_problem);
  ELSIF v_last.preparation IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM private.accounting_native_decisions AS d
     WHERE d.tenant_id = v_ctx.tenant_id
       AND d.legal_entity_id = v_entity
       AND d.preparation = v_last.preparation
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'preparation_open');
  END IF;

  SELECT * INTO v_opening
    FROM private.native_books_opening(v_entity, p_answers);

  IF v_opening.problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_opening.problem);
  END IF;

  SELECT (pg_catalog.clock_timestamp() AT TIME ZONE COALESCE(le.tax_time_zone, 'UTC'))::DATE
    INTO v_today
    FROM public.legal_entities AS le
   WHERE le.tenant_id = v_ctx.tenant_id AND le.id = v_entity;

  v_year_start := pg_catalog.make_date(
    EXTRACT(YEAR FROM v_today)::INTEGER,
    (p_answers ->> 'fiscal_year_first_month')::INTEGER, 1);

  IF v_year_start > v_today THEN
    v_year_start := (v_year_start - INTERVAL '1 year')::DATE;
  END IF;

  IF v_opening.opening_date NOT IN (
    v_year_start, (v_year_start + INTERVAL '1 year')::DATE
  ) THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'refused', 'reason', 'opening_date_not_offered');
  ELSIF p_attested IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'attestation_missing');
  END IF;

  v_digest := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_opening.content, 'UTF8')), 'hex');

  INSERT INTO private.accounting_native_preparations (
    tenant_id, legal_entity_id, preparation, fiscal_year_first_month, opening_date,
    content, content_sha256, attested_at, attested_by, attested_by_assignment_id, command_id
  )
  VALUES (
    v_ctx.tenant_id, v_entity, p_expected_preparation + 1,
    (p_answers ->> 'fiscal_year_first_month')::INTEGER, v_opening.opening_date,
    v_opening.content, v_digest, pg_catalog.clock_timestamp(), v_ctx.actor_id,
    v_ctx.assignment_id, p_command_id
  );

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id, 'native_books_prepared', 'legal_entity', v_entity::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'preparation', p_expected_preparation + 1,
      'content_sha256', v_digest,
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'preparation', p_expected_preparation + 1
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.prepare_native_books(UUID, UUID, BIGINT, JSONB, BOOLEAN, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.prepare_native_books(UUID, UUID, BIGINT, JSONB, BOOLEAN, TEXT, UUID, UUID)
  TO authenticated;

CREATE FUNCTION tenant_guard.abandon_native_books(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_preparation BIGINT,
  p_reason TEXT,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_entity UUID;
  v_problem TEXT;
  v_reason TEXT;
  v_open private.accounting_native_preparations;
  v_decision private.accounting_native_decisions;
  v_now TIMESTAMPTZ;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF p_preparation IS NULL
     OR p_command_id IS NULL
     OR p_correlation_id IS NULL THEN
    RAISE EXCEPTION 'native_books_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_reason := CASE WHEN p_reason ~ '[^[:space:]]'
    THEN pg_catalog.btrim(p_reason, E' \t\r\n') END;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.manage_setup');
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_books:' || v_ctx.tenant_id::TEXT, 0)
  );

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.accounting_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  ELSIF NOT EXISTS (
    SELECT 1 FROM public.accounting_roots AS r
     WHERE r.tenant_id = v_ctx.tenant_id AND r.legal_entity_id = v_entity
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'setup_not_started');
  END IF;

  SELECT * INTO v_decision
    FROM private.accounting_native_decisions AS d
   WHERE d.tenant_id = v_ctx.tenant_id
     AND d.command_id = p_command_id;

  IF FOUND THEN
    IF (v_decision.decided_by = v_ctx.actor_id
        AND v_decision.legal_entity_id = v_entity
        AND v_decision.preparation = p_preparation
        AND v_decision.outcome = 'abandoned'
        AND v_decision.reason = v_reason) IS NOT TRUE THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay',
      'tenant_id', v_ctx.tenant_id,
      'legal_entity_id', v_entity,
      'preparation', v_decision.preparation
    );
  END IF;

  SELECT * INTO v_open
    FROM private.accounting_native_preparations AS p
   WHERE p.tenant_id = v_ctx.tenant_id
     AND p.legal_entity_id = v_entity
     AND p.preparation = p_preparation
     AND NOT EXISTS (
       SELECT 1 FROM private.accounting_native_decisions AS d
        WHERE d.tenant_id = p.tenant_id
          AND d.legal_entity_id = p.legal_entity_id
          AND d.preparation = p.preparation
     );

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END IF;

  IF v_reason IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'reason_missing');
  ELSIF pg_catalog.char_length(v_reason) > 500 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'reason_too_long');
  END IF;

  v_now := pg_catalog.clock_timestamp();

  INSERT INTO private.accounting_native_decisions (
    tenant_id, legal_entity_id, preparation, outcome, content_sha256, reason,
    decided_at, decided_by, decided_by_assignment_id, command_id
  )
  VALUES (
    v_ctx.tenant_id, v_entity, p_preparation, 'abandoned', v_open.content_sha256, v_reason,
    v_now, v_ctx.actor_id, v_ctx.assignment_id, p_command_id
  );

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id, 'native_books_abandoned', 'legal_entity', v_entity::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'preparation', p_preparation,
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'preparation', p_preparation
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.abandon_native_books(UUID, UUID, BIGINT, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.abandon_native_books(UUID, UUID, BIGINT, TEXT, UUID, UUID)
  TO authenticated;

CREATE FUNCTION tenant_guard.approve_native_books(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_preparation BIGINT,
  p_content_sha256 TEXT,
  p_accepted BOOLEAN,
  p_reason TEXT,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_entity UUID;
  v_problem TEXT;
  v_reason TEXT;
  v_open private.accounting_native_preparations;
  v_decision private.accounting_native_decisions;
  v_now TIMESTAMPTZ;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');
  PERFORM private.require_fresh_staff_proof(v_ctx.tenant_id, v_ctx.actor_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF p_preparation IS NULL
     OR p_content_sha256 IS NULL
     OR p_command_id IS NULL
     OR p_correlation_id IS NULL THEN
    RAISE EXCEPTION 'native_books_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_reason := CASE WHEN p_reason ~ '[^[:space:]]'
    THEN pg_catalog.btrim(p_reason, E' \t\r\n') END;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.manage_setup');
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_books:' || v_ctx.tenant_id::TEXT, 0)
  );

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.accounting_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  ELSIF NOT EXISTS (
    SELECT 1 FROM public.accounting_roots AS r
     WHERE r.tenant_id = v_ctx.tenant_id AND r.legal_entity_id = v_entity
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'setup_not_started');
  END IF;

  SELECT * INTO v_decision
    FROM private.accounting_native_decisions AS d
   WHERE d.tenant_id = v_ctx.tenant_id
     AND d.command_id = p_command_id;

  IF FOUND THEN
    IF (v_decision.decided_by = v_ctx.actor_id
        AND v_decision.legal_entity_id = v_entity
        AND v_decision.preparation = p_preparation
        AND v_decision.outcome = 'approved'
        AND v_decision.reason = v_reason
        AND v_decision.content_sha256 = p_content_sha256
        AND p_accepted) IS NOT TRUE THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay',
      'tenant_id', v_ctx.tenant_id,
      'legal_entity_id', v_entity,
      'preparation', v_decision.preparation
    );
  END IF;

  SELECT * INTO v_open
    FROM private.accounting_native_preparations AS p
   WHERE p.tenant_id = v_ctx.tenant_id
     AND p.legal_entity_id = v_entity
     AND p.preparation = p_preparation
     AND NOT EXISTS (
       SELECT 1 FROM private.accounting_native_decisions AS d
        WHERE d.tenant_id = p.tenant_id
          AND d.legal_entity_id = p.legal_entity_id
          AND d.preparation = p.preparation
     );

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END IF;

  IF v_open.content_sha256 <> p_content_sha256 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  ELSIF p_accepted IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'acceptance_missing');
  ELSIF v_reason IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'reason_missing');
  ELSIF pg_catalog.char_length(v_reason) > 500 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'reason_too_long');
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended(v_ctx.tenant_id::TEXT, 2896)
  );

  v_problem := (private.native_books_waiting_for(
    v_ctx.tenant_id, v_entity, p_preparation, v_ctx.actor_id))[1];

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_problem);
  END IF;

  v_now := pg_catalog.clock_timestamp();

  INSERT INTO private.accounting_native_decisions (
    tenant_id, legal_entity_id, preparation, outcome, content_sha256, reason,
    decided_at, decided_by, decided_by_assignment_id, command_id
  )
  VALUES (
    v_ctx.tenant_id, v_entity, p_preparation, 'approved', v_open.content_sha256, v_reason,
    v_now, v_ctx.actor_id, v_ctx.assignment_id, p_command_id
  );

  INSERT INTO private.accounting_destinations (
    tenant_id, legal_entity_id, sequence, kind, effective_from,
    native_preparation, native_outcome
  )
  VALUES (
    v_ctx.tenant_id, v_entity, 1, 'core_ledger', v_now, p_preparation, 'approved'
  );

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id, 'native_books_approved', 'legal_entity', v_entity::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'preparation', p_preparation,
      'content_sha256', v_open.content_sha256,
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'preparation', p_preparation
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.approve_native_books(UUID, UUID, BIGINT, TEXT, BOOLEAN, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.approve_native_books(UUID, UUID, BIGINT, TEXT, BOOLEAN, TEXT, UUID, UUID)
  TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.read_accounting_books(
  p_tenant_id UUID,
  p_legal_entity_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_accounting_books(
    p_tenant_id, p_legal_entity_id
  );
$$;

ALTER FUNCTION public.read_accounting_books(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_accounting_books(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_accounting_books(UUID, UUID)
  TO authenticated;

CREATE FUNCTION public.prepare_native_books(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_expected_preparation BIGINT,
  p_answers JSONB,
  p_attested BOOLEAN,
  p_attestation_sha256 TEXT,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.prepare_native_books(
    p_tenant_id, p_legal_entity_id, p_expected_preparation, p_answers, p_attested, p_attestation_sha256, p_command_id, p_correlation_id
  );
$$;

ALTER FUNCTION public.prepare_native_books(UUID, UUID, BIGINT, JSONB, BOOLEAN, TEXT, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.prepare_native_books(UUID, UUID, BIGINT, JSONB, BOOLEAN, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.prepare_native_books(UUID, UUID, BIGINT, JSONB, BOOLEAN, TEXT, UUID, UUID)
  TO authenticated;

CREATE FUNCTION public.abandon_native_books(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_preparation BIGINT,
  p_reason TEXT,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.abandon_native_books(
    p_tenant_id, p_legal_entity_id, p_preparation, p_reason, p_command_id, p_correlation_id
  );
$$;

ALTER FUNCTION public.abandon_native_books(UUID, UUID, BIGINT, TEXT, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.abandon_native_books(UUID, UUID, BIGINT, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.abandon_native_books(UUID, UUID, BIGINT, TEXT, UUID, UUID)
  TO authenticated;

CREATE FUNCTION public.approve_native_books(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_preparation BIGINT,
  p_content_sha256 TEXT,
  p_accepted BOOLEAN,
  p_reason TEXT,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.approve_native_books(
    p_tenant_id, p_legal_entity_id, p_preparation, p_content_sha256, p_accepted, p_reason, p_command_id, p_correlation_id
  );
$$;

ALTER FUNCTION public.approve_native_books(UUID, UUID, BIGINT, TEXT, BOOLEAN, TEXT, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.approve_native_books(UUID, UUID, BIGINT, TEXT, BOOLEAN, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.approve_native_books(UUID, UUID, BIGINT, TEXT, BOOLEAN, TEXT, UUID, UUID)
  TO authenticated;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
