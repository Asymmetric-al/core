-- WP8b pull request 3, P3b-2a (AL-2681): the mail of sign-in links and
-- notices has a kind of delivery record, so it goes through the mail
-- gateway like every other sender.
--
-- The checks email_send_logs_purpose_check and
-- email_send_logs_gateway_record_check are dropped and added again, each
-- allowing what it allowed before and six more purposes:
--   auth_recovery, auth_registration, auth_invitation,
--   auth_address_change_current, auth_address_change_new and
--   auth_address_changed.
-- Each comes from one auth request (source kind auth_request, one id per
-- issuance), except the notice that a sign-in e-mail was changed, which
-- comes from the change itself (source kind address_change, the change's
-- id). Recovery, registration, the current address of a change and the
-- notice name the login (recipient kind login, the login's id). An
-- invitation names the inviting staff member and the new address of a
-- change names the person asking (recipient kind typed, as a test send
-- does): the address was typed for the one send and is never stored. No
-- auth record names a gift. Every record still holds no address in its
-- metadata or its consent. The gateway's open, claim and settle are
-- unchanged: they take these records as they take a test send's, and the
-- mail schedule never takes one up, since it asks only for receipts.
--
-- It creates public.login_ids_at_address(TEXT): the ids, and nothing else,
-- of every login whose address in the identity provider's own record
-- (auth.users) has the same public.normalize_email key as the given
-- address, as an array, empty when there is none. SSO and deleted logins
-- are included: the consent of a typed address reads the donors of these
-- logins in the organization, so one more login can only refuse more. The
-- profile's stored address is not read, since a change of sign-in e-mail
-- leaves it behind. SECURITY DEFINER, owned by postgres, with an empty
-- search path; EXECUTE is revoked from PUBLIC, anon, authenticated and
-- service_role by name, then granted to service_role alone. It reads
-- auth.users by a scan, since the key is taken of each stored address. A
-- mailed invitation calls it twice: in the consent read that may refuse it
-- before its link is issued, and again in the consent read of its send. A
-- test send calls it once. The new address of a change never calls it: its
-- consent reads hard suppressions only.
--
-- Locks: the two ALTER TABLE statements take ACCESS EXCLUSIVE on
-- email_send_logs until COMMIT, through one scan of its rows against the
-- added checks, which every row already meets. lock_timeout = '5s'. The
-- function takes no lock on a table. A build from before this file never
-- opens these records and never calls the function.
--
-- Recovery. Every statement can run again. This file has committed when
-- this read-only check is true (false, never an error, before it has):
--   SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conname = 'email_send_logs_gateway_record_check' AND pg_catalog.strpos(pg_catalog.pg_get_constraintdef(oid), 'auth_request') > 0)
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and this file's version,
-- 20261215010000.
--
-- Down, an operator's last resort, only after the build that sends auth
-- mail through the gateway is rolled back: the older build never calls
-- the function, so it can be dropped at once:
--   DROP FUNCTION IF EXISTS public.login_ids_at_address(TEXT);
-- While any record of the six purposes exists, keep the wider checks: the
-- older build never writes them and never reads them. Once none exists
-- (SELECT count(*) FROM
-- public.email_send_logs WHERE purpose IN ('auth_recovery',
-- 'auth_registration', 'auth_invitation', 'auth_address_change_current',
-- 'auth_address_change_new', 'auth_address_changed') is 0):
--   BEGIN;
--   SET LOCAL lock_timeout = '5s';
--   ALTER TABLE public.email_send_logs
--     DROP CONSTRAINT email_send_logs_purpose_check,
--     DROP CONSTRAINT email_send_logs_gateway_record_check;
-- then the two ADD CONSTRAINT clauses of
-- 20261213010000_wp8b_3_p3b_1_mail_senders.sql for
-- email_send_logs_purpose_check and email_send_logs_gateway_record_check,
-- unchanged, then COMMIT.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.email_send_logs
  DROP CONSTRAINT IF EXISTS email_send_logs_purpose_check,
  DROP CONSTRAINT IF EXISTS email_send_logs_gateway_record_check;

ALTER TABLE public.email_send_logs
  ADD CONSTRAINT email_send_logs_purpose_check
    CHECK (purpose IS NULL OR purpose IN (
      'receipt', 'updated_receipt', 'correction_notice', 'approval_notice',
      'test_send', 'operator_notification',
      'auth_recovery', 'auth_registration', 'auth_invitation',
      'auth_address_change_current', 'auth_address_change_new',
      'auth_address_changed'
    )),
  ADD CONSTRAINT email_send_logs_gateway_record_check
    CHECK (
      purpose IS NULL
      OR (
        source_kind IN (
          'staged_gift', 'receipt_snapshot', 'operation_audit_event',
          'correction_request', 'test_request', 'operator_notification',
          'auth_request', 'address_change'
        )
        AND source_id IS NOT NULL
        AND recipient_kind IN ('donor', 'profile', 'typed', 'login')
        AND recipient_id IS NOT NULL
        AND (recipient_kind = 'typed') = (purpose IN (
          'test_send', 'auth_invitation', 'auth_address_change_new'
        ))
        AND (recipient_kind = 'login') = (purpose IN (
          'auth_recovery', 'auth_registration',
          'auth_address_change_current', 'auth_address_changed'
        ))
        AND (purpose = 'test_send') = (source_kind = 'test_request')
        AND (purpose = 'operator_notification') = (source_kind = 'operator_notification')
        AND (purpose <> 'operator_notification' OR recipient_kind = 'profile')
        AND (purpose IN (
          'auth_recovery', 'auth_registration', 'auth_invitation',
          'auth_address_change_current', 'auth_address_change_new'
        )) = (source_kind = 'auth_request')
        AND (purpose = 'auth_address_changed') = (source_kind = 'address_change')
        AND (purpose NOT IN (
          'auth_recovery', 'auth_registration', 'auth_invitation',
          'auth_address_change_current', 'auth_address_change_new',
          'auth_address_changed'
        ) OR staged_gift_id IS NULL)
        AND pg_catalog.jsonb_typeof(consent) = 'object'
        AND request_digest ~ '^[0-9a-f]{64}$'
        AND (purpose NOT IN ('receipt', 'updated_receipt') OR staged_gift_id IS NOT NULL)
        AND pg_catalog.strpos(metadata::TEXT, '@') = 0
        AND pg_catalog.strpos(consent::TEXT, '@') = 0
      )
    );

CREATE OR REPLACE FUNCTION public.login_ids_at_address(p_email TEXT)
RETURNS UUID[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE(pg_catalog.array_agg(u.id ORDER BY u.id), ARRAY[]::UUID[])
    FROM auth.users AS u
   WHERE public.normalize_email(u.email) = public.normalize_email(p_email);
$$;

ALTER FUNCTION public.login_ids_at_address(TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.login_ids_at_address(TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.login_ids_at_address(TEXT) TO service_role;

COMMIT;
