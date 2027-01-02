-- Down for 20270357366963_al2687_remaining_staff_readers.sql (AL-2687).
-- Run it before the down file of 20270357366957: the changed readers ask its functions.
-- It gives the changed functions their former text and drops the two new ones.
--
-- It stops once a login is withheld. The former readers would show the erased person's name.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE private.withheld_logins IN SHARE ROW EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.withheld_logins) THEN
    RAISE EXCEPTION 'A protected person was erased. Keep this migration and fix forward.' USING ERRCODE = '55000';
  END IF;
END $$;

-- Each function must be as 20270357366963 left it.
DO $check$
DECLARE
  v_target record;
BEGIN
  FOR v_target IN
    SELECT * FROM (VALUES
      ('platform.tenant_operators(uuid)', '3e8dae701287751bfe2bf0a67f637032'),
      ('private.posted_gift_change_history(uuid,uuid)', '634342658a5815271f5fbb57a3ea3a84'),
      ('private.support_person_name(uuid,uuid)', '138f9fe98ba2bbdda07074a33d6b7c5c'),
      ('private.support_reply_author(uuid,uuid)', 'd52a3d18e6316de848f86f1121a34fd9'),
      ('private.support_staff(uuid,uuid)', '90f96f98262015d396ab6a3189311489'),
      ('public.member_care_directory_rows(uuid,uuid,integer)', '2e1556d3f78b7114ca02d6b5d0e80d20'),
      ('tenant_guard.add_sealed_care_entry(uuid,uuid,uuid,text,integer)', 'ea86a2a730f31322a8735050689cc5e8'),
      ('tenant_guard.add_sealed_care_file(uuid,uuid,uuid,text)', 'bec609712cc4d6c13cc43f5c940f6371'),
      ('tenant_guard.create_care_private_note(uuid,uuid,text)', '9fbde9ac5cd2d45efd26e60a1e3cdd80'),
      ('tenant_guard.create_care_thread_post(uuid,uuid,text)', '3ade59caa9bd83610bb26e5ef9659900'),
      ('tenant_guard.log_care_activity(uuid,uuid,text,text)', 'b331d9bbc250a6b7a569fe82c5a5fbd2'),
      ('tenant_guard.sealed_care_case(uuid,uuid,integer)', 'e931c7586e8fdf076c482ab9033fc06a'),
      ('tenant_guard.sealed_care_case_files(uuid,uuid,timestamp with time zone,uuid)', '587613b7ede978771be1dccd0463a141'),
      ('tenant_guard.sealed_care_case_log(uuid,uuid,timestamp with time zone,uuid)', 'ba138109af86d71e431f12f6691bfa0b'),
      ('tenant_guard.sealed_care_intake(uuid,uuid,integer)', '84d24ef57a9d214d197f26960149b6f3'),
      ('tenant_guard.sealed_care_people(uuid,uuid)', '122e110ae6cbbbc426a7ab71f0c9f5f1'),
      ('tenant_guard.sealed_care_receiving(uuid)', 'da1e6ef240a7b29fb6a269d1a9fc02dc'),
      ('tenant_guard.sealed_care_reviews(uuid)', 'ae457a6b3b802d67905fddde631289e2')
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
    ('platform.tenant_operators(uuid)',
     $q$                private.shown_staff_name(p_tenant_id, p.user_id, COALESCE(
                  NULLIF(pg_catalog.btrim(p.display_name), ''),
                  NULLIF(pg_catalog.btrim(p.full_name), ''),
                  NULLIF(pg_catalog.btrim(pg_catalog.concat_ws(' ', p.first_name, p.last_name)), '')
                )) AS display_name,
$q$,
     $q$                COALESCE(
                  NULLIF(pg_catalog.btrim(p.display_name), ''),
                  NULLIF(pg_catalog.btrim(p.full_name), ''),
                  NULLIF(pg_catalog.btrim(pg_catalog.concat_ws(' ', p.first_name, p.last_name)), '')
                ) AS display_name,
$q$),
    ('public.member_care_directory_rows(uuid,uuid,integer)',
     $q$      SELECT pr.avatar_url, pr.user_id
$q$,
     $q$      SELECT pr.avatar_url
$q$),
    ('public.member_care_directory_rows(uuid,uuid,integer)',
     $q$      CASE
        WHEN pa.security_level IN ('standard', 'sensitive') AND NOT pa.do_not_publish
         AND p.avatar_url IS NOT NULL
         AND NOT EXISTS (SELECT FROM private.withheld_login(m.tenant_id, p.user_id))
         AND NOT EXISTS (SELECT FROM private.unpublished_login(m.tenant_id, p.user_id))
        THEN p.avatar_url
      END,
$q$,
     $q$      p.avatar_url,
$q$),
    ('private.support_staff(uuid,uuid)',
     $q$           CASE WHEN NOT EXISTS (SELECT FROM private.withheld_login(p_tenant_id, live.id))
                 AND NOT EXISTS (SELECT FROM private.unpublished_login(p_tenant_id, live.id))
$q$,
     $q$           CASE WHEN NOT EXISTS (
             SELECT FROM public.account_links AS l
               JOIN public.missionaries AS w ON w.tenant_id = l.tenant_id AND w.party_id = l.party_id
               JOIN public.parties AS p ON p.tenant_id = w.tenant_id AND p.id = w.party_id
              WHERE l.tenant_id = p_tenant_id AND l.user_id = ANY (private.person_logins(live.id))
                AND (p.security_level IN ('standard', 'sensitive') AND NOT p.do_not_publish) IS NOT TRUE)
$q$),
    ('private.support_reply_author(uuid,uuid)',
     $q$'withheld' || COALESCE(h.user_id, u.user_id)::text$q$,
     $q$'withheld' || h.user_id::text$q$),
    ('private.support_reply_author(uuid,uuid)',
     $q$         CASE WHEN w.id IS NULL AND h.user_id IS NULL AND u.user_id IS NULL THEN a.email END,
         CASE WHEN w.id IS NULL AND h.user_id IS NULL AND u.user_id IS NULL THEN a.avatar_url END,
$q$,
     $q$         CASE WHEN w.id IS NULL AND h.user_id IS NULL THEN a.email END,
         CASE WHEN w.id IS NULL AND h.user_id IS NULL THEN a.avatar_url END,
$q$),
    ('private.support_reply_author(uuid,uuid)',
     $q$                  WHEN w.id IS NOT NULL THEN w.name
                  WHEN u.user_id IS NOT NULL THEN private.normalize_safety_text(u.public_alias)
                  ELSE a.name END AS name) AS n
$q$,
     $q$                  WHEN w.id IS NOT NULL THEN w.name
                  ELSE a.name END AS name) AS n
$q$),
    ('private.support_reply_author(uuid,uuid)',
     $q$    LEFT JOIN LATERAL private.withheld_login(a.tenant_id, a.user_id) AS h ON true
    LEFT JOIN LATERAL private.unpublished_login(a.tenant_id, a.user_id) AS u ON true
$q$,
     $q$    LEFT JOIN LATERAL private.withheld_login(a.tenant_id, a.user_id) AS h ON true
$q$),
    ('private.support_person_name(uuid,uuid)',
     $q$           WHEN u.user_id IS NOT NULL THEN COALESCE(private.normalize_safety_text(u.public_alias),
                                                    CASE WHEN w.worker_id IS NULL THEN 'Name withheld' END)
           WHEN w.worker_id IS NOT NULL THEN$q$,
     $q$           WHEN w.worker_id IS NOT NULL THEN$q$),
    ('private.support_person_name(uuid,uuid)',
     $q$    LEFT JOIN private.withheld_login(p_tenant_id, p_user_id) AS h ON true
    LEFT JOIN private.unpublished_login(p_tenant_id, p_user_id) AS u ON true
$q$,
     $q$    LEFT JOIN private.withheld_login(p_tenant_id, p_user_id) AS h ON true
$q$),
    ('private.posted_gift_change_history(uuid,uuid)',
     $q$      'author',private.shown_staff_name(p_tenant,n.actor_user_id,(SELECT NULLIF(pg_catalog.btrim(pg_catalog.concat_ws(' ',p.first_name,p.last_name)),'') FROM public.profiles p
        WHERE p.user_id=n.actor_user_id
          AND EXISTS (SELECT 1 FROM authz.memberships m WHERE m.user_id=p.user_id AND m.tenant_id=p_tenant)))) AS item
$q$,
     $q$      'author',(SELECT NULLIF(pg_catalog.btrim(pg_catalog.concat_ws(' ',p.first_name,p.last_name)),'') FROM public.profiles p
        WHERE p.user_id=n.actor_user_id
          AND EXISTS (SELECT 1 FROM authz.memberships m WHERE m.user_id=p.user_id AND m.tenant_id=p_tenant))) AS item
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
    ('tenant_guard.log_care_activity(uuid,uuid,text,text)',
     $q$private.shown_staff_name(v_ctx.tenant_id, v_ctx.actor_id, private.profile_display_name(v_ctx.actor_id))$q$,
     $q$private.profile_display_name(v_ctx.actor_id)$q$),
    ('tenant_guard.create_care_thread_post(uuid,uuid,text)',
     $q$private.shown_staff_name(v_ctx.tenant_id, v_ctx.actor_id, private.profile_display_name(v_ctx.actor_id))$q$,
     $q$private.profile_display_name(v_ctx.actor_id)$q$),
    ('tenant_guard.create_care_private_note(uuid,uuid,text)',
     $q$private.shown_staff_name(v_ctx.tenant_id, v_ctx.actor_id, private.profile_display_name(v_ctx.actor_id))$q$,
     $q$private.profile_display_name(v_ctx.actor_id)$q$),
    ('tenant_guard.add_sealed_care_file(uuid,uuid,uuid,text)',
     $q$private.shown_staff_name(v_ctx.tenant_id, v_ctx.actor_id, private.profile_display_name(v_ctx.actor_id))$q$,
     $q$private.profile_display_name(v_ctx.actor_id)$q$),
    ('tenant_guard.add_sealed_care_entry(uuid,uuid,uuid,text,integer)',
     $q$private.shown_staff_name(v_ctx.tenant_id, v_ctx.actor_id, private.profile_display_name(v_ctx.actor_id))$q$,
     $q$private.profile_display_name(v_ctx.actor_id)$q$),
    ('tenant_guard.sealed_care_intake(uuid,uuid,integer)',
     $q$private.shown_staff_name(v_ctx.tenant_id, reader.user_id, private.profile_display_name(reader.user_id))$q$,
     $q$private.profile_display_name(reader.user_id)$q$),
    ('tenant_guard.sealed_care_intake(uuid,uuid,integer)',
     $q$private.shown_staff_name(v_ctx.tenant_id, i.transferred_by, private.profile_display_name(i.transferred_by))$q$,
     $q$private.profile_display_name(i.transferred_by)$q$),
    ('tenant_guard.sealed_care_intake(uuid,uuid,integer)',
     $q$      SELECT m.*, agent.user_id AS agent_user_id
        FROM private.sealed_care_intake_messages AS m
        LEFT JOIN public.support_agents AS agent
          ON agent.tenant_id = m.tenant_id
         AND agent.id = m.original #>> '{message,author,id}'
         AND m.kind <> 'received'
$q$,
     $q$      SELECT m.*
        FROM private.sealed_care_intake_messages AS m
$q$),
    ('tenant_guard.sealed_care_intake(uuid,uuid,integer)',
     $q$'author_email', CASE
               WHEN NOT EXISTS (SELECT FROM private.withheld_login(v_ctx.tenant_id, page.agent_user_id))
               THEN page.author_email
             END,$q$,
     $q$'author_email', page.author_email,$q$),
    ('tenant_guard.sealed_care_intake(uuid,uuid,integer)',
     $q$'author_name', private.shown_staff_name(v_ctx.tenant_id, page.agent_user_id, page.author_name),$q$,
     $q$'author_name', page.author_name,$q$),
    ('tenant_guard.sealed_care_receiving(uuid)',
     $q$private.shown_staff_name(v_ctx.tenant_id, r.named_by, private.profile_display_name(r.named_by))$q$,
     $q$private.profile_display_name(r.named_by)$q$),
    ('tenant_guard.sealed_care_receiving(uuid)',
     $q$private.shown_staff_name(v_ctx.tenant_id, who.user_id, private.profile_display_name(who.user_id))$q$,
     $q$private.profile_display_name(who.user_id)$q$),
    ('tenant_guard.sealed_care_reviews(uuid)',
     $q$private.shown_staff_name(v_ctx.tenant_id, item.user_id, private.profile_display_name(item.user_id))$q$,
     $q$private.profile_display_name(item.user_id)$q$),
    ('tenant_guard.sealed_care_people(uuid,uuid)',
     $q$private.shown_staff_name(v_ctx.tenant_id, who.user_id, private.profile_display_name(who.user_id))$q$,
     $q$private.profile_display_name(who.user_id)$q$),
    ('tenant_guard.sealed_care_case_files(uuid,uuid,timestamp with time zone,uuid)',
     $q$f.byte_size, f.added_by, f.added_by_name_snapshot,$q$,
     $q$f.byte_size, f.added_by_name_snapshot,$q$),
    ('tenant_guard.sealed_care_case_files(uuid,uuid,timestamp with time zone,uuid)',
     $q$'added_by_name', private.shown_staff_name(v_ctx.tenant_id, page.added_by, page.added_by_name_snapshot),$q$,
     $q$'added_by_name', page.added_by_name_snapshot,$q$),
    ('tenant_guard.sealed_care_case_log(uuid,uuid,timestamp with time zone,uuid)',
     $q$private.shown_staff_name(v_ctx.tenant_id, page.person_user_id, private.profile_display_name(page.person_user_id))$q$,
     $q$private.profile_display_name(page.person_user_id)$q$),
    ('tenant_guard.sealed_care_case_log(uuid,uuid,timestamp with time zone,uuid)',
     $q$private.shown_staff_name(v_ctx.tenant_id, page.actor_user_id, private.profile_display_name(page.actor_user_id))$q$,
     $q$private.profile_display_name(page.actor_user_id)$q$),
    ('tenant_guard.sealed_care_case(uuid,uuid,integer)',
     $q$private.shown_staff_name(v_ctx.tenant_id, e.user_id, private.profile_display_name(e.user_id))$q$,
     $q$private.profile_display_name(e.user_id)$q$),
    ('tenant_guard.sealed_care_case(uuid,uuid,integer)',
     $q$private.shown_staff_name(v_ctx.tenant_id, pt.user_id, private.profile_display_name(pt.user_id))$q$,
     $q$private.profile_display_name(pt.user_id)$q$),
    ('tenant_guard.sealed_care_case(uuid,uuid,integer)',
     $q$en.corrects_no, en.author_user_id, en.author_name_snapshot,$q$,
     $q$en.corrects_no, en.author_name_snapshot,$q$),
    ('tenant_guard.sealed_care_case(uuid,uuid,integer)',
     $q$'author_name', private.shown_staff_name(v_ctx.tenant_id, page.author_user_id, page.author_name_snapshot),$q$,
     $q$'author_name', page.author_name_snapshot,$q$)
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
  'Member Care directory and detail reader (AL-2677 WP4b part 1; W4b-R4; AL-2678 WP5 rest part B; AL-2671 FR-38, FR-35). Requires active tenant scope matching p_tenant_id and care.access on the selected assignment; returns 0 rows and no count otherwise. A standard or sensitive worker is named by its Party''s display_name, never by its login. A worker at any other level has no full_name and is named by private.worker_public_name_for, as in public.admin_missionary_directory_rows. first_name and last_name are always NULL.';

DROP FUNCTION private.unpublished_login(uuid, uuid);
DROP FUNCTION private.shown_staff_name(uuid, uuid, text);
NOTIFY pgrst, 'reload schema';
COMMIT;
