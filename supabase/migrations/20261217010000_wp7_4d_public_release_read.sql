-- WP7 piece 4d (AL-2680): the public page's one body read, and a release
-- body that never changes.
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
--
-- Locks: CREATE FUNCTION (catalog only); CREATE TRIGGER takes SHARE ROW
-- EXCLUSIVE on public.site_releases, which waits for running writes and
-- blocks publishes for the moment the trigger is added, within the 5s
-- lock_timeout.
-- The function is callable by anyone with the publishable key from the
-- moment this migration commits, whatever PUBLIC_RELEASES_ENABLED says; the
-- reload after COMMIT makes the Data API see it at once.
--
-- The way back (no rollback file ships), in this order:
-- 1. Deploy the donor app with PUBLIC_RELEASES_ENABLED unset or false and
--    see a page path on an organization's name answer 404 with no read.
-- 2. The drops, by hand, in one transaction (BEGIN; SET LOCAL lock_timeout
--    = '5s'; ... COMMIT; then SELECT pg_notify('pgrst', 'reload schema');):
--   DROP FUNCTION public.read_public_release(text, text, uuid);
--   DROP TRIGGER site_releases_immutable ON public.site_releases;
--   DROP FUNCTION private.refuse_site_release_change();
--    The drops leave the ledger row: supabase_migrations.schema_migrations
--    still records 20261217010000. From here until step 3's dispatch,
--    releases and preview rebuilds of that environment stay paused: a
--    release would skip the recorded file and its catalog comparison with
--    the CI replay would stop it (scripts/release/release-database.mjs,
--    db push then the catalog gates).
-- 3. Apply it again as docs/ops/release-job.md, "Applying it again after a
--    rollback", does, once the cause is fixed: (a) read recorded (the ledger
--    holds 20261217010000), applied (to_regprocedure(
--    'public.read_public_release(text,text,uuid)') is not null) and newest
--    (it is the ledger's highest version). recorded t, applied f, newest t:
--    go on. Both t: it is in place; stop. newest f: stop and remove nothing;
--    the release job refuses a pending migration dated at or before the
--    head as out of order. (b) Only while it is the newest:
--    SUPABASE_CLI_FORCE_PINNED=1 bun run supabase -- migration repair
--    --status reverted 20261217010000 --db-url "$DB" --yes, then see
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

COMMIT;
SELECT pg_notify('pgrst', 'reload schema');
