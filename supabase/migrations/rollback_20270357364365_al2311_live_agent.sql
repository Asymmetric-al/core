-- Rollback of 20270357364365_al2311_live_agent.sql. Operator use only; the migration runner
-- never applies it. Run it before the rollback of 20270357363150_al2310_service_accounts.sql,
-- and only while no command calls tenant_guard.lock_live_agent. It changes no row, so it
-- also runs while an agent exists.
BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION tenant_guard.lock_live_agent(UUID, UUID, UUID, BIGINT, TEXT);

REVOKE UPDATE (updated_at) ON TABLE authz.service_accounts FROM tenant_guard;
REVOKE SELECT ON TABLE authz.service_accounts, authz.service_account_capability_grants
  FROM tenant_guard;

DROP POLICY tenant_guard_isolation ON authz.service_account_capability_grants;
DROP POLICY tenant_guard_isolation ON authz.service_accounts;

COMMENT ON TABLE authz.service_accounts IS
  'Service accounts, the accounts agents act through (#669(c), AL-2310): one organization, one owner''s membership, no role. Deny-all, no writer yet.';
COMMENT ON TABLE authz.service_account_capability_grants IS
  'The rights a service account was given (#669(c), AL-2310). It may use one only while its owner holds it too. Deny-all, no writer yet.';

COMMIT;
