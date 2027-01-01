-- AL-1806. Find unclaimed connected mail in first-receipt order without blocking inbound writes.
-- Recovery. Retry the file to clear an interrupted build. Cleanup also works without this index.
-- Down: rollback_20270357366859_al1806_unclaimed_mail_index.sql

DROP INDEX CONCURRENTLY IF EXISTS public.email_inbound_unclaimed_receipt;
CREATE INDEX CONCURRENTLY email_inbound_unclaimed_receipt
  ON public.email_inbound_messages (tenant_id, LEAST(received_at, created_at), id)
  WHERE received_via_connection AND withdrawn_at IS NULL AND support_message_id IS NULL;
