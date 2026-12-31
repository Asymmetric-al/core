"use client";

import {
  crmTaskDefinitionSchema,
  crmTaskSortSchema,
} from "@asym/database/types";
import type {
  CrmTaskColumnId,
  CrmTaskRow,
  CrmTaskStatus,
  CrmTaskUrgency,
} from "@asym/database/types";
import type { DataGridColumnDef } from "@asym/ui/components/data-grid-panel";
import { DataGridColumnHeader } from "@asym/ui/components/reui/data-grid/data-grid-column-header";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import type { ComponentProps } from "react";
import { CrmEmptyValue, formatCrmDate, toCrmLabel } from "../crm-display";

type BadgeVariant = ComponentProps<typeof Badge>["variant"];

const labels: Record<CrmTaskColumnId, string> = {
  summary: "Task",
  urgency: "Urgency",
  status: "Status",
  assignment: "Assignment",
  dueAt: "Due",
  lastSeenAt: "Last seen",
  firstSeenAt: "First seen",
  party: "Record",
};

const fields = crmTaskDefinitionSchema.shape.columns.element.options;

const defaultPriority: CrmTaskColumnId[] = [
  "urgency",
  "status",
  "assignment",
  "dueAt",
  "lastSeenAt",
];

export const TASK_COLUMN_TIERS: Record<string, boolean>[] = Array.from(
  { length: defaultPriority.length + 1 },
  (_, index) => {
    const visible = new Set<CrmTaskColumnId>([
      "summary",
      ...defaultPriority.slice(0, defaultPriority.length - index),
    ]);

    return Object.fromEntries(
      fields
        .filter((field) => !visible.has(field))
        .map((field) => [field, false]),
    );
  },
);

const URGENCY_BADGE_VARIANT: Record<CrmTaskUrgency, BadgeVariant> = {
  critical: "destructive",
  high: "warning",
  normal: "outline",
};

const STATUS_LABEL: Record<CrmTaskStatus, string> = {
  open: "Open",
  in_progress: "In progress",
};

export function taskStatusLabel(status: CrmTaskStatus) {
  return STATUS_LABEL[status];
}

export function taskUrgencyLabel(urgency: CrmTaskUrgency) {
  return toCrmLabel(urgency);
}

export function taskAssignmentLabel(
  row: Pick<CrmTaskRow, "assignedToMe" | "isAssigned">,
) {
  if (row.assignedToMe) {
    return "Assigned to you";
  }

  return row.isAssigned ? "Assigned" : "Unassigned";
}

export function TaskUrgencyBadge({ urgency }: { urgency: CrmTaskUrgency }) {
  return (
    <Badge variant={URGENCY_BADGE_VARIANT[urgency]}>
      {taskUrgencyLabel(urgency)}
    </Badge>
  );
}

export function TaskStatusBadge({ status }: { status: CrmTaskStatus }) {
  return (
    <Badge variant={status === "in_progress" ? "info" : "outline"}>
      {taskStatusLabel(status)}
    </Badge>
  );
}

function displayValue(row: CrmTaskRow, field: CrmTaskColumnId) {
  switch (field) {
    case "summary": {
      return row.summary;
    }

    case "urgency": {
      return taskUrgencyLabel(row.urgency);
    }

    case "status": {
      return taskStatusLabel(row.status);
    }

    case "assignment": {
      return taskAssignmentLabel(row);
    }

    case "dueAt":
    case "lastSeenAt":
    case "firstSeenAt": {
      return formatCrmDate(row[field]);
    }

    case "party": {
      return row.partyName;
    }

    default: {
      return null;
    }
  }
}

export function getCrmTaskColumns(): DataGridColumnDef<CrmTaskRow>[] {
  const order = new Set<CrmTaskColumnId>([
    "summary",
    ...defaultPriority,
    ...fields,
  ]);

  return [...order].map((field): DataGridColumnDef<CrmTaskRow> => ({
    id: field,
    accessorFn: (row) => displayValue(row, field),
    header: ({ column }) => <DataGridColumnHeader column={column} />,
    meta: {
      headerTitle: labels[field],
      skeleton: <Skeleton className="h-4 w-20 max-w-full" />,
    },
    size:
      (
        {
          summary: 320,
          urgency: 112,
          status: 124,
          assignment: 148,
          dueAt: 136,
          lastSeenAt: 136,
          firstSeenAt: 136,
          party: 164,
        } as Partial<Record<CrmTaskColumnId, number>>
      )[field] ?? 140,
    minSize: field === "summary" ? 254 : undefined,
    enableHiding: field !== "summary",
    enableSorting: crmTaskSortSchema.shape.field.safeParse(field).success,
    cell: ({ row: { original: row } }) => {
      if (field === "summary") {
        return (
          <div className="flex min-w-0 flex-col py-0.5" title={row.summary}>
            <span className="truncate font-medium text-foreground">
              {row.summary}
            </span>
            <span className="truncate text-xs text-muted-foreground">
              {row.issueLabel}
            </span>
          </div>
        );
      }

      if (field === "urgency") {
        return <TaskUrgencyBadge urgency={row.urgency} />;
      }

      if (field === "status") {
        return <TaskStatusBadge status={row.status} />;
      }

      const value = displayValue(row, field);

      return value === null || value === undefined || value === "" ? (
        <CrmEmptyValue />
      ) : (
        <span className="block truncate" title={value}>
          {value}
        </span>
      );
    },
  }));
}
