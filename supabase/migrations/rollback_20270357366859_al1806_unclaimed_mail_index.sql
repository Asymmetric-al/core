-- AL-1806. Safe to retry. The mail worker and 858 can run without this index.
DROP INDEX CONCURRENTLY IF EXISTS public.email_inbound_unclaimed_receipt;
