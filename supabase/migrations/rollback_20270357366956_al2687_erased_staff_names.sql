-- Down for 20270357366956_al2687_erased_staff_names.sql (AL-2687, AL-2683).
-- Run it after the down file of 20270357366957, and before those of 20270357366942,
-- 20270357366941 and the erase command.
-- It gives the three functions their former text and comments and drops the table.
--
-- It stops once a login is withheld. The links are gone by then, and this table is all
-- that still keeps the erased person's name out of the staff lists and Accounting.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE private.withheld_logins IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.withheld_logins) THEN
    RAISE EXCEPTION 'A protected person was erased. Keep this migration and fix forward.' USING ERRCODE = '55000';
  END IF;
END $$;

-- Each function must be as 20270357366956 left it.
DO $check$
DECLARE
  v_target record;
BEGIN
  FOR v_target IN
    SELECT * FROM (VALUES
      ('private.accounting_staff_name(uuid,uuid)', '81fc236fd75244f4a03bad705e522c97'),
      ('private.erase_person(uuid,uuid,uuid,uuid,uuid,text)', '6619074566d8f5e88bb8f06added8297'),
      ('private.withheld_member_names(uuid)', 'fd38c15cec2b55a7236b3717da63b232')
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
     $b$  PERFORM private.withhold_logins(p_tenant_id, v_parties, v_linked);
  DELETE FROM public.account_links AS a WHERE a.tenant_id = p_tenant_id AND a.party_id = ANY (v_parties);
$b$,
     $a$  DELETE FROM public.account_links AS a WHERE a.tenant_id = p_tenant_id AND a.party_id = ANY (v_parties);
$a$),
    ('private.withheld_member_names(uuid)',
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
$b$,
     $a$         COALESCE(pg_catalog.min(NULLIF(pg_catalog.btrim(t.public_alias), '')), 'Name withheld')
    FROM public.parties AS t
    JOIN public.account_links AS a ON a.tenant_id = t.tenant_id AND a.party_id = t.id
   CROSS JOIN LATERAL pg_catalog.unnest(private.person_logins(a.user_id)) AS login (user_id)
   WHERE t.tenant_id = p_tenant_id
     AND t.security_level NOT IN ('standard', 'sensitive')
$a$),
    ('private.accounting_staff_name(uuid,uuid)',
     $b$             LIMIT 1),
           (SELECT 'Name withheld'
             WHERE EXISTS (SELECT 1 FROM private.withheld_logins AS w
                            WHERE w.tenant_id = p_tenant_id
                              AND w.user_id = ANY (private.person_logins(p_user_id)))),
$b$,
     $a$             LIMIT 1),
$a$)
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
  'AL-2687: every login of a person whose own record in the organization is restricted or high risk, with the name staff lists show for them: the public alias, or "Name withheld" without one. A login it does not return keeps its own name.';
COMMENT ON FUNCTION private.accounting_staff_name(UUID, UUID) IS
  'The name Accounting shows for a login: the public alias of a protected worker of this organization, or Name withheld, and the profile''s name for everyone else. Null when there is no name, or outside the organization''s own command (AL-2687, FR-124).';

DROP FUNCTION private.withhold_logins(uuid, uuid[], uuid[]);
DROP TABLE private.withheld_logins;

COMMIT;
