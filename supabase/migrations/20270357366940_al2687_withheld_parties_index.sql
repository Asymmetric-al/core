-- AL-2687 (WP14, FR-124). Finds an organization's restricted and high-risk
-- records without reading every person, for private.withheld_member_names
-- (20270357366941).
--
-- Recovery. A retry clears any interrupted build before rebuilding.
-- Down: rollback_20270357366940_al2687_withheld_parties_index.sql

DROP INDEX CONCURRENTLY IF EXISTS public.parties_withheld_idx;
CREATE INDEX CONCURRENTLY parties_withheld_idx ON public.parties (tenant_id, id)
  WHERE security_level NOT IN ('standard', 'sensitive');
