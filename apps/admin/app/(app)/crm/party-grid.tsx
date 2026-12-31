"use client";

import { useTenantRouter } from "@asym/auth/tenant-navigation";
import {
  rememberCrmRecord,
  useCrmParties,
  useCrmPartyFacets,
} from "@asym/database/hooks";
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
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ListViews } from "./list-views";
import { useListViews } from "./use-list-views";
import {
  getCrmColumns,
  organizationType,
  partyKind,
  PartyIdentity,
  sortColumn,
  sortField,
  PartyActions,
} from "./columns";
import { crmRecordDestination } from "./record-destination";
import {
  CrmRefreshButton,
  CrmStatusBadge,
  crmMembersLabel,
  crmPanelError,
  crmRefreshNotice,
  formatCrmDate,
} from "./crm-display";
import { getCrmVirtualHeight, useCrmVirtualAllowance } from "./crm-virtual";
import { limitSearch, listDelta } from "./list-address";
import type { PartyListState } from "./list-address";
import { CRM_LISTS } from "./list-routes";
import {
  KindContext,
  KindActions,
  KindCardCheckbox,
  KindSelectAll,
  kindColumn,
} from "./kind-selection";
import { useKindSelection } from "./use-kind-selection";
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

function earlierBefore(
  known: (string | null)[],
  cursor: string | null,
): (string | null)[] {
  const index = known.indexOf(cursor);

  return index > 0 ? known.slice(0, index) : [];
}

function mergeKnown(
  known: (string | null)[],
  chain: (string | null)[],
): (string | null)[] {
  if (!chain.length) {
    return known;
  }

  const tail = known.indexOf(chain.at(-1) ?? null);

  return tail === -1 ? chain : [...chain, ...known.slice(tail + 1)];
}

export function usePartyList(scope: PartyScope) {
  const [position, setPosition] = useState<{
    address: string | null;
    start: string | null;
    known: (string | null)[];
    basis: string;
  }>({
    address: null,
    start: null,
    known: [],
    basis: "",
  });

  const resetPosition = useLatestCallback(() => {
    setPosition((previous) => ({
      ...previous,
      address: null,
      start: null,
      known: [],
    }));
  });

  const views = useListViews(scope, resetPosition);
  const { state, write } = views;
  const { after } = state;

  const basis = JSON.stringify({
    scope: state.scope,
    search: state.search,
    sort: state.sort,
    filters: state.filters,
  });

  const reset =
    position.basis !== basis ||
    (views.fallback && (position.start !== null || position.known.length > 0));

  const navigated = reset || position.address !== after;

  const current = navigated
    ? {
        address: after,
        start: after,
        known: reset ? [] : position.known,
        basis,
      }
    : position;

  if (navigated) {
    setPosition(current);
  }

  const { start } = current;

  const grid = useCrmParties(
    { ...state, after: start },
    earlierBefore(current.known, start),
  );

  const facets = useCrmPartyFacets(scope);

  const scroll = useLatestCallback((index: number) => {
    const cursor = grid.cursorFor(index);

    if (!views.fallback && cursor !== after && grid.rows[index]) {
      const known = mergeKnown(current.known, [
        ...grid.earlier,
        ...grid.pageStarts,
      ]);

      setPosition({ ...current, address: cursor, known });
      runDetached(write({ after: cursor }, { history: "replace" }));
    }
  });

  function change(next: Partial<PartyListState>) {
    setPosition({ address: null, start: null, known: [], basis });

    if (next.search !== undefined && !next.filters && !next.sort) {
      runDetached(views.updateSearch(next.search));

      return;
    }

    runDetached(write(views.delta({ ...state, ...next, after: null })));
  }

  function moveWindow(direction: "next" | "earlier") {
    if (direction === "earlier" && grid.hasEarlier) {
      grid.loadEarlier();

      return;
    }

    const next = direction === "next";
    const cursor = next ? grid.nextWindow : (grid.earlier.at(-1) ?? null);
    const chain = [...grid.earlier, ...grid.pageStarts];

    let known: (string | null)[];

    if (next) {
      known = mergeKnown(current.known, [...chain, cursor]);
    } else if (grid.earlier.length) {
      known = mergeKnown(current.known, chain);
    } else {
      known = [];
    }

    setPosition({ address: cursor, start: cursor, known, basis });

    const address = views.fallback
      ? { ...views.delta({ ...state, after: cursor }), columns: null }
      : { after: cursor };

    runDetached(write(address, { history: "push" }));
  }

  return { state, grid, facets, change, scroll, start, moveWindow, views };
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
    return crmMembersLabel(row.memberCount ?? 0);
  }

  if (row.kind === "org") {
    return [organizationType(row.orgType), row.location]
      .filter(Boolean)
      .join(" · ");
  }

  return row.email ?? row.phone ?? row.householdName;
}

interface WindowFocusTarget {
  cursor: string | null;
  trigger: HTMLButtonElement;
  origin: Element | null;
  basis: string;
}

function focusStayed(target: WindowFocusTarget) {
  const active = document.activeElement;

  return (
    active === null ||
    active === document.body ||
    active === target.trigger ||
    (target.origin !== null &&
      active === target.origin &&
      !target.origin.matches("input, select, textarea"))
  );
}

export function PartyGrid({
  list,
  onOpen,
}: {
  list: ReturnType<typeof usePartyList>;
  onOpen: (id: string) => void;
}) {
  const { grid, state, change, facets, start, scroll, moveWindow } = list;
  const router = useTenantRouter();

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
  const selection = useKindSelection(state, start, rows);
  const sortedColumn = sortColumn(sort.field);
  const sorting = [{ id: sortedColumn, desc: sort.dir === "desc" }];

  const onViewRecord = useLatestCallback((row: PartyListRow) => {
    const destination = crmRecordDestination(row);
    rememberCrmRecord(row.id);

    if (destination.kind === "donor") {
      onOpen(destination.donorId);
    } else {
      router.push(destination.href);
    }
  });

  const columns = useMemo(() => {
    const fields = getCrmColumns({ scope, onViewRecord });

    return selection.enabled ? [kindColumn, ...fields] : fields;
  }, [scope, onViewRecord, selection.enabled]);

  const { tiers, columnOverrides, updateColumns } = list.views;

  const { panelRef, columnVisibility, columnSizing, onColumnVisibilityChange } =
    useCrmGridLayout({
      columns,
      fillColumnId: "name",
      tiers,
      overrides: columnOverrides,
      onOverridesChange: updateColumns,
      keepVisible: list.views.automaticColumns,
    });

  const allowance = useCrmVirtualAllowance(panelRef);
  const mobile = useIsMobile();

  const filtered =
    Boolean(search) || !("and" in filters && filters.and.length === 0);

  const reset = () => change({ search: "", filters: { and: [] } });

  const onSearch = useLatestCallback((value: string) =>
    change({ search: value }),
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
    state: {
      sorting,
      columnVisibility,
      columnSizing,
      rowSelection: selection.selected,
    },
    enableRowSelection: selection.enabled && selection.canSelect,
    onRowSelectionChange: selection.select,
    onColumnVisibilityChange,
    onSortingChange: (update) => setSort(functionalUpdate(update, sorting)),
    manualSorting: true,
    manualFiltering: true,
    manualPagination: true,
    enableMultiSort: false,
    enableSortingRemoval: false,
  });

  const moreBefore = Boolean(
    grid.pageStarts.length ? grid.pageStarts[0] : start,
  );

  const queryBasis = JSON.stringify({ scope, search, sort, filters });
  const focusTarget = useRef<WindowFocusTarget | null>(null);

  function move(direction: "next" | "earlier", trigger: HTMLButtonElement) {
    focusTarget.current = {
      cursor:
        direction === "next" ? grid.nextWindow : (grid.earlier.at(-1) ?? null),
      trigger,
      origin: document.activeElement,
      basis: queryBasis,
    };
    moveWindow(direction);
  }

  useEffect(() => {
    function dropOnMove(event: FocusEvent) {
      if (focusTarget.current && event.target !== focusTarget.current.trigger) {
        focusTarget.current = null;
      }
    }

    document.addEventListener("focusin", dropOnMove);

    return () => document.removeEventListener("focusin", dropOnMove);
  }, []);

  useEffect(() => {
    const panel = panelRef.current;
    const target = focusTarget.current;
    let observer: MutationObserver | undefined;

    function focusFirst() {
      const pending = focusTarget.current;

      if (!pending || !focusStayed(pending)) {
        observer?.disconnect();
        focusTarget.current = null;

        return;
      }

      const first = panel?.querySelector<HTMLElement>(
        'tr[aria-rowindex="2"] [data-grid-row-primary], li[data-slot="data-grid-panel-row"]:first-child [data-grid-row-primary]',
      );

      if (first) {
        observer?.disconnect();
        focusTarget.current = null;
        first.focus();
        scroll(0);
      }
    }

    if (
      target &&
      (target.basis !== queryBasis ||
        tableError ||
        refreshError ||
        !focusStayed(target))
    ) {
      focusTarget.current = null;
    } else if (panel && target && grid.pageStarts[0] === target.cursor) {
      if (rows.length) {
        observer = new MutationObserver(focusFirst);
        observer.observe(panel, { childList: true, subtree: true });
        focusFirst();
      } else if (!isLoading && !isUpdating) {
        focusTarget.current = null;
      }
    }

    return () => observer?.disconnect();
  }, [
    panelRef,
    grid.pageStarts,
    rows,
    scroll,
    queryBasis,
    tableError,
    refreshError,
    isLoading,
    isUpdating,
  ]);

  const count = rows.length
    ? crmRecordsCountLabel(
        rows.length,
        hasMore || moreBefore || Boolean(grid.nextWindow),
      )
    : null;

  const noun =
    scope === "all" ? "records" : CRM_LISTS[scope].title.toLowerCase();

  const statuses = facets.data?.lifecycleStatuses;

  const initialEmpty =
    !rows.length &&
    !tableError &&
    !isLoading &&
    !moreBefore &&
    !search &&
    listDelta(state).filter === null;

  const noRecords = initialEmpty && statuses?.length === 0;

  const inactiveOnly =
    initialEmpty &&
    statuses &&
    statuses.length > 0 &&
    !statuses.includes("active");

  const noMatches =
    !noRecords && (filtered || moreBefore) ? (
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
        <p>No {noun} yet</p>
        <p>Records will appear here when they’re added to the CRM.</p>
      </div>
    );

  const empty = inactiveOnly ? (
    <div className="space-y-2">
      <p>No active {noun}</p>
      <Button variant="outline" onClick={reset}>
        Show all {noun}
      </Button>
    </div>
  ) : (
    noMatches
  );

  const prompt = mobile ? "Search…" : "Name, email or phone";

  const panel = (
    <div ref={panelRef} className="min-w-0">
      <ListViews model={list.views} />
      <DataGridPanel
        selectionBar={
          selection.enabled ? (
            <KindActions
              selection={selection}
              onRefresh={onRefresh}
              refreshing={isLoading || isFetchingMore || isUpdating}
            />
          ) : null
        }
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
              <KindCardCheckbox
                row={row}
                onChange={(value) => table.getRow(row.id).toggleSelected(value)}
              />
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
        footer={
          grid.nextWindow && !tableError ? (
            <div className="flex flex-wrap items-center justify-center gap-3 text-sm text-muted-foreground">
              <span>{rows.length.toLocaleString("en-US")} records shown</span>
              <Button
                variant="outline"
                size="sm"
                disabled={isUpdating}
                onClick={(event) => move("next", event.currentTarget)}
              >
                Show the next records
              </Button>
            </div>
          ) : null
        }
        toolbar={
          <>
            <DataGridSearch
              label="Search CRM records"
              placeholder={scope === "households" ? "Household name" : prompt}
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
              filters={noRecords ? { and: [] } : filters}
              facets={facets.data}
              canClear={filtered && !noRecords}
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
            <KindSelectAll table={table} />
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
                disabled={isUpdating || isFetchingMore}
                onClick={(event) => move("earlier", event.currentTarget)}
              >
                Show earlier records
              </Button>
            ) : null}
          </>
        }
      />
    </div>
  );

  return (
    <KindContext value={selection.enabled ? selection : null}>
      {panel}
    </KindContext>
  );
}
