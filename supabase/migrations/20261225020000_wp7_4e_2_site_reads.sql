-- WP7 piece 4e, part 2 (AL-2680): the Site's own name and menu on its public
-- pages, the page names give (one segment) and donate set free, and every
-- live link to a home screened again by the home of the Site it names.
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
-- 2. The field policy of sites.name: visible on the public surface (the
--    Site's name in its own header). Its category, editable and exportable do
--    not change. The step checks the five baseline rows the chain seeded and
--    stops if any is not as the manifest records it.
-- 3. private.normalize_site_page_path, replaced on top of
--    20261223050000_wp7_restriction_rescreen_linear.sql: give is a page name
--    as one segment (give/x stays refused) and donate is a page name;
--    missionaries, workers, funds, projects and care stay reserved. It is
--    the only function this migration replaces that an earlier migration
--    defines (20261202011100, 20261213020000 and 20261223050000 define it
--    too); admission, publication and the link parser
--    (private.extract_core_links_from_body) call it, so all three follow.
-- 4. A NOTICE counting the live page heads at /give or under /donate, which
--    admission now answers when servable, and those under /give/, which stay
--    refused. Neither is changed.
-- 5. A check, not a change: anon, and every role anon is a member of, holds
--    no privilege on the tables the read reads.
-- 6. Links to a home, screened again. 20261223050000's one-time capture
--    screened a link to /index against the linking Site's own home, and a
--    home by its subject alone. Here every live page and menu whose link
--    names a home is checked against that home: the live English home of
--    the Site the link's host names (a name of the same organization), or of
--    the linking Site for a link with no host. A linker is withdrawn, as
--    20261223050000 withdraws one, when that home is live and admission's
--    release rule refuses it (private.site_release_servable on the home's
--    subject and stored references, at the home's own reach), and a listed
--    page or a menu also when the rule refuses that home at listed reach: a
--    listed linker never leads to a home only a link may reach, such as a
--    restricted worker's. A link-only page linking to an open link-only home
--    stays live, and a link to a name that serves no Site, to an outside
--    site or to a Core name is left alone. A NOTICE counts the linkers
--    withdrawn. A page that 20261223050000 withdrew although the home its
--    link names is open stays withdrawn: Web Studio shows it as withdrawn
--    automatically, and staff publish it again.
--
-- Locks: CREATE FUNCTION and CREATE OR REPLACE FUNCTION (catalog only);
-- step 2 writes one row of public.field_policies (ROW EXCLUSIVE). Step 6
-- takes SHARE on public.funds, public.missionaries and public.parties, so a
-- fund close, a worker change or a party change waits for this commit, and
-- EXCLUSIVE on public.site_release_heads, so publication waits and reads go
-- on; it updates the heads it withdraws. The read is callable from the
-- moment this migration commits, whatever PUBLIC_RELEASES_ENABLED says; the
-- reload after COMMIT makes the Data API see it at once.
--
-- The way back (no rollback file ships), in this order:
-- 1. Deploy the donor and admin apps as they were before this piece, the
--    donor app with PUBLIC_RELEASES_ENABLED unset or false. The donor app
--    never calls the read; Web Studio refuses give and donate as Page names
--    again, as step 2's path rule does.
-- 2. By hand, in one transaction (BEGIN; SET LOCAL lock_timeout = '5s'; ...
--    COMMIT; then SELECT pg_notify('pgrst', 'reload schema');):
--   DROP FUNCTION public.read_public_site(text);
--   UPDATE public.field_policies SET visible = (surface = 'mission_control')
--    WHERE tenant_id IS NULL AND record_type = 'sites'
--      AND field_key = 'name';
--    then run the CREATE OR REPLACE FUNCTION private.normalize_site_page_path
--    statement of 20261223050000_wp7_restriction_rescreen_linear.sql as it
--    stands. A page published at /give or under /donate in between stays live
--    and is no longer admitted (step 4's NOTICE counted them). A page or menu
--    step 6 withdrew stays withdrawn; staff publish it again.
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

DO $policy$
DECLARE
  v_rows bigint;
BEGIN
  UPDATE public.field_policies
     SET visible = true
   WHERE tenant_id IS NULL
     AND record_type = 'sites'
     AND field_key = 'name'
     AND surface = 'public';
  SELECT pg_catalog.count(*)
    INTO v_rows
    FROM public.field_policies AS p
   WHERE p.tenant_id IS NULL
     AND p.record_type = 'sites'
     AND p.field_key = 'name'
     AND p.surface IN ('mission_control', 'donor', 'missionary', 'public', 'export')
     AND p.sensitivity_category::text = 'contact'
     AND p.visible = (p.surface IN ('mission_control', 'public'))
     AND p.editable IS FALSE
     AND p.exportable IS FALSE;
  IF v_rows <> 5 THEN
    RAISE EXCEPTION 'Site name field policy: % of 5 baseline rows are as the manifest records', v_rows;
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
    RAISE EXCEPTION 'AL-2680 4e part 2: anon reaches a table beneath the Site read: %', v_held
      USING ERRCODE = '23514';
  END IF;
END
$beneath$;

LOCK TABLE public.funds, public.missionaries, public.parties IN SHARE MODE;
LOCK TABLE public.site_release_heads IN EXCLUSIVE MODE;

CREATE FUNCTION pg_temp.wp7_4e_2_link_host(p_href text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v_href text := p_href;
  v_cut integer;
  v_scheme text;
  v_after text;
  v_authority text;
BEGIN
  v_href := pg_catalog.regexp_replace(v_href, E'[\\t\\n\\r]+', '', 'g');
  v_href := pg_catalog.regexp_replace(v_href, E'^[\\u0001-\\u0020]+|[\\u0001-\\u0020]+$', '', 'g');
  v_cut := pg_catalog.char_length(pg_catalog.substring(v_href, '^[^?#]*'));
  v_href := pg_catalog.replace(pg_catalog.left(v_href, v_cut), E'\\', '/')
    || pg_catalog.substr(v_href, v_cut + 1);
  v_scheme := pg_catalog.lower(pg_catalog.substring(v_href COLLATE "C", '^([A-Za-z][A-Za-z0-9+.-]*):'));
  IF v_scheme IS NOT NULL THEN
    v_after := pg_catalog.substr(v_href, pg_catalog.char_length(v_scheme) + 2);
    IF v_scheme = 'https' AND pg_catalog.left(v_after, 2) <> '//' THEN
      RETURN NULL;
    ELSIF v_scheme IN ('http', 'https') THEN
      v_authority := pg_catalog.ltrim(v_after, '/');
    ELSE
      RETURN NULL;
    END IF;
  ELSIF pg_catalog.left(v_href, 2) = '//' THEN
    v_authority := pg_catalog.ltrim(v_href, '/');
  ELSE
    RETURN NULL;
  END IF;
  RETURN pg_catalog.lower(
    pg_catalog.regexp_replace(
      pg_catalog.btrim(pg_catalog.substring(v_authority, '^[^/?#]*')) COLLATE "C",
      '\.?(:[0-9]+)?$',
      ''
    )
  );
END;
$$;

DO $home_links$
DECLARE
  v_withdrawn bigint;
BEGIN
  WITH homes AS MATERIALIZED (
    SELECT h.tenant_id, h.site_id, h.id AS head_id,
           private.site_release_servable(
             r.tenant_id,
             r.referenced_worker_ids || r.ministry_assignment_id,
             r.referenced_fund_ids || r.fund_id,
             r.reach
           ) AS open_home,
           private.site_release_servable(
             r.tenant_id,
             r.referenced_worker_ids || r.ministry_assignment_id,
             r.referenced_fund_ids || r.fund_id,
             'listed'
           ) AS open_listed
      FROM public.site_release_heads AS h
      JOIN public.site_releases AS r
        ON r.tenant_id = h.tenant_id
       AND r.id = h.release_id
     WHERE h.doc_kind = 'page'
       AND h.locale = 'en'
       AND h.status = 'live'
       AND h.path = '/'
  ),
  links AS MATERIALIZED (
    SELECT h.tenant_id, h.id AS head_id, h.release_id, h.site_id, link.href,
           pg_temp.wp7_4e_2_link_host(link.href) AS host,
           CASE WHEN h.doc_kind = 'navigation' THEN 'listed' ELSE r.reach END AS linker_reach
      FROM public.site_release_heads AS h
      JOIN public.site_releases AS r
        ON r.tenant_id = h.tenant_id
       AND r.id = h.release_id
     CROSS JOIN LATERAL (
       SELECT v.value #>> '{}' AS href
         FROM pg_catalog.jsonb_path_query(r.body,
           'strict $.** ? (@.type() == "object").keyvalue() ? (@.key == "primaryCtaHref" || @.key == "buttonHref" || @.key == "href" || @.key == "url").value') AS v(value)
        WHERE pg_catalog.jsonb_typeof(v.value) = 'string'
     ) AS link
     WHERE h.status = 'live'
  ),
  home_links AS (
    SELECT l.tenant_id, l.head_id, l.release_id, l.linker_reach,
           CASE
             WHEN l.host IS NULL THEN l.site_id
             ELSE (
               SELECT d.site_id
                 FROM public.site_domains AS d
                WHERE d.tenant_id = l.tenant_id
                  AND d.host = l.host
                  AND d.site_id IS NOT NULL
             )
           END AS target_site
      FROM links AS l
     CROSS JOIN LATERAL private.extract_core_links_from_body(
       l.tenant_id, pg_catalog.jsonb_build_object('href', l.href)) AS parsed
     WHERE '/' = ANY (parsed.page_paths)
  ),
  refused AS (
    SELECT DISTINCT hl.tenant_id, hl.head_id, hl.release_id
      FROM home_links AS hl
      JOIN homes AS home
        ON home.tenant_id = hl.tenant_id
       AND home.site_id = hl.target_site
     WHERE (NOT home.open_home
            OR (hl.linker_reach = 'listed' AND NOT home.open_listed))
       AND home.head_id <> hl.head_id
  )
  UPDATE public.site_release_heads AS h
     SET status = 'withdrawn', release_id = NULL, path = NULL,
         withdrawal_cause = 'worker_restriction', head_revision = h.head_revision + 1,
         updated_at = pg_catalog.now()
    FROM refused AS f
   WHERE h.status = 'live'
     AND h.tenant_id = f.tenant_id
     AND h.id = f.head_id
     AND h.release_id = f.release_id;
  GET DIAGNOSTICS v_withdrawn = ROW_COUNT;
  RAISE NOTICE '% live pages and menus linking to a home that admission refuses, or that a listed page or menu may not lead to, are withdrawn.', v_withdrawn;
END
$home_links$;

DROP FUNCTION pg_temp.wp7_4e_2_link_host(text);

COMMIT;
SELECT pg_notify('pgrst', 'reload schema');
