-- AL-813, third part: find the monthly gifts that follow a stopped one. The
-- donor's and the staff's lists, the checkout's suggestion and the command that
-- begins a gift ask for them by the stopped gift, and no other index of the
-- table starts with it. A gift that follows none is not indexed. Built without
-- blocking new gifts; the drop first clears an invalid index that an
-- interrupted build left, so a fresh dispatch builds it again
-- (docs/ops/release-job.md, step Migrate). Never mark this version applied
-- while the index has indisvalid = false.
-- Down: rollback_20270357364210_al813_restarted_gifts_index.sql

DROP INDEX CONCURRENTLY IF EXISTS public.recurring_groups_tenant_pred_idx;
CREATE INDEX CONCURRENTLY recurring_groups_tenant_pred_idx
  ON public.recurring_groups (tenant_id, pred_group_id)
  WHERE pred_group_id IS NOT NULL;
