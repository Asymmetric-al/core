"use client";

import { useMediaQuery } from "@asym/lib/hooks";
import { motion, AnimatePresence } from "@asym/lib/motion";
import { PausableDropdownMenu } from "@asym/missionary/components/paused-overlays";
import { DataGridRefreshNotice } from "@asym/ui/components/data-grid-panel";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import { Card, CardHeader, CardTitle } from "@asym/ui/components/shadcn/card";
import { DataTableResponsive } from "@asym/ui/components/shadcn/data-table";
import {
  DropdownMenuContent,
  DropdownMenuCheckboxItem,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@asym/ui/components/shadcn/dropdown-menu";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@asym/ui/components/shadcn/empty";
import { Field, FieldLabel } from "@asym/ui/components/shadcn/field";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@asym/ui/components/shadcn/input-group";
import { Spinner } from "@asym/ui/components/shadcn/spinner";
import {
  focusIsLost,
  focusOn,
  useFocusHandoff,
  useLoadRetry,
} from "@asym/ui/hooks";
import { cn } from "@asym/ui/lib/utils";
import { Search, Filter, ArrowDownUp, Users, X } from "lucide-react";
import * as React from "react";

import {
  createDonorColumns,
  PartnerCard,
  RosterOpenPartnerContext,
} from "./donors-page-columns";
import { scaleIn, springTransition } from "./donors-page-motion";
import { DonorListSkeleton, ErrorState } from "./donors-page-states";
import { useDonorsPageViewFields } from "./use-donors-page-view";

import type { SortOption } from "./donors-list-model";
import type { RowSelectionState } from "@asym/ui/components/shadcn/data-table/tanstack";

interface DonorTableState {
  rowSelection: RowSelectionState;
}

const PLEDGE_FILTER_OPTIONS = [
  { value: "All", label: "All" },
  { value: "Active", label: "Gives monthly" },
  { value: "Inactive", label: "Doesn’t give monthly" },
] as const;

function DonorRosterSorting({
  sortBy,
  setSortBy,
  sortAsc,
  toggleSortAsc,
}: {
  sortBy: ReturnType<typeof useDonorsPageViewFields>["sorting"]["sortBy"];
  setSortBy: ReturnType<typeof useDonorsPageViewFields>["sorting"]["setSortBy"];
  sortAsc: ReturnType<typeof useDonorsPageViewFields>["sorting"]["sortAsc"];
  toggleSortAsc: ReturnType<
    typeof useDonorsPageViewFields
  >["sorting"]["toggleSortAsc"];
}) {
  return (
    <PausableDropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button variant="ghost" size="icon" aria-label="Sort partners">
            <ArrowDownUp data-icon="inline-start" />
          </Button>
        }
      />
      <DropdownMenuContent align="end">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Sort by</DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuRadioGroup
            value={sortBy}
            onValueChange={(value: SortOption) => setSortBy(value)}
          >
            {[
              { value: "last_gift", label: "Last gift" },
              { value: "name", label: "Name" },
              { value: "joined_date", label: "Partner since" },
            ].map((opt) => (
              <DropdownMenuRadioItem key={opt.value} value={opt.value}>
                {opt.label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
          <DropdownMenuSeparator />
          <DropdownMenuCheckboxItem
            checked={sortAsc}
            onCheckedChange={toggleSortAsc}
          >
            Ascending
          </DropdownMenuCheckboxItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </PausableDropdownMenu>
  );
}

function DonorRosterFilterMenu({
  hasActiveFilters,
  pledgeFilter,
  setPledgeFilter,
  clearAllFilters,
}: {
  hasActiveFilters: ReturnType<
    typeof useDonorsPageViewFields
  >["filters"]["hasActiveFilters"];
  pledgeFilter: ReturnType<
    typeof useDonorsPageViewFields
  >["filters"]["pledgeFilter"];
  setPledgeFilter: ReturnType<
    typeof useDonorsPageViewFields
  >["filters"]["setPledgeFilter"];
  clearAllFilters: ReturnType<
    typeof useDonorsPageViewFields
  >["filters"]["clearAll"];
}) {
  return (
    <PausableDropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant={hasActiveFilters ? "secondary" : "ghost"}
            size="icon"
            aria-label="Filter partners"
          >
            <Filter data-icon="inline-start" />
          </Button>
        }
      />
      <DropdownMenuContent align="end">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Monthly giving</DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuRadioGroup
            value={pledgeFilter}
            onValueChange={(value: string) => setPledgeFilter(value)}
          >
            {PLEDGE_FILTER_OPTIONS.map((option) => (
              <DropdownMenuRadioItem key={option.value} value={option.value}>
                {option.label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
        {hasActiveFilters && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuItem onClick={clearAllFilters}>
                Clear all filters
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </>
        )}
      </DropdownMenuContent>
    </PausableDropdownMenu>
  );
}

function DonorRosterSearch({
  searchTerm,
  setSearchTerm,
  inputRef,
}: {
  searchTerm: ReturnType<
    typeof useDonorsPageViewFields
  >["filters"]["searchTerm"];
  setSearchTerm: ReturnType<
    typeof useDonorsPageViewFields
  >["filters"]["setSearchTerm"];
  inputRef: React.RefObject<HTMLInputElement | null>;
}) {
  return (
    <Field>
      <FieldLabel htmlFor="partners-search" className="sr-only">
        Search partners
      </FieldLabel>
      <InputGroup>
        <InputGroupInput
          ref={inputRef}
          id="partners-search"
          placeholder="Search partners..."
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
        />
        <InputGroupAddon align="inline-start">
          <Search className="size-4 text-muted-foreground" />
        </InputGroupAddon>
      </InputGroup>
    </Field>
  );
}

function DonorRosterActiveFilters({
  searchInputRef,
  hasActiveFilters,
  pledgeFilter,
  setPledgeFilter,
  clearAllFilters,
}: {
  searchInputRef: React.RefObject<HTMLInputElement | null>;
  hasActiveFilters: ReturnType<
    typeof useDonorsPageViewFields
  >["filters"]["hasActiveFilters"];
  pledgeFilter: ReturnType<
    typeof useDonorsPageViewFields
  >["filters"]["pledgeFilter"];
  setPledgeFilter: ReturnType<
    typeof useDonorsPageViewFields
  >["filters"]["setPledgeFilter"];
  clearAllFilters: ReturnType<
    typeof useDonorsPageViewFields
  >["filters"]["clearAll"];
}) {
  const clearWithFocus = (clear: () => void) => {
    searchInputRef.current?.focus();
    clear();
  };

  return (
    <AnimatePresence mode="popLayout">
      {hasActiveFilters && (
        <motion.div
          initial={{ opacity: 0, y: -4 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -4 }}
          className="flex flex-wrap gap-1.5 overflow-hidden"
        >
          {pledgeFilter !== "All" && (
            <motion.div
              layout
              initial={scaleIn.initial}
              animate={scaleIn.animate}
              exit={scaleIn.exit}
              transition={springTransition}
            >
              <Badge variant="outline">
                {pledgeFilter === "Active"
                  ? "Gives monthly"
                  : "Doesn’t give monthly"}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label="Clear recurring filter"
                  onClick={() => clearWithFocus(() => setPledgeFilter("All"))}
                  className="ml-1"
                >
                  <X aria-hidden />
                </Button>
              </Badge>
            </motion.div>
          )}
          <motion.div layout>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => clearWithFocus(clearAllFilters)}
            >
              Clear all
            </Button>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

// Static: cells read the open partner from RosterOpenPartnerContext.
const DONOR_COLUMNS = createDonorColumns();

interface EmptyRosterCopy {
  icon: "users" | "search";
  title: string;
  description: string;
  clearLabel: string | null;
}

function emptyRosterCopy({
  loadedCount,
  hasMore,
  searching,
  filtering,
}: {
  loadedCount: number;
  hasMore: boolean;
  searching: boolean;
  filtering: boolean;
}): EmptyRosterCopy {
  if (loadedCount === 0 && !hasMore) {
    return {
      icon: "users",
      title: "No partners yet",
      description: "Add your first partner to get started",
      clearLabel: null,
    };
  }

  let title = "No partners loaded yet";
  let description = "Load more partners to check the rest.";
  let clearLabel: string | null = null;

  if (searching && filtering) {
    title = "No partners match your search and filters";
    description = "Change the search or filters to see more partners.";
    clearLabel = "Clear search and filters";
  } else if (searching) {
    title = "No partners match your search";
    description = "Search looks at names, emails, locations and organizations.";
    clearLabel = "Clear search";
  } else if (filtering) {
    title = "No partners match these filters";
    description = "Change or clear the filters to see more partners.";
    clearLabel = "Clear filters";
  }

  if (hasMore) {
    description =
      loadedCount === 0
        ? "Load more partners to check the rest."
        : `Only the ${loadedCount} ${loadedCount === 1 ? "partner" : "partners"} loaded so far ${loadedCount === 1 ? "was" : "were"} checked. Load more partners to check the rest.`;
  }

  return {
    icon: searching || filtering ? "search" : "users",
    title,
    description,
    clearLabel,
  };
}

function DonorRosterEmpty({
  loadedCount,
  hasMore,
  searching,
  filtering,
  clearAllFilters,
  searchInputRef,
}: {
  loadedCount: number;
  hasMore: boolean;
  searching: boolean;
  filtering: boolean;
  clearAllFilters: ReturnType<
    typeof useDonorsPageViewFields
  >["filters"]["clearAll"];
  searchInputRef: React.RefObject<HTMLInputElement | null>;
}) {
  const { icon, title, description, clearLabel } = emptyRosterCopy({
    loadedCount,
    hasMore,
    searching,
    filtering,
  });

  return (
    <Empty className="h-64">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          {icon === "users" ? <Users /> : <Search />}
        </EmptyMedia>
        <EmptyTitle className="text-sm">{title}</EmptyTitle>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
      {clearLabel ? (
        <EmptyContent>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              // This button leaves with the empty state; keep focus on the
              // search box it cleared.
              searchInputRef.current?.focus();
              clearAllFilters();
            }}
          >
            {clearLabel}
          </Button>
        </EmptyContent>
      ) : null}
    </Empty>
  );
}

function rosterHeading(from: HTMLElement | null) {
  return from
    ?.closest('[data-slot="card"]')
    ?.querySelector<HTMLElement>('[role="heading"]');
}

function DonorRosterResultsView({
  error,
  outdated,
  retrying,
  retryRoster,
  isLoading,
  filteredDonors,
  loadedCount,
  hasMore,
  searching,
  filtering,
  clearAllFilters,
  searchInputRef,
  tableState,
  selectById,
  retryRef,
}: {
  error: ReturnType<typeof useDonorsPageViewFields>["status"]["error"];
  outdated: boolean;
  retrying: boolean;
  retryRoster: ReturnType<
    typeof useDonorsPageViewFields
  >["actions"]["retryRoster"];
  isLoading: ReturnType<typeof useDonorsPageViewFields>["status"]["isLoading"];
  filteredDonors: ReturnType<
    typeof useDonorsPageViewFields
  >["donors"]["filtered"];
  loadedCount: number;
  hasMore: boolean;
  searching: boolean;
  filtering: boolean;
  clearAllFilters: ReturnType<
    typeof useDonorsPageViewFields
  >["filters"]["clearAll"];
  searchInputRef: React.RefObject<HTMLInputElement | null>;
  tableState: DonorTableState;
  selectById: ReturnType<
    typeof useDonorsPageViewFields
  >["donors"]["selectById"];
  /** The error view's Try again; the roster owns it for Load more too. */
  retryRef: React.RefObject<HTMLButtonElement | null>;
}) {
  const { failureView, ...loadRetry } = useLoadRetry({
    retryRef,
    error,
    loading: isLoading,
    onRetry: retryRoster,
    landing: rosterHeading,
  });

  const noticeView = useFocusHandoff((from) => focusOn(rosterHeading(from)));

  let resultsContent: React.ReactNode;

  if (loadRetry.error) {
    resultsContent = (
      <ErrorState
        ref={failureView}
        message={loadRetry.error}
        onRetry={loadRetry.retry}
        retrying={loadRetry.retrying}
        retryRef={retryRef}
        failedRetries={loadRetry.failedRetries}
      />
    );
  } else if (isLoading) {
    resultsContent = <DonorListSkeleton />;
  } else if (filteredDonors.length === 0) {
    resultsContent = (
      <DonorRosterEmpty
        loadedCount={loadedCount}
        hasMore={hasMore}
        searching={searching}
        filtering={filtering}
        clearAllFilters={clearAllFilters}
        searchInputRef={searchInputRef}
      />
    );
  } else {
    resultsContent = (
      <DataTableResponsive
        label="Partners"
        columns={DONOR_COLUMNS}
        data={filteredDonors}
        // The open partner's row is the selected row: a muted fill, with a
        // primary edge on its photo.
        state={tableState}
        initialState={{
          columnVisibility: { frequency: false },
        }}
        config={{
          enableRowSelection: false,
          enableColumnVisibility: true,
          enablePagination: false,
          manualPagination: true,
          enableFilters: false,
          enableSorting: false,
          // Each partner is a button (Tab, Enter, Space). The shared row
          // navigation would add a second model that no Tab reaches, and
          // its ring stays on the last row clicked, reading as a heavy
          // selected border.
          enableKeyboardNavigation: false,
          virtualization: {
            enabled: true,
            estimateSize: 88,
            overscan: 10,
            containerHeight: 640,
          },
        }}
        mobileCardConfig={{
          renderCard: (row) => (
            <PartnerCard
              donor={row.original}
              onOpen={() => selectById(row.original.id)}
            />
          ),
        }}
        onRowClick={(row) => selectById(row.original.id)}
      />
    );
  }

  return (
    <>
      {outdated ? (
        <div ref={noticeView}>
          <DataGridRefreshNotice
            error={{
              title: "Couldn’t refresh your partners",
              message:
                "These are the partners loaded last. The list may be out of date.",
              onRetry: () => {
                if (!retrying) {
                  retryRoster().catch(() => undefined);
                }
              },
              retryLabel: retrying ? "Trying again…" : "Retry",
            }}
          />
        </div>
      ) : null}
      <div className="flex-1 min-h-0">{resultsContent}</div>
    </>
  );
}

const DonorRosterResults = React.memo(DonorRosterResultsView);

function useLoadMoreFocus({
  allDonors,
  filteredDonors,
  isFetching,
  pageCount,
  loadMoreDonors,
  error,
  rosterRef,
  loadMoreRef,
  loadRetryRef,
}: {
  allDonors: ReturnType<typeof useDonorsPageViewFields>["donors"]["all"];
  filteredDonors: ReturnType<
    typeof useDonorsPageViewFields
  >["donors"]["filtered"];
  isFetching: boolean;
  pageCount: number;
  loadMoreDonors: ReturnType<
    typeof useDonorsPageViewFields
  >["donors"]["loadMore"];
  error: ReturnType<typeof useDonorsPageViewFields>["status"]["error"];
  /** The roster card's container: holds the partners and the list heading. */
  rosterRef: React.RefObject<HTMLElement | null>;
  loadMoreRef: React.RefObject<HTMLButtonElement | null>;
  /** The error view's Try again. */
  loadRetryRef: React.RefObject<HTMLButtonElement | null>;
}) {
  // Every partner loaded so far, filtered out or not: only the next page's
  // partners count as new.
  const pending = React.useRef<{
    pageCount: number;
    loaded: ReadonlySet<string>;
  } | null>(null);

  const loadMore = React.useCallback(() => {
    if (isFetching) {
      return;
    }

    pending.current = {
      pageCount,
      loaded: new Set(allDonors.map((donor) => donor.id)),
    };
    loadMoreDonors().catch(() => undefined);
  }, [allDonors, isFetching, loadMoreDonors, pageCount]);

  React.useEffect(() => {
    const before = pending.current;

    if (!before || isFetching) {
      return;
    }

    pending.current = null;

    const lost = focusIsLost();

    if (!error && pageCount <= before.pageCount && !lost) {
      return;
    }

    if (!lost && document.activeElement !== loadMoreRef.current) {
      return;
    }

    const retry = error ? loadRetryRef.current : null;

    if (retry?.isConnected) {
      retry.focus();

      return;
    }

    // The virtualized table renders only rows near the scroll position, so
    // take the first new partner that is in the DOM.
    const rendered = new Map<string, HTMLElement>();
    rosterRef.current
      ?.querySelectorAll<HTMLElement>("[data-partner-id]")
      .forEach((element) => {
        const id = element.dataset.partnerId;

        if (id && !rendered.has(id)) {
          rendered.set(id, element);
        }
      });

    for (const donor of filteredDonors) {
      if (before.loaded.has(donor.id)) {
        continue;
      }

      const target = rendered.get(donor.id);

      if (target) {
        target.focus();

        return;
      }
    }

    if (!lost) {
      return;
    }

    const heading =
      rosterRef.current?.querySelector<HTMLElement>('[role="heading"]');

    if (!heading) {
      return;
    }

    if (!heading.hasAttribute("tabindex")) {
      heading.tabIndex = -1;
    }

    heading.focus();
  }, [
    error,
    filteredDonors,
    isFetching,
    loadMoreRef,
    loadRetryRef,
    pageCount,
    rosterRef,
  ]);

  return loadMore;
}

function DonorRosterLoadMore({
  hasMoreDonors,
  error,
  outdatedAfter,
  isFetching,
  isLoading,
  loadMoreDonors,
  isLoadingMoreDonors,
  listChanged,
  buttonRef,
}: {
  hasMoreDonors: ReturnType<
    typeof useDonorsPageViewFields
  >["donors"]["hasMore"];
  error: ReturnType<typeof useDonorsPageViewFields>["status"]["error"];
  outdatedAfter: ReturnType<
    typeof useDonorsPageViewFields
  >["status"]["outdatedAfter"];
  isFetching: boolean;
  isLoading: ReturnType<typeof useDonorsPageViewFields>["status"]["isLoading"];
  loadMoreDonors: () => void;
  isLoadingMoreDonors: ReturnType<
    typeof useDonorsPageViewFields
  >["donors"]["isLoadingMore"];
  listChanged: ReturnType<
    typeof useDonorsPageViewFields
  >["donors"]["listChanged"];
  buttonRef: React.RefObject<HTMLButtonElement | null>;
}) {
  const listChangedId = React.useId();
  const idleLabel = listChanged ? "Load the list again" : "Load more partners";

  const noticeView = useFocusHandoff(() => focusOn(buttonRef.current));

  return (
    hasMoreDonors &&
    !error &&
    !isLoading && (
      <div className="flex shrink-0 flex-col gap-3 border-t border-border p-3">
        {listChanged ? (
          <p
            id={listChangedId}
            role="status"
            className="text-sm text-muted-foreground"
          >
            Your list changed while it was loading, so some partners are missing
            here.
          </p>
        ) : null}
        {outdatedAfter === "load-more" ? (
          <div ref={noticeView}>
            <DataGridRefreshNotice
              className="px-0"
              error={{
                title: "Couldn’t load more partners",
                message:
                  "The partners already loaded are still shown. The list may be out of date.",
                onRetry: loadMoreDonors,
                retryLabel: isFetching ? "Trying again…" : "Retry",
              }}
            />
          </div>
        ) : null}
        <Button
          ref={buttonRef}
          variant="outline"
          size="sm"
          onClick={loadMoreDonors}
          aria-describedby={listChanged ? listChangedId : undefined}
          disabled={
            isFetching || isLoadingMoreDonors || outdatedAfter === "refresh"
          }
          focusableWhenDisabled
          className="w-full"
        >
          {isLoadingMoreDonors ? (
            <>
              <Spinner data-icon="inline-start" />
              Loading partners
            </>
          ) : (
            idleLabel
          )}
        </Button>
      </div>
    )
  );
}

export function DonorsPageRoster() {
  const view = useDonorsPageViewFields();
  const { isLoading, error, outdatedAfter, isFetching } = view.status;

  const {
    all: allDonors,
    filtered: filteredDonors,
    selected: selectedDonor,
    selectById,
    hasMore: hasMoreDonors,
    pageCount,
    isLoadingMore: isLoadingMoreDonors,
    listChanged,
    loadMore: loadMoreDonors,
  } = view.donors;

  const {
    searchTerm,
    pledgeFilter,
    hasActiveFilters,
    setSearchTerm,
    setPledgeFilter,
    clearAll: clearAllFilters,
  } = view.filters;

  const { sortBy, sortAsc, setSortBy, toggleSortAsc } = view.sorting;
  const { retryRoster } = view.actions;
  // Below lg the list is hidden (not unmounted) while a partner is open. On
  // "Back", return focus to the row that opened the partner so keyboard users
  // keep their place in the list.
  const isStacked = useMediaQuery("(max-width: 1023px)");
  const selectedId = selectedDonor?.id ?? null;
  const openedFromRef = React.useRef<HTMLElement | null>(null);
  const searchInputRef = React.useRef<HTMLInputElement | null>(null);
  const previousSelectedIdRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    const previous = previousSelectedIdRef.current;
    previousSelectedIdRef.current = selectedId;

    if (!isStacked || selectedId || !previous) {
      return;
    }

    const origin = openedFromRef.current;

    if (origin?.isConnected) {
      origin.focus();
    }
  }, [isStacked, selectedId]);

  const selectFromRow = React.useCallback(
    (id: string) => {
      openedFromRef.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      selectById(id);
    },
    [selectById],
  );

  const rosterOpenPartner = React.useMemo(
    () => ({ openId: selectedId, open: selectFromRow }),
    [selectedId, selectFromRow],
  );

  const tableState = React.useMemo(
    (): DonorTableState => ({
      rowSelection: selectedId ? { [selectedId]: true } : {},
    }),
    [selectedId],
  );

  const rosterRef = React.useRef<HTMLDivElement>(null);
  const loadMoreRef = React.useRef<HTMLButtonElement>(null);
  const loadRetryRef = React.useRef<HTMLButtonElement>(null);

  const loadMore = useLoadMoreFocus({
    allDonors,
    filteredDonors,
    isFetching,
    pageCount,
    loadMoreDonors,
    error,
    rosterRef,
    loadMoreRef,
    loadRetryRef,
  });

  return (
    <div
      ref={rosterRef}
      // Phones swap list and detail (the detail has a "Back to partner list"
      // control), so the roster steps aside while a partner is open.
      className={cn(
        "min-w-0 lg:col-span-5 xl:col-span-4",
        selectedDonor && "max-lg:hidden",
      )}
    >
      <Card className="overflow-hidden h-full flex flex-col">
        <CardHeader className="flex flex-col gap-4 shrink-0">
          <div className="flex w-full items-center justify-between gap-2">
            <CardTitle role="heading" aria-level={2}>
              All partners{" "}
              <span
                aria-hidden={!hasActiveFilters}
                className={cn(
                  "text-primary tabular-nums",
                  !hasActiveFilters && "invisible",
                )}
              >
                ({filteredDonors.length})
              </span>
            </CardTitle>
            <div className="flex shrink-0 gap-1">
              <DonorRosterSorting
                sortBy={sortBy}
                setSortBy={setSortBy}
                sortAsc={sortAsc}
                toggleSortAsc={toggleSortAsc}
              />
              <DonorRosterFilterMenu
                hasActiveFilters={hasActiveFilters}
                pledgeFilter={pledgeFilter}
                setPledgeFilter={setPledgeFilter}
                clearAllFilters={clearAllFilters}
              />
            </div>
          </div>
          <DonorRosterSearch
            searchTerm={searchTerm}
            setSearchTerm={setSearchTerm}
            inputRef={searchInputRef}
          />
          <div className="relative min-h-8 w-full pointer-coarse:min-h-11">
            <DonorRosterActiveFilters
              searchInputRef={searchInputRef}
              hasActiveFilters={hasActiveFilters}
              pledgeFilter={pledgeFilter}
              setPledgeFilter={setPledgeFilter}
              clearAllFilters={clearAllFilters}
            />
          </div>
        </CardHeader>

        <RosterOpenPartnerContext.Provider value={rosterOpenPartner}>
          <DonorRosterResults
            error={error}
            outdated={outdatedAfter === "refresh"}
            retrying={isFetching}
            retryRoster={retryRoster}
            isLoading={isLoading}
            filteredDonors={filteredDonors}
            loadedCount={allDonors.length}
            hasMore={hasMoreDonors}
            searching={searchTerm.trim().length > 0}
            filtering={pledgeFilter !== "All"}
            clearAllFilters={clearAllFilters}
            searchInputRef={searchInputRef}
            tableState={tableState}
            selectById={selectFromRow}
            retryRef={loadRetryRef}
          />
        </RosterOpenPartnerContext.Provider>
        <DonorRosterLoadMore
          hasMoreDonors={hasMoreDonors}
          error={error}
          outdatedAfter={outdatedAfter}
          isFetching={isFetching}
          isLoading={isLoading}
          loadMoreDonors={loadMore}
          isLoadingMoreDonors={isLoadingMoreDonors}
          listChanged={listChanged}
          buttonRef={loadMoreRef}
        />
      </Card>
    </div>
  );
}
