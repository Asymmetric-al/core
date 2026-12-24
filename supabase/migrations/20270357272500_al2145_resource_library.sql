-- EXPAND-EXCEPTION: The function REVOKEs clear default PUBLIC grants on new functions or restate existing exclusions on authz.assignment_capabilities(uuid), whose only caller, tenant_guard, is granted again in the same transaction. The REVOKE CREATE removes this transaction's temporary CREATE grant on the tenant_guard schema. issue=AL-2145
-- AL-2145 (Phase 28, P28-C16): the organization's resource library, with
-- linked resources.
--
-- 1. public.workspace_resources: one row for each resource, made by its first
--    saved draft. It holds the draft, one of three states (unpublished,
--    published, withdrawn), the number of the current publication and one
--    revision that every accepted change raises by one.
-- 2. public.workspace_resource_publications: one append-only row for each
--    publish, with the whole text that was published and the curator's two
--    confirmations (people can use the source, the organization may share it).
--    public.workspace_resource_withdrawals: one append-only row for each
--    withdrawal. Each row keeps its command id, actor and resulting revision,
--    so a repeated command is told from a new one. Core's guard for posted
--    facts refuses UPDATE, DELETE and TRUNCATE on both, for the owner too.
-- 3. The staff commands need workspace_resources.manage. A publish names the
--    revision its author reviewed. A withdrawal names only the resource, takes
--    back whatever is published and never reads the draft, so it wins over a
--    publish on either side of it. tenant_guard.read_offered_resources and
--    read_offered_resource need a live missionary membership and see only
--    current publications whose audience names missionaries. Search,
--    categories, totals and the next page come from that set, and an unknown,
--    withdrawn or other id gets one answer. Each has a public wrapper.
-- 4. A link is https, to a public host name, without a user name, password or
--    port. private.workspace_resource_link_host holds the rule for every
--    stored link; packages/api/src/resource-library/link.ts brings what a
--    curator typed into this form. Core never fetches the address.
-- 5. The audience is a set of 'staff' and 'missionaries'. A draft may have
--    none; a publication names at least one. There is no staff reader yet.
-- 6. authz.assignment_capabilities(uuid), replaced whole from 20270357270000
--    with one line added: ('tenant_administration',
--    'workspace_resources.manage'), as packages/auth/capabilities/bundles.ts
--    reads.
-- 7. Field policies: five baseline rows for each column of the three tables
--    (docs/security/field-policies/manifest.json).
--
-- Text limits, in Unicode characters: title 120, description 1000, link 2000,
-- category, language and format 60, size 40. The table checks hold them.
--
-- Expand only: nothing is backfilled and no existing row changes.
--
-- Locks: the foreign keys take SHARE ROW EXCLUSIVE on public.tenants while
-- the empty tables are created. The field policies take ROW EXCLUSIVE.
-- lock_timeout = '5s' stops rather than queue behind traffic.
--
-- Recovery. A second run stops at CREATE FUNCTION (42723) and changes nothing.
-- This file has committed when this read-only check is true:
--   SELECT to_regclass('public.workspace_resources') IS NOT NULL;
-- Down: rollback_20270357272500_al2145_resource_library.sql, which refuses
-- while any resource exists.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.workspace_resource_link_host(p_link TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE
           WHEN pg_catalog.char_length(m.host) <= 253
            AND m.host !~ '(^|\.)([0-9]+|0x[0-9a-f]*)$'
            AND m.host !~ '(^|\.)(localhost|example|invalid|test|local|internal|arpa)$'
           THEN m.host
         END
    FROM (
      SELECT (pg_catalog.regexp_match(
               p_link COLLATE "C",
               '^https://((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:[/?#][!-~]*)?$'
             ))[1] AS host
    ) AS m;
$$;

ALTER FUNCTION private.workspace_resource_link_host(TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.workspace_resource_link_host(TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.workspace_resource_link_host(TEXT) TO tenant_guard;

CREATE FUNCTION private.workspace_resource_key(p_text TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.lower(pg_catalog.btrim(
           pg_catalog.regexp_replace(pg_catalog.normalize(p_text), '\s+', ' ', 'g')));
$$;

ALTER FUNCTION private.workspace_resource_key(TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.workspace_resource_key(TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.workspace_resource_key(TEXT) TO tenant_guard;

CREATE FUNCTION private.workspace_resource_content_problem(
  p_content JSONB,
  p_to_publish BOOLEAN
)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_field RECORD;
BEGIN
  IF pg_catalog.jsonb_typeof(p_content) IS DISTINCT FROM 'object'
     OR (p_content - ARRAY['title', 'description', 'link', 'category', 'language', 'format', 'size', 'audience'])
        <> '{}'::JSONB
     OR pg_catalog.jsonb_typeof(p_content -> 'audience') IS DISTINCT FROM 'array' THEN
    RETURN 'shape';
  END IF;

  FOR v_field IN
    SELECT f.name, f.most
      FROM (VALUES
        ('title', 120), ('description', 1000), ('link', 2000), ('category', 60),
        ('language', 60), ('format', 60), ('size', 40)
      ) AS f (name, most)
  LOOP
    IF pg_catalog.jsonb_typeof(p_content -> v_field.name) IS DISTINCT FROM 'string' THEN
      RETURN 'shape';
    END IF;

    IF pg_catalog.char_length(p_content ->> v_field.name) > v_field.most THEN
      RETURN 'limit';
    END IF;
  END LOOP;

  IF (p_content -> 'audience') NOT IN (
       '[]'::JSONB, '["staff"]'::JSONB, '["missionaries"]'::JSONB, '["staff", "missionaries"]'::JSONB
     ) THEN
    RETURN 'shape';
  END IF;

  IF (p_content ->> 'link') <> ''
     AND private.workspace_resource_link_host(p_content ->> 'link') IS NULL THEN
    RETURN 'link';
  END IF;

  IF p_to_publish
     AND ((p_content ->> 'title') !~ '\S'
          OR (p_content ->> 'description') !~ '\S'
          OR (p_content ->> 'link') = ''
          OR (p_content -> 'audience') = '[]'::JSONB) THEN
    RETURN 'incomplete';
  END IF;

  RETURN NULL;
END;
$$;

ALTER FUNCTION private.workspace_resource_content_problem(JSONB, BOOLEAN) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.workspace_resource_content_problem(JSONB, BOOLEAN)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.workspace_resource_content_problem(JSONB, BOOLEAN) TO tenant_guard;

CREATE TABLE public.workspace_resources (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  id UUID NOT NULL,
  revision BIGINT NOT NULL
    CONSTRAINT workspace_resources_revision_check CHECK (revision >= 1),
  publication_state TEXT NOT NULL DEFAULT 'unpublished'
    CONSTRAINT workspace_resources_state_check
      CHECK (publication_state IN ('unpublished', 'published', 'withdrawn')),
  current_publication BIGINT,
  draft JSONB NOT NULL
    CONSTRAINT workspace_resources_draft_check
      CHECK (private.workspace_resource_content_problem(draft, FALSE) IS NULL),
  draft_revision BIGINT NOT NULL,
  draft_command_id UUID NOT NULL,
  draft_saved_by UUID NOT NULL,
  draft_saved_by_assignment_id UUID NOT NULL,
  draft_saved_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT workspace_resources_draft_command_key UNIQUE (tenant_id, draft_command_id),
  CONSTRAINT workspace_resources_draft_revision_check
    CHECK (draft_revision BETWEEN 1 AND revision),
  CONSTRAINT workspace_resources_published_check
    CHECK ((publication_state = 'published') = (current_publication IS NOT NULL))
);

CREATE TABLE public.workspace_resource_publications (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  resource_id UUID NOT NULL,
  publication_number BIGINT NOT NULL
    CONSTRAINT workspace_resource_publications_number_check CHECK (publication_number >= 1),
  resource_text JSONB NOT NULL
    CONSTRAINT workspace_resource_publications_content_check
      CHECK (private.workspace_resource_content_problem(resource_text, TRUE) IS NULL),
  accessible_confirmed BOOLEAN NOT NULL
    CONSTRAINT workspace_resource_publications_accessible_check CHECK (accessible_confirmed),
  sharing_confirmed BOOLEAN NOT NULL
    CONSTRAINT workspace_resource_publications_sharing_check CHECK (sharing_confirmed),
  revision BIGINT NOT NULL,
  command_id UUID NOT NULL,
  published_by UUID NOT NULL,
  published_by_assignment_id UUID NOT NULL,
  published_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  PRIMARY KEY (tenant_id, resource_id, publication_number),
  CONSTRAINT workspace_resource_publications_command_key UNIQUE (tenant_id, command_id),
  CONSTRAINT workspace_resource_publications_resource_fk
    FOREIGN KEY (tenant_id, resource_id)
    REFERENCES public.workspace_resources (tenant_id, id) ON DELETE RESTRICT
);

CREATE TABLE public.workspace_resource_withdrawals (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  resource_id UUID NOT NULL,
  publication_number BIGINT NOT NULL,
  revision BIGINT NOT NULL,
  command_id UUID NOT NULL,
  withdrawn_by UUID NOT NULL,
  withdrawn_by_assignment_id UUID NOT NULL,
  withdrawn_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  PRIMARY KEY (tenant_id, resource_id, publication_number),
  CONSTRAINT workspace_resource_withdrawals_command_key UNIQUE (tenant_id, command_id),
  CONSTRAINT workspace_resource_withdrawals_publication_fk
    FOREIGN KEY (tenant_id, resource_id, publication_number)
    REFERENCES public.workspace_resource_publications (tenant_id, resource_id, publication_number)
    ON DELETE RESTRICT
);

ALTER TABLE public.workspace_resources
  ADD CONSTRAINT workspace_resources_current_publication_fk
    FOREIGN KEY (tenant_id, id, current_publication)
    REFERENCES public.workspace_resource_publications (tenant_id, resource_id, publication_number)
    ON DELETE RESTRICT;

ALTER TABLE public.workspace_resources OWNER TO postgres;
ALTER TABLE public.workspace_resources ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workspace_resources FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.workspace_resources
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT, UPDATE ON TABLE public.workspace_resources TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON public.workspace_resources
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

COMMENT ON TABLE public.workspace_resources IS
  'The resources of an organization: each ones draft, its state and its current publication (AL-2145).';

ALTER TABLE public.workspace_resource_publications OWNER TO postgres;
ALTER TABLE public.workspace_resource_publications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workspace_resource_publications FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.workspace_resource_publications
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE public.workspace_resource_publications TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON public.workspace_resource_publications
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER workspace_resource_publications_no_mutate
  BEFORE UPDATE OR DELETE ON public.workspace_resource_publications
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.workspace_resource_publications
  ENABLE ALWAYS TRIGGER workspace_resource_publications_no_mutate;

CREATE TRIGGER workspace_resource_publications_no_truncate
  BEFORE TRUNCATE ON public.workspace_resource_publications
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.workspace_resource_publications
  ENABLE ALWAYS TRIGGER workspace_resource_publications_no_truncate;

COMMENT ON TABLE public.workspace_resource_publications IS
  'Append-only: the whole text of each published resource, who published it and what they confirmed (AL-2145).';

ALTER TABLE public.workspace_resource_withdrawals OWNER TO postgres;
ALTER TABLE public.workspace_resource_withdrawals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workspace_resource_withdrawals FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.workspace_resource_withdrawals
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE public.workspace_resource_withdrawals TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON public.workspace_resource_withdrawals
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER workspace_resource_withdrawals_no_mutate
  BEFORE UPDATE OR DELETE ON public.workspace_resource_withdrawals
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.workspace_resource_withdrawals
  ENABLE ALWAYS TRIGGER workspace_resource_withdrawals_no_mutate;

CREATE TRIGGER workspace_resource_withdrawals_no_truncate
  BEFORE TRUNCATE ON public.workspace_resource_withdrawals
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.workspace_resource_withdrawals
  ENABLE ALWAYS TRIGGER workspace_resource_withdrawals_no_truncate;

COMMENT ON TABLE public.workspace_resource_withdrawals IS
  'Append-only: which publication was withdrawn, by whom and when (AL-2145).';

CREATE FUNCTION private.workspace_resource_command_used(p_tenant_id UUID, p_command_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT EXISTS (
           SELECT 1 FROM public.workspace_resources AS r
            WHERE r.tenant_id = p_tenant_id AND r.draft_command_id = p_command_id
         ) OR EXISTS (
           SELECT 1 FROM public.workspace_resource_publications AS p
            WHERE p.tenant_id = p_tenant_id AND p.command_id = p_command_id
         ) OR EXISTS (
           SELECT 1 FROM public.workspace_resource_withdrawals AS w
            WHERE w.tenant_id = p_tenant_id AND w.command_id = p_command_id
         );
$$;

ALTER FUNCTION private.workspace_resource_command_used(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.workspace_resource_command_used(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.workspace_resource_command_used(UUID, UUID) TO tenant_guard;

CREATE FUNCTION private.workspace_resource_standing(p_tenant_id UUID, p_resource_id UUID)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
           'revision', COALESCE(r.revision, 0),
           'state', COALESCE(r.publication_state, 'unpublished'),
           'published_at', CASE WHEN r.publication_state = 'published' THEN p.published_at END,
           'withdrawn_at', CASE WHEN r.publication_state = 'withdrawn' THEN w.withdrawn_at END,
           'draft_saved_at', r.draft_saved_at,
           'unpublished_changes',
             r.id IS NOT NULL AND r.draft IS DISTINCT FROM p.resource_text
         )
    FROM (SELECT p_tenant_id AS tenant_id, p_resource_id AS id) AS t
    LEFT JOIN public.workspace_resources AS r
      ON r.tenant_id = t.tenant_id
     AND r.id = t.id
    LEFT JOIN LATERAL (
      SELECT last.publication_number, last.resource_text, last.published_at
        FROM public.workspace_resource_publications AS last
       WHERE last.tenant_id = t.tenant_id
         AND last.resource_id = t.id
       ORDER BY last.publication_number DESC
       LIMIT 1
    ) AS p ON TRUE
    LEFT JOIN public.workspace_resource_withdrawals AS w
      ON w.tenant_id = t.tenant_id
     AND w.resource_id = t.id
     AND w.publication_number = p.publication_number;
$$;

ALTER FUNCTION private.workspace_resource_standing(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.workspace_resource_standing(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.workspace_resource_standing(UUID, UUID) TO tenant_guard;

CREATE FUNCTION tenant_guard.hold_workspace_resources(p_ctx tenant_guard.command_context)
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
     OR ('workspace_resources.manage' = ANY (authz.assignment_capabilities(p_ctx.assignment_id))) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: the caller no longer holds the authority this command requires'
      USING ERRCODE = '42501';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('workspace_resources:' || p_ctx.tenant_id::TEXT, 0)
  );
END;
$$;

ALTER FUNCTION tenant_guard.hold_workspace_resources(tenant_guard.command_context) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.hold_workspace_resources(tenant_guard.command_context)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.hold_workspace_resources(tenant_guard.command_context) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.read_workspace_resources(
  p_tenant_id UUID,
  p_search TEXT,
  p_after_title TEXT,
  p_after_id UUID,
  p_limit INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_take INTEGER;
  v_search TEXT;
  v_answer JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'workspace_resources.manage');

  IF (p_after_title IS NULL) <> (p_after_id IS NULL) THEN
    RAISE EXCEPTION 'workspace_resource_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_take := LEAST(GREATEST(COALESCE(p_limit, 25), 1), 100);
  v_search := NULLIF(private.workspace_resource_key(p_search), '');

  SELECT pg_catalog.jsonb_build_object(
           'resources', COALESCE(
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'id', a.id,
                 'title', a.title,
                 'standing', private.workspace_resource_standing(v_ctx.tenant_id, a.id)
               ) ORDER BY a.place
             ) FILTER (WHERE a.ahead AND a.place <= v_take), '[]'::JSONB),
           'total', pg_catalog.count(*),
           'next', CASE WHEN pg_catalog.count(*) FILTER (WHERE a.ahead) > v_take THEN
             pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('title', a.sort_title, 'id', a.id))
               FILTER (WHERE a.ahead AND a.place = v_take) -> 0 END
         )
    INTO v_answer
    FROM (
      SELECT f.id, f.title, f.sort_title, f.ahead,
             pg_catalog.row_number() OVER (PARTITION BY f.ahead ORDER BY f.sort_title, f.id) AS place
        FROM (
          SELECT k.id, k.title, k.sort_title,
                 p_after_id IS NULL OR (k.sort_title, k.id) > (p_after_title, p_after_id) AS ahead
            FROM (
              SELECT r.id, r.draft ->> 'title' AS title,
                     private.workspace_resource_key(r.draft ->> 'title') AS sort_title,
                     private.workspace_resource_key(r.draft ->> 'category') AS category_key
                FROM public.workspace_resources AS r
               WHERE r.tenant_id = v_ctx.tenant_id
            ) AS k
           WHERE v_search IS NULL
              OR pg_catalog.strpos(k.sort_title, v_search) > 0
              OR pg_catalog.strpos(k.category_key, v_search) > 0
        ) AS f
    ) AS a;

  RETURN v_answer;
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_workspace_resources(UUID, TEXT, TEXT, UUID, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_workspace_resources(UUID, TEXT, TEXT, UUID, INTEGER) TO authenticated;

CREATE FUNCTION tenant_guard.read_workspace_resource(
  p_tenant_id UUID,
  p_resource_id UUID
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
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'workspace_resources.manage');

  RETURN private.workspace_resource_standing(v_ctx.tenant_id, p_resource_id)
    || pg_catalog.jsonb_build_object(
      'draft',
      (SELECT r.draft
         FROM public.workspace_resources AS r
        WHERE r.tenant_id = v_ctx.tenant_id AND r.id = p_resource_id)
    );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_workspace_resource(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_workspace_resource(UUID, UUID) TO authenticated;

CREATE FUNCTION tenant_guard.save_workspace_resource_draft(
  p_tenant_id UUID,
  p_resource_id UUID,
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
  v_resource public.workspace_resources%ROWTYPE;
  v_outcome TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'workspace_resources.manage');

  IF p_resource_id IS NULL
     OR p_expected_revision IS NULL
     OR p_expected_revision < 0
     OR p_command_id IS NULL
     OR private.workspace_resource_content_problem(p_draft, FALSE) IS NOT NULL THEN
    RAISE EXCEPTION 'workspace_resource_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.hold_workspace_resources(v_ctx);

  SELECT * INTO v_resource
    FROM public.workspace_resources AS r
   WHERE r.tenant_id = v_ctx.tenant_id
     AND r.id = p_resource_id;

  IF v_resource.draft_command_id = p_command_id THEN
    v_outcome := CASE
      WHEN v_resource.draft_saved_by = v_ctx.actor_id
       AND v_resource.draft_revision = p_expected_revision + 1
       AND v_resource.draft = p_draft
      THEN 'exact_replay' ELSE 'semantic_conflict' END;
  ELSIF private.workspace_resource_command_used(v_ctx.tenant_id, p_command_id) THEN
    v_outcome := 'semantic_conflict';
  ELSIF COALESCE(v_resource.revision, 0) <> p_expected_revision THEN
    v_outcome := 'stale';
  ELSE
    INSERT INTO public.workspace_resources AS r (
      tenant_id, id, revision, draft, draft_revision, draft_command_id,
      draft_saved_by, draft_saved_by_assignment_id
    )
    VALUES (
      v_ctx.tenant_id, p_resource_id, p_expected_revision + 1, p_draft, p_expected_revision + 1,
      p_command_id, v_ctx.actor_id, v_ctx.assignment_id
    )
    ON CONFLICT (tenant_id, id) DO UPDATE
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
    'current', private.workspace_resource_standing(v_ctx.tenant_id, p_resource_id)
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.save_workspace_resource_draft(UUID, UUID, JSONB, BIGINT, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.save_workspace_resource_draft(UUID, UUID, JSONB, BIGINT, UUID) TO authenticated;

CREATE FUNCTION tenant_guard.publish_workspace_resource(
  p_tenant_id UUID,
  p_resource_id UUID,
  p_expected_revision BIGINT,
  p_accessible_confirmed BOOLEAN,
  p_sharing_confirmed BOOLEAN,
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
  v_resource public.workspace_resources%ROWTYPE;
  v_earlier public.workspace_resource_publications%ROWTYPE;
  v_publication BIGINT;
  v_outcome TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'workspace_resources.manage');

  IF p_resource_id IS NULL
     OR p_expected_revision IS NULL
     OR p_expected_revision < 0
     OR p_accessible_confirmed IS NOT TRUE
     OR p_sharing_confirmed IS NOT TRUE
     OR p_command_id IS NULL
     OR p_correlation_id IS NULL THEN
    RAISE EXCEPTION 'workspace_resource_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.hold_workspace_resources(v_ctx);

  SELECT * INTO v_resource
    FROM public.workspace_resources AS r
   WHERE r.tenant_id = v_ctx.tenant_id
     AND r.id = p_resource_id;

  SELECT * INTO v_earlier
    FROM public.workspace_resource_publications AS p
   WHERE p.tenant_id = v_ctx.tenant_id
     AND p.command_id = p_command_id;

  IF FOUND THEN
    v_outcome := CASE
      WHEN v_earlier.published_by = v_ctx.actor_id
       AND v_earlier.resource_id = p_resource_id
       AND v_earlier.revision = p_expected_revision + 1
      THEN 'exact_replay' ELSE 'semantic_conflict' END;
  ELSIF private.workspace_resource_command_used(v_ctx.tenant_id, p_command_id) THEN
    v_outcome := 'semantic_conflict';
  ELSIF COALESCE(v_resource.revision, 0) <> p_expected_revision THEN
    v_outcome := 'stale';
  ELSIF v_resource.id IS NULL
     OR private.workspace_resource_content_problem(v_resource.draft, TRUE) IS NOT NULL THEN
    v_outcome := 'draft_not_ready';
  ELSE
    SELECT COALESCE(pg_catalog.max(p.publication_number), 0) + 1
      INTO v_publication
      FROM public.workspace_resource_publications AS p
     WHERE p.tenant_id = v_ctx.tenant_id
       AND p.resource_id = p_resource_id;

    INSERT INTO public.workspace_resource_publications (
      tenant_id, resource_id, publication_number, resource_text,
      accessible_confirmed, sharing_confirmed, revision, command_id,
      published_by, published_by_assignment_id
    )
    VALUES (
      v_ctx.tenant_id, p_resource_id, v_publication, v_resource.draft,
      p_accessible_confirmed, p_sharing_confirmed, v_resource.revision + 1, p_command_id,
      v_ctx.actor_id, v_ctx.assignment_id
    );

    UPDATE public.workspace_resources AS r
       SET revision = r.revision + 1,
           publication_state = 'published',
           current_publication = v_publication
     WHERE r.tenant_id = v_ctx.tenant_id
       AND r.id = p_resource_id;

    INSERT INTO public.audit_logs (
      tenant_id, user_id, action, resource_type, resource_id, details
    )
    VALUES (
      v_ctx.tenant_id, v_ctx.actor_id, 'workspace_resource_published', 'workspace_resource', p_resource_id::TEXT,
      pg_catalog.jsonb_build_object(
        'assignment_id', v_ctx.assignment_id,
        'publication_number', v_publication,
        'revision', v_resource.revision + 1,
        'from_state', v_resource.publication_state,
        'to_state', 'published',
        'command_id', p_command_id,
        'correlation_id', p_correlation_id
      )
    );
    v_outcome := 'applied';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', v_outcome,
    'current', private.workspace_resource_standing(v_ctx.tenant_id, p_resource_id)
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.publish_workspace_resource(UUID, UUID, BIGINT, BOOLEAN, BOOLEAN, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.publish_workspace_resource(UUID, UUID, BIGINT, BOOLEAN, BOOLEAN, UUID, UUID) TO authenticated;

CREATE FUNCTION tenant_guard.withdraw_workspace_resource(
  p_tenant_id UUID,
  p_resource_id UUID,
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
  v_resource public.workspace_resources%ROWTYPE;
  v_earlier public.workspace_resource_withdrawals%ROWTYPE;
  v_outcome TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'workspace_resources.manage');

  IF p_resource_id IS NULL
     OR p_command_id IS NULL
     OR p_correlation_id IS NULL THEN
    RAISE EXCEPTION 'workspace_resource_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.hold_workspace_resources(v_ctx);

  SELECT * INTO v_resource
    FROM public.workspace_resources AS r
   WHERE r.tenant_id = v_ctx.tenant_id
     AND r.id = p_resource_id;

  SELECT * INTO v_earlier
    FROM public.workspace_resource_withdrawals AS w
   WHERE w.tenant_id = v_ctx.tenant_id
     AND w.command_id = p_command_id;

  IF FOUND THEN
    v_outcome := CASE
      WHEN v_earlier.withdrawn_by = v_ctx.actor_id
       AND v_earlier.resource_id = p_resource_id
      THEN 'exact_replay' ELSE 'semantic_conflict' END;
  ELSIF private.workspace_resource_command_used(v_ctx.tenant_id, p_command_id) THEN
    v_outcome := 'semantic_conflict';
  ELSIF v_resource.current_publication IS NULL THEN
    v_outcome := 'not_published';
  ELSE
    INSERT INTO public.workspace_resource_withdrawals (
      tenant_id, resource_id, publication_number, revision, command_id,
      withdrawn_by, withdrawn_by_assignment_id
    )
    VALUES (
      v_ctx.tenant_id, p_resource_id, v_resource.current_publication, v_resource.revision + 1,
      p_command_id, v_ctx.actor_id, v_ctx.assignment_id
    );

    UPDATE public.workspace_resources AS r
       SET revision = r.revision + 1,
           publication_state = 'withdrawn',
           current_publication = NULL
     WHERE r.tenant_id = v_ctx.tenant_id
       AND r.id = p_resource_id;

    INSERT INTO public.audit_logs (
      tenant_id, user_id, action, resource_type, resource_id, details
    )
    VALUES (
      v_ctx.tenant_id, v_ctx.actor_id, 'workspace_resource_withdrawn', 'workspace_resource', p_resource_id::TEXT,
      pg_catalog.jsonb_build_object(
        'assignment_id', v_ctx.assignment_id,
        'publication_number', v_resource.current_publication,
        'revision', v_resource.revision + 1,
        'from_state', v_resource.publication_state,
        'to_state', 'withdrawn',
        'command_id', p_command_id,
        'correlation_id', p_correlation_id
      )
    );
    v_outcome := 'applied';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', v_outcome,
    'current', private.workspace_resource_standing(v_ctx.tenant_id, p_resource_id)
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.withdraw_workspace_resource(UUID, UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.withdraw_workspace_resource(UUID, UUID, UUID, UUID) TO authenticated;

CREATE FUNCTION tenant_guard.read_offered_resources(
  p_tenant_id UUID,
  p_search TEXT,
  p_category TEXT,
  p_after_title TEXT,
  p_after_id UUID,
  p_limit INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_take INTEGER;
  v_search TEXT;
  v_category TEXT;
  v_answer JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, NULL);

  IF v_ctx.role IS DISTINCT FROM 'missionary' THEN
    RAISE EXCEPTION 'tenant_guard: the resource library is read by a missionary of this organization'
      USING ERRCODE = '42501';
  END IF;

  IF (p_after_title IS NULL) <> (p_after_id IS NULL) THEN
    RAISE EXCEPTION 'workspace_resource_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_take := LEAST(GREATEST(COALESCE(p_limit, 25), 1), 100);
  v_search := NULLIF(private.workspace_resource_key(p_search), '');
  v_category := NULLIF(private.workspace_resource_key(p_category), '');

  SELECT pg_catalog.jsonb_build_object(
           'offered', pg_catalog.count(*) > 0,
           'resources', COALESCE(
             pg_catalog.jsonb_agg(
               (a.resource_text - 'audience') || pg_catalog.jsonb_build_object('id', a.id)
               ORDER BY a.place
             ) FILTER (WHERE a.matches AND a.ahead AND a.place <= v_take), '[]'::JSONB),
           'categories', COALESCE(
             pg_catalog.jsonb_agg(a.category ORDER BY a.category_key)
               FILTER (WHERE a.category_key <> '' AND a.category_place = 1), '[]'::JSONB),
           'total', pg_catalog.count(*) FILTER (WHERE a.matches),
           'next', CASE WHEN pg_catalog.count(*) FILTER (WHERE a.matches AND a.ahead) > v_take THEN
             pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('title', a.sort_title, 'id', a.id))
               FILTER (WHERE a.matches AND a.ahead AND a.place = v_take) -> 0 END
         )
    INTO v_answer
    FROM (
      SELECT f.id, f.resource_text, f.sort_title, f.category, f.category_key, f.matches, f.ahead,
             pg_catalog.row_number() OVER (
               PARTITION BY f.matches, f.ahead ORDER BY f.sort_title, f.id) AS place,
             pg_catalog.row_number() OVER (
               PARTITION BY f.category_key ORDER BY f.category, f.id) AS category_place
        FROM (
          SELECT k.id, k.resource_text, k.sort_title, k.category, k.category_key,
                 (v_category IS NULL OR k.category_key = v_category)
                   AND (v_search IS NULL
                        OR pg_catalog.strpos(k.sort_title, v_search) > 0
                        OR pg_catalog.strpos(k.category_key, v_search) > 0
                        OR pg_catalog.strpos(
                             private.workspace_resource_key(k.resource_text ->> 'description'), v_search) > 0)
                   AS matches,
                 p_after_id IS NULL OR (k.sort_title, k.id) > (p_after_title, p_after_id) AS ahead
            FROM (
              SELECT r.id, p.resource_text,
                     private.workspace_resource_key(p.resource_text ->> 'title') AS sort_title,
                     pg_catalog.btrim(p.resource_text ->> 'category') AS category,
                     private.workspace_resource_key(p.resource_text ->> 'category') AS category_key
                FROM public.workspace_resources AS r
                JOIN public.workspace_resource_publications AS p
                  ON p.tenant_id = r.tenant_id
                 AND p.resource_id = r.id
                 AND p.publication_number = r.current_publication
               WHERE r.tenant_id = v_ctx.tenant_id
                 AND r.publication_state = 'published'
                 AND p.resource_text -> 'audience' ? 'missionaries'
            ) AS k
        ) AS f
    ) AS a;

  RETURN v_answer;
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_offered_resources(UUID, TEXT, TEXT, TEXT, UUID, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_offered_resources(UUID, TEXT, TEXT, TEXT, UUID, INTEGER) TO authenticated;

CREATE FUNCTION tenant_guard.read_offered_resource(
  p_tenant_id UUID,
  p_resource_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_text JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, NULL);

  IF v_ctx.role IS DISTINCT FROM 'missionary' THEN
    RAISE EXCEPTION 'tenant_guard: the resource library is read by a missionary of this organization'
      USING ERRCODE = '42501';
  END IF;

  SELECT p.resource_text - 'audience'
    INTO v_text
    FROM public.workspace_resources AS r
    JOIN public.workspace_resource_publications AS p
      ON p.tenant_id = r.tenant_id
     AND p.resource_id = r.id
     AND p.publication_number = r.current_publication
   WHERE r.tenant_id = v_ctx.tenant_id
     AND r.id = p_resource_id
     AND r.publication_state = 'published'
     AND p.resource_text -> 'audience' ? 'missionaries';

  IF v_text IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_available');
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'offered',
    'resource', v_text || pg_catalog.jsonb_build_object('id', p_resource_id)
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_offered_resource(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_offered_resource(UUID, UUID) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.read_workspace_resources(
  p_tenant_id UUID,
  p_search TEXT,
  p_after_title TEXT,
  p_after_id UUID,
  p_limit INTEGER
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_workspace_resources(p_tenant_id, p_search, p_after_title, p_after_id, p_limit);
$$;

ALTER FUNCTION public.read_workspace_resources(UUID, TEXT, TEXT, UUID, INTEGER) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_workspace_resources(UUID, TEXT, TEXT, UUID, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_workspace_resources(UUID, TEXT, TEXT, UUID, INTEGER) TO authenticated;

CREATE FUNCTION public.read_workspace_resource(
  p_tenant_id UUID,
  p_resource_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_workspace_resource(p_tenant_id, p_resource_id);
$$;

ALTER FUNCTION public.read_workspace_resource(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_workspace_resource(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_workspace_resource(UUID, UUID) TO authenticated;

CREATE FUNCTION public.save_workspace_resource_draft(
  p_tenant_id UUID,
  p_resource_id UUID,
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
  SELECT tenant_guard.save_workspace_resource_draft(p_tenant_id, p_resource_id, p_draft, p_expected_revision, p_command_id);
$$;

ALTER FUNCTION public.save_workspace_resource_draft(UUID, UUID, JSONB, BIGINT, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.save_workspace_resource_draft(UUID, UUID, JSONB, BIGINT, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_workspace_resource_draft(UUID, UUID, JSONB, BIGINT, UUID) TO authenticated;

CREATE FUNCTION public.publish_workspace_resource(
  p_tenant_id UUID,
  p_resource_id UUID,
  p_expected_revision BIGINT,
  p_accessible_confirmed BOOLEAN,
  p_sharing_confirmed BOOLEAN,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.publish_workspace_resource(p_tenant_id, p_resource_id, p_expected_revision, p_accessible_confirmed, p_sharing_confirmed, p_command_id, p_correlation_id);
$$;

ALTER FUNCTION public.publish_workspace_resource(UUID, UUID, BIGINT, BOOLEAN, BOOLEAN, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.publish_workspace_resource(UUID, UUID, BIGINT, BOOLEAN, BOOLEAN, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.publish_workspace_resource(UUID, UUID, BIGINT, BOOLEAN, BOOLEAN, UUID, UUID) TO authenticated;

CREATE FUNCTION public.withdraw_workspace_resource(
  p_tenant_id UUID,
  p_resource_id UUID,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.withdraw_workspace_resource(p_tenant_id, p_resource_id, p_command_id, p_correlation_id);
$$;

ALTER FUNCTION public.withdraw_workspace_resource(UUID, UUID, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.withdraw_workspace_resource(UUID, UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.withdraw_workspace_resource(UUID, UUID, UUID, UUID) TO authenticated;

CREATE FUNCTION public.read_offered_resources(
  p_tenant_id UUID,
  p_search TEXT,
  p_category TEXT,
  p_after_title TEXT,
  p_after_id UUID,
  p_limit INTEGER
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_offered_resources(p_tenant_id, p_search, p_category, p_after_title, p_after_id, p_limit);
$$;

ALTER FUNCTION public.read_offered_resources(UUID, TEXT, TEXT, TEXT, UUID, INTEGER) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_offered_resources(UUID, TEXT, TEXT, TEXT, UUID, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_offered_resources(UUID, TEXT, TEXT, TEXT, UUID, INTEGER) TO authenticated;

CREATE FUNCTION public.read_offered_resource(
  p_tenant_id UUID,
  p_resource_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_offered_resource(p_tenant_id, p_resource_id);
$$;

ALTER FUNCTION public.read_offered_resource(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_offered_resource(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_offered_resource(UUID, UUID) TO authenticated;

INSERT INTO public.field_policies (
  record_type, field_key, surface, visible, editable, exportable, sensitivity_category
)
SELECT f.record_type, f.field_key, s.surface,
       (f.staff AND s.surface = 'mission_control') OR (f.missionary AND s.surface = 'missionary'),
       FALSE, FALSE,
       CASE f.field_key
         WHEN 'command_id' THEN 'security'
         WHEN 'resource_text' THEN 'public'
         ELSE 'internal'
       END::public.field_sensitivity_category
  FROM (VALUES
    ('workspace_resources', 'tenant_id', TRUE, FALSE),
    ('workspace_resources', 'id', TRUE, FALSE),
    ('workspace_resources', 'revision', TRUE, FALSE),
    ('workspace_resources', 'publication_state', TRUE, FALSE),
    ('workspace_resources', 'current_publication', TRUE, FALSE),
    ('workspace_resources', 'draft', TRUE, FALSE),
    ('workspace_resources', 'draft_revision', FALSE, FALSE),
    ('workspace_resources', 'draft_command_id', FALSE, FALSE),
    ('workspace_resources', 'draft_saved_by', FALSE, FALSE),
    ('workspace_resources', 'draft_saved_by_assignment_id', FALSE, FALSE),
    ('workspace_resources', 'draft_saved_at', TRUE, FALSE),
    ('workspace_resource_publications', 'tenant_id', TRUE, FALSE),
    ('workspace_resource_publications', 'resource_id', TRUE, FALSE),
    ('workspace_resource_publications', 'publication_number', TRUE, FALSE),
    ('workspace_resource_publications', 'resource_text', TRUE, TRUE),
    ('workspace_resource_publications', 'accessible_confirmed', FALSE, FALSE),
    ('workspace_resource_publications', 'sharing_confirmed', FALSE, FALSE),
    ('workspace_resource_publications', 'revision', FALSE, FALSE),
    ('workspace_resource_publications', 'command_id', FALSE, FALSE),
    ('workspace_resource_publications', 'published_by', FALSE, FALSE),
    ('workspace_resource_publications', 'published_by_assignment_id', FALSE, FALSE),
    ('workspace_resource_publications', 'published_at', TRUE, FALSE),
    ('workspace_resource_withdrawals', 'tenant_id', TRUE, FALSE),
    ('workspace_resource_withdrawals', 'resource_id', TRUE, FALSE),
    ('workspace_resource_withdrawals', 'publication_number', TRUE, FALSE),
    ('workspace_resource_withdrawals', 'revision', FALSE, FALSE),
    ('workspace_resource_withdrawals', 'command_id', FALSE, FALSE),
    ('workspace_resource_withdrawals', 'withdrawn_by', FALSE, FALSE),
    ('workspace_resource_withdrawals', 'withdrawn_by_assignment_id', FALSE, FALSE),
    ('workspace_resource_withdrawals', 'withdrawn_at', TRUE, FALSE)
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
      ('staff_finance', 'field_accounts.view'),
      ('staff_finance', 'field_accounts.view_assignments'),
      ('staff_finance', 'field_accounts.manage_assignments'),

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
      ('tenant_administration', 'workspace_resources.manage'),
      ('tenant_administration', 'field_accounts.view'),
      ('tenant_administration', 'field_accounts.view_assignments'),
      ('tenant_administration', 'field_accounts.manage_assignments'),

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
  'adds workspace_guide.manage to tenant administrators, AL-1134 adds '
  'field_accounts.view to finance staff and tenant administrators, AL-1136 adds '
  'field_accounts.view_assignments and field_accounts.manage_assignments to the '
  'same two, and AL-2145 adds workspace_resources.manage to tenant '
  'administrators).';

ALTER FUNCTION authz.assignment_capabilities(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION authz.assignment_capabilities(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION authz.assignment_capabilities(uuid) TO tenant_guard;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
