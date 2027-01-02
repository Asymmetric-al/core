-- Rollback for 20270357366942_al2687_accounting_names.sql.
--
-- Restores the 23 functions byte for byte and drops the helper. Accounting then shows
-- the profile's name of a protected worker again, so take this only to undo a fault.
-- No stored fact is changed.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

-- Each function must be as 20270357366942 left it.
DO $check$
DECLARE
  v_reader RECORD;
BEGIN
  FOR v_reader IN
    SELECT * FROM (VALUES
      ('private.accounting_staff_name(uuid,uuid)', '527e8b7edc634b86636b3457cdb30982'),
      ('private.accounting_placed_gifts(uuid,uuid,date,uuid,boolean,integer)', '4041028af8ce04649068ae0e0ebed0c1'),
      ('private.bank_evidence_page(uuid,uuid,uuid,uuid,boolean,date,uuid,integer)', '20c40efcc8bc166266139be1a67cc024'),
      ('private.native_book_check_shown(text,integer)', '22b5b0350cadd597ec70e1439b0d9d70'),
      ('tenant_guard.read_accounting_book_changes(uuid,uuid)', '77d33b51ded7b8d1a59237f0090b7f39'),
      ('tenant_guard.read_accounting_book_check(uuid,uuid)', '913872112c96b741fa72cd171f0bfd28'),
      ('tenant_guard.read_accounting_books(uuid,uuid)', '46bc9f13a51e2124dc727da581c6b9b9'),
      ('tenant_guard.read_accounting_chart(uuid,uuid)', '326c19f7f915c3bd30b91eb3fc1ea596'),
      ('tenant_guard.read_accounting_connection(uuid,uuid)', '1131063e5f2f41f5943a60c779b1c646'),
      ('tenant_guard.read_accounting_donor_terms(uuid,uuid)', 'f0ed5b7bdc2fcd3d61051d3a7323d100'),
      ('tenant_guard.read_accounting_entries(uuid,uuid,date,uuid,uuid,uuid,text)', 'b59e60fcd9d44ddbc37f002f6d6b31fb'),
      ('tenant_guard.read_accounting_entry(uuid,uuid,uuid)', 'f98dc375ca19b1d3d4f7f74cae8964ea'),
      ('tenant_guard.read_accounting_fund_mapping(uuid,uuid)', 'cf6eee51c95a4f62ba6587f1252026a0'),
      ('tenant_guard.read_accounting_periods(uuid,uuid)', '9e0d0253a481205d1b306234e1c83e8a'),
      ('tenant_guard.read_accounting_policy(uuid,uuid,text,integer,jsonb)', 'b96d028cbe5305aeb5621463d72894ff'),
      ('tenant_guard.read_accounting_release(uuid,uuid,uuid)', '424ef66ff839de46f351bcaf80873c13'),
      ('tenant_guard.read_accounting_releases(uuid,uuid,bigint)', '05b035354f59850ae1dd87ad1b631922'),
      ('tenant_guard.read_accounting_restrictions(uuid,uuid,uuid,integer,integer)', '33cc2389c1dc0b9cb9037973ff49c68e'),
      ('tenant_guard.read_bank_evidence(uuid,uuid,uuid,uuid,boolean,date,uuid,integer)', '6aa5ccbe17701474f721fcf9cbeb29d0'),
      ('tenant_guard.read_bank_evidence_changes(uuid,uuid,uuid)', '8fe1749c6a7b60e18ca46c12a160002c'),
      ('tenant_guard.read_bank_reconciliation(uuid,uuid,uuid)', '8c3cbb9385bab197f6c3d5c77fdc34d8'),
      ('tenant_guard.read_bank_reconciliations(uuid,uuid)', '73162722269955589f7711df766aab7b'),
      ('tenant_guard.read_finished_bank_reconciliation(uuid,uuid,uuid,integer,integer,integer)', 'a09976da91603c0ffa65894dfe4ad27e'),
      ('tenant_guard.read_opening_package(uuid,uuid,bigint)', 'a1e3223fa21cbff5629ec72d351609aa')
    ) AS r (signature, body)
  LOOP
    IF (SELECT pg_catalog.md5(p.prosrc)
          FROM pg_catalog.pg_proc AS p
         WHERE p.oid = pg_catalog.to_regprocedure(v_reader.signature)) IS DISTINCT FROM v_reader.body THEN
      RAISE EXCEPTION 'Unexpected definition of %', v_reader.signature;
    END IF;
  END LOOP;
END
$check$;

DO $patch$
DECLARE
  v_reader RECORD;
  v_def TEXT;
  v_before TEXT;
  v_after TEXT;
BEGIN
  FOR v_reader IN
    SELECT * FROM (VALUES
      ('private.accounting_placed_gifts(uuid,uuid,date,uuid,boolean,integer)', 2, 'p_tenant_id'),
      ('private.bank_evidence_page(uuid,uuid,uuid,uuid,boolean,date,uuid,integer)', 1, 'p_tenant_id'),
      ('private.native_book_check_shown(text,integer)', 1, '(SELECT tenant_guard.current_tenant_id())')
    ) AS r (signature, times, tenant)
  LOOP
    v_before := 'private.accounting_staff_name(' || v_reader.tenant || ', ';
    v_after := 'private.profile_display_name(';
    v_def := pg_catalog.pg_get_functiondef(pg_catalog.to_regprocedure(v_reader.signature));

    IF v_def IS NULL
       OR pg_catalog.cardinality(pg_catalog.string_to_array(v_def, v_before)) <> v_reader.times + 1
       OR pg_catalog.strpos(v_def, v_after) > 0 THEN
      RAISE EXCEPTION 'Unexpected definition of %', v_reader.signature;
    END IF;

    EXECUTE pg_catalog.replace(v_def, v_before, v_after);
  END LOOP;
END
$patch$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DO $patch$
DECLARE
  v_reader RECORD;
  v_def TEXT;
  v_before TEXT;
  v_after TEXT;
BEGIN
  FOR v_reader IN
    SELECT * FROM (VALUES
      ('tenant_guard.read_accounting_book_changes(uuid,uuid)', 1, 'v_ctx.tenant_id'),
      ('tenant_guard.read_accounting_book_check(uuid,uuid)', 1, 'v_ctx.tenant_id'),
      ('tenant_guard.read_accounting_books(uuid,uuid)', 2, 'v_ctx.tenant_id'),
      ('tenant_guard.read_accounting_chart(uuid,uuid)', 1, 'v_ctx.tenant_id'),
      ('tenant_guard.read_accounting_connection(uuid,uuid)', 1, 'v_ctx.tenant_id'),
      ('tenant_guard.read_accounting_donor_terms(uuid,uuid)', 1, 'v_ctx.tenant_id'),
      ('tenant_guard.read_accounting_entries(uuid,uuid,date,uuid,uuid,uuid,text)', 1, 'v_ctx.tenant_id'),
      ('tenant_guard.read_accounting_entry(uuid,uuid,uuid)', 1, 'v_ctx.tenant_id'),
      ('tenant_guard.read_accounting_fund_mapping(uuid,uuid)', 1, 'v_ctx.tenant_id'),
      ('tenant_guard.read_accounting_periods(uuid,uuid)', 1, 'v_ctx.tenant_id'),
      ('tenant_guard.read_accounting_policy(uuid,uuid,text,integer,jsonb)', 1, 'v_ctx.tenant_id'),
      ('tenant_guard.read_accounting_release(uuid,uuid,uuid)', 1, 'v_ctx.tenant_id'),
      ('tenant_guard.read_accounting_releases(uuid,uuid,bigint)', 1, 'v_ctx.tenant_id'),
      ('tenant_guard.read_accounting_restrictions(uuid,uuid,uuid,integer,integer)', 1, 'v_ctx.tenant_id'),
      ('tenant_guard.read_bank_evidence(uuid,uuid,uuid,uuid,boolean,date,uuid,integer)', 1, 'v_ctx.tenant_id'),
      ('tenant_guard.read_bank_evidence_changes(uuid,uuid,uuid)', 1, 'v_ctx.tenant_id'),
      ('tenant_guard.read_bank_reconciliation(uuid,uuid,uuid)', 2, 'v_ctx.tenant_id'),
      ('tenant_guard.read_bank_reconciliations(uuid,uuid)', 1, 'v_ctx.tenant_id'),
      ('tenant_guard.read_finished_bank_reconciliation(uuid,uuid,uuid,integer,integer,integer)', 1, 'v_ctx.tenant_id'),
      ('tenant_guard.read_opening_package(uuid,uuid,bigint)', 3, 'v_ctx.tenant_id')
    ) AS r (signature, times, tenant)
  LOOP
    v_before := 'private.accounting_staff_name(' || v_reader.tenant || ', ';
    v_after := 'private.profile_display_name(';
    v_def := pg_catalog.pg_get_functiondef(pg_catalog.to_regprocedure(v_reader.signature));

    IF v_def IS NULL
       OR pg_catalog.cardinality(pg_catalog.string_to_array(v_def, v_before)) <> v_reader.times + 1
       OR pg_catalog.strpos(v_def, v_after) > 0 THEN
      RAISE EXCEPTION 'Unexpected definition of %', v_reader.signature;
    END IF;

    EXECUTE pg_catalog.replace(v_def, v_before, v_after);
  END LOOP;
END
$patch$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

-- Each reader has the body it had before 20270357366942.
DO $check$
DECLARE
  v_reader RECORD;
BEGIN
  FOR v_reader IN
    SELECT * FROM (VALUES
      ('private.accounting_placed_gifts(uuid,uuid,date,uuid,boolean,integer)', 'c694ac68b26baf383b749c9f064d77f2'),
      ('private.bank_evidence_page(uuid,uuid,uuid,uuid,boolean,date,uuid,integer)', '878844e3b8b2e40bd3a33a81d1dee3ad'),
      ('private.native_book_check_shown(text,integer)', '4e86aba49b29f8f575ca43c18af0f0bb'),
      ('tenant_guard.read_accounting_book_changes(uuid,uuid)', '4e90c714a344629b690d86ad3aff40f8'),
      ('tenant_guard.read_accounting_book_check(uuid,uuid)', '06f663588d94b149be48f3ace520950d'),
      ('tenant_guard.read_accounting_books(uuid,uuid)', 'caef125f7fc8d14fddb5abc6c82b87be'),
      ('tenant_guard.read_accounting_chart(uuid,uuid)', '7541441909a9041663fc22a81716f4fe'),
      ('tenant_guard.read_accounting_connection(uuid,uuid)', 'c51303401439c7a7f4affe0c2a56f947'),
      ('tenant_guard.read_accounting_donor_terms(uuid,uuid)', '0aed4881af37616fd64334f3a3fba317'),
      ('tenant_guard.read_accounting_entries(uuid,uuid,date,uuid,uuid,uuid,text)', '7d039ef729a541e8005f4ec04b847495'),
      ('tenant_guard.read_accounting_entry(uuid,uuid,uuid)', '67339f5bfff3a6314174dbb31f1a0b1b'),
      ('tenant_guard.read_accounting_fund_mapping(uuid,uuid)', '43fb7abdc768c96b0e43fb400c54100d'),
      ('tenant_guard.read_accounting_periods(uuid,uuid)', '677ceb4da56165d4f91bf450bd4214d6'),
      ('tenant_guard.read_accounting_policy(uuid,uuid,text,integer,jsonb)', '78856a2be4e59f957a7105f3dcd8f94c'),
      ('tenant_guard.read_accounting_release(uuid,uuid,uuid)', '72ddb4e8d9ba438ea42e939cbcf9593b'),
      ('tenant_guard.read_accounting_releases(uuid,uuid,bigint)', '14785ad5e6198e693a6b68b3306e6166'),
      ('tenant_guard.read_accounting_restrictions(uuid,uuid,uuid,integer,integer)', 'a96c9368f78ba75cb331761a265ad99f'),
      ('tenant_guard.read_bank_evidence(uuid,uuid,uuid,uuid,boolean,date,uuid,integer)', 'fc9e984450e696b0173a473a367f5e66'),
      ('tenant_guard.read_bank_evidence_changes(uuid,uuid,uuid)', '4ddf3b6bd6bad09814563c987dd22583'),
      ('tenant_guard.read_bank_reconciliation(uuid,uuid,uuid)', 'e2a2b3fab16024ea98250ebcad8ce589'),
      ('tenant_guard.read_bank_reconciliations(uuid,uuid)', 'f85a199cbc195c076940dd273d05d84e'),
      ('tenant_guard.read_finished_bank_reconciliation(uuid,uuid,uuid,integer,integer,integer)', '8c4d03321c8d6bdada4c5a5b84d68b55'),
      ('tenant_guard.read_opening_package(uuid,uuid,bigint)', 'f79782f2a6b18d1d45e4ed3131ce4812')
    ) AS r (signature, body)
  LOOP
    IF (SELECT pg_catalog.md5(p.prosrc)
          FROM pg_catalog.pg_proc AS p
         WHERE p.oid = pg_catalog.to_regprocedure(v_reader.signature)) IS DISTINCT FROM v_reader.body THEN
      RAISE EXCEPTION 'Unexpected definition of %', v_reader.signature;
    END IF;
  END LOOP;
END
$check$;

DROP FUNCTION private.accounting_staff_name(UUID, UUID);

COMMIT;
