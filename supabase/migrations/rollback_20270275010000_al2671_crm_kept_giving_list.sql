-- Rollback of 20270275010000_al2671_crm_kept_giving_list.sql: drops the CRM
-- list's kept giving rows, their pending list, the three triggers that keep them
-- and the functions that read them. No other object changes:
-- public.crm_donors_list and public.search_crm_donors were never replaced, and
-- private.donor_giving keeps every figure. The application of this release
-- reads public.crm_donors_by_giving and public.crm_donor_rows: roll the
-- application back to the previous release first. The kept rows go with their
-- table; a second Up lists every organization with people as pending, and the
-- list keeps the old path until the donor giving backfill records each one.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DROP FUNCTION public.crm_donors_by_giving(uuid, text, boolean, integer, text, uuid, text, text[], text[], text[], boolean);
DROP FUNCTION public.crm_donor_giving_keys(uuid, text, boolean, integer, text, uuid);
DROP FUNCTION public.crm_donor_rows(uuid, text);
DROP FUNCTION private.record_crm_donor_giving(uuid);
DROP TRIGGER donors_crm_giving_update ON public.donors;
DROP TRIGGER donors_crm_giving ON public.donors;
DROP TRIGGER donor_giving_crm_giving ON private.donor_giving;
DROP FUNCTION private.crm_donor_giving_after_donor_update();
DROP FUNCTION private.crm_donor_giving_after_donors();
DROP FUNCTION private.crm_donor_giving_after_donor_giving();
DROP FUNCTION private.refresh_crm_donor_giving(uuid, uuid[]);
DROP FUNCTION private.crm_donor_giving_figures(uuid, uuid[]);
DROP FUNCTION private.crm_donor_last_designated_on(uuid, uuid, text, boolean);
DROP TABLE private.crm_donor_giving_pending;
DROP TABLE private.crm_donor_giving;

NOTIFY pgrst, 'reload schema';
COMMIT;
