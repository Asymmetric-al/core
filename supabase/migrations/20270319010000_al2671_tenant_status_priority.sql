-- AL-2671 / FR-55 (SC-10): an operator can suspend an organization that never
-- stops working.
--
-- A command reads its organization's status through private.share_lock_tenant,
-- which locks the public.tenants row FOR SHARE until the command commits. A
-- waiting row lock does not hold back a new shared one, so while commands
-- overlap (200 ms each is enough) platform.set_tenant_status waited until the
-- traffic stopped (6,003 ms measured), or until the hosted lock_timeout of
-- 8 s refused it.
--
-- The row locks keep doing their work. What is added is a queue in front of
-- them, a transaction advisory lock on 'tenant_status:<tenant id>', which
-- Postgres grants in order of arrival: once a status change waits in it, later
-- commands wait behind that change instead of passing it.
--
-- 1. private.share_lock_tenant(uuid) joins the queue as a sharer, then takes
--    the same FOR SHARE and returns the same status. Commands still run
--    together. A transaction that already holds the queue takes it again at
--    once, even while a status change waits.
-- 2. private.lock_tenant(uuid) does the same before its unchanged FOR NO KEY
--    UPDATE. Three member commands take it first and share_lock_tenant after.
--    Holding only the row, they would wait for the status change while it
--    waits for them (40P01).
-- 3. platform.set_tenant_status(uuid, text, text), suspending or reactivating,
--    takes the queue alone, then the row FOR NO KEY UPDATE instead of FOR
--    UPDATE. Status is in no key, so nothing is lost, and the change no longer
--    waits for a transaction that has only inserted a row naming the
--    organization. Money workers insert before they call share_lock_tenant;
--    with FOR UPDATE the two would wait for each other (40P01).
--    Closing joins the queue as a sharer and keeps FOR UPDATE, because its
--    obligation check must see every such insert. A closure therefore still
--    waits for work under way, as before; an operator suspends first and then
--    closes.
-- 4. public.update_donor_portal_profile, public.update_own_profile and
--    public.set_donor_avatar locked the row directly and then wait for a donor
--    or profile row that a money worker can hold. They now read the status
--    through private.share_lock_tenant, for the reason given in 2.
-- 5. private.set_tenant_deductibility_default(uuid, text) locked the row, and
--    its command joins the queue only afterwards. It now takes
--    private.lock_tenant first, for the reason given in 2.
--
-- What stays: every status check, refusal, message, signature, return shape,
-- mark, owner and grant. No tenant_guard function gains a privilege on
-- public.tenants. A donor's stop in a suspended organization
-- (20270255010000) reads its status through share_lock_tenant and still
-- accepts a suspended one.
--
-- During the deploy, a transaction that began under the old functions holds
-- only the row lock. The row locks still order it against a status change.
--
-- Locks: metadata only, on the seven replaced functions. No row is read or
-- written. lock_timeout = '5s' stops rather than queue behind traffic.
--
-- Recovery. Nothing here is written to run twice: a run lost between its
-- COMMIT and its ledger row stops on the next run at the first patch
-- ('Unexpected definition of platform.set_tenant_status(uuid,text,text)',
-- P0001) and changes nothing. This file has committed when this read-only
-- check is true: SELECT
-- pg_catalog.pg_get_functiondef('platform.set_tenant_status(uuid,text,text)'::regprocedure)
-- LIKE '%tenant_status:%'. Then follow the steps of docs/ops/release-job.md,
-- "If the migration committed but its ledger row is missing", with this check
-- and this file's version, 20270319010000, in place of the section's own.
--
-- Down: rollback_20270319010000_al2671_tenant_status_priority.sql restores all
-- seven functions. No application change depends on this file.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION private.share_lock_tenant(p_tenant_id uuid)
RETURNS text
LANGUAGE sql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('tenant_status:' || p_tenant_id::TEXT, 0));
  SELECT t.status
    FROM public.tenants AS t
   WHERE t.id = p_tenant_id
     FOR SHARE;
$function$;

COMMENT ON FUNCTION private.share_lock_tenant(uuid) IS
  'Share-locks a tenant row and returns its current status so tenant_guard commands serialize against concurrent tenant suspension or closure without granting SELECT on public.tenants to tenant_guard. It first joins the tenant_status queue, so a waiting status change is not passed by later commands (AL-2671 FR-55). EXECUTE for tenant_guard only.';

CREATE OR REPLACE FUNCTION private.lock_tenant(p_tenant_id uuid)
RETURNS text
LANGUAGE sql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('tenant_status:' || p_tenant_id::TEXT, 0));
  SELECT t.status
    FROM public.tenants AS t
   WHERE t.id = p_tenant_id
     FOR NO KEY UPDATE;
$function$;

COMMENT ON FUNCTION private.lock_tenant(uuid) IS
  'Shared tenant-row serialization lock (AL-2676 WP3c, F1, R17). Locks public.tenants FOR NO KEY UPDATE and returns its status so tenant_guard commands serialize with platform.issue_admin_invitation without blocking concurrent FOR KEY SHARE foreign-key inserts or granting tenant_guard SELECT on public.tenants. It first joins the tenant_status queue as private.share_lock_tenant does (AL-2671 FR-55).';

DO $patch$
DECLARE
  target regprocedure := 'platform.set_tenant_status(uuid,text,text)'::regprocedure;
  body text := pg_catalog.pg_get_functiondef(target);
  old_text constant text := $old$
  SELECT t.status, t.updated_at
    INTO v_previous_status, v_updated_at
    FROM public.tenants AS t
   WHERE t.id = p_tenant_id
     FOR UPDATE;
$old$;
  new_text constant text := $new$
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
  SELECT t.status
    INTO v_tenant_status
    FROM public.tenants AS t
   WHERE t.id = p_tenant_id
     FOR SHARE;
$old$;
  new_text constant text := $new$
  v_tenant_status := private.share_lock_tenant(p_tenant_id);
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
  target regprocedure := 'private.set_tenant_deductibility_default(uuid,text)'::regprocedure;
  body text := pg_catalog.pg_get_functiondef(target);
  old_text constant text := $old$
BEGIN
  SELECT t.org_settings ->> 'deductibility_policy'
$old$;
  new_text constant text := $new$
BEGIN
  PERFORM private.lock_tenant(p_tenant_id);
  SELECT t.org_settings ->> 'deductibility_policy'
$new$;
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(body, old_text)) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of %', target;
  END IF;
  EXECUTE pg_catalog.replace(body, old_text, new_text);
END
$patch$;

COMMIT;
