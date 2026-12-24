-- AL-1047 (Phase 20, P20-07): one exact QuickBooks Online company keeps the
-- books of one Legal Entity.
--
-- 1. private.accounting_connection_attempts: one sign-in at the provider, from
--    leaving Core until a person confirms the company. It holds the digest of
--    the state, never the state, and names the person, their assignment and
--    session, the Legal Entity, provider, environment, scopes and setup
--    revision it was started for. It is working state, not history: its row
--    changes. The encrypted credentials leave it when a command ends it:
--    confirming ends it, and ends every other open attempt of a Legal Entity
--    that has its books by then; the same person beginning again ends it too.
--    One that only runs out can't be used any more, but keeps its encrypted
--    credentials until somebody of the organization next begins, also when
--    that is then refused because connecting is off or the books exist. No job
--    clears it yet (#1049). The history of an attempt is in public.audit_logs,
--    which Core only adds to.
-- 2. private.accounting_provider_grants and
--    private.accounting_grant_credentials: the authorization a provider gave,
--    and its encrypted credentials by generation. Refresh (#1049) adds a
--    generation. The database never sees a token: it stores cipher text and the
--    id of the key that made it.
-- 3. private.accounting_destination_connections: the company, by provider,
--    environment and the provider's own company id, behind one line of
--    private.accounting_destinations (#3702). The company name is what the
--    provider called it on that day and identifies nothing. An active production
--    company is unique over all organizations. #1049 ends a connection and
--    raises its epoch, so it adds the UPDATE grant; nobody has one now.
-- 4. private.outside_books_can_connect(...): whether an outside company may be
--    connected at all. It answers no. These commands run as the signed-in person,
--    so the database cannot tell a company the provider named from one that was
--    typed into a request. The slice that opens the connection settles that,
--    and replaces this function.
-- 5. private.outside_books_refusal(...): why an outside company can't become the
--    books of a Legal Entity now: it has books, or somebody is preparing its
--    books in Core (#3702) and that preparation is still open.
-- 6. Five human commands and one reader, with their public wrappers. Beginning
--    needs a fresh identity proof, and takes no scopes but the ones Core asks
--    that provider for. The return and the confirmation name the provider and
--    environment the server runs with, and end an attempt that was begun for
--    another. Confirming an attempt that ran out clears its credentials. Every
--    later step checks the live assignment, its permission, the Legal Entity,
--    the person, the session and the setup revision again. The return, storing
--    the company and confirming also end the attempt when the Legal Entity has
--    books or is preparing them. Only confirm_accounting_connection writes a
--    destination, a grant or a connection, and it writes all of them or none.
--
-- Expand only: nothing is backfilled and no existing row changes.
--
-- Locks. A command locks, in this order: the tenant row FOR SHARE, the caller's
-- assignment FOR SHARE, the advisory lock accounting_books:<tenant> (all but
-- reject, as the commands of #3702 do, so books that are prepared at the same
-- moment are seen), then the attempt, and last the other attempts it ends. Two
-- organizations that confirm one company at once meet at the unique index: the
-- second waits for the first and is refused. No command waits for the provider:
-- the calls to it are made between commands.
-- This file itself takes SHARE ROW EXCLUSIVE on public.tenants,
-- public.accounting_roots and private.accounting_destinations while the empty
-- tables are created. lock_timeout = '5s' stops rather than queue behind traffic.
--
-- Recovery. A second run stops at the first CREATE TABLE (42P07) and changes
-- nothing. This file has committed when this read-only check is true:
--   SELECT to_regclass('private.accounting_connection_attempts') IS NOT NULL;
-- Down: rollback_20270357339000_al1047_quickbooks_connection.sql, which refuses
-- while any attempt, grant or connection exists.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE private.accounting_connection_attempts (
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  id UUID NOT NULL,
  legal_entity_id UUID NOT NULL,
  provider TEXT NOT NULL
    CONSTRAINT accounting_connection_attempts_provider_check
      CHECK (provider IN ('quickbooks_online', 'xero')),
  environment TEXT NOT NULL
    CONSTRAINT accounting_connection_attempts_environment_check
      CHECK (environment IN ('production', 'sandbox')),
  scopes TEXT[] NOT NULL
    CONSTRAINT accounting_connection_attempts_scopes_check
      CHECK (pg_catalog.cardinality(scopes) >= 1),
  setup_revision BIGINT NOT NULL,
  state_sha256 TEXT NOT NULL
    CONSTRAINT accounting_connection_attempts_state_check CHECK (state_sha256 ~ '^[0-9a-f]{64}$'),
  grant_id UUID NOT NULL,
  started_at TIMESTAMPTZ NOT NULL,
  started_by UUID NOT NULL,
  started_by_assignment_id UUID NOT NULL,
  session_id UUID NOT NULL,
  status TEXT NOT NULL
    CONSTRAINT accounting_connection_attempts_status_check CHECK (
      status IN ('started', 'consumed', 'review', 'connected', 'failed', 'superseded')),
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  external_id TEXT,
  external_name TEXT,
  external_country TEXT,
  external_currency TEXT,
  sealed_credentials TEXT,
  credential_key_id TEXT,
  access_expires_at TIMESTAMPTZ,
  refresh_expires_at TIMESTAMPTZ,
  refresh_hard_expires_at TIMESTAMPTZ,
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT accounting_connection_attempts_state_key UNIQUE (tenant_id, state_sha256),
  CONSTRAINT accounting_connection_attempts_grant_key UNIQUE (tenant_id, grant_id),
  CONSTRAINT accounting_connection_attempts_external_id_check CHECK (
    provider <> 'quickbooks_online' OR external_id ~ '^[1-9][0-9]{0,19}$'
  ),
  CONSTRAINT accounting_connection_attempts_consumed_check CHECK (
    CASE WHEN status IN ('consumed', 'review', 'connected') THEN consumed_at IS NOT NULL
         WHEN status = 'started' THEN consumed_at IS NULL
         ELSE TRUE
    END
  ),
  CONSTRAINT accounting_connection_attempts_credentials_check CHECK (
    CASE WHEN status = 'review'
      THEN external_id IS NOT NULL
           AND external_name IS NOT NULL
           AND sealed_credentials IS NOT NULL
           AND credential_key_id IS NOT NULL
           AND access_expires_at IS NOT NULL
           AND refresh_expires_at IS NOT NULL
      ELSE sealed_credentials IS NULL
    END
  ),
  CONSTRAINT accounting_connection_attempts_root_fk
    FOREIGN KEY (tenant_id, legal_entity_id)
    REFERENCES public.accounting_roots (tenant_id, legal_entity_id) ON DELETE RESTRICT
);

ALTER TABLE private.accounting_connection_attempts OWNER TO postgres;
ALTER TABLE private.accounting_connection_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.accounting_connection_attempts FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.accounting_connection_attempts
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT, UPDATE ON TABLE private.accounting_connection_attempts TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.accounting_connection_attempts
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

COMMENT ON TABLE private.accounting_connection_attempts IS
  'One sign-in at an accounting provider, from leaving Core until a person confirms the company. Encrypted credentials are here only while the company waits for that (AL-1047).';

CREATE INDEX accounting_connection_attempts_open_idx
  ON private.accounting_connection_attempts (tenant_id, legal_entity_id)
  WHERE status IN ('started', 'consumed', 'review');

CREATE TABLE private.accounting_provider_grants (
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  id UUID NOT NULL,
  provider TEXT NOT NULL
    CONSTRAINT accounting_provider_grants_provider_check
      CHECK (provider IN ('quickbooks_online', 'xero')),
  environment TEXT NOT NULL
    CONSTRAINT accounting_provider_grants_environment_check
      CHECK (environment IN ('production', 'sandbox')),
  scopes TEXT[] NOT NULL
    CONSTRAINT accounting_provider_grants_scopes_check
      CHECK (pg_catalog.cardinality(scopes) >= 1),
  granted_at TIMESTAMPTZ NOT NULL,
  granted_by UUID NOT NULL,
  granted_by_assignment_id UUID NOT NULL,
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT accounting_provider_grants_same_provider_key
    UNIQUE (tenant_id, id, provider, environment)
);

ALTER TABLE private.accounting_provider_grants OWNER TO postgres;
ALTER TABLE private.accounting_provider_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.accounting_provider_grants FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.accounting_provider_grants
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.accounting_provider_grants TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.accounting_provider_grants
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

COMMENT ON TABLE private.accounting_provider_grants IS
  'What an accounting provider allowed Core to do, and who agreed to it there. The credentials are in private.accounting_grant_credentials (AL-1047).';

CREATE TABLE private.accounting_grant_credentials (
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  grant_id UUID NOT NULL,
  generation BIGINT NOT NULL
    CONSTRAINT accounting_grant_credentials_generation_check CHECK (generation >= 1),
  sealed_credentials TEXT NOT NULL,
  key_id TEXT NOT NULL,
  access_expires_at TIMESTAMPTZ NOT NULL,
  refresh_expires_at TIMESTAMPTZ NOT NULL,
  refresh_hard_expires_at TIMESTAMPTZ,
  received_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (tenant_id, grant_id, generation),
  CONSTRAINT accounting_grant_credentials_grant_fk
    FOREIGN KEY (tenant_id, grant_id)
    REFERENCES private.accounting_provider_grants (tenant_id, id) ON DELETE RESTRICT
);

ALTER TABLE private.accounting_grant_credentials OWNER TO postgres;
ALTER TABLE private.accounting_grant_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.accounting_grant_credentials FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.accounting_grant_credentials
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.accounting_grant_credentials TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.accounting_grant_credentials
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

COMMENT ON TABLE private.accounting_grant_credentials IS
  'The encrypted credentials of a provider grant, one row for each generation. The highest generation is the current one (AL-1047).';

CREATE TABLE private.accounting_destination_connections (
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  id UUID NOT NULL,
  legal_entity_id UUID NOT NULL,
  destination_sequence BIGINT NOT NULL,
  provider TEXT NOT NULL
    CONSTRAINT accounting_destination_connections_provider_check
      CHECK (provider IN ('quickbooks_online', 'xero')),
  environment TEXT NOT NULL
    CONSTRAINT accounting_destination_connections_environment_check
      CHECK (environment IN ('production', 'sandbox')),
  external_id TEXT NOT NULL
    CONSTRAINT accounting_destination_connections_external_id_check
      CHECK (external_id ~ '^[A-Za-z0-9-]{1,64}$'),
  external_name TEXT NOT NULL,
  external_country TEXT,
  external_currency TEXT,
  attempt_id UUID NOT NULL,
  grant_id UUID NOT NULL,
  authorization_epoch BIGINT NOT NULL DEFAULT 1
    CONSTRAINT accounting_destination_connections_epoch_check CHECK (authorization_epoch >= 1),
  connected_at TIMESTAMPTZ NOT NULL,
  connected_by UUID NOT NULL,
  connected_by_assignment_id UUID NOT NULL,
  ended_at TIMESTAMPTZ,
  command_id UUID NOT NULL,
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT accounting_destination_connections_quickbooks_id_check CHECK (
    provider <> 'quickbooks_online' OR external_id ~ '^[1-9][0-9]{0,19}$'
  ),
  CONSTRAINT accounting_destination_connections_command_key UNIQUE (tenant_id, command_id),
  CONSTRAINT accounting_destination_connections_attempt_key UNIQUE (tenant_id, attempt_id),
  CONSTRAINT accounting_destination_connections_destination_key
    UNIQUE (tenant_id, legal_entity_id, destination_sequence),
  CONSTRAINT accounting_destination_connections_destination_fk
    FOREIGN KEY (tenant_id, legal_entity_id, destination_sequence)
    REFERENCES private.accounting_destinations
      (tenant_id, legal_entity_id, sequence) ON DELETE RESTRICT,
  CONSTRAINT accounting_destination_connections_attempt_fk
    FOREIGN KEY (tenant_id, attempt_id)
    REFERENCES private.accounting_connection_attempts (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT accounting_destination_connections_grant_fk
    FOREIGN KEY (tenant_id, grant_id, provider, environment)
    REFERENCES private.accounting_provider_grants
      (tenant_id, id, provider, environment) ON DELETE RESTRICT
);

ALTER TABLE private.accounting_destination_connections OWNER TO postgres;
ALTER TABLE private.accounting_destination_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.accounting_destination_connections FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.accounting_destination_connections
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.accounting_destination_connections TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.accounting_destination_connections
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

COMMENT ON TABLE private.accounting_destination_connections IS
  'The exact outside company behind one line of private.accounting_destinations, and the grant that reaches it. The company is its provider, environment and external_id; its name is only what the provider called it (AL-1047).';

CREATE UNIQUE INDEX accounting_destination_connections_company_key
  ON private.accounting_destination_connections (provider, environment, external_id)
  WHERE environment = 'production' AND ended_at IS NULL;

CREATE INDEX accounting_destination_connections_grant_idx
  ON private.accounting_destination_connections (tenant_id, grant_id);

CREATE FUNCTION private.outside_books_can_connect(
  p_tenant_id UUID,
  p_legal_entity_id UUID
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT FALSE;
$$;

ALTER FUNCTION private.outside_books_can_connect(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.outside_books_can_connect(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.outside_books_can_connect(UUID, UUID) TO tenant_guard;

COMMENT ON FUNCTION private.outside_books_can_connect(UUID, UUID) IS
  'Whether an outside company may be connected as the books of a Legal Entity. No, until Core has an app at the provider, and a ruling on how the database learns the company from the server and not from a signed-in person''s own request. The slice that delivers those replaces this function (AL-1047).';

CREATE FUNCTION private.outside_books_refusal(p_tenant_id UUID, p_legal_entity_id UUID)
RETURNS TEXT
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE
           WHEN b.state <> 'not_managed' THEN 'books_exist'
           WHEN EXISTS (
             SELECT 1
               FROM private.accounting_native_preparations AS p
              WHERE p.tenant_id = p_tenant_id
                AND p.legal_entity_id = p_legal_entity_id
                AND NOT EXISTS (
                  SELECT 1
                    FROM private.accounting_native_decisions AS d
                   WHERE d.tenant_id = p.tenant_id
                     AND d.legal_entity_id = p.legal_entity_id
                     AND d.preparation = p.preparation
                )
           ) THEN 'books_in_preparation'
         END
    FROM private.accounting_books_state(p_tenant_id, p_legal_entity_id) AS b;
$$;

ALTER FUNCTION private.outside_books_refusal(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.outside_books_refusal(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.outside_books_refusal(UUID, UUID) TO tenant_guard;

COMMENT ON FUNCTION private.outside_books_refusal(UUID, UUID) IS
  'Why an outside company can''t become the books of a Legal Entity now, or NULL when nothing stands in the way: the entity has books, or a preparation of books in Core is open. A command that relies on it holds the lock accounting_books:<tenant> (AL-1047).';

CREATE FUNCTION private.accounting_attempt_problem(
  p_attempt private.accounting_connection_attempts,
  p_actor_id UUID,
  p_assignment_id UUID,
  p_expected_status TEXT
)
RETURNS TEXT
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE
           WHEN p_attempt.started_by <> p_actor_id
                OR p_attempt.session_id IS DISTINCT FROM private.staff_request_session_id()
             THEN 'wrong_session'
           WHEN p_attempt.started_by_assignment_id <> p_assignment_id
                OR p_attempt.setup_revision IS DISTINCT FROM (
                  SELECT r.revision
                    FROM public.accounting_roots AS r
                   WHERE r.tenant_id = p_attempt.tenant_id
                     AND r.legal_entity_id = p_attempt.legal_entity_id
                )
             THEN 'wrong_scope'
           WHEN p_attempt.status = 'superseded' THEN 'expired'
           WHEN p_attempt.status <> p_expected_status THEN 'replay'
           WHEN p_attempt.expires_at <= pg_catalog.clock_timestamp() THEN 'expired'
         END;
$$;

ALTER FUNCTION private.accounting_attempt_problem(private.accounting_connection_attempts, UUID, UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_attempt_problem(private.accounting_connection_attempts, UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_attempt_problem(private.accounting_connection_attempts, UUID, UUID, TEXT) TO tenant_guard;

COMMENT ON FUNCTION private.accounting_attempt_problem(private.accounting_connection_attempts, UUID, UUID, TEXT) IS
  'Why a sign-in may not take its next step, or NULL when it may: another person or session, another assignment or a changed setup, used before, or too late (AL-1047).';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.read_accounting_connection(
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
               'company_id_ending', pg_catalog.right(c.external_id, 4),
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
         AND private.accounting_attempt_problem(
               t, v_ctx.actor_id, v_ctx.assignment_id, 'review') IS NULL
       ORDER BY t.started_at DESC
       LIMIT 1
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_accounting_connection(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_accounting_connection(UUID, UUID)
  TO authenticated;

CREATE FUNCTION tenant_guard.begin_accounting_connection(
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

REVOKE ALL ON FUNCTION tenant_guard.begin_accounting_connection(UUID, UUID, TEXT, TEXT, TEXT[], TEXT, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.begin_accounting_connection(UUID, UUID, TEXT, TEXT, TEXT[], TEXT, UUID)
  TO authenticated;

CREATE FUNCTION tenant_guard.consume_accounting_connection(
  p_tenant_id UUID,
  p_provider TEXT,
  p_environment TEXT,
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
  v_attempt private.accounting_connection_attempts;
  v_entity UUID;
  v_problem TEXT;
  v_refusal TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF p_provider IS NULL
     OR p_environment IS NULL
     OR p_state_sha256 IS NULL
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
     AND t.state_sha256 = p_state_sha256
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
    v_attempt, v_ctx.actor_id, v_ctx.assignment_id, 'started');

  IF v_problem = 'expired' AND v_refusal IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'destination_conflict', 'reason', v_refusal);
  ELSIF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  END IF;

  IF v_attempt.provider <> p_provider OR v_attempt.environment <> p_environment THEN
    v_problem := 'wrong_scope';
  END IF;

  IF v_problem IS NOT NULL OR v_refusal IS NOT NULL THEN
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
        'reason', COALESCE(v_problem, v_refusal),
        'correlation_id', p_correlation_id
      )
    );

    IF v_problem IS NOT NULL THEN
      RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'destination_conflict', 'reason', v_refusal);
  END IF;

  UPDATE private.accounting_connection_attempts AS t
     SET status = 'consumed', consumed_at = pg_catalog.clock_timestamp()
   WHERE t.tenant_id = v_ctx.tenant_id AND t.id = v_attempt.id;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied',
    'attempt_id', v_attempt.id,
    'grant_id', v_attempt.grant_id
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.consume_accounting_connection(UUID, TEXT, TEXT, TEXT, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.consume_accounting_connection(UUID, TEXT, TEXT, TEXT, UUID)
  TO authenticated;

CREATE FUNCTION tenant_guard.stage_accounting_connection(
  p_tenant_id UUID,
  p_attempt_id UUID,
  p_external_id TEXT,
  p_external_name TEXT,
  p_external_country TEXT,
  p_external_currency TEXT,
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
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF p_attempt_id IS NULL
     OR p_external_id IS NULL
     OR p_external_name IS NULL
     OR p_sealed_credentials IS NULL
     OR p_credential_key_id IS NULL
     OR p_access_expires_at IS NULL
     OR p_refresh_expires_at IS NULL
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

  UPDATE private.accounting_connection_attempts AS t
     SET status = 'review',
         expires_at = pg_catalog.clock_timestamp() + INTERVAL '30 minutes',
         external_id = p_external_id,
         external_name = p_external_name,
         external_country = p_external_country,
         external_currency = p_external_currency,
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

REVOKE ALL ON FUNCTION tenant_guard.stage_accounting_connection(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TIMESTAMPTZ, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.stage_accounting_connection(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TIMESTAMPTZ, UUID)
  TO authenticated;

CREATE FUNCTION tenant_guard.reject_accounting_connection(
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

  IF (p_reason IN ('declined', 'provider_error')) IS NOT TRUE THEN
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

REVOKE ALL ON FUNCTION tenant_guard.reject_accounting_connection(UUID, UUID, TEXT, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.reject_accounting_connection(UUID, UUID, TEXT, UUID)
  TO authenticated;

CREATE FUNCTION tenant_guard.confirm_accounting_connection(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_attempt_id UUID,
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

  IF v_problem = 'expired' THEN
    UPDATE private.accounting_connection_attempts AS t
       SET status = 'superseded', sealed_credentials = NULL
     WHERE t.tenant_id = v_ctx.tenant_id AND t.id = v_attempt.id;
  END IF;

  IF v_problem = 'expired' AND v_refusal IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'destination_conflict', 'reason', v_refusal);
  ELSIF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  END IF;

  IF v_attempt.provider <> p_provider OR v_attempt.environment <> p_environment THEN
    v_problem := 'wrong_scope';
  ELSE
    v_problem := v_refusal;
  END IF;

  IF v_problem IS NULL THEN
    v_now := pg_catalog.clock_timestamp();
    v_connection := pg_catalog.gen_random_uuid();

    BEGIN
      INSERT INTO private.accounting_destinations (
        tenant_id, legal_entity_id, sequence, kind, effective_from
      )
      VALUES (v_ctx.tenant_id, v_entity, 1, v_attempt.provider, v_now);

      INSERT INTO private.accounting_provider_grants (
        tenant_id, id, provider, environment, scopes,
        granted_at, granted_by, granted_by_assignment_id
      )
      VALUES (
        v_ctx.tenant_id, v_attempt.grant_id, v_attempt.provider, v_attempt.environment,
        v_attempt.scopes, v_attempt.consumed_at, v_ctx.actor_id, v_ctx.assignment_id
      );

      INSERT INTO private.accounting_grant_credentials (
        tenant_id, grant_id, generation, sealed_credentials, key_id,
        access_expires_at, refresh_expires_at, refresh_hard_expires_at, received_at
      )
      VALUES (
        v_ctx.tenant_id, v_attempt.grant_id, 1, v_attempt.sealed_credentials,
        v_attempt.credential_key_id, v_attempt.access_expires_at,
        v_attempt.refresh_expires_at, v_attempt.refresh_hard_expires_at,
        v_attempt.consumed_at
      );

      INSERT INTO private.accounting_destination_connections (
        tenant_id, id, legal_entity_id, destination_sequence, provider, environment,
        external_id, external_name, external_country, external_currency, attempt_id,
        grant_id, connected_at, connected_by, connected_by_assignment_id, command_id
      )
      VALUES (
        v_ctx.tenant_id, v_connection, v_entity, 1, v_attempt.provider, v_attempt.environment,
        v_attempt.external_id, v_attempt.external_name, v_attempt.external_country,
        v_attempt.external_currency, v_attempt.id, v_attempt.grant_id, v_now,
        v_ctx.actor_id, v_ctx.assignment_id, p_command_id
      );
    EXCEPTION WHEN unique_violation THEN
      GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;

      IF v_constraint <> 'accounting_destination_connections_company_key' THEN
        RAISE;
      END IF;

      v_problem := 'company_not_available';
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
      'grant_id', CASE WHEN v_problem IS NULL THEN v_attempt.grant_id END,
      'reason', v_problem,
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
    ))
  );

  IF v_problem = 'wrong_scope' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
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

REVOKE ALL ON FUNCTION tenant_guard.confirm_accounting_connection(UUID, UUID, UUID, TEXT, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.confirm_accounting_connection(UUID, UUID, UUID, TEXT, TEXT, UUID, UUID)
  TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.read_accounting_connection(
  p_tenant_id UUID,
  p_legal_entity_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_accounting_connection(
    p_tenant_id, p_legal_entity_id
  );
$$;

ALTER FUNCTION public.read_accounting_connection(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_accounting_connection(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_accounting_connection(UUID, UUID)
  TO authenticated;

CREATE FUNCTION public.begin_accounting_connection(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_provider TEXT,
  p_environment TEXT,
  p_scopes TEXT[],
  p_state_sha256 TEXT,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.begin_accounting_connection(
    p_tenant_id, p_legal_entity_id, p_provider, p_environment, p_scopes, p_state_sha256, p_correlation_id
  );
$$;

ALTER FUNCTION public.begin_accounting_connection(UUID, UUID, TEXT, TEXT, TEXT[], TEXT, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.begin_accounting_connection(UUID, UUID, TEXT, TEXT, TEXT[], TEXT, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.begin_accounting_connection(UUID, UUID, TEXT, TEXT, TEXT[], TEXT, UUID)
  TO authenticated;

CREATE FUNCTION public.consume_accounting_connection(
  p_tenant_id UUID,
  p_provider TEXT,
  p_environment TEXT,
  p_state_sha256 TEXT,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.consume_accounting_connection(
    p_tenant_id, p_provider, p_environment, p_state_sha256, p_correlation_id
  );
$$;

ALTER FUNCTION public.consume_accounting_connection(UUID, TEXT, TEXT, TEXT, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.consume_accounting_connection(UUID, TEXT, TEXT, TEXT, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.consume_accounting_connection(UUID, TEXT, TEXT, TEXT, UUID)
  TO authenticated;

CREATE FUNCTION public.stage_accounting_connection(
  p_tenant_id UUID,
  p_attempt_id UUID,
  p_external_id TEXT,
  p_external_name TEXT,
  p_external_country TEXT,
  p_external_currency TEXT,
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
    p_tenant_id, p_attempt_id, p_external_id, p_external_name, p_external_country, p_external_currency, p_sealed_credentials, p_credential_key_id, p_access_expires_at, p_refresh_expires_at, p_refresh_hard_expires_at, p_correlation_id
  );
$$;

ALTER FUNCTION public.stage_accounting_connection(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TIMESTAMPTZ, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.stage_accounting_connection(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TIMESTAMPTZ, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.stage_accounting_connection(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TIMESTAMPTZ, UUID)
  TO authenticated;

CREATE FUNCTION public.reject_accounting_connection(
  p_tenant_id UUID,
  p_attempt_id UUID,
  p_reason TEXT,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.reject_accounting_connection(
    p_tenant_id, p_attempt_id, p_reason, p_correlation_id
  );
$$;

ALTER FUNCTION public.reject_accounting_connection(UUID, UUID, TEXT, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.reject_accounting_connection(UUID, UUID, TEXT, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reject_accounting_connection(UUID, UUID, TEXT, UUID)
  TO authenticated;

CREATE FUNCTION public.confirm_accounting_connection(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_attempt_id UUID,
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
    p_tenant_id, p_legal_entity_id, p_attempt_id, p_provider, p_environment,
    p_command_id, p_correlation_id
  );
$$;

ALTER FUNCTION public.confirm_accounting_connection(UUID, UUID, UUID, TEXT, TEXT, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.confirm_accounting_connection(UUID, UUID, UUID, TEXT, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.confirm_accounting_connection(UUID, UUID, UUID, TEXT, TEXT, UUID, UUID)
  TO authenticated;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
