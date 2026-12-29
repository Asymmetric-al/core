-- AL-2898, step 6 C2 (ADR-0224, ADR-0240): what a person does with a program that wants to act as
-- one of their agents. No page and no path calls these commands yet, and Core answers no program.
--
-- 1. An administrator's program asks (start_agent_connection), Core stores what the program calls
--    itself (check_agent_client), and the person allows or refuses it (allow_agent_connection,
--    refuse_agent_connection). A request belongs to the person and to the session that began it.
--    Allow needs fresh proof, the person's own agent, a Legal Entity they hold and exactly the
--    rights the page showed. It stores the digest of a code that lives for 60 seconds.
-- 2. Every administrator can end one connection (end_agent_connection), everything of one program
--    (end_program_connections) and every agent (stop_all_agents), and see the connections of an
--    agent (list_agent_connections). Ending needs no fresh proof and no reason.
-- 3. Three triggers end an organization's connections when its web address for agents is no longer
--    the one they were made for. No command takes an address away today (a default Site can't be
--    switched off: sites_check). Whoever builds one takes private.hold_agent_work first, because
--    the triggers run with the address locked.
--
-- Lock order: the person's own request, the agent_work queue, the organization, the person's
-- membership, the agent, the connections. Nobody who holds the queue waits for a request:
-- end_program_connections looks for new codes a second time without waiting.
--
-- Locks of this file: SHARE ROW EXCLUSIVE on public.site_domains and public.sites for CREATE
-- TRIGGER, until it commits: reads go on, writes to them wait. No row is read or written.
--
-- Recovery. One transaction. After commit a second run stops with 42723 at CREATE FUNCTION and
-- changes nothing. This read-only check is true only after commit:
--   SELECT to_regprocedure('public.stop_all_agents(uuid,text)') IS NOT NULL;
-- Down: rollback_20270357366642_al2898_agent_consent_commands.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.lock_own_agent_request(
  p_ctx tenant_guard.command_context,
  p_request_id UUID
)
RETURNS authz.agent_authorization_requests
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_request authz.agent_authorization_requests;
BEGIN
  SELECT request.*
    INTO v_request
    FROM authz.agent_authorization_requests AS request
   WHERE request.tenant_id = p_ctx.tenant_id
     AND request.id = p_request_id
     AND request.assignment_id = p_ctx.assignment_id
     AND request.session_id = private.staff_request_session_id()
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No request with that id' USING ERRCODE = 'P0002';
  END IF;

  RETURN v_request;
END;
$$;

COMMENT ON FUNCTION private.lock_own_agent_request(tenant_guard.command_context, UUID) IS
  'The program''s request with this id, locked, when the same person began it in the same session. Otherwise P0002 with one text, also for another organization''s (AL-2898). EXECUTE for tenant_guard only.';

CREATE FUNCTION private.agent_request_is_open(p_request authz.agent_authorization_requests)
RETURNS BOOLEAN
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT p_request.decision IS NULL AND p_request.expires_at > pg_catalog.clock_timestamp();
$$;

COMMENT ON FUNCTION private.agent_request_is_open(authz.agent_authorization_requests) IS
  'True while nobody has answered a program''s request and its 15 minutes run (AL-2898). EXECUTE for tenant_guard only.';

-- A stop of the agent is final and raises its epoch, so its codes are over. A web address can come
-- back within the minute with the same generation, so the callers compare that themselves.
CREATE FUNCTION private.agent_code_is_open(p_request authz.agent_authorization_requests)
RETURNS BOOLEAN
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT p_request.decision = 'allowed'
     AND p_request.code_expires_at > pg_catalog.clock_timestamp()
     AND NOT EXISTS (
       SELECT 1 FROM authz.agent_connections AS connection WHERE connection.id = p_request.id
     )
     AND EXISTS (
       SELECT 1
         FROM authz.service_accounts AS agent
        WHERE agent.tenant_id = p_request.tenant_id
          AND agent.id = p_request.service_account_id
          AND agent.is_active
          AND agent.credential_epoch = p_request.credential_epoch
     );
$$;

COMMENT ON FUNCTION private.agent_code_is_open(authz.agent_authorization_requests) IS
  'True while the minute of an allowed request''s code runs, nobody has exchanged it (a connection takes the id of its request) and its agent lives at the same epoch (AL-2898). It counts only while private.agent_home_address is the address it was made for, which the caller compares. EXECUTE for tenant_guard only.';

CREATE FUNCTION private.usable_agent_rights(
  p_tenant_id UUID,
  p_agent_id UUID,
  p_owner_assignment_id UUID,
  p_asked TEXT[]
)
RETURNS TEXT[]
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT COALESCE(
           pg_catalog.array_agg(given.capability ORDER BY given.capability COLLATE "C"),
           ARRAY[]::TEXT[]
         )
    FROM authz.service_account_capability_grants AS given
   WHERE given.tenant_id = p_tenant_id
     AND given.service_account_id = p_agent_id
     AND (given.expires_at IS NULL OR given.expires_at > pg_catalog.clock_timestamp())
     AND given.capability = ANY (authz.agent_capabilities())
     AND given.capability = ANY (authz.assignment_capabilities(p_owner_assignment_id))
     AND (p_asked IS NULL OR given.capability = ANY (p_asked));
$$;

COMMENT ON FUNCTION private.usable_agent_rights(UUID, UUID, UUID, TEXT[]) IS
  'The rights a program may get as an agent: asked for (NULL asks for all), given to the agent, held by its owner and on authz.agent_capabilities(), all at this moment (AL-2898). EXECUTE for tenant_guard only.';

-- The proof stops at the first end it finds, which is enough to refuse. A person reads which one
-- came first. Ends at the same instant go in the order of the proof.
CREATE FUNCTION private.first_agent_connection_end(
  p_connection authz.agent_connections,
  OUT ended_at TIMESTAMPTZ,
  OUT cause TEXT
)
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT COALESCE(earliest.ended_at, state.ended_at), COALESCE(earliest.cause, state.cause)
    FROM private.agent_connection_state(p_connection) AS state
    LEFT JOIN LATERAL (
      SELECT possible.ended_at, possible.cause
        FROM (
          SELECT p_connection.expires_at AS ended_at, 'expired' AS cause, 1 AS place
          UNION ALL
          SELECT agent.stopped_at, 'agent_' || agent.stop_cause, 2
            FROM authz.service_accounts AS agent
           WHERE agent.tenant_id = p_connection.tenant_id
             AND agent.id = p_connection.service_account_id
             AND agent.credential_epoch <> p_connection.credential_epoch
          UNION ALL
          SELECT token.refresh_expires_at, 'idle', 3
            FROM authz.agent_tokens AS token
           WHERE token.tenant_id = p_connection.tenant_id
             AND token.connection_id = p_connection.id
             AND token.refresh_used_at IS NULL
        ) AS possible
       WHERE p_connection.end_cause IS NULL
         AND state.cause IS NOT NULL
         AND possible.ended_at <= pg_catalog.clock_timestamp()
       ORDER BY possible.ended_at, possible.place
       LIMIT 1
    ) AS earliest ON TRUE;
$$;

COMMENT ON FUNCTION private.first_agent_connection_end(authz.agent_connections) IS
  'For a person: when a connection first ended and why, or NULL while private.agent_connection_state says it lives (AL-2898). Never for a proof. EXECUTE for tenant_guard only.';

ALTER FUNCTION private.lock_own_agent_request(tenant_guard.command_context, UUID) OWNER TO postgres;
ALTER FUNCTION private.agent_request_is_open(authz.agent_authorization_requests) OWNER TO postgres;
ALTER FUNCTION private.agent_code_is_open(authz.agent_authorization_requests) OWNER TO postgres;
ALTER FUNCTION private.usable_agent_rights(UUID, UUID, UUID, TEXT[]) OWNER TO postgres;
ALTER FUNCTION private.first_agent_connection_end(authz.agent_connections) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.lock_own_agent_request(tenant_guard.command_context, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.agent_request_is_open(authz.agent_authorization_requests)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.agent_code_is_open(authz.agent_authorization_requests)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.usable_agent_rights(UUID, UUID, UUID, TEXT[])
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.first_agent_connection_end(authz.agent_connections)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.lock_own_agent_request(tenant_guard.command_context, UUID) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.agent_request_is_open(authz.agent_authorization_requests) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.agent_code_is_open(authz.agent_authorization_requests) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.usable_agent_rights(UUID, UUID, UUID, TEXT[]) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.first_agent_connection_end(authz.agent_connections) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.start_agent_connection(
  p_tenant_id UUID,
  p_request_id UUID,
  p_client_id TEXT,
  p_redirect_uri TEXT,
  p_state TEXT,
  p_challenge TEXT,
  p_capabilities TEXT[],
  p_address TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_session UUID;
  v_host TEXT;
  v_home RECORD;
  v_now TIMESTAMPTZ;
  v_request authz.agent_authorization_requests;
  v_entities JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'people.manage_members');
  v_session := private.staff_request_session_id();

  IF v_session IS NULL THEN
    RAISE EXCEPTION 'Staff verification required.' USING ERRCODE = '42501', HINT = 'SESSION_EXPIRED';
  END IF;

  IF p_request_id IS NULL OR p_client_id IS NULL OR p_redirect_uri IS NULL OR p_challenge IS NULL THEN
    RAISE EXCEPTION 'The request''s id, program, redirect and challenge are required'
      USING ERRCODE = '22004';
  END IF;

  -- The host is what a person knows the program by, so a program without a real one can't ask.
  -- "asym" is the command line of this organization's own Asym.
  v_host := private.agent_client_host(p_client_id);

  IF (p_client_id = 'asym'
      OR pg_catalog.octet_length(v_host) <= 253
         AND v_host COLLATE "C" ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$'
     ) IS NOT TRUE THEN
    RAISE EXCEPTION 'The program''s id must be an https address on the usual port'
      USING ERRCODE = '22023';
  END IF;

  IF pg_catalog.octet_length(pg_catalog.array_to_string(p_capabilities, ' ')) > 2000 THEN
    RAISE EXCEPTION 'The program asks for too many rights' USING ERRCODE = '22023';
  END IF;

  SELECT home.host, home.generation
    INTO v_home
    FROM private.agent_home_address(v_ctx.tenant_id) AS home;

  IF (private.agent_request_host(p_address) = v_home.host) IS NOT TRUE THEN
    RAISE EXCEPTION 'This is not the address agents of this organization use'
      USING ERRCODE = '55000', HINT = 'AGENT_ADDRESS_CHANGED';
  END IF;

  -- Two questions at once must not both count the same free place.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('agent_requests:' || v_ctx.assignment_id::TEXT, 0));

  IF NOT EXISTS (
    SELECT 1
      FROM authz.agent_authorization_requests AS request
     WHERE request.tenant_id = v_ctx.tenant_id
       AND request.id = p_request_id
  ) THEN
    -- Clean-up takes an old request and keeps the connection it made. A code under that id would
    -- count as used already, so nobody could ever exchange it.
    IF EXISTS (
      SELECT 1
        FROM authz.agent_connections AS connection
       WHERE connection.tenant_id = v_ctx.tenant_id
         AND connection.id = p_request_id
    ) THEN
      RAISE EXCEPTION 'No request with that id' USING ERRCODE = 'P0002';
    END IF;

    v_now := pg_catalog.clock_timestamp();

    IF (
      SELECT pg_catalog.count(*)
        FROM authz.agent_authorization_requests AS request
       WHERE request.tenant_id = v_ctx.tenant_id
         AND request.assignment_id = v_ctx.assignment_id
         AND request.created_at > v_now - INTERVAL '1 hour'
    ) >= 20 THEN
      RAISE EXCEPTION 'Too many programs asked in the last hour; try again later'
        USING ERRCODE = '55000', HINT = 'AGENT_REQUEST_LIMIT';
    END IF;

    INSERT INTO authz.agent_authorization_requests (
      id, tenant_id, assignment_id, session_id, client_id, redirect_uri, client_state,
      code_challenge, capabilities_asked, issued_for_host, host_generation, created_at, expires_at
    )
    VALUES (
      p_request_id, v_ctx.tenant_id, v_ctx.assignment_id, v_session, p_client_id, p_redirect_uri,
      p_state, p_challenge, p_capabilities, v_home.host, v_home.generation, v_now,
      v_now + INTERVAL '15 minutes'
    )
    ON CONFLICT (id) DO NOTHING;
  END IF;

  -- The id may belong to another organization, whose rows this role cannot see, or to an earlier
  -- question of this program: a reload sends the same id and the same values.
  SELECT request.*
    INTO v_request
    FROM authz.agent_authorization_requests AS request
   WHERE request.tenant_id = v_ctx.tenant_id
     AND request.id = p_request_id
     AND request.assignment_id = v_ctx.assignment_id
     AND request.session_id = v_session
     AND request.client_id = p_client_id
     AND request.redirect_uri = p_redirect_uri
     AND request.client_state IS NOT DISTINCT FROM p_state
     AND request.code_challenge = p_challenge
     AND request.capabilities_asked IS NOT DISTINCT FROM p_capabilities
     AND request.issued_for_host = v_home.host
     AND request.host_generation = v_home.generation;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No request with that id' USING ERRCODE = 'P0002';
  END IF;

  SELECT COALESCE(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object('id', entity.id, 'name', entity.name)
             ORDER BY entity.name, entity.id
           ),
           '[]'::JSONB
         )
    INTO v_entities
    FROM (
      SELECT le.id, COALESCE(NULLIF(pg_catalog.btrim(le.legal_name), ''), le.name) AS name
        FROM public.legal_entities AS le
       WHERE le.tenant_id = v_ctx.tenant_id
         AND le.id = ANY (authz.assignment_legal_entities(v_ctx.assignment_id))
    ) AS entity;

  RETURN pg_catalog.jsonb_build_object(
    'request_id', v_request.id,
    'is_open', private.agent_request_is_open(v_request),
    'expires_at', v_request.expires_at,
    'client_host', private.agent_client_host(v_request.client_id),
    'client_name', v_request.client_name,
    'capabilities_asked', pg_catalog.to_jsonb(v_request.capabilities_asked),
    'address', v_request.issued_for_host,
    'legal_entities', v_entities
  );
END;
$$;

COMMENT ON FUNCTION tenant_guard.start_agent_connection(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT[], TEXT) IS
  'Human command (ADR-0240, AL-2898): keeps for 15 minutes what a program asks for, for this person and this session. Needs people.manage_members. The caller chooses the id: the same question again gets the same answer, and any other use of the id P0002. At most 20 an hour for one assignment. It gives the program nothing.';

CREATE FUNCTION tenant_guard.check_agent_client(
  p_tenant_id UUID,
  p_request_id UUID,
  p_client_name TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_request authz.agent_authorization_requests;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'people.manage_members');
  v_request := private.lock_own_agent_request(v_ctx, p_request_id);

  IF v_request.client_read_at IS NULL THEN
    IF NOT private.agent_request_is_open(v_request) THEN
      RAISE EXCEPTION 'This request is over; start again in the program'
        USING ERRCODE = '55000', HINT = 'AGENT_REQUEST_OVER';
    END IF;

    IF p_client_name IS NULL THEN
      RAISE EXCEPTION 'The program''s name is required' USING ERRCODE = '22004';
    END IF;

    IF private.normalize_safety_text(p_client_name) IS NULL THEN
      RAISE EXCEPTION 'The program''s name shows nothing' USING ERRCODE = '22023';
    END IF;

    UPDATE authz.agent_authorization_requests AS request
       SET client_name = p_client_name,
           client_read_at = pg_catalog.clock_timestamp()
     WHERE request.tenant_id = v_ctx.tenant_id
       AND request.id = p_request_id
    RETURNING request.* INTO v_request;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'request_id', v_request.id,
    'client_host', private.agent_client_host(v_request.client_id),
    'client_name', v_request.client_name
  );
END;
$$;

COMMENT ON FUNCTION tenant_guard.check_agent_client(UUID, UUID, TEXT) IS
  'Human command (ADR-0240, AL-2898): stores once what the program calls itself, after Core has read the program''s own document. A second call changes nothing. The name is a claim and gives no right: an administrator can call this directly. Needs people.manage_members.';

CREATE FUNCTION tenant_guard.allow_agent_connection(
  p_tenant_id UUID,
  p_request_id UUID,
  p_agent_id UUID,
  p_legal_entity_id UUID,
  p_capabilities TEXT[],
  p_code_digest BYTEA
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_request authz.agent_authorization_requests;
  v_agent RECORD;
  v_home RECORD;
  v_rights TEXT[];
  v_decided_at TIMESTAMPTZ;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'people.manage_members');
  PERFORM private.require_fresh_staff_proof(v_ctx.tenant_id, v_ctx.actor_id);

  IF p_agent_id IS NULL OR p_legal_entity_id IS NULL OR p_capabilities IS NULL
     OR pg_catalog.octet_length(p_code_digest) IS DISTINCT FROM 32 THEN
    RAISE EXCEPTION 'The agent, the Legal Entity, the rights and the digest of a code are required'
      USING ERRCODE = '22004';
  END IF;

  v_request := private.lock_own_agent_request(v_ctx, p_request_id);

  IF NOT private.agent_request_is_open(v_request) THEN
    RAISE EXCEPTION 'This request is over; start again in the program'
      USING ERRCODE = '55000', HINT = 'AGENT_REQUEST_OVER';
  END IF;

  IF v_request.client_read_at IS NULL THEN
    RAISE EXCEPTION 'Core has not read who this program is'
      USING ERRCODE = '55000', HINT = 'AGENT_PROGRAM_UNREAD';
  END IF;

  PERFORM private.hold_agent_work(v_ctx.tenant_id);
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'people.manage_members');

  SELECT agent.owner_membership_id, agent.display_name, agent.is_active, agent.credential_epoch
    INTO v_agent
    FROM authz.service_accounts AS agent
   WHERE agent.tenant_id = v_ctx.tenant_id
     AND agent.id = p_agent_id
     FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No agent with that id in this organization' USING ERRCODE = 'P0002';
  END IF;

  IF v_agent.owner_membership_id <> v_ctx.assignment_id THEN
    RAISE EXCEPTION 'Only the person who made this agent, in the role they made it with, can connect a program to it'
      USING ERRCODE = '42501', HINT = 'AGENT_NOT_YOURS';
  END IF;

  IF NOT v_agent.is_active THEN
    RAISE EXCEPTION 'This agent was stopped; make a new one'
      USING ERRCODE = '55000', HINT = 'AGENT_STOPPED';
  END IF;

  SELECT home.host, home.generation
    INTO v_home
    FROM private.agent_home_address(v_ctx.tenant_id) AS home;

  IF (v_home.host = v_request.issued_for_host AND v_home.generation = v_request.host_generation) IS NOT TRUE THEN
    RAISE EXCEPTION 'The organization''s web address has changed; start again in the program'
      USING ERRCODE = '55000', HINT = 'AGENT_ADDRESS_CHANGED';
  END IF;

  IF (p_legal_entity_id = ANY (authz.assignment_legal_entities(v_ctx.assignment_id))) IS NOT TRUE THEN
    RAISE EXCEPTION 'You can connect a program only to a Legal Entity you work in'
      USING ERRCODE = '42501', HINT = 'AGENT_ENTITY_NOT_HELD';
  END IF;

  -- What the page showed is what is allowed, or nothing is.
  v_rights := private.usable_agent_rights(
    v_ctx.tenant_id, p_agent_id, v_ctx.assignment_id, v_request.capabilities_asked
  );

  IF pg_catalog.cardinality(v_rights) = 0
     OR NOT (
       v_rights OPERATOR(pg_catalog.@>) p_capabilities
       AND v_rights OPERATOR(pg_catalog.<@) p_capabilities
     ) THEN
    RAISE EXCEPTION 'The rights this agent can use have changed; look at them again'
      USING ERRCODE = '55000', HINT = 'AGENT_RIGHT_NOT_USABLE';
  END IF;

  IF (
    SELECT pg_catalog.count(*)
      FROM authz.agent_connections AS connection
     CROSS JOIN LATERAL private.agent_connection_state(connection) AS state
     WHERE connection.tenant_id = v_ctx.tenant_id
       AND connection.service_account_id = p_agent_id
       AND state.cause IS NULL
  ) + (
    SELECT pg_catalog.count(*)
      FROM authz.agent_authorization_requests AS other
     WHERE other.tenant_id = v_ctx.tenant_id
       AND other.service_account_id = p_agent_id
       AND other.issued_for_host = v_home.host
       AND other.host_generation = v_home.generation
       AND private.agent_code_is_open(other)
  ) >= 5 THEN
    RAISE EXCEPTION 'This agent already has 5 connections; end one first'
      USING ERRCODE = '55000', HINT = 'AGENT_CONNECTION_LIMIT';
  END IF;

  -- The request or the person's proof can expire in the queue or while waiting for a row.
  v_decided_at := pg_catalog.clock_timestamp();
  IF v_request.expires_at <= v_decided_at THEN
    RAISE EXCEPTION 'This request is over; start again in the program'
      USING ERRCODE = '55000', HINT = 'AGENT_REQUEST_OVER';
  END IF;
  PERFORM private.require_fresh_staff_proof(v_ctx.tenant_id, v_ctx.actor_id);

  -- The foreign key and unique digest can make this UPDATE wait too. The row must have
  -- both timestamps, so keep the code closed until the checks below have passed.
  UPDATE authz.agent_authorization_requests AS request
     SET decision = 'allowed',
         decided_at = v_decided_at,
         service_account_id = p_agent_id,
         credential_epoch = v_agent.credential_epoch,
         legal_entity_id = p_legal_entity_id,
         capabilities = v_rights,
         code_digest = p_code_digest,
         code_expires_at = v_decided_at
   WHERE request.tenant_id = v_ctx.tenant_id
     AND request.id = p_request_id;

  -- Start the minute only after those waits. An error rolls back the whole decision.
  v_decided_at := pg_catalog.clock_timestamp();
  IF NOT FOUND OR v_request.expires_at <= v_decided_at THEN
    RAISE EXCEPTION 'This request is over; start again in the program'
      USING ERRCODE = '55000', HINT = 'AGENT_REQUEST_OVER';
  END IF;

  PERFORM private.require_fresh_staff_proof(v_ctx.tenant_id, v_ctx.actor_id);
  IF v_rights IS DISTINCT FROM private.usable_agent_rights(
    v_ctx.tenant_id, p_agent_id, v_ctx.assignment_id, v_request.capabilities_asked
  ) THEN
    RAISE EXCEPTION 'The rights this agent can use have changed; look at them again'
      USING ERRCODE = '55000', HINT = 'AGENT_RIGHT_NOT_USABLE';
  END IF;

  UPDATE authz.agent_authorization_requests AS request
     SET decided_at = v_decided_at,
         code_expires_at = v_decided_at + INTERVAL '60 seconds'
   WHERE request.tenant_id = v_ctx.tenant_id
     AND request.id = p_request_id
  RETURNING request.* INTO v_request;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'agent_connection_allowed',
    'service_account',
    p_agent_id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'connection_id', v_request.id,
      'name', v_agent.display_name,
      'client_host', private.agent_client_host(v_request.client_id),
      'client_name', v_request.client_name,
      'legal_entity_id', p_legal_entity_id,
      'capabilities', pg_catalog.to_jsonb(v_rights),
      'address', v_request.issued_for_host
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'request_id', v_request.id,
    'redirect_uri', v_request.redirect_uri,
    'state', v_request.client_state,
    'code_expires_at', v_request.code_expires_at
  );
END;
$$;

COMMENT ON FUNCTION tenant_guard.allow_agent_connection(UUID, UUID, UUID, UUID, TEXT[], BYTEA) IS
  'Human command (ADR-0240, AL-2898): lets a program connect as the caller''s own live agent, for one Legal Entity the caller holds and exactly the rights named, which must be all it can use now. Needs people.manage_members and fresh proof, in the session that began the request. Keeps the digest of a code for 60 seconds. At most 5 live connections and open codes for one agent.';

CREATE FUNCTION tenant_guard.refuse_agent_connection(p_tenant_id UUID, p_request_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_request authz.agent_authorization_requests;
  v_decided_at TIMESTAMPTZ;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'people.manage_members');
  v_request := private.lock_own_agent_request(v_ctx, p_request_id);

  IF v_request.decision IS DISTINCT FROM 'refused' THEN
    v_decided_at := pg_catalog.clock_timestamp();
    IF v_request.decision IS NOT NULL OR v_request.expires_at <= v_decided_at THEN
      RAISE EXCEPTION 'This request is over; start again in the program'
        USING ERRCODE = '55000', HINT = 'AGENT_REQUEST_OVER';
    END IF;

    UPDATE authz.agent_authorization_requests AS request
       SET decision = 'refused',
           decided_at = v_decided_at
     WHERE request.tenant_id = v_ctx.tenant_id
       AND request.id = p_request_id;
  END IF;

  -- Until Core has read the program's document, nobody has checked this address (RFC 6749,
  -- section 4.1.2.1), so the browser stays on Core.
  RETURN pg_catalog.jsonb_build_object(
    'request_id', v_request.id,
    'redirect_uri', CASE WHEN v_request.client_read_at IS NOT NULL THEN v_request.redirect_uri END,
    'state', CASE WHEN v_request.client_read_at IS NOT NULL THEN v_request.client_state END
  );
END;
$$;

COMMENT ON FUNCTION tenant_guard.refuse_agent_connection(UUID, UUID) IS
  'Human command (ADR-0240, AL-2898): ends the caller''s own open request of a program. Again: the same answer. redirect_uri and state are null while Core has not read who the program is. Needs people.manage_members.';

CREATE FUNCTION tenant_guard.end_agent_connection(p_tenant_id UUID, p_connection_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_connection authz.agent_connections;
  v_over RECORD;
  v_changed BOOLEAN;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'people.manage_members');
  v_changed := false;

  SELECT connection.*
    INTO v_connection
    FROM authz.agent_connections AS connection
   WHERE connection.tenant_id = v_ctx.tenant_id
     AND connection.id = p_connection_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No connection with that id in this organization' USING ERRCODE = 'P0002';
  END IF;

  IF (SELECT state.cause IS NULL FROM private.agent_connection_state(v_connection) AS state) THEN
    PERFORM private.hold_agent_work(v_ctx.tenant_id);
    PERFORM tenant_guard.lock_live_assignment(v_ctx, 'people.manage_members');
    v_changed := private.close_agent_connection(
      v_ctx.tenant_id, p_connection_id, 'person', v_ctx.actor_id
    );

    SELECT connection.*
      INTO v_connection
      FROM authz.agent_connections AS connection
     WHERE connection.tenant_id = v_ctx.tenant_id
       AND connection.id = p_connection_id;
  END IF;

  SELECT over.ended_at, over.cause
    INTO v_over
    FROM private.first_agent_connection_end(v_connection) AS over;

  RETURN pg_catalog.jsonb_build_object(
    'changed', v_changed,
    'connection_id', p_connection_id,
    'ended_at', v_over.ended_at,
    'end_cause', v_over.cause
  );
END;
$$;

COMMENT ON FUNCTION tenant_guard.end_agent_connection(UUID, UUID) IS
  'Human command (ADR-0240, AL-2898): ends one connection of a program for good, by any administrator of the organization. Needs people.manage_members and no fresh proof, because ending must be quick. One that is over answers changed: false with the end that list_agent_connections shows, and waits for nobody.';

CREATE FUNCTION tenant_guard.end_program_connections(p_tenant_id UUID, p_client_id TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_home RECORD;
  v_code RECORD;
  v_id UUID;
  v_codes INTEGER;
  v_codes_of_lost_address INTEGER;
  v_connections INTEGER;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'people.manage_members');
  v_codes := 0;
  v_codes_of_lost_address := 0;
  v_connections := 0;

  IF p_client_id IS NULL THEN
    RAISE EXCEPTION 'The program is required' USING ERRCODE = '22004';
  END IF;

  -- Wait for the exchanges under way before taking the queue they need.
  PERFORM 1
     FROM authz.agent_authorization_requests AS request
    WHERE request.tenant_id = v_ctx.tenant_id
      AND request.client_id = p_client_id
      AND private.agent_code_is_open(request)
    ORDER BY request.id
      FOR UPDATE;

  PERFORM private.hold_agent_work(v_ctx.tenant_id);
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'people.manage_members');

  SELECT home.host, home.generation
    INTO v_home
    FROM private.agent_home_address(v_ctx.tenant_id) AS home;

  -- Look again: somebody may have allowed this program while this command waited. An exchange that
  -- holds the row now waits for the queue, so waiting for it would never end: 55P03, try again.
  -- A code for an address that is away ends too, because the address may come back. Nobody can use
  -- it now, so it isn't counted as open.
  FOR v_code IN
    SELECT request.id,
           (request.issued_for_host = v_home.host
            AND request.host_generation = v_home.generation) IS TRUE AS counts
      FROM authz.agent_authorization_requests AS request
     WHERE request.tenant_id = v_ctx.tenant_id
       AND request.client_id = p_client_id
       AND private.agent_code_is_open(request)
     ORDER BY request.id
       FOR UPDATE NOWAIT
  LOOP
    UPDATE authz.agent_authorization_requests AS request
       SET code_expires_at = pg_catalog.clock_timestamp()
     WHERE request.tenant_id = v_ctx.tenant_id
       AND request.id = v_code.id;
    IF v_code.counts THEN
      v_codes := v_codes + 1;
    ELSE
      v_codes_of_lost_address := v_codes_of_lost_address + 1;
    END IF;
  END LOOP;

  FOR v_id IN
    SELECT connection.id
      FROM authz.agent_connections AS connection
     WHERE connection.tenant_id = v_ctx.tenant_id
       AND connection.client_id = p_client_id
     ORDER BY connection.id
  LOOP
    IF private.close_agent_connection(v_ctx.tenant_id, v_id, 'person', v_ctx.actor_id) THEN
      v_connections := v_connections + 1;
    END IF;
  END LOOP;

  IF v_codes + v_codes_of_lost_address + v_connections > 0 THEN
    INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
    VALUES (
      v_ctx.tenant_id,
      v_ctx.actor_id,
      'agent_program_ended',
      'agent_program',
      private.agent_client_host(p_client_id),
      pg_catalog.jsonb_build_object(
        'assignment_id', v_ctx.assignment_id,
        'client_id', p_client_id,
        'connections', v_connections,
        'codes', v_codes,
        'codes_of_lost_address', v_codes_of_lost_address
      )
    );
  END IF;

  RETURN pg_catalog.jsonb_build_object('connections', v_connections, 'codes', v_codes);
END;
$$;

COMMENT ON FUNCTION tenant_guard.end_program_connections(UUID, TEXT) IS
  'Human command (ADR-0240, AL-2898): ends every live connection of one program in the organization and every code it could still exchange, by any administrator, and answers how many of each were open. Needs people.manage_members and no fresh proof. 55P03 when a code of the program is being exchanged at that instant: call again.';

CREATE FUNCTION tenant_guard.stop_all_agents(p_tenant_id UUID, p_reason TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_reason TEXT;
  v_id UUID;
  v_stopped INTEGER;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'people.manage_members');
  v_stopped := 0;

  -- As in stop_agent, before the queue and also when no agent is live.
  v_reason := NULLIF(
    pg_catalog.regexp_replace(COALESCE(p_reason, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g'),
    ''
  );
  IF pg_catalog.char_length(v_reason) > 500 THEN
    RAISE EXCEPTION 'The reason is too long' USING ERRCODE = '22023';
  END IF;

  PERFORM private.hold_agent_work(v_ctx.tenant_id);
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'people.manage_members');

  FOR v_id IN
    SELECT agent.id
      FROM authz.service_accounts AS agent
     WHERE agent.tenant_id = v_ctx.tenant_id
       AND agent.is_active
     ORDER BY agent.id
  LOOP
    IF (tenant_guard.stop_agent(p_tenant_id, v_id, v_reason) ->> 'changed')::BOOLEAN THEN
      v_stopped := v_stopped + 1;
    END IF;
  END LOOP;

  IF v_stopped > 0 THEN
    INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
    VALUES (
      v_ctx.tenant_id,
      v_ctx.actor_id,
      'agents_all_stopped',
      'tenant',
      v_ctx.tenant_id::TEXT,
      pg_catalog.jsonb_build_object('assignment_id', v_ctx.assignment_id, 'agents', v_stopped)
    );
  END IF;

  RETURN pg_catalog.jsonb_build_object('stopped', v_stopped);
END;
$$;

COMMENT ON FUNCTION tenant_guard.stop_all_agents(UUID, TEXT) IS
  'Human command (ADR-0240, AL-2898): stops every live agent of the organization for good, each as tenant_guard.stop_agent does, by any administrator. Needs people.manage_members and no fresh proof. Afterwards administrators can make new agents.';

CREATE FUNCTION tenant_guard.list_agent_connections(p_tenant_id UUID, p_agent_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_connections JSONB;
  v_has_more BOOLEAN;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'people.manage_members');

  PERFORM 1
     FROM authz.service_accounts AS agent
    WHERE agent.tenant_id = v_ctx.tenant_id
      AND agent.id = p_agent_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No agent with that id in this organization' USING ERRCODE = 'P0002';
  END IF;

  SELECT COALESCE(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'connection_id', shown.id,
               'client_id', shown.client_id,
               'client_host', private.agent_client_host(shown.client_id),
               'client_name', shown.client_name,
               'legal_entity_id', shown.legal_entity_id,
               'legal_entity_name', shown.entity_name,
               'capabilities', pg_catalog.to_jsonb(shown.capabilities),
               'allowed_by_name', NULLIF(private.profile_display_name(shown.user_id), shown.user_id::TEXT),
               'connected_at', shown.created_at,
               'expires_at', shown.expires_at,
               'refreshed_at', shown.refreshed_at,
               'ended_at', shown.ended_at,
               'end_cause', shown.cause
             ) ORDER BY shown.cause IS NOT NULL, shown.created_at DESC, shown.id
           ),
           '[]'::JSONB
         )
    INTO v_connections
    FROM (
      SELECT connection.id, connection.client_id, connection.client_name, connection.capabilities,
             connection.legal_entity_id, connection.created_at, connection.expires_at,
             COALESCE(NULLIF(pg_catalog.btrim(entity.legal_name), ''), entity.name) AS entity_name,
             person.user_id, newest.refreshed_at, over.ended_at, over.cause
        FROM authz.agent_connections AS connection
        JOIN public.legal_entities AS entity
          ON entity.tenant_id = connection.tenant_id
         AND entity.id = connection.legal_entity_id
        JOIN authz.memberships AS person
          ON person.tenant_id = connection.tenant_id
         AND person.id = connection.allowed_by_assignment_id
       CROSS JOIN LATERAL private.first_agent_connection_end(connection) AS over
       CROSS JOIN LATERAL (
         SELECT pg_catalog.max(token.created_at) AS refreshed_at
           FROM authz.agent_tokens AS token
          WHERE token.tenant_id = connection.tenant_id
            AND token.connection_id = connection.id
       ) AS newest
       WHERE connection.tenant_id = v_ctx.tenant_id
         AND connection.service_account_id = p_agent_id
         AND (over.cause IS NULL
              OR COALESCE(over.ended_at, connection.expires_at) > pg_catalog.now() - INTERVAL '90 days')
       ORDER BY over.cause IS NOT NULL, connection.created_at DESC, connection.id
       LIMIT 101
    ) AS shown;

  v_has_more := pg_catalog.jsonb_array_length(v_connections) > 100;
  RETURN pg_catalog.jsonb_build_object(
    'connections', CASE WHEN v_has_more THEN v_connections - 100 ELSE v_connections END,
    'has_more', v_has_more
  );
END;
$$;

COMMENT ON FUNCTION tenant_guard.list_agent_connections(UUID, UUID) IS
  'Human read (ADR-0240, AL-2898). Returns up to 100 connections for one agent, live first, then those that ended in the last 90 days. Each group starts with the most recently created connection. has_more is true if the limit omits any eligible connection. Needs people.manage_members. end_cause is null while the connection lives. It shows no digest.';

REVOKE ALL ON FUNCTION tenant_guard.start_agent_connection(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT[], TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tenant_guard.check_agent_client(UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tenant_guard.allow_agent_connection(UUID, UUID, UUID, UUID, TEXT[], BYTEA)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tenant_guard.refuse_agent_connection(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tenant_guard.end_agent_connection(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tenant_guard.end_program_connections(UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tenant_guard.stop_all_agents(UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tenant_guard.list_agent_connections(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.start_agent_connection(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT[], TEXT)
  TO authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.check_agent_client(UUID, UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.allow_agent_connection(UUID, UUID, UUID, UUID, TEXT[], BYTEA)
  TO authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.refuse_agent_connection(UUID, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.end_agent_connection(UUID, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.end_program_connections(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.stop_all_agents(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.list_agent_connections(UUID, UUID) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.start_agent_connection(
  p_tenant_id UUID,
  p_request_id UUID,
  p_client_id TEXT,
  p_redirect_uri TEXT,
  p_state TEXT,
  p_challenge TEXT,
  p_capabilities TEXT[],
  p_address TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.start_agent_connection(
    p_tenant_id, p_request_id, p_client_id, p_redirect_uri, p_state, p_challenge, p_capabilities, p_address
  );
$$;
COMMENT ON FUNCTION public.start_agent_connection(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT[], TEXT) IS
  'Wrapper of tenant_guard.start_agent_connection for the Data API (AL-2898). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.start_agent_connection(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT[], TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.start_agent_connection(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT[], TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.start_agent_connection(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT[], TEXT) TO authenticated;

CREATE FUNCTION public.check_agent_client(
  p_tenant_id UUID,
  p_request_id UUID,
  p_client_name TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.check_agent_client(
    p_tenant_id, p_request_id, p_client_name
  );
$$;
COMMENT ON FUNCTION public.check_agent_client(UUID, UUID, TEXT) IS
  'Wrapper of tenant_guard.check_agent_client for the Data API (AL-2898). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.check_agent_client(UUID, UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.check_agent_client(UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.check_agent_client(UUID, UUID, TEXT) TO authenticated;

CREATE FUNCTION public.allow_agent_connection(
  p_tenant_id UUID,
  p_request_id UUID,
  p_agent_id UUID,
  p_legal_entity_id UUID,
  p_capabilities TEXT[],
  p_code_digest BYTEA
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.allow_agent_connection(
    p_tenant_id, p_request_id, p_agent_id, p_legal_entity_id, p_capabilities, p_code_digest
  );
$$;
COMMENT ON FUNCTION public.allow_agent_connection(UUID, UUID, UUID, UUID, TEXT[], BYTEA) IS
  'Wrapper of tenant_guard.allow_agent_connection for the Data API (AL-2898). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.allow_agent_connection(UUID, UUID, UUID, UUID, TEXT[], BYTEA) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.allow_agent_connection(UUID, UUID, UUID, UUID, TEXT[], BYTEA)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.allow_agent_connection(UUID, UUID, UUID, UUID, TEXT[], BYTEA) TO authenticated;

CREATE FUNCTION public.refuse_agent_connection(
  p_tenant_id UUID,
  p_request_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.refuse_agent_connection(
    p_tenant_id, p_request_id
  );
$$;
COMMENT ON FUNCTION public.refuse_agent_connection(UUID, UUID) IS
  'Wrapper of tenant_guard.refuse_agent_connection for the Data API (AL-2898). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.refuse_agent_connection(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.refuse_agent_connection(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.refuse_agent_connection(UUID, UUID) TO authenticated;

CREATE FUNCTION public.end_agent_connection(
  p_tenant_id UUID,
  p_connection_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.end_agent_connection(
    p_tenant_id, p_connection_id
  );
$$;
COMMENT ON FUNCTION public.end_agent_connection(UUID, UUID) IS
  'Wrapper of tenant_guard.end_agent_connection for the Data API (AL-2898). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.end_agent_connection(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.end_agent_connection(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.end_agent_connection(UUID, UUID) TO authenticated;

CREATE FUNCTION public.end_program_connections(
  p_tenant_id UUID,
  p_client_id TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.end_program_connections(
    p_tenant_id, p_client_id
  );
$$;
COMMENT ON FUNCTION public.end_program_connections(UUID, TEXT) IS
  'Wrapper of tenant_guard.end_program_connections for the Data API (AL-2898). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.end_program_connections(UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.end_program_connections(UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.end_program_connections(UUID, TEXT) TO authenticated;

CREATE FUNCTION public.stop_all_agents(
  p_tenant_id UUID,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.stop_all_agents(
    p_tenant_id, p_reason
  );
$$;
COMMENT ON FUNCTION public.stop_all_agents(UUID, TEXT) IS
  'Wrapper of tenant_guard.stop_all_agents for the Data API (AL-2898). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.stop_all_agents(UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.stop_all_agents(UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.stop_all_agents(UUID, TEXT) TO authenticated;

CREATE FUNCTION public.list_agent_connections(
  p_tenant_id UUID,
  p_agent_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.list_agent_connections(
    p_tenant_id, p_agent_id
  );
$$;
COMMENT ON FUNCTION public.list_agent_connections(UUID, UUID) IS
  'Wrapper of tenant_guard.list_agent_connections for the Data API (AL-2898). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.list_agent_connections(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.list_agent_connections(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.list_agent_connections(UUID, UUID) TO authenticated;

CREATE FUNCTION private.end_connections_of_lost_address()
RETURNS TRIGGER
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_home RECORD;
  v_id UUID;
BEGIN
  SELECT home.host, home.generation
    INTO v_home
    FROM private.agent_home_address(OLD.tenant_id) AS home;

  FOR v_id IN
    SELECT connection.id
      FROM authz.agent_connections AS connection
     WHERE connection.tenant_id = OLD.tenant_id
       AND connection.end_cause IS NULL
       AND (connection.issued_for_host = v_home.host
            AND connection.host_generation = v_home.generation) IS NOT TRUE
     ORDER BY connection.id
  LOOP
    PERFORM private.close_agent_connection(OLD.tenant_id, v_id, 'address_lost', auth.uid());
  END LOOP;

  RETURN NULL;
END;
$$;

COMMENT ON FUNCTION private.end_connections_of_lost_address() IS
  'Trigger function on public.site_domains and public.sites (ADR-0240, AL-2898): ends for good every live connection whose address is no longer private.agent_home_address, with one audit row each, in the transaction of the change. It takes no queue, because it runs with the address locked: whoever changes or takes away an address calls private.hold_agent_work first, or requests that overlap could hold the change off.';

ALTER FUNCTION private.end_connections_of_lost_address() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.end_connections_of_lost_address()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER site_domains_end_agent_connections
  AFTER UPDATE ON public.site_domains
  FOR EACH ROW
  WHEN (
    OLD.state = 'active'
    AND (NEW.state, NEW.host, NEW.generation, NEW.tenant_id, NEW.site_id, NEW.surfaces)
        IS DISTINCT FROM (OLD.state, OLD.host, OLD.generation, OLD.tenant_id, OLD.site_id, OLD.surfaces)
  )
  EXECUTE FUNCTION private.end_connections_of_lost_address();

CREATE TRIGGER site_domains_removed_end_agent_connections
  AFTER DELETE ON public.site_domains
  FOR EACH ROW
  WHEN (OLD.state = 'active')
  EXECUTE FUNCTION private.end_connections_of_lost_address();

CREATE TRIGGER sites_end_agent_connections
  AFTER UPDATE ON public.sites
  FOR EACH ROW
  WHEN (
    OLD.is_default
    AND (NEW.primary_domain, NEW.is_default) IS DISTINCT FROM (OLD.primary_domain, OLD.is_default)
  )
  EXECUTE FUNCTION private.end_connections_of_lost_address();

SELECT pg_notify('pgrst', 'reload schema');

COMMIT;
