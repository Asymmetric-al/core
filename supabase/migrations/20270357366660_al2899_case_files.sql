-- AL-2899: files kept with a sealed Member Care case, on the private file store
-- of AL-2437.
--
-- 1. One row in private.file_kinds: 'sealed_care_file'. Whoever holds
--    care.access may start an upload; keeping it in a case and opening it ask
--    for more, because the kind's rule cannot name a case.
-- 2. private.sealed_care_files ties a kept file to one case. Only a participant
--    of an open case adds one. Only a participant, or somebody whose emergency
--    access opens the case now, lists or opens one. For everybody else a file
--    has the answer of an unknown id.
-- 3. The name a person gave the file stands only in private.sealed_care_files.
--    The store holds the fixed name 'case-file' for every file of this kind.
-- 4. Each opening writes one line in private.sealed_care_log, and none in
--    public.audit_logs: that log is for readers outside the case, and a line
--    there would tell them that a case exists. This is why the open command
--    does not call tenant_guard.open_file. A refused opening leaves no line, as
--    for the case itself.
-- 5. A kept file cannot be deleted, as every file of the store
--    (docs/security/private-files.md, "Keeping, holds and removal").
-- 6. Lock order: the tenant, memberships, the worker, the case, then the stored
--    file. The cleanup of the store locks the stored file alone. An opening
--    locks the case FOR KEY SHARE before it decides, as its log line does after:
--    nobody joins or leaves the case between the two, and openings do not wait
--    for each other.
--
-- Down: rollback_20270357366660_al2899_case_files.sql, which refuses while an
-- upload or a kept file of this kind exists.
--
-- Recovery. The file is one transaction and is not written to run twice: a run
-- lost between its COMMIT and its ledger row stops on the next run at its first
-- INSERT (private.file_kinds, 23505) and changes nothing. This file has
-- committed when this read-only check is true:
-- Check begins
-- SELECT pg_catalog.to_regprocedure('public.open_sealed_care_file(uuid)') IS NOT NULL AS committed;
-- Check ends
-- Then follow the steps of docs/ops/release-job.md, "If the migration
-- committed but its ledger row is missing", with this check and this file's
-- version, 20270357366660, in place of the section's own.
--

BEGIN;
SET LOCAL lock_timeout = '5s';

INSERT INTO private.file_kinds (
  kind, bucket, add_by, read_by, hold_by, retention_class, max_bytes, content_types
)
VALUES (
  'sealed_care_file', 'private-files', ARRAY['care.access'], ARRAY['care.access'],
  ARRAY[]::TEXT[], 'sealed_care_case', 15728640,
  ARRAY['application/pdf', 'image/jpeg', 'image/png']
);

CREATE TABLE private.sealed_care_files (
  file_id UUID PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  case_id UUID NOT NULL,
  kind TEXT NOT NULL DEFAULT 'sealed_care_file',
  file_name TEXT NOT NULL,
  content_type TEXT NOT NULL,
  byte_size BIGINT NOT NULL,
  added_by UUID NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  added_by_name_snapshot TEXT NOT NULL,
  added_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT sealed_care_files_tenant_id_file_id_key UNIQUE (tenant_id, file_id),
  CONSTRAINT sealed_care_files_kind_check CHECK (kind = 'sealed_care_file'),
  CONSTRAINT sealed_care_files_file_name_check CHECK (
    pg_catalog.char_length(file_name) BETWEEN 1 AND 255
    AND file_name !~ '[[:cntrl:]]'
  ),
  CONSTRAINT sealed_care_files_stored_file_fk
    FOREIGN KEY (tenant_id, kind, file_id)
    REFERENCES private.stored_files (tenant_id, kind, id) ON DELETE RESTRICT,
  CONSTRAINT sealed_care_files_case_same_tenant_fk
    FOREIGN KEY (tenant_id, case_id)
    REFERENCES private.sealed_care_cases (tenant_id, id) ON DELETE RESTRICT
);

CREATE INDEX sealed_care_files_case_idx
  ON private.sealed_care_files (tenant_id, case_id, added_at DESC, file_id DESC);
CREATE INDEX sealed_care_files_added_by_idx
  ON private.sealed_care_files (added_by);

COMMENT ON TABLE private.sealed_care_files IS
  'The files kept with a sealed case (AL-2899). The bytes and their digest belong to private.stored_files. Rows are only added.';
COMMENT ON COLUMN private.sealed_care_files.file_name IS
  'The name the file had where it came from. It can say something private, so it stands nowhere else.';
ALTER TABLE private.sealed_care_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.sealed_care_files FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.sealed_care_files
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.sealed_care_files
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
GRANT SELECT, INSERT ON TABLE private.sealed_care_files TO tenant_guard;

ALTER TABLE private.sealed_care_log ADD COLUMN file_id UUID;
ALTER TABLE private.sealed_care_log
  ADD CONSTRAINT sealed_care_log_file_same_tenant_fk
    FOREIGN KEY (tenant_id, file_id)
    REFERENCES private.sealed_care_files (tenant_id, file_id) ON DELETE RESTRICT,
  DROP CONSTRAINT sealed_care_log_action_check,
  ADD CONSTRAINT sealed_care_log_action_check CHECK (action IN (
    'case_started', 'case_closed', 'case_reopened',
    'participant_added', 'participant_removed', 'participant_changed',
    'entry_added', 'case_opened', 'case_opened_in_emergency',
    'emergency_started', 'emergency_ended', 'case_taken_over',
    'emergency_reviewed',
    'receiver_named', 'receiver_removed',
    'intake_transferred', 'intake_opened', 'intake_opened_in_emergency',
    'intake_closed', 'intake_reopened', 'intake_linked',
    'file_added', 'file_opened', 'file_opened_in_emergency'
  )),
  ADD CONSTRAINT sealed_care_log_file_check CHECK (
    (action IN ('file_added', 'file_opened', 'file_opened_in_emergency')) = (file_id IS NOT NULL)
    AND (file_id IS NULL OR case_id IS NOT NULL)
  );

CREATE INDEX sealed_care_log_file_idx
  ON private.sealed_care_log (tenant_id, file_id)
  WHERE file_id IS NOT NULL;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.start_sealed_care_file(
  p_tenant_id UUID,
  p_file_name TEXT,
  p_content_type TEXT,
  p_byte_size BIGINT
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

  IF p_file_name IS DISTINCT FROM 'case-file' THEN
    RAISE EXCEPTION 'file_name_not_allowed' USING ERRCODE = '22023';
  END IF;

  RETURN tenant_guard.start_file(
    v_ctx, 'sealed_care_file', p_file_name, p_content_type, p_byte_size);
END;
$$;

COMMENT ON FUNCTION tenant_guard.start_sealed_care_file(UUID, TEXT, TEXT, BIGINT) IS
  'Human command (AL-2899): starts the upload of a file for a sealed case. It names no case: add_sealed_care_file decides that.';
REVOKE ALL ON FUNCTION tenant_guard.start_sealed_care_file(UUID, TEXT, TEXT, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.start_sealed_care_file(UUID, TEXT, TEXT, BIGINT) TO authenticated;

CREATE FUNCTION tenant_guard.pending_sealed_care_file(
  p_tenant_id UUID,
  p_file_id UUID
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

  RETURN tenant_guard.pending_file(v_ctx, 'sealed_care_file', p_file_id);
END;
$$;

COMMENT ON FUNCTION tenant_guard.pending_sealed_care_file(UUID, UUID) IS
  'The unfinished upload of a file for a sealed case, for the person who started it (AL-2899).';
REVOKE ALL ON FUNCTION tenant_guard.pending_sealed_care_file(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.pending_sealed_care_file(UUID, UUID) TO authenticated;

CREATE FUNCTION tenant_guard.add_sealed_care_file(
  p_tenant_id UUID,
  p_case_id UUID,
  p_file_id UUID,
  p_file_name TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_name TEXT;
  v_saved private.sealed_care_files%ROWTYPE;
  v_kept JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'care.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'care.access');

  v_name := pg_catalog.regexp_replace(COALESCE(p_file_name, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g');
  IF pg_catalog.char_length(v_name) NOT BETWEEN 1 AND 255 OR v_name ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'file_name_not_allowed' USING ERRCODE = '22023';
  END IF;

  IF tenant_guard.lock_sealed_care_case(v_ctx.tenant_id, p_case_id, v_ctx.actor_id) = 'emergency' THEN
    RAISE EXCEPTION 'Emergency access is read only'
      USING ERRCODE = '55000', HINT = 'SEALED_CARE_READ_ONLY';
  END IF;

  SELECT f.* INTO v_saved
    FROM private.sealed_care_files AS f
   WHERE f.tenant_id = v_ctx.tenant_id
     AND f.file_id = p_file_id
     AND f.added_by = v_ctx.actor_id;
  IF FOUND THEN
    IF v_saved.case_id <> p_case_id OR v_saved.file_name <> v_name THEN
      RAISE EXCEPTION 'This upload was used for something else'
        USING ERRCODE = '55000', HINT = 'SEALED_CARE_REQUEST_REUSED';
    END IF;

    RETURN pg_catalog.jsonb_build_object('file_id', v_saved.file_id);
  END IF;

  IF EXISTS (
    SELECT 1 FROM private.sealed_care_cases AS c
     WHERE c.tenant_id = v_ctx.tenant_id AND c.id = p_case_id AND c.closed_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'This case is closed'
      USING ERRCODE = '55000', HINT = 'SEALED_CARE_CLOSED';
  END IF;

  v_kept := tenant_guard.keep_file(v_ctx, 'sealed_care_file', p_file_id);

  INSERT INTO private.sealed_care_files (
    tenant_id, file_id, case_id, file_name, content_type, byte_size, added_by, added_by_name_snapshot
  )
  VALUES (
    v_ctx.tenant_id, p_file_id, p_case_id, v_name, v_kept ->> 'content_type',
    (v_kept ->> 'byte_size')::BIGINT, v_ctx.actor_id,
    private.profile_display_name(v_ctx.actor_id)
  );

  INSERT INTO private.sealed_care_log (tenant_id, case_id, file_id, actor_user_id, action)
  VALUES (v_ctx.tenant_id, p_case_id, p_file_id, v_ctx.actor_id, 'file_added');

  RETURN pg_catalog.jsonb_build_object('file_id', p_file_id);
END;
$$;

COMMENT ON FUNCTION tenant_guard.add_sealed_care_file(UUID, UUID, UUID, TEXT) IS
  'Human command (AL-2899): a participant keeps an upload of their own with an open sealed case. The same request again gives the same answer. Nothing removes a kept file.';
REVOKE ALL ON FUNCTION tenant_guard.add_sealed_care_file(UUID, UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.add_sealed_care_file(UUID, UUID, UUID, TEXT) TO authenticated;

CREATE FUNCTION tenant_guard.sealed_care_case_files(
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
  IF tenant_guard.sealed_care_standing(v_ctx.tenant_id, p_case_id, v_ctx.actor_id) IS NULL THEN
    RAISE EXCEPTION 'Not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'id', page.file_id,
             'file_name', page.file_name,
             'content_type', page.content_type,
             'byte_size', page.byte_size,
             'added_by_name', page.added_by_name_snapshot,
             'added_at', page.added_at
           ) ORDER BY page.added_at DESC, page.file_id DESC
         ), '[]'::JSONB)
    INTO v_items
    FROM (
      SELECT f.file_id, f.file_name, f.content_type, f.byte_size, f.added_by_name_snapshot, f.added_at
        FROM private.sealed_care_files AS f
       WHERE f.tenant_id = v_ctx.tenant_id
         AND f.case_id = p_case_id
         AND (p_before IS NULL OR p_before_id IS NULL OR (f.added_at, f.file_id) < (p_before, p_before_id))
       ORDER BY f.added_at DESC, f.file_id DESC
       LIMIT 51
    ) AS page;

  RETURN pg_catalog.jsonb_build_object(
    'items', CASE WHEN pg_catalog.jsonb_array_length(v_items) > 50 THEN v_items - 50 ELSE v_items END,
    'has_more', pg_catalog.jsonb_array_length(v_items) > 50
  );
END;
$$;

COMMENT ON FUNCTION tenant_guard.sealed_care_case_files(UUID, UUID, TIMESTAMPTZ, UUID) IS
  'The files kept with a sealed case, newest first, for somebody the case exists for (AL-2899). Names and sizes only. Anybody else gets the answer of an unknown id.';
REVOKE ALL ON FUNCTION tenant_guard.sealed_care_case_files(UUID, UUID, TIMESTAMPTZ, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.sealed_care_case_files(UUID, UUID, TIMESTAMPTZ, UUID) TO authenticated;

CREATE FUNCTION tenant_guard.open_sealed_care_file(
  p_tenant_id UUID,
  p_file_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_file private.sealed_care_files%ROWTYPE;
  v_standing TEXT;
  v_emergency_id UUID;
  v_answer JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'care.access');

  SELECT f.* INTO v_file
    FROM private.sealed_care_files AS f
   WHERE f.tenant_id = v_ctx.tenant_id AND f.file_id = p_file_id;

  IF tenant_guard.sealed_care_standing(v_ctx.tenant_id, v_file.case_id, v_ctx.actor_id) IS NULL THEN
    RAISE EXCEPTION 'Not found' USING ERRCODE = 'P0002';
  END IF;

  -- The lock the log line takes, taken before the decision: joining and leaving
  -- a case need it FOR UPDATE, so neither can happen until this ends.
  PERFORM 1
     FROM private.sealed_care_cases AS c
    WHERE c.tenant_id = v_ctx.tenant_id AND c.id = v_file.case_id
      FOR KEY SHARE;

  v_standing := tenant_guard.sealed_care_standing(v_ctx.tenant_id, v_file.case_id, v_ctx.actor_id);
  v_emergency_id := tenant_guard.sealed_care_open_emergency(v_ctx.tenant_id, v_file.case_id, v_ctx.actor_id);
  IF v_standing IS NULL OR (v_standing = 'emergency' AND v_emergency_id IS NULL) THEN
    RAISE EXCEPTION 'Not found' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO private.sealed_care_log (tenant_id, case_id, file_id, emergency_id, actor_user_id, action)
  VALUES (
    v_ctx.tenant_id, v_file.case_id, v_file.file_id,
    CASE WHEN v_standing = 'emergency' THEN v_emergency_id END,
    v_ctx.actor_id,
    CASE WHEN v_standing = 'emergency' THEN 'file_opened_in_emergency' ELSE 'file_opened' END
  );

  -- The line can wait for another row, and access can end meanwhile.
  IF tenant_guard.sealed_care_standing(v_ctx.tenant_id, v_file.case_id, v_ctx.actor_id) IS NULL THEN
    RAISE EXCEPTION 'Not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT pg_catalog.jsonb_build_object(
           'opened', TRUE,
           'file_id', s.id,
           'bucket', s.bucket,
           'object_key', s.object_key,
           'file_name', v_file.file_name,
           'content_type', s.content_type,
           'byte_size', s.byte_size,
           'sha256', s.sha256
         )
    INTO STRICT v_answer
    FROM private.stored_files AS s
   WHERE s.tenant_id = v_ctx.tenant_id
     AND s.kind = v_file.kind
     AND s.id = v_file.file_id
     AND s.status = 'ready';

  RETURN v_answer;
END;
$$;

COMMENT ON FUNCTION tenant_guard.open_sealed_care_file(UUID, UUID) IS
  'Opens one file of a sealed case for somebody the case exists for (AL-2899). Locks the case, decides, records the opening in one line of private.sealed_care_log and nowhere else, and decides again after that write, which can wait. Anybody else gets the answer of an unknown id.';
REVOKE ALL ON FUNCTION tenant_guard.open_sealed_care_file(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.open_sealed_care_file(UUID, UUID) TO authenticated;

CREATE OR REPLACE FUNCTION tenant_guard.sealed_care_case_log(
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
             'file_name', page.file_name,
             'logged_at', page.logged_at
           ) ORDER BY page.logged_at DESC, page.id DESC
         ), '[]'::JSONB)
    INTO v_items
    FROM (
      SELECT l.id, l.action, l.actor_user_id, l.person_user_id, l.care_role, l.logged_at, f.file_name
        FROM private.sealed_care_log AS l
        LEFT JOIN private.sealed_care_files AS f
          ON f.tenant_id = l.tenant_id AND f.file_id = l.file_id
       WHERE l.tenant_id = v_ctx.tenant_id
         AND (
           l.case_id = p_case_id
           OR l.intake_id IN (
             SELECT i.id
               FROM private.sealed_care_intakes AS i
              WHERE i.tenant_id = v_ctx.tenant_id AND i.case_id = p_case_id
           )
         )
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

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.start_sealed_care_file(
  p_file_name TEXT,
  p_content_type TEXT,
  p_byte_size BIGINT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.start_sealed_care_file(authz.current_tenant_id(), p_file_name, p_content_type, p_byte_size);
$$;
COMMENT ON FUNCTION public.start_sealed_care_file(TEXT, TEXT, BIGINT) IS
  'Wrapper of tenant_guard.start_sealed_care_file for the Data API (AL-2899). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.start_sealed_care_file(TEXT, TEXT, BIGINT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.start_sealed_care_file(TEXT, TEXT, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.start_sealed_care_file(TEXT, TEXT, BIGINT) TO authenticated;

CREATE FUNCTION public.pending_sealed_care_file(
  p_file_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.pending_sealed_care_file(authz.current_tenant_id(), p_file_id);
$$;
COMMENT ON FUNCTION public.pending_sealed_care_file(UUID) IS
  'Wrapper of tenant_guard.pending_sealed_care_file for the Data API (AL-2899). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.pending_sealed_care_file(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.pending_sealed_care_file(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.pending_sealed_care_file(UUID) TO authenticated;

CREATE FUNCTION public.add_sealed_care_file(
  p_case_id UUID,
  p_file_id UUID,
  p_file_name TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.add_sealed_care_file(authz.current_tenant_id(), p_case_id, p_file_id, p_file_name);
$$;
COMMENT ON FUNCTION public.add_sealed_care_file(UUID, UUID, TEXT) IS
  'Wrapper of tenant_guard.add_sealed_care_file for the Data API (AL-2899). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.add_sealed_care_file(UUID, UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.add_sealed_care_file(UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.add_sealed_care_file(UUID, UUID, TEXT) TO authenticated;

CREATE FUNCTION public.sealed_care_case_files(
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
  SELECT tenant_guard.sealed_care_case_files(authz.current_tenant_id(), p_case_id, p_before, p_before_id);
$$;
COMMENT ON FUNCTION public.sealed_care_case_files(UUID, TIMESTAMPTZ, UUID) IS
  'Wrapper of tenant_guard.sealed_care_case_files for the Data API (AL-2899). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.sealed_care_case_files(UUID, TIMESTAMPTZ, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.sealed_care_case_files(UUID, TIMESTAMPTZ, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.sealed_care_case_files(UUID, TIMESTAMPTZ, UUID) TO authenticated;

CREATE FUNCTION public.open_sealed_care_file(
  p_file_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.open_sealed_care_file(authz.current_tenant_id(), p_file_id);
$$;
COMMENT ON FUNCTION public.open_sealed_care_file(UUID) IS
  'Wrapper of tenant_guard.open_sealed_care_file for the Data API (AL-2899). Runs as the caller; EXECUTE for authenticated only.';
ALTER FUNCTION public.open_sealed_care_file(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.open_sealed_care_file(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.open_sealed_care_file(UUID) TO authenticated;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
