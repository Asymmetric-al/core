-- Down for 20270357366614_al2671_registration_link_claims_record.sql. Drops the
-- public wrappers, then their commands, and the column that records what a link's mail
-- said. Roll the app back first. A link that named both purposes must keep
-- that fact even after it was used or replaced. Links that named only the
-- account have the original default of false if this change is reapplied.
-- Keep a live attempt on a first seal, including an invitation or an older
-- registration that did not name giving history. Removing it could prevent
-- the person finishing after an interruption. What was taken from an unfinished
-- sign-up stays away.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';
SET LOCAL row_security = off;

-- Stop new links between the check and the drop. A filtered read must fail.
-- A new login takes a shared row lock on its link before recording
-- its attempt. Wait for both writers before checking their committed state.
LOCK TABLE public.protected_action_links IN EXCLUSIVE MODE;
LOCK TABLE private.login_confirmation_attempts IN SHARE ROW EXCLUSIVE MODE;
DO $refuse$
BEGIN
  IF EXISTS (SELECT 1 FROM public.protected_action_links WHERE names_giving_history) THEN
    RAISE EXCEPTION 'Registration links name giving history. Keep their purpose and repair forward instead.'
      USING ERRCODE = '23514';
  END IF;
  IF EXISTS (
    SELECT 1 FROM private.login_confirmation_attempts AS a
      JOIN public.protected_action_links AS l ON l.id = a.link_id
     WHERE l.status = 'redeemed' AND l.seal_version = 2
       AND l.landing_expires_at > pg_catalog.clock_timestamp()
  ) THEN
    RAISE EXCEPTION 'An unfinished login may still resume. Keep its landing and repair forward instead.'
      USING ERRCODE = '23514';
  END IF;
END $refuse$;

DROP FUNCTION public.open_login_confirmation(TEXT, TEXT, BYTEA, BIGINT);
DROP FUNCTION public.begin_login_confirmation(TEXT, TEXT, BYTEA, BIGINT, UUID, UUID);

DROP FUNCTION public.issue_account_claim_after_link(TEXT, BYTEA, BIGINT, UUID, BYTEA);
DROP FUNCTION public.issue_registration_link(UUID, UUID, TEXT, TEXT, BYTEA, BYTEA, INTEGER);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.login_confirmation(UUID, TEXT, TEXT, BYTEA, BIGINT, UUID, UUID);
DROP FUNCTION tenant_guard.issue_account_claim_after_link(UUID, TEXT, BYTEA, BIGINT, UUID, BYTEA);
DROP FUNCTION tenant_guard.issue_registration_link(UUID, BIGINT, UUID, TEXT, TEXT, BYTEA, BYTEA, INTEGER);
RESET ROLE;
DROP FUNCTION private.login_confirmation_attempt(UUID, UUID, UUID);
DROP TABLE private.login_confirmation_attempts;
DROP FUNCTION public.link_names_giving_history(TEXT);
DROP FUNCTION public.reset_unconfirmed_login(UUID);
DROP FUNCTION public.reserve_login_finish(UUID);

DELETE FROM public.field_policies
 WHERE record_type = 'protected_action_links' AND field_key = 'names_giving_history';
ALTER TABLE public.protected_action_links DROP COLUMN names_giving_history;

NOTIFY pgrst, 'reload schema';

COMMIT;
