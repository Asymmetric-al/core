-- AL-2683 (WP10). Applies the identity and access decisions of the outside journal
-- again after a restore (20270357366952), and keeps what this database last saw in the
-- store.
--
-- private.outside_journal_apply_identity applies one decision. It answers
--   held     the backup holds it already, or a later one replaced it
--   applied  it is applied now
--   owed     it holds here, but the auth server has not yet deleted or banned the login
--   missing  what it was about began after the backup
--   waiting  it can't be applied yet, with the reason. Nothing of it was changed.
-- owed and waiting both keep the script from completing, so the restored database can't
-- take over.
--
-- An erasure runs private.erase_person again for the administrator who ordered it. When
-- that person holds no such authority in the backup it waits for an administrator who
-- does, and the usual command settles it. A closure runs public.close_account, with a
-- session and a proven code that exist inside this transaction alone: the owner proved
-- the request the first time. So both keep one implementation.
--
-- Ended access can be granted again later. A backup that holds the record of the ending
-- also holds what came after it, so such a decision is never applied twice. Access that
-- was ended and granted again after the backup stays ended: an administrator grants it
-- again.
--
-- An account move needs the auth server and an address, which the journal does not
-- hold. It waits until the operator has run scripts/db/move-donor-accounts.mjs again or
-- the old login has no donor account there any more. If the new login was then closed,
-- locked or removed, and the backup still has the donor account at the old login
-- (p_source_id), that decision is applied there, or the restore would give it back. The
-- new login itself can be in the backup already: reserved for the move, or left from an
-- earlier move that was taken back. Only a
-- closing stops its gifts and removes its link to the Party. Ended access and a lock end
-- the membership alone, as they did at the new login: a closing that is applied after
-- them, in this run or a later one, finds the gifts through that link.
-- Positions follow the recorded time, and a closing that overlaps a move can come before
-- it. So the script takes the last move of that login, wherever it stands.
--
-- A closing of the login that an account moved away from must not reach that account.
-- While the move waits, or has no answer yet because the closing has the earlier
-- position, the script lets the closing wait too. If the move is held only
-- because the access of the new login ended, the link and the gifts are still at the old
-- login, and the closing waits here. That is so only for a move that the replay itself
-- brought (replayed). A move that the backup holds has taken its account away, and what
-- the old login has now came later. A worker's Party never moves, so a link to one is
-- no such account either.
--
-- Access that ended at a login waits in the script as well, while a donor account must
-- still move away from that login or back to it. The move makes the membership live
-- again, and a decision that was applied before it would not be applied again. Ended
-- access of the login that an account moved to does not wait: it ends at the old login.
-- A lock does not wait, because a move does not lift it.
--
-- private.outside_journal_proofs: how far this database last saw the store, and the
-- digest of the chain of decisions there. A store that is behind it, or differs, is an
-- old or damaged copy.
--
-- Only postgres, the owner, reaches any of this. New objects only, and no table lock.
--
-- Recovery. This file runs in one transaction. A second run stops at CREATE TABLE
-- (42P07) and changes nothing. The check is true only once this file has committed.
-- Then follow docs/ops/release-job.md, "If the migration committed but its ledger row
-- is missing".
-- Check begins
-- SELECT pg_catalog.to_regclass('private.outside_journal_proofs') IS NOT NULL AS committed;
-- Check ends
-- Version: 20270357366953.
--
-- Grants: docs/security/function-execute-grants/al-2683-journal-identity.md.
-- Down: rollback_20270357366953_al2683_journal_identity_replay.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE TABLE private.outside_journal_proofs (
  journal_id uuid PRIMARY KEY,
  "position" bigint NOT NULL
    CONSTRAINT outside_journal_proofs_position_check CHECK ("position" >= 0),
  digest text NOT NULL
    CONSTRAINT outside_journal_proofs_digest_check CHECK (digest ~ '^[0-9a-f]{64}$')
);
ALTER TABLE private.outside_journal_proofs OWNER TO postgres;
ALTER TABLE private.outside_journal_proofs ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.outside_journal_proofs FORCE ROW LEVEL SECURITY;
REVOKE ALL ON private.outside_journal_proofs FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
COMMENT ON TABLE private.outside_journal_proofs IS
  'The last position that this database saw in the outside store, and the digest of the chain of decisions up to it (AL-2683).';

-- True when the auth server itself refuses the login. As in
-- public.finish_identity_obligation, the columns are read through to_jsonb.
CREATE FUNCTION private.outside_journal_login_ended(p_user_id uuid, p_ban_counts boolean)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM auth.users AS u
     WHERE u.id = p_user_id
       AND (pg_catalog.to_jsonb(u) ->> 'deleted_at' IS NOT NULL
            OR (p_ban_counts AND (pg_catalog.to_jsonb(u) ->> 'banned_until')::timestamptz
                                 > pg_catalog.now() + interval '10 years')));
$$;

CREATE FUNCTION private.outside_journal_has_donor_account(p_tenant_id uuid, p_user_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT (EXISTS (SELECT 1 FROM public.account_links AS a
                   WHERE a.tenant_id = p_tenant_id AND a.user_id = p_user_id)
          OR EXISTS (SELECT 1 FROM authz.memberships AS m
                      WHERE m.tenant_id = p_tenant_id AND m.user_id = p_user_id AND m.role = 'donor' AND m.is_active))
     AND NOT EXISTS (
       SELECT 1 FROM public.account_links AS a
         JOIN public.missionaries AS w ON (w.tenant_id, w.party_id) = (a.tenant_id, a.party_id)
        WHERE a.tenant_id = p_tenant_id AND a.user_id = p_user_id);
$$;

CREATE FUNCTION private.outside_journal_close_login(p_user_id uuid, p_closed_at timestamptz)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_session uuid := pg_catalog.gen_random_uuid();
BEGIN
  INSERT INTO auth.sessions (id, user_id, created_at) VALUES (v_session, p_user_id, pg_catalog.now());
  UPDATE private.closure_codes AS c SET ended_at = pg_catalog.clock_timestamp()
   WHERE c.user_id = p_user_id AND c.ended_at IS NULL;
  INSERT INTO private.closure_codes (user_id, session_id, code_digest, proved_at)
  VALUES (p_user_id, v_session, pg_catalog.sha256(pg_catalog.uuid_send(pg_catalog.gen_random_uuid())),
          pg_catalog.clock_timestamp());
  PERFORM public.close_account(p_user_id, v_session);
  PERFORM private.end_login_sessions(p_user_id);
  UPDATE private.account_closures AS c SET closed_at = p_closed_at WHERE c.user_id = p_user_id;
END;
$$;

-- The donor account of one organization, at a login that stays. Without p_closed_login
-- only its access ends.
CREATE FUNCTION private.outside_journal_end_donor_account(
  p_tenant_id uuid, p_user_id uuid, p_closed_login uuid
)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  IF p_closed_login IS NOT NULL THEN
    PERFORM private.stop_persons_gifts(
      p_tenant_id,
      ARRAY(SELECT d.id FROM public.account_links AS a
              JOIN public.donors AS d ON d.tenant_id = a.tenant_id AND d.party_id = a.party_id
             WHERE a.tenant_id = p_tenant_id AND a.user_id = p_user_id),
      p_user_id, NULL, 'closure', p_closed_login);
    DELETE FROM public.account_links AS a WHERE a.tenant_id = p_tenant_id AND a.user_id = p_user_id;
  END IF;
  UPDATE authz.memberships AS m SET is_active = false, updated_at = pg_catalog.now()
   WHERE m.tenant_id = p_tenant_id AND m.user_id = p_user_id AND m.role = 'donor' AND m.is_active;
END;
$$;

-- p_superseded: the store holds a later move of the same donor account.
-- p_source_id, p_source_tenant_id: where the donor account of a login was before it
-- moved there.
CREATE FUNCTION private.outside_journal_apply_identity(
  p_position bigint, p_kind text, p_tenant_id uuid, p_subject_id uuid, p_related_id uuid,
  p_recorded_at timestamptz, p_superseded boolean, p_source_id uuid, p_source_tenant_id uuid
)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_record bigint;
  v_known boolean;
  v_answer text := 'held';
  v_login uuid := CASE WHEN p_kind = 'access_revoked' THEN p_related_id ELSE p_subject_id END;
  v_assignment uuid;
  v_lock uuid;
  v_at_source boolean;
BEGIN
  IF (p_kind IN ('person_erased', 'login_closed', 'login_locked', 'access_revoked', 'admin_ended',
                 'invitation_revoked', 'operator_removed', 'account_moved', 'account_moved_back')) IS NOT TRUE THEN
    RAISE EXCEPTION 'outside_journal_kind' USING ERRCODE = '22023',
      DETAIL = 'This database does not know this kind of decision.';
  END IF;

  BEGIN
    -- An erasure and a closure happen once. The others are told apart by their time.
    SELECT r.record_id INTO v_record
      FROM private.outside_journal_records AS r
     WHERE (r.kind, r.subject_id) = (p_kind, p_subject_id)
       AND r.organization_id IS NOT DISTINCT FROM p_tenant_id
       AND r."position" IS NULL
       AND (r.recorded_at = p_recorded_at OR p_kind IN ('person_erased', 'login_closed'))
     ORDER BY r.recorded_at = p_recorded_at DESC, r.record_id
     LIMIT 1;
    v_known := FOUND;
    IF v_known THEN
      UPDATE private.outside_journal_records
         SET "position" = p_position, recorded_at = p_recorded_at, related_id = p_related_id
       WHERE record_id = v_record;
    ELSE
      INSERT INTO private.outside_journal_records
        (kind, organization_id, subject_id, related_id, recorded_at, "position", replayed)
      VALUES (p_kind, p_tenant_id, p_subject_id, p_related_id, p_recorded_at, p_position, true)
      RETURNING record_id INTO v_record;
    END IF;

    v_at_source := p_kind IN ('login_closed', 'login_locked', 'access_revoked')
      AND p_source_id IS NOT NULL AND NOT v_known
      AND COALESCE(p_tenant_id, p_source_tenant_id) = p_source_tenant_id
      AND private.outside_journal_has_donor_account(p_source_tenant_id, p_source_id)
      AND NOT EXISTS (
        SELECT 1 FROM private.donor_logins AS d
         WHERE d.tenant_id = p_source_tenant_id AND d.user_id = v_login
           AND d.moved_from = p_source_id AND d.move_applied);
    IF v_at_source THEN
      PERFORM private.outside_journal_end_donor_account(
        p_source_tenant_id, p_source_id, CASE WHEN p_kind = 'login_closed' THEN v_login END);
      v_answer := 'applied';
    END IF;

    IF p_kind IN ('login_closed', 'login_locked', 'access_revoked')
       AND NOT EXISTS (SELECT 1 FROM auth.users AS u WHERE u.id = v_login) THEN
      IF p_source_id IS NULL THEN
        v_answer := 'missing';
      END IF;

    ELSIF p_kind = 'person_erased' THEN
      IF NOT EXISTS (SELECT 1 FROM public.parties AS p
                      WHERE p.tenant_id = p_tenant_id AND p.id = p_subject_id) THEN
        v_answer := 'missing';
      ELSIF NOT private.party_is_erased(p_tenant_id, p_subject_id) THEN
        SELECT m.id INTO v_assignment FROM authz.memberships AS m
         WHERE m.tenant_id = p_tenant_id AND m.user_id = p_related_id AND m.is_active
           AND 'people.erase' = ANY (authz.assignment_capabilities(m.id))
         ORDER BY m.id LIMIT 1;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'An administrator who can erase people must erase this person again'
            USING ERRCODE = '55000';
        END IF;
        PERFORM private.erase_person(
          p_tenant_id, p_related_id, v_assignment, p_subject_id, pg_catalog.gen_random_uuid(),
          'Erased again from the outside journal after a restore');
        UPDATE private.person_erasures AS e SET erased_at = p_recorded_at
         WHERE e.tenant_id = p_tenant_id AND e.party_id = p_subject_id;
        v_answer := 'applied';
      END IF;

    ELSIF p_kind = 'login_closed' THEN
      IF NOT EXISTS (SELECT 1 FROM public.profiles AS p WHERE p.user_id = p_subject_id AND p.closed_at IS NOT NULL)
         AND NOT EXISTS (SELECT 1 FROM private.account_closures AS c WHERE c.user_id = p_subject_id) THEN
        IF EXISTS (
          SELECT 1 FROM private.outside_journal_records AS r
            JOIN public.account_links AS a ON a.tenant_id = r.organization_id AND a.user_id = r.subject_id
            JOIN public.tenants AS t ON t.id = r.organization_id AND t.status <> 'closed'
           WHERE r.kind = 'account_moved' AND r.subject_id = p_subject_id AND r.related_id <> p_subject_id
             AND r.replayed AND private.outside_journal_has_donor_account(r.organization_id, p_subject_id)
             AND NOT EXISTS (
               SELECT 1 FROM private.outside_journal_records AS l
                WHERE l.kind IN ('account_moved', 'account_moved_back')
                  AND (l.organization_id, l.subject_id) = (r.organization_id, r.subject_id)
                  AND l."position" > r."position")
             AND NOT EXISTS (
               SELECT 1 FROM private.donor_logins AS d
                WHERE d.tenant_id = r.organization_id AND d.moved_from = p_subject_id AND d.move_applied)) THEN
          RAISE EXCEPTION 'A donor account moved away from this login and lost its access there. Grant that access again here and move the account with the operator''s script, or its gifts would stop'
            USING ERRCODE = '55000';
        END IF;
        PERFORM private.outside_journal_close_login(p_subject_id, p_recorded_at);
        v_answer := 'applied';
      END IF;
      IF NOT private.outside_journal_login_ended(p_subject_id, false) THEN
        v_answer := 'owed';
      END IF;

    ELSIF p_kind = 'login_locked' THEN
      IF NOT v_known AND NOT EXISTS (
        SELECT 1 FROM private.login_locks AS l WHERE l.user_id = p_subject_id AND l.locked_at = p_recorded_at) THEN
        INSERT INTO private.login_locks (user_id, operator_id, reason, locked_at)
        VALUES (p_subject_id, p_related_id, 'Locked again from the outside journal after a restore', p_recorded_at)
        RETURNING id INTO v_lock;
        PERFORM private.end_login_sessions(p_subject_id);
        PERFORM private.owe_login(p_subject_id, 'ban_login', 'lock', v_lock);
        v_answer := 'applied';
      END IF;
      IF NOT private.outside_journal_login_ended(p_subject_id, true) THEN
        v_answer := 'owed';
      END IF;

    ELSIF p_kind = 'access_revoked' THEN
      IF NOT EXISTS (SELECT 1 FROM authz.memberships AS m
                      WHERE m.tenant_id = p_tenant_id AND m.id = p_subject_id) THEN
        IF NOT v_at_source THEN v_answer := 'missing'; END IF;
      ELSIF NOT v_known THEN
        UPDATE authz.memberships AS m
           SET is_active = false, revoked_at = p_recorded_at, updated_at = pg_catalog.now()
         WHERE m.tenant_id = p_tenant_id AND m.id = p_subject_id AND m.is_active;
        IF FOUND THEN v_answer := 'applied'; END IF;
      END IF;

    ELSIF p_kind = 'admin_ended' THEN
      IF NOT EXISTS (SELECT 1 FROM authz.memberships AS m
                      WHERE m.tenant_id = p_tenant_id AND m.id = p_subject_id) THEN
        v_answer := 'missing';
      ELSIF NOT v_known THEN
        UPDATE authz.memberships AS m SET is_tenant_admin = false, updated_at = pg_catalog.now()
         WHERE m.tenant_id = p_tenant_id AND m.id = p_subject_id AND m.is_tenant_admin;
        IF FOUND THEN v_answer := 'applied'; END IF;
      END IF;

    ELSIF p_kind = 'invitation_revoked' THEN
      IF NOT EXISTS (SELECT 1 FROM public.membership_invitations AS i
                      WHERE i.tenant_id = p_tenant_id AND i.id = p_subject_id) THEN
        v_answer := 'missing';
      ELSE
        UPDATE public.membership_invitations AS i
           SET status = 'revoked', revoked_at = p_recorded_at, updated_at = pg_catalog.now(),
               revocation_reason = 'Revoked again from the outside journal after a restore'
         WHERE i.tenant_id = p_tenant_id AND i.id = p_subject_id AND i.status = 'issued';
        IF FOUND THEN v_answer := 'applied'; END IF;
      END IF;

    ELSIF p_kind = 'operator_removed' THEN
      IF NOT v_known THEN
        DELETE FROM authz.platform_operators AS o
         WHERE o.user_id = p_subject_id AND o.added_at <= p_recorded_at;
        IF FOUND THEN v_answer := 'applied'; END IF;
      END IF;

    ELSIF NOT (v_known OR p_superseded)
          AND EXISTS (SELECT 1 FROM public.tenants AS t WHERE t.id = p_tenant_id AND t.status <> 'closed') THEN
      IF EXISTS (SELECT 1 FROM private.donor_logins AS d
                  WHERE d.tenant_id = p_tenant_id AND d.moved_from = p_subject_id AND d.move_applied) THEN
        IF p_kind = 'account_moved_back' THEN
          RAISE EXCEPTION 'Move this donor account back with the operator''s script' USING ERRCODE = '55000';
        END IF;
      ELSIF p_kind = 'account_moved' AND private.outside_journal_has_donor_account(p_tenant_id, p_subject_id)
            -- The link alone is left once the ended access of the new login was applied.
            AND NOT (p_related_id <> p_subject_id
              AND NOT EXISTS (
                SELECT 1 FROM authz.memberships AS m
                 WHERE m.tenant_id = p_tenant_id AND m.user_id = p_subject_id AND m.role = 'donor' AND m.is_active)
              AND EXISTS (
                SELECT 1 FROM private.outside_journal_records AS r
                 WHERE (r.kind = 'access_revoked' AND r.related_id = p_related_id)
                    OR (r.kind = 'login_locked' AND r.subject_id = p_related_id))) THEN
        RAISE EXCEPTION 'Move this donor account again with the operator''s script' USING ERRCODE = '55000';
      END IF;
    END IF;

    IF NOT v_known THEN
      -- The command recorded itself a second time. The row above is that decision.
      DELETE FROM private.outside_journal_records AS r
       WHERE (r.kind, r.subject_id) = (p_kind, p_subject_id)
         AND r."position" IS NULL AND r.record_id > v_record;
    END IF;
    IF v_answer = 'applied' OR (v_answer = 'owed' AND NOT v_known) THEN
      INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
      VALUES (p_tenant_id, NULL, 'outside_journal_replayed', p_kind, p_subject_id::text,
              pg_catalog.jsonb_build_object('position', p_position, 'decided_at', p_recorded_at));
    END IF;
    RETURN pg_catalog.jsonb_build_object('answer', v_answer);
  -- A refusal of the command itself. 55000 stands for its whole class, a lock timeout
  -- (55P03) included, and that one ends the run.
  EXCEPTION WHEN insufficient_privilege OR invalid_parameter_value OR object_not_in_prerequisite_state THEN
    IF SQLSTATE NOT IN ('42501', '22023', '55000') THEN
      RAISE;
    END IF;
    RETURN pg_catalog.jsonb_build_object('answer', 'waiting', 'reason', SQLERRM);
  END;
END;
$$;

DO $$
DECLARE
  v_signature text;
BEGIN
  FOREACH v_signature IN ARRAY ARRAY[
    'private.outside_journal_login_ended(uuid,boolean)',
    'private.outside_journal_has_donor_account(uuid,uuid)',
    'private.outside_journal_close_login(uuid,timestamptz)',
    'private.outside_journal_end_donor_account(uuid,uuid,uuid)',
    'private.outside_journal_apply_identity(bigint,text,uuid,uuid,uuid,timestamptz,boolean,uuid,uuid)'] LOOP
    EXECUTE pg_catalog.format('ALTER FUNCTION %s OWNER TO postgres', v_signature);
    EXECUTE pg_catalog.format(
      'REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role, tenant_guard', v_signature);
  END LOOP;
END $$;

COMMIT;
