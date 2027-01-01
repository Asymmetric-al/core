-- Rollback of 20270357366943_al2687_country_risk.sql. Run the rollback of
-- 20270357366944_al2687_country_risk_lowering.sql first. It refuses once a
-- list, a policy, a worker's country, a review or an agreement is on record:
-- nothing else holds them.

BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.platform_country_risk_seed, private.country_risk_versions, private.country_risk,
  private.worker_countries, private.country_risk_reviews, private.worker_lowering_consents
  IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF (SELECT pg_catalog.strpos(p.prosrc, 'worker_lowering_consents') > 0
        FROM pg_catalog.pg_proc AS p
       WHERE p.oid = pg_catalog.to_regprocedure('tenant_guard.lift_worker_restriction(uuid,uuid,text,boolean,text)')) THEN
    RAISE EXCEPTION 'Roll back 20270357366944_al2687_country_risk_lowering.sql first' USING ERRCODE = '55000';
  END IF;
  IF EXISTS (SELECT 1 FROM private.platform_country_risk_seed)
     OR EXISTS (SELECT 1 FROM private.country_risk_versions)
     OR EXISTS (SELECT 1 FROM private.worker_countries)
     OR EXISTS (SELECT 1 FROM private.country_risk_reviews)
     OR EXISTS (SELECT 1 FROM private.worker_lowering_consents) THEN
    RAISE EXCEPTION 'Country risk is on record: this migration cannot be rolled back' USING ERRCODE = '55000';
  END IF;
END;
$$;

DROP FUNCTION public.keep_country_risk_review(UUID, TEXT);
DROP FUNCTION public.lower_worker_protection(UUID, TEXT, TEXT, BOOLEAN, DATE, TEXT, TEXT);
DROP FUNCTION public.worker_has_country_hold(UUID);
DROP FUNCTION public.create_worker_in_country(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, UUID, TEXT, BOOLEAN);
DROP FUNCTION public.read_worker_country(UUID, TEXT);
DROP FUNCTION public.set_worker_country(UUID, TEXT, TEXT);
DROP FUNCTION public.read_country_risk();
DROP FUNCTION public.adopt_country_risk_seed(TEXT, INTEGER, UUID, TEXT);
DROP FUNCTION public.set_country_risk(JSONB, TEXT, INTEGER, UUID, TEXT);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.keep_country_risk_review(UUID, UUID, TEXT);
DROP FUNCTION tenant_guard.lower_worker_protection(UUID, UUID, TEXT, TEXT, BOOLEAN, DATE, TEXT, TEXT);
DROP FUNCTION tenant_guard.worker_has_country_hold(UUID, UUID);
DROP FUNCTION tenant_guard.create_worker_in_country(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, UUID, TEXT, BOOLEAN);
DROP FUNCTION tenant_guard.read_worker_country(UUID, UUID, TEXT);
DROP FUNCTION tenant_guard.set_worker_country(UUID, UUID, TEXT, TEXT);
DROP FUNCTION tenant_guard.read_country_risk(UUID);
DROP FUNCTION tenant_guard.adopt_country_risk_seed(UUID, TEXT, INTEGER, UUID, TEXT);
DROP FUNCTION tenant_guard.set_country_risk(UUID, JSONB, TEXT, INTEGER, UUID, TEXT);
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION tenant_guard.adopt_country_risk(tenant_guard.command_context, JSONB, TEXT, INTEGER, UUID, TEXT);
DROP FUNCTION tenant_guard.apply_country_risk(UUID, UUID[], TEXT);
DROP FUNCTION tenant_guard.lock_country_risk_workers(UUID, UUID[]);
DROP FUNCTION tenant_guard.lock_country_risk(tenant_guard.command_context);
DROP TRIGGER erase_worker_country_risk ON private.erased_parties;
DROP FUNCTION private.erase_worker_country_risk();
DROP TRIGGER parties_end_worker_country_hold ON public.parties;
DROP FUNCTION private.end_worker_country_hold();
DROP TRIGGER parties_settle_country_risk_reviews ON public.parties;
DROP FUNCTION private.settle_country_risk_reviews();
DROP FUNCTION private.current_country_risk(UUID);

DROP TABLE private.worker_lowering_consents;
DROP TABLE private.country_risk_reviews;
DROP TABLE private.worker_countries;
DROP TABLE private.country_risk;
DROP TABLE private.country_risk_versions;
DROP TABLE private.platform_country_risk_seed;
DROP FUNCTION private.guard_erased_worker_country_risk();
DROP FUNCTION private.security_level_rank(TEXT);

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
