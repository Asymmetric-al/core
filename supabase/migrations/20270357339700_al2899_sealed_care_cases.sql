-- AL-2899 (criterion 2): sealed Member Care cases with named participants,
-- and emergency access to them.
--
-- The accepted rule: openspec/contracts/platform-boundaries.md, "Member Care
-- Confidentiality And Support Hub Sealed Handoff". Inside a sealed case, notes
-- are readable by its named participants only; the one exception is emergency
-- access that ends by itself, needs a reason, is told at once and is reviewed.
-- For everyone else the answers are those of a worker without a case.
--
-- 1. Six private tables. They hold no privilege for authenticated, anon or
--    service_role, and force row security with the one tenant_guard policy.
--    member_care_activities stays the shared record of the care team and
--    member_care_private_notes each carer's own notebook: neither changes, and
--    nothing here feeds them, the /care numbers, or public.audit_logs.
-- 2. Every read and command is a tenant_guard function for a signed-in person
--    whose selected assignment holds care.access, with a public wrapper.
--    Being on a case counts only while the person holds live Member Care
--    access, and never when their login is linked to the worker's record.
-- 3. Lock order, as in 20261124010100: the tenant, memberships, the worker, the
--    case, then the emergency rows. A command and a read decide whether the
--    caller may know the case before they wait for it, and again after.
-- 4. Emergency access covers the worker's cases that exist when it starts, for
--    24 hours (Phase 10 A7), and needs a fresh staff proof.
-- 5. private.import_person_touch on both tables that name a worker, as on every
--    other table that does.
--
-- Down: rollback_20270357339700_al2899_sealed_care_cases.sql, which refuses
-- while a case or a use of emergency access is on record.
--
-- Recovery. The file is one transaction and is not written to run twice: a run
-- lost between its COMMIT and its ledger row stops on the next run at its first
-- CREATE TABLE (private.sealed_care_cases, 42P07) and changes nothing. This file
-- has committed when this read-only check is true:
-- Check begins
-- SELECT pg_catalog.to_regprocedure('public.review_sealed_care_emergency(uuid,text,boolean)') IS NOT NULL AS committed;
-- Check ends
-- Then follow the steps of docs/ops/release-job.md, "If the migration
-- committed but its ledger row is missing", with this check and this file's
-- version, 20270357339700, in place of the section's own.
--

BEGIN;
SET LOCAL lock_timeout = '5s';

-- 1. Tables.

CREATE TABLE private.sealed_care_cases (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  missionary_id UUID NOT NULL,
  request_id UUID NOT NULL,
  purpose TEXT NOT NULL,
  created_by UUID NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  closed_at TIMESTAMPTZ,
  CONSTRAINT sealed_care_cases_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT sealed_care_cases_request_key UNIQUE (tenant_id, created_by, request_id),
  CONSTRAINT sealed_care_cases_worker_same_tenant_fk
    FOREIGN KEY (tenant_id, missionary_id)
    REFERENCES public.missionaries (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT sealed_care_cases_purpose_check
    CHECK (pg_catalog.char_length(purpose) BETWEEN 1 AND 200)
);

CREATE INDEX sealed_care_cases_tenant_worker_idx
  ON private.sealed_care_cases (tenant_id, missionary_id, created_at DESC);
CREATE INDEX sealed_care_cases_created_by_idx
  ON private.sealed_care_cases (created_by);

CREATE TABLE private.sealed_care_participants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  case_id UUID NOT NULL,
  user_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  care_role TEXT NOT NULL,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  added_by UUID NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  left_at TIMESTAMPTZ,
  removed_by UUID REFERENCES auth.users (id) ON DELETE RESTRICT,
  CONSTRAINT sealed_care_participants_case_same_tenant_fk
    FOREIGN KEY (tenant_id, case_id)
    REFERENCES private.sealed_care_cases (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT sealed_care_participants_role_check
    CHECK (care_role IN ('lead', 'counselor', 'carer')),
  CONSTRAINT sealed_care_participants_left_check
    CHECK ((left_at IS NULL) = (removed_by IS NULL))
);

CREATE UNIQUE INDEX sealed_care_participants_current_key
  ON private.sealed_care_participants (tenant_id, case_id, user_id)
  WHERE left_at IS NULL;
CREATE INDEX sealed_care_participants_case_idx
  ON private.sealed_care_participants (tenant_id, case_id);
CREATE INDEX sealed_care_participants_user_idx
  ON private.sealed_care_participants (user_id);
CREATE INDEX sealed_care_participants_added_by_idx
  ON private.sealed_care_participants (added_by);
CREATE INDEX sealed_care_participants_removed_by_idx
  ON private.sealed_care_participants (removed_by);

CREATE TABLE private.sealed_care_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  case_id UUID NOT NULL,
  request_id UUID NOT NULL,
  entry_no INTEGER NOT NULL,
  corrects_no INTEGER,
  author_user_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  author_name_snapshot TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT sealed_care_entries_case_no_key UNIQUE (tenant_id, case_id, entry_no),
  CONSTRAINT sealed_care_entries_request_key UNIQUE (tenant_id, case_id, request_id),
  CONSTRAINT sealed_care_entries_case_same_tenant_fk
    FOREIGN KEY (tenant_id, case_id)
    REFERENCES private.sealed_care_cases (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT sealed_care_entries_corrects_same_case_fk
    FOREIGN KEY (tenant_id, case_id, corrects_no)
    REFERENCES private.sealed_care_entries (tenant_id, case_id, entry_no) ON DELETE RESTRICT,
  CONSTRAINT sealed_care_entries_no_check CHECK (entry_no >= 1),
  CONSTRAINT sealed_care_entries_corrects_check CHECK (corrects_no < entry_no),
  CONSTRAINT sealed_care_entries_content_check
    CHECK (pg_catalog.char_length(content) BETWEEN 1 AND 20000)
);

CREATE INDEX sealed_care_entries_corrects_idx
  ON private.sealed_care_entries (tenant_id, case_id, corrects_no);
CREATE INDEX sealed_care_entries_author_idx
  ON private.sealed_care_entries (author_user_id);

CREATE TABLE private.sealed_care_emergencies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  missionary_id UUID NOT NULL,
  user_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  request_id UUID NOT NULL,
  reason TEXT NOT NULL,
  started_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  ended_at TIMESTAMPTZ,
  CONSTRAINT sealed_care_emergencies_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT sealed_care_emergencies_request_key UNIQUE (tenant_id, user_id, request_id),
  CONSTRAINT sealed_care_emergencies_worker_same_tenant_fk
    FOREIGN KEY (tenant_id, missionary_id)
    REFERENCES public.missionaries (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT sealed_care_emergencies_reason_check
    CHECK (pg_catalog.char_length(reason) BETWEEN 1 AND 1000),
  CONSTRAINT sealed_care_emergencies_24_hours_check
    CHECK (expires_at = started_at + INTERVAL '24 hours')
);

CREATE INDEX sealed_care_emergencies_worker_user_idx
  ON private.sealed_care_emergencies (tenant_id, missionary_id, user_id, started_at DESC);
CREATE INDEX sealed_care_emergencies_user_idx
  ON private.sealed_care_emergencies (user_id);

CREATE TABLE private.sealed_care_emergency_reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  emergency_id UUID NOT NULL,
  case_id UUID,
  taken_over_at TIMESTAMPTZ,
  reviewed_at TIMESTAMPTZ,
  reviewed_by UUID REFERENCES auth.users (id) ON DELETE RESTRICT,
  review_note TEXT,
  CONSTRAINT sealed_care_emergency_reviews_once_key
    UNIQUE NULLS NOT DISTINCT (tenant_id, emergency_id, case_id),
  CONSTRAINT sealed_care_emergency_reviews_emergency_same_tenant_fk
    FOREIGN KEY (tenant_id, emergency_id)
    REFERENCES private.sealed_care_emergencies (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT sealed_care_emergency_reviews_case_same_tenant_fk
    FOREIGN KEY (tenant_id, case_id)
    REFERENCES private.sealed_care_cases (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT sealed_care_emergency_reviews_note_check
    CHECK (pg_catalog.char_length(review_note) BETWEEN 1 AND 1000),
  CONSTRAINT sealed_care_emergency_reviews_whole_check CHECK (
    (reviewed_at IS NULL) = (reviewed_by IS NULL)
    AND (reviewed_at IS NULL) = (review_note IS NULL)
  )
);

CREATE INDEX sealed_care_emergency_reviews_case_idx
  ON private.sealed_care_emergency_reviews (tenant_id, case_id);
CREATE INDEX sealed_care_emergency_reviews_open_idx
  ON private.sealed_care_emergency_reviews (tenant_id)
  WHERE reviewed_at IS NULL;
CREATE INDEX sealed_care_emergency_reviews_reviewed_by_idx
  ON private.sealed_care_emergency_reviews (reviewed_by);

CREATE TABLE private.sealed_care_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  case_id UUID,
  emergency_id UUID,
  actor_user_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  action TEXT NOT NULL,
  person_user_id UUID REFERENCES auth.users (id) ON DELETE RESTRICT,
  care_role TEXT,
  opened_on DATE,
  logged_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT sealed_care_log_case_same_tenant_fk
    FOREIGN KEY (tenant_id, case_id)
    REFERENCES private.sealed_care_cases (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT sealed_care_log_emergency_same_tenant_fk
    FOREIGN KEY (tenant_id, emergency_id)
    REFERENCES private.sealed_care_emergencies (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT sealed_care_log_action_check CHECK (action IN (
    'case_started', 'case_closed', 'case_reopened',
    'participant_added', 'participant_removed', 'participant_changed',
    'entry_added', 'case_opened', 'case_opened_in_emergency',
    'emergency_started', 'emergency_ended', 'case_taken_over',
    'emergency_reviewed'
  )),
  CONSTRAINT sealed_care_log_subject_check
    CHECK (case_id IS NOT NULL OR emergency_id IS NOT NULL),
  CONSTRAINT sealed_care_log_opened_check
    CHECK ((action = 'case_opened') = (opened_on IS NOT NULL))
);

CREATE UNIQUE INDEX sealed_care_log_opened_once_a_day_key
  ON private.sealed_care_log (tenant_id, case_id, actor_user_id, opened_on)
  WHERE opened_on IS NOT NULL;
CREATE INDEX sealed_care_log_case_idx
  ON private.sealed_care_log (tenant_id, case_id, logged_at DESC, id DESC);
CREATE INDEX sealed_care_log_emergency_idx
  ON private.sealed_care_log (tenant_id, emergency_id);
CREATE INDEX sealed_care_log_actor_idx
  ON private.sealed_care_log (actor_user_id);
CREATE INDEX sealed_care_log_person_idx
  ON private.sealed_care_log (person_user_id);

COMMENT ON TABLE private.sealed_care_cases IS
  'Sealed Member Care cases (AL-2899): one row for each case about a worker. Read and written only by the tenant_guard functions of this migration.';
ALTER TABLE private.sealed_care_cases ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.sealed_care_cases FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.sealed_care_cases
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.sealed_care_cases
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
GRANT SELECT, INSERT ON TABLE private.sealed_care_cases TO tenant_guard;
GRANT UPDATE (closed_at) ON TABLE private.sealed_care_cases TO tenant_guard;

COMMENT ON TABLE private.sealed_care_participants IS
  'Who is and was on a sealed Member Care case, in which care role, from when to when (AL-2899). Rows are ended, never deleted.';
ALTER TABLE private.sealed_care_participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.sealed_care_participants FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.sealed_care_participants
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.sealed_care_participants
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
GRANT SELECT, INSERT ON TABLE private.sealed_care_participants TO tenant_guard;
GRANT UPDATE (left_at, removed_by) ON TABLE private.sealed_care_participants TO tenant_guard;

COMMENT ON TABLE private.sealed_care_entries IS
  'Notes of a sealed Member Care case (AL-2899). Append-only: a correction is a new entry that names the one it corrects.';
ALTER TABLE private.sealed_care_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.sealed_care_entries FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.sealed_care_entries
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.sealed_care_entries
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
GRANT SELECT, INSERT ON TABLE private.sealed_care_entries TO tenant_guard;

COMMENT ON TABLE private.sealed_care_emergencies IS
  'Each use of emergency access to the sealed cases of one worker: who, why, and the 24 hours it covers (AL-2899).';
ALTER TABLE private.sealed_care_emergencies ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.sealed_care_emergencies FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.sealed_care_emergencies
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.sealed_care_emergencies
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
GRANT SELECT, INSERT ON TABLE private.sealed_care_emergencies TO tenant_guard;
GRANT UPDATE (ended_at) ON TABLE private.sealed_care_emergencies TO tenant_guard;

COMMENT ON TABLE private.sealed_care_emergency_reviews IS
  'One review for each case a use of emergency access covered, or one without a case when it covered none (AL-2899). An open row is the alert its reviewers see.';
ALTER TABLE private.sealed_care_emergency_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.sealed_care_emergency_reviews FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.sealed_care_emergency_reviews
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.sealed_care_emergency_reviews
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
GRANT SELECT, INSERT ON TABLE private.sealed_care_emergency_reviews TO tenant_guard;
GRANT UPDATE (taken_over_at, reviewed_at, reviewed_by, review_note) ON TABLE private.sealed_care_emergency_reviews TO tenant_guard;

COMMENT ON TABLE private.sealed_care_log IS
  'The confidential log of sealed Member Care cases (AL-2899). It holds no note, reason or name, and only a lead of the case reads its rows. Never copied to public.audit_logs.';
ALTER TABLE private.sealed_care_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.sealed_care_log FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.sealed_care_log
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.sealed_care_log
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
GRANT SELECT, INSERT ON TABLE private.sealed_care_log TO tenant_guard;

CREATE TRIGGER import_person_touch_missionary_id
  AFTER INSERT OR DELETE OR UPDATE OF missionary_id ON private.sealed_care_cases
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('worker', 'missionary_id', 'refuse');

CREATE TRIGGER import_person_touch_missionary_id
  AFTER INSERT OR DELETE OR UPDATE OF missionary_id ON private.sealed_care_emergencies
  FOR EACH ROW
  EXECUTE FUNCTION private.import_person_touch('worker', 'missionary_id', 'refuse');

-- 2. Whether a login is the worker. It runs as its owner, so that no row
-- policy can hide a link between a login and the worker's record.

CREATE FUNCTION private.care_worker_is_user(
  p_tenant_id UUID,
  p_missionary_id UUID,
  p_user_id UUID
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT p_tenant_id IS DISTINCT FROM
         NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::UUID
      OR p_user_id IS NULL
      OR EXISTS (
        SELECT 1
          FROM public.missionaries AS m
          JOIN public.account_links AS al
            ON al.tenant_id = m.tenant_id
           AND al.party_id = m.party_id
         WHERE m.tenant_id = p_tenant_id
           AND m.id = p_missionary_id
           AND al.user_id = p_user_id
      );
$$;

COMMENT ON FUNCTION private.care_worker_is_user(UUID, UUID, UUID) IS
  'Whether a login is linked to this worker (AL-2899). A linked login is never on a sealed case about the worker. Answers true, which refuses, for a tenant other than the one the guard set. EXECUTE for tenant_guard only.';

ALTER FUNCTION private.care_worker_is_user(UUID, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.care_worker_is_user(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.care_worker_is_user(UUID, UUID, UUID) TO tenant_guard;


CREATE FUNCTION tenant_guard.sealed_care_person_is_live(
  p_tenant_id UUID,
  p_missionary_id UUID,
  p_user_id UUID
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
            WHERE m.tenant_id = p_tenant_id
              AND m.user_id = p_user_id
              AND m.is_active
              AND m.revoked_at IS NULL
              AND 'care.access' = ANY (authz.assignment_capabilities(m.id))
         )
     AND NOT private.care_worker_is_user(p_tenant_id, p_missionary_id, p_user_id);
$$;

COMMENT ON FUNCTION tenant_guard.sealed_care_person_is_live(UUID, UUID, UUID) IS
  'Whether this person may be on a sealed case about this worker now: live Member Care access, and a login that is not linked to the worker (AL-2899).';
ALTER FUNCTION tenant_guard.sealed_care_person_is_live(UUID, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.sealed_care_person_is_live(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.sealed_care_person_is_live(UUID, UUID, UUID) TO tenant_guard;

CREATE FUNCTION tenant_guard.sealed_care_has_live_participant(
  p_tenant_id UUID,
  p_case_id UUID,
  p_except_user_id UUID,
  p_care_role TEXT
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM private.sealed_care_participants AS pt
      JOIN private.sealed_care_cases AS c
        ON c.tenant_id = pt.tenant_id
       AND c.id = pt.case_id
     WHERE pt.tenant_id = p_tenant_id
       AND pt.case_id = p_case_id
       AND pt.left_at IS NULL
       AND pt.user_id IS DISTINCT FROM p_except_user_id
       AND (p_care_role IS NULL OR pt.care_role = p_care_role)
       AND tenant_guard.sealed_care_person_is_live(p_tenant_id, c.missionary_id, pt.user_id)
  );
$$;

COMMENT ON FUNCTION tenant_guard.sealed_care_has_live_participant(UUID, UUID, UUID, TEXT) IS
  'Whether a sealed case still has a participant with live Member Care access, optionally in one care role and leaving one person out (AL-2899).';
ALTER FUNCTION tenant_guard.sealed_care_has_live_participant(UUID, UUID, UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.sealed_care_has_live_participant(UUID, UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.sealed_care_has_live_participant(UUID, UUID, UUID, TEXT) TO tenant_guard;

CREATE FUNCTION tenant_guard.sealed_care_open_emergency(
  p_tenant_id UUID,
  p_case_id UUID,
  p_user_id UUID
)
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT e.id
    FROM private.sealed_care_emergency_reviews AS r
    JOIN private.sealed_care_emergencies AS e
      ON e.tenant_id = r.tenant_id
     AND e.id = r.emergency_id
   WHERE r.tenant_id = p_tenant_id
     AND r.case_id = p_case_id
     AND e.user_id = p_user_id
     AND e.ended_at IS NULL
     AND e.started_at <= pg_catalog.clock_timestamp()
     AND e.expires_at > pg_catalog.clock_timestamp()
   ORDER BY e.expires_at DESC, e.id
   LIMIT 1;
$$;

COMMENT ON FUNCTION tenant_guard.sealed_care_open_emergency(UUID, UUID, UUID) IS
  'The use of emergency access that opens this sealed case for this person now, if there is one (AL-2899).';
ALTER FUNCTION tenant_guard.sealed_care_open_emergency(UUID, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.sealed_care_open_emergency(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.sealed_care_open_emergency(UUID, UUID, UUID) TO tenant_guard;

CREATE FUNCTION tenant_guard.sealed_care_standing(
  p_tenant_id UUID,
  p_case_id UUID,
  p_user_id UUID
)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT COALESCE(
           (
             SELECT pt.care_role
               FROM private.sealed_care_participants AS pt
              WHERE pt.tenant_id = c.tenant_id
                AND pt.case_id = c.id
                AND pt.user_id = p_user_id
                AND pt.left_at IS NULL
           ),
           CASE
             WHEN tenant_guard.sealed_care_open_emergency(c.tenant_id, c.id, p_user_id) IS NOT NULL
             THEN 'emergency'
           END
         )
    FROM private.sealed_care_cases AS c
   WHERE c.tenant_id = p_tenant_id
     AND c.id = p_case_id
     AND tenant_guard.sealed_care_person_is_live(c.tenant_id, c.missionary_id, p_user_id);
$$;

COMMENT ON FUNCTION tenant_guard.sealed_care_standing(UUID, UUID, UUID) IS
  'What this person is to a sealed case now: lead, counselor, carer, emergency, or NULL when the case does not exist for them (AL-2899).';
ALTER FUNCTION tenant_guard.sealed_care_standing(UUID, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.sealed_care_standing(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.sealed_care_standing(UUID, UUID, UUID) TO tenant_guard;

CREATE FUNCTION tenant_guard.sealed_care_review_audience(
  p_tenant_id UUID,
  p_review_id UUID,
  p_user_id UUID
)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE
           WHEN r.case_id IS NOT NULL AND EXISTS (
             SELECT 1
               FROM private.sealed_care_participants AS pt
              WHERE pt.tenant_id = r.tenant_id
                AND pt.case_id = r.case_id
                AND pt.user_id = p_user_id
                AND pt.left_at IS NULL
           ) THEN 'participant'
           WHEN r.case_id IS NULL
             OR NOT tenant_guard.sealed_care_has_live_participant(r.tenant_id, r.case_id, e.user_id, NULL)
           THEN 'carer'
         END
    FROM private.sealed_care_emergency_reviews AS r
    JOIN private.sealed_care_emergencies AS e
      ON e.tenant_id = r.tenant_id
     AND e.id = r.emergency_id
   WHERE r.tenant_id = p_tenant_id
     AND r.id = p_review_id
     AND r.reviewed_at IS NULL
     AND e.user_id <> p_user_id
     AND tenant_guard.sealed_care_person_is_live(e.tenant_id, e.missionary_id, p_user_id);
$$;

COMMENT ON FUNCTION tenant_guard.sealed_care_review_audience(UUID, UUID, UUID) IS
  'Whether this person reviews a use of emergency access: as a participant of the case, as another carer when no other participant is left, or NULL (AL-2899). Never the person who used it.';
ALTER FUNCTION tenant_guard.sealed_care_review_audience(UUID, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.sealed_care_review_audience(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.sealed_care_review_audience(UUID, UUID, UUID) TO tenant_guard;

CREATE FUNCTION tenant_guard.sealed_care_awaits_review(
  p_tenant_id UUID,
  p_case_id UUID,
  p_user_id UUID
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM private.sealed_care_emergency_reviews AS r
      JOIN private.sealed_care_emergencies AS e
        ON e.tenant_id = r.tenant_id
       AND e.id = r.emergency_id
     WHERE r.tenant_id = p_tenant_id
       AND r.case_id = p_case_id
       AND r.reviewed_at IS NULL
       AND e.user_id = p_user_id
  );
$$;

COMMENT ON FUNCTION tenant_guard.sealed_care_awaits_review(UUID, UUID, UUID) IS
  'Whether a use of emergency access by this person to this sealed case still waits for its review (AL-2899). Until then they change neither its people nor close it.';
ALTER FUNCTION tenant_guard.sealed_care_awaits_review(UUID, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.sealed_care_awaits_review(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.sealed_care_awaits_review(UUID, UUID, UUID) TO tenant_guard;

CREATE FUNCTION tenant_guard.sealed_care_use_to_take_over(
  p_tenant_id UUID,
  p_case_id UUID,
  p_user_id UUID
)
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT e.id
    FROM private.sealed_care_emergency_reviews AS r
    JOIN private.sealed_care_emergencies AS e
      ON e.tenant_id = r.tenant_id
     AND e.id = r.emergency_id
   WHERE r.tenant_id = p_tenant_id
     AND r.case_id = p_case_id
     AND r.reviewed_at IS NULL
     AND e.user_id = p_user_id
     AND e.ended_at IS NULL
     AND e.started_at <= pg_catalog.clock_timestamp()
     AND e.expires_at > pg_catalog.clock_timestamp()
   ORDER BY e.expires_at DESC, e.id
   LIMIT 1;
$$;

COMMENT ON FUNCTION tenant_guard.sealed_care_use_to_take_over(UUID, UUID, UUID) IS
  'The open use of emergency access by this person to this sealed case whose review is still open, if there is one (AL-2899). A take-over is marked on it, so that somebody reviews it.';
ALTER FUNCTION tenant_guard.sealed_care_use_to_take_over(UUID, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.sealed_care_use_to_take_over(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.sealed_care_use_to_take_over(UUID, UUID, UUID) TO tenant_guard;

CREATE FUNCTION tenant_guard.lock_sealed_care_case(
  p_tenant_id UUID,
  p_case_id UUID,
  p_user_id UUID
)
RETURNS TEXT
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_missionary_id UUID;
  v_standing TEXT;
BEGIN
  IF tenant_guard.sealed_care_standing(p_tenant_id, p_case_id, p_user_id) IS NULL THEN
    RAISE EXCEPTION 'Not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT c.missionary_id INTO v_missionary_id
    FROM private.sealed_care_cases AS c
   WHERE c.tenant_id = p_tenant_id AND c.id = p_case_id;

  PERFORM 1
     FROM public.missionaries AS m
    WHERE m.tenant_id = p_tenant_id AND m.id = v_missionary_id
      FOR SHARE;

  PERFORM 1
     FROM private.sealed_care_cases AS c
    WHERE c.tenant_id = p_tenant_id AND c.id = p_case_id
      FOR UPDATE;

  v_standing := tenant_guard.sealed_care_standing(p_tenant_id, p_case_id, p_user_id);

  IF v_standing IS NULL THEN
    RAISE EXCEPTION 'Not found' USING ERRCODE = 'P0002';
  END IF;

  RETURN v_standing;
END;
$$;

COMMENT ON FUNCTION tenant_guard.lock_sealed_care_case(UUID, UUID, UUID) IS
  'Locks the worker and the sealed case for a command and returns what the caller is to the case. Somebody the case does not exist for is answered before any lock on it, as for an unknown id (AL-2899).';
ALTER FUNCTION tenant_guard.lock_sealed_care_case(UUID, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.lock_sealed_care_case(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.lock_sealed_care_case(UUID, UUID, UUID) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.sealed_care_cases(
  p_tenant_id UUID,
  p_personnel_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_cases JSONB;
  v_emergency JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'care.access');
  PERFORM 1
     FROM public.missionaries AS m
    WHERE m.tenant_id = v_ctx.tenant_id AND m.id = p_personnel_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'id', mine.id,
             'purpose', mine.purpose,
             'created_at', mine.created_at,
             'closed_at', mine.closed_at,
             'standing', mine.standing
           ) ORDER BY mine.closed_at IS NOT NULL, mine.created_at DESC, mine.id
         ), '[]'::JSONB)
    INTO v_cases
    FROM (
      SELECT c.id, c.purpose, c.created_at, c.closed_at,
             tenant_guard.sealed_care_standing(c.tenant_id, c.id, v_ctx.actor_id) AS standing
        FROM private.sealed_care_cases AS c
       WHERE c.tenant_id = v_ctx.tenant_id
         AND c.missionary_id = p_personnel_id
    ) AS mine
   WHERE mine.standing IS NOT NULL;

  SELECT pg_catalog.jsonb_build_object(
           'id', e.id,
           'expires_at', e.expires_at,
           'opened', (
             SELECT pg_catalog.count(r.case_id)
               FROM private.sealed_care_emergency_reviews AS r
              WHERE r.tenant_id = e.tenant_id AND r.emergency_id = e.id
           )
         )
    INTO v_emergency
    FROM private.sealed_care_emergencies AS e
   WHERE e.tenant_id = v_ctx.tenant_id
     AND e.missionary_id = p_personnel_id
     AND e.user_id = v_ctx.actor_id
     AND e.ended_at IS NULL
     AND e.expires_at > pg_catalog.clock_timestamp()
   ORDER BY e.expires_at DESC, e.id
   LIMIT 1;

  RETURN pg_catalog.jsonb_build_object('cases', v_cases, 'emergency', v_emergency);
END;
$$;

COMMENT ON FUNCTION tenant_guard.sealed_care_cases(UUID, UUID) IS
  'The sealed cases of one worker that exist for the caller, and the callers own open emergency access (AL-2899). A worker without a case and a worker whose cases are closed to the caller give the same answer.';
REVOKE ALL ON FUNCTION tenant_guard.sealed_care_cases(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.sealed_care_cases(UUID, UUID) TO authenticated;

CREATE FUNCTION tenant_guard.sealed_care_case(
  p_tenant_id UUID,
  p_case_id UUID,
  p_before_no INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_standing TEXT;
  v_emergency_id UUID;
  v_opening TEXT;
  v_logged TEXT;
  v_answer JSONB;
  v_entries JSONB;
  v_next INTEGER;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'care.access');
  LOOP
    v_standing := tenant_guard.sealed_care_standing(v_ctx.tenant_id, p_case_id, v_ctx.actor_id);
    v_emergency_id := tenant_guard.sealed_care_open_emergency(v_ctx.tenant_id, p_case_id, v_ctx.actor_id);
    IF v_standing IS NULL OR (v_standing = 'emergency' AND v_emergency_id IS NULL) THEN
      RAISE EXCEPTION 'Not found' USING ERRCODE = 'P0002';
    END IF;

    v_opening := CASE WHEN v_standing = 'emergency' THEN v_emergency_id::TEXT ELSE 'participant' END;
    EXIT WHEN v_opening = v_logged;

    IF v_standing = 'emergency' THEN
      INSERT INTO private.sealed_care_log (tenant_id, case_id, emergency_id, actor_user_id, action)
      VALUES (v_ctx.tenant_id, p_case_id, v_emergency_id, v_ctx.actor_id, 'case_opened_in_emergency');
    ELSE
      INSERT INTO private.sealed_care_log (tenant_id, case_id, actor_user_id, action, opened_on)
      VALUES (
        v_ctx.tenant_id, p_case_id, v_ctx.actor_id, 'case_opened',
        (pg_catalog.clock_timestamp() AT TIME ZONE 'UTC')::DATE
      )
      ON CONFLICT (tenant_id, case_id, actor_user_id, opened_on) WHERE opened_on IS NOT NULL
      DO NOTHING;
    END IF;

    v_logged := v_opening;
  END LOOP;

  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'id', page.id,
             'entry_no', page.entry_no,
             'corrects_no', page.corrects_no,
             'author_name', page.author_name_snapshot,
             'content', page.content,
             'created_at', page.created_at
           ) ORDER BY page.entry_no DESC
         ), '[]'::JSONB),
         CASE WHEN pg_catalog.min(page.entry_no) > 1 THEN pg_catalog.min(page.entry_no) END
    INTO v_entries, v_next
    FROM (
      SELECT en.id, en.entry_no, en.corrects_no, en.author_name_snapshot, en.content, en.created_at
        FROM private.sealed_care_entries AS en
       WHERE en.tenant_id = v_ctx.tenant_id
         AND en.case_id = p_case_id
         AND (p_before_no IS NULL OR en.entry_no < p_before_no)
       ORDER BY en.entry_no DESC
       LIMIT 50
    ) AS page;

  SELECT pg_catalog.jsonb_build_object(
           'id', c.id,
           'personnel_id', c.missionary_id,
           'purpose', c.purpose,
           'created_at', c.created_at,
           'closed_at', c.closed_at,
           'standing', v_standing,
           'can_take_over', v_standing = 'emergency'
             AND tenant_guard.sealed_care_use_to_take_over(c.tenant_id, c.id, v_ctx.actor_id) IS NOT NULL
             AND NOT tenant_guard.sealed_care_has_live_participant(c.tenant_id, c.id, NULL, 'lead'),
           'awaits_review', tenant_guard.sealed_care_awaits_review(c.tenant_id, c.id, v_ctx.actor_id),
           'emergency', (
             SELECT pg_catalog.jsonb_build_object('id', e.id, 'expires_at', e.expires_at)
               FROM private.sealed_care_emergencies AS e
              WHERE e.tenant_id = c.tenant_id AND e.id = v_emergency_id
           ),
           'people', (
             SELECT COALESCE(pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'user_id', pt.user_id,
                        'name', private.profile_display_name(pt.user_id),
                        'care_role', pt.care_role,
                        'joined_at', pt.joined_at,
                        'has_access', tenant_guard.sealed_care_person_is_live(c.tenant_id, c.missionary_id, pt.user_id),
                        'is_you', pt.user_id = v_ctx.actor_id
                      ) ORDER BY pt.care_role <> 'lead', pt.joined_at, pt.id
                    ), '[]'::JSONB)
               FROM private.sealed_care_participants AS pt
              WHERE pt.tenant_id = c.tenant_id AND pt.case_id = c.id AND pt.left_at IS NULL
           ),
           'emergency_people', (
             SELECT COALESCE(pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'name', private.profile_display_name(e.user_id),
                        'expires_at', e.expires_at,
                        'is_you', e.user_id = v_ctx.actor_id
                      ) ORDER BY e.expires_at, e.id
                    ), '[]'::JSONB)
               FROM private.sealed_care_emergency_reviews AS r
               JOIN private.sealed_care_emergencies AS e
                 ON e.tenant_id = r.tenant_id AND e.id = r.emergency_id
              WHERE r.tenant_id = c.tenant_id
                AND r.case_id = c.id
                AND e.id = tenant_guard.sealed_care_open_emergency(c.tenant_id, c.id, e.user_id)
                AND tenant_guard.sealed_care_standing(c.tenant_id, c.id, e.user_id) = 'emergency'
           ),
           'entries', v_entries,
           'next_before_no', v_next
         )
    INTO v_answer
    FROM private.sealed_care_cases AS c
   WHERE c.tenant_id = v_ctx.tenant_id AND c.id = p_case_id;

  RETURN v_answer;
END;
$$;

COMMENT ON FUNCTION tenant_guard.sealed_care_case(UUID, UUID, INTEGER) IS
  'One sealed case for somebody it exists for: who can see it and a page of its entries (AL-2899). Records the opening, and decides again after that write, which can wait. Anybody else gets the answer of an unknown id.';
REVOKE ALL ON FUNCTION tenant_guard.sealed_care_case(UUID, UUID, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.sealed_care_case(UUID, UUID, INTEGER) TO authenticated;

CREATE FUNCTION tenant_guard.sealed_care_case_log(
  p_tenant_id UUID,
  p_case_id UUID,
  p_before TIMESTAMPTZ,
  p_before_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_items JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'care.access');
  IF tenant_guard.sealed_care_standing(v_ctx.tenant_id, p_case_id, v_ctx.actor_id) IS DISTINCT FROM 'lead' THEN
    RAISE EXCEPTION 'Not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'id', page.id,
             'action', page.action,
             'actor_name', private.profile_display_name(page.actor_user_id),
             'person_name', CASE
               WHEN page.person_user_id IS NOT NULL
               THEN private.profile_display_name(page.person_user_id)
             END,
             'care_role', page.care_role,
             'logged_at', page.logged_at
           ) ORDER BY page.logged_at DESC, page.id DESC
         ), '[]'::JSONB)
    INTO v_items
    FROM (
      SELECT l.id, l.action, l.actor_user_id, l.person_user_id, l.care_role, l.logged_at
        FROM private.sealed_care_log AS l
       WHERE l.tenant_id = v_ctx.tenant_id
         AND l.case_id = p_case_id
         AND (p_before IS NULL OR p_before_id IS NULL OR (l.logged_at, l.id) < (p_before, p_before_id))
       ORDER BY l.logged_at DESC, l.id DESC
       LIMIT 51
    ) AS page;

  RETURN pg_catalog.jsonb_build_object(
    'items', CASE WHEN pg_catalog.jsonb_array_length(v_items) > 50 THEN v_items - 50 ELSE v_items END,
    'has_more', pg_catalog.jsonb_array_length(v_items) > 50
  );
END;
$$;

COMMENT ON FUNCTION tenant_guard.sealed_care_case_log(UUID, UUID, TIMESTAMPTZ, UUID) IS
  'The confidential log of one sealed case, for a lead of it (AL-2899). Anybody else gets the answer of an unknown id.';
REVOKE ALL ON FUNCTION tenant_guard.sealed_care_case_log(UUID, UUID, TIMESTAMPTZ, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.sealed_care_case_log(UUID, UUID, TIMESTAMPTZ, UUID) TO authenticated;

CREATE FUNCTION tenant_guard.sealed_care_people(
  p_tenant_id UUID,
  p_case_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_people JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'care.access');
  IF tenant_guard.sealed_care_standing(v_ctx.tenant_id, p_case_id, v_ctx.actor_id) IS DISTINCT FROM 'lead' THEN
    RAISE EXCEPTION 'Not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object('user_id', carer.user_id, 'name', carer.name)
           ORDER BY carer.name, carer.user_id
         ), '[]'::JSONB)
    INTO v_people
    FROM (
      SELECT who.user_id, private.profile_display_name(who.user_id) AS name
        FROM (
          SELECT DISTINCT m.user_id
            FROM authz.memberships AS m
           WHERE m.tenant_id = v_ctx.tenant_id
             AND m.is_active
             AND m.revoked_at IS NULL
        ) AS who
        JOIN private.sealed_care_cases AS c
          ON c.tenant_id = v_ctx.tenant_id AND c.id = p_case_id
       WHERE tenant_guard.sealed_care_person_is_live(c.tenant_id, c.missionary_id, who.user_id)
         AND NOT EXISTS (
           SELECT 1
             FROM private.sealed_care_participants AS pt
            WHERE pt.tenant_id = c.tenant_id
              AND pt.case_id = c.id
              AND pt.user_id = who.user_id
              AND pt.left_at IS NULL
         )
    ) AS carer;

  RETURN pg_catalog.jsonb_build_object('people', v_people);
END;
$$;

COMMENT ON FUNCTION tenant_guard.sealed_care_people(UUID, UUID) IS
  'The people a lead can add to a sealed case: live Member Care access, not on it yet, and a login that is not linked to the worker (AL-2899).';
REVOKE ALL ON FUNCTION tenant_guard.sealed_care_people(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.sealed_care_people(UUID, UUID) TO authenticated;

CREATE FUNCTION tenant_guard.sealed_care_reviews(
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
  v_items JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'care.access');
  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'id', item.id,
             'person_name', private.profile_display_name(item.user_id),
             'reason', item.reason,
             'started_at', item.started_at,
             'ends_at', COALESCE(item.ended_at, item.expires_at),
             'case_id', CASE WHEN item.audience = 'participant' THEN item.case_id END,
             'case_purpose', CASE WHEN item.audience = 'participant' THEN item.purpose END,
             'taken_over', CASE WHEN item.audience = 'participant' THEN item.taken_over_at IS NOT NULL END
           ) ORDER BY item.started_at, item.id
         ), '[]'::JSONB)
    INTO v_items
    FROM (
      SELECT DISTINCT ON (told.emergency_id, CASE WHEN told.audience = 'participant' THEN told.case_id END) told.*
        FROM (
          SELECT r.id, r.emergency_id, r.case_id, r.taken_over_at, c.purpose,
                 e.user_id, e.reason, e.started_at, e.expires_at, e.ended_at,
                 tenant_guard.sealed_care_review_audience(r.tenant_id, r.id, v_ctx.actor_id) AS audience
            FROM private.sealed_care_emergency_reviews AS r
            JOIN private.sealed_care_emergencies AS e
              ON e.tenant_id = r.tenant_id AND e.id = r.emergency_id
            LEFT JOIN private.sealed_care_cases AS c
              ON c.tenant_id = r.tenant_id AND c.id = r.case_id
           WHERE r.tenant_id = v_ctx.tenant_id
             AND r.reviewed_at IS NULL
        ) AS told
       WHERE told.audience = 'participant'
          OR (
            told.audience = 'carer'
            AND NOT EXISTS (
              SELECT 1
                FROM private.sealed_care_emergency_reviews AS covered
                JOIN private.sealed_care_participants AS pt
                  ON pt.tenant_id = covered.tenant_id
                 AND pt.case_id = covered.case_id
               WHERE covered.tenant_id = v_ctx.tenant_id
                 AND covered.emergency_id = told.emergency_id
                 AND pt.user_id = v_ctx.actor_id
                 AND pt.left_at IS NULL
            )
          )
       ORDER BY told.emergency_id, CASE WHEN told.audience = 'participant' THEN told.case_id END, told.id
    ) AS item;

  RETURN pg_catalog.jsonb_build_object('reviews', v_items);
END;
$$;

COMMENT ON FUNCTION tenant_guard.sealed_care_reviews(UUID) IS
  'The uses of emergency access the caller has to review (AL-2899). A carer who is on none of the cases sees one item for each use, with who, when and why, and neither the worker nor whether there is a case. A participant sees the items of their own cases only.';
REVOKE ALL ON FUNCTION tenant_guard.sealed_care_reviews(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.sealed_care_reviews(UUID) TO authenticated;

CREATE FUNCTION tenant_guard.start_sealed_care_case(
  p_tenant_id UUID,
  p_personnel_id UUID,
  p_request_id UUID,
  p_purpose TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_purpose TEXT;
  v_id UUID;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'care.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'care.access');

  IF p_request_id IS NULL THEN
    RAISE EXCEPTION 'A request id is required' USING ERRCODE = '22023';
  END IF;

  v_purpose := pg_catalog.btrim(pg_catalog.regexp_replace(COALESCE(p_purpose, ''), '[[:space:]]+', ' ', 'g'));
  IF pg_catalog.char_length(v_purpose) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'A purpose of at most 200 characters is required' USING ERRCODE = '22023';
  END IF;

  PERFORM 1
     FROM public.missionaries AS m
    WHERE m.tenant_id = v_ctx.tenant_id AND m.id = p_personnel_id
      FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Not found' USING ERRCODE = 'P0002';
  END IF;

  IF private.care_worker_is_user(v_ctx.tenant_id, p_personnel_id, v_ctx.actor_id) THEN
    RAISE EXCEPTION 'This is your own record'
      USING ERRCODE = '55000', HINT = 'SEALED_CARE_OWN_RECORD';
  END IF;

  INSERT INTO private.sealed_care_cases (tenant_id, missionary_id, request_id, purpose, created_by)
  VALUES (v_ctx.tenant_id, p_personnel_id, p_request_id, v_purpose, v_ctx.actor_id)
  ON CONFLICT (tenant_id, created_by, request_id) DO NOTHING
  RETURNING id INTO v_id;

  IF v_id IS NULL THEN
    SELECT c.id INTO v_id
      FROM private.sealed_care_cases AS c
     WHERE c.tenant_id = v_ctx.tenant_id
       AND c.created_by = v_ctx.actor_id
       AND c.request_id = p_request_id
       AND c.missionary_id = p_personnel_id
       AND c.purpose = v_purpose;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'This request id was used for something else'
        USING ERRCODE = '55000', HINT = 'SEALED_CARE_REQUEST_REUSED';
    END IF;

    RETURN pg_catalog.jsonb_build_object('id', v_id);
  END IF;

  INSERT INTO private.sealed_care_participants (tenant_id, case_id, user_id, care_role, added_by)
  VALUES (v_ctx.tenant_id, v_id, v_ctx.actor_id, 'lead', v_ctx.actor_id);

  INSERT INTO private.sealed_care_log (tenant_id, case_id, actor_user_id, action)
  VALUES (v_ctx.tenant_id, v_id, v_ctx.actor_id, 'case_started');

  RETURN pg_catalog.jsonb_build_object('id', v_id);
END;
$$;

COMMENT ON FUNCTION tenant_guard.start_sealed_care_case(UUID, UUID, UUID, TEXT) IS
  'Human command (AL-2899): starts a sealed case about a worker with the caller as its first lead. The same request again answers with that case. Refuses a login that is linked to the worker.';
REVOKE ALL ON FUNCTION tenant_guard.start_sealed_care_case(UUID, UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.start_sealed_care_case(UUID, UUID, UUID, TEXT) TO authenticated;

CREATE FUNCTION tenant_guard.add_sealed_care_entry(
  p_tenant_id UUID,
  p_case_id UUID,
  p_request_id UUID,
  p_content TEXT,
  p_corrects_no INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_content TEXT;
  v_standing TEXT;
  v_saved RECORD;
  v_no INTEGER;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'care.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'care.access');

  IF p_request_id IS NULL THEN
    RAISE EXCEPTION 'A request id is required' USING ERRCODE = '22023';
  END IF;

  v_content := pg_catalog.regexp_replace(COALESCE(p_content, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g');
  IF pg_catalog.char_length(v_content) NOT BETWEEN 1 AND 20000 THEN
    RAISE EXCEPTION 'A note of at most 20000 characters is required' USING ERRCODE = '22023';
  END IF;

  v_standing := tenant_guard.lock_sealed_care_case(v_ctx.tenant_id, p_case_id, v_ctx.actor_id);
  IF v_standing = 'emergency' THEN
    RAISE EXCEPTION 'Emergency access is read only'
      USING ERRCODE = '55000', HINT = 'SEALED_CARE_READ_ONLY';
  END IF;

  SELECT en.entry_no, en.corrects_no, en.author_user_id, en.content INTO v_saved
    FROM private.sealed_care_entries AS en
   WHERE en.tenant_id = v_ctx.tenant_id
     AND en.case_id = p_case_id
     AND en.request_id = p_request_id;
  IF FOUND THEN
    IF v_saved.author_user_id <> v_ctx.actor_id
       OR v_saved.content <> v_content
       OR v_saved.corrects_no IS DISTINCT FROM p_corrects_no THEN
      RAISE EXCEPTION 'This request id was used for something else'
        USING ERRCODE = '55000', HINT = 'SEALED_CARE_REQUEST_REUSED';
    END IF;

    RETURN pg_catalog.jsonb_build_object('entry_no', v_saved.entry_no);
  END IF;

  IF EXISTS (
    SELECT 1 FROM private.sealed_care_cases AS c
     WHERE c.tenant_id = v_ctx.tenant_id AND c.id = p_case_id AND c.closed_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'This case is closed'
      USING ERRCODE = '55000', HINT = 'SEALED_CARE_CLOSED';
  END IF;

  IF p_corrects_no IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM private.sealed_care_entries AS en
     WHERE en.tenant_id = v_ctx.tenant_id AND en.case_id = p_case_id AND en.entry_no = p_corrects_no
  ) THEN
    RAISE EXCEPTION 'The entry to correct is not in this case' USING ERRCODE = '22023';
  END IF;

  SELECT COALESCE(pg_catalog.max(en.entry_no), 0) + 1 INTO v_no
    FROM private.sealed_care_entries AS en
   WHERE en.tenant_id = v_ctx.tenant_id AND en.case_id = p_case_id;

  INSERT INTO private.sealed_care_entries (
    tenant_id, case_id, request_id, entry_no, corrects_no, author_user_id, author_name_snapshot, content
  )
  VALUES (
    v_ctx.tenant_id, p_case_id, p_request_id, v_no, p_corrects_no, v_ctx.actor_id,
    private.profile_display_name(v_ctx.actor_id), v_content
  );

  INSERT INTO private.sealed_care_log (tenant_id, case_id, actor_user_id, action)
  VALUES (v_ctx.tenant_id, p_case_id, v_ctx.actor_id, 'entry_added');

  RETURN pg_catalog.jsonb_build_object('entry_no', v_no);
END;
$$;

COMMENT ON FUNCTION tenant_guard.add_sealed_care_entry(UUID, UUID, UUID, TEXT, INTEGER) IS
  'Human command (AL-2899): a participant adds a note to an open sealed case, or a note that corrects an earlier one. The same request again answers with the saved note. Nothing changes or deletes a note.';
REVOKE ALL ON FUNCTION tenant_guard.add_sealed_care_entry(UUID, UUID, UUID, TEXT, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.add_sealed_care_entry(UUID, UUID, UUID, TEXT, INTEGER) TO authenticated;

CREATE FUNCTION tenant_guard.set_sealed_care_participant(
  p_tenant_id UUID,
  p_case_id UUID,
  p_user_id UUID,
  p_care_role TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_standing TEXT;
  v_current RECORD;
  v_on BOOLEAN;
  v_missionary_id UUID;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'care.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'care.access');

  IF p_user_id IS NULL
     OR (p_care_role IS NOT NULL AND p_care_role NOT IN ('lead', 'counselor', 'carer')) THEN
    RAISE EXCEPTION 'A person and a care role are required' USING ERRCODE = '22023';
  END IF;

  IF tenant_guard.sealed_care_standing(v_ctx.tenant_id, p_case_id, v_ctx.actor_id) IS NULL THEN
    RAISE EXCEPTION 'Not found' USING ERRCODE = 'P0002';
  END IF;

  PERFORM 1
     FROM authz.memberships AS m
    WHERE m.tenant_id = v_ctx.tenant_id AND m.user_id = p_user_id
    ORDER BY m.id
      FOR SHARE;

  v_standing := tenant_guard.lock_sealed_care_case(v_ctx.tenant_id, p_case_id, v_ctx.actor_id);
  IF v_standing <> 'lead' THEN
    RAISE EXCEPTION 'Only a lead of this case can do this'
      USING ERRCODE = '55000', HINT = 'SEALED_CARE_LEAD_ONLY';
  END IF;

  IF tenant_guard.sealed_care_awaits_review(v_ctx.tenant_id, p_case_id, v_ctx.actor_id) THEN
    RAISE EXCEPTION 'Your emergency access to this case waits for its review'
      USING ERRCODE = '55000', HINT = 'SEALED_CARE_REVIEW_FIRST';
  END IF;

  SELECT pt.id, pt.care_role INTO v_current
    FROM private.sealed_care_participants AS pt
   WHERE pt.tenant_id = v_ctx.tenant_id
     AND pt.case_id = p_case_id
     AND pt.user_id = p_user_id
     AND pt.left_at IS NULL;
  v_on := FOUND;

  IF (NOT v_on AND p_care_role IS NULL) OR (v_on AND v_current.care_role = p_care_role) THEN
    RETURN pg_catalog.jsonb_build_object('changed', false);
  END IF;

  IF p_care_role IS NOT NULL THEN
    SELECT c.missionary_id INTO v_missionary_id
      FROM private.sealed_care_cases AS c
     WHERE c.tenant_id = v_ctx.tenant_id AND c.id = p_case_id;

    IF NOT tenant_guard.sealed_care_person_is_live(v_ctx.tenant_id, v_missionary_id, p_user_id) THEN
      RAISE EXCEPTION 'This person cannot be on this case'
        USING ERRCODE = '55000', HINT = 'SEALED_CARE_PERSON';
    END IF;
  END IF;

  IF v_on AND v_current.care_role = 'lead'
     AND NOT tenant_guard.sealed_care_has_live_participant(v_ctx.tenant_id, p_case_id, p_user_id, 'lead') THEN
    RAISE EXCEPTION 'A sealed case keeps at least one lead'
      USING ERRCODE = '55000', HINT = 'SEALED_CARE_LAST_LEAD';
  END IF;

  IF v_on THEN
    UPDATE private.sealed_care_participants AS pt
       SET left_at = pg_catalog.clock_timestamp(), removed_by = v_ctx.actor_id
     WHERE pt.tenant_id = v_ctx.tenant_id AND pt.id = v_current.id;
  END IF;

  IF p_care_role IS NOT NULL THEN
    INSERT INTO private.sealed_care_participants (tenant_id, case_id, user_id, care_role, added_by)
    VALUES (v_ctx.tenant_id, p_case_id, p_user_id, p_care_role, v_ctx.actor_id);
  END IF;

  INSERT INTO private.sealed_care_log (tenant_id, case_id, actor_user_id, action, person_user_id, care_role)
  VALUES (
    v_ctx.tenant_id, p_case_id, v_ctx.actor_id,
    CASE
      WHEN p_care_role IS NULL THEN 'participant_removed'
      WHEN v_on THEN 'participant_changed'
      ELSE 'participant_added'
    END,
    p_user_id, COALESCE(p_care_role, v_current.care_role)
  );

  RETURN pg_catalog.jsonb_build_object('changed', true);
END;
$$;

COMMENT ON FUNCTION tenant_guard.set_sealed_care_participant(UUID, UUID, UUID, TEXT) IS
  'Human command (AL-2899): a lead adds a person to a sealed case, changes their care role, or removes them with a NULL role. One lead with live access always stays. A lead whose own emergency access to the case waits for its review can change nobody.';
REVOKE ALL ON FUNCTION tenant_guard.set_sealed_care_participant(UUID, UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.set_sealed_care_participant(UUID, UUID, UUID, TEXT) TO authenticated;

CREATE FUNCTION tenant_guard.set_sealed_care_case_closed(
  p_tenant_id UUID,
  p_case_id UUID,
  p_closed BOOLEAN
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_standing TEXT;
  v_closed BOOLEAN;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'care.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'care.access');

  IF p_closed IS NULL THEN
    RAISE EXCEPTION 'Say whether the case is closed or reopened' USING ERRCODE = '22023';
  END IF;

  v_standing := tenant_guard.lock_sealed_care_case(v_ctx.tenant_id, p_case_id, v_ctx.actor_id);
  IF v_standing <> 'lead' THEN
    RAISE EXCEPTION 'Only a lead of this case can do this'
      USING ERRCODE = '55000', HINT = 'SEALED_CARE_LEAD_ONLY';
  END IF;

  IF p_closed AND tenant_guard.sealed_care_awaits_review(v_ctx.tenant_id, p_case_id, v_ctx.actor_id) THEN
    RAISE EXCEPTION 'Your emergency access to this case waits for its review'
      USING ERRCODE = '55000', HINT = 'SEALED_CARE_REVIEW_FIRST';
  END IF;

  SELECT c.closed_at IS NOT NULL INTO v_closed
    FROM private.sealed_care_cases AS c
   WHERE c.tenant_id = v_ctx.tenant_id AND c.id = p_case_id;
  IF v_closed = p_closed THEN
    RETURN pg_catalog.jsonb_build_object('changed', false);
  END IF;

  UPDATE private.sealed_care_cases AS c
     SET closed_at = CASE WHEN p_closed THEN pg_catalog.clock_timestamp() END
   WHERE c.tenant_id = v_ctx.tenant_id AND c.id = p_case_id;

  INSERT INTO private.sealed_care_log (tenant_id, case_id, actor_user_id, action)
  VALUES (
    v_ctx.tenant_id, p_case_id, v_ctx.actor_id,
    CASE WHEN p_closed THEN 'case_closed' ELSE 'case_reopened' END
  );

  RETURN pg_catalog.jsonb_build_object('changed', true);
END;
$$;

COMMENT ON FUNCTION tenant_guard.set_sealed_care_case_closed(UUID, UUID, BOOLEAN) IS
  'Human command (AL-2899): a lead closes or reopens a sealed case. A closed case stays sealed and takes no new notes. A lead whose own emergency access to the case waits for its review cannot close it.';
REVOKE ALL ON FUNCTION tenant_guard.set_sealed_care_case_closed(UUID, UUID, BOOLEAN)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.set_sealed_care_case_closed(UUID, UUID, BOOLEAN) TO authenticated;

CREATE FUNCTION tenant_guard.start_sealed_care_emergency(
  p_tenant_id UUID,
  p_personnel_id UUID,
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
  v_id UUID;
  v_now TIMESTAMPTZ;
  v_opened INTEGER;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'care.access');
  PERFORM private.require_fresh_staff_proof(v_ctx.tenant_id, v_ctx.actor_id);
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'care.access');

  IF p_request_id IS NULL THEN
    RAISE EXCEPTION 'A request id is required' USING ERRCODE = '22023';
  END IF;

  v_reason := pg_catalog.btrim(pg_catalog.regexp_replace(COALESCE(pg_catalog.normalize(p_reason), ''), '[[:space:]]+', ' ', 'g'));
  IF pg_catalog.char_length(v_reason) > 1000
     OR pg_catalog.char_length(pg_catalog.regexp_replace(v_reason, '[^[:alpha:]]', '', 'g')) < 20 THEN
    RAISE EXCEPTION 'A reason in a full sentence is required' USING ERRCODE = '22023';
  END IF;

  PERFORM 1
     FROM public.missionaries AS m
    WHERE m.tenant_id = v_ctx.tenant_id AND m.id = p_personnel_id
      FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Not found' USING ERRCODE = 'P0002';
  END IF;

  IF private.care_worker_is_user(v_ctx.tenant_id, p_personnel_id, v_ctx.actor_id) THEN
    RAISE EXCEPTION 'This is your own record'
      USING ERRCODE = '55000', HINT = 'SEALED_CARE_OWN_RECORD';
  END IF;

  v_now := pg_catalog.clock_timestamp();

  INSERT INTO private.sealed_care_emergencies (
    tenant_id, missionary_id, user_id, request_id, reason, started_at, expires_at
  )
  VALUES (
    v_ctx.tenant_id, p_personnel_id, v_ctx.actor_id, p_request_id, v_reason, v_now, v_now + INTERVAL '24 hours'
  )
  ON CONFLICT (tenant_id, user_id, request_id) DO NOTHING
  RETURNING id INTO v_id;

  IF v_id IS NULL THEN
    SELECT e.id, e.started_at,
           (
             SELECT pg_catalog.count(r.case_id)
               FROM private.sealed_care_emergency_reviews AS r
              WHERE r.tenant_id = e.tenant_id AND r.emergency_id = e.id
           )
      INTO v_id, v_now, v_opened
      FROM private.sealed_care_emergencies AS e
     WHERE e.tenant_id = v_ctx.tenant_id
       AND e.user_id = v_ctx.actor_id
       AND e.request_id = p_request_id
       AND e.missionary_id = p_personnel_id
       AND e.reason = v_reason;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'This request id was used for something else'
        USING ERRCODE = '55000', HINT = 'SEALED_CARE_REQUEST_REUSED';
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'id', v_id,
      'expires_at', v_now + INTERVAL '24 hours',
      'opened', v_opened
    );
  END IF;

  INSERT INTO private.sealed_care_emergency_reviews (tenant_id, emergency_id, case_id)
  SELECT c.tenant_id, v_id, c.id
    FROM private.sealed_care_cases AS c
   WHERE c.tenant_id = v_ctx.tenant_id
     AND c.missionary_id = p_personnel_id
     AND NOT EXISTS (
       SELECT 1
         FROM private.sealed_care_participants AS pt
        WHERE pt.tenant_id = c.tenant_id
          AND pt.case_id = c.id
          AND pt.user_id = v_ctx.actor_id
          AND pt.left_at IS NULL
     );
  GET DIAGNOSTICS v_opened = ROW_COUNT;

  IF v_opened = 0 THEN
    INSERT INTO private.sealed_care_emergency_reviews (tenant_id, emergency_id)
    VALUES (v_ctx.tenant_id, v_id);
  END IF;

  INSERT INTO private.sealed_care_log (tenant_id, case_id, emergency_id, actor_user_id, action)
  SELECT r.tenant_id, r.case_id, r.emergency_id, v_ctx.actor_id, 'emergency_started'
    FROM private.sealed_care_emergency_reviews AS r
   WHERE r.tenant_id = v_ctx.tenant_id AND r.emergency_id = v_id;

  RETURN pg_catalog.jsonb_build_object(
    'id', v_id,
    'expires_at', v_now + INTERVAL '24 hours',
    'opened', v_opened
  );
END;
$$;

COMMENT ON FUNCTION tenant_guard.start_sealed_care_emergency(UUID, UUID, UUID, TEXT) IS
  'Human command (AL-2899): opens the sealed cases of one worker that the caller is not on, read only and for 24 hours. Needs a fresh staff proof and a reason in a full sentence. Records the use and leaves an open review in the same transaction, also when there is no case. The same request again answers with that use.';
REVOKE ALL ON FUNCTION tenant_guard.start_sealed_care_emergency(UUID, UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.start_sealed_care_emergency(UUID, UUID, UUID, TEXT) TO authenticated;

CREATE FUNCTION tenant_guard.end_sealed_care_emergency(
  p_tenant_id UUID,
  p_emergency_id UUID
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
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'care.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'care.access');

  UPDATE private.sealed_care_emergencies AS e
     SET ended_at = pg_catalog.clock_timestamp()
   WHERE e.tenant_id = v_ctx.tenant_id
     AND e.id = p_emergency_id
     AND e.user_id = v_ctx.actor_id
     AND e.ended_at IS NULL
     AND e.expires_at > pg_catalog.clock_timestamp();
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('changed', false);
  END IF;

  INSERT INTO private.sealed_care_log (tenant_id, case_id, emergency_id, actor_user_id, action)
  SELECT r.tenant_id, r.case_id, r.emergency_id, v_ctx.actor_id, 'emergency_ended'
    FROM private.sealed_care_emergency_reviews AS r
   WHERE r.tenant_id = v_ctx.tenant_id AND r.emergency_id = p_emergency_id;

  RETURN pg_catalog.jsonb_build_object('changed', true);
END;
$$;

COMMENT ON FUNCTION tenant_guard.end_sealed_care_emergency(UUID, UUID) IS
  'Human command (AL-2899): the person who uses emergency access ends it before the 24 hours are over. Any other id changes nothing and says so.';
REVOKE ALL ON FUNCTION tenant_guard.end_sealed_care_emergency(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.end_sealed_care_emergency(UUID, UUID) TO authenticated;

CREATE FUNCTION tenant_guard.take_over_sealed_care_case(
  p_tenant_id UUID,
  p_case_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_standing TEXT;
  v_emergency_id UUID;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'care.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'care.access');

  v_standing := tenant_guard.lock_sealed_care_case(v_ctx.tenant_id, p_case_id, v_ctx.actor_id);

  IF v_standing <> 'emergency'
     OR tenant_guard.sealed_care_has_live_participant(v_ctx.tenant_id, p_case_id, NULL, 'lead') THEN
    RAISE EXCEPTION 'This case cannot be taken over'
      USING ERRCODE = '55000', HINT = 'SEALED_CARE_HAS_LEAD';
  END IF;

  v_emergency_id := tenant_guard.sealed_care_use_to_take_over(v_ctx.tenant_id, p_case_id, v_ctx.actor_id);
  IF v_emergency_id IS NULL THEN
    RAISE EXCEPTION 'This use of emergency access was already reviewed'
      USING ERRCODE = '55000', HINT = 'SEALED_CARE_USE_REVIEWED';
  END IF;

  INSERT INTO private.sealed_care_participants (tenant_id, case_id, user_id, care_role, added_by)
  VALUES (v_ctx.tenant_id, p_case_id, v_ctx.actor_id, 'lead', v_ctx.actor_id);

  UPDATE private.sealed_care_emergency_reviews AS r
     SET taken_over_at = pg_catalog.clock_timestamp()
   WHERE r.tenant_id = v_ctx.tenant_id
     AND r.emergency_id = v_emergency_id
     AND r.case_id = p_case_id;

  INSERT INTO private.sealed_care_log (tenant_id, case_id, emergency_id, actor_user_id, action)
  VALUES (v_ctx.tenant_id, p_case_id, v_emergency_id, v_ctx.actor_id, 'case_taken_over');

  RETURN pg_catalog.jsonb_build_object('changed', true);
END;
$$;

COMMENT ON FUNCTION tenant_guard.take_over_sealed_care_case(UUID, UUID) IS
  'Human command (AL-2899): somebody with open emergency access becomes lead of a sealed case that has no lead with live Member Care access left. Only while the review of that access is still open, so that every take-over is reviewed.';
REVOKE ALL ON FUNCTION tenant_guard.take_over_sealed_care_case(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.take_over_sealed_care_case(UUID, UUID) TO authenticated;

CREATE FUNCTION tenant_guard.review_sealed_care_emergency(
  p_tenant_id UUID,
  p_review_id UUID,
  p_note TEXT,
  p_saw_take_over BOOLEAN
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
  v_audience TEXT;
  v_review_ids UUID[];
  v_settled RECORD;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'care.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'care.access');

  v_note := pg_catalog.regexp_replace(COALESCE(p_note, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g');
  IF pg_catalog.char_length(v_note) NOT BETWEEN 1 AND 1000 THEN
    RAISE EXCEPTION 'A note of at most 1000 characters is required' USING ERRCODE = '22023';
  END IF;

  IF tenant_guard.sealed_care_review_audience(v_ctx.tenant_id, p_review_id, v_ctx.actor_id) IS NULL THEN
    RAISE EXCEPTION 'Not found' USING ERRCODE = 'P0002';
  END IF;

  v_review_ids := ARRAY(
    SELECT r.id
      FROM private.sealed_care_emergency_reviews AS r
     WHERE r.tenant_id = v_ctx.tenant_id
       AND r.emergency_id = (
         SELECT asked.emergency_id
           FROM private.sealed_care_emergency_reviews AS asked
          WHERE asked.tenant_id = v_ctx.tenant_id AND asked.id = p_review_id
       )
       AND (
         r.id = p_review_id
         OR tenant_guard.sealed_care_review_audience(r.tenant_id, r.id, v_ctx.actor_id) = 'carer'
       )
  );

  PERFORM 1
     FROM private.sealed_care_cases AS c
    WHERE c.tenant_id = v_ctx.tenant_id
      AND c.id IN (
        SELECT r.case_id
          FROM private.sealed_care_emergency_reviews AS r
         WHERE r.tenant_id = v_ctx.tenant_id AND r.id = ANY (v_review_ids)
      )
    ORDER BY c.id
      FOR KEY SHARE OF c;

  PERFORM 1
     FROM private.sealed_care_emergency_reviews AS r
    WHERE r.tenant_id = v_ctx.tenant_id AND r.id = ANY (v_review_ids)
    ORDER BY r.id
      FOR UPDATE;

  v_audience := tenant_guard.sealed_care_review_audience(v_ctx.tenant_id, p_review_id, v_ctx.actor_id);
  IF v_audience IS NULL THEN
    RAISE EXCEPTION 'Not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_audience = 'participant' AND p_saw_take_over IS DISTINCT FROM (
    SELECT r.taken_over_at IS NOT NULL
      FROM private.sealed_care_emergency_reviews AS r
     WHERE r.tenant_id = v_ctx.tenant_id AND r.id = p_review_id
  ) THEN
    RAISE EXCEPTION 'This changed after it was read'
      USING ERRCODE = '55000', HINT = 'SEALED_CARE_REVIEW_CHANGED';
  END IF;

  FOR v_settled IN
    UPDATE private.sealed_care_emergency_reviews AS r
       SET reviewed_at = pg_catalog.clock_timestamp(),
           reviewed_by = v_ctx.actor_id,
           review_note = v_note
     WHERE r.tenant_id = v_ctx.tenant_id
       AND r.id = ANY (v_review_ids)
       AND (
         r.id = p_review_id
         OR tenant_guard.sealed_care_review_audience(r.tenant_id, r.id, v_ctx.actor_id) = 'carer'
       )
    RETURNING r.tenant_id, r.case_id, r.emergency_id
  LOOP
    INSERT INTO private.sealed_care_log (tenant_id, case_id, emergency_id, actor_user_id, action)
    VALUES (v_settled.tenant_id, v_settled.case_id, v_settled.emergency_id, v_ctx.actor_id, 'emergency_reviewed');
  END LOOP;

  RETURN pg_catalog.jsonb_build_object('changed', true);
END;
$$;

COMMENT ON FUNCTION tenant_guard.review_sealed_care_emergency(UUID, UUID, TEXT, BOOLEAN) IS
  'Human command (AL-2899): a participant, or another carer when no other participant is left, marks a use of emergency access as reviewed with a note. The review also settles the cases of that use which have no other participant left. A participant says whether they read of a take-over; when that has changed, nothing is settled. Never the person who used it.';
REVOKE ALL ON FUNCTION tenant_guard.review_sealed_care_emergency(UUID, UUID, TEXT, BOOLEAN)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.review_sealed_care_emergency(UUID, UUID, TEXT, BOOLEAN) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

-- 3. Wrappers for the Data API. They run as the caller and take the tenant from the request.

CREATE FUNCTION public.sealed_care_cases(
  p_personnel_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.sealed_care_cases(authz.current_tenant_id(), p_personnel_id);
$$;
COMMENT ON FUNCTION public.sealed_care_cases(UUID) IS
  'Wrapper of tenant_guard.sealed_care_cases for the Data API (AL-2899). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.sealed_care_cases(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.sealed_care_cases(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.sealed_care_cases(UUID) TO authenticated;

CREATE FUNCTION public.sealed_care_case(
  p_case_id UUID,
  p_before_no INTEGER
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.sealed_care_case(authz.current_tenant_id(), p_case_id, p_before_no);
$$;
COMMENT ON FUNCTION public.sealed_care_case(UUID, INTEGER) IS
  'Wrapper of tenant_guard.sealed_care_case for the Data API (AL-2899). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.sealed_care_case(UUID, INTEGER) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.sealed_care_case(UUID, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.sealed_care_case(UUID, INTEGER) TO authenticated;

CREATE FUNCTION public.sealed_care_case_log(
  p_case_id UUID,
  p_before TIMESTAMPTZ,
  p_before_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.sealed_care_case_log(authz.current_tenant_id(), p_case_id, p_before, p_before_id);
$$;
COMMENT ON FUNCTION public.sealed_care_case_log(UUID, TIMESTAMPTZ, UUID) IS
  'Wrapper of tenant_guard.sealed_care_case_log for the Data API (AL-2899). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.sealed_care_case_log(UUID, TIMESTAMPTZ, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.sealed_care_case_log(UUID, TIMESTAMPTZ, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.sealed_care_case_log(UUID, TIMESTAMPTZ, UUID) TO authenticated;

CREATE FUNCTION public.sealed_care_people(
  p_case_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.sealed_care_people(authz.current_tenant_id(), p_case_id);
$$;
COMMENT ON FUNCTION public.sealed_care_people(UUID) IS
  'Wrapper of tenant_guard.sealed_care_people for the Data API (AL-2899). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.sealed_care_people(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.sealed_care_people(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.sealed_care_people(UUID) TO authenticated;

CREATE FUNCTION public.sealed_care_reviews()
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.sealed_care_reviews(authz.current_tenant_id());
$$;
COMMENT ON FUNCTION public.sealed_care_reviews() IS
  'Wrapper of tenant_guard.sealed_care_reviews for the Data API (AL-2899). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.sealed_care_reviews() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.sealed_care_reviews()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.sealed_care_reviews() TO authenticated;

CREATE FUNCTION public.start_sealed_care_case(
  p_personnel_id UUID,
  p_request_id UUID,
  p_purpose TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.start_sealed_care_case(authz.current_tenant_id(), p_personnel_id, p_request_id, p_purpose);
$$;
COMMENT ON FUNCTION public.start_sealed_care_case(UUID, UUID, TEXT) IS
  'Wrapper of tenant_guard.start_sealed_care_case for the Data API (AL-2899). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.start_sealed_care_case(UUID, UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.start_sealed_care_case(UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.start_sealed_care_case(UUID, UUID, TEXT) TO authenticated;

CREATE FUNCTION public.add_sealed_care_entry(
  p_case_id UUID,
  p_request_id UUID,
  p_content TEXT,
  p_corrects_no INTEGER
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.add_sealed_care_entry(authz.current_tenant_id(), p_case_id, p_request_id, p_content, p_corrects_no);
$$;
COMMENT ON FUNCTION public.add_sealed_care_entry(UUID, UUID, TEXT, INTEGER) IS
  'Wrapper of tenant_guard.add_sealed_care_entry for the Data API (AL-2899). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.add_sealed_care_entry(UUID, UUID, TEXT, INTEGER) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.add_sealed_care_entry(UUID, UUID, TEXT, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.add_sealed_care_entry(UUID, UUID, TEXT, INTEGER) TO authenticated;

CREATE FUNCTION public.set_sealed_care_participant(
  p_case_id UUID,
  p_user_id UUID,
  p_care_role TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.set_sealed_care_participant(authz.current_tenant_id(), p_case_id, p_user_id, p_care_role);
$$;
COMMENT ON FUNCTION public.set_sealed_care_participant(UUID, UUID, TEXT) IS
  'Wrapper of tenant_guard.set_sealed_care_participant for the Data API (AL-2899). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.set_sealed_care_participant(UUID, UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.set_sealed_care_participant(UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_sealed_care_participant(UUID, UUID, TEXT) TO authenticated;

CREATE FUNCTION public.set_sealed_care_case_closed(
  p_case_id UUID,
  p_closed BOOLEAN
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.set_sealed_care_case_closed(authz.current_tenant_id(), p_case_id, p_closed);
$$;
COMMENT ON FUNCTION public.set_sealed_care_case_closed(UUID, BOOLEAN) IS
  'Wrapper of tenant_guard.set_sealed_care_case_closed for the Data API (AL-2899). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.set_sealed_care_case_closed(UUID, BOOLEAN) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.set_sealed_care_case_closed(UUID, BOOLEAN)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_sealed_care_case_closed(UUID, BOOLEAN) TO authenticated;

CREATE FUNCTION public.start_sealed_care_emergency(
  p_personnel_id UUID,
  p_request_id UUID,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.start_sealed_care_emergency(authz.current_tenant_id(), p_personnel_id, p_request_id, p_reason);
$$;
COMMENT ON FUNCTION public.start_sealed_care_emergency(UUID, UUID, TEXT) IS
  'Wrapper of tenant_guard.start_sealed_care_emergency for the Data API (AL-2899). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.start_sealed_care_emergency(UUID, UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.start_sealed_care_emergency(UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.start_sealed_care_emergency(UUID, UUID, TEXT) TO authenticated;

CREATE FUNCTION public.end_sealed_care_emergency(
  p_emergency_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.end_sealed_care_emergency(authz.current_tenant_id(), p_emergency_id);
$$;
COMMENT ON FUNCTION public.end_sealed_care_emergency(UUID) IS
  'Wrapper of tenant_guard.end_sealed_care_emergency for the Data API (AL-2899). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.end_sealed_care_emergency(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.end_sealed_care_emergency(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.end_sealed_care_emergency(UUID) TO authenticated;

CREATE FUNCTION public.take_over_sealed_care_case(
  p_case_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.take_over_sealed_care_case(authz.current_tenant_id(), p_case_id);
$$;
COMMENT ON FUNCTION public.take_over_sealed_care_case(UUID) IS
  'Wrapper of tenant_guard.take_over_sealed_care_case for the Data API (AL-2899). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.take_over_sealed_care_case(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.take_over_sealed_care_case(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.take_over_sealed_care_case(UUID) TO authenticated;

CREATE FUNCTION public.review_sealed_care_emergency(
  p_review_id UUID,
  p_note TEXT,
  p_saw_take_over BOOLEAN
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.review_sealed_care_emergency(
    authz.current_tenant_id(), p_review_id, p_note, p_saw_take_over
  );
$$;
COMMENT ON FUNCTION public.review_sealed_care_emergency(UUID, TEXT, BOOLEAN) IS
  'Wrapper of tenant_guard.review_sealed_care_emergency for the Data API (AL-2899). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.review_sealed_care_emergency(UUID, TEXT, BOOLEAN) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.review_sealed_care_emergency(UUID, TEXT, BOOLEAN)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.review_sealed_care_emergency(UUID, TEXT, BOOLEAN) TO authenticated;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
