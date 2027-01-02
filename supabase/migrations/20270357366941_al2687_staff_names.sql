-- LOCK-REVIEWED: issue=AL-2687 The DO blocks run only CREATE OR REPLACE FUNCTION. Their text names public.profiles because the function bodies read it; no table is locked or written.
-- AL-2687 (WP14, FR-124). Staff lists name a restricted or high-risk worker by
-- the public alias.
--
-- Six readers named a member by the profile of the login, whoever it was:
--   public.tenant_member_directory(uuid) and (uuid, uuid[]): Settings > Teams,
--     the CRM owner labels and the login labels of contributions;
--   public.support_member_names: the assignee of a support ticket;
--   public.admin_comment_authors: the authors in comment moderation;
--   tenant_guard.list_agents: the owner of an agent;
--   tenant_guard.list_agent_connections: who allowed a program.
--
-- private.withheld_member_names(uuid) is the rule the CRM notes already have
-- (private.crm_note_author_names), for a whole organization: every login of a
-- person whose own record there is neither standard nor sensitive, with the
-- public alias, or "Name withheld" without one. The six readers put that name
-- first. Support and comment moderation give it as the first name, with no last
-- name, and comment moderation gives no login photo for that person.
--
-- Everybody else keeps the name they had. Who may call each reader, the rows,
-- the other columns (the address in the member directory too), signatures,
-- owners and grants do not change. Legal names are read only through
-- public.reveal_worker_identity, which this file does not touch.
-- public.crm_missionary_labels needs nothing: 20270357366598 dropped it.
--
-- Each body is the one in the catalog with only these words changed. The file
-- stops when the body of a reader is not the one it was written for.
--
-- Locks: metadata only, on the six replaced functions. No row is read or
-- written. Apps and database can ship in either order.
--
-- Recovery. This file runs in one transaction. A second run fails at CREATE
-- FUNCTION (42723) and changes nothing. The check is true only once this file
-- has committed. Then follow docs/ops/release-job.md, "If the migration
-- committed but its ledger row is missing".
-- Check begins
-- SELECT pg_catalog.to_regprocedure('private.withheld_member_names(uuid)') IS NOT NULL AS committed;
-- Check ends
-- Version: 20270357366941.
--
-- Grants: docs/security/function-execute-grants/al-2687-staff-names.md.
-- Down: rollback_20270357366941_al2687_staff_names.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE FUNCTION private.withheld_member_names(p_tenant_id uuid)
RETURNS TABLE (user_id uuid, name text)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $function$
  SELECT login.user_id,
         COALESCE(pg_catalog.min(NULLIF(pg_catalog.btrim(t.public_alias), '')), 'Name withheld')
    FROM public.parties AS t
    JOIN public.account_links AS a ON a.tenant_id = t.tenant_id AND a.party_id = t.id
   CROSS JOIN LATERAL pg_catalog.unnest(private.person_logins(a.user_id)) AS login (user_id)
   WHERE t.tenant_id = p_tenant_id
     AND t.security_level NOT IN ('standard', 'sensitive')
   GROUP BY login.user_id;
$function$;

ALTER FUNCTION private.withheld_member_names(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.withheld_member_names(uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.withheld_member_names(uuid) TO tenant_guard;

COMMENT ON FUNCTION private.withheld_member_names(uuid) IS
  'AL-2687: every login of a person whose own record in the organization is restricted or high risk, with the name staff lists show for them: the public alias, or "Name withheld" without one. A login it does not return keeps its own name.';

-- Each reader must have the body this file was written for.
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

DO $patch$
DECLARE
  p record;
  v_body text;
BEGIN
  FOR p IN SELECT * FROM (VALUES
    ('public.tenant_member_directory(uuid)',
     $q$      COALESCE(
        NULLIF(pg_catalog.btrim(p.display_name), ''),$q$,
     $q$      COALESCE(
        withheld.name,
        NULLIF(pg_catalog.btrim(p.display_name), ''),$q$),
    ('public.tenant_member_directory(uuid)',
     $q$    LEFT JOIN public.profiles AS p ON p.user_id = m.user_id
$q$,
     $q$    LEFT JOIN public.profiles AS p ON p.user_id = m.user_id
    LEFT JOIN private.withheld_member_names(p_tenant_id) AS withheld ON withheld.user_id = m.user_id
$q$),
    ('public.tenant_member_directory(uuid,uuid[])',
     $q$           COALESCE(NULLIF(btrim(p.display_name), ''),$q$,
     $q$           COALESCE(withheld.name, NULLIF(btrim(p.display_name), ''),$q$),
    ('public.tenant_member_directory(uuid,uuid[])',
     $q$      FROM public.profiles p
$q$,
     $q$      FROM public.profiles p
      LEFT JOIN private.withheld_member_names(p_tenant_id) AS withheld ON withheld.user_id = p.user_id
$q$),
    ('public.support_member_names(uuid,uuid[])',
     $q$    SELECT p.id, p.first_name, p.last_name
      FROM public.profiles AS p
$q$,
     $q$    SELECT p.id, COALESCE(withheld.name, p.first_name),
           CASE WHEN withheld.name IS NULL THEN p.last_name END
      FROM public.profiles AS p
      LEFT JOIN private.withheld_member_names(p_tenant_id) AS withheld ON withheld.user_id = p.user_id
$q$),
    ('public.admin_comment_authors(uuid[])',
     $q$           p.first_name,
           p.last_name,
           p.full_name,
           CASE
$q$,
     $q$           COALESCE(withheld.name, p.first_name),
           CASE WHEN withheld.name IS NULL THEN p.last_name END,
           COALESCE(withheld.name, p.full_name),
           CASE
             WHEN withheld.name IS NOT NULL THEN NULL
$q$),
    ('public.admin_comment_authors(uuid[])',
     $q$      JOIN public.profiles AS p ON p.user_id = m.user_id
$q$,
     $q$      JOIN public.profiles AS p ON p.user_id = m.user_id
      LEFT JOIN private.withheld_member_names(v_tenant_id) AS withheld ON withheld.user_id = m.user_id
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
     $q$'owner_name', NULLIF(private.profile_display_name(owner.user_id), owner.user_id::TEXT),$q$,
     $q$'owner_name', COALESCE(withheld.name, NULLIF(private.profile_display_name(owner.user_id), owner.user_id::TEXT)),$q$),
    ('tenant_guard.list_agents(uuid,boolean,timestamp with time zone,uuid)',
     $q$     AND owner.id = page.owner_membership_id
$q$,
     $q$     AND owner.id = page.owner_membership_id
    LEFT JOIN private.withheld_member_names(v_ctx.tenant_id) AS withheld ON withheld.user_id = owner.user_id
$q$),
    ('tenant_guard.list_agent_connections(uuid,uuid)',
     $q$'allowed_by_name', NULLIF(private.profile_display_name(shown.user_id), shown.user_id::TEXT),$q$,
     $q$'allowed_by_name', COALESCE(withheld.name, NULLIF(private.profile_display_name(shown.user_id), shown.user_id::TEXT)),$q$),
    ('tenant_guard.list_agent_connections(uuid,uuid)',
     $q$    ) AS shown;
$q$,
     $q$    ) AS shown
    LEFT JOIN private.withheld_member_names(v_ctx.tenant_id) AS withheld ON withheld.user_id = shown.user_id;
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

NOTIFY pgrst, 'reload schema';
COMMIT;
