-- EXPAND-EXCEPTION: The function REVOKEs clear default grants on functions this file creates or restate existing exclusions on authz.assignment_capabilities(uuid), whose only caller, tenant_guard, is granted again in the same transaction. issue=AL-1137
-- AL-1137 (Phase 21, P21-05): who takes part in a Support Assignment, and who
-- may open it in the missionary workspace. They are two facts, and neither is
-- derived from the other (D19, ADR-0108).
--
-- 1. private.field_support_participants: one Party is associated with one Support
--    Assignment from a time on. It gives no access, no responsibility, no
--    notice and no money, and it needs no login.
-- 2. private.field_support_participant_ends: the end of one association, a row
--    of its own. The interval is [starts_at, ends_at). Rows of both tables are
--    never changed or removed.
-- 3. private.check_field_support_intervals(): the trigger of both tables that
--    refuses overlapping intervals of one person on one assignment, whoever
--    writes. It takes the lock the commands take.
-- 4. authz.assignment_support_grants: one membership may open one Support
--    Assignment. A withdrawal is kept in the row, and each grant and each
--    withdrawal writes its audit row, because this table is updated in place.
--    A membership that ends takes its grants along, so that making it live
--    again never brings back what the person could see.
-- 5. authz.assignment_support_assignments(membership): the Support Assignments
--    a live membership may open now. Every read of a missionary asks it first.
-- 6. tenant_guard.read_field_support_people (field_accounts.view_assignments),
--    tenant_guard.save_field_support_person (field_accounts.manage_people) and
--    tenant_guard.read_own_support_accounts (field_accounts.view_own), with
--    their public wrappers. Giving and withdrawing access need a fresh staff
--    sign-in proof, as every change of what a person may do.
-- 7. authz.assignment_capabilities(uuid), replaced whole: finance staff hold
--    field_accounts.manage_people and missionaries field_accounts.view_own, as
--    packages/auth/capabilities/bundles.ts reads. The right opens the page and
--    the grant opens the account; both are needed.
--
-- Nobody takes part or has access until finance says so: nothing is
-- backfilled, and no existing row changes. No balance, notice, invitation or
-- login is made here.
--
-- Locks: the foreign keys take SHARE ROW EXCLUSIVE on public.tenants,
-- public.parties, authz.memberships and private.field_support_assignments
-- while the empty tables are created, and the trigger takes the same lock on
-- authz.memberships. lock_timeout = '5s' stops rather than queue behind
-- traffic.
--
-- Recovery. A second run stops at the first CREATE TABLE (42P07) and changes
-- nothing. This file has committed when this read-only check is true:
--   SELECT to_regclass('authz.assignment_support_grants') IS NOT NULL;
-- Down: rollback_20270357366652_al1137_people_and_access.sql, which refuses while
-- any of the three tables holds a row.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE private.field_support_participants (
  id UUID NOT NULL DEFAULT pg_catalog.gen_random_uuid() PRIMARY KEY,
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  support_assignment_id UUID NOT NULL,
  party_id UUID NOT NULL,
  starts_at TIMESTAMPTZ NOT NULL
    CONSTRAINT field_support_participants_starts_at_check CHECK (pg_catalog.isfinite(starts_at)),
  command_id UUID NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL,
  recorded_by UUID NOT NULL,
  recorded_by_assignment_id UUID NOT NULL,
  CONSTRAINT field_support_participants_scope_key
    UNIQUE (tenant_id, legal_entity_id, support_assignment_id, id),
  CONSTRAINT field_support_participants_command_key UNIQUE (tenant_id, command_id),
  CONSTRAINT field_support_participants_support_assignment_same_scope_fk
    FOREIGN KEY (tenant_id, legal_entity_id, support_assignment_id)
    REFERENCES private.field_support_assignments (tenant_id, legal_entity_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT field_support_participants_party_same_tenant_fk
    FOREIGN KEY (tenant_id, party_id)
    REFERENCES public.parties (tenant_id, id) ON DELETE RESTRICT
);

ALTER TABLE private.field_support_participants OWNER TO postgres;
ALTER TABLE private.field_support_participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.field_support_participants FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.field_support_participants
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.field_support_participants TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.field_support_participants
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER field_support_participants_no_mutate
  BEFORE UPDATE OR DELETE ON private.field_support_participants
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.field_support_participants
  ENABLE ALWAYS TRIGGER field_support_participants_no_mutate;

CREATE TRIGGER field_support_participants_no_truncate
  BEFORE TRUNCATE ON private.field_support_participants
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.field_support_participants
  ENABLE ALWAYS TRIGGER field_support_participants_no_truncate;

CREATE TRIGGER import_person_touch_party_id
  AFTER INSERT OR DELETE OR UPDATE OF party_id ON private.field_support_participants
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('party', 'party_id', 'refuse');

COMMENT ON TABLE private.field_support_participants IS
  'That one Party is associated with one Support Assignment, from starts_at on. It gives no access, responsibility, notice or money (AL-1137).';

CREATE INDEX field_support_participants_support_party_idx
  ON private.field_support_participants (tenant_id, support_assignment_id, party_id);
CREATE INDEX field_support_participants_party_idx
  ON private.field_support_participants (tenant_id, party_id);

CREATE TABLE private.field_support_participant_ends (
  participant_id UUID NOT NULL,
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  support_assignment_id UUID NOT NULL,
  ends_at TIMESTAMPTZ NOT NULL
    CONSTRAINT field_support_participant_ends_ends_at_check CHECK (pg_catalog.isfinite(ends_at)),
  reason TEXT NOT NULL
    CONSTRAINT field_support_participant_ends_reason_check
    CHECK (reason IN ('no_longer_takes_part', 'recorded_in_error')),
  command_id UUID NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL,
  recorded_by UUID NOT NULL,
  recorded_by_assignment_id UUID NOT NULL,
  PRIMARY KEY (tenant_id, command_id),
  CONSTRAINT field_support_participant_ends_participant_same_scope_fk
    FOREIGN KEY (tenant_id, legal_entity_id, support_assignment_id, participant_id)
    REFERENCES private.field_support_participants (tenant_id, legal_entity_id, support_assignment_id, id)
    ON DELETE RESTRICT
);

ALTER TABLE private.field_support_participant_ends OWNER TO postgres;
ALTER TABLE private.field_support_participant_ends ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.field_support_participant_ends FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.field_support_participant_ends
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.field_support_participant_ends TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.field_support_participant_ends
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER field_support_participant_ends_no_mutate
  BEFORE UPDATE OR DELETE ON private.field_support_participant_ends
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.field_support_participant_ends
  ENABLE ALWAYS TRIGGER field_support_participant_ends_no_mutate;

CREATE TRIGGER field_support_participant_ends_no_truncate
  BEFORE TRUNCATE ON private.field_support_participant_ends
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.field_support_participant_ends
  ENABLE ALWAYS TRIGGER field_support_participant_ends_no_truncate;

COMMENT ON TABLE private.field_support_participant_ends IS
  'When one association with a Support Assignment ends. A later row can move an end that lies ahead to an earlier time: private.field_support_effective_end says which one counts (AL-1137).';

CREATE INDEX field_support_participant_ends_participant_idx
  ON private.field_support_participant_ends (participant_id, ends_at);

CREATE FUNCTION private.field_support_effective_end(p_participant_id UUID)
RETURNS TABLE (ends_at TIMESTAMPTZ, reason TEXT)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT e.ends_at, e.reason
    FROM private.field_support_participant_ends AS e
   WHERE e.participant_id = p_participant_id
   ORDER BY e.ends_at, e.recorded_at DESC, e.command_id
   LIMIT 1;
$$;

ALTER FUNCTION private.field_support_effective_end(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_support_effective_end(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.field_support_effective_end(UUID) TO tenant_guard;

COMMENT ON FUNCTION private.field_support_effective_end(UUID) IS
  'The one end that counts for an association: the earliest, and of two at the same time the one recorded last. No row means it has no end (AL-1137).';

CREATE FUNCTION private.check_field_support_intervals()
RETURNS TRIGGER
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_party_id UUID;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'field_accounts:' || NEW.tenant_id::TEXT || ':' || NEW.legal_entity_id::TEXT, 0)
  );

  IF TG_TABLE_NAME = 'field_support_participants' THEN
    v_party_id := NEW.party_id;
  ELSE
    SELECT p.party_id
      INTO v_party_id
      FROM private.field_support_participants AS p
     WHERE p.tenant_id = NEW.tenant_id
       AND p.id = NEW.participant_id
       AND p.starts_at <= NEW.ends_at;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'field_support_participant_end_before_start'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1
      FROM private.field_support_participants AS a
      LEFT JOIN LATERAL private.field_support_effective_end(a.id) AS a_end ON TRUE
      JOIN private.field_support_participants AS b
        ON b.tenant_id = a.tenant_id
       AND b.support_assignment_id = a.support_assignment_id
       AND b.party_id = a.party_id
       AND b.id > a.id
      LEFT JOIN LATERAL private.field_support_effective_end(b.id) AS b_end ON TRUE
     WHERE a.tenant_id = NEW.tenant_id
       AND a.support_assignment_id = NEW.support_assignment_id
       AND a.party_id = v_party_id
       AND pg_catalog.tstzrange(a.starts_at, a_end.ends_at)
           && pg_catalog.tstzrange(b.starts_at, b_end.ends_at)
  ) THEN
    RAISE EXCEPTION 'field_support_participant_overlap'
      USING ERRCODE = '23P01';
  END IF;

  RETURN NULL;
END;
$$;

ALTER FUNCTION private.check_field_support_intervals() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.check_field_support_intervals()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE CONSTRAINT TRIGGER field_support_participants_intervals
  AFTER INSERT ON private.field_support_participants
  DEFERRABLE INITIALLY IMMEDIATE
  FOR EACH ROW
  EXECUTE FUNCTION private.check_field_support_intervals();
ALTER TABLE private.field_support_participants
  ENABLE ALWAYS TRIGGER field_support_participants_intervals;

CREATE CONSTRAINT TRIGGER field_support_participant_ends_intervals
  AFTER INSERT ON private.field_support_participant_ends
  DEFERRABLE INITIALLY IMMEDIATE
  FOR EACH ROW
  EXECUTE FUNCTION private.check_field_support_intervals();
ALTER TABLE private.field_support_participant_ends
  ENABLE ALWAYS TRIGGER field_support_participant_ends_intervals;

CREATE TABLE authz.assignment_support_grants (
  id UUID NOT NULL DEFAULT pg_catalog.gen_random_uuid() PRIMARY KEY,
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  membership_id UUID NOT NULL,
  legal_entity_id UUID NOT NULL,
  support_assignment_id UUID NOT NULL,
  grant_version UUID NOT NULL DEFAULT pg_catalog.gen_random_uuid(),
  granted_at TIMESTAMPTZ NOT NULL,
  granted_by UUID NOT NULL,
  withdrawn_at TIMESTAMPTZ,
  withdrawn_by UUID,
  CONSTRAINT assignment_support_grants_withdrawn_check
    CHECK (withdrawn_at IS NOT NULL OR withdrawn_by IS NULL),
  CONSTRAINT assignment_support_grants_once_key
    UNIQUE (tenant_id, membership_id, support_assignment_id),
  CONSTRAINT assignment_support_grants_same_tenant_membership_fk
    FOREIGN KEY (tenant_id, membership_id)
    REFERENCES authz.memberships (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT assignment_support_grants_support_assignment_same_scope_fk
    FOREIGN KEY (tenant_id, legal_entity_id, support_assignment_id)
    REFERENCES private.field_support_assignments (tenant_id, legal_entity_id, id)
    ON DELETE RESTRICT
);

ALTER TABLE authz.assignment_support_grants OWNER TO postgres;
ALTER TABLE authz.assignment_support_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE authz.assignment_support_grants FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE authz.assignment_support_grants
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT ON TABLE authz.assignment_support_grants TO tenant_guard;
GRANT INSERT (
  tenant_id, membership_id, legal_entity_id, support_assignment_id, granted_at, granted_by
) ON TABLE authz.assignment_support_grants TO tenant_guard;
GRANT UPDATE (grant_version, granted_at, granted_by, withdrawn_at, withdrawn_by)
  ON TABLE authz.assignment_support_grants TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON authz.assignment_support_grants
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

COMMENT ON TABLE authz.assignment_support_grants IS
  'That one membership may open one Support Assignment in the missionary workspace. It says nothing about who takes part, and a row gives no capability (AL-1137).';

CREATE INDEX assignment_support_grants_support_assignment_idx
  ON authz.assignment_support_grants (tenant_id, support_assignment_id);

CREATE FUNCTION private.withdraw_support_access_with_membership()
RETURNS TRIGGER
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  WITH withdrawn AS (
    UPDATE authz.assignment_support_grants AS g
       SET withdrawn_at = pg_catalog.clock_timestamp(),
           withdrawn_by = auth.uid()
     WHERE g.tenant_id = OLD.tenant_id
       AND g.membership_id = OLD.id
       AND g.withdrawn_at IS NULL
    RETURNING g.tenant_id, g.legal_entity_id, g.support_assignment_id, g.membership_id
  )
  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  SELECT w.tenant_id, auth.uid(), 'field_support_access_withdrawn',
         'field_support_assignment', w.support_assignment_id::TEXT,
         pg_catalog.jsonb_build_object(
           'legal_entity_id', w.legal_entity_id,
           'membership_id', w.membership_id,
           'cause', 'membership_ended'
         )
    FROM withdrawn AS w;

  RETURN NULL;
END;
$$;

ALTER FUNCTION private.withdraw_support_access_with_membership() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.withdraw_support_access_with_membership()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER authz_memberships_withdraw_support_access
  AFTER UPDATE ON authz.memberships
  FOR EACH ROW
  WHEN (
    OLD.is_active
    AND (NOT NEW.is_active OR NEW.role <> OLD.role OR NEW.user_id <> OLD.user_id)
  )
  EXECUTE FUNCTION private.withdraw_support_access_with_membership();

CREATE FUNCTION authz.assignment_support_assignments(p_membership_id UUID)
RETURNS UUID[]
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT COALESCE(
           pg_catalog.array_agg(g.support_assignment_id ORDER BY g.support_assignment_id),
           ARRAY[]::UUID[]
         )
    FROM authz.memberships AS m
    JOIN authz.assignment_support_grants AS g
      ON g.tenant_id = m.tenant_id
     AND g.membership_id = m.id
   WHERE m.id = p_membership_id
     AND m.is_active
     AND m.revoked_at IS NULL
     AND g.withdrawn_at IS NULL;
$$;

ALTER FUNCTION authz.assignment_support_assignments(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION authz.assignment_support_assignments(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION authz.assignment_support_assignments(UUID) TO tenant_guard;

COMMENT ON FUNCTION authz.assignment_support_assignments(UUID) IS
  'The Support Assignments one live membership may open now. Empty means none (AL-1137).';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.read_field_support_people(
  p_tenant_id UUID,
  p_support_id UUID,
  p_before UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_before_at TIMESTAMPTZ;
  v_people JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'field_accounts.view_assignments');

  IF NOT EXISTS (
    SELECT 1
      FROM private.field_support_assignments AS s
     WHERE s.tenant_id = v_ctx.tenant_id
       AND s.id = p_support_id
       AND s.legal_entity_id = ANY (authz.assignment_legal_entities(v_ctx.assignment_id))
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  WITH fact AS (
    SELECT p.party_id AS subject_id, p.party_id, p.recorded_at AS since
      FROM private.field_support_participants AS p
     WHERE p.tenant_id = v_ctx.tenant_id
       AND p.support_assignment_id = p_support_id
    UNION ALL
    SELECT COALESCE(al.party_id, g.membership_id), al.party_id, g.granted_at
      FROM authz.assignment_support_grants AS g
      JOIN authz.memberships AS m
        ON m.tenant_id = g.tenant_id
       AND m.id = g.membership_id
      LEFT JOIN public.account_links AS al
        ON al.tenant_id = m.tenant_id
       AND al.user_id = m.user_id
     WHERE g.tenant_id = v_ctx.tenant_id
       AND g.support_assignment_id = p_support_id
       AND g.withdrawn_at IS NULL
  ),
  person AS (
    SELECT f.subject_id, f.party_id, pg_catalog.min(f.since) AS since
      FROM fact AS f
     GROUP BY f.subject_id, f.party_id
  ),
  page AS (
    SELECT person.*
      FROM person
     WHERE p_before IS NULL
        OR (person.since, person.subject_id) < (
          SELECT b.since, b.subject_id FROM person AS b WHERE b.subject_id = p_before
        )
     ORDER BY person.since DESC, person.subject_id DESC
     LIMIT 51
  )
  SELECT (SELECT person.since FROM person WHERE person.subject_id = p_before),
         COALESCE(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'subject_id', page.subject_id,
               'worker_id', worker.id,
               'name', CASE
                 WHEN pa.security_level IN ('standard', 'sensitive')
                   THEN COALESCE(NULLIF(pg_catalog.btrim(pa.display_name), ''), 'Name not set')
                 ELSE COALESCE(NULLIF(pg_catalog.btrim(pa.public_alias), ''), 'Name withheld')
               END,
               'associations', (
                 SELECT COALESCE(
                          pg_catalog.jsonb_agg(
                            pg_catalog.jsonb_build_object(
                              'participant_id', p.id,
                              'starts_at', p.starts_at,
                              'ends_at', e.ends_at,
                              'reason', e.reason
                            )
                            ORDER BY p.starts_at DESC, p.id
                          ),
                          '[]'::JSONB
                        )
                   FROM private.field_support_participants AS p
                   LEFT JOIN LATERAL private.field_support_effective_end(p.id) AS e ON TRUE
                  WHERE p.tenant_id = v_ctx.tenant_id
                    AND p.support_assignment_id = p_support_id
                    AND p.party_id = page.party_id
               ),
               'access', (
                 SELECT COALESCE(
                          pg_catalog.jsonb_agg(
                            pg_catalog.jsonb_build_object(
                              'membership_id', g.membership_id,
                              'grant_version', g.grant_version,
                              'granted_at', g.granted_at
                            )
                            ORDER BY g.granted_at DESC, g.membership_id
                          ),
                          '[]'::JSONB
                        )
                   FROM authz.assignment_support_grants AS g
                   JOIN authz.memberships AS m
                     ON m.tenant_id = g.tenant_id
                    AND m.id = g.membership_id
                   LEFT JOIN public.account_links AS al
                     ON al.tenant_id = m.tenant_id
                    AND al.user_id = m.user_id
                  WHERE g.tenant_id = v_ctx.tenant_id
                    AND g.support_assignment_id = p_support_id
                    AND g.withdrawn_at IS NULL
                    AND COALESCE(al.party_id, g.membership_id) = page.subject_id
               )
             )
             ORDER BY page.since DESC, page.subject_id DESC
           ),
           '[]'::JSONB
         )
    INTO v_before_at, v_people
    FROM page
    LEFT JOIN public.parties AS pa
      ON pa.tenant_id = v_ctx.tenant_id
     AND pa.id = page.party_id
    LEFT JOIN public.missionaries AS worker
      ON worker.tenant_id = v_ctx.tenant_id
     AND worker.party_id = page.party_id;

  IF p_before IS NOT NULL AND v_before_at IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'people', CASE
      WHEN pg_catalog.jsonb_array_length(v_people) > 50 THEN v_people - 50
      ELSE v_people
    END,
    'has_more', pg_catalog.jsonb_array_length(v_people) > 50,
    'observed_at', pg_catalog.statement_timestamp()
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_field_support_people(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_field_support_people(UUID, UUID, UUID)
  TO authenticated;

CREATE FUNCTION tenant_guard.save_field_support_person(
  p_tenant_id UUID,
  p_request JSONB,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_action TEXT;
  v_support_id UUID;
  v_associate BOOLEAN;
  v_give_access BOOLEAN;
  v_asked_at TIMESTAMPTZ;
  v_entity_id UUID;
  v_party_id UUID;
  v_digest JSONB;
  v_receipt RECORD;
  v_member RECORD;
  v_members INTEGER;
  v_membership_id UUID;
  v_blocked TEXT;
  v_participant RECORD;
  v_starts_at TIMESTAMPTZ;
  v_ends_at TIMESTAMPTZ;
  v_now TIMESTAMPTZ;
  v_details JSONB;
  v_association TEXT;
  v_access TEXT;
  v_answer JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'field_accounts.manage_people');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  v_action := CASE WHEN pg_catalog.jsonb_typeof(p_request) = 'object' THEN p_request ->> 'action' END;

  IF p_command_id IS NULL
     OR p_correlation_id IS NULL
     OR (CASE v_action
           WHEN 'add' THEN
             p_request ?& ARRAY['support_assignment_id', 'worker_id', 'associate', 'give_access']
             AND p_request - ARRAY['action', 'support_assignment_id', 'worker_id', 'associate', 'give_access', 'starts_at'] = '{}'
             AND pg_catalog.pg_input_is_valid(p_request ->> 'worker_id', 'uuid')
             AND pg_catalog.jsonb_typeof(p_request -> 'associate') = 'boolean'
             AND pg_catalog.jsonb_typeof(p_request -> 'give_access') = 'boolean'
             AND 'true'::JSONB IN (p_request -> 'associate', p_request -> 'give_access')
             AND (p_request ->> 'starts_at' IS NULL OR p_request -> 'associate' = 'true')
           WHEN 'end_association' THEN
             p_request ?& ARRAY['support_assignment_id', 'participant_id', 'reason']
             AND p_request - ARRAY['action', 'support_assignment_id', 'participant_id', 'reason', 'ends_at'] = '{}'
             AND pg_catalog.pg_input_is_valid(p_request ->> 'participant_id', 'uuid')
             AND p_request ->> 'reason' IN ('no_longer_takes_part', 'recorded_in_error')
           WHEN 'withdraw_access' THEN
             p_request ?& ARRAY['support_assignment_id', 'membership_id', 'grant_version']
             AND p_request - ARRAY['action', 'support_assignment_id', 'membership_id', 'grant_version'] = '{}'
             AND pg_catalog.pg_input_is_valid(p_request ->> 'membership_id', 'uuid')
             AND pg_catalog.pg_input_is_valid(p_request ->> 'grant_version', 'uuid')
         END) IS NOT TRUE
     OR pg_catalog.pg_input_is_valid(p_request ->> 'support_assignment_id', 'uuid') IS NOT TRUE
     OR pg_catalog.pg_input_is_valid(p_request ->> 'starts_at', 'timestamptz') IS FALSE
     OR pg_catalog.pg_input_is_valid(p_request ->> 'ends_at', 'timestamptz') IS FALSE THEN
    RAISE EXCEPTION 'field_support_person_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_support_id := (p_request ->> 'support_assignment_id')::UUID;
  v_asked_at := COALESCE(p_request ->> 'starts_at', p_request ->> 'ends_at')::TIMESTAMPTZ;

  IF pg_catalog.isfinite(v_asked_at) IS FALSE THEN
    RAISE EXCEPTION 'field_support_person_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_associate := v_action = 'add' AND (p_request ->> 'associate')::BOOLEAN;
  v_give_access := v_action = 'add' AND (p_request ->> 'give_access')::BOOLEAN;
  v_members := 0;
  v_association := 'unchanged';
  v_access := 'unchanged';

  IF v_give_access OR v_action = 'withdraw_access' THEN
    PERFORM private.require_fresh_staff_proof(v_ctx.tenant_id, v_ctx.actor_id);
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'field_accounts.manage_people');

  SELECT s.legal_entity_id
    INTO v_entity_id
    FROM private.field_support_assignments AS s
   WHERE s.tenant_id = v_ctx.tenant_id
     AND s.id = v_support_id;

  IF (v_entity_id = ANY (authz.assignment_legal_entities(v_ctx.assignment_id))) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  IF v_action = 'add' THEN
    SELECT w.party_id
      INTO v_party_id
      FROM public.missionaries AS w
     WHERE w.tenant_id = v_ctx.tenant_id
       AND w.id = (p_request ->> 'worker_id')::UUID;
  END IF;

  IF v_give_access THEN
    FOR v_member IN
      SELECT m.id
        FROM authz.memberships AS m
        JOIN public.account_links AS al
          ON al.tenant_id = m.tenant_id
         AND al.user_id = m.user_id
       WHERE al.tenant_id = v_ctx.tenant_id
         AND al.party_id = v_party_id
         AND m.role = 'missionary'
         AND m.is_active
         AND m.revoked_at IS NULL
       ORDER BY m.id
         FOR SHARE OF m
    LOOP
      v_members := v_members + 1;
      v_membership_id := v_member.id;
    END LOOP;

    v_blocked := CASE
      WHEN EXISTS (
        SELECT 1
          FROM public.account_links AS own
         WHERE own.tenant_id = v_ctx.tenant_id
           AND own.user_id = v_ctx.actor_id
           AND own.party_id = v_party_id
      ) THEN 'own_access'
      WHEN v_members = 0 THEN 'no_login'
      WHEN v_members > 1 THEN 'several_logins'
    END;
  ELSIF v_action = 'withdraw_access' THEN
    PERFORM 1
       FROM authz.memberships AS m
      WHERE m.tenant_id = v_ctx.tenant_id
        AND m.id = (p_request ->> 'membership_id')::UUID
        FOR SHARE;
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'field_accounts:' || v_ctx.tenant_id::TEXT || ':' || COALESCE(v_entity_id::TEXT, ''), 0)
  );

  IF (v_entity_id = ANY (authz.assignment_legal_entities(v_ctx.assignment_id))) IS NOT TRUE
     OR (v_action = 'add' AND v_party_id IS NULL) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'field_accounts_command:' || v_ctx.tenant_id::TEXT || ':' || p_command_id::TEXT, 0)
  );

  v_digest := pg_catalog.jsonb_build_object(
    'sha256',
    pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(p_request::TEXT, 'UTF8')), 'hex')
  );

  SELECT log.actor_user_id, log.action, log.command_payload, log.result_summary
    INTO v_receipt
    FROM public.crm_command_logs AS log
   WHERE log.tenant_id = v_ctx.tenant_id
     AND log.idempotency_key = p_command_id::TEXT;

  IF FOUND THEN
    IF v_receipt.actor_user_id IS DISTINCT FROM v_ctx.actor_id
       OR v_receipt.action IS DISTINCT FROM 'field_accounts.people.' || v_action
       OR v_receipt.command_payload IS DISTINCT FROM v_digest THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'semantic_conflict', 'reason', 'command_reused');
    END IF;

    IF v_receipt.result_summary ->> 'outcome' = 'blocked' THEN
      RETURN v_receipt.result_summary;
    END IF;

    RETURN v_receipt.result_summary || '{"outcome": "exact_replay"}';
  END IF;

  v_now := pg_catalog.clock_timestamp();
  v_details := pg_catalog.jsonb_build_object(
    'assignment_id', v_ctx.assignment_id,
    'legal_entity_id', v_entity_id,
    'command_id', p_command_id,
    'correlation_id', p_correlation_id
  );

  IF v_asked_at < v_now THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'invalid');
  END IF;

  IF v_associate THEN
    v_starts_at := COALESCE(v_asked_at, v_now);

    IF EXISTS (
      SELECT 1
        FROM private.field_support_participants AS p
        LEFT JOIN LATERAL private.field_support_effective_end(p.id) AS e ON TRUE
       WHERE p.tenant_id = v_ctx.tenant_id
         AND p.support_assignment_id = v_support_id
         AND p.party_id = v_party_id
         AND pg_catalog.tstzrange(p.starts_at, e.ends_at)
             && pg_catalog.tstzrange(v_starts_at, NULL)
    ) THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'semantic_conflict', 'reason', 'already_associated');
    END IF;

    INSERT INTO private.field_support_participants (
      tenant_id, legal_entity_id, support_assignment_id, party_id, starts_at,
      command_id, recorded_at, recorded_by, recorded_by_assignment_id
    )
    VALUES (
      v_ctx.tenant_id, v_entity_id, v_support_id, v_party_id, v_starts_at,
      p_command_id, v_now, v_ctx.actor_id, v_ctx.assignment_id
    )
    RETURNING id INTO v_participant;
    v_association := 'started';

    INSERT INTO public.audit_logs (
      tenant_id, user_id, action, resource_type, resource_id, details
    )
    VALUES (
      v_ctx.tenant_id, v_ctx.actor_id, 'field_support_participant_added',
      'field_support_assignment', v_support_id::TEXT,
      v_details || pg_catalog.jsonb_build_object(
        'party_id', v_party_id, 'participant_id', v_participant.id, 'starts_at', v_starts_at)
    );
  END IF;

  IF v_action = 'end_association' THEN
    SELECT p.id, p.party_id, p.starts_at, e.ends_at
      INTO v_participant
      FROM private.field_support_participants AS p
      LEFT JOIN LATERAL private.field_support_effective_end(p.id) AS e ON TRUE
     WHERE p.tenant_id = v_ctx.tenant_id
       AND p.support_assignment_id = v_support_id
       AND p.id = (p_request ->> 'participant_id')::UUID;

    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
    ELSIF v_asked_at < v_participant.starts_at THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'invalid');
    END IF;

    v_ends_at := COALESCE(v_asked_at, GREATEST(v_now, v_participant.starts_at));

    IF v_participant.ends_at <= v_ends_at THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'semantic_conflict', 'reason', 'already_ended');
    END IF;

    INSERT INTO private.field_support_participant_ends (
      participant_id, tenant_id, legal_entity_id, support_assignment_id, ends_at, reason,
      command_id, recorded_at, recorded_by, recorded_by_assignment_id
    )
    VALUES (
      v_participant.id, v_ctx.tenant_id, v_entity_id, v_support_id, v_ends_at, p_request ->> 'reason',
      p_command_id, v_now, v_ctx.actor_id, v_ctx.assignment_id
    );
    v_association := 'ended';

    INSERT INTO public.audit_logs (
      tenant_id, user_id, action, resource_type, resource_id, details
    )
    VALUES (
      v_ctx.tenant_id, v_ctx.actor_id, 'field_support_participant_ended',
      'field_support_assignment', v_support_id::TEXT,
      v_details || pg_catalog.jsonb_build_object(
        'party_id', v_participant.party_id, 'participant_id', v_participant.id,
        'ends_at', v_ends_at, 'reason', p_request ->> 'reason')
    );
  END IF;

  IF v_give_access AND v_blocked IS NOT NULL THEN
    v_access := 'blocked';
  ELSIF v_give_access THEN
    INSERT INTO authz.assignment_support_grants AS g (
      tenant_id, membership_id, legal_entity_id, support_assignment_id, granted_at, granted_by
    )
    VALUES (
      v_ctx.tenant_id, v_membership_id, v_entity_id, v_support_id, v_now, v_ctx.actor_id
    )
    ON CONFLICT (tenant_id, membership_id, support_assignment_id) DO UPDATE
      SET grant_version = EXCLUDED.grant_version,
          granted_at = EXCLUDED.granted_at,
          granted_by = EXCLUDED.granted_by,
          withdrawn_at = NULL,
          withdrawn_by = NULL
      WHERE g.withdrawn_at IS NOT NULL;

    IF FOUND THEN
      v_access := 'given';
    END IF;
  ELSIF v_action = 'withdraw_access' THEN
    v_membership_id := (p_request ->> 'membership_id')::UUID;

    PERFORM 1
      FROM authz.assignment_support_grants AS g
     WHERE g.tenant_id = v_ctx.tenant_id
       AND g.support_assignment_id = v_support_id
       AND g.membership_id = v_membership_id;

    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
    END IF;

    UPDATE authz.assignment_support_grants AS g
       SET withdrawn_at = v_now,
           withdrawn_by = v_ctx.actor_id
     WHERE g.tenant_id = v_ctx.tenant_id
       AND g.support_assignment_id = v_support_id
       AND g.membership_id = v_membership_id
       AND g.grant_version = (p_request ->> 'grant_version')::UUID
       AND g.withdrawn_at IS NULL;

    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'semantic_conflict', 'reason', 'grant_changed');
    END IF;
    v_access := 'withdrawn';
  END IF;

  IF v_access IN ('given', 'withdrawn') THEN
    INSERT INTO public.audit_logs (
      tenant_id, user_id, action, resource_type, resource_id, details
    )
    VALUES (
      v_ctx.tenant_id, v_ctx.actor_id,
      CASE v_access WHEN 'given' THEN 'field_support_access_given' ELSE 'field_support_access_withdrawn' END,
      'field_support_assignment', v_support_id::TEXT,
      v_details || pg_catalog.jsonb_build_object('membership_id', v_membership_id)
    );
  END IF;

  IF v_access = 'blocked' AND NOT v_associate THEN
    v_answer := pg_catalog.jsonb_build_object('outcome', 'blocked', 'reason', v_blocked);
  ELSE
    v_answer := pg_catalog.jsonb_build_object(
      'outcome', 'applied',
      'association', v_association,
      'access', v_access,
      'access_problem', CASE WHEN v_access = 'blocked' THEN v_blocked END
    );
  END IF;

  INSERT INTO public.crm_command_logs (
    tenant_id, actor_user_id, actor_profile_id, request_id, action, resource_type,
    resource_id, idempotency_key, status, command_payload, result_summary
  )
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id, private.caller_profile_id(), p_correlation_id::TEXT,
    'field_accounts.people.' || v_action, 'field_support_assignment',
    v_support_id::TEXT, p_command_id::TEXT,
    CASE WHEN v_answer ->> 'outcome' = 'blocked' THEN 'failed' ELSE 'succeeded' END,
    v_digest, v_answer
  );

  RETURN v_answer;
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.save_field_support_person(UUID, JSONB, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.save_field_support_person(UUID, JSONB, UUID, UUID)
  TO authenticated;

CREATE FUNCTION tenant_guard.read_own_support_accounts(p_tenant_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_allowed UUID[];
  v_accounts JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'field_accounts.view_own');
  v_allowed := authz.assignment_support_assignments(v_ctx.assignment_id);

  -- Only one authorized account can be shown until safe assignment labels exist.
  SELECT pg_catalog.jsonb_agg(visible.account)
    INTO v_accounts
    FROM (
      SELECT pg_catalog.jsonb_build_object(
               'field_account_id', a.id,
               'legal_entity_name', COALESCE(NULLIF(pg_catalog.btrim(le.legal_name), ''), le.name),
               'currency', a.currency,
               'status', 'not_started'
             ) AS account
        FROM private.field_accounts AS a
        JOIN public.legal_entities AS le
          ON le.tenant_id = a.tenant_id
         AND le.id = a.legal_entity_id
       WHERE a.tenant_id = v_ctx.tenant_id
         AND a.support_assignment_id = ANY (v_allowed)
       LIMIT 2
    ) AS visible;

  IF v_accounts IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  ELSIF pg_catalog.jsonb_array_length(v_accounts) > 1 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'multiple');
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'accounts', v_accounts,
    'observed_at', pg_catalog.statement_timestamp()
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_own_support_accounts(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_own_support_accounts(UUID)
  TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.read_field_support_people(
  p_tenant_id UUID,
  p_support_id UUID,
  p_before UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_field_support_people(p_tenant_id, p_support_id, p_before);
$$;

ALTER FUNCTION public.read_field_support_people(UUID, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_field_support_people(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_field_support_people(UUID, UUID, UUID)
  TO authenticated;

CREATE FUNCTION public.save_field_support_person(
  p_tenant_id UUID,
  p_request JSONB,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.save_field_support_person(p_tenant_id, p_request, p_command_id, p_correlation_id);
$$;

ALTER FUNCTION public.save_field_support_person(UUID, JSONB, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.save_field_support_person(UUID, JSONB, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_field_support_person(UUID, JSONB, UUID, UUID)
  TO authenticated;

CREATE FUNCTION public.read_own_support_accounts(p_tenant_id UUID)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_own_support_accounts(p_tenant_id);
$$;

ALTER FUNCTION public.read_own_support_accounts(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_own_support_accounts(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_own_support_accounts(UUID)
  TO authenticated;

CREATE OR REPLACE FUNCTION authz.assignment_capabilities(p_assignment_id uuid)
 RETURNS text[]
 LANGUAGE sql
 STABLE
 PARALLEL SAFE
 SECURITY INVOKER
 SET search_path TO ''
AS $function$
  WITH assignment AS (
    SELECT m.role, m.staff_role, m.is_tenant_admin
      FROM authz.memberships AS m
     WHERE m.id = p_assignment_id
       AND m.is_active
       AND m.revoked_at IS NULL
  ),
  subject (key) AS (
    SELECT CASE a.role
             WHEN 'staff' THEN 'staff:' || a.staff_role::TEXT
             ELSE 'member:' || a.role::TEXT
           END
      FROM assignment AS a
    UNION ALL
    SELECT 'tenant_admin'
      FROM assignment AS a
     WHERE a.is_tenant_admin
  ),
  -- ROLE_DEFAULT_BUNDLES. member:donor holds no bundle; member:missionary holds missionary_partners and missionary_support.
  subject_bundle (subject, bundle) AS (
    VALUES
      ('staff:finance', 'staff_base'),
      ('staff:finance', 'staff_finance'),
      ('staff:mobilizer', 'staff_base'),
      ('staff:mobilizer', 'staff_mobilizer'),
      ('staff:development', 'staff_base'),
      ('staff:development', 'staff_development'),
      ('staff:hr', 'staff_base'),
      ('staff:hr', 'staff_hr'),
      ('staff:member_care', 'staff_base'),
      ('staff:member_care', 'staff_member_care'),
      ('tenant_admin', 'staff_base'),
      ('tenant_admin', 'contribution_admin'),
      ('tenant_admin', 'permissions_proposer'),
      ('tenant_admin', 'tenant_administration'),
      ('member:missionary', 'missionary_partners'),
      ('member:missionary', 'missionary_support')
  ),
  -- CAPABILITY_BUNDLES, for the bundles a subject holds.
  bundle_capability (bundle, capability) AS (
    VALUES
      ('staff_base', 'admin.dashboard.access'),
      ('staff_base', 'admin.crm.manage'),
      ('staff_base', 'admin.gifts.manage'),
      ('staff_base', 'admin.reports.view'),

      ('staff_finance', 'web_studio.edit'),
      ('staff_finance', 'updates.review'),
      ('staff_finance', 'contributions.view_detail'),
      ('staff_finance', 'contributions.request_corrections'),
      ('staff_finance', 'contributions.manage_table_preferences'),
      ('staff_finance', 'contributions.apply_corrections'),
      ('staff_finance', 'contributions.manage_receipts'),
      ('staff_finance', 'accounting.view'),
      ('staff_finance', 'accounting.manage_setup'),
      ('staff_finance', 'accounting.confirm_policy'),
      ('staff_finance', 'accounting.adjust_closed_periods'),
      ('staff_finance', 'accounting.release'),
      ('staff_finance', 'field_accounts.view'),
      ('staff_finance', 'field_accounts.view_assignments'),
      ('staff_finance', 'field_accounts.manage_assignments'),
      ('staff_finance', 'field_accounts.manage_people'),

      ('staff_mobilizer', 'web_studio.edit'),
      ('staff_mobilizer', 'updates.review'),
      ('staff_mobilizer', 'contributions.view_detail'),
      ('staff_mobilizer', 'contributions.request_corrections'),
      ('staff_mobilizer', 'contributions.manage_table_preferences'),

      ('staff_development', 'web_studio.edit'),
      ('staff_development', 'updates.review'),
      ('staff_development', 'contributions.view_detail'),
      ('staff_development', 'contributions.request_corrections'),
      ('staff_development', 'contributions.manage_table_preferences'),
      ('staff_development', 'web_studio.publish'),

      ('staff_hr', 'web_studio.edit'),
      ('staff_hr', 'updates.review'),
      ('staff_hr', 'contributions.view_detail'),
      ('staff_hr', 'contributions.request_corrections'),
      ('staff_hr', 'contributions.manage_table_preferences'),

      ('staff_member_care', 'web_studio.edit'),
      ('staff_member_care', 'updates.review'),
      ('staff_member_care', 'contributions.view_detail'),
      ('staff_member_care', 'contributions.request_corrections'),
      ('staff_member_care', 'contributions.manage_table_preferences'),
      ('staff_member_care', 'care.access'),

      ('contribution_admin', 'contributions.view_detail'),
      ('contribution_admin', 'contributions.request_corrections'),
      ('contribution_admin', 'contributions.manage_table_preferences'),
      ('contribution_admin', 'contributions.apply_corrections'),
      ('contribution_admin', 'contributions.manage_receipts'),
      ('contribution_admin', 'contributions.approve_corrections'),
      ('contribution_admin', 'contributions.run_refunds'),
      ('contribution_admin', 'contributions.use_provider_actions'),
      ('contribution_admin', 'contributions.manage_settings'),
      ('contribution_admin', 'crm.gift_history.manage_view_defaults'),

      ('permissions_proposer', 'permissions.view'),
      ('permissions_proposer', 'permissions.propose_widening'),

      ('tenant_administration', 'people.manage_members'),
      ('tenant_administration', 'people.erase'),
      ('tenant_administration', 'sites.manage'),
      ('tenant_administration', 'payments.manage_account'),
      ('tenant_administration', 'web_studio.publish'),
      ('tenant_administration', 'safety.restrict_publication'),
      ('tenant_administration', 'imports.commit'),
      ('tenant_administration', 'accounting.view'),
      ('tenant_administration', 'accounting.manage_setup'),
      ('tenant_administration', 'accounting.confirm_policy'),
      ('tenant_administration', 'accounting.adjust_closed_periods'),
      ('tenant_administration', 'accounting.open_closed_periods'),
      ('tenant_administration', 'accounting.release'),
      ('tenant_administration', 'workspace_guide.manage'),
      ('tenant_administration', 'workspace_resources.manage'),
      ('tenant_administration', 'field_accounts.view'),
      ('tenant_administration', 'field_accounts.view_assignments'),
      ('tenant_administration', 'field_accounts.manage_assignments'),

      ('missionary_partners', 'partners.add'),

      ('missionary_support', 'field_accounts.view_own')
  )
  SELECT COALESCE(
           pg_catalog.array_agg(DISTINCT bc.capability COLLATE "C" ORDER BY bc.capability COLLATE "C"),
           ARRAY[]::TEXT[]
         )
    FROM subject AS s
    JOIN subject_bundle AS sb ON sb.subject = s.key
    JOIN bundle_capability AS bc ON bc.bundle = sb.bundle;
$function$;

COMMENT ON FUNCTION authz.assignment_capabilities(uuid) IS
  'The capabilities one live membership row holds: its sub-role or member bundle '
  'and, with the flag, the tenant-administrator grant. Mirrors '
  'packages/auth/capabilities/bundles.ts (AL-2675; AL-2678 adds the missionary''s '
  'partners.add; AL-2910 leaves eve.manage with no holder; AL-2681 retires '
  'contributions.retry_crm_post; AL-1041 adds accounting.view and '
  'accounting.manage_setup to finance staff and tenant administrators, and '
  'AL-1052 adds accounting.confirm_policy to the same two; AL-2147 '
  'adds workspace_guide.manage to tenant administrators, AL-1134 adds '
  'field_accounts.view to finance staff and tenant administrators, AL-1136 adds '
  'field_accounts.view_assignments and field_accounts.manage_assignments to the '
  'same two, AL-2145 adds workspace_resources.manage to tenant administrators, '
  'AL-3702 adds accounting.adjust_closed_periods to finance staff and '
  'tenant administrators and accounting.open_closed_periods to tenant '
  'administrators, AL-1063 adds accounting.release to finance staff and '
  'tenant administrators, and AL-1137 adds field_accounts.manage_people to '
  'finance staff and field_accounts.view_own to missionaries).';

ALTER FUNCTION authz.assignment_capabilities(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION authz.assignment_capabilities(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION authz.assignment_capabilities(uuid) TO tenant_guard;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
