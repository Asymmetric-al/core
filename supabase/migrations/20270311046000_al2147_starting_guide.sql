-- EXPAND-EXCEPTION: The function REVOKEs clear default PUBLIC grants on new functions or restate existing exclusions on authz.assignment_capabilities(uuid), whose only caller, tenant_guard, is granted again in the same transaction. The REVOKE CREATE removes this transaction's temporary CREATE grant on the tenant_guard schema. issue=AL-2147
-- AL-2147 (Phase 28, P28-C18): the organization's optional starting guide.
--
-- 1. public.workspace_guides: one row per tenant, made by the first saved
--    draft. It holds the draft, one of three states (not_offered, available,
--    disabled), the number of the offered release and one revision that every
--    accepted change raises by one. A tenant without a row offers nothing.
-- 2. public.workspace_guide_releases: one append-only row for each publish,
--    with the whole text that was offered. public.workspace_guide_disables:
--    one append-only row for each disable. A release can be disabled once;
--    offering again makes a new release. Each row keeps its command id, actor
--    and resulting revision, so a repeated command is told from a new one.
--    Core's guard for posted facts refuses UPDATE, DELETE and TRUNCATE on
--    both, for the owner too.
-- 3. tenant_guard.read_workspace_guide, save_workspace_guide_draft,
--    publish_workspace_guide and disable_workspace_guide need
--    workspace_guide.manage. tenant_guard.read_offered_starting_guide needs a
--    live missionary membership and returns the offered text or "not_offered";
--    it never says that a draft exists. Each has a public wrapper.
--    A publish names the revision its author reviewed. A disable names the
--    release, so a colleague's saved draft cannot hold it up.
-- 4. authz.assignment_capabilities(uuid), replaced whole with one line added:
--    ('tenant_administration', 'workspace_guide.manage'), as
--    packages/auth/capabilities/bundles.ts reads.
-- 5. Field policies: five baseline rows for each column of the three tables
--    (docs/security/field-policies/manifest.json).
--    guide_text is not sensitive (category public) and is shown on Mission
--    Control and the missionary surface only, never on the public one.
--
-- Text limits, in Unicode characters: title 120, introduction 1000, heading
-- 120, advice 2000, and at most 20 suggestions. The table checks hold them.
--
-- Expand only: nothing is backfilled and no existing row changes.
--
-- Locks: the foreign keys take SHARE ROW EXCLUSIVE on public.tenants while
-- the empty tables are created. The field policies take ROW EXCLUSIVE.
-- lock_timeout = '5s' stops rather than queue behind traffic.
--
-- Recovery. A second run stops at CREATE FUNCTION (42723) and changes nothing.
-- This file has committed when this read-only check is true:
--   SELECT to_regclass('public.workspace_guides') IS NOT NULL;
-- Down: rollback_20270311046000_al2147_starting_guide.sql, which refuses
-- while any guide exists.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.workspace_guide_content_problem(
  p_content JSONB,
  p_to_offer BOOLEAN
)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_suggestion JSONB;
BEGIN
  IF pg_catalog.jsonb_typeof(p_content) IS DISTINCT FROM 'object'
     OR (p_content - ARRAY['title', 'introduction', 'suggestions']) <> '{}'::JSONB
     OR pg_catalog.jsonb_typeof(p_content -> 'title') IS DISTINCT FROM 'string'
     OR pg_catalog.jsonb_typeof(p_content -> 'introduction') IS DISTINCT FROM 'string'
     OR pg_catalog.jsonb_typeof(p_content -> 'suggestions') IS DISTINCT FROM 'array' THEN
    RETURN 'shape';
  END IF;

  IF pg_catalog.char_length(p_content ->> 'title') > 120
     OR pg_catalog.char_length(p_content ->> 'introduction') > 1000
     OR pg_catalog.jsonb_array_length(p_content -> 'suggestions') > 20 THEN
    RETURN 'limit';
  END IF;

  IF p_to_offer
     AND ((p_content ->> 'title') !~ '\S'
          OR pg_catalog.jsonb_array_length(p_content -> 'suggestions') = 0) THEN
    RETURN 'incomplete';
  END IF;

  FOR v_suggestion IN
    SELECT s.value FROM pg_catalog.jsonb_array_elements(p_content -> 'suggestions') AS s
  LOOP
    IF pg_catalog.jsonb_typeof(v_suggestion) IS DISTINCT FROM 'object'
       OR (v_suggestion - ARRAY['heading', 'advice']) <> '{}'::JSONB
       OR pg_catalog.jsonb_typeof(v_suggestion -> 'heading') IS DISTINCT FROM 'string'
       OR pg_catalog.jsonb_typeof(v_suggestion -> 'advice') IS DISTINCT FROM 'string' THEN
      RETURN 'shape';
    END IF;

    IF pg_catalog.char_length(v_suggestion ->> 'heading') > 120
       OR pg_catalog.char_length(v_suggestion ->> 'advice') > 2000 THEN
      RETURN 'limit';
    END IF;

    IF p_to_offer
       AND ((v_suggestion ->> 'heading') !~ '\S' OR (v_suggestion ->> 'advice') !~ '\S') THEN
      RETURN 'incomplete';
    END IF;
  END LOOP;

  RETURN NULL;
END;
$$;

ALTER FUNCTION private.workspace_guide_content_problem(JSONB, BOOLEAN) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.workspace_guide_content_problem(JSONB, BOOLEAN)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.workspace_guide_content_problem(JSONB, BOOLEAN) TO tenant_guard;

CREATE TABLE public.workspace_guides (
  tenant_id UUID PRIMARY KEY REFERENCES public.tenants (id) ON DELETE RESTRICT,
  revision BIGINT NOT NULL
    CONSTRAINT workspace_guides_revision_check CHECK (revision >= 1),
  offer_state TEXT NOT NULL DEFAULT 'not_offered'
    CONSTRAINT workspace_guides_state_check
      CHECK (offer_state IN ('not_offered', 'available', 'disabled')),
  offered_release BIGINT,
  draft JSONB NOT NULL
    CONSTRAINT workspace_guides_draft_check
      CHECK (private.workspace_guide_content_problem(draft, FALSE) IS NULL),
  draft_revision BIGINT NOT NULL,
  draft_command_id UUID NOT NULL,
  draft_saved_by UUID NOT NULL,
  draft_saved_by_assignment_id UUID NOT NULL,
  draft_saved_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT workspace_guides_draft_revision_check
    CHECK (draft_revision BETWEEN 1 AND revision),
  CONSTRAINT workspace_guides_offered_check
    CHECK ((offer_state = 'available') = (offered_release IS NOT NULL))
);

CREATE TABLE public.workspace_guide_releases (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  release_number BIGINT NOT NULL
    CONSTRAINT workspace_guide_releases_number_check CHECK (release_number >= 1),
  guide_text JSONB NOT NULL
    CONSTRAINT workspace_guide_releases_content_check
      CHECK (private.workspace_guide_content_problem(guide_text, TRUE) IS NULL),
  revision BIGINT NOT NULL,
  command_id UUID NOT NULL,
  published_by UUID NOT NULL,
  published_by_assignment_id UUID NOT NULL,
  published_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  PRIMARY KEY (tenant_id, release_number),
  CONSTRAINT workspace_guide_releases_command_key UNIQUE (tenant_id, command_id)
);

CREATE TABLE public.workspace_guide_disables (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  release_number BIGINT NOT NULL,
  revision BIGINT NOT NULL,
  command_id UUID NOT NULL,
  disabled_by UUID NOT NULL,
  disabled_by_assignment_id UUID NOT NULL,
  disabled_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  PRIMARY KEY (tenant_id, release_number),
  CONSTRAINT workspace_guide_disables_command_key UNIQUE (tenant_id, command_id),
  CONSTRAINT workspace_guide_disables_release_fk
    FOREIGN KEY (tenant_id, release_number)
    REFERENCES public.workspace_guide_releases (tenant_id, release_number) ON DELETE RESTRICT
);

ALTER TABLE public.workspace_guides
  ADD CONSTRAINT workspace_guides_offered_release_fk
    FOREIGN KEY (tenant_id, offered_release)
    REFERENCES public.workspace_guide_releases (tenant_id, release_number) ON DELETE RESTRICT;

ALTER TABLE public.workspace_guides OWNER TO postgres;
ALTER TABLE public.workspace_guides ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workspace_guides FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.workspace_guides
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT, UPDATE ON TABLE public.workspace_guides TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON public.workspace_guides
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

COMMENT ON TABLE public.workspace_guides IS
  'One optional starting guide per tenant: its draft, its state and the release it offers (AL-2147).';

ALTER TABLE public.workspace_guide_releases OWNER TO postgres;
ALTER TABLE public.workspace_guide_releases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workspace_guide_releases FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.workspace_guide_releases
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE public.workspace_guide_releases TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON public.workspace_guide_releases
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER workspace_guide_releases_no_mutate
  BEFORE UPDATE OR DELETE ON public.workspace_guide_releases
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.workspace_guide_releases
  ENABLE ALWAYS TRIGGER workspace_guide_releases_no_mutate;

CREATE TRIGGER workspace_guide_releases_no_truncate
  BEFORE TRUNCATE ON public.workspace_guide_releases
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.workspace_guide_releases
  ENABLE ALWAYS TRIGGER workspace_guide_releases_no_truncate;

COMMENT ON TABLE public.workspace_guide_releases IS
  'Append-only: the whole text of each published starting guide, and who published it (AL-2147).';

ALTER TABLE public.workspace_guide_disables OWNER TO postgres;
ALTER TABLE public.workspace_guide_disables ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workspace_guide_disables FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.workspace_guide_disables
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE public.workspace_guide_disables TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON public.workspace_guide_disables
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER workspace_guide_disables_no_mutate
  BEFORE UPDATE OR DELETE ON public.workspace_guide_disables
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.workspace_guide_disables
  ENABLE ALWAYS TRIGGER workspace_guide_disables_no_mutate;

CREATE TRIGGER workspace_guide_disables_no_truncate
  BEFORE TRUNCATE ON public.workspace_guide_disables
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.workspace_guide_disables
  ENABLE ALWAYS TRIGGER workspace_guide_disables_no_truncate;

COMMENT ON TABLE public.workspace_guide_disables IS
  'Append-only: which release was disabled, by whom and when (AL-2147).';

CREATE FUNCTION private.workspace_guide_standing(p_tenant_id UUID)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
           'revision', COALESCE(g.revision, 0),
           'state', COALESCE(g.offer_state, 'not_offered'),
           'release_number', g.offered_release,
           'published_at', CASE WHEN g.offer_state = 'available' THEN r.published_at END,
           'disabled_at', CASE WHEN g.offer_state = 'disabled' THEN d.disabled_at END,
           'draft_saved_at', g.draft_saved_at,
           'unpublished_changes',
             g.tenant_id IS NOT NULL AND g.draft IS DISTINCT FROM r.guide_text
         )
    FROM (SELECT p_tenant_id AS id) AS t
    LEFT JOIN public.workspace_guides AS g ON g.tenant_id = t.id
    LEFT JOIN LATERAL (
      SELECT last.release_number, last.guide_text, last.published_at
        FROM public.workspace_guide_releases AS last
       WHERE last.tenant_id = t.id
       ORDER BY last.release_number DESC
       LIMIT 1
    ) AS r ON TRUE
    LEFT JOIN public.workspace_guide_disables AS d
      ON d.tenant_id = t.id
     AND d.release_number = r.release_number;
$$;

ALTER FUNCTION private.workspace_guide_standing(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.workspace_guide_standing(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.workspace_guide_standing(UUID) TO tenant_guard;

CREATE FUNCTION tenant_guard.hold_workspace_guide(p_ctx tenant_guard.command_context)
RETURNS VOID
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant_status TEXT;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  v_tenant_status := private.share_lock_tenant(p_ctx.tenant_id);

  PERFORM 1
     FROM authz.memberships AS m
    WHERE m.id = p_ctx.assignment_id
      AND m.tenant_id = p_ctx.tenant_id
      AND m.user_id = p_ctx.actor_id
      AND m.is_active
      AND m.revoked_at IS NULL
      FOR SHARE;

  IF NOT FOUND
     OR (v_tenant_status = 'active') IS NOT TRUE
     OR ('workspace_guide.manage' = ANY (authz.assignment_capabilities(p_ctx.assignment_id))) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: the caller no longer holds the authority this command requires'
      USING ERRCODE = '42501';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('workspace_guide:' || p_ctx.tenant_id::TEXT, 0)
  );
END;
$$;

ALTER FUNCTION tenant_guard.hold_workspace_guide(tenant_guard.command_context) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.hold_workspace_guide(tenant_guard.command_context)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.hold_workspace_guide(tenant_guard.command_context) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.read_workspace_guide(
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
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'workspace_guide.manage');

  RETURN private.workspace_guide_standing(v_ctx.tenant_id)
    || pg_catalog.jsonb_build_object(
      'draft',
      (SELECT g.draft FROM public.workspace_guides AS g WHERE g.tenant_id = v_ctx.tenant_id)
    );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_workspace_guide(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_workspace_guide(UUID) TO authenticated;

CREATE FUNCTION tenant_guard.save_workspace_guide_draft(
  p_tenant_id UUID,
  p_draft JSONB,
  p_expected_revision BIGINT,
  p_command_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_guide public.workspace_guides%ROWTYPE;
  v_outcome TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'workspace_guide.manage');

  IF p_expected_revision IS NULL
     OR p_expected_revision < 0
     OR p_command_id IS NULL
     OR private.workspace_guide_content_problem(p_draft, FALSE) IS NOT NULL THEN
    RAISE EXCEPTION 'workspace_guide_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.hold_workspace_guide(v_ctx);

  SELECT * INTO v_guide
    FROM public.workspace_guides AS g
   WHERE g.tenant_id = v_ctx.tenant_id;

  IF v_guide.draft_command_id = p_command_id THEN
    v_outcome := CASE
      WHEN v_guide.draft_saved_by = v_ctx.actor_id
       AND v_guide.draft_revision = p_expected_revision + 1
       AND v_guide.draft = p_draft
      THEN 'exact_replay' ELSE 'semantic_conflict' END;
  ELSIF EXISTS (
    SELECT 1 FROM public.workspace_guide_releases AS r
     WHERE r.tenant_id = v_ctx.tenant_id AND r.command_id = p_command_id
  ) OR EXISTS (
    SELECT 1 FROM public.workspace_guide_disables AS d
     WHERE d.tenant_id = v_ctx.tenant_id AND d.command_id = p_command_id
  ) THEN
    v_outcome := 'semantic_conflict';
  ELSIF COALESCE(v_guide.revision, 0) <> p_expected_revision THEN
    v_outcome := 'stale';
  ELSE
    INSERT INTO public.workspace_guides AS g (
      tenant_id, revision, draft, draft_revision, draft_command_id,
      draft_saved_by, draft_saved_by_assignment_id
    )
    VALUES (
      v_ctx.tenant_id, p_expected_revision + 1, p_draft, p_expected_revision + 1, p_command_id,
      v_ctx.actor_id, v_ctx.assignment_id
    )
    ON CONFLICT (tenant_id) DO UPDATE
      SET revision = excluded.revision,
          draft = excluded.draft,
          draft_revision = excluded.draft_revision,
          draft_command_id = excluded.draft_command_id,
          draft_saved_by = excluded.draft_saved_by,
          draft_saved_by_assignment_id = excluded.draft_saved_by_assignment_id,
          draft_saved_at = pg_catalog.now();
    v_outcome := 'applied';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', v_outcome,
    'current', private.workspace_guide_standing(v_ctx.tenant_id)
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.save_workspace_guide_draft(UUID, JSONB, BIGINT, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.save_workspace_guide_draft(UUID, JSONB, BIGINT, UUID) TO authenticated;

CREATE FUNCTION tenant_guard.publish_workspace_guide(
  p_tenant_id UUID,
  p_expected_revision BIGINT,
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
  v_guide public.workspace_guides%ROWTYPE;
  v_earlier public.workspace_guide_releases%ROWTYPE;
  v_release BIGINT;
  v_outcome TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'workspace_guide.manage');

  IF p_expected_revision IS NULL
     OR p_expected_revision < 0
     OR p_command_id IS NULL
     OR p_correlation_id IS NULL THEN
    RAISE EXCEPTION 'workspace_guide_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.hold_workspace_guide(v_ctx);

  SELECT * INTO v_guide
    FROM public.workspace_guides AS g
   WHERE g.tenant_id = v_ctx.tenant_id;

  SELECT * INTO v_earlier
    FROM public.workspace_guide_releases AS r
   WHERE r.tenant_id = v_ctx.tenant_id
     AND r.command_id = p_command_id;

  IF FOUND THEN
    v_release := v_earlier.release_number;
    v_outcome := CASE
      WHEN v_earlier.published_by = v_ctx.actor_id
       AND v_earlier.revision = p_expected_revision + 1
      THEN 'exact_replay' ELSE 'semantic_conflict' END;
  ELSIF v_guide.draft_command_id = p_command_id OR EXISTS (
    SELECT 1 FROM public.workspace_guide_disables AS d
     WHERE d.tenant_id = v_ctx.tenant_id AND d.command_id = p_command_id
  ) THEN
    v_outcome := 'semantic_conflict';
  ELSIF COALESCE(v_guide.revision, 0) <> p_expected_revision THEN
    v_outcome := 'stale';
  ELSIF v_guide.tenant_id IS NULL
     OR private.workspace_guide_content_problem(v_guide.draft, TRUE) IS NOT NULL THEN
    v_outcome := 'draft_not_ready';
  ELSE
    SELECT COALESCE(pg_catalog.max(r.release_number), 0) + 1
      INTO v_release
      FROM public.workspace_guide_releases AS r
     WHERE r.tenant_id = v_ctx.tenant_id;

    INSERT INTO public.workspace_guide_releases (
      tenant_id, release_number, guide_text, revision, command_id,
      published_by, published_by_assignment_id
    )
    VALUES (
      v_ctx.tenant_id, v_release, v_guide.draft, v_guide.revision + 1, p_command_id,
      v_ctx.actor_id, v_ctx.assignment_id
    );

    UPDATE public.workspace_guides AS g
       SET revision = g.revision + 1,
           offer_state = 'available',
           offered_release = v_release
     WHERE g.tenant_id = v_ctx.tenant_id;

    INSERT INTO public.audit_logs (
      tenant_id, user_id, action, resource_type, resource_id, details
    )
    VALUES (
      v_ctx.tenant_id, v_ctx.actor_id, 'workspace_guide_published', 'workspace_guide', v_release::TEXT,
      pg_catalog.jsonb_build_object(
        'assignment_id', v_ctx.assignment_id,
        'release_number', v_release,
        'revision', v_guide.revision + 1,
        'from_state', v_guide.offer_state,
        'to_state', 'available',
        'command_id', p_command_id,
        'correlation_id', p_correlation_id
      )
    );
    v_outcome := 'applied';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', v_outcome,
    'release_number', CASE WHEN v_outcome IN ('applied', 'exact_replay') THEN v_release END,
    'current', private.workspace_guide_standing(v_ctx.tenant_id)
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.publish_workspace_guide(UUID, BIGINT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.publish_workspace_guide(UUID, BIGINT, UUID, UUID) TO authenticated;

CREATE FUNCTION tenant_guard.disable_workspace_guide(
  p_tenant_id UUID,
  p_release_number BIGINT,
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
  v_guide public.workspace_guides%ROWTYPE;
  v_earlier public.workspace_guide_disables%ROWTYPE;
  v_outcome TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'workspace_guide.manage');

  IF p_release_number IS NULL
     OR p_release_number < 1
     OR p_command_id IS NULL
     OR p_correlation_id IS NULL THEN
    RAISE EXCEPTION 'workspace_guide_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.hold_workspace_guide(v_ctx);

  SELECT * INTO v_guide
    FROM public.workspace_guides AS g
   WHERE g.tenant_id = v_ctx.tenant_id;

  SELECT * INTO v_earlier
    FROM public.workspace_guide_disables AS d
   WHERE d.tenant_id = v_ctx.tenant_id
     AND d.command_id = p_command_id;

  IF FOUND THEN
    v_outcome := CASE
      WHEN v_earlier.disabled_by = v_ctx.actor_id
       AND v_earlier.release_number = p_release_number
      THEN 'exact_replay' ELSE 'semantic_conflict' END;
  ELSIF v_guide.draft_command_id = p_command_id OR EXISTS (
    SELECT 1 FROM public.workspace_guide_releases AS r
     WHERE r.tenant_id = v_ctx.tenant_id AND r.command_id = p_command_id
  ) THEN
    v_outcome := 'semantic_conflict';
  ELSIF v_guide.offered_release IS DISTINCT FROM p_release_number THEN
    v_outcome := 'stale';
  ELSE
    INSERT INTO public.workspace_guide_disables (
      tenant_id, release_number, revision, command_id, disabled_by, disabled_by_assignment_id
    )
    VALUES (
      v_ctx.tenant_id, p_release_number, v_guide.revision + 1, p_command_id,
      v_ctx.actor_id, v_ctx.assignment_id
    );

    UPDATE public.workspace_guides AS g
       SET revision = g.revision + 1,
           offer_state = 'disabled',
           offered_release = NULL
     WHERE g.tenant_id = v_ctx.tenant_id;

    INSERT INTO public.audit_logs (
      tenant_id, user_id, action, resource_type, resource_id, details
    )
    VALUES (
      v_ctx.tenant_id, v_ctx.actor_id, 'workspace_guide_disabled', 'workspace_guide', p_release_number::TEXT,
      pg_catalog.jsonb_build_object(
        'assignment_id', v_ctx.assignment_id,
        'release_number', p_release_number,
        'revision', v_guide.revision + 1,
        'from_state', v_guide.offer_state,
        'to_state', 'disabled',
        'command_id', p_command_id,
        'correlation_id', p_correlation_id
      )
    );
    v_outcome := 'applied';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', v_outcome,
    'release_number', CASE WHEN v_outcome IN ('applied', 'exact_replay') THEN p_release_number END,
    'current', private.workspace_guide_standing(v_ctx.tenant_id)
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.disable_workspace_guide(UUID, BIGINT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.disable_workspace_guide(UUID, BIGINT, UUID, UUID) TO authenticated;

CREATE FUNCTION tenant_guard.read_offered_starting_guide(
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
  v_content JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, NULL);

  IF v_ctx.role IS DISTINCT FROM 'missionary' THEN
    RAISE EXCEPTION 'tenant_guard: the starting guide is read by a missionary of this organization'
      USING ERRCODE = '42501';
  END IF;

  SELECT r.guide_text
    INTO v_content
    FROM public.workspace_guides AS g
    JOIN public.workspace_guide_releases AS r
      ON r.tenant_id = g.tenant_id
     AND r.release_number = g.offered_release
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.offer_state = 'available';

  IF v_content IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_offered');
  END IF;

  RETURN pg_catalog.jsonb_build_object('outcome', 'offered', 'guide', v_content);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_offered_starting_guide(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_offered_starting_guide(UUID) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.read_workspace_guide(
  p_tenant_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_workspace_guide(p_tenant_id);
$$;

ALTER FUNCTION public.read_workspace_guide(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_workspace_guide(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_workspace_guide(UUID) TO authenticated;

CREATE FUNCTION public.save_workspace_guide_draft(
  p_tenant_id UUID,
  p_draft JSONB,
  p_expected_revision BIGINT,
  p_command_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.save_workspace_guide_draft(p_tenant_id, p_draft, p_expected_revision, p_command_id);
$$;

ALTER FUNCTION public.save_workspace_guide_draft(UUID, JSONB, BIGINT, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.save_workspace_guide_draft(UUID, JSONB, BIGINT, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_workspace_guide_draft(UUID, JSONB, BIGINT, UUID) TO authenticated;

CREATE FUNCTION public.publish_workspace_guide(
  p_tenant_id UUID,
  p_expected_revision BIGINT,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.publish_workspace_guide(p_tenant_id, p_expected_revision, p_command_id, p_correlation_id);
$$;

ALTER FUNCTION public.publish_workspace_guide(UUID, BIGINT, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.publish_workspace_guide(UUID, BIGINT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.publish_workspace_guide(UUID, BIGINT, UUID, UUID) TO authenticated;

CREATE FUNCTION public.disable_workspace_guide(
  p_tenant_id UUID,
  p_release_number BIGINT,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.disable_workspace_guide(p_tenant_id, p_release_number, p_command_id, p_correlation_id);
$$;

ALTER FUNCTION public.disable_workspace_guide(UUID, BIGINT, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.disable_workspace_guide(UUID, BIGINT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.disable_workspace_guide(UUID, BIGINT, UUID, UUID) TO authenticated;

CREATE FUNCTION public.read_offered_starting_guide(
  p_tenant_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_offered_starting_guide(p_tenant_id);
$$;

ALTER FUNCTION public.read_offered_starting_guide(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_offered_starting_guide(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_offered_starting_guide(UUID) TO authenticated;

INSERT INTO public.field_policies (
  record_type, field_key, surface, visible, editable, exportable, sensitivity_category
)
SELECT f.record_type, f.field_key, s.surface,
       (f.staff AND s.surface = 'mission_control') OR (f.missionary AND s.surface = 'missionary'),
       FALSE, FALSE,
       CASE f.field_key
         WHEN 'command_id' THEN 'security'
         WHEN 'guide_text' THEN 'public'
         ELSE 'internal'
       END::public.field_sensitivity_category
  FROM (VALUES
    ('workspace_guides', 'tenant_id', TRUE, FALSE),
    ('workspace_guides', 'revision', TRUE, FALSE),
    ('workspace_guides', 'offer_state', TRUE, FALSE),
    ('workspace_guides', 'offered_release', TRUE, FALSE),
    ('workspace_guides', 'draft', TRUE, FALSE),
    ('workspace_guides', 'draft_revision', FALSE, FALSE),
    ('workspace_guides', 'draft_command_id', FALSE, FALSE),
    ('workspace_guides', 'draft_saved_by', FALSE, FALSE),
    ('workspace_guides', 'draft_saved_by_assignment_id', FALSE, FALSE),
    ('workspace_guides', 'draft_saved_at', TRUE, FALSE),
    ('workspace_guide_releases', 'tenant_id', TRUE, FALSE),
    ('workspace_guide_releases', 'release_number', TRUE, FALSE),
    ('workspace_guide_releases', 'guide_text', TRUE, TRUE),
    ('workspace_guide_releases', 'revision', FALSE, FALSE),
    ('workspace_guide_releases', 'command_id', FALSE, FALSE),
    ('workspace_guide_releases', 'published_by', FALSE, FALSE),
    ('workspace_guide_releases', 'published_by_assignment_id', FALSE, FALSE),
    ('workspace_guide_releases', 'published_at', TRUE, FALSE),
    ('workspace_guide_disables', 'tenant_id', TRUE, FALSE),
    ('workspace_guide_disables', 'release_number', TRUE, FALSE),
    ('workspace_guide_disables', 'revision', FALSE, FALSE),
    ('workspace_guide_disables', 'command_id', FALSE, FALSE),
    ('workspace_guide_disables', 'disabled_by', FALSE, FALSE),
    ('workspace_guide_disables', 'disabled_by_assignment_id', FALSE, FALSE),
    ('workspace_guide_disables', 'disabled_at', TRUE, FALSE)
  ) AS f (record_type, field_key, staff, missionary)
 CROSS JOIN (VALUES ('mission_control'), ('donor'), ('missionary'), ('public'), ('export'))
   AS s (surface);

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
  -- ROLE_DEFAULT_BUNDLES. member:donor holds no bundle; member:missionary holds missionary_partners.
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
      ('member:missionary', 'missionary_partners')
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
      ('tenant_administration', 'workspace_guide.manage'),

      ('missionary_partners', 'partners.add')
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
  'adds workspace_guide.manage to tenant administrators).';

ALTER FUNCTION authz.assignment_capabilities(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION authz.assignment_capabilities(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION authz.assignment_capabilities(uuid) TO tenant_guard;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
