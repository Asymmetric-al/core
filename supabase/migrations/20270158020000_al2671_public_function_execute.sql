-- EXPAND-EXCEPTION: drops eight functions no build calls and revokes EXECUTE that no caller uses (trigger functions need none; normalize_email's callers are service_role and tenant_guard) issue=AL-2671
--
-- AL-2671: no function in public is executable by PUBLIC.
--
-- Fourteen functions in public kept the default ACL, so PUBLIC, and with it
-- anon, could execute them.
--
-- 1. Dropped, without CASCADE: eight functions that no trigger, column
--    default, policy, function body, application code or script calls.
--      * increment_post_like_count, decrement_post_like_count,
--        increment_post_prayer_count, decrement_post_prayer_count,
--        increment_post_fire_count, decrement_post_fire_count and
--        increment_post_comment_count (uuid): the first schema's counters;
--        public.react_to_ministry_update updates the counters itself.
--      * assert_amount_columns_multiple_of_100(): a one-off check of the
--        first schema.
-- 2. Exact grants for the six with callers.
--      * get_user_post_interactions(uuid, uuid[]): the feed calls it on the
--        reader's token, so authenticated.
--      * normalize_email(text): the email_normalized generated columns on
--        donors, account_claim_requests, legacy_account_invitations and
--        membership_invitations are evaluated as the inserting role
--        (tenant_guard and service_role hold those inserts); tenant_guard
--        commands call it as tenant_guard; the consent route calls it with
--        the service key. So service_role and tenant_guard. Every other
--        function calling it is a postgres-owned definer.
--      * set_support_workspace_updated_at(), set_support_hub_updated_at(),
--        set_pdf_template_native_updated_at() and
--        set_workflow_dispatch_updated_at(): trigger functions; a trigger
--        fires without EXECUTE, so no role but the owner holds it.
--    Each REVOKE names anon, authenticated and service_role as well as PUBLIC,
--    as a hosted project's default privileges grant them by name.
--
-- Grants: docs/security/function-execute-grants/al-2671-engagement-privacy-and-policy-hygiene.md.
--
-- Check begins
-- SELECT p.oid::regprocedure AS open_to_public
--   FROM pg_catalog.pg_proc AS p
--  WHERE p.pronamespace = 'public'::regnamespace
--    AND pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE');
-- Check ends
--
-- Rollback: rollback_20270158020000_al2671_public_function_execute.sql.

BEGIN;

SET LOCAL lock_timeout = '5s';

DROP FUNCTION public.increment_post_like_count(uuid);
DROP FUNCTION public.decrement_post_like_count(uuid);
DROP FUNCTION public.increment_post_prayer_count(uuid);
DROP FUNCTION public.decrement_post_prayer_count(uuid);
DROP FUNCTION public.increment_post_fire_count(uuid);
DROP FUNCTION public.decrement_post_fire_count(uuid);
DROP FUNCTION public.increment_post_comment_count(uuid);
DROP FUNCTION public.assert_amount_columns_multiple_of_100();

REVOKE ALL ON FUNCTION public.get_user_post_interactions(uuid, uuid[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_user_post_interactions(uuid, uuid[]) TO authenticated;

REVOKE ALL ON FUNCTION public.normalize_email(text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.normalize_email(text) TO service_role, tenant_guard;

REVOKE ALL ON FUNCTION public.set_support_workspace_updated_at()
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.set_support_hub_updated_at()
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.set_pdf_template_native_updated_at()
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.set_workflow_dispatch_updated_at()
  FROM PUBLIC, anon, authenticated, service_role;

COMMIT;

SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
