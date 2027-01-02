-- AL-1219, D17 and ADR-0106. Finance prepared an opening (#1218). Before anyone
-- starts it, Core works through every gift since the first day with the rules
-- that posting uses, and compares each Field Account with Giving.
--
-- Nothing here counts, starts or sends. The functions that read money are
-- STABLE, and the commands run as tenant_guard, which can write no occurrence,
-- entry, coverage, start or close. A result that matches is no permission to
-- start. #1221 proves everything again for itself.
--
-- The working rows are replaceable: they are the place where the next batch
-- goes on, and a new comparison throws them away. The sealed result stays.
--
-- Recovery. A second run stops at CREATE TABLE (42P07) and changes nothing.
-- SELECT to_regclass('private.field_account_opening_shadows') IS NOT NULL;
-- Down: rollback_20270357366978_al1219_opening_shadow.sql before use only.
-- Grants: docs/security/function-execute-grants/al-1219-opening-shadow.md.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE private.field_account_opening_shadows (
  id UUID NOT NULL DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  currency TEXT NOT NULL,
  version BIGINT NOT NULL,
  manifest_id UUID NOT NULL,
  pins JSONB NOT NULL,
  gifts_expected BIGINT NOT NULL,
  started_at TIMESTAMPTZ NOT NULL,
  started_by UUID NOT NULL,
  started_by_assignment_id UUID NOT NULL,
  command_id UUID NOT NULL,
  CONSTRAINT field_account_opening_shadows_pkey PRIMARY KEY (id),
  CONSTRAINT field_account_opening_shadows_version_key
    UNIQUE (tenant_id, legal_entity_id, currency, version),
  CONSTRAINT field_account_opening_shadows_scope_key
    UNIQUE (tenant_id, legal_entity_id, currency, id),
  CONSTRAINT field_account_opening_shadows_command_key UNIQUE (tenant_id, command_id),
  CONSTRAINT field_account_opening_shadows_version_check
    CHECK (version BETWEEN 1 AND 9007199254740991),
  CONSTRAINT field_account_opening_shadows_expected_check CHECK (gifts_expected >= 0),
  CONSTRAINT field_account_opening_shadows_manifest_fk
    FOREIGN KEY (tenant_id, legal_entity_id, currency, manifest_id)
    REFERENCES private.field_account_opening_manifests(tenant_id, legal_entity_id, currency, id)
    ON DELETE RESTRICT,
  CONSTRAINT field_account_opening_shadows_started_by_fk
    FOREIGN KEY (tenant_id, started_by_assignment_id)
    REFERENCES authz.memberships(tenant_id, id) ON DELETE RESTRICT
);

-- No foreign key to a gift, a line or a fund: it would lock Giving's rows while
-- a batch runs. The final proof compares every one of them with Giving instead.
CREATE TABLE private.field_account_opening_shadow_gifts (
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  currency TEXT NOT NULL,
  shadow_id UUID NOT NULL,
  posted_gift_id UUID NOT NULL,
  posted_at TIMESTAMPTZ NOT NULL,
  revision BIGINT NOT NULL,
  failure TEXT,
  CONSTRAINT field_account_opening_shadow_gifts_pkey
    PRIMARY KEY (tenant_id, shadow_id, posted_gift_id),
  CONSTRAINT field_account_opening_shadow_gifts_failure_check
    CHECK (failure ~ '^([a-z_]{1,60}|[0-9A-Z]{5})$'),
  CONSTRAINT field_account_opening_shadow_gifts_shadow_fk
    FOREIGN KEY (tenant_id, legal_entity_id, currency, shadow_id)
    REFERENCES private.field_account_opening_shadows(tenant_id, legal_entity_id, currency, id)
    ON DELETE RESTRICT
);
CREATE INDEX field_account_opening_shadow_gifts_place_idx
  ON private.field_account_opening_shadow_gifts (tenant_id, shadow_id, posted_at, posted_gift_id);

CREATE TABLE private.field_account_opening_shadow_lines (
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  currency TEXT NOT NULL,
  shadow_id UUID NOT NULL,
  posted_gift_id UUID NOT NULL,
  posted_gift_line_id UUID NOT NULL,
  field_account_id UUID,
  reason TEXT,
  fund_id UUID,
  amount_minor BIGINT NOT NULL,
  CONSTRAINT field_account_opening_shadow_lines_pkey
    PRIMARY KEY (tenant_id, shadow_id, posted_gift_id, posted_gift_line_id),
  CONSTRAINT field_account_opening_shadow_lines_one_place_check
    CHECK (num_nonnulls(field_account_id, reason) = 1),
  CONSTRAINT field_account_opening_shadow_lines_reason_check
    CHECK (reason IN ('not_linked', 'link_stopped', 'no_account_in_currency', 'fee_cover', 'test_payment')),
  CONSTRAINT field_account_opening_shadow_lines_shadow_fk
    FOREIGN KEY (tenant_id, legal_entity_id, currency, shadow_id)
    REFERENCES private.field_account_opening_shadows(tenant_id, legal_entity_id, currency, id)
    ON DELETE RESTRICT,
  CONSTRAINT field_account_opening_shadow_lines_account_fk
    FOREIGN KEY (tenant_id, legal_entity_id, currency, field_account_id)
    REFERENCES private.field_accounts(tenant_id, legal_entity_id, currency, id) ON DELETE RESTRICT
);

CREATE TABLE private.field_account_opening_shadow_results (
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  currency TEXT NOT NULL,
  shadow_id UUID NOT NULL,
  outcome TEXT NOT NULL,
  content TEXT NOT NULL,
  result_sha256 TEXT NOT NULL,
  sealed_at TIMESTAMPTZ NOT NULL,
  sealed_by UUID NOT NULL,
  sealed_by_assignment_id UUID NOT NULL,
  CONSTRAINT field_account_opening_shadow_results_pkey PRIMARY KEY (tenant_id, shadow_id),
  CONSTRAINT field_account_opening_shadow_results_outcome_check
    CHECK (outcome IN ('matches', 'differs') AND outcome = content::JSONB ->> 'outcome'),
  CONSTRAINT field_account_opening_shadow_results_digest_check
    CHECK (result_sha256 = encode(sha256(convert_to(content, 'UTF8')), 'hex')),
  CONSTRAINT field_account_opening_shadow_results_seal_check
    CHECK (content::JSONB ->> 'contentSeal' IS NOT NULL),
  CONSTRAINT field_account_opening_shadow_results_shadow_fk
    FOREIGN KEY (tenant_id, legal_entity_id, currency, shadow_id)
    REFERENCES private.field_account_opening_shadows(tenant_id, legal_entity_id, currency, id)
    ON DELETE RESTRICT,
  CONSTRAINT field_account_opening_shadow_results_sealed_by_fk
    FOREIGN KEY (tenant_id, sealed_by_assignment_id)
    REFERENCES authz.memberships(tenant_id, id) ON DELETE RESTRICT
);

ALTER TABLE private.field_account_opening_shadows OWNER TO postgres;
ALTER TABLE private.field_account_opening_shadows ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.field_account_opening_shadows FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.field_account_opening_shadows
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.field_account_opening_shadows TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.field_account_opening_shadows
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

ALTER TABLE private.field_account_opening_shadow_gifts OWNER TO postgres;
ALTER TABLE private.field_account_opening_shadow_gifts ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.field_account_opening_shadow_gifts FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.field_account_opening_shadow_gifts
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT, DELETE ON TABLE private.field_account_opening_shadow_gifts TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.field_account_opening_shadow_gifts
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

ALTER TABLE private.field_account_opening_shadow_lines OWNER TO postgres;
ALTER TABLE private.field_account_opening_shadow_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.field_account_opening_shadow_lines FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.field_account_opening_shadow_lines
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT, DELETE ON TABLE private.field_account_opening_shadow_lines TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.field_account_opening_shadow_lines
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

ALTER TABLE private.field_account_opening_shadow_results OWNER TO postgres;
ALTER TABLE private.field_account_opening_shadow_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.field_account_opening_shadow_results FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.field_account_opening_shadow_results
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.field_account_opening_shadow_results TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.field_account_opening_shadow_results
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER field_account_opening_shadows_no_mutate
  BEFORE UPDATE OR DELETE ON private.field_account_opening_shadows
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.field_account_opening_shadows
  ENABLE ALWAYS TRIGGER field_account_opening_shadows_no_mutate;
CREATE TRIGGER field_account_opening_shadows_no_truncate
  BEFORE TRUNCATE ON private.field_account_opening_shadows
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.field_account_opening_shadows
  ENABLE ALWAYS TRIGGER field_account_opening_shadows_no_truncate;

CREATE TRIGGER field_account_opening_shadow_results_no_mutate
  BEFORE UPDATE OR DELETE ON private.field_account_opening_shadow_results
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.field_account_opening_shadow_results
  ENABLE ALWAYS TRIGGER field_account_opening_shadow_results_no_mutate;
CREATE TRIGGER field_account_opening_shadow_results_no_truncate
  BEFORE TRUNCATE ON private.field_account_opening_shadow_results
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.field_account_opening_shadow_results
  ENABLE ALWAYS TRIGGER field_account_opening_shadow_results_no_truncate;

-- The gifts that the Field Accounts will count: what private.field_account_earlier_facts
-- leaves over, and what private.settle_field_account_gift doesn't call needs_opening.
-- A gift and its changes are never edited, so counting the changes tells its state.
CREATE FUNCTION private.field_account_gifts_since_opening(
  p_tenant_id UUID, p_manifest_id UUID,
  p_after TIMESTAMPTZ, p_after_id UUID, p_limit INTEGER
)
RETURNS TABLE (posted_gift_id UUID, posted_at TIMESTAMPTZ, revision BIGINT)
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' SET jit = off
AS $$
DECLARE
  v_opening private.field_account_opening_manifests;
BEGIN
  SELECT * INTO STRICT v_opening FROM private.field_account_opening_manifests AS m
   WHERE m.tenant_id = p_tenant_id AND m.id = p_manifest_id AND m.state = 'prepared';

  RETURN QUERY
  SELECT g.id, g.posted_at,
         (SELECT pg_catalog.count(*) FROM public.posted_gift_entries AS e
           WHERE e.tenant_id = g.tenant_id AND e.posted_gift_id = g.id)
         + (SELECT pg_catalog.count(*) FROM public.posted_gift_successors AS v
             WHERE v.tenant_id = g.tenant_id AND v.posted_gift_id = g.id)
    FROM public.posted_gifts AS g
    LEFT JOIN public.staged_gifts AS s ON s.tenant_id = g.tenant_id AND s.id = g.staged_gift_id
   WHERE g.tenant_id = p_tenant_id
     AND g.posted_at >= v_opening.boundary_at
     AND (g.posted_at, g.id)
       > (COALESCE(p_after, '-infinity'), COALESCE(p_after_id, '00000000-0000-0000-0000-000000000000'))
     AND g.legal_entity_id = v_opening.legal_entity_id
     AND g.currency = v_opening.currency
     AND COALESCE((s.paid_at AT TIME ZONE v_opening.time_zone)::DATE, g.gift_date) >= v_opening.through_date
   ORDER BY g.posted_at, g.id
   LIMIT p_limit;
END;
$$;
ALTER FUNCTION private.field_account_gifts_since_opening(UUID, UUID, TIMESTAMPTZ, UUID, INTEGER)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_account_gifts_since_opening(UUID, UUID, TIMESTAMPTZ, UUID, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

-- One place for every line of one gift. It asks the functions that posting uses
-- and refuses what private.settle_field_account_gift refuses, and what
-- private.append_field_account_occurrence refuses when there is something to book,
-- under the same names. The fee line keeps what the other lines leave. Money that
-- finds no line is no refusal of posting: the proof reports it as totals_differ.
CREATE FUNCTION private.field_account_opening_shadow_places(p_tenant_id UUID, p_gift_id UUID)
RETURNS TABLE (
  posted_gift_line_id UUID, field_account_id UUID, reason TEXT, fund_id UUID, amount_minor BIGINT
)
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' SET jit = off
AS $$
DECLARE
  v_line RECORD;
  v_left BIGINT;
  v_test BOOLEAN;
  v_method TEXT;
BEGIN
  SELECT g.amount + COALESCE((
           SELECT pg_catalog.sum(e.amount_delta_cents) FROM public.posted_gift_entries AS e
            WHERE e.tenant_id = g.tenant_id AND e.posted_gift_id = g.id), 0),
         b.livemode IS FALSE AND (private.environment_kind() IN ('disposable', 'shared')) IS NOT TRUE,
         (SELECT p.method FROM private.field_account_assessment_policies AS p
           WHERE p.tenant_id = g.tenant_id AND p.legal_entity_id = g.legal_entity_id
           ORDER BY p.version DESC LIMIT 1)
    INTO STRICT v_left, v_test, v_method
    FROM public.posted_gifts AS g
    LEFT JOIN public.payment_account_bindings AS b
      ON b.tenant_id = g.tenant_id AND b.id = g.payment_account_binding_id
   WHERE g.tenant_id = p_tenant_id AND g.id = p_gift_id;

  IF NOT v_test AND EXISTS (
    SELECT 1 FROM public.posted_gift_successors AS s
      LEFT JOIN public.posted_gift_entries AS d
        ON d.tenant_id = s.tenant_id AND d.posted_gift_id = s.posted_gift_id
       AND d.posted_gift_line_id = s.posted_gift_line_id AND d.source_key = s.id::TEXT || ':from'
       AND d.entry_kind = 'correction_delta'
      LEFT JOIN public.posted_gift_entries AS a
        ON a.tenant_id = s.tenant_id AND a.posted_gift_id = s.posted_gift_id
       AND a.posted_gift_line_id = s.posted_gift_line_id AND a.source_key = s.id::TEXT || ':to'
       AND a.entry_kind = 'correction_delta'
     WHERE s.tenant_id = p_tenant_id AND s.posted_gift_id = p_gift_id AND s.action = 'fund_correction'
       AND (d.amount_delta_cents < 0 AND d.amount_delta_cents + a.amount_delta_cents = 0) IS NOT TRUE
  ) THEN
    RAISE EXCEPTION 'incomplete_fund_correction' USING ERRCODE = '23514';
  END IF;

  IF NOT v_test AND v_method IS DISTINCT FROM 'no_assessment' AND EXISTS (
    SELECT 1 FROM private.field_account_line_changes(p_tenant_id, p_gift_id)
  ) THEN
    IF v_method IS NULL THEN
      RAISE EXCEPTION 'assessment_policy_missing' USING ERRCODE = '23514';
    END IF;
    RAISE EXCEPTION 'assessment_policy_unsupported' USING ERRCODE = '23514';
  END IF;

  FOR v_line IN
    WITH held AS MATERIALIZED (
      SELECT c.line_id, c.account_id, pg_catalog.sum(c.minor) AS minor
        FROM private.field_account_line_changes(p_tenant_id, p_gift_id) AS c
       GROUP BY c.line_id, c.account_id
    )
    SELECT t.line_id, t.target_id, t.assignment_id, t.account_id, l.fund_id,
           l.effective_amount_cents AS minor,
           COALESCE((SELECT h.minor FROM held AS h
                      WHERE h.line_id = t.line_id AND h.account_id = t.account_id), 0) AS counted,
           EXISTS (SELECT 1 FROM held AS h
                    WHERE h.line_id = t.line_id AND h.account_id IS DISTINCT FROM t.account_id
                      AND h.minor <> 0) AS elsewhere
      FROM private.field_account_gift_targets(p_tenant_id, p_gift_id) AS t
      LEFT JOIN private.posted_gift_current_lines AS l
        ON l.tenant_id = p_tenant_id AND l.posted_gift_id = p_gift_id
       AND l.posted_gift_line_id = t.line_id
  LOOP
    IF v_line.minor IS NULL THEN
      RAISE EXCEPTION 'missing_giving_line' USING ERRCODE = '23514';
    ELSIF NOT v_test AND (v_line.elsewhere
       OR v_line.counted <> (CASE WHEN v_line.account_id IS NULL THEN 0 ELSE v_line.minor END)) THEN
      RAISE EXCEPTION 'inconsistent_field_account_line' USING ERRCODE = '23514';
    END IF;
    posted_gift_line_id := v_line.line_id;
    field_account_id := CASE WHEN NOT v_test THEN v_line.account_id END;
    -- The first link counts from the beginning of time. So a target that has one
    -- but no assignment was stopped.
    reason := CASE
      WHEN v_test THEN 'test_payment'
      WHEN v_line.account_id IS NOT NULL THEN NULL
      WHEN v_line.assignment_id IS NOT NULL THEN 'no_account_in_currency'
      WHEN EXISTS (
        SELECT 1 FROM private.field_support_sources AS k
         WHERE k.tenant_id = p_tenant_id
           AND (k.fund_id = v_line.target_id OR k.missionary_id = v_line.target_id)
      ) THEN 'link_stopped'
      ELSE 'not_linked' END;
    fund_id := v_line.fund_id;
    amount_minor := v_line.minor;
    v_left := v_left - amount_minor;
    RETURN NEXT;
  END LOOP;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no_designated_lines' USING ERRCODE = '23514';
  END IF;

  FOR v_line IN
    SELECT l.id, l.fund_id FROM public.posted_gift_lines AS l
     WHERE l.tenant_id = p_tenant_id AND l.posted_gift_id = p_gift_id AND l.is_fee_cover
  LOOP
    posted_gift_line_id := v_line.id;
    field_account_id := NULL;
    reason := CASE WHEN v_test THEN 'test_payment' ELSE 'fee_cover' END;
    fund_id := v_line.fund_id;
    amount_minor := v_left;
    v_left := 0;
    RETURN NEXT;
  END LOOP;
END;
$$;
ALTER FUNCTION private.field_account_opening_shadow_places(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_account_opening_shadow_places(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

-- The rules that decide where posting puts money, and those that compare: every
-- function and view that these four reach, however deep, and every trigger on a table
-- of Field Accounts that they name. They are found by the names in their text, so a
-- rule that posting takes up later counts without a list to keep.
CREATE FUNCTION private.field_account_opening_rules_sha256()
RETURNS TEXT LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  WITH RECURSIVE reached(rule) AS (
    SELECT pg_catalog.pg_get_functiondef(f.oid) FROM pg_catalog.pg_proc AS f
     WHERE f.pronamespace = 'private'::REGNAMESPACE AND f.proname = ANY (ARRAY[
       'field_account_after_giving', 'process_field_account_gift',
       'field_account_opening_shadow_batch', 'field_account_opening_shadow_proof'])
    UNION
    SELECT d.rule
      FROM reached AS r
     CROSS JOIN LATERAL pg_catalog.regexp_matches(
       r.rule, '\m(private|public|authz|platform|tenant_guard)\.([a-z0-9_]+)', 'g') AS n(found)
     CROSS JOIN LATERAL (
       SELECT pg_catalog.pg_get_functiondef(f.oid) AS rule FROM pg_catalog.pg_proc AS f
        WHERE f.pronamespace = n.found[1]::REGNAMESPACE AND f.proname = n.found[2] AND f.prokind = 'f'
       UNION ALL
       SELECT pg_catalog.pg_get_viewdef(v.oid) FROM pg_catalog.pg_class AS v
        WHERE v.relnamespace = n.found[1]::REGNAMESPACE AND v.relname = n.found[2] AND v.relkind = 'v'
       UNION ALL
       SELECT pg_catalog.pg_get_triggerdef(t.oid)
         FROM pg_catalog.pg_class AS c
         JOIN pg_catalog.pg_trigger AS t ON t.tgrelid = c.oid AND NOT t.tgisinternal
        WHERE c.relnamespace = n.found[1]::REGNAMESPACE AND c.relname = n.found[2]
          AND n.found[1] = 'private' AND pg_catalog.starts_with(n.found[2], 'field_account')
     ) AS d
  )
  SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
           pg_catalog.string_agg(r.rule, E'\n' ORDER BY r.rule COLLATE "C"), 'UTF8')), 'hex')
    FROM reached AS r;
$$;
ALTER FUNCTION private.field_account_opening_rules_sha256() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_account_opening_rules_sha256()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

-- What a comparison depends on besides the gifts. A link is never edited, so their
-- number is an exact version.
CREATE FUNCTION private.field_account_opening_shadow_pins(p_tenant_id UUID, p_legal_entity_id UUID)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF p_tenant_id IS NULL OR p_tenant_id::TEXT IS DISTINCT FROM
     pg_catalog.current_setting('app.current_tenant_id', TRUE) THEN
    RAISE EXCEPTION 'field_account_opening_shadow_pins: another organization is entered'
      USING ERRCODE = '42501';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'links', (SELECT pg_catalog.count(*) FROM private.field_support_sources AS k
               WHERE k.tenant_id = p_tenant_id AND k.legal_entity_id = p_legal_entity_id),
    'assessmentPolicyId', (SELECT p.id FROM private.field_account_assessment_policies AS p
                            WHERE p.tenant_id = p_tenant_id AND p.legal_entity_id = p_legal_entity_id
                            ORDER BY p.version DESC LIMIT 1),
    'environment', private.environment_kind(),
    'rulesSha256', private.field_account_opening_rules_sha256());
END;
$$;
ALTER FUNCTION private.field_account_opening_shadow_pins(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_account_opening_shadow_pins(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.field_account_opening_shadow_pins(UUID, UUID) TO tenant_guard;

-- Why a comparison no longer speaks for today. Empty says only that none of this
-- changed. Gifts that came later are counted apart. It asks for the start itself:
-- private.field_accounts_have_started takes the lock that a start waits for.
CREATE FUNCTION private.field_account_opening_shadow_changes(p_tenant_id UUID, p_shadow_id UUID)
RETURNS TEXT[] LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_shadow private.field_account_opening_shadows;
  v_pins JSONB;
BEGIN
  IF p_tenant_id IS NULL OR p_tenant_id::TEXT IS DISTINCT FROM
     pg_catalog.current_setting('app.current_tenant_id', TRUE) THEN
    RAISE EXCEPTION 'field_account_opening_shadow_changes: another organization is entered'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO STRICT v_shadow FROM private.field_account_opening_shadows AS s
   WHERE s.tenant_id = p_tenant_id AND s.id = p_shadow_id;
  v_pins := private.field_account_opening_shadow_pins(p_tenant_id, v_shadow.legal_entity_id);

  RETURN ARRAY(
    SELECT c.code
      FROM (VALUES
        (1, 'already_started', EXISTS (
           SELECT 1 FROM private.field_accounts_started_at(
             p_tenant_id, v_shadow.legal_entity_id, v_shadow.currency) AS s
            WHERE s.started_at IS NOT NULL)),
        (2, 'shadow_not_current', EXISTS (
           SELECT 1 FROM private.field_account_opening_shadows AS s
            WHERE s.tenant_id = p_tenant_id AND s.legal_entity_id = v_shadow.legal_entity_id
              AND s.currency = v_shadow.currency AND s.version > v_shadow.version)),
        (3, 'manifest_not_current', v_shadow.manifest_id IS DISTINCT FROM (
           SELECT m.id FROM private.field_account_opening_manifests AS m
            WHERE m.tenant_id = p_tenant_id AND m.legal_entity_id = v_shadow.legal_entity_id
              AND m.currency = v_shadow.currency
            ORDER BY m.version DESC LIMIT 1)),
        (4, 'links_changed', (v_pins -> 'links') IS DISTINCT FROM (v_shadow.pins -> 'links')),
        (5, 'rules_changed', v_pins - 'links' - 'environment' <> v_shadow.pins - 'links' - 'environment'),
        (6, 'environment_changed',
         (v_pins -> 'environment') IS DISTINCT FROM (v_shadow.pins -> 'environment'))
      ) AS c(place, code, held)
     WHERE c.held
     ORDER BY c.place);
END;
$$;
ALTER FUNCTION private.field_account_opening_shadow_changes(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_account_opening_shadow_changes(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.field_account_opening_shadow_changes(UUID, UUID) TO tenant_guard;

CREATE FUNCTION private.field_account_opening_shadow_expected(p_tenant_id UUID, p_manifest_id UUID)
RETURNS BIGINT LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF p_tenant_id IS NULL OR p_tenant_id::TEXT IS DISTINCT FROM
     pg_catalog.current_setting('app.current_tenant_id', TRUE) THEN
    RAISE EXCEPTION 'field_account_opening_shadow_expected: another organization is entered'
      USING ERRCODE = '42501';
  END IF;

  RETURN (SELECT pg_catalog.count(*) FROM private.field_account_gifts_since_opening(
            p_tenant_id, p_manifest_id, NULL, NULL, NULL));
END;
$$;
ALTER FUNCTION private.field_account_opening_shadow_expected(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_account_opening_shadow_expected(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.field_account_opening_shadow_expected(UUID, UUID) TO tenant_guard;

-- The gifts that still need work: changed since, or posted behind the place that
-- the batches had reached.
CREATE FUNCTION private.field_account_opening_shadow_stale(
  p_tenant_id UUID, p_shadow_id UUID, p_limit INTEGER
)
RETURNS TABLE (posted_gift_id UUID, posted_at TIMESTAMPTZ, revision BIGINT)
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' SET jit = off
AS $$
DECLARE
  v_manifest_id UUID;
BEGIN
  SELECT s.manifest_id INTO STRICT v_manifest_id FROM private.field_account_opening_shadows AS s
   WHERE s.tenant_id = p_tenant_id AND s.id = p_shadow_id;

  RETURN QUERY
  SELECT g.posted_gift_id, g.posted_at, g.revision
    FROM private.field_account_gifts_since_opening(p_tenant_id, v_manifest_id, NULL, NULL, NULL) AS g
    LEFT JOIN private.field_account_opening_shadow_gifts AS w
      ON w.tenant_id = p_tenant_id AND w.shadow_id = p_shadow_id AND w.posted_gift_id = g.posted_gift_id
   WHERE w.revision IS DISTINCT FROM g.revision
   ORDER BY g.posted_at, g.posted_gift_id
   LIMIT p_limit;
END;
$$;
ALTER FUNCTION private.field_account_opening_shadow_stale(UUID, UUID, INTEGER) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_account_opening_shadow_stale(UUID, UUID, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

-- The next gifts, worked out but not written: the caller writes them. The gifts
-- ahead come first, then those whose working rows went stale. One call takes at
-- most 200 gifts and about two seconds, and always at least one gift.
-- A gift that breaks a rule fails alone. Any other error ends the call, which
-- then leaves nothing: it says something about the database, not about the gift.
CREATE FUNCTION private.field_account_opening_shadow_batch(p_tenant_id UUID, p_shadow_id UUID)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' SET jit = off
AS $$
DECLARE
  v_until CONSTANT TIMESTAMPTZ := pg_catalog.clock_timestamp() + INTERVAL '2 seconds';
  v_shadow private.field_account_opening_shadows;
  v_last RECORD;
  v_ahead BOOLEAN;
  v_gift RECORD;
  v_places JSONB;
  v_failure TEXT;
  v_done JSONB[] := '{}';
BEGIN
  IF p_tenant_id IS NULL OR p_tenant_id::TEXT IS DISTINCT FROM
     pg_catalog.current_setting('app.current_tenant_id', TRUE) THEN
    RAISE EXCEPTION 'field_account_opening_shadow_batch: another organization is entered'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO STRICT v_shadow FROM private.field_account_opening_shadows AS s
   WHERE s.tenant_id = p_tenant_id AND s.id = p_shadow_id;
  SELECT w.posted_at, w.posted_gift_id INTO v_last
    FROM private.field_account_opening_shadow_gifts AS w
   WHERE w.tenant_id = p_tenant_id AND w.shadow_id = p_shadow_id
   ORDER BY w.posted_at DESC, w.posted_gift_id DESC LIMIT 1;

  v_ahead := EXISTS (
    SELECT 1 FROM private.field_account_gifts_since_opening(
      p_tenant_id, v_shadow.manifest_id, v_last.posted_at, v_last.posted_gift_id, 1));

  FOR v_gift IN
    SELECT * FROM private.field_account_gifts_since_opening(
      p_tenant_id, v_shadow.manifest_id, v_last.posted_at, v_last.posted_gift_id, 200)
     WHERE v_ahead
    UNION ALL
    SELECT * FROM private.field_account_opening_shadow_stale(p_tenant_id, p_shadow_id, 200)
     WHERE NOT v_ahead
  LOOP
    BEGIN
      v_failure := NULL;
      SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(p)) INTO v_places
        FROM private.field_account_opening_shadow_places(p_tenant_id, v_gift.posted_gift_id) AS p;
    EXCEPTION
      WHEN data_exception OR integrity_constraint_violation OR cardinality_violation OR plpgsql_error THEN
        v_failure := CASE WHEN SQLERRM ~ '^[a-z_]{1,60}$' THEN SQLERRM ELSE SQLSTATE END;
        v_places := '[]';
    END;
    v_done := v_done || pg_catalog.jsonb_build_object(
      'posted_gift_id', v_gift.posted_gift_id, 'posted_at', v_gift.posted_at,
      'revision', v_gift.revision, 'failure', v_failure, 'places', v_places);
    EXIT WHEN pg_catalog.cardinality(v_done) = 200 OR pg_catalog.clock_timestamp() > v_until;
  END LOOP;

  RETURN pg_catalog.to_jsonb(v_done);
END;
$$;
ALTER FUNCTION private.field_account_opening_shadow_batch(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_account_opening_shadow_batch(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.field_account_opening_shadow_batch(UUID, UUID) TO tenant_guard;

-- The whole cohort in one snapshot, or nothing while a gift still has to be worked
-- on. Giving's side is worked out again from its raw lines, changes, moves and links,
-- without the functions that made the rows, and the two sides are compared line by
-- line. Old changes of a whole gift have no line of their own, so only there Giving's
-- own split decides. Both sides take their gifts from one list. So the opening's lines
-- and those since must also add up to every line that Giving has.
--
-- What was recorded since the first day of an earlier gift counts for nothing here:
-- posting leaves it to Finance (#1144). It is counted apart, by the same instants. A
-- gift was recorded at posted_at, and an entry at the latest of its own created_at,
-- that of its correction, and its gift. An older transaction can carry an earlier
-- time, so what Giving wrote after a late entry is late too. The fee cover is no
-- support.
CREATE FUNCTION private.field_account_opening_shadow_proof(
  p_tenant_id UUID, p_shadow_id UUID, p_compared_at TIMESTAMPTZ
)
RETURNS TEXT LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' SET jit = off
AS $$
DECLARE
  v_shadow private.field_account_opening_shadows;
  v_opening private.field_account_opening_manifests;
  v_no_tests BOOLEAN := (private.environment_kind() IN ('disposable', 'shared')) IS NOT TRUE;
  v_stale BOOLEAN;
  v_gifts BIGINT;
  v_gifts_minor NUMERIC;
  v_failed JSONB;
  v_failures BIGINT;
  v_failed_minor NUMERIC;
  v_accounts JSONB;
  v_accounts_differ BIGINT;
  v_counted_minor NUMERIC;
  v_left_out JSONB;
  v_left_out_minor NUMERIC;
  v_lines BIGINT;
  v_lines_differ BIGINT;
  v_lines_sha256 TEXT;
  v_since BIGINT;
  v_since_minor NUMERIC;
  v_late JSONB;
  v_before RECORD;
  v_all RECORD;
  v_causes JSONB;
BEGIN
  IF p_tenant_id IS NULL OR p_tenant_id::TEXT IS DISTINCT FROM
     pg_catalog.current_setting('app.current_tenant_id', TRUE) THEN
    RAISE EXCEPTION 'field_account_opening_shadow_proof: another organization is entered'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO STRICT v_shadow FROM private.field_account_opening_shadows AS s
   WHERE s.tenant_id = p_tenant_id AND s.id = p_shadow_id;
  SELECT * INTO STRICT v_opening FROM private.field_account_opening_manifests AS m
   WHERE m.tenant_id = p_tenant_id AND m.id = v_shadow.manifest_id;

  WITH worked_gifts AS MATERIALIZED (
    SELECT w.posted_gift_id, w.posted_at, w.revision, w.failure
      FROM private.field_account_opening_shadow_gifts AS w
     WHERE w.tenant_id = p_tenant_id AND w.shadow_id = p_shadow_id
  ), worked AS MATERIALIZED (
    SELECT w.posted_gift_line_id AS line_id, w.field_account_id, w.reason, w.fund_id, w.amount_minor AS minor
      FROM private.field_account_opening_shadow_lines AS w
     WHERE w.tenant_id = p_tenant_id AND w.shadow_id = p_shadow_id
  ), gifts AS MATERIALIZED (
    SELECT g.id, g.posted_at, s.revision, g.amount, b.livemode IS FALSE AND v_no_tests AS is_test
      FROM private.field_account_gifts_since_opening(p_tenant_id, v_opening.id, NULL, NULL, NULL) AS s
      JOIN public.posted_gifts AS g ON g.tenant_id = p_tenant_id AND g.id = s.posted_gift_id
      LEFT JOIN public.payment_account_bindings AS b
        ON b.tenant_id = p_tenant_id AND b.id = g.payment_account_binding_id
  ), changes AS MATERIALIZED (
    SELECT e.posted_gift_id AS gift_id, e.posted_gift_line_id AS line_id,
           pg_catalog.sum(e.amount_delta_cents) AS minor
      FROM gifts AS g
      JOIN public.posted_gift_entries AS e ON e.tenant_id = p_tenant_id AND e.posted_gift_id = g.id
     GROUP BY e.posted_gift_id, e.posted_gift_line_id
  ), totals AS MATERIALIZED (
    SELECT g.id AS gift_id, g.amount + COALESCE(c.minor, 0) AS minor
      FROM gifts AS g
      LEFT JOIN (SELECT c.gift_id, pg_catalog.sum(c.minor) AS minor FROM changes AS c GROUP BY c.gift_id) AS c
        ON c.gift_id = g.id
  ), split AS MATERIALIZED (
    SELECT c.gift_id, l.line_id, l.minor, pg_catalog.sum(l.minor) OVER (PARTITION BY c.gift_id) AS gift_minor
      FROM changes AS c
     CROSS JOIN LATERAL (
       SELECT l.posted_gift_line_id AS line_id, l.effective_amount_cents AS minor
         FROM private.posted_gift_current_lines AS l
        WHERE l.tenant_id = p_tenant_id AND l.posted_gift_id = c.gift_id
       OFFSET 0
     ) AS l
     WHERE c.line_id IS NULL
  ), moves AS MATERIALIZED (
    SELECT DISTINCT ON (v.posted_gift_line_id) v.posted_gift_line_id AS line_id, v.fund_id, v.created_at
      FROM gifts AS g
      JOIN public.posted_gift_successors AS v ON v.tenant_id = p_tenant_id AND v.posted_gift_id = g.id
     WHERE v.action = 'fund_correction'
     ORDER BY v.posted_gift_line_id, v.revision DESC
  ), links AS MATERIALIZED (
    SELECT COALESCE(k.fund_id, k.missionary_id) AS target_id, a.id AS field_account_id,
           k.support_assignment_id, k.effective_from,
           pg_catalog.lead(k.effective_from, 1, 'infinity') OVER (
             PARTITION BY k.fund_id, k.missionary_id ORDER BY k.version) AS effective_to
      FROM private.field_support_sources AS k
      LEFT JOIN private.field_accounts AS a
        ON a.tenant_id = p_tenant_id AND a.legal_entity_id = v_opening.legal_entity_id
       AND a.currency = v_opening.currency AND a.support_assignment_id = k.support_assignment_id
     WHERE k.tenant_id = p_tenant_id AND k.legal_entity_id = v_opening.legal_entity_id
  ), giving AS MATERIALIZED (
    SELECT l.id AS line_id, g.id AS gift_id, l.amount AS original_minor,
           CASE WHEN NOT g.is_test THEN k.field_account_id END AS field_account_id,
           CASE WHEN g.is_test THEN 'test_payment'
                WHEN l.is_fee_cover THEN 'fee_cover'
                WHEN k.field_account_id IS NOT NULL THEN NULL
                WHEN k.support_assignment_id IS NOT NULL THEN 'no_account_in_currency'
                WHEN k.target_id IS NOT NULL THEN 'link_stopped'
                ELSE 'not_linked' END AS reason,
           CASE WHEN o.gift_minor IS NULL THEN l.amount + COALESCE(c.minor, 0)
                WHEN l.is_fee_cover THEN t.minor - o.gift_minor
                ELSE p.minor END AS minor
      FROM gifts AS g
      JOIN public.posted_gift_lines AS l ON l.tenant_id = p_tenant_id AND l.posted_gift_id = g.id
      LEFT JOIN changes AS c ON c.line_id = l.id
      LEFT JOIN split AS p ON p.line_id = l.id
      LEFT JOIN (SELECT DISTINCT o.gift_id, o.gift_minor FROM split AS o) AS o ON o.gift_id = g.id
      JOIN totals AS t ON t.gift_id = g.id
      LEFT JOIN moves AS m ON m.line_id = l.id
      LEFT JOIN links AS k ON NOT l.is_fee_cover
       AND k.target_id = COALESCE(m.fund_id, l.fund_id, l.missionary_id)
       AND COALESCE(m.created_at, g.posted_at) >= k.effective_from
       AND COALESCE(m.created_at, g.posted_at) < k.effective_to
  ), accounts AS (
    -- A gift that can't be placed is missing from its account too. That is no cause of its own.
    SELECT p.field_account_id, p.position_minor, COALESCE(w.minor, 0) AS counted, COALESCE(g.minor, 0) AS giving,
           COALESCE(g.not_placed, 0) AS not_placed
      FROM private.field_account_opening_manifest_positions AS p
      LEFT JOIN (SELECT w.field_account_id, pg_catalog.sum(w.minor) AS minor
                   FROM worked AS w GROUP BY w.field_account_id) AS w ON w.field_account_id = p.field_account_id
      LEFT JOIN (SELECT g.field_account_id, pg_catalog.sum(g.minor) AS minor,
                        pg_catalog.sum(g.minor) FILTER (WHERE w.failure IS NOT NULL) AS not_placed
                   FROM giving AS g LEFT JOIN worked_gifts AS w ON w.posted_gift_id = g.gift_id
                  GROUP BY g.field_account_id) AS g ON g.field_account_id = p.field_account_id
     WHERE p.tenant_id = p_tenant_id AND p.manifest_id = v_opening.id
  ), left_out AS (
    -- A gift for a worker waits for a link. A fund without a worker needs none.
    SELECT CASE WHEN w.reason = 'not_linked' AND (w.fund_id IS NULL OR f.missionary_id IS NOT NULL)
                THEN 'worker_not_linked' ELSE w.reason END AS reason,
           w.fund_id, pg_catalog.count(*) AS lines, pg_catalog.sum(w.minor) AS minor
      FROM worked AS w
      LEFT JOIN public.funds AS f ON f.tenant_id = p_tenant_id AND f.id = w.fund_id
     WHERE w.reason IS NOT NULL GROUP BY 1, w.fund_id
  ), earlier AS NOT MATERIALIZED (
    SELECT g.id, g.posted_at FROM public.posted_gifts AS g
      LEFT JOIN public.payment_account_bindings AS b
        ON b.tenant_id = p_tenant_id AND b.id = g.payment_account_binding_id
     WHERE g.tenant_id = p_tenant_id AND g.legal_entity_id = v_opening.legal_entity_id
       AND g.currency = v_opening.currency AND (b.livemode IS FALSE AND v_no_tests) IS NOT TRUE
       AND NOT EXISTS (SELECT 1 FROM gifts AS s WHERE s.id = g.id)
  ), late AS (
    SELECT g.id AS gift_id, l.amount AS minor
      FROM earlier AS g
      JOIN public.posted_gift_lines AS l ON l.tenant_id = p_tenant_id AND l.posted_gift_id = g.id
     WHERE g.posted_at >= v_opening.boundary_at AND NOT l.is_fee_cover
    UNION ALL
    SELECT e.gift_id, e.minor
      FROM (
        SELECT g.id AS gift_id, e.posted_gift_line_id AS line_id, e.amount_delta_cents AS minor,
               pg_catalog.bool_or(GREATEST(g.posted_at, e.created_at, v.created_at) >= v_opening.boundary_at)
                 OVER (PARTITION BY g.id ORDER BY e.entry_number NULLS FIRST) AS is_late
          FROM earlier AS g
          JOIN public.posted_gift_entries AS e ON e.tenant_id = p_tenant_id AND e.posted_gift_id = g.id
          LEFT JOIN public.posted_gift_successors AS v
            ON v.tenant_id = p_tenant_id AND v.posted_gift_id = e.posted_gift_id
           AND v.id::TEXT = pg_catalog.split_part(e.source_key, ':', 1)
      ) AS e
      LEFT JOIN public.posted_gift_lines AS l ON l.tenant_id = p_tenant_id AND l.id = e.line_id
     WHERE e.is_late AND l.is_fee_cover IS NOT TRUE
  ), failures AS (
    SELECT w.posted_gift_id AS gift_id, w.failure, t.minor,
           pg_catalog.row_number() OVER (ORDER BY w.posted_at, w.posted_gift_id) AS place
      FROM worked_gifts AS w
      JOIN totals AS t ON t.gift_id = w.posted_gift_id
     WHERE w.failure IS NOT NULL
  )
  SELECT EXISTS (SELECT 1 FROM gifts AS g
                   LEFT JOIN worked_gifts AS w ON w.posted_gift_id = g.id
                  WHERE w.revision IS DISTINCT FROM g.revision),
         (SELECT pg_catalog.count(*) FROM totals),
         (SELECT COALESCE(pg_catalog.sum(t.minor), 0) FROM totals AS t),
         (SELECT pg_catalog.count(*) FROM failures),
         (SELECT COALESCE(pg_catalog.sum(f.minor), 0) FROM failures AS f),
         (SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                   'giftId', f.gift_id, 'code', f.failure, 'amountMinor', f.minor::TEXT)
                 ORDER BY f.place), '[]'::JSONB) FROM failures AS f WHERE f.place <= 20),
         (SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                   'fieldAccountId', a.field_account_id, 'openingMinor', a.position_minor::TEXT,
                   'countedMinor', a.counted::TEXT, 'givingMinor', a.giving::TEXT,
                   'notPlacedMinor', a.not_placed::TEXT)
                 ORDER BY a.field_account_id) FROM accounts AS a),
         (SELECT pg_catalog.count(*) FROM accounts AS a WHERE a.counted + a.not_placed <> a.giving),
         (SELECT COALESCE(pg_catalog.sum(a.counted), 0) FROM accounts AS a),
         (SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                   'reason', d.reason, 'fundId', d.fund_id, 'lines', d.lines, 'amountMinor', d.minor::TEXT)
                 ORDER BY d.reason COLLATE "C", d.fund_id), '[]'::JSONB) FROM left_out AS d),
         (SELECT COALESCE(pg_catalog.sum(d.minor), 0) FROM left_out AS d),
         (SELECT pg_catalog.count(*) FROM worked),
         (SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(COALESCE(pg_catalog.string_agg(
                   w.line_id::TEXT || ' ' || COALESCE(w.field_account_id::TEXT, w.reason) || ' ' || w.minor::TEXT,
                   E'\n' ORDER BY w.line_id), ''), 'UTF8')), 'hex') FROM worked AS w),
         (SELECT pg_catalog.count(*)
            FROM (SELECT * FROM giving AS g WHERE NOT EXISTS (
                    SELECT 1 FROM failures AS f WHERE f.gift_id = g.gift_id)) AS g
            FULL JOIN worked AS w ON w.line_id = g.line_id
           WHERE (w.field_account_id, w.reason, w.minor) IS DISTINCT FROM (g.field_account_id, g.reason, g.minor)),
         (SELECT pg_catalog.count(*) FROM giving),
         (SELECT COALESCE(pg_catalog.sum(g.original_minor), 0) FROM giving AS g),
         (SELECT pg_catalog.jsonb_build_object(
                   'gifts', pg_catalog.count(DISTINCT l.gift_id),
                   'amountMinor', COALESCE(pg_catalog.sum(l.minor), 0)::TEXT) FROM late AS l)
    INTO v_stale, v_gifts, v_gifts_minor, v_failures, v_failed_minor, v_failed, v_accounts, v_accounts_differ,
         v_counted_minor, v_left_out, v_left_out_minor, v_lines, v_lines_sha256, v_lines_differ,
         v_since, v_since_minor, v_late;
  IF v_stale THEN
    RETURN NULL;
  END IF;

  SELECT pg_catalog.count(*) AS lines, COALESCE(pg_catalog.sum(l.amount), 0) AS minor INTO v_all
    FROM public.posted_gift_lines AS l
   WHERE l.tenant_id = p_tenant_id AND l.legal_entity_id = v_opening.legal_entity_id
     AND l.currency = v_opening.currency;
  SELECT COALESCE(pg_catalog.sum((d.value ->> 'facts')::BIGINT), 0) AS lines,
         COALESCE(pg_catalog.sum((d.value ->> 'amountMinor')::BIGINT), 0) AS minor INTO v_before
    FROM pg_catalog.jsonb_array_elements(v_opening.content::JSONB -> 'dispositions') AS d
   WHERE d.value ->> 'family' = 'gift_lines';

  SELECT COALESCE(pg_catalog.jsonb_agg(c.code ORDER BY c.place), '[]'::JSONB) INTO v_causes
    FROM (VALUES
      (1, 'gift_failed', v_failures > 0),
      (2, 'account_differs', v_accounts_differ > 0),
      (3, 'lines_differ', v_lines_differ > 0),
      (4, 'totals_differ', v_gifts_minor <> v_counted_minor + v_left_out_minor + v_failed_minor),
      (5, 'coverage_differs', (v_all.lines, v_all.minor)
         <> (v_before.lines + v_since, v_before.minor + v_since_minor))
    ) AS c(place, code, held)
   WHERE c.held;

  RETURN pg_catalog.jsonb_build_object(
    'contract', 'field_account_opening_shadow@1',
    'tenantId', p_tenant_id,
    'legalEntityId', v_opening.legal_entity_id,
    'currency', v_opening.currency,
    'manifestId', v_opening.id,
    'manifestSha256', v_opening.manifest_sha256,
    'pins', v_shadow.pins,
    'comparedAt', pg_catalog.to_char(p_compared_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'outcome', CASE WHEN v_causes = '[]' THEN 'matches' ELSE 'differs' END,
    'causes', v_causes,
    'coverage', pg_catalog.jsonb_build_object(
      'lines', v_all.lines, 'linesBefore', v_before.lines, 'linesSince', v_since,
      'minor', v_all.minor::TEXT, 'beforeMinor', v_before.minor::TEXT, 'sinceMinor', v_since_minor::TEXT),
    'gifts', pg_catalog.jsonb_build_object('compared', v_gifts, 'failed', v_failures),
    'lines', pg_catalog.jsonb_build_object(
      'worked', v_lines, 'differing', v_lines_differ, 'sha256', v_lines_sha256),
    'control', pg_catalog.jsonb_build_object(
      'giftsMinor', v_gifts_minor::TEXT, 'countedMinor', v_counted_minor::TEXT,
      'leftOutMinor', v_left_out_minor::TEXT, 'failedMinor', v_failed_minor::TEXT),
    'failed', v_failed,
    'accounts', v_accounts,
    'leftOut', v_left_out,
    'late', v_late
  )::TEXT;
END;
$$;
ALTER FUNCTION private.field_account_opening_shadow_proof(UUID, UUID, TIMESTAMPTZ) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_account_opening_shadow_proof(UUID, UUID, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.field_account_opening_shadow_proof(UUID, UUID, TIMESTAMPTZ) TO tenant_guard;

CREATE FUNCTION private.field_account_opening_shadow_since(p_tenant_id UUID, p_shadow_id UUID)
RETURNS BIGINT LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF p_tenant_id IS NULL OR p_tenant_id::TEXT IS DISTINCT FROM
     pg_catalog.current_setting('app.current_tenant_id', TRUE) THEN
    RAISE EXCEPTION 'field_account_opening_shadow_since: another organization is entered'
      USING ERRCODE = '42501';
  END IF;

  RETURN (SELECT pg_catalog.count(*)
            FROM private.field_account_opening_shadow_stale(p_tenant_id, p_shadow_id, NULL));
END;
$$;
ALTER FUNCTION private.field_account_opening_shadow_since(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_account_opening_shadow_since(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.field_account_opening_shadow_since(UUID, UUID) TO tenant_guard;

-- For the readiness review (#1220) and the start (#1221). It can only object: empty
-- says that this comparison still stands, never that anything may start. Both also ask
-- private.field_account_opening_manifest_faults, which speaks for the opening itself.
-- An environment or an assessment that nobody had recorded equals itself today too, so
-- it counts as changed only here: such a database can still compare.
CREATE FUNCTION private.field_account_opening_shadow_faults(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT, p_shadow_id UUID, p_result_sha256 TEXT
)
RETURNS TEXT[] LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_sealed private.field_account_opening_shadow_results;
  v_pins JSONB;
BEGIN
  IF p_tenant_id IS NULL OR p_tenant_id::TEXT IS DISTINCT FROM
     pg_catalog.current_setting('app.current_tenant_id', TRUE) THEN
    RAISE EXCEPTION 'field_account_opening_shadow_faults: another organization is entered'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_sealed FROM private.field_account_opening_shadow_results AS r
   WHERE r.tenant_id = p_tenant_id AND r.legal_entity_id = p_legal_entity_id AND r.currency = p_currency
     AND r.shadow_id = p_shadow_id AND r.result_sha256 = p_result_sha256;
  IF NOT FOUND THEN
    RETURN ARRAY['shadow_not_current'];
  END IF;

  v_pins := v_sealed.content::JSONB -> 'pins';

  RETURN ARRAY(
    SELECT c.code
      FROM (
        SELECT 0 AS place, 'shadow_differs' AS code WHERE v_sealed.outcome = 'differs'
        UNION ALL
        SELECT a.place, a.code
          FROM pg_catalog.unnest(private.field_account_opening_shadow_changes(p_tenant_id, p_shadow_id))
            WITH ORDINALITY AS a(code, place)
        UNION ALL
        SELECT 10, 'rules_changed' WHERE v_pins ->> 'assessmentPolicyId' IS NULL
        UNION ALL
        SELECT 11, 'environment_changed' WHERE v_pins ->> 'environment' IS NULL
      ) AS c
     GROUP BY c.code
     ORDER BY pg_catalog.min(c.place));
END;
$$;
ALTER FUNCTION private.field_account_opening_shadow_faults(UUID, UUID, TEXT, UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_account_opening_shadow_faults(UUID, UUID, TEXT, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.field_account_opening_shadow_faults(UUID, UUID, TEXT, UUID, TEXT)
  TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.start_field_account_opening_shadow(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT, p_manifest_id UUID,
  p_expected_version BIGINT, p_command_id UUID, p_correlation_id UUID
)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_version BIGINT;
  v_prior private.field_account_opening_shadows;
  v_opening private.field_account_opening_manifests;
  v_causes TEXT[];
  v_saved private.field_account_opening_shadows;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'field_accounts.prepare_opening');
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;
  IF (p_currency ~ '^[a-z]{3}$' AND p_expected_version BETWEEN 0 AND 9007199254740990
      AND pg_catalog.num_nonnulls(p_manifest_id, p_command_id, p_correlation_id) = 3) IS NOT TRUE THEN
    RAISE EXCEPTION 'field_account_opening_shadow_invalid' USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'field_accounts.prepare_opening');
  PERFORM 1 FROM authz.assignment_legal_entity_grants AS g
   WHERE g.tenant_id = v_ctx.tenant_id AND g.assignment_id = v_ctx.assignment_id
     AND g.withdrawn_at IS NULL ORDER BY g.id FOR SHARE;
  IF (p_legal_entity_id = ANY (authz.assignment_legal_entities(v_ctx.assignment_id))) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'field_account_opening_shadow:' || v_ctx.tenant_id::TEXT || ':' || p_legal_entity_id::TEXT
      || ':' || p_currency, 0));

  SELECT COALESCE(pg_catalog.max(s.version), 0) INTO v_version
    FROM private.field_account_opening_shadows AS s
   WHERE s.tenant_id = v_ctx.tenant_id AND s.legal_entity_id = p_legal_entity_id AND s.currency = p_currency;
  SELECT * INTO v_prior FROM private.field_account_opening_shadows AS s
   WHERE s.tenant_id = v_ctx.tenant_id AND s.command_id = p_command_id;
  IF FOUND THEN
    IF (v_prior.started_by, v_prior.started_by_assignment_id, v_prior.legal_entity_id, v_prior.currency)
       IS DISTINCT FROM (v_ctx.actor_id, v_ctx.assignment_id, p_legal_entity_id, p_currency) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
    ELSIF (v_prior.version, v_prior.manifest_id) IS DISTINCT FROM (p_expected_version + 1, p_manifest_id) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay', 'shadowId', v_prior.id, 'version', v_prior.version,
      'superseded', v_version > v_prior.version);
  END IF;

  SELECT * INTO v_opening FROM private.field_account_opening_manifests AS m
   WHERE m.tenant_id = v_ctx.tenant_id AND m.legal_entity_id = p_legal_entity_id AND m.currency = p_currency
   ORDER BY m.version DESC LIMIT 1;
  IF (v_version = p_expected_version AND v_opening.id = p_manifest_id AND v_opening.state = 'prepared')
     IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END IF;
  v_causes := private.field_account_opening_manifest_faults(
    v_ctx.tenant_id, p_legal_entity_id, p_currency, v_opening.id, v_opening.manifest_sha256);
  IF v_causes <> '{}' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'blocked', 'causes', v_causes);
  END IF;

  INSERT INTO private.field_account_opening_shadows (
    tenant_id, legal_entity_id, currency, version, manifest_id, pins, gifts_expected,
    started_at, started_by, started_by_assignment_id, command_id
  ) VALUES (
    v_ctx.tenant_id, p_legal_entity_id, p_currency, p_expected_version + 1, p_manifest_id,
    private.field_account_opening_shadow_pins(v_ctx.tenant_id, p_legal_entity_id),
    private.field_account_opening_shadow_expected(v_ctx.tenant_id, p_manifest_id),
    pg_catalog.clock_timestamp(), v_ctx.actor_id, v_ctx.assignment_id, p_command_id
  ) ON CONFLICT ON CONSTRAINT field_account_opening_shadows_command_key DO NOTHING
  RETURNING * INTO v_saved;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  DELETE FROM private.field_account_opening_shadow_lines AS w
   USING private.field_account_opening_shadows AS s
   WHERE s.tenant_id = v_ctx.tenant_id AND s.legal_entity_id = p_legal_entity_id AND s.currency = p_currency
     AND w.tenant_id = s.tenant_id AND w.shadow_id = s.id;
  DELETE FROM private.field_account_opening_shadow_gifts AS w
   USING private.field_account_opening_shadows AS s
   WHERE s.tenant_id = v_ctx.tenant_id AND s.legal_entity_id = p_legal_entity_id AND s.currency = p_currency
     AND w.tenant_id = s.tenant_id AND w.shadow_id = s.id;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (v_ctx.tenant_id, v_ctx.actor_id, 'field_account_opening_shadow_started', 'legal_entity',
          p_legal_entity_id::TEXT, pg_catalog.jsonb_build_object(
            'assignment_id', v_ctx.assignment_id, 'command_id', p_command_id,
            'correlation_id', p_correlation_id, 'currency', p_currency,
            'version', v_saved.version, 'shadow_id', v_saved.id, 'manifest_id', v_saved.manifest_id));

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied', 'shadowId', v_saved.id, 'version', v_saved.version, 'superseded', FALSE);
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.start_field_account_opening_shadow(
  UUID, UUID, TEXT, UUID, BIGINT, UUID, UUID
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.start_field_account_opening_shadow(
  UUID, UUID, TEXT, UUID, BIGINT, UUID, UUID
) TO authenticated;

CREATE FUNCTION tenant_guard.continue_field_account_opening_shadow(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT, p_shadow_id UUID, p_correlation_id UUID
)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_shadow private.field_account_opening_shadows;
  v_causes TEXT[];
  v_batch JSONB;
  v_done BIGINT;
  v_compared_at TIMESTAMPTZ;
  v_content TEXT;
  v_sealed private.field_account_opening_shadow_results;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'field_accounts.prepare_opening');
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;
  IF (p_currency ~ '^[a-z]{3}$' AND pg_catalog.num_nonnulls(p_shadow_id, p_correlation_id) = 2) IS NOT TRUE THEN
    RAISE EXCEPTION 'field_account_opening_shadow_invalid' USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'field_accounts.prepare_opening');
  PERFORM 1 FROM authz.assignment_legal_entity_grants AS g
   WHERE g.tenant_id = v_ctx.tenant_id AND g.assignment_id = v_ctx.assignment_id
     AND g.withdrawn_at IS NULL ORDER BY g.id FOR SHARE;
  IF (p_legal_entity_id = ANY (authz.assignment_legal_entities(v_ctx.assignment_id))) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  SELECT * INTO v_shadow FROM private.field_account_opening_shadows AS s
   WHERE s.tenant_id = v_ctx.tenant_id AND s.legal_entity_id = p_legal_entity_id
     AND s.currency = p_currency AND s.id = p_shadow_id;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  <<work>>
  BEGIN
    -- Someone else is at it. This call says how far they are and doesn't wait.
    EXIT work WHEN NOT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended(
      'field_account_opening_shadow:' || v_ctx.tenant_id::TEXT || ':' || p_legal_entity_id::TEXT
        || ':' || p_currency, 0));

    PERFORM 1 FROM private.field_account_opening_shadow_results AS r
     WHERE r.tenant_id = v_ctx.tenant_id AND r.shadow_id = v_shadow.id;
    IF FOUND THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'finished');
    END IF;
    v_causes := private.field_account_opening_shadow_changes(v_ctx.tenant_id, v_shadow.id);
    IF v_causes <> '{}' THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'out_of_date', 'causes', v_causes);
    END IF;

    v_batch := private.field_account_opening_shadow_batch(v_ctx.tenant_id, v_shadow.id);
    DELETE FROM private.field_account_opening_shadow_lines AS w
     USING pg_catalog.jsonb_to_recordset(v_batch) AS g(posted_gift_id UUID)
     WHERE w.tenant_id = v_ctx.tenant_id AND w.shadow_id = v_shadow.id AND w.posted_gift_id = g.posted_gift_id;
    DELETE FROM private.field_account_opening_shadow_gifts AS w
     USING pg_catalog.jsonb_to_recordset(v_batch) AS g(posted_gift_id UUID)
     WHERE w.tenant_id = v_ctx.tenant_id AND w.shadow_id = v_shadow.id AND w.posted_gift_id = g.posted_gift_id;
    INSERT INTO private.field_account_opening_shadow_gifts (
      tenant_id, legal_entity_id, currency, shadow_id, posted_gift_id, posted_at, revision, failure
    )
    SELECT v_shadow.tenant_id, v_shadow.legal_entity_id, v_shadow.currency, v_shadow.id,
           g.posted_gift_id, g.posted_at, g.revision, g.failure
      FROM pg_catalog.jsonb_to_recordset(v_batch) AS g(
        posted_gift_id UUID, posted_at TIMESTAMPTZ, revision BIGINT, failure TEXT);
    INSERT INTO private.field_account_opening_shadow_lines (
      tenant_id, legal_entity_id, currency, shadow_id, posted_gift_id, posted_gift_line_id,
      field_account_id, reason, fund_id, amount_minor
    )
    SELECT v_shadow.tenant_id, v_shadow.legal_entity_id, v_shadow.currency, v_shadow.id,
           g.posted_gift_id, p.posted_gift_line_id, p.field_account_id, p.reason, p.fund_id, p.amount_minor
      FROM pg_catalog.jsonb_to_recordset(v_batch) AS g(posted_gift_id UUID, places JSONB)
     CROSS JOIN LATERAL pg_catalog.jsonb_to_recordset(g.places) AS p(
       posted_gift_line_id UUID, field_account_id UUID, reason TEXT, fund_id UUID, amount_minor BIGINT);
    -- The comparison reads the whole cohort at once, so it gets a call of its own.
    EXIT work WHEN v_batch <> '[]';

    v_compared_at := pg_catalog.clock_timestamp();
    v_content := private.field_account_opening_shadow_proof(v_ctx.tenant_id, v_shadow.id, v_compared_at);
    EXIT work WHEN v_content IS NULL;

    -- Asked again after the comparison. So nothing changed while it ran.
    v_causes := private.field_account_opening_shadow_changes(v_ctx.tenant_id, v_shadow.id);
    IF v_causes = '{}' THEN
      v_causes := private.field_account_opening_manifest_faults(
        v_ctx.tenant_id, p_legal_entity_id, p_currency, v_shadow.manifest_id,
        v_content::JSONB ->> 'manifestSha256');
    END IF;
    IF v_causes <> '{}' THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'out_of_date', 'causes', v_causes);
    END IF;

    -- The text says which gift line counts for which account, and its digest is given
    -- out. So it holds a random value that nobody is given: the digest confirms no guess.
    v_content := (v_content::JSONB || pg_catalog.jsonb_build_object(
      'contentSeal', pg_catalog.gen_random_uuid()))::TEXT;
    INSERT INTO private.field_account_opening_shadow_results (
      tenant_id, legal_entity_id, currency, shadow_id, outcome, content, result_sha256,
      sealed_at, sealed_by, sealed_by_assignment_id
    ) VALUES (
      v_shadow.tenant_id, v_shadow.legal_entity_id, v_shadow.currency, v_shadow.id,
      v_content::JSONB ->> 'outcome', v_content,
      pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_content, 'UTF8')), 'hex'),
      pg_catalog.clock_timestamp(), v_ctx.actor_id, v_ctx.assignment_id
    ) RETURNING * INTO v_sealed;

    INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
    VALUES (v_ctx.tenant_id, v_ctx.actor_id, 'field_account_opening_shadow_sealed', 'legal_entity',
            p_legal_entity_id::TEXT, pg_catalog.jsonb_build_object(
              'assignment_id', v_ctx.assignment_id, 'correlation_id', p_correlation_id,
              'currency', p_currency, 'version', v_shadow.version, 'shadow_id', v_shadow.id,
              'manifest_id', v_shadow.manifest_id, 'comparison', v_sealed.outcome,
              'result_sha256', v_sealed.result_sha256));

    RETURN pg_catalog.jsonb_build_object('outcome', 'finished');
  END;

  SELECT pg_catalog.count(*) INTO v_done
    FROM private.field_account_opening_shadow_gifts AS w
   WHERE w.tenant_id = v_ctx.tenant_id AND w.shadow_id = v_shadow.id;
  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'working', 'giftsDone', v_done, 'giftsExpected', GREATEST(v_shadow.gifts_expected, v_done));
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.continue_field_account_opening_shadow(UUID, UUID, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.continue_field_account_opening_shadow(UUID, UUID, TEXT, UUID, UUID)
  TO authenticated;

CREATE FUNCTION tenant_guard.read_field_account_opening_shadow(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT, p_after_id UUID
)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_opening private.field_account_opening_manifests;
  v_shadow private.field_account_opening_shadows;
  v_compared private.field_account_opening_manifests;
  v_sealed private.field_account_opening_shadow_results;
  v_changes TEXT[];
  v_content JSONB;
  v_done BIGINT;
  v_failed JSONB;
  v_accounts JSONB;
  v_left_out JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'field_accounts.prepare_opening');
  IF (p_currency ~ '^[a-z]{3}$') IS NOT TRUE THEN
    RAISE EXCEPTION 'field_account_opening_shadow_invalid' USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'field_accounts.prepare_opening');
  PERFORM 1 FROM authz.assignment_legal_entity_grants AS g
   WHERE g.tenant_id = v_ctx.tenant_id AND g.assignment_id = v_ctx.assignment_id
     AND g.withdrawn_at IS NULL ORDER BY g.id FOR SHARE;
  IF (p_legal_entity_id = ANY (authz.assignment_legal_entities(v_ctx.assignment_id))) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  SELECT * INTO v_opening FROM private.field_account_opening_manifests AS m
   WHERE m.tenant_id = v_ctx.tenant_id AND m.legal_entity_id = p_legal_entity_id AND m.currency = p_currency
   ORDER BY m.version DESC LIMIT 1;
  SELECT * INTO v_shadow FROM private.field_account_opening_shadows AS s
   WHERE s.tenant_id = v_ctx.tenant_id AND s.legal_entity_id = p_legal_entity_id AND s.currency = p_currency
   ORDER BY s.version DESC LIMIT 1;
  SELECT * INTO v_compared FROM private.field_account_opening_manifests AS m
   WHERE m.tenant_id = v_ctx.tenant_id AND m.id = v_shadow.manifest_id;
  -- The same two questions, in the same order, as before a result is sealed.
  IF v_shadow.id IS NOT NULL THEN
    v_changes := private.field_account_opening_shadow_changes(v_ctx.tenant_id, v_shadow.id);
    IF v_changes = '{}' THEN
      v_changes := private.field_account_opening_manifest_faults(
        v_ctx.tenant_id, p_legal_entity_id, p_currency, v_compared.id, v_compared.manifest_sha256);
    END IF;
  END IF;
  SELECT pg_catalog.count(*) INTO v_done FROM private.field_account_opening_shadow_gifts AS w
   WHERE w.tenant_id = v_ctx.tenant_id AND w.shadow_id = v_shadow.id;
  SELECT * INTO v_sealed FROM private.field_account_opening_shadow_results AS r
   WHERE r.tenant_id = v_ctx.tenant_id AND r.shadow_id = v_shadow.id;

  IF FOUND THEN
    v_content := v_sealed.content::JSONB;

    SELECT COALESCE(pg_catalog.jsonb_agg(e.value || pg_catalog.jsonb_build_object(
             'contributionId', g.donation_id,
             'giftDate', pg_catalog.to_char(g.gift_date, 'YYYY-MM-DD')) ORDER BY e.ordinality), '[]'::JSONB)
      INTO v_failed
      FROM pg_catalog.jsonb_array_elements(v_content -> 'failed') WITH ORDINALITY AS e
      JOIN public.posted_gifts AS g ON g.tenant_id = v_ctx.tenant_id AND g.id = (e.value ->> 'giftId')::UUID;

    WITH listed AS (
      SELECT d.*, pg_catalog.row_number() OVER (ORDER BY d.differs DESC, pg_catalog.lower(d.label), d.id) AS place
        FROM (
          SELECT a.id, s.label, e.value AS figures,
                 (e.value ->> 'countedMinor', e.value ->> 'notPlacedMinor') <> (e.value ->> 'givingMinor', '0') AS differs
            FROM pg_catalog.jsonb_array_elements(v_content -> 'accounts') AS e
            JOIN private.field_accounts AS a
              ON a.tenant_id = v_ctx.tenant_id AND a.id = (e.value ->> 'fieldAccountId')::UUID
            JOIN private.field_support_assignments AS s
              ON s.tenant_id = a.tenant_id AND s.id = a.support_assignment_id
        ) AS d
    ), page AS (
      SELECT * FROM listed AS l
       WHERE l.place > COALESCE((SELECT c.place FROM listed AS c WHERE c.id = p_after_id), 0)
       ORDER BY l.place LIMIT 50
    )
    SELECT pg_catalog.jsonb_build_object(
             'accountCount', (SELECT pg_catalog.count(*) FROM listed),
             'accountsDiffering', (SELECT pg_catalog.count(*) FROM listed AS l WHERE l.differs),
             'accounts', COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'id', p.id, 'name', p.label, 'openingMinor', p.figures ->> 'openingMinor',
               'countedMinor', p.figures ->> 'countedMinor', 'givingMinor', p.figures ->> 'givingMinor',
               'notPlacedMinor', p.figures ->> 'notPlacedMinor')
               ORDER BY p.place), '[]'::JSONB),
             'hasMoreAccounts', COALESCE(pg_catalog.max(p.place) < (SELECT pg_catalog.count(*) FROM listed), FALSE))
      INTO v_accounts
      FROM page AS p;

    -- A worker's fund can carry a protected name, and its gifts say whose it is. So
    -- those funds are only counted.
    WITH funds AS (
      SELECT d.reason, d.lines, d."amountMinor" AS minor, f.id, f.name,
             d."fundId" IS NOT NULL AND f.id IS NULL AS of_worker,
             pg_catalog.row_number() OVER (
               PARTITION BY d.reason, f.id IS NULL ORDER BY pg_catalog.abs(d."amountMinor") DESC, f.id
             ) AS place
        FROM pg_catalog.jsonb_to_recordset(v_content -> 'leftOut') AS d(
          reason TEXT, "fundId" UUID, lines BIGINT, "amountMinor" NUMERIC)
        LEFT JOIN public.funds AS f
          ON f.tenant_id = v_ctx.tenant_id AND f.id = d."fundId" AND f.missionary_id IS NULL
    )
    SELECT COALESCE(pg_catalog.jsonb_agg(r.answer ORDER BY r.reason COLLATE "C"), '[]'::JSONB) INTO v_left_out
      FROM (
        SELECT f.reason, pg_catalog.jsonb_build_object(
                 'reason', f.reason, 'lines', pg_catalog.sum(f.lines),
                 'amountMinor', pg_catalog.sum(f.minor)::TEXT, 'fundCount', pg_catalog.count(f.id),
                 'workerFundCount', pg_catalog.count(*) FILTER (WHERE f.of_worker),
                 'funds', COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                   'id', f.id, 'name', f.name, 'lines', f.lines, 'amountMinor', f.minor::TEXT) ORDER BY f.place)
                   FILTER (WHERE f.id IS NOT NULL AND f.place <= 10), '[]'::JSONB)) AS answer
          FROM funds AS f
         GROUP BY f.reason
      ) AS r;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'opening', CASE WHEN v_opening.state = 'prepared' THEN pg_catalog.jsonb_build_object(
      'manifestId', v_opening.id, 'version', v_opening.version,
      'throughDate', pg_catalog.to_char(v_opening.through_date, 'YYYY-MM-DD'),
      'timeZone', v_opening.time_zone, 'preparedAt', v_opening.recorded_at) END,
    'shadow', CASE WHEN v_shadow.id IS NOT NULL THEN pg_catalog.jsonb_build_object(
      'id', v_shadow.id, 'version', v_shadow.version, 'startedAt', v_shadow.started_at,
      'opening', pg_catalog.jsonb_build_object(
        'version', v_compared.version, 'timeZone', v_compared.time_zone,
        'throughDate', pg_catalog.to_char(v_compared.through_date, 'YYYY-MM-DD')),
      'giftsExpected', GREATEST(v_shadow.gifts_expected, v_done), 'giftsDone', v_done,
      'changes', v_changes,
      'result', CASE WHEN v_sealed.shadow_id IS NOT NULL THEN v_accounts || pg_catalog.jsonb_build_object(
        'outcome', v_sealed.outcome, 'resultSha256', v_sealed.result_sha256,
        'comparedAt', v_content ->> 'comparedAt', 'causes', v_content -> 'causes',
        'coverage', pg_catalog.jsonb_build_object(
          'linesBefore', v_content #> '{coverage,linesBefore}', 'linesSince', v_content #> '{coverage,linesSince}'),
        'gifts', (v_content -> 'gifts') || pg_catalog.jsonb_build_object(
          'since', private.field_account_opening_shadow_since(v_ctx.tenant_id, v_shadow.id)),
        'control', v_content -> 'control', 'failed', v_failed, 'leftOut', v_left_out,
        'late', v_content -> 'late',
        'pins', (v_content -> 'pins') - 'assessmentPolicyId') END) END);
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.read_field_account_opening_shadow(UUID, UUID, TEXT, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_field_account_opening_shadow(UUID, UUID, TEXT, UUID) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

-- Each of these goes through every gift since the opening, so each sets its own
-- statement_timeout. PostgREST applies it in place of the 8 s of authenticated.
CREATE FUNCTION public.start_field_account_opening_shadow(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT, p_manifest_id UUID,
  p_expected_version BIGINT, p_command_id UUID, p_correlation_id UUID
)
RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' SET statement_timeout = '60s'
AS $$
  SELECT tenant_guard.start_field_account_opening_shadow(
    p_tenant_id, p_legal_entity_id, p_currency, p_manifest_id, p_expected_version, p_command_id, p_correlation_id);
$$;
ALTER FUNCTION public.start_field_account_opening_shadow(UUID, UUID, TEXT, UUID, BIGINT, UUID, UUID)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION public.start_field_account_opening_shadow(UUID, UUID, TEXT, UUID, BIGINT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.start_field_account_opening_shadow(UUID, UUID, TEXT, UUID, BIGINT, UUID, UUID)
  TO authenticated;

CREATE FUNCTION public.continue_field_account_opening_shadow(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT, p_shadow_id UUID, p_correlation_id UUID
)
RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' SET statement_timeout = '60s'
AS $$
  SELECT tenant_guard.continue_field_account_opening_shadow(
    p_tenant_id, p_legal_entity_id, p_currency, p_shadow_id, p_correlation_id);
$$;
ALTER FUNCTION public.continue_field_account_opening_shadow(UUID, UUID, TEXT, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.continue_field_account_opening_shadow(UUID, UUID, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.continue_field_account_opening_shadow(UUID, UUID, TEXT, UUID, UUID)
  TO authenticated;

CREATE FUNCTION public.read_field_account_opening_shadow(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT, p_after_id UUID
)
RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' SET statement_timeout = '60s'
AS $$
  SELECT tenant_guard.read_field_account_opening_shadow(p_tenant_id, p_legal_entity_id, p_currency, p_after_id);
$$;
ALTER FUNCTION public.read_field_account_opening_shadow(UUID, UUID, TEXT, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_field_account_opening_shadow(UUID, UUID, TEXT, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_field_account_opening_shadow(UUID, UUID, TEXT, UUID) TO authenticated;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
