-- WP7 piece 4e, part 2 (AL-2680): the Site's own name and menu on its public
-- pages, the organization's website address for a signed-in person, and the
-- page names give (one segment) and donate set free.
--
-- 1. public.read_public_site(p_host): for the home page that
--    public.admit_public_request answers for that name, that page's Site's
--    name and the Site's live English menu (the body of its live navigation
--    release). Any other name, an inactive Site, a suspended organization or
--    a Site whose home page is not live and servable reads nothing, name
--    included: the rule is admission's, called, not restated, and the Site
--    is the admitted release's, never one the caller names. The menu is NULL
--    unless private.site_release_servable holds for the navigation release
--    as for a listed page (a menu is on every page), so a worker who may not
--    be shown removes the menu, never the name. Read by the donor app's
--    public layout with the anonymous key, so it is on
--    docs/security/anon-definer-allowlist.json.
-- 2. public.organization_website_host(): for a signed-in person, the primary
--    name of the default Site of the organization the request acts in
--    (authz.current_tenant_id(): the membership row x-asym-assignment names,
--    or the caller's one live row in the x-asym-tenant organization; a
--    person of two organizations who names neither gets nothing), only while
--    admit_public_request(name, NULL) answers for that organization. Never
--    another organization's, never another Site's. authenticated alone may
--    call it.
-- 3. The field policy of sites.name: visible on the public surface (the
--    Site's name in its own header); and of sites.primary_domain: visible on
--    the donor surface (the website address in the donor portal). Categories,
--    editable and exportable do not change. The step updates the ten baseline
--    rows the chain seeded and stops if any is not as the manifest records it.
-- 4. private.normalize_site_page_path, replaced on top of
--    20261223050000_wp7_restriction_rescreen_linear.sql: give is a page name
--    as one segment (give/x stays refused) and donate is a page name;
--    missionaries, workers, funds, projects and care stay reserved. It is
--    the only function this migration replaces that an earlier migration
--    defines (20261202011100, 20261213020000 and 20261223050000 define it
--    too); admission, publication and the link parser
--    (private.extract_core_links_from_body) call it, so all three follow.
-- 5. A NOTICE counting the live page heads at /give or under /donate, which
--    admission now answers when servable, and those under /give/, which stay
--    refused. Neither is changed.
-- 6. A check, not a change: anon, and every role anon is a member of, holds
--    no privilege on the tables the two reads read.
--
-- Locks: CREATE FUNCTION and CREATE OR REPLACE FUNCTION (catalog only);
-- step 3 writes 10 rows of public.field_policies (ROW EXCLUSIVE). Both reads
-- are callable from the moment this migration commits, whatever
-- PUBLIC_RELEASES_ENABLED says; the reload after COMMIT makes the Data API
-- see them at once.
--
-- The way back (no rollback file ships), in this order:
-- 1. Deploy the donor and admin apps as they were before this piece, the
--    donor app with PUBLIC_RELEASES_ENABLED unset or false. The donor app
--    calls neither read; Web Studio refuses give and donate as Page names
--    again, as step 2's path rule does.
-- 2. By hand, in one transaction (BEGIN; SET LOCAL lock_timeout = '5s'; ...
--    COMMIT; then SELECT pg_notify('pgrst', 'reload schema');):
--   DROP FUNCTION public.organization_website_host();
--   DROP FUNCTION public.read_public_site(text);
--   UPDATE public.field_policies SET visible = (surface = 'mission_control')
--    WHERE tenant_id IS NULL AND record_type = 'sites'
--      AND field_key IN ('name', 'primary_domain');
--    then run the CREATE OR REPLACE FUNCTION private.normalize_site_page_path
--    statement of 20261223050000_wp7_restriction_rescreen_linear.sql as it
--    stands. A page published at /give or under /donate in between stays live
--    and is no longer admitted (step 5's NOTICE counted them).
--    The repository does not change: step 3 applies the file again.
--    The drops leave the ledger row: supabase_migrations.schema_migrations
--    still records 20261225020000. From here until step 3's dispatch,
--    releases and preview rebuilds of that environment stay paused: a
--    release would skip the recorded file and its catalog comparison with
--    the CI replay would stop it (scripts/release/release-database.mjs,
--    db push then the catalog gates).
-- 3. Apply it again as docs/ops/release-job.md, "Applying it again after a
--    rollback", does, once the cause is fixed: (a) read recorded (the ledger
--    holds 20261225020000), applied (to_regprocedure(
--    'public.read_public_site(text)') is not null) and newest (it is the
--    ledger's highest version). recorded t, applied f, newest t: go on. Both
--    t: it is in place; stop. newest f: stop and remove nothing; the release
--    job refuses a pending migration dated at or before the head as out of
--    order. (b) Only while it is the newest:
--    SUPABASE_CLI_FORCE_PINNED=1 bun run supabase -- migration repair
--    --status reverted 20261225020000 --db-url "$DB" --yes, then see
--    recorded and applied both f. (c) Dispatch Release for that
--    environment: its db push applies this same file again, as a pending
--    migration newer than the head, and the catalog gates compare it with
--    the replay. The ledger row is removed by that repair alone, never in
--    the drops' transaction.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION public.read_public_site(p_host text)
RETURNS TABLE (name text, navigation jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT s.name,
         (SELECT nav.body
            FROM public.site_release_heads AS h
            JOIN public.site_releases AS nav
              ON nav.tenant_id = h.tenant_id
             AND nav.id = h.release_id
           WHERE h.tenant_id = r.tenant_id
             AND h.site_id = r.site_id
             AND h.doc_kind = 'navigation'
             AND h.locale = 'en'
             AND h.status = 'live'
             AND nav.doc_kind = 'navigation'
             AND private.site_release_servable(
                   nav.tenant_id,
                   nav.referenced_worker_ids,
                   nav.referenced_fund_ids,
                   'listed'
                 ))
    FROM public.admit_public_request(p_host, '/') AS a
    JOIN public.site_releases AS r
      ON r.tenant_id = a.tenant_id
     AND r.id = a.release_id
    JOIN public.sites AS s
      ON s.tenant_id = r.tenant_id
     AND s.id = r.site_id;
$$;
ALTER FUNCTION public.read_public_site(text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_public_site(text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_public_site(text)
  TO anon, authenticated, service_role;

CREATE FUNCTION public.organization_website_host()
RETURNS TABLE (host text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT s.primary_domain
    FROM public.sites AS s
    JOIN public.site_domains AS d
      ON d.tenant_id = s.tenant_id
     AND d.site_id = s.id
     AND d.host = s.primary_domain
   WHERE s.tenant_id = authz.current_tenant_id()
     AND s.is_default
     AND EXISTS (
           SELECT 1
             FROM public.admit_public_request(s.primary_domain, NULL) AS a
            WHERE a.tenant_id = s.tenant_id
         );
$$;
ALTER FUNCTION public.organization_website_host() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.organization_website_host()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.organization_website_host()
  TO authenticated;

DO $policy$
DECLARE
  v_rows bigint;
BEGIN
  UPDATE public.field_policies
     SET visible = true
   WHERE tenant_id IS NULL
     AND record_type = 'sites'
     AND ((field_key = 'name' AND surface = 'public')
       OR (field_key = 'primary_domain' AND surface = 'donor'));
  SELECT pg_catalog.count(*)
    INTO v_rows
    FROM public.field_policies AS p
   WHERE p.tenant_id IS NULL
     AND p.record_type = 'sites'
     AND p.field_key IN ('name', 'primary_domain')
     AND p.surface IN ('mission_control', 'donor', 'missionary', 'public', 'export')
     AND p.sensitivity_category::text
         = CASE p.field_key WHEN 'name' THEN 'contact' ELSE 'internal' END
     AND p.visible = (
           p.surface = 'mission_control'
           OR (p.field_key = 'name' AND p.surface = 'public')
           OR (p.field_key = 'primary_domain' AND p.surface = 'donor')
         )
     AND p.editable IS FALSE
     AND p.exportable IS FALSE;
  IF v_rows <> 10 THEN
    RAISE EXCEPTION 'Site name and address field policy: % of 10 baseline rows are as the manifest records', v_rows;
  END IF;
END
$policy$;

CREATE OR REPLACE FUNCTION private.normalize_site_page_path(p_slug TEXT)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_segments TEXT[];
  v_seg TEXT;
  v_first TEXT;
BEGIN
  IF p_slug IS NULL
     OR p_slug IN ('', 'index')
     OR pg_catalog.octet_length(p_slug) > 200 THEN
    RETURN NULL;
  END IF;
  IF p_slug = 'home' THEN
    RETURN '/' COLLATE "C";
  END IF;
  IF pg_catalog.left(p_slug, 1) = '/' OR pg_catalog.right(p_slug, 1) = '/' THEN
    RETURN NULL;
  END IF;
  v_segments := pg_catalog.string_to_array(p_slug, '/');
  IF pg_catalog.cardinality(v_segments) < 1 OR pg_catalog.cardinality(v_segments) > 10 THEN
    RETURN NULL;
  END IF;
  FOREACH v_seg IN ARRAY v_segments LOOP
    IF v_seg IS NULL
       OR pg_catalog.char_length(v_seg) < 1
       OR pg_catalog.char_length(v_seg) > 80
       OR (v_seg COLLATE "C") !~ '^[a-z0-9]+(-[a-z0-9]+)*$' THEN
      RETURN NULL;
    END IF;
  END LOOP;
  v_first := v_segments[1];
  IF v_first = 'give' AND pg_catalog.cardinality(v_segments) > 1 THEN
    RETURN NULL;
  END IF;
  IF v_first = ANY (ARRAY[
       '_next', 'admin', 'api', 'auth', 'care', 'checkout', 'cookies',
       'donor-dashboard', 'forgot-password', 'funds', 'help', 'home',
       'invite', 'lang', 'login', 'maplibre', 'missionaries', 'missionary',
       'no-access', 'privacy', 'projects', 'register', 'sign', 'terms',
       'web-studio', 'workers'
     ]) THEN
    RETURN NULL;
  END IF;
  RETURN ('/' || p_slug) COLLATE "C";
END;
$$;

DO $count$
DECLARE
  v_freed bigint;
  v_refused bigint;
BEGIN
  SELECT pg_catalog.count(*) FILTER (
           WHERE h.path = '/give' OR pg_catalog.split_part(h.path, '/', 2) = 'donate'
         ),
         pg_catalog.count(*) FILTER (
           WHERE pg_catalog.split_part(h.path, '/', 2) = 'give' AND h.path <> '/give'
         )
    INTO v_freed, v_refused
    FROM public.site_release_heads AS h
   WHERE h.status = 'live'
     AND h.doc_kind = 'page';
  RAISE NOTICE '% live page heads at /give or under /donate are admitted from now on when servable; % under /give/ stay refused.', v_freed, v_refused;
END
$count$;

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
       'site_release_heads', 'site_releases', 'site_domains', 'sites', 'tenants',
       'missionaries', 'parties', 'funds'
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
    RAISE EXCEPTION 'AL-2680 4e part 2: anon reaches a table beneath the Site reads: %', v_held
      USING ERRCODE = '23514';
  END IF;
END
$beneath$;

COMMIT;
SELECT pg_notify('pgrst', 'reload schema');
