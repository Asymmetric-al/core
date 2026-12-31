import {
  crmTaskStatusSchema,
  crmTaskUrgencySchema,
} from "@asym/database/types";
import type {
  CrmTaskListResponse,
  CrmTaskRow,
  Database,
} from "@asym/database/types";
import type { RequestSessionClient } from "../../../shared/request-session-client";
import { formatAttentionIssueLabel } from "../../mission-control-tasks/read-model";
import { buildCrmTaskLogic, crmTaskOrder } from "./predicates";
import { encodeCrmTaskCursor } from "./query";
import type { CrmTaskQuery } from "./query";

type TaskRpcRow =
  Database["public"]["Functions"]["crm_task_rows"]["Returns"][number];

function toTaskRow(row: TaskRpcRow): CrmTaskRow {
  return {
    id: row.task_id,
    summary: row.summary,
    issueType: row.issue_type,
    issueLabel: formatAttentionIssueLabel(row.issue_type),
    urgency: crmTaskUrgencySchema.parse(row.urgency),
    status: crmTaskStatusSchema.parse(row.status),
    dueAt: row.due_at ?? null,
    assignedToMe: row.assigned_to_me,
    isAssigned: row.is_assigned,
    partyId: null,
    partyName: null,
    firstSeenAt: row.first_seen_at,
    lastSeenAt: row.last_seen_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function listCrmTasks(
  client: Pick<RequestSessionClient, "rpc">,
  tenantId: string,
  params: CrmTaskQuery,
): Promise<CrmTaskListResponse> {
  const { scope, filters, sort, cursor, limit, search } = params;
  const logic = buildCrmTaskLogic(scope, filters, cursor);
  const ascending = sort.dir === "asc";
  const column = crmTaskOrder[sort.field];

  const query = client.rpc("crm_task_rows", {
    p_tenant_id: tenantId,
    p_term: search,
  });

  if (logic) {
    query.or(logic);
  }

  const { data, error } = await query
    .order(
      column,
      sort.field === "dueAt" ? { ascending, nullsFirst: false } : { ascending },
    )
    .order("task_id", { ascending })
    .limit(limit + 1);

  if (error) {
    throw error;
  }

  if (data.some((row) => row.tenant_id !== tenantId)) {
    throw new Error("Unexpected CRM task scope.");
  }

  const hasMore = data.length > limit;
  const last = data[limit - 1];

  return {
    rows: data.slice(0, limit).map(toTaskRow),
    limit,
    hasMore,
    nextCursor:
      hasMore && last
        ? encodeCrmTaskCursor(scope, sort, last.task_id, last[column])
        : null,
  };
}
