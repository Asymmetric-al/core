-- Down for 20270357366957_al2687_retained_author_names.sql (AL-2687).
-- Run it before the down file of 20270357366956: the readers ask its table.
-- It gives the eleven functions their former text and drops the two new ones.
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

-- Each function must be as 20270357366957 left it.
DO $check$
DECLARE
  v_target record;
BEGIN
  FOR v_target IN
    SELECT * FROM (VALUES
      ('authz.post_comment_author_names(uuid)', '760ef0a310304593f400affbd7b2c7d9'),
      ('private.accounting_staff_name(uuid,uuid)', '6aa1e315dfb08f8687a4854b674ddd61'),
      ('private.crm_note_author_names(uuid,uuid[])', '29afa1496f201464428d3d368bd0b01d'),
      ('private.support_person_name(uuid,uuid)', '52a217abd6670e08009298db367fa51e'),
      ('private.support_reply_author(uuid,uuid)', '7623d2433a103acf5593e81209ef3af9'),
      ('private.withheld_member_names(uuid)', 'c8d96b3058c27f42db70296d9b237b70'),
      ('tenant_guard.import_person_name(uuid,uuid)', '8d658121d22c1f618fe1964906cff320'),
      ('tenant_guard.read_data_imports(uuid,boolean,text,text,uuid,date,date,integer,integer)', 'cf6c256502655d12583374ecdf11a563'),
      ('tenant_guard.read_expense_program(uuid,uuid)', '463bbb7841572c9cb95737551645c72a'),
      ('tenant_guard.read_reimbursements(uuid,text,uuid,uuid)', '1a513d6f61bc19de04fb6efc70c7fc15'),
      ('tenant_guard.read_submitted_expenses(uuid,uuid)', 'b8e22529352a73e8067a5d07ddcab97f')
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
    ('authz.post_comment_author_names(uuid)',
     $q$             lp.ta_sole_party_alias
           WHEN wh.here THEN private.normalize_safety_text(wh.alias)
           WHEN lp.any_worker THEN
             private.worker_public_name_for(cm.tenant_id, lp.ta_sole_assignment_id)
           WHEN lp.any_restricted OR wh.anywhere THEN NULL
$q$,
     $q$             lp.ta_sole_party_alias
           WHEN lp.any_worker THEN
             private.worker_public_name_for(cm.tenant_id, lp.ta_sole_assignment_id)
           WHEN lp.any_restricted THEN NULL
$q$),
    ('authz.post_comment_author_names(uuid)',
     $q$           WHEN lp.any_restricted OR wh.anywhere THEN NULL
           WHEN lp.any_worker AND lp.ta_sole$q$,
     $q$           WHEN lp.any_restricted THEN NULL
           WHEN lp.any_worker AND lp.ta_sole$q$),
    ('authz.post_comment_author_names(uuid)',
     $q$    ) AS lp
    CROSS JOIN LATERAL (
      SELECT pg_catalog.count(*) > 0 AS anywhere,
             pg_catalog.bool_or(org.tenant_id = cm.tenant_id) AS here,
             pg_catalog.min(h.public_alias) FILTER (WHERE org.tenant_id = cm.tenant_id) AS alias
        FROM (
          SELECT a.tenant_id FROM public.account_links AS a
           WHERE a.user_id = ANY (private.person_logins(cm.user_id))
          UNION
          SELECT e.tenant_id FROM private.withheld_logins AS e
           WHERE e.user_id = ANY (private.person_logins(cm.user_id))
        ) AS org
       CROSS JOIN LATERAL private.withheld_login(org.tenant_id, cm.user_id) AS h
    ) AS wh
   ORDER BY cm.user_id;
$q$,
     $q$    ) AS lp
   ORDER BY cm.user_id;
$q$),
    ('private.support_reply_author(uuid,uuid)',
     $q$         n.name,
         a.title,
         CASE WHEN w.id IS NULL AND h.user_id IS NULL THEN a.email END,
         CASE WHEN w.id IS NULL AND h.user_id IS NULL THEN a.avatar_url END,
         'worker_' || pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
           COALESCE(w.id::text, 'withheld' || h.user_id::text) || COALESCE(n.name, ''), 'UTF8')), 'hex')
    FROM$q$,
     $q$         CASE WHEN w.id IS NULL THEN a.name ELSE w.name END,
         a.title,
         CASE WHEN w.id IS NULL THEN a.email END,
         CASE WHEN w.id IS NULL THEN a.avatar_url END,
         'worker_' || pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
           w.id::text || COALESCE(w.name, ''), 'UTF8')), 'hex')
    FROM$q$),
    ('private.support_reply_author(uuid,uuid)',
     $q$ IS NULL) IS NOT TRUE) AS w ON true
    LEFT JOIN LATERAL private.withheld_login(a.tenant_id, a.user_id) AS h ON true
   CROSS JOIN LATERAL (
      SELECT CASE WHEN h.user_id IS NOT NULL THEN private.normalize_safety_text(h.public_alias)
                  WHEN w.id IS NOT NULL THEN w.name
                  ELSE a.name END AS name) AS n
$q$,
     $q$ IS NULL) IS NOT TRUE) AS w ON true
$q$),
    ('private.support_person_name(uuid,uuid)',
     $q$  SELECT NULLIF(CASE
           WHEN h.user_id IS NOT NULL THEN COALESCE(private.normalize_safety_text(h.public_alias), 'Name withheld')
           WHEN w.worker_id IS NOT NULL$q$,
     $q$  SELECT NULLIF(CASE
           WHEN w.worker_id IS NOT NULL$q$),
    ('private.support_person_name(uuid,uuid)',
     $q$       ORDER BY k.id LIMIT 1) AS worker_id) AS w
    LEFT JOIN private.withheld_login(p_tenant_id, p_user_id) AS h ON true
$q$,
     $q$       ORDER BY k.id LIMIT 1) AS worker_id) AS w
$q$),
    ('tenant_guard.import_person_name(uuid,uuid)',
     $q$                SELECT FROM private.withheld_login(p_tenant_id, p_user_id)) THEN NULL
$q$,
     $q$                SELECT FROM public.account_links AS l
                  JOIN public.parties AS p ON p.tenant_id = l.tenant_id AND p.id = l.party_id
                 WHERE l.tenant_id = p_tenant_id
                   AND l.user_id = ANY (private.person_logins(p_user_id))
                   AND (p.security_level IN ('standard', 'sensitive')) IS NOT TRUE) THEN NULL
$q$),
    ('private.crm_note_author_names(uuid,uuid[])',
     $q$             pg_catalog.min(h.public_alias) AS alias
        FROM private.withheld_login(p_tenant_id, COALESCE(p.user_id, w.profile_id)) AS h
$q$,
     $q$             pg_catalog.min(NULLIF(pg_catalog.btrim(t.public_alias), '')) AS alias
        FROM public.account_links AS a
        JOIN public.parties AS t ON t.tenant_id = a.tenant_id AND t.id = a.party_id
       WHERE a.tenant_id = p_tenant_id
         AND a.user_id = ANY (private.person_logins(COALESCE(p.user_id, w.profile_id)))
         AND (t.security_level IN ('standard', 'sensitive')) IS NOT TRUE
$q$),
    ('private.accounting_staff_name(uuid,uuid)',
     $q$             CROSS JOIN LATERAL private.person_parties(l.tenant_id, l.party_id) AS same (id)
              JOIN public.parties AS p ON p.tenant_id = l.tenant_id AND p.id = same.id
$q$,
     $q$              JOIN public.parties AS p ON p.tenant_id = l.tenant_id AND p.id = l.party_id
$q$),
    ('private.withheld_member_names(uuid)',
     $q$       CROSS JOIN LATERAL private.person_parties(t.tenant_id, t.id) AS same (id)
        JOIN public.account_links AS a ON a.tenant_id = t.tenant_id AND a.party_id = same.id
$q$,
     $q$        JOIN public.account_links AS a ON a.tenant_id = t.tenant_id AND a.party_id = t.id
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
    ('tenant_guard.read_reimbursements(uuid,text,uuid,uuid)',
     $q$                    WHEN by_party.user_id IS NOT NULL THEN COALESCE(by_party.public_alias, 'Name withheld')
$q$,
     $q$                    WHEN by_party.security_level NOT IN ('standard', 'sensitive')
                      THEN COALESCE(NULLIF(pg_catalog.btrim(by_party.public_alias), ''), 'Name withheld')
$q$),
    ('tenant_guard.read_reimbursements(uuid,text,uuid,uuid)',
     $q$       LEFT JOIN LATERAL private.withheld_login(p.tenant_id, p.recorded_by) AS by_party ON TRUE
$q$,
     $q$       LEFT JOIN LATERAL (
         SELECT record.security_level, record.public_alias
           FROM pg_catalog.unnest(private.person_logins(p.recorded_by)) AS login(user_id)
           JOIN public.account_links AS al
             ON al.tenant_id = p.tenant_id
            AND al.user_id = login.user_id
           JOIN public.parties AS record
             ON record.tenant_id = al.tenant_id
            AND record.id = al.party_id
          ORDER BY (record.security_level IN ('standard', 'sensitive')) IS TRUE, record.public_alias
          LIMIT 1
       ) AS by_party ON TRUE
$q$),
    ('tenant_guard.read_submitted_expenses(uuid,uuid)',
     $q$                   WHEN rp.user_id IS NOT NULL THEN COALESCE(rp.public_alias, 'Name withheld')
$q$,
     $q$                   WHEN rp.security_level NOT IN ('standard', 'sensitive')
                     THEN COALESCE(NULLIF(pg_catalog.btrim(rp.public_alias), ''), 'Name withheld')
$q$),
    ('tenant_guard.read_submitted_expenses(uuid,uuid)',
     $q$    LEFT JOIN LATERAL private.withheld_login(rm.tenant_id, rm.user_id) AS rp ON TRUE;
$q$,
     $q$    LEFT JOIN LATERAL (
      SELECT record.security_level, record.public_alias
        FROM pg_catalog.unnest(private.person_logins(rm.user_id)) AS login(user_id)
        JOIN public.account_links AS al
          ON al.tenant_id = rm.tenant_id
         AND al.user_id = login.user_id
        JOIN public.parties AS record
          ON record.tenant_id = al.tenant_id
         AND record.id = al.party_id
       ORDER BY (record.security_level IN ('standard', 'sensitive')) IS TRUE, record.public_alias
       LIMIT 1
    ) AS rp ON TRUE;
$q$),
    ('tenant_guard.read_expense_program(uuid,uuid)',
     $q$               WHEN pa.user_id IS NOT NULL THEN COALESCE(pa.public_alias, 'Name withheld')
$q$,
     $q$               WHEN pa.security_level NOT IN ('standard', 'sensitive')
                 THEN COALESCE(NULLIF(pg_catalog.btrim(pa.public_alias), ''), 'Name withheld')
$q$),
    ('tenant_guard.read_expense_program(uuid,uuid)',
     $q$        LEFT JOIN LATERAL private.withheld_login(m.tenant_id, m.user_id) AS pa ON TRUE
$q$,
     $q$        LEFT JOIN LATERAL (
          SELECT record.security_level, record.public_alias
            FROM pg_catalog.unnest(private.person_logins(m.user_id)) AS login(user_id)
            JOIN public.account_links AS al
              ON al.tenant_id = m.tenant_id
             AND al.user_id = login.user_id
            JOIN public.parties AS record
              ON record.tenant_id = al.tenant_id
             AND record.id = al.party_id
           ORDER BY (record.security_level IN ('standard', 'sensitive')) IS TRUE, record.public_alias
           LIMIT 1
        ) AS pa ON TRUE
$q$),
    ('tenant_guard.read_data_imports(uuid,boolean,text,text,uuid,date,date,integer,integer)',
     $q$                SELECT FROM private.withheld_login(v_ctx.tenant_id, s.created_by)) AS is_protected
$q$,
     $q$                SELECT FROM public.account_links AS a
                  JOIN public.parties AS p ON p.tenant_id = a.tenant_id AND p.id = a.party_id
                 WHERE a.tenant_id = v_ctx.tenant_id
                   AND a.user_id = ANY (private.person_logins(s.created_by))
                   AND (p.security_level IN ('standard', 'sensitive')) IS NOT TRUE) AS is_protected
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

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION private.withheld_login(uuid, uuid);
DROP FUNCTION private.person_parties(uuid, uuid);
NOTIFY pgrst, 'reload schema';
COMMIT;
