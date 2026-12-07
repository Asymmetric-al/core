-- WP7 piece 4e, part 1 (AL-2680): the worker and project frames of a
-- public page, and the two IDs its Give link carries.
--
-- 1. public.read_public_worker_frame(p_host, p_path, p_release_id): for the
--    release public.admit_public_request answers for that name and path,
--    when it is exactly p_release_id and its subject is a worker, that
--    worker's ID, name, approved tagline and story, and at most three of the
--    worker's newest posts in that organization that are approved,
--    published, public and not withheld (title, text and date created; a
--    post with no date comes after every dated one). Any
--    other name, Site, path or release, a withdrawn or superseded release,
--    an unservable subject, an inactive Site or a suspended organization
--    reads nothing: the rule is admission's, called, not restated.
--    The name is the alias, else the approved profile's display name, by
--    public.worker_public_display_name; the Party's display name is never
--    passed, so a worker with neither is named by nobody. A restricted or
--    high-risk worker (served only on a link-only page, by admission) has no
--    approved profile here (private.approved_worker_profile), so the frame
--    gives the alias or NULL, no tagline, no story; updates are read only
--    for a standard or sensitive worker, whatever a post's withheld mark
--    says. A do-not-publish worker reads nothing.
-- 2. public.read_public_project_frame(p_host, p_path, p_release_id): the
--    same, for a project subject: the fund's ID, name and public note. The
--    organization's own fund keeps its name and note. A fund that belongs
--    to a worker, of any kind, is named as checkout names it (by its
--    worker, never by the fund, 20261203010100) under step 1's rule: the
--    alias, else the approved profile's display name, else 'Project'. The
--    approved profile is read only for a standard or sensitive worker, so
--    any other kind, a kind this read does not know included, gets the
--    alias or 'Project'. Its staff-written name is never read out, and
--    neither is its note: no anonymous read shows a worker fund's note. A
--    fund's description and money are never read.
--    Both are read by the donor app's public page with the anonymous key, so
--    they are on docs/security/anon-definer-allowlist.json; anon holds no
--    grant on the tables beneath them (step 5).
-- 3. The field policy of missionaries.id and funds.id: category public and
--    visible on the public surface, over the internal floor of id, as the
--    reviewed overrides in scripts/verify/field-policy-census.mjs
--    (HOST_PROJECTION_FLOORS) record: a Give link carries the one checkout
--    already accepts (public.checkout_giving_config). Editable and
--    exportable do not change. The step updates the ten baseline rows the
--    chain seeded and stops if any is not as the manifest records it.
-- 4. The derived fields: public_worker_frames.name (contact),
--    public_worker_frames.updates (public) and public_project_frames.name
--    (contact), visible on the public surface alone, as
--    docs/security/field-policies/manifest.json records them.
-- 5. A check, not a change: anon, and every role anon is a member of, holds
--    no privilege on the tables the frames read.
--
-- Locks: CREATE FUNCTION (catalog only); steps 3 and 4 write 25 rows of
-- public.field_policies (ROW EXCLUSIVE). The frames are callable by anyone
-- with the publishable key from the moment this migration commits, whatever
-- PUBLIC_RELEASES_ENABLED says; the reload after COMMIT makes the Data API
-- see them at once.
--
-- The way back (no rollback file ships), in this order:
-- 1. Deploy the donor app with PUBLIC_RELEASES_ENABLED unset or false and
--    see a page path on an organization's name answer 404 with no read.
-- 2. The drops, by hand, in one transaction (BEGIN; SET LOCAL lock_timeout
--    = '5s'; ... COMMIT; then SELECT pg_notify('pgrst', 'reload schema');):
--   DROP FUNCTION public.read_public_project_frame(text, text, uuid);
--   DROP FUNCTION public.read_public_worker_frame(text, text, uuid);
--      DELETE FROM public.field_policies
--       WHERE tenant_id IS NULL
--         AND record_type IN ('public_worker_frames', 'public_project_frames');
--      UPDATE public.field_policies
--         SET sensitivity_category = 'internal',
--             visible = (surface = 'mission_control')
--       WHERE tenant_id IS NULL
--         AND record_type IN ('missionaries', 'funds') AND field_key = 'id';
--    The repository does not change: step 3 sets those rows again.
--    The drops leave the ledger row: supabase_migrations.schema_migrations
--    still records 20261225010000. From here until step 3's dispatch,
--    releases and preview rebuilds of that environment stay paused: a
--    release would skip the recorded file and its catalog comparison with
--    the CI replay would stop it (scripts/release/release-database.mjs,
--    db push then the catalog gates).
-- 3. Apply it again as docs/ops/release-job.md, "Applying it again after a
--    rollback", does, once the cause is fixed: (a) read recorded (the ledger
--    holds 20261225010000), applied (to_regprocedure(
--    'public.read_public_worker_frame(text,text,uuid)') is not null) and
--    newest (it is the ledger's highest version). recorded t, applied f,
--    newest t: go on. Both t: it is in place; stop. newest f: stop and
--    remove nothing; the release job refuses a pending migration dated at or
--    before the head as out of order. (b) Only while it is the newest:
--    SUPABASE_CLI_FORCE_PINNED=1 bun run supabase -- migration repair
--    --status reverted 20261225010000 --db-url "$DB" --yes, then see
--    recorded and applied both f. (c) Dispatch Release for that
--    environment: its db push applies this same file again, as a pending
--    migration newer than the head, and the catalog gates compare it with
--    the replay. The ledger row is removed by that repair alone, never in
--    the drops' transaction.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION public.read_public_worker_frame(p_host text, p_path text, p_release_id uuid)
RETURNS TABLE (worker_id uuid, name text, tagline text, story text, updates jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT m.id,
         private.normalize_safety_text(
           public.worker_public_display_name(p.public_alias, prof.display_name, NULL)
         ),
         prof.tagline,
         prof.story,
         COALESCE((
           SELECT pg_catalog.jsonb_agg(
                    pg_catalog.jsonb_build_object(
                      'title', u.title,
                      'content', u.content,
                      'created_at', u.created_at
                    )
                    ORDER BY u.created_at DESC NULLS LAST, u.id DESC
                  )
             FROM (
               SELECT post.id, post.title, post.content, post.created_at
                 FROM public.posts AS post
                WHERE post.tenant_id = m.tenant_id
                  AND post.ministry_assignment_id = m.id
                  AND post.review_state = 'approved'
                  AND post.status = 'published'
                  AND post.visibility = 'public'
                  AND post.worker_withheld IS FALSE
                  AND p.security_level IN ('standard', 'sensitive')
                ORDER BY post.created_at DESC NULLS LAST, post.id DESC
                LIMIT 3
             ) AS u
         ), '[]'::jsonb)
    FROM public.admit_public_request(p_host, p_path) AS a
    JOIN public.site_releases AS r
      ON r.tenant_id = a.tenant_id
     AND r.id = a.release_id
    JOIN public.missionaries AS m
      ON m.tenant_id = r.tenant_id
     AND m.id = r.ministry_assignment_id
    JOIN public.parties AS p
      ON p.tenant_id = m.tenant_id
     AND p.id = m.party_id
    LEFT JOIN LATERAL private.approved_worker_profile(m.tenant_id, m.id) AS prof ON true
   WHERE a.release_id = p_release_id
     AND r.subject_kind = 'missionary'
     AND p.do_not_publish IS FALSE;
$$;
ALTER FUNCTION public.read_public_worker_frame(text, text, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_public_worker_frame(text, text, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_public_worker_frame(text, text, uuid)
  TO anon, authenticated, service_role;

CREATE FUNCTION public.read_public_project_frame(p_host text, p_path text, p_release_id uuid)
RETURNS TABLE (fund_id uuid, name text, public_note text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT f.id,
         CASE WHEN f.missionary_id IS NULL
              THEN f.name
              ELSE COALESCE(
                     private.normalize_safety_text(
                       public.worker_public_display_name(p.public_alias, prof.display_name, NULL)
                     ),
                     'Project'
                   )
         END,
         CASE WHEN f.missionary_id IS NULL THEN f.public_note END
    FROM public.admit_public_request(p_host, p_path) AS a
    JOIN public.site_releases AS r
      ON r.tenant_id = a.tenant_id
     AND r.id = a.release_id
    JOIN public.funds AS f
      ON f.tenant_id = r.tenant_id
     AND f.id = r.fund_id
    LEFT JOIN public.missionaries AS m
      ON m.tenant_id = f.tenant_id
     AND m.id = f.missionary_id
    LEFT JOIN public.parties AS p
      ON p.tenant_id = m.tenant_id
     AND p.id = m.party_id
    LEFT JOIN LATERAL private.approved_worker_profile(m.tenant_id, m.id) AS prof ON true
   WHERE a.release_id = p_release_id
     AND r.subject_kind = 'project'
     AND f.system_purpose IS NULL
     AND (f.missionary_id IS NULL OR p.do_not_publish IS FALSE);
$$;
ALTER FUNCTION public.read_public_project_frame(text, text, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_public_project_frame(text, text, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_public_project_frame(text, text, uuid)
  TO anon, authenticated, service_role;

DO $policy$
DECLARE
  v_rows bigint;
BEGIN
  UPDATE public.field_policies
     SET sensitivity_category = 'public',
         visible = visible OR surface = 'public'
   WHERE tenant_id IS NULL
     AND record_type IN ('missionaries', 'funds')
     AND field_key = 'id';
  SELECT pg_catalog.count(*)
    INTO v_rows
    FROM public.field_policies AS p
   WHERE p.tenant_id IS NULL
     AND p.record_type IN ('missionaries', 'funds')
     AND p.field_key = 'id'
     AND p.surface IN ('mission_control', 'donor', 'missionary', 'public', 'export')
     AND p.sensitivity_category = 'public'
     AND p.visible = (p.surface IN ('mission_control', 'public'))
     AND p.editable = (p.record_type = 'missionaries' AND p.surface = 'mission_control')
     AND p.exportable IS FALSE;
  IF v_rows <> 10 THEN
    RAISE EXCEPTION 'giving IDs field policy: % of 10 baseline rows are public as the manifest records', v_rows;
  END IF;
END
$policy$;

INSERT INTO public.field_policies
  (record_type, field_key, surface, tenant_id, visible, editable, exportable, sensitivity_category)
SELECT fields.record_type, fields.field_key, surfaces.surface, NULL,
       surfaces.surface = 'public', false, false,
       fields.category::public.field_sensitivity_category
  FROM (VALUES
    ('public_worker_frames', 'name', 'contact'),
    ('public_worker_frames', 'updates', 'public'),
    ('public_project_frames', 'name', 'contact')
  ) AS fields(record_type, field_key, category)
 CROSS JOIN (VALUES ('mission_control'), ('donor'), ('missionary'), ('public'), ('export'))
    AS surfaces(surface);

DO $beneath$
DECLARE
  v_held text;
BEGIN
  SELECT pg_catalog.string_agg(r.rolname || ' ' || c.relname || ' ' || p.privilege, ', '
                               ORDER BY r.rolname, c.relname, p.privilege)
    INTO v_held
    FROM pg_catalog.pg_roles AS r
   CROSS JOIN pg_catalog.pg_class AS c
   CROSS JOIN pg_catalog.unnest(ARRAY[
     'SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN'
   ]) AS p(privilege)
   WHERE pg_catalog.pg_has_role('anon', r.oid, 'MEMBER')
     AND c.relnamespace = 'public'::regnamespace
     AND c.relname = ANY (ARRAY[
       'site_release_heads', 'site_releases', 'publish_intents', 'site_domains', 'sites',
       'tenants', 'legal_entities', 'missionaries', 'parties', 'funds', 'posts',
       'ministry_profile_revisions'
     ])
     AND (
       pg_catalog.has_table_privilege(r.oid, c.oid, p.privilege)
       OR (
         p.privilege IN ('SELECT', 'INSERT', 'UPDATE', 'REFERENCES')
         AND EXISTS (
           SELECT 1
             FROM pg_catalog.pg_attribute AS col
            WHERE col.attrelid = c.oid
              AND col.attnum > 0
              AND NOT col.attisdropped
              AND pg_catalog.has_column_privilege(r.oid, c.oid, col.attnum, p.privilege)
         )
       )
     );
  IF v_held IS NOT NULL THEN
    RAISE EXCEPTION 'AL-2680 4e: anon reaches a table beneath the frames: %', v_held
      USING ERRCODE = '23514';
  END IF;
END
$beneath$;

COMMIT;
SELECT pg_notify('pgrst', 'reload schema');
