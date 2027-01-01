-- Down for 20270357366952_al2683_journal_identity_records.sql (AL-2683). Operator use
-- only. Run the rollback of 20270357366953 first. Only an unused installation can
-- return to the three-kind writer.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';
LOCK TABLE private.outside_journal_kinds, private.outside_journal_records IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT FROM private.outside_journal_kinds)
     OR EXISTS (SELECT FROM private.outside_journal_records) THEN
    RAISE EXCEPTION 'Journal in use. Keep its evidence and repair forward.' USING ERRCODE = '55000';
  END IF;
END;
$$;
DROP TRIGGER outside_journal_account_moved ON private.donor_logins;
DROP TRIGGER outside_journal_operator_removed ON authz.platform_operators;
DROP TRIGGER outside_journal_invitation_revoked ON public.membership_invitations;
DROP TRIGGER outside_journal_admin_ended ON authz.memberships;
DROP TRIGGER outside_journal_access_deleted ON authz.memberships;
DROP TRIGGER outside_journal_access_revoked ON authz.memberships;
DROP TRIGGER outside_journal_login_locked ON private.login_locks;
DROP TRIGGER outside_journal_login_closed ON public.profiles;
DROP TRIGGER outside_journal_person_erased ON private.erased_parties;
DROP FUNCTION private.outside_journal_record_closed_login();
DROP FUNCTION private.outside_journal_record_identity();
ALTER TABLE private.outside_journal_records
  DROP CONSTRAINT outside_journal_no_skip,
  ADD CONSTRAINT outside_journal_no_skip CHECK (kind <> 'support_transferred' OR NOT left_out),
  DROP CONSTRAINT outside_journal_records_related_check,
  DROP CONSTRAINT outside_journal_records_organization_check,
  DROP CONSTRAINT outside_journal_records_kind_check,
  ADD CONSTRAINT outside_journal_records_kind_check
    CHECK (kind IN ('organization_closed', 'monthly_gift_stopped', 'support_transferred')),
  ALTER COLUMN organization_id SET NOT NULL,
  DROP COLUMN replayed,
  DROP COLUMN related_id;
ALTER TABLE private.outside_journal_kinds
  DROP CONSTRAINT outside_journal_kinds_kind_check,
  ADD CONSTRAINT outside_journal_kinds_kind_check
    CHECK (kind IN ('organization_closed', 'monthly_gift_stopped', 'support_transferred'));
COMMIT;
