-- AL-2683 (WP10, plan 8.1 "Offboard a tenant", 8.4 "Deletion"). A closed organization's
-- rows and files are exported to one archive in a private bucket, for one named person.
--
-- public.tenant_offboarding_exports holds who started the export, which operator it runs
-- for now, the one person who may fetch it, why, and the finished archive's digest and
-- parts. Storage takes no object above the project's upload limit, 50 MiB by default, so an
-- archive is stored in ordered parts that each fit, and is sent as one file.
-- private.tenant_offboarding_export_steps is its step ledger, keyed on the export and the
-- step name. A completed step is never claimed again, so a resumed export repeats nothing.
--
-- Platform commands, each after the shared check of the operator list and second factor:
--   start_tenant_offboarding_export    only for a closed organization, and only for a
--                                      person who was its administrator when it closed;
--   resume_tenant_offboarding_export   another operator takes over a paused export;
--   tenant_offboarding_exports         the exports of one organization and their progress;
--   claim_tenant_offboarding_step      the next step and its page of rows or files;
--   save_tenant_offboarding_archive    records one further part of the archive once it is stored;
--   finish_tenant_offboarding_step     records that step's result, once;
--   tenant_offboarding_entries         the finished steps, for building the archive.
-- The export runs only while the operator it names is on the operator list. A claim, a
-- finish, a save or a resume that finds them gone pauses the export and writes an audit row.
--
-- The archive is built over many calls, one part in each. Its first claim fixes the tables,
-- the facts of the manifest and the size of a part: no table joins the export after that. What
-- the archive holds is never sent by a caller and never stored: the server works it out in each
-- call from the finished steps, which no command changes. An operator can call these commands
-- without the server, so a list of files taken from a call could name a Member Care file. The
-- parts stored so far are kept, and the digest state after the last one, each checked field by
-- field, so a later call starts where the last one ended and reads nothing again.
--
-- public.read_offboarding_export_for_download answers the one person the export names,
-- after a password sign-in of the last ten minutes, and nobody else. It asks for no
-- membership, because a closed organization admits none. The ten-minute staff proof cannot
-- serve here: private.staff_session_state records one only in an active organization.
--
-- What an archive holds: every public table with a tenant_id, the organization's own row,
-- and every cms table that names the organization itself or through its parent document.
-- Nothing here deletes a row or an object. What it leaves out of every organization, and
-- names in every manifest whether or not the organization has any:
--   Member Care, ordinary and sealed: its tables, the pictures of its notes, the tasks made
--     from it, and mail that moved into it or is not sorted yet, with its workflow runs and
--     the tasks, audit lines and claims that name it. An organization's own administrators
--     cannot read these, so an export cannot hand them over
--     (private.offboarding_sources, offboarding_row_filter and offboarding_files_page);
--   what a payment or mail provider sent, whole or by column;
--   link verifiers, sealed credentials and the mail provider key, by column
--     (private.offboarding_omitted_columns).
--
-- Storage is read with the service key, which no policy limits. So a stored key is asked for
-- only when it is plain and inside the organization's own folder
-- (private.offboarding_key_refusal). Any other is recorded as refused, by its digest.
--
-- Locks: SHARE ROW EXCLUSIVE on public.tenants and auth.users, for the foreign keys. Each
-- wait is at most five seconds.
--
-- Recovery. This file runs in one transaction. A second run stops at its first CREATE and
-- changes nothing. The check is true only once this file has committed. Then follow
-- docs/ops/release-job.md, "If the migration committed but its ledger row is missing".
-- Check begins
-- SELECT pg_catalog.to_regprocedure('public.read_offboarding_export_for_download(uuid)') IS NOT NULL AS committed;
-- Check ends
-- Version: 20270357366971.
--
-- Grants: docs/security/function-execute-grants/al-2683-tenant-offboarding-export.md.
-- Down: rollback_20270357366971_al2683_tenant_offboarding_export.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE FUNCTION private.offboarding_archive_part_key(p_tenant_id uuid, p_export_id uuid, p_index bigint)
RETURNS text
LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT p_tenant_id::text || '/' || p_export_id::text || '/archive.part-'
    || pg_catalog.lpad(p_index::text, 5, '0') || '.bin';
$$;

CREATE FUNCTION private.offboarding_archive_parts_fit(
  p_tenant_id uuid, p_export_id uuid, p_parts jsonb, p_size_bytes bigint
)
RETURNS boolean
LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT COALESCE(pg_catalog.count(*) BETWEEN 1 AND 99999 AND pg_catalog.sum(c.bytes) = p_size_bytes
           AND pg_catalog.bool_and((c.bytes <= 52428800 AND c.part ->> 'sha256' ~ '^[0-9a-f]{64}$'
             AND c.part = pg_catalog.jsonb_build_object(
               'index', c.n,
               'key', private.offboarding_archive_part_key(p_tenant_id, p_export_id, c.n),
               'bytes', c.bytes,
               'sha256', c.part ->> 'sha256')) IS TRUE), false)
    FROM (
      SELECT p.part, p.n,
             CASE WHEN p.part ->> 'bytes' ~ '^[1-9][0-9]{0,7}$' THEN (p.part ->> 'bytes')::bigint END AS bytes
        FROM pg_catalog.jsonb_array_elements(
               CASE WHEN pg_catalog.jsonb_typeof(p_parts) = 'array' THEN p_parts ELSE '[]'::jsonb END)
             WITH ORDINALITY AS p (part, n)
    ) AS c;
$$;

COMMENT ON FUNCTION private.offboarding_archive_parts_fit(uuid, uuid, jsonb, bigint) IS
  'Whether a list names every part of one export''s archive in order: counted from 1, each at '
  'its own key in that export''s folder, each at most 50 MiB with its digest, and together the '
  'archive''s size.';

CREATE FUNCTION private.offboarding_digest_state_fits(p_state jsonb, p_total_bytes bigint)
RETURNS boolean
LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT COALESCE(
    p_state = pg_catalog.jsonb_build_object(
      'h', p_state -> 'h', 'totalBytes', p_total_bytes, 'tailHex', p_state ->> 'tailHex')
    AND p_state ->> 'tailHex' ~ '^[0-9a-f]*$'
    AND pg_catalog.char_length(p_state ->> 'tailHex') = p_total_bytes % 64 * 2
    AND (
      SELECT pg_catalog.count(*) = 8 AND pg_catalog.bool_and(
               CASE WHEN w.word::text ~ '^(0|[1-9][0-9]{0,9})$' THEN w.word::text::bigint <= 4294967295
                 ELSE false END)
        FROM pg_catalog.jsonb_array_elements(
               CASE WHEN pg_catalog.jsonb_typeof(p_state -> 'h') = 'array' THEN p_state -> 'h'
                 ELSE '[]'::jsonb END) AS w (word)
    ), false);
$$;

COMMENT ON FUNCTION private.offboarding_digest_state_fits(jsonb, bigint) IS
  'Whether a value is the state of a SHA-256 digest after that many bytes: eight 32-bit words, '
  'the count, and the bytes of the last unfinished block as hex. It holds nothing else.';

CREATE FUNCTION private.offboarding_progress_fits(p_progress jsonb, p_parts bigint, p_bytes bigint)
RETURNS boolean
LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT COALESCE(
    p_progress = pg_catalog.jsonb_build_object(
      'nextPartIndex', p_parts + 1,
      'bytesWritten', p_bytes,
      'sha256State', p_progress -> 'sha256State',
      'entrySha256State', p_progress -> 'entrySha256State')
    AND private.offboarding_digest_state_fits(p_progress -> 'sha256State', p_bytes)
    AND CASE
      WHEN pg_catalog.jsonb_typeof(p_progress -> 'entrySha256State') = 'null' THEN true
      WHEN p_progress -> 'entrySha256State' ->> 'totalBytes' ~ '^(0|[1-9][0-9]{0,14})$' THEN
        (p_progress -> 'entrySha256State' ->> 'totalBytes')::bigint <= p_bytes
        AND private.offboarding_digest_state_fits(p_progress -> 'entrySha256State',
          (p_progress -> 'entrySha256State' ->> 'totalBytes')::bigint)
      ELSE false END, false);
$$;

COMMENT ON FUNCTION private.offboarding_progress_fits(jsonb, bigint, bigint) IS
  'Whether a value is the position of an archive after that many parts and bytes: the next '
  'part''s number, the bytes, the digest state of the archive, and that of the file the last '
  'part ended in, or null. It names no file, and any other field is refused.';

CREATE TABLE public.tenant_offboarding_exports (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'queued'
    CONSTRAINT tenant_offboarding_exports_status_known
    CHECK (status IN ('queued', 'running', 'paused', 'ready', 'failed')),
  operator_user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  started_by_user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  recipient_user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  reason text NOT NULL
    CONSTRAINT tenant_offboarding_exports_reason_given
    CHECK (pg_catalog.char_length(reason) BETWEEN 1 AND 500),
  idempotency_key text NOT NULL
    CONSTRAINT tenant_offboarding_exports_key_given
    CHECK (pg_catalog.char_length(idempotency_key) BETWEEN 1 AND 200),
  row_count bigint NOT NULL DEFAULT 0,
  file_count bigint NOT NULL DEFAULT 0,
  missing_file_count bigint NOT NULL DEFAULT 0,
  refused_file_count bigint NOT NULL DEFAULT 0,
  archive_storage_key text,
  archive_sha256 text
    CONSTRAINT tenant_offboarding_exports_digest_form CHECK (archive_sha256 ~ '^[0-9a-f]{64}$'),
  archive_size_bytes bigint
    CONSTRAINT tenant_offboarding_exports_size_positive CHECK (archive_size_bytes > 0),
  archive_parts jsonb NOT NULL DEFAULT '[]'::jsonb,
  manifest jsonb,
  paused_reason text,
  failure_reason text,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  completed_at timestamptz,
  downloaded_at timestamptz,
  download_count integer NOT NULL DEFAULT 0,
  CONSTRAINT tenant_offboarding_exports_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT tenant_offboarding_exports_request_key UNIQUE (tenant_id, idempotency_key),
  CONSTRAINT tenant_offboarding_exports_pause_explained
    CHECK ((status = 'paused') = (paused_reason IS NOT NULL)),
  CONSTRAINT tenant_offboarding_exports_failure_explained
    CHECK ((status = 'failed') = (failure_reason IS NOT NULL)),
  CONSTRAINT tenant_offboarding_exports_ready_complete
    CHECK (
      (status = 'ready') = (completed_at IS NOT NULL)
      AND (status = 'ready') = (archive_storage_key IS NOT NULL)
      AND (status = 'ready') = (archive_sha256 IS NOT NULL)
      AND (status = 'ready') = (archive_size_bytes IS NOT NULL)
      AND (status = 'ready') = (manifest IS NOT NULL)
    ),
  CONSTRAINT tenant_offboarding_exports_parts_fit
    CHECK (CASE WHEN status = 'ready'
      THEN private.offboarding_archive_parts_fit(tenant_id, id, archive_parts, archive_size_bytes)
        AND archive_storage_key = archive_parts -> 0 ->> 'key'
      ELSE archive_parts = '[]'::jsonb END)
);
CREATE UNIQUE INDEX tenant_offboarding_exports_one_unfinished
  ON public.tenant_offboarding_exports (tenant_id)
  WHERE status IN ('queued', 'running', 'paused');
ALTER TABLE public.tenant_offboarding_exports OWNER TO postgres;
ALTER TABLE public.tenant_offboarding_exports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_offboarding_exports FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.tenant_offboarding_exports
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

COMMENT ON TABLE public.tenant_offboarding_exports IS
  'Exports of closed organizations (AL-2683, plan 8.1). Written by the offboarding platform '
  'commands and read_offboarding_export_for_download alone. No role reads it directly.';
COMMENT ON COLUMN public.tenant_offboarding_exports.archive_parts IS
  'The Storage objects that make the archive, in order. archive_sha256 and archive_size_bytes '
  'are those of all parts joined, and archive_storage_key is the key of the first.';

CREATE TABLE private.tenant_offboarding_export_steps (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  export_id uuid NOT NULL,
  step_name text NOT NULL,
  kind text NOT NULL
    CONSTRAINT tenant_offboarding_export_steps_kind_known
    CHECK (kind IN ('rows', 'files', 'archive')),
  source_name text NOT NULL,
  page integer NOT NULL CONSTRAINT tenant_offboarding_export_steps_page_positive CHECK (page > 0),
  after_key jsonb,
  next_key jsonb,
  claim_id uuid,
  claimed_at timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  storage_key text,
  sha256 text,
  byte_size bigint,
  row_count bigint NOT NULL DEFAULT 0,
  files jsonb NOT NULL DEFAULT '[]'::jsonb,
  archive_manifest jsonb,
  archive_part_size_bytes integer
    CONSTRAINT tenant_offboarding_export_steps_part_size_allowed
    CHECK (archive_part_size_bytes BETWEEN 1 AND 52428800),
  archive_parts jsonb NOT NULL DEFAULT '[]'::jsonb,
  archive_progress jsonb,
  completed_at timestamptz,
  PRIMARY KEY (export_id, step_name),
  CONSTRAINT tenant_offboarding_export_steps_archive_order
    CHECK ((archive_part_size_bytes IS NULL OR kind = 'archive')
      AND (archive_manifest IS NULL OR archive_part_size_bytes IS NOT NULL)
      AND (archive_progress IS NULL OR archive_manifest IS NOT NULL)
      AND (archive_progress IS NULL) = (archive_parts = '[]'::jsonb)),
  CONSTRAINT tenant_offboarding_export_steps_export_fk
    FOREIGN KEY (tenant_id, export_id)
    REFERENCES public.tenant_offboarding_exports (tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX tenant_offboarding_export_steps_export_idx
  ON private.tenant_offboarding_export_steps (tenant_id, export_id);
ALTER TABLE private.tenant_offboarding_export_steps OWNER TO postgres;
ALTER TABLE private.tenant_offboarding_export_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.tenant_offboarding_export_steps FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.tenant_offboarding_export_steps
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

COMMENT ON TABLE private.tenant_offboarding_export_steps IS
  'The step ledger of an offboarding export (AL-2683): one row per page of rows, page of '
  'files, and the archive. A row with completed_at is never claimed again.';
COMMENT ON COLUMN private.tenant_offboarding_export_steps.archive_manifest IS
  'The facts of the manifest, fixed when the archive is first claimed. From then on no table is '
  'added to the export.';
COMMENT ON COLUMN private.tenant_offboarding_export_steps.archive_part_size_bytes IS
  'The bytes of every part but the last, fixed when the archive is first claimed, so a later '
  'change of the usual size does not move the parts of an export that has begun.';
COMMENT ON COLUMN private.tenant_offboarding_export_steps.archive_parts IS
  'The parts stored before the last one, in order. Each was checked when it was saved.';
COMMENT ON COLUMN private.tenant_offboarding_export_steps.archive_progress IS
  'The bytes written and the SHA-256 state from which the next part starts.';

CREATE FUNCTION private.offboarding_cms_scope(p_table oid, p_alias text, p_depth integer)
RETURNS text
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_column name;
  v_parent oid;
  v_parent_column name;
  v_inner text;
BEGIN
  SELECT a.attname INTO v_column
    FROM pg_catalog.pg_attribute AS a
   WHERE a.attrelid = p_table AND a.attnum > 0 AND NOT a.attisdropped
     AND a.attname IN ('tenant', 'version_tenant');
  IF FOUND THEN
    RETURN pg_catalog.format('%I.%I = $1::text', p_alias, v_column);
  END IF;
  IF p_depth > 8 THEN
    RETURN NULL;
  END IF;

  SELECT a.attname, c.confrelid, f.attname INTO v_column, v_parent, v_parent_column
    FROM pg_catalog.pg_constraint AS c
    JOIN pg_catalog.pg_attribute AS a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
    JOIN pg_catalog.pg_attribute AS f ON f.attrelid = c.confrelid AND f.attnum = c.confkey[1]
   WHERE c.contype = 'f' AND c.conrelid = p_table AND pg_catalog.cardinality(c.conkey) = 1
     AND a.attname IN ('parent_id', '_parent_id')
   ORDER BY c.conname
   LIMIT 1;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  v_inner := private.offboarding_cms_scope(v_parent, 'p' || p_depth, p_depth + 1);
  IF v_inner IS NULL THEN
    RETURN NULL;
  END IF;
  RETURN pg_catalog.format('EXISTS (SELECT 1 FROM %s AS %I WHERE %I.%I = %I.%I AND %s)',
    v_parent::regclass, 'p' || p_depth, 'p' || p_depth, v_parent_column, p_alias, v_column, v_inner);
END;
$$;

COMMENT ON FUNCTION private.offboarding_cms_scope(oid, text, integer) IS
  'How a cms table names its organization: by itself, or through its parent document. NULL '
  'for a table that belongs to no organization.';

CREATE FUNCTION private.offboarding_ordinary_pictures(p_tenant_id uuid)
RETURNS TABLE (asset_id uuid, content_hash text, generation text)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT a.id, a.content_hash, COALESCE(a.generation, '')
    FROM public.media_assets AS a
   WHERE a.tenant_id = p_tenant_id AND a.care_purpose IS NULL
     AND NOT EXISTS (
       SELECT 1 FROM public.media_uses AS u
        WHERE u.tenant_id = a.tenant_id AND u.asset_id = a.id
          AND (u.care_activity_id IS NOT NULL OR u.care_private_note_id IS NOT NULL));
$$;

COMMENT ON FUNCTION private.offboarding_ordinary_pictures(uuid) IS
  'The pictures of an organization that were neither uploaded for Member Care nor used in it. '
  'An offboarding export holds these and no others.';

CREATE FUNCTION private.offboarding_ordinary_mail(p_tenant_id uuid)
RETURNS TABLE (mail_id uuid)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT m.id
    FROM public.email_inbound_messages AS m
   WHERE m.tenant_id = p_tenant_id AND m.withdrawn_at IS NULL
     AND m.body_retrieval_status NOT IN ('pending', 'processing');
$$;

COMMENT ON FUNCTION private.offboarding_ordinary_mail(uuid) IS
  'The received mail an offboarding export holds: sorted, and never moved to sealed care. Every '
  'filter that follows a message asks this, so a trace of any other message is left out.';

CREATE FUNCTION private.offboarding_excluded_dispatches(p_tenant_id uuid)
RETURNS TABLE (dispatch_id uuid)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT d.id
    FROM public.workflow_dispatch_requests AS d
   WHERE d.tenant_id = p_tenant_id AND d.subject_type = 'email_inbound_message'
     AND d.subject_id NOT IN (
       SELECT o.mail_id::text FROM private.offboarding_ordinary_mail(p_tenant_id) AS o)
  UNION
  SELECT d.id
    FROM public.email_inbound_messages AS m
   CROSS JOIN LATERAL (VALUES (m.initial_dispatch_request_id), (m.routing_failure_dispatch_id)) AS d (id)
   WHERE m.tenant_id = p_tenant_id AND d.id IS NOT NULL
     AND m.id NOT IN (SELECT o.mail_id FROM private.offboarding_ordinary_mail(p_tenant_id) AS o);
$$;

COMMENT ON FUNCTION private.offboarding_excluded_dispatches(uuid) IS
  'The workflow runs for received mail that an offboarding export leaves out.';

CREATE FUNCTION private.offboarding_care_tasks(p_tenant_id uuid)
RETURNS TABLE (task_id uuid)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT t.id
    FROM public.mission_control_tasks AS t
   WHERE t.tenant_id = p_tenant_id
     AND (pg_catalog.starts_with(t.source_module, 'member_care')
       OR pg_catalog.starts_with(t.issue_type, 'member_care'))
  UNION
  SELECT i.task_id
    FROM public.mission_control_attention_items AS i
   WHERE i.tenant_id = p_tenant_id AND i.task_id IS NOT NULL
     AND pg_catalog.starts_with(i.issue_type, 'member_care')
  UNION
  SELECT l.task_id
    FROM public.mission_control_task_links AS l
   WHERE l.tenant_id = p_tenant_id
     AND ((l.record_type = 'email_inbound_message' AND l.record_id NOT IN (
            SELECT o.mail_id::text FROM private.offboarding_ordinary_mail(p_tenant_id) AS o))
       OR (l.metadata ->> 'subject_type' = 'email_inbound_message'
         AND COALESCE(l.metadata ->> 'subject_id', '') NOT IN (
            SELECT o.mail_id::text FROM private.offboarding_ordinary_mail(p_tenant_id) AS o))
       OR l.record_id IN (
            SELECT d.dispatch_id::text FROM private.offboarding_excluded_dispatches(p_tenant_id) AS d));
$$;

COMMENT ON FUNCTION private.offboarding_care_tasks(uuid) IS
  'The tasks an organization made from Member Care, whose titles name a person in care, and the '
  'tasks linked to received mail the export leaves out or to a workflow run for it. A run that '
  'failed for good writes such a task, and moving the message to sealed care leaves it behind.';

CREATE FUNCTION private.offboarding_row_filter(p_source_name text)
RETURNS text
LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT f.filter_sql
    FROM (VALUES
      ('public.media_assets',
       't.id IN (SELECT o.asset_id FROM private.offboarding_ordinary_pictures($1) AS o)'),
      ('public.media_uses',
       't.asset_id IN (SELECT o.asset_id FROM private.offboarding_ordinary_pictures($1) AS o)'),
      ('public.media_storage_generations',
       '(t.content_hash, t.generation) IN (
          SELECT o.content_hash, o.generation FROM private.offboarding_ordinary_pictures($1) AS o)'),
      ('public.media_purge_claims',
       '(t.asset_id IN (SELECT o.asset_id FROM private.offboarding_ordinary_pictures($1) AS o)
         OR t.generation_id IN (
           SELECT g.id FROM public.media_storage_generations AS g
             JOIN private.offboarding_ordinary_pictures($1) AS o USING (content_hash, generation)
            WHERE g.tenant_id = $1))'),
      ('public.mission_control_tasks',
       't.id NOT IN (SELECT c.task_id FROM private.offboarding_care_tasks($1) AS c)'),
      ('public.mission_control_task_comments',
       't.task_id NOT IN (SELECT c.task_id FROM private.offboarding_care_tasks($1) AS c)'),
      ('public.mission_control_task_links',
       't.task_id NOT IN (SELECT c.task_id FROM private.offboarding_care_tasks($1) AS c)
        AND NOT pg_catalog.starts_with(t.record_type, ''member_care'')'),
      ('public.mission_control_task_events',
       't.task_id NOT IN (SELECT c.task_id FROM private.offboarding_care_tasks($1) AS c)'),
      ('public.mission_control_task_reminders',
       't.task_id NOT IN (SELECT c.task_id FROM private.offboarding_care_tasks($1) AS c)'),
      ('public.mission_control_attention_items',
       'NOT pg_catalog.starts_with(t.issue_type, ''member_care'')
        AND (t.task_id IS NULL
          OR t.task_id NOT IN (SELECT c.task_id FROM private.offboarding_care_tasks($1) AS c))
        AND NOT EXISTS (
          SELECT 1 FROM pg_catalog.regexp_matches(t::text, ''[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'', ''g'') AS named (id)
           WHERE (named.id[1] IN (
             SELECT m.id::text FROM public.email_inbound_messages AS m
              WHERE m.tenant_id = $1
                AND m.id NOT IN (SELECT o.mail_id FROM private.offboarding_ordinary_mail($1) AS o)
             UNION ALL
             SELECT d.dispatch_id::text FROM private.offboarding_excluded_dispatches($1) AS d)) IS TRUE)'),
      ('public.mission_control_automation_activity_logs',
       'pg_catalog.strpos(t::text, ''member_care'') = 0
        AND NOT t.created_tasks OPERATOR(pg_catalog.&&)
          ARRAY(SELECT c.task_id FROM private.offboarding_care_tasks($1) AS c)'),
      ('public.email_inbound_messages',
       't.id IN (SELECT o.mail_id FROM private.offboarding_ordinary_mail($1) AS o)'),
      ('public.support_inbound_routing_reviews',
       't.inbound_email_id IN (SELECT o.mail_id FROM private.offboarding_ordinary_mail($1) AS o)'),
      ('public.support_audit_log',
       '(t.metadata ->> ''inboundEmailId'' IS NULL OR t.metadata ->> ''inboundEmailId'' IN (
          SELECT o.mail_id::text FROM private.offboarding_ordinary_mail($1) AS o))'),
      ('public.workflow_dispatch_requests',
       't.id NOT IN (SELECT d.dispatch_id FROM private.offboarding_excluded_dispatches($1) AS d)'),
      ('public.workflow_work_claims',
       '(t.subject_type !~ ''^(email_inbound_message$|inbound_email_)'' OR t.subject_id IN (
          SELECT o.mail_id::text FROM private.offboarding_ordinary_mail($1) AS o))'),
      ('public.email_send_logs',
       '(t.purpose IS DISTINCT FROM ''support_reply'' OR t.id IN (
          SELECT r.outbound_send_log_id FROM public.support_messages AS r WHERE r.tenant_id = $1))'),
      ('public.email_events',
       '(t.resend_message_id IS NULL OR t.resend_message_id NOT IN (
          SELECT l.resend_message_id FROM public.email_send_logs AS l
           WHERE l.tenant_id = $1 AND l.resend_message_id IS NOT NULL AND l.purpose = ''support_reply''
             AND NOT EXISTS (
               SELECT 1 FROM public.support_messages AS r
                WHERE r.tenant_id = l.tenant_id AND r.outbound_send_log_id = l.id)))'),
      ('public.communication_events',
       '(t.email_send_log_id IS NULL OR t.email_send_log_id NOT IN (
          SELECT l.id FROM public.email_send_logs AS l
           WHERE l.tenant_id = $1 AND l.purpose = ''support_reply''
             AND NOT EXISTS (
               SELECT 1 FROM public.support_messages AS r
                WHERE r.tenant_id = l.tenant_id AND r.outbound_send_log_id = l.id)))')
    ) AS f (source_name, filter_sql)
   WHERE f.source_name = p_source_name;
$$;

COMMENT ON FUNCTION private.offboarding_row_filter(text) IS
  'The rows an offboarding export keeps of an ordinary table that also holds traces of Member '
  'Care. $1 is the organization. A conversation that moved to sealed care leaves a withdrawn '
  'message, and a reply log no support message names. NULL where a table needs no filter. IS '
  'TRUE in the attention items'' filter makes Postgres hash the left-out IDs once for a page; '
  'without it they become a join that is read again for every item.';

CREATE FUNCTION private.offboarding_sources()
RETURNS TABLE (source_name text, table_id oid, scope_sql text)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT n.nspname || '.' || c.relname, c.oid,
         s.scope_sql || COALESCE(' AND ' || private.offboarding_row_filter(n.nspname || '.' || c.relname), '')
    FROM pg_catalog.pg_class AS c
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
   CROSS JOIN LATERAL (
     SELECT CASE
       WHEN n.nspname = 'cms' THEN private.offboarding_cms_scope(c.oid, 't', 1)
       WHEN c.relname = 'tenants' THEN 't.id = $1'
       WHEN EXISTS (
         SELECT 1 FROM pg_catalog.pg_attribute AS a
          WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
       ) THEN 't.tenant_id = $1'
     END AS scope_sql
   ) AS s
   WHERE n.nspname IN ('public', 'cms')
     AND c.relkind IN ('r', 'p')
     AND NOT c.relispartition
     AND NOT (n.nspname = 'public'
       AND c.relname IN ('tenant_offboarding_exports', 'stripe_raw_events', 'stripe_connect_events'))
     AND c.relname !~ '^(member|sealed)_care(_|$)'
     AND s.scope_sql IS NOT NULL;
$$;

COMMENT ON FUNCTION private.offboarding_sources() IS
  'The tables an offboarding export reads and the predicate that keeps each to one '
  'organization ($1). Read from the catalog, so a new tenant table is never forgotten. Member '
  'Care tables and raw payment provider events are never among them.';

CREATE FUNCTION private.offboarding_omitted_columns(p_source_name text)
RETURNS text[]
LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT COALESCE(pg_catalog.array_agg(o.column_name ORDER BY o.column_name COLLATE "C"), '{}')
    FROM (VALUES
      ('public.account_claim_requests', 'token_sha256'),
      ('public.donation_saga_outbox', 'gateway_response'),
      ('public.donation_saga_outbox', 'request_params'),
      ('public.email_events', 'raw_event'),
      ('public.email_inbound_messages', 'payload'),
      ('public.legacy_account_invitations', 'link_token_sha256'),
      ('public.membership_invitations', 'selector'),
      ('public.membership_invitations', 'verifier_digest'),
      ('public.missionaries', 'health_signals'),
      ('public.missionaries', 'health_status'),
      ('public.missionaries', 'last_check_in'),
      ('public.missionaries', 'manual_attention'),
      ('public.payment_event_cases', 'provider_object'),
      ('public.pledge_charge_attempts', 'gateway_response'),
      ('public.protected_action_links', 'code_digest'),
      ('public.protected_action_links', 'landing_digest'),
      ('public.protected_action_links', 'sealed_credential'),
      ('public.protected_action_links', 'selector'),
      ('public.protected_action_links', 'verifier_digest'),
      ('public.recurring_provider_ops', 'req_params'),
      ('public.recurring_provider_ops', 'res_payload'),
      ('public.site_domain_verification_attempts', 'challenge_token'),
      ('public.tenant_email_settings', 'resend_api_key_encrypted')
    ) AS o (source_name, column_name)
   WHERE o.source_name = p_source_name;
$$;

COMMENT ON FUNCTION private.offboarding_omitted_columns(text) IS
  'Columns an offboarding export leaves out: link verifiers, sealed credentials, the mail '
  'provider key, what a provider was sent or answered word for word, and what Member Care '
  'notes on a missionary. The manifest names them.';

CREATE FUNCTION private.offboarding_key_columns(p_table oid)
RETURNS text[]
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT pg_catalog.array_remove(k.names, 'tenant_id')
    FROM pg_catalog.pg_index AS i
   CROSS JOIN LATERAL (
     SELECT pg_catalog.array_agg(a.attname::text ORDER BY x.position) AS names,
            pg_catalog.bool_and(a.attnotnull OR a.attname = 'tenant_id') AS usable
       FROM pg_catalog.unnest(i.indkey::int2[]) WITH ORDINALITY AS x (attnum, position)
       JOIN pg_catalog.pg_attribute AS a ON a.attrelid = i.indrelid AND a.attnum = x.attnum
      WHERE x.position <= i.indnkeyatts
   ) AS k
   WHERE i.indrelid = p_table AND i.indisunique AND i.indisvalid
     AND i.indpred IS NULL AND i.indexprs IS NULL AND k.usable
   ORDER BY i.indisprimary DESC, i.indnkeyatts, i.indexrelid
   LIMIT 1;
$$;

CREATE FUNCTION private.offboarding_rows_page(p_source_name text, p_tenant_id uuid, p_after jsonb)
RETURNS TABLE (content text, rows_read bigint, next_key jsonb)
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' SET "TimeZone" = 'UTC'
AS $$
DECLARE
  v_table oid;
  v_scope text;
  v_keys text[];
  v_order text;
  v_key_json text;
  v_after text := 'true';
BEGIN
  SELECT s.table_id, s.scope_sql INTO v_table, v_scope
    FROM private.offboarding_sources() AS s WHERE s.source_name = p_source_name;
  v_keys := private.offboarding_key_columns(v_table);
  IF v_table IS NULL OR v_keys IS NULL THEN
    RAISE EXCEPTION 'platform: % cannot be read in pages', p_source_name USING ERRCODE = '55000';
  END IF;

  SELECT COALESCE(pg_catalog.string_agg(pg_catalog.format('t.%I', k.name), ', ' ORDER BY k.position), '1'),
         COALESCE(pg_catalog.string_agg(pg_catalog.format('t.%I::text', k.name), ', ' ORDER BY k.position), '')
    INTO v_order, v_key_json
    FROM pg_catalog.unnest(v_keys) WITH ORDINALITY AS k (name, position);
  IF p_after IS NOT NULL THEN
    SELECT pg_catalog.format('ROW(%s) > ROW(%s)', v_order,
             pg_catalog.string_agg(pg_catalog.format('($2->>%s)::%s', k.position - 1,
               pg_catalog.format_type(a.atttypid, a.atttypmod)), ', ' ORDER BY k.position))
      INTO v_after
      FROM pg_catalog.unnest(v_keys) WITH ORDINALITY AS k (name, position)
      JOIN pg_catalog.pg_attribute AS a ON a.attrelid = v_table AND a.attname = k.name;
  END IF;

  -- A page holds at most 500 rows and about three megabytes, and always at least one row.
  RETURN QUERY EXECUTE pg_catalog.format($page$
    WITH read AS (
      SELECT (pg_catalog.to_jsonb(t) - $3)::text AS line,
             pg_catalog.jsonb_build_array(%1$s) AS key,
             pg_catalog.row_number() OVER (ORDER BY %2$s) AS n
        FROM %3$s AS t
       WHERE %4$s AND %5$s
       ORDER BY %2$s
       LIMIT 501
    ), sized AS (
      SELECT r.*, pg_catalog.sum(pg_catalog.octet_length(r.line) + 1) OVER (ORDER BY r.n) AS total
        FROM read AS r
    ), kept AS (
      SELECT s.* FROM sized AS s WHERE s.n = 1 OR (s.n <= 500 AND s.total <= 3000000)
    )
    SELECT COALESCE(pg_catalog.string_agg(k.line || E'\n', '' ORDER BY k.n), ''),
           pg_catalog.count(*),
           CASE WHEN pg_catalog.count(*) < (SELECT pg_catalog.count(*) FROM read)
             THEN (pg_catalog.array_agg(k.key ORDER BY k.n DESC))[1] END
      FROM kept AS k
  $page$, v_key_json, v_order, v_table::regclass, v_scope, v_after)
  USING p_tenant_id, p_after, private.offboarding_omitted_columns(p_source_name);
END;
$$;

CREATE FUNCTION private.offboarding_folders(p_tenant_id uuid)
RETURNS TABLE (bucket text, folder text, listed boolean)
LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path = ''
AS $$
  VALUES ('cms-media', p_tenant_id::text || '/', true),
         ('gift-files', p_tenant_id::text || '/', true),
         ('private-files', p_tenant_id::text || '/', false),
         ('email-assets', 'email-assets/' || p_tenant_id::text || '/', true),
         ('profiles', 'avatars/' || p_tenant_id::text || '/', true),
         ('profiles', 'covers/' || p_tenant_id::text || '/', true);
$$;

COMMENT ON FUNCTION private.offboarding_folders(uuid) IS
  'The Storage folders an offboarding export may read for one organization. Only the rows of '
  'private.stored_files say what private-files holds, so that folder is not listed. The '
  'pictures of the Member Care editor, in document-uploads, are in no folder here.';

CREATE FUNCTION private.offboarding_key_refusal(p_tenant_id uuid, p_bucket text, p_key text)
RETURNS text
LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_key ~ '[\\?#\u0001-\u001F\u007F-\u009F]' OR p_key ~* '%(25)*(2f|5c)'
      OR pg_catalog.regexp_replace(p_key, '%(25)*2e', '.', 'gi') ~ '(^|/)\.{0,2}(/|$)' THEN 'unsafe_key'
    WHEN NOT EXISTS (
      SELECT 1 FROM private.offboarding_folders(p_tenant_id) AS f
       WHERE f.bucket = p_bucket AND pg_catalog.starts_with(p_key, f.folder)
    ) THEN 'outside_organization'
  END;
$$;

COMMENT ON FUNCTION private.offboarding_key_refusal(uuid, text, text) IS
  'Why an offboarding export does not ask Storage for a key, or NULL when it may. A URL folds '
  'dot segments, so a planted key could otherwise climb to another bucket or service with the '
  'service key. packages/api/src/storage/tenant-export-key.ts holds the same rule.';

CREATE FUNCTION private.offboarding_refused_file(p_bucket text, p_key text, p_reason text)
RETURNS jsonb
LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object('bucket', p_bucket, 'refused', p_reason, 'keySha256',
    pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_key, 'UTF8')), 'hex'));
$$;

COMMENT ON FUNCTION private.offboarding_refused_file(text, text, text) IS
  'How a manifest records a file that was not read: its key may name another organization, so '
  'only the key''s digest is given.';

CREATE FUNCTION private.offboarding_files_page(p_tenant_id uuid, p_after jsonb)
RETURNS TABLE (files jsonb, next_key jsonb)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  WITH ordinary AS MATERIALIZED (
    SELECT o.asset_id, o.content_hash, o.generation
      FROM private.offboarding_ordinary_pictures(p_tenant_id) AS o
  ), held AS (
    SELECT o.bucket_id AS bucket, o.name AS object_key, NULL::text AS sha256
      FROM storage.objects AS o
      JOIN private.offboarding_folders(p_tenant_id) AS f
        ON f.listed AND f.bucket = o.bucket_id AND pg_catalog.starts_with(o.name, f.folder)
     -- A picture's key is its digest, then its generation if it has one, and '-w' and a
     -- width for a smaller copy. One that no ordinary picture names may be from care.
     WHERE o.bucket_id <> 'cms-media'
        OR (pg_catalog.left(pg_catalog.split_part(o.name, '/', 2), 64),
            pg_catalog.left(pg_catalog.split_part(o.name, '/', 3), 36))
           IN (SELECT p.content_hash, p.generation FROM ordinary AS p)
    UNION ALL
    SELECT 'cms-media', a.master_key, a.content_hash
      FROM public.media_assets AS a JOIN ordinary AS p ON p.asset_id = a.id
     WHERE a.tenant_id = p_tenant_id AND a.status IN ('ready', 'contained') AND a.master_key IS NOT NULL
    UNION ALL
    SELECT 'cms-media', v.value ->> 'key', v.value ->> 'sha256'
      FROM public.media_assets AS a JOIN ordinary AS p ON p.asset_id = a.id
     CROSS JOIN LATERAL pg_catalog.jsonb_each(a.variants) AS v
     WHERE a.tenant_id = p_tenant_id AND a.status IN ('ready', 'contained')
    UNION ALL
    SELECT 'gift-files', f.storage_key, f.sha256
      FROM public.gift_receipt_files AS f
     WHERE f.tenant_id = p_tenant_id AND f.status = 'ready'
    UNION ALL
    SELECT f.bucket, f.object_key, f.sha256
      FROM private.stored_files AS f
      JOIN private.file_kinds AS k ON k.kind = f.kind
     WHERE f.tenant_id = p_tenant_id AND f.status = 'ready'
       AND NOT 'care.access' = ANY (k.read_by || k.add_by || k.hold_by)
  ), page AS (
    SELECT h.bucket, h.object_key, pg_catalog.max(h.sha256) AS sha256,
           private.offboarding_key_refusal(p_tenant_id, h.bucket, h.object_key) AS refused,
           pg_catalog.row_number() OVER (ORDER BY h.bucket COLLATE "C", h.object_key COLLATE "C") AS n
      FROM held AS h
     WHERE h.object_key IS NOT NULL
       AND (p_after IS NULL
         OR (h.bucket COLLATE "C", h.object_key COLLATE "C") > (p_after ->> 0, p_after ->> 1))
     GROUP BY h.bucket, h.object_key
     ORDER BY h.bucket COLLATE "C", h.object_key COLLATE "C"
     LIMIT 26
  )
  SELECT COALESCE(pg_catalog.jsonb_agg(CASE WHEN p.refused IS NULL
             THEN pg_catalog.jsonb_build_object(
               'bucket', p.bucket, 'key', p.object_key, 'recordedSha256', p.sha256)
             ELSE private.offboarding_refused_file(p.bucket, p.object_key, p.refused) END
             ORDER BY p.n) FILTER (WHERE p.n <= 25), '[]'::jsonb),
         CASE WHEN pg_catalog.count(*) > 25 THEN
           (pg_catalog.array_agg(pg_catalog.jsonb_build_array(p.bucket, p.object_key) ORDER BY p.n))[25]
         END
    FROM page AS p;
$$;

COMMENT ON FUNCTION private.offboarding_files_page(uuid, jsonb) IS
  'Twenty-five stored files of one organization: what Storage holds under its folders, and '
  'what its rows say it holds, so a lost object is reported and not skipped. Member Care files '
  'are never among them, and a key no export may ask for is recorded as refused.';

CREATE FUNCTION private.plan_offboarding_steps(p_export public.tenant_offboarding_exports)
RETURNS void
LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
  INSERT INTO private.tenant_offboarding_export_steps
    (tenant_id, export_id, step_name, kind, source_name, page)
  SELECT p_export.tenant_id, p_export.id, s.kind || ':' || s.source_name || ':000001', s.kind, s.source_name, 1
    FROM (
      SELECT 'rows' AS kind, r.source_name FROM private.offboarding_sources() AS r
      UNION ALL VALUES ('files', 'storage'), ('archive', 'tar')
    ) AS s
  ON CONFLICT (export_id, step_name) DO NOTHING;
$$;

CREATE FUNCTION private.offboarding_export_json(p_export public.tenant_offboarding_exports)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
    'exportId', p_export.id,
    'tenantId', p_export.tenant_id,
    'status', p_export.status,
    'operatorUserId', p_export.operator_user_id,
    'operatorActive', private.is_platform_operator(p_export.operator_user_id),
    'startedByUserId', p_export.started_by_user_id,
    'recipientUserId', p_export.recipient_user_id,
    'reason', p_export.reason,
    'pausedReason', p_export.paused_reason,
    'failureReason', p_export.failure_reason,
    'rowCount', p_export.row_count,
    'fileCount', p_export.file_count,
    'missingFileCount', p_export.missing_file_count,
    'refusedFileCount', p_export.refused_file_count,
    'archiveSha256', p_export.archive_sha256,
    'archiveSizeBytes', p_export.archive_size_bytes,
    'completedSteps', (
      SELECT pg_catalog.count(*) FROM private.tenant_offboarding_export_steps AS s
       WHERE s.export_id = p_export.id AND s.completed_at IS NOT NULL),
    'plannedSteps', (
      SELECT pg_catalog.count(*) FROM private.tenant_offboarding_export_steps AS s
       WHERE s.export_id = p_export.id),
    'createdAt', p_export.created_at,
    'completedAt', p_export.completed_at,
    'downloadedAt', p_export.downloaded_at,
    'downloadCount', p_export.download_count);
$$;

CREATE FUNCTION private.record_offboarding_event(
  p_export public.tenant_offboarding_exports, p_actor uuid, p_action text, p_details jsonb
)
RETURNS void
LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (p_export.tenant_id, p_actor, p_action, 'tenant_offboarding_export', p_export.id::text,
    pg_catalog.jsonb_build_object(
      'tenant_id', p_export.tenant_id,
      'operator_user_id', p_export.operator_user_id,
      'recipient_user_id', p_export.recipient_user_id) || p_details);
$$;

CREATE FUNCTION private.offboarding_reason(p_reason text)
RETURNS text
LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_reason text := pg_catalog.btrim(
    p_reason,
    E' \t\n\r\u000B\f\u0085\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF');
BEGIN
  IF (pg_catalog.char_length(v_reason) BETWEEN 1 AND 500) IS NOT TRUE THEN
    RAISE EXCEPTION 'platform: a reason of 1 to 500 characters is required' USING ERRCODE = '22023';
  END IF;
  RETURN v_reason;
END;
$$;

CREATE FUNCTION private.hold_offboarding_export(p_export_id uuid, p_caller uuid)
RETURNS public.tenant_offboarding_exports
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_export public.tenant_offboarding_exports;
BEGIN
  SELECT * INTO v_export FROM public.tenant_offboarding_exports AS e
   WHERE e.id = p_export_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'platform: export not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_export.status NOT IN ('queued', 'running') THEN
    RETURN v_export;
  END IF;

  -- A removal from the operator list waits for this step, and a step for a removal.
  PERFORM 1 FROM authz.platform_operators AS o
    WHERE o.user_id = v_export.operator_user_id FOR KEY SHARE;
  IF FOUND THEN
    RETURN v_export;
  END IF;

  UPDATE public.tenant_offboarding_exports AS e
     SET status = 'paused', paused_reason = 'operator_removed', updated_at = pg_catalog.now()
   WHERE e.id = v_export.id
  RETURNING * INTO v_export;
  PERFORM private.record_offboarding_event(v_export, p_caller, 'tenant_offboarding_export_paused',
    pg_catalog.jsonb_build_object('paused_reason', 'operator_removed'));
  RETURN v_export;
END;
$$;

COMMENT ON FUNCTION private.hold_offboarding_export(uuid, uuid) IS
  'Locks an export and pauses it when the operator it runs for has left the operator list.';

CREATE FUNCTION platform.start_tenant_offboarding_export(
  p_tenant_id uuid, p_recipient_user_id uuid, p_reason text, p_idempotency_key text
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_operator uuid := platform.require_operator();
  v_reason text;
  v_status text;
  v_export public.tenant_offboarding_exports;
BEGIN
  PERFORM private.lock_platform_operator_row(v_operator);
  v_reason := private.offboarding_reason(p_reason);
  IF p_tenant_id IS NULL OR p_recipient_user_id IS NULL
     OR (pg_catalog.char_length(pg_catalog.btrim(p_idempotency_key)) BETWEEN 1 AND 200) IS NOT TRUE THEN
    RAISE EXCEPTION 'platform: an organization, a recipient and a request key are required'
      USING ERRCODE = '22023';
  END IF;

  SELECT t.status INTO v_status FROM public.tenants AS t WHERE t.id = p_tenant_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'platform: organization not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_status <> 'closed' THEN
    RAISE EXCEPTION 'platform: only a closed organization can be exported'
      USING ERRCODE = '55000', HINT = 'TENANT_NOT_CLOSED';
  END IF;

  SELECT * INTO v_export FROM public.tenant_offboarding_exports AS e
   WHERE e.tenant_id = p_tenant_id AND e.idempotency_key = pg_catalog.btrim(p_idempotency_key);
  IF FOUND THEN
    IF v_export.recipient_user_id <> p_recipient_user_id OR v_export.reason <> v_reason THEN
      RAISE EXCEPTION 'platform: this request key started another export'
        USING ERRCODE = '55000', HINT = 'REQUEST_KEY_REUSED';
    END IF;
    RETURN private.offboarding_export_json(v_export) || '{"created": false}'::jsonb;
  END IF;

  -- No command changes a closed organization's memberships, so its administrators now are
  -- those it had when it closed. A revoked row has lost the flag.
  IF NOT EXISTS (
    SELECT 1 FROM authz.memberships AS m
     WHERE m.tenant_id = p_tenant_id AND m.user_id = p_recipient_user_id
       AND m.role = 'staff' AND m.is_tenant_admin AND m.is_active AND m.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'platform: the recipient was not an administrator of the organization when it closed'
      USING ERRCODE = '22023', HINT = 'RECIPIENT_NOT_TENANT_ADMIN';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.tenant_offboarding_exports AS e
     WHERE e.tenant_id = p_tenant_id AND e.status IN ('queued', 'running', 'paused')
  ) THEN
    RAISE EXCEPTION 'platform: an export of this organization is not finished'
      USING ERRCODE = '55000', HINT = 'EXPORT_IN_PROGRESS';
  END IF;

  INSERT INTO public.tenant_offboarding_exports
    (tenant_id, operator_user_id, started_by_user_id, recipient_user_id, reason, idempotency_key)
  VALUES (p_tenant_id, v_operator, v_operator, p_recipient_user_id, v_reason,
    pg_catalog.btrim(p_idempotency_key))
  RETURNING * INTO v_export;
  PERFORM private.plan_offboarding_steps(v_export);
  PERFORM private.record_offboarding_event(v_export, v_operator, 'tenant_offboarding_export_started',
    pg_catalog.jsonb_build_object('reason', v_reason));
  RETURN private.offboarding_export_json(v_export) || '{"created": true}'::jsonb;
END;
$$;

CREATE FUNCTION platform.resume_tenant_offboarding_export(p_export_id uuid, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_operator uuid := platform.require_operator();
  v_reason text;
  v_export public.tenant_offboarding_exports;
  v_previous uuid;
BEGIN
  PERFORM private.lock_platform_operator_row(v_operator);
  v_reason := private.offboarding_reason(p_reason);
  v_export := private.hold_offboarding_export(p_export_id, v_operator);
  IF v_export.status <> 'paused' THEN
    RAISE EXCEPTION 'platform: only a paused export can be resumed'
      USING ERRCODE = '55000', HINT = 'EXPORT_NOT_PAUSED';
  END IF;

  v_previous := v_export.operator_user_id;
  UPDATE public.tenant_offboarding_exports AS e
     SET status = 'running', paused_reason = NULL, operator_user_id = v_operator,
         updated_at = pg_catalog.now()
   WHERE e.id = v_export.id
  RETURNING * INTO v_export;
  PERFORM private.record_offboarding_event(v_export, v_operator, 'tenant_offboarding_export_resumed',
    pg_catalog.jsonb_build_object('reason', v_reason, 'previous_operator_user_id', v_previous));
  RETURN private.offboarding_export_json(v_export);
END;
$$;

CREATE FUNCTION platform.tenant_offboarding_exports(p_tenant_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_operator uuid := platform.require_operator();
BEGIN
  RETURN COALESCE((
    SELECT pg_catalog.jsonb_agg(private.offboarding_export_json(e) ORDER BY e.created_at DESC, e.id)
      FROM public.tenant_offboarding_exports AS e WHERE e.tenant_id = p_tenant_id
  ), '[]'::jsonb);
END;
$$;

CREATE FUNCTION platform.claim_tenant_offboarding_step(p_export_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_operator uuid := platform.require_operator();
  v_export public.tenant_offboarding_exports;
  v_step private.tenant_offboarding_export_steps;
  v_content text;
  v_rows bigint;
  v_files jsonb;
  v_next jsonb;
  v_claim uuid := pg_catalog.gen_random_uuid();
  v_sha256 text;
  v_folder text;
BEGIN
  PERFORM private.lock_platform_operator_row(v_operator);
  v_export := private.hold_offboarding_export(p_export_id, v_operator);
  IF v_export.status NOT IN ('queued', 'running') THEN
    RETURN pg_catalog.jsonb_build_object(
      'status', v_export.status, 'tenantId', v_export.tenant_id, 'step', NULL);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.tenants AS t WHERE t.id = v_export.tenant_id AND t.status = 'closed'
  ) THEN
    RAISE EXCEPTION 'platform: only a closed organization can be exported'
      USING ERRCODE = '55000', HINT = 'TENANT_NOT_CLOSED';
  END IF;
  IF v_export.status = 'queued' THEN
    UPDATE public.tenant_offboarding_exports AS e
       SET status = 'running', updated_at = pg_catalog.now()
     WHERE e.id = v_export.id
    RETURNING * INTO v_export;
  END IF;
  v_folder := v_export.tenant_id::text || '/' || v_export.id::text || '/';

  -- Empty tables finish here, at most forty in one call.
  FOR attempt IN 1..40 LOOP
    SELECT * INTO STRICT v_step FROM private.tenant_offboarding_export_steps AS s
     WHERE s.export_id = v_export.id AND s.completed_at IS NULL
     ORDER BY pg_catalog.array_position(ARRAY['rows', 'files', 'archive'], s.kind),
              s.source_name COLLATE "C", s.page
     LIMIT 1;

    IF v_step.kind = 'archive' THEN
      -- A table added since the start gets its steps before the archive is first claimed, and
      -- none after: another run may already be writing an archive without it.
      IF v_step.archive_manifest IS NULL THEN
        PERFORM private.plan_offboarding_steps(v_export);
        CONTINUE WHEN EXISTS (
          SELECT 1 FROM private.tenant_offboarding_export_steps AS s
           WHERE s.export_id = v_export.id AND s.completed_at IS NULL AND s.kind <> 'archive');
      END IF;
      UPDATE private.tenant_offboarding_export_steps AS s
         SET claim_id = v_claim, claimed_at = pg_catalog.now(), attempts = s.attempts + 1,
             storage_key = private.offboarding_archive_part_key(v_export.tenant_id, v_export.id, 1),
             archive_manifest = COALESCE(s.archive_manifest, private.offboarding_manifest(v_export)),
             archive_part_size_bytes = COALESCE(s.archive_part_size_bytes, 33554432)
       WHERE s.export_id = v_export.id AND s.step_name = v_step.step_name
      RETURNING * INTO v_step;
      RETURN pg_catalog.jsonb_build_object(
        'status', v_export.status, 'tenantId', v_export.tenant_id, 'step',
        pg_catalog.jsonb_build_object(
          'kind', 'archive', 'claimId', v_claim, 'name', v_step.step_name,
          'manifest', v_step.archive_manifest, 'partSizeBytes', v_step.archive_part_size_bytes,
          'parts', v_step.archive_parts, 'progress', v_step.archive_progress));
    END IF;

    IF v_step.kind = 'files' THEN
      SELECT f.files, f.next_key INTO STRICT v_files, v_next
        FROM private.offboarding_files_page(v_export.tenant_id, v_step.after_key) AS f;
      UPDATE private.tenant_offboarding_export_steps AS s
         SET claim_id = v_claim, claimed_at = pg_catalog.now(), attempts = s.attempts + 1,
             files = v_files, next_key = v_next
       WHERE s.export_id = v_export.id AND s.step_name = v_step.step_name;
      RETURN pg_catalog.jsonb_build_object(
        'status', v_export.status, 'tenantId', v_export.tenant_id, 'step',
        pg_catalog.jsonb_build_object(
          'kind', 'files', 'claimId', v_claim, 'name', v_step.step_name, 'files', v_files));
    END IF;

    SELECT r.content, r.rows_read, r.next_key INTO STRICT v_content, v_rows, v_next
      FROM private.offboarding_rows_page(v_step.source_name, v_export.tenant_id, v_step.after_key) AS r;
    IF v_rows = 0 THEN
      UPDATE private.tenant_offboarding_export_steps AS s
         SET completed_at = pg_catalog.now(), attempts = s.attempts + 1
       WHERE s.export_id = v_export.id AND s.step_name = v_step.step_name;
      CONTINUE;
    END IF;
    v_sha256 := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_content, 'UTF8')), 'hex');
    UPDATE private.tenant_offboarding_export_steps AS s
       SET claim_id = v_claim, claimed_at = pg_catalog.now(), attempts = s.attempts + 1,
           next_key = v_next, row_count = v_rows, sha256 = v_sha256,
           byte_size = pg_catalog.octet_length(pg_catalog.convert_to(v_content, 'UTF8')),
           storage_key = v_folder || 'parts/' || s.source_name || '/'
             || pg_catalog.lpad(s.page::text, 6, '0') || '-' || v_sha256 || '.ndjson'
     WHERE s.export_id = v_export.id AND s.step_name = v_step.step_name
    RETURNING * INTO v_step;
    RETURN pg_catalog.jsonb_build_object(
        'status', v_export.status, 'tenantId', v_export.tenant_id, 'step',
      pg_catalog.jsonb_build_object(
        'kind', 'rows', 'claimId', v_claim, 'name', v_step.step_name,
        'storageKey', v_step.storage_key, 'sha256', v_step.sha256,
        'byteSize', v_step.byte_size, 'content', v_content));
  END LOOP;
  RETURN pg_catalog.jsonb_build_object(
      'status', v_export.status, 'tenantId', v_export.tenant_id, 'step', NULL);
END;
$$;

CREATE FUNCTION private.offboarding_manifest(p_export public.tenant_offboarding_exports)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' SET "TimeZone" = 'UTC'
AS $$
  SELECT pg_catalog.jsonb_build_object(
    'format', 'asym-organization-export',
    'version', 1,
    'exportId', p_export.id,
    'tenantId', p_export.tenant_id,
    'startedAt', p_export.created_at,
    'rowCount', p_export.row_count,
    'fileCount', p_export.file_count,
    'missingFileCount', p_export.missing_file_count,
    'refusedFileCount', p_export.refused_file_count,
    'tables', (
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'name', t.source_name, 'rows', t.rows_read,
          'omittedColumns', private.offboarding_omitted_columns(t.source_name))
        ORDER BY t.source_name COLLATE "C")
        FROM (
          SELECT s.source_name, pg_catalog.sum(s.row_count) AS rows_read
            FROM private.tenant_offboarding_export_steps AS s
           WHERE s.export_id = p_export.id AND s.kind = 'rows'
           GROUP BY s.source_name
        ) AS t),
    'notIncluded', pg_catalog.jsonb_build_array(
      'Tables in the private, authz and platform schemas',
      'Member Care records, pictures and files, which this export leaves out of every organization',
      'Pictures that no ordinary picture record names',
      'Mail that Support Hub withdrew or had not finished sorting',
      'Raw webhook events of the payment provider',
      'Unfinished uploads, temporary import files and operator debugging files'));
$$;

CREATE FUNCTION platform.tenant_offboarding_entries(p_export_id uuid, p_skip integer)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_operator uuid := platform.require_operator();
  v_export public.tenant_offboarding_exports;
BEGIN
  PERFORM private.lock_platform_operator_row(v_operator);
  v_export := private.hold_offboarding_export(p_export_id, v_operator);
  IF v_export.status <> 'running' THEN
    RETURN pg_catalog.jsonb_build_object('status', v_export.status, 'entries', '[]'::jsonb);
  END IF;
  RETURN pg_catalog.jsonb_build_object('status', v_export.status, 'entries', COALESCE((
    SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'kind', s.kind, 'source', s.source_name, 'page', s.page, 'rows', s.row_count,
        'storageKey', s.storage_key, 'sha256', s.sha256, 'byteSize', s.byte_size,
        'files', s.files)
      ORDER BY s.n)
      FROM (
        SELECT d.*, pg_catalog.row_number() OVER (
                 ORDER BY pg_catalog.array_position(ARRAY['rows', 'files'], d.kind),
                          d.source_name COLLATE "C", d.page) AS n
          FROM private.tenant_offboarding_export_steps AS d
         WHERE d.export_id = v_export.id AND d.completed_at IS NOT NULL
           AND (d.row_count > 0 OR d.files <> '[]'::jsonb)
      ) AS s
     WHERE s.n > GREATEST(p_skip, 0) AND s.n <= GREATEST(p_skip, 0) + 200
  ), '[]'::jsonb));
END;
$$;

CREATE FUNCTION platform.save_tenant_offboarding_archive(
  p_export_id uuid, p_claim_id uuid, p_part jsonb, p_progress jsonb
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_operator uuid := platform.require_operator();
  v_export public.tenant_offboarding_exports;
  v_step private.tenant_offboarding_export_steps;
  v_parts jsonb;
  v_count integer;
  v_bytes bigint;
BEGIN
  PERFORM private.lock_platform_operator_row(v_operator);
  v_export := private.hold_offboarding_export(p_export_id, v_operator);

  SELECT * INTO v_step FROM private.tenant_offboarding_export_steps AS s
   WHERE s.export_id = v_export.id AND s.claim_id = p_claim_id AND s.kind = 'archive';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'platform: another run claimed this step'
      USING ERRCODE = '55000', HINT = 'STEP_RECLAIMED';
  END IF;
  IF v_step.completed_at IS NOT NULL OR v_export.status <> 'running' THEN
    RETURN pg_catalog.jsonb_build_object('status', v_export.status, 'saved', false);
  END IF;

  -- Every part but the last is full, so the count of parts gives the bytes written. The last
  -- part is never saved here: finish_tenant_offboarding_step records it.
  v_parts := v_step.archive_parts || pg_catalog.jsonb_build_array(p_part);
  v_count := pg_catalog.jsonb_array_length(v_parts);
  v_bytes := v_count::bigint * v_step.archive_part_size_bytes;
  IF (private.offboarding_archive_parts_fit(v_export.tenant_id, v_export.id, v_parts, v_bytes)
      AND (v_parts -> -1 -> 'bytes') = pg_catalog.to_jsonb(v_step.archive_part_size_bytes)
      AND private.offboarding_progress_fits(p_progress, v_count, v_bytes)) IS NOT TRUE THEN
    RAISE EXCEPTION 'platform: an archive takes its next part, whole, and the position after it'
      USING ERRCODE = '22023';
  END IF;

  UPDATE private.tenant_offboarding_export_steps AS s
     SET archive_parts = v_parts, archive_progress = p_progress
   WHERE s.export_id = v_export.id AND s.step_name = v_step.step_name;
  RETURN pg_catalog.jsonb_build_object('status', v_export.status, 'saved', true);
END;
$$;

CREATE FUNCTION platform.finish_tenant_offboarding_step(
  p_export_id uuid, p_claim_id uuid, p_sha256 text, p_byte_size bigint, p_files jsonb, p_parts jsonb,
  p_problem text
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_operator uuid := platform.require_operator();
  v_export public.tenant_offboarding_exports;
  v_step private.tenant_offboarding_export_steps;
  v_files jsonb;
  v_missing bigint := 0;
  v_refused bigint := 0;
BEGIN
  PERFORM private.lock_platform_operator_row(v_operator);
  v_export := private.hold_offboarding_export(p_export_id, v_operator);

  SELECT * INTO v_step FROM private.tenant_offboarding_export_steps AS s
   WHERE s.export_id = v_export.id AND s.claim_id = p_claim_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'platform: another run claimed this step'
      USING ERRCODE = '55000', HINT = 'STEP_RECLAIMED';
  END IF;
  IF v_step.completed_at IS NOT NULL OR v_export.status <> 'running' THEN
    RETURN pg_catalog.jsonb_build_object('status', v_export.status,
      'recorded', v_step.completed_at IS NOT NULL);
  END IF;

  IF p_problem IS NOT NULL THEN
    UPDATE public.tenant_offboarding_exports AS e
       SET status = 'failed', failure_reason = pg_catalog.left(p_problem, 200), updated_at = pg_catalog.now()
     WHERE e.id = v_export.id
    RETURNING * INTO v_export;
    PERFORM private.record_offboarding_event(v_export, v_operator, 'tenant_offboarding_export_failed',
      pg_catalog.jsonb_build_object('step', v_step.step_name, 'failure_reason', v_export.failure_reason));
    RETURN pg_catalog.jsonb_build_object('status', v_export.status, 'recorded', false);
  END IF;

  IF v_step.kind = 'rows' THEN
    IF p_sha256 IS DISTINCT FROM v_step.sha256 OR p_byte_size IS DISTINCT FROM v_step.byte_size THEN
      RAISE EXCEPTION 'platform: the stored page differs from the page that was read' USING ERRCODE = '22023';
    END IF;
  ELSIF v_step.kind = 'files' THEN
    -- The result names each claimed file by its position, so it can add or drop none.
    IF pg_catalog.jsonb_typeof(p_files) IS DISTINCT FROM 'array'
       OR pg_catalog.jsonb_array_length(p_files) <> pg_catalog.jsonb_array_length(v_step.files)
       OR EXISTS (
         SELECT 1
           FROM pg_catalog.jsonb_array_elements(v_step.files) WITH ORDINALITY AS c (value, n)
           JOIN pg_catalog.jsonb_array_elements(p_files) WITH ORDINALITY AS r (value, n) USING (n)
          WHERE (r.value ->> 'refused' IN ('unsafe_key', 'outside_organization')
             OR (c.value ->> 'refused' IS NULL AND r.value ->> 'refused' IS NULL
               AND ((r.value ->> 'missing')::boolean
                 OR (r.value ->> 'sha256' ~ '^[0-9a-f]{64}$' AND (r.value ->> 'byteSize')::bigint >= 0)))
            ) IS NOT TRUE
       ) THEN
      RAISE EXCEPTION 'platform: the result does not match the files that were claimed' USING ERRCODE = '22023';
    END IF;
    SELECT COALESCE(pg_catalog.jsonb_agg(CASE
               WHEN c.value ->> 'refused' IS NOT NULL THEN c.value
               WHEN r.value ->> 'refused' IS NOT NULL THEN private.offboarding_refused_file(
                 c.value ->> 'bucket', c.value ->> 'key', r.value ->> 'refused')
               WHEN (r.value ->> 'missing')::boolean THEN c.value || '{"missing": true}'::jsonb
               ELSE c.value || pg_catalog.jsonb_build_object(
                 'missing', false, 'sha256', r.value ->> 'sha256', 'byteSize', (r.value ->> 'byteSize')::bigint)
             END ORDER BY c.n), '[]'::jsonb),
           pg_catalog.count(*) FILTER (WHERE r.value ->> 'refused' IS NULL AND (r.value ->> 'missing')::boolean),
           pg_catalog.count(*) FILTER (WHERE r.value ->> 'refused' IS NOT NULL)
      INTO v_files, v_missing, v_refused
      FROM pg_catalog.jsonb_array_elements(v_step.files) WITH ORDINALITY AS c (value, n)
      JOIN pg_catalog.jsonb_array_elements(p_files) WITH ORDINALITY AS r (value, n) USING (n);
  ELSE
    IF EXISTS (
      SELECT 1 FROM private.tenant_offboarding_export_steps AS s
       WHERE s.export_id = v_export.id AND s.completed_at IS NULL AND s.kind <> 'archive'
    ) THEN
      RAISE EXCEPTION 'platform: another step of this export is not finished'
        USING ERRCODE = '55000', HINT = 'STEPS_UNFINISHED';
    END IF;
    IF (CASE WHEN private.offboarding_archive_parts_fit(v_export.tenant_id, v_export.id, p_parts, p_byte_size)
          THEN p_sha256 ~ '^[0-9a-f]{64}$' AND p_parts - (-1) = v_step.archive_parts
            AND (p_parts -> -1 ->> 'bytes')::bigint <= v_step.archive_part_size_bytes
          ELSE false END) IS NOT TRUE THEN
      RAISE EXCEPTION 'platform: the archive needs a digest, its size, the parts saved and one last part'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  UPDATE private.tenant_offboarding_export_steps AS s
     SET completed_at = pg_catalog.now(), files = COALESCE(v_files, s.files),
         sha256 = COALESCE(p_sha256, s.sha256), byte_size = COALESCE(p_byte_size, s.byte_size)
   WHERE s.export_id = v_export.id AND s.step_name = v_step.step_name;

  IF v_step.next_key IS NOT NULL THEN
    INSERT INTO private.tenant_offboarding_export_steps
      (tenant_id, export_id, step_name, kind, source_name, page, after_key)
    VALUES (v_export.tenant_id, v_export.id,
      v_step.kind || ':' || v_step.source_name || ':' || pg_catalog.lpad((v_step.page + 1)::text, 6, '0'),
      v_step.kind, v_step.source_name, v_step.page + 1, v_step.next_key);
  END IF;

  IF v_step.kind = 'archive' THEN
    UPDATE public.tenant_offboarding_exports AS e
       SET status = 'ready', archive_storage_key = v_step.storage_key, archive_sha256 = p_sha256,
           archive_size_bytes = p_byte_size, archive_parts = p_parts, manifest = v_step.archive_manifest,
           completed_at = pg_catalog.now(), updated_at = pg_catalog.now()
     WHERE e.id = v_export.id
    RETURNING * INTO v_export;
    PERFORM private.record_offboarding_event(v_export, v_operator, 'tenant_offboarding_export_completed',
      pg_catalog.jsonb_build_object('archive_sha256', p_sha256, 'archive_size_bytes', p_byte_size,
        'row_count', v_export.row_count, 'file_count', v_export.file_count));
  ELSE
    UPDATE public.tenant_offboarding_exports AS e
       SET row_count = e.row_count + v_step.row_count,
           file_count = e.file_count + COALESCE(pg_catalog.jsonb_array_length(v_files), 0)
             - v_missing - v_refused,
           missing_file_count = e.missing_file_count + v_missing,
           refused_file_count = e.refused_file_count + v_refused, updated_at = pg_catalog.now()
     WHERE e.id = v_export.id;
  END IF;
  RETURN pg_catalog.jsonb_build_object('status', v_export.status, 'recorded', true);
END;
$$;

CREATE FUNCTION private.password_proof_is_recent()
RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM pg_catalog.jsonb_array_elements(CASE
        WHEN pg_catalog.jsonb_typeof(auth.jwt() -> 'amr') = 'array' THEN auth.jwt() -> 'amr'
        ELSE '[]'::jsonb END) AS m (value)
     WHERE m.value ->> 'method' = 'password'
       AND CASE WHEN pg_catalog.jsonb_typeof(m.value -> 'timestamp') = 'number' THEN
         (m.value ->> 'timestamp')::numeric
           BETWEEN EXTRACT(epoch FROM pg_catalog.statement_timestamp()) - 600
               AND EXTRACT(epoch FROM pg_catalog.statement_timestamp()) + 60
         ELSE false END
  );
$$;

COMMENT ON FUNCTION private.password_proof_is_recent() IS
  'Whether the caller''s signed session records a password sign-in of the last ten minutes, '
  'the age and method private.staff_session_proofs accepts.';

CREATE FUNCTION public.read_offboarding_export_for_download(p_export_id uuid)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_caller uuid := auth.uid();
  v_export public.tenant_offboarding_exports;
BEGIN
  SELECT e.* INTO v_export
    FROM public.tenant_offboarding_exports AS e
    JOIN public.tenants AS t ON t.id = e.tenant_id
   WHERE e.id = p_export_id AND e.recipient_user_id = v_caller
     AND e.status = 'ready' AND t.status = 'closed'
     FOR UPDATE OF e;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  -- Auth ends no session when it bans a login, so the ban is read here. The row is read as
  -- JSON because the stand-in auth schema of the CI database has neither column.
  IF NOT private.staff_session_is_current(v_caller, (auth.jwt() ->> 'session_id')::uuid)
     OR NOT EXISTS (
       SELECT 1 FROM auth.users AS u CROSS JOIN LATERAL pg_catalog.to_jsonb(u) AS login (facts)
        WHERE u.id = v_caller AND login.facts ->> 'deleted_at' IS NULL
          AND ((login.facts ->> 'banned_until')::timestamptz > pg_catalog.clock_timestamp()) IS NOT TRUE
     ) THEN
    RAISE EXCEPTION 'Sign in again.' USING ERRCODE = '42501', HINT = 'SESSION_EXPIRED';
  END IF;
  IF NOT private.password_proof_is_recent() THEN
    RAISE EXCEPTION 'A recent password sign-in is required.'
      USING ERRCODE = '42501', HINT = 'FRESH_PROOF_REQUIRED';
  END IF;

  UPDATE public.tenant_offboarding_exports AS e
     SET downloaded_at = pg_catalog.now(), download_count = e.download_count + 1
   WHERE e.id = v_export.id;
  PERFORM private.record_offboarding_event(v_export, v_caller, 'tenant_offboarding_export_downloaded',
    pg_catalog.jsonb_build_object('archive_sha256', v_export.archive_sha256));
  RETURN pg_catalog.jsonb_build_object(
    'export_id', v_export.id,
    'tenant_id', v_export.tenant_id,
    'archive_parts', v_export.archive_parts,
    'archive_sha256', v_export.archive_sha256,
    'archive_size_bytes', v_export.archive_size_bytes,
    'manifest', v_export.manifest);
END;
$$;

COMMENT ON FUNCTION public.read_offboarding_export_for_download(uuid) IS
  'The finished export of a closed organization, for the one person its record names, after a '
  'password sign-in of the last ten minutes (AL-2683). NULL for everyone else. Asks for no '
  'membership. Records each download. EXECUTE for authenticated only.';

CREATE FUNCTION public.start_tenant_offboarding_export(
  p_tenant_id uuid, p_recipient_user_id uuid, p_reason text, p_idempotency_key text
)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  SELECT platform.start_tenant_offboarding_export(p_tenant_id, p_recipient_user_id, p_reason, p_idempotency_key);
$$;
CREATE FUNCTION public.resume_tenant_offboarding_export(p_export_id uuid, p_reason text)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  SELECT platform.resume_tenant_offboarding_export(p_export_id, p_reason);
$$;
CREATE FUNCTION public.list_tenant_offboarding_exports(p_tenant_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT platform.tenant_offboarding_exports(p_tenant_id);
$$;
CREATE FUNCTION public.claim_tenant_offboarding_step(p_export_id uuid)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  SELECT platform.claim_tenant_offboarding_step(p_export_id);
$$;
CREATE FUNCTION public.tenant_offboarding_entries(p_export_id uuid, p_skip integer)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  SELECT platform.tenant_offboarding_entries(p_export_id, p_skip);
$$;
CREATE FUNCTION public.save_tenant_offboarding_archive(
  p_export_id uuid, p_claim_id uuid, p_part jsonb, p_progress jsonb
)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  SELECT platform.save_tenant_offboarding_archive(p_export_id, p_claim_id, p_part, p_progress);
$$;
CREATE FUNCTION public.finish_tenant_offboarding_step(
  p_export_id uuid, p_claim_id uuid, p_sha256 text, p_byte_size bigint, p_files jsonb, p_parts jsonb,
  p_problem text
)
RETURNS jsonb LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  SELECT platform.finish_tenant_offboarding_step(
    p_export_id, p_claim_id, p_sha256, p_byte_size, p_files, p_parts, p_problem);
$$;

ALTER FUNCTION private.offboarding_archive_part_key(uuid, uuid, bigint) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.offboarding_archive_part_key(uuid, uuid, bigint)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
ALTER FUNCTION private.offboarding_archive_parts_fit(uuid, uuid, jsonb, bigint) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.offboarding_archive_parts_fit(uuid, uuid, jsonb, bigint)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
ALTER FUNCTION private.offboarding_digest_state_fits(jsonb, bigint) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.offboarding_digest_state_fits(jsonb, bigint)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
ALTER FUNCTION private.offboarding_progress_fits(jsonb, bigint, bigint) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.offboarding_progress_fits(jsonb, bigint, bigint)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
ALTER FUNCTION private.offboarding_cms_scope(oid, text, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.offboarding_cms_scope(oid, text, integer)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
ALTER FUNCTION private.offboarding_ordinary_pictures(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.offboarding_ordinary_pictures(uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
ALTER FUNCTION private.offboarding_ordinary_mail(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.offboarding_ordinary_mail(uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
ALTER FUNCTION private.offboarding_excluded_dispatches(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.offboarding_excluded_dispatches(uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
ALTER FUNCTION private.offboarding_care_tasks(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.offboarding_care_tasks(uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
ALTER FUNCTION private.offboarding_row_filter(text) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.offboarding_row_filter(text)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
ALTER FUNCTION private.offboarding_sources() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.offboarding_sources()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
ALTER FUNCTION private.offboarding_omitted_columns(text) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.offboarding_omitted_columns(text)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
ALTER FUNCTION private.offboarding_key_columns(oid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.offboarding_key_columns(oid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
ALTER FUNCTION private.offboarding_rows_page(text, uuid, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.offboarding_rows_page(text, uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
ALTER FUNCTION private.offboarding_folders(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.offboarding_folders(uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
ALTER FUNCTION private.offboarding_key_refusal(uuid, text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.offboarding_key_refusal(uuid, text, text)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
ALTER FUNCTION private.offboarding_refused_file(text, text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.offboarding_refused_file(text, text, text)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
ALTER FUNCTION private.offboarding_files_page(uuid, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.offboarding_files_page(uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
ALTER FUNCTION private.plan_offboarding_steps(public.tenant_offboarding_exports) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.plan_offboarding_steps(public.tenant_offboarding_exports)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
ALTER FUNCTION private.offboarding_export_json(public.tenant_offboarding_exports) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.offboarding_export_json(public.tenant_offboarding_exports)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
ALTER FUNCTION private.record_offboarding_event(public.tenant_offboarding_exports, uuid, text, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.record_offboarding_event(public.tenant_offboarding_exports, uuid, text, jsonb)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
ALTER FUNCTION private.offboarding_reason(text) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.offboarding_reason(text)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
ALTER FUNCTION private.hold_offboarding_export(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.hold_offboarding_export(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
ALTER FUNCTION private.offboarding_manifest(public.tenant_offboarding_exports) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.offboarding_manifest(public.tenant_offboarding_exports)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
ALTER FUNCTION private.password_proof_is_recent() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.password_proof_is_recent()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
ALTER FUNCTION platform.start_tenant_offboarding_export(uuid, uuid, text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION platform.start_tenant_offboarding_export(uuid, uuid, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION platform.start_tenant_offboarding_export(uuid, uuid, text, text) TO authenticated;
ALTER FUNCTION platform.resume_tenant_offboarding_export(uuid, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION platform.resume_tenant_offboarding_export(uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION platform.resume_tenant_offboarding_export(uuid, text) TO authenticated;
ALTER FUNCTION platform.tenant_offboarding_exports(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION platform.tenant_offboarding_exports(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION platform.tenant_offboarding_exports(uuid) TO authenticated;
ALTER FUNCTION platform.claim_tenant_offboarding_step(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION platform.claim_tenant_offboarding_step(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION platform.claim_tenant_offboarding_step(uuid) TO authenticated;
ALTER FUNCTION platform.tenant_offboarding_entries(uuid, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION platform.tenant_offboarding_entries(uuid, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION platform.tenant_offboarding_entries(uuid, integer) TO authenticated;
ALTER FUNCTION platform.save_tenant_offboarding_archive(uuid, uuid, jsonb, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION platform.save_tenant_offboarding_archive(uuid, uuid, jsonb, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION platform.save_tenant_offboarding_archive(uuid, uuid, jsonb, jsonb) TO authenticated;
ALTER FUNCTION platform.finish_tenant_offboarding_step(uuid, uuid, text, bigint, jsonb, jsonb, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION platform.finish_tenant_offboarding_step(uuid, uuid, text, bigint, jsonb, jsonb, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION platform.finish_tenant_offboarding_step(uuid, uuid, text, bigint, jsonb, jsonb, text) TO authenticated;
ALTER FUNCTION public.start_tenant_offboarding_export(uuid, uuid, text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.start_tenant_offboarding_export(uuid, uuid, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.start_tenant_offboarding_export(uuid, uuid, text, text) TO authenticated;
ALTER FUNCTION public.resume_tenant_offboarding_export(uuid, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.resume_tenant_offboarding_export(uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.resume_tenant_offboarding_export(uuid, text) TO authenticated;
ALTER FUNCTION public.list_tenant_offboarding_exports(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.list_tenant_offboarding_exports(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.list_tenant_offboarding_exports(uuid) TO authenticated;
ALTER FUNCTION public.claim_tenant_offboarding_step(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.claim_tenant_offboarding_step(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.claim_tenant_offboarding_step(uuid) TO authenticated;
ALTER FUNCTION public.tenant_offboarding_entries(uuid, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.tenant_offboarding_entries(uuid, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.tenant_offboarding_entries(uuid, integer) TO authenticated;
ALTER FUNCTION public.save_tenant_offboarding_archive(uuid, uuid, jsonb, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.save_tenant_offboarding_archive(uuid, uuid, jsonb, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_tenant_offboarding_archive(uuid, uuid, jsonb, jsonb) TO authenticated;
ALTER FUNCTION public.finish_tenant_offboarding_step(uuid, uuid, text, bigint, jsonb, jsonb, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.finish_tenant_offboarding_step(uuid, uuid, text, bigint, jsonb, jsonb, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.finish_tenant_offboarding_step(uuid, uuid, text, bigint, jsonb, jsonb, text) TO authenticated;
ALTER FUNCTION public.read_offboarding_export_for_download(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_offboarding_export_for_download(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_offboarding_export_for_download(uuid) TO authenticated;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('tenant-exports', 'tenant-exports', false, NULL, NULL)
ON CONFLICT (id) DO UPDATE
  SET name = EXCLUDED.name, public = EXCLUDED.public,
      file_size_limit = EXCLUDED.file_size_limit, allowed_mime_types = EXCLUDED.allowed_mime_types;

COMMIT;

NOTIFY pgrst, 'reload schema';
