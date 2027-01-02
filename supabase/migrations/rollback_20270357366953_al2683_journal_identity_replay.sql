-- Down for 20270357366953_al2683_journal_identity_replay.sql (AL-2683). Operator use
-- only, before the journal is started. Afterwards keep the evidence and repair forward.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';
LOCK TABLE private.outside_journal_kinds, private.outside_journal_proofs IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT FROM private.outside_journal_kinds)
     OR EXISTS (SELECT FROM private.outside_journal_proofs) THEN
    RAISE EXCEPTION 'Journal in use. Keep its evidence and repair forward.' USING ERRCODE = '55000';
  END IF;
END;
$$;
DROP FUNCTION private.outside_journal_apply_identity(bigint, text, uuid, uuid, uuid, timestamptz, boolean, uuid, uuid);
DROP FUNCTION private.outside_journal_end_donor_account(uuid, uuid, uuid);
DROP FUNCTION private.outside_journal_close_login(uuid, timestamptz);
DROP FUNCTION private.outside_journal_has_donor_account(uuid, uuid);
DROP FUNCTION private.outside_journal_login_ended(uuid, boolean);
DROP TABLE private.outside_journal_proofs;
COMMIT;
