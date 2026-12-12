-- Rollback of 20270158010000_al2671_deny_policies_restrictive.sql: the eight
-- deny policies return as permissive policies for their former commands, and
-- authenticated holds SELECT again on the three tables it held it on, as
-- 20270158010000 found them.

BEGIN;

SET LOCAL lock_timeout = '5s';

DROP POLICY "follower requests no signed-in read" ON public.follower_requests;
CREATE POLICY "follower requests no signed-in read" ON public.follower_requests
  AS PERMISSIVE FOR SELECT TO authenticated USING (false);

DROP POLICY "missionary tasks no signed-in read" ON public.missionary_tasks;
CREATE POLICY "missionary tasks no signed-in read" ON public.missionary_tasks
  AS PERMISSIVE FOR SELECT TO authenticated USING (false);

DROP POLICY "phase3 giving reconciliation runs deny authenticated" ON public.giving_reconciliation_runs;
CREATE POLICY "phase3 giving reconciliation runs deny authenticated" ON public.giving_reconciliation_runs
  AS PERMISSIVE FOR ALL TO authenticated USING (false) WITH CHECK (false);
GRANT SELECT ON TABLE public.giving_reconciliation_runs TO authenticated;

DROP POLICY "phase3 staged gift audit events deny authenticated" ON public.staged_gift_audit_events;
CREATE POLICY "phase3 staged gift audit events deny authenticated" ON public.staged_gift_audit_events
  AS PERMISSIVE FOR ALL TO authenticated USING (false) WITH CHECK (false);
GRANT SELECT ON TABLE public.staged_gift_audit_events TO authenticated;

DROP POLICY "phase3 stripe raw events deny authenticated" ON public.stripe_raw_events;
CREATE POLICY "phase3 stripe raw events deny authenticated" ON public.stripe_raw_events
  AS PERMISSIVE FOR ALL TO authenticated USING (false) WITH CHECK (false);
GRANT SELECT ON TABLE public.stripe_raw_events TO authenticated;

CREATE POLICY "phase3 donation crm links deny authenticated" ON public.donation_crm_links
  AS PERMISSIVE FOR ALL TO authenticated USING (false) WITH CHECK (false);

CREATE POLICY "phase3 staged gift allocations deny authenticated" ON public.staged_gift_allocations
  AS PERMISSIVE FOR ALL TO authenticated USING (false) WITH CHECK (false);

CREATE POLICY "phase3 staged gifts deny authenticated" ON public.staged_gifts
  AS PERMISSIVE FOR ALL TO authenticated USING (false) WITH CHECK (false);

COMMIT;
