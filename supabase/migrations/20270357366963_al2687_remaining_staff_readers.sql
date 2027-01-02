-- LOCK-REVIEWED: issue=AL-2687 The DO blocks run only CREATE OR REPLACE FUNCTION. Their text names tables because the function bodies read or write them; this file locks and writes no table.
-- AL-2687 (WP14, FR-124, FR-38 part (b), ADR-0239): the last staff readers that showed the
-- login name, address or photo of a protected or erased person.
--
-- 20270357366957 gave the readers it changed one rule, private.withheld_login. These had no
-- check, or looked only for field workers:
--   private.posted_gift_change_history: who changed a posted gift;
--   private.support_person_name and private.support_staff: staff in Support;
--   private.support_reply_author: who signs a Support reply;
--   public.member_care_directory_rows: the photo of the worker's login;
--   tenant_guard.sealed_care_case, sealed_care_case_log, sealed_care_case_files,
--     sealed_care_people, sealed_care_reviews, sealed_care_receiving and
--     sealed_care_intake: the care staff on a sealed case or conversation, and the Support
--     agents who wrote in a conversation that was handed over;
--   platform.tenant_operators: the platform operators who work in the organization.
--
-- 1. private.shown_staff_name(organization, login, name) gives the name back, or the public
--    alias, or 'Name withheld', when the organization withholds the name of the login.
-- 2. In Support a person who must not be published is withheld too, as a field worker was
--    already: private.unpublished_login finds them, with or without a worker record. Support
--    shows no address for anyone it withholds. So nobody can make such a person a new Support
--    agent, as for a field worker ("incomplete"). One who is an agent already signs a reply
--    with the public alias or no name, and without an address or a picture. The mark of their
--    reply changes, so a reply that waits with the old name is not sent. The mark of a field
--    worker's reply stays as it was.
-- 3. The Member Care directory gives a login photo only for a standard or sensitive worker
--    who may be published, on every record merged with theirs too, and never for a login that
--    is withheld.
-- 4. The five care commands that keep the author's name with what they write
--    (create_care_thread_post, create_care_private_note, log_care_activity,
--    add_sealed_care_entry and add_sealed_care_file) keep the name that may be shown.
-- 5. platform.tenant_operators hides the name but keeps the email address, as
--    public.tenant_member_directory does. The function answers only a platform operator with a
--    live staff assignment in the organization, and its route asks for a tenant administrator
--    too.
--
-- Stored rows do not change. Sealed readers hide an old stored name when they answer.
-- public.member_care_activities and public.member_care_private_notes are read as tables, so
-- a name stored there before this file, or before the person was protected, is still in them.
-- Who may call each reader, its fields and its grants do not change. Everybody else keeps the
-- name, address and photo they had.
--
-- Running release: the signatures and fields of the changed functions stay as they were.
--
-- Locks: metadata only, on the replaced functions. No row is read or written. Each wait
-- is at most five seconds.
--
-- Recovery. This file runs in one transaction. A second run stops at CREATE FUNCTION
-- (42723) and changes nothing. The check is true only once this file has committed. Then
-- follow docs/ops/release-job.md, "If the migration committed but its ledger row is
-- missing".
-- Check begins
-- SELECT pg_catalog.to_regprocedure('private.shown_staff_name(uuid,uuid,text)') IS NOT NULL AS committed;
-- Check ends
-- Version: 20270357366963.
--
-- Grants: docs/security/function-execute-grants/al-2687-remaining-staff-readers.md.
-- Down: rollback_20270357366963_al2687_remaining_staff_readers.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE FUNCTION private.shown_staff_name(p_tenant_id uuid, p_user_id uuid, p_name text)
RETURNS text
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT CASE WHEN h.user_id IS NULL THEN p_name ELSE COALESCE(h.public_alias, 'Name withheld') END
    FROM (VALUES (true)) AS one (row)
    LEFT JOIN private.withheld_login(p_tenant_id, p_user_id) AS h ON true;
$$;
ALTER FUNCTION private.shown_staff_name(uuid, uuid, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.shown_staff_name(uuid, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.shown_staff_name(uuid, uuid, text) TO tenant_guard;
COMMENT ON FUNCTION private.shown_staff_name(uuid, uuid, text) IS
  'AL-2687: the name staff of the organization may see for this login: p_name, or the public alias or "Name withheld" when private.withheld_login says that the organization withholds it.';

CREATE FUNCTION private.unpublished_login(p_tenant_id uuid, p_user_id uuid)
RETURNS TABLE (user_id uuid, public_alias text)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  WITH logins AS MATERIALIZED (SELECT private.person_logins(p_user_id) AS ids)
  SELECT p_user_id, pg_catalog.min(NULLIF(pg_catalog.btrim(p.public_alias), ''))
    FROM logins
    JOIN public.account_links AS l ON l.tenant_id = p_tenant_id AND l.user_id = ANY (logins.ids)
   CROSS JOIN LATERAL private.person_parties(l.tenant_id, l.party_id) AS same (id)
    JOIN public.parties AS p ON p.tenant_id = l.tenant_id AND p.id = same.id
   WHERE p.do_not_publish
  HAVING pg_catalog.count(*) > 0;
$$;
ALTER FUNCTION private.unpublished_login(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.unpublished_login(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.unpublished_login(uuid, uuid) TO tenant_guard;
COMMENT ON FUNCTION private.unpublished_login(uuid, uuid) IS
  'AL-2687: one row when a record of this login''s person in the organization must not be published, with the public alias or null. Support and the Member Care directory ask it next to private.withheld_login.';

-- Each function must have the body this file was written for.
DO $check$
DECLARE
  v_target record;
BEGIN
  FOR v_target IN
    SELECT * FROM (VALUES
      ('platform.tenant_operators(uuid)', '0d342b4941ddf2cb3ddd136e6117bb13'),
      ('private.posted_gift_change_history(uuid,uuid)', '65ad9cbb375793179923e332cb8b729e'),
      ('private.support_person_name(uuid,uuid)', '52a217abd6670e08009298db367fa51e'),
      ('private.support_reply_author(uuid,uuid)', '7623d2433a103acf5593e81209ef3af9'),
      ('private.support_staff(uuid,uuid)', '55c14663bb9df8f8e2b8314c19724640'),
      ('public.member_care_directory_rows(uuid,uuid,integer)', 'd389fcfe40de9cbffc70474d03593f0e'),
      ('tenant_guard.add_sealed_care_entry(uuid,uuid,uuid,text,integer)', '969f94862defbe0311b96c1ba239e5e1'),
      ('tenant_guard.add_sealed_care_file(uuid,uuid,uuid,text)', 'c3bb985cbb723ef3f574b9f8196e2391'),
      ('tenant_guard.create_care_private_note(uuid,uuid,text)', '952e50602716df28666123ff033e64db'),
      ('tenant_guard.create_care_thread_post(uuid,uuid,text)', '448c7dc57ebc69711a452f1ebc4068c2'),
      ('tenant_guard.log_care_activity(uuid,uuid,text,text)', '593c43318a6cfe268e5d1ba304019e29'),
      ('tenant_guard.sealed_care_case(uuid,uuid,integer)', '4ffe48fbaf53dbf6ff8ee6ada9a04f2e'),
      ('tenant_guard.sealed_care_case_files(uuid,uuid,timestamp with time zone,uuid)', 'bb7ba24dd88069d28dbce5fdea11aca9'),
      ('tenant_guard.sealed_care_case_log(uuid,uuid,timestamp with time zone,uuid)', 'de87ab615a89988ba4cb40c36f2935d8'),
      ('tenant_guard.sealed_care_intake(uuid,uuid,integer)', 'c58a58bcd6c56e4f043224b715e99ce4'),
      ('tenant_guard.sealed_care_people(uuid,uuid)', '7d02f3bf411127e1ded84302f7e5db4a'),
      ('tenant_guard.sealed_care_receiving(uuid)', '0768f804fa6ced40338243c81f73d127'),
      ('tenant_guard.sealed_care_reviews(uuid)', 'fcb4c5f74643bb90c8472608740ea862')
    ) AS r (signature, body)
  LOOP
    IF (SELECT pg_catalog.md5(p.prosrc)
          FROM pg_catalog.pg_proc AS p
         WHERE p.oid = pg_catalog.to_regprocedure(v_target.signature)) IS DISTINCT FROM v_target.body THEN
      RAISE EXCEPTION 'Unexpected definition of %', v_target.signature;
    END IF;
  END LOOP;
END
$check$;

-- Each piece must be in the function in force exactly once, or nothing changes.
DO $patch$
DECLARE
  p record;
  v_def text;
BEGIN
  FOR p IN SELECT * FROM (VALUES
    ('private.posted_gift_change_history(uuid,uuid)',
     $q$      'author',(SELECT NULLIF(pg_catalog.btrim(pg_catalog.concat_ws(' ',p.first_name,p.last_name)),'') FROM public.profiles p
        WHERE p.user_id=n.actor_user_id
          AND EXISTS (SELECT 1 FROM authz.memberships m WHERE m.user_id=p.user_id AND m.tenant_id=p_tenant))) AS item
$q$,
     $q$      'author',private.shown_staff_name(p_tenant,n.actor_user_id,(SELECT NULLIF(pg_catalog.btrim(pg_catalog.concat_ws(' ',p.first_name,p.last_name)),'') FROM public.profiles p
        WHERE p.user_id=n.actor_user_id
          AND EXISTS (SELECT 1 FROM authz.memberships m WHERE m.user_id=p.user_id AND m.tenant_id=p_tenant)))) AS item
$q$),
    ('private.support_person_name(uuid,uuid)',
     $q$    LEFT JOIN private.withheld_login(p_tenant_id, p_user_id) AS h ON true
$q$,
     $q$    LEFT JOIN private.withheld_login(p_tenant_id, p_user_id) AS h ON true
    LEFT JOIN private.unpublished_login(p_tenant_id, p_user_id) AS u ON true
$q$),
    ('private.support_person_name(uuid,uuid)',
     $q$           WHEN w.worker_id IS NOT NULL THEN$q$,
     $q$           WHEN u.user_id IS NOT NULL THEN COALESCE(private.normalize_safety_text(u.public_alias),
                                                    CASE WHEN w.worker_id IS NULL THEN 'Name withheld' END)
           WHEN w.worker_id IS NOT NULL THEN$q$),
    ('private.support_reply_author(uuid,uuid)',
     $q$    LEFT JOIN LATERAL private.withheld_login(a.tenant_id, a.user_id) AS h ON true
$q$,
     $q$    LEFT JOIN LATERAL private.withheld_login(a.tenant_id, a.user_id) AS h ON true
    LEFT JOIN LATERAL private.unpublished_login(a.tenant_id, a.user_id) AS u ON true
$q$),
    ('private.support_reply_author(uuid,uuid)',
     $q$                  WHEN w.id IS NOT NULL THEN w.name
                  ELSE a.name END AS name) AS n
$q$,
     $q$                  WHEN w.id IS NOT NULL THEN w.name
                  WHEN u.user_id IS NOT NULL THEN private.normalize_safety_text(u.public_alias)
                  ELSE a.name END AS name) AS n
$q$),
    ('private.support_reply_author(uuid,uuid)',
     $q$         CASE WHEN w.id IS NULL AND h.user_id IS NULL THEN a.email END,
         CASE WHEN w.id IS NULL AND h.user_id IS NULL THEN a.avatar_url END,
$q$,
     $q$         CASE WHEN w.id IS NULL AND h.user_id IS NULL AND u.user_id IS NULL THEN a.email END,
         CASE WHEN w.id IS NULL AND h.user_id IS NULL AND u.user_id IS NULL THEN a.avatar_url END,
$q$),
    ('private.support_reply_author(uuid,uuid)',
     $q$'withheld' || h.user_id::text$q$,
     $q$'withheld' || COALESCE(h.user_id, u.user_id)::text$q$),
    ('private.support_staff(uuid,uuid)',
     $q$           CASE WHEN NOT EXISTS (
             SELECT FROM public.account_links AS l
               JOIN public.missionaries AS w ON w.tenant_id = l.tenant_id AND w.party_id = l.party_id
               JOIN public.parties AS p ON p.tenant_id = w.tenant_id AND p.id = w.party_id
              WHERE l.tenant_id = p_tenant_id AND l.user_id = ANY (private.person_logins(live.id))
                AND (p.security_level IN ('standard', 'sensitive') AND NOT p.do_not_publish) IS NOT TRUE)
$q$,
     $q$           CASE WHEN NOT EXISTS (SELECT FROM private.withheld_login(p_tenant_id, live.id))
                 AND NOT EXISTS (SELECT FROM private.unpublished_login(p_tenant_id, live.id))
$q$),
    ('public.member_care_directory_rows(uuid,uuid,integer)',
     $q$      p.avatar_url,
$q$,
     $q$      CASE
        WHEN pa.security_level IN ('standard', 'sensitive') AND NOT pa.do_not_publish
         AND p.avatar_url IS NOT NULL
         AND NOT EXISTS (SELECT FROM private.withheld_login(m.tenant_id, p.user_id))
         AND NOT EXISTS (SELECT FROM private.unpublished_login(m.tenant_id, p.user_id))
        THEN p.avatar_url
      END,
$q$),
    ('public.member_care_directory_rows(uuid,uuid,integer)',
     $q$      SELECT pr.avatar_url
$q$,
     $q$      SELECT pr.avatar_url, pr.user_id
$q$),
    ('platform.tenant_operators(uuid)',
     $q$                COALESCE(
                  NULLIF(pg_catalog.btrim(p.display_name), ''),
                  NULLIF(pg_catalog.btrim(p.full_name), ''),
                  NULLIF(pg_catalog.btrim(pg_catalog.concat_ws(' ', p.first_name, p.last_name)), '')
                ) AS display_name,
$q$,
     $q$                private.shown_staff_name(p_tenant_id, p.user_id, COALESCE(
                  NULLIF(pg_catalog.btrim(p.display_name), ''),
                  NULLIF(pg_catalog.btrim(p.full_name), ''),
                  NULLIF(pg_catalog.btrim(pg_catalog.concat_ws(' ', p.first_name, p.last_name)), '')
                )) AS display_name,
$q$)
  ) AS v (target, old_text, new_text) LOOP
    v_def := pg_catalog.pg_get_functiondef(pg_catalog.to_regprocedure(p.target));
    IF v_def IS NULL
       OR pg_catalog.cardinality(pg_catalog.string_to_array(v_def, p.old_text)) <> 2 THEN
      RAISE EXCEPTION 'Unexpected definition of %', p.target;
    END IF;
    EXECUTE pg_catalog.replace(v_def, p.old_text, p.new_text);
  END LOOP;
END $patch$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

-- Each piece must be in the function in force exactly once, or nothing changes.
DO $patch$
DECLARE
  p record;
  v_def text;
BEGIN
  FOR p IN SELECT * FROM (VALUES
    ('tenant_guard.sealed_care_case(uuid,uuid,integer)',
     $q$'author_name', page.author_name_snapshot,$q$,
     $q$'author_name', private.shown_staff_name(v_ctx.tenant_id, page.author_user_id, page.author_name_snapshot),$q$),
    ('tenant_guard.sealed_care_case(uuid,uuid,integer)',
     $q$en.corrects_no, en.author_name_snapshot,$q$,
     $q$en.corrects_no, en.author_user_id, en.author_name_snapshot,$q$),
    ('tenant_guard.sealed_care_case(uuid,uuid,integer)',
     $q$private.profile_display_name(pt.user_id)$q$,
     $q$private.shown_staff_name(v_ctx.tenant_id, pt.user_id, private.profile_display_name(pt.user_id))$q$),
    ('tenant_guard.sealed_care_case(uuid,uuid,integer)',
     $q$private.profile_display_name(e.user_id)$q$,
     $q$private.shown_staff_name(v_ctx.tenant_id, e.user_id, private.profile_display_name(e.user_id))$q$),
    ('tenant_guard.sealed_care_case_log(uuid,uuid,timestamp with time zone,uuid)',
     $q$private.profile_display_name(page.actor_user_id)$q$,
     $q$private.shown_staff_name(v_ctx.tenant_id, page.actor_user_id, private.profile_display_name(page.actor_user_id))$q$),
    ('tenant_guard.sealed_care_case_log(uuid,uuid,timestamp with time zone,uuid)',
     $q$private.profile_display_name(page.person_user_id)$q$,
     $q$private.shown_staff_name(v_ctx.tenant_id, page.person_user_id, private.profile_display_name(page.person_user_id))$q$),
    ('tenant_guard.sealed_care_case_files(uuid,uuid,timestamp with time zone,uuid)',
     $q$'added_by_name', page.added_by_name_snapshot,$q$,
     $q$'added_by_name', private.shown_staff_name(v_ctx.tenant_id, page.added_by, page.added_by_name_snapshot),$q$),
    ('tenant_guard.sealed_care_case_files(uuid,uuid,timestamp with time zone,uuid)',
     $q$f.byte_size, f.added_by_name_snapshot,$q$,
     $q$f.byte_size, f.added_by, f.added_by_name_snapshot,$q$),
    ('tenant_guard.sealed_care_people(uuid,uuid)',
     $q$private.profile_display_name(who.user_id)$q$,
     $q$private.shown_staff_name(v_ctx.tenant_id, who.user_id, private.profile_display_name(who.user_id))$q$),
    ('tenant_guard.sealed_care_reviews(uuid)',
     $q$private.profile_display_name(item.user_id)$q$,
     $q$private.shown_staff_name(v_ctx.tenant_id, item.user_id, private.profile_display_name(item.user_id))$q$),
    ('tenant_guard.sealed_care_receiving(uuid)',
     $q$private.profile_display_name(who.user_id)$q$,
     $q$private.shown_staff_name(v_ctx.tenant_id, who.user_id, private.profile_display_name(who.user_id))$q$),
    ('tenant_guard.sealed_care_receiving(uuid)',
     $q$private.profile_display_name(r.named_by)$q$,
     $q$private.shown_staff_name(v_ctx.tenant_id, r.named_by, private.profile_display_name(r.named_by))$q$),
    ('tenant_guard.sealed_care_intake(uuid,uuid,integer)',
     $q$'author_name', page.author_name,$q$,
     $q$'author_name', private.shown_staff_name(v_ctx.tenant_id, page.agent_user_id, page.author_name),$q$),
    ('tenant_guard.sealed_care_intake(uuid,uuid,integer)',
     $q$'author_email', page.author_email,$q$,
     $q$'author_email', CASE
               WHEN NOT EXISTS (SELECT FROM private.withheld_login(v_ctx.tenant_id, page.agent_user_id))
               THEN page.author_email
             END,$q$),
    ('tenant_guard.sealed_care_intake(uuid,uuid,integer)',
     $q$      SELECT m.*
        FROM private.sealed_care_intake_messages AS m
$q$,
     $q$      SELECT m.*, agent.user_id AS agent_user_id
        FROM private.sealed_care_intake_messages AS m
        LEFT JOIN public.support_agents AS agent
          ON agent.tenant_id = m.tenant_id
         AND agent.id = m.original #>> '{message,author,id}'
         AND m.kind <> 'received'
$q$),
    ('tenant_guard.sealed_care_intake(uuid,uuid,integer)',
     $q$private.profile_display_name(i.transferred_by)$q$,
     $q$private.shown_staff_name(v_ctx.tenant_id, i.transferred_by, private.profile_display_name(i.transferred_by))$q$),
    ('tenant_guard.sealed_care_intake(uuid,uuid,integer)',
     $q$private.profile_display_name(reader.user_id)$q$,
     $q$private.shown_staff_name(v_ctx.tenant_id, reader.user_id, private.profile_display_name(reader.user_id))$q$),
    ('tenant_guard.add_sealed_care_entry(uuid,uuid,uuid,text,integer)',
     $q$private.profile_display_name(v_ctx.actor_id)$q$,
     $q$private.shown_staff_name(v_ctx.tenant_id, v_ctx.actor_id, private.profile_display_name(v_ctx.actor_id))$q$),
    ('tenant_guard.add_sealed_care_file(uuid,uuid,uuid,text)',
     $q$private.profile_display_name(v_ctx.actor_id)$q$,
     $q$private.shown_staff_name(v_ctx.tenant_id, v_ctx.actor_id, private.profile_display_name(v_ctx.actor_id))$q$),
    ('tenant_guard.create_care_private_note(uuid,uuid,text)',
     $q$private.profile_display_name(v_ctx.actor_id)$q$,
     $q$private.shown_staff_name(v_ctx.tenant_id, v_ctx.actor_id, private.profile_display_name(v_ctx.actor_id))$q$),
    ('tenant_guard.create_care_thread_post(uuid,uuid,text)',
     $q$private.profile_display_name(v_ctx.actor_id)$q$,
     $q$private.shown_staff_name(v_ctx.tenant_id, v_ctx.actor_id, private.profile_display_name(v_ctx.actor_id))$q$),
    ('tenant_guard.log_care_activity(uuid,uuid,text,text)',
     $q$private.profile_display_name(v_ctx.actor_id)$q$,
     $q$private.shown_staff_name(v_ctx.tenant_id, v_ctx.actor_id, private.profile_display_name(v_ctx.actor_id))$q$)
  ) AS v (target, old_text, new_text) LOOP
    v_def := pg_catalog.pg_get_functiondef(pg_catalog.to_regprocedure(p.target));
    IF v_def IS NULL
       OR pg_catalog.cardinality(pg_catalog.string_to_array(v_def, p.old_text)) <> 2 THEN
      RAISE EXCEPTION 'Unexpected definition of %', p.target;
    END IF;
    EXECUTE pg_catalog.replace(v_def, p.old_text, p.new_text);
  END LOOP;
END $patch$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMENT ON FUNCTION public.member_care_directory_rows(uuid, uuid, integer) IS
  'Member Care directory and detail reader (AL-2677 WP4b part 1; W4b-R4; AL-2678 WP5 rest part B; AL-2671 FR-38, FR-35). Requires active tenant scope matching p_tenant_id and care.access on the selected assignment; returns 0 rows and no count otherwise. A standard or sensitive worker is named by its Party''s display_name, never by its login. A worker at any other level has no full_name and is named by private.worker_public_name_for, as in public.admin_missionary_directory_rows. first_name and last_name are always NULL. avatar_url is the login photo of a standard or sensitive worker who may be published, and null for every other worker and for a login that private.withheld_login or private.unpublished_login finds (AL-2687).';

NOTIFY pgrst, 'reload schema';
COMMIT;
