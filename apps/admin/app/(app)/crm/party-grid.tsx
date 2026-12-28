"use client";

import { useCrmParties, useCrmPartyFacets } from "@asym/database/hooks";
import { partySortSchema } from "@asym/database/types";
import type { PartyScope, PartyListRow } from "@asym/database/types";
import { useIsMobile } from "@asym/lib/hooks/use-mobile";
import {
  DataGridPanel,
  DataGridSearch,
  DataGridSortSelect,
  DataGridViewOptions,
  dataGridFeatures,
  useTable,
} from "@asym/ui/components/data-grid-panel";
import { functionalUpdate } from "@asym/ui/components/shadcn/data-table/tanstack";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@asym/ui/components/shadcn/tooltip";
import { useOwnApiDownload } from "@asym/ui/hooks";
import { Download } from "lucide-react";
import { useQueryStates } from "nuqs";
import { useId, useMemo, useState } from "react";
import {
  columnTiers,
  getCrmColumns,
  organizationType,
  partyKind,
  PartyIdentity,
  sortColumn,
  sortField,
  PartyActions,
} from "./columns";
import {
  CrmRefreshButton,
  CrmStatusBadge,
  crmPanelError,
  crmRefreshNotice,
  formatCrmDate,
} from "./crm-display";
import { getCrmVirtualHeight, useCrmVirtualAllowance } from "./crm-virtual";
import { listState, listDelta, listParsers, limitSearch } from "./list-address";
import type { PartyListState } from "./list-address";
import { PartyFiltersBar } from "./party-filters";
import { useCrmGridLayout } from "./use-crm-grid-layout";
import { runDetached } from "../_lib/route-guards";
import { useLatestCallback } from "../_lib/use-latest-callback";

const ROW_HEIGHT = 61;

const sortOptions = {
  "name:asc": "Name: A–Z",
  "name:desc": "Name: Z–A",
  "kind:asc": "Kind: A–Z",
  "kind:desc": "Kind: Z–A",
  "lifecycleStatus:asc": "Status: A–Z",
  "lifecycleStatus:desc": "Status: Z–A",
  "lastTouchAt:asc": "Updated: oldest",
  "lastTouchAt:desc": "Updated: newest",
  "createdAt:asc": "Created: oldest",
  "createdAt:desc": "Created: newest",
  "portal:asc": "Portal: no login first",
  "portal:desc": "Portal: linked first",
  "worker:asc": "Workers last",
  "worker:desc": "Workers first",
};

export const CRM_DONOR_EXPORT_PATH =
  "/api/admin/crm/reports/export?slice=donors";

export function crmRecordsCountLabel(count: number, hasMore: boolean) {
  const formatted = count.toLocaleString("en-US");

  if (hasMore) {
    return `${formatted}+ records`;
  }

  return count === 1 ? "1 record" : `${formatted} records`;
}

const CRM_DONOR_REPORT_HINT =
  "The CSV shows giving by donor. Search and filters don't apply.";

function CrmDonorReportLink({
  compact = false,
  unavailable = null,
}: {
  compact?: boolean;
  unavailable?: string | null;
}) {
  const hintId = useId();
  const hint = unavailable ?? CRM_DONOR_REPORT_HINT;
  const { download, buttonProps } = useOwnApiDownload();

  const content = (
    <>
      <Download aria-hidden="true" />
      {compact ? null : "Export donor report"}
    </>
  );

  return (
    <>
      <Tooltip>
        <TooltipTrigger
          render={
            unavailable ? (
              <Button
                variant="outline"
                size={compact ? "icon-sm" : "sm"}
                disabled
                focusableWhenDisabled
                aria-label={compact ? "Export donor report" : undefined}
                aria-describedby={hintId}
              >
                {content}
              </Button>
            ) : (
              <Button
                variant="outline"
                size={compact ? "icon-sm" : "sm"}
                {...buttonProps}
                onClick={() => {
                  runDetached(download(CRM_DONOR_EXPORT_PATH));
                }}
                aria-label={compact ? "Export donor report" : undefined}
                aria-describedby={hintId}
              >
                {content}
              </Button>
            )
          }
        />
        <TooltipContent>{hint}</TooltipContent>
      </Tooltip>
      <span
        id={hintId}
        className="sr-only order-last basis-full text-end text-xs text-balance text-muted-foreground any-pointer-coarse:not-sr-only"
      >
        {hint}
      </span>
    </>
  );
}

export function crmDonorReportUnavailableReason({
  tableError,
  rowCount,
}: {
  tableError: Error | null;
  rowCount: number;
}): string | null {
  if (tableError && rowCount === 0) {
    return "Unavailable while CRM records can't load.";
  }

  return null;
}

export function usePartyList(scope: PartyScope) {
  const [params, write] = useQueryStates(listParsers, { history: "push" });
  const state = listState(scope, params);
  const { after } = state;
  const [position, setPosition] = useState({ address: after, start: after });
  const navigated = position.address !== after;

  if (navigated) {
    setPosition({ address: after, start: after });
  }

  const start = navigated ? after : position.start;
  const grid = useCrmParties({ ...state, after: start });
  const facets = useCrmPartyFacets(scope);

  const scroll = useLatestCallback((index: number) => {
    const cursor = grid.cursorFor(index);

    if (cursor !== after && grid.rows[index]) {
      setPosition({ address: cursor, start });
      runDetached(write({ after: cursor }, { history: "replace" }));
    }
  });

  function change(
    next: Partial<PartyListState>,
    history: "push" | "replace" = "push",
  ) {
    setPosition({ address: null, start: null });
    runDetached(
      write(listDelta({ ...state, ...next, after: null }), { history }),
    );
  }

  return { state, grid, facets, change, scroll, start };
}

function mobileOrder(
  row: PartyListRow,
  field: PartyListState["sort"]["field"],
) {
  if (field === "hasLogin") {
    return row.hasLogin ? "Portal linked" : "No login";
  }

  if (field === "isWorker") {
    return row.isWorker ? "Worker" : "Not a worker";
  }

  return field === "createdAt"
    ? `Created ${formatCrmDate(row.createdAt)}`
    : `Updated ${formatCrmDate(row.lastTouchAt)}`;
}

function mobileSummary(row: PartyListRow) {
  if (row.kind === "household") {
    return `${row.memberCount ?? 0} members`;
  }

  if (row.kind === "org") {
    return [organizationType(row.orgType), row.location]
      .filter(Boolean)
      .join(" · ");
  }

  return row.email ?? row.phone ?? row.householdName;
}

export function PartyGrid({
  list,
  onOpen,
}: {
  list: ReturnType<typeof usePartyList>;
  onOpen: (id: string) => void;
}) {
  const { grid, state, change, facets, start, scroll } = list;

  const {
    rows,
    isUpdating,
    isFetchingMore,
    isLoading,
    tableError,
    refreshError,
    hasMore,
    onRefresh,
    onRetry,
  } = grid;

  const { filters, search, sort, scope } = state;
  const sortedColumn = sortColumn(sort.field);
  const sorting = [{ id: sortedColumn, desc: sort.dir === "desc" }];

  const onViewRecord = useLatestCallback((row: PartyListRow) => {
    if (row.donorId) {
      onOpen(row.donorId);
    }
  });

  const columns = useMemo(
    () => getCrmColumns({ scope, onViewRecord }),
    [scope, onViewRecord],
  );

  const tiers = useMemo(() => columnTiers(scope), [scope]);

  const { panelRef, columnVisibility, columnSizing, onColumnVisibilityChange } =
    useCrmGridLayout({
      columns,
      fillColumnId: "name",
      tiers,
      keepVisible: [sortedColumn],
    });

  const allowance = useCrmVirtualAllowance(panelRef);
  const mobile = useIsMobile();

  const filtered =
    Boolean(search) || !("and" in filters && filters.and.length === 0);

  const reset = () => change({ search: "", filters: { and: [] } });

  const onSearch = useLatestCallback((value: string) =>
    change({ search: value }, "replace"),
  );

  function setSort(next: { id: string; desc: boolean }[]) {
    const first = next[0];

    const parsed = partySortSchema.safeParse({
      field: first ? sortField(first.id) : sort.field,
      dir: first?.desc ? "desc" : "asc",
    });

    if (parsed.success) {
      change({ sort: parsed.data });
    }
  }

  const table = useTable({
    features: dataGridFeatures,
    data: rows,
    columns,
    getRowId: (row) => row.id,
    state: { sorting, columnVisibility, columnSizing },
    onColumnVisibilityChange,
    onSortingChange: (update) => setSort(functionalUpdate(update, sorting)),
    manualSorting: true,
    manualFiltering: true,
    manualPagination: true,
    enableMultiSort: false,
    enableSortingRemoval: false,
  });

  const moreBefore = grid.hasEarlier || Boolean(start);

  const count = rows.length
    ? crmRecordsCountLabel(rows.length, hasMore || moreBefore)
    : null;

  const empty =
    filtered || moreBefore ? (
      <div className="space-y-2">
        <p>No matching records</p>
        {filtered ? (
          <Button variant="outline" onClick={reset}>
            Clear search and filters
          </Button>
        ) : (
          <p>Show earlier records to return to the list.</p>
        )}
      </div>
    ) : (
      <div className="space-y-2">
        <p>No records yet</p>
        <p>Records will appear here when they’re added to the CRM.</p>
      </div>
    );

  return (
    <div ref={panelRef} className="min-w-0">
      <DataGridPanel
        table={table}
        recordCount={rows.length}
        label="CRM records"
        isLoading={isLoading || (isUpdating && !rows.length)}
        error={crmPanelError(tableError, { resource: "CRM records", onRetry })}
        refreshError={crmRefreshNotice(refreshError, {
          resource: "CRM records",
          onRetry,
        })}
        empty={empty}
        onRowClick={onViewRecord}
        tableLayout={{ width: "fixed" }}
        virtual={
          rows.length
            ? {
                indexedRows: true,
                onFirstVisibleRowChange: scroll,
                estimateSize: ROW_HEIGHT,
                height: getCrmVirtualHeight(rows.length, ROW_HEIGHT, {
                  allowance,
                  statusRow: hasMore,
                }),
                listKey: grid.listKey,
                dataUpdatedAt: grid.dataUpdatedAt,
                hasMore,
                isFetchingMore,
                onFetchMore: hasMore ? grid.loadMore : undefined,
                fetchingMoreMessage: "Loading more records…",
              }
            : undefined
        }
        renderMobileRow={({ original: row }) => (
          <div className="flex min-w-0 flex-col gap-2 rounded-xl border p-3">
            <div className="flex min-w-0 items-center justify-between gap-2">
              <PartyIdentity
                row={row}
                onOpen={onViewRecord}
                secondary={mobileSummary(row)}
              />
              <PartyActions row={row} onOpen={onViewRecord} />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <CrmStatusBadge status={row.lifecycleStatus} />
              {scope === "all" ? <span>{partyKind(row.kind)}</span> : null}
              <span>{mobileOrder(row, sort.field)}</span>
            </div>
          </div>
        )}
        toolbar={
          <>
            <DataGridSearch
              label="Search CRM records"
              placeholder={mobile ? "Search…" : "Name, email or phone"}
              value={search}
              normalizeInput={limitSearch}
              debounceMs={250}
              onValueChange={onSearch}
              className={
                mobile ? "min-w-0 basis-full" : "w-full min-w-0 sm:w-56"
              }
            />
            <PartyFiltersBar
              scope={scope}
              filters={filters}
              facets={facets.data}
              canClear={filtered}
              onChange={(next) => change({ filters: next })}
              onClear={reset}
            />
            <div className="ms-auto flex min-w-0 flex-wrap items-center justify-end gap-2">
              <span
                role="status"
                className="text-sm text-muted-foreground tabular-nums"
              >
                {isUpdating ? "Updating records…" : count}
              </span>
              {tableError ? null : (
                <CrmRefreshButton
                  compact={mobile}
                  refreshing={isLoading || isFetchingMore || isUpdating}
                  onRefresh={onRefresh}
                />
              )}
              <CrmDonorReportLink
                compact={mobile}
                unavailable={crmDonorReportUnavailableReason({
                  tableError,
                  rowCount: rows.length,
                })}
              />
              <DataGridViewOptions table={table} />
            </div>
            <DataGridSortSelect
              whenCards
              label="Sort records"
              options={sortOptions}
              fallback="name:asc"
              sorting={sorting}
              onSortingChange={setSort}
            />
            {facets.isError ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => runDetached(facets.refetch())}
              >
                Retry loading filters
              </Button>
            ) : null}
            {moreBefore ? (
              <Button
                variant="outline"
                size="sm"
                disabled={isUpdating}
                onClick={() =>
                  grid.hasEarlier ? grid.loadEarlier() : change({})
                }
              >
                Show earlier records
              </Button>
            ) : null}
          </>
        }
      />
    </div>
  );
}
