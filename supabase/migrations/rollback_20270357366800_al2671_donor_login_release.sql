-- Down for 20270357366800_al2671_donor_login_release.sql (AL-2671). Run it as the
-- migrating role, before the down file of 20270357366799.
--
-- It takes back one expression in each of two functions and the foreign key's
-- ON DELETE CASCADE. Rows of deleted logins stay deleted. Owners and grants are
-- unchanged. Afterwards deleting a donor login fails while its row exists, and a
-- claim link accepts the shared login again where the email address has no login.
--
-- Locks, until COMMIT: ACCESS EXCLUSIVE on private.donor_logins and SHARE ROW
-- EXCLUSIVE on auth.users. The foreign key is checked against
-- private.donor_logins. Each wait is at most five seconds.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DO $patch$
DECLARE
  v_body text := pg_catalog.pg_get_functiondef('private.keep_donor_login_address()'::regprocedure);
  v_new text := $q$  IF FOUND THEN
    IF NEW.email IS DISTINCT FROM v_address$q$;
  v_old text := $q$  IF FOUND THEN
    IF pg_catalog.to_jsonb(NEW) ->> 'deleted_at' IS NOT NULL THEN
      IF EXISTS (SELECT 1 FROM public.account_links AS a WHERE a.user_id = NEW.id)
         OR EXISTS (SELECT 1 FROM authz.memberships AS m
                     WHERE m.user_id = NEW.id AND m.is_active) THEN
        RAISE EXCEPTION 'donor_login_has_an_account' USING ERRCODE = '23503';
      END IF;
      DELETE FROM private.donor_logins AS d WHERE d.user_id = NEW.id;
      RETURN NULL;
    END IF;
    IF NEW.email IS DISTINCT FROM v_address$q$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(v_body, v_old), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of private.keep_donor_login_address()';
  END IF;
  EXECUTE pg_catalog.replace(v_body, v_old, v_new);
END $patch$;

ALTER TABLE private.donor_logins
  DROP CONSTRAINT donor_logins_user_id_fkey,
  ADD CONSTRAINT donor_logins_user_id_fkey
    FOREIGN KEY (user_id) REFERENCES auth.users (id) ON DELETE RESTRICT;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DO $patch$
DECLARE
  v_body text := pg_catalog.pg_get_functiondef(
    'tenant_guard.issue_account_claim_link(uuid,uuid,text,bytea,bytea,bytea)'::regprocedure);
  v_new text := $q$COALESCE(
          private.login_by_email(p_tenant_id, v_email), private.login_by_email(v_email)
        ) IS DISTINCT FROM p_user_id$q$;
  v_old text := $q$private.login_by_email(p_tenant_id, v_email) IS DISTINCT FROM p_user_id$q$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(v_body, v_old), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of tenant_guard.issue_account_claim_link';
  END IF;
  EXECUTE pg_catalog.replace(v_body, v_old, v_new);
END $patch$;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
