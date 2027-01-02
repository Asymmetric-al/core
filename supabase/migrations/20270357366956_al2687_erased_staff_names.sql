-- LOCK-REVIEWED: issue=AL-2687 The DO block runs only CREATE OR REPLACE FUNCTION. Its text names public.parties and public.account_links because the function bodies read them; neither table is locked or written.
-- AL-2687 and AL-2683 (WP14, WP10, FR-124, ADR-0239): an erased protected worker's
-- login name stays out of the staff lists and Accounting.
--
-- private.withheld_member_names (20270357366941) and private.accounting_staff_name
-- (20270357366942) find a protected worker through public.account_links. An erasure
-- removes that link. A login that also serves another organization survives with its
-- name, and both then showed that name in the organization that had erased the person.
--
-- 1. private.withheld_logins keeps the organization and the login, and nothing else: no
--    name, alias, Party, reason or date. It is pseudonymous, not anonymous.
-- 2. private.erase_person calls private.withhold_logins just before it removes the
--    links. It writes when a record of the erased person, a merged one included, is
--    restricted or high risk. It covers each login that the two readers treated as that
--    person's (private.person_logins), because that relation can end later, when the auth
--    server deletes one of them. A donor login of another organization is left out.
-- 3. The two helpers ask the table as well. Such a login is shown as 'Name withheld'. A
--    live link to a protected record still gives the public alias of that record.
--
-- Authorship, ended memberships, posted facts and every other organization stay as they
-- are. An erased person who was neither restricted nor high risk is not affected. A login
-- stays withheld here when it is linked again to an ordinary record: what it wrote before
-- the erasure is still shown under the same login. Deleting the login at the auth server
-- for good removes its row. No command removes one.
--
-- This file opens neither door of erase_person. It stops if a protected person was erased
-- before it: their links are gone, so it cannot tell which logins to withhold.
--
-- Running release: it calls none of the new objects, and the three changed functions keep
-- their signatures, owners, grants and answers' fields.
--
-- Locks, until COMMIT: SHARE ROW EXCLUSIVE on tenants and auth.users for the foreign
-- keys of the new, empty table. Writes to them wait. Each wait is at most five seconds.
--
-- Recovery. This file runs in one transaction. A second run stops at CREATE TABLE
-- (42P07) and changes nothing. The check is true only once this file has committed. Then
-- follow docs/ops/release-job.md, "If the migration committed but its ledger row is
-- missing".
-- Check begins
-- SELECT pg_catalog.to_regclass('private.withheld_logins') IS NOT NULL AS committed;
-- Check ends
-- Version: 20270357366956.
--
-- Grants: docs/security/function-execute-grants/al-2687-erased-staff-names.md.
-- Down: rollback_20270357366956_al2687_erased_staff_names.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE TABLE private.withheld_logins (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  PRIMARY KEY (tenant_id, user_id)
);
CREATE INDEX withheld_logins_user_idx ON private.withheld_logins (user_id);
ALTER TABLE private.withheld_logins OWNER TO postgres;
ALTER TABLE private.withheld_logins ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.withheld_logins FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.withheld_logins FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.withheld_logins
  FOR SELECT TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()));
GRANT SELECT ON TABLE private.withheld_logins TO tenant_guard;
COMMENT ON TABLE private.withheld_logins IS
  'Logins whose name an organization no longer shows, because it erased the restricted or high-risk person who used them. It holds no name and no Party (AL-2687, ADR-0239).';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.erased_parties AS e
               JOIN public.parties AS p ON p.tenant_id = e.tenant_id AND p.id = e.party_id
              WHERE (p.security_level IN ('standard', 'sensitive')) IS NOT TRUE) THEN
    RAISE EXCEPTION 'A protected person was erased before their logins were withheld. Find those logins by hand first.'
      USING ERRCODE = '55000';
  END IF;
END $$;

CREATE FUNCTION private.withhold_logins(p_tenant_id uuid, p_party_ids uuid[], p_user_ids uuid[])
RETURNS void
LANGUAGE sql SET search_path = ''
AS $$
  INSERT INTO private.withheld_logins (tenant_id, user_id)
  SELECT DISTINCT p_tenant_id, u.id
    FROM pg_catalog.unnest(p_user_ids) AS linked (user_id)
   CROSS JOIN LATERAL pg_catalog.unnest(private.person_logins(linked.user_id)) AS login (user_id)
    JOIN auth.users AS u ON u.id = login.user_id
   WHERE EXISTS (SELECT 1 FROM public.parties AS p
                  WHERE p.tenant_id = p_tenant_id AND p.id = ANY (p_party_ids)
                    AND (p.security_level IN ('standard', 'sensitive')) IS NOT TRUE)
     AND NOT EXISTS (SELECT 1 FROM private.donor_logins AS d
                      WHERE d.user_id = u.id AND d.tenant_id <> p_tenant_id)
  ON CONFLICT (tenant_id, user_id) DO NOTHING;
$$;
ALTER FUNCTION private.withhold_logins(uuid, uuid[], uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.withhold_logins(uuid, uuid[], uuid[])
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
COMMENT ON FUNCTION private.withhold_logins(uuid, uuid[], uuid[]) IS
  'AL-2687: part of private.erase_person, before it removes the account links. Keeps every login of an erased restricted or high-risk person in private.withheld_logins.';

-- Each function must have the body this file was written for.
DO $check$
DECLARE
  v_target record;
BEGIN
  FOR v_target IN
    SELECT * FROM (VALUES
      ('private.accounting_staff_name(uuid,uuid)', '527e8b7edc634b86636b3457cdb30982'),
      ('private.erase_person(uuid,uuid,uuid,uuid,uuid,text)', 'b012e5771dbfde6a6c538b36df863de7'),
      ('private.withheld_member_names(uuid)', '9fbaff2712167924aaa837254972464b')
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

DO $patch$
DECLARE
  p record;
  v_def text;
BEGIN
  FOR p IN SELECT * FROM (VALUES
    ('private.erase_person(uuid,uuid,uuid,uuid,uuid,text)',
     $a$  DELETE FROM public.account_links AS a WHERE a.tenant_id = p_tenant_id AND a.party_id = ANY (v_parties);
$a$,
     $b$  PERFORM private.withhold_logins(p_tenant_id, v_parties, v_linked);
  DELETE FROM public.account_links AS a WHERE a.tenant_id = p_tenant_id AND a.party_id = ANY (v_parties);
$b$),
    ('private.withheld_member_names(uuid)',
     $a$         COALESCE(pg_catalog.min(NULLIF(pg_catalog.btrim(t.public_alias), '')), 'Name withheld')
    FROM public.parties AS t
    JOIN public.account_links AS a ON a.tenant_id = t.tenant_id AND a.party_id = t.id
   CROSS JOIN LATERAL pg_catalog.unnest(private.person_logins(a.user_id)) AS login (user_id)
   WHERE t.tenant_id = p_tenant_id
     AND t.security_level NOT IN ('standard', 'sensitive')
$a$,
     $b$         COALESCE(pg_catalog.min(known.alias), 'Name withheld')
    FROM (
      SELECT a.user_id, NULLIF(pg_catalog.btrim(t.public_alias), '') AS alias
        FROM public.parties AS t
        JOIN public.account_links AS a ON a.tenant_id = t.tenant_id AND a.party_id = t.id
       WHERE t.tenant_id = p_tenant_id
         AND t.security_level NOT IN ('standard', 'sensitive')
      UNION ALL
      SELECT w.user_id, NULL FROM private.withheld_logins AS w WHERE w.tenant_id = p_tenant_id
    ) AS known
   CROSS JOIN LATERAL pg_catalog.unnest(private.person_logins(known.user_id)) AS login (user_id)
$b$),
    ('private.accounting_staff_name(uuid,uuid)',
     $a$             LIMIT 1),
$a$,
     $b$             LIMIT 1),
           (SELECT 'Name withheld'
             WHERE EXISTS (SELECT 1 FROM private.withheld_logins AS w
                            WHERE w.tenant_id = p_tenant_id
                              AND w.user_id = ANY (private.person_logins(p_user_id)))),
$b$)
  ) AS v (target, old_text, new_text) LOOP
    v_def := pg_catalog.pg_get_functiondef(pg_catalog.to_regprocedure(p.target));
    IF v_def IS NULL
       OR pg_catalog.cardinality(pg_catalog.string_to_array(v_def, p.old_text)) <> 2 THEN
      RAISE EXCEPTION 'Unexpected definition of %', p.target;
    END IF;
    EXECUTE pg_catalog.replace(v_def, p.old_text, p.new_text);
  END LOOP;
END $patch$;

COMMENT ON FUNCTION private.withheld_member_names(uuid) IS
  'AL-2687: every login of a person whose own record in the organization is restricted or high risk, with the name staff lists show for them: the public alias, or "Name withheld" without one. A login that the organization withheld when it erased such a person is "Name withheld" too. A login it does not return keeps its own name.';
COMMENT ON FUNCTION private.accounting_staff_name(uuid, uuid) IS
  'The name Accounting shows for a login: the public alias of a protected worker of this organization, or Name withheld, also once the organization erased that worker, and the profile''s name for everyone else. Null when there is no name, or outside the organization''s own command (AL-2687, FR-124).';

COMMIT;
