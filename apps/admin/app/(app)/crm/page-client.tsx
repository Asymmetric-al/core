"use client";

import {
  TenantLink as Link,
  useRoutePathname as usePathname,
  useTenantRouter as useRouter,
} from "@asym/auth/tenant-navigation";
import {
  ADMIN_CRM_RECORD_DETAIL_QUERY_KEY,
  useAdminCrmRecordDetail,
  useAdminCrmRecordsInfiniteGrid,
} from "@asym/database/hooks";
import { readErrorStatus, readRefusalKind } from "@asym/database/load-failure";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button, buttonVariants } from "@asym/ui/components/shadcn/button";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@asym/ui/components/shadcn/toggle-group";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@asym/ui/components/shadcn/tooltip";
import { useQueryClient } from "@tanstack/react-query";
import { AlertCircle, Columns3, List, Network, StickyNote } from "lucide-react";
import { useSearchParams } from "next/navigation";
import React, {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react";

import { CrmSkipLink, crmRefreshNotice } from "./crm-display";
import {
  crmUrlStateKey,
  readCrmUrlState,
  writeCrmUrlState,
} from "./crm-url-state";
import type { CrmUrlState, CrmView } from "./crm-url-state";
import { DetailDrawer } from "./detail-drawer";
import { KanbanView } from "./kanban-view";
import { RecordDrawerHost } from "./record-drawer-host";
import { gridOwnerRead, resolveCrmOwnerRead } from "./record-owner";
import type { CrmOwnerRead } from "./record-owner";
import {
  CrmBoardActions,
  CrmBoardFilters,
  CrmRecordsGrid,
  getCrmSearchValue,
  withCrmSearch,
} from "./records-grid";
import type { CrmRecordsGridState } from "./records-grid";
import { toCrmRecord, toCrmRecordFromDetail } from "./types";
import { CRM_PAGE_META } from "../../../components/table-page-meta";
import { runDetached } from "../_lib/route-guards";
import { ContributionDetailOverlay } from "../contributions/contribution-detail-overlay";
import { isContributionGiftParam } from "../contributions/contribution-detail-query";
import {
  ContributionFreshnessIndicator,
  useContributionFreshness,
} from "../contributions/freshness-indicator";

import type { CrmGridRow, CrmRecord } from "./types";

const NO_RECORDS: CrmGridRow[] = [];

type SelectedCrmRecordSnapshot = {
  record: CrmRecord;
  owner: CrmOwnerRead;
  detailUpdatedAt: number;
  source: "grid" | "detail" | "selection";
};

/** The records list's box: the "Skip to records" link's target. */
const CRM_RECORDS_LIST_ID = "crm-records-list";

/**
 * Support Hub links to `/crm?email=` ("Find in CRM"). The records API's
 * server search covers email, so the address becomes the record search once
 * per distinct link value. Profile, missionary and church ids from the Hub
 * have no records-API filter and are not applied.
 */
function useSupportHubEmailSearch(
  emailParam: string | null,
  onFiltersChange: ReturnType<
    typeof useAdminCrmRecordsInfiniteGrid
  >["onFiltersChange"],
) {
  const appliedEmailRef = useRef<string | null>(null);
  useEffect(() => {
    const email = emailParam?.trim();

    if (!email || email === appliedEmailRef.current) {
      return;
    }

    appliedEmailRef.current = email;
    onFiltersChange((current) => withCrmSearch(current, email));
  }, [emailParam, onFiltersChange]);
}

function readLiveSearchParams() {
  return new URLSearchParams(window.location.search);
}

/**
 * Keeps the list's search, filters, sort and view in the address (so reload,
 * a shared link and Back restore them) without feedback loops: whichever side
 * moved since the last sync wins. Writes use `history.replaceState` on the
 * live address, which Next.js folds into `useSearchParams` without a server
 * round trip.
 */
function useCrmUrlStateSync({
  searchParams,
  state,
  apply,
}: {
  searchParams: URLSearchParams;
  state: CrmUrlState;
  apply: (state: CrmUrlState) => void;
}) {
  const urlState = useMemo(() => readCrmUrlState(searchParams), [searchParams]);
  const urlKey = crmUrlStateKey(urlState);
  const stateKey = crmUrlStateKey(state);
  const syncedKeyRef = useRef(urlKey);

  const sync = useEffectEvent((addressKey: string, listKey: string) => {
    const liveParams = readLiveSearchParams();
    const liveKey = crmUrlStateKey(readCrmUrlState(liveParams));

    if (liveKey === listKey) {
      syncedKeyRef.current = listKey;

      return;
    }

    if (listKey !== syncedKeyRef.current) {
      syncedKeyRef.current = listKey;
      const query = writeCrmUrlState(liveParams, state).toString();
      // The live address, tenant prefix included: the route path has none,
      // and Next.js takes a history write as the new address, so writing it
      // would reload the document at an address without its tenant (council
      // round 2, AR1).
      const address = window.location.pathname;
      window.history.replaceState(
        null,
        "",
        query ? `${address}?${query}` : address,
      );

      return;
    }

    syncedKeyRef.current = addressKey;
    apply(urlState);
  });

  useEffect(() => {
    sync(urlKey, stateKey);
  }, [stateKey, urlKey]);
}

type LinkedRecordFailure = "unavailable" | "forbidden" | "failed";

/** Only the status is known; the copy never claims more than it says. */
function linkedRecordFailureKind(error: Error | null): LinkedRecordFailure {
  return readErrorStatus(error) === 400
    ? "unavailable"
    : (readRefusalKind(error) ?? "failed");
}

const LINKED_RECORD_FAILURE_COPY: Record<LinkedRecordFailure, string> = {
  unavailable:
    "This link doesn't match a record in your organization's CRM. It may have been removed.",
  forbidden: "You don't have access to CRM records with this account.",
  failed: "The record didn't load. Check your connection and try again.",
};

function LinkedRecordAlert({
  failure,
  retrying,
  onDismiss,
  onRetry,
}: {
  failure: LinkedRecordFailure;
  retrying: boolean;
  onDismiss: () => void;
  onRetry: () => void;
}) {
  return (
    <Alert variant="destructive" className="mb-4">
      <AlertCircle aria-hidden="true" />
      <AlertTitle>Couldn&apos;t open that record</AlertTitle>
      <AlertDescription>
        <p>{LINKED_RECORD_FAILURE_COPY[failure]}</p>
        <div className="flex flex-wrap gap-2">
          {failure === "failed" ? (
            <Button
              size="sm"
              variant="outline"
              disabled={retrying}
              onClick={onRetry}
            >
              Retry
            </Button>
          ) : null}
          <Button size="sm" variant="ghost" onClick={onDismiss}>
            Dismiss
          </Button>
        </div>
      </AlertDescription>
    </Alert>
  );
}

export function CrmViewToolbar({
  setView,
  view,
}: {
  setView: React.Dispatch<React.SetStateAction<CrmView>>;
  view: CrmView;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <ToggleGroup
        aria-label="CRM view"
        variant="outline"
        size="sm"
        value={[view]}
        onValueChange={(value) => {
          const next = value[0];

          if (next === "table" || next === "kanban") {
            setView(next);
          }
        }}
      >
        {/* Icon-only toggles: the tooltip shows sighted users what each
            icon means; the aria-label stays the accessible name. */}
        <Tooltip>
          <TooltipTrigger
            render={
              <ToggleGroupItem value="table" aria-label="Show CRM table view">
                <List aria-hidden="true" />
              </ToggleGroupItem>
            }
          />
          <TooltipContent>Table</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger
            render={
              <ToggleGroupItem value="kanban" aria-label="Show CRM kanban view">
                <Columns3 aria-hidden="true" />
              </ToggleGroupItem>
            }
          />
          <TooltipContent>Board by status</TooltipContent>
        </Tooltip>
      </ToggleGroup>
      <Link
        href="/crm/relationships"
        className={buttonVariants({ variant: "outline", size: "sm" })}
      >
        <Network aria-hidden="true" />
        Relationships
      </Link>
      <Link
        href="/crm/notes"
        className={buttonVariants({ variant: "outline", size: "sm" })}
      >
        <StickyNote aria-hidden="true" />
        Notes
      </Link>
    </div>
  );
}

function CrmResultsSection({
  gridState,
  showFreshness,
  view,
  onOpenRecord,
}: {
  gridState: CrmRecordsGridState;
  showFreshness: boolean;
  view: CrmView;
  onOpenRecord: (row: CrmGridRow) => void;
}) {
  const { columnFilters, onFiltersChange } = gridState;

  return (
    <div
      id={CRM_RECORDS_LIST_ID}
      tabIndex={-1}
      className="relative flex min-w-0 scroll-mt-4 flex-col outline-none"
    >
      {/* The page actions and the toolbar put dozens of Tab stops before
          the first record. */}
      <CrmSkipLink targetId={CRM_RECORDS_LIST_ID}>Skip to records</CrmSkipLink>
      <ContributionFreshnessIndicator show={showFreshness} />
      {view === "table" ? (
        <CrmRecordsGrid state={gridState} onOpenRecord={onOpenRecord} />
      ) : (
        <KanbanView
          rows={gridState.rows}
          onSelectRow={onOpenRecord}
          search={getCrmSearchValue(columnFilters ?? [])}
          onSearchChange={(value) =>
            onFiltersChange((current) => withCrmSearch(current, value))
          }
          filters={
            <CrmBoardFilters
              rows={gridState.rows}
              columnFilters={columnFilters ?? []}
              onFiltersChange={onFiltersChange}
            />
          }
          filtersActive={(columnFilters ?? []).length > 0}
          onClearFilters={() => onFiltersChange([])}
          hasMore={gridState.hasMore}
          isFetchingMore={gridState.isFetchingMore}
          onLoadMore={gridState.loadMore}
          isLoading={gridState.isLoading}
          isUpdating={gridState.isUpdating}
          error={gridState.tableError}
          refreshError={crmRefreshNotice(gridState.refreshError, {
            resource: "CRM records",
            onRetry: gridState.onRetry,
          })}
          onRetry={() => {
            runDetached(gridState.onRefresh());
          }}
          actions={<CrmBoardActions state={gridState} />}
        />
      )}
    </div>
  );
}

function useCrmSelection() {
  const queryClient = useQueryClient();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [initialUrlState] = useState(() => readCrmUrlState(searchParams));
  const [view, setView] = useState<CrmView>(initialUrlState.view);
  const donorParam = searchParams.get("donor");
  const giftParam = searchParams.get("gift");

  const selectedGiftParam = isContributionGiftParam(giftParam)
    ? giftParam
    : null;

  const hasInvalidGiftParam = giftParam !== null && selectedGiftParam === null;

  const [donorSelection, setDonorSelection] = useState({
    donorParam,
    donorId: donorParam,
  });

  const [giftSelection, setGiftSelection] = useState({
    giftParam,
    donationId: selectedGiftParam,
  });

  if (donorSelection.donorParam !== donorParam) {
    setDonorSelection({ donorParam, donorId: donorParam });
  }

  if (giftSelection.giftParam !== giftParam) {
    setGiftSelection({ giftParam, donationId: selectedGiftParam });
  }

  const selectedDonorId =
    donorSelection.donorParam === donorParam
      ? donorSelection.donorId
      : donorParam;

  const openGiftId =
    giftSelection.giftParam === giftParam
      ? giftSelection.donationId
      : selectedGiftParam;

  const { markFreshness, showFreshness } = useContributionFreshness();

  useEffect(() => {
    if (!hasInvalidGiftParam) {
      return;
    }

    const params = new URLSearchParams(searchParams.toString());
    params.delete("gift");
    const query = params.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, {
      scroll: false,
    });
  }, [hasInvalidGiftParam, pathname, router, searchParams]);

  return {
    queryClient,
    router,
    pathname,
    searchParams,
    initialUrlState,
    view,
    setView,
    donorParam,
    giftParam,
    selectedDonorId,
    openGiftId,
    setDonorSelection,
    setGiftSelection,
    markFreshness,
    showFreshness,
  };
}

export type CrmSelection = ReturnType<typeof useCrmSelection>;

export function CrmWorkspace({
  selection,
  records,
  detail: routeDonorDetailQuery,
  Drawer = DetailDrawer,
  Overlay = ContributionDetailOverlay,
}: {
  selection: CrmSelection;
  records:
    | Extract<
        ReturnType<typeof useAdminCrmRecordsInfiniteGrid>,
        { hasIncompleteRows: true }
      >
    | (CrmRecordsGridState & { hasIncompleteRows: false });
  detail: Pick<
    ReturnType<typeof useAdminCrmRecordDetail>,
    "data" | "dataUpdatedAt" | "isError" | "isFetching" | "error"
  > & { refetch: () => Promise<{ isError: boolean; error?: Error | null }> };
  Drawer?: React.ComponentType<React.ComponentProps<typeof DetailDrawer>>;
  Overlay?: React.ComponentType<
    React.ComponentProps<typeof ContributionDetailOverlay>
  >;
}) {
  const {
    queryClient,
    router,
    pathname,
    searchParams,
    view,
    setView,
    donorParam,
    giftParam,
    selectedDonorId,
    openGiftId,
    setDonorSelection,
    setGiftSelection,
    markFreshness,
    showFreshness,
  } = selection;

  const gridState: CrmRecordsGridState = records.hasIncompleteRows
    ? {
        ...records,
        rows: NO_RECORDS,
        isError: true,
        refreshError: null,
        tableError:
          records.tableError ??
          new Error("The record list is incomplete. Retry to load it again."),
      }
    : records;

  const { rows } = gridState;
  const { onFiltersChange, onSortingChange } = gridState;
  useCrmUrlStateSync({
    searchParams,
    state: {
      columnFilters: gridState.columnFilters ?? [],
      sorting: gridState.sorting ?? [],
      view,
    },
    apply: (next) => {
      onFiltersChange(next.columnFilters);
      onSortingChange(next.sorting);
      setView(next.view);
    },
  });
  useSupportHubEmailSearch(
    searchParams.get("email"),
    gridState.onFiltersChange,
  );

  const routeDonorRow = useMemo(
    () =>
      selectedDonorId
        ? rows.find((candidate) => candidate.id === selectedDonorId)
        : undefined,
    [selectedDonorId, rows],
  );

  const [selectedRecordSnapshot, setSelectedRecordSnapshot] =
    useState<SelectedCrmRecordSnapshot | null>(null);

  // Observe the same cache key as the drawer while a grid row is visible, so
  // its snapshot can distinguish cached detail from a subsequent fresh read.

  const detailUpdatedAt = routeDonorDetailQuery.dataUpdatedAt ?? 0;
  const listRefused = readRefusalKind(gridState.tableError) !== null;

  const detailFailure = routeDonorDetailQuery.isError
    ? linkedRecordFailureKind(routeDonorDetailQuery.error)
    : null;

  const [withdrawnDonorId, setWithdrawnDonorId] = useState<string | null>(null);

  const refused =
    listRefused ||
    detailFailure === "forbidden" ||
    detailFailure === "unavailable";

  const restored =
    !detailFailure && routeDonorDetailQuery.data?.donor.id === selectedDonorId;

  if (refused && withdrawnDonorId !== selectedDonorId) {
    setWithdrawnDonorId(selectedDonorId);
  } else if (
    !refused &&
    withdrawnDonorId &&
    (restored || withdrawnDonorId !== selectedDonorId)
  ) {
    setWithdrawnDonorId(null);
  }

  const recordRefused =
    refused ||
    (withdrawnDonorId !== null && withdrawnDonorId === selectedDonorId);

  /**
   * Prefer the actively selected grid row, and use the canonical detail route
   * for bookmarked donors outside the grid. Matching snapshots keep the
   * selected row visible through pagination, filtering, and failed detail
   * reads; only a subsequent detail fetch supersedes their displayed values.
   */
  const resolvedRecordSnapshot =
    useMemo<SelectedCrmRecordSnapshot | null>(() => {
      if (!selectedDonorId || recordRefused) {
        return null;
      }

      const matchingSnapshot =
        selectedRecordSnapshot?.record.id === selectedDonorId
          ? selectedRecordSnapshot
          : null;

      const detail =
        routeDonorDetailQuery.data?.donor.id === selectedDonorId
          ? routeDonorDetailQuery.data
          : undefined;

      const owner = resolveCrmOwnerRead(
        routeDonorRow,
        detail?.donor,
        matchingSnapshot?.owner,
      );

      if (!owner) {
        return null;
      }

      if (routeDonorRow) {
        const record = toCrmRecord(routeDonorRow);

        // Keep the cache baseline tied to these grid values, so a detail
        // refresh can supersede them when filtering removes the row.
        if (
          selectedRecordSnapshot?.source === "grid" &&
          JSON.stringify(selectedRecordSnapshot.record) ===
            JSON.stringify(record)
        ) {
          return { ...selectedRecordSnapshot, owner };
        }

        return {
          record,
          owner,
          detailUpdatedAt,
          source: "grid",
        };
      }

      if (
        detail &&
        (!matchingSnapshot ||
          detailUpdatedAt > matchingSnapshot.detailUpdatedAt ||
          (matchingSnapshot.source === "detail" &&
            detailUpdatedAt === matchingSnapshot.detailUpdatedAt))
      ) {
        return {
          record: toCrmRecordFromDetail(detail),
          owner,
          detailUpdatedAt,
          source: "detail",
        };
      }

      return matchingSnapshot && { ...matchingSnapshot, owner };
    }, [
      detailUpdatedAt,
      recordRefused,
      selectedDonorId,
      routeDonorDetailQuery.data,
      routeDonorRow,
      selectedRecordSnapshot,
    ]);

  const snapshot =
    JSON.stringify(selectedRecordSnapshot) ===
    JSON.stringify(resolvedRecordSnapshot)
      ? selectedRecordSnapshot
      : resolvedRecordSnapshot;

  const selectedRecord = useMemo(() => {
    if (!snapshot) {
      return null;
    }

    const { record, owner } = snapshot;

    return {
      ...record,
      ownerAssignmentId: owner.ownerAssignmentId,
      assignedMissionaryName: owner.assignedMissionaryName,
    };
  }, [snapshot]);

  // The drawer keeps showing the record it closed until its slide-out ends.
  const [closingRecord, setClosingRecord] = useState<CrmRecord | null>(null);
  const [previousSelected, setPreviousSelected] = useState(selectedRecord);

  if (previousSelected !== selectedRecord || (recordRefused && closingRecord)) {
    setPreviousSelected(selectedRecord);
    setClosingRecord(selectedRecord || recordRefused ? null : previousSelected);
  }

  const drawerRecord = selectedRecord ?? closingRecord;

  // A linked donor with nothing to show: neither in the list nor readable.
  const linkedRecordFailure =
    selectedDonorId && !selectedRecord && !listRefused ? detailFailure : null;

  // Keep the latest resolved values before a row disappears. These records
  // contain only serializable values; comparing those values also prevents
  // the allocating converters from triggering repeated render updates.
  if ((snapshot || recordRefused) && selectedRecordSnapshot !== snapshot) {
    setSelectedRecordSnapshot(snapshot);
  }

  const selectRecord = useCallback(
    (record: CrmRecord | null) => {
      setDonorSelection({ donorParam, donorId: record?.id ?? null });
      setGiftSelection({ giftParam, donationId: null });
      setSelectedRecordSnapshot(
        record
          ? {
              record,
              owner: gridOwnerRead(record),
              detailUpdatedAt:
                queryClient.getQueryState([
                  ...ADMIN_CRM_RECORD_DETAIL_QUERY_KEY,
                  record.id,
                ])?.dataUpdatedAt ?? 0,
              source: "selection",
            }
          : null,
      );
      const params = readLiveSearchParams();
      params.delete("gift");

      if (record) {
        params.set("donor", record.id);
      } else {
        params.delete("donor");
      }

      const query = params.toString();
      router.replace(query ? `${pathname}?${query}` : pathname, {
        scroll: false,
      });
    },
    [
      donorParam,
      giftParam,
      pathname,
      queryClient,
      router,
      setDonorSelection,
      setGiftSelection,
    ],
  );

  const giftOpenerRef = React.useRef<HTMLElement | null>(null);

  useEffect(() => {
    let cleanup: (() => void) | undefined;

    if (!openGiftId && giftOpenerRef.current) {
      // Wait for the sheet to close before returning focus to the
      // gift row in the donor drawer (ADR-CD-023).
      const opener = giftOpenerRef.current;
      giftOpenerRef.current = null;
      const timeout = window.setTimeout(() => opener.focus(), 0);
      cleanup = () => window.clearTimeout(timeout);
    }

    return cleanup;
  }, [openGiftId]);

  const openGift = useCallback(
    (donationId: string) => {
      // Smart close (ADR-CD-023): remember the gift row so closing restores
      // focus to it while the donor drawer context stays untouched.
      giftOpenerRef.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      setGiftSelection({ giftParam, donationId });
      const params = readLiveSearchParams();

      if (selectedDonorId) {
        params.set("donor", selectedDonorId);
      } else {
        params.delete("donor");
      }

      params.set("gift", donationId);
      router.push(`${pathname}?${params.toString()}`, { scroll: false });
    },
    [giftParam, pathname, router, selectedDonorId, setGiftSelection],
  );

  const closeGift = useCallback(() => {
    setGiftSelection({ giftParam, donationId: null });
    const params = readLiveSearchParams();
    params.delete("gift");

    if (selectedDonorId) {
      params.set("donor", selectedDonorId);
    } else {
      params.delete("donor");
    }

    const query = params.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, {
      scroll: false,
    });
  }, [giftParam, pathname, router, selectedDonorId, setGiftSelection]);

  const openRow = useCallback(
    (row: CrmGridRow) => selectRecord(toCrmRecord(row)),
    [selectRecord],
  );

  return (
    <>
      <PageShell
        title={CRM_PAGE_META.title}
        description={CRM_PAGE_META.description}
        density={CRM_PAGE_META.density}
        actions={<CrmViewToolbar setView={setView} view={view} />}
      >
        {linkedRecordFailure ? (
          <LinkedRecordAlert
            failure={linkedRecordFailure}
            retrying={routeDonorDetailQuery.isFetching}
            onDismiss={() => selectRecord(null)}
            onRetry={() => {
              runDetached(routeDonorDetailQuery.refetch());
            }}
          />
        ) : null}
        <RecordDrawerHost
          Drawer={Drawer}
          record={drawerRecord}
          refusedDonorId={recordRefused ? selectedDonorId : null}
          open={selectedRecord !== null}
          onClose={() => selectRecord(null)}
          onClosed={() => setClosingRecord(null)}
          onOpenGift={openGift}
          onRowRefresh={markFreshness}
        />
        <CrmResultsSection
          gridState={gridState}
          showFreshness={showFreshness}
          view={view}
          onOpenRecord={openRow}
        />
      </PageShell>

      <Overlay
        donationId={openGiftId}
        sourceSurface="donor_crm_record"
        onClose={closeGift}
        onActionSuccess={markFreshness}
      />
    </>
  );
}

function ConnectedRecords({ selection }: { selection: CrmSelection }) {
  const records = useAdminCrmRecordsInfiniteGrid({
    initialColumnFilters: selection.initialUrlState.columnFilters,
    initialSorting: selection.initialUrlState.sorting,
  });

  const detail = useAdminCrmRecordDetail(selection.selectedDonorId);

  return (
    <CrmWorkspace selection={selection} records={records} detail={detail} />
  );
}

export const CrmRecordsSource = React.createContext(
  (selection: CrmSelection) => <ConnectedRecords selection={selection} />,
);

export default function MissionControlCRM() {
  const selection = useCrmSelection();
  const renderRecords = React.useContext(CrmRecordsSource);

  return renderRecords(selection);
}
