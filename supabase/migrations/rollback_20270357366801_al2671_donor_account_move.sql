-- Down for AL-2671. Return existing donor accounts before removing the command.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DO $order$
DECLARE
  v_hint CONSTANT TEXT := 'Undo every later migration first, newest first (20270357366857 through 20270357366850, '
    '20270357366844 through 20270357366840, 20270357366831 through 20270357366820, '
    '20270357366811 through 20270357366802). Expenses and Support mail need private.person_logins.';
BEGIN
  IF pg_catalog.to_regclass('private.expense_claims') IS NOT NULL THEN
    RAISE EXCEPTION 'later_expense_migrations_applied'
      USING ERRCODE = '55000', HINT = v_hint;
  END IF;
  IF pg_catalog.to_regprocedure('private.support_address_signs_in(uuid,text)') IS NOT NULL THEN
    RAISE EXCEPTION 'later_support_address_migrations_applied'
      USING ERRCODE = '55000', HINT = v_hint;
  END IF;
END
$order$;

LOCK TABLE private.donor_logins IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.donor_logins WHERE move_applied) THEN
    RAISE EXCEPTION 'Return moved donor accounts first';
  END IF;
END $$;

DO $patch$
DECLARE
  p record;
  v_body text;
BEGIN
  FOR p IN SELECT * FROM (VALUES
    ('private.crm_relationship_problem(uuid,uuid,uuid,uuid,text,boolean)',
     $q$      JOIN authz.memberships m ON m.tenant_id = l.tenant_id
        AND m.user_id = ANY (private.person_logins(l.user_id))$q$,
     $q$      JOIN authz.memberships m ON (m.tenant_id, m.user_id) = (l.tenant_id, l.user_id)$q$),
    ('public.crm_derived_roles(uuid,uuid)',
     $q$      JOIN authz.memberships m ON m.tenant_id = a.tenant_id
        AND m.user_id = ANY (private.person_logins(a.user_id))$q$,
     $q$      JOIN authz.memberships m ON m.tenant_id = a.tenant_id AND m.user_id = a.user_id$q$),
    ('private.crm_note_author_names(uuid,uuid[])',
     $q$         AND a.user_id = ANY (private.person_logins(COALESCE(p.user_id, w.profile_id)))$q$,
     $q$         AND a.user_id = COALESCE(p.user_id, w.profile_id)$q$),
    ('tenant_guard.import_person_name(uuid,uuid)',
     $q$                   AND l.user_id = ANY (private.person_logins(p_user_id))$q$,
     $q$                   AND l.user_id = p_user_id$q$),
    ('private.expense_reviewer_problem(uuid,uuid,uuid)',
     $q$                AND reviewer.user_id = ANY (private.person_logins(m.user_id))$q$,
     $q$                AND reviewer.user_id = m.user_id$q$),
    ('authz.post_comment_author_names(uuid)',
     $q$           WHERE al.user_id = ANY (private.person_logins(cm.user_id))
        ) AS linked$q$,
     $q$           WHERE al.user_id = cm.user_id
        ) AS linked$q$),
    ('private.support_reply_author(uuid,uuid)',
     $q$       WHERE l.tenant_id = a.tenant_id AND l.user_id = ANY (private.person_logins(a.user_id))$q$,
     $q$       WHERE l.tenant_id = a.tenant_id AND l.user_id = a.user_id$q$),
    ('private.support_reply_author(uuid,uuid)',
     $q$   ORDER BY a.id, w.id
   LIMIT 1;$q$,
     $q$   ORDER BY a.id
   LIMIT 1;$q$),
    ('private.hold_support_reply_author(uuid,uuid)',
     $q$    WHERE l.tenant_id = p_tenant_id AND l.user_id = ANY (private.person_logins(p_user_id))$q$,
     $q$    WHERE l.tenant_id = p_tenant_id AND l.user_id = p_user_id$q$),
    ('private.care_worker_is_user(uuid,uuid,uuid)',
     $q$           AND al.user_id = ANY (private.person_logins(p_user_id))$q$,
     $q$           AND al.user_id = p_user_id$q$),
    ('private.outside_journal_handover_state()',
     $q$                           WHERE (a.tenant_id, a.party_id) = (worker.tenant_id, worker.party_id)
                             AND a.user_id = ANY (private.person_logins(p.user_id)))$q$,
     $q$                           WHERE (a.tenant_id, a.party_id, a.user_id) = (worker.tenant_id, worker.party_id, p.user_id))$q$),
    ('private.outside_journal_handover_state()',
     $q$                           WHERE (a.tenant_id, a.party_id) = (worker.tenant_id, worker.party_id)
                             AND a.user_id = ANY (private.person_logins(e.user_id)))$q$,
     $q$                           WHERE (a.tenant_id, a.party_id, a.user_id) = (worker.tenant_id, worker.party_id, e.user_id))$q$),
    ('private.worker_known_names(uuid,uuid[])',
     $q$      ON prof.user_id = ANY (private.person_logins(al.user_id))
    CROSS JOIN LATERAL ($q$,
     $q$      ON prof.user_id = al.user_id
    CROSS JOIN LATERAL ($q$),
    ('private.withdraw_site_releases_on_profile_name()',
     $q$           AND al.user_id = ANY (private.person_logins(NEW.user_id))
           AND (al.user_id = NEW.user_id OR EXISTS (
             SELECT 1 FROM public.missionaries AS w
              WHERE w.tenant_id = al.tenant_id AND w.party_id = al.party_id))
$q$,
     $q$           AND al.user_id = NEW.user_id
$q$),
    ('private.withdraw_site_releases_for_parties(uuid,uuid[],boolean)',
     $q$           SELECT pg_catalog.unnest(private.person_logins(al.user_id))
             FROM public.account_links AS al
            WHERE$q$,
     $q$           SELECT al.user_id
             FROM public.account_links AS al
            WHERE$q$),
    ('private.withdraw_site_releases_for_parties(uuid,uuid[],boolean)',
     $q$       AND al.user_id = ANY (private.person_logins(v_actor))
$q$,
     $q$       AND al.user_id = v_actor
$q$),
    ('private.support_person_name(uuid,uuid)',
     $q$       WHERE l.tenant_id = p_tenant_id AND l.user_id = ANY (private.person_logins(p_user_id))
       ORDER BY k.id LIMIT 1) AS worker_id$q$,
     $q$       WHERE l.tenant_id = p_tenant_id AND l.user_id = p_user_id
       ORDER BY k.id LIMIT 1) AS worker_id$q$),
    ('private.support_staff(uuid,uuid)',
     $q$              WHERE l.tenant_id = p_tenant_id AND l.user_id = ANY (private.person_logins(live.id))
$q$,
     $q$              WHERE l.tenant_id = p_tenant_id AND l.user_id = live.id
$q$),
    ('public.donor_is_restricted_party(public.donors)',
     $q$  SELECT NOT EXISTS (
           SELECT 1
             FROM public.parties AS own_party
            WHERE own_party.tenant_id = p_donor.tenant_id
              AND own_party.id = p_donor.party_id
              AND own_party.security_level IN ('standard', 'sensitive')
         )
      OR EXISTS (
           SELECT 1
             FROM public.account_links AS mine
            CROSS JOIN LATERAL pg_catalog.unnest(private.person_logins(mine.user_id)) AS login (user_id)
             JOIN public.account_links AS al ON al.user_id = login.user_id
             JOIN public.parties AS pt
               ON pt.tenant_id = al.tenant_id AND pt.id = al.party_id
            WHERE mine.tenant_id = p_donor.tenant_id
              AND mine.party_id = p_donor.party_id
              AND (pt.security_level IN ('standard', 'sensitive')) IS NOT TRUE
         );$q$,
     $q$  WITH own_party AS (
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
         );$q$)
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
    ('tenant_guard.read_data_imports(uuid,boolean,text,text,uuid,date,date,integer,integer)',
     $q$                   AND a.user_id = ANY (private.person_logins(s.created_by))$q$,
     $q$                   AND a.user_id = s.created_by$q$),
    ('tenant_guard.read_expense_program(uuid,uuid)',
     $q$        LEFT JOIN LATERAL (
          SELECT record.security_level, record.public_alias
            FROM public.account_links AS al
            JOIN public.parties AS record
              ON record.tenant_id = al.tenant_id
             AND record.id = al.party_id
           WHERE al.tenant_id = m.tenant_id
             AND al.user_id = ANY (private.person_logins(m.user_id))
           ORDER BY (record.security_level IN ('standard', 'sensitive')) IS TRUE, record.public_alias
           LIMIT 1
        ) AS pa ON TRUE$q$,
     $q$        LEFT JOIN public.account_links AS al
          ON al.tenant_id = m.tenant_id
         AND al.user_id = m.user_id
        LEFT JOIN public.parties AS pa
          ON pa.tenant_id = al.tenant_id
         AND pa.id = al.party_id$q$),
    ('tenant_guard.save_field_support_person(uuid,jsonb,uuid,uuid)',
     $q$           AND own.user_id = ANY (private.person_logins(v_ctx.actor_id))$q$,
     $q$           AND own.user_id = v_ctx.actor_id$q$)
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
DROP TRIGGER keep_known_logins ON auth.users;
DROP TRIGGER keep_known_logins ON private.donor_logins;
DROP FUNCTION private.keep_known_logins();
DROP FUNCTION private.person_logins(uuid);
DROP INDEX private.donor_logins_moved_from_idx, private.donor_logins_known_logins_idx;

DROP TRIGGER change_moving_login ON auth.users;
DROP FUNCTION private.change_moving_login();
DROP FUNCTION private.move_donor_account_back(uuid,uuid,text,text);
DROP FUNCTION private.move_donor_account(uuid,uuid,uuid,text,text);
DROP FUNCTION private.transfer_donor_rights(uuid,uuid,uuid,boolean,text,text);
DROP FUNCTION private.prepare_donor_move(uuid,uuid,boolean,text,text);
DROP FUNCTION private.record_donor_move(uuid,uuid,uuid,text,boolean,text,text);
DROP FUNCTION private.lock_donor_move(uuid,uuid,boolean);
DROP FUNCTION private.donor_move_plan(uuid,boolean,uuid);
DROP FUNCTION private.finish_donor_reservations(uuid,boolean);
DROP FUNCTION private.donor_move_site(uuid);

CREATE OR REPLACE FUNCTION private.withdraw_site_releases_on_account_link()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.party_id IS NOT DISTINCT FROM OLD.party_id
     AND NEW.user_id IS NOT DISTINCT FROM OLD.user_id THEN
    RETURN NULL;
  END IF;
  PERFORM private.withdraw_site_releases_for_parties(NEW.tenant_id, ARRAY[NEW.party_id], FALSE);
  RETURN NULL;
END;
$$;

DELETE FROM private.donor_logins WHERE user_id IS NULL AND move_kind IS NOT NULL;
ALTER TABLE private.donor_logins
 DROP CONSTRAINT donor_move_target, DROP CONSTRAINT donor_move_kind,
 DROP CONSTRAINT donor_moved_from_source, DROP CONSTRAINT donor_moved_from_applied,
 DROP CONSTRAINT donor_move_source_fk,
 DROP CONSTRAINT donor_moved_from_fk, DROP COLUMN returning_to_mailbox,
 DROP COLUMN move_applied, DROP COLUMN move_actor, DROP COLUMN move_reason;
COMMIT;
