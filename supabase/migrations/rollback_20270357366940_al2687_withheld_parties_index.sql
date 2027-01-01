-- Down for 20270357366940. Run rollback_20270357366941_al2687_staff_names.sql first:
-- the staff readers stay correct without this index, but slower.
DROP INDEX CONCURRENTLY IF EXISTS public.parties_withheld_idx;
