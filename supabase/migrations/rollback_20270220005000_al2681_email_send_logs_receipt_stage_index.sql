-- Rollback for 20270220005000_al2681_email_send_logs_receipt_stage_index.sql
-- Remove the receipt mail index by organization and staged gift.

DROP INDEX CONCURRENTLY IF EXISTS public.email_send_logs_receipt_stage_idx;
