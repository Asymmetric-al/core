-- LOCK-REVIEWED: issue=AL-2898 The pre-rebuild credential tables need one consistent history check under the ADD COLUMN locks so a refusal cannot slip between the check and the switch. One second for both scans together, then abort the transaction without changing a counter.
-- AL-2898 (ADR-0224, amendment of 2026-12-26): count refused credential
-- exchange and revocation tries separately from the all-tries rate-limit
-- counter so allowed exchanges and revocations never consume the 21-refusal
-- audit budget. Existing rate limits (20 tries per code lifetime; 20 tries per
-- hour carried across refresh rotation), lock order, privacy, authorization and
-- unconditional recording of connection endings stay unchanged.
--
-- Pre-existing rows are checked fail-closed while the ALTER TABLE ACCESS
-- EXCLUSIVE locks are held: any authorization request with tries > 0 (other
-- than a cleanly exchanged allowed code with tries = 1 and its matching
-- post-decision authz.agent_connections row, proving the connection came from
-- this decision with zero prior refusals rather than predating it after trim
-- and ID reuse) or any token with tries > 0 whose legacy try window started
-- within the last 2 hours 1 minute (covering the full 1-hour legacy try window,
-- a full 1-hour refusal window for a refusal near that window's end, plus a
-- 1-minute safety margin beyond the 8s statement_timeout of the public exchange
-- and revoke wrappers) aborts the migration with SQLSTATE 55000. Exact
-- historical refusal counts cannot be reconstructed in general (tries > 21 and
-- idempotent allowed revokes write no audit row, mixed histories already
-- emitted an early 21st marker, and rotated token rows share unindexed audit
-- logs with different clocks), so zeroing active rows would reopen the
-- 21-refusal bound. Rows that pass the check provably have zero in-scope prior
-- refusals and receive refused_tries = 0 (and refused_tries_since = NULL on
-- authz.agent_tokens).
--
-- The four CHECK constraints are added NOT VALID (metadata-only, enforced
-- immediately on every new or updated row without scanning under lock); a later
-- migration may VALIDATE CONSTRAINT under SHARE UPDATE EXCLUSIVE if desired.
-- Existing 5-argument private.issue_agent_token and 7-argument
-- private.refuse_agent_exchange overloads remain intact for expand-only safety.
--
-- Locks: ACCESS EXCLUSIVE on authz.agent_authorization_requests then
-- authz.agent_tokens (matching runtime lock order) for ADD COLUMN / ADD
-- CONSTRAINT NOT VALID, the fail-closed read-only EXISTS check (which scans
-- both tables when populated until the first disqualified row with zero TOCTOU
-- gap), and GRANT. Each lock wait is limited to one second. The entire DO
-- block has one statement timeout of at most one second, including connection
-- lookups. On 55P03 or 57014 roll back before retrying the file with exchanges
-- idle. If the check still times out, stop for an online transition. Never
-- lengthen the timeout or discard prior attempts to force this cutover.
--
-- Recovery. One transaction. After commit a second run stops with 42701 at
-- ADD COLUMN and changes nothing. This read-only check is true only after commit:
-- Check begins
-- SELECT EXISTS (
--   SELECT 1
--     FROM pg_catalog.pg_attribute AS a
--    WHERE a.attrelid = 'authz.agent_tokens'::regclass
--      AND a.attname = 'refused_tries_since'
--      AND NOT a.attisdropped
-- ) AND pg_catalog.to_regprocedure(
--   'private.refuse_agent_exchange(authz.agent_connections,uuid,text,text,text,integer,timestamp with time zone,timestamp with time zone)'
-- ) IS NOT NULL AS committed;
-- Check ends
--
-- Down: rollback_20270357366685_al2898_refusal_count.sql.

BEGIN;
SET LOCAL lock_timeout = '1s';

-- One statement checks both histories. Keep a shorter operator timeout.
SELECT pg_catalog.set_config(
  'al2898.previous_statement_timeout',
  pg_catalog.current_setting('statement_timeout'),
  TRUE
);
SELECT pg_catalog.set_config('statement_timeout', '1s', TRUE)
  FROM pg_catalog.pg_settings
 WHERE name = 'statement_timeout'
   AND (setting::INTEGER = 0 OR setting::INTEGER > 1000);

ALTER TABLE authz.agent_authorization_requests
  ADD COLUMN refused_tries INTEGER NOT NULL DEFAULT 0,
  ADD CONSTRAINT agent_authorization_requests_refused_tries_check
    CHECK (refused_tries >= 0) NOT VALID;

ALTER TABLE authz.agent_tokens
  ADD COLUMN refused_tries INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN refused_tries_since TIMESTAMPTZ,
  ADD CONSTRAINT agent_tokens_refused_tries_check
    CHECK (refused_tries >= 0) NOT VALID,
  ADD CONSTRAINT agent_tokens_refused_tries_since_check
    CHECK (pg_catalog.isfinite(refused_tries_since)) NOT VALID,
  ADD CONSTRAINT agent_tokens_refused_window_check
    CHECK ((refused_tries = 0) = (refused_tries_since IS NULL)) NOT VALID;

DO $$
BEGIN
  IF pg_catalog.row_security_active('authz.agent_authorization_requests'::regclass)
     OR pg_catalog.row_security_active('authz.agent_connections'::regclass)
     OR pg_catalog.row_security_active('authz.agent_tokens'::regclass) THEN
    RAISE EXCEPTION
      'Migration requires BYPASSRLS to verify existing agent credential rows'
      USING ERRCODE = '42501';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM authz.agent_authorization_requests AS r
     WHERE r.tries > 0
       AND NOT (
         r.decision = 'allowed'
         AND r.tries = 1
         AND EXISTS (
           SELECT 1
             FROM authz.agent_connections AS c
            WHERE c.tenant_id = r.tenant_id
              AND c.id = r.id
              AND c.created_at >= r.created_at
              AND c.created_at >= r.decided_at
              AND c.created_at < r.code_expires_at
              AND c.expires_at = c.created_at + INTERVAL '90 days'
              AND c.service_account_id = r.service_account_id
              AND c.credential_epoch = r.credential_epoch
              AND c.legal_entity_id = r.legal_entity_id
              AND c.capabilities = r.capabilities
              AND c.issued_for_host = r.issued_for_host
              AND c.host_generation = r.host_generation
              AND c.client_id = r.client_id
              AND c.client_name = r.client_name
              AND c.allowed_by_assignment_id = r.assignment_id
         )
       )
  ) THEN
    RAISE EXCEPTION
      'Existing authorization requests with prior refusal tries cannot be upgraded without losing refusal counts'
      USING ERRCODE = '55000';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM authz.agent_tokens AS t
     WHERE t.tries > 0
       AND t.tries_since > pg_catalog.now() - INTERVAL '2 hours 1 minute'
  ) THEN
    RAISE EXCEPTION
      'Existing agent tokens with recent try windows cannot be upgraded without risking refusal count reset'
      USING ERRCODE = '55000';
  END IF;
END;
$$;

SELECT pg_catalog.set_config(
  'statement_timeout',
  pg_catalog.current_setting('al2898.previous_statement_timeout'),
  TRUE
);

GRANT UPDATE (refused_tries) ON authz.agent_authorization_requests TO tenant_guard;
GRANT UPDATE (refused_tries, refused_tries_since) ON authz.agent_tokens TO tenant_guard;

COMMENT ON COLUMN authz.agent_authorization_requests.refused_tries IS
  'Count of refused exchange tries for this code across its lifetime (ADR-0224). Caps refusal audit rows at 21 without counting allowed exchanges.';
COMMENT ON COLUMN authz.agent_tokens.refused_tries IS
  'Count of refused refresh or revoke tries in the current 1-hour refusal window starting at refused_tries_since, carried to successor tokens across rotation (ADR-0224).';
COMMENT ON COLUMN authz.agent_tokens.refused_tries_since IS
  'Start of the 1-hour window for refused_tries; NULL until the first refused try in a window, separate from tries_since.';

CREATE FUNCTION private.issue_agent_token(
  p_connection authz.agent_connections, p_access_digest BYTEA, p_refresh_digest BYTEA,
  p_tries INTEGER, p_tries_since TIMESTAMPTZ,
  p_refused_tries INTEGER, p_refused_tries_since TIMESTAMPTZ
)
RETURNS authz.agent_tokens LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_token authz.agent_tokens;
BEGIN
  IF pg_catalog.octet_length(p_access_digest) IS DISTINCT FROM 32
     OR pg_catalog.octet_length(p_refresh_digest) IS DISTINCT FROM 32
     OR p_access_digest = p_refresh_digest THEN
    RAISE EXCEPTION 'Two distinct token digests are required' USING ERRCODE = '22023';
  END IF;

  INSERT INTO authz.agent_tokens (
    tenant_id, connection_id, created_at, access_digest, access_expires_at,
    refresh_digest, refresh_expires_at, tries, tries_since, refused_tries, refused_tries_since
  ) VALUES (
    p_connection.tenant_id, p_connection.id, v_now, p_access_digest,
    LEAST(v_now + INTERVAL '30 minutes', p_connection.expires_at),
    p_refresh_digest, LEAST(v_now + INTERVAL '35 days', p_connection.expires_at),
    p_tries, p_tries_since, p_refused_tries, p_refused_tries_since
  ) RETURNING * INTO v_token;
  RETURN v_token;
END;
$$;

COMMENT ON FUNCTION private.issue_agent_token(authz.agent_connections, BYTEA, BYTEA, INTEGER, TIMESTAMPTZ, INTEGER, TIMESTAMPTZ) IS
  'Issues one agent token pair carrying both the all-tries rate-limit window and the refused-tries audit window to the successor token (AL-2898). EXECUTE for tenant_guard only.';

CREATE FUNCTION private.refuse_agent_exchange(
  p_connection authz.agent_connections, p_owner_id UUID, p_step TEXT, p_outcome TEXT,
  p_cause TEXT, p_refused_tries INTEGER, p_refused_since TIMESTAMPTZ, p_retry_since TIMESTAMPTZ
)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_details JSONB;
  v_retry INTEGER;
BEGIN
  IF p_refused_tries BETWEEN 1 AND 21 THEN
    v_details := pg_catalog.jsonb_build_object('connection_id', p_connection.id,
      'client_host', private.agent_client_host(p_connection.client_id), 'step', p_step);
    INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
    VALUES (p_connection.tenant_id, p_owner_id,
      CASE WHEN p_refused_tries = 21 THEN 'agent_refresh_limit_reached' ELSE 'agent_request_refused' END,
      'service_account', p_connection.service_account_id::TEXT,
      v_details || CASE WHEN p_refused_tries = 21 THEN pg_catalog.jsonb_build_object('since', p_refused_since)
        ELSE pg_catalog.jsonb_build_object('cause', p_cause, 'reason', p_outcome) END);
  END IF;
  IF p_outcome = 'wait' THEN
    v_retry := CASE
      WHEN p_cause = 'limit' THEN GREATEST(1, pg_catalog.ceil(EXTRACT(EPOCH FROM
        (p_retry_since + INTERVAL '1 hour' - pg_catalog.clock_timestamp())))::INTEGER)
      WHEN p_cause = 'tenant_inactive' THEN 3600 ELSE 5 END;
    RETURN pg_catalog.jsonb_build_object('outcome', 'wait', 'retry_after_seconds', v_retry,
      'because', CASE WHEN p_cause = 'limit' THEN 'limit' ELSE 'paused' END);
  END IF;
  RETURN pg_catalog.jsonb_build_object('outcome', 'agent_refused', 'reason', p_outcome);
END;
$$;

COMMENT ON FUNCTION private.refuse_agent_exchange(authz.agent_connections, UUID, TEXT, TEXT, TEXT, INTEGER, TIMESTAMPTZ, TIMESTAMPTZ) IS
  'Records the first 21 refused exchange or revoke tries (naming the 21st as agent_refresh_limit_reached with p_refused_since) while computing limit retry_after_seconds from p_retry_since (AL-2898, ADR-0224). EXECUTE for tenant_guard only.';

ALTER FUNCTION private.issue_agent_token(authz.agent_connections, BYTEA, BYTEA, INTEGER, TIMESTAMPTZ, INTEGER, TIMESTAMPTZ) OWNER TO postgres;
ALTER FUNCTION private.refuse_agent_exchange(authz.agent_connections, UUID, TEXT, TEXT, TEXT, INTEGER, TIMESTAMPTZ, TIMESTAMPTZ) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.issue_agent_token(authz.agent_connections, BYTEA, BYTEA, INTEGER, TIMESTAMPTZ, INTEGER, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.refuse_agent_exchange(authz.agent_connections, UUID, TEXT, TEXT, TEXT, INTEGER, TIMESTAMPTZ, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.issue_agent_token(authz.agent_connections, BYTEA, BYTEA, INTEGER, TIMESTAMPTZ, INTEGER, TIMESTAMPTZ) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.refuse_agent_exchange(authz.agent_connections, UUID, TEXT, TEXT, TEXT, INTEGER, TIMESTAMPTZ, TIMESTAMPTZ) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.exchange_agent_code(
  p_tenant_id UUID, p_code_digest BYTEA, p_client_id TEXT, p_redirect_uri TEXT, p_challenge TEXT,
  p_address TEXT, p_access_digest BYTEA, p_refresh_digest BYTEA
)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_request authz.agent_authorization_requests;
  v_connection authz.agent_connections;
  v_owner UUID;
  v_used BOOLEAN;
  v_outcome TEXT;
  v_cause TEXT;
  v_token authz.agent_tokens;
  v_refused_tries INTEGER;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  UPDATE authz.agent_authorization_requests AS r SET tries = r.tries + 1
   WHERE r.tenant_id = p_tenant_id AND r.code_digest = p_code_digest AND r.decision = 'allowed'
   RETURNING r.* INTO v_request;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'agent_refused', 'reason', 'credential');
  END IF;

  -- A new statement sees the first exchange if the UPDATE just waited for it.
  SELECT c.* INTO v_connection FROM authz.agent_connections AS c
   WHERE c.tenant_id = p_tenant_id AND c.id = v_request.id;
  v_used := FOUND;
  SELECT m.user_id INTO STRICT v_owner FROM authz.memberships AS m
   WHERE m.tenant_id = p_tenant_id AND m.id = v_request.assignment_id;
  PERFORM private.name_agent_for_audit(v_request.service_account_id, v_request.id, v_owner);

  v_outcome := 'credential';
  IF v_used THEN
    -- A code can leak through a browser's history or a log. Alone, without the program's own
    -- verifier, it must not end what the person allowed (OAuth 2.1, section 7.5.2).
    IF p_client_id = v_request.client_id AND p_redirect_uri = v_request.redirect_uri
       AND p_challenge = v_request.code_challenge THEN
      PERFORM private.end_live_agent_connection(v_connection, 'reuse', v_owner);
    END IF;
    v_cause := 'reuse';
  ELSE
    v_connection.id := v_request.id;
    v_connection.tenant_id := v_request.tenant_id;
    v_connection.service_account_id := v_request.service_account_id;
    v_connection.credential_epoch := v_request.credential_epoch;
    v_connection.legal_entity_id := v_request.legal_entity_id;
    v_connection.capabilities := v_request.capabilities;
    v_connection.issued_for_host := v_request.issued_for_host;
    v_connection.host_generation := v_request.host_generation;
    v_connection.client_id := v_request.client_id;
    v_connection.client_name := v_request.client_name;
    v_connection.allowed_by_assignment_id := v_request.assignment_id;
    v_connection.created_at := pg_catalog.clock_timestamp();
    v_connection.expires_at := v_connection.created_at + INTERVAL '90 days';

    v_cause := CASE
      WHEN p_access_digest IS NULL THEN 'not_issued'
      WHEN v_request.tries > 20 THEN 'limit'
      WHEN v_request.code_expires_at <= pg_catalog.clock_timestamp() THEN 'credential_expired'
      WHEN p_client_id IS DISTINCT FROM v_request.client_id THEN 'client'
      WHEN p_redirect_uri IS DISTINCT FROM v_request.redirect_uri THEN 'redirect'
      WHEN p_challenge IS DISTINCT FROM v_request.code_challenge THEN 'challenge' END;
    IF v_cause IS NULL THEN
      SELECT refusal.outcome, refusal.cause INTO v_outcome, v_cause
        FROM private.agent_exchange_refusal(v_connection, v_request.assignment_id, p_address) AS refusal;
      IF v_request.code_expires_at <= pg_catalog.clock_timestamp() THEN
        v_outcome := 'credential';
        v_cause := 'credential_expired';
      END IF;
    END IF;
  END IF;

  IF v_outcome IS NOT NULL THEN
    UPDATE authz.agent_authorization_requests AS r
       SET refused_tries = r.refused_tries + 1
     WHERE r.tenant_id = p_tenant_id AND r.id = v_request.id
     RETURNING r.refused_tries INTO v_refused_tries;
    RETURN private.refuse_agent_exchange(v_connection, v_owner, 'code', v_outcome,
      v_cause, v_refused_tries, v_request.decided_at, v_request.decided_at);
  END IF;

  INSERT INTO authz.agent_connections SELECT v_connection.*;
  v_token := private.issue_agent_token(v_connection, p_access_digest, p_refresh_digest,
    0, pg_catalog.clock_timestamp(), 0, NULL);
  PERFORM private.name_agent_for_audit(v_connection.service_account_id, v_token.id, v_owner);
  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (p_tenant_id, v_owner, 'agent_connected', 'service_account', v_connection.service_account_id::TEXT,
          pg_catalog.jsonb_build_object('connection_id', v_connection.id,
            'client_host', private.agent_client_host(v_connection.client_id)));
  RETURN pg_catalog.jsonb_build_object('outcome', 'issued', 'scope', v_connection.capabilities,
    'access_expires_at', v_token.access_expires_at);
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.exchange_agent_refresh(
  p_tenant_id UUID, p_refresh_digest BYTEA, p_client_id TEXT, p_address TEXT,
  p_access_digest BYTEA, p_new_refresh_digest BYTEA
)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_shown authz.agent_tokens;
  v_connection authz.agent_connections;
  v_owner UUID;
  v_outcome TEXT;
  v_cause TEXT;
  v_token authz.agent_tokens;
  v_refused_tries INTEGER;
  v_refused_since TIMESTAMPTZ;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  UPDATE authz.agent_tokens AS t SET
    tries = CASE WHEN t.tries_since + INTERVAL '1 hour' <= pg_catalog.statement_timestamp() THEN 1 ELSE t.tries + 1 END,
    tries_since = CASE WHEN t.tries_since + INTERVAL '1 hour' <= pg_catalog.statement_timestamp()
      THEN pg_catalog.statement_timestamp() ELSE t.tries_since END
   WHERE t.tenant_id = p_tenant_id AND t.refresh_digest = p_refresh_digest
   RETURNING t.* INTO v_shown;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'agent_refused', 'reason', 'credential');
  END IF;
  SELECT c.* INTO STRICT v_connection FROM authz.agent_connections AS c
   WHERE c.tenant_id = p_tenant_id AND c.id = v_shown.connection_id;
  SELECT m.user_id INTO STRICT v_owner FROM authz.memberships AS m
   WHERE m.tenant_id = p_tenant_id AND m.id = v_connection.allowed_by_assignment_id;
  PERFORM private.name_agent_for_audit(v_connection.service_account_id, v_shown.id, v_owner);

  v_outcome := 'credential';
  IF v_shown.refresh_used_at IS NOT NULL THEN
    PERFORM private.end_live_agent_connection(v_connection, 'reuse', v_owner);
    v_cause := 'reuse';
  ELSIF p_access_digest IS NULL THEN
    v_cause := 'not_issued';
  ELSIF p_client_id IS DISTINCT FROM v_connection.client_id THEN
    v_cause := 'client';
  ELSIF v_shown.refresh_expires_at <= pg_catalog.clock_timestamp() THEN
    v_cause := 'credential_expired';
  ELSIF v_shown.tries > 20 THEN
    v_cause := 'limit';
    -- Only the connection's own address learns more than an unknown token would.
    IF EXISTS (
      SELECT 1 FROM private.agent_home_address(p_tenant_id) AS home
       WHERE home.host = v_connection.issued_for_host AND home.generation = v_connection.host_generation
         AND home.host = private.agent_request_host(p_address)
    ) THEN
      v_outcome := 'wait';
    END IF;
  ELSE
    SELECT refusal.outcome, refusal.cause INTO v_outcome, v_cause
      FROM private.agent_exchange_refusal(v_connection, v_connection.allowed_by_assignment_id, p_address) AS refusal;
  END IF;
  IF v_outcome IS NOT NULL THEN
    UPDATE authz.agent_tokens AS t SET
      refused_tries = CASE
        WHEN t.refused_tries_since IS NULL OR t.refused_tries_since + INTERVAL '1 hour' <= pg_catalog.statement_timestamp()
        THEN 1 ELSE t.refused_tries + 1 END,
      refused_tries_since = CASE
        WHEN t.refused_tries_since IS NULL OR t.refused_tries_since + INTERVAL '1 hour' <= pg_catalog.statement_timestamp()
        THEN pg_catalog.statement_timestamp() ELSE t.refused_tries_since END
     WHERE t.tenant_id = p_tenant_id AND t.id = v_shown.id
     RETURNING t.refused_tries, t.refused_tries_since INTO v_refused_tries, v_refused_since;
    RETURN private.refuse_agent_exchange(v_connection, v_owner, 'refresh', v_outcome,
      v_cause, v_refused_tries, v_refused_since, v_shown.tries_since);
  END IF;

  IF v_shown.refused_tries_since IS NULL
     OR v_shown.refused_tries_since + INTERVAL '1 hour' <= pg_catalog.statement_timestamp() THEN
    v_refused_tries := 0;
    v_refused_since := NULL;
  ELSE
    v_refused_tries := v_shown.refused_tries;
    v_refused_since := v_shown.refused_tries_since;
  END IF;

  UPDATE authz.agent_tokens SET refresh_used_at = pg_catalog.clock_timestamp()
   WHERE tenant_id = p_tenant_id AND id = v_shown.id;
  v_token := private.issue_agent_token(v_connection, p_access_digest, p_new_refresh_digest,
    v_shown.tries, v_shown.tries_since, v_refused_tries, v_refused_since);
  RETURN pg_catalog.jsonb_build_object('outcome', 'issued', 'scope', v_connection.capabilities,
    'access_expires_at', v_token.access_expires_at);
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.end_agent_connection_by_token(p_tenant_id UUID, p_digest BYTEA, p_client_id TEXT)
RETURNS JSONB LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_shown authz.agent_tokens;
  v_connection authz.agent_connections;
  v_owner UUID;
  v_refused_tries INTEGER;
  v_refused_since TIMESTAMPTZ;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  UPDATE authz.agent_tokens AS t SET
    tries = CASE WHEN t.tries_since + INTERVAL '1 hour' <= pg_catalog.statement_timestamp() THEN 1 ELSE t.tries + 1 END,
    tries_since = CASE WHEN t.tries_since + INTERVAL '1 hour' <= pg_catalog.statement_timestamp()
      THEN pg_catalog.statement_timestamp() ELSE t.tries_since END
   WHERE t.tenant_id = p_tenant_id AND (t.access_digest = p_digest OR t.refresh_digest = p_digest)
   RETURNING t.* INTO v_shown;
  IF FOUND THEN
    SELECT c.* INTO STRICT v_connection FROM authz.agent_connections AS c
     WHERE c.tenant_id = p_tenant_id AND c.id = v_shown.connection_id;
    SELECT m.user_id INTO STRICT v_owner FROM authz.memberships AS m
     WHERE m.tenant_id = p_tenant_id AND m.id = v_connection.allowed_by_assignment_id;
    PERFORM private.name_agent_for_audit(v_connection.service_account_id, v_shown.id, v_owner);
    IF p_client_id = v_connection.client_id THEN
      PERFORM private.end_live_agent_connection(v_connection, 'client', v_owner);
    ELSE
      UPDATE authz.agent_tokens AS t SET
        refused_tries = CASE
          WHEN t.refused_tries_since IS NULL OR t.refused_tries_since + INTERVAL '1 hour' <= pg_catalog.statement_timestamp()
          THEN 1 ELSE t.refused_tries + 1 END,
        refused_tries_since = CASE
          WHEN t.refused_tries_since IS NULL OR t.refused_tries_since + INTERVAL '1 hour' <= pg_catalog.statement_timestamp()
          THEN pg_catalog.statement_timestamp() ELSE t.refused_tries_since END
       WHERE t.tenant_id = p_tenant_id AND t.id = v_shown.id
       RETURNING t.refused_tries, t.refused_tries_since INTO v_refused_tries, v_refused_since;
      PERFORM private.refuse_agent_exchange(v_connection, v_owner, 'revoke', 'credential',
        'client', v_refused_tries, v_refused_since, v_shown.tries_since);
    END IF;
  END IF;
  RETURN pg_catalog.jsonb_build_object('outcome', 'done');
END;
$$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
