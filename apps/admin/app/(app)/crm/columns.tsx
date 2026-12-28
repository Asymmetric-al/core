"use client";

import { formatGiftDay } from "@asym/lib/hooks/use-locale-format";
import {
  crmRecordAvatarTransitionName,
  crmRecordTitleTransitionName,
} from "@asym/lib/view-transitions";
import {
  DataGridRowPrimary,
  filterFn_includesString,
} from "@asym/ui/components/data-grid-panel";
import { DataGridColumnHeader } from "@asym/ui/components/reui/data-grid/data-grid-column-header";
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@asym/ui/components/shadcn/avatar";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  DropdownMenuGroup,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@asym/ui/components/shadcn/dropdown-menu";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { SharedNamedViewTransition } from "@asym/ui/components/view-transitions";
import { cn } from "@asym/ui/lib/utils";
import { Link2, MoreHorizontal, UserRound } from "lucide-react";
import { toast } from "sonner";

import {
  CRM_OWNER_NOT_SHOWN,
  CrmEmptyValue,
  CrmStatusBadge,
  crmInitials,
  crmRecordOwner,
  formatCrmDate,
  formatCrmMoneyCents,
  normalizeCrmVocabulary,
  crmRecordTypeLabel,
} from "./crm-display";

import { isString } from "../_lib/route-guards";

import type { CrmGridRow } from "./types";
import type {
  DataGridColumnDef,
  DataGridRow,
} from "@asym/ui/components/data-grid-panel";

// The vocabulary lives in crm-display; re-exported for existing imports.
export { CRM_RECORD_TYPE_OPTIONS, CRM_STATUS_OPTIONS } from "./crm-display";

/**
 * Columns hidden until the viewer turns them on in the View menu, so the
 * default set fits a desktop panel without horizontal scrolling.
 */
export const CRM_DEFAULT_HIDDEN_COLUMNS = {
  primaryContactLine: false,
  location: false,
  portalAccessLabel: false,
} as const;

/** Medium panels also start without Updated and tags. */
export const CRM_MEDIUM_HIDDEN_COLUMNS = {
  ...CRM_DEFAULT_HIDDEN_COLUMNS,
  lastTouchAt: false,
  tags: false,
} as const;

/** Narrow panels also start without the owner. */
export const CRM_NARROW_HIDDEN_COLUMNS = {
  ...CRM_MEDIUM_HIDDEN_COLUMNS,
  assignedMissionaryName: false,
} as const;

/**
 * Compact panels also start without the record type (the Type filter and the
 * drawer still carry it). A sorted or filtered column stays visible in every
 * tier, so this is also the tier that makes room for the default Updated
 * sort on a narrow desktop panel.
 */
export const CRM_COMPACT_HIDDEN_COLUMNS = {
  ...CRM_NARROW_HIDDEN_COLUMNS,
  recordType: false,
} as const;

/**
 * Minimal panels (a 1024px window with the sidebar open, about 758px) also
 * start without the last gift date, so the kept Updated sort column and
 * the row actions still fit beside the name and lifetime giving.
 */
export const CRM_MINIMAL_HIDDEN_COLUMNS = {
  ...CRM_COMPACT_HIDDEN_COLUMNS,
  lastGiftAt: false,
} as const;

/** Default column sets, widest first; the grid uses the first that fits. */
export const CRM_COLUMN_TIERS = [
  CRM_DEFAULT_HIDDEN_COLUMNS,
  CRM_MEDIUM_HIDDEN_COLUMNS,
  CRM_NARROW_HIDDEN_COLUMNS,
  CRM_COMPACT_HIDDEN_COLUMNS,
  CRM_MINIMAL_HIDDEN_COLUMNS,
];

/** The name column takes the width the other visible columns leave. */
export const CRM_FILL_COLUMN_ID = "displayName";

export const CRM_PORTAL_OPTIONS = [
  { label: "Portal linked", value: "linked" },
  { label: "No portal", value: "none" },
];

/**
 * Filtering runs on the server (`manualFiltering`); these functions only keep
 * the column definitions valid for TanStack's client filter stage.
 */
type CrmFilterValue = readonly string[] | string | null | undefined;

function cellIsOneOf(
  row: DataGridRow<CrmGridRow>,
  columnId: string,
  filterValue: CrmFilterValue,
) {
  const value = row.getValue(columnId);

  if (!Array.isArray(filterValue) || !isString(value)) {
    return true;
  }

  const normalized = normalizeCrmVocabulary(value);

  return normalized !== null && filterValue.includes(normalized);
}

function cellTagsIncludeAny(
  row: DataGridRow<CrmGridRow>,
  columnId: string,
  filterValue: CrmFilterValue,
) {
  const tags = row.getValue(columnId);

  if (!Array.isArray(filterValue) || filterValue.length === 0) {
    return true;
  }

  return (
    Array.isArray(tags) &&
    tags.some((tag) => isString(tag) && filterValue.includes(tag))
  );
}

interface ColumnOptions {
  onViewRecord?: (row: CrmGridRow) => void;
  /** Retained for callers; tag filter options now live in the toolbar. */
  tagOptions?: { label: string; value: string }[];
}

function TextCell({
  value,
  wrap = false,
}: {
  value: string | null | undefined;
  wrap?: boolean;
}) {
  return value ? (
    <span
      className={cn(
        "block text-sm text-muted-foreground",
        wrap ? "leading-4 whitespace-normal" : "truncate",
      )}
      title={value}
    >
      {value}
    </span>
  ) : (
    <CrmEmptyValue />
  );
}

function DateCell({ day }: { day: string | null }) {
  return day ? (
    <span className="text-sm whitespace-nowrap text-muted-foreground tabular-nums">
      {day}
    </span>
  ) : (
    <CrmEmptyValue />
  );
}

/**
 * The "·" between subline parts. Its margin does the spacing: a space at the
 * edge of a flex item is dropped, which read as "Individual·".
 */
function CrmSublineSeparator({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      data-slot="crm-subline-separator"
      className={cn("mx-1", className)}
    >
      ·
    </span>
  );
}

/** Type, then the owner, which truncates only when the line runs out. */
function CrmRecordSublineMeta({
  recordType,
  owner,
  layout = "table",
}: {
  recordType: string | null;
  owner: string | null | undefined;
  layout?: "table" | "card" | "stacked";
}) {
  return (
    <>
      {recordType ? <span className="shrink-0">{recordType}</span> : null}
      {recordType && owner && layout !== "stacked" ? (
        <CrmSublineSeparator
          className={cn(
            "shrink-0",
            layout === "card" && "@max-[13rem]/identity:hidden",
          )}
        />
      ) : null}
      {owner ? (
        <span className="flex min-w-0 items-center gap-1">
          <UserRound aria-hidden="true" className="size-3 shrink-0" />
          <span
            className={
              layout === "table"
                ? "truncate"
                : "wrap-anywhere whitespace-normal"
            }
            title={owner}
          >
            <span className="sr-only">Owner: </span>
            {owner}
          </span>
        </span>
      ) : null}
    </>
  );
}

/**
 * A record's second line: type and owner first, then the title (or
 * organisation). Type and owner never give way to the title: the title starts
 * from a zero basis and grows only into spare room (up to its own width), so
 * it takes none of the overflow, and the owner truncates only once the title
 * is gone. The title ends the line, so its ellipsis never leaves a gap before
 * another part, and its full text is on hover. Spacing comes from the
 * separators' margins, not a flex gap. The table row and the phone card share it, so
 * both read in the same order; `stacked` (phone cards) gives the title its
 * own line, up to two, since one narrow line cut it to a few letters.
 */
export function CrmRecordSubline({
  recordType,
  owner,
  ownerUnavailable = false,
  subline,
  stacked = false,
}: {
  recordType: string | null;
  owner: string | null | undefined;
  ownerUnavailable?: boolean;
  subline: string | null | undefined;
  stacked?: boolean;
}) {
  if (!subline && !recordType && !owner) {
    return null;
  }

  if (stacked) {
    return (
      <span className="@container/identity flex min-w-0 flex-col gap-0.5 text-xs text-muted-foreground">
        {recordType || owner ? (
          <span
            data-slot="crm-subline-meta"
            className={cn(
              "flex min-w-0",
              ownerUnavailable
                ? "flex-col items-start gap-0.5"
                : "items-center @max-[13rem]/identity:flex-col @max-[13rem]/identity:items-start @max-[13rem]/identity:gap-0.5",
            )}
          >
            <CrmRecordSublineMeta
              recordType={recordType}
              owner={owner}
              layout={ownerUnavailable ? "stacked" : "card"}
            />
          </span>
        ) : null}
        {subline ? (
          <span className="line-clamp-2 wrap-break-word" title={subline}>
            {subline}
          </span>
        ) : null}
      </span>
    );
  }

  return (
    <span
      className={cn(
        "flex min-w-0 items-center text-xs text-muted-foreground",
        recordType && owner && subline && "@container/identity flex-wrap",
      )}
    >
      <span className="flex min-w-0 items-center">
        <CrmRecordSublineMeta recordType={recordType} owner={owner} />
      </span>
      {subline ? (
        <span
          className="max-w-fit min-w-0 grow basis-0 truncate @max-2xs/identity:max-w-full @max-2xs/identity:basis-full"
          title={subline}
        >
          {recordType || owner ? (
            <CrmSublineSeparator className="@max-2xs/identity:hidden" />
          ) : null}
          {subline}
        </span>
      ) : null}
    </span>
  );
}

/**
 * Avatar, name and organisation; the row's one primary control. While the
 * panel's width tier hides the Type or Owner column, `showType` and
 * `showOwner` put that value under the name instead.
 */
export function CrmRecordIdentity({
  record,
  onOpen,
  showType = false,
  showOwner = false,
}: {
  record: CrmGridRow;
  onOpen?: (row: CrmGridRow) => void;
  showType?: boolean;
  showOwner?: boolean;
}) {
  const name = record.displayName || "Unnamed record";

  // An organization's record is usually named after it; skip the repeat.
  const subline =
    record.primaryOrganization && record.primaryOrganization !== name
      ? record.primaryOrganization
      : record.title;

  const recordType = showType ? crmRecordTypeLabel(record.recordType) : null;

  const owner = showOwner ? crmRecordOwner(record).label : null;

  return (
    <DataGridRowPrimary className="w-full" onClick={() => onOpen?.(record)}>
      <SharedNamedViewTransition
        name={crmRecordAvatarTransitionName(record.id)}
      >
        <Avatar aria-hidden="true">
          <AvatarImage src={record.avatarUrl ?? undefined} alt="" />
          <AvatarFallback>{crmInitials(name)}</AvatarFallback>
        </Avatar>
      </SharedNamedViewTransition>
      <span className="flex min-w-0 flex-1 flex-col">
        <SharedNamedViewTransition
          name={crmRecordTitleTransitionName(record.id)}
        >
          <span className="truncate text-sm font-medium text-foreground">
            {name}
          </span>
        </SharedNamedViewTransition>
        {/* The title's full text is also in the control's name. */}
        <CrmRecordSubline
          recordType={recordType}
          owner={owner}
          subline={subline}
        />
      </span>
    </DataGridRowPrimary>
  );
}

/** Row menu: open the record (the row's own action) or copy the email. */
export function CrmRecordActions({
  record,
  onViewRecord,
}: {
  record: CrmGridRow;
  onViewRecord?: (row: CrmGridRow) => void;
}) {
  const email = record.email;

  return (
    <div className="flex justify-end">
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              aria-label={`CRM actions for ${record.displayName ?? "CRM record"}`}
              variant="ghost"
              size="icon-sm"
              // The grid row opens the record on click. A press on the menu
              // trigger (mouse, or Enter's click) must only open the menu;
              // otherwise the record's modal sheet takes focus and closes it.
              // Menu items render in a portal, which the row already ignores.
              onClick={(event) => event.stopPropagation()}
            >
              <MoreHorizontal aria-hidden="true" />
            </Button>
          }
        />
        <DropdownMenuContent align="end">
          <DropdownMenuGroup>
            <DropdownMenuLabel>Actions</DropdownMenuLabel>
            <DropdownMenuItem onClick={() => onViewRecord?.(record)}>
              Open details
            </DropdownMenuItem>
            {email ? (
              <DropdownMenuItem
                onClick={() => {
                  void navigator.clipboard
                    .writeText(email)
                    .then(() => toast.success("Email copied."))
                    .catch(() => toast.error("Could not copy the email."));
                }}
              >
                Copy email
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

const textSkeleton = <Skeleton className="h-4 w-20 max-w-full" />;

export function getCrmColumns({
  onViewRecord,
}: ColumnOptions): DataGridColumnDef<CrmGridRow>[] {
  return [
    {
      id: "displayName",
      accessorFn: (row) => row.displayName ?? "",
      header: ({ column }) => <DataGridColumnHeader column={column} />,
      cell: ({ row, table }) => (
        <CrmRecordIdentity
          record={row.original}
          onOpen={onViewRecord}
          // Kept (sorted or filtered) columns stay visible, so their value
          // is never repeated here.
          showType={table.getColumn("recordType")?.getIsVisible() === false}
          showOwner={
            table.getColumn("assignedMissionaryName")?.getIsVisible() === false
          }
        />
      ),
      filterFn: filterFn_includesString,
      size: 260,
      // Record identity before tags: long organisation names stay readable,
      // so a 1440px viewport (panel 1172px) uses the tier without tags (still
      // in View). The name takes every pixel the other columns leave.
      minSize: 280,
      enableHiding: false,
      meta: {
        headerTitle: "Name",
        skeleton: (
          <div className="flex items-center gap-3">
            <Skeleton className="size-8 rounded-full" />
            <div className="flex flex-col gap-1.5">
              <Skeleton className="h-3.5 w-28" />
              <Skeleton className="h-3 w-36" />
            </div>
          </div>
        ),
      },
    },
    {
      accessorKey: "recordType",
      header: ({ column }) => <DataGridColumnHeader column={column} />,
      cell: ({ row }) => (
        <TextCell
          value={crmRecordTypeLabel(row.original.recordType, "Not known")}
        />
      ),
      filterFn: cellIsOneOf,
      size: 110,
      meta: { headerTitle: "Type", skeleton: textSkeleton },
    },
    {
      accessorKey: "assignedMissionaryName",
      header: ({ column }) => <DataGridColumnHeader column={column} />,
      cell: ({ row }) => {
        const owner = crmRecordOwner(row.original);

        return (
          <TextCell
            value={owner.label ?? CRM_OWNER_NOT_SHOWN}
            wrap={owner.status === "unavailable"}
          />
        );
      },
      size: 174,
      enableSorting: false,
      meta: { headerTitle: "Owner", skeleton: textSkeleton },
    },
    {
      accessorKey: "primaryContactLine",
      header: ({ column }) => <DataGridColumnHeader column={column} />,
      cell: ({ row }) => <TextCell value={row.original.primaryContactLine} />,
      size: 200,
      enableSorting: false,
      meta: { headerTitle: "Primary contact", skeleton: textSkeleton },
    },
    {
      accessorKey: "location",
      header: ({ column }) => <DataGridColumnHeader column={column} />,
      cell: ({ row }) => <TextCell value={row.original.location} />,
      size: 150,
      enableSorting: false,
      meta: { headerTitle: "Location", skeleton: textSkeleton },
    },
    {
      accessorKey: "lifecycleStatus",
      header: ({ column }) => <DataGridColumnHeader column={column} />,
      cell: ({ row }) => (
        <CrmStatusBadge status={row.original.lifecycleStatus} />
      ),
      filterFn: cellIsOneOf,
      size: 94,
      meta: { headerTitle: "Status", skeleton: textSkeleton },
    },
    {
      accessorKey: "lastGiftAt",
      header: ({ column }) => <DataGridColumnHeader column={column} />,
      cell: ({ row }) => (
        <DateCell day={formatGiftDay(row.original.lastGiftAt)} />
      ),
      // Room for the sort icon before the next (right-aligned) header.
      size: 124,
      meta: { headerTitle: "Last gift", skeleton: textSkeleton },
    },
    {
      accessorKey: "lifetimeGiving",
      header: ({ column }) => (
        <div className="flex justify-end">
          <DataGridColumnHeader column={column} />
        </div>
      ),
      cell: ({ row }) => (
        <div className="text-end text-sm font-medium whitespace-nowrap text-foreground tabular-nums">
          {formatCrmMoneyCents(row.original.lifetimeGiving)}
        </div>
      ),
      size: 140,
      meta: {
        headerTitle: "Lifetime giving",
        skeleton: <Skeleton className="ms-auto h-4 w-16" />,
      },
    },
    {
      accessorKey: "lastTouchAt",
      header: ({ column }) => <DataGridColumnHeader column={column} />,
      cell: ({ row }) => (
        <DateCell day={formatCrmDate(row.original.lastTouchAt)} />
      ),
      size: 112,
      // The record's last update (donors.updated_at), not its last
      // interaction. The id stays lastTouchAt for saved sorts and links.
      meta: { headerTitle: "Updated", skeleton: textSkeleton },
    },
    {
      accessorKey: "portalAccessLabel",
      header: ({ column }) => <DataGridColumnHeader column={column} />,
      cell: ({ row }) =>
        row.original.portalAccessLabel === "linked" ? (
          <span className="inline-flex items-center gap-1.5 text-sm text-foreground">
            <Link2 aria-hidden="true" className="size-3.5 text-success" />
            Linked
          </span>
        ) : (
          <span className="text-sm text-muted-foreground">None</span>
        ),
      filterFn: cellIsOneOf,
      size: 100,
      enableSorting: false,
      meta: { headerTitle: "Portal", skeleton: textSkeleton },
    },
    {
      accessorKey: "tags",
      header: ({ column }) => <DataGridColumnHeader column={column} />,
      cell: ({ row }) => {
        const tags = row.original.tags ?? [];

        if (tags.length === 0) {
          return <CrmEmptyValue />;
        }

        const [first, ...rest] = tags;

        return (
          <div
            className="flex min-w-0 items-center gap-1"
            title={tags.join(", ")}
          >
            <span className="flex min-w-0">
              <Badge variant="outline" className="max-w-full">
                <span className="truncate">{first}</span>
              </Badge>
            </span>
            {rest.length > 0 ? (
              <span className="relative shrink-0 text-xs text-muted-foreground tabular-nums">
                +{rest.length}
                <span className="sr-only"> more: {rest.join(", ")}</span>
              </span>
            ) : null}
          </div>
        );
      },
      filterFn: cellTagsIncludeAny,
      // Fits a typical tag ("monthly-donor") plus its "+1" count untruncated.
      size: 148,
      enableSorting: false,
      meta: { headerTitle: "Tags", skeleton: textSkeleton },
    },
    {
      id: "actions",
      header: () => <span className="sr-only">Actions</span>,
      cell: ({ row }) => (
        <CrmRecordActions record={row.original} onViewRecord={onViewRecord} />
      ),
      size: 52,
      enableHiding: false,
      enableSorting: false,
      meta: {
        headerTitle: "Actions",
        skeleton: <Skeleton className="ms-auto size-6" />,
      },
    },
  ];
}
