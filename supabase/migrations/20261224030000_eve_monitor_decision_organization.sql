-- AL-2681 (the Eve human commands, pull request B). A monitor decision
-- takes the organization of its monitor run.
--
-- The engineering monitor records each run's governance decision in
-- public.eve_run_summaries under the run's own id, with no initiator
-- (packages/eve-runtime/src/monitors/sweep.ts creates the run first, then
-- records the decision). The trigger of 20261223010000 derives a summary's
-- organization from its initiator only, so a monitor decision had none and
-- no organization's governance page showed it.
--
-- 1. private.derive_eve_run_summary_tenant() is replaced. A summary's
--    organization is its initiator's profile's, as before; with no
--    initiator, it is the organization of the monitor run with the same id
--    (public.eve_engineering_monitor_runs.tenant_id, NOT NULL). An update
--    keeps the stored organization, as before, unless the row has none or
--    names a new initiator: then it is derived again. A summary with
--    neither an initiator nor a monitor run has no organization and is shown
--    to nobody. Its owner, definer, search path and grants are unchanged.
-- 2. The monitor decisions already stored with no organization take their
--    run's: an update that changes nothing else lets the trigger derive it.
--    The counts before and after are raised as notices.
--
-- Observed PostgreSQL 17 locks (guarded by SET LOCAL lock_timeout = '5s'):
--   - none on the function or a table for step 1, which changes the catalog
--     only
--   - ACCESS SHARE on public.eve_engineering_monitor_runs, which step 2
--     reads, and ROW EXCLUSIVE on public.eve_run_summaries, with a row lock
--     on each monitor decision with no organization; no other row is written
-- If the lock limit stops it (the retention run deleting a summary it
-- updates), nothing is applied; run it again. It has run when
--   SELECT pg_get_functiondef('private.derive_eve_run_summary_tenant()'::regprocedure)
--          LIKE '%eve_engineering_monitor_runs%';
-- answers true.
--
-- The older build is unchanged by this migration: its monitor decisions get
-- their organization at once from the trigger, and its governance page
-- shows them to that organization's administrator.
--
-- Down, an operator's last resort. Rows keep the organization they were
-- given. As written:
--   BEGIN;
--   SET LOCAL lock_timeout = '5s';
--   re-run, verbatim, the CREATE FUNCTION of private.derive_eve_run_summary_tenant()
--     from 20261223010000 as CREATE OR REPLACE FUNCTION;
--   COMMIT;

BEGIN;
SET LOCAL lock_timeout = '5s';

-- 1. The organization of a summary.
CREATE OR REPLACE FUNCTION private.derive_eve_run_summary_tenant()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_tenant UUID;
BEGIN
  IF TG_OP = 'UPDATE'
     AND OLD.tenant_id IS NOT NULL
     AND NOT (NEW.initiated_by_profile_id IS NOT NULL
              AND NEW.initiated_by_profile_id IS DISTINCT FROM OLD.initiated_by_profile_id) THEN
    NEW.tenant_id := OLD.tenant_id;
    RETURN NEW;
  END IF;

  IF NEW.initiated_by_profile_id IS NOT NULL THEN
    SELECT p.tenant_id INTO v_tenant
      FROM public.profiles AS p
     WHERE p.id = NEW.initiated_by_profile_id;
  ELSE
    SELECT r.tenant_id INTO v_tenant
      FROM public.eve_engineering_monitor_runs AS r
     WHERE r.id = NEW.id;
  END IF;

  NEW.tenant_id := v_tenant;
  RETURN NEW;
END;
$$;

-- 2. The monitor decisions stored with no organization.
DO $$
DECLARE
  v_before BIGINT;
  v_after BIGINT;
BEGIN
  SELECT pg_catalog.count(*) INTO v_before
    FROM public.eve_run_summaries AS s
   WHERE s.tenant_id IS NULL
     AND EXISTS (
       SELECT 1 FROM public.eve_engineering_monitor_runs AS r WHERE r.id = s.id
     );

  UPDATE public.eve_run_summaries AS s
     SET updated_at = s.updated_at
   WHERE s.tenant_id IS NULL
     AND EXISTS (
       SELECT 1 FROM public.eve_engineering_monitor_runs AS r WHERE r.id = s.id
     );

  SELECT pg_catalog.count(*) INTO v_after
    FROM public.eve_run_summaries AS s
   WHERE s.tenant_id IS NULL
     AND EXISTS (
       SELECT 1 FROM public.eve_engineering_monitor_runs AS r WHERE r.id = s.id
     );

  RAISE NOTICE 'monitor decisions with no organization: % before, % after', v_before, v_after;
END;
$$;

COMMIT;
