-- Rollback of 20270357366969_al1416_operation_capacity.sql.
-- Takes only the three triggers and their function away. No recorded version can stop it.
-- Every recorded version stays, and so do the columns, their field policies and the two
-- functions that store the version of the application: an application that sends its
-- version keeps working. New records name no version of the database. An upload that is
-- already running keeps the number of its last checked step before this file ran. The
-- forward file can run again at any time.
--
-- Run this first when people cannot take a page offline because of the trigger. Pages can
-- be taken offline before, while and after it runs: a withdrawal that arrives meanwhile
-- waits until this transaction ends, and then writes its record without a version. If the
-- file stops because it waited five seconds for a lock, nothing has changed. Run it again.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP TRIGGER IF EXISTS fill_database_profile ON private.cms_media_intakes;
DROP TRIGGER IF EXISTS fill_database_profile ON private.site_branch_preparations;
DROP TRIGGER IF EXISTS fill_database_profile ON public.audit_logs;
DROP FUNCTION IF EXISTS private.fill_database_profile();

COMMIT;
