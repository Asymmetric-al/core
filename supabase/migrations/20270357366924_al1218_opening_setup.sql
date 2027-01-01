-- AL-1218. What the page "Set up Field Accounts" reads, and two smaller changes.
--
-- 1. read_field_account_openings: each legal entity that the caller may open,
--    with its time zone, its day today, and for each currency the number of
--    Field Accounts and the newest opening. It writes nothing.
-- 2. save_field_account_opening withdraws nothing once the Field Accounts have
--    started. Its arguments, owner and grants stay.
-- 3. The review and the save go through every gift from before the first day.
--    They may take 60 seconds now. PostgREST applies it in place of the 8 s of
--    authenticated.
--
-- Recovery. A second run stops at CREATE FUNCTION (42723) and changes nothing.
-- SELECT to_regprocedure('public.read_field_account_openings(uuid)') IS NOT NULL;
-- Down: rollback_20270357366924_al1218_opening_setup.sql.
-- Grants: docs/security/function-execute-grants/al-1218-opening-manifest.md.

BEGIN;
SET LOCAL lock_timeout = '5s';
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.read_field_account_openings(p_tenant_id UUID)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_allowed UUID[];
  v_entities JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'field_accounts.prepare_opening');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'field_accounts.prepare_opening');
  PERFORM 1 FROM authz.assignment_legal_entity_grants AS g
   WHERE g.tenant_id = v_ctx.tenant_id AND g.assignment_id = v_ctx.assignment_id
     AND g.withdrawn_at IS NULL ORDER BY g.id FOR SHARE;
  v_allowed := authz.assignment_legal_entities(v_ctx.assignment_id);

  WITH newest AS (
    SELECT DISTINCT ON (m.legal_entity_id, m.currency) m.*
      FROM private.field_account_opening_manifests AS m
     WHERE m.tenant_id = v_ctx.tenant_id AND m.legal_entity_id = ANY (v_allowed)
     ORDER BY m.legal_entity_id, m.currency, m.version DESC
  ), currencies AS (
    SELECT a.legal_entity_id, a.currency, pg_catalog.count(*) AS accounts
      FROM private.field_accounts AS a
     WHERE a.tenant_id = v_ctx.tenant_id AND a.legal_entity_id = ANY (v_allowed)
     GROUP BY a.legal_entity_id, a.currency
  )
  SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'id', le.id, 'name', le.name, 'timeZone', le.time_zone,
           'today', pg_catalog.to_char(
             pg_catalog.clock_timestamp() AT TIME ZONE le.time_zone, 'YYYY-MM-DD'),
           'currencies', (
             SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'currency', c.currency, 'accounts', c.accounts,
                      'opening', CASE WHEN n.id IS NOT NULL THEN pg_catalog.jsonb_build_object(
                        'version', n.version, 'state', n.state,
                        'throughDate', pg_catalog.to_char(n.through_date, 'YYYY-MM-DD'),
                        'timeZone', n.time_zone, 'manifestSha256', n.manifest_sha256,
                        'recordedAt', n.recorded_at,
                        -- A colleague can be a protected worker too.
                        'recordedBy', CASE
                          WHEN pa.security_level NOT IN ('standard', 'sensitive')
                            THEN COALESCE(NULLIF(pg_catalog.btrim(pa.public_alias), ''), 'Name withheld')
                          ELSE COALESCE(NULLIF(private.profile_display_name(n.recorded_by),
                                               n.recorded_by::TEXT), 'Name not set')
                        END) END)
                    ORDER BY c.currency COLLATE "C"), '[]'::JSONB)
               FROM currencies AS c
               LEFT JOIN newest AS n
                 ON n.legal_entity_id = c.legal_entity_id AND n.currency = c.currency
               LEFT JOIN LATERAL (
                 SELECT party.security_level, party.public_alias
                   FROM pg_catalog.unnest(private.person_logins(n.recorded_by)) AS login(user_id)
                   JOIN public.account_links AS link ON link.tenant_id = n.tenant_id AND link.user_id = login.user_id
                   JOIN public.parties AS party ON party.tenant_id = link.tenant_id AND party.id = link.party_id
                  ORDER BY (party.security_level IN ('standard', 'sensitive')) IS TRUE, party.public_alias
                  LIMIT 1
               ) AS pa ON TRUE
              WHERE c.legal_entity_id = le.id)
         ) ORDER BY le.name, le.id)
    INTO v_entities
    FROM (
      SELECT e.id, e.tax_time_zone AS time_zone,
             COALESCE(NULLIF(pg_catalog.btrim(e.legal_name), ''), e.name) AS name
        FROM public.legal_entities AS e
       WHERE e.tenant_id = v_ctx.tenant_id AND e.id = ANY (v_allowed)
    ) AS le;

  IF v_entities IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;
  RETURN pg_catalog.jsonb_build_object('outcome', 'found', 'legalEntities', v_entities);
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.read_field_account_openings(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_field_account_openings(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION tenant_guard.save_field_account_opening(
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
  v_causes JSONB;
  v_time_zone TEXT;
  v_boundary_at TIMESTAMPTZ;
  v_content TEXT;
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

  -- Before the start an opening can be replaced or withdrawn. After it, the
  -- start stands on this manifest, so it stays the newest one.
  IF p_state = 'withdrawn' AND private.field_accounts_have_started(
    v_ctx.tenant_id, p_legal_entity_id, p_currency) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'blocked', 'causes',
      pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
        'code', 'already_started', 'facts', NULL, 'earliestOn', NULL)));
  END IF;

  IF p_state = 'prepared' THEN
    SELECT p.causes, p.time_zone, p.boundary_at, p.content
      INTO v_causes, v_time_zone, v_boundary_at, v_content
      FROM private.field_account_opening_package(
        v_ctx.tenant_id, p_legal_entity_id, p_currency, p_through_date) AS p;
    IF v_causes IS NOT NULL THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'blocked', 'causes', v_causes);
    ELSIF p_reviewed_sha256 <> pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(v_content, 'UTF8')), 'hex') THEN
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
    v_time_zone, v_boundary_at, v_content, p_reviewed_sha256,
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

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.read_field_account_openings(p_tenant_id UUID)
RETURNS JSONB LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT tenant_guard.read_field_account_openings(p_tenant_id);
$$;
ALTER FUNCTION public.read_field_account_openings(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_field_account_openings(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_field_account_openings(UUID) TO authenticated;

ALTER FUNCTION public.review_field_account_opening(UUID, UUID, TEXT, DATE)
  SET statement_timeout = '60s';
ALTER FUNCTION public.save_field_account_opening(
  UUID, UUID, TEXT, BIGINT, TEXT, DATE, TEXT, BOOLEAN, UUID, UUID
) SET statement_timeout = '60s';

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
