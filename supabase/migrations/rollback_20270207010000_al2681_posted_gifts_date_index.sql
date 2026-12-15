-- Rollback for 20270207010000_al2681_posted_gifts_date_index.sql
-- Remove the organization and gift date index.

DROP INDEX CONCURRENTLY IF EXISTS public.posted_gifts_tenant_gift_date_idx;
