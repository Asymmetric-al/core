"use client";

import { z } from "zod";
import { ownApiFetch } from "@asym/database/own-api";
import { readErrorText } from "../http/parse-json-response";
import { crmTaskPageSchema } from "../types/crm-tasks";
import type {
  CrmTaskFilters,
  CrmTaskListResponse,
  CrmTaskRow,
  CrmTaskScope,
  CrmTaskSort,
} from "../types/crm-tasks";
import { crmKeysetPagePath, useCrmKeysetList } from "./crm-keyset-list";

export const ADMIN_CRM_TASKS_QUERY_KEY = ["admin", "crm", "tasks"] as const;

export interface CrmTaskListQuery {
  scope: CrmTaskScope;
  sort: CrmTaskSort;
  filters: CrmTaskFilters;
  search: string;
  after: string | null;
}

async function readTasks(
  path: string,
  signal: AbortSignal,
): Promise<CrmTaskListResponse> {
  const response = await ownApiFetch(`/api/admin/crm/tasks${path}`, {
    credentials: "same-origin",
    cache: "no-store",
    headers: { Accept: "application/json" },
    signal,
  });

  if (!response.ok) {
    throw Object.assign(
      new Error(
        await readErrorText(
          response,
          `Failed to load CRM tasks (${response.status})`,
        ),
      ),
      { status: response.status },
    );
  }

  return crmTaskPageSchema.parse(await response.json());
}

function displayError(error: Error | null) {
  return error instanceof SyntaxError || error instanceof z.ZodError
    ? new Error("We couldn’t read the tasks. Try again.", { cause: error })
    : error;
}

const taskListKey = (query: CrmTaskListQuery) =>
  [...ADMIN_CRM_TASKS_QUERY_KEY, "listing", query] as const;

export function useCrmTasks(
  query: CrmTaskListQuery,
  earlier: (string | null)[] = [],
) {
  return useCrmKeysetList<CrmTaskRow, CrmTaskListResponse>({
    rootKey: ADMIN_CRM_TASKS_QUERY_KEY,
    queryKey: taskListKey(query),
    after: query.after,
    earlier,
    pathFor: (cursor) => crmKeysetPagePath(query, cursor),
    fetchPage: readTasks,
    formatError: displayError,
  });
}
