-- AL-2687 (WP14, FR-124): Accounting names a protected worker by their public name.
--
-- Accounting shows who posted, decided, closed or imported something. It took that
-- name from the login's profile. When that person is also a worker whose record is
-- restricted or high risk, the profile holds the name that must not be shown.
--
-- 1. private.accounting_staff_name(tenant, user) names a login for Accounting. When any
--    login of the same person (private.person_logins) is linked to a protected worker of
--    this organization, it returns the approved staff projection,
--    authz.staff_party_name(...): the public alias, or 'Name withheld' when there is none.
--    This is the rule of the CRM notes (private.crm_note_author_names). Every other login
--    keeps the name it has today. Outside the organization's own command it returns
--    nothing.
-- 2. The 23 functions below ask it instead of private.profile_display_name(...), in 28
--    places. Three of them came with the check after a restore (AL-3702) and a change of
--    books (AL-1051), read_bank_evidence_changes(...) with the close of a year (AL-3702),
--    and private.accounting_placed_gifts(...) with the gifts that staff placed (AL-3702):
--    who took a payment in or changed its split, and who decided about it.
--    private.native_book_check_shown(...) is not told the organization, so it asks for
--    the one of the command. Nothing else in them changes: each must have the
--    exact body and number of lookups, and only the start of the call is replaced.
--    CREATE OR REPLACE keeps each owner, grant, setting and comment. It runs as the owner
--    of each function, so tenant_guard may create in its schema until the last block ends.
--
-- Not changed: what Accounting stores (ids, digests, amounts and dates), the answers'
-- fields, and private.profile_display_name(...), which care and the agents also use.
-- tenant_guard.read_expense_program(...), read_submitted_expenses(...) and
-- read_reimbursements(...) already name a protected member this way, by any login of
-- theirs (AL-1184, AL-1185, AL-1212). So does
-- private.field_account_close_summary(...), who closed a support cycle (AL-1148), with its
-- own lookup, because Field Accounts never ask Accounting. Names of workers' funds were never shown in these
-- readers.
--
-- Running release: the names stay text or null, so its code reads the same answers.
--
-- Locks. Catalog locks on the 23 functions, bounded by lock_timeout = '5s'. No table.
--
-- Recovery. This file runs in one transaction. A second run stops at CREATE FUNCTION
-- with SQLSTATE 42723 (duplicate_function) and changes nothing. The check is true only
-- once this file has committed. Then follow docs/ops/release-job.md, "If the migration
-- committed but its ledger row is missing".
-- Check begins
--   SELECT pg_catalog.to_regprocedure('private.accounting_staff_name(uuid,uuid)') IS NOT NULL
--       AS committed;
-- Check ends
--
-- Grants: docs/security/function-execute-grants/al-2687-accounting-names.md.
-- Down: rollback_20270357366942_al2687_accounting_names.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE FUNCTION private.accounting_staff_name(p_tenant_id UUID, p_user_id UUID)
RETURNS TEXT
LANGUAGE sql
STABLE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT COALESCE(
           (SELECT authz.staff_party_name(NULL, p.public_alias, p.security_level)
              FROM public.account_links AS l
              JOIN public.parties AS p ON p.tenant_id = l.tenant_id AND p.id = l.party_id
             WHERE l.tenant_id = p_tenant_id
               AND l.user_id = ANY (private.person_logins(p_user_id))
               AND (p.security_level IN ('standard', 'sensitive')) IS NOT TRUE
             ORDER BY NULLIF(pg_catalog.btrim(p.public_alias), ''), p.id
             LIMIT 1),
           NULLIF(private.profile_display_name(p_user_id), p_user_id::TEXT))
   WHERE p_tenant_id = (SELECT tenant_guard.current_tenant_id());
$$;

COMMENT ON FUNCTION private.accounting_staff_name(UUID, UUID) IS
  'The name Accounting shows for a login: the public alias of a protected worker of this organization, or Name withheld, and the profile''s name for everyone else. Null when there is no name, or outside the organization''s own command (AL-2687, FR-124).';

ALTER FUNCTION private.accounting_staff_name(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_staff_name(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_staff_name(UUID, UUID) TO tenant_guard;

-- Each reader must have the body this file was written for.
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
    v_before := 'private.profile_display_name(';
    v_after := 'private.accounting_staff_name(' || v_reader.tenant || ', ';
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
    v_before := 'private.profile_display_name(';
    v_after := 'private.accounting_staff_name(' || v_reader.tenant || ', ';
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

COMMIT;
