-- Rollback of 20270313060000_al695_gift_line_purpose.sql (AL-695).
-- Run it before rollback_20270268052000_al695_void_order_line_names.sql: that
-- file drops private.posted_line_name, which the trigger removed here calls on
-- every new intake line.
-- private.name_posted_gift_line() returns to the definition in force before,
-- so a posted line keeps its name. The trigger on intake lines and the five
-- functions are dropped, so a line written meanwhile has no purpose_snapshot
-- and stays NULL.
-- Sealed and posted rows are never changed, so both columns, their values,
-- their checks and the field_policies rows stay. So does the narrower SELECT
-- of tenant_guard on donation_intake_lines: a table-wide SELECT would open the
-- saved names. The forward file then cannot be applied again as it stands.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION private.name_posted_gift_line()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  NEW.posted_name := private.posted_line_name(NEW.tenant_id, NEW.fund_id, NEW.missionary_id);

  RETURN NEW;
END;
$$;

DROP INDEX public.parked_work_adopted_gift;
DROP TRIGGER donation_intake_lines_purpose ON public.donation_intake_lines;
DROP FUNCTION private.purpose_donation_intake_line();
DROP FUNCTION private.line_purpose_value(JSONB, BIGINT, TEXT, BOOLEAN, BOOLEAN, TEXT, JSONB, TEXT);
DROP FUNCTION private.line_purpose_digest(JSONB);
DROP FUNCTION private.line_purpose_at_posting(JSONB, JSONB);
DROP FUNCTION private.line_purpose_target(UUID, UUID, UUID);

NOTIFY pgrst, 'reload schema';
COMMIT;
