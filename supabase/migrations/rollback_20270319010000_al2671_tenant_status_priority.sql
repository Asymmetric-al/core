-- Rollback of 20270319010000_al2671_tenant_status_priority.sql: the seven
-- functions lock the public.tenants row as they did before, without the
-- tenant_status queue, so a suspension again waits until overlapping commands
-- stop. Signatures, owners and grants do not change and no row is touched.
-- No application release has to be reverted first.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $patch$
DECLARE
  target regprocedure := 'private.set_tenant_deductibility_default(uuid,text)'::regprocedure;
  body text := pg_catalog.pg_get_functiondef(target);
  old_text constant text := $old$
BEGIN
  PERFORM private.lock_tenant(p_tenant_id);
  SELECT t.org_settings ->> 'deductibility_policy'
$old$;
  new_text constant text := $new$
BEGIN
  SELECT t.org_settings ->> 'deductibility_policy'
$new$;
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(body, old_text)) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of %', target;
  END IF;
  EXECUTE pg_catalog.replace(body, old_text, new_text);
END
$patch$;

DO $patch$
DECLARE
  target regprocedure;
  body text;
  old_text constant text := $old$
  v_tenant_status := private.share_lock_tenant(p_tenant_id);
$old$;
  new_text constant text := $new$
  SELECT t.status
    INTO v_tenant_status
    FROM public.tenants AS t
   WHERE t.id = p_tenant_id
     FOR SHARE;
$new$;
BEGIN
  FOREACH target IN ARRAY ARRAY[
    'public.update_donor_portal_profile(uuid,jsonb,jsonb)',
    'public.update_own_profile(uuid,jsonb,jsonb)',
    'public.set_donor_avatar(uuid,uuid)'
  ]::regprocedure[] LOOP
    body := pg_catalog.pg_get_functiondef(target);
    IF pg_catalog.cardinality(pg_catalog.string_to_array(body, old_text)) <> 2 THEN
      RAISE EXCEPTION 'Unexpected definition of %', target;
    END IF;
    EXECUTE pg_catalog.replace(body, old_text, new_text);
  END LOOP;
END
$patch$;

DO $patch$
DECLARE
  target regprocedure := 'platform.set_tenant_status(uuid,text,text)'::regprocedure;
  body text := pg_catalog.pg_get_functiondef(target);
  old_text constant text := $old$
  -- Later commands wait behind this one (AL-2671 FR-55). A closure waits with
  -- them, not ahead, and for every insert under way: its check must see them.
  IF p_status = 'closed' THEN
    PERFORM pg_catalog.pg_advisory_xact_lock_shared(
      pg_catalog.hashtextextended('tenant_status:' || p_tenant_id::TEXT, 0));
    SELECT t.status, t.updated_at
      INTO v_previous_status, v_updated_at
      FROM public.tenants AS t
     WHERE t.id = p_tenant_id
       FOR UPDATE;
  ELSE
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('tenant_status:' || p_tenant_id::TEXT, 0));
    SELECT t.status, t.updated_at
      INTO v_previous_status, v_updated_at
      FROM public.tenants AS t
     WHERE t.id = p_tenant_id
       FOR NO KEY UPDATE;
  END IF;
$old$;
  new_text constant text := $new$
  SELECT t.status, t.updated_at
    INTO v_previous_status, v_updated_at
    FROM public.tenants AS t
   WHERE t.id = p_tenant_id
     FOR UPDATE;
$new$;
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(body, old_text)) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of %', target;
  END IF;
  EXECUTE pg_catalog.replace(body, old_text, new_text);
END
$patch$;

CREATE OR REPLACE FUNCTION private.lock_tenant(p_tenant_id uuid)
RETURNS text
LANGUAGE sql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT t.status
    FROM public.tenants AS t
   WHERE t.id = p_tenant_id
     FOR NO KEY UPDATE;
$function$;

COMMENT ON FUNCTION private.lock_tenant(uuid) IS
  'Shared tenant-row serialization lock (AL-2676 WP3c, F1, R17). Locks public.tenants FOR NO KEY UPDATE and returns its status so tenant_guard commands serialize with platform.issue_admin_invitation without blocking concurrent FOR KEY SHARE foreign-key inserts or granting tenant_guard SELECT on public.tenants.';

CREATE OR REPLACE FUNCTION private.share_lock_tenant(p_tenant_id uuid)
RETURNS text
LANGUAGE sql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT t.status
    FROM public.tenants AS t
   WHERE t.id = p_tenant_id
     FOR SHARE;
$function$;

COMMENT ON FUNCTION private.share_lock_tenant(uuid) IS
  'Share-locks a tenant row and returns its current status so tenant_guard commands serialize against concurrent tenant suspension or closure without granting SELECT on public.tenants to tenant_guard. EXECUTE for tenant_guard only.';

COMMIT;
