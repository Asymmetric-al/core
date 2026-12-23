-- Rollback of 20270350051000_al2547_expired_lease_index.sql. Run it before
-- rollback_20270350050000_al2547_chunk_lease.sql.

DROP INDEX CONCURRENTLY IF EXISTS public.workflow_dispatch_requests_expired_lease_idx;
