-- AL-1806. An administrator makes the address of a Support inbox live (REQ26-D25-R11, R15, R16, R18, R19, R23).
--
-- Adds:
-- 1. activate_support_address_setup: in one transaction the inbox gets its address and its sender, and the
--    setup routes mail from then on. Before that it checks everything again: the address is registered and
--    free, the email connection and the domain are ready, a test proved the route for exactly this choice,
--    somebody covers the inbox, and the organization has a sender. While something is missing it names all of
--    it and changes nothing. An inbox that has this address already stays as it is.
--    For a live address the same command takes a newer accepted proof, for example after the organization
--    connected another account.
-- 2. let_in_older_support_mail: mail that arrived the older way and names a live address waits for a person,
--    because its recipients prove nothing (20270357366830). With this command an administrator lets in what
--    the review showed and nothing else: the mail that was in review at that time, names this address and
--    has no inbox yet. Mail that names several such addresses goes to the first that lets it in. It is refused
--    when the number is another one by now, or while the route of the live address is not proved. The history
--    keeps the time and the number. Later mail waits again.
-- 3. read_support_address_review, for a tenant administrator before and after: what is missing, the sender,
--    who covers the inbox, how much mail waits for the address and until when, and how much older mail names it.
--    Replies from a live address count on the proof that it uses. When that one is lost and a newer accepted
--    proof is there, the review names it as test_unused until the command above takes it.
-- 4. private.keep_live_support_address: nobody else changes the address of an inbox while it is live.
--
-- Changes, for replies by email:
-- 5. private.support_return_address: answers to a reply from an inbox with a live address come back to that
--    address, and only while the proof of its route holds. Another inbox keeps the older check.
-- 6. private.support_response_address and private.support_reply_target: an address that a setup holds is ours.
--    Nobody writes to it, and it does not count as another person in the mail.
--
-- The email connection (20270357366821 and on) and the proofs (20270357366825 and on) belong to others. Each
-- function looks theirs up when it runs. While one is absent, no address goes live.
--
-- Locks, until COMMIT: SHARE ROW EXCLUSIVE on support_inboxes for a trigger and ACCESS EXCLUSIVE for a policy,
-- a small table. No row is read. Each wait is at most five seconds (55P03) and changes nothing: run the file
-- again. The command takes the organization, the assignment, the settings lock, the setup row, the email
-- connection and then the inbox.
--
-- The running release knows none of this. It reads the address of an inbox as before, and no reply changes
-- until an address is live or registered.
--
-- Recovery. This file runs in one transaction. A second run fails at the first CREATE (42723) and changes
-- nothing. The check is true only once this file has committed. Then follow docs/ops/release-job.md, "If the
-- migration committed but its ledger row is missing".
-- Check begins
-- SELECT pg_catalog.to_regprocedure('public.activate_support_address_setup(uuid, uuid, uuid, integer)')
--   IS NOT NULL AS committed;
-- Check ends
-- Version: 20270357366831.
--
-- Grants: docs/security/function-execute-grants/al-1806-support-address.md.
-- Down: rollback_20270357366831_al1806_support_address_activation.sql. It refuses while an address is live.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE FUNCTION private.support_default_sender(p_tenant_id uuid)
RETURNS TABLE (email text, name text)
LANGUAGE sql STABLE PARALLEL UNSAFE SET search_path = ''
AS $$
  SELECT a.email, pg_catalog.btrim(s.default_from_name)
    FROM public.tenant_email_settings AS s
   CROSS JOIN LATERAL private.mail_bare_address(s.default_from_email) AS a (email)
   WHERE s.tenant_id = p_tenant_id AND pg_catalog.strpos(a.email, '@') > 1
     AND pg_catalog.btrim(s.default_from_name) <> '';
$$;
COMMENT ON FUNCTION private.support_default_sender(uuid) IS
  'AL-1806: the address and the name that mail of this organization leaves with, or no row while one of them is missing.';
REVOKE ALL ON FUNCTION private.support_default_sender(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.support_default_sender(uuid) TO tenant_guard;

CREATE FUNCTION private.support_route_proof_problem(p_tenant_id uuid, p_proof_id uuid, p_address text)
RETURNS text LANGUAGE plpgsql STABLE PARALLEL UNSAFE SET search_path = ''
AS $$
BEGIN
  IF pg_catalog.to_regprocedure('private.mail_reply_proof_current(uuid, uuid)') IS NULL THEN
    RETURN 'unavailable';
  END IF;
  RETURN NULLIF(COALESCE((
    SELECT CASE WHEN c.is_current AND c.address = p_address THEN 'holds' ELSE COALESCE(c.reason, 'changed') END
      FROM private.mail_reply_proof_current(p_tenant_id, p_proof_id) AS c LIMIT 1), 'missing'), 'holds');
END;
$$;
COMMENT ON FUNCTION private.support_route_proof_problem(uuid, uuid, text) IS
  'AL-1806: why an accepted proof does not show any more that mail to exactly this address arrives here, or NULL while it does. unavailable while its owner is absent.';
REVOKE ALL ON FUNCTION private.support_route_proof_problem(uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.support_route_proof_problem(uuid, uuid, text) TO tenant_guard;

CREATE FUNCTION private.support_address_unmet(p_setup private.support_address_setups)
RETURNS TABLE (unmet jsonb, proof_id uuid)
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
DECLARE
  v_live boolean := p_setup.state = 'active';
  v_domain text := pg_catalog.split_part(p_setup.receiving_address, '@', 2);
  v_connection record;
  v_domain_state text;
  v_proof record;
  v_lost text;
  v_problem jsonb;
BEGIN
  IF p_setup.receiving_address IS NULL THEN
    unmet := '[{"outcome": "not_registered"}]'::jsonb;
    RETURN NEXT;
    RETURN;
  END IF;
  unmet := '[]'::jsonb;
  IF NOT v_live THEN
    unmet := unmet || COALESCE(private.support_address_conflict(
      p_setup.tenant_id, p_setup.id, p_setup.inbox_id, p_setup.public_address), '[]'::jsonb);
  END IF;

  SELECT d.connection_id, d.state, d.reason INTO v_connection
    FROM private.support_receiving_domains(p_setup.tenant_id) AS d
   ORDER BY d.state = 'ready' DESC LIMIT 1;
  SELECT d.domain_state INTO v_domain_state
    FROM private.support_receiving_domains(p_setup.tenant_id) AS d WHERE d.name = v_domain;
  v_problem := CASE
    WHEN v_connection.state = 'unavailable' THEN pg_catalog.jsonb_build_object('outcome', 'not_available')
    WHEN v_connection.state <> 'ready' THEN pg_catalog.jsonb_build_object(
      'outcome', 'connection_not_ready', 'reason', COALESCE(v_connection.reason, v_connection.state))
    WHEN v_connection.connection_id <> p_setup.connection_id THEN
      pg_catalog.jsonb_build_object('outcome', 'not_registered')
    WHEN v_domain_state = 'ready' OR v_live AND v_domain_state = 'unknown' THEN NULL
    WHEN v_domain_state IS NULL THEN pg_catalog.jsonb_build_object('outcome', 'domain_unknown')
    ELSE pg_catalog.jsonb_build_object(
      'outcome', CASE v_domain_state WHEN 'unknown' THEN 'domain_unchecked' WHEN 'not_moved' THEN 'domain_not_moved'
                   ELSE 'domain_not_ready' END,
      'domain', v_domain) END;
  IF v_problem IS NULL THEN
    SELECT p.* INTO v_proof
      FROM private.support_address_proof(
        p_setup.tenant_id, 'managed_route', p_setup.public_address, p_setup.id, p_setup.generation) AS p;
    proof_id := CASE v_proof.state WHEN 'proved' THEN v_proof.proof_id ELSE p_setup.route_proof_id END;
    v_lost := private.support_route_proof_problem(p_setup.tenant_id, proof_id, p_setup.public_address);
    v_problem := CASE
      WHEN 'unavailable' IN (v_proof.state, v_lost) THEN pg_catalog.jsonb_build_object('outcome', 'not_available')
      WHEN v_lost IS NOT NULL THEN pg_catalog.jsonb_build_object(
        'outcome', 'route_unproved', 'state', v_proof.state, 'reason', v_proof.reason) END;
  END IF;
  unmet := unmet || COALESCE(v_problem, '[]'::jsonb);

  IF NOT v_live THEN
    IF NOT EXISTS (
         SELECT FROM private.support_inbox_cover AS c
           JOIN private.support_staff(p_setup.tenant_id, NULL) AS s ON s.user_id = c.user_id AND s.is_agent
          WHERE c.tenant_id = p_setup.tenant_id AND c.inbox_id = p_setup.inbox_id) THEN
      unmet := unmet || pg_catalog.jsonb_build_object('outcome', 'inbox_not_covered');
    END IF;
    IF NOT EXISTS (SELECT FROM private.support_default_sender(p_setup.tenant_id)) THEN
      unmet := unmet || pg_catalog.jsonb_build_object('outcome', 'sender_missing');
    END IF;
  END IF;
  RETURN NEXT;
END;
$$;
COMMENT ON FUNCTION private.support_address_unmet(private.support_address_setups) IS
  'AL-1806: everything that keeps this address from going live, or what is wrong with the route of a live one, and the proof that counts. Always one row. What depends on something that is missing is not named yet.';
REVOKE ALL ON FUNCTION private.support_address_unmet(private.support_address_setups)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.support_address_unmet(private.support_address_setups) TO tenant_guard;

CREATE FUNCTION private.support_older_mail(p_setup private.support_address_setups, p_until timestamptz)
RETURNS jsonb LANGUAGE sql STABLE PARALLEL UNSAFE SET search_path = ''
AS $$
  WITH known AS MATERIALIZED (
    SELECT pg_catalog.lower(p_setup.public_address) AS address,
           private.support_older_addresses(p_setup.tenant_id) AS older
  ), named AS MATERIALIZED (
    SELECT i.settled, m.arrived_at,
           pg_catalog.row_number() OVER (ORDER BY m.arrived_at, m.id) AS place
      FROM (
        SELECT e.id, e.created_at AS arrived_at, r.created_at AS since, w.recipients, k.address, k.older
          FROM known AS k
         CROSS JOIN public.support_inbound_routing_reviews AS r
          JOIN public.email_inbound_messages AS e ON e.tenant_id = r.tenant_id AND e.id = r.inbound_email_id
         CROSS JOIN LATERAL (SELECT e.to_recipients || e.cc_recipients || e.bcc_recipients) AS w (recipients)
         WHERE r.tenant_id = p_setup.tenant_id AND r.status = 'pending' AND r.created_at <= p_until
           AND e.withdrawn_at IS NULL
           AND pg_catalog.strpos(pg_catalog.lower(pg_catalog.array_to_string(w.recipients, ' ')), k.address) > 0
         ORDER BY e.created_at, e.id) AS m
     CROSS JOIN LATERAL (
       SELECT ARRAY(SELECT a.address FROM private.support_named_addresses(m.recipients) AS a)) AS n (names)
     CROSS JOIN LATERAL private.support_older_mail_inboxes(p_setup.tenant_id, n.names, m.since, m.older) AS i
     WHERE m.address = ANY (n.names)
       AND CASE WHEN i.settled THEN i.inboxes = ARRAY[p_setup.inbox_id] ELSE p_setup.inbox_id = ANY (i.inboxes) END
     ORDER BY m.arrived_at, m.id LIMIT 1001)
  SELECT pg_catalog.jsonb_build_object(
    'count', pg_catalog.count(*) FILTER (WHERE NOT o.settled AND o.place <= 1000),
    'onItsWay', pg_catalog.count(*) FILTER (WHERE o.settled AND o.place <= 1000),
    'more', pg_catalog.count(*) > 1000,
    'oldestAt', pg_catalog.min(o.arrived_at) FILTER (WHERE NOT o.settled),
    'until', p_until)
    FROM named AS o;
$$;
COMMENT ON FUNCTION private.support_older_mail(private.support_address_setups, timestamptz) IS
  'AL-1806: how much mail that was in review at this time arrived the older way and names this address: what an administrator can let in once the address is live, and what the schedule delivers next. Mail that names several addresses of setups counts at each, until one of them lets it in. It counts the oldest 1,000 messages and says when there are more.';
REVOKE ALL ON FUNCTION private.support_older_mail(private.support_address_setups, timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.support_older_mail(private.support_address_setups, timestamptz) TO tenant_guard;

CREATE POLICY tenant_guard_isolation_update ON public.support_inboxes FOR UPDATE TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
GRANT UPDATE (inbound_address, from_address, from_name) ON public.support_inboxes TO tenant_guard;

CREATE FUNCTION private.keep_live_support_address()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF EXISTS (SELECT FROM private.support_address_setups AS u
              WHERE u.tenant_id = OLD.tenant_id AND u.inbox_id = OLD.id AND u.state = 'active') THEN
    RAISE EXCEPTION 'support_address_is_live' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;
COMMENT ON FUNCTION private.keep_live_support_address() IS
  'AL-1806: refuses to change the address of an inbox while a setup made it live.';
REVOKE ALL ON FUNCTION private.keep_live_support_address() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER keep_live_support_address
  BEFORE UPDATE OF inbound_address ON public.support_inboxes
  FOR EACH ROW WHEN (NEW.inbound_address IS DISTINCT FROM OLD.inbound_address)
  EXECUTE FUNCTION private.keep_live_support_address();

CREATE OR REPLACE FUNCTION private.support_return_address(p_tenant_id uuid, p_conversation_id text)
RETURNS TABLE(address text, ref text)
LANGUAGE sql STABLE PARALLEL UNSAFE SET search_path = ''
AS $$
  SELECT b.address,
         'inbox_' || pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
           pg_catalog.concat_ws(E'\x1f', i.id, b.address), 'UTF8')), 'hex')
    FROM public.support_conversations AS c
    JOIN public.support_inboxes AS i ON i.tenant_id = c.tenant_id AND i.id = c.inbox_id
    LEFT JOIN private.support_address_setups AS u
      ON u.tenant_id = i.tenant_id AND u.inbox_id = i.id AND u.state = 'active'
    CROSS JOIN LATERAL (
      SELECT COALESCE(u.public_address, private.mail_bare_address(i.inbound_address)) AS address) AS b
   WHERE c.tenant_id = p_tenant_id AND c.id = p_conversation_id
     AND CASE WHEN u.id IS NULL THEN private.mail_return_address_proved(p_tenant_id, b.address)
              ELSE private.support_route_proof_problem(p_tenant_id, u.route_proof_id, b.address) IS NULL END;
$$;
COMMENT ON FUNCTION private.support_return_address(uuid, text) IS
  'AL-1806: where answers to a reply in this conversation come back to, or no row. A live address counts only while the proof of its route holds.';

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('private.support_response_address(uuid, uuid)'::regprocedure);
  before_text constant text := $old$pg_catalog.lower(private.mail_bare_address(ours.address)) = pg_catalog.lower(email)) THEN
      problem := 'reply_address_ours';
$old$;
  after_text constant text := $new$pg_catalog.lower(private.mail_bare_address(ours.address)) = pg_catalog.lower(email))
      OR private.support_address_reserved(p_tenant_id, email) THEN
      problem := 'reply_address_ours';
$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of private.support_response_address(uuid, uuid)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

DO $edit$
DECLARE
  source text := pg_catalog.pg_get_functiondef('private.support_reply_target(uuid, text)'::regprocedure);
  before_text constant text := $old$ = pg_catalog.lower(private.mail_bare_address(o.value)))),
$old$;
  after_text constant text := $new$ = pg_catalog.lower(private.mail_bare_address(o.value)))
         AND NOT private.support_address_reserved(p_tenant_id, private.mail_bare_address(o.value))),
$new$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(source, before_text), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of private.support_reply_target(uuid, text)';
  END IF;
  EXECUTE pg_catalog.replace(source, before_text, after_text);
END $edit$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.read_support_address_review(p_tenant_id uuid, p_setup_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_now private.support_address_setups;
  v_check record;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  IF v_ctx.is_tenant_admin IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('allowed', false);
  END IF;
  SELECT u.* INTO v_now FROM private.support_address_setups AS u
   WHERE u.tenant_id = v_ctx.tenant_id AND u.id = p_setup_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'support_address_setup_not_found' USING ERRCODE = 'P0002';
  END IF;
  SELECT n.unmet, n.proof_id INTO v_check FROM private.support_address_unmet(v_now) AS n;
  RETURN pg_catalog.jsonb_build_object(
    'allowed', true,
    'setup', private.support_address_setup_list(v_ctx.tenant_id, v_now.id) -> 0,
    'unmet', CASE
      WHEN v_check.unmet = '[]'::jsonb AND v_check.proof_id <> v_now.route_proof_id
       AND private.support_route_proof_problem(v_ctx.tenant_id, v_now.route_proof_id, v_now.public_address) IS NOT NULL
      THEN '[{"outcome": "test_unused"}]'::jsonb
      ELSE v_check.unmet END,
    'sender', (
      SELECT pg_catalog.jsonb_build_object('email', s.email, 'name', s.name)
        FROM private.support_default_sender(v_ctx.tenant_id) AS s),
    'cover', (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object('id', s.user_id, 'name', s.name)
               ORDER BY pg_catalog.lower(s.name), s.user_id), '[]'::jsonb)
        FROM private.support_inbox_cover AS c
        JOIN private.support_staff(v_ctx.tenant_id, NULL) AS s ON s.user_id = c.user_id AND s.is_agent
       WHERE c.tenant_id = v_ctx.tenant_id AND c.inbox_id = v_now.inbox_id),
    'waiting', (
      SELECT pg_catalog.jsonb_build_object(
               'count', pg_catalog.count(*), 'oldestAt', pg_catalog.min(c.received_at),
               'expiresAt', pg_catalog.min(c.expires_at))
        FROM private.support_address_mail AS c
       WHERE c.tenant_id = v_ctx.tenant_id AND c.state = 'held'
         AND c.reason IN ('in_setup', 'several_inboxes', 'setup_ended', 'address_unknown')
         AND (c.receiving_address = v_now.receiving_address
              OR v_now.receiving_address = v_now.public_address
                 AND pg_catalog.lower(c.receiving_address) = pg_catalog.lower(v_now.public_address))),
    'olderMail', private.support_older_mail(v_now, pg_catalog.clock_timestamp()));
END;
$$;
COMMENT ON FUNCTION tenant_guard.read_support_address_review(uuid, uuid) IS
  'Human command (AL-1806): what a tenant administrator checks before an address goes live, and how a live one is doing. It shows no sender and no words of the mail that waits.';
REVOKE ALL ON FUNCTION tenant_guard.read_support_address_review(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_support_address_review(uuid, uuid) TO authenticated;

CREATE FUNCTION tenant_guard.activate_support_address_setup(
  p_tenant_id uuid,
  p_request_id uuid,
  p_setup_id uuid,
  p_expected_revision integer
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_input jsonb;
  v_now private.support_address_setups;
  v_check record;
  v_verb text;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  IF pg_catalog.num_nulls(p_request_id, p_setup_id, p_expected_revision) > 0 THEN
    RAISE EXCEPTION 'support_address_setup_invalid' USING ERRCODE = '22023';
  END IF;
  PERFORM private.hold_support_settings(v_ctx);

  v_input := pg_catalog.jsonb_build_object(
    'command', 'activate', 'setup', p_setup_id, 'revision', p_expected_revision);
  IF private.support_address_asked(v_ctx.tenant_id, p_request_id, v_input) IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'saved', 'setup', private.support_address_setup_list(v_ctx.tenant_id, p_setup_id) -> 0);
  END IF;
  SELECT u.* INTO v_now FROM private.support_address_setups AS u
   WHERE u.tenant_id = v_ctx.tenant_id AND u.id = p_setup_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'support_address_setup_not_found' USING ERRCODE = 'P0002';
  ELSIF v_now.state = 'canceled' OR v_now.revision <> p_expected_revision THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', CASE v_now.state WHEN 'canceled' THEN 'ended' ELSE 'changed' END,
      'setup', private.support_address_setup_list(v_ctx.tenant_id, p_setup_id) -> 0);
  END IF;

  IF pg_catalog.to_regprocedure('private.lock_mail_receiving(uuid)') IS NOT NULL THEN
    PERFORM private.lock_mail_receiving(v_ctx.tenant_id);
  END IF;
  SELECT n.unmet, n.proof_id INTO v_check FROM private.support_address_unmet(v_now) AS n;
  IF v_check.unmet <> '[]'::jsonb THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_ready', 'unmet', v_check.unmet);
  END IF;

  IF v_now.state = 'open' THEN
    UPDATE public.support_inboxes AS i
       SET inbound_address = v_now.public_address, from_address = s.email, from_name = s.name
      FROM private.support_default_sender(v_ctx.tenant_id) AS s
     WHERE i.tenant_id = v_ctx.tenant_id AND i.id = v_now.inbox_id AND i.inbound_address IS NULL;
    UPDATE private.support_address_setups AS u
       SET state = 'active', address_installed = FOUND, route_proof_id = v_check.proof_id,
           activated_by = v_ctx.actor_id, activated_at = pg_catalog.clock_timestamp(),
           revision = u.revision + 1, changed_by = v_ctx.actor_id, changed_at = pg_catalog.clock_timestamp()
     WHERE u.tenant_id = v_ctx.tenant_id AND u.id = p_setup_id;
    v_verb := 'address_setup_activated';
  ELSIF v_now.route_proof_id <> v_check.proof_id THEN
    UPDATE private.support_address_setups AS u
       SET route_proof_id = v_check.proof_id,
           revision = u.revision + 1, changed_by = v_ctx.actor_id, changed_at = pg_catalog.clock_timestamp()
     WHERE u.tenant_id = v_ctx.tenant_id AND u.id = p_setup_id;
    v_verb := 'address_setup_confirmed';
  END IF;

  INSERT INTO private.support_address_requests (tenant_id, id, setup_id, input_digest, actor_id)
  VALUES (v_ctx.tenant_id, p_request_id, p_setup_id,
          pg_catalog.sha256(pg_catalog.convert_to(v_input::text, 'UTF8')), v_ctx.actor_id);
  IF v_verb IS NOT NULL THEN
    INSERT INTO public.support_audit_log (tenant_id, id, actor_profile_id, verb, body, metadata)
    VALUES (v_ctx.tenant_id, p_request_id, private.caller_profile_id(), v_verb,
            CASE v_verb WHEN 'address_setup_activated' THEN 'An email address went live for a Support inbox.'
                 ELSE 'A new test confirmed a live email address.' END,
            pg_catalog.jsonb_build_object('setupId', p_setup_id, 'revision', v_now.revision + 1));
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'saved', 'setup', private.support_address_setup_list(v_ctx.tenant_id, p_setup_id) -> 0);
END;
$$;
COMMENT ON FUNCTION tenant_guard.activate_support_address_setup(uuid, uuid, uuid, integer) IS
  'Human command (AL-1806): a tenant administrator makes a registered and proved address live for its inbox, or takes a newer accepted proof for a live one. It answers with everything that is still missing.';
REVOKE ALL ON FUNCTION tenant_guard.activate_support_address_setup(uuid, uuid, uuid, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.activate_support_address_setup(uuid, uuid, uuid, integer) TO authenticated;

CREATE FUNCTION tenant_guard.let_in_older_support_mail(
  p_tenant_id uuid,
  p_request_id uuid,
  p_setup_id uuid,
  p_expected_revision integer,
  p_until timestamptz,
  p_count integer
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_input jsonb;
  v_now private.support_address_setups;
  v_unmet jsonb;
  v_mail jsonb;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  IF pg_catalog.num_nulls(p_request_id, p_setup_id, p_expected_revision, p_until, p_count) > 0
     OR p_count < 1 OR p_until > pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION 'support_address_setup_invalid' USING ERRCODE = '22023';
  END IF;
  PERFORM private.hold_support_settings(v_ctx);

  v_input := pg_catalog.jsonb_build_object(
    'command', 'let_in', 'setup', p_setup_id, 'revision', p_expected_revision,
    'until', EXTRACT(epoch FROM p_until), 'count', p_count);
  IF private.support_address_asked(v_ctx.tenant_id, p_request_id, v_input) IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'saved', 'setup', private.support_address_setup_list(v_ctx.tenant_id, p_setup_id) -> 0);
  END IF;
  SELECT u.* INTO v_now FROM private.support_address_setups AS u
   WHERE u.tenant_id = v_ctx.tenant_id AND u.id = p_setup_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'support_address_setup_not_found' USING ERRCODE = 'P0002';
  ELSIF v_now.state <> 'active' OR v_now.revision <> p_expected_revision THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', CASE v_now.state WHEN 'canceled' THEN 'ended' WHEN 'open' THEN 'not_live' ELSE 'changed' END,
      'setup', private.support_address_setup_list(v_ctx.tenant_id, p_setup_id) -> 0);
  END IF;

  IF pg_catalog.to_regprocedure('private.lock_mail_receiving(uuid)') IS NOT NULL THEN
    PERFORM private.lock_mail_receiving(v_ctx.tenant_id);
  END IF;
  SELECT n.unmet INTO v_unmet FROM private.support_address_unmet(v_now) AS n;
  IF v_unmet <> '[]'::jsonb THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_ready', 'unmet', v_unmet);
  END IF;
  v_mail := private.support_older_mail(v_now, p_until);
  IF (v_mail ->> 'count')::integer <> p_count THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'older_mail_changed');
  END IF;

  UPDATE private.support_address_setups AS u
     SET older_mail_let_ins = u.older_mail_let_ins
           || pg_catalog.tstzrange(p_until, pg_catalog.clock_timestamp(), '[]'),
         revision = u.revision + 1, changed_by = v_ctx.actor_id, changed_at = pg_catalog.clock_timestamp()
   WHERE u.tenant_id = v_ctx.tenant_id AND u.id = p_setup_id;
  INSERT INTO private.support_address_requests (tenant_id, id, setup_id, input_digest, actor_id)
  VALUES (v_ctx.tenant_id, p_request_id, p_setup_id,
          pg_catalog.sha256(pg_catalog.convert_to(v_input::text, 'UTF8')), v_ctx.actor_id);
  INSERT INTO public.support_audit_log (tenant_id, id, actor_profile_id, verb, body, metadata)
  VALUES (v_ctx.tenant_id, p_request_id, private.caller_profile_id(), 'address_older_mail_let_in',
          'Older mail for a live email address was let in.',
          pg_catalog.jsonb_build_object(
            'setupId', p_setup_id, 'revision', v_now.revision + 1, 'until', p_until, 'count', p_count,
            'more', v_mail -> 'more'));
  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'saved', 'setup', private.support_address_setup_list(v_ctx.tenant_id, p_setup_id) -> 0);
END;
$$;
COMMENT ON FUNCTION tenant_guard.let_in_older_support_mail(uuid, uuid, uuid, integer, timestamptz, integer) IS
  'Human command (AL-1806): a tenant administrator lets the mail in that the review of a live address showed: p_until is its time and p_count its number. The schedule delivers it. It is refused when that mail changed or the route of the address is not proved. Mail that arrives later waits again.';
REVOKE ALL ON FUNCTION tenant_guard.let_in_older_support_mail(uuid, uuid, uuid, integer, timestamptz, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.let_in_older_support_mail(uuid, uuid, uuid, integer, timestamptz, integer)
  TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.read_support_address_review(p_tenant_id uuid, p_setup_id uuid)
RETURNS jsonb LANGUAGE sql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
  SELECT tenant_guard.read_support_address_review(p_tenant_id, p_setup_id);
$$;
REVOKE ALL ON FUNCTION public.read_support_address_review(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_support_address_review(uuid, uuid) TO authenticated;

CREATE FUNCTION public.activate_support_address_setup(
  p_tenant_id uuid,
  p_request_id uuid,
  p_setup_id uuid,
  p_expected_revision integer
)
RETURNS jsonb LANGUAGE sql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
  SELECT tenant_guard.activate_support_address_setup(p_tenant_id, p_request_id, p_setup_id, p_expected_revision);
$$;
REVOKE ALL ON FUNCTION public.activate_support_address_setup(uuid, uuid, uuid, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.activate_support_address_setup(uuid, uuid, uuid, integer) TO authenticated;

CREATE FUNCTION public.let_in_older_support_mail(
  p_tenant_id uuid,
  p_request_id uuid,
  p_setup_id uuid,
  p_expected_revision integer,
  p_until timestamptz,
  p_count integer
)
RETURNS jsonb LANGUAGE sql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
  SELECT tenant_guard.let_in_older_support_mail(
    p_tenant_id, p_request_id, p_setup_id, p_expected_revision, p_until, p_count);
$$;
REVOKE ALL ON FUNCTION public.let_in_older_support_mail(uuid, uuid, uuid, integer, timestamptz, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.let_in_older_support_mail(uuid, uuid, uuid, integer, timestamptz, integer)
  TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
