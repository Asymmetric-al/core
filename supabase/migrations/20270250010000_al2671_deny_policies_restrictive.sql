-- EXPAND-EXCEPTION: authenticated SELECT on giving_reconciliation_runs, staged_gift_audit_events and stripe_raw_events yielded no rows (raw probes now expect 42501, previous apps use admin clients). Removing false policies on donation_crm_links, staged_gift_allocations and staged_gifts preserves crm staff read and grants no writes. issue=AL-2671
--
-- AL-2671: a policy named for denying signed-in callers denies them, and no
-- policy claims a denial it does not make.
--
-- Eight policies in public were permissive with a constant false expression.
-- Permissive policies combine with OR, so a permissive false denies nothing:
-- a permissive policy added later to the same table admits whatever it admits.
-- A restrictive false combines with AND and denies whatever is added.
--
-- 1. Five tables have the deny as their only policy for signed-in callers.
--    Each deny keeps its name, command and role (authenticated) and becomes
--    restrictive. Three of them (giving_reconciliation_runs,
--    staged_gift_audit_events, stripe_raw_events) granted SELECT to
--    authenticated, which reached no row before and reaches none now; the
--    catalog gate refuses a grant no permissive policy admits, so it is
--    revoked. Their only readers use the service key.
-- 2. donation_crm_links, staged_gift_allocations and staged_gifts also carry
--    the permissive "crm staff read", through which Mission Control's
--    contribution, CRM and fund screens read them on the staff's own token.
--    A restrictive FOR ALL false would AND that read away, and the catalog
--    gate refuses a write policy where no signed-in role holds the write
--    (WRITE_POLICY_WITHOUT_GRANT), so on these three the deny, which denied
--    nothing, is dropped. Signed-in callers hold only column SELECT there;
--    the absent write grants refuse every signed-in write, and the gate
--    refuses a grant that no reviewed policy admits.
--
-- The previous app uses supabaseAdmin in giving/staged-gifts.ts and
-- admin/workflows/summaries.ts. Only the raw authenticated probes change
-- from success with zero rows to permission denied (SQLSTATE 42501).
--
-- Check begins
-- SELECT c.relname AS table_name, p.polname, p.polcmd, p.polpermissive
--   FROM pg_catalog.pg_policy AS p
--   JOIN pg_catalog.pg_class AS c ON c.oid = p.polrelid
--  WHERE c.relnamespace = 'public'::regnamespace
--    AND p.polroles @> ARRAY['authenticated'::regrole::oid]
--    AND COALESCE(pg_catalog.pg_get_expr(p.polqual, p.polrelid), 'false') = 'false'
--    AND COALESCE(pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid), 'false') = 'false'
--  ORDER BY 1, 2;
-- Check ends
--
-- Rollback: rollback_20270250010000_al2671_deny_policies_restrictive.sql.

BEGIN;

SET LOCAL lock_timeout = '5s';

DROP POLICY "follower requests no signed-in read" ON public.follower_requests;
CREATE POLICY "follower requests no signed-in read" ON public.follower_requests
  AS RESTRICTIVE FOR SELECT TO authenticated USING (false);

DROP POLICY "missionary tasks no signed-in read" ON public.missionary_tasks;
CREATE POLICY "missionary tasks no signed-in read" ON public.missionary_tasks
  AS RESTRICTIVE FOR SELECT TO authenticated USING (false);

DROP POLICY "phase3 giving reconciliation runs deny authenticated" ON public.giving_reconciliation_runs;
CREATE POLICY "phase3 giving reconciliation runs deny authenticated" ON public.giving_reconciliation_runs
  AS RESTRICTIVE FOR ALL TO authenticated USING (false) WITH CHECK (false);
REVOKE ALL ON TABLE public.giving_reconciliation_runs FROM authenticated;

DROP POLICY "phase3 staged gift audit events deny authenticated" ON public.staged_gift_audit_events;
CREATE POLICY "phase3 staged gift audit events deny authenticated" ON public.staged_gift_audit_events
  AS RESTRICTIVE FOR ALL TO authenticated USING (false) WITH CHECK (false);
REVOKE ALL ON TABLE public.staged_gift_audit_events FROM authenticated;

DROP POLICY "phase3 stripe raw events deny authenticated" ON public.stripe_raw_events;
CREATE POLICY "phase3 stripe raw events deny authenticated" ON public.stripe_raw_events
  AS RESTRICTIVE FOR ALL TO authenticated USING (false) WITH CHECK (false);
REVOKE ALL ON TABLE public.stripe_raw_events FROM authenticated;

DROP POLICY "phase3 donation crm links deny authenticated" ON public.donation_crm_links;
DROP POLICY "phase3 staged gift allocations deny authenticated" ON public.staged_gift_allocations;
DROP POLICY "phase3 staged gifts deny authenticated" ON public.staged_gifts;

COMMIT;
