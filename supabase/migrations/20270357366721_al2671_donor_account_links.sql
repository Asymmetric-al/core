-- EXPAND-EXCEPTION: The one DROP is public.resolve_donor_account_name(text), created again below in this transaction with the same argument, owner and grant and one more column. Its only caller is the donor app, which asks only while DONOR_ACCOUNT_ZONE is set, reads the answer by column name and does without the new column; the variable is set nowhere hosted before this file is live. issue=AL-2671
-- AL-2671 (FR-59, FR-87). Each organization's donor account has its own
-- address, `<label>.<donor account zone>`. This migration makes the links in
-- donor mails lead there.
--
-- private.core_surface_hosts gets a nullable account_zone, on its donor_account
-- row only. The release step that writes `host` writes it from
-- scripts/release/core-surface-hosts.json. While it is null nothing changes.
--
-- private.protected_link_host stays the one rule for the address of a new link:
-- for donor_account it answers the organization's current address when a zone
-- is written, and the shared address otherwise. Staff and missionary links keep
-- their address. private.protected_link_host_admits(uuid, bigint, text, text)
-- is the one rule for a link that exists: its stored address is the shared one,
-- so that a link mailed before the change works until it expires, or one that
-- belongs to its own organization, current or earlier. The address of another
-- organization is never admitted.
--
-- These compared a stored address with private.protected_link_host and now ask
-- private.protected_link_host_admits; nothing else in them changes:
--   tenant_guard.press_protected_link
--   tenant_guard.redeem_protected_link
--   tenant_guard.read_protected_landing
--   tenant_guard.seal_protected_landing
--   tenant_guard.open_protected_landing
--   tenant_guard.stash_protected_landing_session
--   tenant_guard.confirm_protected_landing
--   tenant_guard.consume_protected_landing
--   tenant_guard.record_address_change
--   tenant_guard.issue_address_change (which older request it replaces)
--   tenant_guard.login_confirmation (starting and resuming registration)
--   tenant_guard.issue_account_claim_after_link
--   public.protected_link_origin
-- Signatures, owners, security, search_path and grants are unchanged. The step
-- that ends the change-over is a later migration: it takes the shared address
-- out of private.protected_link_host_admits for an organization with an
-- address of its own.
--
-- public.resolve_donor_account_name also returns the organization's current
-- label, so that an earlier address can lead to the current one. Two reads for
-- service_role are new: public.organization_account_membership (the donor
-- account a person has at one organization, active or suspended; staff and
-- missionary accounts open nothing on such an address) and
-- public.organization_account_site (the website an active organization's
-- registration mail belongs to).
--
-- The running release writes private.core_surface_hosts by naming surface and
-- host, and calls every function here as before, so apps and database can ship
-- in either order.
--
-- Locks. ACCESS EXCLUSIVE on private.core_surface_hosts (three rows) for the
-- length of this transaction: a mail link waits that long. No row is written.
--
-- Recovery. This file runs in one transaction. A second run fails at the new
-- column, which then exists, and changes nothing. This read-only check is true
-- only once this file has committed:
-- Check begins
-- SELECT pg_catalog.to_regprocedure('private.protected_link_host_admits(uuid,bigint,text,text)') IS NOT NULL
--    AND pg_catalog.to_regprocedure('public.organization_account_membership(uuid,text)') IS NOT NULL
--    AS committed;
-- Check ends
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing".
--
-- Grants: docs/security/function-execute-grants/al-2671-donor-account-links.md.
-- Down: the matching rollback_ file of the same name.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

ALTER TABLE private.core_surface_hosts
  ADD COLUMN account_zone text COLLATE "C"
    CONSTRAINT core_surface_hosts_account_zone_check
    CHECK (
      account_zone IS NULL
      OR (surface = 'donor_account'
          AND account_zone ~ '^[a-z0-9]([a-z0-9.-]{0,187}[a-z0-9])?(:[0-9]{2,5})?$')
    );

COMMENT ON COLUMN private.core_surface_hosts.account_zone IS
  'The zone below which each organization''s donor account has its address. Null while no organization has one.';

CREATE OR REPLACE FUNCTION private.protected_link_host(p_tenant_id uuid, p_name_generation bigint, p_surface text)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT COALESCE(
           (SELECT n.label || '.' || h.account_zone
              FROM private.donor_account_names AS n
             WHERE n.tenant_id = p_tenant_id AND n.is_current),
           h.host)
    FROM private.core_surface_hosts AS h
   WHERE h.surface = p_surface AND p_name_generation = 0 AND p_tenant_id IS NOT NULL;
$$;

CREATE FUNCTION private.protected_link_host_admits(p_tenant_id uuid, p_name_generation bigint, p_surface text, p_host text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM private.core_surface_hosts AS h
     WHERE h.surface = p_surface AND p_name_generation = 0 AND p_tenant_id IS NOT NULL
       AND (h.host = p_host
            OR EXISTS (
                 SELECT 1
                   FROM private.donor_account_names AS n
                  WHERE n.tenant_id = p_tenant_id
                    AND n.label || '.' || h.account_zone = p_host)));
$$;

CREATE OR REPLACE FUNCTION public.protected_link_origin(p_selector text)
RETURNS TABLE (tenant_id uuid, host text, surface text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT l.tenant_id, l.host::TEXT, l.surface
    FROM public.protected_action_links AS l
   WHERE l.selector = (p_selector COLLATE "C")
     AND l.name_generation = 0
     AND private.protected_link_host_admits(l.tenant_id, l.name_generation, l.surface, l.host);
$$;

DROP FUNCTION public.resolve_donor_account_name(text);
CREATE FUNCTION public.resolve_donor_account_name(p_label text)
RETURNS TABLE (tenant_id uuid, display_name text, current_label text)
LANGUAGE sql STABLE STRICT SECURITY DEFINER SET search_path = ''
AS $$
  SELECT t.id, COALESCE(b.display_name, t.name), c.label
    FROM private.donor_account_names AS n
    JOIN public.tenants AS t
      ON t.id = n.tenant_id AND t.status IN ('active', 'suspended')
    JOIN private.donor_account_names AS c ON c.tenant_id = t.id AND c.is_current
    LEFT JOIN public.donor_account_brands AS b ON b.tenant_id = t.id
   WHERE n.label = (p_label COLLATE "C");
$$;

CREATE FUNCTION public.organization_account_membership(p_tenant_id uuid, p_email text)
RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT m.id
    FROM authz.memberships AS m
    JOIN public.tenants AS t
      ON t.id = m.tenant_id AND t.status IN ('active', 'suspended')
   WHERE m.tenant_id = p_tenant_id
     AND m.user_id = private.login_by_email(public.normalize_email(p_email))
     AND m.role = 'donor'
     AND m.is_active
     AND m.revoked_at IS NULL
     AND private.recovery_recipient_eligible(p_tenant_id, m.user_id)
   ORDER BY m.id
   LIMIT 1;
$$;

CREATE FUNCTION public.organization_account_site(p_tenant_id uuid)
RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT s.id
    FROM public.sites AS s
    JOIN public.tenants AS t ON t.id = s.tenant_id AND t.status = 'active'
   WHERE s.tenant_id = p_tenant_id AND s.status = 'active'
   ORDER BY s.is_default DESC, s.id
   LIMIT 1;
$$;

REVOKE ALL ON FUNCTION private.protected_link_host_admits(uuid, bigint, text, text)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION public.resolve_donor_account_name(text)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION public.organization_account_membership(uuid, text)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION public.organization_account_site(uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.protected_link_host_admits(uuid, bigint, text, text) TO tenant_guard;
GRANT EXECUTE ON FUNCTION public.resolve_donor_account_name(text) TO anon;
GRANT EXECUTE ON FUNCTION public.organization_account_membership(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.organization_account_site(uuid) TO service_role;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DO $patch$
DECLARE
  v_target regprocedure;
  v_body text;
  v_new text;
  v_old constant text :=
    'private\.protected_link_host\((p_tenant_id, (v_link|l)\.name_generation, \2\.surface)\)';
  v_ask constant text := 'private.protected_link_host_admits(\1, \2.host)';
BEGIN
  FOREACH v_target IN ARRAY ARRAY[
    'tenant_guard.press_protected_link(uuid,text,text,bytea,bigint,bytea,bytea,bytea)',
    'tenant_guard.redeem_protected_link(uuid,text,text,bytea,bigint,bytea,bytea)',
    'tenant_guard.read_protected_landing(uuid,text,text,bytea,bigint)',
    'tenant_guard.seal_protected_landing(uuid,text,text,bytea,bigint,bytea)',
    'tenant_guard.open_protected_landing(uuid,text,text,bytea,bigint,text)',
    'tenant_guard.stash_protected_landing_session(uuid,text,text,bytea,bigint,text,uuid,bytea)',
    'tenant_guard.confirm_protected_landing(uuid,text,text,bytea,bigint,text,uuid)',
    'tenant_guard.consume_protected_landing(uuid,text,text,bytea,bigint,text,uuid)',
    'tenant_guard.record_address_change(uuid,text,text,bytea,bigint,text,uuid)',
    'tenant_guard.issue_address_change(uuid,bigint,text,uuid,text,text,text,bytea,bytea,text,bytea,bytea,integer,boolean,bigint)',
    'tenant_guard.login_confirmation(uuid,text,text,bytea,bigint,uuid,uuid)',
    'tenant_guard.issue_account_claim_after_link(uuid,text,bytea,bigint,uuid,bytea)'
  ]::regprocedure[] LOOP
    v_body := pg_catalog.pg_get_functiondef(v_target);
    IF pg_catalog.regexp_count(v_body, v_old || ' IS (NOT )?DISTINCT FROM \2\.host') <> 1 THEN
      RAISE EXCEPTION 'Unexpected definition of %', v_target;
    END IF;
    v_new := pg_catalog.regexp_replace(v_body, v_old || ' IS NOT DISTINCT FROM \2\.host', v_ask);
    v_new := pg_catalog.regexp_replace(v_new, v_old || ' IS DISTINCT FROM \2\.host', 'NOT ' || v_ask);
    EXECUTE v_new;
  END LOOP;
END $patch$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

NOTIFY pgrst, 'reload schema';

COMMIT;
