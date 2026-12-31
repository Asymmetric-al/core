"use client";

import { CrmSkipLink } from "../crm-display";
import { TasksGrid } from "./tasks-grid";

const CRM_TASKS_LIST_ID = "crm-tasks-list";

export default function CrmTasksPageClient() {
  return (
    <div
      id={CRM_TASKS_LIST_ID}
      tabIndex={-1}
      className="relative flex min-w-0 scroll-mt-4 flex-col outline-none"
    >
      <CrmSkipLink targetId={CRM_TASKS_LIST_ID}>Skip to tasks</CrmSkipLink>
      <TasksGrid />
    </div>
  );
}
