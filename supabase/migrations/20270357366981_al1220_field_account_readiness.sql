-- AL-1220. A prospective review of one whole first opening from zero. Its two
-- immutable, content-addressed inputs travel with it: the platform's observed
-- generation and the organization's adoption plan. No readiness flag.
-- The two private objections functions are for AL-1221 inside D17's fence.
-- Recovery. A second run stops at CREATE TABLE (42P07) and changes nothing.
-- SELECT EXISTS (SELECT 1 FROM private.field_records_purposes WHERE purpose = 'readiness_review');
-- Down: rollback_20270357366981_al1220_field_account_readiness.sql before use.
-- Grants: docs/security/function-execute-grants/al-1220-readiness.md.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE private.field_account_readiness_manifests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  currency TEXT NOT NULL REFERENCES public.currency_metadata(code) ON DELETE RESTRICT,
  version BIGINT NOT NULL CHECK (version BETWEEN 1 AND 9007199254740991),
  manifest_id UUID NOT NULL,
  manifest_sha256 TEXT NOT NULL,
  shadow_id UUID NOT NULL,
  result_sha256 TEXT NOT NULL,
  proof_class TEXT NOT NULL CHECK (proof_class IN ('synthetic', 'shared_unverified', 'production_unverified')),
  content TEXT NOT NULL,
  readiness_sha256 TEXT NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  recorded_by UUID NOT NULL,
  recorded_by_assignment_id UUID NOT NULL,
  command_id UUID NOT NULL,
  UNIQUE (tenant_id, legal_entity_id, currency, id),
  UNIQUE (tenant_id, legal_entity_id, currency, version),
  UNIQUE (tenant_id, command_id),
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES public.legal_entities(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, recorded_by_assignment_id) REFERENCES authz.memberships(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, legal_entity_id, currency, manifest_id)
    REFERENCES private.field_account_opening_manifests(tenant_id, legal_entity_id, currency, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, legal_entity_id, currency, shadow_id)
    REFERENCES private.field_account_opening_shadows(tenant_id, legal_entity_id, currency, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, shadow_id)
    REFERENCES private.field_account_opening_shadow_results(tenant_id, shadow_id) ON DELETE RESTRICT,
  CHECK (readiness_sha256 = encode(sha256(convert_to(content, 'UTF8')), 'hex')),
  CHECK ((content::JSONB @> jsonb_build_object(
    'contract', 'field_account_readiness@1', 'version', version, 'commandId', command_id,
    'evidence', jsonb_build_object(
      'tenantId', tenant_id, 'legalEntityId', legal_entity_id, 'currency', currency,
      'actorId', recorded_by, 'assignmentId', recorded_by_assignment_id, 'proofClass', proof_class,
      'manifestId', manifest_id, 'manifestSha256', manifest_sha256,
      'shadowId', shadow_id, 'resultSha256', result_sha256))) IS TRUE)
);

ALTER TABLE private.field_account_readiness_manifests OWNER TO postgres;
ALTER TABLE private.field_account_readiness_manifests ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.field_account_readiness_manifests FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.field_account_readiness_manifests
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.field_account_readiness_manifests TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.field_account_readiness_manifests
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER field_account_readiness_no_mutate BEFORE UPDATE OR DELETE
  ON private.field_account_readiness_manifests
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.field_account_readiness_manifests ENABLE ALWAYS TRIGGER field_account_readiness_no_mutate;
CREATE TRIGGER field_account_readiness_no_truncate BEFORE TRUNCATE
  ON private.field_account_readiness_manifests
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.field_account_readiness_manifests ENABLE ALWAYS TRIGGER field_account_readiness_no_truncate;

INSERT INTO private.field_records_purposes (purpose, family, starts_from, read_capability, tables, refers_to)
VALUES ('readiness_review', 'decisions', 'replaced', 'field_accounts.prepare_opening',
        ARRAY['private.field_account_readiness_manifests'], ARRAY['activity_log', 'gifts']);

CREATE FUNCTION private.field_records_of_readiness_review(p_tenant_id UUID, p_legal_entity_id UUID)
RETURNS SETOF private.field_record LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = '' SET enable_nestloop = off
AS $$
  SELECT r.currency || ':' || r.version, r.recorded_at,
         pg_catalog.lead(r.recorded_at) OVER (PARTITION BY r.currency ORDER BY r.version),
         EXISTS (SELECT 1 FROM private.field_accounts_started_at(p_tenant_id, p_legal_entity_id, r.currency) AS b
                  WHERE b.started_at IS NOT NULL),
         NULL::TEXT,
         ARRAY(SELECT a.support_assignment_id
                 FROM private.field_account_opening_manifest_positions AS p
                 JOIN private.field_accounts AS a ON a.tenant_id = p.tenant_id AND a.id = p.field_account_id
                WHERE p.tenant_id = r.tenant_id AND p.manifest_id = r.manifest_id),
         '{}'::UUID[], r.version, r.currency, NULL::TEXT
    FROM private.field_account_readiness_manifests AS r
   WHERE r.tenant_id = p_tenant_id AND r.legal_entity_id = p_legal_entity_id;
$$;

-- A fingerprint of the installed financial and review code, not a claim that
-- the deployed application or its release evidence has been independently proved.
CREATE FUNCTION private.field_account_release_generation()
RETURNS JSONB LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  WITH relations AS (
    SELECT c.oid, c.relname, c.relrowsecurity, c.relforcerowsecurity
      FROM pg_catalog.pg_class AS c
     WHERE c.relnamespace = 'private'::REGNAMESPACE AND c.relkind = 'r'
       AND c.relname ~ '^field_(account|support|record)'
  ), definitions AS (
    SELECT pg_catalog.jsonb_build_array(r.relname, r.relrowsecurity, r.relforcerowsecurity,
             a.attnum, a.attname, a.atttypid::REGTYPE::TEXT, a.atttypmod, a.attnotnull)::TEXT AS body
      FROM relations AS r JOIN pg_catalog.pg_attribute AS a ON a.attrelid = r.oid
     WHERE a.attnum > 0 AND NOT a.attisdropped
    UNION ALL
    SELECT r.relname || ':' || pg_catalog.pg_get_constraintdef(c.oid)
      FROM relations AS r JOIN pg_catalog.pg_constraint AS c ON c.conrelid = r.oid
    UNION ALL
    SELECT t.tgenabled::TEXT || pg_catalog.pg_get_triggerdef(t.oid)
      FROM relations AS r JOIN pg_catalog.pg_trigger AS t ON t.tgrelid = r.oid AND NOT t.tgisinternal
  )
  SELECT pg_catalog.jsonb_build_object(
    'contract', 'field_account_release@1', 'environment', private.environment_kind(),
    'schemaSha256', (SELECT private.field_account_digest(pg_catalog.string_agg(body, E'\n' ORDER BY body COLLATE "C"))
                       FROM definitions),
    'codeSha256', (SELECT private.field_account_digest(pg_catalog.string_agg(
                       pg_catalog.pg_get_functiondef(p.oid), E'\n' ORDER BY p.oid::REGPROCEDURE::TEXT COLLATE "C"))
                     FROM pg_catalog.pg_proc AS p
                    WHERE p.pronamespace IN ('private'::REGNAMESPACE, 'tenant_guard'::REGNAMESPACE, 'public'::REGNAMESPACE)
                      AND p.prokind = 'f' AND p.proname ~ 'field_(account|support|record)'),
    'deployment', NULL, 'security', NULL, 'isolation', NULL, 'invariants', NULL, 'workload', NULL,
    'accessibility', NULL, 'observability', NULL, 'restore', NULL, 'recovery', NULL);
$$;

-- The owner checks, the cohort and the source census share one statement snapshot.
-- The digest of each gift's immutable identity and revision detects changes even
-- when the sum and the number of gifts happen to stay the same.
CREATE FUNCTION private.field_account_readiness_inputs(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT, p_actor_id UUID, p_assignment_id UUID
)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' SET timezone = 'UTC'
AS $$
DECLARE
  m private.field_account_opening_manifests;
  s private.field_account_opening_shadows;
  r private.field_account_opening_shadow_results;
  v_release JSONB := private.field_account_release_generation();
  v_epoch TEXT;
  v_cohort TEXT;
  v_readers RECORD;
  v_publication RECORD;
  v_visible BOOLEAN;
  v_accounts BIGINT;
  v_sources TEXT;
  v_policy JSONB;
  v_plan JSONB;
  v_obligations TEXT;
  v_opening TEXT[] := '{}';
  v_comparison TEXT[] := '{}';
  v_integrity TEXT[] := '{}';
  v_environment TEXT := v_release ->> 'environment';
  v_class TEXT;
BEGIN
  SELECT private.field_account_digest(pg_catalog.jsonb_build_array(
           a.id, a.updated_at, a.staff_role, a.is_tenant_admin,
           ARRAY(SELECT g.id FROM authz.assignment_legal_entity_grants AS g
                  WHERE g.tenant_id = a.tenant_id AND g.assignment_id = a.id AND g.withdrawn_at IS NULL
                    AND (g.scope = 'all_legal_entities' OR g.legal_entity_id = p_legal_entity_id)
                  ORDER BY g.id))::TEXT)
    INTO v_epoch
    FROM authz.memberships AS a JOIN public.tenants AS t ON t.id = a.tenant_id
   WHERE a.tenant_id = p_tenant_id AND a.id = p_assignment_id AND a.user_id = p_actor_id
     AND t.status = 'active' AND a.role = 'staff' AND a.is_active AND a.revoked_at IS NULL
     AND 'field_accounts.prepare_opening' = ANY (authz.assignment_capabilities(a.id))
     AND p_legal_entity_id = ANY (authz.assignment_legal_entities(a.id));

  SELECT pg_catalog.count(*), private.field_account_digest(pg_catalog.string_agg(
           a.id::TEXT || ':' || a.support_assignment_id::TEXT || ':' || a.currency_version, ',' ORDER BY a.id))
    INTO v_accounts, v_cohort
    FROM private.field_accounts AS a
   WHERE a.tenant_id = p_tenant_id AND a.legal_entity_id = p_legal_entity_id AND a.currency = p_currency;

  IF v_accounts = 0 OR v_epoch IS NULL THEN RETURN NULL; END IF;

  SELECT * INTO STRICT v_readers
    FROM private.field_support_reader_proof(p_tenant_id, p_legal_entity_id, p_currency);
  SELECT * INTO STRICT v_publication
    FROM private.field_account_publication_proof(p_tenant_id, p_legal_entity_id);
  v_visible := v_publication.profile IN ('activity_only', 'balance_and_activity');

  SELECT * INTO m FROM private.field_account_opening_manifests AS o
   WHERE o.tenant_id = p_tenant_id AND o.legal_entity_id = p_legal_entity_id AND o.currency = p_currency
   ORDER BY o.version DESC LIMIT 1;
  IF m.state IS DISTINCT FROM 'prepared' OR m.basis IS DISTINCT FROM 'no_prior_position' THEN
    v_opening := ARRAY['opening_missing'];
  ELSE
    v_opening := private.field_account_opening_manifest_faults(
      p_tenant_id, p_legal_entity_id, p_currency, m.id, m.manifest_sha256);
    SELECT * INTO s FROM private.field_account_opening_shadows AS c
     WHERE c.tenant_id = p_tenant_id AND c.legal_entity_id = p_legal_entity_id AND c.currency = p_currency
     ORDER BY c.version DESC LIMIT 1;
    SELECT * INTO r FROM private.field_account_opening_shadow_results AS result
     WHERE result.tenant_id = p_tenant_id AND result.shadow_id = s.id AND s.manifest_id = m.id;
    IF NOT FOUND THEN
      v_comparison := ARRAY['comparison_missing'];
    ELSE
      v_comparison := private.field_account_opening_shadow_faults(
        p_tenant_id, p_legal_entity_id, p_currency, r.shadow_id, r.result_sha256);
      IF r.content::JSONB ->> 'manifestSha256' IS DISTINCT FROM m.manifest_sha256 THEN
        v_comparison := v_comparison || ARRAY['manifest_differs'];
      END IF;
      IF private.field_account_opening_shadow_since(p_tenant_id, s.id) IS DISTINCT FROM 0 THEN
        v_comparison := v_comparison || ARRAY['sources_changed'];
      END IF;
      IF v_environment = r.content::JSONB #>> '{pins,environment}' THEN
        v_class := CASE v_environment WHEN 'disposable' THEN 'synthetic'
                   WHEN 'production' THEN 'production_unverified' WHEN 'shared' THEN 'shared_unverified' END;
      END IF;
    END IF;
    SELECT private.field_account_digest(COALESCE(pg_catalog.string_agg(
             g.posted_gift_id::TEXT || ':' || g.revision, ',' ORDER BY g.posted_gift_id), ''))
      INTO v_sources FROM private.field_account_gifts_since_opening(p_tenant_id, m.id, NULL, NULL, NULL) AS g;
  END IF;

  SELECT private.field_account_digest(pg_catalog.string_agg(
           o.id::TEXT || ':' || o.amount_minor, ',' ORDER BY o.id))
    INTO v_obligations FROM private.reimbursement_obligations AS o
   WHERE o.tenant_id = p_tenant_id AND o.legal_entity_id = p_legal_entity_id AND o.currency = p_currency;
  IF v_obligations IS NOT NULL THEN
    v_integrity := ARRAY['obligation_proof_missing'];
  END IF;

  IF pg_catalog.to_regprocedure('private.field_account_integrity_objections(uuid,uuid,text)') IS NOT NULL THEN
    v_integrity := v_integrity || private.field_account_integrity_objections(p_tenant_id, p_legal_entity_id, p_currency);
  END IF;

  SELECT pg_catalog.jsonb_build_object(
    'assessment', (SELECT p.id FROM private.field_account_assessment_policies AS p
                    WHERE p.tenant_id = p_tenant_id AND p.legal_entity_id = p_legal_entity_id
                    ORDER BY p.version DESC LIMIT 1),
    'cadence', (SELECT c.version FROM private.field_account_cadences AS c WHERE c.tenant_id = p_tenant_id
                 ORDER BY c.version DESC LIMIT 1),
    'firstCycle', private.field_account_cycle_cadence(p_tenant_id, m.boundary_at),
    'currencyVersion', (SELECT d.version FROM private.field_account_default_currencies AS d
                         WHERE d.tenant_id = p_tenant_id AND d.legal_entity_id = p_legal_entity_id
                         ORDER BY d.version DESC LIMIT 1),
    'mapping', (SELECT pg_catalog.count(*) FROM private.field_support_sources AS f
                 WHERE f.tenant_id = p_tenant_id AND f.legal_entity_id = p_legal_entity_id))
    INTO v_policy;

  v_plan := pg_catalog.jsonb_build_object(
    'contract', 'field_account_adoption@1', 'tenantId', p_tenant_id, 'legalEntityId', p_legal_entity_id,
    'currency', p_currency, 'cohortSha256', v_cohort, 'accounts', v_accounts,
    'boundaryAt', m.content::JSONB -> 'boundaryAt', 'throughDate', m.content::JSONB -> 'throughDate',
    'timeZone', m.time_zone, 'basis', m.basis, 'families', m.content::JSONB -> 'families',
    'optional', CASE WHEN v_visible THEN ARRAY['support_publication'] ELSE '{}'::TEXT[] END,
    'notUsed', ARRAY['expense_claim','expense_program','reimbursement_package',
      'reimbursement_payment','support_notice_choice'] ||
        CASE WHEN v_visible THEN '{}'::TEXT[] ELSE ARRAY['support_publication'] END);

  RETURN pg_catalog.jsonb_build_object(
    'readers', pg_catalog.jsonb_build_object(
      'takingPart', v_readers.taking_part, 'withAccess', v_readers.with_access,
      'nobodyCanOpen', v_readers.nobody_can_open),
    'openingFaults', v_opening, 'comparisonFaults', v_comparison, 'integrityFaults', v_integrity,
    'evidence', pg_catalog.jsonb_build_object(
      'tenantId', p_tenant_id, 'legalEntityId', p_legal_entity_id, 'currency', p_currency,
      'actorId', p_actor_id, 'assignmentId', p_assignment_id, 'authoritySha256', v_epoch,
      'publication', pg_catalog.jsonb_build_object('version', v_publication.version,
        'profile', v_publication.profile, 'effectiveAt', v_publication.effective_at),
      'publicationSha256', v_publication.proof_sha256,
      'readersSha256', v_readers.proof_sha256, 'proofClass', v_class, 'manifestId', m.id, 'manifestSha256', m.manifest_sha256,
      'shadowId', r.shadow_id, 'resultSha256', r.result_sha256, 'sourcesSha256', v_sources,
      'obligationsSha256', v_obligations, 'policy', v_policy, 'releaseGeneration', v_release,
      'releaseSha256', private.field_account_digest(v_release::TEXT), 'adoptionPlan', v_plan,
      'planSha256', private.field_account_digest(v_plan::TEXT),
      'consequencesSha256', private.field_account_digest(pg_catalog.jsonb_build_array(
        'first_start_from_zero@1', v_plan, v_policy, 'record_activity', 'independent_close',
        v_publication.proof_sha256, 'no_delivery', 'prospective_containment', 'no_rollback')::TEXT)));
END;
$$;

-- Both the staff read and D17 recompose current owner evidence. Any new field
-- that changes without a more specific explanation still invalidates the review.
CREATE FUNCTION private.field_account_readiness_review(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT, p_actor_id UUID, p_assignment_id UUID
)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' SET timezone = 'UTC'
AS $$
DECLARE
  v_last private.field_account_readiness_manifests;
  v_inputs JSONB;
  v_old JSONB;
  v_new JSONB;
  v_changed TEXT[] := '{}';
  v_records JSONB;
  v_not_used TEXT[];
  v_rules TEXT[];
  v_missing TEXT[] := ARRAY['release_evidence_missing', 'production_shadow_missing'];
  v_faults TEXT[];
BEGIN
  IF (p_tenant_id::TEXT = pg_catalog.current_setting('app.current_tenant_id', TRUE)) IS NOT TRUE THEN
    RAISE EXCEPTION 'wrong_review_tenant' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_last FROM private.field_account_readiness_manifests AS m
   WHERE m.tenant_id = p_tenant_id AND m.legal_entity_id = p_legal_entity_id AND m.currency = p_currency
   ORDER BY m.version DESC LIMIT 1;
  v_old := v_last.content::JSONB -> 'evidence';
  v_inputs := private.field_account_readiness_inputs(
    p_tenant_id, p_legal_entity_id, p_currency, p_actor_id, p_assignment_id);
  IF v_inputs IS NULL THEN RETURN NULL; END IF;
  v_new := v_inputs -> 'evidence';
  v_not_used := ARRAY(SELECT pg_catalog.jsonb_array_elements_text(v_new #> '{adoptionPlan,notUsed}'));
  v_records := private.field_account_records_rules(p_tenant_id, p_legal_entity_id, v_not_used);
  v_new := v_new || pg_catalog.jsonb_build_object('recordsSha256', v_records -> 'rulesSha256');
  v_rules := private.field_account_records_faults(
    p_tenant_id, p_legal_entity_id, v_not_used, v_new ->> 'recordsSha256');
  IF v_old IS DISTINCT FROM v_new AND v_old IS NOT NULL THEN
    v_changed := ARRAY(
      SELECT c.code FROM (VALUES
        ('publication_changed', 'publicationSha256'),
        ('readers_changed', 'readersSha256'), ('authority_changed', 'authoritySha256'), ('generation_changed', 'releaseSha256'),
        ('plan_changed', 'planSha256'), ('policy_changed', 'policy'),
        ('manifest_not_current', 'manifestId'), ('shadow_not_current', 'shadowId'),
        ('sources_changed', 'sourcesSha256'), ('obligations_changed', 'obligationsSha256'),
        ('records_rules_changed', 'recordsSha256')
      ) AS c(code, key) WHERE v_old -> c.key IS DISTINCT FROM v_new -> c.key);
    IF v_changed = '{}' THEN v_changed := ARRAY['review_changed']; END IF;
  END IF;
  IF pg_catalog.to_regprocedure('private.field_account_integrity_objections(uuid,uuid,text)') IS NULL THEN
    v_missing := v_missing || ARRAY['integrity_evidence_missing'];
  END IF;
  v_faults := ARRAY(SELECT DISTINCT f.code
    FROM (SELECT pg_catalog.jsonb_array_elements_text(v_inputs -> 'openingFaults') AS code
          UNION ALL SELECT pg_catalog.jsonb_array_elements_text(v_inputs -> 'comparisonFaults')
          UNION ALL SELECT pg_catalog.jsonb_array_elements_text(v_inputs -> 'integrityFaults')
          UNION ALL SELECT pg_catalog.unnest(v_rules)
          UNION ALL SELECT 'readers_missing' WHERE v_new ->> 'readersSha256' IS NULL
          UNION ALL SELECT 'policy_missing' WHERE v_new #>> '{policy,assessment}' IS NULL
          UNION ALL SELECT 'environment_changed' WHERE v_new #>> '{releaseGeneration,environment}' IS NULL
          UNION ALL SELECT 'evidence_missing' WHERE v_rules IS NULL
            OR v_new ->> 'publicationSha256' IS NULL
            OR pg_catalog.jsonb_typeof(v_inputs -> 'openingFaults') IS DISTINCT FROM 'array'
            OR pg_catalog.jsonb_typeof(v_inputs -> 'comparisonFaults') IS DISTINCT FROM 'array'
            OR pg_catalog.jsonb_typeof(v_inputs -> 'integrityFaults') IS DISTINCT FROM 'array') AS f
    ORDER BY f.code);
  RETURN pg_catalog.jsonb_build_object(
    'readers', v_inputs -> 'readers', 'evidence', v_new, 'faults', v_faults, 'productionFaults', v_missing, 'changes', v_changed,
    'checkedAt', pg_catalog.clock_timestamp(), 'version', COALESCE(v_last.version, 0),
    'review', CASE WHEN v_last.id IS NOT NULL THEN pg_catalog.jsonb_build_object(
      'readinessId', v_last.id, 'readinessSha256', v_last.readiness_sha256, 'recordedAt', v_last.recorded_at,
      'proofClass', v_last.proof_class) END);
END;
$$;

CREATE FUNCTION private.field_account_review_objections(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT, p_readiness_id UUID, p_readiness_sha256 TEXT,
  p_actor_id UUID, p_assignment_id UUID, p_rehearsal BOOLEAN
)
RETURNS TEXT[] LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_current JSONB;
  v_codes JSONB;
BEGIN
  v_current := private.field_account_readiness_review(
    p_tenant_id, p_legal_entity_id, p_currency, p_actor_id, p_assignment_id);
  IF v_current IS NULL THEN RETURN ARRAY['authority_changed']; END IF;
  IF (v_current #>> '{review,readinessId}' = p_readiness_id::TEXT
      AND v_current #>> '{review,readinessSha256}' = p_readiness_sha256) IS NOT TRUE THEN
    RETURN ARRAY['review_not_current'];
  END IF;
  v_codes := (v_current -> 'faults') || (v_current -> 'changes');
  IF p_rehearsal THEN
    IF (private.environment_kind() = 'disposable'
        AND v_current #>> '{review,proofClass}' = 'synthetic'
        AND v_current #>> '{evidence,proofClass}' = 'synthetic') IS NOT TRUE THEN
      RETURN ARRAY['rehearsal_unavailable'];
    END IF;
  ELSE
    v_codes := v_codes || (v_current -> 'productionFaults');
  END IF;
  IF pg_catalog.jsonb_typeof(v_codes) IS DISTINCT FROM 'array' THEN RETURN ARRAY['evidence_missing']; END IF;
  RETURN ARRAY(SELECT DISTINCT f.code FROM pg_catalog.jsonb_array_elements_text(v_codes) AS f(code) ORDER BY f.code);
END;
$$;

CREATE FUNCTION private.field_account_readiness_faults(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT, p_readiness_id UUID,
  p_readiness_sha256 TEXT, p_actor_id UUID, p_assignment_id UUID
)
RETURNS TEXT[] LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT private.field_account_review_objections(p_tenant_id, p_legal_entity_id, p_currency,
    p_readiness_id, p_readiness_sha256, p_actor_id, p_assignment_id, FALSE);
$$;

CREATE FUNCTION private.field_account_rehearsal_faults(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT, p_readiness_id UUID,
  p_readiness_sha256 TEXT, p_actor_id UUID, p_assignment_id UUID
)
RETURNS TEXT[] LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT private.field_account_review_objections(p_tenant_id, p_legal_entity_id, p_currency,
    p_readiness_id, p_readiness_sha256, p_actor_id, p_assignment_id, TRUE);
$$;

REVOKE ALL ON FUNCTION
  private.field_records_of_readiness_review(UUID, UUID),
  private.field_account_release_generation(),
  private.field_account_readiness_inputs(UUID, UUID, TEXT, UUID, UUID),
  private.field_account_readiness_review(UUID, UUID, TEXT, UUID, UUID),
  private.field_account_review_objections(UUID, UUID, TEXT, UUID, TEXT, UUID, UUID, BOOLEAN),
  private.field_account_readiness_faults(UUID, UUID, TEXT, UUID, TEXT, UUID, UUID),
  private.field_account_rehearsal_faults(UUID, UUID, TEXT, UUID, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.field_account_readiness_review(UUID, UUID, TEXT, UUID, UUID) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.read_field_account_readiness(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT
)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_view JSONB;
  e JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'field_accounts.prepare_opening');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'field_accounts.prepare_opening');
  IF (p_legal_entity_id = ANY (authz.assignment_legal_entities(v_ctx.assignment_id))) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;
  v_view := private.field_account_readiness_review(
    p_tenant_id, p_legal_entity_id, p_currency, v_ctx.actor_id, v_ctx.assignment_id);
  IF v_view IS NULL THEN RETURN pg_catalog.jsonb_build_object('outcome', 'not_found'); END IF;
  e := v_view -> 'evidence';
  RETURN (v_view - 'evidence') || pg_catalog.jsonb_build_object(
    'outcome', 'found', 'proofClass', e -> 'proofClass',
    'manifestId', e -> 'manifestId', 'shadowId', e -> 'shadowId',
    'throughDate', e #> '{adoptionPlan,throughDate}', 'timeZone', e #> '{adoptionPlan,timeZone}',
    'boundaryAt', e #> '{adoptionPlan,boundaryAt}', 'accounts', e #> '{adoptionPlan,accounts}',
    'firstCycle', e #> '{policy,firstCycle}', 'optional', e #> '{adoptionPlan,optional}',
    'publication', e -> 'publication');
END;
$$;

CREATE FUNCTION tenant_guard.prepare_field_account_readiness(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT, p_manifest_id UUID, p_shadow_id UUID,
  p_expected_version BIGINT, p_command_id UUID, p_correlation_id UUID
)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_view JSONB;
  e JSONB;
  v_prior private.field_account_readiness_manifests;
  v_version BIGINT;
  v_content TEXT;
  v_outcome TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'field_accounts.prepare_opening');
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;
  IF (p_currency ~ '^[a-z]{3}$' AND p_expected_version BETWEEN 0 AND 9007199254740990
      AND pg_catalog.num_nonnulls(p_manifest_id, p_shadow_id, p_command_id, p_correlation_id) = 4) IS NOT TRUE THEN
    RAISE EXCEPTION 'field_account_readiness_invalid' USING ERRCODE = '22023';
  END IF;
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'field_accounts.prepare_opening');
  PERFORM 1 FROM authz.assignment_legal_entity_grants AS g
   WHERE g.tenant_id = p_tenant_id AND g.assignment_id = v_ctx.assignment_id AND g.withdrawn_at IS NULL
   ORDER BY g.id FOR SHARE;
  IF (p_legal_entity_id = ANY (authz.assignment_legal_entities(v_ctx.assignment_id))) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'field_accounts:' || p_tenant_id::TEXT || ':' || p_legal_entity_id::TEXT, 0));
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'field_account_opening_shadow:' || p_tenant_id::TEXT || ':' || p_legal_entity_id::TEXT || ':' || p_currency, 0));
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'field_account_readiness:' || p_tenant_id::TEXT || ':' || p_legal_entity_id::TEXT || ':' || p_currency, 0));

  SELECT COALESCE(pg_catalog.max(m.version), 0) INTO v_version
    FROM private.field_account_readiness_manifests AS m
   WHERE m.tenant_id = p_tenant_id AND m.legal_entity_id = p_legal_entity_id AND m.currency = p_currency;
  SELECT * INTO v_prior FROM private.field_account_readiness_manifests AS m
   WHERE m.tenant_id = p_tenant_id AND m.command_id = p_command_id;
  IF FOUND THEN
    IF (v_prior.recorded_by, v_prior.recorded_by_assignment_id, v_prior.legal_entity_id, v_prior.currency)
       IS DISTINCT FROM (v_ctx.actor_id, v_ctx.assignment_id, p_legal_entity_id, p_currency) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
    ELSIF (v_prior.version, v_prior.manifest_id, v_prior.shadow_id)
       IS DISTINCT FROM (p_expected_version + 1, p_manifest_id, p_shadow_id) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;
    v_outcome := 'exact_replay';
  ELSE
    v_outcome := 'applied';
    IF NOT EXISTS (
      SELECT 1 FROM private.field_account_opening_shadows AS s
       WHERE s.tenant_id = p_tenant_id AND s.legal_entity_id = p_legal_entity_id AND s.currency = p_currency
         AND s.id = p_shadow_id AND s.manifest_id = p_manifest_id) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
    END IF;
    v_view := private.field_account_readiness_review(
      p_tenant_id, p_legal_entity_id, p_currency, v_ctx.actor_id, v_ctx.assignment_id);
    e := v_view -> 'evidence';
    IF v_view IS NULL THEN RETURN pg_catalog.jsonb_build_object('outcome', 'not_found'); END IF;
    IF v_version <> p_expected_version OR e ->> 'manifestId' IS DISTINCT FROM p_manifest_id::TEXT
       OR e ->> 'shadowId' IS DISTINCT FROM p_shadow_id::TEXT THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
    END IF;
    IF e ->> 'proofClass' IS NULL OR EXISTS (
      SELECT 1 FROM pg_catalog.jsonb_array_elements_text(v_view -> 'faults') AS f(code)
       WHERE f.code NOT IN ('no_reviewed_schedule', 'choice_not_supported', 'schedule_review_due')) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'blocked', 'causes', v_view -> 'faults');
    END IF;
    v_content := pg_catalog.jsonb_build_object('contract', 'field_account_readiness@1',
      'version', v_version + 1, 'commandId', p_command_id, 'evidence', e)::TEXT;
    INSERT INTO private.field_account_readiness_manifests (
      tenant_id, legal_entity_id, currency, version, manifest_id, manifest_sha256, shadow_id, result_sha256,
      proof_class, content, readiness_sha256, recorded_by, recorded_by_assignment_id, command_id
    ) VALUES (
      p_tenant_id, p_legal_entity_id, p_currency, v_version + 1, p_manifest_id, e ->> 'manifestSha256',
      p_shadow_id, e ->> 'resultSha256', e ->> 'proofClass', v_content,
      pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_content, 'UTF8')), 'hex'),
      v_ctx.actor_id, v_ctx.assignment_id, p_command_id
    ) ON CONFLICT (tenant_id, command_id) DO NOTHING RETURNING * INTO v_prior;
    IF NOT FOUND THEN RETURN pg_catalog.jsonb_build_object('outcome', 'not_found'); END IF;
    INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
    VALUES (p_tenant_id, v_ctx.actor_id, 'field_account_readiness_prepared', 'legal_entity',
            p_legal_entity_id::TEXT, pg_catalog.jsonb_build_object(
              'assignment_id', v_ctx.assignment_id, 'command_id', p_command_id, 'correlation_id', p_correlation_id,
              'currency', p_currency, 'version', v_prior.version, 'readiness_id', v_prior.id));
  END IF;
  RETURN pg_catalog.jsonb_build_object('outcome', v_outcome, 'readinessId', v_prior.id,
    'readinessSha256', v_prior.readiness_sha256, 'version', v_prior.version, 'superseded', v_version > v_prior.version);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_field_account_readiness(UUID, UUID, TEXT),
  tenant_guard.prepare_field_account_readiness(UUID, UUID, TEXT, UUID, UUID, BIGINT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_field_account_readiness(UUID, UUID, TEXT),
  tenant_guard.prepare_field_account_readiness(UUID, UUID, TEXT, UUID, UUID, BIGINT, UUID, UUID) TO authenticated;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.read_field_account_readiness(p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT)
RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' SET statement_timeout = '60s'
AS $$
  SELECT tenant_guard.read_field_account_readiness(p_tenant_id, p_legal_entity_id, p_currency);
$$;
CREATE FUNCTION public.prepare_field_account_readiness(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT, p_manifest_id UUID, p_shadow_id UUID,
  p_expected_version BIGINT, p_command_id UUID, p_correlation_id UUID
)
RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' SET statement_timeout = '60s'
AS $$
  SELECT tenant_guard.prepare_field_account_readiness(p_tenant_id, p_legal_entity_id, p_currency, p_manifest_id,
    p_shadow_id, p_expected_version, p_command_id, p_correlation_id);
$$;
REVOKE ALL ON FUNCTION public.read_field_account_readiness(UUID, UUID, TEXT),
  public.prepare_field_account_readiness(UUID, UUID, TEXT, UUID, UUID, BIGINT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.read_field_account_readiness(UUID, UUID, TEXT),
  public.prepare_field_account_readiness(UUID, UUID, TEXT, UUID, UUID, BIGINT, UUID, UUID) TO authenticated;
COMMIT;
