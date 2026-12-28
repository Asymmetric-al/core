-- Down for 20270357366595_al2671_registration_link_claims_record.sql. Drops the
-- public wrapper, then the command. Links that donors already made stay valid. Roll
-- the app back first: without the command a new account is still created, and its
-- owner adds the giving history from /auth/claim.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DROP FUNCTION public.issue_account_claim_after_link(TEXT, BYTEA, BIGINT, UUID, BYTEA);
DROP FUNCTION tenant_guard.issue_account_claim_after_link(UUID, TEXT, BYTEA, BIGINT, UUID, BYTEA);

NOTIFY pgrst, 'reload schema';

COMMIT;
