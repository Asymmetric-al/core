-- AL-2687 (WP14, first part; Phase 10 PRD A7 and section D): who may open a
-- worker's legal identity, and the record of each time somebody did.
--
-- 1. authz.security_clearance_roles: which staff roles of an organization hold
--    Security Clearance. No row means the default: administrators hold it and
--    no other role does. Administrators are who the reveal admitted before this
--    file, so nobody gains access by it, and an organization can take clearance
--    from the role. Clearance is not in authz.assignment_capabilities: that list
--    is the same for every organization, and this is each organization's choice.
--    It gives no member care access, and member care access does not give it.
-- 2. authz.identity_access_grants: access of one membership to one worker. It
--    is asked for and then allowed by somebody else with clearance (for some
--    days, or until it is taken back), or it is emergency access: at once, for
--    24 hours, and open for review until somebody else with clearance has looked
--    at it. Whether a grant counts is decided when the identity is read. A
--    grant that ran out keeps the state 'granted'; no job changes it.
-- 3. private.sensitive_read_audit: one row for each opening, never changed or
--    removed. Rows about security are shown to clearance and rows about care to
--    care.access, so that neither shows the other's. No care reader writes here
--    yet. record_ref has no foreign key: the record outlives what it names.
-- 4. Two triggers end grants: one when the membership ends or stops being
--    staff, so that making it live again brings nothing back; one that ends the
--    open requests about a worker whose level drops below restricted.
-- 5. tenant_guard.reveal_worker_identity, replaced with the same signature,
--    owner and grants: it asks for clearance or a live grant where it asked for
--    safety.restrict_publication, and writes the sensitive-read row in the same
--    call. Its audit_logs row stays as it was.
-- 6. Nine commands and reads in tenant_guard with public wrappers.
--
-- A platform operator and a support grant never count: every command starts
-- from a live staff membership of the signed-in person in this organization.
--
-- Nothing is backfilled and no existing row changes.
--
-- Locks: the foreign keys and triggers take SHARE ROW EXCLUSIVE on
-- public.tenants, public.parties, authz.memberships and auth.users while the
-- empty tables are created. lock_timeout = '5s' stops rather than queue behind
-- traffic.
--
-- Recovery. The file is one transaction. A second run stops at the first
-- CREATE TABLE (authz.security_clearance_roles, 42P07) and changes nothing.
-- This file has committed when this read-only check is true:
-- Check begins
-- SELECT pg_catalog.to_regclass('private.sensitive_read_audit') IS NOT NULL AS committed;
-- Check ends
-- Then follow the steps of docs/ops/release-job.md, "If the migration
-- committed but its ledger row is missing", with this check and this file's
-- version in place of the section's own.
--
-- Down: the rollback_ file of the same name, which refuses while a role was
-- switched, a grant exists or an opening is on record.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $check$
BEGIN
  IF (SELECT pg_catalog.md5(p.prosrc)
        FROM pg_catalog.pg_proc AS p
       WHERE p.oid = pg_catalog.to_regprocedure('tenant_guard.reveal_worker_identity(uuid,uuid,text)')) IS DISTINCT FROM 'c6d558370b382d858fccd7e09f09e0ba' THEN
    RAISE EXCEPTION 'Unexpected definition of tenant_guard.reveal_worker_identity(uuid,uuid,text)';
  END IF;
END
$check$;

CREATE TABLE authz.security_clearance_roles (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  role_key TEXT NOT NULL,
  holds BOOLEAN NOT NULL,
  changed_at TIMESTAMPTZ NOT NULL,
  changed_by UUID NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  PRIMARY KEY (tenant_id, role_key),
  CONSTRAINT security_clearance_roles_role_check CHECK (role_key IN (
    'tenant_admin', 'staff:finance', 'staff:mobilizer', 'staff:development',
    'staff:hr', 'staff:member_care'
  ))
);
CREATE INDEX security_clearance_roles_changed_by_idx
  ON authz.security_clearance_roles (changed_by);
COMMENT ON TABLE authz.security_clearance_roles IS
  'Which staff roles of an organization hold Security Clearance, where it chose (AL-2687). Without a row, tenant_admin holds it and no other role does.';

CREATE TABLE authz.identity_access_grants (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  membership_id UUID NOT NULL,
  user_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  subject_type TEXT NOT NULL DEFAULT 'party',
  party_id UUID NOT NULL,
  grant_type TEXT NOT NULL,
  state TEXT NOT NULL,
  request_id UUID NOT NULL,
  reason TEXT NOT NULL,
  requested_days INTEGER,
  requested_at TIMESTAMPTZ NOT NULL,
  decided_at TIMESTAMPTZ,
  decided_by UUID REFERENCES auth.users (id) ON DELETE RESTRICT,
  granted_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  ended_at TIMESTAMPTZ,
  ended_by UUID REFERENCES auth.users (id) ON DELETE RESTRICT,
  end_cause TEXT,
  reviewed_at TIMESTAMPTZ,
  reviewed_by UUID REFERENCES auth.users (id) ON DELETE RESTRICT,
  review_note TEXT,
  CONSTRAINT identity_access_grants_tenant_id_key UNIQUE (tenant_id, id),
  CONSTRAINT identity_access_grants_request_key UNIQUE (tenant_id, membership_id, request_id),
  CONSTRAINT identity_access_grants_membership_same_tenant_fk
    FOREIGN KEY (tenant_id, membership_id)
    REFERENCES authz.memberships (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT identity_access_grants_party_same_tenant_fk
    FOREIGN KEY (tenant_id, party_id)
    REFERENCES public.parties (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT identity_access_grants_subject_check CHECK (subject_type = 'party'),
  CONSTRAINT identity_access_grants_type_check CHECK (grant_type IN ('requested', 'break_glass')),
  CONSTRAINT identity_access_grants_reason_check
    CHECK (pg_catalog.char_length(reason) BETWEEN 1 AND 1000),
  CONSTRAINT identity_access_grants_days_check CHECK (requested_days BETWEEN 1 AND 365),
  CONSTRAINT identity_access_grants_state_check CHECK (CASE state
    WHEN 'requested' THEN decided_at IS NULL AND granted_at IS NULL AND ended_at IS NULL
    WHEN 'denied' THEN decided_at IS NOT NULL AND granted_at IS NULL AND ended_at IS NULL
    WHEN 'granted' THEN decided_at IS NOT NULL AND granted_at IS NOT NULL AND ended_at IS NULL
    WHEN 'revoked' THEN ended_at IS NOT NULL AND (decided_at IS NULL) = (granted_at IS NULL)
    ELSE false
  END),
  CONSTRAINT identity_access_grants_whole_check CHECK (
    (decided_at IS NULL) = (decided_by IS NULL)
    AND (granted_at IS NOT NULL OR expires_at IS NULL)
    AND (expires_at IS NULL OR expires_at > granted_at)
    AND (ended_at IS NULL) = (end_cause IS NULL)
    AND (ended_at IS NOT NULL OR ended_by IS NULL)
    AND (reviewed_at IS NULL) = (reviewed_by IS NULL)
    AND (reviewed_at IS NULL) = (review_note IS NULL)
  ),
  CONSTRAINT identity_access_grants_end_cause_check
    CHECK (end_cause IN ('revoked', 'given_up', 'membership_ended', 'level_lowered', 'erased')),
  CONSTRAINT identity_access_grants_not_by_self_check
    CHECK (grant_type = 'break_glass' OR decided_by <> user_id),
  CONSTRAINT identity_access_grants_emergency_check CHECK (
    grant_type <> 'break_glass'
    OR (granted_at IS NOT NULL
        AND expires_at IS NOT NULL
        AND expires_at = granted_at + INTERVAL '24 hours'
        AND decided_by = user_id)
  ),
  CONSTRAINT identity_access_grants_review_check CHECK (
    reviewed_at IS NULL
    OR (grant_type = 'break_glass'
        AND reviewed_by <> user_id
        AND pg_catalog.char_length(review_note) BETWEEN 1 AND 1000)
  )
);
CREATE UNIQUE INDEX identity_access_grants_one_open_request_key
  ON authz.identity_access_grants (tenant_id, membership_id, party_id)
  WHERE state = 'requested';
CREATE INDEX identity_access_grants_party_idx
  ON authz.identity_access_grants (tenant_id, party_id);
CREATE INDEX identity_access_grants_open_idx
  ON authz.identity_access_grants (tenant_id, requested_at)
  WHERE state IN ('requested', 'granted');
CREATE INDEX identity_access_grants_review_idx
  ON authz.identity_access_grants (tenant_id, requested_at)
  WHERE grant_type = 'break_glass' AND reviewed_at IS NULL;
CREATE INDEX identity_access_grants_user_idx ON authz.identity_access_grants (user_id);
CREATE INDEX identity_access_grants_decided_by_idx ON authz.identity_access_grants (decided_by);
CREATE INDEX identity_access_grants_ended_by_idx ON authz.identity_access_grants (ended_by);
CREATE INDEX identity_access_grants_reviewed_by_idx ON authz.identity_access_grants (reviewed_by);
COMMENT ON TABLE authz.identity_access_grants IS
  'Access of one membership to the legal identity of one worker, asked for or taken in an emergency (AL-2687). Checked when the identity is read: live membership, state granted, not past expires_at. An emergency without reviewed_at is the alert its reviewers see.';

CREATE TRIGGER import_person_touch_party_id
  AFTER INSERT OR DELETE OR UPDATE OF party_id ON authz.identity_access_grants
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('party', 'party_id', 'refuse');

CREATE TABLE private.sensitive_read_audit (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  sensitivity_category TEXT NOT NULL,
  actor_user_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  membership_id UUID NOT NULL,
  record_ref UUID NOT NULL,
  action TEXT NOT NULL,
  access_basis TEXT NOT NULL,
  grant_id UUID,
  reason TEXT,
  origin TEXT NOT NULL,
  read_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT sensitive_read_audit_membership_same_tenant_fk
    FOREIGN KEY (tenant_id, membership_id)
    REFERENCES authz.memberships (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT sensitive_read_audit_grant_fk
    FOREIGN KEY (tenant_id, grant_id)
    REFERENCES authz.identity_access_grants (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT sensitive_read_audit_action_check CHECK (action IN ('view', 'export', 'print')),
  CONSTRAINT sensitive_read_audit_origin_check
    CHECK (pg_catalog.char_length(origin) BETWEEN 1 AND 100),
  CONSTRAINT sensitive_read_audit_reason_check
    CHECK (pg_catalog.char_length(reason) BETWEEN 1 AND 1000),
  CONSTRAINT sensitive_read_audit_basis_check CHECK (CASE sensitivity_category
    WHEN 'security' THEN
      reason IS NOT NULL
      AND access_basis IN ('clearance', 'requested', 'break_glass')
      AND (access_basis = 'clearance') = (grant_id IS NULL)
    WHEN 'care' THEN access_basis = 'care_access' AND grant_id IS NULL
    ELSE false
  END)
);
CREATE INDEX sensitive_read_audit_page_idx
  ON private.sensitive_read_audit (tenant_id, sensitivity_category, read_at DESC, id DESC);
CREATE INDEX sensitive_read_audit_grant_idx ON private.sensitive_read_audit (tenant_id, grant_id);
CREATE INDEX sensitive_read_audit_membership_idx
  ON private.sensitive_read_audit (tenant_id, membership_id);
CREATE INDEX sensitive_read_audit_actor_idx ON private.sensitive_read_audit (actor_user_id);
COMMENT ON TABLE private.sensitive_read_audit IS
  'Each opening of a worker''s sensitive record: who, when, on what ground, why (AL-2687). Append-only, and never the values. Security rows are for clearance, care rows for care.access.';

CREATE TRIGGER sensitive_read_audit_no_mutate
  BEFORE UPDATE OR DELETE ON private.sensitive_read_audit
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.sensitive_read_audit
  ENABLE ALWAYS TRIGGER sensitive_read_audit_no_mutate;
CREATE TRIGGER sensitive_read_audit_no_truncate
  BEFORE TRUNCATE ON private.sensitive_read_audit
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.sensitive_read_audit
  ENABLE ALWAYS TRIGGER sensitive_read_audit_no_truncate;

ALTER TABLE authz.security_clearance_roles OWNER TO postgres;
ALTER TABLE authz.security_clearance_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE authz.security_clearance_roles FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE authz.security_clearance_roles
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
CREATE POLICY tenant_guard_isolation ON authz.security_clearance_roles
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
GRANT SELECT, INSERT ON TABLE authz.security_clearance_roles TO tenant_guard;
GRANT UPDATE (holds, changed_at, changed_by) ON TABLE authz.security_clearance_roles TO tenant_guard;

ALTER TABLE authz.identity_access_grants OWNER TO postgres;
ALTER TABLE authz.identity_access_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE authz.identity_access_grants FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE authz.identity_access_grants
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
CREATE POLICY tenant_guard_isolation ON authz.identity_access_grants
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
GRANT SELECT, INSERT ON TABLE authz.identity_access_grants TO tenant_guard;
GRANT UPDATE (
  state, decided_at, decided_by, granted_at, expires_at, ended_at, ended_by, end_cause,
  reviewed_at, reviewed_by, review_note
) ON TABLE authz.identity_access_grants TO tenant_guard;

ALTER TABLE private.sensitive_read_audit OWNER TO postgres;
ALTER TABLE private.sensitive_read_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.sensitive_read_audit FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.sensitive_read_audit
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.sensitive_read_audit
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
GRANT SELECT, INSERT ON TABLE private.sensitive_read_audit TO tenant_guard;

CREATE FUNCTION authz.assignment_has_security_clearance(
  p_assignment_id UUID
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM authz.memberships AS m
     CROSS JOIN LATERAL (VALUES
             ('staff:' || m.staff_role::TEXT, true),
             ('tenant_admin', m.is_tenant_admin)
           ) AS subject (role_key, is_theirs)
      LEFT JOIN authz.security_clearance_roles AS r
        ON r.tenant_id = m.tenant_id
       AND r.role_key = subject.role_key
     WHERE m.id = p_assignment_id
       AND m.role = 'staff'
       AND m.is_active
       AND m.revoked_at IS NULL
       AND subject.is_theirs
       AND COALESCE(r.holds, subject.role_key = 'tenant_admin')
  );
$$;
COMMENT ON FUNCTION authz.assignment_has_security_clearance(UUID) IS
  'Whether a live staff membership holds Security Clearance through one of its roles (AL-2687). Administrators do until their organization takes it from the role.';
ALTER FUNCTION authz.assignment_has_security_clearance(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION authz.assignment_has_security_clearance(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION authz.assignment_has_security_clearance(UUID) TO tenant_guard;

CREATE FUNCTION tenant_guard.lock_live_staff(
  p_ctx tenant_guard.command_context
)
RETURNS VOID
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant_status TEXT;
  v_live BOOLEAN;
BEGIN
  v_tenant_status := private.share_lock_tenant(p_ctx.tenant_id);
  SELECT m.user_id = p_ctx.actor_id AND m.role = 'staff' AND m.is_active AND m.revoked_at IS NULL
    INTO v_live
    FROM authz.memberships AS m
   WHERE m.tenant_id = p_ctx.tenant_id
     AND m.id = p_ctx.assignment_id
     FOR SHARE;
  IF v_tenant_status IS DISTINCT FROM 'active' OR v_live IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: the selected assignment does not hold the capability this command requires'
      USING ERRCODE = '42501';
  END IF;
END;
$$;
COMMENT ON FUNCTION tenant_guard.lock_live_staff(tenant_guard.command_context) IS
  'Holds the organization and the caller''s assignment to the end of the command and refuses unless it is a live staff assignment (AL-2687).';
ALTER FUNCTION tenant_guard.lock_live_staff(tenant_guard.command_context) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.lock_live_staff(tenant_guard.command_context)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.lock_live_staff(tenant_guard.command_context) TO tenant_guard;

CREATE FUNCTION tenant_guard.require_security_clearance(
  p_ctx tenant_guard.command_context
)
RETURNS VOID
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF authz.assignment_has_security_clearance(p_ctx.assignment_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: the selected assignment does not hold the capability this command requires'
      USING ERRCODE = '42501', HINT = 'SECURITY_CLEARANCE_REQUIRED';
  END IF;
END;
$$;
COMMENT ON FUNCTION tenant_guard.require_security_clearance(tenant_guard.command_context) IS
  'Refuses a caller whose selected assignment does not hold Security Clearance (AL-2687).';
ALTER FUNCTION tenant_guard.require_security_clearance(tenant_guard.command_context) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.require_security_clearance(tenant_guard.command_context)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.require_security_clearance(tenant_guard.command_context) TO tenant_guard;

CREATE FUNCTION tenant_guard.live_identity_grant(
  p_tenant_id UUID,
  p_membership_id UUID,
  p_party_id UUID
)
RETURNS UUID
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT g.id
    FROM authz.identity_access_grants AS g
   WHERE g.tenant_id = p_tenant_id
     AND g.membership_id = p_membership_id
     AND g.party_id = p_party_id
     AND g.state = 'granted'
     AND (g.expires_at IS NULL OR g.expires_at > pg_catalog.clock_timestamp())
   ORDER BY g.grant_type = 'break_glass', g.granted_at, g.id
   LIMIT 1;
$$;
COMMENT ON FUNCTION tenant_guard.live_identity_grant(UUID, UUID, UUID) IS
  'The grant that opens this worker''s identity to this membership now, if there is one (AL-2687). The caller has checked that the membership is live.';
ALTER FUNCTION tenant_guard.live_identity_grant(UUID, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.live_identity_grant(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.live_identity_grant(UUID, UUID, UUID) TO tenant_guard;

CREATE FUNCTION private.is_same_person(
  p_user_id UUID,
  p_other_user_id UUID
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT p_user_id = p_other_user_id
      OR p_other_user_id = ANY (private.person_logins(p_user_id));
$$;
COMMENT ON FUNCTION private.is_same_person(UUID, UUID) IS
  'Whether two logins belong to one person, so that nobody decides or reviews their own access with a second login (AL-2687).';
ALTER FUNCTION private.is_same_person(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.is_same_person(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.is_same_person(UUID, UUID) TO tenant_guard;

-- An erasure can follow a request or a grant. Keep the decision and the
-- append-only read record, remove mutable notes and end any remaining access.
CREATE FUNCTION private.erase_identity_access()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  WITH ended AS (
    UPDATE authz.identity_access_grants AS g
       SET state = 'revoked', ended_at = pg_catalog.clock_timestamp(),
           ended_by = auth.uid(), end_cause = 'erased'
     WHERE g.tenant_id = NEW.tenant_id AND g.party_id = NEW.party_id
       AND g.state IN ('requested', 'granted')
    RETURNING g.id, g.membership_id, g.grant_type
  )
  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  SELECT NEW.tenant_id, auth.uid(), 'identity_access_ended', 'party', NEW.party_id::TEXT,
         pg_catalog.jsonb_build_object(
           'grant_id', e.id, 'grant_type', e.grant_type,
           'membership_id', e.membership_id, 'cause', 'erased')
    FROM ended AS e;

  UPDATE authz.identity_access_grants AS g
     SET reason = 'Erased',
         review_note = CASE WHEN g.review_note IS NOT NULL THEN 'Erased' END
   WHERE g.tenant_id = NEW.tenant_id AND g.party_id = NEW.party_id
     AND g.end_cause IS DISTINCT FROM 'erased';
  RETURN NULL;
END;
$$;
ALTER FUNCTION private.erase_identity_access() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.erase_identity_access()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER end_erased_identity_access
  AFTER INSERT ON private.erased_parties
  FOR EACH ROW EXECUTE FUNCTION private.erase_identity_access();

-- Both grant entry points already share-lock the Party. The erasure command
-- locks it for update before adding the marker. Check after that wait.
CREATE FUNCTION private.guard_erased_identity_access()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF private.party_is_erased(NEW.tenant_id, NEW.party_id) THEN
    IF TG_OP = 'INSERT' OR NEW.state IN ('requested', 'granted') THEN
      RAISE EXCEPTION 'No worker with that id in this organization' USING ERRCODE = 'P0002';
    END IF;
    NEW.reason := 'Erased';
    IF NEW.review_note IS NOT NULL THEN NEW.review_note := 'Erased'; END IF;
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION private.guard_erased_identity_access() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.guard_erased_identity_access()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER refuse_erased_identity_access
  BEFORE INSERT OR UPDATE OF state, review_note ON authz.identity_access_grants
  FOR EACH ROW EXECUTE FUNCTION private.guard_erased_identity_access();

CREATE FUNCTION private.end_identity_access_with_membership()
RETURNS TRIGGER
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  WITH ended AS (
    UPDATE authz.identity_access_grants AS g
       SET state = 'revoked',
           ended_at = pg_catalog.clock_timestamp(),
           ended_by = auth.uid(),
           end_cause = 'membership_ended'
     WHERE g.tenant_id = OLD.tenant_id
       AND g.membership_id = OLD.id
       AND g.state IN ('requested', 'granted')
    RETURNING g.id, g.tenant_id, g.membership_id, g.party_id, g.grant_type
  )
  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  SELECT e.tenant_id, auth.uid(), 'identity_access_ended', 'party', e.party_id::TEXT,
         pg_catalog.jsonb_build_object(
           'grant_id', e.id,
           'grant_type', e.grant_type,
           'membership_id', e.membership_id,
           'cause', 'membership_ended'
         )
    FROM ended AS e;

  RETURN NULL;
END;
$$;
COMMENT ON FUNCTION private.end_identity_access_with_membership() IS
  'Ends the requests and grants of a membership that ended or is no longer staff (AL-2687). An emergency keeps waiting for its review.';
ALTER FUNCTION private.end_identity_access_with_membership() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.end_identity_access_with_membership()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.end_identity_requests_on_lower_level()
RETURNS TRIGGER
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  WITH ended AS (
    UPDATE authz.identity_access_grants AS g
       SET state = 'revoked',
           ended_at = pg_catalog.clock_timestamp(),
           ended_by = auth.uid(),
           end_cause = 'level_lowered'
     WHERE g.tenant_id = NEW.tenant_id
       AND g.party_id = NEW.id
       AND g.state = 'requested'
    RETURNING g.id, g.tenant_id, g.membership_id, g.party_id, g.grant_type
  )
  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  SELECT e.tenant_id, auth.uid(), 'identity_access_ended', 'party', e.party_id::TEXT,
         pg_catalog.jsonb_build_object(
           'grant_id', e.id,
           'grant_type', e.grant_type,
           'membership_id', e.membership_id,
           'cause', 'level_lowered'
         )
    FROM ended AS e;

  RETURN NULL;
END;
$$;
COMMENT ON FUNCTION private.end_identity_requests_on_lower_level() IS
  'Ends the open requests about a worker whose level drops below restricted (AL-2687, Phase 10 A10).';
ALTER FUNCTION private.end_identity_requests_on_lower_level() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.end_identity_requests_on_lower_level()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER authz_memberships_end_identity_access
  AFTER UPDATE ON authz.memberships
  FOR EACH ROW
  WHEN (
    OLD.is_active
    AND OLD.revoked_at IS NULL
    AND (NOT NEW.is_active OR NEW.revoked_at IS NOT NULL OR NEW.role <> OLD.role OR NEW.user_id <> OLD.user_id)
  )
  EXECUTE FUNCTION private.end_identity_access_with_membership();

CREATE TRIGGER parties_end_identity_requests
  AFTER UPDATE OF security_level ON public.parties
  FOR EACH ROW
  WHEN (
    OLD.security_level IN ('restricted', 'high_risk')
    AND NEW.security_level IN ('standard', 'sensitive')
  )
  EXECUTE FUNCTION private.end_identity_requests_on_lower_level();

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.set_security_clearance_role(
  p_tenant_id UUID,
  p_role TEXT,
  p_holds BOOLEAN,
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
  v_before BOOLEAN;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'people.manage_members');
  PERFORM private.require_fresh_staff_proof(v_ctx.tenant_id, v_ctx.actor_id);
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'people.manage_members');

  v_reason := private.normalize_safety_text(p_reason);
  IF v_reason IS NULL OR pg_catalog.char_length(v_reason) > 1000 THEN
    RAISE EXCEPTION 'A reason is required' USING ERRCODE = '22023';
  END IF;
  IF p_holds IS NULL
     OR (p_role = ANY (ARRAY[
           'tenant_admin', 'staff:finance', 'staff:mobilizer', 'staff:development',
           'staff:hr', 'staff:member_care'
         ])) IS NOT TRUE THEN
    RAISE EXCEPTION 'Unknown staff role' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('security_clearance_roles:' || v_ctx.tenant_id::TEXT, 0)
  );
  v_before := COALESCE(
    (SELECT r.holds
       FROM authz.security_clearance_roles AS r
      WHERE r.tenant_id = v_ctx.tenant_id AND r.role_key = p_role),
    p_role = 'tenant_admin'
  );

  IF v_before <> p_holds THEN
    INSERT INTO authz.security_clearance_roles AS r (tenant_id, role_key, holds, changed_at, changed_by)
    VALUES (v_ctx.tenant_id, p_role, p_holds, pg_catalog.clock_timestamp(), v_ctx.actor_id)
    ON CONFLICT (tenant_id, role_key) DO UPDATE
      SET holds = EXCLUDED.holds, changed_at = EXCLUDED.changed_at, changed_by = EXCLUDED.changed_by;

    INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
    VALUES (
      v_ctx.tenant_id, v_ctx.actor_id, 'security_clearance_role_set', 'staff_role', p_role,
      pg_catalog.jsonb_build_object(
        'assignment_id', v_ctx.assignment_id,
        'role', p_role,
        'before', v_before,
        'after', p_holds,
        'reason', v_reason
      )
    );
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'role', p_role,
    'holds', p_holds,
    'changed', v_before <> p_holds,
    'people', (
           SELECT pg_catalog.count(DISTINCT m.user_id)
             FROM authz.memberships AS m
            WHERE m.tenant_id = v_ctx.tenant_id
              AND m.role = 'staff'
              AND m.is_active
              AND m.revoked_at IS NULL
              AND authz.assignment_has_security_clearance(m.id)
         )
  );
END;
$$;
COMMENT ON FUNCTION tenant_guard.set_security_clearance_role(UUID, TEXT, BOOLEAN, TEXT) IS
  'Human command (AL-2687): gives Security Clearance to a staff role or takes it back, the administrators'' role included. Needs people.manage_members, a fresh staff proof and a reason. Writes one audit row for each change.';
REVOKE ALL ON FUNCTION tenant_guard.set_security_clearance_role(UUID, TEXT, BOOLEAN, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.set_security_clearance_role(UUID, TEXT, BOOLEAN, TEXT) TO authenticated;

CREATE FUNCTION tenant_guard.read_security_clearance(
  p_tenant_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_staff(v_ctx);
  IF ('people.manage_members' = ANY (authz.assignment_capabilities(v_ctx.assignment_id))) IS NOT TRUE THEN
    PERFORM tenant_guard.require_security_clearance(v_ctx);
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'people', (
           SELECT pg_catalog.count(DISTINCT m.user_id)
             FROM authz.memberships AS m
            WHERE m.tenant_id = v_ctx.tenant_id
              AND m.role = 'staff'
              AND m.is_active
              AND m.revoked_at IS NULL
              AND authz.assignment_has_security_clearance(m.id)
         ),
    'roles', (
      SELECT pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'role', role.key,
                 'holds', COALESCE(r.holds, role.key = 'tenant_admin'),
                 'changed_at', r.changed_at,
                 'members', (
                   SELECT pg_catalog.count(DISTINCT m.user_id)
                     FROM authz.memberships AS m
                    WHERE m.tenant_id = v_ctx.tenant_id
                      AND m.role = 'staff'
                      AND m.is_active
                      AND m.revoked_at IS NULL
                      AND (role.key = 'staff:' || m.staff_role::TEXT
                           OR (role.key = 'tenant_admin' AND m.is_tenant_admin))
                 )
               )
               ORDER BY role.place
             )
        FROM pg_catalog.unnest(ARRAY[
               'tenant_admin', 'staff:finance', 'staff:mobilizer', 'staff:development',
               'staff:hr', 'staff:member_care'
             ]) WITH ORDINALITY AS role (key, place)
        LEFT JOIN authz.security_clearance_roles AS r
          ON r.tenant_id = v_ctx.tenant_id AND r.role_key = role.key
    )
  );
END;
$$;
COMMENT ON FUNCTION tenant_guard.read_security_clearance(UUID) IS
  'Which staff roles hold Security Clearance and how many people that is (AL-2687). For people.manage_members or clearance. Names nobody.';
REVOKE ALL ON FUNCTION tenant_guard.read_security_clearance(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_security_clearance(UUID) TO authenticated;

CREATE FUNCTION tenant_guard.request_identity_access(
  p_tenant_id UUID,
  p_party_id UUID,
  p_request_id UUID,
  p_reason TEXT,
  p_days INTEGER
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
  v_seen RECORD;
  v_id UUID;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_staff(v_ctx);

  IF p_request_id IS NULL THEN
    RAISE EXCEPTION 'A request id is required' USING ERRCODE = '22023';
  END IF;
  v_reason := private.normalize_safety_text(p_reason);
  IF v_reason IS NULL OR pg_catalog.char_length(v_reason) > 1000 THEN
    RAISE EXCEPTION 'A reason is required' USING ERRCODE = '22023';
  END IF;
  IF p_days NOT BETWEEN 1 AND 365 THEN
    RAISE EXCEPTION 'Access is for 1 to 365 days, or until it is taken back' USING ERRCODE = '22023';
  END IF;

  PERFORM 1
     FROM public.parties AS p
    WHERE p.tenant_id = v_ctx.tenant_id
      AND p.id = p_party_id
      AND EXISTS (
        SELECT 1 FROM public.missionaries AS w
         WHERE w.tenant_id = p.tenant_id AND w.party_id = p.id
      )
      FOR SHARE OF p;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No worker with that id in this organization' USING ERRCODE = 'P0002';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('identity_access_grants:' || v_ctx.assignment_id::TEXT, 0)
  );

  SELECT g.id, g.party_id, g.grant_type, g.reason, g.requested_days, g.expires_at
    INTO v_seen
    FROM authz.identity_access_grants AS g
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.membership_id = v_ctx.assignment_id
     AND g.request_id = p_request_id;
  IF FOUND THEN
    IF (v_seen.party_id, v_seen.grant_type, v_seen.reason) IS DISTINCT FROM (p_party_id, 'requested', v_reason) OR v_seen.requested_days IS DISTINCT FROM p_days THEN
      RAISE EXCEPTION 'This request id was used for something else'
        USING ERRCODE = '55000', HINT = 'IDENTITY_ACCESS_REQUEST_REUSED';
    END IF;
    RETURN pg_catalog.jsonb_build_object('id', v_seen.id);
  END IF;

  IF authz.assignment_has_security_clearance(v_ctx.assignment_id)
     OR tenant_guard.live_identity_grant(v_ctx.tenant_id, v_ctx.assignment_id, p_party_id) IS NOT NULL THEN
    RAISE EXCEPTION 'The caller can already open this identity'
      USING ERRCODE = '55000', HINT = 'IDENTITY_ACCESS_ALREADY_HELD';
  END IF;

  INSERT INTO authz.identity_access_grants (
    tenant_id, membership_id, user_id, party_id, grant_type, state,
    request_id, reason, requested_days, requested_at
  )
  VALUES (
    v_ctx.tenant_id, v_ctx.assignment_id, v_ctx.actor_id, p_party_id, 'requested', 'requested',
    p_request_id, v_reason, p_days, pg_catalog.clock_timestamp()
  )
  ON CONFLICT (tenant_id, membership_id, party_id) WHERE state = 'requested' DO NOTHING
  RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    RAISE EXCEPTION 'The caller already asked about this worker'
      USING ERRCODE = '55000', HINT = 'IDENTITY_ACCESS_ALREADY_ASKED';
  END IF;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id, 'identity_access_requested', 'party', p_party_id::TEXT,
    pg_catalog.jsonb_build_object('grant_id', v_id, 'assignment_id', v_ctx.assignment_id)
  );

  RETURN pg_catalog.jsonb_build_object('id', v_id);
END;
$$;
COMMENT ON FUNCTION tenant_guard.request_identity_access(UUID, UUID, UUID, TEXT, INTEGER) IS
  'Human command (AL-2687): any staff member asks to open one worker''s legal identity, for some days or, with NULL, until it is taken back. Opens nothing, and does not say whether an identity is recorded. The same request again answers with the first.';
REVOKE ALL ON FUNCTION tenant_guard.request_identity_access(UUID, UUID, UUID, TEXT, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.request_identity_access(UUID, UUID, UUID, TEXT, INTEGER) TO authenticated;

CREATE FUNCTION tenant_guard.decide_identity_access(
  p_tenant_id UUID,
  p_grant_id UUID,
  p_allow BOOLEAN,
  p_days INTEGER,
  p_until_revoked BOOLEAN
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_membership_id UUID;
  v_live BOOLEAN;
  v_grant RECORD;
  v_now TIMESTAMPTZ;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM private.require_fresh_staff_proof(v_ctx.tenant_id, v_ctx.actor_id);
  PERFORM tenant_guard.lock_live_staff(v_ctx);
  PERFORM tenant_guard.require_security_clearance(v_ctx);

  IF p_allow IS NULL
     OR (CASE WHEN p_allow
              THEN (p_days IS NULL) = (p_until_revoked IS TRUE) AND COALESCE(p_days, 1) BETWEEN 1 AND 365
              ELSE p_days IS NULL AND p_until_revoked IS NOT TRUE
         END) IS NOT TRUE THEN
    RAISE EXCEPTION 'Allow for 1 to 365 days or until it is taken back, or refuse' USING ERRCODE = '22023';
  END IF;

  SELECT g.membership_id INTO v_membership_id
    FROM authz.identity_access_grants AS g
   WHERE g.tenant_id = v_ctx.tenant_id AND g.id = p_grant_id AND g.grant_type = 'requested';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No request with that id in this organization' USING ERRCODE = 'P0002';
  END IF;

  SELECT m.role = 'staff' AND m.is_active AND m.revoked_at IS NULL INTO v_live
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id AND m.id = v_membership_id
     FOR SHARE;

  SELECT g.party_id, g.user_id, g.state INTO v_grant
    FROM authz.identity_access_grants AS g
   WHERE g.tenant_id = v_ctx.tenant_id AND g.id = p_grant_id
     FOR UPDATE;
  -- A role switch may have committed while this command waited for the grant.
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('security_clearance_roles:' || v_ctx.tenant_id::TEXT, 0)
  );
  PERFORM tenant_guard.require_security_clearance(v_ctx);
  IF private.is_same_person(v_ctx.actor_id, v_grant.user_id) THEN
    RAISE EXCEPTION 'Somebody else decides about this request'
      USING ERRCODE = '55000', HINT = 'IDENTITY_ACCESS_OWN';
  END IF;
  IF v_grant.state <> 'requested' OR v_live IS NOT TRUE THEN
    RAISE EXCEPTION 'This request is no longer open'
      USING ERRCODE = '55000', HINT = 'IDENTITY_ACCESS_NOT_OPEN';
  END IF;

  v_now := pg_catalog.clock_timestamp();
  UPDATE authz.identity_access_grants AS g
     SET state = CASE WHEN p_allow THEN 'granted' ELSE 'denied' END,
         decided_at = v_now,
         decided_by = v_ctx.actor_id,
         granted_at = CASE WHEN p_allow THEN v_now END,
         expires_at = CASE WHEN p_allow THEN v_now + pg_catalog.make_interval(days => p_days) END
   WHERE g.tenant_id = v_ctx.tenant_id AND g.id = p_grant_id;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id, 'identity_access_decided', 'party', v_grant.party_id::TEXT,
    pg_catalog.jsonb_build_object('grant_id', p_grant_id, 'assignment_id', v_ctx.assignment_id, 'allowed', p_allow, 'days', p_days)
  );

  RETURN pg_catalog.jsonb_build_object('changed', true);
END;
$$;
COMMENT ON FUNCTION tenant_guard.decide_identity_access(UUID, UUID, BOOLEAN, INTEGER, BOOLEAN) IS
  'Human command (AL-2687): somebody with Security Clearance allows a request, for a number of days or until it is taken back, or refuses it. Never the person who asked, and once. Needs a fresh staff proof.';
REVOKE ALL ON FUNCTION tenant_guard.decide_identity_access(UUID, UUID, BOOLEAN, INTEGER, BOOLEAN)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.decide_identity_access(UUID, UUID, BOOLEAN, INTEGER, BOOLEAN) TO authenticated;

CREATE FUNCTION tenant_guard.start_identity_emergency(
  p_tenant_id UUID,
  p_party_id UUID,
  p_request_id UUID,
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
  v_seen RECORD;
  v_now TIMESTAMPTZ;
  v_id UUID;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM private.require_fresh_staff_proof(v_ctx.tenant_id, v_ctx.actor_id);
  PERFORM tenant_guard.lock_live_staff(v_ctx);

  IF p_request_id IS NULL THEN
    RAISE EXCEPTION 'A request id is required' USING ERRCODE = '22023';
  END IF;
  v_reason := private.normalize_safety_text(p_reason);
  IF v_reason IS NULL
     OR pg_catalog.char_length(v_reason) > 1000
     OR pg_catalog.char_length(pg_catalog.regexp_replace(v_reason, '[^[:alpha:]]', '', 'g')) < 20 THEN
    RAISE EXCEPTION 'A reason in a full sentence is required' USING ERRCODE = '22023';
  END IF;

  PERFORM 1
     FROM public.parties AS p
    WHERE p.tenant_id = v_ctx.tenant_id
      AND p.id = p_party_id
      AND EXISTS (
        SELECT 1 FROM public.missionaries AS w
         WHERE w.tenant_id = p.tenant_id AND w.party_id = p.id
      )
      FOR SHARE OF p;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No worker with that id in this organization' USING ERRCODE = 'P0002';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('identity_access_grants:' || v_ctx.assignment_id::TEXT, 0)
  );

  SELECT g.id, g.party_id, g.grant_type, g.reason, g.requested_days, g.expires_at
    INTO v_seen
    FROM authz.identity_access_grants AS g
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.membership_id = v_ctx.assignment_id
     AND g.request_id = p_request_id;
  IF FOUND THEN
    IF (v_seen.party_id, v_seen.grant_type, v_seen.reason) IS DISTINCT FROM (p_party_id, 'break_glass', v_reason) THEN
      RAISE EXCEPTION 'This request id was used for something else'
        USING ERRCODE = '55000', HINT = 'IDENTITY_ACCESS_REQUEST_REUSED';
    END IF;
    RETURN pg_catalog.jsonb_build_object('id', v_seen.id, 'expires_at', v_seen.expires_at);
  END IF;

  IF authz.assignment_has_security_clearance(v_ctx.assignment_id)
     OR tenant_guard.live_identity_grant(v_ctx.tenant_id, v_ctx.assignment_id, p_party_id) IS NOT NULL THEN
    RAISE EXCEPTION 'The caller can already open this identity'
      USING ERRCODE = '55000', HINT = 'IDENTITY_ACCESS_ALREADY_HELD';
  END IF;

  v_now := pg_catalog.clock_timestamp();
  INSERT INTO authz.identity_access_grants (
    tenant_id, membership_id, user_id, party_id, grant_type, state, request_id, reason,
    requested_at, decided_at, decided_by, granted_at, expires_at
  )
  VALUES (
    v_ctx.tenant_id, v_ctx.assignment_id, v_ctx.actor_id, p_party_id, 'break_glass', 'granted', p_request_id, v_reason,
    v_now, v_now, v_ctx.actor_id, v_now, v_now + INTERVAL '24 hours'
  )
  RETURNING id INTO v_id;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id, 'identity_emergency_started', 'party', p_party_id::TEXT,
    pg_catalog.jsonb_build_object('grant_id', v_id, 'assignment_id', v_ctx.assignment_id)
  );

  RETURN pg_catalog.jsonb_build_object('id', v_id, 'expires_at', v_now + INTERVAL '24 hours');
END;
$$;
COMMENT ON FUNCTION tenant_guard.start_identity_emergency(UUID, UUID, UUID, TEXT) IS
  'Human command (AL-2687): any staff member opens one worker''s legal identity at once, for 24 hours. Needs a fresh staff proof and a reason in a full sentence. Leaves an open review in the same transaction. The same request again answers with the first.';
REVOKE ALL ON FUNCTION tenant_guard.start_identity_emergency(UUID, UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.start_identity_emergency(UUID, UUID, UUID, TEXT) TO authenticated;

CREATE FUNCTION tenant_guard.end_identity_access(
  p_tenant_id UUID,
  p_grant_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_grant RECORD;
  v_cause TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_staff(v_ctx);

  SELECT g.party_id, g.membership_id, g.state, g.expires_at INTO v_grant
    FROM authz.identity_access_grants AS g
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.id = p_grant_id
     AND (g.membership_id = v_ctx.assignment_id
          OR authz.assignment_has_security_clearance(v_ctx.assignment_id))
     FOR UPDATE OF g;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No access with that id' USING ERRCODE = 'P0002';
  END IF;
  IF v_grant.membership_id <> v_ctx.assignment_id THEN
    -- A role switch may have committed while this command waited for the grant.
    PERFORM pg_catalog.pg_advisory_xact_lock_shared(
      pg_catalog.hashtextextended('security_clearance_roles:' || v_ctx.tenant_id::TEXT, 0)
    );
    PERFORM tenant_guard.require_security_clearance(v_ctx);
  END IF;
  IF v_grant.state NOT IN ('requested', 'granted') OR v_grant.expires_at <= pg_catalog.clock_timestamp() THEN
    RETURN pg_catalog.jsonb_build_object('changed', false);
  END IF;

  v_cause := CASE WHEN v_grant.membership_id = v_ctx.assignment_id THEN 'given_up' ELSE 'revoked' END;
  UPDATE authz.identity_access_grants AS g
     SET state = 'revoked',
         ended_at = pg_catalog.clock_timestamp(),
         ended_by = v_ctx.actor_id,
         end_cause = v_cause
   WHERE g.tenant_id = v_ctx.tenant_id AND g.id = p_grant_id;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id, 'identity_access_ended', 'party', v_grant.party_id::TEXT,
    pg_catalog.jsonb_build_object('grant_id', p_grant_id, 'assignment_id', v_ctx.assignment_id, 'cause', v_cause)
  );

  RETURN pg_catalog.jsonb_build_object('changed', true);
END;
$$;
COMMENT ON FUNCTION tenant_guard.end_identity_access(UUID, UUID) IS
  'Human command (AL-2687): the person ends their own request or access, or somebody with Security Clearance ends anybody''s. It only takes access away, so it does not wait for a fresh staff proof.';
REVOKE ALL ON FUNCTION tenant_guard.end_identity_access(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.end_identity_access(UUID, UUID) TO authenticated;

CREATE FUNCTION tenant_guard.review_identity_emergency(
  p_tenant_id UUID,
  p_grant_id UUID,
  p_note TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_note TEXT;
  v_grant RECORD;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_staff(v_ctx);
  PERFORM tenant_guard.require_security_clearance(v_ctx);

  v_note := private.normalize_safety_text(p_note);
  IF v_note IS NULL OR pg_catalog.char_length(v_note) > 1000 THEN
    RAISE EXCEPTION 'A note is required' USING ERRCODE = '22023';
  END IF;

  SELECT g.party_id, g.user_id, g.state, g.expires_at, g.reviewed_at INTO v_grant
    FROM authz.identity_access_grants AS g
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.id = p_grant_id
     AND g.grant_type = 'break_glass'
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No emergency access with that id' USING ERRCODE = 'P0002';
  END IF;
  -- A role switch may have committed while this command waited for the grant.
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('security_clearance_roles:' || v_ctx.tenant_id::TEXT, 0)
  );
  PERFORM tenant_guard.require_security_clearance(v_ctx);
  IF private.is_same_person(v_ctx.actor_id, v_grant.user_id) THEN
    RAISE EXCEPTION 'Somebody else reviews this access'
      USING ERRCODE = '55000', HINT = 'IDENTITY_ACCESS_OWN';
  END IF;
  IF v_grant.reviewed_at IS NOT NULL THEN
    RAISE EXCEPTION 'This access was already reviewed'
      USING ERRCODE = '55000', HINT = 'IDENTITY_ACCESS_NOT_OPEN';
  END IF;
  IF v_grant.state = 'granted' AND v_grant.expires_at > pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION 'This access is still in use; end it first'
      USING ERRCODE = '55000', HINT = 'IDENTITY_ACCESS_STILL_LIVE';
  END IF;

  UPDATE authz.identity_access_grants AS g
     SET reviewed_at = pg_catalog.clock_timestamp(),
         reviewed_by = v_ctx.actor_id,
         review_note = v_note
   WHERE g.tenant_id = v_ctx.tenant_id AND g.id = p_grant_id;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id, 'identity_emergency_reviewed', 'party', v_grant.party_id::TEXT,
    pg_catalog.jsonb_build_object('grant_id', p_grant_id, 'assignment_id', v_ctx.assignment_id)
  );

  RETURN pg_catalog.jsonb_build_object('changed', true);
END;
$$;
COMMENT ON FUNCTION tenant_guard.review_identity_emergency(UUID, UUID, TEXT) IS
  'Human command (AL-2687): somebody with Security Clearance, never the person who used it, reviews emergency access with a note. Only after the access is over, so that no opening escapes the review.';
REVOKE ALL ON FUNCTION tenant_guard.review_identity_emergency(UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.review_identity_emergency(UUID, UUID, TEXT) TO authenticated;

CREATE FUNCTION tenant_guard.read_identity_access(
  p_tenant_id UUID,
  p_party_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_now TIMESTAMPTZ;
  v_clearance BOOLEAN;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_staff(v_ctx);
  v_now := pg_catalog.clock_timestamp();
  v_clearance := authz.assignment_has_security_clearance(v_ctx.assignment_id);

  RETURN pg_catalog.jsonb_build_object(
    'clearance', v_clearance,
    'own', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'id', g.id,
               'party_id', g.party_id,
               'grant_type', g.grant_type,
               'state', CASE WHEN g.state = 'granted' AND g.expires_at <= v_now THEN 'expired' ELSE g.state END,
               'requested_at', g.requested_at,
               'expires_at', g.expires_at
             ) ORDER BY g.requested_at DESC, g.id DESC), '[]'::JSONB)
        FROM (
          SELECT q.*
            FROM authz.identity_access_grants AS q
           WHERE q.tenant_id = v_ctx.tenant_id AND (p_party_id IS NULL OR q.party_id = p_party_id) AND q.membership_id = v_ctx.assignment_id
           ORDER BY q.requested_at DESC, q.id DESC
           LIMIT 50
        ) AS g
    ),
    'queue', CASE WHEN v_clearance THEN pg_catalog.jsonb_build_object(
      'counts', pg_catalog.jsonb_build_object(
        'requests', (SELECT pg_catalog.count(*) FROM authz.identity_access_grants AS q WHERE q.tenant_id = v_ctx.tenant_id AND (p_party_id IS NULL OR q.party_id = p_party_id) AND q.state = 'requested'),
        'live', (SELECT pg_catalog.count(*) FROM authz.identity_access_grants AS q WHERE q.tenant_id = v_ctx.tenant_id AND (p_party_id IS NULL OR q.party_id = p_party_id) AND q.state = 'granted' AND (q.expires_at IS NULL OR q.expires_at > v_now)),
        'reviews', (SELECT pg_catalog.count(*) FROM authz.identity_access_grants AS q WHERE q.tenant_id = v_ctx.tenant_id AND (p_party_id IS NULL OR q.party_id = p_party_id) AND q.grant_type = 'break_glass' AND q.reviewed_at IS NULL)
      ),
      'requests', (
        SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                 'id', g.id,
                 'party_id', g.party_id,
                 'assignment_id', worker.id,
                 'worker_label', CASE WHEN worker.id IS NOT NULL THEN
                   private.worker_public_name_in_tenant(g.tenant_id, worker.id) END,
                 'user_id', g.user_id,
                 'person_name', private.support_person_name(g.tenant_id, g.user_id),
                 'own', private.is_same_person(v_ctx.actor_id, g.user_id),
                 'grant_type', g.grant_type,
                 'reason', g.reason,
                 'requested_days', g.requested_days,
                 'requested_at', g.requested_at,
                 'granted_at', g.granted_at,
                 'expires_at', g.expires_at,
                 'ended_at', g.ended_at,
                 'live', g.state = 'granted' AND (g.expires_at IS NULL OR g.expires_at > v_now),
                 'reads', (
                   SELECT pg_catalog.count(*)
                     FROM private.sensitive_read_audit AS a
                    WHERE a.tenant_id = g.tenant_id AND a.grant_id = g.id
                 )
               ) ORDER BY g.requested_at, g.id), '[]'::JSONB)
          FROM (
            SELECT q.*
              FROM authz.identity_access_grants AS q
             WHERE q.tenant_id = v_ctx.tenant_id AND (p_party_id IS NULL OR q.party_id = p_party_id)
               AND q.state = 'requested'
             ORDER BY q.requested_at, q.id
             LIMIT 200
          ) AS g
          LEFT JOIN LATERAL (
            SELECT m.id FROM public.missionaries AS m
             WHERE m.tenant_id = g.tenant_id AND m.party_id = g.party_id
             ORDER BY m.id LIMIT 1
          ) AS worker ON true
      ),
      'live', (
        SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                 'id', g.id,
                 'party_id', g.party_id,
                 'assignment_id', worker.id,
                 'worker_label', CASE WHEN worker.id IS NOT NULL THEN
                   private.worker_public_name_in_tenant(g.tenant_id, worker.id) END,
                 'user_id', g.user_id,
                 'person_name', private.support_person_name(g.tenant_id, g.user_id),
                 'own', private.is_same_person(v_ctx.actor_id, g.user_id),
                 'grant_type', g.grant_type,
                 'reason', g.reason,
                 'requested_days', g.requested_days,
                 'requested_at', g.requested_at,
                 'granted_at', g.granted_at,
                 'expires_at', g.expires_at,
                 'ended_at', g.ended_at,
                 'live', g.state = 'granted' AND (g.expires_at IS NULL OR g.expires_at > v_now),
                 'reads', (
                   SELECT pg_catalog.count(*)
                     FROM private.sensitive_read_audit AS a
                    WHERE a.tenant_id = g.tenant_id AND a.grant_id = g.id
                 )
               ) ORDER BY g.requested_at, g.id), '[]'::JSONB)
          FROM (
            SELECT q.*
              FROM authz.identity_access_grants AS q
             WHERE q.tenant_id = v_ctx.tenant_id AND (p_party_id IS NULL OR q.party_id = p_party_id)
               AND q.state = 'granted' AND (q.expires_at IS NULL OR q.expires_at > v_now)
             ORDER BY q.requested_at, q.id
             LIMIT 200
          ) AS g
          LEFT JOIN LATERAL (
            SELECT m.id FROM public.missionaries AS m
             WHERE m.tenant_id = g.tenant_id AND m.party_id = g.party_id
             ORDER BY m.id LIMIT 1
          ) AS worker ON true
      ),
      'reviews', (
        SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                 'id', g.id,
                 'party_id', g.party_id,
                 'assignment_id', worker.id,
                 'worker_label', CASE WHEN worker.id IS NOT NULL THEN
                   private.worker_public_name_in_tenant(g.tenant_id, worker.id) END,
                 'user_id', g.user_id,
                 'person_name', private.support_person_name(g.tenant_id, g.user_id),
                 'own', private.is_same_person(v_ctx.actor_id, g.user_id),
                 'grant_type', g.grant_type,
                 'reason', g.reason,
                 'requested_days', g.requested_days,
                 'requested_at', g.requested_at,
                 'granted_at', g.granted_at,
                 'expires_at', g.expires_at,
                 'ended_at', g.ended_at,
                 'live', g.state = 'granted' AND (g.expires_at IS NULL OR g.expires_at > v_now),
                 'reads', (
                   SELECT pg_catalog.count(*)
                     FROM private.sensitive_read_audit AS a
                    WHERE a.tenant_id = g.tenant_id AND a.grant_id = g.id
                 )
               ) ORDER BY g.requested_at, g.id), '[]'::JSONB)
          FROM (
            SELECT q.*
              FROM authz.identity_access_grants AS q
             WHERE q.tenant_id = v_ctx.tenant_id AND (p_party_id IS NULL OR q.party_id = p_party_id)
               AND q.grant_type = 'break_glass' AND q.reviewed_at IS NULL
             ORDER BY q.requested_at, q.id
             LIMIT 200
          ) AS g
          LEFT JOIN LATERAL (
            SELECT m.id FROM public.missionaries AS m
             WHERE m.tenant_id = g.tenant_id AND m.party_id = g.party_id
             ORDER BY m.id LIMIT 1
          ) AS worker ON true
      )
    ) END
  );
END;
$$;
COMMENT ON FUNCTION tenant_guard.read_identity_access(UUID, UUID) IS
  'The caller''s own requests and access, and for Security Clearance the organization''s open requests, live access and emergency access to review, the oldest 200 of each with their true counts (AL-2687). The optional worker filter applies to every count and list before limits. A worker is an id; a person is named as private.support_person_name names them.';
REVOKE ALL ON FUNCTION tenant_guard.read_identity_access(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_identity_access(UUID, UUID) TO authenticated;

CREATE FUNCTION tenant_guard.read_sensitive_reads(
  p_tenant_id UUID,
  p_category TEXT,
  p_before_at TIMESTAMPTZ,
  p_before_id UUID,
  p_grant_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_staff(v_ctx);

  IF (p_category = ANY (ARRAY['security', 'care'])) IS NOT TRUE
     OR (p_grant_id IS NOT NULL AND p_category <> 'security')
     OR (p_before_at IS NULL) <> (p_before_id IS NULL) THEN
    RAISE EXCEPTION 'Unknown page of the record' USING ERRCODE = '22023';
  END IF;
  IF p_category = 'security' THEN
    PERFORM tenant_guard.require_security_clearance(v_ctx);
  ELSIF ('care.access' = ANY (authz.assignment_capabilities(v_ctx.assignment_id))) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: the selected assignment does not hold the capability this command requires'
      USING ERRCODE = '42501';
  END IF;

  RETURN (
    WITH page AS (
      SELECT a.*
        FROM private.sensitive_read_audit AS a
       WHERE a.tenant_id = v_ctx.tenant_id
         AND a.sensitivity_category = p_category
         AND (p_grant_id IS NULL OR a.grant_id = p_grant_id)
         AND (p_before_at IS NULL OR (a.read_at, a.id) < (p_before_at, p_before_id))
       ORDER BY a.read_at DESC, a.id DESC
       LIMIT 51
    ), shown AS (
      SELECT p.* FROM page AS p ORDER BY p.read_at DESC, p.id DESC LIMIT 50
    )
    SELECT pg_catalog.jsonb_build_object(
      'has_more', (SELECT pg_catalog.count(*) > 50 FROM page),
      'reads', COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'id', s.id,
        'read_at', s.read_at,
        'user_id', s.actor_user_id,
        'person_name', private.support_person_name(s.tenant_id, s.actor_user_id),
        'party_id', s.record_ref,
        'action', s.action,
        'access_basis', s.access_basis,
        'grant_id', s.grant_id,
        'reason', s.reason,
        'origin', s.origin
      ) ORDER BY s.read_at DESC, s.id DESC), '[]'::JSONB)
    )
    FROM shown AS s
  );
END;
$$;
COMMENT ON FUNCTION tenant_guard.read_sensitive_reads(UUID, TEXT, TIMESTAMPTZ, UUID, UUID) IS
  'The record of sensitive reads, newest first, 50 at a time (AL-2687): security for Security Clearance, care for care.access. Never a value that was read.';
REVOKE ALL ON FUNCTION tenant_guard.read_sensitive_reads(UUID, TEXT, TIMESTAMPTZ, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_sensitive_reads(UUID, TEXT, TIMESTAMPTZ, UUID, UUID) TO authenticated;

CREATE OR REPLACE FUNCTION tenant_guard.reveal_worker_identity(
  p_tenant_id UUID,
  p_party_id UUID,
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
  v_grant_id UUID;
  v_expires_at TIMESTAMPTZ;
  v_basis TEXT;
  v_reason TEXT;
  v_party_id UUID;
  v_identity RECORD;
  v_read_at TIMESTAMPTZ;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_staff(v_ctx);

  IF authz.assignment_has_security_clearance(v_ctx.assignment_id) THEN
    PERFORM pg_catalog.pg_advisory_xact_lock_shared(
      pg_catalog.hashtextextended('security_clearance_roles:' || v_ctx.tenant_id::TEXT, 0)
    );
    PERFORM tenant_guard.require_security_clearance(v_ctx);
    v_basis := 'clearance';
  ELSE
    v_grant_id := tenant_guard.live_identity_grant(v_ctx.tenant_id, v_ctx.assignment_id, p_party_id);
    SELECT g.grant_type, g.expires_at INTO v_basis, v_expires_at
      FROM authz.identity_access_grants AS g
     WHERE g.tenant_id = v_ctx.tenant_id
       AND g.id = v_grant_id
       AND g.membership_id = v_ctx.assignment_id
       AND g.party_id = p_party_id
       AND g.state = 'granted'
       FOR SHARE OF g;
    IF NOT FOUND OR v_expires_at <= pg_catalog.clock_timestamp() THEN
      PERFORM tenant_guard.require_security_clearance(v_ctx);
      RAISE EXCEPTION 'tenant_guard: the access to this identity has just changed' USING ERRCODE = '42501';
    END IF;
  END IF;

  v_reason := private.normalize_safety_text(p_reason);
  IF v_reason IS NULL OR pg_catalog.char_length(v_reason) > 1000 THEN
    RAISE EXCEPTION 'A reason is required' USING ERRCODE = '22023';
  END IF;

  SELECT p.id
    INTO v_party_id
    FROM public.parties AS p
   WHERE p.id = p_party_id
     AND p.tenant_id = v_ctx.tenant_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No Party with that id in this organization' USING ERRCODE = 'P0002';
  END IF;

  SELECT r.legal_name, r.real_country, r.precise_location
    INTO v_identity
    FROM private.party_restricted AS r
   WHERE r.party_id = v_party_id
     AND r.tenant_id = v_ctx.tenant_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No private identity for that worker' USING ERRCODE = 'P0002';
  END IF;

  -- The grant may have run out while the identity read waited. Clearance and a
  -- grant until revoked have no end, so v_expires_at is null for them.
  v_read_at := pg_catalog.clock_timestamp();
  IF v_expires_at <= v_read_at THEN
    RAISE EXCEPTION 'tenant_guard: the access to this identity has just changed' USING ERRCODE = '42501';
  END IF;

  INSERT INTO private.sensitive_read_audit (
    tenant_id, sensitivity_category, actor_user_id, membership_id, record_ref,
    action, access_basis, grant_id, reason, origin, read_at
  )
  VALUES (
    v_ctx.tenant_id, 'security', v_ctx.actor_id, v_ctx.assignment_id, v_party_id,
    'view', v_basis, v_grant_id, v_reason, 'reveal_worker_identity', v_read_at
  );

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'worker_identity_revealed',
    'party',
    v_party_id::TEXT,
    pg_catalog.jsonb_build_object('reason', v_reason, 'assignment_id', v_ctx.assignment_id)
  );

  RETURN pg_catalog.jsonb_build_object(
    'party_id', v_party_id,
    'legal_name', v_identity.legal_name,
    'real_country', v_identity.real_country,
    'precise_location', v_identity.precise_location
  );
END;
$$;
COMMENT ON FUNCTION tenant_guard.reveal_worker_identity(UUID, UUID, TEXT) IS
  'Human command (AL-2678, narrowed by AL-2687): returns a worker''s legal name, country and location to staff with Security Clearance or a live grant for that worker, and writes one sensitive-read row and one worker_identity_revealed audit row, never the values. Needs a reason.';

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.set_security_clearance_role(
  p_role TEXT,
  p_holds BOOLEAN,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.set_security_clearance_role(authz.current_tenant_id(), p_role, p_holds, p_reason);
$$;
COMMENT ON FUNCTION public.set_security_clearance_role(TEXT, BOOLEAN, TEXT) IS
  'Wrapper of tenant_guard.set_security_clearance_role for the Data API (AL-2687). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.set_security_clearance_role(TEXT, BOOLEAN, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.set_security_clearance_role(TEXT, BOOLEAN, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_security_clearance_role(TEXT, BOOLEAN, TEXT) TO authenticated;

CREATE FUNCTION public.read_security_clearance()
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_security_clearance(authz.current_tenant_id());
$$;
COMMENT ON FUNCTION public.read_security_clearance() IS
  'Wrapper of tenant_guard.read_security_clearance for the Data API (AL-2687). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.read_security_clearance() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_security_clearance()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_security_clearance() TO authenticated;

CREATE FUNCTION public.request_identity_access(
  p_party_id UUID,
  p_request_id UUID,
  p_reason TEXT,
  p_days INTEGER
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.request_identity_access(authz.current_tenant_id(), p_party_id, p_request_id, p_reason, p_days);
$$;
COMMENT ON FUNCTION public.request_identity_access(UUID, UUID, TEXT, INTEGER) IS
  'Wrapper of tenant_guard.request_identity_access for the Data API (AL-2687). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.request_identity_access(UUID, UUID, TEXT, INTEGER) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.request_identity_access(UUID, UUID, TEXT, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.request_identity_access(UUID, UUID, TEXT, INTEGER) TO authenticated;

CREATE FUNCTION public.decide_identity_access(
  p_grant_id UUID,
  p_allow BOOLEAN,
  p_days INTEGER,
  p_until_revoked BOOLEAN
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.decide_identity_access(authz.current_tenant_id(), p_grant_id, p_allow, p_days, p_until_revoked);
$$;
COMMENT ON FUNCTION public.decide_identity_access(UUID, BOOLEAN, INTEGER, BOOLEAN) IS
  'Wrapper of tenant_guard.decide_identity_access for the Data API (AL-2687). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.decide_identity_access(UUID, BOOLEAN, INTEGER, BOOLEAN) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.decide_identity_access(UUID, BOOLEAN, INTEGER, BOOLEAN)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.decide_identity_access(UUID, BOOLEAN, INTEGER, BOOLEAN) TO authenticated;

CREATE FUNCTION public.start_identity_emergency(
  p_party_id UUID,
  p_request_id UUID,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.start_identity_emergency(authz.current_tenant_id(), p_party_id, p_request_id, p_reason);
$$;
COMMENT ON FUNCTION public.start_identity_emergency(UUID, UUID, TEXT) IS
  'Wrapper of tenant_guard.start_identity_emergency for the Data API (AL-2687). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.start_identity_emergency(UUID, UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.start_identity_emergency(UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.start_identity_emergency(UUID, UUID, TEXT) TO authenticated;

CREATE FUNCTION public.end_identity_access(
  p_grant_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.end_identity_access(authz.current_tenant_id(), p_grant_id);
$$;
COMMENT ON FUNCTION public.end_identity_access(UUID) IS
  'Wrapper of tenant_guard.end_identity_access for the Data API (AL-2687). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.end_identity_access(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.end_identity_access(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.end_identity_access(UUID) TO authenticated;

CREATE FUNCTION public.review_identity_emergency(
  p_grant_id UUID,
  p_note TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.review_identity_emergency(authz.current_tenant_id(), p_grant_id, p_note);
$$;
COMMENT ON FUNCTION public.review_identity_emergency(UUID, TEXT) IS
  'Wrapper of tenant_guard.review_identity_emergency for the Data API (AL-2687). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.review_identity_emergency(UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.review_identity_emergency(UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.review_identity_emergency(UUID, TEXT) TO authenticated;

CREATE FUNCTION public.read_identity_access(p_party_id UUID DEFAULT NULL)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_identity_access(authz.current_tenant_id(), p_party_id);
$$;
COMMENT ON FUNCTION public.read_identity_access(UUID) IS
  'Wrapper of tenant_guard.read_identity_access for the Data API (AL-2687). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.read_identity_access(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_identity_access(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_identity_access(UUID) TO authenticated;

CREATE FUNCTION public.read_sensitive_reads(
  p_category TEXT,
  p_before_at TIMESTAMPTZ,
  p_before_id UUID,
  p_grant_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_sensitive_reads(authz.current_tenant_id(), p_category, p_before_at, p_before_id, p_grant_id);
$$;
COMMENT ON FUNCTION public.read_sensitive_reads(TEXT, TIMESTAMPTZ, UUID, UUID) IS
  'Wrapper of tenant_guard.read_sensitive_reads for the Data API (AL-2687). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.read_sensitive_reads(TEXT, TIMESTAMPTZ, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_sensitive_reads(TEXT, TIMESTAMPTZ, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_sensitive_reads(TEXT, TIMESTAMPTZ, UUID, UUID) TO authenticated;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
