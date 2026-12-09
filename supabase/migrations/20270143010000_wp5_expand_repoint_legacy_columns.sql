-- WP5-Expand: repoint every live reader and writer off the legacy login columns (AL-2678).
-- Expand-only. Release 12 drops profiles.role, profiles.tenant_id, donors.profile_id
-- and missionaries.profile_id; after this migration no live function, trigger or
-- trigger column list reads or writes them, so that drop needs no CASCADE. A
-- worker's or donor's login is its account link (account_links, unique per
-- organization and login) to the Party, never a copy on the row, and a
-- worker row answers for a login only while it is its Party's sole link:
--   * public.handle_new_user writes identity and display columns only.
--   * private.assignment_for_profile and tenant_guard.own_ministry resolve a
--     login's worker through its sole account link;
--     private.derive_ministry_assignment_id swallows only
--     insufficient_privilege and undefined_object.
--   * private.rederive_ministry_assignment_children re-keys children when a
--     worker row changes tenant or Party and, through the new trigger
--     wp5_assignment_children_account_links, when an account link is written;
--     missionaries_withdraw_site_releases fires on party_id alone.
--   * authenticated may read missionaries.party_id, the key the staff readers
--     public.crm_missionary_labels and public.crm_relationships_page follow to
--     a worker's account link; row security still decides the rows.
--   * 26 more functions drop their profile_id branches; account links were
--     already the first authority in each. WP8b's catch-up did not link every
--     legacy login: it skipped deleted logins and unconfirmed emails, logins
--     that name two Parties in one organization, logins and Parties that
--     already had a link, and Parties that two logins name. The preflight
--     below therefore stops this migration, whole and before any function
--     changes, while a donor or worker row names a login in profile_id with no
--     account link from that login to the row's Party, or while a worker's
--     Party holds more than one account link; no such row exists when the
--     functions change.
--     private.accept_worker_invitation no longer copies the login onto the
--     worker row; the rollback copies sole links back.
-- No function is added or dropped, and CREATE OR REPLACE keeps every owner and
-- grant. The four tenant_guard-owned commands are replaced as their owner.
-- Wave 2A's 15 retired service_role-only functions and the GraphQL-only
-- public.atomic_update_missionary_with_audit still name the columns; the
-- Release 12 contract drops them with the columns.
--
-- Check begins
-- SELECT
--   (SELECT count(*) FROM pg_catalog.pg_trigger AS t
--      JOIN pg_catalog.pg_attribute AS a
--        ON a.attrelid = t.tgrelid AND a.attnum = ANY (t.tgattr::int2[])
--     WHERE t.tgrelid = 'public.missionaries'::regclass
--       AND a.attname = 'profile_id') AS trigger_columns_on_worker_login,
--   (SELECT count(*) FROM pg_catalog.pg_trigger
--     WHERE tgrelid = 'public.account_links'::regclass
--       AND tgname = 'wp5_assignment_children_account_links') AS account_link_rederive,
--   pg_catalog.pg_get_functiondef('public.handle_new_user()'::regprocedure)
--     !~ '\m(role|tenant_id)\M' AS handle_new_user_identity_only;
-- Check ends
--
-- Down: no executable rollback file is kept. Until real data is loaded, the rollback is a
-- revert: first copy each Party's sole account-linked login back onto a worker row that has
-- none (workers who accepted an invitation after this migration), then restore the 31
-- previous function definitions and the three missionaries triggers from the migrations that
-- last defined them, drop the trigger wp5_assignment_children_account_links and revoke the
-- party_id read from authenticated. The script that does this, proved against a local replay
-- (31 of 31 definitions restored), is in this branch's history at commit 67d2e587e. After
-- real data is loaded: forward only.

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $$
-- preflight: wp5-expand legacy logins
DECLARE
  unlinked_donor_rows bigint;
  unlinked_worker_rows bigint;
  shared_worker_parties bigint;
BEGIN
  SELECT pg_catalog.count(*) INTO unlinked_donor_rows
    FROM public.donors AS d
   WHERE d.profile_id IS NOT NULL
     AND NOT EXISTS (
       SELECT 1
         FROM public.account_links AS al
        WHERE al.tenant_id = d.tenant_id
          AND al.user_id = d.profile_id
          AND al.party_id = d.party_id
     );

  SELECT pg_catalog.count(*) INTO unlinked_worker_rows
    FROM public.missionaries AS m
   WHERE m.profile_id IS NOT NULL
     AND NOT EXISTS (
       SELECT 1
         FROM public.account_links AS al
        WHERE al.tenant_id = m.tenant_id
          AND al.user_id = m.profile_id
          AND al.party_id = m.party_id
     );

  SELECT pg_catalog.count(*) INTO shared_worker_parties
    FROM public.missionaries AS m
   WHERE (SELECT pg_catalog.count(*)
            FROM public.account_links AS al
           WHERE al.tenant_id = m.tenant_id
             AND al.party_id = m.party_id) > 1;

  IF unlinked_donor_rows > 0 OR unlinked_worker_rows > 0 OR shared_worker_parties > 0 THEN
    RAISE EXCEPTION 'WP5-Expand legacy login preflight failed: % donor rows and % worker rows name a login in profile_id with no account link from that login to their Party, and % worker rows sit on a Party that more than one login links; nothing was changed; run the census in docs/security/identity-person-anchor.md (WP5-Expand legacy login census) and resolve each row before this migration',
      unlinked_donor_rows, unlinked_worker_rows, shared_worker_parties
      USING ERRCODE = '55000';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION private.assignment_for_profile(p_tenant_id uuid, p_profile_id uuid)
 RETURNS uuid
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT CASE WHEN pg_catalog.count(*) = 1 THEN (pg_catalog.array_agg(m.id))[1] END
    FROM public.account_links AS al
    JOIN public.missionaries AS m
      ON m.tenant_id = al.tenant_id
     AND m.party_id = al.party_id
   WHERE al.tenant_id = p_tenant_id
     AND al.user_id = p_profile_id
     AND NOT EXISTS (
       SELECT 1
         FROM public.account_links AS other
        WHERE other.tenant_id = al.tenant_id
          AND other.party_id = al.party_id
          AND other.user_id <> al.user_id
     );
$function$;

CREATE OR REPLACE FUNCTION private.derive_ministry_assignment_id()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF NEW.tenant_id IS NULL OR NEW.missionary_id IS NULL THEN
    NEW.ministry_assignment_id := NULL;
    RETURN NEW;
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('ministry_assignment_key'),
    pg_catalog.hashtext(NEW.tenant_id::text || ':' || NEW.missionary_id::text)
  );
  BEGIN
    NEW.ministry_assignment_id := private.assignment_for_profile(NEW.tenant_id, NEW.missionary_id);
  EXCEPTION
    WHEN insufficient_privilege OR undefined_object THEN
      NEW.ministry_assignment_id := NULL;
  END;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION private.rederive_ministry_assignment_children()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_tenants uuid[] := ARRAY[]::uuid[];
  v_logins uuid[] := ARRAY[]::uuid[];
  v_id_tenants uuid[] := ARRAY[]::uuid[];
  v_ids uuid[] := ARRAY[]::uuid[];
  v_key integer;
  v_pair record;
BEGIN
  IF TG_TABLE_NAME = 'missionaries' THEN
    IF TG_OP IN ('UPDATE', 'DELETE') THEN
      v_id_tenants := v_id_tenants || OLD.tenant_id;
      v_ids := v_ids || OLD.id;
      SELECT v_tenants || COALESCE(pg_catalog.array_agg(al.tenant_id), ARRAY[]::uuid[]),
             v_logins || COALESCE(pg_catalog.array_agg(al.user_id), ARRAY[]::uuid[])
        INTO v_tenants, v_logins
        FROM public.account_links AS al
       WHERE al.tenant_id = OLD.tenant_id
         AND al.party_id = OLD.party_id;
    END IF;
    IF TG_OP IN ('INSERT', 'UPDATE') THEN
      v_id_tenants := v_id_tenants || NEW.tenant_id;
      v_ids := v_ids || NEW.id;
      SELECT v_tenants || COALESCE(pg_catalog.array_agg(al.tenant_id), ARRAY[]::uuid[]),
             v_logins || COALESCE(pg_catalog.array_agg(al.user_id), ARRAY[]::uuid[])
        INTO v_tenants, v_logins
        FROM public.account_links AS al
       WHERE al.tenant_id = NEW.tenant_id
         AND al.party_id = NEW.party_id;
    END IF;
  ELSE
    IF TG_OP IN ('UPDATE', 'DELETE') THEN
      v_tenants := v_tenants || OLD.tenant_id;
      v_logins := v_logins || OLD.user_id;
      SELECT v_tenants || COALESCE(pg_catalog.array_agg(al.tenant_id), ARRAY[]::uuid[]),
             v_logins || COALESCE(pg_catalog.array_agg(al.user_id), ARRAY[]::uuid[])
        INTO v_tenants, v_logins
        FROM public.account_links AS al
       WHERE al.tenant_id = OLD.tenant_id
         AND al.party_id = OLD.party_id;
      SELECT v_id_tenants || COALESCE(pg_catalog.array_agg(m.tenant_id), ARRAY[]::uuid[]),
             v_ids || COALESCE(pg_catalog.array_agg(m.id), ARRAY[]::uuid[])
        INTO v_id_tenants, v_ids
        FROM public.missionaries AS m
       WHERE m.tenant_id = OLD.tenant_id
         AND m.party_id = OLD.party_id;
    END IF;
    IF TG_OP IN ('INSERT', 'UPDATE') THEN
      v_tenants := v_tenants || NEW.tenant_id;
      v_logins := v_logins || NEW.user_id;
      SELECT v_tenants || COALESCE(pg_catalog.array_agg(al.tenant_id), ARRAY[]::uuid[]),
             v_logins || COALESCE(pg_catalog.array_agg(al.user_id), ARRAY[]::uuid[])
        INTO v_tenants, v_logins
        FROM public.account_links AS al
       WHERE al.tenant_id = NEW.tenant_id
         AND al.party_id = NEW.party_id;
      SELECT v_id_tenants || COALESCE(pg_catalog.array_agg(m.tenant_id), ARRAY[]::uuid[]),
             v_ids || COALESCE(pg_catalog.array_agg(m.id), ARRAY[]::uuid[])
        INTO v_id_tenants, v_ids
        FROM public.missionaries AS m
       WHERE m.tenant_id = NEW.tenant_id
         AND m.party_id = NEW.party_id;
    END IF;
  END IF;
  FOR v_key IN
    SELECT DISTINCT pg_catalog.hashtext(k.tenant_id::text || ':' || k.login::text)
      FROM ROWS FROM (pg_catalog.unnest(v_tenants), pg_catalog.unnest(v_logins)) AS k (tenant_id, login)
     WHERE k.tenant_id IS NOT NULL AND k.login IS NOT NULL
     ORDER BY 1
  LOOP
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('ministry_assignment_key'), v_key);
  END LOOP;
  FOR v_pair IN
    SELECT DISTINCT k.tenant_id, k.login
      FROM ROWS FROM (pg_catalog.unnest(v_tenants), pg_catalog.unnest(v_logins)) AS k (tenant_id, login)
     WHERE k.tenant_id IS NOT NULL AND k.login IS NOT NULL
  LOOP
    UPDATE public.donors AS c
       SET ministry_assignment_id = private.assignment_for_profile(c.tenant_id, c.missionary_id)
     WHERE c.tenant_id = v_pair.tenant_id
       AND c.missionary_id = v_pair.login
       AND c.ministry_assignment_id IS DISTINCT FROM private.assignment_for_profile(c.tenant_id, c.missionary_id);
    UPDATE public.posts AS c
       SET ministry_assignment_id = private.assignment_for_profile(c.tenant_id, c.missionary_id)
     WHERE c.tenant_id = v_pair.tenant_id
       AND c.missionary_id = v_pair.login
       AND c.ministry_assignment_id IS DISTINCT FROM private.assignment_for_profile(c.tenant_id, c.missionary_id);
    UPDATE public.follows AS c
       SET ministry_assignment_id = private.assignment_for_profile(c.tenant_id, c.missionary_id)
     WHERE c.tenant_id = v_pair.tenant_id
       AND c.missionary_id = v_pair.login
       AND c.ministry_assignment_id IS DISTINCT FROM private.assignment_for_profile(c.tenant_id, c.missionary_id);
    UPDATE public.follower_requests AS c
       SET ministry_assignment_id = private.assignment_for_profile(c.tenant_id, c.missionary_id)
     WHERE c.tenant_id = v_pair.tenant_id
       AND c.missionary_id = v_pair.login
       AND c.ministry_assignment_id IS DISTINCT FROM private.assignment_for_profile(c.tenant_id, c.missionary_id);
    UPDATE public.missionary_tasks AS c
       SET ministry_assignment_id = private.assignment_for_profile(c.tenant_id, c.missionary_id)
     WHERE c.tenant_id = v_pair.tenant_id
       AND c.missionary_id = v_pair.login
       AND c.ministry_assignment_id IS DISTINCT FROM private.assignment_for_profile(c.tenant_id, c.missionary_id);
  END LOOP;
  FOR v_pair IN
    SELECT DISTINCT k.tenant_id, k.id
      FROM ROWS FROM (pg_catalog.unnest(v_id_tenants), pg_catalog.unnest(v_ids)) AS k (tenant_id, id)
     WHERE k.tenant_id IS NOT NULL AND k.id IS NOT NULL
  LOOP
    UPDATE public.donors AS c
       SET ministry_assignment_id = private.assignment_for_profile(c.tenant_id, c.missionary_id)
     WHERE c.tenant_id = v_pair.tenant_id
       AND c.ministry_assignment_id = v_pair.id
       AND c.ministry_assignment_id IS DISTINCT FROM private.assignment_for_profile(c.tenant_id, c.missionary_id);
    UPDATE public.posts AS c
       SET ministry_assignment_id = private.assignment_for_profile(c.tenant_id, c.missionary_id)
     WHERE c.tenant_id = v_pair.tenant_id
       AND c.ministry_assignment_id = v_pair.id
       AND c.ministry_assignment_id IS DISTINCT FROM private.assignment_for_profile(c.tenant_id, c.missionary_id);
    UPDATE public.follows AS c
       SET ministry_assignment_id = private.assignment_for_profile(c.tenant_id, c.missionary_id)
     WHERE c.tenant_id = v_pair.tenant_id
       AND c.ministry_assignment_id = v_pair.id
       AND c.ministry_assignment_id IS DISTINCT FROM private.assignment_for_profile(c.tenant_id, c.missionary_id);
    UPDATE public.follower_requests AS c
       SET ministry_assignment_id = private.assignment_for_profile(c.tenant_id, c.missionary_id)
     WHERE c.tenant_id = v_pair.tenant_id
       AND c.ministry_assignment_id = v_pair.id
       AND c.ministry_assignment_id IS DISTINCT FROM private.assignment_for_profile(c.tenant_id, c.missionary_id);
    UPDATE public.missionary_tasks AS c
       SET ministry_assignment_id = private.assignment_for_profile(c.tenant_id, c.missionary_id)
     WHERE c.tenant_id = v_pair.tenant_id
       AND c.ministry_assignment_id = v_pair.id
       AND c.ministry_assignment_id IS DISTINCT FROM private.assignment_for_profile(c.tenant_id, c.missionary_id);
  END LOOP;
  RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION private.withdraw_site_releases_on_missionary_link()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.party_id IS NOT DISTINCT FROM OLD.party_id THEN
    RETURN NULL;
  END IF;
  PERFORM private.withdraw_site_releases_for_parties(NEW.tenant_id, ARRAY[NEW.party_id], FALSE);
  RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION private.withdraw_site_releases_for_parties(p_tenant_id uuid, p_party_ids uuid[], p_include_structural boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_restricted_parties UUID[];
  v_workers UUID[];
  v_withheld_names TEXT[];
BEGIN
  IF p_tenant_id IS NULL OR p_party_ids IS NULL OR pg_catalog.cardinality(p_party_ids) = 0 THEN
    RETURN;
  END IF;

  PERFORM p.id
    FROM public.parties AS p
   WHERE p.tenant_id = p_tenant_id
     AND p.id = ANY (p_party_ids)
   ORDER BY p.id
     FOR NO KEY UPDATE;

  SELECT COALESCE(pg_catalog.array_agg(DISTINCT p.id), '{}'::UUID[]),
         COALESCE(pg_catalog.array_agg(DISTINCT m.id), '{}'::UUID[])
    INTO v_restricted_parties, v_workers
    FROM public.parties AS p
    JOIN public.missionaries AS m
      ON m.tenant_id = p.tenant_id
     AND m.party_id = p.id
   WHERE p.tenant_id = p_tenant_id
     AND p.id = ANY (p_party_ids)
     AND (p.do_not_publish IS TRUE OR p.security_level IN ('restricted', 'high_risk'));

  IF pg_catalog.cardinality(v_workers) = 0 THEN
    RETURN;
  END IF;

  PERFORM prof.id
    FROM public.profiles AS prof
   WHERE prof.user_id IN (
           SELECT al.user_id
             FROM public.account_links AS al
            WHERE al.tenant_id = p_tenant_id
              AND al.party_id = ANY (v_restricted_parties)
              AND al.user_id IS NOT NULL
         )
   ORDER BY prof.id
     FOR SHARE;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('site_publish_screen:' || p_tenant_id::TEXT, 0)
  );

  IF NOT EXISTS (
    SELECT 1
      FROM public.site_release_heads AS h
     WHERE h.tenant_id = p_tenant_id
  ) THEN
    RETURN;
  END IF;

  WITH withheld AS MATERIALIZED (
    SELECT private.withheld_folded_names_for_parties(p_tenant_id, NULL) AS names
  ),
  live AS MATERIALIZED (
    SELECT h.id AS head_id, h.release_id, h.site_id, h.locale, h.doc_kind,
           h.path AS live_path, COALESCE(r.path, h.path) AS screened_path,
           r.body, r.reach, r.ministry_assignment_id, r.fund_id
      FROM public.site_release_heads AS h
      JOIN public.site_releases AS r ON r.tenant_id = h.tenant_id AND r.id = h.release_id
     WHERE h.tenant_id = p_tenant_id AND h.status = 'live'
  ),
  links AS MATERIALIZED (
    SELECT l.head_id, l.site_id, l.locale, x.worker_ids, x.fund_ids, x.page_paths,
           pg_catalog.cardinality(x.unreadable_links) > 0 AS unreadable
      FROM live AS l
     CROSS JOIN LATERAL private.extract_core_links_from_body(p_tenant_id, l.body) AS x
  ),
  -- Resolve one-hop page links against the same pre-withdrawal head snapshot.
  targets AS MATERIALIZED (
    SELECT link.head_id, page.ministry_assignment_id, page.fund_id
      FROM links AS link
     CROSS JOIN LATERAL pg_catalog.unnest(link.page_paths) AS ref(path)
      JOIN live AS page ON page.site_id = link.site_id AND page.locale = link.locale
                       AND page.doc_kind = 'page' AND page.live_path = ref.path
  ),
  funds AS (
    SELECT head_id, fund_id FROM live WHERE fund_id IS NOT NULL
    UNION ALL
    SELECT link.head_id, f.id FROM links AS link CROSS JOIN LATERAL pg_catalog.unnest(link.fund_ids) AS f(id)
    UNION ALL
    SELECT head_id, fund_id FROM targets WHERE fund_id IS NOT NULL
  ),
  workers AS (
    SELECT head_id, ministry_assignment_id AS worker_id FROM live WHERE ministry_assignment_id IS NOT NULL
    UNION ALL
    SELECT link.head_id, w.id FROM links AS link CROSS JOIN LATERAL pg_catalog.unnest(link.worker_ids) AS w(id)
    UNION ALL
    SELECT head_id, ministry_assignment_id FROM targets WHERE ministry_assignment_id IS NOT NULL
    UNION ALL
    SELECT ref.head_id, f.missionary_id FROM funds AS ref
      JOIN public.funds AS f ON f.tenant_id = p_tenant_id AND f.id = ref.fund_id
     WHERE f.missionary_id IS NOT NULL
  ),
  unsafe_workers AS MATERIALIZED (
    SELECT DISTINCT w.head_id
      FROM workers AS w
      JOIN live AS l ON l.head_id = w.head_id
      LEFT JOIN public.missionaries AS m ON m.tenant_id = p_tenant_id AND m.id = w.worker_id
      LEFT JOIN public.parties AS p ON p.tenant_id = m.tenant_id AND p.id = m.party_id
     WHERE (p_include_structural AND w.worker_id = ANY(v_workers))
        OR p.do_not_publish IS TRUE
        OR ((l.doc_kind = 'navigation' OR l.reach = 'listed') AND p.security_level IN ('restricted', 'high_risk'))
  ),
  judged AS MATERIALIZED (
    SELECT l.head_id, l.release_id, link.unreadable
      FROM live AS l
      JOIN links AS link ON link.head_id = l.head_id
      LEFT JOIN unsafe_workers AS unsafe ON unsafe.head_id = l.head_id
     CROSS JOIN withheld
     WHERE link.unreadable OR unsafe.head_id IS NOT NULL
        OR (pg_catalog.cardinality(withheld.names) > 0 AND EXISTS (
             SELECT 1
               FROM private.extract_screened_entries(l.doc_kind,
                      CASE WHEN l.doc_kind = 'page' THEN l.screened_path END, l.body) AS entry
               JOIN pg_catalog.unnest(withheld.names) AS wn(pat)
                 ON pg_catalog.strpos(entry.line, wn.pat) > 0
           ))
  )
  UPDATE public.site_release_heads AS h
     SET status = 'withdrawn',
         release_id = NULL,
         path = NULL,
         withdrawal_cause = CASE WHEN j.unreadable THEN 'manual' ELSE 'worker_restriction' END,
         head_revision = h.head_revision + 1,
         updated_at = pg_catalog.now()
    FROM judged AS j
   WHERE h.tenant_id = p_tenant_id
     AND h.id = j.head_id
     AND h.status = 'live'
     AND h.release_id = j.release_id;

  v_withheld_names := private.withheld_folded_names_for_parties(p_tenant_id, v_restricted_parties);

  UPDATE public.site_release_heads AS h
     SET path = NULL,
         updated_at = pg_catalog.now()
   WHERE h.tenant_id = p_tenant_id
     AND h.status = 'withdrawn'
     AND h.path IS NOT NULL
     AND (
       (
         pg_catalog.cardinality(v_withheld_names) > 0
         AND EXISTS (
           SELECT 1
             FROM private.screened_address_lines(h.path) AS al(line)
             JOIN pg_catalog.unnest(v_withheld_names) AS wn(pat)
               ON pg_catalog.strpos(al.line, wn.pat) > 0
         )
       )
       OR EXISTS (
         SELECT 1
           FROM public.site_releases AS r
          WHERE r.tenant_id = h.tenant_id
            AND r.site_id = h.site_id
            AND r.doc_kind = h.doc_kind
            AND r.doc_id = h.doc_id
            AND r.locale = h.locale
            AND (
              (p_include_structural AND r.referenced_worker_ids && v_workers)
              OR (
                pg_catalog.cardinality(v_withheld_names) > 0
                AND EXISTS (
                  SELECT 1
                    FROM pg_catalog.unnest(v_withheld_names) AS wn(pat)
                   WHERE pg_catalog.strpos(r.screened_text, wn.pat) > 0
                )
              )
            )
       )
     );
END;
$function$;

CREATE OR REPLACE FUNCTION private.withdraw_site_releases_on_profile_name()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_row RECORD;
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.full_name IS NOT DISTINCT FROM OLD.full_name
     AND NEW.display_name IS NOT DISTINCT FROM OLD.display_name
     AND NEW.first_name IS NOT DISTINCT FROM OLD.first_name
     AND NEW.last_name IS NOT DISTINCT FROM OLD.last_name THEN
    RETURN NULL;
  END IF;
  FOR v_row IN
    SELECT tenant_id, pg_catalog.array_agg(DISTINCT party_id ORDER BY party_id) AS party_ids
      FROM (
        SELECT al.tenant_id, al.party_id
          FROM public.account_links AS al
         WHERE NEW.user_id IS NOT NULL
           AND al.user_id = NEW.user_id
           AND al.party_id IS NOT NULL
      ) AS matched
     GROUP BY tenant_id
     ORDER BY tenant_id
  LOOP
    PERFORM private.withdraw_site_releases_for_parties(v_row.tenant_id, v_row.party_ids, FALSE);
  END LOOP;
  RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION public.handle_new_user()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  INSERT INTO public.profiles (id, user_id, email, first_name, last_name, full_name, avatar_url)
  VALUES (
    new.id,
    new.id,
    new.email,
    new.raw_user_meta_data->>'first_name',
    new.raw_user_meta_data->>'last_name',
    COALESCE(
      new.raw_user_meta_data->>'full_name',
      TRIM(CONCAT(new.raw_user_meta_data->>'first_name', ' ', new.raw_user_meta_data->>'last_name'))
    ),
    NULL
  );

  RETURN new;
END;
$function$;

CREATE OR REPLACE FUNCTION authz.post_comment_author_names(p_post_id uuid)
 RETURNS TABLE(user_id uuid, display_name text, avatar_url text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  WITH post_row AS (
    SELECT post.id,
           post.tenant_id,
           (post.tenant_id IN (SELECT authz.caller_tenant_ids())) AS member_ok
      FROM public.posts AS post
     WHERE post.id = p_post_id
       AND post.tenant_id = (SELECT authz.current_tenant_id())
       AND private.approved_update_audience(post)
       AND post.status = 'published'
       AND post.visibility IN ('public', 'partners_only')
       AND post.review_state = 'approved'
       AND NOT post.worker_withheld
  ),
  commenters AS (
    SELECT DISTINCT ON (c.user_id)
           c.user_id,
           pr.tenant_id,
           pr.member_ok,
           p.id AS profile_id,
           p.display_name AS profile_display_name,
           p.avatar_url AS profile_avatar_url
      FROM post_row AS pr
      JOIN public.post_comments AS c ON c.post_id = pr.id
      LEFT JOIN public.profiles AS p ON p.user_id = c.user_id OR p.id = c.user_id
     WHERE c.user_id IS NOT NULL
     ORDER BY c.user_id, (p.user_id IS NOT DISTINCT FROM c.user_id) DESC
  )
  SELECT cm.user_id,
         CASE
           WHEN cm.member_ok IS NOT TRUE OR cm.profile_id IS NULL THEN NULL
           WHEN lp.ta_restricted AND lp.ta_party_count > 1 THEN NULL
           WHEN lp.ta_restricted THEN
             lp.ta_sole_party_alias
           WHEN lp.any_worker THEN
             private.worker_public_name_for(cm.tenant_id, lp.ta_sole_assignment_id)
           WHEN lp.any_restricted THEN NULL
           WHEN lp.ta_party_count = 1 AND lp.ta_sole_party_alias IS NOT NULL THEN
             lp.ta_sole_party_alias
           ELSE NULLIF(pg_catalog.btrim(cm.profile_display_name), '')
         END AS display_name,
         CASE
           WHEN cm.member_ok IS NOT TRUE OR cm.profile_id IS NULL THEN NULL
           WHEN lp.any_restricted THEN NULL
           WHEN lp.any_worker AND lp.ta_sole_assignment_id IS NULL THEN NULL
           WHEN lp.any_worker THEN '/api/media/'||(private.approved_worker_profile(cm.tenant_id,lp.ta_sole_assignment_id)).photo_asset_id::TEXT
           WHEN cm.user_id = (SELECT auth.uid()) THEN COALESCE(
             (
               SELECT '/api/media/' || da.asset_id::TEXT
                 FROM public.donor_avatar_uploads AS da
                WHERE da.tenant_id = cm.tenant_id
                  AND da.user_id = cm.user_id
                  AND da.is_current
                LIMIT 1
             ),
             CASE
               WHEN EXISTS (
                 SELECT 1
                   FROM public.donor_avatar_clears AS dc
                  WHERE dc.tenant_id = cm.tenant_id
                    AND dc.user_id = cm.user_id
               ) THEN NULL
               WHEN cm.profile_avatar_url ~* '^/(?:(?:admin|missionary)/)?api/media/[0-9a-f-]{36}' THEN NULL
               ELSE cm.profile_avatar_url
             END
           )
           WHEN lp.is_donor
             OR EXISTS (
               SELECT 1
                 FROM public.donor_avatar_uploads AS da
                WHERE da.tenant_id = cm.tenant_id
                  AND da.user_id = cm.user_id
                  AND da.is_current
             )
             OR cm.profile_avatar_url ~* '^/(?:(?:admin|missionary)/)?api/media/[0-9a-f-]{36}'
           THEN NULL
           ELSE cm.profile_avatar_url
         END AS avatar_url
    FROM commenters AS cm
    CROSS JOIN LATERAL (
      SELECT pg_catalog.count(DISTINCT m.id) > 0 AS any_worker,
             CASE
               WHEN pg_catalog.count(DISTINCT m.id) FILTER (WHERE m.tenant_id = cm.tenant_id) = 1
                AND NOT pg_catalog.bool_or(linked.shared) FILTER (WHERE m.tenant_id = cm.tenant_id)
                 THEN (pg_catalog.array_agg(DISTINCT m.id) FILTER (WHERE m.tenant_id = cm.tenant_id))[1]
             END AS ta_sole_assignment_id,
             COALESCE(
               pg_catalog.bool_or(
                 (pt.security_level IN ('standard', 'sensitive') AND NOT pt.do_not_publish) IS NOT TRUE
               ),
               false
             ) AS any_restricted,
             COALESCE(
               pg_catalog.bool_or(
                 (pt.security_level IN ('standard', 'sensitive') AND NOT pt.do_not_publish) IS NOT TRUE
               ) FILTER (WHERE pt.tenant_id = cm.tenant_id),
               false
             ) AS ta_restricted,
             pg_catalog.count(DISTINCT pt.id)
               FILTER (WHERE pt.tenant_id = cm.tenant_id) AS ta_party_count,
             CASE
               WHEN pg_catalog.count(DISTINCT pt.id) FILTER (WHERE pt.tenant_id = cm.tenant_id) = 1
                 THEN private.normalize_safety_text(
                        pg_catalog.max(pt.public_alias) FILTER (WHERE pt.tenant_id = cm.tenant_id)
                      )
             END AS ta_sole_party_alias,
             (
               EXISTS (
                 SELECT 1
                   FROM authz.memberships AS dm
                  WHERE dm.tenant_id = cm.tenant_id
                    AND dm.user_id = cm.user_id
                    AND dm.role = 'donor'::authz.membership_role
               )
               OR EXISTS (
                 SELECT 1
                   FROM public.donors AS dd
                  WHERE dd.tenant_id = cm.tenant_id
                    AND dd.party_id IN (
                        SELECT al2.party_id
                          FROM public.account_links AS al2
                         WHERE al2.tenant_id = cm.tenant_id
                           AND al2.user_id = cm.user_id
                      )
               )
             ) AS is_donor
        FROM (
          SELECT al.tenant_id, al.party_id,
                 EXISTS (
                   SELECT 1
                     FROM public.account_links AS other
                    WHERE other.tenant_id = al.tenant_id
                      AND other.party_id = al.party_id
                      AND other.user_id <> al.user_id
                 ) AS shared
            FROM public.account_links AS al
           WHERE al.user_id = cm.user_id
        ) AS linked
        JOIN public.parties AS pt
          ON pt.tenant_id = linked.tenant_id
         AND pt.id = linked.party_id
        LEFT JOIN public.missionaries AS m
          ON m.tenant_id = pt.tenant_id
         AND m.party_id = pt.id
    ) AS lp
   ORDER BY cm.user_id;
$function$;

CREATE OR REPLACE FUNCTION private.account_claim_donor(p_tenant_id uuid, p_email_normalized text, p_user_id uuid)
 RETURNS TABLE(donor_id uuid, party_id uuid, email text, email_normalized text, email_source text, email_revision bigint, linked boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT d.id, d.party_id, d.email, d.email_normalized,
         COALESCE(p.email_source, 'unproven'), p.email_revision,
         EXISTS (
           SELECT 1 FROM public.account_links AS al
            WHERE al.tenant_id = d.tenant_id AND al.party_id = d.party_id
         )
    FROM public.donors AS d
    LEFT JOIN private.donor_email_provenance AS p
      ON p.tenant_id = d.tenant_id AND p.donor_id = d.id
   WHERE d.tenant_id = p_tenant_id
     AND d.party_id IS NOT NULL
     AND d.email_normalized = p_email_normalized;
$function$;

CREATE OR REPLACE FUNCTION private.account_claim_donor_by_id(p_tenant_id uuid, p_donor_id uuid, p_user_id uuid)
 RETURNS TABLE(donor_id uuid, party_id uuid, email text, email_normalized text, email_source text, email_revision bigint, linked boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT d.id, d.party_id, d.email, d.email_normalized,
         COALESCE(p.email_source, 'unproven'), p.email_revision,
         EXISTS (
           SELECT 1 FROM public.account_links AS al
            WHERE al.tenant_id = d.tenant_id AND al.party_id = d.party_id
         )
    FROM public.donors AS d
    LEFT JOIN private.donor_email_provenance AS p
      ON p.tenant_id = d.tenant_id AND p.donor_id = d.id
   WHERE d.tenant_id = p_tenant_id
     AND d.id = p_donor_id
     AND d.party_id IS NOT NULL;
$function$;

CREATE OR REPLACE FUNCTION private.member_invitation_handoff_allowed(p_tenant uuid, p_email text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  WITH scope AS (SELECT p_tenant AS tenant, public.normalize_email(p_email) AS email,
    public.mail_suppression_key(p_email) AS suppression,public.login_ids_at_address(p_email) AS logins)
  SELECT coalesce(p_tenant = nullif(pg_catalog.current_setting('app.current_tenant_id', true),'')::uuid, false)
    AND s.email IS NOT NULL AND s.suppression IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM public.email_suppressions e WHERE e.tenant_id=s.tenant AND e.email=s.suppression
      HAVING count(*)>50 OR bool_or(e.suppression_type IN ('bounce','spam','manual')))
    AND NOT EXISTS (
      SELECT a.party_id FROM public.account_links a
      JOIN public.donors d ON d.party_id=a.party_id AND d.tenant_id=a.tenant_id
      WHERE a.tenant_id=s.tenant AND a.user_id=ANY(s.logins)
      GROUP BY a.party_id HAVING count(DISTINCT d.id)>1)
    AND NOT EXISTS (SELECT 1 FROM public.donors d WHERE d.tenant_id=s.tenant AND d.do_not_contact AND
      (d.email_normalized=s.email OR EXISTS (
        SELECT 1 FROM public.account_links a WHERE a.tenant_id=s.tenant AND a.party_id=d.party_id AND a.user_id=ANY(s.logins))))
    AND NOT EXISTS (SELECT 1 FROM public.membership_invitations i WHERE i.tenant_id=s.tenant AND i.email_normalized=s.email AND i.delivery_mode='email'
      AND ((i.status='issued' AND i.expires_at>statement_timestamp()) OR EXISTS (
        SELECT 1 FROM public.email_send_logs l WHERE l.tenant_id=s.tenant AND l.source_id=i.id AND l.purpose='auth_invitation'
          AND l.status IN ('pending','submitting','unknown'))))
  FROM scope s
$function$;

CREATE OR REPLACE FUNCTION private.withheld_folded_names_for_parties(p_tenant_id uuid, p_party_ids uuid[] DEFAULT NULL::uuid[])
 RETURNS text[]
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  WITH target_workers AS (
    SELECT m.id AS worker_id,
           p.id AS party_id,
           p.display_name,
           p.public_alias,
           p.do_not_publish,
           CASE
             WHEN p.do_not_publish IS FALSE
               THEN NULLIF(private.fold_name_for_screening(p.public_alias), '')
             ELSE NULL
           END AS allowed_alias,
           CASE
             WHEN p.do_not_publish IS FALSE
               THEN NULLIF(private.web_address_segment_for_screening(p.public_alias), '')
             ELSE NULL
           END AS allowed_alias_slug
      FROM public.missionaries AS m
      JOIN public.parties AS p
        ON p.tenant_id = m.tenant_id
       AND p.id = m.party_id
     WHERE m.tenant_id = p_tenant_id
       AND (p_party_ids IS NULL OR p.id = ANY (p_party_ids))
       AND (p.do_not_publish IS TRUE OR p.security_level IN ('restricted', 'high_risk'))
  ),
  raw_names AS (
    SELECT tw.party_id, tw.allowed_alias, tw.allowed_alias_slug, tw.display_name AS raw_name
      FROM target_workers AS tw
    UNION ALL
    SELECT tw.party_id, tw.allowed_alias, tw.allowed_alias_slug, tw.public_alias AS raw_name
      FROM target_workers AS tw
     WHERE tw.do_not_publish IS TRUE
       AND tw.public_alias IS NOT NULL
    UNION ALL
    SELECT tw.party_id, tw.allowed_alias, tw.allowed_alias_slug, pr.legal_name AS raw_name
      FROM target_workers AS tw
      JOIN private.party_restricted AS pr
        ON pr.tenant_id = p_tenant_id
       AND pr.party_id = tw.party_id
     WHERE pr.legal_name IS NOT NULL
    UNION ALL
    SELECT tw.party_id, tw.allowed_alias, tw.allowed_alias_slug, prof_name.val AS raw_name
      FROM target_workers AS tw
      JOIN public.account_links AS al
        ON al.tenant_id = p_tenant_id
       AND al.party_id = tw.party_id
      JOIN public.profiles AS prof
        ON prof.user_id = al.user_id
      CROSS JOIN LATERAL (
        VALUES
          (prof.full_name),
          (prof.display_name),
          (CASE
             WHEN NULLIF(pg_catalog.btrim(COALESCE(prof.first_name, '')), '') IS NOT NULL
              AND NULLIF(pg_catalog.btrim(COALESCE(prof.last_name, '')), '') IS NOT NULL
               THEN pg_catalog.btrim(prof.first_name) || ' ' || pg_catalog.btrim(prof.last_name)
             ELSE NULL
           END),
          (CASE
             WHEN NULLIF(pg_catalog.btrim(COALESCE(prof.first_name, '')), '') IS NOT NULL
              AND NULLIF(pg_catalog.btrim(COALESCE(prof.last_name, '')), '') IS NOT NULL
               THEN pg_catalog.btrim(prof.last_name) || ', ' || pg_catalog.btrim(prof.first_name)
             ELSE NULL
           END)
      ) AS prof_name(val)
     WHERE prof_name.val IS NOT NULL
    UNION ALL
    SELECT tw.party_id, tw.allowed_alias, tw.allowed_alias_slug, rev.display_name AS raw_name
      FROM target_workers AS tw
      JOIN public.ministry_profile_revisions AS rev
        ON rev.tenant_id = p_tenant_id
       AND rev.ministry_assignment_id = tw.worker_id
     WHERE rev.display_name IS NOT NULL
    UNION ALL
    SELECT tw.party_id, tw.allowed_alias, tw.allowed_alias_slug, f.name AS raw_name
      FROM target_workers AS tw
      JOIN public.funds AS f
        ON f.tenant_id = p_tenant_id
       AND f.missionary_id = tw.worker_id
       AND f.system_purpose IS NULL
     WHERE f.name IS NOT NULL
  ),
  folded_names AS (
    SELECT private.fold_name_for_screening(rn.raw_name) AS folded,
           private.web_address_segment_for_screening(rn.raw_name) AS addr_slug,
           rn.allowed_alias,
           rn.allowed_alias_slug
      FROM raw_names AS rn
     WHERE rn.raw_name IS NOT NULL
  ),
  patterns AS (
    SELECT ' ' || fn.folded || ' ' AS pat
      FROM folded_names AS fn
     WHERE pg_catalog.strpos(fn.folded, ' ') > 0
       AND (fn.allowed_alias IS NULL OR fn.folded <> fn.allowed_alias)
    UNION
    SELECT '-' || fn.addr_slug || '-' AS pat
      FROM folded_names AS fn
     WHERE pg_catalog.strpos(fn.folded, ' ') > 0
       AND pg_catalog.strpos(fn.addr_slug, '-') > 0
       AND (fn.allowed_alias IS NULL OR fn.folded <> fn.allowed_alias)
       AND (fn.allowed_alias_slug IS NULL OR fn.addr_slug <> fn.allowed_alias_slug)
  )
  SELECT COALESCE(pg_catalog.array_agg(DISTINCT pt.pat ORDER BY pt.pat), '{}'::TEXT[])
    FROM patterns AS pt;
$function$;

CREATE OR REPLACE FUNCTION public.crm_donors_list(p_tenant_id uuid)
 RETURNS TABLE(tenant_id uuid, id uuid, profile_id uuid, missionary_id uuid, name text, email text, phone text, avatar_url text, location text, type text, status text, total_given bigint, last_gift_date timestamp with time zone, tags text[], organization text, title text, notes text, created_at timestamp with time zone, updated_at timestamp with time zone, ministry_assignment_id uuid)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  WITH posted_totals AS (
    SELECT v.donor_id,
           COALESCE(pg_catalog.sum(GREATEST(0::BIGINT, v.effective_amount_cents)), 0)::BIGINT AS posted_cents,
           pg_catalog.max(v.gift_date::TIMESTAMP AT TIME ZONE 'UTC') FILTER (WHERE v.effective_amount_cents > 0) AS last_posted_at
      FROM public.posted_gift_effective_lines_for_staff() AS v
     GROUP BY v.donor_id
  )
  SELECT d.tenant_id,
         d.id,
         (SELECT CASE WHEN pg_catalog.count(*) = 1 THEN (pg_catalog.array_agg(al.user_id))[1] END
            FROM public.account_links AS al
           WHERE al.tenant_id = d.tenant_id
             AND al.party_id = d.party_id) AS profile_id,
         d.missionary_id,
         d.name,
         d.email,
         d.phone,
         d.avatar_url,
         d.location,
         d.type,
         d.status,
         (COALESCE(d.total_given, 0)::BIGINT + COALESCE(p.posted_cents, 0)::BIGINT)::BIGINT AS total_given,
         GREATEST(d.last_gift_date, p.last_posted_at) AS last_gift_date,
         d.tags,
         d.organization,
         d.title,
         d.notes,
         d.created_at,
         d.updated_at,
         d.ministry_assignment_id
    FROM public.donors AS d
    LEFT JOIN posted_totals AS p
      ON p.donor_id = d.id
   WHERE d.tenant_id = p_tenant_id
     AND d.tenant_id = (SELECT authz.current_tenant_id())
     AND (SELECT authz.assignment_is('staff'));
$function$;

CREATE OR REPLACE FUNCTION public.search_crm_donors(p_tenant_id uuid, p_term text)
 RETURNS TABLE(tenant_id uuid, id uuid, profile_id uuid, missionary_id uuid, name text, email text, phone text, avatar_url text, location text, type text, status text, total_given bigint, last_gift_date timestamp with time zone, tags text[], organization text, title text, notes text, created_at timestamp with time zone, updated_at timestamp with time zone, ministry_assignment_id uuid)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  WITH matched AS MATERIALIZED (
    SELECT d.tenant_id, d.id, d.party_id, d.missionary_id, d.name,
           d.email, d.phone, d.avatar_url, d.location, d.type,
           d.status, d.total_given, d.last_gift_date, d.tags, d.organization,
           d.title, d.notes, d.created_at, d.updated_at, d.ministry_assignment_id
      FROM public.donors AS d
     WHERE d.tenant_id = p_tenant_id
       AND d.tenant_id = (SELECT authz.current_tenant_id())
       AND (SELECT authz.assignment_is('staff'))
       AND (
         pg_catalog.lower(d.name) LIKE '%' || pg_catalog.lower(p_term) || '%'
         OR pg_catalog.lower(d.email) LIKE '%' || pg_catalog.lower(p_term) || '%'
         OR pg_catalog.lower(d.organization) LIKE '%' || pg_catalog.lower(p_term) || '%'
         OR pg_catalog.lower(d.phone) LIKE '%' || pg_catalog.lower(p_term) || '%'
       )
  ),
  posted AS (
    SELECT s.donor_id, s.posted_cents, s.last_posted_at
      FROM public.crm_donor_posted_summaries(
             p_tenant_id,
             ARRAY(SELECT m.id FROM matched AS m)
           ) AS s
  )
  SELECT m.tenant_id, m.id,
         (SELECT CASE WHEN pg_catalog.count(*) = 1 THEN (pg_catalog.array_agg(al.user_id))[1] END
            FROM public.account_links AS al
           WHERE al.tenant_id = m.tenant_id
             AND al.party_id = m.party_id) AS profile_id,
         m.missionary_id, m.name,
         m.email, m.phone, m.avatar_url, m.location, m.type,
         m.status,
         (COALESCE(m.total_given, 0)::BIGINT + COALESCE(p.posted_cents, 0)::BIGINT)::BIGINT AS total_given,
         GREATEST(m.last_gift_date, p.last_posted_at) AS last_gift_date,
         m.tags, m.organization, m.title, m.notes, m.created_at, m.updated_at,
         m.ministry_assignment_id
    FROM matched AS m
    LEFT JOIN posted AS p
      ON p.donor_id = m.id;
$function$;

CREATE OR REPLACE FUNCTION public.crm_relationships_page(p_tenant_id uuid, p_search text, p_domains text[], p_sort text, p_descending boolean, p_offset integer, p_limit integer, p_now timestamp with time zone)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  WITH donor_rows AS (
    SELECT d.id,
           COALESCE(NULLIF(pg_catalog.btrim(d.name), ''), NULLIF(pg_catalog.btrim(d.organization), ''), 'Donor') AS display_name,
           pg_catalog.lower(pg_catalog.btrim(COALESCE(d.type, ''))) AS type_key,
           NULLIF(pg_catalog.btrim(d.status), '') AS status,
           NULLIF(pg_catalog.btrim(d.location), '') AS location,
           NULLIF(pg_catalog.btrim(d.spouse), '') AS spouse,
           COALESCE(d.created_at, p_now) AS created_at,
           COALESCE(d.updated_at, d.created_at, p_now) AS updated_at
      FROM public.donors AS d
     WHERE d.tenant_id = p_tenant_id
  ),
  donor_kinds AS (
    SELECT r.*,
           CASE
             WHEN r.type_key = 'church' OR r.display_name ~* '(church|ministry)' THEN 'church'
             WHEN r.type_key IN ('organization', 'company', 'agency', 'org') THEN 'organization'
             ELSE 'person'
           END AS kind
      FROM donor_rows AS r
  ),
  workers AS (
    SELECT m.id,
           (SELECT CASE WHEN pg_catalog.count(*) = 1 THEN (pg_catalog.array_agg(al.user_id))[1] END
            FROM public.account_links AS al
           WHERE al.tenant_id = m.tenant_id
             AND al.party_id = m.party_id) AS profile_id,
           NULLIF(pg_catalog.btrim(m.location), '') AS location,
           COALESCE(m.created_at, p_now) AS created_at,
           COALESCE(m.updated_at, m.created_at, p_now) AS updated_at
      FROM public.missionaries AS m
     WHERE m.tenant_id = p_tenant_id
  ),
  worker_profiles AS (
    SELECT p.profile_id, (pg_catalog.row_number() OVER (ORDER BY p.profile_id) - 1) / 150 AS chunk
      FROM (SELECT DISTINCT w.profile_id FROM workers AS w WHERE w.profile_id IS NOT NULL) AS p
  ),
  names AS (
    SELECT n.profile_id, n.display_name, n.email
      FROM (SELECT wp.chunk, pg_catalog.array_agg(wp.profile_id) AS ids FROM worker_profiles AS wp GROUP BY wp.chunk) AS c,
           LATERAL public.tenant_member_directory(p_tenant_id, c.ids) AS n
  ),
  pledge_rows AS (
    SELECT p.id, p.donor_id, COALESCE(p.amount, 0) AS amount,
           NULLIF(pg_catalog.btrim(p.frequency), '') AS frequency,
           COALESCE(NULLIF(pg_catalog.btrim(p.currency), ''), 'usd') AS currency,
           NULLIF(pg_catalog.btrim(p.status), '') AS status,
           COALESCE(p.created_at, p_now) AS created_at,
           p.start_date
      FROM public.donor_pledges AS p
     WHERE p.tenant_id = p_tenant_id
  ),
  care AS (
    SELECT a.id,
           NULLIF(pg_catalog.btrim(a.type), '') AS type,
           NULLIF(pg_catalog.btrim(a.title), '') AS title,
           NULLIF(pg_catalog.btrim(a.description), '') AS description,
           COALESCE(a.created_at, p_now) AS created_at,
           a.occurred_at,
           (
             pg_catalog.lower(COALESCE(pg_catalog.btrim(a.type), '')) IN ('pastoral_note', 'care_plan_update', 'crisis_intervention')
             OR COALESCE(a.type, '') ~* '(care|private|counsel|pastoral)'
             OR COALESCE(a.title, '') ~* '(care|private|counsel|pastoral)'
           ) AS sensitive
      FROM public.member_care_activities AS a
     WHERE (SELECT authz.assignment_holds('care.access'))
       AND a.tenant_id = p_tenant_id
  ),
  relationship_rows AS (
    SELECT d.kind AS record_kind, d.id::TEXT AS record_id, d.id AS donor_id,
           CASE d.kind WHEN 'church' THEN 'churches' WHEN 'organization' THEN 'organizations' ELSE 'people' END AS domain,
           d.display_name, d.kind AS relationship_kind, d.status,
           d.created_at AS created_sort, d.updated_at AS updated_sort,
           pg_catalog.to_jsonb(d.created_at) AS created_value, pg_catalog.to_jsonb(d.updated_at) AS updated_value,
           d.spouse AS primary_contact_name,
           CASE WHEN d.kind = 'person' THEN d.spouse END AS secondary_label,
           NULL::NUMERIC AS amount, NULL::TEXT AS currency, NULL::TEXT AS frequency,
           'Asym CRM' AS source_system, 'crm_relationship' AS authority_scope,
           d.location, NULL::INTEGER AS member_count,
           d.kind || ':' || pg_catalog.btrim(pg_catalog.regexp_replace(pg_catalog.lower(pg_catalog.btrim(d.display_name)), '[^a-z0-9]+', '-', 'g'), '-') AS dedupe_key
      FROM donor_kinds AS d
    UNION ALL
    SELECT 'household', d.id::TEXT, d.id, 'households',
           d.display_name || ' Household', 'household', d.status,
           d.created_at, d.updated_at,
           pg_catalog.to_jsonb(d.created_at), pg_catalog.to_jsonb(d.updated_at),
           d.spouse, d.spouse,
           NULL, NULL, NULL,
           'Asym CRM', 'crm_relationship',
           d.location, 2,
           'household:' || pg_catalog.btrim(pg_catalog.regexp_replace(pg_catalog.lower(pg_catalog.btrim(d.display_name || ' Household')), '[^a-z0-9]+', '-', 'g'), '-')
      FROM donor_kinds AS d
     WHERE d.spouse IS NOT NULL
    UNION ALL
    SELECT 'missionary', w.id::TEXT, NULL::UUID, 'people',
           l.display_name, 'missionary', NULL,
           w.created_at, w.updated_at,
           pg_catalog.to_jsonb(w.created_at), pg_catalog.to_jsonb(w.updated_at),
           NULL, 'Missionary',
           NULL, NULL, NULL,
           'Asym CRM', 'crm_relationship',
           w.location, NULL,
           'person:' || pg_catalog.btrim(pg_catalog.regexp_replace(pg_catalog.lower(pg_catalog.btrim(l.display_name)), '[^a-z0-9]+', '-', 'g'), '-')
      FROM workers AS w
      LEFT JOIN names AS n ON n.profile_id = w.profile_id
      CROSS JOIN LATERAL (
        SELECT CASE
                 WHEN w.profile_id IS NULL THEN 'Missionary'
                 WHEN n.profile_id IS NULL THEN 'Former member'
                 ELSE COALESCE(NULLIF(pg_catalog.btrim(n.display_name), ''), NULLIF(pg_catalog.btrim(n.email), ''), 'Member')
               END AS display_name
      ) AS l
    UNION ALL
    SELECT 'commitment', p.id::TEXT, d.id, 'pledges',
           COALESCE(d.display_name || ' pledge', 'Pledge'), COALESCE(p.frequency, 'pledge'), p.status,
           p.created_at, COALESCE(p.start_date::TIMESTAMPTZ, p.created_at),
           pg_catalog.to_jsonb(p.created_at), COALESCE(pg_catalog.to_jsonb(p.start_date), pg_catalog.to_jsonb(p.created_at)),
           d.display_name, p.frequency,
           p.amount::NUMERIC, p.currency, p.frequency,
           'Asym finance summary', 'finance_summary',
           NULL, NULL,
           'commitment:' || p.id::TEXT
      FROM pledge_rows AS p
      LEFT JOIN donor_kinds AS d ON d.id = p.donor_id
    UNION ALL
    SELECT 'activity', c.id::TEXT, NULL::UUID, 'activity',
           COALESCE(c.title, c.type, 'Activity'), COALESCE(c.type, 'activity'), NULL,
           c.created_at, COALESCE(c.occurred_at, c.created_at),
           pg_catalog.to_jsonb(c.created_at), COALESCE(pg_catalog.to_jsonb(c.occurred_at), pg_catalog.to_jsonb(c.created_at)),
           NULL, c.description,
           NULL, NULL, NULL,
           'Asym member care', 'member_care',
           NULL, NULL,
           'activity:' || c.id::TEXT
      FROM care AS c
     WHERE NOT c.sensitive
  ),
  term AS (
    SELECT pg_catalog.lower(NULLIF(pg_catalog.btrim(p_search), '')) AS value
  ),
  visible AS (
    SELECT r.*
      FROM relationship_rows AS r, term AS t
     WHERE (COALESCE(pg_catalog.cardinality(p_domains), 0) = 0 OR r.domain = ANY (p_domains))
       AND (
         t.value IS NULL
         OR pg_catalog.strpos(
              pg_catalog.lower(pg_catalog.concat_ws(' ',
                NULLIF(r.display_name, ''), NULLIF(r.primary_contact_name, ''), r.record_kind,
                NULLIF(r.relationship_kind, ''), NULLIF(r.status, ''), r.source_system, NULLIF(r.secondary_label, ''))),
              t.value) > 0
       )
  ),
  ordered AS (
    SELECT v.*,
           pg_catalog.row_number() OVER (
             ORDER BY
               CASE WHEN p_sort = 'displayName' AND NOT p_descending THEN v.display_name END ASC,
               CASE WHEN p_sort = 'displayName' AND p_descending THEN v.display_name END DESC,
               CASE WHEN p_sort = 'domain' AND NOT p_descending THEN v.domain END ASC,
               CASE WHEN p_sort = 'domain' AND p_descending THEN v.domain END DESC,
               CASE WHEN p_sort = 'status' AND NOT p_descending THEN COALESCE(v.status, '') END ASC,
               CASE WHEN p_sort = 'status' AND p_descending THEN COALESCE(v.status, '') END DESC,
               CASE WHEN p_sort = 'commitmentAmountCents' AND NOT p_descending THEN COALESCE(v.amount, 0) END ASC,
               CASE WHEN p_sort = 'commitmentAmountCents' AND p_descending THEN COALESCE(v.amount, 0) END DESC,
               CASE WHEN p_sort = 'createdAt' AND NOT p_descending THEN v.created_sort END ASC,
               CASE WHEN p_sort = 'createdAt' AND p_descending THEN v.created_sort END DESC,
               CASE WHEN COALESCE(p_sort, '') NOT IN ('displayName', 'domain', 'status', 'commitmentAmountCents', 'createdAt') AND NOT p_descending THEN v.updated_sort END ASC,
               CASE WHEN COALESCE(p_sort, '') NOT IN ('displayName', 'domain', 'status', 'commitmentAmountCents', 'createdAt') AND p_descending THEN v.updated_sort END DESC,
               (v.record_kind || ':' || v.record_id) COLLATE "C"
           ) AS position
      FROM visible AS v
  ),
  frequencies (key, per_year) AS (
    VALUES
      ('annual', 1::NUMERIC), ('annually', 1::NUMERIC), ('biweekly', 26::NUMERIC),
      ('month', 12::NUMERIC), ('monthly', 12::NUMERIC), ('quarter', 4::NUMERIC), ('quarterly', 4::NUMERIC),
      ('semi_annual', 2::NUMERIC), ('semi_annually', 2::NUMERIC), ('semiannual', 2::NUMERIC),
      ('semiannually', 2::NUMERIC), ('semimonthly', 24::NUMERIC), ('week', 52::NUMERIC),
      ('weekly', 52::NUMERIC), ('year', 1::NUMERIC), ('yearly', 1::NUMERIC)
  ),
  active_pledges AS (
    SELECT pg_catalog.upper(r.currency) AS currency, r.amount, f.per_year
      FROM relationship_rows AS r
      LEFT JOIN frequencies AS f
        ON f.key = pg_catalog.regexp_replace(pg_catalog.regexp_replace(pg_catalog.lower(COALESCE(r.frequency, '')), '^[[:space:]_-]+|[[:space:]_-]+$', '', 'g'), '[[:space:]_-]+', '_', 'g')
     WHERE r.domain = 'pledges'
       AND pg_catalog.regexp_replace(pg_catalog.regexp_replace(pg_catalog.lower(COALESCE(r.status, '')), '^[[:space:]_-]+|[[:space:]_-]+$', '', 'g'), '[[:space:]_-]+', '_', 'g') = 'active'
  ),
  report AS (
    SELECT pg_catalog.jsonb_build_object(
      'domainCounts', pg_catalog.jsonb_build_object(
        'people', pg_catalog.count(*) FILTER (WHERE r.domain = 'people'),
        'households', pg_catalog.count(*) FILTER (WHERE r.domain = 'households'),
        'organizations', pg_catalog.count(*) FILTER (WHERE r.domain = 'organizations'),
        'churches', pg_catalog.count(*) FILTER (WHERE r.domain = 'churches'),
        'pledges', pg_catalog.count(*) FILTER (WHERE r.domain = 'pledges'),
        'activity', pg_catalog.count(*) FILTER (WHERE r.domain = 'activity')
      ),
      'duplicateCompanyCandidates', (
        SELECT COALESCE(pg_catalog.sum(g.n - 1), 0)
          FROM (SELECT pg_catalog.count(*) AS n FROM relationship_rows AS x WHERE x.record_kind IN ('organization', 'church') GROUP BY x.dedupe_key) AS g
      ),
      'duplicatePersonCandidates', (
        SELECT COALESCE(pg_catalog.sum(g.n - 1), 0)
          FROM (SELECT pg_catalog.count(*) AS n FROM relationship_rows AS x WHERE x.record_kind IN ('person', 'missionary') GROUP BY x.dedupe_key) AS g
      ),
      'excludedCareActivityCount', (SELECT pg_catalog.count(*) FROM care AS c WHERE c.sensitive),
      'householdCount', pg_catalog.count(*) FILTER (WHERE r.domain = 'households'),
      'activeCommitments', pg_catalog.jsonb_build_object(
        'monthlyByCurrency', COALESCE((
          SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                   'currency', m.currency, 'monthlyCents', m.cents, 'pledgeCount', m.n)
                   ORDER BY m.currency)
            FROM (
              SELECT a.currency, pg_catalog.round(pg_catalog.sum(a.amount * a.per_year) / 12)::BIGINT AS cents, pg_catalog.count(*) AS n
                FROM active_pledges AS a
               WHERE a.per_year IS NOT NULL
               GROUP BY a.currency
            ) AS m
        ), '[]'::jsonb),
        'pledgeCount', (SELECT pg_catalog.count(*) FROM active_pledges),
        'unknownFrequencyCount', (SELECT pg_catalog.count(*) FROM active_pledges AS a WHERE a.per_year IS NULL)
      ),
      'recentActivityCount', pg_catalog.count(*) FILTER (WHERE r.domain = 'activity'),
      'totalRows', pg_catalog.count(*)
    ) AS value
      FROM relationship_rows AS r
  )
  SELECT pg_catalog.jsonb_build_object(
    'totalCount', (SELECT pg_catalog.count(*) FROM visible),
    'rows', COALESCE(
      (SELECT pg_catalog.jsonb_agg(
                pg_catalog.jsonb_build_object(
                  'authorityLabel', CASE o.authority_scope WHEN 'finance_summary' THEN 'Asym finance summary' WHEN 'member_care' THEN 'Asym member care' ELSE 'Asym CRM' END,
                  'authorityScope', o.authority_scope,
                  'commitmentAmountCents', o.amount,
                  'commitmentCurrency', o.currency,
                  'commitmentFrequency', o.frequency,
                  'createdAt', o.created_value,
                  'dedupeKey', o.dedupe_key,
                  'displayName', o.display_name,
                  'donorId', o.donor_id,
                  'domain', o.domain,
                  'id', o.record_kind || ':' || o.record_id,
                  'lastActivityAt', o.updated_value,
                  'location', o.location,
                  'memberCount', o.member_count,
                  'primaryContactName', o.primary_contact_name,
                  'recordId', o.record_id,
                  'recordKind', o.record_kind,
                  'relationshipKind', o.relationship_kind,
                  'secondaryLabel', o.secondary_label,
                  'sourceSystem', o.source_system,
                  'status', o.status,
                  'tenantId', p_tenant_id,
                  'updatedAt', o.updated_value
                )
                ORDER BY o.position)
         FROM ordered AS o
        WHERE o.position > GREATEST(COALESCE(p_offset, 0), 0)::BIGINT
          AND o.position <= GREATEST(COALESCE(p_offset, 0), 0)::BIGINT + LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100)),
      '[]'::jsonb
    ),
    'report', (SELECT r.value FROM report AS r)
  );
$function$;

CREATE OR REPLACE FUNCTION public.crm_missionary_labels(p_tenant_id uuid, p_ids uuid[])
 RETURNS TABLE(id uuid, profile_id uuid, member_profile_id uuid, display_name text, email text)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
BEGIN
  IF COALESCE(pg_catalog.cardinality(p_ids), 0) > 150 THEN
    RAISE EXCEPTION 'Missionary labels accept at most 150 IDs.' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
  WITH workers AS MATERIALIZED (
    SELECT m.id,
           (SELECT CASE WHEN pg_catalog.count(*) = 1 THEN (pg_catalog.array_agg(al.user_id))[1] END
              FROM public.account_links al
             WHERE al.tenant_id = m.tenant_id AND al.party_id = m.party_id) AS profile_id
      FROM public.missionaries m
     WHERE m.tenant_id = p_tenant_id AND m.id = ANY (p_ids)
       AND (SELECT authz.assignment_is('staff'))
  ), names AS (
    SELECT * FROM public.tenant_member_directory(p_tenant_id, ARRAY(SELECT w.profile_id FROM workers w))
  )
  SELECT w.id, w.profile_id, n.profile_id, n.display_name, n.email
    FROM workers w LEFT JOIN names n ON n.profile_id = w.profile_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.worker_records(p_assignment_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(assignment_id uuid, party_id uuid, display_name text, public_alias text, security_level text, security_level_source text, do_not_publish boolean, has_legal_identity boolean, has_login boolean, created_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT m.id AS assignment_id, p.id AS party_id, p.display_name, p.public_alias,
         p.security_level, p.security_level_source, p.do_not_publish,
         CASE WHEN authz.assignment_holds('safety.restrict_publication')
              THEN EXISTS (SELECT 1 FROM private.party_restricted AS r
                            WHERE r.party_id = p.id AND r.tenant_id = p.tenant_id)
              ELSE NULL END AS has_legal_identity,
         EXISTS (SELECT 1 FROM public.account_links AS al
                  WHERE al.tenant_id = m.tenant_id AND al.party_id = m.party_id) AS has_login,
         m.created_at
    FROM public.missionaries AS m
    JOIN public.parties AS p ON p.tenant_id = m.tenant_id AND p.id = m.party_id
   WHERE m.tenant_id = authz.current_tenant_id()
     AND (p_assignment_id IS NULL OR m.id = p_assignment_id)
     AND authz.has_staff_membership(authz.current_tenant_id(), NULL)
   ORDER BY p.display_name, m.id;
$function$;

CREATE OR REPLACE FUNCTION public.donor_is_restricted_party(p_donor donors)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  WITH own_party AS (
    SELECT pt.tenant_id, pt.id
      FROM public.parties AS pt
     WHERE pt.tenant_id = p_donor.tenant_id
       AND pt.id = p_donor.party_id
  ),
  logins AS (
    SELECT al.user_id
      FROM own_party AS op
      JOIN public.account_links AS al
        ON al.tenant_id = op.tenant_id AND al.party_id = op.id
  ),
  linked AS (
    SELECT op.tenant_id, op.id AS party_id
      FROM own_party AS op
    UNION
    SELECT al.tenant_id, al.party_id
      FROM logins AS l
      JOIN public.account_links AS al ON al.user_id = l.user_id
  )
  SELECT NOT EXISTS (SELECT 1 FROM own_party)
      OR EXISTS (
           SELECT 1
             FROM linked AS lk
             JOIN public.parties AS pt
               ON pt.tenant_id = lk.tenant_id AND pt.id = lk.party_id
            WHERE (pt.security_level IN ('standard', 'sensitive')) IS NOT TRUE
         );
$function$;

CREATE OR REPLACE FUNCTION private.accepted_invitation_answer(p_selector text, p_verifier text, p_caller_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_inv RECORD;
  v_found BOOLEAN;
  v_expected BYTEA;
  v_stored BYTEA;
  v_diff INTEGER;
  v_idx INTEGER;
  v_details JSONB;
BEGIN
  IF p_selector IS NULL
     OR p_verifier IS NULL
     OR p_caller_id IS NULL
     OR pg_catalog.btrim(p_selector) = ''
     OR pg_catalog.btrim(p_verifier) = '' THEN
    RETURN NULL;
  END IF;

  SELECT
    i.id,
    i.tenant_id,
    i.role,
    i.staff_role,
    i.is_tenant_admin,
    i.party_id,
    i.verifier_digest_version,
    i.verifier_digest,
    i.status,
    i.accepted_at,
    i.accepted_by
  INTO v_inv
  FROM public.membership_invitations AS i
  WHERE i.selector = p_selector;

  v_found := FOUND;

  v_expected := pg_catalog.sha256(
    pg_catalog.convert_to(
      'asym-membership-invitation:v1:' || p_selector || ':' || p_verifier,
      'UTF8'
    )
  );

  IF v_found AND pg_catalog.octet_length(v_inv.verifier_digest) = 32 THEN
    v_stored := v_inv.verifier_digest;
  ELSE
    v_stored := pg_catalog.decode(pg_catalog.repeat('00', 32), 'hex');
  END IF;

  v_diff := 0;
  FOR v_idx IN 0..31 LOOP
    v_diff := v_diff | (
      pg_catalog.get_byte(v_stored, v_idx)
      # pg_catalog.get_byte(v_expected, v_idx)
    );
  END LOOP;

  IF NOT v_found
     OR v_inv.verifier_digest_version <> 1
     OR v_diff <> 0
     OR v_inv.status <> 'accepted'
     OR v_inv.accepted_by IS DISTINCT FROM p_caller_id THEN
    RETURN NULL;
  END IF;

  SELECT a.details
    INTO v_details
    FROM public.audit_logs AS a
   WHERE a.tenant_id = v_inv.tenant_id
     AND a.action = 'membership_invitation_accepted'
     AND a.user_id = p_caller_id
     AND a.details ->> 'invitation_id' = v_inv.id::TEXT
   ORDER BY a.created_at DESC, a.id DESC
   LIMIT 1;

  IF v_details IS NULL
     OR NOT EXISTS (
          SELECT 1 FROM public.tenants AS t
           WHERE t.id = v_inv.tenant_id AND t.status = 'active')
     OR NOT EXISTS (
          SELECT 1 FROM authz.memberships AS m
           WHERE m.tenant_id = v_inv.tenant_id
             AND m.id = (v_details ->> 'membership_id')::UUID
             AND m.user_id = p_caller_id
             AND m.is_active
             AND m.revoked_at IS NULL
             AND m.role = v_inv.role
             AND m.staff_role IS NOT DISTINCT FROM v_inv.staff_role
             AND m.is_tenant_admin = v_inv.is_tenant_admin)
     OR (v_inv.party_id IS NOT NULL AND NOT (
          EXISTS (
            SELECT 1 FROM public.missionaries AS w
             WHERE w.tenant_id = v_inv.tenant_id
               AND w.id = (v_details ->> 'worker_id')::UUID
               AND w.party_id = v_inv.party_id)
          AND EXISTS (
            SELECT 1 FROM public.account_links AS al
             WHERE al.tenant_id = v_inv.tenant_id
               AND al.party_id = v_inv.party_id
               AND al.user_id = p_caller_id))) THEN
    RETURN NULL;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'invitation_id', v_inv.id,
    'tenant_id', v_inv.tenant_id,
    'membership_id', v_details -> 'membership_id',
    'user_id', p_caller_id,
    'role', v_inv.role::TEXT,
    'staff_role', v_inv.staff_role::TEXT,
    'is_tenant_admin', v_inv.is_tenant_admin,
    'revived', v_details -> 'revived',
    'accepted_at', v_inv.accepted_at
  ) || CASE
    WHEN v_inv.party_id IS NULL THEN '{}'::JSONB
    ELSE pg_catalog.jsonb_build_object(
      'party_id', v_inv.party_id,
      'assignment_id', v_details -> 'worker_id'
    )
  END;
END;
$function$;

CREATE OR REPLACE FUNCTION private.insert_worker(p_tenant_id uuid, p_display_name text, p_legal_entity_id uuid)
 RETURNS TABLE(party_id uuid, assignment_id uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_entered UUID;
  v_entity UUID;
  v_entities INTEGER;
  v_party UUID;
  v_worker UUID;
BEGIN
  v_entered := NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::UUID;
  IF (v_entered = p_tenant_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'insert_worker: the transaction did not enter this organization'
      USING ERRCODE = '42501';
  END IF;

  IF p_legal_entity_id IS NOT NULL THEN
    SELECT e.id INTO v_entity
      FROM public.legal_entities AS e
     WHERE e.tenant_id = p_tenant_id
       AND e.id = p_legal_entity_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'No legal entity with that id in this organization'
        USING ERRCODE = 'P0002';
    END IF;
  ELSE
    SELECT pg_catalog.count(*)::INTEGER, (pg_catalog.array_agg(e.id))[1]
      INTO v_entities, v_entity
      FROM public.legal_entities AS e
     WHERE e.tenant_id = p_tenant_id;
    IF v_entities = 0 THEN
      RAISE EXCEPTION 'This organization has no legal entity' USING ERRCODE = '22023';
    END IF;
    IF v_entities > 1 THEN
      RAISE EXCEPTION 'Name the legal entity' USING ERRCODE = '22023';
    END IF;
  END IF;

  INSERT INTO public.parties (tenant_id, display_name, security_level, security_level_source)
  VALUES (p_tenant_id, p_display_name, 'standard', 'unreviewed_default')
  RETURNING id INTO v_party;

  INSERT INTO public.missionaries (tenant_id, party_id, legal_entity_id)
  VALUES (p_tenant_id, v_party, v_entity)
  RETURNING id INTO v_worker;

  party_id := v_party;
  assignment_id := v_worker;
  RETURN NEXT;
END;
$function$;

CREATE OR REPLACE FUNCTION private.login_party(p_tenant_id uuid, p_user_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_entered UUID;
  v_party_id UUID;
BEGIN
  v_entered := NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::UUID;
  IF (v_entered = p_tenant_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'login_party: the transaction did not enter this organization'
      USING ERRCODE = '42501';
  END IF;

  SELECT al.party_id
    INTO v_party_id
    FROM public.account_links AS al
   WHERE al.tenant_id = p_tenant_id
     AND al.user_id = p_user_id;

  IF v_party_id IS NULL THEN
    SELECT m.party_id
      INTO v_party_id
      FROM public.missionaries AS m
     WHERE m.id = private.assignment_for_profile(p_tenant_id, p_user_id)
       AND m.tenant_id = p_tenant_id;
  END IF;

  RETURN v_party_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.donor_party_for_insert(p_tenant_id uuid, p_profile_id uuid, p_name text, p_email text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_entered UUID;
  v_party_id UUID;
  v_name TEXT;
BEGIN
  IF p_tenant_id IS NULL THEN
    RAISE EXCEPTION 'donor_party_for_insert: a donor''s Party needs its organization'
      USING ERRCODE = '22004';
  END IF;

  v_entered := NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::UUID;
  IF v_entered IS NOT NULL AND v_entered <> p_tenant_id THEN
    RAISE EXCEPTION 'donor_party_for_insert: this transaction entered another organization'
      USING ERRCODE = '42501';
  END IF;

  IF p_profile_id IS NOT NULL THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('donor_party_writer'),
      pg_catalog.hashtext(p_tenant_id::TEXT || ':' || p_profile_id::TEXT)
    );

    SELECT al.party_id
      INTO v_party_id
      FROM public.account_links AS al
     WHERE al.tenant_id = p_tenant_id
       AND al.user_id = p_profile_id;

    IF v_party_id IS NULL THEN
      SELECT m.party_id
        INTO v_party_id
        FROM public.missionaries AS m
       WHERE m.id = private.assignment_for_profile(p_tenant_id, p_profile_id)
         AND m.tenant_id = p_tenant_id;
    END IF;

    IF v_party_id IS NOT NULL THEN
      RETURN v_party_id;
    END IF;
  END IF;

  SELECT COALESCE(
           private.normalize_safety_text(p_name),
           private.normalize_safety_text(p.display_name),
           private.normalize_safety_text(p.full_name),
           private.normalize_safety_text(p_email),
           'Unnamed supporter'
         )
    INTO v_name
    FROM (SELECT 1) AS one
    LEFT JOIN public.profiles AS p ON p.id = p_profile_id;

  INSERT INTO public.parties (tenant_id, display_name)
  VALUES (p_tenant_id, v_name)
  RETURNING id INTO v_party_id;

  RETURN v_party_id;
END;
$function$;

CREATE OR REPLACE FUNCTION private.own_giving_record(p_tenant_id uuid, p_user_id uuid, p_actor jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_email TEXT;
BEGIN
  IF EXISTS (
       SELECT 1
         FROM public.account_links AS al
        WHERE al.tenant_id = p_tenant_id
          AND al.user_id = p_user_id
          AND al.party_id IS NOT NULL
     )
     THEN
    RETURN true;
  END IF;

  v_email := private.login_confirmed_email(p_user_id);
  IF (v_email IS NOT NULL
      AND pg_catalog.jsonb_typeof(p_actor -> 'email_confirmed') = 'boolean'
      AND (p_actor ->> 'email_confirmed')::BOOLEAN
      AND public.normalize_email(p_actor ->> 'email') = v_email) IS NOT TRUE THEN
    RETURN false;
  END IF;

  RETURN NOT EXISTS (
    SELECT 1
      FROM public.donors AS d
     WHERE d.tenant_id = p_tenant_id
       AND d.email_normalized = v_email
       AND (EXISTS (
                 SELECT 1
                   FROM public.account_links AS al
                  WHERE al.tenant_id = p_tenant_id
                    AND al.party_id = d.party_id
                    AND al.user_id <> p_user_id
               )
            )
  );
END;
$function$;

CREATE OR REPLACE FUNCTION private.ministry_assignment_key_report()
 RETURNS TABLE(table_name text, total bigint, unowned bigint, null_tenant bigint, absent bigint, ambiguous bigint, pending bigint, valid bigint, invalid bigint, "asymmetric" bigint)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles AS r
     WHERE r.rolname = current_user AND (r.rolsuper OR r.rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'ministry_assignment_key_report needs a superuser or a role with BYPASSRLS: every table it reads forces row security, so any other caller would count nothing'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH parents AS (
    SELECT al.tenant_id AS t, al.user_id AS p, logins.n,
           CASE WHEN logins.n = 1 THEN m.id END AS sole
      FROM public.account_links AS al
      JOIN public.missionaries AS m
        ON m.tenant_id = al.tenant_id
       AND m.party_id = al.party_id
     CROSS JOIN LATERAL (
       SELECT pg_catalog.count(*) AS n
         FROM public.account_links AS other
        WHERE other.tenant_id = al.tenant_id
          AND other.party_id = al.party_id
     ) AS logins
  ), children (name, t, p, a) AS (
    SELECT 'donors'::text, c.tenant_id, c.missionary_id, c.ministry_assignment_id FROM public.donors AS c
    UNION ALL SELECT 'posts', c.tenant_id, c.missionary_id, c.ministry_assignment_id FROM public.posts AS c
    UNION ALL SELECT 'follows', c.tenant_id, c.missionary_id, c.ministry_assignment_id FROM public.follows AS c
    UNION ALL SELECT 'follower_requests', c.tenant_id, c.missionary_id, c.ministry_assignment_id FROM public.follower_requests AS c
    UNION ALL SELECT 'missionary_tasks', c.tenant_id, c.missionary_id, c.ministry_assignment_id FROM public.missionary_tasks AS c
  ), tables (name, position) AS (
    VALUES ('donors'::text, 1), ('posts', 2), ('follows', 3), ('follower_requests', 4), ('missionary_tasks', 5)
  ), counted AS (
    SELECT tb.position,
           tb.name,
           pg_catalog.count(c.name) AS total,
           pg_catalog.count(*) FILTER (WHERE c.name IS NOT NULL AND c.a IS NULL AND c.p IS NULL) AS unowned,
           pg_catalog.count(*) FILTER (WHERE c.a IS NULL AND c.p IS NOT NULL AND c.t IS NULL) AS null_tenant,
           pg_catalog.count(*) FILTER (WHERE c.a IS NULL AND c.p IS NOT NULL AND c.t IS NOT NULL AND m.n IS NULL) AS absent,
           pg_catalog.count(*) FILTER (WHERE c.a IS NULL AND m.n > 1) AS ambiguous,
           pg_catalog.count(*) FILTER (WHERE c.a IS NULL AND m.n = 1) AS pending,
           pg_catalog.count(*) FILTER (WHERE c.a IS NOT NULL AND c.a = m.sole) AS valid,
           pg_catalog.count(*) FILTER (WHERE c.a IS NOT NULL AND c.a IS DISTINCT FROM m.sole) AS invalid,
           pg_catalog.count(*) FILTER (WHERE c.a IS NOT NULL AND c.p IS NULL) AS "asymmetric"
      FROM tables AS tb
      LEFT JOIN children AS c ON c.name = tb.name
      LEFT JOIN parents AS m ON m.t = c.t AND m.p = c.p
     GROUP BY tb.position, tb.name
    UNION ALL
    SELECT 6, 'missionaries', pg_catalog.count(*), 0, 0, 0,
           pg_catalog.count(*) FILTER (WHERE s.shared), 0, 0, 0, 0
      FROM (
        SELECT (
                 SELECT pg_catalog.count(*)
                   FROM public.account_links AS al
                  WHERE al.tenant_id = m.tenant_id
                    AND al.party_id = m.party_id
               ) > 1 AS shared
          FROM public.missionaries AS m
      ) AS s
  )
  SELECT k.name, k.total, k.unowned, k.null_tenant, k.absent, k.ambiguous,
         k.pending, k.valid, k.invalid, k."asymmetric"
    FROM counted AS k
   ORDER BY k.position;
END;
$function$;

CREATE OR REPLACE FUNCTION private.accept_worker_invitation(p_tenant_id uuid, p_party_id uuid, p_user_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_entered UUID;
  v_worker RECORD;
BEGIN
  v_entered := NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::UUID;
  IF (v_entered = p_tenant_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'accept_worker_invitation: the transaction did not enter this organization'
      USING ERRCODE = '42501';
  END IF;

  PERFORM 1
     FROM public.parties AS p
    WHERE p.tenant_id = p_tenant_id
      AND p.id = p_party_id
      FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invitation is invalid or no longer available'
      USING ERRCODE = '42501';
  END IF;

  SELECT m.id
    INTO v_worker
    FROM public.missionaries AS m
   WHERE m.tenant_id = p_tenant_id
     AND m.party_id = p_party_id
     FOR UPDATE;
  IF NOT FOUND
     OR NOT EXISTS (SELECT 1 FROM public.profiles AS pr WHERE pr.id = p_user_id) THEN
    RAISE EXCEPTION 'Invitation is invalid or no longer available'
      USING ERRCODE = '42501';
  END IF;

  IF EXISTS (
       SELECT 1
         FROM public.account_links AS al
        WHERE al.tenant_id = p_tenant_id
          AND al.party_id = p_party_id
          AND al.user_id <> p_user_id
     ) THEN
    RAISE EXCEPTION 'This worker already has a login'
      USING ERRCODE = '55006';
  END IF;

  IF EXISTS (
       SELECT 1
         FROM public.account_links AS al
        WHERE al.tenant_id = p_tenant_id
          AND al.user_id = p_user_id
          AND al.party_id <> p_party_id
     ) THEN
    RAISE EXCEPTION 'This login already belongs to another person in this organization'
      USING ERRCODE = '21000';
  END IF;

  INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via)
  VALUES (p_tenant_id, p_user_id, p_party_id, 'invitation')
  ON CONFLICT DO NOTHING;

  RETURN v_worker.id;
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.own_ministry(p_ctx tenant_guard.command_context)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_ministry UUID;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('ministry_assignment_key'),
    pg_catalog.hashtext(p_ctx.tenant_id::TEXT || ':' || p_ctx.actor_id::TEXT)
  );
  SELECT worker.id
    INTO v_ministry
    FROM public.missionaries AS worker
    JOIN public.account_links AS link
      ON link.tenant_id = worker.tenant_id
     AND link.party_id = worker.party_id
   WHERE worker.tenant_id = p_ctx.tenant_id
     AND link.user_id = p_ctx.actor_id
     AND NOT EXISTS (
       SELECT 1
         FROM public.account_links AS other
        WHERE other.tenant_id = link.tenant_id
          AND other.party_id = link.party_id
          AND other.user_id <> link.user_id
     );
  IF v_ministry IS NULL THEN
    RAISE EXCEPTION 'tenant_guard: the caller has no ministry in this tenant'
      USING ERRCODE = '42501', HINT = 'worker_record_not_set_up';
  END IF;
  RETURN v_ministry;
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.money_apply_payment_event(p_event_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_event RECORD;
  v_found BOOLEAN;
  v_payload JSONB;
  v_object JSONB;
  v_effect TEXT;
  v_pi TEXT;
  v_amount BIGINT;
  v_received BIGINT;
  v_currency TEXT;
  v_operation TEXT;
  v_link RECORD;
  v_intake RECORD;
  v_request RECORD;
  v_candidate UUID;
  v_create RECORD;
  v_cancel_id UUID;
  v_case_id UUID;
  v_reason TEXT;
  v_operation_id UUID;
  v_earlier TEXT;
  v_newer BOOLEAN;
  v_status_after TEXT;
  v_gift_id UUID;
  v_line_count BIGINT;
  v_observed UUID;
  v_task_id UUID;
  v_outcome TEXT;
  v_contact RECORD;
  v_party UUID;
  v_via TEXT;
  v_donor_count BIGINT;
  v_donor_id UUID;
  v_donor_name TEXT;
  v_membership BOOLEAN;
  v_match_email TEXT;
  v_norm_email TEXT;
  v_given_name TEXT;
  v_candidates UUID[];
  v_holds JSONB;
  v_restricted UUID[];
  v_threshold BIGINT;
  v_large TEXT;
  v_attribution_held BOOLEAN;
  v_cancels UUID[];
  v_declines BIGINT;
  v_abandoned UUID[];
  v_moved BIGINT;
  v_cancel_params JSONB;
  v_cancel_op UUID;
  v_parked_op UUID;
  v_binding_id UUID;
  v_binding_status TEXT;
  v_disconnect_task UUID;
  v_abandon_at TIMESTAMPTZ;
BEGIN
  IF (pg_catalog.current_setting('transaction_isolation') = 'read committed') IS NOT TRUE THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001',
            DETAIL = 'The money core runs only at READ COMMITTED.';
  END IF;

  SELECT e.id, e.tenant_id, e.stripe_event_id, e.event_type, e.livemode,
         e.provider_account_id, e.event_created_at, e.raw_payload
    INTO v_event
    FROM public.stripe_connect_events AS e
   WHERE e.id = p_event_id;
  v_found := FOUND;

  IF NOT v_found THEN
    RAISE EXCEPTION 'not_found'
      USING ERRCODE = '42501',
            DETAIL = 'No payment event with this id in the entered tenant.';
  END IF;

  v_payload := v_event.raw_payload;

  IF (pg_catalog.jsonb_typeof(v_payload) = 'object'
      AND pg_catalog.jsonb_typeof(v_payload -> 'object') = 'string'
      AND (v_payload ->> 'object') = 'event'
      AND pg_catalog.jsonb_typeof(v_payload -> 'id') = 'string'
      AND (v_payload ->> 'id') = v_event.stripe_event_id
      AND pg_catalog.jsonb_typeof(v_payload -> 'type') = 'string'
      AND (v_payload ->> 'type') = v_event.event_type
      AND pg_catalog.jsonb_typeof(v_payload -> 'account') = 'string'
      AND (v_payload ->> 'account') = v_event.provider_account_id
      AND pg_catalog.jsonb_typeof(v_payload -> 'livemode') = 'boolean'
      AND (v_payload -> 'livemode') = pg_catalog.to_jsonb(v_event.livemode)
      AND pg_catalog.jsonb_typeof(v_payload -> 'created') = 'number'
      AND CASE
            WHEN (v_payload ->> 'created') ~ '^(0|[1-9][0-9]{0,10})$' THEN
              pg_catalog.to_timestamp((v_payload ->> 'created')::DOUBLE PRECISION) = v_event.event_created_at
            ELSE false
          END) IS NOT TRUE THEN
    RAISE EXCEPTION 'payment_event_malformed'
      USING ERRCODE = '22023',
            DETAIL = 'The stored event''s object, id, type, account, mode or creation time disagrees with its row.';
  END IF;

  v_effect := CASE v_event.event_type
    WHEN 'payment_intent.succeeded' THEN 'succeeded'
    WHEN 'payment_intent.canceled' THEN 'canceled'
    WHEN 'payment_intent.processing' THEN 'processing'
    WHEN 'payment_intent.payment_failed' THEN 'payment_failed'
  END;

  IF v_effect IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'ignored_type');
  END IF;

  v_object := v_payload -> 'data' -> 'object';

  IF (pg_catalog.jsonb_typeof(v_payload -> 'data') = 'object'
      AND pg_catalog.jsonb_typeof(v_object) = 'object'
      AND pg_catalog.jsonb_typeof(v_object -> 'object') = 'string'
      AND (v_object ->> 'object') = 'payment_intent'
      AND pg_catalog.jsonb_typeof(v_object -> 'id') = 'string'
      AND (v_object ->> 'id') ~ '^pi_[A-Za-z0-9]+$'
      AND pg_catalog.jsonb_typeof(v_object -> 'amount') = 'number'
      AND (v_object ->> 'amount') ~ '^(0|[1-9][0-9]{0,17})$'
      AND (v_effect <> 'succeeded'
           OR (pg_catalog.jsonb_typeof(v_object -> 'amount_received') = 'number'
               AND (v_object ->> 'amount_received') ~ '^(0|[1-9][0-9]{0,17})$'))
      AND pg_catalog.jsonb_typeof(v_object -> 'currency') = 'string'
      AND (v_object ->> 'currency') ~ '^[a-z]{3}$'
      AND pg_catalog.jsonb_typeof(v_object -> 'livemode') = 'boolean'
      AND (v_object -> 'livemode') = pg_catalog.to_jsonb(v_event.livemode)
      AND pg_catalog.jsonb_typeof(v_object -> 'metadata') = 'object') IS NOT TRUE THEN
    RAISE EXCEPTION 'payment_event_malformed'
      USING ERRCODE = '22023',
            DETAIL = 'The stored event''s PaymentIntent is not a PaymentIntent of this mode with integer amounts, a currency and metadata.';
  END IF;

  v_pi := v_object ->> 'id';
  v_amount := (v_object ->> 'amount')::BIGINT;
  v_received := CASE WHEN v_effect = 'succeeded' THEN (v_object ->> 'amount_received')::BIGINT END;
  v_currency := v_object ->> 'currency';

  SELECT l.task_id, l.metadata
    INTO v_link
    FROM public.mission_control_task_links AS l
   WHERE l.tenant_id = v_event.tenant_id
     AND l.record_type = 'stripe_connect_event'
     AND l.record_id = p_event_id::TEXT
     AND l.relationship = 'payment_contradiction';
  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'contradiction',
      'reason', v_link.metadata ->> 'reason',
      'task_id', v_link.task_id,
      'effect', v_effect,
      'payment_object_id', v_pi,
      'donation_id', v_link.metadata -> 'donation_id'
    );
  END IF;

  <<decide>>
  BEGIN
    SELECT d.id
      INTO v_candidate
      FROM public.donations AS d
     WHERE d.tenant_id = v_event.tenant_id
       AND d.provider_account_ref = v_event.provider_account_id
       AND d.livemode = v_event.livemode
       AND d.stripe_payment_intent_id = v_pi;
    v_found := FOUND;

    IF v_found THEN
      PERFORM 1
         FROM public.donation_saga_outbox AS o
        WHERE o.tenant_id = v_event.tenant_id
          AND o.donation_id = v_candidate
          AND o.kind = 'provider_request'
        ORDER BY o.id
          FOR NO KEY UPDATE;

      SELECT d.id, d.tenant_id, d.legal_entity_id, d.status, d.amount, d.currency,
             d.stripe_payment_intent_id, d.abandoned_by
        INTO v_intake
        FROM public.donations AS d
       WHERE d.id = v_candidate
         AND d.stripe_payment_intent_id = v_pi
         FOR NO KEY UPDATE;
      v_found := FOUND;
    END IF;

    IF v_found THEN
      SELECT l.task_id, l.metadata
        INTO v_link
        FROM public.mission_control_task_links AS l
       WHERE l.tenant_id = v_event.tenant_id
         AND l.record_type = 'stripe_connect_event'
         AND l.record_id = p_event_id::TEXT
         AND l.relationship = 'payment_contradiction';
      IF FOUND THEN
        RETURN pg_catalog.jsonb_build_object(
          'outcome', 'contradiction',
          'reason', v_link.metadata ->> 'reason',
          'task_id', v_link.task_id,
          'effect', v_effect,
          'payment_object_id', v_pi,
          'donation_id', v_link.metadata -> 'donation_id'
        );
      END IF;
    END IF;

    IF NOT v_found THEN
      IF (pg_catalog.jsonb_typeof(v_object -> 'metadata' -> 'asym_operation') = 'string'
          AND (v_object -> 'metadata' ->> 'asym_operation')
                ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') IS NOT TRUE THEN
        RETURN pg_catalog.jsonb_build_object(
          'outcome', 'unmatched',
          'effect', v_effect,
          'payment_object_id', v_pi,
          'reason', 'no_operation'
        );
      END IF;
      v_operation := v_object -> 'metadata' ->> 'asym_operation';

      SELECT o.donation_id
        INTO v_candidate
        FROM public.donation_saga_outbox AS o
       WHERE o.id = v_operation::UUID
         AND o.kind = 'provider_request'
         AND o.tenant_id = v_event.tenant_id
         AND o.provider_account_ref = v_event.provider_account_id
         AND o.livemode = v_event.livemode;
      v_found := FOUND;

      IF NOT v_found THEN
        RETURN pg_catalog.jsonb_build_object(
          'outcome', 'unmatched',
          'effect', v_effect,
          'payment_object_id', v_pi,
          'reason', 'unknown_operation'
        );
      END IF;
      PERFORM 1
         FROM public.donation_saga_outbox AS o
        WHERE o.tenant_id = v_event.tenant_id
          AND o.donation_id = v_candidate
          AND o.kind = 'provider_request'
        ORDER BY o.id
          FOR NO KEY UPDATE;

      SELECT o.id, o.donation_id, o.status, o.first_sent_at, o.amount, o.currency
        INTO v_request
        FROM public.donation_saga_outbox AS o
       WHERE o.id = v_operation::UUID;
      v_operation_id := v_request.id;

      SELECT d.id, d.tenant_id, d.legal_entity_id, d.status, d.amount, d.currency,
             d.stripe_payment_intent_id, d.abandoned_by
        INTO v_intake
        FROM public.donations AS d
       WHERE d.id = v_request.donation_id
         FOR NO KEY UPDATE;

      SELECT l.task_id, l.metadata
        INTO v_link
        FROM public.mission_control_task_links AS l
       WHERE l.tenant_id = v_event.tenant_id
         AND l.record_type = 'stripe_connect_event'
         AND l.record_id = p_event_id::TEXT
         AND l.relationship = 'payment_contradiction';
      IF FOUND THEN
        RETURN pg_catalog.jsonb_build_object(
          'outcome', 'contradiction',
          'reason', v_link.metadata ->> 'reason',
          'task_id', v_link.task_id,
          'effect', v_effect,
          'payment_object_id', v_pi,
          'donation_id', v_link.metadata -> 'donation_id'
        );
      END IF;

      IF (v_intake.stripe_payment_intent_id = v_pi) IS TRUE THEN
        NULL;
      ELSIF ((v_object -> 'metadata' -> 'asym_intake') = pg_catalog.to_jsonb(v_request.donation_id::TEXT)) IS NOT TRUE THEN
        v_reason := 'operation_mismatch';
        EXIT decide;
      ELSIF v_intake.stripe_payment_intent_id IS NOT NULL THEN
        v_reason := 'intake_names_another_object';
        EXIT decide;
      ELSIF v_request.status = 'parked' THEN
        NULL;
      ELSIF v_request.status IN ('sending', 'retry_wait') AND v_request.first_sent_at IS NOT NULL THEN
        IF (v_amount = v_request.amount
            AND v_currency = v_request.currency
            AND (v_effect <> 'succeeded' OR v_received = v_request.amount)) IS NOT TRUE THEN
          v_reason := 'amount_mismatch';
          EXIT decide;
        END IF;
        UPDATE public.donations
           SET stripe_payment_intent_id = v_pi,
               updated_at = pg_catalog.clock_timestamp()
         WHERE id = v_intake.id;
        v_intake.stripe_payment_intent_id := v_pi;
      ELSE
        v_reason := 'request_' || v_request.status;
        EXIT decide;
      END IF;
    END IF;

    IF (v_amount = v_intake.amount
        AND v_currency = v_intake.currency
        AND (v_effect <> 'succeeded' OR v_received = v_intake.amount)) IS NOT TRUE THEN
      v_reason := 'amount_mismatch';
      EXIT decide;
    END IF;

    IF v_intake.status = 'abandoned' AND v_effect = 'succeeded' AND v_intake.abandoned_by = 'staff' THEN
      SELECT c.id
        INTO v_case_id
        FROM public.payment_event_cases AS c
       WHERE c.tenant_id = v_event.tenant_id
         AND c.event_id = p_event_id
         AND c.kind = 'paid_after_abandon';
      IF NOT FOUND THEN
        INSERT INTO public.payment_event_cases (
          tenant_id,
          kind,
          event_id,
          payment_object_id,
          donation_id,
          legal_entity_id
        )
        VALUES (
          v_event.tenant_id,
          'paid_after_abandon',
          p_event_id,
          v_pi,
          v_intake.id,
          v_intake.legal_entity_id
        )
        RETURNING id INTO v_case_id;

        INSERT INTO public.mission_control_tasks (
          tenant_id,
          title,
          description,
          status,
          urgency,
          source_module,
          issue_type,
          created_by_kind
        )
        VALUES (
          v_event.tenant_id,
          'Payment received for an abandoned gift',
          pg_catalog.format(
            'Payment event %s (Stripe event %s, account %s, livemode %s) reports PaymentIntent %s paid for intake %s, which staff abandoned. No gift was created; case %s needs a decision.',
            p_event_id, v_event.stripe_event_id, v_event.provider_account_id, v_event.livemode,
            v_pi, v_intake.id, v_case_id
          ),
          'open',
          'high',
          'payments',
          'payment_after_abandon',
          'system'
        )
        RETURNING id INTO v_task_id;

        INSERT INTO public.mission_control_task_links (
          tenant_id,
          task_id,
          record_type,
          record_id,
          relationship,
          metadata
        )
        VALUES (
          v_event.tenant_id,
          v_task_id,
          'payment_event_case',
          v_case_id::TEXT,
          'payment_event_case_opened',
          pg_catalog.jsonb_build_object(
            'kind', 'paid_after_abandon',
            'event_id', p_event_id,
            'donation_id', v_intake.id,
            'payment_object_id', v_pi
          )
        );
      END IF;

      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'case_opened',
        'kind', 'paid_after_abandon',
        'effect', v_effect,
        'payment_object_id', v_pi,
        'donation_id', v_intake.id,
        'case_id', v_case_id
      );
    END IF;

    IF v_intake.status = 'abandoned' AND v_intake.abandoned_by = 'staff' THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', CASE WHEN v_effect = 'canceled' THEN 'applied' ELSE 'stale' END,
        'effect', v_effect,
        'payment_object_id', v_pi,
        'donation_id', v_intake.id,
        'status', v_intake.status
      );
    END IF;

    SELECT o.id, o.status, o.amount, o.currency
      INTO v_create
      FROM public.donation_saga_outbox AS o
     WHERE o.tenant_id = v_intake.tenant_id
       AND o.donation_id = v_intake.id
       AND o.kind = 'provider_request'
       AND o.request_kind = 'create_payment';
    IF FOUND AND v_create.status = 'parked' THEN
      IF (v_amount = v_create.amount
          AND v_currency = v_create.currency
          AND (v_effect <> 'succeeded' OR v_received = v_create.amount)
          AND v_amount = v_intake.amount
          AND v_currency = v_intake.currency) IS NOT TRUE THEN
        v_reason := 'amount_mismatch';
        EXIT decide;
      END IF;
      SELECT c.id
        INTO v_case_id
        FROM public.payment_repair_cases AS c
       WHERE c.tenant_id = v_event.tenant_id
         AND c.operation_id = v_create.id
         AND c.resolved_at IS NULL;
      IF v_case_id IS NOT NULL OR v_effect <> 'succeeded' THEN
        RETURN pg_catalog.jsonb_build_object(
          'outcome', 'case_evidence',
          'effect', v_effect,
          'payment_object_id', v_pi,
          'donation_id', v_intake.id,
          'case_id', v_case_id
        );
      END IF;

      SELECT c.id
        INTO v_case_id
        FROM public.payment_event_cases AS c
       WHERE c.tenant_id = v_event.tenant_id
         AND c.event_id = p_event_id
         AND c.kind = 'paid_while_parked';
      IF NOT FOUND THEN
        INSERT INTO public.payment_event_cases (
          tenant_id,
          kind,
          event_id,
          payment_object_id,
          donation_id,
          legal_entity_id
        )
        VALUES (
          v_event.tenant_id,
          'paid_while_parked',
          p_event_id,
          v_pi,
          v_intake.id,
          v_intake.legal_entity_id
        )
        RETURNING id INTO v_case_id;

        INSERT INTO public.mission_control_tasks (
          tenant_id,
          title,
          description,
          status,
          urgency,
          source_module,
          issue_type,
          created_by_kind
        )
        VALUES (
          v_event.tenant_id,
          'Payment received while its request was parked',
          pg_catalog.format(
            'Payment event %s (Stripe event %s, account %s, livemode %s) reports PaymentIntent %s paid for intake %s, whose payment request %s is parked with no open repair case. No gift was created; case %s needs a decision.',
            p_event_id, v_event.stripe_event_id, v_event.provider_account_id, v_event.livemode,
            v_pi, v_intake.id, v_create.id, v_case_id
          ),
          'open',
          'high',
          'payments',
          'payment_while_parked',
          'system'
        )
        RETURNING id INTO v_task_id;

        INSERT INTO public.mission_control_task_links (
          tenant_id,
          task_id,
          record_type,
          record_id,
          relationship,
          metadata
        )
        VALUES (
          v_event.tenant_id,
          v_task_id,
          'payment_event_case',
          v_case_id::TEXT,
          'payment_event_case_opened',
          pg_catalog.jsonb_build_object(
            'kind', 'paid_while_parked',
            'event_id', p_event_id,
            'donation_id', v_intake.id,
            'payment_object_id', v_pi,
            'operation_id', v_create.id
          )
        );
      END IF;

      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'case_opened',
        'kind', 'paid_while_parked',
        'effect', v_effect,
        'payment_object_id', v_pi,
        'donation_id', v_intake.id,
        'case_id', v_case_id
      );
    END IF;

    SELECT p.effect_kind
      INTO v_earlier
      FROM public.payment_observations AS p
     WHERE p.event_id = p_event_id;
    IF FOUND THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'no_change',
        'effect', v_earlier,
        'payment_object_id', v_pi,
        'donation_id', v_intake.id,
        'status', v_intake.status
      );
    END IF;

    SELECT p.effect_kind
      INTO v_earlier
      FROM public.payment_observations AS p
     WHERE p.provider_account_ref = v_event.provider_account_id
       AND p.livemode = v_event.livemode
       AND p.payment_object_id = v_pi
       AND p.effect_kind IN ('succeeded', 'canceled');
    IF NOT FOUND THEN
      v_earlier := NULL;
    END IF;

    IF v_earlier IS NOT NULL AND v_effect = v_earlier THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'no_change',
        'effect', v_effect,
        'payment_object_id', v_pi,
        'donation_id', v_intake.id,
        'status', v_intake.status
      );
    END IF;

    IF v_earlier = 'succeeded' AND v_effect = 'canceled' THEN
      v_reason := 'cancel_after_success';
      EXIT decide;
    END IF;

    IF v_earlier = 'canceled' AND v_effect = 'succeeded' THEN
      v_reason := 'success_after_cancel';
      EXIT decide;
    END IF;

    IF v_effect IN ('processing', 'payment_failed') THEN
      SELECT NOT EXISTS (
               SELECT 1
                 FROM public.payment_observations AS p
                WHERE p.tenant_id = v_intake.tenant_id
                  AND p.donation_id = v_intake.id
                  AND p.payment_object_id = v_pi
                  AND p.effect_kind IN ('processing', 'payment_failed')
                  AND p.provider_created_at >= v_event.event_created_at
             )
        INTO v_newer;
      IF v_earlier IS NOT NULL OR NOT v_newer OR v_intake.status = 'abandoned' THEN
        v_outcome := 'stale';
        v_status_after := v_intake.status;
      ELSE
        v_outcome := 'applied';
        v_status_after := CASE v_effect WHEN 'processing' THEN 'processing' ELSE 'failed' END;
      END IF;
    ELSE
      v_outcome := 'applied';
      v_status_after := CASE
        WHEN v_effect = 'succeeded' THEN 'completed'
        WHEN v_intake.status = 'abandoned' THEN 'abandoned'
        ELSE 'failed'
      END;
    END IF;

    INSERT INTO public.payment_observations (
      tenant_id,
      donation_id,
      event_id,
      provider_account_ref,
      livemode,
      payment_object_id,
      effect_kind,
      provider_created_at,
      amount,
      currency
    )
    VALUES (
      v_intake.tenant_id,
      v_intake.id,
      p_event_id,
      v_event.provider_account_id,
      v_event.livemode,
      v_pi,
      v_effect,
      v_event.event_created_at,
      v_amount,
      v_currency
    )
    ON CONFLICT DO NOTHING
    RETURNING id INTO v_observed;

    IF v_observed IS NULL THEN
      SELECT p.effect_kind
        INTO v_earlier
        FROM public.payment_observations AS p
       WHERE p.event_id = p_event_id;
      IF FOUND THEN
        RETURN pg_catalog.jsonb_build_object(
          'outcome', 'no_change',
          'effect', v_earlier,
          'payment_object_id', v_pi,
          'donation_id', v_intake.id,
          'status', v_intake.status
        );
      END IF;
      SELECT p.effect_kind
        INTO v_earlier
        FROM public.payment_observations AS p
       WHERE p.provider_account_ref = v_event.provider_account_id
         AND p.livemode = v_event.livemode
         AND p.payment_object_id = v_pi
         AND p.effect_kind IN ('succeeded', 'canceled');
      IF v_earlier = v_effect THEN
        RETURN pg_catalog.jsonb_build_object(
          'outcome', 'no_change',
          'effect', v_effect,
          'payment_object_id', v_pi,
          'donation_id', v_intake.id,
          'status', v_intake.status
        );
      END IF;
      v_reason := CASE v_effect WHEN 'canceled' THEN 'cancel_after_success' ELSE 'success_after_cancel' END;
      EXIT decide;
    END IF;

    IF v_effect = 'payment_failed' AND v_intake.status IN ('pending', 'processing', 'failed') THEN
      SELECT pg_catalog.count(DISTINCT p.event_id)
        INTO v_declines
        FROM public.payment_observations AS p
       WHERE p.tenant_id = v_intake.tenant_id
         AND p.donation_id = v_intake.id
         AND p.provider_account_ref = v_event.provider_account_id
         AND p.livemode = v_event.livemode
         AND p.payment_object_id = v_pi
         AND p.effect_kind = 'payment_failed';

      IF v_declines >= 4 AND NOT EXISTS (
           SELECT 1
             FROM public.payment_observations AS p
            WHERE p.provider_account_ref = v_event.provider_account_id
              AND p.livemode = v_event.livemode
              AND p.payment_object_id = v_pi
              AND p.effect_kind IN ('succeeded', 'canceled')
         ) THEN
        v_abandon_at := pg_catalog.clock_timestamp();

        IF v_intake.status = 'processing' THEN
          UPDATE public.donations
             SET status = 'failed',
                 updated_at = v_abandon_at
           WHERE id = v_intake.id;
        END IF;

        UPDATE public.donations
           SET status = 'abandoned',
               abandoned_by = 'sweep',
               updated_at = v_abandon_at
         WHERE id = v_intake.id;

        v_abandoned := ARRAY(
          SELECT o.id
            FROM public.donation_saga_outbox AS o
           WHERE o.tenant_id = v_intake.tenant_id
             AND o.donation_id = v_intake.id
             AND o.kind = 'provider_request'
             AND o.request_kind = 'create_payment'
             AND o.status = 'queued'
           ORDER BY o.id
        );

        UPDATE public.donation_saga_outbox AS o
           SET status = 'abandoned',
               updated_at = v_abandon_at
         WHERE o.tenant_id = v_intake.tenant_id
           AND o.id = ANY (v_abandoned)
           AND o.status = 'queued';
        GET DIAGNOSTICS v_moved = ROW_COUNT;
        IF v_moved <> COALESCE(pg_catalog.cardinality(v_abandoned), 0) THEN
          RAISE EXCEPTION 'provider_request_abandon_lost'
            USING ERRCODE = '40001',
                  DETAIL = 'A request locked for abandoning was not abandoned.';
        END IF;

        v_cancel_params := pg_catalog.jsonb_build_object(
          'payment_intent', v_pi,
          'cancellation_reason', 'abandoned'
        );
        INSERT INTO public.donation_saga_outbox (
          id,
          tenant_id,
          donation_id,
          amount,
          currency,
          idempotency_key,
          status,
          next_attempt_at,
          request_kind,
          provider_account_ref,
          livemode,
          request_params,
          request_digest
        )
        VALUES (
          pg_catalog.gen_random_uuid(),
          v_intake.tenant_id,
          v_intake.id,
          v_intake.amount,
          v_intake.currency,
          'gift:' || v_intake.id::TEXT || ':cancel_payment',
          'queued',
          v_abandon_at,
          'cancel_payment',
          v_event.provider_account_id,
          v_event.livemode,
          v_cancel_params,
          pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_cancel_params::TEXT, 'UTF8')), 'hex')
        )
        ON CONFLICT DO NOTHING
        RETURNING id INTO v_cancel_op;

        SELECT b.id, b.status
          INTO v_binding_id, v_binding_status
          FROM public.donations AS d
          JOIN public.payment_account_bindings AS b
            ON b.tenant_id = d.tenant_id
           AND b.id = d.payment_account_binding_id
         WHERE d.id = v_intake.id;

        IF v_cancel_op IS NOT NULL AND v_binding_status = 'disconnected' THEN
          UPDATE public.donation_saga_outbox AS o
             SET status = 'parked',
                 last_error_code = 'binding_disconnected',
                 updated_at = v_abandon_at
           WHERE o.tenant_id = v_intake.tenant_id
             AND o.id = v_cancel_op
             AND o.status = 'queued';

          SELECT l.task_id
            INTO v_disconnect_task
            FROM public.mission_control_task_links AS l
           WHERE l.tenant_id = v_intake.tenant_id
             AND l.record_type = 'payment_account_binding'
             AND l.record_id = v_binding_id::TEXT
             AND l.relationship = 'disconnected_binding'
           ORDER BY l.created_at DESC, l.id DESC
           LIMIT 1;

          IF v_disconnect_task IS NOT NULL THEN
            INSERT INTO public.mission_control_task_links (
              tenant_id,
              task_id,
              record_type,
              record_id,
              relationship,
              metadata
            )
            VALUES (
              v_intake.tenant_id,
              v_disconnect_task,
              'donation_saga_outbox',
              v_cancel_op::TEXT,
              'provider_request_parked_disconnected',
              pg_catalog.jsonb_build_object('binding_id', v_binding_id, 'event_id', p_event_id)
            );
          END IF;

          v_parked_op := v_cancel_op;
          v_cancel_op := NULL;
        END IF;

        INSERT INTO public.audit_logs (
          tenant_id,
          user_id,
          action,
          resource_type,
          resource_id,
          details
        )
        VALUES (
          v_intake.tenant_id,
          NULL,
          'donation_abandoned',
          'donation',
          v_intake.id::TEXT,
          pg_catalog.jsonb_build_object(
            'abandoned_by', 'sweep',
            'reason', 'fourth_decline',
            'declines', v_declines,
            'event_id', p_event_id,
            'status_before', v_intake.status,
            'abandoned_requests', pg_catalog.to_jsonb(v_abandoned),
            'cancel_operation_id', COALESCE(v_cancel_op, v_parked_op),
            'cancel_parked', v_parked_op IS NOT NULL
          )
        );

        RETURN pg_catalog.jsonb_build_object(
          'outcome', 'abandoned',
          'reason', 'fourth_decline',
          'effect', v_effect,
          'payment_object_id', v_pi,
          'donation_id', v_intake.id,
          'declines', v_declines,
          'cancel_operation_id', v_cancel_op,
          'cancel_parked_operation_id', v_parked_op
        );
      END IF;
    END IF;

    IF v_outcome = 'stale' THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'stale',
        'effect', v_effect,
        'payment_object_id', v_pi,
        'donation_id', v_intake.id,
        'status', v_intake.status
      );
    END IF;

    IF v_status_after IS DISTINCT FROM v_intake.status THEN
      UPDATE public.donations
         SET status = v_status_after,
             updated_at = pg_catalog.clock_timestamp()
       WHERE id = v_intake.id;
    END IF;

    v_holds := '[]'::JSONB;
    v_cancels := ARRAY[]::UUID[];

    IF v_effect = 'succeeded' THEN
      SELECT g.id
        INTO v_gift_id
        FROM public.staged_gifts AS g
       WHERE g.tenant_id = v_intake.tenant_id
         AND g.donation_id = v_intake.id;
      IF FOUND THEN
        v_gift_id := NULL;
      ELSE
        SELECT c.email, c.first_name, c.last_name, c.address,
               c.actor_user_id, c.actor_email, c.actor_email_confirmed
          INTO v_contact
          FROM public.donation_intake_contacts AS c
         WHERE c.tenant_id = v_intake.tenant_id
           AND c.donation_id = v_intake.id;

        v_given_name := NULLIF(pg_catalog.btrim(
          pg_catalog.btrim(COALESCE(v_contact.first_name, ''),
            E' \t\n\r\u000B\f                 　﻿')
          || ' ' ||
          pg_catalog.btrim(COALESCE(v_contact.last_name, ''),
            E' \t\n\r\u000B\f                 　﻿'),
          ' '), '');

        v_party := NULL;
        v_via := NULL;
        v_membership := false;

        IF v_contact.actor_user_id IS NOT NULL THEN
          PERFORM pg_catalog.pg_advisory_xact_lock(
            pg_catalog.hashtext('donor_party_writer'),
            pg_catalog.hashtext(v_intake.tenant_id::TEXT || ':' || v_contact.actor_user_id::TEXT)
          );

          SELECT al.party_id
            INTO v_party
            FROM public.account_links AS al
           WHERE al.tenant_id = v_intake.tenant_id
             AND al.user_id = v_contact.actor_user_id;
          IF v_party IS NOT NULL THEN
            v_via := 'account_link';
          END IF;

          IF v_party IS NOT NULL THEN
            SELECT p.display_name
              INTO v_donor_name
              FROM public.parties AS p
             WHERE p.tenant_id = v_intake.tenant_id
               AND p.id = v_party
               FOR UPDATE;

            SELECT pg_catalog.count(*), (pg_catalog.array_agg(d.id ORDER BY d.id))[1]
              INTO v_donor_count, v_donor_id
              FROM public.donors AS d
             WHERE d.tenant_id = v_intake.tenant_id
               AND d.party_id = v_party;

            IF v_donor_count > 1 THEN
              RAISE EXCEPTION 'more_than_one_donor'
                USING ERRCODE = '21000',
                      DETAIL = 'The giver''s Party has more than one donor in this organization.';
            END IF;

            IF v_donor_count = 0 THEN
              IF public.donor_party_for_insert(v_intake.tenant_id, v_contact.actor_user_id, NULL, NULL)
                   IS DISTINCT FROM v_party THEN
                RAISE EXCEPTION 'giver_party_moved'
                  USING ERRCODE = '40001',
                        DETAIL = 'The Party writer named another Party under the same lock.';
              END IF;
              INSERT INTO public.donors (tenant_id, party_id, name, giving_preferences, total_given)
              VALUES (v_intake.tenant_id, v_party, v_donor_name, '{}'::JSONB, 0)
              RETURNING id INTO v_donor_id;
              IF v_via = 'account_link' THEN
                v_membership := private.grant_linked_donor_membership(
                  v_intake.tenant_id, v_contact.actor_user_id, v_party);
              END IF;
              v_via := v_via || ':new_donor';
            END IF;
          END IF;
        END IF;

        IF v_party IS NULL THEN
          v_match_email := CASE
            WHEN v_contact.actor_user_id IS NOT NULL AND v_contact.actor_email_confirmed THEN v_contact.actor_email
            ELSE v_contact.email
          END;
          v_norm_email := NULLIF(public.normalize_email(v_match_email), '');

          IF v_norm_email IS NULL THEN
            RAISE EXCEPTION 'giver_email_missing'
              USING ERRCODE = '22023',
                    DETAIL = 'A paid intake with no account to resolve needs the giver''s email.';
          END IF;

          PERFORM pg_catalog.pg_advisory_xact_lock(
            pg_catalog.hashtext('donor_email_writer'),
            pg_catalog.hashtext(v_intake.tenant_id::TEXT || ':' || v_norm_email)
          );

          SELECT d.id, d.name
            INTO v_donor_id, v_donor_name
            FROM public.donors AS d
           WHERE d.tenant_id = v_intake.tenant_id
             AND d.email_normalized = v_norm_email;

          IF v_donor_id IS NOT NULL AND v_contact.actor_user_id IS NOT NULL AND v_contact.actor_email_confirmed THEN
            -- Invitation writers take the Party before updating any ownership row.
            PERFORM 1 FROM public.parties AS p
              JOIN public.donors AS d ON d.tenant_id = p.tenant_id AND d.party_id = p.id
             WHERE d.tenant_id = v_intake.tenant_id AND d.id = v_donor_id
               FOR UPDATE OF p;
          END IF;
          IF v_contact.actor_user_id IS NOT NULL
             AND v_contact.actor_email_confirmed
             AND private.login_confirmed_email(v_contact.actor_user_id) IS DISTINCT FROM v_norm_email THEN
            v_donor_id := NULL;
            v_donor_name := NULL;
            v_via := 'address_changed';
          ELSIF v_donor_id IS NOT NULL
             AND v_contact.actor_user_id IS NOT NULL
             AND v_contact.actor_email_confirmed
             AND EXISTS (
                   SELECT 1
                     FROM public.donors AS d
                    WHERE d.tenant_id = v_intake.tenant_id
                      AND d.id = v_donor_id
                      AND (EXISTS (
                                SELECT 1
                                  FROM public.account_links AS al
                                 WHERE al.tenant_id = d.tenant_id
                                   AND al.party_id = d.party_id
                                   AND al.user_id <> v_contact.actor_user_id
                              )
                              )
                 ) THEN
            v_donor_id := NULL;
            v_donor_name := NULL;
            v_via := 'another_login';
          ELSIF v_donor_id IS NOT NULL THEN
            v_via := 'email_match';
            IF private.money_entered_name(v_contact.first_name, v_contact.last_name)
                 IS DISTINCT FROM private.money_norm(v_donor_name) THEN
              v_holds := v_holds || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
                'reason', 'name_mismatch',
                'details', pg_catalog.jsonb_build_object('donor_id', v_donor_id)));
            END IF;
          ELSE
            v_candidates := private.money_duplicate_donors(
              v_intake.tenant_id, v_contact.first_name, v_contact.last_name, v_contact.address, NULL);

            v_party := public.donor_party_for_insert(v_intake.tenant_id, NULL, v_given_name, v_match_email);
            v_donor_id := private.insert_giver_donor(
              v_intake.tenant_id, v_party, v_given_name, v_match_email, v_contact.address);
            v_via := 'new_party';

            IF pg_catalog.cardinality(v_candidates) > 0 THEN
              v_holds := v_holds || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
                'reason', 'possible_duplicate',
                'details', pg_catalog.jsonb_build_object(
                  'donor_id', v_donor_id,
                  'candidates', pg_catalog.to_jsonb(v_candidates))));
            END IF;
          END IF;
        END IF;

        PERFORM p.id FROM public.parties p
         WHERE p.tenant_id=v_intake.tenant_id AND p.id IN (
           SELECT m.party_id FROM public.donation_intake_lines l
           JOIN public.missionaries m ON m.tenant_id=l.tenant_id
             AND m.id=private.line_worker_id(l.tenant_id,l.missionary_id,l.fund_id)
           WHERE l.tenant_id=v_intake.tenant_id AND l.donation_id=v_intake.id)
         ORDER BY p.id FOR SHARE OF p;
        SELECT COALESCE(pg_catalog.array_agg(DISTINCT w.missionary_id), ARRAY[]::UUID[])
          INTO v_restricted
          FROM (
            SELECT private.line_worker_id(l.tenant_id, l.missionary_id, l.fund_id) AS missionary_id
              FROM public.donation_intake_lines AS l
             WHERE l.tenant_id = v_intake.tenant_id
               AND l.donation_id = v_intake.id
          ) AS w
          LEFT JOIN public.missionaries AS m
            ON m.tenant_id = v_intake.tenant_id
           AND m.id = w.missionary_id
          LEFT JOIN public.parties AS p
            ON p.tenant_id = m.tenant_id
           AND p.id = m.party_id
         WHERE w.missionary_id IS NOT NULL
           AND (p.security_level IN ('standard', 'sensitive')) IS NOT TRUE;
        IF pg_catalog.cardinality(v_restricted) > 0 THEN
          v_holds := v_holds || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
            'reason', 'restricted_worker',
            'details', pg_catalog.jsonb_build_object('missionary_ids', pg_catalog.to_jsonb(v_restricted))));
        END IF;

        SELECT cp.large_gift_threshold_cents
          INTO v_threshold
          FROM public.contribution_approval_policies AS cp
         WHERE cp.tenant_id = v_intake.tenant_id;
        v_large := private.money_large_gift_hold(v_intake.amount, v_intake.currency, v_threshold);
        IF v_large IS NOT NULL THEN
          v_holds := v_holds || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
            'reason', v_large,
            'details', pg_catalog.jsonb_build_object(
              'amount', v_intake.amount,
              'currency', v_intake.currency,
              'threshold_cents', v_threshold)));
        END IF;

        v_attribution_held := v_donor_id IS NULL OR pg_catalog.jsonb_path_exists(
          v_holds, '$[*] ? (@.reason == "name_mismatch" || @.reason == "possible_duplicate")');

        SELECT pg_catalog.count(*)
          INTO v_line_count
          FROM public.donation_intake_lines AS l
         WHERE l.tenant_id = v_intake.tenant_id
           AND l.donation_id = v_intake.id;

        INSERT INTO public.staged_gifts (
          tenant_id,
          donation_id,
          legal_entity_id,
          donor_id,
          amount,
          currency,
          status,
          donor_match_status,
          allocation_status,
          review_reason,
          stripe_payment_intent_id,
          stripe_event_id
        )
        VALUES (
          v_intake.tenant_id,
          v_intake.id,
          v_intake.legal_entity_id,
          v_donor_id,
          v_intake.amount,
          v_intake.currency,
          'needs_review',
          CASE WHEN v_attribution_held THEN 'needs_review' ELSE 'matched' END,
          CASE WHEN v_line_count > 1 THEN 'split' ELSE 'single_allocation' END,
          CASE WHEN pg_catalog.jsonb_array_length(v_holds) > 0 THEN 'held' ELSE 'awaiting_review' END,
          v_pi,
          v_event.stripe_event_id
        )
        RETURNING id INTO v_gift_id;

        INSERT INTO public.staged_gift_allocations (
          tenant_id,
          staged_gift_id,
          legal_entity_id,
          line_number,
          fund_id,
          missionary_id,
          is_fee_cover,
          amount
        )
        SELECT l.tenant_id,
               v_gift_id,
               l.legal_entity_id,
               l.line_number,
               l.fund_id,
               l.missionary_id,
               l.is_fee_cover,
               l.amount
          FROM public.donation_intake_lines AS l
         WHERE l.tenant_id = v_intake.tenant_id
           AND l.donation_id = v_intake.id
         ORDER BY l.line_number;

        INSERT INTO public.staged_gift_holds (
          tenant_id,
          staged_gift_id,
          donation_id,
          legal_entity_id,
          reason,
          details
        )
        SELECT v_intake.tenant_id,
               v_gift_id,
               v_intake.id,
               v_intake.legal_entity_id,
               h.value ->> 'reason',
               h.value -> 'details'
          FROM pg_catalog.jsonb_array_elements(v_holds) AS h;

        UPDATE public.donations
           SET donor_id = v_donor_id,
               updated_at = pg_catalog.clock_timestamp()
         WHERE id = v_intake.id;

        IF v_intake.status = 'abandoned' THEN
          FOR v_cancel_id IN
            UPDATE public.donation_saga_outbox AS o
               SET status = 'abandoned',
                   updated_at = pg_catalog.clock_timestamp()
             WHERE o.tenant_id = v_intake.tenant_id
               AND o.donation_id = v_intake.id
               AND o.kind = 'provider_request'
               AND o.request_kind = 'cancel_payment'
               AND o.status = 'queued'
            RETURNING o.id
          LOOP
            v_cancels := v_cancels || v_cancel_id;
          END LOOP;
        END IF;
      END IF;
    END IF;

    INSERT INTO public.audit_logs (
      tenant_id,
      user_id,
      action,
      resource_type,
      resource_id,
      details
    )
    VALUES (
      v_intake.tenant_id,
      NULL,
      'payment_applied',
      'donation',
      v_intake.id::TEXT,
      pg_catalog.jsonb_build_object(
        'event_id', p_event_id,
        'stripe_event_id', v_event.stripe_event_id,
        'effect', v_effect,
        'status_before', v_intake.status,
        'status_after', v_status_after,
        'staged_gift_id', v_gift_id,
        'donor_id', CASE WHEN v_gift_id IS NOT NULL THEN v_donor_id END,
        'giver_resolved_by', CASE WHEN v_gift_id IS NOT NULL THEN v_via END,
        'donor_membership_granted', CASE WHEN v_gift_id IS NOT NULL THEN v_membership END,
        'holds', CASE WHEN v_gift_id IS NOT NULL THEN v_holds END,
        'cancel_requests_abandoned', pg_catalog.to_jsonb(v_cancels)
      )
    );

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'applied',
      'effect', v_effect,
      'payment_object_id', v_pi,
      'donation_id', v_intake.id,
      'status', v_status_after,
      'staged_gift_id', v_gift_id,
      'donor_id', CASE WHEN v_gift_id IS NOT NULL THEN v_donor_id END,
      'holds', CASE WHEN v_gift_id IS NOT NULL
                    THEN (SELECT COALESCE(pg_catalog.jsonb_agg(h.value ->> 'reason' ORDER BY h.value ->> 'reason'), '[]'::JSONB)
                            FROM pg_catalog.jsonb_array_elements(v_holds) AS h)
                    END
    );
  END decide;

  SELECT l.task_id, l.metadata
    INTO v_link
    FROM public.mission_control_task_links AS l
   WHERE l.tenant_id = v_event.tenant_id
     AND l.record_type = 'stripe_connect_event'
     AND l.record_id = p_event_id::TEXT
     AND l.relationship = 'payment_contradiction';
  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'contradiction',
      'reason', v_link.metadata ->> 'reason',
      'task_id', v_link.task_id,
      'effect', v_effect,
      'payment_object_id', v_pi,
      'donation_id', v_link.metadata -> 'donation_id'
    );
  END IF;

  INSERT INTO public.mission_control_tasks (
    tenant_id,
    title,
    description,
    status,
    urgency,
    source_module,
    issue_type,
    created_by_kind
  )
  VALUES (
    v_event.tenant_id,
    'Payment event contradicts its intake',
    pg_catalog.format(
      'Payment event %s (Stripe event %s, %s, account %s, livemode %s) on PaymentIntent %s contradicts intake %s (request %s): %s. No money row was changed.',
      p_event_id, v_event.stripe_event_id, v_event.event_type, v_event.provider_account_id,
      v_event.livemode, v_pi, COALESCE(v_intake.id::TEXT, 'none'),
      COALESCE(v_operation_id::TEXT, 'none'), v_reason
    ),
    'open',
    'high',
    'payments',
    'payment_contradiction',
    'system'
  )
  RETURNING id INTO v_task_id;

  INSERT INTO public.mission_control_task_links (
    tenant_id,
    task_id,
    record_type,
    record_id,
    relationship,
    metadata
  )
  VALUES (
    v_event.tenant_id,
    v_task_id,
    'stripe_connect_event',
    p_event_id::TEXT,
    'payment_contradiction',
    pg_catalog.jsonb_build_object(
      'reason', v_reason,
      'donation_id', v_intake.id,
      'operation_id', v_operation_id,
      'payment_object_id', v_pi
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'contradiction',
    'reason', v_reason,
    'task_id', v_task_id,
    'effect', v_effect,
    'payment_object_id', v_pi,
    'donation_id', pg_catalog.to_jsonb(v_intake.id)
  );
END;
$function$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
CREATE OR REPLACE FUNCTION tenant_guard.add_partner(p_tenant_id uuid, p_idempotency_key uuid, p_name text, p_phone text, p_type text, p_frequency text, p_location text, p_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_status TEXT;
  v_live BOOLEAN;
  v_capable BOOLEAN;
  v_link_party UUID;
  v_workers INTEGER;
  v_worker_login UUID;
  v_key TEXT;
  v_name TEXT;
  v_phone TEXT;
  v_location TEXT;
  v_payload JSONB;
  v_digest JSONB;
  v_log_id UUID;
  v_log_action TEXT;
  v_log_actor UUID;
  v_log_payload JSONB;
  v_log_result JSONB;
  v_party_id UUID;
  v_donor_id UUID;
  v_constraint TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'partners.add');

  IF v_ctx.role IS DISTINCT FROM 'missionary' THEN
    RAISE EXCEPTION 'tenant_guard: only a missionary assignment adds a partner'
      USING ERRCODE = '42501';
  END IF;

  v_key := p_idempotency_key::TEXT;
  v_name := private.normalize_safety_text(p_name);
  v_phone := private.normalize_safety_text(p_phone);
  v_location := private.normalize_safety_text(p_location);

  IF v_key IS NULL
     OR COALESCE(pg_catalog.char_length(v_name), 0) NOT BETWEEN 2 AND 200
     OR COALESCE(pg_catalog.char_length(v_location), 0) NOT BETWEEN 2 AND 200
     OR COALESCE(pg_catalog.char_length(v_phone), 0) > 50
     OR p_type IS NULL
     OR p_type NOT IN ('Individual', 'Organization', 'Church')
     OR p_frequency IS NULL
     OR p_frequency NOT IN ('Monthly', 'One-Time', 'Annually', 'Irregular') THEN
    RAISE EXCEPTION 'tenant_guard: the partner is not valid'
      USING ERRCODE = '22023';
  END IF;

  v_payload := pg_catalog.jsonb_build_object(
    'name', v_name,
    'phone', v_phone,
    'type', p_type,
    'frequency', p_frequency,
    'location', v_location
  );
  v_digest := pg_catalog.jsonb_build_object(
    'sha256',
    pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_payload::TEXT, 'UTF8')), 'hex')
  );

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('add_partner'),
    pg_catalog.hashtext(v_ctx.tenant_id::TEXT || ':' || v_key)
  );

  v_status := private.share_lock_tenant(v_ctx.tenant_id);

  IF v_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'tenant_guard: the organization is not active'
      USING ERRCODE = '42501';
  END IF;

  SELECT true
    INTO v_live
    FROM authz.memberships AS m
   WHERE m.id = v_ctx.assignment_id
     AND m.user_id = v_ctx.actor_id
     AND m.tenant_id = v_ctx.tenant_id
     AND m.role = 'missionary'
     AND m.is_active
     AND m.revoked_at IS NULL
     FOR SHARE;

  IF v_live IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: the selected assignment is no longer a live missionary assignment of the caller in this tenant'
      USING ERRCODE = '42501';
  END IF;

  v_capable := 'partners.add' = ANY (authz.assignment_capabilities(v_ctx.assignment_id));

  IF v_capable IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: the selected assignment no longer holds partners.add'
      USING ERRCODE = '42501';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('ministry_assignment_key'),
    pg_catalog.hashtext(v_ctx.tenant_id::TEXT || ':' || v_ctx.actor_id::TEXT)
  );

  SELECT al.party_id
    INTO v_link_party
    FROM public.account_links AS al
   WHERE al.tenant_id = v_ctx.tenant_id
     AND al.user_id = v_ctx.actor_id;

  SELECT pg_catalog.count(*)::INTEGER
    INTO v_workers
    FROM public.missionaries AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.party_id = v_link_party;

  IF v_link_party IS NULL OR v_workers <> 1 THEN
    RAISE EXCEPTION 'tenant_guard: the caller has no single worker row in this tenant through their account link'
      USING ERRCODE = '42501', HINT = 'worker_record_not_set_up';
  END IF;

  SELECT CASE WHEN pg_catalog.count(*) = 1 THEN (pg_catalog.array_agg(link.user_id))[1] END
    INTO v_worker_login
    FROM public.account_links AS link
   WHERE link.tenant_id = v_ctx.tenant_id
     AND link.party_id = v_link_party;

  -- The workspace's placement (AL-2678, WP5 rest part C, ruling 4): the
  -- worker row's login is the caller's, and that login holds no other
  -- worker row here, so the partner's key is the caller's worker.
  IF v_worker_login IS DISTINCT FROM v_ctx.actor_id
     OR (
       SELECT pg_catalog.count(*)
         FROM public.missionaries AS m
         JOIN public.account_links AS link
           ON link.tenant_id = m.tenant_id
          AND link.party_id = m.party_id
        WHERE m.tenant_id = v_ctx.tenant_id
          AND link.user_id = v_worker_login
     ) <> 1 THEN
    RAISE EXCEPTION 'tenant_guard: the caller''s sign-in is not the login of their worker row alone'
      USING ERRCODE = '42501', HINT = 'worker_record_not_set_up';
  END IF;

  SELECT l.id, l.action, l.actor_user_id, l.command_payload, l.result_summary
    INTO v_log_id, v_log_action, v_log_actor, v_log_payload, v_log_result
    FROM public.crm_command_logs AS l
   WHERE l.tenant_id = v_ctx.tenant_id
     AND l.idempotency_key = v_key;

  IF v_log_id IS NOT NULL THEN
    IF v_log_action IS DISTINCT FROM 'missionary.partner.create'
       OR v_log_actor IS DISTINCT FROM v_ctx.actor_id
       OR v_log_payload IS DISTINCT FROM v_digest THEN
      RAISE EXCEPTION 'tenant_guard: this submission key was used for another partner'
        USING ERRCODE = '23505', HINT = 'add_partner_key';
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'donorId', v_log_result ->> 'donorId',
      'partyId', v_log_result ->> 'partyId',
      'commandLogId', v_log_id,
      'duplicate', true
    );
  END IF;

  v_party_id := public.donor_party_for_insert(v_ctx.tenant_id, NULL, v_name, NULL);

  BEGIN
    INSERT INTO public.donors (
      tenant_id,
      party_id,
      missionary_id,
      name,
      phone,
      preferred_contact,
      type,
      frequency,
      location,
      status,
      total_given,
      last_gift_amount,
      score,
      giving_preferences
    )
    VALUES (
      v_ctx.tenant_id,
      v_party_id,
      v_worker_login,
      v_name,
      v_phone,
      CASE WHEN v_phone IS NOT NULL THEN 'phone' END,
      p_type,
      p_frequency,
      v_location,
      'Active',
      0,
      0,
      70,
      '{"defaultAnonymousToRecipient": false}'::jsonb
    )
    RETURNING id INTO v_donor_id;

    INSERT INTO public.crm_command_logs (
      tenant_id,
      actor_user_id,
      actor_profile_id,
      request_id,
      action,
      resource_type,
      resource_id,
      idempotency_key,
      status,
      command_payload,
      result_summary
    )
    VALUES (
      v_ctx.tenant_id,
      v_ctx.actor_id,
      private.caller_profile_id(),
      p_request_id::TEXT,
      'missionary.partner.create',
      'donor',
      v_donor_id::TEXT,
      v_key,
      'succeeded',
      v_digest,
      pg_catalog.jsonb_build_object('donorId', v_donor_id, 'partyId', v_party_id)
    )
    RETURNING id INTO v_log_id;
  EXCEPTION
    WHEN unique_violation THEN
      GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
      IF v_constraint = 'idx_crm_command_logs_tenant_idempotency' THEN
        RAISE EXCEPTION 'tenant_guard: this submission key was used for another partner'
          USING ERRCODE = '23505', HINT = 'add_partner_key';
      END IF;
      RAISE;
  END;

  RETURN pg_catalog.jsonb_build_object(
    'donorId', v_donor_id,
    'partyId', v_party_id,
    'commandLogId', v_log_id,
    'duplicate', false
  );
END;
$function$;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
CREATE OR REPLACE FUNCTION tenant_guard.invite_worker(p_tenant_id uuid, p_email text, p_party_id uuid, p_display_name text, p_legal_name text, p_real_country text, p_precise_location text, p_legal_entity_id uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_reason TEXT;
  v_display TEXT;
  v_email TEXT;
  v_email_norm TEXT;
  v_tenant_status TEXT;
  v_caller RECORD;
  v_caller_found BOOLEAN;
  v_caps TEXT[];
  v_worker RECORD;
  v_party UUID;
  v_worker_id UUID;
  v_issued RECORD;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'people.manage_members');
  PERFORM private.require_fresh_staff_proof(v_ctx.tenant_id, v_ctx.actor_id);

  v_reason := private.normalize_safety_text(p_reason);
  IF v_reason IS NULL THEN
    RAISE EXCEPTION 'A reason is required' USING ERRCODE = '22023';
  END IF;

  v_email := pg_catalog.btrim(COALESCE(p_email, ''));
  v_email_norm := public.normalize_email(v_email);
  IF v_email_norm IS NULL
     OR v_email_norm !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' THEN
    RAISE EXCEPTION 'A valid email address is required' USING ERRCODE = '22023';
  END IF;

  IF p_party_id IS NOT NULL THEN
    IF p_display_name IS NOT NULL OR p_legal_name IS NOT NULL OR p_real_country IS NOT NULL
       OR p_precise_location IS NOT NULL OR p_legal_entity_id IS NOT NULL THEN
      RAISE EXCEPTION 'Name an existing worker or give a new worker''s names, not both'
        USING ERRCODE = '22023';
    END IF;
  ELSE
    v_display := private.normalize_safety_text(p_display_name);
    IF v_display IS NULL THEN
      RAISE EXCEPTION 'A display name is required' USING ERRCODE = '22023';
    END IF;
    IF private.normalize_safety_text(p_legal_name) IS NULL THEN
      RAISE EXCEPTION 'A legal name is required' USING ERRCODE = '22023';
    END IF;
  END IF;

  v_tenant_status := private.lock_tenant(v_ctx.tenant_id);
  IF v_tenant_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'tenant_guard: tenant is not active' USING ERRCODE = '42501';
  END IF;

  SELECT m.is_active, m.revoked_at
    INTO v_caller
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = v_ctx.assignment_id
     FOR UPDATE;
  v_caller_found := FOUND;
  v_caps := authz.assignment_capabilities(v_ctx.assignment_id);

  IF NOT v_caller_found
     OR NOT v_caller.is_active
     OR v_caller.revoked_at IS NOT NULL
     OR NOT ('people.manage_members' = ANY (v_caps))
     OR NOT ('safety.restrict_publication' = ANY (v_caps)) THEN
    RAISE EXCEPTION 'tenant_guard: the selected assignment does not hold the capability this command requires'
      USING ERRCODE = '42501';
  END IF;

  IF p_party_id IS NOT NULL THEN
    SELECT m.id
      INTO v_worker
      FROM public.missionaries AS m
     WHERE m.tenant_id = v_ctx.tenant_id
       AND m.party_id = p_party_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'No worker with that id in this organization' USING ERRCODE = 'P0002';
    END IF;
    IF EXISTS (
         SELECT 1
           FROM public.account_links AS al
          WHERE al.tenant_id = v_ctx.tenant_id
            AND al.party_id = p_party_id
       ) THEN
      RAISE EXCEPTION 'This worker already has a login' USING ERRCODE = '55006';
    END IF;
    v_party := p_party_id;
    v_worker_id := v_worker.id;
  ELSE
    SELECT w.party_id, w.assignment_id
      INTO v_party, v_worker_id
      FROM private.insert_worker(v_ctx.tenant_id, v_display, p_legal_entity_id) AS w;

    INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
    VALUES (
      v_ctx.tenant_id,
      v_ctx.actor_id,
      'worker_created',
      'party',
      v_party::TEXT,
      pg_catalog.jsonb_build_object(
        'reason', v_reason,
        'assignment_id', v_ctx.assignment_id,
        'worker_id', v_worker_id
      )
    );

    PERFORM tenant_guard.set_worker_identity(
      v_ctx.tenant_id, v_party, p_legal_name, p_real_country, p_precise_location,
      v_display, NULL, NULL, p_reason
    );
  END IF;

  SELECT i.invitation_id, i.selector, i.verifier, i.expires_at
    INTO v_issued
    FROM tenant_guard.issue_membership_invitation(
      v_ctx.tenant_id,
      v_email,
      'missionary'::authz.membership_role,
      NULL,
      false,
      'member_invite',
      'email',
      v_ctx.actor_id,
      v_reason,
      INTERVAL '7 days'
    ) AS i;

  UPDATE public.membership_invitations AS i
     SET party_id = v_party
   WHERE i.tenant_id = v_ctx.tenant_id
     AND i.id = v_issued.invitation_id;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'membership_invitation_issued',
    'membership_invitation',
    v_issued.invitation_id::TEXT,
    pg_catalog.jsonb_build_object(
      'reason', v_reason,
      'assignment_id', v_ctx.assignment_id,
      'invitation_id', v_issued.invitation_id,
      'email', v_email_norm,
      'role', 'missionary',
      'staff_role', NULL,
      'is_tenant_admin', false,
      'purpose', 'member_invite',
      'delivery_mode', 'email',
      'expires_at', v_issued.expires_at,
      'party_id', v_party,
      'worker_id', v_worker_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'invitation_id', v_issued.invitation_id,
    'tenant_id', tenant_guard.current_tenant_id(),
    'selector', v_issued.selector,
    'verifier', v_issued.verifier,
    'expires_at', v_issued.expires_at,
    'role', 'missionary',
    'staff_role', NULL,
    'is_tenant_admin', false,
    'party_id', v_party,
    'assignment_id', v_worker_id
  );
END;
$function$;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
CREATE OR REPLACE FUNCTION tenant_guard.save_ministry_update(p_tenant_id uuid, p_post_id uuid, p_title text, p_content text, p_media jsonb, p_visibility text, p_post_type text, p_publish boolean, p_expected_updated_at timestamp with time zone, p_expected_draft boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_ministry UUID;
  v_worker RECORD;
  v_post UUID;
  v_state TEXT;
  v_revision TIMESTAMPTZ;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, NULL);
  PERFORM tenant_guard.lock_live_assignment(v_ctx, NULL);
  v_ministry := tenant_guard.own_ministry(v_ctx);
  IF p_visibility IS NULL OR p_visibility NOT IN ('public', 'partners_only') THEN
    RAISE EXCEPTION 'Unknown visibility' USING ERRCODE = '22023';
  END IF;
  IF p_media IS NOT NULL AND pg_catalog.jsonb_typeof(p_media) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Media must be a list' USING ERRCODE = '22023';
  END IF;
  SELECT (
           SELECT CASE WHEN pg_catalog.count(*) = 1 THEN (pg_catalog.array_agg(link.user_id))[1] END
             FROM public.account_links AS link
            WHERE link.tenant_id = worker.tenant_id
              AND link.party_id = worker.party_id
         ) AS profile_id,
         worker.party_id
    INTO v_worker
    FROM public.missionaries AS worker
   WHERE worker.tenant_id = v_ctx.tenant_id
     AND worker.id = v_ministry;
  PERFORM 1
    FROM public.parties AS party
   WHERE party.tenant_id = v_ctx.tenant_id
     AND party.id = v_worker.party_id
     FOR SHARE;
  IF v_worker.profile_id IS DISTINCT FROM v_ctx.actor_id THEN
    RAISE EXCEPTION 'tenant_guard: the caller''s worker record is not linked to their sign-in'
      USING ERRCODE = '42501', HINT = 'worker_not_linked';
  END IF;
  IF p_post_id IS NOT NULL AND p_media IS NULL THEN
    p_media := private.retained_update_media(v_ctx.tenant_id, v_ministry, v_ctx.actor_id, p_post_id);
  END IF;
  PERFORM private.require_own_update_media(
    v_ctx.tenant_id, v_ministry, v_ctx.actor_id, p_content, p_media
  );
  IF p_post_id IS NULL THEN
    INSERT INTO public.posts (
      tenant_id, missionary_id, ministry_assignment_id, author_user_id, title, content,
      media, visibility, post_type, status
    )
    VALUES (
      v_ctx.tenant_id, v_worker.profile_id, v_ministry, v_ctx.actor_id, p_title, p_content,
      COALESCE(p_media, '[]'::JSONB), p_visibility, COALESCE(p_post_type, 'Update'),
      CASE WHEN p_publish THEN 'published' ELSE 'draft' END
    )
    RETURNING id, review_state, updated_at INTO v_post, v_state, v_revision;
  ELSE
    UPDATE public.posts AS post
       SET title = p_title,
           content = p_content,
           media = p_media,
           image_url = NULL,
           visibility = p_visibility,
           post_type = COALESCE(p_post_type, post.post_type),
           status = CASE WHEN p_publish THEN 'published' ELSE 'draft' END,
           updated_at = pg_catalog.now()
     WHERE post.id = p_post_id
       AND post.tenant_id = v_ctx.tenant_id
       AND post.ministry_assignment_id = v_ministry
       AND post.author_user_id = v_ctx.actor_id
       AND (p_expected_updated_at IS NULL OR post.updated_at = p_expected_updated_at)
       AND (p_expected_draft IS NOT TRUE OR post.status = 'draft')
    RETURNING post.id, post.review_state, post.updated_at INTO v_post, v_state, v_revision;
    IF v_post IS NULL THEN
      PERFORM 1
        FROM public.posts AS post
       WHERE post.id = p_post_id
         AND post.tenant_id = v_ctx.tenant_id
         AND post.ministry_assignment_id = v_ministry
         AND post.author_user_id = v_ctx.actor_id;
      IF FOUND THEN
        RAISE EXCEPTION 'Post changed since it was loaded' USING ERRCODE = '40001';
      END IF;
      RAISE EXCEPTION 'tenant_guard: the update is not the caller''s own'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  IF v_state = 'approved' THEN
    PERFORM private.record_media_uses(v_ctx.tenant_id, v_post, v_ctx.actor_id);
  END IF;
  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'ministry_update.submit',
    'post',
    v_post::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'ministry_assignment_id', v_ministry,
      'review_state', v_state,
      'published', COALESCE(p_publish, false)
    )
  );
  RETURN pg_catalog.jsonb_build_object('id', v_post, 'revision', v_revision);
END;
$function$;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
CREATE OR REPLACE FUNCTION tenant_guard.submit_ministry_update(p_tenant_id uuid, p_post_id uuid, p_title text, p_content text, p_media jsonb, p_visibility text, p_post_type text, p_publish boolean, p_expected_updated_at timestamp with time zone, p_expected_draft boolean)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_ministry UUID;
  v_worker RECORD;
  v_post UUID;
  v_state TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, NULL);
  PERFORM tenant_guard.lock_live_assignment(v_ctx, NULL);
  v_ministry := tenant_guard.own_ministry(v_ctx);
  IF p_visibility IS NULL OR p_visibility NOT IN ('public', 'partners_only') THEN
    RAISE EXCEPTION 'Unknown visibility' USING ERRCODE = '22023';
  END IF;
  IF p_media IS NOT NULL AND pg_catalog.jsonb_typeof(p_media) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Media must be a list' USING ERRCODE = '22023';
  END IF;
  SELECT (
           SELECT CASE WHEN pg_catalog.count(*) = 1 THEN (pg_catalog.array_agg(link.user_id))[1] END
             FROM public.account_links AS link
            WHERE link.tenant_id = worker.tenant_id
              AND link.party_id = worker.party_id
         ) AS profile_id,
         worker.party_id
    INTO v_worker
    FROM public.missionaries AS worker
   WHERE worker.tenant_id = v_ctx.tenant_id
     AND worker.id = v_ministry;
  PERFORM 1
    FROM public.parties AS party
   WHERE party.tenant_id = v_ctx.tenant_id
     AND party.id = v_worker.party_id
     FOR SHARE;
  IF v_worker.profile_id IS DISTINCT FROM v_ctx.actor_id THEN
    RAISE EXCEPTION 'tenant_guard: the caller''s worker record is not linked to their sign-in'
      USING ERRCODE = '42501', HINT = 'worker_not_linked';
  END IF;
  IF p_post_id IS NOT NULL AND p_media IS NULL THEN
    p_media := private.retained_update_media(v_ctx.tenant_id, v_ministry, v_ctx.actor_id, p_post_id);
  END IF;
  PERFORM private.require_own_update_media(
    v_ctx.tenant_id, v_ministry, v_ctx.actor_id, p_content, p_media
  );
  IF p_post_id IS NULL THEN
    INSERT INTO public.posts (
      tenant_id, missionary_id, ministry_assignment_id, author_user_id, title, content,
      media, visibility, post_type, status
    )
    VALUES (
      v_ctx.tenant_id, v_worker.profile_id, v_ministry, v_ctx.actor_id, p_title, p_content,
      COALESCE(p_media, '[]'::JSONB), p_visibility, COALESCE(p_post_type, 'Update'),
      CASE WHEN p_publish THEN 'published' ELSE 'draft' END
    )
    RETURNING id, review_state INTO v_post, v_state;
  ELSE
    UPDATE public.posts AS post
       SET title = p_title,
           content = p_content,
           media = p_media,
           image_url = NULL,
           visibility = p_visibility,
           post_type = COALESCE(p_post_type, post.post_type),
           status = CASE WHEN p_publish THEN 'published' ELSE 'draft' END,
           updated_at = pg_catalog.now()
     WHERE post.id = p_post_id
       AND post.tenant_id = v_ctx.tenant_id
       AND post.ministry_assignment_id = v_ministry
       AND post.author_user_id = v_ctx.actor_id
       AND (p_expected_updated_at IS NULL OR post.updated_at = p_expected_updated_at)
       AND (p_expected_draft IS NOT TRUE OR post.status = 'draft')
    RETURNING post.id, post.review_state INTO v_post, v_state;
    IF v_post IS NULL THEN
      PERFORM 1
        FROM public.posts AS post
       WHERE post.id = p_post_id
         AND post.tenant_id = v_ctx.tenant_id
         AND post.ministry_assignment_id = v_ministry
         AND post.author_user_id = v_ctx.actor_id;
      IF FOUND THEN
        RAISE EXCEPTION 'Post changed since it was loaded' USING ERRCODE = '40001';
      END IF;
      RAISE EXCEPTION 'tenant_guard: the update is not the caller''s own'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  IF v_state = 'approved' THEN
    PERFORM private.record_media_uses(v_ctx.tenant_id, v_post, v_ctx.actor_id);
  END IF;
  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'ministry_update.submit',
    'post',
    v_post::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'ministry_assignment_id', v_ministry,
      'review_state', v_state,
      'published', COALESCE(p_publish, false)
    )
  );
  RETURN v_post;
END;
$function$;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE TRIGGER wp5_assignment_children_after_insert
  AFTER INSERT ON public.missionaries
  FOR EACH ROW EXECUTE FUNCTION private.rederive_ministry_assignment_children();

CREATE OR REPLACE TRIGGER wp5_assignment_children_after_update
  AFTER UPDATE ON public.missionaries
  FOR EACH ROW
  WHEN (OLD.id IS DISTINCT FROM NEW.id
        OR OLD.tenant_id IS DISTINCT FROM NEW.tenant_id
        OR OLD.party_id IS DISTINCT FROM NEW.party_id)
  EXECUTE FUNCTION private.rederive_ministry_assignment_children();

CREATE OR REPLACE TRIGGER missionaries_withdraw_site_releases
  AFTER INSERT OR UPDATE OF party_id ON public.missionaries
  FOR EACH ROW WHEN (NEW.party_id IS NOT NULL)
  EXECUTE FUNCTION private.withdraw_site_releases_on_missionary_link();

CREATE OR REPLACE TRIGGER wp5_assignment_children_account_links
  AFTER INSERT OR DELETE OR UPDATE OF tenant_id, user_id, party_id ON public.account_links
  FOR EACH ROW EXECUTE FUNCTION private.rederive_ministry_assignment_children();

GRANT SELECT (party_id) ON public.missionaries TO authenticated;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
