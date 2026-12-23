-- AL-2671 (foundation review FR-57): the admin comment list reads one
-- organization's comments newest first, a keyset page at a time
-- (packages/api/src/admin/comments/index.ts), instead of every organization's
-- comments.
-- Built without blocking writes; the drop first clears an invalid index that an
-- interrupted build left, so a fresh dispatch builds it again
-- (docs/ops/release-job.md, step Migrate). Never mark this version applied
-- while the index has indisvalid = false.
-- Down: rollback_20270260030000_al2671_post_comments_tenant_index.sql

DROP INDEX CONCURRENTLY IF EXISTS public.post_comments_tenant_created_idx;
CREATE INDEX CONCURRENTLY post_comments_tenant_created_idx
  ON public.post_comments (tenant_id, created_at DESC, id DESC);
