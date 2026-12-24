-- Rollback of 20270357360000_al3702_reports.sql. Operator use only; the migration
-- runner never applies it. Run it only after the application that calls these
-- functions is rolled back. The functions only read, so nothing is lost.
BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION public.read_accounting_report_gaps(UUID, UUID, DATE);
DROP FUNCTION public.read_accounting_report_lines(
  UUID, UUID, DATE, UUID, BIGINT, DATE, DATE, TEXT[], UUID, UUID, TEXT, TEXT, UUID, INTEGER);
DROP FUNCTION public.read_accounting_report(UUID, UUID, DATE, DATE);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.read_accounting_report_gaps(UUID, UUID, DATE);
DROP FUNCTION tenant_guard.read_accounting_report_lines(
  UUID, UUID, DATE, UUID, BIGINT, DATE, DATE, TEXT[], UUID, UUID, TEXT, TEXT, UUID, INTEGER);
DROP FUNCTION tenant_guard.read_accounting_report(UUID, UUID, DATE, DATE);
RESET ROLE;
DROP FUNCTION private.accounting_terms_not_decided(UUID, UUID, DATE, DATE);
DROP FUNCTION private.accounting_report_figure_lines(
  UUID, UUID, BIGINT, DATE, UUID, BIGINT, DATE, DATE, TEXT[], UUID, UUID, TEXT, TEXT, UUID, INTEGER);
DROP FUNCTION private.accounting_report_figures(UUID, UUID, BIGINT, DATE, DATE);
DROP FUNCTION private.accounting_posted_gifts_changed(UUID, UUID, BIGINT, DATE);
DROP FUNCTION private.accounting_gifts_not_released(UUID, UUID, DATE, DATE);

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
