-- AL-2898 (the endpoint for agents, reads only): proves an agent's token for a request that reads
-- nothing, such as "which tools are there" (ADR-0240, section 3: every request is proved).
--
-- tenant_guard.agent_can_view_accounting opens like the two report reads of 20270357366440, with the
-- same right in its own text, and answers allowed. Both reads that are open to agents need this
-- right, so the endpoint offers them exactly when the answer is allowed. A read that needs another
-- right brings an entry of its own. The proof holds nothing after the answer: each read proves the
-- token again.
--
-- The donor app serves the resource description under /.well-known. The site path rule from
-- 20270357352650 already refuses dots. Name the directory too so the database, page editor
-- and donor routes reserve the same addresses. The signature, owner and grants stay the same.
-- This migration takes no table lock and reads no business row. It needs 20270357366430.
--
-- Recovery. The file is one transaction, so a run that fails leaves nothing behind. After one that
-- committed, a second run stops at CREATE FUNCTION (42723) and changes nothing. This file has
-- committed when this read-only check is true:
--   SELECT to_regprocedure('public.agent_can_view_accounting(bytea,text)') IS NOT NULL;
-- Down: rollback_20270357366767_al2898_agent_endpoint_proof.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION private.normalize_site_page_path(p_slug TEXT)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_segments TEXT[];
  v_seg TEXT;
  v_first TEXT;
BEGIN
  IF p_slug IS NULL
     OR p_slug IN ('', 'index')
     OR pg_catalog.octet_length(p_slug) > 200 THEN
    RETURN NULL;
  END IF;
  IF p_slug = 'home' THEN
    RETURN '/' COLLATE "C";
  END IF;
  IF pg_catalog.left(p_slug, 1) = '/' OR pg_catalog.right(p_slug, 1) = '/' THEN
    RETURN NULL;
  END IF;
  v_segments := pg_catalog.string_to_array(p_slug, '/');
  IF pg_catalog.cardinality(v_segments) < 1 OR pg_catalog.cardinality(v_segments) > 10 THEN
    RETURN NULL;
  END IF;
  FOREACH v_seg IN ARRAY v_segments LOOP
    IF v_seg IS NULL
       OR pg_catalog.char_length(v_seg) < 1
       OR pg_catalog.char_length(v_seg) > 80
       OR (v_seg COLLATE "C") !~ '^[a-z0-9]+(-[a-z0-9]+)*$' THEN
      RETURN NULL;
    END IF;
  END LOOP;
  v_first := v_segments[1];
  IF v_first IN ('give', 'missionaries') AND pg_catalog.cardinality(v_segments) > 1 THEN
    RETURN NULL;
  END IF;
  IF v_first = ANY (ARRAY[
       '.well-known', '_next', 'admin', 'api', 'auth', 'care', 'checkout',
       'choose-organization', 'cookies',
       'donor-dashboard', 'forgot-password', 'funds', 'help', 'home',
       'invite', 'lang', 'login', 'maplibre', 'missionary',
       'no-access', 'operator', 'privacy', 'projects', 'register', 'sign', 'terms',
       'web-studio', 'workers'
     ]) THEN
    RETURN NULL;
  END IF;
  RETURN ('/' || p_slug) COLLATE "C";
END;
$$;

CREATE FUNCTION tenant_guard.agent_can_view_accounting(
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
  v_agent tenant_guard.agent_command;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_agent := tenant_guard.begin_agent_command(p_tenant_id, p_access_digest, p_address, 'accounting.view');
  IF v_agent.refusal IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'agent_refused', 'reason', v_agent.refusal);
  END IF;

  RETURN pg_catalog.jsonb_build_object('outcome', 'allowed');
END;
$$;

COMMENT ON FUNCTION tenant_guard.agent_can_view_accounting(UUID, BYTEA, TEXT) IS
  'Proves an agent''s token and accounting.view for a request that reads nothing (AL-2898). Answers allowed, or agent_refused with credential, right or busy. Allowed holds only until the answer: each read proves the token again. EXECUTE for service_role only, through public.agent_can_view_accounting.';

CREATE FUNCTION public.agent_can_view_accounting(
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

  RETURN tenant_guard.agent_can_view_accounting(v_tenant_id, p_access_digest, p_address);
END;
$$;

COMMENT ON FUNCTION public.agent_can_view_accounting(BYTEA, TEXT) IS
  'Finds the organization of an agent''s token by its SHA-256 digest and proves the token with tenant_guard.agent_can_view_accounting (AL-2898). Through PostgREST it ends after 5 seconds (57014), and it waits at most 2 seconds for one lock (55P03). For Core''s server alone: EXECUTE for service_role only.';

ALTER FUNCTION public.agent_can_view_accounting(BYTEA, TEXT) OWNER TO postgres;

REVOKE ALL ON FUNCTION tenant_guard.agent_can_view_accounting(UUID, BYTEA, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.agent_can_view_accounting(BYTEA, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION tenant_guard.agent_can_view_accounting(UUID, BYTEA, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.agent_can_view_accounting(BYTEA, TEXT) TO service_role;

-- The hand-over comes last: on the hosted database postgres is no superuser, and a grant or
-- revoke on a function it no longer owns does nothing there.
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
ALTER FUNCTION tenant_guard.agent_can_view_accounting(UUID, BYTEA, TEXT) OWNER TO tenant_guard;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

NOTIFY pgrst, 'reload schema';

COMMIT;
