-- AL-514. Look up the creation receipt for one donor in a comparison.
-- Recovery. A retry drops any interrupted build before rebuilding.
-- Down: rollback_20270357475171_al514_partner_create_index.sql

DROP INDEX CONCURRENTLY IF EXISTS public.crm_partner_create_by_donor_idx;
CREATE INDEX CONCURRENTLY crm_partner_create_by_donor_idx
  ON public.crm_command_logs (tenant_id, resource_id)
  WHERE action = 'missionary.partner.create';
