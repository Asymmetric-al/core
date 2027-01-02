-- Down for 20270357366951_al2683_support_visibility.sql (AL-2683). It loses no record. An
-- administrator then can't see or end a grant; an operator still can.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DROP FUNCTION public.end_tenant_support_access(uuid, uuid);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.end_tenant_support_access(uuid, uuid);
RESET ROLE;
DROP FUNCTION public.tenant_support_access(uuid);
REVOKE SELECT, UPDATE (ended_at, ended_by) ON TABLE authz.support_grants FROM tenant_guard;
DROP POLICY tenant_guard_isolation ON authz.support_grants;

COMMENT ON TABLE authz.support_grants IS
  'An operator''s read-only, time-boxed access to one organization (ADR-0228). Written by '
  'platform.open_support_access and platform.end_support_access alone. Not a membership.';

COMMIT;
