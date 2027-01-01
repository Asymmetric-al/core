-- AL-2683 (WP10, ADR-0239, decisions 3 to 5, and its amendment of 29 December 2026).
-- A person closes their own account.
--
-- public.close_account is for the server alone. The server passes the login and the
-- session of the person who asks, as the auth server verified them, and never a login
-- that someone typed. The command needs fresh proof from that same session, a one-time
-- code that went to the person's own mailbox. For a donor login that is the donor's email address, never the login's
-- generated one (private.login_mailbox). The steps:
--   1. the server makes a code, keeps nothing but a keyed digest of it, and calls
--      public.issue_closure_code, which answers with the mailbox to send it to;
--   2. the person enters it, and the server calls public.prove_closure_code. It is a
--      call of its own because a wrong code must be counted, and a command that is
--      refused counts nothing. Five wrong codes end a code;
--   3. within ten minutes the server calls public.close_account for that session.
--
-- In one transaction the command records a stop on the person's own live monthly gifts
-- in every organization, ends every membership, removes every account link, empties
-- and closes the profile, ends the login's other sessions, and owes the removal of
-- stored images and the deletion of the login at the auth server. This session ends
-- with that deletion, so its owner can call again until the deletion is through: a
-- repeated call changes nothing and owes the deletion again.
--
-- It is refused while the login is an organization's last administrator, and for a
-- platform operator, whose place on the list ends with the operator script first.
-- Each organization's Party stays, and so does what is published about the person.
--
-- New tables and functions only. The running release calls none of them, so apps and
-- database can ship in either order.
--
-- Locks: SHARE ROW EXCLUSIVE on auth.users, for the foreign keys. Each wait is at most
-- five seconds.
--
-- Recovery. This file runs in one transaction. A second run stops at the first
-- CREATE TABLE and changes nothing. The check is true only once this file has
-- committed. Then follow docs/ops/release-job.md, "If the migration committed but
-- its ledger row is missing".
-- Check begins
-- SELECT pg_catalog.to_regprocedure('public.close_account(uuid,uuid)') IS NOT NULL AS committed;
-- Check ends
-- Version: 20270357366837.
--
-- Grants: docs/security/function-execute-grants/al-2683-identity-lifecycle.md.
-- Down: rollback_20270357366837_al2683_close_account.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE TABLE private.account_closures (
  user_id uuid PRIMARY KEY REFERENCES auth.users (id) ON DELETE RESTRICT,
  closed_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  outcome jsonb NOT NULL CHECK (pg_catalog.jsonb_typeof(outcome) = 'object')
);

CREATE TABLE private.closure_codes (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  session_id uuid NOT NULL,
  code_digest bytea NOT NULL CHECK (pg_catalog.octet_length(code_digest) = 32),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  wrong_tries smallint NOT NULL DEFAULT 0 CHECK (wrong_tries BETWEEN 0 AND 5),
  proved_at timestamptz,
  ended_at timestamptz
);
CREATE UNIQUE INDEX closure_codes_open_key ON private.closure_codes (user_id) WHERE ended_at IS NULL;
CREATE INDEX closure_codes_user_idx ON private.closure_codes (user_id, created_at DESC);

DO $$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['account_closures', 'closure_codes'] LOOP
    EXECUTE pg_catalog.format('ALTER TABLE private.%I OWNER TO postgres', v_table);
    EXECUTE pg_catalog.format('ALTER TABLE private.%I ENABLE ROW LEVEL SECURITY', v_table);
    EXECUTE pg_catalog.format('ALTER TABLE private.%I FORCE ROW LEVEL SECURITY', v_table);
    EXECUTE pg_catalog.format(
      'REVOKE ALL ON TABLE private.%I FROM PUBLIC, anon, authenticated, service_role, tenant_guard', v_table);
  END LOOP;
END $$;

CREATE FUNCTION private.login_session_is_live(p_user_id uuid, p_session_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM auth.sessions AS s
     WHERE s.id = p_session_id AND s.user_id = p_user_id
       AND (s.not_after IS NULL OR s.not_after > pg_catalog.clock_timestamp()));
$$;

-- Answers {"issued": true, "mailbox", "expires_at"}, or {"issued": false, "reason"}. At
-- most one code a minute and five an hour for a login; a new one ends the one before.
CREATE FUNCTION public.issue_closure_code(p_user_id uuid, p_session_id uuid, p_code_digest bytea)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_now timestamptz;
  v_mailbox text;
  v_last timestamptz;
  v_hour integer;
BEGIN
  IF p_user_id IS NULL OR p_session_id IS NULL OR pg_catalog.octet_length(p_code_digest) IS DISTINCT FROM 32 THEN
    RAISE EXCEPTION 'A login, its session and a digest of 32 bytes are required' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('closure_code:' || p_user_id::text, 0));
  v_now := pg_catalog.clock_timestamp();
  IF EXISTS (SELECT 1 FROM public.profiles AS p WHERE p.user_id = p_user_id AND p.closed_at IS NOT NULL) THEN
    RETURN '{"issued": false, "reason": "closed"}'::jsonb;
  END IF;
  v_mailbox := private.login_mailbox(p_user_id);
  IF v_mailbox IS NULL OR NOT private.login_session_is_live(p_user_id, p_session_id) THEN
    RETURN '{"issued": false, "reason": "no_session"}'::jsonb;
  END IF;
  SELECT pg_catalog.max(c.created_at), pg_catalog.count(*) INTO v_last, v_hour
    FROM private.closure_codes AS c WHERE c.user_id = p_user_id AND c.created_at > v_now - interval '1 hour';
  IF v_last > v_now - interval '1 minute' OR v_hour >= 5 THEN
    RETURN '{"issued": false, "reason": "too_many"}'::jsonb;
  END IF;
  UPDATE private.closure_codes AS c SET ended_at = v_now WHERE c.user_id = p_user_id AND c.ended_at IS NULL;
  INSERT INTO private.closure_codes (user_id, session_id, code_digest) VALUES (p_user_id, p_session_id, p_code_digest);
  RETURN pg_catalog.jsonb_build_object(
    'issued', true, 'mailbox', v_mailbox, 'expires_at', v_now + interval '10 minutes');
END $$;

CREATE FUNCTION public.prove_closure_code(p_user_id uuid, p_session_id uuid, p_code_digest bytea)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_code private.closure_codes;
  v_now timestamptz;
BEGIN
  SELECT * INTO v_code FROM private.closure_codes AS c
   WHERE c.user_id = p_user_id AND c.ended_at IS NULL FOR UPDATE;
  v_now := pg_catalog.clock_timestamp();
  IF NOT FOUND OR v_code.created_at <= v_now - interval '10 minutes'
     OR v_code.session_id IS DISTINCT FROM p_session_id
     OR NOT private.login_session_is_live(p_user_id, p_session_id) THEN
    RETURN false;
  END IF;
  -- A lost response can be acknowledged without renewing or issuing proof.
  IF v_code.proved_at IS NOT NULL THEN
    RETURN v_code.code_digest IS NOT DISTINCT FROM p_code_digest;
  END IF;
  IF v_code.code_digest IS DISTINCT FROM p_code_digest THEN
    UPDATE private.closure_codes AS c
       SET wrong_tries = c.wrong_tries + 1, ended_at = CASE WHEN c.wrong_tries >= 4 THEN v_now END
     WHERE c.id = v_code.id;
    RETURN false;
  END IF;
  UPDATE private.closure_codes AS c SET proved_at = v_now WHERE c.id = v_code.id;
  RETURN true;
END $$;

CREATE FUNCTION public.close_account(p_user_id uuid, p_session_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid := p_user_id;
  v_session uuid := p_session_id;
  v_outcome jsonb;
  v_code uuid;
  v_tenants uuid[];
  v_links public.account_links[];
  v_tenant uuid;
  v_parties uuid[];
  v_memberships uuid[];
  v_stops jsonb;
  v_stopping integer := 0;
  v_owed integer := 0;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;
  IF v_user IS NULL OR NOT private.login_session_is_live(v_user, v_session) THEN
    RAISE EXCEPTION 'Sign in to close your account' USING ERRCODE = '42501', HINT = 'SESSION_EXPIRED';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('closure_code:' || v_user::text, 0));

  SELECT c.outcome INTO v_outcome FROM private.account_closures AS c WHERE c.user_id = v_user;
  IF FOUND THEN
    RETURN v_outcome || pg_catalog.jsonb_build_object(
      'outcome', 'already_closed',
      'login_obligation_id', private.owe_login(v_user, 'soft_delete_login', 'closure', v_user));
  END IF;

  SELECT c.id INTO v_code FROM private.closure_codes AS c
   WHERE c.user_id = v_user AND c.session_id = v_session AND c.ended_at IS NULL
     AND c.proved_at > pg_catalog.clock_timestamp() - interval '10 minutes'
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Enter the code from your email first' USING ERRCODE = '42501', HINT = 'FRESH_PROOF_REQUIRED';
  END IF;
  IF private.is_platform_operator(v_user) THEN
    RAISE EXCEPTION 'platform_operator_cannot_close' USING ERRCODE = '42501';
  END IF;

  -- The locks that an organization's own commands take, in their order. An organization
  -- that is suspended or closed doesn't keep its people.
  v_links := ARRAY(SELECT a FROM public.account_links AS a
                    WHERE a.user_id = v_user ORDER BY a.tenant_id, a.id);
  SELECT COALESCE(pg_catalog.array_agg(t.id ORDER BY t.id), '{}') INTO v_tenants
    FROM (SELECT a.tenant_id FROM pg_catalog.unnest(v_links) AS a
          UNION
          SELECT m.tenant_id FROM authz.memberships AS m WHERE m.user_id = v_user AND m.is_active
          UNION
          SELECT c.tenant_id FROM public.recurring_intake_contacts AS c
            JOIN public.recurring_groups AS g ON g.tenant_id = c.tenant_id AND g.id = c.group_id
           WHERE c.actor_user_id = v_user
             AND g.commitment_status IN ('pending', 'active', 'past_due', 'stop_pending')) AS t (id);
  FOREACH v_tenant IN ARRAY v_tenants LOOP
    PERFORM private.hold_agent_work_for_members(v_tenant);
    PERFORM private.share_lock_tenant(v_tenant);
  END LOOP;

  FOREACH v_tenant IN ARRAY v_tenants LOOP
    v_stops := private.stop_persons_gifts(
      v_tenant,
      ARRAY(SELECT d.id FROM pg_catalog.unnest(v_links) AS a
              JOIN public.donors AS d ON d.tenant_id = a.tenant_id AND d.party_id = a.party_id
             WHERE a.tenant_id = v_tenant),
      v_user, NULL, 'closure', v_user);
    v_stopping := v_stopping + (v_stops ->> 'gifts_stopping')::integer;
    v_owed := v_owed + (v_stops ->> 'gifts_to_stop')::integer;
  END LOOP;

  -- From here no other transaction can link this login or make it a member.
  PERFORM 1 FROM public.profiles AS p WHERE p.user_id = v_user FOR UPDATE;
  -- A new link may be in a tenant we already knew from a membership.
  -- Verify the exact links used for gift selection and hold them through deletion.
  IF v_links IS DISTINCT FROM ARRAY(
       SELECT a FROM public.account_links AS a WHERE a.user_id = v_user
        ORDER BY a.tenant_id, a.id FOR UPDATE)
     OR EXISTS (SELECT 1 FROM authz.memberships AS m
                 WHERE m.user_id = v_user AND m.is_active AND m.tenant_id <> ALL (v_tenants)) THEN
    RAISE EXCEPTION 'account_changed' USING ERRCODE = '40001';
  END IF;
  v_memberships := private.end_memberships(NULL, ARRAY[v_user]);

  PERFORM private.owe_images(v_user, NULL, 'closure', v_user);
  FOREACH v_tenant IN ARRAY v_tenants LOOP
    SELECT COALESCE(pg_catalog.array_agg(a.party_id), '{}') INTO v_parties
      FROM public.account_links AS a WHERE a.tenant_id = v_tenant AND a.user_id = v_user;
    PERFORM private.retire_donor_photos(v_tenant, NULL, v_user);
    -- The addresses of the pictures that go. The rest of each record is the organization's.
    UPDATE public.donors AS d SET avatar_url = NULL, updated_at = pg_catalog.now()
     WHERE d.tenant_id = v_tenant AND d.party_id = ANY (v_parties)
       AND pg_catalog.strpos(d.avatar_url, '/' || v_user::text || '/') > 0;
    UPDATE public.missionaries AS m SET cover_url = NULL, updated_at = pg_catalog.now()
     WHERE m.tenant_id = v_tenant AND m.party_id = ANY (v_parties)
       AND pg_catalog.strpos(m.cover_url, '/' || v_user::text || '/') > 0;
    INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
    VALUES (v_tenant, v_user, 'account_closed_by_owner', 'login', v_user::text,
            pg_catalog.jsonb_build_object(
              'party_ids', v_parties,
              'membership_ids', ARRAY(SELECT m.id FROM authz.memberships AS m
                                       WHERE m.tenant_id = v_tenant AND m.id = ANY (v_memberships) ORDER BY m.id)));
  END LOOP;

  DELETE FROM public.account_links AS a WHERE a.user_id = v_user;
  DELETE FROM public.protected_action_links AS l WHERE l.recipient_user_id = v_user;
  PERFORM private.close_profile(v_user);
  UPDATE private.closure_codes AS c SET ended_at = pg_catalog.clock_timestamp() WHERE c.id = v_code;
  DELETE FROM auth.sessions AS s WHERE s.user_id = v_user AND s.id <> v_session;

  v_outcome := pg_catalog.jsonb_build_object(
    'outcome', 'closed',
    'user_id', v_user,
    'organizations', pg_catalog.cardinality(v_tenants),
    'memberships_ended', pg_catalog.cardinality(v_memberships),
    'gifts_stopping', v_stopping,
    'gifts_to_stop', v_owed,
    'login_obligation_id', private.owe_login(v_user, 'soft_delete_login', 'closure', v_user));
  INSERT INTO private.account_closures (user_id, outcome) VALUES (v_user, v_outcome);
  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (NULL, v_user, 'account_closed', 'login', v_user::text, v_outcome);
  RETURN v_outcome;
END $$;

DO $$
DECLARE
  v_signature text;
BEGIN
  FOREACH v_signature IN ARRAY ARRAY[
    'private.login_session_is_live(uuid,uuid)', 'public.issue_closure_code(uuid,uuid,bytea)',
    'public.prove_closure_code(uuid,uuid,bytea)', 'public.close_account(uuid,uuid)'] LOOP
    EXECUTE pg_catalog.format('ALTER FUNCTION %s OWNER TO postgres', v_signature);
    EXECUTE pg_catalog.format(
      'REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role, tenant_guard', v_signature);
  END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION public.issue_closure_code(uuid, uuid, bytea),
  public.prove_closure_code(uuid, uuid, bytea), public.close_account(uuid, uuid) TO service_role;

COMMIT;
