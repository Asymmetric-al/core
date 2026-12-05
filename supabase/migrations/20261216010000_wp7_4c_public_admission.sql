-- WP7 piece 4c (AL-2680): one admission read per public request on an
-- organization's name.
--
-- 1. private.site_release_servable: the servable-subject rule, as a STABLE
--    predicate that takes no lock and raises nothing. It answers true exactly
--    when private.check_publish_worker_safety would not refuse the same
--    workers, funds and reach: every fund is the organization's and not the
--    fee fund; of a fund's state only an organization fund's closing or
--    hiding is read (a closed or hidden project or worker fund does not
--    refuse, as the publish check, 20261203020000, does not); every worker
--    (named, and each fund's) is the organization's and has a party; and no
--    party is do-not-publish, unreviewed or, for a listed page, restricted or
--    high risk. A real-database test compares the two over a matrix and fails when
--    they differ. No client role may execute it.
-- 2. public.admit_public_request(p_host, p_path): the donor proxy's one read.
--    The name, normalised as public.resolve_verified_host normalises it, must
--    be active and serve the website; its organization and its Site must be
--    active. With no path it answers the organization, no release and no
--    listing (status alone, for the donor app's own routes). With a path it
--    answers the organization, the release of the live page head at that
--    path of that Site, in English, and whether that release is listed
--    (its reach is 'listed'), when the path is a page path the publish
--    commands would accept and the release's subject is servable. Anything
--    else is no row. The organization and the Site come from the name alone.
--    It returns no Site, generation, status or name. The donor proxy reads it
--    with the anonymous key, so it is on docs/security/anon-definer-allowlist
--    .json; anon holds no grant on the tables beneath it.
-- 3. private.normalize_site_page_path also reserves care, funds, projects
--    and workers, the first segments both link parsers never read as a page,
--    and donate, give and missionaries, which TypeScript reserves for now
--    (TRANSIENT_PUBLIC_PAGE_SEGMENTS), each at any depth: the list now holds
--    exactly the names TypeScript reserves. A publish refuses a page there as
--    it refuses one under any other reserved name, and admission (2.) never
--    admits one. Live page heads already under those seven names are counted
--    in a NOTICE and left in place: a migration that stopped on them would
--    stop a release half way, and staff can withdraw them. The count query is
--    in the step.
-- 4. The field policy records what admission (2.) returns: site_releases.id
--    (the release ID), site_release_heads.release_id and site_releases.reach
--    (listed derives from it) become category public, visible on Mission
--    Control and the public surface, never editable or exportable, as
--    docs/security/field-policies/manifest.json records them. The first two
--    are reviewed exceptions over the internal floor of id and release_id
--    (HOST_PROJECTION_FLOORS in scripts/verify/field-policy-census.mjs);
--    reach is the only column of its name. Table grants do not change. The
--    step updates the fifteen baseline rows and stops if any is not as the
--    manifest records it.
--
-- Locks: CREATE FUNCTION and CREATE OR REPLACE FUNCTION; the field-policy
-- step updates fifteen rows of public.field_policies (ROW EXCLUSIVE); the
-- count reads public.site_release_heads once (ACCESS SHARE).
-- The function is callable by anyone with the publishable key from the
-- moment this migration commits, whatever PUBLIC_RELEASES_ENABLED says; the
-- reload after COMMIT makes the Data API see it at once.
--
-- The way back (no rollback file ships), in this order:
-- 1. Deploy the donor app with PUBLIC_RELEASES_ENABLED unset or false and
--    see it answer on an organization's name: a page and /privacy answer as
--    before, by the verified-name lookup, with no admission read.
-- 2. The drops, by hand, in one transaction (BEGIN; SET LOCAL lock_timeout
--    = '5s'; ... COMMIT; then SELECT pg_notify('pgrst', 'reload schema');):
--   DROP FUNCTION public.admit_public_request(text, text);
--   DROP FUNCTION private.site_release_servable(uuid, uuid[], uuid[], text);
--    re-create private.normalize_site_page_path(TEXT) as
--    20261202011100_wp7_3_publish_commands.sql defines it, with CREATE OR
--    REPLACE FUNCTION and its grants as that file restates them; and
--      UPDATE public.field_policies
--         SET sensitivity_category = 'internal',
--             visible = (surface = 'mission_control')
--       WHERE tenant_id IS NULL
--         AND (record_type, field_key) IN (('site_releases', 'id'),
--             ('site_releases', 'reach'), ('site_release_heads', 'release_id'));
--    The repository does not change: step 3 sets those rows again.
--    The drops leave the ledger row: supabase_migrations.schema_migrations
--    still records 20261216010000. From here until step 3's dispatch,
--    releases and preview rebuilds of that environment stay paused: a
--    release would skip the recorded file and its catalog comparison with
--    the CI replay would stop it (scripts/release/release-database.mjs,
--    db push then the catalog gates).
-- 3. Apply it again as docs/ops/release-job.md, "Applying it again after a
--    rollback", does, once the cause is fixed: (a) read recorded (the ledger
--    holds 20261216010000), applied (to_regprocedure(
--    'public.admit_public_request(text,text)') is not null) and newest (it
--    is the ledger's highest version). recorded t, applied f, newest t: go
--    on. Both t: it is in place; stop. newest f: stop and remove nothing;
--    the release job refuses a pending migration dated at or before the
--    head as out of order. (b) Only while it is the newest:
--    SUPABASE_CLI_FORCE_PINNED=1 bun run supabase -- migration repair
--    --status reverted 20261216010000 --db-url "$DB" --yes, then see
--    recorded and applied both f. (c) Dispatch Release for that
--    environment: its db push applies this same file again, as a pending
--    migration newer than the head, and the catalog gates compare it with
--    the replay. The ledger row is removed by that repair alone, never in
--    the drops' transaction, and the file is applied again forward as it
--    is; this is the path the release job's checks accept.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.site_release_servable(
  p_tenant_id uuid,
  p_worker_ids uuid[],
  p_fund_ids uuid[],
  p_reach text
)
RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  WITH named_funds AS (
    SELECT DISTINCT u.fund_id
      FROM pg_catalog.unnest(COALESCE(p_fund_ids, '{}'::uuid[])) AS u(fund_id)
     WHERE u.fund_id IS NOT NULL
  ),
  found_funds AS (
    SELECT f.id, f.missionary_id, f.fund_kind, f.is_active, f.public_visibility
      FROM public.funds AS f
     WHERE f.tenant_id = p_tenant_id
       AND f.id IN (SELECT n.fund_id FROM named_funds AS n)
       AND f.system_purpose IS NULL
  ),
  named_workers AS (
    SELECT DISTINCT w.worker_id
      FROM (
        SELECT u.worker_id
          FROM pg_catalog.unnest(COALESCE(p_worker_ids, '{}'::uuid[])) AS u(worker_id)
        UNION ALL
        SELECT ff.missionary_id FROM found_funds AS ff
      ) AS w
     WHERE w.worker_id IS NOT NULL
  ),
  found_workers AS (
    SELECT m.id, m.party_id
      FROM public.missionaries AS m
     WHERE m.tenant_id = p_tenant_id
       AND m.id IN (SELECT n.worker_id FROM named_workers AS n)
  )
  SELECT (SELECT pg_catalog.count(*) FROM found_funds)
           = (SELECT pg_catalog.count(*) FROM named_funds)
     AND NOT EXISTS (
           SELECT 1
             FROM found_funds AS ff
            WHERE ff.fund_kind = 'organization'
              AND (ff.is_active IS NOT TRUE OR ff.public_visibility = 'hidden')
         )
     AND (SELECT pg_catalog.count(*) FROM found_workers)
           = (SELECT pg_catalog.count(*) FROM named_workers)
     AND NOT EXISTS (SELECT 1 FROM found_workers AS fw WHERE fw.party_id IS NULL)
     AND NOT EXISTS (
           SELECT 1
             FROM public.parties AS p
            WHERE p.tenant_id = p_tenant_id
              AND p.id IN (SELECT fw.party_id FROM found_workers AS fw)
              AND (
                p.do_not_publish IS TRUE
                OR p.security_level_source = 'unreviewed_default'
                OR (p_reach = 'listed' AND p.security_level IN ('restricted', 'high_risk'))
              )
         );
$$;
ALTER FUNCTION private.site_release_servable(uuid, uuid[], uuid[], text) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.site_release_servable(uuid, uuid[], uuid[], text)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION public.admit_public_request(p_host text, p_path text)
RETURNS TABLE (tenant_id uuid, release_id uuid, listed boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH admitted_name AS (
    SELECT d.tenant_id, d.site_id
      FROM public.site_domains AS d
      JOIN public.tenants AS t ON t.id = d.tenant_id AND t.status = 'active'
      JOIN public.sites AS s
        ON s.tenant_id = d.tenant_id AND s.id = d.site_id AND s.status = 'active'
     WHERE d.host = CASE
             WHEN pg_catalog.octet_length(p_host) <= 300
             THEN pg_catalog.lower(pg_catalog.regexp_replace(p_host COLLATE "C", '\.?(:[0-9]+)?$', ''))
           END
       AND d.state = 'active'
       AND 'website' = ANY (d.surfaces)
  )
  SELECT n.tenant_id, NULL::uuid, NULL::boolean
    FROM admitted_name AS n
   WHERE p_path IS NULL
  UNION ALL
  SELECT n.tenant_id, h.release_id, r.reach = 'listed'
    FROM admitted_name AS n
    JOIN public.site_release_heads AS h
      ON h.tenant_id = n.tenant_id
     AND h.site_id = n.site_id
     AND h.doc_kind = 'page'
     AND h.locale = 'en'
     AND h.status = 'live'
     AND h.path = (p_path COLLATE "C")
    JOIN public.site_releases AS r
      ON r.tenant_id = h.tenant_id
     AND r.id = h.release_id
   WHERE pg_catalog.left(p_path, 1) = '/'
     AND private.normalize_site_page_path(
           CASE WHEN p_path = '/' THEN 'home' ELSE pg_catalog.substr(p_path, 2) END
         ) = (p_path COLLATE "C")
     AND private.site_release_servable(
           r.tenant_id,
           r.referenced_worker_ids || r.ministry_assignment_id,
           r.referenced_fund_ids || r.fund_id,
           r.reach
         );
$$;
ALTER FUNCTION public.admit_public_request(text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.admit_public_request(text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admit_public_request(text, text)
  TO anon, authenticated, service_role;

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
     OR p_slug = ''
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
  IF v_first = ANY (ARRAY[
       '_next', 'admin', 'api', 'auth', 'care', 'checkout', 'cookies',
       'donate', 'donor-dashboard', 'forgot-password', 'funds', 'give',
       'help', 'home', 'invite', 'lang', 'login', 'maplibre', 'missionaries',
       'missionary', 'no-access', 'privacy', 'projects', 'register', 'sign',
       'terms', 'web-studio', 'workers'
     ]) THEN
    RETURN NULL;
  END IF;
  RETURN ('/' || p_slug) COLLATE "C";
END;
$$;
ALTER FUNCTION private.normalize_site_page_path(TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.normalize_site_page_path(TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.normalize_site_page_path(TEXT) TO tenant_guard;

DO $policy$
DECLARE
  v_rows bigint;
BEGIN
  UPDATE public.field_policies
     SET sensitivity_category = 'public',
         visible = surface IN ('mission_control', 'public')
   WHERE tenant_id IS NULL
     AND (record_type, field_key) IN (
           ('site_releases', 'id'),
           ('site_releases', 'reach'),
           ('site_release_heads', 'release_id')
         );
  SELECT pg_catalog.count(*)
    INTO v_rows
    FROM public.field_policies AS p
   WHERE p.tenant_id IS NULL
     AND (p.record_type, p.field_key) IN (
           ('site_releases', 'id'),
           ('site_releases', 'reach'),
           ('site_release_heads', 'release_id')
         )
     AND p.surface IN ('mission_control', 'donor', 'missionary', 'public', 'export')
     AND p.sensitivity_category = 'public'
     AND p.visible = (p.surface IN ('mission_control', 'public'))
     AND p.editable IS FALSE
     AND p.exportable IS FALSE;
  IF v_rows <> 15 THEN
    RAISE EXCEPTION 'admission field policies: % of 15 baseline rows are public as the manifest records', v_rows;
  END IF;
END
$policy$;

DO $count$
DECLARE
  v_heads bigint;
BEGIN
  SELECT pg_catalog.count(*)
    INTO v_heads
    FROM public.site_release_heads AS h
   WHERE h.status = 'live'
     AND h.doc_kind = 'page'
     AND pg_catalog.split_part(h.path, '/', 2)
         IN ('care', 'donate', 'funds', 'give', 'missionaries', 'projects', 'workers');
  RAISE NOTICE '% live page heads sit under care, donate, funds, give, missionaries, projects or workers: left in place, never admitted.', v_heads;
END
$count$;

COMMIT;
SELECT pg_notify('pgrst', 'reload schema');
