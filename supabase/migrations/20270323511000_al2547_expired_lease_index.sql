-- AL-2547: the recovery scan reads the dispatched requests whose chunk lease
-- has expired, oldest first, from this index. It holds one entry for each chunk
-- in progress. Built without blocking writes to the ledger. The drop first
-- clears an invalid index that an interrupted build left.
-- Down: rollback_20270323511000_al2547_expired_lease_index.sql

DROP INDEX CONCURRENTLY IF EXISTS public.workflow_dispatch_requests_expired_lease_idx;
CREATE INDEX CONCURRENTLY workflow_dispatch_requests_expired_lease_idx
  ON public.workflow_dispatch_requests (lease_expires_at, id)
  WHERE status = 'dispatched' AND lease_expires_at IS NOT NULL;
