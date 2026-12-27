-- AL-2898 (an agent's request, step 5, part 3): the two report reads open to agents outside the
-- app, and how often one agent may ask (ADR-0224, amendment of 25 December 2026; ADR-0240,
-- section 5). No agent can connect yet: nothing writes authz.agent_tokens, so every call answers
-- credential. Core's server is the only caller, and nothing calls the server's module yet.
--
-- 1. tenant_guard.agent_read_accounting_report and tenant_guard.agent_read_accounting_report_gaps:
--    one entry for each read, with accounting.view written in its own text. Each opens with
--    tenant_guard.begin_agent_command and then runs the inner function that a person's read runs,
--    for the connection's Legal Entity. That function asks whether the owner still has it.
-- 2. private.agent_request_counts and tenant_guard.take_agent_request: 60 requests in a minute for
--    each agent. A token that is live at its own address and every other known token are counted
--    apart, so whoever keeps sending an ended token can't hold back the agent that works.
-- 3. A wrapper in public for each, for service_role alone. It finds the organization by the token's
--    digest. A request ends after 5 seconds and waits at most 2 seconds for one lock: it holds its
--    owner's membership and its organization, which people's commands wait for. PostgREST applies
--    a function's own statement_timeout before the call. A direct SQL call doesn't.
--
-- The count is a call of its own before the read, so its row isn't locked while a report runs. It
-- decides nothing about the token: the read proves it again. It doesn't join the queues for agents'
-- work and locks its own row. Only the first request of an agent of each kind adds that row, and its
-- foreign key then waits, 2 seconds at most, for a command that is changing or stopping this agent.
-- A token of a suspended organization still counts as live here.
-- The table holds at most two rows for each agent, which are written again, so it doesn't grow
-- with time and needs no clean-up. The numbers 60, 5 and 2 have no source but this file.
--
-- Locks of this file: the foreign keys take SHARE ROW EXCLUSIVE on public.tenants and
-- authz.service_accounts until it commits: reads go on, writes to them wait. No row is read or
-- written. lock_timeout = '5s' stops rather than queue behind traffic.
--
-- It needs 20270357366430 and the inner functions of the report split. PL/pgSQL looks for those
-- only when an entry runs, so the file applies before them, and the two reads then fail until they
-- are there.
--
-- Recovery. The file is one transaction, so a run that fails leaves nothing behind. After one that
-- committed, a second run stops at CREATE TABLE private.agent_request_counts (42P07) and changes
-- nothing. This file has committed when this read-only check is true:
--   SELECT to_regprocedure('public.take_agent_request(bytea,text)') IS NOT NULL;
-- Down: rollback_20270357366440_al2898_agent_reads.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE private.agent_request_counts (
  tenant_id UUID NOT NULL,
  service_account_id UUID NOT NULL,
  bucket TEXT NOT NULL
    CONSTRAINT agent_request_counts_bucket_check
    CHECK (bucket IN ('live', 'refused')),
  window_started_at TIMESTAMPTZ NOT NULL,
  requests INTEGER NOT NULL
    CONSTRAINT agent_request_counts_requests_check
    CHECK (requests >= 0),
  last_request_at TIMESTAMPTZ NOT NULL,
  CONSTRAINT agent_request_counts_pkey PRIMARY KEY (service_account_id, bucket),
  CONSTRAINT agent_request_counts_tenant_fk
    FOREIGN KEY (tenant_id)
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  CONSTRAINT agent_request_counts_service_account_fk
    FOREIGN KEY (service_account_id, tenant_id)
    REFERENCES authz.service_accounts (id, tenant_id) ON DELETE RESTRICT
);

ALTER TABLE private.agent_request_counts OWNER TO postgres;
ALTER TABLE private.agent_request_counts ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.agent_request_counts FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_guard_isolation
  ON private.agent_request_counts
  FOR ALL
  TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

REVOKE ALL ON TABLE private.agent_request_counts
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT, UPDATE ON TABLE private.agent_request_counts TO tenant_guard;

COMMENT ON TABLE private.agent_request_counts IS
  'How many requests an agent has sent in its present minute (AL-2898): one row for requests with a token that is live at its own address (live) and one for every other known token of it (refused). The rows are written again, so there are at most two for each agent. Written by tenant_guard.take_agent_request alone.';
COMMENT ON COLUMN private.agent_request_counts.window_started_at IS
  'When the present window of 60 seconds began: at the first request after the last window was over.';
COMMENT ON COLUMN private.agent_request_counts.last_request_at IS
  'The last request of this kind, also one that had to wait. In the live row it says when the agent was last used.';

CREATE FUNCTION tenant_guard.take_agent_request(
  p_tenant_id UUID,
  p_access_digest BYTEA,
  p_address TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_limit INTEGER;
  v_window INTERVAL;
  v_refused JSONB;
  v_shown RECORD;
  v_connection authz.agent_connections;
  v_home RECORD;
  v_live BOOLEAN;
  v_bucket TEXT;
  v_started TIMESTAMPTZ;
  v_requests INTEGER;
  v_now TIMESTAMPTZ;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_limit := 60;
  v_window := INTERVAL '60 seconds';
  v_refused := pg_catalog.jsonb_build_object('outcome', 'agent_refused', 'reason', 'credential');

  SELECT token.id AS token_id,
         token.access_expires_at,
         token.connection_id,
         agent.id AS agent_id,
         owner.user_id AS owner_id
    INTO v_shown
    FROM authz.agent_tokens AS token
    JOIN authz.agent_connections AS connection
      ON connection.tenant_id = token.tenant_id
     AND connection.id = token.connection_id
    JOIN authz.service_accounts AS agent
      ON agent.tenant_id = connection.tenant_id
     AND agent.id = connection.service_account_id
    JOIN authz.memberships AS owner
      ON owner.tenant_id = agent.tenant_id
     AND owner.id = agent.owner_membership_id
   WHERE token.tenant_id = p_tenant_id
     AND token.access_digest = p_access_digest;

  IF NOT FOUND THEN
    RETURN v_refused;
  END IF;

  SELECT connection.*
    INTO v_connection
    FROM authz.agent_connections AS connection
   WHERE connection.tenant_id = p_tenant_id
     AND connection.id = v_shown.connection_id;

  SELECT home.host, home.generation
    INTO v_home
    FROM private.agent_home_address(p_tenant_id) AS home;

  v_live := (
    (SELECT state.cause IS NULL FROM private.agent_connection_state(v_connection) AS state)
    AND v_shown.access_expires_at > pg_catalog.clock_timestamp()
    AND private.agent_request_host(p_address) = v_connection.issued_for_host
    AND v_home.host = v_connection.issued_for_host
    AND v_home.generation = v_connection.host_generation
  ) IS TRUE;
  v_bucket := CASE WHEN v_live THEN 'live' ELSE 'refused' END;

  INSERT INTO private.agent_request_counts
    (tenant_id, service_account_id, bucket, window_started_at, requests, last_request_at)
  VALUES
    (p_tenant_id, v_shown.agent_id, v_bucket, pg_catalog.clock_timestamp(), 0, pg_catalog.clock_timestamp())
  ON CONFLICT ON CONSTRAINT agent_request_counts_pkey DO NOTHING;

  SELECT counted.window_started_at, counted.requests
    INTO v_started, v_requests
    FROM private.agent_request_counts AS counted
   WHERE counted.tenant_id = p_tenant_id
     AND counted.service_account_id = v_shown.agent_id
     AND counted.bucket = v_bucket
     FOR UPDATE;

  -- Read after the lock: requests that waited for each other then see one order of time.
  v_now := pg_catalog.clock_timestamp();

  IF v_started > v_now OR v_started <= v_now - v_window THEN
    v_started := v_now;
    v_requests := 0;
  END IF;

  v_requests := v_requests + 1;

  UPDATE private.agent_request_counts AS counted
     SET window_started_at = v_started,
         requests = v_requests,
         last_request_at = v_now
   WHERE counted.tenant_id = p_tenant_id
     AND counted.service_account_id = v_shown.agent_id
     AND counted.bucket = v_bucket;

  IF v_requests <= v_limit THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'admitted');
  END IF;

  -- One row when a window first passes the limit. How many more came isn't recorded.
  IF v_requests = v_limit + 1 THEN
    PERFORM private.name_agent_for_audit(v_shown.agent_id, v_shown.token_id, v_shown.owner_id);

    INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
    VALUES (
      p_tenant_id,
      v_shown.owner_id,
      'agent_request_limited',
      'service_account',
      v_shown.agent_id::TEXT,
      pg_catalog.jsonb_build_object(
        'bucket', v_bucket,
        'limit', v_limit,
        'connection_id', v_shown.connection_id
      )
    );
  END IF;

  IF NOT v_live THEN
    RETURN v_refused;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'wait',
    'retry_after_seconds',
    GREATEST(1, pg_catalog.ceil(EXTRACT(EPOCH FROM v_started + v_window - v_now)))::INTEGER
  );
END;
$$;

COMMENT ON FUNCTION tenant_guard.take_agent_request(UUID, BYTEA, TEXT) IS
  'Counts one request of an agent, before the read it is for (AL-2898): at most 60 in a minute with a token that is live at its own address, and 60 with every other known token of the agent, counted apart. Answers admitted, wait with retry_after_seconds, or the refusal credential, which an unknown digest and a full count of other tokens get alike, so nobody learns that a token exists. Admitted proves nothing: the read proves the token and gives the reason. The first request past a window''s limit leaves one audit row, agent_request_limited; how many more came is not recorded. EXECUTE for service_role only, through public.take_agent_request.';

CREATE FUNCTION tenant_guard.agent_read_accounting_report(
  p_tenant_id UUID,
  p_access_digest BYTEA,
  p_address TEXT,
  p_first_month DATE,
  p_last_month DATE
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_agent tenant_guard.agent_command;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_agent := tenant_guard.begin_agent_command(p_tenant_id, p_access_digest, p_address, 'accounting.view');
  IF v_agent.refusal IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'agent_refused', 'reason', v_agent.refusal);
  END IF;

  RETURN private.accounting_report(v_agent.person, v_agent.legal_entity_id, p_first_month, p_last_month);
END;
$$;

COMMENT ON FUNCTION tenant_guard.agent_read_accounting_report(UUID, BYTEA, TEXT, DATE, DATE) IS
  'The accounting report for an agent (AL-2898): what tenant_guard.read_accounting_report answers the agent''s owner for the Legal Entity of the agent''s connection. An unproved request gets agent_refused with credential, right or busy. EXECUTE for service_role only, through public.agent_read_accounting_report.';

CREATE FUNCTION tenant_guard.agent_read_accounting_report_gaps(
  p_tenant_id UUID,
  p_access_digest BYTEA,
  p_address TEXT,
  p_last_month DATE
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_agent tenant_guard.agent_command;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_agent := tenant_guard.begin_agent_command(p_tenant_id, p_access_digest, p_address, 'accounting.view');
  IF v_agent.refusal IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'agent_refused', 'reason', v_agent.refusal);
  END IF;

  RETURN private.accounting_report_gaps(v_agent.person, v_agent.legal_entity_id, p_last_month);
END;
$$;

COMMENT ON FUNCTION tenant_guard.agent_read_accounting_report_gaps(UUID, BYTEA, TEXT, DATE) IS
  'What a report may be missing, for an agent (AL-2898): what tenant_guard.read_accounting_report_gaps answers the agent''s owner for the Legal Entity of the agent''s connection. An unproved request gets agent_refused with credential, right or busy. EXECUTE for service_role only, through public.agent_read_accounting_report_gaps.';

CREATE FUNCTION public.take_agent_request(
  p_access_digest BYTEA,
  p_address TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
SET statement_timeout = '5s'
SET lock_timeout = '2s'
AS $$
DECLARE
  v_tenant_id UUID;
BEGIN
  SELECT token.tenant_id
    INTO v_tenant_id
    FROM authz.agent_tokens AS token
   WHERE token.access_digest = p_access_digest;

  IF v_tenant_id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'agent_refused', 'reason', 'credential');
  END IF;

  RETURN tenant_guard.take_agent_request(v_tenant_id, p_access_digest, p_address);
END;
$$;

COMMENT ON FUNCTION public.take_agent_request(BYTEA, TEXT) IS
  'Finds the organization of an agent''s token by its SHA-256 digest and counts the request with tenant_guard.take_agent_request (AL-2898). An unknown digest gets the refusal credential. For Core''s server alone: EXECUTE for service_role only.';

CREATE FUNCTION public.agent_read_accounting_report(
  p_access_digest BYTEA,
  p_address TEXT,
  p_first_month DATE,
  p_last_month DATE
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
SET statement_timeout = '5s'
SET lock_timeout = '2s'
AS $$
DECLARE
  v_tenant_id UUID;
BEGIN
  SELECT token.tenant_id
    INTO v_tenant_id
    FROM authz.agent_tokens AS token
   WHERE token.access_digest = p_access_digest;

  IF v_tenant_id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'agent_refused', 'reason', 'credential');
  END IF;

  RETURN tenant_guard.agent_read_accounting_report(
    v_tenant_id, p_access_digest, p_address, p_first_month, p_last_month
  );
END;
$$;

COMMENT ON FUNCTION public.agent_read_accounting_report(BYTEA, TEXT, DATE, DATE) IS
  'Finds the organization of an agent''s token by its SHA-256 digest and reads the report with tenant_guard.agent_read_accounting_report (AL-2898). Through PostgREST it ends after 5 seconds (57014), and it waits at most 2 seconds for one lock (55P03). For Core''s server alone: EXECUTE for service_role only.';

CREATE FUNCTION public.agent_read_accounting_report_gaps(
  p_access_digest BYTEA,
  p_address TEXT,
  p_last_month DATE
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
SET statement_timeout = '5s'
SET lock_timeout = '2s'
AS $$
DECLARE
  v_tenant_id UUID;
BEGIN
  SELECT token.tenant_id
    INTO v_tenant_id
    FROM authz.agent_tokens AS token
   WHERE token.access_digest = p_access_digest;

  IF v_tenant_id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'agent_refused', 'reason', 'credential');
  END IF;

  RETURN tenant_guard.agent_read_accounting_report_gaps(
    v_tenant_id, p_access_digest, p_address, p_last_month
  );
END;
$$;

COMMENT ON FUNCTION public.agent_read_accounting_report_gaps(BYTEA, TEXT, DATE) IS
  'Finds the organization of an agent''s token by its SHA-256 digest and reads what a report may be missing with tenant_guard.agent_read_accounting_report_gaps (AL-2898). Through PostgREST it ends after 5 seconds (57014), and it waits at most 2 seconds for one lock (55P03). For Core''s server alone: EXECUTE for service_role only.';

ALTER FUNCTION public.take_agent_request(BYTEA, TEXT) OWNER TO postgres;
ALTER FUNCTION public.agent_read_accounting_report(BYTEA, TEXT, DATE, DATE) OWNER TO postgres;
ALTER FUNCTION public.agent_read_accounting_report_gaps(BYTEA, TEXT, DATE) OWNER TO postgres;

REVOKE ALL ON FUNCTION tenant_guard.take_agent_request(UUID, BYTEA, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tenant_guard.agent_read_accounting_report(UUID, BYTEA, TEXT, DATE, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tenant_guard.agent_read_accounting_report_gaps(UUID, BYTEA, TEXT, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.take_agent_request(BYTEA, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.agent_read_accounting_report(BYTEA, TEXT, DATE, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.agent_read_accounting_report_gaps(BYTEA, TEXT, DATE)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION tenant_guard.take_agent_request(UUID, BYTEA, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.agent_read_accounting_report(UUID, BYTEA, TEXT, DATE, DATE) TO service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.agent_read_accounting_report_gaps(UUID, BYTEA, TEXT, DATE) TO service_role;
GRANT EXECUTE ON FUNCTION public.take_agent_request(BYTEA, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.agent_read_accounting_report(BYTEA, TEXT, DATE, DATE) TO service_role;
GRANT EXECUTE ON FUNCTION public.agent_read_accounting_report_gaps(BYTEA, TEXT, DATE) TO service_role;

-- The hand-over comes last: on the hosted database postgres is no superuser, and a grant or
-- revoke on a function it no longer owns does nothing there.
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
ALTER FUNCTION tenant_guard.take_agent_request(UUID, BYTEA, TEXT) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.agent_read_accounting_report(UUID, BYTEA, TEXT, DATE, DATE) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.agent_read_accounting_report_gaps(UUID, BYTEA, TEXT, DATE) OWNER TO tenant_guard;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

NOTIFY pgrst, 'reload schema';

COMMIT;
