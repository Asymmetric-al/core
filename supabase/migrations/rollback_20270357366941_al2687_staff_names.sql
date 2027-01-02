-- Down for 20270357366941_al2687_staff_names.sql.
-- Gives the six staff readers their former text and drops
-- private.withheld_member_names. Staff then see the login name of a restricted
-- or high-risk worker again, so on a database with real workers repair forward.
-- Every application release works with either text.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

-- Each function must be as 20270357366941 left it.
DO $check$
DECLARE
  v_reader RECORD;
BEGIN
  FOR v_reader IN
    SELECT * FROM (VALUES
      ('private.withheld_member_names(uuid)', '9fbaff2712167924aaa837254972464b'),
      ('public.admin_comment_authors(uuid[])', '5098caeb94d1d2ab1b7daa9fba4d6527'),
      ('public.support_member_names(uuid,uuid[])', 'fb19da849d06d36a00892ff0cde691bf'),
      ('public.tenant_member_directory(uuid)', '3273ec274604cb0f8b5cf8088310bc2e'),
      ('public.tenant_member_directory(uuid,uuid[])', 'dbe1566d33756af404aca46f0e1548ac'),
      ('tenant_guard.list_agent_connections(uuid,uuid)', '747a0affbf7c185c6f423e25d7eea5a2'),
      ('tenant_guard.list_agents(uuid,boolean,timestamp with time zone,uuid)', '39d1866886b1344a2de0f35e83c1ae81')
    ) AS r (signature, body)
  LOOP
    IF (SELECT pg_catalog.md5(p.prosrc)
          FROM pg_catalog.pg_proc AS p
         WHERE p.oid = pg_catalog.to_regprocedure(v_reader.signature)) IS DISTINCT FROM v_reader.body THEN
      RAISE EXCEPTION 'Unexpected definition of %', v_reader.signature;
    END IF;
  END LOOP;
END
$check$;

DO $patch$
DECLARE
  p record;
  v_body text;
BEGIN
  FOR p IN SELECT * FROM (VALUES
    ('public.tenant_member_directory(uuid)',
     $q$      COALESCE(
        withheld.name,
        NULLIF(pg_catalog.btrim(p.display_name), ''),$q$,
     $q$      COALESCE(
        NULLIF(pg_catalog.btrim(p.display_name), ''),$q$),
    ('public.tenant_member_directory(uuid)',
     $q$    LEFT JOIN public.profiles AS p ON p.user_id = m.user_id
    LEFT JOIN private.withheld_member_names(p_tenant_id) AS withheld ON withheld.user_id = m.user_id
$q$,
     $q$    LEFT JOIN public.profiles AS p ON p.user_id = m.user_id
$q$),
    ('public.tenant_member_directory(uuid,uuid[])',
     $q$           COALESCE(withheld.name, NULLIF(btrim(p.display_name), ''),$q$,
     $q$           COALESCE(NULLIF(btrim(p.display_name), ''),$q$),
    ('public.tenant_member_directory(uuid,uuid[])',
     $q$      FROM public.profiles p
      LEFT JOIN private.withheld_member_names(p_tenant_id) AS withheld ON withheld.user_id = p.user_id
$q$,
     $q$      FROM public.profiles p
$q$),
    ('public.support_member_names(uuid,uuid[])',
     $q$    SELECT p.id, COALESCE(withheld.name, p.first_name),
           CASE WHEN withheld.name IS NULL THEN p.last_name END
      FROM public.profiles AS p
      LEFT JOIN private.withheld_member_names(p_tenant_id) AS withheld ON withheld.user_id = p.user_id
$q$,
     $q$    SELECT p.id, p.first_name, p.last_name
      FROM public.profiles AS p
$q$),
    ('public.admin_comment_authors(uuid[])',
     $q$           COALESCE(withheld.name, p.first_name),
           CASE WHEN withheld.name IS NULL THEN p.last_name END,
           COALESCE(withheld.name, p.full_name),
           CASE
             WHEN withheld.name IS NOT NULL THEN NULL
$q$,
     $q$           p.first_name,
           p.last_name,
           p.full_name,
           CASE
$q$),
    ('public.admin_comment_authors(uuid[])',
     $q$      JOIN public.profiles AS p ON p.user_id = m.user_id
      LEFT JOIN private.withheld_member_names(v_tenant_id) AS withheld ON withheld.user_id = m.user_id
$q$,
     $q$      JOIN public.profiles AS p ON p.user_id = m.user_id
$q$)
  ) AS v(target, old_text, new_text) LOOP
    v_body := pg_catalog.pg_get_functiondef(p.target::regprocedure);
    IF pg_catalog.array_length(pg_catalog.string_to_array(v_body, p.old_text), 1) IS DISTINCT FROM 2 THEN
      RAISE EXCEPTION 'Unexpected definition of %', p.target;
    END IF;
    EXECUTE pg_catalog.replace(v_body, p.old_text, p.new_text);
  END LOOP;
END $patch$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DO $patch$
DECLARE
  p record;
  v_body text;
BEGIN
  FOR p IN SELECT * FROM (VALUES
    ('tenant_guard.list_agents(uuid,boolean,timestamp with time zone,uuid)',
     $q$'owner_name', COALESCE(withheld.name, NULLIF(private.profile_display_name(owner.user_id), owner.user_id::TEXT)),$q$,
     $q$'owner_name', NULLIF(private.profile_display_name(owner.user_id), owner.user_id::TEXT),$q$),
    ('tenant_guard.list_agents(uuid,boolean,timestamp with time zone,uuid)',
     $q$     AND owner.id = page.owner_membership_id
    LEFT JOIN private.withheld_member_names(v_ctx.tenant_id) AS withheld ON withheld.user_id = owner.user_id
$q$,
     $q$     AND owner.id = page.owner_membership_id
$q$),
    ('tenant_guard.list_agent_connections(uuid,uuid)',
     $q$'allowed_by_name', COALESCE(withheld.name, NULLIF(private.profile_display_name(shown.user_id), shown.user_id::TEXT)),$q$,
     $q$'allowed_by_name', NULLIF(private.profile_display_name(shown.user_id), shown.user_id::TEXT),$q$),
    ('tenant_guard.list_agent_connections(uuid,uuid)',
     $q$    ) AS shown
    LEFT JOIN private.withheld_member_names(v_ctx.tenant_id) AS withheld ON withheld.user_id = shown.user_id;
$q$,
     $q$    ) AS shown;
$q$)
  ) AS v(target, old_text, new_text) LOOP
    v_body := pg_catalog.pg_get_functiondef(p.target::regprocedure);
    IF pg_catalog.array_length(pg_catalog.string_to_array(v_body, p.old_text), 1) IS DISTINCT FROM 2 THEN
      RAISE EXCEPTION 'Unexpected definition of %', p.target;
    END IF;
    EXECUTE pg_catalog.replace(v_body, p.old_text, p.new_text);
  END LOOP;
END $patch$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

-- Each reader has the body it had before 20270357366941.
DO $check$
DECLARE
  v_reader RECORD;
BEGIN
  FOR v_reader IN
    SELECT * FROM (VALUES
      ('public.admin_comment_authors(uuid[])', '40810fc07971bab84445da31babef976'),
      ('public.support_member_names(uuid,uuid[])', '195bcd76143c864470ac91cca6d10fa0'),
      ('public.tenant_member_directory(uuid)', 'dc56bffe0a0c3ce4feb2aca629fedeac'),
      ('public.tenant_member_directory(uuid,uuid[])', '32df9fca69a5bd7c438292cc51c65ac9'),
      ('tenant_guard.list_agent_connections(uuid,uuid)', 'e5cfdc46ea3c659ef21aeb1a7b6ede71'),
      ('tenant_guard.list_agents(uuid,boolean,timestamp with time zone,uuid)', '43b563a8545f705367e6a2f337dcbd0a')
    ) AS r (signature, body)
  LOOP
    IF (SELECT pg_catalog.md5(p.prosrc)
          FROM pg_catalog.pg_proc AS p
         WHERE p.oid = pg_catalog.to_regprocedure(v_reader.signature)) IS DISTINCT FROM v_reader.body THEN
      RAISE EXCEPTION 'Unexpected definition of %', v_reader.signature;
    END IF;
  END LOOP;
END
$check$;

DROP FUNCTION private.withheld_member_names(uuid);

NOTIFY pgrst, 'reload schema';
COMMIT;
