-- Rollback of 20270357357500_al1086_bank_evidence.sql. Operator use only; the
-- migration runner never applies it. Run it only while that migration is the newest
-- applied and after the application that calls these functions is rolled back. It
-- refuses while any bank account or uploaded statement file exists, because every
-- statement and observation belongs to an account and a file belongs to its kind.
BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.tenant_bank_accounts, private.stored_files IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.tenant_bank_accounts) THEN
    RAISE EXCEPTION 'bank accounts hold rows; repair forward instead'
      USING ERRCODE = '23514';
  ELSIF EXISTS (SELECT 1 FROM private.stored_files WHERE kind = 'bank_statement') THEN
    RAISE EXCEPTION 'statement files are uploaded; repair forward instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

DROP FUNCTION public.start_bank_statement_file(TEXT, TEXT, BIGINT);
DROP FUNCTION public.pending_bank_statement_file(UUID);
DROP FUNCTION public.open_bank_statement_file(UUID);
DROP FUNCTION public.add_bank_account(UUID, UUID, TEXT, TEXT, TEXT, UUID, UUID);
DROP FUNCTION public.check_bank_statement(UUID, UUID, UUID, UUID, TEXT, JSONB, INTEGER[], UUID);
DROP FUNCTION public.import_bank_statement(UUID, UUID, UUID, UUID, TEXT, BIGINT, JSONB, JSONB, INTEGER[], UUID, TEXT, BOOLEAN, UUID, UUID);
DROP FUNCTION public.withdraw_bank_statement(UUID, UUID, UUID, TEXT, UUID, UUID);
DROP FUNCTION public.confirm_bank_evidence(UUID, UUID, UUID, DATE, TEXT, BIGINT, TEXT, UUID, UUID, UUID);
DROP FUNCTION public.withdraw_bank_evidence(UUID, UUID, UUID, TEXT, UUID, UUID);
DROP FUNCTION public.read_bank_evidence(UUID, UUID, UUID, UUID, BOOLEAN, DATE, UUID, INTEGER);
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.start_bank_statement_file(UUID, TEXT, TEXT, BIGINT);
DROP FUNCTION tenant_guard.pending_bank_statement_file(UUID, UUID);
DROP FUNCTION tenant_guard.open_bank_statement_file(UUID, UUID);
DROP FUNCTION tenant_guard.add_bank_account(UUID, UUID, TEXT, TEXT, TEXT, UUID, UUID);
DROP FUNCTION tenant_guard.check_bank_statement(UUID, UUID, UUID, UUID, TEXT, JSONB, INTEGER[], UUID);
DROP FUNCTION tenant_guard.import_bank_statement(UUID, UUID, UUID, UUID, TEXT, BIGINT, JSONB, JSONB, INTEGER[], UUID, TEXT, BOOLEAN, UUID, UUID);
DROP FUNCTION tenant_guard.withdraw_bank_statement(UUID, UUID, UUID, TEXT, UUID, UUID);
DROP FUNCTION tenant_guard.confirm_bank_evidence(UUID, UUID, UUID, DATE, TEXT, BIGINT, TEXT, UUID, UUID, UUID);
DROP FUNCTION tenant_guard.withdraw_bank_evidence(UUID, UUID, UUID, TEXT, UUID, UUID);
DROP FUNCTION tenant_guard.read_bank_evidence(UUID, UUID, UUID, UUID, BOOLEAN, DATE, UUID, INTEGER);
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION private.current_bank_rows(UUID, UUID);
DROP FUNCTION private.bank_statements_beside(UUID, UUID, UUID, DATE, DATE);
DROP TABLE private.bank_statement_repeats;
DROP TABLE private.bank_evidence_observations;
DROP TABLE private.bank_statement_withdrawals;
DROP TABLE private.bank_statements;
DROP TABLE private.tenant_bank_accounts;
DROP FUNCTION private.bank_evidence_legal_entity(UUID, UUID);
DROP FUNCTION private.check_bank_evidence();
DROP FUNCTION private.compare_bank_rows(UUID, UUID, UUID, JSONB, INTEGER[]);
DROP FUNCTION private.bank_rows_let_go(UUID, UUID, UUID[]);
DROP FUNCTION private.bank_let_go_list(UUID[], UUID[], UUID[], INTEGER[]);
DROP FUNCTION private.bank_rows_held_again(UUID, UUID[], UUID[]);
DROP FUNCTION private.bank_statement_overlaps(UUID, UUID, UUID, private.compared_bank_row[], DATE, DATE);
DROP FUNCTION private.bank_row_here_twice(UUID, UUID, private.compared_bank_row[], UUID[]);
DROP FUNCTION private.bank_evidence_page(UUID, UUID, UUID, UUID, BOOLEAN, DATE, UUID, INTEGER);
DROP FUNCTION private.bank_rows_come_back(UUID, private.compared_bank_row[], UUID[]);
DROP FUNCTION private.bank_rows_sha256(JSONB, INTEGER[]);
DROP FUNCTION private.bank_comparison_sha256(TEXT, UUID[], private.compared_bank_row[], UUID[]);
DROP FUNCTION private.bank_statement_standing(UUID, UUID, TEXT, TEXT, UUID, UUID[]);
DROP FUNCTION private.bank_account_text_problem(TEXT, TEXT, TEXT);
DROP TYPE private.compared_bank_row;
DELETE FROM private.file_kinds WHERE kind = 'bank_statement';

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
