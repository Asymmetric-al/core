"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { DataGridRowPrimary } from "@asym/ui/components/data-grid-panel";
import { DataGridColumnHeader } from "@asym/ui/components/reui/data-grid/data-grid-column-header";
import { cn } from "@asym/ui/lib/utils";
import { ArrowUpRight } from "lucide-react";

import {
  CrmEmptyValue,
  CrmStatusBadge,
  formatCrmDate,
  formatCrmMoneyCents,
  toCrmLabel,
} from "../crm-display";

import type { CrmRelationshipRow } from "@asym/database/types";
import type { DataGridColumnDef } from "@asym/ui/components/data-grid-panel";

const CRM_RELATIONSHIP_REPEATED_COLUMNS = {
  sourceSystem: false,
  updatedAt: false,
} as const;

export const CRM_COMMITMENT_COLUMN_TIERS: Record<string, boolean>[] = [
  CRM_RELATIONSHIP_REPEATED_COLUMNS,
  { ...CRM_RELATIONSHIP_REPEATED_COLUMNS, commitmentAmountCents: false },
  {
    ...CRM_RELATIONSHIP_REPEATED_COLUMNS,
    commitmentAmountCents: false,
    lastActivityAt: false,
  },
];

export const CRM_RELATIONSHIP_FILL_MINIMUMS: readonly (number | undefined)[] = [
  340,
];

export const CRM_RELATIONSHIP_FILL_COLUMN_ID = "displayName";

export function crmRelationshipSecondaryLabel(
  row: CrmRelationshipRow,
): string | null {
  const label = row.secondaryLabel?.trim();

  if (!label) {
    return null;
  }

  const repeats = [row.commitmentFrequency, row.primaryContactName].some(
    (value) =>
      value !== null &&
      value.length > 0 &&
      label.toLowerCase() === value.trim().toLowerCase(),
  );

  return repeats ? null : label;
}

export function crmRelationshipRecordHref(
  row: CrmRelationshipRow,
): string | null {
  return row.donorId ? `/crm?donor=${encodeURIComponent(row.donorId)}` : null;
}

export function formatCrmCommitment(row: CrmRelationshipRow): string | null {
  if (row.commitmentAmountCents === null) {
    return null;
  }

  const amount = formatCrmMoneyCents(
    row.commitmentAmountCents,
    row.commitmentCurrency,
  );

  return row.commitmentFrequency
    ? `${amount} ${toCrmLabel(row.commitmentFrequency).toLowerCase()}`
    : amount;
}

export function crmRelationshipAuthority(row: CrmRelationshipRow): string {
  switch (row.authorityScope) {
    case "finance_summary": {
      return "Summary from Contributions";
    }

    case "crm_relationship": {
      return "CRM";
    }

    default: {
      return "CRM";
    }
  }
}

const SOURCE_LABELS: Record<CrmRelationshipRow["sourceSystem"], string> = {
  "Asym CRM": "CRM",
  "Asym finance summary": "Asym finance summary",
};

export function crmRelationshipSource(row: CrmRelationshipRow): string {
  return SOURCE_LABELS[row.sourceSystem] ?? row.sourceSystem;
}

export function CrmRelationshipName({
  row,
  rowIndex,
  stretched = false,
  onOpenDetails,
}: {
  row: CrmRelationshipRow;
  rowIndex: number;
  stretched?: boolean;
  onOpenDetails: (row: CrmRelationshipRow) => void;
}) {
  const href = crmRelationshipRecordHref(row);

  const nameClassName = cn(
    "text-sm font-medium text-foreground underline-offset-4 hover:underline",
    stretched ? "wrap-anywhere whitespace-normal" : "truncate",
  );

  if (!href) {
    const label =
      row.recordKind === "commitment"
        ? [row.displayName, formatCrmCommitment(row), `result ${rowIndex + 1}`]
            .filter(Boolean)
            .join(", ")
        : undefined;

    return (
      <DataGridRowPrimary
        aria-label={label}
        title={row.displayName}
        className={cn(stretched && "after:absolute after:inset-0")}
        onClick={() => onOpenDetails(row)}
      >
        <span className={nameClassName}>{row.displayName}</span>
      </DataGridRowPrimary>
    );
  }

  return (
    <DataGridRowPrimary
      render={<Link href={href} title={row.displayName} />}
      className={cn(stretched && "after:absolute after:inset-0")}
    >
      <span className={nameClassName}>{row.displayName}</span>
      <ArrowUpRight
        aria-hidden="true"
        data-slot="opens-record"
        className="size-3.5 shrink-0 text-muted-foreground"
      />
    </DataGridRowPrimary>
  );
}

function DateCell({ value }: { value: string | null }) {
  const formatted = formatCrmDate(value);

  return formatted ? (
    <span className="text-sm whitespace-nowrap text-muted-foreground tabular-nums">
      {formatted}
    </span>
  ) : (
    <CrmEmptyValue />
  );
}

export function getCrmRelationshipColumns({
  onOpenDetails,
}: {
  onOpenDetails: (row: CrmRelationshipRow) => void;
}): DataGridColumnDef<CrmRelationshipRow>[] {
  return [
    {
      id: "displayName",
      accessorFn: (row) => row.displayName,
      header: ({ column }) => <DataGridColumnHeader column={column} />,
      cell: ({ row, table }) => {
        const relationship = row.original;

        const hidden = (columnId: string) =>
          table.getColumn(columnId)?.getIsVisible() === false;

        const detail = [
          hidden("commitmentAmountCents")
            ? formatCrmCommitment(relationship)
            : null,
          crmRelationshipSecondaryLabel(relationship),
        ]
          .filter(Boolean)
          .join(" · ");

        return (
          <div className="flex min-w-0 flex-col gap-0.5">
            <CrmRelationshipName
              row={relationship}
              rowIndex={row.index}
              onOpenDetails={onOpenDetails}
            />
            {detail ? (
              <span
                className="truncate text-xs text-muted-foreground"
                title={detail}
              >
                {detail}
              </span>
            ) : null}
          </div>
        );
      },
      enableHiding: false,
      size: 300,
      minSize: 232,
      meta: { headerTitle: "Commitment" },
    },
    {
      accessorKey: "sourceSystem",
      header: ({ column }) => <DataGridColumnHeader column={column} />,
      cell: ({ row }) => (
        <div className="flex flex-col gap-0.5 whitespace-nowrap">
          <span className="text-sm text-foreground">
            {crmRelationshipSource(row.original)}
          </span>
          <span className="text-xs text-muted-foreground">
            {crmRelationshipAuthority(row.original)}
          </span>
        </div>
      ),
      enableSorting: false,
      size: 170,
      meta: { headerTitle: "Source" },
    },
    {
      accessorKey: "status",
      header: ({ column }) => <DataGridColumnHeader column={column} />,
      cell: ({ row }) => <CrmStatusBadge status={row.original.status} />,
      size: 100,
      meta: { headerTitle: "Status" },
    },
    {
      accessorKey: "commitmentAmountCents",
      header: ({ column }) => (
        <div className="flex justify-end">
          <DataGridColumnHeader column={column} />
        </div>
      ),
      cell: ({ row }) => {
        const relationship = row.original;

        if (relationship.commitmentAmountCents === null) {
          return (
            <div className="text-end">
              <CrmEmptyValue />
            </div>
          );
        }

        return (
          <div className="flex flex-col items-end whitespace-nowrap">
            <span className="text-sm font-medium text-foreground tabular-nums">
              {formatCrmMoneyCents(
                relationship.commitmentAmountCents,
                relationship.commitmentCurrency,
              )}
            </span>
            {relationship.commitmentFrequency ? (
              <span className="text-xs text-muted-foreground">
                {toCrmLabel(relationship.commitmentFrequency)}
              </span>
            ) : null}
          </div>
        );
      },
      size: 132,
      meta: { headerTitle: "Amount" },
    },
    {
      accessorKey: "lastActivityAt",
      header: ({ column }) => <DataGridColumnHeader column={column} />,
      cell: ({ row }) => <DateCell value={row.original.lastActivityAt} />,
      size: 140,
      meta: { headerTitle: "Last activity" },
    },
    {
      accessorKey: "updatedAt",
      header: ({ column }) => <DataGridColumnHeader column={column} />,
      cell: ({ row }) => <DateCell value={row.original.updatedAt} />,
      size: 120,
      meta: { headerTitle: "Updated" },
    },
  ];
}
