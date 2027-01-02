-- AL-2687 (WP14, Member Care part 2 of 2; Phase 10 PRD, sensitive_read_audit):
-- the readers of the Member Care directory, dashboard and worker profile, which
-- record who was shown whose care record in the call that answers it.
--
-- 1. tenant_guard.read_member_care_profile: one worker's profile, or an older
--    page of one of its sections. One line for each call.
-- 2. tenant_guard.read_member_care_overview: the directory, and with its
--    argument true the dashboard. One line for each worker in the answer.
-- 3. public.member_care_directory_rows may also be run by tenant_guard, so that
--    the worker's own row is read in the same call.
--
-- The lines name the worker's Party. They show to care.access, never what was
-- read. Both readers need care.access on a live assignment in the organization
-- of the request: Security Clearance and a support grant do not count. What they
-- answer is what the row policies of the four member_care_* tables let the same
-- person read, a carer's own private notes included and nobody else's.
--
-- This is the first half of a change in two releases. The running release reads
-- the four tables and the directory itself, so authenticated keeps those grants
-- here, and a read that goes past the two readers leaves no line. A later
-- release takes the grants away, once no supported build uses them.
--
-- It needs 20270357366944_al2687_sealed_care_read_audit.sql. No row changes. It takes no
-- lock on a table of the business; lock_timeout = '5s' bounds the rest.
--
-- Recovery. The file is one transaction. A second run stops at the first CREATE
-- FUNCTION (42723) and changes nothing. This file has committed when this
-- read-only check is true:
-- Check begins
-- SELECT pg_catalog.to_regprocedure('public.read_member_care_overview(boolean)') IS NOT NULL AS committed;
-- Check ends
-- Then follow the steps of docs/ops/release-job.md, "If the migration
-- committed but its ledger row is missing", with this check and this file's
-- version in place of the section's own.
--
-- Down: the rollback_ file of the same name, after the applications that call
-- the readers are gone. The lines stay.

BEGIN;
SET LOCAL lock_timeout = '5s';

GRANT EXECUTE ON FUNCTION public.member_care_directory_rows(UUID, UUID, INTEGER) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.read_member_care_profile(
  p_tenant_id UUID,
  p_personnel_id UUID,
  p_section TEXT,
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
  v_party_id UUID;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'care.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'care.access');

  IF p_section <> ALL (ARRAY['activities', 'thread', 'privateNotes', 'goals', 'requirements'])
     OR (p_before IS NULL) <> (p_before_id IS NULL)
     OR (p_section IS NULL AND p_before IS NOT NULL) THEN
    RAISE EXCEPTION 'Unknown page of the profile' USING ERRCODE = '22023';
  END IF;

  SELECT m.party_id INTO v_party_id
    FROM public.missionaries AS m
   WHERE m.tenant_id = v_ctx.tenant_id AND m.id = p_personnel_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Not found' USING ERRCODE = 'P0002';
  END IF;

  PERFORM tenant_guard.record_care_reads(v_ctx, ARRAY[v_party_id], 'member_care_profile');

  RETURN pg_catalog.jsonb_build_object(
    'person', (
      SELECT pg_catalog.to_jsonb(d)
        FROM public.member_care_directory_rows(v_ctx.tenant_id, p_personnel_id, 1) AS d
    ),
    'open_goals', (
      SELECT pg_catalog.count(*)
        FROM public.member_care_goals AS g
       WHERE g.tenant_id = v_ctx.tenant_id
         AND g.missionary_id = p_personnel_id
         AND g.status <> 'completed'
    ),
    'sections', (
      SELECT pg_catalog.jsonb_object_agg(section.key, section.value)
        FROM pg_catalog.jsonb_each(pg_catalog.jsonb_build_object(
        'activities', CASE WHEN p_section IS NULL OR p_section = 'activities' THEN (
          SELECT pg_catalog.jsonb_build_object(
                   'rows', COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(page) - 'place' ORDER BY page.place)
                     FILTER (WHERE page.place <= 50), '[]'::JSONB),
                   'has_more', pg_catalog.count(*) > 50
                 )
            FROM (
              SELECT r.id, r.missionary_id, r.author_user_id, r.author_name_snapshot, r.type, r.title, r.description, r.occurred_at,
                     pg_catalog.row_number() OVER (ORDER BY r.occurred_at DESC, r.id DESC) AS place
                FROM public.member_care_activities AS r
               WHERE r.tenant_id = v_ctx.tenant_id
                 AND r.missionary_id = p_personnel_id
                 AND r.title IS DISTINCT FROM 'Care thread update'
                 AND (p_before IS NULL OR (r.occurred_at, r.id) < (p_before, p_before_id))
               ORDER BY r.occurred_at DESC, r.id DESC
               LIMIT 51
            ) AS page
        ) END,
        'thread', CASE WHEN p_section IS NULL OR p_section = 'thread' THEN (
          SELECT pg_catalog.jsonb_build_object(
                   'rows', COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(page) - 'place' ORDER BY page.place)
                     FILTER (WHERE page.place <= 50), '[]'::JSONB),
                   'has_more', pg_catalog.count(*) > 50
                 )
            FROM (
              SELECT r.id, r.missionary_id, r.author_user_id, r.author_name_snapshot, r.type, r.title, r.description, r.occurred_at,
                     pg_catalog.row_number() OVER (ORDER BY r.occurred_at DESC, r.id DESC) AS place
                FROM public.member_care_activities AS r
               WHERE r.tenant_id = v_ctx.tenant_id
                 AND r.missionary_id = p_personnel_id
                 AND r.title = 'Care thread update'
                 AND (p_before IS NULL OR (r.occurred_at, r.id) < (p_before, p_before_id))
               ORDER BY r.occurred_at DESC, r.id DESC
               LIMIT 51
            ) AS page
        ) END,
        'privateNotes', CASE WHEN p_section IS NULL OR p_section = 'privateNotes' THEN (
          SELECT pg_catalog.jsonb_build_object(
                   'rows', COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(page) - 'place' ORDER BY page.place)
                     FILTER (WHERE page.place <= 50), '[]'::JSONB),
                   'has_more', pg_catalog.count(*) > 50
                 )
            FROM (
              SELECT r.id, r.missionary_id, r.author_user_id, r.author_name_snapshot, r.content, r.created_at,
                     pg_catalog.row_number() OVER (ORDER BY r.created_at DESC, r.id DESC) AS place
                FROM public.member_care_private_notes AS r
               WHERE r.tenant_id = v_ctx.tenant_id
                 AND r.missionary_id = p_personnel_id
                 AND r.author_user_id = v_ctx.actor_id
                 AND (p_before IS NULL OR (r.created_at, r.id) < (p_before, p_before_id))
               ORDER BY r.created_at DESC, r.id DESC
               LIMIT 51
            ) AS page
        ) END,
        'goals', CASE WHEN p_section IS NULL OR p_section = 'goals' THEN (
          SELECT pg_catalog.jsonb_build_object(
                   'rows', COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(page) - 'place' ORDER BY page.place)
                     FILTER (WHERE page.place <= 50), '[]'::JSONB),
                   'has_more', pg_catalog.count(*) > 50
                 )
            FROM (
              SELECT r.id, r.missionary_id, r.title, r.status, r.target_date, r.updated_at,
                     pg_catalog.row_number() OVER (ORDER BY r.updated_at DESC, r.id DESC) AS place
                FROM public.member_care_goals AS r
               WHERE r.tenant_id = v_ctx.tenant_id
                 AND r.missionary_id = p_personnel_id
                 AND (p_before IS NULL OR (r.updated_at, r.id) < (p_before, p_before_id))
               ORDER BY r.updated_at DESC, r.id DESC
               LIMIT 51
            ) AS page
        ) END,
        'requirements', CASE WHEN p_section IS NULL OR p_section = 'requirements' THEN (
          SELECT pg_catalog.jsonb_build_object(
                   'rows', COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(page) - 'place' ORDER BY page.place)
                     FILTER (WHERE page.place <= 50), '[]'::JSONB),
                   'has_more', pg_catalog.count(*) > 50
                 )
            FROM (
              SELECT r.id, r.missionary_id, r.activity_type, r.interval_days, r.notes, r.updated_at,
                     pg_catalog.row_number() OVER (ORDER BY r.updated_at DESC, r.id DESC) AS place
                FROM public.member_care_requirements AS r
               WHERE r.tenant_id = v_ctx.tenant_id
                 AND r.missionary_id = p_personnel_id
                 AND (p_before IS NULL OR (r.updated_at, r.id) < (p_before, p_before_id))
               ORDER BY r.updated_at DESC, r.id DESC
               LIMIT 51
            ) AS page
        ) END
        )) AS section
       WHERE section.value <> 'null'::JSONB
    )
  );
END;
$$;
COMMENT ON FUNCTION tenant_guard.read_member_care_profile(UUID, UUID, TEXT, TIMESTAMPTZ, UUID) IS
  'One worker''s Member Care profile, 50 rows of each section, or an older page of one section (AL-2687). Needs care.access and writes one care line in private.sensitive_read_audit in the same call. Private notes are the caller''s own.';
REVOKE ALL ON FUNCTION tenant_guard.read_member_care_profile(UUID, UUID, TEXT, TIMESTAMPTZ, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_member_care_profile(UUID, UUID, TEXT, TIMESTAMPTZ, UUID) TO authenticated;

CREATE FUNCTION tenant_guard.read_member_care_overview(
  p_tenant_id UUID,
  p_dashboard BOOLEAN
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
  v_goals JSONB;
  v_requirements JSONB;
  v_activities JSONB;
  v_last_contacts JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'care.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'care.access');
  IF p_dashboard IS NULL THEN
    RAISE EXCEPTION 'Say whether this is the dashboard' USING ERRCODE = '22023';
  END IF;

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(d)), '[]'::JSONB) INTO v_people
    FROM public.member_care_directory_rows(v_ctx.tenant_id, NULL, 250) AS d;

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'id', g.id, 'missionary_id', g.missionary_id, 'title', g.title,
           'status', g.status, 'target_date', g.target_date
         ) ORDER BY g.updated_at DESC, g.id), '[]'::JSONB)
    INTO v_goals
    FROM public.member_care_goals AS g
   WHERE g.tenant_id = v_ctx.tenant_id;

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'id', q.id, 'missionary_id', q.missionary_id, 'activity_type', q.activity_type,
           'interval_days', q.interval_days, 'notes', q.notes
         ) ORDER BY q.updated_at DESC, q.id), '[]'::JSONB)
    INTO v_requirements
    FROM public.member_care_requirements AS q
   WHERE q.tenant_id = v_ctx.tenant_id;

  IF p_dashboard THEN
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(latest) ORDER BY latest.occurred_at DESC, latest.id DESC), '[]'::JSONB)
      INTO v_activities
      FROM (
        SELECT a.id, a.missionary_id, a.author_user_id, a.author_name_snapshot, a.type, a.title, a.description, a.occurred_at
          FROM public.member_care_activities AS a
         WHERE a.tenant_id = v_ctx.tenant_id
         ORDER BY a.occurred_at DESC, a.id DESC
         LIMIT 500
      ) AS latest;

    SELECT COALESCE(pg_catalog.jsonb_object_agg(person.id, (
             SELECT COALESCE(pg_catalog.jsonb_object_agg(last.type, last.occurred_at), '{}'::JSONB)
               FROM (
                 SELECT a.type, pg_catalog.max(a.occurred_at) AS occurred_at
                   FROM public.member_care_activities AS a
                  WHERE a.tenant_id = v_ctx.tenant_id
                    AND a.missionary_id = person.id::UUID
                    AND (a.type <> 'pastoral_note' OR a.title IS DISTINCT FROM 'Care thread update')
                  GROUP BY a.type
               ) AS last
           )), '{}'::JSONB)
      INTO v_last_contacts
      FROM (SELECT p.row ->> 'id' AS id FROM pg_catalog.jsonb_array_elements(v_people) AS p (row)) AS person;
  END IF;

  -- The workers in the answer itself: each query above saw its own moment.
  PERFORM tenant_guard.record_care_reads(
    v_ctx,
    ARRAY(
      SELECT m.party_id
        FROM public.missionaries AS m
       WHERE m.tenant_id = v_ctx.tenant_id
         AND m.id IN (
           SELECT (p.row ->> 'id')::UUID FROM pg_catalog.jsonb_array_elements(v_people) AS p (row)
           UNION ALL
           SELECT (c.row ->> 'missionary_id')::UUID
             FROM pg_catalog.jsonb_array_elements(
                    v_goals || v_requirements || COALESCE(v_activities, '[]'::JSONB)
                  ) AS c (row)
         )
    ),
    CASE WHEN p_dashboard THEN 'member_care_dashboard' ELSE 'member_care_directory' END
  );

  RETURN pg_catalog.jsonb_build_object(
    'people', v_people,
    'goals', v_goals,
    'requirements', v_requirements,
    'activities', v_activities,
    'last_contacts', v_last_contacts
  );
END;
$$;
COMMENT ON FUNCTION tenant_guard.read_member_care_overview(UUID, BOOLEAN) IS
  'The Member Care directory, or with true the dashboard (AL-2687). Needs care.access and writes one care line in private.sensitive_read_audit for each worker in the answer, in the same call. Holds no private note and nothing of a sealed case.';
REVOKE ALL ON FUNCTION tenant_guard.read_member_care_overview(UUID, BOOLEAN)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_member_care_overview(UUID, BOOLEAN) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.read_member_care_profile(
  p_personnel_id UUID,
  p_section TEXT DEFAULT NULL,
  p_before TIMESTAMPTZ DEFAULT NULL,
  p_before_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_member_care_profile(authz.current_tenant_id(), p_personnel_id, p_section, p_before, p_before_id);
$$;
COMMENT ON FUNCTION public.read_member_care_profile(UUID, TEXT, TIMESTAMPTZ, UUID) IS
  'Wrapper of tenant_guard.read_member_care_profile for the Data API (AL-2687). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.read_member_care_profile(UUID, TEXT, TIMESTAMPTZ, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_member_care_profile(UUID, TEXT, TIMESTAMPTZ, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_member_care_profile(UUID, TEXT, TIMESTAMPTZ, UUID) TO authenticated;

CREATE FUNCTION public.read_member_care_overview(p_dashboard BOOLEAN)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_member_care_overview(authz.current_tenant_id(), p_dashboard);
$$;
COMMENT ON FUNCTION public.read_member_care_overview(BOOLEAN) IS
  'Wrapper of tenant_guard.read_member_care_overview for the Data API (AL-2687). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.read_member_care_overview(BOOLEAN) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_member_care_overview(BOOLEAN)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_member_care_overview(BOOLEAN) TO authenticated;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
