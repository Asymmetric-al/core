-- EXPAND-EXCEPTION: stage_accounting_connection and confirm_accounting_connection are dropped and made again with other arguments. The running release can't use either: private.outside_books_can_connect answers no, so no sign-in exists to store or confirm, and its page offers none. The dropped and re-added checks are on the empty table of sign-ins. The REVOKEs cover functions and a table this file creates. issue=AL-1048
-- AL-1048 (Phase 20, P20-08): one exact Xero organization keeps the books of one
-- Legal Entity. It extends the sign-ins, grants and connections of #1047
-- (20270357347000) and stays switched off with them:
-- private.outside_books_can_connect still answers no.
--
-- 1. private.accounting_connection_candidates: the Xero organizations of one
--    sign-in, read by the server, for the person to choose from. A QuickBooks
--    sign-in names its one company and keeps it in the sign-in's own row. A
--    person chooses a row of this table, never an id of Xero's. A trigger deletes
--    the rows when a command ends the sign-in, because a bookkeeper's sign-in can
--    name other clients. A sign-in nobody finishes only runs out of time: no
--    command ends it then, so its names stay until somebody of the organization
--    next begins a sign-in, a colleague connects the entity, or the same login
--    signs in again. The scheduled clean-up of #1049 has to delete them too, as with the
--    credentials of #1047.
-- 2. login_sha256, on a sign-in and on a grant: which Xero login it was, as a
--    salted digest that the server makes. The database never sees the login. One
--    login has one grant in an organization of Core, and in production one in all
--    of Core: Xero replaces its earlier credentials at each new sign-in, so two
--    copies would break each other (#1050 settles more than one organization).
-- 3. family_grant_id and grant_generation, on a sign-in: the grant this login
--    already has, and the generation its credentials were sealed for. Confirming
--    adds that generation, and refuses when the grant moved meanwhile.
-- 4. reached_connection_ids, on a sign-in: the live connections of that grant
--    whose organizations the login still reaches. Confirming refuses while a live
--    connection of the grant is not among them. Ids of other Xero organizations
--    are compared and not stored.
-- 5. provider_connection_id and candidate_id, on a connection: the id that a
--    disconnect of this one organization needs at Xero (#1050), and the choice
--    that a repeated confirmation is compared with.
-- 6. login_issued_at, on a sign-in and on each generation of a grant: when Xero
--    issued the credentials. Two returns of one login can overtake each other on
--    their way here, and only this time says whose credentials still work.
-- 7. place_accounting_login: ends the waiting sign-ins of the same login that
--    Xero issued earlier, also when the new sign-in is then refused, because Xero
--    has replaced their credentials by then. It refuses a sign-in that is not
--    itself the last one issued, and answers which grant and generation to seal
--    the new credentials for. stage_accounting_connection takes the
--    companies as a list, and confirm_accounting_connection the choice.
--    read_, begin_ and reject_accounting_connection keep their arguments.
--
-- Expand only for rows: nothing is backfilled and no existing row changes.
--
-- Locks. The commands lock as in 20270357347000, and place_accounting_login does
-- so too: tenant, assignment, accounting_books:<tenant>, its sign-in, then the
-- sign-ins it ends. Two organizations that confirm one Xero login at once meet
-- at the unique index, as with one company.
-- This file takes ACCESS EXCLUSIVE on the tables of 20270357347000 it alters,
-- which nothing uses yet, and SHARE ROW EXCLUSIVE on public.tenants while the
-- empty table is created. lock_timeout = '5s' stops rather than queue.
--
-- Recovery. A second run stops at CREATE TABLE (42P07) and changes nothing. This
-- file has committed when this read-only check is true:
--   SELECT to_regclass('private.accounting_connection_candidates') IS NOT NULL;
-- Down: rollback_20270357356000_al1048_xero_connection.sql, which refuses while
-- any Xero sign-in, grant or connection exists.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE private.accounting_connection_candidates (
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  id UUID NOT NULL,
  attempt_id UUID NOT NULL,
  external_id TEXT NOT NULL
    CONSTRAINT accounting_connection_candidates_external_id_check
      CHECK (external_id ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'),
  external_name TEXT NOT NULL,
  external_country TEXT,
  external_currency TEXT,
  provider_connection_id TEXT NOT NULL
    CONSTRAINT accounting_connection_candidates_connection_id_check
      CHECK (provider_connection_id ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT accounting_connection_candidates_company_key
    UNIQUE (tenant_id, attempt_id, external_id),
  CONSTRAINT accounting_connection_candidates_attempt_fk
    FOREIGN KEY (tenant_id, attempt_id)
    REFERENCES private.accounting_connection_attempts (tenant_id, id) ON DELETE CASCADE
);

ALTER TABLE private.accounting_connection_candidates OWNER TO postgres;
ALTER TABLE private.accounting_connection_candidates ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.accounting_connection_candidates FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.accounting_connection_candidates
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT, DELETE ON TABLE private.accounting_connection_candidates TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.accounting_connection_candidates
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

COMMENT ON TABLE private.accounting_connection_candidates IS
  'The organizations one sign-in at an accounting provider allowed, while a person chooses one of them. The rows are deleted when a command ends the sign-in; those of a sign-in that only ran out of time stay until the next one (AL-1048).';

ALTER TABLE private.accounting_connection_attempts
  ADD COLUMN login_sha256 TEXT
    CONSTRAINT accounting_connection_attempts_login_check CHECK (login_sha256 ~ '^[0-9a-f]{64}$'),
  ADD COLUMN login_issued_at TIMESTAMPTZ,
  ADD CONSTRAINT accounting_connection_attempts_login_issued_check
    CHECK ((login_sha256 IS NULL) = (login_issued_at IS NULL)),
  ADD COLUMN family_grant_id UUID,
  ADD COLUMN grant_generation BIGINT NOT NULL DEFAULT 1
    CONSTRAINT accounting_connection_attempts_generation_check CHECK (grant_generation >= 1),
  ADD COLUMN reached_connection_ids UUID[] NOT NULL DEFAULT ARRAY[]::UUID[],
  ADD CONSTRAINT accounting_connection_attempts_family_fk
    FOREIGN KEY (tenant_id, family_grant_id, provider, environment)
    REFERENCES private.accounting_provider_grants
      (tenant_id, id, provider, environment) ON DELETE RESTRICT,
  DROP CONSTRAINT accounting_connection_attempts_credentials_check,
  ADD CONSTRAINT accounting_connection_attempts_credentials_check CHECK (
    CASE WHEN status = 'review'
      THEN sealed_credentials IS NOT NULL
           AND credential_key_id IS NOT NULL
           AND access_expires_at IS NOT NULL
           AND refresh_expires_at IS NOT NULL
      ELSE sealed_credentials IS NULL
    END
  ),
  ADD CONSTRAINT accounting_connection_attempts_company_check CHECK (
    CASE WHEN provider = 'xero'
      THEN external_id IS NULL
           AND external_name IS NULL
           AND (status <> 'review' OR login_sha256 IS NOT NULL)
      ELSE login_sha256 IS NULL
           AND (status <> 'review' OR (external_id IS NOT NULL AND external_name IS NOT NULL))
    END
  );

ALTER TABLE private.accounting_provider_grants
  ADD COLUMN login_sha256 TEXT,
  ADD CONSTRAINT accounting_provider_grants_login_check CHECK (
    CASE WHEN provider = 'xero'
      THEN (login_sha256 ~ '^[0-9a-f]{64}$') IS TRUE
      ELSE login_sha256 IS NULL
    END
  );

ALTER TABLE private.accounting_grant_credentials
  ADD COLUMN login_issued_at TIMESTAMPTZ;

COMMENT ON COLUMN private.accounting_grant_credentials.login_issued_at IS
  'When the provider issued these credentials, by its own clock; NULL for a provider that names no login (AL-1048).';

CREATE UNIQUE INDEX accounting_provider_grants_login_key
  ON private.accounting_provider_grants (provider, environment, login_sha256)
  WHERE environment = 'production' AND login_sha256 IS NOT NULL;

CREATE UNIQUE INDEX accounting_provider_grants_tenant_login_key
  ON private.accounting_provider_grants (tenant_id, provider, environment, login_sha256)
  WHERE login_sha256 IS NOT NULL;

ALTER TABLE private.accounting_destination_connections
  ADD COLUMN provider_connection_id TEXT,
  ADD COLUMN candidate_id UUID,
  ADD CONSTRAINT accounting_destination_connections_xero_check CHECK (
    CASE WHEN provider = 'xero'
      THEN external_id ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
           AND provider_connection_id IS NOT NULL
           AND candidate_id IS NOT NULL
      ELSE provider_connection_id IS NULL AND candidate_id IS NULL
    END
  );

CREATE FUNCTION private.drop_accounting_candidates()
RETURNS TRIGGER
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  DELETE FROM private.accounting_connection_candidates AS o
   WHERE o.tenant_id = NEW.tenant_id AND o.attempt_id = NEW.id;

  RETURN NULL;
END;
$$;

ALTER FUNCTION private.drop_accounting_candidates() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.drop_accounting_candidates()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

COMMENT ON FUNCTION private.drop_accounting_candidates() IS
  'Trigger: removes the organizations a person could choose from when a command ends their sign-in. A sign-in that only runs out of time changes no status and keeps its rows (AL-1048).';

CREATE TRIGGER drop_accounting_candidates
  AFTER UPDATE OF status ON private.accounting_connection_attempts
  FOR EACH ROW
  WHEN (OLD.status = 'review' AND NEW.status <> 'review')
  EXECUTE FUNCTION private.drop_accounting_candidates();

CREATE FUNCTION private.accounting_login_family(
  p_tenant_id UUID,
  p_provider TEXT,
  p_environment TEXT,
  p_login_sha256 TEXT,
  OUT grant_id UUID,
  OUT generation BIGINT,
  OUT login_issued_at TIMESTAMPTZ
)
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT g.id, COALESCE(pg_catalog.max(c.generation), 0),
         pg_catalog.max(c.login_issued_at)
    FROM (SELECT 1) AS one
    LEFT JOIN private.accounting_provider_grants AS g
      ON g.tenant_id = p_tenant_id
     AND g.provider = p_provider
     AND g.environment = p_environment
     AND g.login_sha256 = p_login_sha256
    LEFT JOIN private.accounting_grant_credentials AS c
      ON c.tenant_id = g.tenant_id AND c.grant_id = g.id
   GROUP BY g.id;
$$;

ALTER FUNCTION private.accounting_login_family(UUID, TEXT, TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_login_family(UUID, TEXT, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_login_family(UUID, TEXT, TEXT, TEXT) TO tenant_guard;

COMMENT ON FUNCTION private.accounting_login_family(UUID, TEXT, TEXT, TEXT) IS
  'The grant that one login at an accounting provider already has in an organization, its newest generation and when that was issued, or NULL, 0 and NULL. A command that relies on it holds the lock accounting_books:<tenant> (AL-1048).';

DROP FUNCTION public.stage_accounting_connection(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TIMESTAMPTZ, UUID);
DROP FUNCTION public.confirm_accounting_connection(UUID, UUID, UUID, TEXT, TEXT, UUID, UUID);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DROP FUNCTION tenant_guard.stage_accounting_connection(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TIMESTAMPTZ, UUID);
DROP FUNCTION tenant_guard.confirm_accounting_connection(UUID, UUID, UUID, TEXT, TEXT, UUID, UUID);

CREATE OR REPLACE FUNCTION tenant_guard.read_accounting_connection(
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

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'legal_entity_id', v_entity,
    'legal_entity_name', (
      SELECT COALESCE(NULLIF(pg_catalog.btrim(le.legal_name), ''), le.name)
        FROM public.legal_entities AS le
       WHERE le.tenant_id = v_ctx.tenant_id AND le.id = v_entity
    ),
    'can_connect', private.outside_books_can_connect(v_ctx.tenant_id, v_entity),
    'connection', (
      SELECT pg_catalog.jsonb_build_object(
               'id', c.id,
               'attempt_id', c.attempt_id,
               'provider', c.provider,
               'environment', c.environment,
               'company_name', c.external_name,
               'company_id_ending', pg_catalog.right(
                 c.external_id, CASE c.provider WHEN 'xero' THEN 8 ELSE 4 END),
               'country', c.external_country,
               'currency', c.external_currency,
               'connected_at', c.connected_at,
               'connected_by_name', NULLIF(
                 private.profile_display_name(c.connected_by), c.connected_by::TEXT)
             )
        FROM private.accounting_destination_connections AS c
       WHERE c.tenant_id = v_ctx.tenant_id
         AND c.legal_entity_id = v_entity
         AND c.ended_at IS NULL
       ORDER BY c.destination_sequence DESC
       LIMIT 1
    ),
    'candidate', (
      SELECT pg_catalog.jsonb_build_object(
               'attempt_id', t.id,
               'provider', t.provider,
               'environment', t.environment,
               'company_name', t.external_name,
               'company_id_ending', pg_catalog.right(t.external_id, 4),
               'country', t.external_country,
               'currency', t.external_currency,
               'expires_at', t.expires_at
             )
        FROM private.accounting_connection_attempts AS t
       WHERE t.tenant_id = v_ctx.tenant_id
         AND t.legal_entity_id = v_entity
         AND t.status = 'review'
         AND t.external_id IS NOT NULL
         AND private.accounting_attempt_problem(
               t, v_ctx.actor_id, v_ctx.assignment_id, 'review') IS NULL
       ORDER BY t.started_at DESC
       LIMIT 1
    ),
    'choice', (
      SELECT pg_catalog.jsonb_build_object(
               'attempt_id', t.id,
               'provider', t.provider,
               'environment', t.environment,
               'expires_at', t.expires_at,
               'companies', (
                 SELECT pg_catalog.jsonb_agg(
                          pg_catalog.jsonb_build_object(
                            'candidate_id', o.id,
                            'company_name', o.external_name,
                            'company_id_ending', pg_catalog.right(o.external_id, 8),
                            'country', o.external_country,
                            'currency', o.external_currency
                          )
                          ORDER BY o.external_name, o.external_country, o.external_id
                        )
                   FROM private.accounting_connection_candidates AS o
                  WHERE o.tenant_id = t.tenant_id AND o.attempt_id = t.id
               )
             )
        FROM private.accounting_connection_attempts AS t
       WHERE t.tenant_id = v_ctx.tenant_id
         AND t.legal_entity_id = v_entity
         AND t.status = 'review'
         AND t.external_id IS NULL
         AND private.accounting_attempt_problem(
               t, v_ctx.actor_id, v_ctx.assignment_id, 'review') IS NULL
       ORDER BY t.started_at DESC
       LIMIT 1
    )
  );
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.begin_accounting_connection(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_provider TEXT,
  p_environment TEXT,
  p_scopes TEXT[],
  p_state_sha256 TEXT,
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
  v_revision BIGINT;
  v_attempt UUID;
  v_now TIMESTAMPTZ;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');
  PERFORM private.require_fresh_staff_proof(v_ctx.tenant_id, v_ctx.actor_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF p_provider IS NULL
     OR p_environment IS NULL
     OR p_scopes IS NULL
     OR p_state_sha256 IS NULL
     OR p_correlation_id IS NULL THEN
    RAISE EXCEPTION 'accounting_connection_invalid'
      USING ERRCODE = '22023';
  END IF;

  IF p_scopes IS DISTINCT FROM (
    CASE p_provider
      WHEN 'quickbooks_online' THEN ARRAY['com.intuit.quickbooks.accounting']
      WHEN 'xero' THEN ARRAY['offline_access', 'accounting.settings.read']
    END
  ) THEN
    RAISE EXCEPTION 'accounting_connection_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.manage_setup');
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_books:' || v_ctx.tenant_id::TEXT, 0)
  );

  UPDATE private.accounting_connection_attempts AS t
     SET status = 'superseded', sealed_credentials = NULL
   WHERE t.tenant_id = v_ctx.tenant_id
     AND t.status IN ('started', 'consumed', 'review')
     AND t.expires_at <= pg_catalog.clock_timestamp();

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.accounting_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  END IF;

  SELECT r.revision INTO v_revision
    FROM public.accounting_roots AS r
   WHERE r.tenant_id = v_ctx.tenant_id AND r.legal_entity_id = v_entity;

  IF v_revision IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'setup_not_started');
  END IF;

  IF private.outside_books_can_connect(v_ctx.tenant_id, v_entity) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_available');
  END IF;

  v_problem := private.outside_books_refusal(v_ctx.tenant_id, v_entity);

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'destination_conflict', 'reason', v_problem);
  END IF;

  v_now := pg_catalog.clock_timestamp();
  v_attempt := pg_catalog.gen_random_uuid();

  UPDATE private.accounting_connection_attempts AS t
     SET status = 'superseded', sealed_credentials = NULL
   WHERE t.tenant_id = v_ctx.tenant_id
     AND t.status IN ('started', 'consumed', 'review')
     AND t.legal_entity_id = v_entity
     AND t.started_by = v_ctx.actor_id;

  INSERT INTO private.accounting_connection_attempts (
    tenant_id, id, legal_entity_id, provider, environment, scopes, setup_revision,
    state_sha256, grant_id, started_at, started_by, started_by_assignment_id,
    session_id, status, expires_at
  )
  VALUES (
    v_ctx.tenant_id, v_attempt, v_entity, p_provider, p_environment, p_scopes, v_revision,
    p_state_sha256, pg_catalog.gen_random_uuid(), v_now, v_ctx.actor_id, v_ctx.assignment_id,
    private.staff_request_session_id(), 'started', v_now + INTERVAL '10 minutes'
  );

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id, 'accounting_connection_started', 'legal_entity', v_entity::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'attempt_id', v_attempt,
      'provider', p_provider,
      'environment', p_environment,
      'correlation_id', p_correlation_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied',
    'attempt_id', v_attempt
  );
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.reject_accounting_connection(
  p_tenant_id UUID,
  p_attempt_id UUID,
  p_reason TEXT,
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
  v_attempt private.accounting_connection_attempts;
  v_entity UUID;
  v_problem TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF p_attempt_id IS NULL
     OR p_correlation_id IS NULL THEN
    RAISE EXCEPTION 'accounting_connection_invalid'
      USING ERRCODE = '22023';
  END IF;

  IF (p_reason IN (
    'declined', 'provider_error', 'no_company', 'too_many_companies'
  )) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_connection_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.manage_setup');

  SELECT * INTO v_attempt
    FROM private.accounting_connection_attempts AS t
   WHERE t.tenant_id = v_ctx.tenant_id
     AND t.id = p_attempt_id
     FOR UPDATE OF t;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.accounting_legal_entity(v_ctx.tenant_id, v_attempt.legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  END IF;

  v_problem := private.accounting_attempt_problem(
    v_attempt, v_ctx.actor_id, v_ctx.assignment_id, 'consumed');

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  END IF;

  UPDATE private.accounting_connection_attempts AS t
     SET status = 'failed'
   WHERE t.tenant_id = v_ctx.tenant_id AND t.id = v_attempt.id;

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id, 'accounting_connection_rejected', 'legal_entity', v_entity::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'attempt_id', v_attempt.id,
      'reason', p_reason,
      'correlation_id', p_correlation_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied',
    'attempt_id', v_attempt.id
  );
END;
$$;

CREATE FUNCTION tenant_guard.place_accounting_login(
  p_tenant_id UUID,
  p_attempt_id UUID,
  p_login_sha256 TEXT,
  p_login_issued_at TIMESTAMPTZ,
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
  v_attempt private.accounting_connection_attempts;
  v_entity UUID;
  v_problem TEXT;
  v_refusal TEXT;
  v_grant UUID;
  v_generation BIGINT;
  v_latest TIMESTAMPTZ;
  v_own BOOLEAN;
  v_expected TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF p_attempt_id IS NULL
     OR p_login_sha256 IS NULL
     OR p_login_issued_at IS NULL
     OR p_login_issued_at > pg_catalog.clock_timestamp() + INTERVAL '5 minutes'
     OR p_correlation_id IS NULL THEN
    RAISE EXCEPTION 'accounting_connection_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.manage_setup');
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_books:' || v_ctx.tenant_id::TEXT, 0)
  );

  SELECT * INTO v_attempt
    FROM private.accounting_connection_attempts AS t
   WHERE t.tenant_id = v_ctx.tenant_id
     AND t.id = p_attempt_id
     FOR UPDATE OF t;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  v_expected := private.accounting_attempt_problem(
    v_attempt, v_ctx.actor_id, v_ctx.assignment_id, 'consumed');
  v_own := v_attempt.provider = 'xero'
    AND v_attempt.consumed_at IS NOT NULL
    AND (v_attempt.status = 'consumed'
         OR (v_attempt.status = 'superseded' AND v_attempt.login_sha256 IS NULL))
    AND (v_expected IS NULL
         OR v_expected = 'expired'
         OR (v_expected = 'wrong_scope'
             AND v_attempt.started_by_assignment_id = v_ctx.assignment_id));

  IF v_own THEN
    SELECT f.grant_id, f.generation, f.login_issued_at
      INTO v_grant, v_generation, v_latest
      FROM private.accounting_login_family(
             v_ctx.tenant_id, v_attempt.provider, v_attempt.environment, p_login_sha256) AS f;

    SELECT GREATEST(v_latest, pg_catalog.max(t.login_issued_at))
      INTO v_latest
      FROM private.accounting_connection_attempts AS t
     WHERE t.tenant_id = v_ctx.tenant_id
       AND t.id <> v_attempt.id
       AND t.provider = v_attempt.provider
       AND t.environment = v_attempt.environment
       AND t.login_sha256 = p_login_sha256;

    UPDATE private.accounting_connection_attempts AS t
       SET status = 'superseded',
           sealed_credentials = NULL,
           expires_at = CASE WHEN t.login_issued_at = p_login_issued_at
             THEN LEAST(t.expires_at, pg_catalog.clock_timestamp()) ELSE t.expires_at END
     WHERE t.tenant_id = v_ctx.tenant_id
       AND t.id <> v_attempt.id
       AND t.provider = v_attempt.provider
       AND t.environment = v_attempt.environment
       AND t.login_sha256 = p_login_sha256
       AND t.login_issued_at <= p_login_issued_at
       AND t.status IN ('consumed', 'review');

    UPDATE private.accounting_connection_attempts AS t
       SET login_sha256 = p_login_sha256,
           login_issued_at = p_login_issued_at,
           family_grant_id = v_grant,
           grant_generation = v_generation + 1,
           status = CASE WHEN v_latest >= p_login_issued_at
             THEN 'superseded' ELSE t.status END
     WHERE t.tenant_id = v_ctx.tenant_id AND t.id = v_attempt.id;
  END IF;

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.accounting_legal_entity(v_ctx.tenant_id, v_attempt.legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  END IF;

  IF private.outside_books_can_connect(v_ctx.tenant_id, v_entity) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_available');
  END IF;

  v_refusal := private.outside_books_refusal(v_ctx.tenant_id, v_entity);

  IF v_expected = 'expired' AND v_refusal IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'destination_conflict', 'reason', v_refusal);
  ELSIF v_expected IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_expected);
  ELSIF v_own IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_connection_invalid'
      USING ERRCODE = '22023';
  END IF;

  IF v_refusal IS NOT NULL THEN
    UPDATE private.accounting_connection_attempts AS t
       SET status = 'failed'
     WHERE t.tenant_id = v_ctx.tenant_id AND t.id = v_attempt.id;

    INSERT INTO public.audit_logs (
      tenant_id, user_id, action, resource_type, resource_id, details
    )
    VALUES (
      v_ctx.tenant_id, v_ctx.actor_id, 'accounting_connection_rejected', 'legal_entity', v_entity::TEXT,
      pg_catalog.jsonb_build_object(
        'assignment_id', v_ctx.assignment_id,
        'attempt_id', v_attempt.id,
        'reason', v_refusal,
        'correlation_id', p_correlation_id
      )
    );

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'destination_conflict', 'reason', v_refusal);
  END IF;

  IF v_latest = p_login_issued_at THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'expired');
  ELSIF v_latest > p_login_issued_at THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'replaced');
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied',
    'attempt_id', v_attempt.id,
    'grant_id', COALESCE(v_grant, v_attempt.grant_id),
    'generation', v_generation + 1
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.place_accounting_login(UUID, UUID, TEXT, TIMESTAMPTZ, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.place_accounting_login(UUID, UUID, TEXT, TIMESTAMPTZ, UUID)
  TO authenticated;

CREATE FUNCTION tenant_guard.stage_accounting_connection(
  p_tenant_id UUID,
  p_attempt_id UUID,
  p_companies JSONB,
  p_reachable_ids TEXT[],
  p_sealed_credentials TEXT,
  p_credential_key_id TEXT,
  p_access_expires_at TIMESTAMPTZ,
  p_refresh_expires_at TIMESTAMPTZ,
  p_refresh_hard_expires_at TIMESTAMPTZ,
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
  v_attempt private.accounting_connection_attempts;
  v_entity UUID;
  v_problem TEXT;
  v_refusal TEXT;
  v_companies INTEGER;
  v_company RECORD;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF p_attempt_id IS NULL
     OR p_sealed_credentials IS NULL
     OR p_credential_key_id IS NULL
     OR p_access_expires_at IS NULL
     OR p_refresh_expires_at IS NULL
     OR p_correlation_id IS NULL THEN
    RAISE EXCEPTION 'accounting_connection_invalid'
      USING ERRCODE = '22023';
  END IF;

  IF (pg_catalog.jsonb_typeof(p_companies) = 'array') IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_connection_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_companies := pg_catalog.jsonb_array_length(p_companies);

  IF v_companies NOT BETWEEN 1 AND 10 THEN
    RAISE EXCEPTION 'accounting_connection_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.manage_setup');
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_books:' || v_ctx.tenant_id::TEXT, 0)
  );

  SELECT * INTO v_attempt
    FROM private.accounting_connection_attempts AS t
   WHERE t.tenant_id = v_ctx.tenant_id
     AND t.id = p_attempt_id
     FOR UPDATE OF t;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.accounting_legal_entity(v_ctx.tenant_id, v_attempt.legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  END IF;

  IF private.outside_books_can_connect(v_ctx.tenant_id, v_entity) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_available');
  END IF;

  v_refusal := private.outside_books_refusal(v_ctx.tenant_id, v_entity);
  v_problem := private.accounting_attempt_problem(
    v_attempt, v_ctx.actor_id, v_ctx.assignment_id, 'consumed');

  IF v_problem = 'expired' AND v_refusal IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'destination_conflict', 'reason', v_refusal);
  ELSIF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  END IF;

  IF v_refusal IS NOT NULL THEN
    UPDATE private.accounting_connection_attempts AS t
       SET status = 'failed'
     WHERE t.tenant_id = v_ctx.tenant_id AND t.id = v_attempt.id;

    INSERT INTO public.audit_logs (
      tenant_id, user_id, action, resource_type, resource_id, details
    )
    VALUES (
      v_ctx.tenant_id, v_ctx.actor_id, 'accounting_connection_rejected', 'legal_entity', v_entity::TEXT,
      pg_catalog.jsonb_build_object(
        'assignment_id', v_ctx.assignment_id,
        'attempt_id', v_attempt.id,
        'reason', v_refusal,
        'correlation_id', p_correlation_id
      )
    );

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'destination_conflict', 'reason', v_refusal);
  END IF;

  IF v_attempt.provider = 'xero' THEN
    IF p_reachable_ids IS NULL OR v_attempt.login_sha256 IS NULL THEN
      RAISE EXCEPTION 'accounting_connection_invalid'
        USING ERRCODE = '22023';
    END IF;

    INSERT INTO private.accounting_connection_candidates (
      tenant_id, id, attempt_id, external_id, external_name, external_country,
      external_currency, provider_connection_id
    )
    SELECT v_ctx.tenant_id, pg_catalog.gen_random_uuid(), v_attempt.id, c.external_id,
           c.name, c.country, c.currency, c.connection_id
      FROM pg_catalog.jsonb_to_recordset(p_companies) AS c(
             external_id TEXT, name TEXT, country TEXT, currency TEXT, connection_id TEXT);
  ELSE
    IF v_companies <> 1 THEN
      RAISE EXCEPTION 'accounting_connection_invalid'
        USING ERRCODE = '22023';
    END IF;

    SELECT c.external_id, c.name, c.country, c.currency
      INTO v_company
      FROM pg_catalog.jsonb_to_recordset(p_companies) AS c(
             external_id TEXT, name TEXT, country TEXT, currency TEXT);

    UPDATE private.accounting_connection_attempts AS t
       SET external_id = v_company.external_id,
           external_name = v_company.name,
           external_country = v_company.country,
           external_currency = v_company.currency
     WHERE t.tenant_id = v_ctx.tenant_id AND t.id = v_attempt.id;
  END IF;

  UPDATE private.accounting_connection_attempts AS t
     SET status = 'review',
         expires_at = pg_catalog.clock_timestamp() + INTERVAL '30 minutes',
         reached_connection_ids = ARRAY(
           SELECT c.id
             FROM private.accounting_destination_connections AS c
            WHERE c.tenant_id = v_ctx.tenant_id
              AND c.grant_id = v_attempt.family_grant_id
              AND c.ended_at IS NULL
              AND c.external_id = ANY (p_reachable_ids)
         ),
         sealed_credentials = p_sealed_credentials,
         credential_key_id = p_credential_key_id,
         access_expires_at = p_access_expires_at,
         refresh_expires_at = p_refresh_expires_at,
         refresh_hard_expires_at = p_refresh_hard_expires_at
   WHERE t.tenant_id = v_ctx.tenant_id AND t.id = v_attempt.id;

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id, 'accounting_connection_company_read', 'legal_entity', v_entity::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'attempt_id', v_attempt.id,
      'credential_key_id', p_credential_key_id,
      'correlation_id', p_correlation_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied',
    'attempt_id', v_attempt.id
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.stage_accounting_connection(UUID, UUID, JSONB, TEXT[], TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TIMESTAMPTZ, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.stage_accounting_connection(UUID, UUID, JSONB, TEXT[], TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TIMESTAMPTZ, UUID)
  TO authenticated;

CREATE FUNCTION tenant_guard.confirm_accounting_connection(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_attempt_id UUID,
  p_candidate_id UUID,
  p_provider TEXT,
  p_environment TEXT,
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
  v_attempt private.accounting_connection_attempts;
  v_done private.accounting_destination_connections;
  v_entity UUID;
  v_problem TEXT;
  v_refusal TEXT;
  v_candidate private.accounting_connection_candidates;
  v_family UUID;
  v_generation BIGINT;
  v_unreached UUID;
  v_grant UUID;
  v_connection UUID;
  v_constraint TEXT;
  v_now TIMESTAMPTZ;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF p_attempt_id IS NULL
     OR p_provider IS NULL
     OR p_environment IS NULL
     OR p_command_id IS NULL
     OR p_correlation_id IS NULL THEN
    RAISE EXCEPTION 'accounting_connection_invalid'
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
  END IF;

  SELECT * INTO v_done
    FROM private.accounting_destination_connections AS c
   WHERE c.tenant_id = v_ctx.tenant_id
     AND (c.command_id = p_command_id OR c.attempt_id = p_attempt_id)
   ORDER BY c.command_id = p_command_id DESC
   LIMIT 1;

  IF FOUND THEN
    IF v_done.attempt_id <> p_attempt_id
       OR v_done.candidate_id IS DISTINCT FROM p_candidate_id
       OR v_done.legal_entity_id <> v_entity
       OR v_done.connected_by <> v_ctx.actor_id THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay',
      'legal_entity_id', v_entity,
      'connection_id', v_done.id
    );
  END IF;

  SELECT * INTO v_attempt
    FROM private.accounting_connection_attempts AS t
   WHERE t.tenant_id = v_ctx.tenant_id
     AND t.id = p_attempt_id
     FOR UPDATE OF t;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  IF private.outside_books_can_connect(v_ctx.tenant_id, v_entity) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_available');
  END IF;

  IF v_attempt.legal_entity_id <> v_entity THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'wrong_scope');
  END IF;

  v_refusal := private.outside_books_refusal(v_ctx.tenant_id, v_entity);
  v_problem := private.accounting_attempt_problem(
    v_attempt, v_ctx.actor_id, v_ctx.assignment_id, 'review');

  IF v_problem = 'expired'
     AND v_attempt.login_sha256 IS NOT NULL
     AND v_attempt.status = 'superseded'
     AND v_attempt.expires_at > pg_catalog.clock_timestamp() THEN
    v_problem := 'replaced';
  END IF;

  IF v_problem = 'expired' THEN
    UPDATE private.accounting_connection_attempts AS t
       SET status = 'superseded', sealed_credentials = NULL
     WHERE t.tenant_id = v_ctx.tenant_id AND t.id = v_attempt.id;
  END IF;

  IF v_problem IN ('expired', 'replaced') AND v_refusal IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'destination_conflict', 'reason', v_refusal);
  ELSIF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  END IF;

  IF v_attempt.login_sha256 IS NOT NULL THEN
    SELECT * INTO v_candidate
      FROM private.accounting_connection_candidates AS o
     WHERE o.tenant_id = v_ctx.tenant_id
       AND o.attempt_id = v_attempt.id
       AND o.id = p_candidate_id;

    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
    END IF;

    SELECT f.grant_id, f.generation INTO v_family, v_generation
      FROM private.accounting_login_family(
             v_ctx.tenant_id, v_attempt.provider, v_attempt.environment,
             v_attempt.login_sha256) AS f;

    SELECT c.legal_entity_id INTO v_unreached
      FROM private.accounting_destination_connections AS c
     WHERE c.tenant_id = v_ctx.tenant_id
       AND c.grant_id = v_family
       AND c.ended_at IS NULL
       AND c.id <> ALL (v_attempt.reached_connection_ids)
     ORDER BY c.connected_at, c.id
     LIMIT 1;
  ELSIF p_candidate_id IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  IF v_attempt.provider <> p_provider OR v_attempt.environment <> p_environment THEN
    v_problem := 'wrong_scope';
  ELSIF v_refusal IS NOT NULL THEN
    v_problem := v_refusal;
  ELSIF v_attempt.login_sha256 IS NOT NULL
        AND (v_family IS DISTINCT FROM v_attempt.family_grant_id
             OR v_generation + 1 <> v_attempt.grant_generation) THEN
    v_problem := 'replaced';
  ELSIF v_unreached IS NOT NULL THEN
    v_problem := 'connected_company_unreached';
  END IF;

  IF v_problem IS NULL THEN
    v_now := pg_catalog.clock_timestamp();
    v_connection := pg_catalog.gen_random_uuid();
    v_grant := COALESCE(v_attempt.family_grant_id, v_attempt.grant_id);

    BEGIN
      INSERT INTO private.accounting_destinations (
        tenant_id, legal_entity_id, sequence, kind, effective_from
      )
      VALUES (v_ctx.tenant_id, v_entity, 1, v_attempt.provider, v_now);

      IF v_attempt.family_grant_id IS NULL THEN
        INSERT INTO private.accounting_provider_grants (
          tenant_id, id, provider, environment, scopes, login_sha256,
          granted_at, granted_by, granted_by_assignment_id
        )
        VALUES (
          v_ctx.tenant_id, v_attempt.grant_id, v_attempt.provider, v_attempt.environment,
          v_attempt.scopes, v_attempt.login_sha256, v_attempt.consumed_at, v_ctx.actor_id,
          v_ctx.assignment_id
        );
      END IF;

      INSERT INTO private.accounting_grant_credentials (
        tenant_id, grant_id, generation, sealed_credentials, key_id,
        access_expires_at, refresh_expires_at, refresh_hard_expires_at, received_at,
        login_issued_at
      )
      VALUES (
        v_ctx.tenant_id, v_grant, v_attempt.grant_generation, v_attempt.sealed_credentials,
        v_attempt.credential_key_id, v_attempt.access_expires_at,
        v_attempt.refresh_expires_at, v_attempt.refresh_hard_expires_at,
        v_attempt.consumed_at, v_attempt.login_issued_at
      );

      INSERT INTO private.accounting_destination_connections (
        tenant_id, id, legal_entity_id, destination_sequence, provider, environment,
        external_id, external_name, external_country, external_currency,
        provider_connection_id, candidate_id, attempt_id, grant_id,
        connected_at, connected_by, connected_by_assignment_id, command_id
      )
      VALUES (
        v_ctx.tenant_id, v_connection, v_entity, 1, v_attempt.provider, v_attempt.environment,
        COALESCE(v_attempt.external_id, v_candidate.external_id),
        COALESCE(v_attempt.external_name, v_candidate.external_name),
        COALESCE(v_attempt.external_country, v_candidate.external_country),
        COALESCE(v_attempt.external_currency, v_candidate.external_currency),
        v_candidate.provider_connection_id, v_candidate.id, v_attempt.id, v_grant, v_now,
        v_ctx.actor_id, v_ctx.assignment_id, p_command_id
      );
    EXCEPTION WHEN unique_violation THEN
      GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;

      v_grant := NULL;
      v_problem := CASE v_constraint
        WHEN 'accounting_destination_connections_company_key' THEN 'company_not_available'
        WHEN 'accounting_provider_grants_login_key' THEN 'login_not_available'
      END;

      IF v_problem IS NULL THEN
        RAISE;
      END IF;
    END;
  END IF;

  UPDATE private.accounting_connection_attempts AS t
     SET status = CASE WHEN v_problem IS NULL THEN 'connected' ELSE 'failed' END,
         sealed_credentials = NULL
   WHERE t.tenant_id = v_ctx.tenant_id AND t.id = v_attempt.id;

  IF v_problem IS NULL OR v_refusal = 'books_exist' THEN
    UPDATE private.accounting_connection_attempts AS t
       SET status = 'superseded', sealed_credentials = NULL
     WHERE t.tenant_id = v_ctx.tenant_id
       AND t.legal_entity_id = v_entity
       AND t.status IN ('started', 'consumed', 'review');
  END IF;

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id,
    CASE WHEN v_problem IS NULL
      THEN 'accounting_connection_confirmed' ELSE 'accounting_connection_rejected' END,
    'legal_entity', v_entity::TEXT,
    pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'attempt_id', v_attempt.id,
      'connection_id', CASE WHEN v_problem IS NULL THEN v_connection END,
      'grant_id', v_grant,
      'grant_generation', CASE WHEN v_grant IS NOT NULL THEN v_attempt.grant_generation END,
      'reason', v_problem,
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
    ))
  );

  IF v_problem IN ('wrong_scope', 'replaced') THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  ELSIF v_problem = 'connected_company_unreached' THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'destination_conflict',
      'reason', v_problem,
      'legal_entity_name', (
        SELECT COALESCE(NULLIF(pg_catalog.btrim(le.legal_name), ''), le.name)
          FROM public.legal_entities AS le
         WHERE le.tenant_id = v_ctx.tenant_id
           AND le.id = v_unreached
           AND EXISTS (
             SELECT 1
               FROM private.accounting_legal_entity(v_ctx.tenant_id, v_unreached) AS e
              WHERE e.legal_entity_id = v_unreached
           )
      )
    );
  ELSIF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'destination_conflict', 'reason', v_problem);
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied',
    'legal_entity_id', v_entity,
    'connection_id', v_connection
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.confirm_accounting_connection(UUID, UUID, UUID, UUID, TEXT, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.confirm_accounting_connection(UUID, UUID, UUID, UUID, TEXT, TEXT, UUID, UUID)
  TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.place_accounting_login(
  p_tenant_id UUID,
  p_attempt_id UUID,
  p_login_sha256 TEXT,
  p_login_issued_at TIMESTAMPTZ,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.place_accounting_login(
    p_tenant_id, p_attempt_id, p_login_sha256, p_login_issued_at,
    p_correlation_id
  );
$$;

ALTER FUNCTION public.place_accounting_login(UUID, UUID, TEXT, TIMESTAMPTZ, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.place_accounting_login(UUID, UUID, TEXT, TIMESTAMPTZ, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.place_accounting_login(UUID, UUID, TEXT, TIMESTAMPTZ, UUID)
  TO authenticated;

CREATE FUNCTION public.stage_accounting_connection(
  p_tenant_id UUID,
  p_attempt_id UUID,
  p_companies JSONB,
  p_reachable_ids TEXT[],
  p_sealed_credentials TEXT,
  p_credential_key_id TEXT,
  p_access_expires_at TIMESTAMPTZ,
  p_refresh_expires_at TIMESTAMPTZ,
  p_refresh_hard_expires_at TIMESTAMPTZ,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.stage_accounting_connection(
    p_tenant_id, p_attempt_id, p_companies, p_reachable_ids, p_sealed_credentials,
    p_credential_key_id, p_access_expires_at, p_refresh_expires_at,
    p_refresh_hard_expires_at, p_correlation_id
  );
$$;

ALTER FUNCTION public.stage_accounting_connection(UUID, UUID, JSONB, TEXT[], TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TIMESTAMPTZ, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.stage_accounting_connection(UUID, UUID, JSONB, TEXT[], TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TIMESTAMPTZ, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.stage_accounting_connection(UUID, UUID, JSONB, TEXT[], TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TIMESTAMPTZ, UUID)
  TO authenticated;

CREATE FUNCTION public.confirm_accounting_connection(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_attempt_id UUID,
  p_candidate_id UUID,
  p_provider TEXT,
  p_environment TEXT,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.confirm_accounting_connection(
    p_tenant_id, p_legal_entity_id, p_attempt_id, p_candidate_id, p_provider,
    p_environment, p_command_id, p_correlation_id
  );
$$;

ALTER FUNCTION public.confirm_accounting_connection(UUID, UUID, UUID, UUID, TEXT, TEXT, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.confirm_accounting_connection(UUID, UUID, UUID, UUID, TEXT, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.confirm_accounting_connection(UUID, UUID, UUID, UUID, TEXT, TEXT, UUID, UUID)
  TO authenticated;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
