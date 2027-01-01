-- AL-2683 (WP10). The outside journal also records the identity and access decisions
-- that a restore would undo. Until now it held closed organizations, donor stops and
-- Support handovers (20270357366542 and 20270357366701).
--
-- Nine kinds more, each written by a trigger in the transaction of the decision:
--   person_erased       a Party that an organization erased, merged records included
--   login_closed        a login that was closed for good, by its owner or an erasure
--   login_locked        a login that a platform operator locked
--   access_revoked      a membership that ended, was deleted or became another one
--   admin_ended         a live membership that lost tenant administration
--   invitation_revoked  an open invitation that was revoked
--   operator_removed    a person who left the platform operator list
--   account_moved       a donor account that went to a login of its own
--   account_moved_back  the reverse
-- login_closed, login_locked and operator_removed concern no single organization, and
-- their organization_id is NULL. related_id is the second id that a replay needs: who
-- erased or locked, whose membership it was, or the login that the donor account moved
-- to. Still ids and a time only: no name, address or reason.
--
-- A donor account move ends the old login's membership as one of its steps. That is
-- part of the move and gets no access_revoked row of its own: a replay that ended the
-- membership first would leave nothing for the operator to move again. The old login can
-- later be linked to another Party of the same organization, as a worker. So the step is
-- told by what a move alone leaves: the login that loses its membership has no link any
-- more, and the other one has the link, not to a worker, but no live donor membership yet.
--
-- replayed marks a decision that the replay (20270357366953) brought into a restored
-- database. Every other row was written here or came with the backup, so its effects
-- are in this database.
--
-- The journal is off by default, and then these triggers write nothing. Do not add the
-- kinds to a running journal: the script refuses a database that holds only some.
--
-- Locks, until COMMIT: ACCESS EXCLUSIVE on the two journal tables, and SHARE ROW
-- EXCLUSIVE for the triggers on private.erased_parties, private.login_locks,
-- private.donor_logins, public.profiles, public.membership_invitations,
-- authz.memberships and authz.platform_operators. Writes to them wait. Each wait is at
-- most five seconds.
--
-- Recovery. This file runs in one transaction. A second run stops at ADD COLUMN
-- related_id (42701) and changes nothing. The check is true only once this file has
-- committed. Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing".
-- Check begins
-- SELECT pg_catalog.to_regprocedure('private.outside_journal_record_identity()') IS NOT NULL AS committed;
-- Check ends
-- Version: 20270357366952.
--
-- Grants: docs/security/function-execute-grants/al-2683-journal-identity.md.
-- Down: rollback_20270357366952_al2683_journal_identity_records.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

ALTER TABLE private.outside_journal_kinds
  DROP CONSTRAINT outside_journal_kinds_kind_check,
  ADD CONSTRAINT outside_journal_kinds_kind_check CHECK (kind IN (
    'organization_closed', 'monthly_gift_stopped', 'support_transferred',
    'person_erased', 'login_closed', 'login_locked', 'access_revoked', 'admin_ended',
    'invitation_revoked', 'operator_removed', 'account_moved', 'account_moved_back'));

ALTER TABLE private.outside_journal_records
  ADD COLUMN related_id uuid,
  ADD COLUMN replayed boolean NOT NULL DEFAULT false,
  ALTER COLUMN organization_id DROP NOT NULL,
  DROP CONSTRAINT outside_journal_records_kind_check,
  ADD CONSTRAINT outside_journal_records_kind_check CHECK (kind IN (
    'organization_closed', 'monthly_gift_stopped', 'support_transferred',
    'person_erased', 'login_closed', 'login_locked', 'access_revoked', 'admin_ended',
    'invitation_revoked', 'operator_removed', 'account_moved', 'account_moved_back')),
  ADD CONSTRAINT outside_journal_records_organization_check CHECK (
    (organization_id IS NULL) = (kind IN ('login_closed', 'login_locked', 'operator_removed'))),
  ADD CONSTRAINT outside_journal_records_related_check CHECK (
    (related_id IS NOT NULL) = (kind IN (
      'person_erased', 'login_locked', 'access_revoked', 'admin_ended', 'account_moved', 'account_moved_back'))),
  DROP CONSTRAINT outside_journal_no_skip,
  ADD CONSTRAINT outside_journal_no_skip CHECK (
    NOT left_out OR kind IN ('organization_closed', 'monthly_gift_stopped'));
COMMENT ON COLUMN private.outside_journal_records.related_id IS
  'The second id a replay needs: the administrator of an erasure, the operator of a lock, the login of a membership, or the login a donor account moved to (AL-2683).';
COMMENT ON COLUMN private.outside_journal_records.replayed IS
  'True while this database is a restored copy that learned of the decision from the store, and false once it took over (AL-2683).';

-- DEFINER, because these decisions run as tenant_guard, service_role, the auth server
-- and the database owner, and none but the owner may touch the outbox. The argument is
-- the kind. That of a donor login also finds the move back.
CREATE FUNCTION private.outside_journal_record_identity()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_kind text := TG_ARGV[0];
  v_organization uuid;
  v_subject uuid;
  v_related uuid;
  v_decided_at timestamptz;
BEGIN
  IF NOT EXISTS (SELECT FROM private.outside_journal_kinds AS k WHERE k.kind = v_kind) THEN
    RETURN NULL;
  END IF;

  CASE v_kind
    WHEN 'person_erased' THEN
      v_organization := NEW.tenant_id;
      v_subject := NEW.party_id;
      SELECT e.actor_id, e.erased_at INTO STRICT v_related, v_decided_at
        FROM private.person_erasures AS e
       WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.erasure_id;
    WHEN 'login_locked' THEN
      v_subject := NEW.user_id;
      v_related := NEW.operator_id;
      v_decided_at := NEW.locked_at;
    WHEN 'access_revoked' THEN
      -- The step of a move: the donor account is at the other login already.
      IF OLD.role = 'donor' AND NOT EXISTS (
        SELECT 1 FROM public.account_links AS o
         WHERE o.tenant_id = OLD.tenant_id AND o.user_id = OLD.user_id) AND EXISTS (
        SELECT 1 FROM private.donor_logins AS d
          JOIN public.account_links AS a ON a.tenant_id = d.tenant_id
         WHERE d.tenant_id = OLD.tenant_id AND d.user_id = d.move_target AND d.user_id <> d.move_source
           AND CASE WHEN d.moved_from IS NULL
                 THEN (OLD.user_id, a.user_id) = (d.move_source, d.user_id)
                 ELSE (OLD.user_id, a.user_id) = (d.user_id, d.moved_from) END
           AND NOT EXISTS (
             SELECT 1 FROM public.missionaries AS w
              WHERE w.tenant_id = a.tenant_id AND w.party_id = a.party_id)
           AND NOT EXISTS (
             SELECT 1 FROM authz.memberships AS m
              WHERE m.tenant_id = a.tenant_id AND m.user_id = a.user_id AND m.role = 'donor' AND m.is_active)) THEN
        RETURN NULL;
      END IF;
      v_organization := OLD.tenant_id;
      v_subject := OLD.id;
      v_related := OLD.user_id;
      IF TG_OP = 'UPDATE' THEN
        v_decided_at := NEW.revoked_at;
      END IF;
    WHEN 'admin_ended' THEN
      v_organization := OLD.tenant_id;
      v_subject := OLD.id;
      v_related := OLD.user_id;
    WHEN 'invitation_revoked' THEN
      v_organization := NEW.tenant_id;
      v_subject := NEW.id;
      v_decided_at := NEW.revoked_at;
    WHEN 'operator_removed' THEN
      v_subject := OLD.user_id;
    WHEN 'account_moved' THEN
      v_organization := OLD.tenant_id;
      IF TG_OP = 'DELETE' THEN
        -- A login that moved by changing its address moves back by losing its row.
        IF (OLD.moved_from = OLD.user_id AND OLD.returning_to_mailbox) IS NOT TRUE THEN
          RETURN NULL;
        END IF;
        v_kind := 'account_moved_back';
        v_subject := OLD.moved_from;
        v_related := OLD.user_id;
      ELSIF OLD.moved_from IS NULL AND NEW.moved_from IS NOT NULL THEN
        v_subject := NEW.moved_from;
        -- A login that moves by changing its address is not in its row yet.
        v_related := COALESCE(NEW.user_id, NEW.move_target);
      ELSIF OLD.moved_from IS NOT NULL AND NEW.moved_from IS NULL AND NOT NEW.move_applied THEN
        -- move_applied stays true when only the old login was deleted, and that is no
        -- move back.
        v_kind := 'account_moved_back';
        v_subject := OLD.moved_from;
        v_related := OLD.user_id;
      ELSE
        RETURN NULL;
      END IF;
  END CASE;

  INSERT INTO private.outside_journal_records (kind, organization_id, subject_id, related_id, recorded_at)
  VALUES (v_kind, v_organization, v_subject, v_related, COALESCE(v_decided_at, pg_catalog.clock_timestamp()));
  RETURN NULL;
END;
$$;
ALTER FUNCTION private.outside_journal_record_identity() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.outside_journal_record_identity()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

-- A function of its own: one bound to public.profiles may not name the columns that
-- profiles is about to lose, and the function above reads them from memberships.
CREATE FUNCTION private.outside_journal_record_closed_login()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO private.outside_journal_records (kind, subject_id, recorded_at)
  SELECT k.kind, NEW.user_id, NEW.closed_at
    FROM private.outside_journal_kinds AS k WHERE k.kind = 'login_closed';
  RETURN NULL;
END;
$$;
ALTER FUNCTION private.outside_journal_record_closed_login() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.outside_journal_record_closed_login()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER outside_journal_person_erased
  AFTER INSERT ON private.erased_parties
  FOR EACH ROW EXECUTE FUNCTION private.outside_journal_record_identity('person_erased');

CREATE TRIGGER outside_journal_login_closed
  AFTER UPDATE OF closed_at ON public.profiles
  FOR EACH ROW WHEN (OLD.closed_at IS NULL AND NEW.closed_at IS NOT NULL)
  EXECUTE FUNCTION private.outside_journal_record_closed_login();

CREATE TRIGGER outside_journal_login_locked
  AFTER INSERT ON private.login_locks
  FOR EACH ROW EXECUTE FUNCTION private.outside_journal_record_identity('login_locked');

-- A live row that turns into another person's, organization's or role's membership is
-- the end of the one it was.
CREATE TRIGGER outside_journal_access_revoked
  AFTER UPDATE ON authz.memberships
  FOR EACH ROW WHEN (OLD.is_active AND (NOT NEW.is_active
    OR (OLD.user_id, OLD.tenant_id, OLD.role, OLD.staff_role)
       IS DISTINCT FROM (NEW.user_id, NEW.tenant_id, NEW.role, NEW.staff_role)))
  EXECUTE FUNCTION private.outside_journal_record_identity('access_revoked');
CREATE TRIGGER outside_journal_access_deleted
  AFTER DELETE ON authz.memberships
  FOR EACH ROW WHEN (OLD.is_active)
  EXECUTE FUNCTION private.outside_journal_record_identity('access_revoked');
CREATE TRIGGER outside_journal_admin_ended
  AFTER UPDATE OF is_tenant_admin ON authz.memberships
  FOR EACH ROW WHEN (OLD.is_tenant_admin AND NOT NEW.is_tenant_admin AND NEW.is_active)
  EXECUTE FUNCTION private.outside_journal_record_identity('admin_ended');

CREATE TRIGGER outside_journal_invitation_revoked
  AFTER UPDATE OF status ON public.membership_invitations
  FOR EACH ROW WHEN (OLD.status = 'issued' AND NEW.status = 'revoked')
  EXECUTE FUNCTION private.outside_journal_record_identity('invitation_revoked');

CREATE TRIGGER outside_journal_operator_removed
  AFTER DELETE ON authz.platform_operators
  FOR EACH ROW EXECUTE FUNCTION private.outside_journal_record_identity('operator_removed');

-- No WHEN and no column list: they would tie this trigger to the columns of
-- 20270357366801, whose rollback drops them.
CREATE TRIGGER outside_journal_account_moved
  AFTER UPDATE OR DELETE ON private.donor_logins
  FOR EACH ROW EXECUTE FUNCTION private.outside_journal_record_identity('account_moved');

COMMIT;
