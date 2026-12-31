"use client";

import { TenantLink } from "@asym/auth/tenant-navigation";
import { partyDefinitionSchema, partySortSchema } from "@asym/database/types";
import type {
  PartyListRow,
  PartyScope,
  PartyDefinition,
} from "@asym/database/types";
import { DataGridRowPrimary } from "@asym/ui/components/data-grid-panel";
import type { DataGridColumnDef } from "@asym/ui/components/data-grid-panel";
import { DataGridColumnHeader } from "@asym/ui/components/reui/data-grid/data-grid-column-header";
import { Avatar, AvatarFallback } from "@asym/ui/components/shadcn/avatar";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@asym/ui/components/shadcn/dropdown-menu";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { MoreHorizontal } from "lucide-react";
import { toast } from "sonner";
import { workersHref } from "@/features/mission-control/workers/worker-view";
import {
  crmInitials,
  CrmStatusBadge,
  formatCrmDate,
  toCrmLabel,
  CrmEmptyValue,
} from "./crm-display";

type Field = PartyDefinition["columns"][number];

const labels: Record<Field, string> = {
  name: "Name",
  kind: "Kind",
  lifecycleStatus: "Status",
  lastTouchAt: "Updated",
  createdAt: "Created",
  orgType: "Organization type",
  tags: "Tags",
  email: "Email",
  phone: "Phone",
  location: "Location",
  portal: "Portal access",
  worker: "Worker",
  household: "Household",
  memberCount: "Members",
  contactCount: "Contacts",
  nextTaskSummary: "Next task",
};

export function partyKind(kind: PartyListRow["kind"]) {
  if (kind === null) {
    return "Kind not known";
  }

  return kind === "org" ? "Organization" : toCrmLabel(kind);
}

export function organizationType(type: string | null) {
  if (type === null) {
    return "Type not known";
  }

  return type === "daf_sponsor"
    ? "Donor-advised fund sponsor"
    : toCrmLabel(type);
}

const fields = partyDefinitionSchema.shape.columns.element.options;

const primary: Record<PartyScope, Field[]> = {
  all: ["kind", "lifecycleStatus", "email", "lastTouchAt", "portal", "tags"],
  people: [
    "lifecycleStatus",
    "email",
    "household",
    "portal",
    "lastTouchAt",
    "tags",
  ],
  churches: [
    "contactCount",
    "location",
    "lifecycleStatus",
    "lastTouchAt",
    "email",
    "tags",
  ],
  organizations: [
    "orgType",
    "contactCount",
    "lifecycleStatus",
    "location",
    "lastTouchAt",
    "tags",
  ],
  households: [
    "memberCount",
    "lifecycleStatus",
    "lastTouchAt",
    "createdAt",
    "tags",
  ],
};

export function columnTiers(scope: PartyScope) {
  const priority = primary[scope];

  return Array.from({ length: priority.length + 1 }, (_, index) => {
    const visible = new Set<Field>([
      "name",
      ...priority.slice(0, priority.length - index),
    ]);

    return Object.fromEntries(
      fields
        .filter((field) => !visible.has(field))
        .map((field) => [field, false]),
    );
  });
}

export function sortField(column: string) {
  switch (column) {
    case "portal": {
      return "hasLogin";
    }

    case "worker": {
      return "isWorker";
    }

    default: {
      return column;
    }
  }
}

export function sortColumn(field: string) {
  return fields.find((column) => sortField(column) === field) ?? field;
}

export function partyHref(row: PartyListRow): string | null {
  return row.workerId ? workersHref("all", row.workerId) : null;
}

type OpenParty = (row: PartyListRow) => void;

export function PartyIdentity({
  row,
  onOpen,
  secondary,
}: {
  row: PartyListRow;
  onOpen: OpenParty;
  secondary?: string | null;
}) {
  const name = row.displayName;
  const href = row.donorId ? null : partyHref(row);

  const identity = (
    <>
      <Avatar aria-hidden="true" size="sm">
        <AvatarFallback>{crmInitials(name)}</AvatarFallback>
      </Avatar>
      <span className="flex min-w-0 flex-col">
        <span className="truncate font-medium">{name}</span>
        {secondary ? (
          <span className="truncate text-xs text-muted-foreground">
            {secondary}
          </span>
        ) : null}
      </span>
    </>
  );

  if (!row.donorId && !href) {
    return (
      <div
        data-grid-row-primary=""
        tabIndex={-1}
        className="inline-flex min-h-11 w-full max-w-full min-w-0 items-center gap-3 rounded-md text-start outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        title={name}
      >
        {identity}
      </div>
    );
  }

  return (
    <DataGridRowPrimary
      render={href ? <TenantLink href={href} /> : undefined}
      onClick={row.donorId ? () => onOpen(row) : undefined}
      className="min-h-11 w-full"
      title={name}
    >
      {href ? <span className="sr-only">Open worker for </span> : null}
      {identity}
    </DataGridRowPrimary>
  );
}

export function PartyActions({
  row,
  onOpen,
}: {
  row: PartyListRow;
  onOpen: OpenParty;
}) {
  const href = row.donorId ? null : partyHref(row);

  if (!row.donorId && !href && !row.email) {
    return null;
  }

  let primaryAction = null;

  if (row.donorId) {
    primaryAction = (
      <DropdownMenuItem onClick={() => onOpen(row)}>
        Open details
      </DropdownMenuItem>
    );
  } else if (href) {
    primaryAction = (
      <DropdownMenuItem render={<TenantLink href={href} />}>
        Open worker
      </DropdownMenuItem>
    );
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`CRM actions for ${row.displayName}`}
            onClick={(event) => event.stopPropagation()}
          >
            <MoreHorizontal aria-hidden="true" />
          </Button>
        }
      />
      <DropdownMenuContent align="end">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Actions</DropdownMenuLabel>
          {primaryAction}
          {row.email ? (
            <DropdownMenuItem
              onClick={() => {
                if (row.email) {
                  void navigator.clipboard
                    .writeText(row.email)
                    .then(() => toast.success("Email copied."))
                    .catch(() => toast.error("Could not copy the email."));
                }
              }}
            >
              Copy email
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function displayValue(row: PartyListRow, field: Field) {
  switch (field) {
    case "kind": {
      return partyKind(row.kind);
    }

    case "orgType": {
      return row.kind === "org" ? organizationType(row.orgType) : null;
    }

    case "portal": {
      return row.hasLogin ? "Linked" : "No login";
    }

    case "worker": {
      return row.isWorker ? "Yes" : "No";
    }

    case "household": {
      return row.householdName;
    }

    case "lastTouchAt":
    case "createdAt": {
      return formatCrmDate(row[field]);
    }

    case "tags": {
      return row.tags?.join(", ");
    }

    case "name": {
      return row.displayName;
    }

    case "contactCount":
    case "memberCount":
    case "location":
    case "phone":
    case "email":
    case "lifecycleStatus":
    case "nextTaskSummary": {
      return row[field];
    }

    default: {
      return null;
    }
  }
}

export function getCrmColumns({
  scope,
  onViewRecord,
}: {
  scope: PartyScope;
  onViewRecord: OpenParty;
}): DataGridColumnDef<PartyListRow>[] {
  const order = new Set<Field>(["name", ...primary[scope], ...fields]);

  const columns = [...order].map((field): DataGridColumnDef<PartyListRow> => ({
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
          name: 280,
          kind: 146,
          lifecycleStatus: 118,
          email: 220,
          portal: 138,
          orgType: 180,
          memberCount: 108,
          contactCount: 108,
          worker: 98,
        } as Partial<Record<Field, number>>
      )[field] ?? 156,
    minSize: field === "name" ? 254 : undefined,
    enableHiding: field !== "name",
    enableSorting: partySortSchema.shape.field.safeParse(sortField(field))
      .success,
    cell: ({ row: { original: row }, table }) => {
      if (field === "name") {
        const secondary =
          scope === "all" && !table.getColumn("kind")?.getIsVisible()
            ? partyKind(row.kind)
            : null;

        return (
          <PartyIdentity
            row={row}
            onOpen={onViewRecord}
            secondary={secondary}
          />
        );
      }

      if (field === "lifecycleStatus") {
        return <CrmStatusBadge status={row.lifecycleStatus} />;
      }

      const value = displayValue(row, field);

      return value === null || value === undefined || value === "" ? (
        <CrmEmptyValue />
      ) : (
        <span className="block truncate" title={String(value)}>
          {value}
        </span>
      );
    },
  }));

  return [
    ...columns,
    {
      id: "actions",
      meta: { skeleton: <Skeleton className="size-8" /> },
      header: () => <span className="sr-only">Actions</span>,
      size: 60,
      enableHiding: false,
      enableSorting: false,
      cell: ({ row }) => (
        <PartyActions row={row.original} onOpen={onViewRecord} />
      ),
    },
  ];
}
