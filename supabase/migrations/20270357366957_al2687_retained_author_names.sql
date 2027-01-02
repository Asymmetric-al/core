-- LOCK-REVIEWED: issue=AL-2687 The DO blocks run only CREATE OR REPLACE FUNCTION. Their text names public.parties and public.account_links because the function bodies read them; no table is locked or written.
-- AL-2687 (WP14, FR-124, ADR-0239): an erased protected worker's name also stays off what
-- they wrote or started.
--
-- 20270357366956 keeps the logins of an erased restricted or high-risk person in
-- private.withheld_logins. The staff lists and Accounting read it. Nine more readers had
-- their own check, through public.account_links, and showed the login name once the erasure
-- had removed the link:
--   private.crm_note_author_names: the author of a CRM note;
--   tenant_guard.import_person_name and tenant_guard.read_data_imports: who started,
--     renamed, confirmed or used an import or a saved mapping;
--   private.support_person_name: staff in Support, and in the access and audit lists;
--   private.support_reply_author: who signs a Support reply;
--   authz.post_comment_author_names: who commented on an update;
--   tenant_guard.read_expense_program: the reviewer of an Expense Program;
--   tenant_guard.read_submitted_expenses: the reviewer of a sent expense;
--   tenant_guard.read_reimbursements: who prepared a reimbursement package.
--
-- 1. private.withheld_login(organization, login) is the one rule: a row when the login
--    belongs to a restricted or high-risk person of that organization, with the public
--    alias, or when the organization withheld it in an erasure, without one. Each reader
--    keeps its own words for a name it does not show: 'Name withheld', or no name.
-- 2. private.person_parties gives the records merged with a record, in either direction,
--    as the erasure does. A login on a record merged with a protected one is now named by
--    the alias before the erasure too. That also holds for the staff lists and Accounting.
-- 3. A comment gave no name, outside a worker's own organization, for a person who is
--    protected in another one. It still gives none after that other one erased them.
-- 4. Support now withholds the name of protected staff who are not field workers, like
--    every other reader. The mark of a reply changes for them, so a reply that waits with
--    the old name is not sent. The mark of a field worker's reply stays as it was.
--
-- Authorship, stored rows, who may call each reader, its fields and grants do not change.
-- Another organization's answers change only where that organization itself has a merged,
-- protected record, and by point 3.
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
-- SELECT pg_catalog.to_regprocedure('private.withheld_login(uuid,uuid)') IS NOT NULL AS committed;
-- Check ends
-- Version: 20270357366957.
--
-- Grants: docs/security/function-execute-grants/al-2687-retained-author-names.md.
-- Down: rollback_20270357366957_al2687_retained_author_names.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE FUNCTION private.person_parties(p_tenant_id uuid, p_party_id uuid)
RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  WITH RECURSIVE up (id, into_id) AS (
    SELECT p.id, p.merged_into_party_id FROM public.parties AS p
     WHERE p.tenant_id = p_tenant_id AND p.id = p_party_id
    UNION
    SELECT p.id, p.merged_into_party_id FROM up
      JOIN public.parties AS p ON p.tenant_id = p_tenant_id AND p.id = up.into_id
  ), same (id) AS (
    SELECT up.id FROM up
    UNION
    SELECT p.id FROM same
      JOIN public.parties AS p ON p.tenant_id = p_tenant_id AND p.merged_into_party_id = same.id
  )
  SELECT same.id FROM same;
$$;
ALTER FUNCTION private.person_parties(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.person_parties(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.person_parties(uuid, uuid) TO tenant_guard;
COMMENT ON FUNCTION private.person_parties(uuid, uuid) IS
  'AL-2687: every record of the same person in the organization: the record itself, those it was merged into and those merged into any of them.';

CREATE FUNCTION private.withheld_login(p_tenant_id uuid, p_user_id uuid)
RETURNS TABLE (user_id uuid, public_alias text)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  WITH logins AS MATERIALIZED (SELECT private.person_logins(p_user_id) AS ids)
  SELECT p_user_id, pg_catalog.min(known.alias)
    FROM (
      SELECT NULLIF(pg_catalog.btrim(p.public_alias), '') AS alias
        FROM logins
        JOIN public.account_links AS l ON l.tenant_id = p_tenant_id AND l.user_id = ANY (logins.ids)
       CROSS JOIN LATERAL private.person_parties(l.tenant_id, l.party_id) AS same (id)
        JOIN public.parties AS p ON p.tenant_id = l.tenant_id AND p.id = same.id
       WHERE (p.security_level IN ('standard', 'sensitive')) IS NOT TRUE
      UNION ALL
      SELECT NULL
        FROM logins
        JOIN private.withheld_logins AS w ON w.tenant_id = p_tenant_id AND w.user_id = ANY (logins.ids)
    ) AS known
  HAVING pg_catalog.count(*) > 0;
$$;
ALTER FUNCTION private.withheld_login(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.withheld_login(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.withheld_login(uuid, uuid) TO tenant_guard;
COMMENT ON FUNCTION private.withheld_login(uuid, uuid) IS
  'AL-2687: one row when the organization does not show the name of this login, because its person is restricted or high risk there, or was when the organization erased them. public_alias is the name to show instead; null when there is none. No row: the login keeps its own name.';

-- Each function must have the body this file was written for.
DO $check$
DECLARE
  v_target record;
BEGIN
  FOR v_target IN
    SELECT * FROM (VALUES
      ('authz.post_comment_author_names(uuid)', '01b9390a018a060a64b401363af61c6e'),
      ('private.accounting_staff_name(uuid,uuid)', '81fc236fd75244f4a03bad705e522c97'),
      ('private.crm_note_author_names(uuid,uuid[])', '52e119a21d1c494962b66e4f145acee9'),
      ('private.support_person_name(uuid,uuid)', 'f29d310cacae07fb552e26ecb82300b3'),
      ('private.support_reply_author(uuid,uuid)', '77987bcc0ca97954467fa2495a29a7ac'),
      ('private.withheld_member_names(uuid)', 'fd38c15cec2b55a7236b3717da63b232'),
      ('tenant_guard.import_person_name(uuid,uuid)', '398cb6f43d9d73a03fd753eb0c630f75'),
      ('tenant_guard.read_data_imports(uuid,boolean,text,text,uuid,date,date,integer,integer)', 'ccea426d998eda4880650912d89a31b4'),
      ('tenant_guard.read_expense_program(uuid,uuid)', 'ee0d7baf421ea657f1c4c4e0466c9d1d'),
      ('tenant_guard.read_reimbursements(uuid,text,uuid,uuid)', '84281c4b9fb70b90d831223c25d2f9b4'),
      ('tenant_guard.read_submitted_expenses(uuid,uuid)', '6b73b04941163169ee291680cc5f3a34')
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
    ('private.withheld_member_names(uuid)',
     $q$        JOIN public.account_links AS a ON a.tenant_id = t.tenant_id AND a.party_id = t.id
$q$,
     $q$       CROSS JOIN LATERAL private.person_parties(t.tenant_id, t.id) AS same (id)
        JOIN public.account_links AS a ON a.tenant_id = t.tenant_id AND a.party_id = same.id
$q$),
    ('private.accounting_staff_name(uuid,uuid)',
     $q$              JOIN public.parties AS p ON p.tenant_id = l.tenant_id AND p.id = l.party_id
$q$,
     $q$             CROSS JOIN LATERAL private.person_parties(l.tenant_id, l.party_id) AS same (id)
              JOIN public.parties AS p ON p.tenant_id = l.tenant_id AND p.id = same.id
$q$),
    ('private.crm_note_author_names(uuid,uuid[])',
     $q$             pg_catalog.min(NULLIF(pg_catalog.btrim(t.public_alias), '')) AS alias
        FROM public.account_links AS a
        JOIN public.parties AS t ON t.tenant_id = a.tenant_id AND t.id = a.party_id
       WHERE a.tenant_id = p_tenant_id
         AND a.user_id = ANY (private.person_logins(COALESCE(p.user_id, w.profile_id)))
         AND (t.security_level IN ('standard', 'sensitive')) IS NOT TRUE
$q$,
     $q$             pg_catalog.min(h.public_alias) AS alias
        FROM private.withheld_login(p_tenant_id, COALESCE(p.user_id, w.profile_id)) AS h
$q$),
    ('tenant_guard.import_person_name(uuid,uuid)',
     $q$                SELECT FROM public.account_links AS l
                  JOIN public.parties AS p ON p.tenant_id = l.tenant_id AND p.id = l.party_id
                 WHERE l.tenant_id = p_tenant_id
                   AND l.user_id = ANY (private.person_logins(p_user_id))
                   AND (p.security_level IN ('standard', 'sensitive')) IS NOT TRUE) THEN NULL
$q$,
     $q$                SELECT FROM private.withheld_login(p_tenant_id, p_user_id)) THEN NULL
$q$),
    ('private.support_person_name(uuid,uuid)',
     $q$       ORDER BY k.id LIMIT 1) AS worker_id) AS w
$q$,
     $q$       ORDER BY k.id LIMIT 1) AS worker_id) AS w
    LEFT JOIN private.withheld_login(p_tenant_id, p_user_id) AS h ON true
$q$),
    ('private.support_person_name(uuid,uuid)',
     $q$  SELECT NULLIF(CASE
           WHEN w.worker_id IS NOT NULL$q$,
     $q$  SELECT NULLIF(CASE
           WHEN h.user_id IS NOT NULL THEN COALESCE(private.normalize_safety_text(h.public_alias), 'Name withheld')
           WHEN w.worker_id IS NOT NULL$q$),
    ('private.support_reply_author(uuid,uuid)',
     $q$ IS NULL) IS NOT TRUE) AS w ON true
$q$,
     $q$ IS NULL) IS NOT TRUE) AS w ON true
    LEFT JOIN LATERAL private.withheld_login(a.tenant_id, a.user_id) AS h ON true
   CROSS JOIN LATERAL (
      SELECT CASE WHEN h.user_id IS NOT NULL THEN private.normalize_safety_text(h.public_alias)
                  WHEN w.id IS NOT NULL THEN w.name
                  ELSE a.name END AS name) AS n
$q$),
    ('private.support_reply_author(uuid,uuid)',
     $q$         CASE WHEN w.id IS NULL THEN a.name ELSE w.name END,
         a.title,
         CASE WHEN w.id IS NULL THEN a.email END,
         CASE WHEN w.id IS NULL THEN a.avatar_url END,
         'worker_' || pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
           w.id::text || COALESCE(w.name, ''), 'UTF8')), 'hex')
    FROM$q$,
     $q$         n.name,
         a.title,
         CASE WHEN w.id IS NULL AND h.user_id IS NULL THEN a.email END,
         CASE WHEN w.id IS NULL AND h.user_id IS NULL THEN a.avatar_url END,
         'worker_' || pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
           COALESCE(w.id::text, 'withheld' || h.user_id::text) || COALESCE(n.name, ''), 'UTF8')), 'hex')
    FROM$q$),
    ('authz.post_comment_author_names(uuid)',
     $q$    ) AS lp
   ORDER BY cm.user_id;
$q$,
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
$q$),
    ('authz.post_comment_author_names(uuid)',
     $q$           WHEN lp.any_restricted THEN NULL
           WHEN lp.any_worker AND lp.ta_sole$q$,
     $q$           WHEN lp.any_restricted OR wh.anywhere THEN NULL
           WHEN lp.any_worker AND lp.ta_sole$q$),
    ('authz.post_comment_author_names(uuid)',
     $q$             lp.ta_sole_party_alias
           WHEN lp.any_worker THEN
             private.worker_public_name_for(cm.tenant_id, lp.ta_sole_assignment_id)
           WHEN lp.any_restricted THEN NULL
$q$,
     $q$             lp.ta_sole_party_alias
           WHEN wh.here THEN private.normalize_safety_text(wh.alias)
           WHEN lp.any_worker THEN
             private.worker_public_name_for(cm.tenant_id, lp.ta_sole_assignment_id)
           WHEN lp.any_restricted OR wh.anywhere THEN NULL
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
    ('tenant_guard.read_data_imports(uuid,boolean,text,text,uuid,date,date,integer,integer)',
     $q$                SELECT FROM public.account_links AS a
                  JOIN public.parties AS p ON p.tenant_id = a.tenant_id AND p.id = a.party_id
                 WHERE a.tenant_id = v_ctx.tenant_id
                   AND a.user_id = ANY (private.person_logins(s.created_by))
                   AND (p.security_level IN ('standard', 'sensitive')) IS NOT TRUE) AS is_protected
$q$,
     $q$                SELECT FROM private.withheld_login(v_ctx.tenant_id, s.created_by)) AS is_protected
$q$),
    ('tenant_guard.read_expense_program(uuid,uuid)',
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
$q$,
     $q$        LEFT JOIN LATERAL private.withheld_login(m.tenant_id, m.user_id) AS pa ON TRUE
$q$),
    ('tenant_guard.read_expense_program(uuid,uuid)',
     $q$               WHEN pa.security_level NOT IN ('standard', 'sensitive')
                 THEN COALESCE(NULLIF(pg_catalog.btrim(pa.public_alias), ''), 'Name withheld')
$q$,
     $q$               WHEN pa.user_id IS NOT NULL THEN COALESCE(pa.public_alias, 'Name withheld')
$q$),
    ('tenant_guard.read_submitted_expenses(uuid,uuid)',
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
$q$,
     $q$    LEFT JOIN LATERAL private.withheld_login(rm.tenant_id, rm.user_id) AS rp ON TRUE;
$q$),
    ('tenant_guard.read_submitted_expenses(uuid,uuid)',
     $q$                   WHEN rp.security_level NOT IN ('standard', 'sensitive')
                     THEN COALESCE(NULLIF(pg_catalog.btrim(rp.public_alias), ''), 'Name withheld')
$q$,
     $q$                   WHEN rp.user_id IS NOT NULL THEN COALESCE(rp.public_alias, 'Name withheld')
$q$),
    ('tenant_guard.read_reimbursements(uuid,text,uuid,uuid)',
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
$q$,
     $q$       LEFT JOIN LATERAL private.withheld_login(p.tenant_id, p.recorded_by) AS by_party ON TRUE
$q$),
    ('tenant_guard.read_reimbursements(uuid,text,uuid,uuid)',
     $q$                    WHEN by_party.security_level NOT IN ('standard', 'sensitive')
                      THEN COALESCE(NULLIF(pg_catalog.btrim(by_party.public_alias), ''), 'Name withheld')
$q$,
     $q$                    WHEN by_party.user_id IS NOT NULL THEN COALESCE(by_party.public_alias, 'Name withheld')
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

NOTIFY pgrst, 'reload schema';
COMMIT;
