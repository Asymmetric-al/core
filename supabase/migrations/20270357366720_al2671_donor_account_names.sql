-- EXPAND-EXCEPTION: The one REVOKE on a table covers private.donor_account_names, which this file creates, or which its own down file kept; no role was ever granted anything on it. issue=AL-2671
-- AL-2671 (FR-59, FR-87). Each organization's donor account has its own
-- address, `<label>.<donor account zone>`. This migration holds the labels.
--
-- It adds private.donor_account_names, one current label per organization,
-- copied once from tenants.slug. A label does not follow a later change of the
-- slug, because bookmarks and mails carry it. A slug that cannot be a label, is
-- reserved or is taken becomes `org-` and the organization's id without dashes.
-- A trigger names every new organization in the same way, and a second one
-- removes the labels of an organization that is deleted.
--
-- An address never passes to another organization while the one it was given to
-- exists. The down file therefore keeps the table, its rows and the second
-- trigger. This file creates the table only where it is missing, writes the
-- second trigger and its function again in either case, and names only the
-- organizations that have no current label.
--
-- It adds three reads: public.resolve_donor_account_name (label to
-- organization, before anyone is signed in), public.donor_account_label (an
-- organization's current label, for service_role) and public.caller_has_donor_history_at (the
-- caller's own donor history at one organization).
--
-- It replaces five public wrappers that service_role alone may execute:
-- signed_in_gift_for_fund, signed_in_gift_for_worker,
-- signed_in_recurring_gift_for_fund, signed_in_recurring_gift_for_worker and
-- recurring_restart_terms. Each accepts an optional `account_organization` in
-- its request and answers for that organization only. Without the key they
-- answer as before. Signatures, owner, INVOKER, search_path and grants of the
-- five are unchanged.
--
-- The running release reads none of the new objects and sends no
-- `account_organization`, so apps and database can ship in either order. The
-- app asks for a label only while DONOR_ACCOUNT_ZONE is set.
--
-- Locks. CREATE TRIGGER and the foreign key each take SHARE ROW EXCLUSIVE on
-- public.tenants for the length of this transaction: reads go on, an insert of
-- an organization waits. The only rows written are one per organization in the
-- new table.
--
-- Recovery. This file runs in one transaction. A second run on top of a
-- committed one fails at private.donor_account_label_for, which then exists, and
-- changes nothing. A run after the down file succeeds: every organization that
-- had a label keeps it, and one that was added in between gets its own. This
-- read-only check is true only once this file has committed, and false again
-- after the down file:
-- Check begins
-- SELECT pg_catalog.to_regclass('private.donor_account_names') IS NOT NULL
--    AND pg_catalog.to_regprocedure('public.resolve_donor_account_name(text)') IS NOT NULL
--    AS committed;
-- Check ends
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing".
--
-- Grants: docs/security/function-execute-grants/al-2671-donor-account-names.md.
-- Down: the matching rollback_ file of the same name.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE TABLE IF NOT EXISTS private.donor_account_names (
  label text COLLATE "C" PRIMARY KEY
    CONSTRAINT donor_account_names_label_check
    CHECK (label ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$' AND label !~ '^..--'),
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  is_current boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE UNIQUE INDEX IF NOT EXISTS donor_account_names_current_key
  ON private.donor_account_names (tenant_id) WHERE is_current;
CREATE INDEX IF NOT EXISTS donor_account_names_tenant_id_idx
  ON private.donor_account_names (tenant_id);

ALTER TABLE private.donor_account_names ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.donor_account_names FORCE ROW LEVEL SECURITY;
REVOKE ALL ON private.donor_account_names
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

COMMENT ON TABLE private.donor_account_names IS
  'The host labels of the organizations'' donor accounts. One label per organization is current; an earlier one keeps leading to it.';

CREATE FUNCTION private.donor_account_label_for(p_tenant_id uuid, p_slug text)
RETURNS text
LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_slug COLLATE "C" ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$'
     AND p_slug COLLATE "C" !~ '^..--'
     AND p_slug COLLATE "C" !~ '^org-[0-9a-f]{32}$'
     AND p_slug COLLATE "C" <> ALL (ARRAY[
       'www', 'api', 'admin', 'app', 'auth', 'account', 'accounts', 'donor',
       'give', 'login', 'mail', 'missionary', 'staff', 'support', 'status',
       'static', 'assets'])
    THEN p_slug
    ELSE 'org-' || pg_catalog.replace(p_tenant_id::text, '-', '')
  END;
$$;

CREATE FUNCTION private.name_donor_account()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  INSERT INTO private.donor_account_names (label, tenant_id)
  VALUES (private.donor_account_label_for(NEW.id, NEW.slug), NEW.id)
  ON CONFLICT (label) DO NOTHING;

  IF NOT FOUND THEN
    INSERT INTO private.donor_account_names (label, tenant_id)
    VALUES (private.donor_account_label_for(NEW.id, NULL), NEW.id);
  END IF;

  RETURN NULL;
END;
$$;

CREATE TRIGGER name_donor_account
  AFTER INSERT ON public.tenants
  FOR EACH ROW EXECUTE FUNCTION private.name_donor_account();

CREATE OR REPLACE FUNCTION private.forget_donor_account_names()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  DELETE FROM private.donor_account_names AS n WHERE n.tenant_id = OLD.id;

  RETURN OLD;
END;
$$;

CREATE OR REPLACE TRIGGER forget_donor_account_names
  BEFORE DELETE ON public.tenants
  FOR EACH ROW EXECUTE FUNCTION private.forget_donor_account_names();
ALTER TABLE public.tenants ENABLE ALWAYS TRIGGER forget_donor_account_names;

INSERT INTO private.donor_account_names (label, tenant_id)
SELECT private.donor_account_label_for(t.id, t.slug), t.id
  FROM public.tenants AS t
 WHERE NOT EXISTS (
   SELECT 1 FROM private.donor_account_names AS n
    WHERE n.tenant_id = t.id AND n.is_current)
ON CONFLICT (label) DO NOTHING;

INSERT INTO private.donor_account_names (label, tenant_id)
SELECT private.donor_account_label_for(t.id, NULL), t.id
  FROM public.tenants AS t
 WHERE NOT EXISTS (
   SELECT 1 FROM private.donor_account_names AS n
    WHERE n.tenant_id = t.id AND n.is_current);

CREATE FUNCTION public.resolve_donor_account_name(p_label text)
RETURNS TABLE (tenant_id uuid, display_name text)
LANGUAGE sql STABLE STRICT SECURITY DEFINER SET search_path = ''
AS $$
  SELECT t.id, COALESCE(b.display_name, t.name)
    FROM private.donor_account_names AS n
    JOIN public.tenants AS t
      ON t.id = n.tenant_id AND t.status IN ('active', 'suspended')
    LEFT JOIN public.donor_account_brands AS b ON b.tenant_id = t.id
   WHERE n.label = (p_label COLLATE "C");
$$;

CREATE FUNCTION public.donor_account_label(p_tenant_id uuid)
RETURNS text
LANGUAGE sql STABLE STRICT SECURITY DEFINER SET search_path = ''
AS $$
  SELECT n.label
    FROM private.donor_account_names AS n
    JOIN public.tenants AS t
      ON t.id = n.tenant_id AND t.status IN ('active', 'suspended')
   WHERE n.tenant_id = p_tenant_id AND n.is_current;
$$;

CREATE FUNCTION public.caller_has_donor_history_at(p_tenant_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM authz.memberships AS m
     WHERE m.user_id = (SELECT auth.uid()) AND m.tenant_id = p_tenant_id
       AND m.role = 'donor' AND m.revoked_at IS NOT NULL
  ) OR EXISTS (
    SELECT 1 FROM public.account_links AS l
     WHERE l.user_id = (SELECT auth.uid()) AND l.tenant_id = p_tenant_id
  );
$$;

REVOKE ALL ON FUNCTION private.donor_account_label_for(uuid, text)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION private.name_donor_account()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION private.forget_donor_account_names()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION public.resolve_donor_account_name(text)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION public.donor_account_label(uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION public.caller_has_donor_history_at(uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.resolve_donor_account_name(text) TO anon;
GRANT EXECUTE ON FUNCTION public.donor_account_label(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.caller_has_donor_history_at(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.signed_in_gift_for_fund(p_fund_id uuid, p_step text, p_request jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_org UUID;
BEGIN
  SELECT f.tenant_id INTO v_org FROM public.funds AS f WHERE f.id = p_fund_id;

  IF v_org IS NULL
     OR (p_request ? 'account_organization'
         AND (p_request ->> 'account_organization') IS DISTINCT FROM v_org::text) THEN
    RAISE EXCEPTION 'target_not_found'
      USING ERRCODE = '22023',
            DETAIL = 'The designation is not an active fund or worker of an organization.';
  END IF;

  RETURN tenant_guard.signed_in_gift(
    v_org, pg_catalog.jsonb_build_object('fund_id', p_fund_id), p_step, p_request
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.signed_in_gift_for_worker(p_missionary_id uuid, p_step text, p_request jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_org UUID;
BEGIN
  SELECT m.tenant_id INTO v_org FROM public.missionaries AS m WHERE m.id = p_missionary_id;

  IF v_org IS NULL
     OR (p_request ? 'account_organization'
         AND (p_request ->> 'account_organization') IS DISTINCT FROM v_org::text) THEN
    RAISE EXCEPTION 'target_not_found'
      USING ERRCODE = '22023',
            DETAIL = 'The designation is not an active fund or worker of an organization.';
  END IF;

  RETURN tenant_guard.signed_in_gift(
    v_org, pg_catalog.jsonb_build_object('missionary_id', p_missionary_id), p_step, p_request
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.signed_in_recurring_gift_for_fund(p_fund_id uuid, p_req jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT t.tenant_id INTO v_tenant FROM public.funds AS t WHERE t.id = p_fund_id;
  IF p_req ? 'account_organization'
     AND (p_req ->> 'account_organization') IS DISTINCT FROM v_tenant::text THEN
    RAISE EXCEPTION 'donor_assignment_required' USING ERRCODE = '42501';
  END IF;
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'not built yet' USING ERRCODE = '0A000';
  END IF;
  RETURN tenant_guard.signed_in_recurring_gift(v_tenant, pg_catalog.jsonb_build_object('fund_id', p_fund_id), p_req);
END;
$$;

CREATE OR REPLACE FUNCTION public.signed_in_recurring_gift_for_worker(p_missionary_id uuid, p_req jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT t.tenant_id INTO v_tenant FROM public.missionaries AS t WHERE t.id = p_missionary_id;
  IF p_req ? 'account_organization'
     AND (p_req ->> 'account_organization') IS DISTINCT FROM v_tenant::text THEN
    RAISE EXCEPTION 'donor_assignment_required' USING ERRCODE = '42501';
  END IF;
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'not built yet' USING ERRCODE = '0A000';
  END IF;
  RETURN tenant_guard.signed_in_recurring_gift(v_tenant, pg_catalog.jsonb_build_object('missionary_id', p_missionary_id), p_req);
END;
$$;

CREATE OR REPLACE FUNCTION public.recurring_restart_terms(p_group uuid, p_actor jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT g.tenant_id INTO v_tenant FROM public.recurring_groups AS g WHERE g.id = p_group;
  IF v_tenant IS NULL
     OR (p_actor ? 'account_organization'
         AND (p_actor ->> 'account_organization') IS DISTINCT FROM v_tenant::text) THEN
    RAISE EXCEPTION 'restart_unavailable' USING ERRCODE = 'P0002';
  END IF;
  RETURN tenant_guard.recurring_restart_terms(v_tenant, p_group, p_actor);
END;
$$;

NOTIFY pgrst, 'reload schema';

COMMIT;
