-- AL-2680 (WP7 pull request 3, "Publish"): core publish tables, widened
-- media_uses live-release tracking, fail-closed media containment status,
-- tenant_guard fund column grant, and field-policy census rows.
--
-- Expand-only: adds four tables (publication_reach_defaults, publish_intents,
-- site_releases, site_release_heads), adds nullable media_uses.release_id and
-- widens media_use_subject (post_id XOR profile_revision_id XOR release_id),
-- adds 'contained' to media_assets_status_check and updates
-- media_assets_ready_fields_check (keeping media_assets at 17 columns;
-- containment actor/assignment/time/reason are recorded in public.audit_logs),
-- grants SELECT (missionary_id, system_purpose) on public.funds to
-- tenant_guard, and inserts 355 baseline rows in public.field_policies.
--
-- Observed PostgreSQL 17 locks (guarded by SET LOCAL lock_timeout = '5s'):
--   - ACCESS EXCLUSIVE on new tables (publication_reach_defaults,
--     publish_intents, site_releases, site_release_heads) and existing
--     public.media_uses and public.media_assets
--   - SHARE ROW EXCLUSIVE on FK target tables (public.tenants, public.sites,
--     public.missionaries, public.funds)
--   - ROW EXCLUSIVE on public.field_policies
--
-- Down precondition: Down restores both pre-migration check constraints and
-- therefore fails atomically with SQLSTATE 23514 (leaving no partial change)
-- whenever either:
--   1. EXISTS (SELECT 1 FROM public.media_uses WHERE release_id IS NOT NULL)
--      (media_use_subject rejects live release media references), or
--   2. EXISTS (SELECT 1 FROM public.media_assets WHERE status = 'contained')
--      (media_assets_status_check rejects contained assets).
-- Otherwise Down succeeds and drops site_release_heads, site_releases,
-- publish_intents, and publication_reach_defaults with their rows.
--
-- Recovery. Re-running fails at the first CREATE TABLE (42P07) with no partial
-- change. Once EXISTS (SELECT 1 FROM public.media_uses WHERE release_id IS NOT
-- NULL) or EXISTS (SELECT 1 FROM public.media_assets WHERE status = 'contained'),
-- the Down block below refuses atomically with 23514 rather than dropping live
-- release media references or contained-asset status. Otherwise Down drops
-- site_release_heads, site_releases, publish_intents, and
-- publication_reach_defaults with their rows. This file has committed when this
-- read-only check returns true (false before it, never an error):
-- Check begins
--   SELECT to_regclass('public.publication_reach_defaults') IS NOT NULL
--      AND to_regclass('public.publish_intents') IS NOT NULL
--      AND to_regclass('public.site_releases') IS NOT NULL
--      AND to_regclass('public.site_release_heads') IS NOT NULL
--      AND EXISTS (
--        SELECT 1 FROM information_schema.columns
--         WHERE table_schema = 'public'
--           AND table_name = 'media_uses'
--           AND column_name = 'release_id'
--      )
--      AND EXISTS (
--        SELECT 1 FROM pg_constraint
--         WHERE conname = 'media_assets_status_check'
--           AND pg_get_constraintdef(oid) LIKE '%contained%'
--      ) AS committed;
-- Check ends
--
-- Down (one transaction; run after 20261201010100's Down; fails atomically
-- with 23514 if EXISTS (SELECT 1 FROM public.media_uses WHERE release_id IS NOT NULL)
-- or EXISTS (SELECT 1 FROM public.media_assets WHERE status = 'contained');
-- otherwise drops site_release_heads, site_releases, publish_intents, and
-- publication_reach_defaults with their rows):
-- Down begins
--   BEGIN;
--   SET LOCAL lock_timeout = '5s';
--   DELETE FROM public.field_policies
--    WHERE record_type IN (
--            'publication_reach_defaults',
--            'publish_intents',
--            'site_releases',
--            'site_release_heads'
--          )
--       OR (record_type = 'media_uses' AND field_key = 'release_id');
--   REVOKE SELECT (missionary_id, system_purpose) ON TABLE public.funds FROM tenant_guard;
--   ALTER TABLE public.media_assets
--     DROP CONSTRAINT media_assets_status_check,
--     ADD CONSTRAINT media_assets_status_check
--       CHECK (status IN ('uploading', 'ready', 'failed', 'deleted')),
--     DROP CONSTRAINT media_assets_ready_fields_check,
--     ADD CONSTRAINT media_assets_ready_fields_check CHECK (
--       status <> 'ready'
--       OR (
--         mime_type IS NOT NULL
--         AND content_hash IS NOT NULL
--         AND master_key IS NOT NULL
--         AND byte_size IS NOT NULL
--         AND width IS NOT NULL
--         AND height IS NOT NULL
--       )
--     );
--   DROP INDEX public.media_uses_release_idx;
--   ALTER TABLE public.media_uses
--     DROP CONSTRAINT media_uses_release_once,
--     DROP CONSTRAINT media_use_subject,
--     ADD CONSTRAINT media_use_subject CHECK (
--       (profile_revision_id IS NULL AND post_id IS NOT NULL AND content_version IS NOT NULL)
--       OR (profile_revision_id IS NOT NULL AND post_id IS NULL AND content_version IS NULL)
--     ),
--     DROP CONSTRAINT media_uses_release_fkey,
--     DROP COLUMN release_id;
--   DROP TABLE public.site_release_heads;
--   DROP TABLE public.site_releases;
--   DROP TABLE public.publish_intents;
--   DROP TABLE public.publication_reach_defaults;
--   COMMIT;
--   SELECT pg_notify('pgrst', 'reload schema');
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';

-- 0. Every lock at once or none, never waiting while holding one.
DO $locks$
DECLARE
  v_try INTEGER := 0;
BEGIN
  LOOP
    BEGIN
      LOCK TABLE public.media_uses IN ACCESS EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.media_assets IN ACCESS EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.tenants IN SHARE ROW EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.sites IN SHARE ROW EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.missionaries IN SHARE ROW EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.funds IN SHARE ROW EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.field_policies IN ROW EXCLUSIVE MODE NOWAIT;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      v_try := v_try + 1;
      IF v_try >= 40 THEN
        RAISE EXCEPTION 'wp7_3_publish_tables_busy'
          USING ERRCODE = '55P03',
                DETAIL = 'A live transaction held a table this migration needs on each of 40 tries; it holds no lock and changed nothing.',
                HINT = 'Start the release again: the migration runs again from the start.';
      END IF;
      PERFORM pg_catalog.pg_sleep(0.1 + pg_catalog.random() * 0.15);
    END;
  END LOOP;
END
$locks$;

CREATE TABLE public.publication_reach_defaults (
  tenant_id UUID PRIMARY KEY REFERENCES public.tenants (id) ON DELETE RESTRICT,
  default_reach TEXT NOT NULL
    CONSTRAINT publication_reach_defaults_reach_check
      CHECK (default_reach IN ('listed', 'link_only')),
  reason TEXT NOT NULL,
  set_by UUID NOT NULL,
  set_by_assignment_id UUID NOT NULL,
  set_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now()
);

ALTER TABLE public.publication_reach_defaults OWNER TO postgres;
ALTER TABLE public.publication_reach_defaults ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.publication_reach_defaults FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.publication_reach_defaults FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.publication_reach_defaults TO authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.publication_reach_defaults TO tenant_guard;

CREATE POLICY publication_reach_defaults_staff_read
  ON public.publication_reach_defaults
  FOR SELECT
  TO authenticated
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.staff_read())
  );

CREATE POLICY tenant_guard_isolation
  ON public.publication_reach_defaults
  FOR ALL
  TO tenant_guard
  USING (tenant_id = tenant_guard.current_tenant_id())
  WITH CHECK (tenant_id = tenant_guard.current_tenant_id());

CREATE TABLE public.publish_intents (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  site_id UUID NOT NULL,
  requested_by UUID NOT NULL,
  assignment_id UUID NOT NULL,
  requested_reach TEXT
    CONSTRAINT publish_intents_requested_reach_check
      CHECK (requested_reach IS NULL OR requested_reach IN ('listed', 'link_only')),
  resolved_reach TEXT NOT NULL
    CONSTRAINT publish_intents_resolved_reach_check
      CHECK (resolved_reach IN ('listed', 'link_only')),
  locale TEXT NOT NULL DEFAULT 'en',
  page_doc_id UUID,
  page_version_id UUID,
  page_path TEXT COLLATE "C",
  expected_page_head_revision BIGINT,
  subject_kind TEXT
    CONSTRAINT publish_intents_subject_kind_check
      CHECK (subject_kind IS NULL OR subject_kind IN ('standard', 'missionary', 'project')),
  ministry_assignment_id UUID,
  fund_id UUID,
  referenced_worker_ids UUID[] NOT NULL DEFAULT '{}'::UUID[],
  referenced_fund_ids UUID[] NOT NULL DEFAULT '{}'::UUID[],
  referenced_page_paths TEXT[] NOT NULL DEFAULT '{}'::TEXT[],
  navigation_doc_id UUID,
  navigation_updated_at TIMESTAMPTZ,
  navigation_referenced_worker_ids UUID[] NOT NULL DEFAULT '{}'::UUID[],
  navigation_referenced_fund_ids UUID[] NOT NULL DEFAULT '{}'::UUID[],
  navigation_referenced_page_paths TEXT[] NOT NULL DEFAULT '{}'::TEXT[],
  expected_nav_head_revision BIGINT,
  status TEXT NOT NULL DEFAULT 'pending'
    CONSTRAINT publish_intents_status_check
      CHECK (status IN ('pending', 'fulfilled')),
  expires_at TIMESTAMPTZ NOT NULL,
  fulfilled_at TIMESTAMPTZ,
  fulfil_digest TEXT
    CONSTRAINT publish_intents_fulfil_digest_check
      CHECK (fulfil_digest IS NULL OR fulfil_digest ~ '^[0-9a-f]{64}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT publish_intents_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT publish_intents_site_fkey
    FOREIGN KEY (tenant_id, site_id) REFERENCES public.sites (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT publish_intents_missionary_fkey
    FOREIGN KEY (tenant_id, ministry_assignment_id) REFERENCES public.missionaries (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT publish_intents_fund_fkey
    FOREIGN KEY (tenant_id, fund_id) REFERENCES public.funds (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT publish_intents_page_pair_check CHECK (
    (page_doc_id IS NULL) = (page_version_id IS NULL)
    AND (page_doc_id IS NULL) = (page_path IS NULL)
    AND (page_doc_id IS NULL) = (subject_kind IS NULL)
    AND (page_doc_id IS NULL) = (expected_page_head_revision IS NULL)
  ),
  CONSTRAINT publish_intents_nav_pair_check CHECK (
    (navigation_doc_id IS NULL) = (navigation_updated_at IS NULL)
    AND (navigation_doc_id IS NULL) = (expected_nav_head_revision IS NULL)
  ),
  CONSTRAINT publish_intents_non_empty_set_check CHECK (
    page_doc_id IS NOT NULL OR navigation_doc_id IS NOT NULL
  ),
  CONSTRAINT publish_intents_subject_ref_check CHECK (
    subject_kind IS NULL
    OR (subject_kind = 'standard' AND ministry_assignment_id IS NULL AND fund_id IS NULL)
    OR (subject_kind = 'missionary' AND ministry_assignment_id IS NOT NULL AND fund_id IS NULL)
    OR (subject_kind = 'project' AND fund_id IS NOT NULL AND ministry_assignment_id IS NULL)
  ),
  CONSTRAINT publish_intents_fulfilled_fields_check CHECK (
    (status = 'pending' AND fulfilled_at IS NULL AND fulfil_digest IS NULL)
    OR (status = 'fulfilled' AND fulfilled_at IS NOT NULL AND fulfil_digest IS NOT NULL)
  )
);

CREATE INDEX publish_intents_tenant_site_created_idx
  ON public.publish_intents (tenant_id, site_id, created_at DESC);

ALTER TABLE public.publish_intents OWNER TO postgres;
ALTER TABLE public.publish_intents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.publish_intents FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.publish_intents FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.publish_intents TO service_role;
GRANT SELECT, INSERT ON TABLE public.publish_intents TO tenant_guard;
GRANT UPDATE (status, fulfilled_at, fulfil_digest) ON TABLE public.publish_intents TO tenant_guard;

CREATE POLICY tenant_guard_isolation
  ON public.publish_intents
  FOR ALL
  TO tenant_guard
  USING (tenant_id = tenant_guard.current_tenant_id())
  WITH CHECK (tenant_id = tenant_guard.current_tenant_id());

CREATE TABLE public.site_releases (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  site_id UUID NOT NULL,
  intent_id UUID NOT NULL,
  doc_kind TEXT NOT NULL
    CONSTRAINT site_releases_doc_kind_check
      CHECK (doc_kind IN ('page', 'navigation')),
  doc_id UUID NOT NULL,
  doc_version_id UUID,
  doc_updated_at TIMESTAMPTZ,
  locale TEXT NOT NULL DEFAULT 'en',
  path TEXT COLLATE "C",
  subject_kind TEXT
    CONSTRAINT site_releases_subject_kind_check
      CHECK (subject_kind IS NULL OR subject_kind IN ('standard', 'missionary', 'project')),
  ministry_assignment_id UUID,
  fund_id UUID,
  referenced_worker_ids UUID[] NOT NULL DEFAULT '{}'::UUID[],
  referenced_fund_ids UUID[] NOT NULL DEFAULT '{}'::UUID[],
  referenced_page_paths TEXT[] NOT NULL DEFAULT '{}'::TEXT[],
  reach TEXT NOT NULL
    CONSTRAINT site_releases_reach_check
      CHECK (reach IN ('listed', 'link_only')),
  content_digest TEXT NOT NULL
    CONSTRAINT site_releases_content_digest_check
      CHECK (content_digest ~ '^[0-9a-f]{64}$'),
  body JSONB NOT NULL
    CONSTRAINT site_releases_body_object_check
      CHECK (pg_catalog.jsonb_typeof(body) = 'object'),
  screened_text TEXT NOT NULL DEFAULT '',
  published_by UUID NOT NULL,
  published_by_assignment_id UUID NOT NULL,
  published_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT site_releases_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT site_releases_intent_kind_key UNIQUE (tenant_id, intent_id, doc_kind),
  CONSTRAINT site_releases_site_fkey
    FOREIGN KEY (tenant_id, site_id) REFERENCES public.sites (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT site_releases_intent_fkey
    FOREIGN KEY (tenant_id, intent_id) REFERENCES public.publish_intents (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT site_releases_missionary_fkey
    FOREIGN KEY (tenant_id, ministry_assignment_id) REFERENCES public.missionaries (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT site_releases_fund_fkey
    FOREIGN KEY (tenant_id, fund_id) REFERENCES public.funds (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT site_releases_kind_shape_check CHECK (
    (doc_kind = 'page' AND doc_version_id IS NOT NULL AND path IS NOT NULL AND subject_kind IS NOT NULL)
    OR (doc_kind = 'navigation' AND doc_version_id IS NULL AND doc_updated_at IS NOT NULL AND path IS NULL AND subject_kind IS NULL)
  ),
  CONSTRAINT site_releases_subject_ref_check CHECK (
    subject_kind IS NULL
    OR (subject_kind = 'standard' AND ministry_assignment_id IS NULL AND fund_id IS NULL)
    OR (subject_kind = 'missionary' AND ministry_assignment_id IS NOT NULL AND fund_id IS NULL)
    OR (subject_kind = 'project' AND fund_id IS NOT NULL AND ministry_assignment_id IS NULL)
  )
);

CREATE INDEX site_releases_tenant_doc_idx
  ON public.site_releases (tenant_id, site_id, doc_kind, doc_id, published_at DESC);

ALTER TABLE public.site_releases OWNER TO postgres;
ALTER TABLE public.site_releases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.site_releases FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.site_releases FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT (
  id,
  tenant_id,
  site_id,
  intent_id,
  doc_kind,
  doc_id,
  doc_version_id,
  doc_updated_at,
  locale,
  reach,
  content_digest,
  published_by,
  published_by_assignment_id,
  published_at
) ON TABLE public.site_releases TO authenticated;
GRANT SELECT, INSERT ON TABLE public.site_releases TO tenant_guard;

CREATE POLICY site_releases_staff_read
  ON public.site_releases
  FOR SELECT
  TO authenticated
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.staff_read())
  );

CREATE POLICY tenant_guard_isolation
  ON public.site_releases
  FOR ALL
  TO tenant_guard
  USING (tenant_id = tenant_guard.current_tenant_id())
  WITH CHECK (tenant_id = tenant_guard.current_tenant_id());

CREATE TABLE public.site_release_heads (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  site_id UUID NOT NULL,
  doc_kind TEXT NOT NULL
    CONSTRAINT site_release_heads_doc_kind_check
      CHECK (doc_kind IN ('page', 'navigation')),
  doc_id UUID NOT NULL,
  locale TEXT NOT NULL DEFAULT 'en',
  path TEXT COLLATE "C",
  release_id UUID,
  status TEXT NOT NULL
    CONSTRAINT site_release_heads_status_check
      CHECK (status IN ('live', 'withdrawn')),
  withdrawal_cause TEXT
    CONSTRAINT site_release_heads_withdrawal_cause_check
      CHECK (withdrawal_cause IS NULL OR withdrawal_cause IN ('manual', 'worker_restriction')),
  head_revision BIGINT NOT NULL DEFAULT 1
    CONSTRAINT site_release_heads_revision_check
      CHECK (head_revision >= 1),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT site_release_heads_tenant_id_id_key UNIQUE (tenant_id, id),
  CONSTRAINT site_release_heads_site_doc_locale_key UNIQUE (site_id, doc_kind, doc_id, locale),
  CONSTRAINT site_release_heads_site_fkey
    FOREIGN KEY (tenant_id, site_id) REFERENCES public.sites (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT site_release_heads_release_fkey
    FOREIGN KEY (tenant_id, release_id) REFERENCES public.site_releases (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT site_release_heads_kind_path_check CHECK (
    (doc_kind = 'page' AND (status = 'withdrawn' OR path IS NOT NULL))
    OR (doc_kind = 'navigation' AND path IS NULL)
  ),
  CONSTRAINT site_release_heads_live_release_check CHECK (
    (status = 'live' AND release_id IS NOT NULL)
    OR (status = 'withdrawn' AND release_id IS NULL)
  ),
  CONSTRAINT site_release_heads_withdrawal_cause_status_check CHECK (
    (status = 'live' AND withdrawal_cause IS NULL)
    OR (status = 'withdrawn' AND withdrawal_cause IS NOT NULL)
  )
);

CREATE UNIQUE INDEX site_release_heads_live_path_uidx
  ON public.site_release_heads (site_id, locale, path)
  WHERE doc_kind = 'page' AND status = 'live';

CREATE UNIQUE INDEX site_release_heads_live_nav_uidx
  ON public.site_release_heads (site_id, locale)
  WHERE doc_kind = 'navigation' AND status = 'live';

CREATE INDEX site_release_heads_release_idx
  ON public.site_release_heads (tenant_id, release_id)
  WHERE release_id IS NOT NULL;

CREATE INDEX site_release_heads_tenant_doc_idx
  ON public.site_release_heads (tenant_id, doc_kind, doc_id);

ALTER TABLE public.site_release_heads OWNER TO postgres;
ALTER TABLE public.site_release_heads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.site_release_heads FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.site_release_heads FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.site_release_heads TO authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.site_release_heads TO tenant_guard;

CREATE POLICY site_release_heads_staff_read
  ON public.site_release_heads
  FOR SELECT
  TO authenticated
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.staff_read())
  );

CREATE POLICY tenant_guard_isolation
  ON public.site_release_heads
  FOR ALL
  TO tenant_guard
  USING (tenant_id = tenant_guard.current_tenant_id())
  WITH CHECK (tenant_id = tenant_guard.current_tenant_id());

ALTER TABLE public.media_uses
  ADD COLUMN release_id UUID,
  ADD CONSTRAINT media_uses_release_fkey
    FOREIGN KEY (tenant_id, release_id) REFERENCES public.site_releases (tenant_id, id) ON DELETE RESTRICT,
  DROP CONSTRAINT media_use_subject,
  ADD CONSTRAINT media_use_subject CHECK (
    (post_id IS NOT NULL AND content_version IS NOT NULL AND profile_revision_id IS NULL AND release_id IS NULL)
    OR (post_id IS NULL AND content_version IS NULL AND profile_revision_id IS NOT NULL AND release_id IS NULL)
    OR (post_id IS NULL AND content_version IS NULL AND profile_revision_id IS NULL AND release_id IS NOT NULL)
  ),
  ADD CONSTRAINT media_uses_release_once UNIQUE (tenant_id, release_id, asset_id);

CREATE INDEX media_uses_release_idx
  ON public.media_uses (tenant_id, release_id)
  WHERE release_id IS NOT NULL;

ALTER TABLE public.media_assets
  DROP CONSTRAINT media_assets_status_check,
  ADD CONSTRAINT media_assets_status_check
    CHECK (status IN ('uploading', 'ready', 'contained', 'failed', 'deleted')),
  DROP CONSTRAINT media_assets_ready_fields_check,
  ADD CONSTRAINT media_assets_ready_fields_check CHECK (
    status NOT IN ('ready', 'contained')
    OR (
      mime_type IS NOT NULL
      AND content_hash IS NOT NULL
      AND master_key IS NOT NULL
      AND byte_size IS NOT NULL
      AND width IS NOT NULL
      AND height IS NOT NULL
    )
  );

GRANT SELECT (missionary_id, system_purpose) ON TABLE public.funds TO tenant_guard;

INSERT INTO public.field_policies (
  record_type,
  field_key,
  surface,
  visible,
  editable,
  exportable,
  sensitivity_category
)
SELECT
  fields.record_type,
  fields.field_key,
  surface,
  surface = 'mission_control',
  false,
  false,
  fields.category::public.field_sensitivity_category
FROM (
  VALUES
    ('publication_reach_defaults', 'tenant_id', 'internal'),
    ('publication_reach_defaults', 'default_reach', 'internal'),
    ('publication_reach_defaults', 'reason', 'care'),
    ('publication_reach_defaults', 'set_by', 'internal'),
    ('publication_reach_defaults', 'set_by_assignment_id', 'internal'),
    ('publication_reach_defaults', 'set_at', 'internal'),
    ('publish_intents', 'id', 'internal'),
    ('publish_intents', 'tenant_id', 'internal'),
    ('publish_intents', 'site_id', 'public'),
    ('publish_intents', 'requested_by', 'internal'),
    ('publish_intents', 'assignment_id', 'internal'),
    ('publish_intents', 'requested_reach', 'internal'),
    ('publish_intents', 'resolved_reach', 'internal'),
    ('publish_intents', 'locale', 'internal'),
    ('publish_intents', 'page_doc_id', 'internal'),
    ('publish_intents', 'page_version_id', 'internal'),
    ('publish_intents', 'page_path', 'internal'),
    ('publish_intents', 'expected_page_head_revision', 'internal'),
    ('publish_intents', 'subject_kind', 'internal'),
    ('publish_intents', 'ministry_assignment_id', 'internal'),
    ('publish_intents', 'fund_id', 'internal'),
    ('publish_intents', 'referenced_worker_ids', 'internal'),
    ('publish_intents', 'referenced_fund_ids', 'internal'),
    ('publish_intents', 'referenced_page_paths', 'internal'),
    ('publish_intents', 'navigation_doc_id', 'internal'),
    ('publish_intents', 'navigation_updated_at', 'internal'),
    ('publish_intents', 'navigation_referenced_worker_ids', 'internal'),
    ('publish_intents', 'navigation_referenced_fund_ids', 'internal'),
    ('publish_intents', 'navigation_referenced_page_paths', 'internal'),
    ('publish_intents', 'expected_nav_head_revision', 'internal'),
    ('publish_intents', 'status', 'care'),
    ('publish_intents', 'expires_at', 'internal'),
    ('publish_intents', 'fulfilled_at', 'internal'),
    ('publish_intents', 'fulfil_digest', 'internal'),
    ('publish_intents', 'created_at', 'internal'),
    ('site_releases', 'id', 'internal'),
    ('site_releases', 'tenant_id', 'internal'),
    ('site_releases', 'site_id', 'public'),
    ('site_releases', 'intent_id', 'internal'),
    ('site_releases', 'doc_kind', 'internal'),
    ('site_releases', 'doc_id', 'internal'),
    ('site_releases', 'doc_version_id', 'internal'),
    ('site_releases', 'doc_updated_at', 'internal'),
    ('site_releases', 'locale', 'internal'),
    ('site_releases', 'path', 'internal'),
    ('site_releases', 'subject_kind', 'internal'),
    ('site_releases', 'ministry_assignment_id', 'internal'),
    ('site_releases', 'fund_id', 'internal'),
    ('site_releases', 'referenced_worker_ids', 'internal'),
    ('site_releases', 'referenced_fund_ids', 'internal'),
    ('site_releases', 'referenced_page_paths', 'internal'),
    ('site_releases', 'reach', 'internal'),
    ('site_releases', 'content_digest', 'internal'),
    ('site_releases', 'body', 'internal'),
    ('site_releases', 'screened_text', 'internal'),
    ('site_releases', 'published_by', 'internal'),
    ('site_releases', 'published_by_assignment_id', 'internal'),
    ('site_releases', 'published_at', 'internal'),
    ('site_release_heads', 'id', 'internal'),
    ('site_release_heads', 'tenant_id', 'internal'),
    ('site_release_heads', 'site_id', 'public'),
    ('site_release_heads', 'doc_kind', 'internal'),
    ('site_release_heads', 'doc_id', 'internal'),
    ('site_release_heads', 'locale', 'internal'),
    ('site_release_heads', 'path', 'internal'),
    ('site_release_heads', 'release_id', 'internal'),
    ('site_release_heads', 'status', 'care'),
    ('site_release_heads', 'withdrawal_cause', 'internal'),
    ('site_release_heads', 'head_revision', 'internal'),
    ('site_release_heads', 'updated_at', 'internal'),
    ('media_uses', 'release_id', 'internal')
) AS fields (record_type, field_key, category)
CROSS JOIN pg_catalog.unnest(
  ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']
) AS surface;

COMMIT;
SELECT pg_notify('pgrst', 'reload schema');
