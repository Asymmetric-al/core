-- EXPAND-EXCEPTION: The function REVOKEs clear default PUBLIC grants on new functions or restate existing exclusions on private.accounting_legal_entity(uuid, uuid), whose only caller, tenant_guard, is granted again in the same transaction. The REVOKE CREATE removes this transaction's temporary CREATE grant on the tenant_guard schema. issue=AL-3581
-- AL-3581: which Legal Entities a staff assignment may act in.
--
-- 1. authz.assignment_legal_entity_grants: one row per assignment and Legal
--    Entity, or one row for "All entities", which is a grant of its own and
--    never a missing row. A row only narrows where a capability may be used;
--    it gives none. A withdrawn row is kept and says who withdrew it. The two
--    composite foreign keys refuse another tenant's assignment or entity. A
--    row with no granted_by is the quiet default.
-- 2. The quiet default. A staff assignment that becomes active gets its
--    organization's Legal Entity, in the same transaction, when the
--    organization has exactly one and the assignment has no row yet. An
--    organization's first entity reaches the active staff it already has in
--    the same way. Existing rows are never changed. With no entity, or with
--    several, it chooses none. The same rule fills the active assignments
--    that exist today.
-- 3. authz.assignment_legal_entities(assignment): the entities a live staff
--    assignment may act in, read at the moment of use. It takes the
--    assignment, not the session, so queued work can ask again before it acts.
-- 4. private.accounting_legal_entity, replaced whole from
--    20270268113000 with its signature, owner and grants unchanged: an entity
--    the caller's assignment does not hold answers as one that does not
--    exist, and only the assignment's own entities are looked at.
-- 5. tenant_guard.set_assignment_legal_entity (people.manage_members), with
--    its public wrapper: gives or withdraws one entity, or All, and writes
--    its audit row in the same transaction. A withdrawal also reaches the
--    person's ended staff assignments, All entities included, because an
--    invitation can make one live again; the audit row then names them. The
--    person's other live assignments keep theirs.
-- 6. tenant_guard.change_membership_role, replaced whole from
--    20270174010000: a role change that moves a person to another assignment
--    row takes their entities along, withdrawals included. Its audit row
--    names what it withdrew from the row it made live, when there is any.
-- 7. public.current_assignment_legal_entities(): the same entities for the
--    assignment of the present request.
--
-- Locks: the foreign keys take SHARE ROW EXCLUSIVE on public.tenants,
-- authz.memberships and public.legal_entities while the empty table is
-- created, and the two triggers take the same lock on their tables.
-- lock_timeout = '5s' stops rather than queue behind traffic.
--
-- Recovery. A second run stops at CREATE TABLE (42P07) and changes nothing.
-- This file has committed when this read-only check is true:
--   SELECT to_regclass('authz.assignment_legal_entity_grants') IS NOT NULL;
-- Down: rollback_20270271050000_al3581_assignment_legal_entities.sql, which
-- refuses while any row says more than the quiet default.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE authz.assignment_legal_entity_grants (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  assignment_id UUID NOT NULL,
  scope TEXT NOT NULL
    CONSTRAINT assignment_legal_entity_grants_scope_check
    CHECK (scope IN ('legal_entity', 'all_legal_entities')),
  legal_entity_id UUID,
  granted_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  granted_by UUID,
  withdrawn_at TIMESTAMPTZ,
  withdrawn_by UUID,
  CONSTRAINT assignment_legal_entity_grants_named_entity_check
    CHECK ((scope = 'all_legal_entities') = (legal_entity_id IS NULL)),
  CONSTRAINT assignment_legal_entity_grants_withdrawn_check
    CHECK (withdrawn_at IS NOT NULL OR withdrawn_by IS NULL),
  CONSTRAINT assignment_legal_entity_grants_once_key
    UNIQUE NULLS NOT DISTINCT (tenant_id, assignment_id, legal_entity_id),
  CONSTRAINT assignment_legal_entity_grants_same_tenant_assignment_fk
    FOREIGN KEY (tenant_id, assignment_id)
    REFERENCES authz.memberships (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT assignment_legal_entity_grants_same_tenant_entity_fk
    FOREIGN KEY (tenant_id, legal_entity_id)
    REFERENCES public.legal_entities (tenant_id, id) ON DELETE CASCADE
);

ALTER TABLE authz.assignment_legal_entity_grants OWNER TO postgres;
ALTER TABLE authz.assignment_legal_entity_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE authz.assignment_legal_entity_grants FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE authz.assignment_legal_entity_grants
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT ON TABLE authz.assignment_legal_entity_grants TO authenticated, tenant_guard;
GRANT INSERT (
  tenant_id, assignment_id, scope, legal_entity_id,
  granted_at, granted_by, withdrawn_at, withdrawn_by
) ON TABLE authz.assignment_legal_entity_grants TO tenant_guard;
GRANT UPDATE (granted_at, granted_by, withdrawn_at, withdrawn_by)
  ON TABLE authz.assignment_legal_entity_grants TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON authz.assignment_legal_entity_grants
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE POLICY "assignment legal entity grants select own"
  ON authz.assignment_legal_entity_grants
  FOR SELECT TO authenticated
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND assignment_id = (SELECT a.membership_id FROM authz.request_assignment() AS a)
  );

COMMENT ON TABLE authz.assignment_legal_entity_grants IS
  'The Legal Entities a staff assignment may act in, by name or as All entities. A row gives no capability (AL-3581).';

CREATE FUNCTION private.give_staff_their_only_legal_entity()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO authz.assignment_legal_entity_grants (
    tenant_id, assignment_id, scope, legal_entity_id
  )
  SELECT m.tenant_id, m.id, 'legal_entity', le.id
    FROM authz.memberships AS m
    JOIN public.legal_entities AS le ON le.tenant_id = m.tenant_id
   WHERE m.tenant_id = NEW.tenant_id
     AND (TG_TABLE_NAME = 'legal_entities' OR m.id = NEW.id)
     AND m.role = 'staff'
     AND m.is_active
     AND m.revoked_at IS NULL
     AND NOT EXISTS (
       SELECT 1
         FROM public.legal_entities AS other
        WHERE other.tenant_id = le.tenant_id
          AND other.id <> le.id
     )
     AND NOT EXISTS (
       SELECT 1
         FROM authz.assignment_legal_entity_grants AS g
        WHERE g.tenant_id = m.tenant_id
          AND g.assignment_id = m.id
     );
  RETURN NULL;
END;
$$;

ALTER FUNCTION private.give_staff_their_only_legal_entity() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.give_staff_their_only_legal_entity()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER authz_memberships_give_only_legal_entity
  AFTER INSERT OR UPDATE OF is_active, revoked_at ON authz.memberships
  FOR EACH ROW
  WHEN (NEW.role = 'staff' AND NEW.is_active AND NEW.revoked_at IS NULL)
  EXECUTE FUNCTION private.give_staff_their_only_legal_entity();

CREATE TRIGGER legal_entities_give_only_legal_entity
  AFTER INSERT ON public.legal_entities
  FOR EACH ROW
  EXECUTE FUNCTION private.give_staff_their_only_legal_entity();

INSERT INTO authz.assignment_legal_entity_grants (
  tenant_id, assignment_id, scope, legal_entity_id
)
SELECT m.tenant_id, m.id, 'legal_entity', le.id
  FROM authz.memberships AS m
  JOIN public.legal_entities AS le ON le.tenant_id = m.tenant_id
 WHERE m.role = 'staff'
   AND m.is_active
   AND m.revoked_at IS NULL
   AND NOT EXISTS (
     SELECT 1
       FROM public.legal_entities AS other
      WHERE other.tenant_id = le.tenant_id
        AND other.id <> le.id
   )
ON CONFLICT (tenant_id, assignment_id, legal_entity_id) DO NOTHING;

CREATE FUNCTION authz.assignment_legal_entities(p_assignment_id UUID)
RETURNS UUID[]
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT COALESCE(pg_catalog.array_agg(le.id ORDER BY le.id), ARRAY[]::UUID[])
    FROM authz.memberships AS m
    JOIN public.legal_entities AS le ON le.tenant_id = m.tenant_id
   WHERE m.id = p_assignment_id
     AND m.role = 'staff'
     AND m.is_active
     AND m.revoked_at IS NULL
     AND EXISTS (
       SELECT 1
         FROM authz.assignment_legal_entity_grants AS g
        WHERE g.tenant_id = m.tenant_id
          AND g.assignment_id = m.id
          AND g.withdrawn_at IS NULL
          AND (g.scope = 'all_legal_entities' OR g.legal_entity_id = le.id)
     );
$$;

ALTER FUNCTION authz.assignment_legal_entities(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION authz.assignment_legal_entities(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION authz.assignment_legal_entities(UUID) TO authenticated, tenant_guard;

COMMENT ON FUNCTION authz.assignment_legal_entities(UUID) IS
  'The Legal Entities one live staff assignment may act in now. Empty means none (AL-3581).';

CREATE FUNCTION public.current_assignment_legal_entities()
RETURNS UUID[]
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT authz.assignment_legal_entities(a.membership_id)
    FROM authz.request_assignment() AS a;
$$;

ALTER FUNCTION public.current_assignment_legal_entities() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.current_assignment_legal_entities()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.current_assignment_legal_entities() TO authenticated;

CREATE OR REPLACE FUNCTION private.accounting_legal_entity(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  OUT legal_entity_id UUID,
  OUT problem TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_entities UUID[];
  v_allowed UUID[];
  v_started UUID[];
BEGIN
  SELECT COALESCE(pg_catalog.array_agg(le.id ORDER BY le.id), ARRAY[]::UUID[])
    INTO v_entities
    FROM public.legal_entities AS le
   WHERE le.tenant_id = p_tenant_id;

  SELECT authz.assignment_legal_entities(m.id)
    INTO v_allowed
    FROM authz.memberships AS m
   WHERE m.tenant_id = p_tenant_id
     AND m.user_id = tenant_guard.caller_id()
     AND m.id = COALESCE(tenant_guard.request_assignment_id(), m.id)
     AND m.is_active
     AND m.revoked_at IS NULL;

  IF p_legal_entity_id IS NOT NULL
     AND (p_legal_entity_id = ANY (v_allowed)) IS NOT TRUE THEN
    problem := 'not_found';
    RETURN;
  END IF;

  IF pg_catalog.cardinality(v_entities) = 0 THEN
    problem := 'legal_entity_missing';
    RETURN;
  END IF;

  IF COALESCE(pg_catalog.cardinality(v_allowed), 0) = 0 THEN
    problem := 'not_found';
    RETURN;
  END IF;

  SELECT COALESCE(pg_catalog.array_agg(r.legal_entity_id), ARRAY[]::UUID[])
    INTO v_started
    FROM public.accounting_roots AS r
   WHERE r.tenant_id = p_tenant_id
     AND r.legal_entity_id = ANY (v_allowed)
     AND (p_legal_entity_id IS NULL OR r.legal_entity_id = p_legal_entity_id);

  IF pg_catalog.cardinality(v_started) = 1 THEN
    legal_entity_id := v_started[1];
  ELSIF pg_catalog.cardinality(v_entities) > 1 THEN
    problem := 'multi_entity_not_ready';
  ELSE
    legal_entity_id := v_entities[1];
  END IF;
END;
$$;

ALTER FUNCTION private.accounting_legal_entity(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_legal_entity(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_legal_entity(UUID, UUID) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.set_assignment_legal_entity(
  p_tenant_id UUID,
  p_membership_id UUID,
  p_scope TEXT,
  p_legal_entity_id UUID,
  p_is_granted BOOLEAN,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_reason TEXT;
  v_target RECORD;
  v_now TIMESTAMPTZ;
  v_changed BOOLEAN;
  v_ended UUID[];
  v_hit UUID;
  v_hits UUID[];
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'people.manage_members');
  PERFORM private.require_fresh_staff_proof(v_ctx.tenant_id, v_ctx.actor_id);

  v_reason := pg_catalog.regexp_replace(COALESCE(p_reason, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g');
  IF v_reason = '' THEN
    RAISE EXCEPTION 'A reason is required' USING ERRCODE = '22023';
  END IF;

  IF p_is_granted IS NULL
     OR (p_scope IN ('legal_entity', 'all_legal_entities')) IS NOT TRUE
     OR (p_scope = 'all_legal_entities') <> (p_legal_entity_id IS NULL) THEN
    RAISE EXCEPTION 'Name one Legal Entity, or All entities, and whether it is given or withdrawn'
      USING ERRCODE = '22023';
  END IF;

  IF private.share_lock_tenant(v_ctx.tenant_id) IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'tenant_guard: tenant is not active' USING ERRCODE = '42501';
  END IF;

  PERFORM 1
     FROM authz.memberships AS m
    WHERE m.tenant_id = v_ctx.tenant_id
      AND (
        m.id IN (v_ctx.assignment_id, p_membership_id)
        OR m.user_id = (
          SELECT t.user_id
            FROM authz.memberships AS t
           WHERE t.tenant_id = v_ctx.tenant_id
             AND t.id = p_membership_id
        )
      )
    ORDER BY m.id
      FOR UPDATE;

  IF NOT ('people.manage_members' = ANY (authz.assignment_capabilities(v_ctx.assignment_id))) THEN
    RAISE EXCEPTION 'tenant_guard: the selected assignment does not hold the capability this command requires'
      USING ERRCODE = '42501';
  END IF;

  SELECT m.id, m.user_id
    INTO v_target
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = p_membership_id
     AND m.role = 'staff'
     AND m.is_active
     AND m.revoked_at IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No live staff membership with that id in this organization'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_target.user_id = v_ctx.actor_id THEN
    RAISE EXCEPTION 'Administrators cannot change their own Legal Entities'
      USING ERRCODE = '42501';
  END IF;

  IF private.is_platform_operator(v_target.user_id) THEN
    RAISE EXCEPTION 'This person''s Legal Entities cannot be changed here'
      USING ERRCODE = '42501';
  END IF;

  IF p_legal_entity_id IS NOT NULL
     AND NOT EXISTS (
       SELECT 1
         FROM public.legal_entities AS le
        WHERE le.tenant_id = v_ctx.tenant_id
          AND le.id = p_legal_entity_id
     ) THEN
    RAISE EXCEPTION 'No Legal Entity with that id in this organization'
      USING ERRCODE = 'P0002';
  END IF;

  v_now := pg_catalog.clock_timestamp();

  IF p_is_granted THEN
    INSERT INTO authz.assignment_legal_entity_grants AS g (
      tenant_id, assignment_id, scope, legal_entity_id, granted_at, granted_by
    )
    VALUES (
      v_ctx.tenant_id, v_target.id, p_scope, p_legal_entity_id, v_now, v_ctx.actor_id
    )
    ON CONFLICT (tenant_id, assignment_id, legal_entity_id) DO UPDATE
      SET granted_at = EXCLUDED.granted_at,
          granted_by = EXCLUDED.granted_by,
          withdrawn_at = NULL,
          withdrawn_by = NULL
      WHERE g.withdrawn_at IS NOT NULL;
    v_changed := FOUND;
  ELSE
    IF p_legal_entity_id IS NOT NULL
       AND EXISTS (
         SELECT 1
           FROM authz.assignment_legal_entity_grants AS g
          WHERE g.tenant_id = v_ctx.tenant_id
            AND g.assignment_id = v_target.id
            AND g.scope = 'all_legal_entities'
            AND g.withdrawn_at IS NULL
       ) THEN
      RAISE EXCEPTION 'This person holds All entities; withdraw that first'
        USING ERRCODE = '22023';
    END IF;

    FOR v_hit IN
      UPDATE authz.assignment_legal_entity_grants AS g
         SET withdrawn_at = v_now,
             withdrawn_by = v_ctx.actor_id
       WHERE g.tenant_id = v_ctx.tenant_id
         AND g.withdrawn_at IS NULL
         AND (
           (
             g.assignment_id = v_target.id
             AND g.legal_entity_id IS NOT DISTINCT FROM p_legal_entity_id
           )
           OR (
             g.assignment_id IN (
               SELECT m.id
                 FROM authz.memberships AS m
                WHERE m.tenant_id = v_ctx.tenant_id
                  AND m.user_id = v_target.user_id
                  AND m.role = 'staff'
                  AND NOT m.is_active
             )
             AND (
               g.legal_entity_id IS NOT DISTINCT FROM p_legal_entity_id
               OR g.scope = 'all_legal_entities'
             )
           )
         )
      RETURNING g.assignment_id
    LOOP
      v_hits := pg_catalog.array_append(v_hits, v_hit);
    END LOOP;

    SELECT pg_catalog.count(*) > 0,
           pg_catalog.array_agg(DISTINCT w.assignment_id)
             FILTER (WHERE w.assignment_id <> v_target.id)
      INTO v_changed, v_ended
      FROM pg_catalog.unnest(v_hits) AS w(assignment_id);
  END IF;

  IF v_changed THEN
    INSERT INTO public.audit_logs (
      tenant_id, user_id, action, resource_type, resource_id, details
    )
    VALUES (
      v_ctx.tenant_id,
      v_ctx.actor_id,
      CASE WHEN p_is_granted
           THEN 'assignment_legal_entity_granted'
           ELSE 'assignment_legal_entity_withdrawn' END,
      'membership',
      v_target.id::TEXT,
      pg_catalog.jsonb_build_object(
        'reason', v_reason,
        'assignment_id', v_ctx.assignment_id,
        'target_user_id', v_target.user_id,
        'scope', p_scope,
        'legal_entity_id', p_legal_entity_id
      ) || CASE WHEN v_ended IS NULL
                THEN '{}'::JSONB
                ELSE pg_catalog.jsonb_build_object('ended_assignment_ids', v_ended) END
    );
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'changed', v_changed,
    'tenant_id', v_ctx.tenant_id,
    'membership_id', v_target.id,
    'scope', p_scope,
    'legal_entity_id', p_legal_entity_id,
    'is_granted', p_is_granted
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.set_assignment_legal_entity(UUID, UUID, TEXT, UUID, BOOLEAN, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.set_assignment_legal_entity(UUID, UUID, TEXT, UUID, BOOLEAN, TEXT)
  TO authenticated;

CREATE OR REPLACE FUNCTION tenant_guard.change_membership_role(
  p_tenant_id UUID,
  p_membership_id UUID,
  p_role TEXT,
  p_staff_role TEXT,
  p_is_tenant_admin BOOLEAN,
  p_reason TEXT,
  p_expected_updated_at TIMESTAMPTZ DEFAULT NULL::TIMESTAMPTZ
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_reason TEXT;
  v_admin BOOLEAN;
  v_role authz.membership_role;
  v_staff authz.staff_role;
  v_tenant_status TEXT;
  v_target RECORD;
  v_existing RECORD;
  v_other_op RECORD;
  v_result UUID;
  v_admins UUID[];
  v_withdrawn JSONB;
  v_lost JSONB;
  v_now TIMESTAMPTZ;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'people.manage_members');
  PERFORM private.require_fresh_staff_proof(v_ctx.tenant_id, v_ctx.actor_id);

  IF p_expected_updated_at IS NULL THEN
    RAISE EXCEPTION 'The membership concurrency token is required; reload and try again'
      USING ERRCODE = '22004';
  END IF;

  v_reason := pg_catalog.regexp_replace(
    COALESCE(p_reason, ''),
    '^[[:space:]]+|[[:space:]]+$',
    '',
    'g'
  );
  IF v_reason = '' THEN
    RAISE EXCEPTION 'A reason is required' USING ERRCODE = '22023';
  END IF;

  v_admin := COALESCE(p_is_tenant_admin, false);
  IF p_role IS NULL
     OR p_role NOT IN ('donor', 'missionary', 'staff')
     OR (p_role = 'staff' AND (
          p_staff_role IS NULL
          OR p_staff_role NOT IN ('finance', 'mobilizer', 'development', 'hr', 'member_care')
        ))
     OR (p_role <> 'staff' AND (p_staff_role IS NOT NULL OR v_admin)) THEN
    RAISE EXCEPTION 'This role cannot be granted by an organization administrator'
      USING ERRCODE = '42501';
  END IF;
  v_role := p_role::authz.membership_role;
  v_staff := p_staff_role::authz.staff_role;

  v_tenant_status := private.lock_tenant(v_ctx.tenant_id);
  IF v_tenant_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'tenant_guard: tenant is not active' USING ERRCODE = '42501';
  END IF;

  PERFORM 1
     FROM authz.memberships AS m
    WHERE m.tenant_id = v_ctx.tenant_id
      AND ((m.is_tenant_admin AND m.is_active)
           OR m.id = v_ctx.assignment_id
           OR m.id = p_membership_id)
    ORDER BY m.id
      FOR UPDATE;

  IF NOT ('people.manage_members' = ANY (authz.assignment_capabilities(v_ctx.assignment_id))) THEN
    RAISE EXCEPTION 'tenant_guard: the selected assignment does not hold the capability this command requires'
      USING ERRCODE = '42501';
  END IF;

  SELECT
    m.id,
    m.user_id,
    m.role,
    m.staff_role,
    m.is_tenant_admin,
    m.is_active,
    m.revoked_at,
    m.updated_at
  INTO v_target
  FROM authz.memberships AS m
  WHERE m.id = p_membership_id
    AND m.tenant_id = v_ctx.tenant_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No live membership with that id in this organization'
      USING ERRCODE = 'P0002';
  END IF;

  IF NOT v_target.is_active OR v_target.revoked_at IS NOT NULL THEN
    IF p_expected_updated_at IS NOT NULL
       AND v_target.updated_at IS DISTINCT FROM p_expected_updated_at THEN
      RAISE EXCEPTION 'This membership was changed by someone else; reload and try again'
        USING ERRCODE = '40001';
    END IF;
    RAISE EXCEPTION 'No live membership with that id in this organization'
      USING ERRCODE = 'P0002';
  END IF;

  IF p_expected_updated_at IS NOT NULL
     AND v_target.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'This membership was changed by someone else; reload and try again'
      USING ERRCODE = '40001';
  END IF;

  IF v_target.user_id = v_ctx.actor_id
     AND NOT (
       v_target.role = 'staff'
       AND v_role = 'staff'
       AND v_target.staff_role IS NOT DISTINCT FROM v_staff
       AND v_target.is_tenant_admin
       AND NOT v_admin
     ) THEN
    RAISE EXCEPTION 'Administrators cannot change their own role'
      USING ERRCODE = '42501';
  END IF;

  IF v_target.role <> 'staff' OR v_role <> 'staff' THEN
    RAISE EXCEPTION 'A role change keeps the row''s class: change the sub-role or the administrator flag of a staff row. Give a row of another class by invitation, and end one with revoke_membership'
      USING ERRCODE = '42501';
  END IF;

  IF v_target.staff_role IS NOT DISTINCT FROM v_staff
     AND v_target.is_tenant_admin = v_admin THEN
    RETURN pg_catalog.jsonb_build_object(
      'changed', false,
      'tenant_id', tenant_guard.current_tenant_id(),
      'user_id', v_target.user_id,
      'membership_id', v_target.id,
      'previous_membership_id', v_target.id,
      'role', v_role,
      'staff_role', v_staff,
      'is_tenant_admin', v_admin,
      'updated_at', v_target.updated_at
    );
  END IF;

  IF private.is_platform_operator(v_target.user_id) THEN
    RAISE EXCEPTION 'This person''s role cannot be changed here'
      USING ERRCODE = '42501';
  END IF;

  IF v_target.staff_role IS DISTINCT FROM v_staff
     AND EXISTS (
       SELECT 1
         FROM authz.memberships AS m
        WHERE m.user_id = v_target.user_id
          AND m.tenant_id = v_ctx.tenant_id
          AND m.role = v_role
          AND m.staff_role IS NOT DISTINCT FROM v_staff
          AND m.is_active
     ) THEN
    RAISE EXCEPTION 'This person already holds that role in this organization; change or revoke that row instead'
      USING ERRCODE = '23505';
  END IF;

  IF v_target.is_tenant_admin AND NOT v_admin THEN
    SELECT pg_catalog.array_agg(m.id)
      INTO v_admins
      FROM authz.memberships AS m
     WHERE m.tenant_id = v_ctx.tenant_id
       AND m.is_tenant_admin
       AND m.is_active
       AND m.id <> v_target.id;
    IF v_admins IS NULL THEN
      RAISE EXCEPTION 'This is the organization''s last administrator; make someone else an administrator first'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  v_now := GREATEST(
    pg_catalog.clock_timestamp(),
    v_target.updated_at + INTERVAL '1 microsecond'
  );

  IF v_target.staff_role IS NOT DISTINCT FROM v_staff THEN
    UPDATE authz.memberships AS m
       SET is_tenant_admin = v_admin,
           updated_at = v_now
     WHERE m.id = v_target.id
       AND m.tenant_id = v_ctx.tenant_id;
    v_result := v_target.id;
  ELSE
    SELECT m.id
      INTO v_existing
      FROM authz.memberships AS m
     WHERE m.user_id = v_target.user_id
       AND m.tenant_id = v_ctx.tenant_id
       AND m.role = v_role
       AND m.staff_role IS NOT DISTINCT FROM v_staff
       FOR UPDATE;

    IF FOUND THEN
      UPDATE authz.memberships AS m
         SET is_active = true,
             is_tenant_admin = v_admin,
             granted_by = v_ctx.actor_id,
             updated_at = v_now
       WHERE m.id = v_existing.id
         AND m.tenant_id = v_ctx.tenant_id;
      v_result := v_existing.id;
    ELSE
      INSERT INTO authz.memberships (
        user_id,
        tenant_id,
        role,
        staff_role,
        is_tenant_admin,
        is_active,
        granted_by,
        updated_at
      )
      VALUES (
        v_target.user_id,
        v_ctx.tenant_id,
        v_role,
        v_staff,
        v_admin,
        true,
        v_ctx.actor_id,
        v_now
      )
      RETURNING id INTO v_result;
    END IF;

    UPDATE authz.memberships AS m
       SET is_active = false,
           updated_at = v_now
     WHERE m.id = v_target.id
       AND m.tenant_id = v_ctx.tenant_id;

    FOR v_lost IN
      UPDATE authz.assignment_legal_entity_grants AS g
         SET withdrawn_at = v_now,
             withdrawn_by = v_ctx.actor_id
       WHERE g.tenant_id = v_ctx.tenant_id
         AND g.assignment_id = v_result
         AND g.withdrawn_at IS NULL
         AND NOT EXISTS (
           SELECT 1
             FROM authz.assignment_legal_entity_grants AS o
            WHERE o.tenant_id = g.tenant_id
              AND o.assignment_id = v_target.id
              AND o.legal_entity_id IS NOT DISTINCT FROM g.legal_entity_id
         )
      RETURNING pg_catalog.jsonb_build_object(
        'scope', g.scope,
        'legal_entity_id', g.legal_entity_id
      )
    LOOP
      v_withdrawn := COALESCE(v_withdrawn, '[]'::JSONB) || v_lost;
    END LOOP;

    SELECT pg_catalog.jsonb_agg(
             w.item ORDER BY w.item ->> 'scope', w.item ->> 'legal_entity_id'
           )
      INTO v_withdrawn
      FROM pg_catalog.jsonb_array_elements(v_withdrawn) AS w(item);

    INSERT INTO authz.assignment_legal_entity_grants (
      tenant_id, assignment_id, scope, legal_entity_id,
      granted_at, granted_by, withdrawn_at, withdrawn_by
    )
    SELECT o.tenant_id, v_result, o.scope, o.legal_entity_id,
           o.granted_at, o.granted_by, o.withdrawn_at, o.withdrawn_by
      FROM authz.assignment_legal_entity_grants AS o
     WHERE o.tenant_id = v_ctx.tenant_id
       AND o.assignment_id = v_target.id
    ON CONFLICT (tenant_id, assignment_id, legal_entity_id) DO UPDATE
      SET granted_at = EXCLUDED.granted_at,
          granted_by = EXCLUDED.granted_by,
          withdrawn_at = EXCLUDED.withdrawn_at,
          withdrawn_by = EXCLUDED.withdrawn_by;
  END IF;

  IF v_admin THEN
    FOR v_other_op IN
      SELECT i.id, i.email_normalized, i.staff_role
        FROM public.membership_invitations AS i
       WHERE i.tenant_id = v_ctx.tenant_id
         AND i.purpose = 'operator_admin_invite'
         AND i.status = 'issued'
       ORDER BY i.id
         FOR UPDATE OF i
    LOOP
      UPDATE public.membership_invitations AS i
         SET status = 'revoked',
             revoked_at = v_now,
             revoked_by = v_ctx.actor_id,
             revocation_reason = 'Superseded when tenant administrator flag was granted',
             updated_at = v_now
       WHERE i.tenant_id = v_ctx.tenant_id
         AND i.id = v_other_op.id;

      INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
      VALUES (
        v_ctx.tenant_id,
        v_ctx.actor_id,
        'membership_invitation_revoked',
        'membership_invitation',
        v_other_op.id::TEXT,
        pg_catalog.jsonb_build_object(
          'reason', 'Superseded when tenant administrator flag was granted',
          'assignment_id', v_ctx.assignment_id,
          'invitation_id', v_other_op.id,
          'email', v_other_op.email_normalized,
          'role', 'staff',
          'staff_role', v_other_op.staff_role::TEXT,
          'is_tenant_admin', true,
          'purpose', 'operator_admin_invite',
          'revoked_at', v_now
        )
      );
    END LOOP;
  END IF;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'membership_role_changed',
    'membership',
    v_result::TEXT,
    pg_catalog.jsonb_build_object(
      'reason', v_reason,
      'assignment_id', v_ctx.assignment_id,
      'target_user_id', v_target.user_id,
      'from', pg_catalog.jsonb_build_object(
        'membership_id', v_target.id,
        'role', v_target.role,
        'staff_role', v_target.staff_role,
        'is_tenant_admin', v_target.is_tenant_admin
      ),
      'to', pg_catalog.jsonb_build_object(
        'membership_id', v_result,
        'role', v_role,
        'staff_role', v_staff,
        'is_tenant_admin', v_admin
      )
    ) || CASE WHEN v_withdrawn IS NULL
              THEN '{}'::JSONB
              ELSE pg_catalog.jsonb_build_object('withdrawn_legal_entities', v_withdrawn) END
  );

  RETURN pg_catalog.jsonb_build_object(
    'changed', true,
    'tenant_id', tenant_guard.current_tenant_id(),
    'user_id', v_target.user_id,
    'membership_id', v_result,
    'previous_membership_id', v_target.id,
    'role', v_role,
    'staff_role', v_staff,
    'is_tenant_admin', v_admin,
    'updated_at', v_now
  );
END;
$$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.set_assignment_legal_entity(
  p_tenant_id UUID,
  p_membership_id UUID,
  p_scope TEXT,
  p_legal_entity_id UUID,
  p_is_granted BOOLEAN,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.set_assignment_legal_entity(
    p_tenant_id, p_membership_id, p_scope, p_legal_entity_id, p_is_granted, p_reason
  );
$$;

ALTER FUNCTION public.set_assignment_legal_entity(UUID, UUID, TEXT, UUID, BOOLEAN, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.set_assignment_legal_entity(UUID, UUID, TEXT, UUID, BOOLEAN, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_assignment_legal_entity(UUID, UUID, TEXT, UUID, BOOLEAN, TEXT)
  TO authenticated;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
