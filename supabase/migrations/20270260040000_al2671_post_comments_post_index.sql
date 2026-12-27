-- AL-2671 (foundation review FR-57): every read of one post's comments, in
-- order: comments under a post (post_comments_for_reader and
-- authz.post_comment_author_names), the admin list of one post, and both keys
-- that delete a post's comments with the post (post_comments_post_id_fkey looks
-- rows up by post_id alone, so the index leads with it; a post id belongs to
-- one organization, so the read stays inside it).
-- Built without blocking writes; the drop first clears an invalid index that an
-- interrupted build left, so a fresh dispatch builds it again
-- (docs/ops/release-job.md, step Migrate). Never mark this version applied
-- while the index has indisvalid = false.
-- Down: rollback_20270260040000_al2671_post_comments_post_index.sql

DROP INDEX CONCURRENTLY IF EXISTS public.post_comments_post_created_idx;
CREATE INDEX CONCURRENTLY post_comments_post_created_idx
  ON public.post_comments (post_id, created_at, id);
