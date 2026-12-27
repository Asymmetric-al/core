import type { JsonObject } from "@asym/database/types";

export const TASK_COMMAND_KEY = "5f0c2f0a-7f56-4d0c-9d7a-0c8a3b0f1a11";

export function storedTask(id: string, fields: JsonObject = {}) {
  return {
    id,
    donor_id: null,
    title: "Call",
    description: null,
    task_type: "call",
    status: "not_started",
    priority: "none",
    sort_key: 100,
    due_date: null,
    completed_at: null,
    created_at: "2026-12-01T10:00:00Z",
    updated_at: "2026-12-01T10:00:00Z",
    row_version: 2,
    ...fields,
  };
}

export function taskCommandDone(id: string, fields: JsonObject = {}) {
  const task = storedTask(id, fields);

  return {
    outcome: "done",
    task_id: id,
    row_version: task.row_version,
    task,
  };
}
