-- Down for 20270357366603_al2671_imported_donor_claim.sql. Restores the prior
-- definitions of private.account_claim_donor, private.account_claim_donor_by_id
-- and tenant_guard.import_batch_status first, then drops the command, its public
-- wrapper, the three helpers and the empty table. Roll the app back first.
-- Even a withdrawn confirmation records who confirmed the import and when.
-- If any remain, keep the evidence, audit entries and claimed histories in place
-- and repair forward.
-- Run this file before the rollback of 20270357366594, whose functions it uses.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';
SET LOCAL row_security = off;

-- Stop writers between the check and the drop. A filtered read must fail.
LOCK TABLE private.import_address_confirmations IN SHARE ROW EXCLUSIVE MODE;
DO $refuse$
BEGIN
  IF EXISTS (SELECT 1 FROM private.import_address_confirmations) THEN
    RAISE EXCEPTION 'Import address confirmations exist. Keep their history and repair forward instead.'
      USING ERRCODE = '23514';
  END IF;
END $refuse$;

DO $patch$
DECLARE
  v_target CONSTANT regprocedure := 'private.account_claim_donor(uuid,text,uuid)'::regprocedure;
  v_old CONSTANT text := $old$CASE
           WHEN private.import_address_confirmed(d.tenant_id, d.id) THEN 'staff'
           ELSE COALESCE(p.email_source, 'unproven')
         END,
         p.email_revision,$old$;
  v_new CONSTANT text := $new$COALESCE(p.email_source, 'unproven'), p.email_revision,$new$;
  v_body text := pg_catalog.pg_get_functiondef(v_target);
BEGIN
  IF length(v_body) - length(replace(v_body, v_old, '')) <> length(v_old) THEN
    RAISE EXCEPTION 'Unexpected definition of %', v_target;
  END IF;
  EXECUTE replace(v_body, v_old, v_new);
END $patch$;

DO $patch$
DECLARE
  v_target CONSTANT regprocedure := 'private.account_claim_donor_by_id(uuid,uuid,uuid)'::regprocedure;
  v_old CONSTANT text := $old$CASE
           WHEN private.import_address_confirmed(d.tenant_id, d.id) THEN 'staff'
           ELSE COALESCE(p.email_source, 'unproven')
         END,
         p.email_revision,$old$;
  v_new CONSTANT text := $new$COALESCE(p.email_source, 'unproven'), p.email_revision,$new$;
  v_body text := pg_catalog.pg_get_functiondef(v_target);
BEGIN
  IF length(v_body) - length(replace(v_body, v_old, '')) <> length(v_old) THEN
    RAISE EXCEPTION 'Unexpected definition of %', v_target;
  END IF;
  EXECUTE replace(v_body, v_old, v_new);
END $patch$;

DO $patch$
DECLARE
  v_target CONSTANT regprocedure := 'tenant_guard.import_batch_status(uuid,uuid,bigint)'::regprocedure;
  v_old CONSTANT text := $old$    'reversal', v_reversal,
    'addresses', (
      SELECT pg_catalog.jsonb_build_object(
               'confirmed_at', c.confirmed_at,
               'withdrawn_at', c.withdrawn_at
             )
        FROM private.import_address_confirmations AS c
       WHERE c.tenant_id = p_tenant_id
         AND c.batch_id = p_batch_id
    )
$old$;
  v_new CONSTANT text := $new$    'reversal', v_reversal
$new$;
  v_body text := pg_catalog.pg_get_functiondef(v_target);
BEGIN
  IF length(v_body) - length(replace(v_body, v_old, '')) <> length(v_old) THEN
    RAISE EXCEPTION 'Unexpected definition of %', v_target;
  END IF;
  EXECUTE replace(v_body, v_old, v_new);
END $patch$;

DROP FUNCTION public.confirm_import_addresses(UUID, TEXT, TEXT);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.confirm_import_addresses(UUID, UUID, TEXT, TEXT);
RESET ROLE;
DROP FUNCTION private.donor_is_from_import(UUID, UUID, UUID);
DROP FUNCTION private.import_address_confirmed(UUID, UUID);
DROP FUNCTION private.is_shared_mailbox_name(TEXT);
DROP TABLE private.import_address_confirmations;

COMMENT ON TABLE private.donor_email_provenance IS
  'Where a donor''s address came from (AL-2678): unproven, giver (a new gift''s donor, private.insert_giver_donor) or staff (a staff confirmation), and a revision that moves by one whenever the organization or normalized address changes. Written only by trigger zy_donor_email_provenance and postgres-owned functions; no API role reads or writes it. Only a proven address opens a claim, and a claim binds the revision at its token step.';

NOTIFY pgrst, 'reload schema';

COMMIT;
