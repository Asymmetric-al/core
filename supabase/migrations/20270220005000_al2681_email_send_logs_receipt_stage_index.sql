-- AL-2681 / AL-2671: find a gift's receipt mail by organization and staged
-- gift, newest first, without blocking mail writes for the build. Clear any
-- invalid index left by an interrupted build.
-- Down: rollback_20270220005000_al2681_email_send_logs_receipt_stage_index.sql

DROP INDEX CONCURRENTLY IF EXISTS public.email_send_logs_receipt_stage_idx;
CREATE INDEX CONCURRENTLY email_send_logs_receipt_stage_idx
  ON public.email_send_logs (tenant_id, staged_gift_id, requested_at DESC, id DESC)
  WHERE purpose = 'receipt';
