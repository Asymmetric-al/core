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
--    save_check_in_draft(uuid, text, uuid), new, each with a public wrapper. A
--    save names the revision it was written on. On any other revision it changes
--    nothing and answers 'conflict' with the stored text. The same text again is
--    'saved' and moves no date, so a repeat never makes a check-in live longer. On
--    the current revision it gets a new one, so that a save that arrives late can't
--    put back what its writer took out.
--    An empty text removes the row. The limit of 4,000 characters (Unicode scalar
--    values) is asked of a save only, so a lower limit later hides no older text.
--    Both the reader and a save also answer the period in days, so that the page
--    can say before the first word how long a check-in is kept.
-- 4. public.delete_expired_check_in_drafts(), new, for the daily job: it deletes
--    the check-ins whose period has ended. The reader does not show them any
--    more from that moment on, whether or not the job has run.
--
-- No row is read or changed here. Locks: the two foreign keys take SHARE ROW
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
-- Down: rollback_20270357366583_al2141_private_check_in.sql, after the missionary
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

CREATE TABLE private.check_in_drafts (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  user_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  revision UUID NOT NULL,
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
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE private.check_in_drafts TO tenant_guard;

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
  'The one private check-in of a missionary in one organization (AL-2141). Only the writer''s own commands read it: no staff reader, export, search, report or audit entry.';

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
     AND draft.kept_until > pg_catalog.clock_timestamp();

  -- Without a period, the days a stored check-in was given.
  v_days := COALESCE(
    v_days,
    (EXTRACT(EPOCH FROM v_draft.kept_until - v_draft.saved_at) / 86400)::INTEGER
  );

  IF v_days IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_offered');
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'offered',
    'days', v_days,
    'draft', CASE
      WHEN v_draft.revision IS NOT NULL THEN pg_catalog.jsonb_build_object(
        'body', v_draft.body,
        'revision', v_draft.revision,
        'saved_at', v_draft.saved_at,
        'kept_until', v_draft.kept_until
      )
    END
  );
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
  p_expected_revision UUID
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
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, NULL);
  PERFORM tenant_guard.lock_live_assignment(v_ctx, NULL);

  IF p_body IS NULL OR pg_catalog.char_length(p_body) > 4000 THEN
    RAISE EXCEPTION 'A check-in holds at most 4,000 characters'
      USING ERRCODE = '22023';
  END IF;

  SELECT period.days
    INTO v_days
    FROM private.check_in_draft_period AS period;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'check_in_draft:' || v_ctx.tenant_id::TEXT || ':' || v_ctx.actor_id::TEXT,
      0
    )
  );
  v_now := pg_catalog.clock_timestamp();
  v_outcome := 'saved';

  SELECT draft.*
    INTO v_draft
    FROM private.check_in_drafts AS draft
   WHERE draft.tenant_id = v_ctx.tenant_id
     AND draft.user_id = v_ctx.actor_id
     AND draft.kept_until > v_now;

  -- Without a period nothing new is written. A stored check-in can still be deleted.
  IF v_days IS NULL THEN
    IF v_draft.revision IS NULL OR p_body NOT IN ('', v_draft.body) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_offered');
    END IF;

    v_days := (EXTRACT(EPOCH FROM v_draft.kept_until - v_draft.saved_at) / 86400)::INTEGER;
  END IF;

  IF v_draft.body IS DISTINCT FROM NULLIF(p_body, '') THEN
    IF v_draft.revision IS DISTINCT FROM p_expected_revision THEN
      v_outcome := 'conflict';
    ELSIF p_body = '' THEN
      DELETE FROM private.check_in_drafts AS draft
       WHERE draft.tenant_id = v_ctx.tenant_id
         AND draft.user_id = v_ctx.actor_id;
      v_draft := NULL;
    ELSE
      INSERT INTO private.check_in_drafts AS draft
        (tenant_id, user_id, body, revision, saved_at, kept_until)
      VALUES (
        v_ctx.tenant_id, v_ctx.actor_id, p_body, pg_catalog.gen_random_uuid(),
        v_now, v_now + pg_catalog.make_interval(hours => 24 * v_days)
      )
      ON CONFLICT (user_id, tenant_id) DO UPDATE
        SET body = EXCLUDED.body,
            revision = EXCLUDED.revision,
            saved_at = EXCLUDED.saved_at,
            kept_until = EXCLUDED.kept_until
      RETURNING draft.* INTO v_draft;
    END IF;
  ELSIF v_draft.revision = p_expected_revision THEN
    -- A save sent earlier on this revision may still be on its way.
    UPDATE private.check_in_drafts AS draft
       SET revision = pg_catalog.gen_random_uuid()
     WHERE draft.tenant_id = v_ctx.tenant_id
       AND draft.user_id = v_ctx.actor_id
    RETURNING draft.* INTO v_draft;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', v_outcome,
    'days', v_days,
    'draft', CASE
      WHEN v_draft.revision IS NOT NULL THEN pg_catalog.jsonb_build_object(
        'body', v_draft.body,
        'revision', v_draft.revision,
        'saved_at', v_draft.saved_at,
        'kept_until', v_draft.kept_until
      )
    END
  );
END;
$$;

COMMENT ON FUNCTION tenant_guard.save_check_in_draft(UUID, TEXT, UUID) IS
  'AL-2141: saves the calling missionary''s own private check-in in this organization on the revision it was written on, or answers a conflict with the stored text.';
REVOKE ALL ON FUNCTION tenant_guard.save_check_in_draft(UUID, TEXT, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.save_check_in_draft(UUID, TEXT, UUID) TO authenticated;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
ALTER FUNCTION tenant_guard.check_ins_offered(UUID) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.read_check_in_draft(UUID) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.save_check_in_draft(UUID, TEXT, UUID) OWNER TO tenant_guard;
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

CREATE FUNCTION public.save_check_in_draft(p_tenant_id UUID, p_body TEXT, p_expected_revision UUID)
RETURNS JSONB
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.save_check_in_draft(p_tenant_id, p_body, p_expected_revision);
$$;

ALTER FUNCTION public.save_check_in_draft(UUID, TEXT, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.save_check_in_draft(UUID, TEXT, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.save_check_in_draft(UUID, TEXT, UUID) TO authenticated;

CREATE FUNCTION public.delete_expired_check_in_drafts()
RETURNS INTEGER
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH ended AS (
    DELETE FROM private.check_in_drafts AS draft
     WHERE draft.kept_until <= pg_catalog.clock_timestamp()
    RETURNING 1
  )
  SELECT pg_catalog.count(*)::INTEGER FROM ended;
$$;

COMMENT ON FUNCTION public.delete_expired_check_in_drafts() IS
  'AL-2141: the daily job deletes the private check-ins whose period has ended and answers how many. It returns no text and no person.';
ALTER FUNCTION public.delete_expired_check_in_drafts() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.delete_expired_check_in_drafts()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.delete_expired_check_in_drafts() TO service_role;

COMMIT;

SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
