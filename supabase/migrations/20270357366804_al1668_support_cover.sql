-- AL-1668. Who covers a Support inbox, and one way to assign a conversation (REQ26-D06-R02, R09).
-- Until now nobody could say who looks after an inbox, no screen could make a Support agent, and two
-- people who took the same conversation both saw success: the later one silently replaced the first.
--
-- Adds:
-- 1. private.support_inbox_cover: who looks after the unassigned conversations of an inbox. It
--    gives no access and makes nobody a Support agent. A person counts only while they are live
--    staff of the organization and an active Support agent.
-- 2. private.support_staff(uuid, uuid): the live staff of the organization entered, with the name
--    their colleagues may see, the address they sign in with, and whether they are a Support agent.
--    The address of a protected field worker is left out.
--    private.support_person_name(uuid, uuid): the name to use for a current or former assignee.
--    private.support_cover(uuid, boolean): what the commands below answer.
--    private.hold_support_people(uuid, uuid, uuid[]): locks the assignments of the caller and of the
--    people a command is about, in the order a removal locks them.
-- 3. read_support_cover, every live member of staff: each inbox with the people who cover it, and
--    the agents who can take a conversation. Only a tenant administrator also gets the staff.
-- 4. set_support_agent, tenant administrators: makes a member of staff a Support agent, or ends it.
--    A Support agent may answer people and hand a conversation to Member Care, so this is a step of
--    its own. It never links a row by its address: who had that address before may be somebody else.
-- 5. set_support_inbox_cover, tenant administrators: replaces the people of one inbox, if they are
--    still the ones the administrator saw. It never leaves an inbox without anybody.
-- 6. assign_support_conversation, every live member of staff: assigns a conversation to one agent
--    or to nobody, if it is still assigned as the caller saw it. Otherwise it answers who has it,
--    without a name if that is withheld. The change and its history line are one transaction. The
--    agent must be live staff. The team stays as it is, and the history names it. Asking for what
--    is already true changes nothing.
-- The history line of 4, 5 and 6 has the ID of the request. So a request that arrives again, even
-- after somebody undid it, changes nothing.
--
-- Changes: public.support_agents gets INSERT and UPDATE for tenant_guard, on the columns that 4
-- writes, with a policy each for the organization entered.
--
-- Locks, until COMMIT: SHARE ROW EXCLUSIVE on public.tenants, public.support_inboxes and auth.users
-- for the keys of the new table, ACCESS EXCLUSIVE on public.support_agents for its policies. Nothing
-- is scanned. Each wait is at most five seconds.
--
-- The running release calls none of the new commands. It still changes assignee_agent_id and writes
-- public.support_assignments directly, so authenticated keeps those rights here. Take them away
-- once that release is no longer one to go back to.
--
-- Recovery. This file runs in one transaction. A second run fails at CREATE TABLE (42P07) and
-- changes nothing. The check is true only once this file has committed. Then follow
-- docs/ops/release-job.md, "If the migration committed but its ledger row is missing".
-- Check begins
-- SELECT pg_catalog.to_regclass('private.support_inbox_cover') IS NOT NULL AS committed;
-- Check ends
-- Version: 20270357366804.
--
-- Grants: docs/security/function-execute-grants/al-1668-support-cover.md.
-- Down: rollback_20270357366804_al1668_support_cover.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE TABLE private.support_inbox_cover (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  inbox_id text NOT NULL,
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  PRIMARY KEY (tenant_id, inbox_id, user_id),
  FOREIGN KEY (tenant_id, inbox_id) REFERENCES public.support_inboxes (tenant_id, id) ON DELETE CASCADE
);
COMMENT ON TABLE private.support_inbox_cover IS
  'AL-1668: who looks after the unassigned conversations of a Support inbox. It gives no access and counts only while the person is live staff and an active Support agent.';
CREATE INDEX support_inbox_cover_user ON private.support_inbox_cover (user_id);
ALTER TABLE private.support_inbox_cover ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.support_inbox_cover FORCE ROW LEVEL SECURITY;
REVOKE ALL ON private.support_inbox_cover FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, DELETE ON private.support_inbox_cover TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.support_inbox_cover FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

GRANT INSERT (tenant_id, id, user_id, name, email), UPDATE (is_active, updated_at)
  ON public.support_agents TO tenant_guard;
CREATE POLICY tenant_guard_isolation_insert ON public.support_agents FOR INSERT TO tenant_guard
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE POLICY tenant_guard_isolation_update ON public.support_agents FOR UPDATE TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

-- Even after staff leave, another person can meet their name when taking a conversation.
-- Never fall back to a profile name for a worker whose public name is withheld.
CREATE FUNCTION private.support_person_name(p_tenant_id uuid, p_user_id uuid)
RETURNS text LANGUAGE sql STABLE PARALLEL UNSAFE SET search_path = ''
AS $$
  SELECT NULLIF(CASE
           WHEN w.worker_id IS NOT NULL THEN private.worker_public_name_in_tenant(p_tenant_id, w.worker_id)
           WHEN EXISTS (SELECT FROM authz.memberships AS m
                         WHERE m.tenant_id = p_tenant_id AND m.user_id = p_user_id AND m.role = 'staff')
             OR EXISTS (SELECT FROM public.support_agents AS a
                         WHERE a.tenant_id = p_tenant_id AND a.user_id = p_user_id)
           THEN NULLIF(private.profile_display_name(p_user_id), p_user_id::text)
         END, '')
    FROM (SELECT (
      SELECT k.id
        FROM public.account_links AS l
        JOIN public.missionaries AS k ON k.tenant_id = l.tenant_id AND k.party_id = l.party_id
       WHERE l.tenant_id = p_tenant_id AND l.user_id = p_user_id
       ORDER BY k.id LIMIT 1) AS worker_id) AS w
   WHERE p_tenant_id = tenant_guard.current_tenant_id();
$$;
REVOKE ALL ON FUNCTION private.support_person_name(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.support_person_name(uuid, uuid) TO tenant_guard;

-- A field worker who is staff too is named as their public pages name them, or not at all. While
-- those pages must not show who they are, their address is left out as well.
CREATE FUNCTION private.support_staff(p_tenant_id uuid, p_user_id uuid)
RETURNS TABLE(user_id uuid, name text, email text, is_agent boolean)
LANGUAGE plpgsql STABLE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF (pg_catalog.current_setting('app.current_tenant_id', true) = p_tenant_id::text) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: tenant mismatch' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT live.id, private.support_person_name(p_tenant_id, live.id),
           CASE WHEN NOT EXISTS (
             SELECT FROM public.account_links AS l
               JOIN public.missionaries AS w ON w.tenant_id = l.tenant_id AND w.party_id = l.party_id
               JOIN public.parties AS p ON p.tenant_id = w.tenant_id AND p.id = w.party_id
              WHERE l.tenant_id = p_tenant_id AND l.user_id = live.id
                AND (p.security_level IN ('standard', 'sensitive') AND NOT p.do_not_publish) IS NOT TRUE)
           THEN private.login_current_email(live.id) END,
           EXISTS (SELECT FROM public.support_agents AS a
             WHERE a.tenant_id = p_tenant_id AND a.user_id = live.id AND a.is_active)
      FROM (SELECT DISTINCT m.user_id AS id
              FROM authz.memberships AS m
             WHERE m.tenant_id = p_tenant_id AND (p_user_id IS NULL OR m.user_id = p_user_id)
               AND m.role = 'staff' AND m.is_active AND m.revoked_at IS NULL
               AND 'admin.dashboard.access' = ANY (authz.assignment_capabilities(m.id))) AS live;
END;
$$;
REVOKE ALL ON FUNCTION private.support_staff(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.support_staff(uuid, uuid) TO tenant_guard;

CREATE FUNCTION private.support_cover(p_tenant_id uuid, p_with_staff boolean)
RETURNS jsonb LANGUAGE sql STABLE PARALLEL UNSAFE SET search_path = ''
AS $$
  WITH staff AS MATERIALIZED (
    SELECT s.user_id, s.name, s.email, s.is_agent FROM private.support_staff(p_tenant_id, NULL) AS s)
  SELECT pg_catalog.jsonb_build_object(
    'inboxes', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'id', i.id, 'name', i.name, 'people', (
                 SELECT COALESCE(pg_catalog.jsonb_agg(
                          pg_catalog.jsonb_build_object('id', s.user_id, 'name', s.name)
                          ORDER BY pg_catalog.lower(s.name), s.user_id), '[]'::jsonb)
                   FROM private.support_inbox_cover AS c
                   JOIN staff AS s ON s.user_id = c.user_id AND s.is_agent
                  WHERE c.tenant_id = i.tenant_id AND c.inbox_id = i.id))
             ORDER BY i.is_default DESC, pg_catalog.lower(i.name), i.id), '[]'::jsonb)
        FROM public.support_inboxes AS i
       WHERE i.tenant_id = p_tenant_id),
    'agents', (
      SELECT COALESCE(pg_catalog.jsonb_agg(a.id ORDER BY a.id), '[]'::jsonb)
        FROM public.support_agents AS a
        JOIN staff AS s ON s.user_id = a.user_id
       WHERE a.tenant_id = p_tenant_id AND a.is_active),
    'staff', CASE WHEN p_with_staff THEN (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object('id', s.user_id, 'name', s.name, 'email', s.email, 'isAgent', s.is_agent)
               ORDER BY pg_catalog.lower(s.name), s.user_id), '[]'::jsonb)
        FROM staff AS s) END);
$$;
REVOKE ALL ON FUNCTION private.support_cover(uuid, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.support_cover(uuid, boolean) TO tenant_guard;

-- revoke_membership and the role change lock several assignments at once, by their IDs. A command
-- that took the caller's first and another person's later could wait for them forever.
CREATE FUNCTION private.hold_support_people(p_tenant_id uuid, p_assignment_id uuid, p_user_ids uuid[])
RETURNS void LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
BEGIN
  PERFORM private.share_lock_tenant(p_tenant_id);
  PERFORM FROM authz.memberships AS m
    WHERE m.tenant_id = p_tenant_id
      AND (m.id = p_assignment_id OR (m.user_id = ANY (p_user_ids) AND m.role = 'staff'))
    ORDER BY m.id FOR SHARE;
END;
$$;
REVOKE ALL ON FUNCTION private.hold_support_people(uuid, uuid, uuid[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.hold_support_people(uuid, uuid, uuid[]) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.read_support_cover(p_tenant_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  RETURN private.support_cover(v_ctx.tenant_id, (
    SELECT m.is_tenant_admin FROM authz.memberships AS m
     WHERE m.tenant_id = v_ctx.tenant_id AND m.id = v_ctx.assignment_id));
END;
$$;
COMMENT ON FUNCTION tenant_guard.read_support_cover(uuid) IS
  'Human command (AL-1668): who covers each Support inbox. A tenant administrator also gets the staff to choose from.';
REVOKE ALL ON FUNCTION tenant_guard.read_support_cover(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_support_cover(uuid) TO authenticated;

CREATE FUNCTION tenant_guard.set_support_agent(
  p_tenant_id uuid,
  p_request_id uuid,
  p_user_id uuid,
  p_active boolean
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_admin boolean;
  v_person record;
  v_agent text;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM private.hold_support_people(v_ctx.tenant_id, v_ctx.assignment_id, ARRAY[p_user_id]);
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.dashboard.access');
  SELECT m.is_tenant_admin INTO v_admin FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id AND m.id = v_ctx.assignment_id;
  IF v_admin IS NOT TRUE THEN
    RAISE EXCEPTION 'support_settings_need_tenant_administrator' USING ERRCODE = '42501';
  END IF;
  IF p_request_id IS NULL OR p_user_id IS NULL OR p_active IS NULL THEN
    RAISE EXCEPTION 'support_agent_invalid' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('support_settings:' || v_ctx.tenant_id::text, 0));
  SELECT s.user_id, s.name, s.email, s.is_agent INTO v_person
    FROM private.support_staff(v_ctx.tenant_id, p_user_id) AS s;

  IF v_person.user_id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unavailable');
  ELSIF v_person.is_agent = p_active OR EXISTS (
    SELECT FROM public.support_audit_log AS g
     WHERE g.tenant_id = v_ctx.tenant_id AND g.id = p_request_id AND g.verb = 'agent_changed') THEN
    RETURN private.support_cover(v_ctx.tenant_id, true) || pg_catalog.jsonb_build_object('outcome', 'saved');
  ELSIF p_active AND (v_person.name IS NULL OR v_person.email IS NULL) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'incomplete');
  END IF;

  IF p_active THEN
    SELECT a.id INTO v_agent FROM public.support_agents AS a
     WHERE a.tenant_id = v_ctx.tenant_id AND a.user_id = p_user_id
     ORDER BY a.id LIMIT 1;
    IF FOUND THEN
      UPDATE public.support_agents AS a SET is_active = true, updated_at = pg_catalog.now()
       WHERE a.tenant_id = v_ctx.tenant_id AND a.id = v_agent;
    ELSIF EXISTS (SELECT FROM public.support_agents AS a
           WHERE a.tenant_id = v_ctx.tenant_id AND pg_catalog.lower(a.email) = pg_catalog.lower(v_person.email)) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'address_taken');
    ELSE
      INSERT INTO public.support_agents (tenant_id, id, user_id, name, email)
      VALUES (v_ctx.tenant_id, 'agent-' || pg_catalog.gen_random_uuid()::text, p_user_id, v_person.name, v_person.email);
    END IF;
  ELSE
    UPDATE public.support_agents AS a SET is_active = false, updated_at = pg_catalog.now()
     WHERE a.tenant_id = v_ctx.tenant_id AND a.user_id = p_user_id AND a.is_active;
  END IF;
  INSERT INTO public.support_audit_log (tenant_id, id, actor_profile_id, verb, body, metadata)
  VALUES (v_ctx.tenant_id, p_request_id, private.caller_profile_id(), 'agent_changed',
          CASE WHEN p_active THEN 'A member of staff became a Support agent.'
               ELSE 'A member of staff is no longer a Support agent.' END,
          pg_catalog.jsonb_build_object('userId', p_user_id, 'active', p_active));
  RETURN private.support_cover(v_ctx.tenant_id, true) || pg_catalog.jsonb_build_object('outcome', 'saved');
END;
$$;
COMMENT ON FUNCTION tenant_guard.set_support_agent(uuid, uuid, uuid, boolean) IS
  'Human command (AL-1668): a tenant administrator makes a member of staff a Support agent, who may answer people, or ends it.';
REVOKE ALL ON FUNCTION tenant_guard.set_support_agent(uuid, uuid, uuid, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.set_support_agent(uuid, uuid, uuid, boolean) TO authenticated;

CREATE FUNCTION tenant_guard.set_support_inbox_cover(
  p_tenant_id uuid,
  p_request_id uuid,
  p_inbox_id text,
  p_user_ids uuid[],
  p_expected_user_ids uuid[]
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_admin boolean;
  v_inbox text;
  v_wanted uuid[];
  v_expected uuid[];
  v_agents uuid[];
  v_now uuid[];
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  IF p_request_id IS NULL OR p_user_ids IS NULL OR p_expected_user_ids IS NULL
     OR pg_catalog.array_position(p_user_ids, NULL) IS NOT NULL
     OR pg_catalog.cardinality(p_user_ids) > 200 OR pg_catalog.cardinality(p_expected_user_ids) > 200 THEN
    RAISE EXCEPTION 'support_cover_invalid' USING ERRCODE = '22023';
  END IF;
  PERFORM private.hold_support_people(v_ctx.tenant_id, v_ctx.assignment_id, p_user_ids);
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.dashboard.access');
  SELECT m.is_tenant_admin INTO v_admin FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id AND m.id = v_ctx.assignment_id;
  IF v_admin IS NOT TRUE THEN
    RAISE EXCEPTION 'support_settings_need_tenant_administrator' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('support_settings:' || v_ctx.tenant_id::text, 0));
  SELECT i.name INTO v_inbox FROM public.support_inboxes AS i
   WHERE i.tenant_id = v_ctx.tenant_id AND i.id = p_inbox_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'support_inbox_not_found' USING ERRCODE = 'P0002';
  END IF;

  v_wanted := ARRAY(SELECT DISTINCT u FROM pg_catalog.unnest(p_user_ids) AS u ORDER BY u);
  v_expected := ARRAY(SELECT DISTINCT u FROM pg_catalog.unnest(p_expected_user_ids) AS u ORDER BY u);
  v_agents := ARRAY(SELECT s.user_id FROM private.support_staff(v_ctx.tenant_id, NULL) AS s WHERE s.is_agent);
  v_now := ARRAY(SELECT c.user_id FROM private.support_inbox_cover AS c
                  WHERE c.tenant_id = v_ctx.tenant_id AND c.inbox_id = p_inbox_id AND c.user_id = ANY (v_agents)
                  ORDER BY c.user_id);
  IF pg_catalog.cardinality(v_wanted) = 0 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'empty');
  ELSIF v_wanted = v_now OR EXISTS (
    SELECT FROM public.support_audit_log AS g
     WHERE g.tenant_id = v_ctx.tenant_id AND g.id = p_request_id AND g.verb = 'inbox_cover_changed') THEN
    RETURN private.support_cover(v_ctx.tenant_id, true) || pg_catalog.jsonb_build_object('outcome', 'saved');
  ELSIF v_now <> v_expected THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed');
  ELSIF NOT v_wanted <@ v_agents THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unavailable');
  END IF;

  DELETE FROM private.support_inbox_cover AS c
   WHERE c.tenant_id = v_ctx.tenant_id AND c.inbox_id = p_inbox_id AND c.user_id <> ALL (v_wanted);
  INSERT INTO private.support_inbox_cover (tenant_id, inbox_id, user_id)
  SELECT v_ctx.tenant_id, p_inbox_id, u FROM pg_catalog.unnest(v_wanted) AS u
  ON CONFLICT DO NOTHING;
  INSERT INTO public.support_audit_log (tenant_id, id, actor_profile_id, verb, body, metadata)
  VALUES (v_ctx.tenant_id, p_request_id, private.caller_profile_id(), 'inbox_cover_changed',
          'The people who cover ' || v_inbox || ' were changed.',
          pg_catalog.jsonb_build_object('inboxId', p_inbox_id, 'before', v_now, 'after', v_wanted));
  RETURN private.support_cover(v_ctx.tenant_id, true) || pg_catalog.jsonb_build_object('outcome', 'saved');
END;
$$;
COMMENT ON FUNCTION tenant_guard.set_support_inbox_cover(uuid, uuid, text, uuid[], uuid[]) IS
  'Human command (AL-1668): a tenant administrator says which Support agents cover a Support inbox. It gives no access.';
REVOKE ALL ON FUNCTION tenant_guard.set_support_inbox_cover(uuid, uuid, text, uuid[], uuid[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.set_support_inbox_cover(uuid, uuid, text, uuid[], uuid[]) TO authenticated;

CREATE FUNCTION tenant_guard.assign_support_conversation(
  p_tenant_id uuid,
  p_request_id uuid,
  p_conversation_id text,
  p_assignee_agent_id text,
  p_expected_agent_id text,
  p_reason text
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_login uuid;
  v_now text;
  v_team text;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  IF p_request_id IS NULL OR p_reason IS NULL OR p_reason NOT IN ('manual', 'round_robin') THEN
    RAISE EXCEPTION 'support_assignment_invalid' USING ERRCODE = '22023';
  END IF;
  SELECT a.user_id INTO v_login FROM public.support_agents AS a
   WHERE a.tenant_id = v_ctx.tenant_id AND a.id = p_assignee_agent_id AND a.is_active;
  PERFORM private.hold_support_people(v_ctx.tenant_id, v_ctx.assignment_id, ARRAY[v_login]);
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.dashboard.access');
  SELECT c.assignee_agent_id, c.team_id INTO v_now, v_team
    FROM public.support_conversations AS c
   WHERE c.tenant_id = v_ctx.tenant_id AND c.id = p_conversation_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'support_conversation_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF v_now IS NOT DISTINCT FROM p_assignee_agent_id OR EXISTS (
    SELECT FROM public.support_assignments AS h
     WHERE h.tenant_id = v_ctx.tenant_id AND h.id = p_request_id AND h.conversation_id = p_conversation_id) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'assigned');
  ELSIF v_now IS DISTINCT FROM p_expected_agent_id THEN
    -- The row of an agent keeps the name it was made with, also of a worker who is protected now.
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed', 'assignee', (
      SELECT pg_catalog.jsonb_build_object('name', CASE WHEN a.user_id IS NULL THEN a.name
               ELSE private.support_person_name(v_ctx.tenant_id, a.user_id) END)
        FROM public.support_agents AS a
       WHERE a.tenant_id = v_ctx.tenant_id AND a.id = v_now));
  ELSIF p_assignee_agent_id IS NOT NULL AND NOT EXISTS (
    SELECT FROM private.support_staff(v_ctx.tenant_id, v_login) AS s
     WHERE s.user_id = v_login AND s.is_agent) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unavailable');
  END IF;

  UPDATE public.support_conversations AS c
     SET assignee_agent_id = p_assignee_agent_id, updated_at = pg_catalog.now()
   WHERE c.tenant_id = v_ctx.tenant_id AND c.id = p_conversation_id;
  INSERT INTO public.support_assignments (
    tenant_id, id, conversation_id, assignee_agent_id, team_id, reason, assigned_by_profile_id)
  VALUES (v_ctx.tenant_id, p_request_id, p_conversation_id, p_assignee_agent_id, v_team, p_reason,
          private.caller_profile_id());
  RETURN pg_catalog.jsonb_build_object('outcome', 'assigned');
END;
$$;
COMMENT ON FUNCTION tenant_guard.assign_support_conversation(uuid, uuid, text, text, text, text) IS
  'Human command (AL-1668): assigns a conversation to one Support agent or to nobody, if it is still assigned as the caller saw it.';
REVOKE ALL ON FUNCTION tenant_guard.assign_support_conversation(uuid, uuid, text, text, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.assign_support_conversation(uuid, uuid, text, text, text, text) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.read_support_cover(p_tenant_id uuid)
RETURNS jsonb LANGUAGE sql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
  SELECT tenant_guard.read_support_cover(p_tenant_id);
$$;
REVOKE ALL ON FUNCTION public.read_support_cover(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_support_cover(uuid) TO authenticated;

CREATE FUNCTION public.set_support_agent(
  p_tenant_id uuid,
  p_request_id uuid,
  p_user_id uuid,
  p_active boolean
)
RETURNS jsonb LANGUAGE sql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
  SELECT tenant_guard.set_support_agent(p_tenant_id, p_request_id, p_user_id, p_active);
$$;
REVOKE ALL ON FUNCTION public.set_support_agent(uuid, uuid, uuid, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_support_agent(uuid, uuid, uuid, boolean) TO authenticated;

CREATE FUNCTION public.set_support_inbox_cover(
  p_tenant_id uuid,
  p_request_id uuid,
  p_inbox_id text,
  p_user_ids uuid[],
  p_expected_user_ids uuid[]
)
RETURNS jsonb LANGUAGE sql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
  SELECT tenant_guard.set_support_inbox_cover(
    p_tenant_id, p_request_id, p_inbox_id, p_user_ids, p_expected_user_ids);
$$;
REVOKE ALL ON FUNCTION public.set_support_inbox_cover(uuid, uuid, text, uuid[], uuid[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_support_inbox_cover(uuid, uuid, text, uuid[], uuid[]) TO authenticated;

CREATE FUNCTION public.assign_support_conversation(
  p_tenant_id uuid,
  p_request_id uuid,
  p_conversation_id text,
  p_assignee_agent_id text,
  p_expected_agent_id text,
  p_reason text
)
RETURNS jsonb LANGUAGE sql VOLATILE PARALLEL UNSAFE SET search_path = ''
AS $$
  SELECT tenant_guard.assign_support_conversation(
    p_tenant_id, p_request_id, p_conversation_id, p_assignee_agent_id, p_expected_agent_id, p_reason);
$$;
REVOKE ALL ON FUNCTION public.assign_support_conversation(uuid, uuid, text, text, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.assign_support_conversation(uuid, uuid, text, text, text, text) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
