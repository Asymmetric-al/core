-- Down for 20270357366699_al2671_registration_link_claims_record.sql. Drops the
-- public wrappers, then their commands, and the column that records what a link's mail
-- said. Links that donors already made stay valid, and an unused registration link
-- still finishes an account. Roll the app back first, because it issues its
-- registration links through the new command. What was taken from an
-- unfinished sign-up stays away.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DROP FUNCTION public.issue_account_claim_after_link(TEXT, BYTEA, BIGINT, UUID, BYTEA);
DROP FUNCTION public.issue_registration_link(UUID, UUID, TEXT, TEXT, BYTEA, BYTEA, INTEGER);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.issue_account_claim_after_link(UUID, TEXT, BYTEA, BIGINT, UUID, BYTEA);
DROP FUNCTION tenant_guard.issue_registration_link(UUID, BIGINT, UUID, TEXT, TEXT, BYTEA, BYTEA, INTEGER);
RESET ROLE;
DROP FUNCTION public.link_names_giving_history(TEXT);
DROP FUNCTION public.reset_unconfirmed_login(UUID);
DROP FUNCTION public.reserve_login_finish(UUID);

DELETE FROM public.field_policies
 WHERE record_type = 'protected_action_links' AND field_key = 'names_giving_history';
ALTER TABLE public.protected_action_links DROP COLUMN names_giving_history;

NOTIFY pgrst, 'reload schema';

COMMIT;
