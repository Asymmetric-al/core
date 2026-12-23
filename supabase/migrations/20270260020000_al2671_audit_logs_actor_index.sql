-- AL-2671 (foundation review FR-57): the operator code ledger (platform rows,
-- tenant_id IS NULL, packages/api/src/identity/operator-code-ledger.ts) and the
-- replay of an accepted invitation (private.accepted_invitation_answer) read
-- one person's rows of one action in one organization, or on the platform,
-- newest first, instead of every organization's audit rows.
-- Built without blocking writes; the drop first clears an invalid index that an
-- interrupted build left, so a fresh dispatch builds it again
-- (docs/ops/release-job.md, step Migrate). Never mark this version applied
-- while the index has indisvalid = false.
-- Down: rollback_20270260020000_al2671_audit_logs_actor_index.sql

DROP INDEX CONCURRENTLY IF EXISTS public.audit_logs_tenant_user_action_created_idx;
CREATE INDEX CONCURRENTLY audit_logs_tenant_user_action_created_idx
  ON public.audit_logs (tenant_id, user_id, action, created_at DESC);
