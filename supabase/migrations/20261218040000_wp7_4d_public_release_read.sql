-- WP7 piece 4d (AL-2680): the public page's one body read, a release body
-- that never changes, and the Site's live name for "View live page".
--
-- 1. public.read_public_release(p_host, p_path, p_release_id): the body of
--    the release that public.admit_public_request answers for that name and
--    path, when it is exactly p_release_id. Any other name, Site, path or
--    release, a withdrawn or superseded release, an unservable subject, an
--    inactive Site or a suspended organization reads nothing: the rule is
--    admission's, stated once and called, not restated. The donor app's
--    public page reads it with the anonymous key, so it is on
--    docs/security/anon-definer-allowlist.json; anon holds no grant on the
--    tables beneath it. It returns the body alone.
-- 2. private.refuse_site_release_change() and the trigger
--    site_releases_immutable: every UPDATE of public.site_releases is refused
--    (23514). A publish always writes a new release row with a new ID, and
--    no role but the owner holds UPDATE on the table, so a release's body,
--    once written, is the body every reader of that ID sees; the donor app
--    caches bodies by name, path and release ID on that ground. The trigger
--    is an ordinary one: a session that sets session_replication_role to
--    replica on purpose (the owner's own maintenance and tests) passes it.
--    DELETE is not refused: removing an organization removes its releases.
-- 3. The field policy records what the read (1.) returns: site_releases.body
--    becomes category public, visible on Mission Control and the public
--    surface, never editable or exportable, as docs/security/field-policies
--    /manifest.json records it. It is the only column of its name, so no
--    floor exception follows. Table grants do not change. The step updates
--    the five baseline rows the chain seeded (20261202011000) and stops if
--    any is not as the manifest records it.
-- 4. public.web_studio_site_live_host(p_tenant_id, p_site_id): the Site's
--    primary name while it is this Site's name and admission answers it
--    (public.admit_public_request(name, NULL): an active organization, an
--    active Site and an active website name), the name checkout's way back
--    already links (public.checkout_giving_config), so Web Studio's "View
--    live page" opens the live page there and not on Core's own donor name,
--    where no release is served; a suspended or closed organization's
--    editor is offered no name, as none answers. Only the caller's own
--    organization, and only a Web Studio editor, as
--    public.web_studio_publish_hosts. authenticated alone may execute it.
--
-- Locks: CREATE FUNCTION (catalog only); CREATE TRIGGER takes SHARE ROW
-- EXCLUSIVE on public.site_releases, which waits for running writes and
-- blocks publishes for the moment the trigger is added, within the 5s
-- lock_timeout; the field-policy step updates five rows of
-- public.field_policies (ROW EXCLUSIVE).
-- The body read is callable by anyone with the publishable key from the
-- moment this migration commits, whatever PUBLIC_RELEASES_ENABLED says; the
-- reload after COMMIT makes the Data API see it at once.
--
-- The way back (no rollback file ships), in this order:
-- 1. Deploy the donor app with PUBLIC_RELEASES_ENABLED unset or false and
--    see a page path on an organization's name answer 404 with no read.
-- 2. The drops, by hand, in one transaction (BEGIN; SET LOCAL lock_timeout
--    = '5s'; ... COMMIT; then SELECT pg_notify('pgrst', 'reload schema');):
--   DROP FUNCTION public.web_studio_site_live_host(uuid, uuid);
--   DROP FUNCTION public.read_public_release(text, text, uuid);
--   DROP TRIGGER site_releases_immutable ON public.site_releases;
--   DROP FUNCTION private.refuse_site_release_change();
--      UPDATE public.field_policies
--         SET sensitivity_category = 'internal',
--             visible = (surface = 'mission_control')
--       WHERE tenant_id IS NULL
--         AND record_type = 'site_releases' AND field_key = 'body';
--    The repository does not change: step 3 sets those rows again.
--    The drops leave the ledger row: supabase_migrations.schema_migrations
--    still records 20261218040000. From here until step 3's dispatch,
--    releases and preview rebuilds of that environment stay paused: a
--    release would skip the recorded file and its catalog comparison with
--    the CI replay would stop it (scripts/release/release-database.mjs,
--    db push then the catalog gates).
-- 3. Apply it again as docs/ops/release-job.md, "Applying it again after a
--    rollback", does, once the cause is fixed: (a) read recorded (the ledger
--    holds 20261218040000), applied (to_regprocedure(
--    'public.read_public_release(text,text,uuid)') is not null) and newest
--    (it is the ledger's highest version). recorded t, applied f, newest t:
--    go on. Both t: it is in place; stop. newest f: stop and remove nothing;
--    the release job refuses a pending migration dated at or before the
--    head as out of order. (b) Only while it is the newest:
--    SUPABASE_CLI_FORCE_PINNED=1 bun run supabase -- migration repair
--    --status reverted 20261218040000 --db-url "$DB" --yes, then see
--    recorded and applied both f. (c) Dispatch Release for that
--    environment: its db push applies this same file again, as a pending
--    migration newer than the head, and the catalog gates compare it with
--    the replay. The ledger row is removed by that repair alone, never in
--    the drops' transaction.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION public.read_public_release(p_host text, p_path text, p_release_id uuid)
RETURNS TABLE (body jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT r.body
    FROM public.admit_public_request(p_host, p_path) AS a
    JOIN public.site_releases AS r
      ON r.tenant_id = a.tenant_id
     AND r.id = a.release_id
   WHERE a.release_id = p_release_id;
$$;
ALTER FUNCTION public.read_public_release(text, text, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_public_release(text, text, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_public_release(text, text, uuid)
  TO anon, authenticated, service_role;

CREATE FUNCTION private.refuse_site_release_change()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'site_release_immutable'
    USING ERRCODE = '23514',
          DETAIL = 'A release is never changed: publish again to make a new release.';
END;
$$;
ALTER FUNCTION private.refuse_site_release_change() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.refuse_site_release_change()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER site_releases_immutable
  BEFORE UPDATE ON public.site_releases
  FOR EACH ROW EXECUTE FUNCTION private.refuse_site_release_change();

CREATE FUNCTION public.web_studio_site_live_host(p_tenant_id uuid, p_site_id uuid)
RETURNS TABLE (host text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT s.primary_domain
    FROM public.sites AS s
    JOIN public.site_domains AS d
      ON d.tenant_id = s.tenant_id
     AND d.site_id = s.id
     AND d.host = s.primary_domain
   WHERE s.tenant_id = p_tenant_id
     AND s.id = p_site_id
     AND p_tenant_id = authz.current_tenant_id()
     AND authz.assignment_holds('web_studio.edit')
     AND EXISTS (
       SELECT 1
         FROM public.admit_public_request(s.primary_domain, NULL) AS a
        WHERE a.tenant_id = s.tenant_id
     );
$$;
ALTER FUNCTION public.web_studio_site_live_host(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.web_studio_site_live_host(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.web_studio_site_live_host(uuid, uuid)
  TO authenticated;

DO $policy$
DECLARE
  v_rows bigint;
BEGIN
  UPDATE public.field_policies
     SET sensitivity_category = 'public',
         visible = surface IN ('mission_control', 'public')
   WHERE tenant_id IS NULL
     AND record_type = 'site_releases'
     AND field_key = 'body';
  SELECT pg_catalog.count(*)
    INTO v_rows
    FROM public.field_policies AS p
   WHERE p.tenant_id IS NULL
     AND p.record_type = 'site_releases'
     AND p.field_key = 'body'
     AND p.surface IN ('mission_control', 'donor', 'missionary', 'public', 'export')
     AND p.sensitivity_category = 'public'
     AND p.visible = (p.surface IN ('mission_control', 'public'))
     AND p.editable IS FALSE
     AND p.exportable IS FALSE;
  IF v_rows <> 5 THEN
    RAISE EXCEPTION 'release body field policy: % of 5 baseline rows are public as the manifest records', v_rows;
  END IF;
END
$policy$;

COMMIT;
SELECT pg_notify('pgrst', 'reload schema');
