-- AL-1806. An administrator starts setting up an email address for a Support inbox, leaves, and goes on
-- later (REQ26-D25-R01, R02, R03, R07, R22, R23).
-- Until now an inbox got its address from somebody with access to the database.
--
-- Adds:
-- 1. private.support_address_setups: a choice of an inbox, one of two ways (an address people already use,
--    or a new one) and the address. Saving it proves nothing and routes nothing. revision is what the next
--    save expects. generation names the exact choice a proof belongs to: another inbox, way or address is a
--    new one, another mail service is not. An organization has one unfinished setup per inbox and per
--    address, and at most 20. 20270357366831 makes a setup live and fills its last five columns. An inbox and
--    an address have one live setup, and nobody starts another one for them.
-- 2. private.support_address_requests: which request made which change. A lost answer is settled by asking
--    again with the same ID, and an ID that asked for something else is refused.
-- 3. read_support_address_setups, save_support_address_setup and cancel_support_address_setup, for a tenant
--    administrator. The right is checked at the start and again under the lock. Two people who save at once
--    get one saved change and one answer that shows it. Every change writes its history line in the same
--    transaction, without the address.
--
-- An address is kept exactly as packages/email/mailbox.ts gives it, with the name of that policy. Capital
-- letters before the @ stay. They never make a second setup, because two people would read them as one
-- address. A forwarding address that Asym gave out (20270357366829) never becomes the address of a setup.
--
-- What the inboxes and the saved routes do with an address today is the answer of 20270357366820.
--
-- Locks: only new objects. A command takes the organization, the assignment, the settings lock that the
-- inbox commands of AL-1668 and AL-1835 take, and then the setup row.
--
-- The running release knows none of this. The pages start nothing while SUPPORT_ADDRESS_SETUP_ENABLED is
-- off.
--
-- Recovery. This file runs in one transaction. A second run fails at the first CREATE (42723) and changes
-- nothing. The check is true only once this file has committed. Then follow docs/ops/release-job.md, "If the
-- migration committed but its ledger row is missing".
-- Check begins
-- SELECT pg_catalog.to_regprocedure('public.cancel_support_address_setup(uuid, uuid, uuid, integer)')
--   IS NOT NULL AS committed;
-- Check ends
-- Version: 20270357366828.
--
-- Grants: docs/security/function-execute-grants/al-1806-support-address.md.
-- Down: rollback_20270357366828_al1806_support_address_setup.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE FUNCTION private.support_address_is_canonical(p_address text)
RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = ''
AS $$
  SELECT pg_catalog.length(p_address) <= 254
     AND pg_catalog.strpos(p_address, '@') BETWEEN 2 AND 65
     AND (p_address COLLATE "C") ~ '^[A-Za-z0-9_!#$%&''*+/=?^`{|}~-]+(\.[A-Za-z0-9_!#$%&''*+/=?^`{|}~-]+)*@([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$'
     AND (p_address COLLATE "C") !~ '\.[0-9]+$';
$$;
REVOKE ALL ON FUNCTION private.support_address_is_canonical(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.support_address_is_canonical(text) TO tenant_guard;

CREATE TABLE private.support_address_setups (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  id uuid NOT NULL,
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'active', 'canceled')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  generation integer NOT NULL DEFAULT 1 CHECK (generation > 0),
  inbox_id text,
  path text CHECK (path IN ('existing', 'new')),
  existing_address text CHECK (private.support_address_is_canonical(existing_address)),
  new_address text CHECK (private.support_address_is_canonical(new_address)),
  public_address text GENERATED ALWAYS AS (
    CASE path WHEN 'existing' THEN existing_address WHEN 'new' THEN new_address END) STORED,
  address_policy text CHECK (address_policy ~ '^mailbox/[1-9][0-9]{0,3}$'),
  mail_service text CHECK (mail_service IN ('google', 'microsoft', 'other')),
  receiving_address text CHECK (private.support_address_is_canonical(receiving_address)),
  connection_id uuid,
  created_by uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  changed_by uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  changed_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  activated_by uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  activated_at timestamptz,
  route_proof_id uuid,
  address_installed boolean NOT NULL DEFAULT false,
  older_mail_let_ins tstzrange[] NOT NULL DEFAULT ARRAY[]::tstzrange[],
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, inbox_id) REFERENCES public.support_inboxes (tenant_id, id) ON DELETE RESTRICT,
  CHECK (address_policy IS NOT NULL OR pg_catalog.num_nonnulls(existing_address, new_address) = 0),
  CHECK (pg_catalog.num_nonnulls(receiving_address, connection_id) = 0
         OR pg_catalog.num_nulls(receiving_address, connection_id, inbox_id, public_address) = 0),
  CHECK (CASE state
           WHEN 'active' THEN pg_catalog.num_nulls(receiving_address, activated_at, route_proof_id) = 0
           ELSE pg_catalog.num_nonnulls(activated_by, activated_at, route_proof_id) = 0
                AND NOT address_installed AND older_mail_let_ins = ARRAY[]::tstzrange[] END)
);
COMMENT ON TABLE private.support_address_setups IS
  'AL-1806: one email address that an administrator sets up for a Support inbox. Only an active setup routes mail. generation names the exact choice a proof belongs to; revision is what the next save expects. receiving_address is where its mail reaches Asym once the address is registered. route_proof_id is the accepted proof that a live address answers with. address_installed: the inbox had no address before. older_mail_let_ins: each time an administrator let in mail that came the older way, from the time the review showed to the time of the decision. What was in review by the first of the two goes to the inbox of the earliest decision.';
CREATE UNIQUE INDEX support_address_setups_open_inbox
  ON private.support_address_setups (tenant_id, inbox_id) WHERE state = 'open' AND inbox_id IS NOT NULL;
CREATE UNIQUE INDEX support_address_setups_open_address
  ON private.support_address_setups (tenant_id, pg_catalog.lower(public_address))
  WHERE state = 'open' AND public_address IS NOT NULL;
CREATE UNIQUE INDEX support_address_setups_active_inbox
  ON private.support_address_setups (tenant_id, inbox_id) WHERE state = 'active';
CREATE UNIQUE INDEX support_address_setups_active_address
  ON private.support_address_setups (tenant_id, pg_catalog.lower(public_address)) WHERE state = 'active';
CREATE INDEX support_address_setups_created_by ON private.support_address_setups (created_by);
CREATE INDEX support_address_setups_changed_by ON private.support_address_setups (changed_by);
CREATE INDEX support_address_setups_activated_by ON private.support_address_setups (activated_by);
ALTER TABLE private.support_address_setups ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.support_address_setups FORCE ROW LEVEL SECURITY;
REVOKE ALL ON private.support_address_setups FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT,
      INSERT (tenant_id, id, inbox_id, path, existing_address, new_address, address_policy, mail_service,
              created_by, changed_by),
      UPDATE (state, revision, generation, inbox_id, path, existing_address, new_address, address_policy,
              mail_service, receiving_address, connection_id, changed_by, changed_at, activated_by, activated_at,
              route_proof_id, address_installed, older_mail_let_ins)
  ON private.support_address_setups TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.support_address_setups FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TABLE private.support_address_requests (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  id uuid NOT NULL,
  setup_id uuid NOT NULL,
  input_digest bytea NOT NULL CHECK (pg_catalog.octet_length(input_digest) = 32),
  actor_id uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, setup_id) REFERENCES private.support_address_setups (tenant_id, id) ON DELETE CASCADE
);
COMMENT ON TABLE private.support_address_requests IS
  'AL-1806: which request made which change to an address setup, so that a lost answer is settled by asking again. The digest stands for what was asked; staff cannot read it.';
CREATE INDEX support_address_requests_setup ON private.support_address_requests (tenant_id, setup_id);
CREATE INDEX support_address_requests_actor ON private.support_address_requests (actor_id);
ALTER TABLE private.support_address_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.support_address_requests FORCE ROW LEVEL SECURITY;
REVOKE ALL ON private.support_address_requests FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT (tenant_id, id, setup_id, input_digest, actor_id)
  ON private.support_address_requests TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.support_address_requests FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE FUNCTION private.hold_support_settings(p_ctx tenant_guard.command_context)
RETURNS void LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
DECLARE
  v_admin boolean;
BEGIN
  PERFORM private.hold_support_people(p_ctx.tenant_id, p_ctx.assignment_id, ARRAY[]::uuid[]);
  PERFORM tenant_guard.lock_live_assignment(p_ctx, 'admin.dashboard.access');
  SELECT m.is_tenant_admin INTO v_admin FROM authz.memberships AS m
   WHERE m.tenant_id = p_ctx.tenant_id AND m.id = p_ctx.assignment_id;
  IF v_admin IS NOT TRUE THEN
    RAISE EXCEPTION 'support_settings_need_tenant_administrator' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('support_settings:' || p_ctx.tenant_id::text, 0));
END;
$$;
COMMENT ON FUNCTION private.hold_support_settings(tenant_guard.command_context) IS
  'AL-1806: until COMMIT the caller stays a tenant administrator and nobody else changes the Support settings of this organization.';
REVOKE ALL ON FUNCTION private.hold_support_settings(tenant_guard.command_context)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.hold_support_settings(tenant_guard.command_context) TO tenant_guard;

CREATE FUNCTION private.support_address_asked(p_tenant_id uuid, p_request_id uuid, p_input jsonb)
RETURNS uuid LANGUAGE plpgsql STABLE PARALLEL UNSAFE SET search_path = ''
AS $$
DECLARE
  v_asked record;
BEGIN
  SELECT r.setup_id, r.input_digest INTO v_asked
    FROM private.support_address_requests AS r
   WHERE r.tenant_id = p_tenant_id AND r.id = p_request_id;
  IF FOUND THEN
    IF v_asked.input_digest = pg_catalog.sha256(pg_catalog.convert_to(p_input::text, 'UTF8')) THEN
      RETURN v_asked.setup_id;
    END IF;
  ELSIF NOT EXISTS (SELECT FROM public.support_audit_log AS g
       WHERE g.tenant_id = p_tenant_id AND g.id = p_request_id) THEN
    RETURN NULL;
  END IF;
  RAISE EXCEPTION 'support_address_request_reused' USING ERRCODE = '22023';
END;
$$;
COMMENT ON FUNCTION private.support_address_asked(uuid, uuid, jsonb) IS
  'AL-1806: the setup that this request already changed, or NULL for a new request. An ID that asked for something else is refused.';
REVOKE ALL ON FUNCTION private.support_address_asked(uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.support_address_asked(uuid, uuid, jsonb) TO tenant_guard;

CREATE FUNCTION private.support_address_signs_in(p_tenant_id uuid, p_address text)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER PARALLEL UNSAFE SET search_path = ''
AS $$
BEGIN
  IF p_tenant_id IS NULL
     OR p_tenant_id IS DISTINCT FROM NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::uuid THEN
    RAISE EXCEPTION 'support_address_setup_not_found' USING ERRCODE = '42501';
  END IF;
  RETURN EXISTS (
    SELECT FROM (
             SELECT u.id FROM auth.users AS u
              WHERE u.email = public.normalize_email(p_address) AND NOT u.is_sso_user
              UNION
             SELECT d.user_id FROM private.donor_logins AS d WHERE d.mailbox = public.normalize_email(p_address)
           ) AS login (id)
      JOIN auth.users AS u ON u.id = login.id AND (pg_catalog.to_jsonb(u) ->> 'deleted_at') IS NULL
      JOIN authz.memberships AS m ON m.tenant_id = p_tenant_id AND m.is_active AND m.revoked_at IS NULL
       AND m.user_id = ANY (private.person_logins(u.id)));
END;
$$;
COMMENT ON FUNCTION private.support_address_signs_in(uuid, text) IS
  'AL-1806: whether a person with access to this organization signs in with this address, with any login of theirs. Mail to an inbox is read by several people, and with a password mail one of them could sign in as that person. It says nothing about the account of anybody else.';
REVOKE ALL ON FUNCTION private.support_address_signs_in(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.support_address_signs_in(uuid, text) TO tenant_guard;

CREATE FUNCTION private.support_address_conflict(
  p_tenant_id uuid, p_setup_id uuid, p_inbox_id text, p_address text)
RETURNS jsonb LANGUAGE plpgsql STABLE PARALLEL UNSAFE SET search_path = ''
AS $$
DECLARE
  v_address text;
  v_inbox text;
  v_setup uuid;
BEGIN
  IF p_inbox_id IS NOT NULL THEN
    SELECT i.inbound_address INTO v_address FROM public.support_inboxes AS i
     WHERE i.tenant_id = p_tenant_id AND i.id = p_inbox_id;
    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'inbox_gone');
    END IF;
  END IF;
  IF pg_catalog.to_regclass('private.support_address_targets') IS NOT NULL THEN
    IF EXISTS (SELECT FROM private.support_address_targets AS t
                WHERE t.tenant_id = p_tenant_id AND t.forwarded
                  AND pg_catalog.lower(t.address) = pg_catalog.lower(p_address)) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'address_forwards');
    END IF;
  END IF;
  IF p_address IS NOT NULL AND private.support_address_signs_in(p_tenant_id, p_address) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'address_signs_in');
  END IF;
  SELECT m.inbox_id INTO v_inbox FROM private.support_route_matches(p_tenant_id, ARRAY[p_address]) AS m
   WHERE m.source <> 'domain_default' AND m.inbox_id IS DISTINCT FROM p_inbox_id
   ORDER BY m.inbox_id LIMIT 1;
  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'address_in_use', 'inboxId', v_inbox);
  ELSIF pg_catalog.lower(v_address) <> pg_catalog.lower(p_address) OR EXISTS (
          SELECT FROM private.support_address_setups AS u
           WHERE u.tenant_id = p_tenant_id AND u.state = 'active' AND u.inbox_id = p_inbox_id AND u.id <> p_setup_id) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'inbox_has_address');
  END IF;
  SELECT u.id INTO v_setup FROM private.support_address_setups AS u
   WHERE u.tenant_id = p_tenant_id AND u.state = 'open' AND u.inbox_id = p_inbox_id AND u.id <> p_setup_id;
  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'inbox_in_setup', 'setupId', v_setup);
  END IF;
  SELECT u.id INTO v_setup FROM private.support_address_setups AS u
   WHERE u.tenant_id = p_tenant_id AND u.state = 'open' AND u.id <> p_setup_id
     AND pg_catalog.lower(u.public_address) = pg_catalog.lower(p_address);
  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'address_in_setup', 'setupId', v_setup);
  END IF;
  RETURN NULL;
END;
$$;
COMMENT ON FUNCTION private.support_address_conflict(uuid, uuid, text, text) IS
  'AL-1806: why this setup cannot have this inbox or this address now, or NULL. Capital letters never make a second address, a forwarding address is never the address that people write to, and neither is an address with which somebody signs in here.';
REVOKE ALL ON FUNCTION private.support_address_conflict(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.support_address_conflict(uuid, uuid, text, text) TO tenant_guard;

CREATE FUNCTION private.support_address_setup_list(p_tenant_id uuid, p_setup_id uuid)
RETURNS jsonb LANGUAGE sql STABLE PARALLEL UNSAFE SET search_path = ''
AS $$
  WITH staff AS MATERIALIZED (
    SELECT s.user_id, s.name FROM private.support_staff(p_tenant_id, NULL) AS s)
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'id', u.id, 'revision', u.revision, 'generation', u.generation,
           'stage', CASE WHEN u.state <> 'open' THEN u.state
                         WHEN u.receiving_address IS NULL THEN 'draft' ELSE 'capturing' END,
           'inboxId', u.inbox_id, 'path', u.path, 'publicAddress', u.public_address,
           'mailService', u.mail_service, 'receivingAddress', u.receiving_address,
           'addresses', pg_catalog.jsonb_build_object('existing', u.existing_address, 'new', u.new_address),
           'startedBy', CASE WHEN u.created_by IS NOT NULL THEN
             pg_catalog.jsonb_build_object('id', u.created_by, 'name', a.name) END,
           'startedAt', u.created_at,
           'changedBy', CASE WHEN u.changed_by IS NOT NULL THEN
             pg_catalog.jsonb_build_object('id', u.changed_by, 'name', b.name) END,
           'changedAt', u.changed_at,
           'activatedBy', CASE WHEN u.activated_by IS NOT NULL THEN
             pg_catalog.jsonb_build_object('id', u.activated_by, 'name', c.name) END,
           'activatedAt', u.activated_at)
           ORDER BY u.changed_at DESC, u.id), '[]'::jsonb)
    FROM private.support_address_setups AS u
    LEFT JOIN staff AS a ON a.user_id = u.created_by
    LEFT JOIN staff AS b ON b.user_id = u.changed_by
    LEFT JOIN staff AS c ON c.user_id = u.activated_by
   WHERE u.tenant_id = p_tenant_id
     AND CASE WHEN p_setup_id IS NULL THEN u.state = 'open' ELSE u.id = p_setup_id END;
$$;
REVOKE ALL ON FUNCTION private.support_address_setup_list(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.support_address_setup_list(uuid, uuid) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.read_support_address_setups(p_tenant_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  IF v_ctx.is_tenant_admin IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('allowed', false);
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'allowed', true,
    'inboxes', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'id', i.id, 'name', i.name, 'address', i.inbound_address, 'activeSetupId', u.id)
               ORDER BY i.is_default DESC, pg_catalog.lower(i.name), i.id), '[]'::jsonb)
        FROM public.support_inboxes AS i
        LEFT JOIN private.support_address_setups AS u
          ON u.tenant_id = i.tenant_id AND u.inbox_id = i.id AND u.state = 'active'
       WHERE i.tenant_id = v_ctx.tenant_id),
    'setups', private.support_address_setup_list(v_ctx.tenant_id, NULL));
END;
$$;
COMMENT ON FUNCTION tenant_guard.read_support_address_setups(uuid) IS
  'Human command (AL-1806): the unfinished email setups and the inboxes with their live setup, for a tenant administrator.';
REVOKE ALL ON FUNCTION tenant_guard.read_support_address_setups(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_support_address_setups(uuid) TO authenticated;

CREATE FUNCTION tenant_guard.save_support_address_setup(
  p_tenant_id uuid,
  p_request_id uuid,
  p_setup_id uuid,
  p_expected_revision integer,
  p_inbox_id text,
  p_path text,
  p_public_address text,
  p_address_policy text,
  p_mail_service text
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_input jsonb;
  v_id uuid;
  v_now private.support_address_setups;
  v_conflict jsonb;
  v_kept boolean;
  v_verb text;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  IF p_request_id IS NULL OR (p_setup_id IS NULL) <> (p_expected_revision IS NULL)
     OR (p_path IN ('existing', 'new')) IS FALSE
     OR (p_mail_service IN ('google', 'microsoft', 'other')) IS FALSE
     OR (p_public_address IS NOT NULL AND (p_path IS NULL OR p_address_policy IS NULL))
     OR private.support_address_is_canonical(p_public_address) IS FALSE THEN
    RAISE EXCEPTION 'support_address_setup_invalid' USING ERRCODE = '22023';
  END IF;
  PERFORM private.hold_support_settings(v_ctx);

  v_input := pg_catalog.jsonb_build_object(
    'command', 'save', 'setup', p_setup_id, 'revision', p_expected_revision, 'inbox', p_inbox_id,
    'path', p_path, 'address', p_public_address, 'policy', p_address_policy, 'service', p_mail_service);
  v_id := private.support_address_asked(v_ctx.tenant_id, p_request_id, v_input);
  IF v_id IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'saved', 'setup', private.support_address_setup_list(v_ctx.tenant_id, v_id) -> 0);
  END IF;

  IF p_setup_id IS NULL THEN
    v_id := p_request_id;
    IF (SELECT pg_catalog.count(*) FROM private.support_address_setups AS u
         WHERE u.tenant_id = v_ctx.tenant_id AND u.state = 'open') >= 20 THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'too_many');
    END IF;
    v_conflict := private.support_address_conflict(v_ctx.tenant_id, v_id, p_inbox_id, p_public_address);
    IF v_conflict IS NOT NULL THEN
      RETURN v_conflict;
    END IF;
    INSERT INTO private.support_address_setups (
      tenant_id, id, inbox_id, path, existing_address, new_address, address_policy, mail_service,
      created_by, changed_by)
    VALUES (v_ctx.tenant_id, v_id, p_inbox_id, p_path,
            CASE p_path WHEN 'existing' THEN p_public_address END,
            CASE p_path WHEN 'new' THEN p_public_address END,
            CASE WHEN p_public_address IS NOT NULL THEN p_address_policy END, p_mail_service,
            v_ctx.actor_id, v_ctx.actor_id);
    v_verb := 'address_setup_started';
  ELSE
    v_id := p_setup_id;
    SELECT u.* INTO v_now FROM private.support_address_setups AS u
     WHERE u.tenant_id = v_ctx.tenant_id AND u.id = v_id
       FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'support_address_setup_not_found' USING ERRCODE = 'P0002';
    ELSIF v_now.state <> 'open' OR v_now.revision <> p_expected_revision THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', CASE v_now.state WHEN 'open' THEN 'changed' ELSE 'ended' END,
        'setup', private.support_address_setup_list(v_ctx.tenant_id, v_id) -> 0);
    ELSIF (v_now.inbox_id, v_now.path, v_now.public_address, v_now.mail_service)
          IS DISTINCT FROM (p_inbox_id, p_path, p_public_address, p_mail_service) THEN
      v_conflict := private.support_address_conflict(v_ctx.tenant_id, v_id, p_inbox_id, p_public_address);
      IF v_conflict IS NOT NULL THEN
        RETURN v_conflict;
      END IF;
      v_kept := (v_now.inbox_id, v_now.path, v_now.public_address)
                IS NOT DISTINCT FROM (p_inbox_id, p_path, p_public_address);
      UPDATE private.support_address_setups AS u
         SET inbox_id = p_inbox_id, path = p_path,
             existing_address = CASE p_path WHEN 'existing' THEN p_public_address ELSE u.existing_address END,
             new_address = CASE p_path WHEN 'new' THEN p_public_address ELSE u.new_address END,
             address_policy = CASE WHEN p_public_address IS NOT NULL THEN p_address_policy ELSE u.address_policy END,
             mail_service = p_mail_service,
             receiving_address = CASE WHEN v_kept THEN u.receiving_address END,
             connection_id = CASE WHEN v_kept THEN u.connection_id END,
             revision = u.revision + 1, generation = u.generation + CASE WHEN v_kept THEN 0 ELSE 1 END,
             changed_by = v_ctx.actor_id, changed_at = pg_catalog.clock_timestamp()
       WHERE u.tenant_id = v_ctx.tenant_id AND u.id = v_id;
      v_verb := 'address_setup_changed';
    END IF;
  END IF;

  INSERT INTO private.support_address_requests (tenant_id, id, setup_id, input_digest, actor_id)
  VALUES (v_ctx.tenant_id, p_request_id, v_id,
          pg_catalog.sha256(pg_catalog.convert_to(v_input::text, 'UTF8')), v_ctx.actor_id);
  IF v_verb IS NOT NULL THEN
    INSERT INTO public.support_audit_log (tenant_id, id, actor_profile_id, verb, body, metadata)
    SELECT v_ctx.tenant_id, p_request_id, private.caller_profile_id(), v_verb,
           CASE v_verb WHEN 'address_setup_started' THEN 'Setting up an email address was started.'
                ELSE 'The setup of an email address was changed.' END,
           pg_catalog.jsonb_build_object('setupId', u.id, 'revision', u.revision)
      FROM private.support_address_setups AS u
     WHERE u.tenant_id = v_ctx.tenant_id AND u.id = v_id;
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'saved', 'setup', private.support_address_setup_list(v_ctx.tenant_id, v_id) -> 0);
END;
$$;
COMMENT ON FUNCTION tenant_guard.save_support_address_setup(uuid, uuid, uuid, integer, text, text, text, text, text) IS
  'Human command (AL-1806): a tenant administrator starts setting up an email address for a Support inbox, or changes an unfinished setup.';
REVOKE ALL ON FUNCTION tenant_guard.save_support_address_setup(uuid, uuid, uuid, integer, text, text, text, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.save_support_address_setup(uuid, uuid, uuid, integer, text, text, text, text, text) TO authenticated;

CREATE FUNCTION tenant_guard.cancel_support_address_setup(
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
  v_asked uuid;
  v_now private.support_address_setups;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  IF pg_catalog.num_nulls(p_request_id, p_setup_id, p_expected_revision) > 0 THEN
    RAISE EXCEPTION 'support_address_setup_invalid' USING ERRCODE = '22023';
  END IF;
  PERFORM private.hold_support_settings(v_ctx);

  v_input := pg_catalog.jsonb_build_object(
    'command', 'cancel', 'setup', p_setup_id, 'revision', p_expected_revision);
  v_asked := private.support_address_asked(v_ctx.tenant_id, p_request_id, v_input);
  SELECT u.* INTO v_now FROM private.support_address_setups AS u
   WHERE u.tenant_id = v_ctx.tenant_id AND u.id = p_setup_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'support_address_setup_not_found' USING ERRCODE = 'P0002';
  ELSIF v_asked IS NULL AND v_now.state = 'active' THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'ended', 'setup', private.support_address_setup_list(v_ctx.tenant_id, p_setup_id) -> 0);
  ELSIF v_asked IS NULL AND v_now.state = 'open' THEN
    IF v_now.revision <> p_expected_revision THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'changed', 'setup', private.support_address_setup_list(v_ctx.tenant_id, p_setup_id) -> 0);
    END IF;
    UPDATE private.support_address_setups AS u
       SET state = 'canceled', revision = u.revision + 1,
           changed_by = v_ctx.actor_id, changed_at = pg_catalog.clock_timestamp()
     WHERE u.tenant_id = v_ctx.tenant_id AND u.id = p_setup_id;
    INSERT INTO private.support_address_requests (tenant_id, id, setup_id, input_digest, actor_id)
    VALUES (v_ctx.tenant_id, p_request_id, p_setup_id,
            pg_catalog.sha256(pg_catalog.convert_to(v_input::text, 'UTF8')), v_ctx.actor_id);
    INSERT INTO public.support_audit_log (tenant_id, id, actor_profile_id, verb, body, metadata)
    VALUES (v_ctx.tenant_id, p_request_id, private.caller_profile_id(), 'address_setup_canceled',
            'The setup of an email address was canceled.',
            pg_catalog.jsonb_build_object('setupId', p_setup_id, 'revision', v_now.revision + 1));
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'saved', 'setup', private.support_address_setup_list(v_ctx.tenant_id, p_setup_id) -> 0);
END;
$$;
COMMENT ON FUNCTION tenant_guard.cancel_support_address_setup(uuid, uuid, uuid, integer) IS
  'Human command (AL-1806): a tenant administrator ends an unfinished setup. It keeps the mail that arrived and changes nothing at the mail service.';
REVOKE ALL ON FUNCTION tenant_guard.cancel_support_address_setup(uuid, uuid, uuid, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.cancel_support_address_setup(uuid, uuid, uuid, integer) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.read_support_address_setups(p_tenant_id uuid)
RETURNS jsonb LANGUAGE sql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
  SELECT tenant_guard.read_support_address_setups(p_tenant_id);
$$;
REVOKE ALL ON FUNCTION public.read_support_address_setups(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_support_address_setups(uuid) TO authenticated;

CREATE FUNCTION public.save_support_address_setup(
  p_tenant_id uuid,
  p_request_id uuid,
  p_setup_id uuid,
  p_expected_revision integer,
  p_inbox_id text,
  p_path text,
  p_public_address text,
  p_address_policy text,
  p_mail_service text
)
RETURNS jsonb LANGUAGE sql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
  SELECT tenant_guard.save_support_address_setup(
    p_tenant_id, p_request_id, p_setup_id, p_expected_revision, p_inbox_id, p_path, p_public_address,
    p_address_policy, p_mail_service);
$$;
REVOKE ALL ON FUNCTION public.save_support_address_setup(uuid, uuid, uuid, integer, text, text, text, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_support_address_setup(uuid, uuid, uuid, integer, text, text, text, text, text) TO authenticated;

CREATE FUNCTION public.cancel_support_address_setup(
  p_tenant_id uuid,
  p_request_id uuid,
  p_setup_id uuid,
  p_expected_revision integer
)
RETURNS jsonb LANGUAGE sql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
  SELECT tenant_guard.cancel_support_address_setup(p_tenant_id, p_request_id, p_setup_id, p_expected_revision);
$$;
REVOKE ALL ON FUNCTION public.cancel_support_address_setup(uuid, uuid, uuid, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.cancel_support_address_setup(uuid, uuid, uuid, integer) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
