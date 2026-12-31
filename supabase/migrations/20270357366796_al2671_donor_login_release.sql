-- AL-2671 (FR-59, FR-87). The end of a donor login, and which login may claim.
--
-- private.donor_logins (20270357366795) keeps a donor's email address, so its row
-- goes with the login:
--   - deleting the login at the auth server deletes the row (the foreign key
--     becomes ON DELETE CASCADE);
--   - the auth server's soft deletion, which overwrites the address and sets
--     deleted_at in one statement, deletes the row as well. Until now the trigger
--     private.keep_donor_login_address refused that statement. It still refuses
--     it while the login has an account link or an active membership, as the
--     foreign keys do for a deletion, so a login is ended only after its donor
--     account. It also still refuses every other change of the address.
-- Afterwards the email address has no login at that organization, and the donor's
-- next sign-in there reserves a new one.
--
-- With a zone, a link that claims a giving record now goes to the organization's own
-- login alone. 20270357366795 still accepted the login that several organizations
-- share where the email address had none there. A registration link still accepts it.
-- While no row of private.core_surface_hosts has an account_zone, the lookup
-- answers the shared login, and nothing changes.
--
-- Replaces private.keep_donor_login_address, from 20270357366795 with one branch
-- more. Patches one expression of tenant_guard.issue_account_claim_link, from the
-- definition in the database, and stops when that text is not there exactly once.
-- Signature, owner, security and grants of both stay.
--
-- The running release creates no donor login and no zone is written, so apps and
-- database can ship in either order.
--
-- Locks, until COMMIT: ACCESS EXCLUSIVE on private.donor_logins and SHARE ROW
-- EXCLUSIVE on auth.users, for the foreign key. Reads of auth.users go on; a sign-in
-- that writes its login waits. The new key is checked against private.donor_logins,
-- which is empty while no zone is written. Each wait is at most five seconds.
--
-- Recovery. This file runs in one transaction. A second run stops at the
-- expression of issue_account_claim_link, which is then already replaced, and
-- changes nothing. The check is true only once this file has committed. Then follow docs/ops/release-job.md, "If the
-- migration committed but its ledger row is missing".
-- Check begins
-- SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint AS c
--                 WHERE c.conrelid = pg_catalog.to_regclass('private.donor_logins')
--                   AND c.conname = 'donor_logins_user_id_fkey' AND c.confdeltype = 'c') AS committed;
-- Check ends
-- Version: 20270357366796.
--
-- Grants: docs/security/function-execute-grants/al-2671-donor-logins.md.
-- Down: rollback_20270357366796_al2671_donor_login_release.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE OR REPLACE FUNCTION private.keep_donor_login_address()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_address text;
  v_tenant uuid;
BEGIN
  SELECT d.login_address INTO v_address
    FROM private.donor_logins AS d WHERE d.user_id = NEW.id;
  IF FOUND THEN
    IF pg_catalog.to_jsonb(NEW) ->> 'deleted_at' IS NOT NULL THEN
      IF EXISTS (SELECT 1 FROM public.account_links AS a WHERE a.user_id = NEW.id)
         OR EXISTS (SELECT 1 FROM authz.memberships AS m
                     WHERE m.user_id = NEW.id AND m.is_active) THEN
        RAISE EXCEPTION 'donor_login_has_an_account' USING ERRCODE = '23503';
      END IF;
      DELETE FROM private.donor_logins AS d WHERE d.user_id = NEW.id;
      RETURN NULL;
    END IF;
    IF NEW.email IS DISTINCT FROM v_address OR COALESCE(NEW.email_change, '') <> '' THEN
      RAISE EXCEPTION 'donor_login_address_is_fixed' USING ERRCODE = '42501';
    END IF;
    RETURN NULL;
  END IF;

  IF pg_catalog.lower(NEW.email) ~ '@donor-login\.invalid$' THEN
    PERFORM 1 FROM private.core_surface_hosts AS h
      WHERE h.surface = 'donor_account' AND h.account_zone IS NOT NULL
        FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'donor_login_needs_an_account_zone' USING ERRCODE = '42501';
    END IF;
    UPDATE private.donor_logins AS d
       SET user_id = NEW.id
     WHERE d.login_address = NEW.email AND d.user_id IS NULL
    RETURNING d.tenant_id INTO v_tenant;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'donor_login_not_reserved' USING ERRCODE = '42501';
    END IF;
    IF private.is_platform_operator(NEW.id)
       OR EXISTS (SELECT 1 FROM public.account_links AS a
                   WHERE a.user_id = NEW.id AND a.tenant_id <> v_tenant)
       OR EXISTS (SELECT 1 FROM authz.memberships AS m
                   WHERE m.user_id = NEW.id AND (m.tenant_id <> v_tenant OR m.role <> 'donor')) THEN
      RAISE EXCEPTION 'donor_login_has_other_use' USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NULL;
END;
$$;

ALTER TABLE private.donor_logins
  DROP CONSTRAINT donor_logins_user_id_fkey,
  ADD CONSTRAINT donor_logins_user_id_fkey
    FOREIGN KEY (user_id) REFERENCES auth.users (id) ON DELETE CASCADE;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DO $patch$
DECLARE
  v_body text := pg_catalog.pg_get_functiondef(
    'tenant_guard.issue_account_claim_link(uuid,uuid,text,bytea,bytea,bytea)'::regprocedure);
  v_old text := $q$COALESCE(
          private.login_by_email(p_tenant_id, v_email), private.login_by_email(v_email)
        ) IS DISTINCT FROM p_user_id$q$;
  v_new text := $q$private.login_by_email(p_tenant_id, v_email) IS DISTINCT FROM p_user_id$q$;
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(v_body, v_old), 1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of tenant_guard.issue_account_claim_link';
  END IF;
  EXECUTE pg_catalog.replace(v_body, v_old, v_new);
END $patch$;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
