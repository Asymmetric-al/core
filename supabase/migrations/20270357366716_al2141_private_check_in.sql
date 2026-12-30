-- EXPAND-EXCEPTION: Each REVOKE ALL covers only a table or function this migration creates, before its one grant. The REVOKE CREATE removes this transaction's temporary CREATE grant on the tenant_guard schema. issue=AL-2141
--
-- AL-2141 (Phase 28, P28-C12): a missionary writes a private check-in and finds
-- it again (REQ28-C30, AC28-C33-03 to C33-06).
--
-- 1. private.check_in_draft_period, new: how many days of 24 hours a check-in is
--    kept after its last change. It holds one row or none, and starts with none.
--    While it has none, nobody can write a check-in: a save answers
--    'not_offered'. AC28-C33-05 asks for a finite period before activation. The
--    accepted one is 90 days (the grants file below says why). A later migration
--    adds it, once the daily job of point 4 runs.
--    A stored check-in keeps the date it was given: a later change or removal of
--    the period never hides it before that date and never keeps it longer. Once
--    the period is removed, its writer can still read and delete it, and a new or
--    changed text is refused.
-- 2. private.check_in_drafts, new: the one private check-in of a person in one
--    organization. Only that person's own commands reach the row: tenant_guard is
--    the only role with a grant, and its policy admits the caller's own row. No
--    staff reader, view, export, search or audit entry exists. The table has no
--    CHECK on the text, because PostgreSQL would print a refused row in its log.
-- 3. tenant_guard.check_ins_offered(uuid), read_check_in_draft(uuid) and
--    save_check_in_draft(uuid, text, uuid, uuid), new, each with a public wrapper.
--    Opening writes nothing. When offered, it includes any live blank revision.
--    Only a writer who found no revision needs to reserve one. Every save or
--    clear replaces the current revision, even for identical text. Only the
--    last accepted operation can be replayed. Its receipt uses the row's
--    current body. private.check_in_draft_operations keeps superseded IDs
--    until each revision's own deadline, without the text (AC28-Q12-03).
--    A clear leaves only an empty revision and receipt until the same deadline.
--    The 4,000 Unicode scalar limit applies to writes so older text stays readable.
--    The private share-lock helper orders saves against changes to the period
--    without giving tenant_guard permission to change the period itself.
-- 4. public.delete_expired_check_in_drafts(), new, for the daily job: each
--    call deletes up to 100 expired drafts, empty revisions and superseded
--    IDs combined (AC28-Q26-03). Expiry takes effect before cleanup.
--
-- No row is read or changed here. Locks: the foreign keys take SHARE ROW
-- EXCLUSIVE on tenants and auth.users for a catalog change; lock_timeout stops
-- rather than queue behind traffic.
--
-- Recovery. A run lost between its COMMIT and its ledger row stops on the next
-- run at the first CREATE TABLE (42P07). This file has committed when this
-- read-only check is true (false, never an error, before it has):
-- Check begins
--   SELECT pg_catalog.to_regclass('private.check_in_drafts') IS NOT NULL AS committed;
-- Check ends
-- If it is true, add the ledger row (docs/ops/release-job.md, "If the migration
-- committed but its ledger row is missing"). If it is false, nothing was
-- created: run this file again.
--
-- Grants: docs/security/function-execute-grants/al-2141-private-check-in.md.
-- Down: rollback_20270357366716_al2141_private_check_in.sql, after the missionary
-- and staff releases that call these functions are no longer serving, and only
-- while no check-in is stored.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE private.check_in_draft_period (
  only_row BOOLEAN NOT NULL DEFAULT TRUE
    CONSTRAINT check_in_draft_period_only_row_check CHECK (only_row),
  days INTEGER NOT NULL
    CONSTRAINT check_in_draft_period_days_check CHECK (days BETWEEN 1 AND 3660),
  CONSTRAINT check_in_draft_period_pkey PRIMARY KEY (only_row)
);

ALTER TABLE private.check_in_draft_period OWNER TO postgres;
ALTER TABLE private.check_in_draft_period ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.check_in_draft_period FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.check_in_draft_period
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT ON TABLE private.check_in_draft_period TO tenant_guard;

CREATE POLICY check_in_draft_period_read ON private.check_in_draft_period
  FOR SELECT TO tenant_guard
  USING (TRUE);

COMMENT ON TABLE private.check_in_draft_period IS
  'How many days of 24 hours a private check-in is kept after its last change (AL-2141). One row or none; without a row no new text is taken, and a stored check-in can only be read and deleted. A change here counts from the next change of a check-in on: a stored one keeps its date.';

CREATE FUNCTION private.share_lock_check_in_draft_period()
RETURNS INTEGER
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT period.days FROM private.check_in_draft_period AS period FOR SHARE;
$$;

ALTER FUNCTION private.share_lock_check_in_draft_period() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.share_lock_check_in_draft_period()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.share_lock_check_in_draft_period() TO tenant_guard;

CREATE TABLE private.check_in_drafts (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  user_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  revision UUID NOT NULL,
  draft_id UUID NOT NULL DEFAULT pg_catalog.gen_random_uuid(),
  operation_id UUID NOT NULL,
  expected_revision UUID,
  operation_days INTEGER NOT NULL,
  saved_at TIMESTAMPTZ NOT NULL,
  kept_until TIMESTAMPTZ NOT NULL,
  CONSTRAINT check_in_drafts_pkey PRIMARY KEY (user_id, tenant_id)
);

CREATE INDEX check_in_drafts_tenant_idx ON private.check_in_drafts (tenant_id);
CREATE INDEX check_in_drafts_kept_until_idx ON private.check_in_drafts (kept_until);

ALTER TABLE private.check_in_drafts OWNER TO postgres;
ALTER TABLE private.check_in_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.check_in_drafts FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.check_in_drafts
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT, UPDATE ON TABLE private.check_in_drafts TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.check_in_drafts
  FOR ALL TO tenant_guard
  USING (
    tenant_id = (SELECT tenant_guard.current_tenant_id())
    AND user_id = (SELECT tenant_guard.caller_id())
  )
  WITH CHECK (
    tenant_id = (SELECT tenant_guard.current_tenant_id())
    AND user_id = (SELECT tenant_guard.caller_id())
  );

COMMENT ON TABLE private.check_in_drafts IS
  'The one private check-in or empty revision of a missionary in one organization (AL-2141). Only the writer''s own commands read it. The latest receipt expires with the row.';

-- A draft can expire with many receipts. Give them their own expiry queue
-- so deleting one draft never cascades through a writer's entire history.
CREATE TABLE private.check_in_draft_operations (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  user_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  operation_id UUID NOT NULL,
  draft_id UUID NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  CONSTRAINT check_in_draft_operations_pkey PRIMARY KEY (user_id, tenant_id, operation_id)
);

CREATE INDEX check_in_draft_operations_writer_expiry_idx
  ON private.check_in_draft_operations (tenant_id, user_id, expires_at);
CREATE INDEX check_in_draft_operations_expiry_idx
  ON private.check_in_draft_operations (expires_at);

ALTER TABLE private.check_in_draft_operations OWNER TO postgres;
ALTER TABLE private.check_in_draft_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.check_in_draft_operations FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.check_in_draft_operations
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT, DELETE ON TABLE private.check_in_draft_operations TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.check_in_draft_operations
  FOR ALL TO tenant_guard
  USING (
    tenant_id = (SELECT tenant_guard.current_tenant_id())
    AND user_id = (SELECT tenant_guard.caller_id())
  )
  WITH CHECK (
    tenant_id = (SELECT tenant_guard.current_tenant_id())
    AND user_id = (SELECT tenant_guard.caller_id())
  );

COMMENT ON TABLE private.check_in_draft_operations IS
  'Superseded check-in operation IDs only (AL-2141). Each protects one draft until its own original deadline or the end of that draft, whichever comes first.';

CREATE FUNCTION tenant_guard.check_ins_offered(p_tenant_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, NULL);

  IF v_ctx.role IS DISTINCT FROM 'missionary' THEN
    RAISE EXCEPTION 'tenant_guard: a check-in belongs to a missionary of this organization'
      USING ERRCODE = '42501';
  END IF;

  RETURN EXISTS (SELECT 1 FROM private.check_in_draft_period)
    OR EXISTS (
      SELECT 1
        FROM private.check_in_drafts AS draft
       WHERE draft.tenant_id = v_ctx.tenant_id
         AND draft.user_id = v_ctx.actor_id
         AND draft.body <> ''
         AND draft.kept_until > pg_catalog.clock_timestamp()
    );
END;
$$;

COMMENT ON FUNCTION tenant_guard.check_ins_offered(UUID) IS
  'AL-2141: whether the calling missionary can open check-ins: there is a retention period, or a stored one of their own is still kept. It returns no text.';
REVOKE ALL ON FUNCTION tenant_guard.check_ins_offered(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.check_ins_offered(UUID) TO authenticated;

CREATE FUNCTION tenant_guard.read_check_in_draft(p_tenant_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_days INTEGER;
  v_draft private.check_in_drafts;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, NULL);

  IF v_ctx.role IS DISTINCT FROM 'missionary' THEN
    RAISE EXCEPTION 'tenant_guard: a check-in belongs to a missionary of this organization'
      USING ERRCODE = '42501';
  END IF;

  SELECT period.days
    INTO v_days
    FROM private.check_in_draft_period AS period;

  SELECT draft.*
    INTO v_draft
    FROM private.check_in_drafts AS draft
   WHERE draft.tenant_id = v_ctx.tenant_id
     AND draft.user_id = v_ctx.actor_id
     AND (v_days IS NOT NULL OR draft.body <> '')
     AND draft.kept_until > pg_catalog.clock_timestamp();

  IF v_days IS NULL AND v_draft.revision IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_offered');
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'offered',
    'days', COALESCE(
      v_days,
      (EXTRACT(EPOCH FROM v_draft.kept_until - v_draft.saved_at) / 86400)::INTEGER
    ),
    'draft', CASE
      WHEN v_draft.body <> '' THEN pg_catalog.jsonb_build_object(
        'body', v_draft.body,
        'revision', v_draft.revision,
        'saved_at', v_draft.saved_at,
        'kept_until', v_draft.kept_until
      )
    END
  ) || CASE WHEN v_days IS NULL
    THEN pg_catalog.jsonb_build_object('read_only', TRUE)
    WHEN v_draft.body = ''
    THEN pg_catalog.jsonb_build_object('blank_revision', v_draft.revision)
    ELSE '{}'::JSONB
  END;
END;
$$;

COMMENT ON FUNCTION tenant_guard.read_check_in_draft(UUID) IS
  'AL-2141: the calling missionary''s own private check-in in this organization, until its period ends.';
REVOKE ALL ON FUNCTION tenant_guard.read_check_in_draft(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_check_in_draft(UUID) TO authenticated;

CREATE FUNCTION tenant_guard.save_check_in_draft(
  p_tenant_id UUID,
  p_body TEXT,
  p_expected_revision UUID,
  p_operation_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_days INTEGER;
  v_now TIMESTAMPTZ;
  v_draft private.check_in_drafts;
  v_outcome TEXT;
  v_reserving BOOLEAN;
  v_replay BOOLEAN;
  v_writing_closed BOOLEAN;
  v_expired_id UUID;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, NULL);
  PERFORM tenant_guard.lock_live_assignment(v_ctx, NULL);

  IF p_body IS NULL OR pg_catalog.char_length(p_body) > 4000 THEN
    RAISE EXCEPTION 'A check-in holds at most 4,000 characters'
      USING ERRCODE = '22023';
  END IF;

  IF p_operation_id IS NULL THEN
    RAISE EXCEPTION 'A check-in command needs an operation id'
      USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'check_in_draft:' || v_ctx.tenant_id::TEXT || ':' || v_ctx.actor_id::TEXT,
      0
    )
  );
  v_days := private.share_lock_check_in_draft_period();
  v_writing_closed := v_days IS NULL;

  -- The expiry job takes the row lock too. Decide freshness after every wait.
  SELECT draft.*
    INTO v_draft
    FROM private.check_in_drafts AS draft
   WHERE draft.tenant_id = v_ctx.tenant_id
     AND draft.user_id = v_ctx.actor_id
     FOR UPDATE;

  v_now := pg_catalog.clock_timestamp();
  IF v_draft.kept_until <= v_now THEN
    v_draft := NULL;
  END IF;

  v_reserving := p_body = '' AND p_expected_revision IS NULL;
  v_replay := (
    v_draft.operation_id = p_operation_id
    AND v_draft.expected_revision IS NOT DISTINCT FROM p_expected_revision
    AND v_draft.body = p_body
  ) IS TRUE;

  -- An exact retry can recover the last acknowledgement even after disable.
  IF v_replay THEN
    v_days := v_draft.operation_days;
  ELSIF v_writing_closed THEN
    IF v_reserving OR v_draft.revision IS NULL OR p_body <> '' OR v_draft.body = '' THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_offered');
    END IF;

    v_days := (EXTRACT(EPOCH FROM v_draft.kept_until - v_draft.saved_at) / 86400)::INTEGER;
  END IF;

  -- A lost reservation must never acknowledge another operation's blank.
  IF v_reserving AND (v_draft.revision IS NULL OR v_replay) THEN
    IF v_draft.revision IS NULL THEN
      INSERT INTO private.check_in_drafts AS draft
        (tenant_id, user_id, body, revision, operation_id, operation_days, saved_at, kept_until)
      VALUES (
        v_ctx.tenant_id, v_ctx.actor_id, '', pg_catalog.gen_random_uuid(),
        p_operation_id, v_days, v_now, v_now + pg_catalog.make_interval(hours => 24 * v_days)
      )
      ON CONFLICT (user_id, tenant_id) DO UPDATE
        SET body = '',
            revision = EXCLUDED.revision,
            operation_id = EXCLUDED.operation_id,
            draft_id = EXCLUDED.draft_id,
            expected_revision = NULL,
            operation_days = EXCLUDED.operation_days,
            saved_at = EXCLUDED.saved_at,
            kept_until = EXCLUDED.kept_until
      RETURNING draft.* INTO v_draft;
    END IF;

    RETURN pg_catalog.jsonb_build_object('outcome', 'ready', 'revision', v_draft.revision);
  ELSIF v_replay THEN
    v_outcome := 'saved';
  ELSIF v_draft.operation_id = p_operation_id
     OR EXISTS (
       SELECT 1 FROM private.check_in_draft_operations AS receipt
        WHERE receipt.user_id = v_ctx.actor_id
          AND receipt.tenant_id = v_ctx.tenant_id
          AND receipt.operation_id = p_operation_id
          AND receipt.draft_id = v_draft.draft_id
          AND receipt.expires_at > v_now
     ) THEN
    v_outcome := 'conflict';
  ELSIF v_draft.revision = p_expected_revision THEN
    -- Roll back receipt rotation too if the draft expires during the wait.
    BEGIN
      -- The writer lock serializes rotation. Drain two expired IDs per new
      -- receipt. Also reclaim this exact key if reused after expiry or after
      -- a fresh reservation started a different draft before the job ran.
      FOR v_expired_id IN
         (SELECT due.operation_id FROM private.check_in_draft_operations AS due
           WHERE due.tenant_id = v_ctx.tenant_id
             AND due.user_id = v_ctx.actor_id
             AND due.expires_at <= v_now
           ORDER BY due.expires_at
           LIMIT 2)
         UNION ALL
         SELECT old.operation_id FROM private.check_in_draft_operations AS old
          WHERE old.user_id = v_ctx.actor_id
            AND old.tenant_id = v_ctx.tenant_id
            AND old.operation_id = v_draft.operation_id
            AND (old.draft_id <> v_draft.draft_id OR old.expires_at <= v_now)
      LOOP
        DELETE FROM private.check_in_draft_operations AS receipt
         WHERE receipt.user_id = v_ctx.actor_id
           AND receipt.tenant_id = v_ctx.tenant_id
           AND receipt.operation_id = v_expired_id;
      END LOOP;

      INSERT INTO private.check_in_draft_operations
        (tenant_id, user_id, operation_id, draft_id, expires_at)
      VALUES
        (v_ctx.tenant_id, v_ctx.actor_id, v_draft.operation_id, v_draft.draft_id, v_draft.kept_until);

      -- Receipt deletion and insertion can wait. Date the change now and
      -- enforce the original deadline on the locked row at the update.
      v_now := pg_catalog.clock_timestamp();
      IF p_body <> '' AND p_body <> v_draft.body THEN
        v_draft.saved_at := v_now;
        v_draft.kept_until := v_now + pg_catalog.make_interval(hours => 24 * v_days);
      END IF;

      UPDATE private.check_in_drafts AS draft
         SET body = p_body,
             revision = pg_catalog.gen_random_uuid(),
             operation_id = p_operation_id,
             expected_revision = p_expected_revision,
             operation_days = v_days,
             saved_at = v_draft.saved_at,
             kept_until = v_draft.kept_until
       WHERE draft.tenant_id = v_ctx.tenant_id
         AND draft.user_id = v_ctx.actor_id
         AND draft.kept_until > pg_catalog.clock_timestamp()
      RETURNING draft.* INTO v_draft;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Check-in expired' USING ERRCODE = 'CI001';
      END IF;
      v_outcome := 'saved';
    EXCEPTION WHEN SQLSTATE 'CI001' THEN
      IF v_writing_closed THEN
        RETURN pg_catalog.jsonb_build_object('outcome', 'not_offered');
      END IF;
      v_draft := NULL;
      v_outcome := 'conflict';
    END;
  ELSE
    v_outcome := 'conflict';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', v_outcome,
    'days', v_days,
    'draft', CASE
      WHEN v_draft.body <> '' THEN pg_catalog.jsonb_build_object(
        'body', v_draft.body,
        'revision', v_draft.revision,
        'saved_at', v_draft.saved_at,
        'kept_until', v_draft.kept_until
      )
    END
  ) || CASE WHEN v_draft.body = ''
    THEN pg_catalog.jsonb_build_object('blank_revision', v_draft.revision)
    ELSE '{}'::JSONB
  END || CASE WHEN v_outcome = 'conflict'
    THEN pg_catalog.jsonb_build_object('operation_id', v_draft.operation_id)
    ELSE '{}'::JSONB
  END;
END;
$$;

COMMENT ON FUNCTION tenant_guard.save_check_in_draft(UUID, TEXT, UUID, UUID) IS
  'AL-2141: reserves a blank revision or saves and clears the calling missionary''s private text against a live revision. Only the latest matching operation can replay.';
REVOKE ALL ON FUNCTION tenant_guard.save_check_in_draft(UUID, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.save_check_in_draft(UUID, TEXT, UUID, UUID) TO authenticated;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
ALTER FUNCTION tenant_guard.check_ins_offered(UUID) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.read_check_in_draft(UUID) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.save_check_in_draft(UUID, TEXT, UUID, UUID) OWNER TO tenant_guard;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.check_ins_offered(p_tenant_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.check_ins_offered(p_tenant_id);
$$;

ALTER FUNCTION public.check_ins_offered(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.check_ins_offered(UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.check_ins_offered(UUID) TO authenticated;

CREATE FUNCTION public.read_check_in_draft(p_tenant_id UUID)
RETURNS JSONB
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_check_in_draft(p_tenant_id);
$$;

ALTER FUNCTION public.read_check_in_draft(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_check_in_draft(UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.read_check_in_draft(UUID) TO authenticated;

CREATE FUNCTION public.save_check_in_draft(
  p_tenant_id UUID,
  p_body TEXT,
  p_expected_revision UUID,
  p_operation_id UUID
)
RETURNS JSONB
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.save_check_in_draft(p_tenant_id, p_body, p_expected_revision, p_operation_id);
$$;

ALTER FUNCTION public.save_check_in_draft(UUID, TEXT, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.save_check_in_draft(UUID, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.save_check_in_draft(UUID, TEXT, UUID, UUID) TO authenticated;

CREATE FUNCTION public.delete_expired_check_in_drafts()
RETURNS INTEGER
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH ended AS (
    DELETE FROM private.check_in_drafts AS draft
     WHERE draft.ctid = ANY (ARRAY(
       SELECT due.ctid
         FROM private.check_in_drafts AS due
        WHERE due.kept_until <= pg_catalog.statement_timestamp()
        ORDER BY due.kept_until
        LIMIT 100
          FOR UPDATE SKIP LOCKED
     ))
    RETURNING 1
  ), expired_operations AS (
    DELETE FROM private.check_in_draft_operations AS receipt
     WHERE receipt.ctid = ANY (ARRAY(
       SELECT due.ctid
         FROM private.check_in_draft_operations AS due
        WHERE due.expires_at <= pg_catalog.statement_timestamp()
        ORDER BY due.expires_at
        LIMIT (100 - (SELECT pg_catalog.count(*) FROM ended))
          FOR UPDATE SKIP LOCKED
     ))
    RETURNING 1
  )
  SELECT ((SELECT pg_catalog.count(*) FROM ended) +
          (SELECT pg_catalog.count(*) FROM expired_operations))::INTEGER;
$$;

COMMENT ON FUNCTION public.delete_expired_check_in_drafts() IS
  'AL-2141: deletes up to 100 expired rows per call, drafts and empty revisions first, then superseded operation IDs. Returns only the number removed.';
ALTER FUNCTION public.delete_expired_check_in_drafts() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.delete_expired_check_in_drafts()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.delete_expired_check_in_drafts() TO service_role;

COMMIT;

SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
