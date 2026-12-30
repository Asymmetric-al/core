"use client";

import { useCrmTasks } from "@asym/database/hooks";
import { crmTaskSortSchema } from "@asym/database/types";
import type {
  CrmTaskFilter,
  CrmTaskRow,
  CrmTaskScope,
  CrmTaskSort,
} from "@asym/database/types";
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
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@asym/ui/components/shadcn/dropdown-menu";
import { Bookmark, ChevronDown } from "lucide-react";
import { useQueryStates } from "nuqs";
import { useMemo, useState } from "react";
import {
  CrmRefreshButton,
  crmPanelError,
  crmRefreshNotice,
  formatCrmDate,
} from "../crm-display";
import { getCrmVirtualHeight, useCrmVirtualAllowance } from "../crm-virtual";
import { limitSearch } from "../list-address";
import { useCrmGridLayout } from "../use-crm-grid-layout";
import { runDetached } from "../../_lib/route-guards";
import { useLatestCallback } from "../../_lib/use-latest-callback";
import {
  CRM_TASK_VIEWS,
  defaultTaskFilters,
  taskDelta,
  taskParsers,
  taskState,
  taskViewMeta,
  writeTaskColumnOverrides,
} from "./task-address";
import type { TaskListState } from "./task-address";
import {
  TASK_COLUMN_TIERS,
  TaskStatusBadge,
  TaskUrgencyBadge,
  getCrmTaskColumns,
  taskAssignmentLabel,
} from "./task-columns";
import { TaskFiltersBar } from "./task-filters";

const ROW_HEIGHT = 61;

const sortOptions = {
  "urgency:asc": "Urgency: highest first",
  "urgency:desc": "Urgency: lowest first",
  "dueAt:asc": "Due: soonest",
  "dueAt:desc": "Due: latest",
  "lastSeenAt:desc": "Last seen: newest",
  "lastSeenAt:asc": "Last seen: oldest",
  "firstSeenAt:desc": "First seen: newest",
  "firstSeenAt:asc": "First seen: oldest",
  "summary:asc": "Task: A–Z",
  "summary:desc": "Task: Z–A",
};

export function crmTasksCountLabel(count: number, hasMore: boolean) {
  const formatted = count.toLocaleString("en-US");

  if (hasMore) {
    return `${formatted}+ tasks`;
  }

  return count === 1 ? "1 task" : `${formatted} tasks`;
}

function filteredColumns(filter: CrmTaskFilter): string[] {
  if ("field" in filter) {
    return [filter.field];
  }

  return ("and" in filter ? filter.and : filter.or).flatMap(filteredColumns);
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

export function useTaskList() {
  const [params, write] = useQueryStates(taskParsers, { history: "push" });
  const state = useMemo(() => taskState(params), [params]);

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

  const basis = JSON.stringify({
    scope: state.scope,
    search: state.search,
    sort: state.sort,
    filters: state.filters,
  });

  const reset = position.basis !== basis;
  const navigated = reset || position.address !== state.after;

  const current = navigated
    ? {
        address: state.after,
        start: state.after,
        known: reset ? [] : position.known,
        basis,
      }
    : position;

  if (navigated) {
    setPosition(current);
  }

  const { start } = current;

  const grid = useCrmTasks(
    {
      scope: state.scope,
      search: state.search,
      sort: state.sort,
      filters: state.filters,
      after: start,
    },
    earlierBefore(current.known, start),
  );

  const scroll = useLatestCallback((index: number) => {
    const cursor = grid.cursorFor(index);

    if (cursor !== state.after && grid.rows[index]) {
      const known = mergeKnown(current.known, [
        ...grid.earlier,
        ...grid.pageStarts,
      ]);

      setPosition({ ...current, address: cursor, known });
      runDetached(write({ after: cursor }, { history: "replace" }));
    }
  });

  function change(
    next: Partial<Pick<TaskListState, "scope" | "search" | "filters" | "sort">>,
  ) {
    setPosition({ address: null, start: null, known: [], basis });

    if (
      next.search !== undefined &&
      next.scope === undefined &&
      next.filters === undefined &&
      next.sort === undefined
    ) {
      runDetached(
        write(
          { q: next.search.trim() || null, after: null },
          { history: "replace" },
        ),
      );

      return;
    }

    runDetached(write(taskDelta({ ...state, ...next, after: null })));
  }

  function updateColumns(next: Record<string, boolean>) {
    runDetached(write({ columns: writeTaskColumnOverrides(next) }));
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
    runDetached(write({ after: cursor }, { history: "push" }));
  }

  return { state, grid, change, updateColumns, scroll, start, moveWindow };
}

function mobileDateMeta(row: CrmTaskRow, field: CrmTaskSort["field"]) {
  if (field === "firstSeenAt") {
    return `First seen ${formatCrmDate(row.firstSeenAt)}`;
  }

  if (field === "lastSeenAt") {
    return `Last seen ${formatCrmDate(row.lastSeenAt)}`;
  }

  if (row.dueAt) {
    return `Due ${formatCrmDate(row.dueAt)}`;
  }

  return `Last seen ${formatCrmDate(row.lastSeenAt)}`;
}

export function TasksGrid() {
  const { state, grid, change, updateColumns, scroll, start, moveWindow } =
    useTaskList();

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

  const { scope, search, filters, sort, columnOverrides, notice } = state;
  const currentView = taskViewMeta(scope);
  const sorting = [{ id: sort.field, desc: sort.dir === "desc" }];
  const columns = useMemo(() => getCrmTaskColumns(), []);

  const keepVisible = useMemo(
    () => [sort.field, ...filteredColumns(filters)],
    [sort.field, filters],
  );

  const { panelRef, columnVisibility, columnSizing, onColumnVisibilityChange } =
    useCrmGridLayout({
      columns,
      fillColumnId: "summary",
      tiers: TASK_COLUMN_TIERS,
      overrides: columnOverrides,
      onOverridesChange: updateColumns,
      keepVisible,
    });

  const allowance = useCrmVirtualAllowance(panelRef);
  const mobile = useIsMobile();

  const filtered =
    Boolean(search) || !("and" in filters && filters.and.length === 0);

  const resetFilters = () =>
    change({ search: "", filters: defaultTaskFilters() });

  const onSearch = useLatestCallback((value: string) =>
    change({ search: value }),
  );

  function setSort(next: { id: string; desc: boolean }[]) {
    const first = next[0];

    const parsed = crmTaskSortSchema.safeParse({
      field: first ? first.id : sort.field,
      dir: first?.desc ? "desc" : "asc",
    });

    if (parsed.success) {
      change({ sort: parsed.data });
    }
  }

  function selectScope(nextScope: string) {
    const target: CrmTaskScope = nextScope === "all" ? "all" : "mine";

    if (target !== scope) {
      change({ scope: target });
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

  const moreBefore = Boolean(
    grid.pageStarts.length ? grid.pageStarts[0] : start,
  );

  const count = rows.length
    ? crmTasksCountLabel(
        rows.length,
        hasMore || moreBefore || Boolean(grid.nextWindow),
      )
    : null;

  let empty = (
    <div className="space-y-2">
      <p>No open tasks</p>
      <p>Open CRM tasks that need attention will appear here.</p>
    </div>
  );

  if (filtered || moreBefore) {
    empty = (
      <div className="space-y-2">
        <p>No matching tasks</p>
        {filtered ? (
          <Button variant="outline" onClick={resetFilters}>
            Clear search and filters
          </Button>
        ) : (
          <p>Show earlier tasks to return to the list.</p>
        )}
      </div>
    );
  } else if (scope === "mine") {
    empty = (
      <div className="space-y-2">
        <p>No tasks assigned to you</p>
        <p>Switch to All tasks to review open work across your organization.</p>
        <Button variant="outline" onClick={() => change({ scope: "all" })}>
          Show all tasks
        </Button>
      </div>
    );
  }

  const prompt = mobile ? "Search…" : "Search task summary or type";

  return (
    <div ref={panelRef} className="min-w-0">
      <div
        role="group"
        aria-label="Saved views"
        className="mb-3 flex min-h-8 min-w-0 flex-wrap items-center gap-2 pointer-coarse:min-h-11"
      >
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                variant="outline"
                size="sm"
                className="max-w-full"
                aria-label={`List views: ${currentView.name}`}
              >
                <Bookmark aria-hidden="true" />
                <span className="truncate">{currentView.name}</span>
                <ChevronDown aria-hidden="true" />
              </Button>
            }
          />
          <DropdownMenuContent align="start" className="max-w-full">
            <DropdownMenuGroup>
              <DropdownMenuLabel>Built-in views</DropdownMenuLabel>
              <DropdownMenuRadioGroup value={scope} onValueChange={selectScope}>
                {CRM_TASK_VIEWS.map((view) => (
                  <DropdownMenuRadioItem
                    key={view.id}
                    value={view.id}
                    closeOnClick
                  >
                    <span className="flex min-w-0 max-w-60 flex-col whitespace-normal wrap-anywhere">
                      <span>{view.name}</span>
                      <span className="text-xs text-muted-foreground">
                        {view.description}
                      </span>
                    </span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        {notice ? (
          <span role="status" className="text-sm text-muted-foreground">
            {notice}
          </span>
        ) : null}
      </div>
      <DataGridPanel
        table={table}
        recordCount={rows.length}
        label="CRM tasks"
        isLoading={isLoading || (isUpdating && !rows.length)}
        error={crmPanelError(tableError, { resource: "CRM tasks", onRetry })}
        refreshError={crmRefreshNotice(refreshError, {
          resource: "CRM tasks",
          onRetry,
        })}
        empty={empty}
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
                fetchingMoreMessage: "Loading more tasks…",
              }
            : undefined
        }
        renderMobileRow={({ original: row }) => (
          <div className="flex min-w-0 flex-col gap-2 rounded-xl border p-3">
            <div className="flex min-w-0 items-start justify-between gap-2">
              <div className="flex min-w-0 flex-col">
                <span className="text-sm font-medium wrap-anywhere">
                  {row.summary}
                </span>
                <span className="text-xs text-muted-foreground">
                  {row.issueLabel}
                </span>
              </div>
              <TaskUrgencyBadge urgency={row.urgency} />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <div className="flex flex-wrap items-center gap-2">
                <TaskStatusBadge status={row.status} />
                <span>{taskAssignmentLabel(row)}</span>
              </div>
              <span>{mobileDateMeta(row, sort.field)}</span>
            </div>
          </div>
        )}
        footer={
          grid.nextWindow && !tableError ? (
            <div className="flex flex-wrap items-center justify-center gap-3 text-sm text-muted-foreground">
              <span>{rows.length.toLocaleString("en-US")} tasks shown</span>
              <Button
                variant="outline"
                size="sm"
                disabled={isUpdating}
                onClick={() => moveWindow("next")}
              >
                Show the next tasks
              </Button>
            </div>
          ) : null
        }
        toolbar={
          <>
            <DataGridSearch
              label="Search CRM tasks"
              placeholder={prompt}
              value={search}
              normalizeInput={limitSearch}
              debounceMs={250}
              onValueChange={onSearch}
              className={
                mobile ? "min-w-0 basis-full" : "w-full min-w-0 sm:w-56"
              }
            />
            <TaskFiltersBar
              filters={filters}
              canClear={filtered}
              onChange={(next) => change({ filters: next })}
              onClear={resetFilters}
            />
            <div className="ms-auto flex min-w-0 flex-wrap items-center justify-end gap-2">
              <span
                role="status"
                className="text-sm text-muted-foreground tabular-nums"
              >
                {isUpdating ? "Updating tasks…" : count}
              </span>
              {tableError ? null : (
                <CrmRefreshButton
                  compact={mobile}
                  refreshing={isLoading || isFetchingMore || isUpdating}
                  onRefresh={onRefresh}
                />
              )}
              <DataGridViewOptions table={table} />
            </div>
            <DataGridSortSelect
              whenCards
              label="Sort tasks"
              options={sortOptions}
              fallback="urgency:asc"
              sorting={sorting}
              onSortingChange={setSort}
            />
            {moreBefore ? (
              <Button
                variant="outline"
                size="sm"
                disabled={isUpdating || isFetchingMore}
                onClick={() => moveWindow("earlier")}
              >
                Show earlier tasks
              </Button>
            ) : null}
          </>
        }
      />
    </div>
  );
}
