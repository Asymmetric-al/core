-- AL-2681 / AL-2671: read posted gifts by organization and gift date, newest
-- first, without blocking writes for the build. Clear any invalid index left
-- by an interrupted build.
-- Down: rollback_20270207010000_al2681_posted_gifts_date_index.sql

DROP INDEX CONCURRENTLY IF EXISTS public.posted_gifts_tenant_gift_date_idx;
CREATE INDEX CONCURRENTLY posted_gifts_tenant_gift_date_idx
  ON public.posted_gifts (tenant_id, gift_date DESC, id DESC);
