import type { Client } from "pg";

import type { ReviewBatch } from "../../../../packages/api/src/admin/imports-migration/held-review-job";
import { reviewResult } from "../../../../packages/api/src/admin/imports-migration/held-review-records";
import type { ReviewResult } from "../../../../packages/api/src/admin/imports-migration/held-review-records";

interface Proof {
  tenant: string;
  profile: string;
  request: string;
  importId: string;
  plan: number;
  row: number;
  person: string;
  dispatch: string;
  token: number;
}

export async function completedLine(
  db: Client,
  proof: Proof,
  offered: ReviewResult | undefined,
) {
  if (!offered || offered.row !== proof.row) {
    return false;
  }

  const match = await db.query(
    `select 1
     from public.imports_migration_held_review_requests q
     join public.workflow_chunk_leases l
       on l.tenant_id = q.tenant_id and l.subject_type = 'import_review'
      and l.subject_id = q.request_id::text and l.plan_revision = q.plan_revision
      and l.chunk_size = 1 and l.status = 'completed' and l.result ->> 'reviewed' = '1'
     join public.imports_migration_held_reviews r
       on r.tenant_id = q.tenant_id and r.environment = q.environment
      and r.import_id = q.import_id and r.plan_revision = q.plan_revision
      and r.operation_id = q.operation_id and r.import_revision = q.import_revision
      and r.actor_id = q.actor_id and r.row_number = q.rows[l.chunk_key]
     where q.tenant_id = $1 and q.environment = private.imports_environment()
       and q.profile_id = $2 and q.request_id = $3 and q.import_id = $4 and q.plan_revision = $5
       and r.row_number = $6 and r.matched_record_id = $7 and r.decision = 'bring_in'
       and l.dispatch_request_id = $8 and l.fencing_token = $9
       and r.outcome = ($10::jsonb ->> 'outcome')
       and r.reason_code is not distinct from ($10::jsonb ->> 'reason_code')
       and r.changed = (r.outcome = 'filled_in' or ($10::jsonb ->> 'changed')::boolean)
       and r.saved_with_kept = coalesce(($10::jsonb ->> 'saved_with_kept')::boolean, false)
       and r.left_out_fields is not distinct from ($10::jsonb -> 'left_out_fields')`,
    [
      proof.tenant,
      proof.profile,
      proof.request,
      proof.importId,
      proof.plan,
      proof.row,
      proof.person,
      proof.dispatch,
      proof.token,
      reviewResult(offered),
    ],
  );

  return match.rowCount === 1;
}

export const committedReview =
  (db: Client) =>
  async (
    _world: unknown,
    { reviewId, write, review }: ReviewBatch,
    offered: ReviewResult | undefined,
  ) =>
    await completedLine(
      db,
      {
        tenant: write.actingPerson.tenantId,
        profile: write.actingPerson.personId,
        request: reviewId,
        importId: write.origin.importId,
        plan: write.fence.planRevision,
        row: write.origin.row,
        person: review.row.record_id,
        dispatch: write.fence.dispatchRequestId,
        token: write.fence.fencingToken,
      },
      offered,
    );
