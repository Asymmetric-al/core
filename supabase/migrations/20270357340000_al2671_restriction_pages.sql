-- AL-2671 (foundation review FR-82): a worker restriction says which live pages
-- it takes down, before it is made, and Core keeps the list until each page is
-- published again. Which pages go down does not change.
--
-- 1. One judge. private.judge_live_site_heads holds the page check that
--    private.withdraw_site_releases_for_parties ran in its UPDATE: the same
--    text, answering with each page and why it goes down ('unreadable',
--    'worker' or 'name'). The withdrawal and the preview both call it. Each passes
--    the workers whose restriction rises and the names withheld.
-- 2. The names as if the change were made. The body of
--    private.withheld_folded_names_for_parties moves to
--    private.withheld_folded_names_as_if, whose p_as_* arguments describe one
--    Party as if it already had that state. The first now calls the second
--    with none, so every other caller gets what it got before.
-- 3. private.restriction_rises is the expression that
--    private.withdraw_restricted_site_releases used to decide between the full
--    check and the check of names only. The preview asks it too.
-- 4. public.preview_worker_restriction(p_party_id, p_security_level,
--    p_public_alias, p_do_not_publish) lists the live pages that restriction
--    would take down. A NULL argument keeps the stored value, as in
--    restrict_worker_publication. It writes nothing and takes no lock, so a
--    page published in between can be missed: it informs, and nothing waits
--    for it.
-- 5. The record. The withdrawal now writes, in its one statement, an audit row
--    for each page (site_release.withdrawn, with the keys of the manual
--    command and the head's withdrawal_cause) and a row in
--    private.site_release_withdrawals for each page and restricted Party. All
--    staff read audit rows, so those name no worker, and no acting person when
--    that login belongs to one of the restricted Parties: a worker can take a
--    page down by changing their own name. Only the private table ties a page
--    to a worker.
-- 6. A page is still down while its head is withdrawn at the recorded
--    head_revision: every publish and every withdrawal raises that number.
--    public.worker_withdrawn_pages(p_party_id) lists them for one worker.
--    public.site_pages_withdrawn_for_safety() lists them for the site's
--    editors, without the worker, the title or the reason. safety_hold_lifted
--    is true when no recorded worker is still restricted, the release was not
--    taken down for an unreadable link, and worker safety does not hold back
--    the text of the page itself. It does not look at the pages this one links
--    to, and it says nothing about the other checks of a publish.
--
-- Access. The first two readers answer staff who hold
-- safety.restrict_publication, the third staff who hold web_studio.edit or
-- web_studio.publish; 42501 otherwise. All three read the request's selected
-- organization only.
--
-- Titles and addresses come from the released text. When one carries the legal
-- name of this worker, or of any worker now restricted, both are NULL
-- (private.screened_release_labels). The legal name stays behind its audited
-- reveal. site_releases.path has the "C" collation, under which the name fold
-- drops every letter outside ASCII, so that function reads it in the default.
--
-- Pages taken down before this file have no record and are on neither list.
-- EXPAND-EXCEPTION: Each REVOKE covers a function or table this file creates, before its grants, so the running release loses nothing. issue=AL-2671
--
-- Locks: catalog locks on the three replaced functions, and a brief SHARE ROW
-- EXCLUSIVE lock on public.tenants, public.parties, public.site_releases and
-- public.site_release_heads while the new, empty table's foreign keys are
-- created. No existing row is read or written. lock_timeout = '5s' stops
-- rather than queue behind traffic.
--
-- Recovery. This file runs in one transaction. A second run fails at its first
-- statement and changes nothing, because the functions it replaces are no
-- longer the text it expects. The check is true only once this file has
-- committed. Then follow docs/ops/release-job.md, "If the migration committed
-- but its ledger row is missing".
-- Check begins
--   SELECT to_regclass('private.site_release_withdrawals') IS NOT NULL
--      AND to_regprocedure('public.preview_worker_restriction(uuid,text,text,boolean)') IS NOT NULL
--      AND to_regprocedure('public.worker_withdrawn_pages(uuid)') IS NOT NULL
--      AND to_regprocedure('public.site_pages_withdrawn_for_safety()') IS NOT NULL
--      AND position('private.judge_live_site_heads(' IN pg_catalog.pg_get_functiondef(
--            'private.withdraw_site_releases_for_parties(uuid,uuid[],boolean)'::regprocedure)) > 0
--     AS committed;
-- Check ends
-- Version: 20270357340000.
--
-- Grants: docs/security/function-execute-grants/al-2671-r37b-restriction-pages.md.
-- Down: rollback_20270357340000_al2671_restriction_pages.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $check$
DECLARE
  v_expected RECORD;
BEGIN
  FOR v_expected IN
    SELECT * FROM (VALUES
      ('private.withheld_folded_names_for_parties(uuid,uuid[])', 'da4bba0794159741274ed74266368438'),
      ('private.withdraw_site_releases_for_parties(uuid,uuid[],boolean)', '21932947b614ca37096261f3cf285e06'),
      ('private.withdraw_restricted_site_releases()', 'a15f62641b0a9800c3ad12e8f6ec511d')
    ) AS f (signature, body)
  LOOP
    IF (SELECT pg_catalog.md5(p.prosrc)
          FROM pg_catalog.pg_proc AS p
         WHERE p.oid = pg_catalog.to_regprocedure(v_expected.signature)) IS DISTINCT FROM v_expected.body THEN
      RAISE EXCEPTION 'Unexpected definition of %', v_expected.signature;
    END IF;
  END LOOP;
END
$check$;

CREATE TABLE private.site_release_withdrawals (
  tenant_id UUID NOT NULL,
  head_id UUID NOT NULL,
  head_revision BIGINT NOT NULL,
  party_id UUID NOT NULL,
  release_id UUID NOT NULL,
  basis TEXT NOT NULL,
  withdrawn_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT site_release_withdrawals_pkey PRIMARY KEY (head_id, head_revision, party_id),
  CONSTRAINT site_release_withdrawals_basis_check CHECK (basis IN ('unreadable', 'worker', 'name')),
  CONSTRAINT site_release_withdrawals_tenant_id_fkey
    FOREIGN KEY (tenant_id) REFERENCES public.tenants (id) ON DELETE RESTRICT,
  CONSTRAINT site_release_withdrawals_head_fkey
    FOREIGN KEY (tenant_id, head_id) REFERENCES public.site_release_heads (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT site_release_withdrawals_release_fkey
    FOREIGN KEY (tenant_id, release_id) REFERENCES public.site_releases (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT site_release_withdrawals_party_same_tenant_fk
    FOREIGN KEY (tenant_id, party_id) REFERENCES public.parties (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX site_release_withdrawals_party_idx
  ON private.site_release_withdrawals (tenant_id, party_id);
COMMENT ON TABLE private.site_release_withdrawals IS
  'The Site documents a worker restriction took down, one row for each document and restricted Party: the release that was live, the head''s revision after the withdrawal, and why (AL-2671). The document is still down while its head is withdrawn at that revision. Written by private.withdraw_site_releases_for_parties. No request role reads it: it ties a page to a restricted worker.';
ALTER TABLE private.site_release_withdrawals ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.site_release_withdrawals FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.site_release_withdrawals
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.restriction_rises(p_old_level text, p_old_do_not_publish boolean, p_new_level text, p_new_do_not_publish boolean)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO ''
AS $function$
  SELECT (p_new_level = 'restricted' AND p_old_level NOT IN ('restricted', 'high_risk'))
      OR (p_new_level = 'high_risk' AND p_old_level IS DISTINCT FROM 'high_risk')
      OR (p_new_do_not_publish IS TRUE AND p_old_do_not_publish IS NOT TRUE);
$function$;
COMMENT ON FUNCTION private.restriction_rises(text, boolean, text, boolean) IS
  'Whether a Party''s change raises its restriction: into restricted, into high risk, or to do not publish (AL-2671). Then every page about the worker or linking to them is taken down, not only the pages that name them.';

CREATE FUNCTION private.withheld_folded_names_as_if(p_tenant_id uuid, p_party_ids uuid[], p_as_party uuid, p_as_level text, p_as_alias text, p_as_do_not_publish boolean)
 RETURNS text[]
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  WITH target_workers AS (
    SELECT p.party_id,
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
      FROM (
        SELECT s.id AS party_id,
               CASE WHEN s.id = p_as_party THEN p_as_level ELSE s.security_level END AS security_level,
               CASE WHEN s.id = p_as_party THEN p_as_alias ELSE s.public_alias END AS public_alias,
               CASE WHEN s.id = p_as_party THEN p_as_do_not_publish ELSE s.do_not_publish END AS do_not_publish
          FROM public.missionaries AS m
          JOIN public.parties AS s
            ON s.tenant_id = m.tenant_id
           AND s.id = m.party_id
         WHERE m.tenant_id = p_tenant_id
           AND (p_party_ids IS NULL OR s.id = ANY (p_party_ids))
      ) AS p
     WHERE p.do_not_publish IS TRUE OR p.security_level IN ('restricted', 'high_risk')
  ),
  raw_names AS (
    SELECT tw.party_id, tw.allowed_alias, tw.allowed_alias_slug, kn.raw_name
      FROM private.worker_known_names(
             p_tenant_id, ARRAY(SELECT t.party_id FROM target_workers AS t)
           ) AS kn
      JOIN target_workers AS tw
        ON tw.party_id = kn.party_id
    UNION ALL
    SELECT tw.party_id, tw.allowed_alias, tw.allowed_alias_slug, tw.public_alias AS raw_name
      FROM target_workers AS tw
     WHERE tw.do_not_publish IS TRUE
       AND tw.public_alias IS NOT NULL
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
COMMENT ON FUNCTION private.withheld_folded_names_as_if(uuid, uuid[], uuid, text, text, boolean) IS
  'The folded names the publish check withholds for restricted workers. p_as_party is read as if it had the level, alias and do-not-publish given; NULL reads every Party as stored (AL-2671).';

CREATE OR REPLACE FUNCTION private.withheld_folded_names_for_parties(p_tenant_id uuid, p_party_ids uuid[] DEFAULT NULL::uuid[])
 RETURNS text[]
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT private.withheld_folded_names_as_if(p_tenant_id, p_party_ids, NULL::uuid, NULL::text, NULL::text, NULL::boolean);
$function$;

CREATE FUNCTION private.judge_live_site_heads(p_tenant_id uuid, p_worker_ids uuid[], p_withheld_names text[])
 RETURNS TABLE(head_id uuid, release_id uuid, basis text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  WITH live AS MATERIALIZED (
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
     WHERE w.worker_id = ANY(p_worker_ids)
        OR p.do_not_publish IS TRUE
        OR ((l.doc_kind = 'navigation' OR l.reach = 'listed') AND p.security_level IN ('restricted', 'high_risk'))
  )
  SELECT l.head_id, l.release_id,
         CASE
           WHEN link.unreadable THEN 'unreadable'
           WHEN unsafe.head_id IS NOT NULL THEN 'worker'
           ELSE 'name'
         END
    FROM live AS l
    JOIN links AS link ON link.head_id = l.head_id
    LEFT JOIN unsafe_workers AS unsafe ON unsafe.head_id = l.head_id
   WHERE link.unreadable OR unsafe.head_id IS NOT NULL
      OR (pg_catalog.cardinality(p_withheld_names) > 0 AND EXISTS (
           SELECT 1
             FROM private.extract_screened_entries(l.doc_kind,
                    CASE WHEN l.doc_kind = 'page' THEN l.screened_path END, l.body) AS entry
             JOIN pg_catalog.unnest(p_withheld_names) AS wn(pat)
               ON pg_catalog.strpos(entry.line, wn.pat) > 0
         ));
$function$;
COMMENT ON FUNCTION private.judge_live_site_heads(uuid, uuid[], text[]) IS
  'The live Site documents that may not stay up, and why: ''unreadable'' has a link Core cannot check, ''worker'' is about or links to one of p_worker_ids or a worker who may not be shown there, ''name'' uses one of p_withheld_names (AL-2671).';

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
  v_actor UUID := authz.current_user_id();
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

  IF EXISTS (
    SELECT 1
      FROM public.account_links AS al
     WHERE al.tenant_id = p_tenant_id
       AND al.user_id = v_actor
       AND al.party_id = ANY (v_restricted_parties)
    UNION ALL
    SELECT 1
      FROM public.missionaries AS m
     WHERE m.tenant_id = p_tenant_id
       AND m.profile_id = v_actor
       AND m.party_id = ANY (v_restricted_parties)
    UNION ALL
    SELECT 1
      FROM public.donors AS d
     WHERE d.tenant_id = p_tenant_id
       AND d.profile_id = v_actor
       AND d.party_id = ANY (v_restricted_parties)
  ) THEN
    v_actor := NULL;
  END IF;

  WITH withdrawn AS (
    UPDATE public.site_release_heads AS h
       SET status = 'withdrawn',
           release_id = NULL,
           path = NULL,
           withdrawal_cause = CASE WHEN j.basis = 'unreadable' THEN 'manual' ELSE 'worker_restriction' END,
           head_revision = h.head_revision + 1,
           updated_at = pg_catalog.now()
      FROM private.judge_live_site_heads(
             p_tenant_id,
             CASE WHEN p_include_structural THEN v_workers ELSE '{}'::UUID[] END,
             private.withheld_folded_names_for_parties(p_tenant_id, NULL)
           ) AS j
     WHERE h.tenant_id = p_tenant_id
       AND h.id = j.head_id
       AND h.status = 'live'
       AND h.release_id = j.release_id
    RETURNING h.id, h.site_id, h.doc_kind, h.doc_id, h.locale, h.head_revision, h.withdrawal_cause, j.release_id, j.basis
  ),
  recorded AS (
    INSERT INTO private.site_release_withdrawals
      (tenant_id, head_id, head_revision, party_id, release_id, basis)
    SELECT p_tenant_id, w.id, w.head_revision, party.id, w.release_id, w.basis
      FROM withdrawn AS w
     CROSS JOIN pg_catalog.unnest(v_restricted_parties) AS party(id)
  )
  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  SELECT p_tenant_id, v_actor, 'site_release.withdrawn', 'site_release_head', w.id::TEXT,
         pg_catalog.jsonb_build_object(
           'site_id', w.site_id,
           'doc_kind', w.doc_kind,
           'doc_id', w.doc_id,
           'locale', w.locale,
           'withdrawn_release_id', w.release_id,
           'head_revision', w.head_revision,
           'cause', w.withdrawal_cause
         )
    FROM withdrawn AS w;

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

CREATE OR REPLACE FUNCTION private.withdraw_restricted_site_releases()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_escalated BOOLEAN;
BEGIN
  v_escalated :=
    private.restriction_rises(OLD.security_level, OLD.do_not_publish, NEW.security_level, NEW.do_not_publish);
  PERFORM private.withdraw_site_releases_for_parties(NEW.tenant_id, ARRAY[NEW.id], v_escalated);
  RETURN NULL;
END;
$function$;

CREATE FUNCTION private.screened_release_labels(p_tenant_id uuid, p_party_id uuid, p_release_ids uuid[])
 RETURNS TABLE(release_id uuid, title text, path text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  WITH legal_names AS MATERIALIZED (
    SELECT f.folded,
           pg_catalog.string_to_array(f.folded, ' ') AS words,
           private.web_address_segment_for_screening(pr.legal_name) AS segment
      FROM private.party_restricted AS pr
      JOIN public.parties AS p ON p.tenant_id = pr.tenant_id AND p.id = pr.party_id
     CROSS JOIN LATERAL (SELECT private.fold_name_for_screening(pr.legal_name) AS folded) AS f
     WHERE pr.tenant_id = p_tenant_id
       AND (p.id = p_party_id OR p.do_not_publish IS TRUE OR p.security_level IN ('restricted', 'high_risk'))
       AND f.folded <> ''
  ),
  labels AS (
    SELECT r.id,
           CASE WHEN r.doc_kind = 'navigation' THEN r.body->>'label' ELSE r.body->>'title' END AS title,
           r.path COLLATE pg_catalog."default" AS path
      FROM public.site_releases AS r
     WHERE r.tenant_id = p_tenant_id AND r.id = ANY (p_release_ids)
  )
  SELECT l.id,
         CASE WHEN NOT s.names_someone THEN l.title END,
         CASE WHEN NOT s.names_someone THEN l.path END
    FROM labels AS l
   CROSS JOIN LATERAL (
     SELECT EXISTS (
       SELECT 1
         FROM (
           SELECT private.fold_name_for_screening(
                    pg_catalog.concat_ws(' ', l.title, private.plain_link_text(l.path))
                  ) AS line
           UNION ALL
           SELECT a.line FROM private.screened_address_lines(l.path) AS a(line)
         ) AS t
         JOIN legal_names AS n
           ON n.words <@ pg_catalog.string_to_array(t.line, ' ')
           OR pg_catalog.strpos(t.line, n.folded) > 0
           OR (n.segment <> '' AND pg_catalog.strpos(t.line, '-' || n.segment || '-') > 0)
     ) AS names_someone
   ) AS s;
$function$;
COMMENT ON FUNCTION private.screened_release_labels(uuid, uuid, uuid[]) IS
  'The title and address of each of these releases, both NULL when they carry the legal name of p_party_id or of any worker who is restricted, high risk or not published (AL-2671).';

CREATE FUNCTION public.preview_worker_restriction(p_party_id uuid, p_security_level text, p_public_alias text, p_do_not_publish boolean)
 RETURNS TABLE(doc_kind text, doc_id uuid, site_id uuid, locale text, title text, path text, basis text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_tenant_id UUID := authz.current_tenant_id();
  v_party RECORD;
  v_level TEXT;
  v_alias TEXT;
  v_do_not_publish BOOLEAN;
  v_rises BOOLEAN;
  v_workers UUID[];
BEGIN
  IF v_tenant_id IS NULL OR authz.assignment_holds('safety.restrict_publication') IS NOT TRUE THEN
    RAISE EXCEPTION 'The caller does not hold the capability this list requires' USING ERRCODE = '42501';
  END IF;

  SELECT p.security_level, p.public_alias, p.do_not_publish
    INTO v_party
    FROM public.parties AS p
   WHERE p.tenant_id = v_tenant_id
     AND p.id = p_party_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No Party with that id in this organization' USING ERRCODE = 'P0002';
  END IF;

  v_level := COALESCE(p_security_level, v_party.security_level);
  v_alias := COALESCE(private.normalize_safety_text(p_public_alias), v_party.public_alias);
  v_do_not_publish := COALESCE(p_do_not_publish, v_party.do_not_publish);
  v_rises := private.restriction_rises(v_party.security_level, v_party.do_not_publish, v_level, v_do_not_publish);
  v_workers := ARRAY(
    SELECT m.id FROM public.missionaries AS m WHERE m.tenant_id = v_tenant_id AND m.party_id = p_party_id
  );

  IF pg_catalog.cardinality(v_workers) = 0
     OR NOT (v_do_not_publish OR v_level IN ('restricted', 'high_risk'))
     OR NOT (v_rises OR v_alias IS DISTINCT FROM v_party.public_alias) THEN
    RETURN;
  END IF;

  RETURN QUERY
    WITH judged AS MATERIALIZED (
      SELECT j.release_id, j.basis
        FROM private.judge_live_site_heads(
               v_tenant_id,
               CASE WHEN v_rises THEN v_workers ELSE '{}'::UUID[] END,
               private.withheld_folded_names_as_if(v_tenant_id, NULL, p_party_id, v_level, v_alias, v_do_not_publish)
             ) AS j
    )
    SELECT r.doc_kind, r.doc_id, r.site_id, r.locale, l.title, l.path, j.basis
      FROM judged AS j
      JOIN public.site_releases AS r
        ON r.tenant_id = v_tenant_id
       AND r.id = j.release_id
      JOIN private.screened_release_labels(
             v_tenant_id, p_party_id, ARRAY(SELECT g.release_id FROM judged AS g)
           ) AS l
        ON l.release_id = j.release_id
     ORDER BY r.doc_kind DESC, l.path COLLATE "C", r.doc_id;
END;
$function$;
COMMENT ON FUNCTION public.preview_worker_restriction(uuid, text, text, boolean) IS
  'The live pages and menus that restricting this worker this way would take down, and why, for staff who hold safety.restrict_publication in the request''s organization (42501 otherwise). NULL keeps the stored value. Writes nothing and takes no lock (AL-2671).';

CREATE FUNCTION public.worker_withdrawn_pages(p_party_id uuid)
 RETURNS TABLE(doc_kind text, doc_id uuid, site_id uuid, locale text, title text, path text, basis text, withdrawn_at timestamptz)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_tenant_id UUID := authz.current_tenant_id();
BEGIN
  IF v_tenant_id IS NULL OR authz.assignment_holds('safety.restrict_publication') IS NOT TRUE THEN
    RAISE EXCEPTION 'The caller does not hold the capability this list requires' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
    WITH down AS MATERIALIZED (
      SELECT h.doc_kind, h.doc_id, h.site_id, h.locale, w.release_id, w.basis, w.withdrawn_at
        FROM private.site_release_withdrawals AS w
        JOIN public.site_release_heads AS h
          ON h.tenant_id = w.tenant_id
         AND h.id = w.head_id
         AND h.head_revision = w.head_revision
         AND h.status = 'withdrawn'
       WHERE w.tenant_id = v_tenant_id
         AND w.party_id = p_party_id
    )
    SELECT d.doc_kind, d.doc_id, d.site_id, d.locale, l.title, l.path, d.basis, d.withdrawn_at
      FROM down AS d
      JOIN private.screened_release_labels(
             v_tenant_id, p_party_id, ARRAY(SELECT g.release_id FROM down AS g)
           ) AS l
        ON l.release_id = d.release_id
     ORDER BY d.withdrawn_at DESC, d.doc_kind DESC, l.path COLLATE "C", d.doc_id;
END;
$function$;
COMMENT ON FUNCTION public.worker_withdrawn_pages(uuid) IS
  'The pages and menus a restriction of this worker took down that nobody has published again, for staff who hold safety.restrict_publication in the request''s organization (42501 otherwise) (AL-2671).';

CREATE FUNCTION public.site_pages_withdrawn_for_safety()
 RETURNS TABLE(doc_kind text, doc_id uuid, site_id uuid, locale text, withdrawn_at timestamptz, safety_hold_lifted boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_tenant_id UUID := authz.current_tenant_id();
  v_withheld_names TEXT[];
BEGIN
  IF v_tenant_id IS NULL
     OR (authz.assignment_holds('web_studio.edit') OR authz.assignment_holds('web_studio.publish')) IS NOT TRUE THEN
    RAISE EXCEPTION 'The caller does not hold the capability this list requires' USING ERRCODE = '42501';
  END IF;

  v_withheld_names := private.withheld_folded_names_for_parties(v_tenant_id, NULL);

  RETURN QUERY
    WITH down AS MATERIALIZED (
      SELECT h.doc_kind, h.doc_id, h.site_id, h.locale, w.release_id, w.withdrawn_at,
             pg_catalog.bool_or(
               w.basis = 'unreadable' OR p.do_not_publish OR p.security_level IN ('restricted', 'high_risk')
             ) AS held
        FROM private.site_release_withdrawals AS w
        JOIN public.site_release_heads AS h
          ON h.tenant_id = w.tenant_id
         AND h.id = w.head_id
         AND h.head_revision = w.head_revision
         AND h.status = 'withdrawn'
        JOIN public.parties AS p
          ON p.tenant_id = w.tenant_id
         AND p.id = w.party_id
       WHERE w.tenant_id = v_tenant_id
       GROUP BY h.id, w.release_id, w.withdrawn_at
    )
    SELECT d.doc_kind, d.doc_id, d.site_id, d.locale, d.withdrawn_at,
           NOT d.held
             AND private.site_release_servable(
                   r.tenant_id,
                   r.referenced_worker_ids || r.ministry_assignment_id,
                   r.referenced_fund_ids || r.fund_id,
                   r.reach
                 )
             AND NOT EXISTS (
               SELECT 1
                 FROM pg_catalog.unnest(v_withheld_names) AS wn(pat)
                WHERE pg_catalog.strpos(r.screened_text, wn.pat) > 0
             )
      FROM down AS d
      JOIN public.site_releases AS r
        ON r.tenant_id = v_tenant_id
       AND r.id = d.release_id
     ORDER BY d.withdrawn_at DESC, d.doc_kind DESC, d.doc_id;
END;
$function$;
COMMENT ON FUNCTION public.site_pages_withdrawn_for_safety() IS
  'The pages and menus of the request''s organization that a worker restriction took down and nobody has published again, for staff who hold web_studio.edit or web_studio.publish (42501 otherwise). It names no worker, title or reason. safety_hold_lifted says that worker safety no longer holds back the text that was live. It does not look at the pages that text links to, and it does not say that publishing would succeed (AL-2671).';

REVOKE ALL ON FUNCTION
  private.restriction_rises(text, boolean, text, boolean),
  private.withheld_folded_names_as_if(uuid, uuid[], uuid, text, text, boolean),
  private.judge_live_site_heads(uuid, uuid[], text[]),
  private.screened_release_labels(uuid, uuid, uuid[]),
  public.preview_worker_restriction(uuid, text, text, boolean),
  public.worker_withdrawn_pages(uuid),
  public.site_pages_withdrawn_for_safety()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  public.preview_worker_restriction(uuid, text, text, boolean),
  public.worker_withdrawn_pages(uuid),
  public.site_pages_withdrawn_for_safety()
  TO authenticated;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
