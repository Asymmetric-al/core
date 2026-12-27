-- AL-2671 (foundation review FR-57): the replies of one comment, read when a
-- thread is deleted (tenant_guard.delete_admin_post_comment_thread) and by the
-- replies' key check (post_comments_parent_id_fkey, by parent_id alone) for
-- every comment deleted, with its thread or with its post.
-- Built without blocking writes; the drop first clears an invalid index that an
-- interrupted build left, so a fresh dispatch builds it again
-- (docs/ops/release-job.md, step Migrate). Never mark this version applied
-- while the index has indisvalid = false.
-- Down: rollback_20270260050000_al2671_post_comments_parent_index.sql

DROP INDEX CONCURRENTLY IF EXISTS public.post_comments_parent_idx;
CREATE INDEX CONCURRENTLY post_comments_parent_idx
  ON public.post_comments (parent_id) WHERE parent_id IS NOT NULL;
