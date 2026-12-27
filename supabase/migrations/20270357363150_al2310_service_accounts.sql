-- AL-2310 (#669 slice (c)): service accounts, the accounts agents act through.
-- Preparation only: nothing reads or writes any of this yet.
--
-- 1. authz.service_accounts: one row per agent account. It belongs to one
--    organization and to one live person there, its owner, named by the
--    owner's membership and never by the login. It has no role. A key on
--    (owner_membership_id, tenant_id) refuses an owner of another
--    organization, and refuses to move either row to another organization.
--    sender_constraint is a place kept for tokens bound to their sender; a
--    check holds it empty until that exists.
-- 2. authz.service_account_capability_grants: the rights an account was given,
--    one row per right, with who gave it. An end is a date or absent, never
--    infinity. There is no row that denies. What an
--    account may do is never stored: it is these rights as far as its owner
--    holds them at that moment (packages/api/src/principal/service-account.ts).
-- 3. Both tables force row security, have no policy, and give nobody a
--    privilege. The first writer adds its own.
-- 4. public.audit_logs gets acted_by_agent, token_id and human_owner_id
--    (ADR-0240, section 5), all empty. No row changes. They follow user_id:
--    plain ids without a foreign key, so an account can end and the record of
--    what it did stays. The table's own grants and its staff read policy cover
--    them, so an organization's staff can read them.
--
-- ON DELETE RESTRICT: an owner's or a granter's membership cannot be deleted
-- while a row here names it, nor an organization while it has an account.
-- Ending a membership is an update and still works. Erasing a person and
-- closing an account (ADR-0239) delete memberships, so whoever writes the first
-- row here must also end a person's agents in those two commands.
--
-- Locks: the foreign keys take SHARE ROW EXCLUSIVE on public.tenants and
-- authz.memberships and hold it until this file commits: reads go on, writes
-- to both wait. The audit columns take ACCESS EXCLUSIVE on public.audit_logs
-- and come last, so that lock is held for one statement; a column without a
-- default or a check reads and rewrites no row. While that lock is waited for,
-- at most 5 seconds, the first two are held. lock_timeout = '5s' stops rather
-- than queue behind traffic.
--
-- Recovery. A second run stops at CREATE TABLE (42P07) and changes nothing.
-- This file has committed when this read-only check is true:
--   SELECT to_regclass('authz.service_accounts') IS NOT NULL;
-- Down: rollback_20270357363150_al2310_service_accounts.sql, which refuses
-- while an account, a grant or an audit record of an agent exists.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles AS r
     WHERE r.rolname = current_user AND (r.rolsuper OR r.rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'authz.service_accounts and authz.service_account_capability_grants need an owner that bypasses row security: both force it and have no policy, so any other owner could never read or write a row'
      USING ERRCODE = '42501';
  END IF;
END;
$$;

CREATE TABLE authz.service_accounts (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  tenant_id UUID NOT NULL,
  owner_membership_id UUID NOT NULL,
  display_name TEXT NOT NULL
    CONSTRAINT service_accounts_display_name_check
    CHECK (pg_catalog.char_length(display_name) BETWEEN 1 AND 120),
  is_active BOOLEAN NOT NULL DEFAULT true,
  credential_epoch BIGINT NOT NULL DEFAULT 0
    CONSTRAINT service_accounts_credential_epoch_check
    CHECK (credential_epoch >= 0),
  sender_constraint TEXT
    CONSTRAINT service_accounts_sender_constraint_check
    CHECK (sender_constraint IS NULL),
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT service_accounts_id_tenant_uq UNIQUE (id, tenant_id),
  CONSTRAINT service_accounts_tenant_fk
    FOREIGN KEY (tenant_id)
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  CONSTRAINT service_accounts_owner_fk
    FOREIGN KEY (owner_membership_id, tenant_id)
    REFERENCES authz.memberships (id, tenant_id) ON DELETE RESTRICT
);

ALTER TABLE authz.service_accounts OWNER TO postgres;
ALTER TABLE authz.service_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE authz.service_accounts FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE authz.service_accounts
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

COMMENT ON TABLE authz.service_accounts IS
  'Service accounts, the accounts agents act through (#669(c), AL-2310): one organization, one owner''s membership, no role. Deny-all, no writer yet.';
COMMENT ON COLUMN authz.service_accounts.credential_epoch IS
  'Raised to end every credential issued before it.';
COMMENT ON COLUMN authz.service_accounts.sender_constraint IS
  'Kept for credentials bound to their sender. Held NULL until those exist.';

CREATE TABLE authz.service_account_capability_grants (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  service_account_id UUID NOT NULL,
  tenant_id UUID NOT NULL,
  capability TEXT NOT NULL
    CONSTRAINT sa_grants_capability_check
    CHECK (capability ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$'),
  granted_by_assignment_id UUID NOT NULL,
  expires_at TIMESTAMPTZ
    CONSTRAINT sa_grants_expires_at_check
    CHECK (pg_catalog.isfinite(expires_at)),
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT sa_grants_account_capability_uq
    UNIQUE (service_account_id, capability),
  CONSTRAINT sa_grants_tenant_fk
    FOREIGN KEY (tenant_id)
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  CONSTRAINT sa_grants_service_account_fk
    FOREIGN KEY (service_account_id, tenant_id)
    REFERENCES authz.service_accounts (id, tenant_id) ON DELETE CASCADE,
  CONSTRAINT sa_grants_granted_by_fk
    FOREIGN KEY (granted_by_assignment_id, tenant_id)
    REFERENCES authz.memberships (id, tenant_id) ON DELETE RESTRICT
);

ALTER TABLE authz.service_account_capability_grants OWNER TO postgres;
ALTER TABLE authz.service_account_capability_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE authz.service_account_capability_grants FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE authz.service_account_capability_grants
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

COMMENT ON TABLE authz.service_account_capability_grants IS
  'The rights a service account was given (#669(c), AL-2310). It may use one only while its owner holds it too. Deny-all, no writer yet.';

CREATE FUNCTION authz.set_service_account_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at := pg_catalog.now();
  RETURN NEW;
END;
$$;

ALTER FUNCTION authz.set_service_account_updated_at() OWNER TO postgres;
REVOKE ALL ON FUNCTION authz.set_service_account_updated_at()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER service_accounts_set_updated_at
  BEFORE UPDATE ON authz.service_accounts
  FOR EACH ROW
  EXECUTE FUNCTION authz.set_service_account_updated_at();

ALTER TABLE public.audit_logs
  ADD COLUMN acted_by_agent UUID,
  ADD COLUMN token_id UUID,
  ADD COLUMN human_owner_id UUID;

COMMENT ON COLUMN public.audit_logs.acted_by_agent IS
  'The service account that acted (ADR-0240). NULL when a person or Core itself acted. No writer yet.';
COMMENT ON COLUMN public.audit_logs.token_id IS
  'The id of the credential the agent used, never the credential. No writer yet.';
COMMENT ON COLUMN public.audit_logs.human_owner_id IS
  'The login of the person the agent acted for, as user_id names a login. No writer yet.';

SELECT pg_notify('pgrst', 'reload schema');

COMMIT;
