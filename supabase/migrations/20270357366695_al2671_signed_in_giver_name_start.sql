-- AL-2671: the checkout starts a signed-in donor's "give anonymously" box from
-- their own setting.
--
-- public.signed_in_giver_starts_unnamed(uuid, uuid, uuid), new, service role
-- only: whether a login's own setting in the organization of a fund or a worker
-- says to start without a name. TRUE when it does, or when what is stored is
-- not a setting; FALSE when the login chose to show the name or never chose,
-- as a guest starts; NULL when the fund or worker is unknown. The setting is
-- found only through the login's own link in that organization.
--
-- The answer is only where the box starts. The gift keeps the value the donor
-- sends. The payment command tenant_guard.signed_in_gift is not replaced: a
-- failure of this reader can hide a name at the start, never stop a gift.
--
-- Nothing is replaced, no row is touched and no table is locked. The running
-- release does not call it.
--
-- Recovery. A run lost between its COMMIT and its ledger row stops on the next
-- run at CREATE FUNCTION (42723). This file has committed when this read-only
-- check is true:
-- Check begins
-- SELECT pg_catalog.count(*) = 1
--        AND pg_catalog.bool_and(pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE'))
--        AND pg_catalog.bool_and(NOT pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')) AS committed
--   FROM pg_catalog.pg_proc AS p
--  WHERE p.oid = pg_catalog.to_regprocedure('public.signed_in_giver_starts_unnamed(uuid, uuid, uuid)');
-- Check ends
-- If it is true, add the ledger row (docs/ops/release-job.md, "If the
-- migration committed but its ledger row is missing"). If it is false, nothing
-- was created: run this file again.
--
-- Grants: docs/security/function-execute-grants/al-2671-missionary-named-givers.md.
-- Down: this file's rollback_ file, after the release that calls the reader is
-- no longer serving.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE FUNCTION public.signed_in_giver_starts_unnamed(p_fund_id uuid, p_missionary_id uuid, p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $function$
  SELECT COALESCE((
           SELECT CASE
                    WHEN COALESCE(donor.giving_preferences, 'null'::jsonb) = 'null'::jsonb THEN FALSE
                    WHEN pg_catalog.jsonb_typeof(donor.giving_preferences) <> 'object' THEN TRUE
                    ELSE COALESCE(
                      donor.giving_preferences -> 'defaultAnonymousToRecipient', 'null'::jsonb
                    ) NOT IN ('null'::jsonb, 'false'::jsonb)
                  END
             FROM public.account_links AS link
             JOIN public.donors AS donor
               ON donor.tenant_id = link.tenant_id
              AND donor.party_id = link.party_id
            WHERE link.tenant_id = target.tenant_id
              AND link.user_id = p_user_id
         ), FALSE)
    FROM (
      SELECT fund.tenant_id FROM public.funds AS fund WHERE fund.id = p_fund_id
      UNION
      SELECT worker.tenant_id FROM public.missionaries AS worker WHERE worker.id = p_missionary_id
    ) AS target
   WHERE pg_catalog.num_nonnulls(p_fund_id, p_missionary_id) = 1;
$function$;

ALTER FUNCTION public.signed_in_giver_starts_unnamed(uuid, uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.signed_in_giver_starts_unnamed(uuid, uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.signed_in_giver_starts_unnamed(uuid, uuid, uuid) TO service_role;

COMMENT ON FUNCTION public.signed_in_giver_starts_unnamed(uuid, uuid, uuid) IS
  'AL-2671: whether a signed-in giver''s own setting, in the organization of this fund or worker, starts a new gift without their name.';

NOTIFY pgrst, 'reload schema';

COMMIT;
