"use client";

import { useAdminCrmRelationshipsGrid } from "@asym/database/hooks";
import { useIsMobile } from "@asym/lib/hooks/use-mobile";
import {
  DataGridPanel,
  DataGridSearch,
  DataGridToolbarSpacer,
  DataGridViewOptions,
  dataGridFeatures,
  useTable,
  DataGridSortSelect,
} from "@asym/ui/components/data-grid-panel";
import {
  MetricCard,
  MetricGrid,
} from "@asym/ui/components/primitives/metric-card";
import type { MetricState } from "@asym/ui/components/primitives/metric-card";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@asym/ui/components/shadcn/collapsible";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@asym/ui/components/shadcn/dialog";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@asym/ui/components/shadcn/empty";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemTitle,
} from "@asym/ui/components/shadcn/item";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { ChevronDown, HandCoins, Network, ShieldAlert } from "lucide-react";
import { useMemo, useRef, useState } from "react";

import {
  CRM_RELATIONSHIP_FILL_COLUMN_ID,
  CRM_RELATIONSHIP_FILL_MINIMUMS,
  CrmRelationshipName,
  crmRelationshipAuthority,
  crmRelationshipColumnTiers,
  crmRelationshipSource,
  crmRelationshipDomainLabel,
  crmRelationshipMembersLabel,
  crmRelationshipSecondaryLabel,
  formatCrmCommitment,
  getCrmRelationshipColumns,
} from "./columns";
import {
  CrmDataSources,
  CrmEmptyValue,
  CrmRefreshButton,
  CrmSkipLink,
  CrmStatusBadge,
  crmPanelError,
  crmRefreshNotice,
  formatCrmDate,
  formatCrmMoneyCents,
} from "../crm-display";
import { crmVirtualOptions, useCrmVirtualAllowance } from "../crm-virtual";
import { useCrmGridLayout } from "../use-crm-grid-layout";
import { runDetached } from "../../_lib/route-guards";

import type {
  CrmRelationshipReport,
  CrmRelationshipRow,
} from "@asym/database/types";
import type { DataGridRow } from "@asym/ui/components/data-grid-panel";
import type { ReactNode } from "react";

const RELATIONSHIP_ROW_HEIGHT = 56;

const DETAIL_PLACEHOLDER = <span aria-hidden="true" className="block h-lh" />;

const CRM_RELATIONSHIP_SORT_LABELS = {
  "updatedAt:desc": "Updated: newest",
  "updatedAt:asc": "Updated: oldest",
  "lastActivityAt:desc": "Last activity: newest",
  "lastActivityAt:asc": "Last activity: oldest",
  "displayName:asc": "Name: A–Z",
  "displayName:desc": "Name: Z–A",
  "commitmentAmountCents:desc": "Commitment: highest",
  "commitmentAmountCents:asc": "Commitment: lowest",
} satisfies Record<string, string>;

const CRM_RELATIONSHIP_EXTRA_SORT_LABELS = {
  "status:asc": "Status: A–Z",
  "status:desc": "Status: Z–A",
} satisfies Record<string, string>;

const CRM_RELATIONSHIPS_LIST_ID = "crm-relationships-list";
const CRM_RELATIONSHIPS_SUMMARY_ID = "crm-relationships-summary";

const RELATIONSHIP_TOOLBAR_ONE_ROW_WIDTH = 1250;

export function describeActivePledges(
  pledgeCount: number,
  unknownFrequencyCount: number,
  monthlyGiftCount = 0,
): string {
  const pledges = pledgeCount - monthlyGiftCount;

  const active = [
    monthlyGiftCount > 0
      ? `${monthlyGiftCount} active monthly ${monthlyGiftCount === 1 ? "gift" : "gifts"}`
      : null,
    pledges > 0 || monthlyGiftCount === 0
      ? `${pledges} active ${pledges === 1 ? "pledge" : "pledges"}`
      : null,
  ]
    .filter((part) => part !== null)
    .join(" and ");

  return unknownFrequencyCount > 0
    ? `${active}, ${unknownFrequencyCount} with no monthly schedule left out`
    : active;
}

function CrmRelationshipsMetrics({
  report,
  isLoading,
}: {
  report:
    | (Pick<CrmRelationshipReport, "totalRows"> &
        Partial<CrmRelationshipReport>)
    | null;
  isLoading: boolean;
}) {
  let state: MetricState = "unavailable";

  if (report) {
    state = "ready";
  } else if (isLoading) {
    state = "loading";
  }

  const commitments = report?.activeCommitments;

  const commitmentsState: MetricState =
    state === "ready" && !commitments ? "unavailable" : state;

  let monthly: string | undefined;

  if (commitments) {
    monthly =
      commitments.monthlyByCurrency.length > 0
        ? commitments.monthlyByCurrency
            .map((entry) =>
              formatCrmMoneyCents(entry.monthlyCents, entry.currency),
            )
            .join(" + ")
        : formatCrmMoneyCents(0);
  }

  const pledges = commitments
    ? describeActivePledges(
        commitments.pledgeCount,
        commitments.unknownFrequencyCount,
        commitments.monthlyGiftCount,
      )
    : null;

  return (
    <MetricGrid label="Commitment summary" busy={state === "loading"}>
      <MetricCard
        compactOnPhone
        icon={HandCoins}
        label="Monthly commitments"
        state={commitmentsState}
        value={monthly}
        detail={pledges ?? DETAIL_PLACEHOLDER}
      />
    </MetricGrid>
  );
}

function CrmRelationshipsSourceBadges({
  configured,
  mode,
}: {
  configured: boolean;
  mode: string;
}) {
  return (
    <Collapsible>
      <div className="flex flex-wrap items-center gap-x-2">
        <CrmDataSources mode={mode} configured={configured} />
        <CollapsibleTrigger
          render={
            <Button variant="ghost" size="sm">
              About this report
              <ChevronDown
                aria-hidden="true"
                className="in-data-panel-open:rotate-180"
              />
            </Button>
          }
        />
      </div>
      <CollapsibleContent>
        <div className="flex flex-col gap-1 pt-2 text-xs text-muted-foreground">
          <p>
            Totals cover all commitments you can access in this organization.
            Search only affects the list.
          </p>
          <p>
            Commitments are a read-only summary. Contributions holds the full
            gift records. We convert only active pledges with known schedules to
            monthly totals for each currency. A monthly gift counts until it has
            ended, also while it is paused, past due or being stopped.
          </p>
          <p>
            Member Care records stay in Member Care and are never listed or
            counted here.
          </p>
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

function CrmRelationshipsFilters({
  search,
  onSearchChange,
  searchAction,
  growSearch = false,
}: {
  search: string;
  onSearchChange: (value: string) => void;
  searchAction?: ReactNode;

  growSearch?: boolean;
}) {
  const searchBox = (
    <DataGridSearch
      label="Search commitments"
      placeholder={growSearch ? "Search…" : "Search commitments…"}
      value={search}
      onValueChange={onSearchChange}
      className={growSearch ? "min-w-0 flex-1" : undefined}
    />
  );

  return searchAction !== undefined &&
    searchAction !== null &&
    searchAction !== false &&
    searchAction !== "" &&
    searchAction !== 0 ? (
    <div
      data-slot="crm-search-row"
      className="flex w-full min-w-0 items-center gap-2"
    >
      {searchBox}
      {searchAction}
    </div>
  ) : (
    searchBox
  );
}

function CrmRelationshipsEmptyState({ filtered }: { filtered: boolean }) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <Network aria-hidden="true" />
        </EmptyMedia>
        <EmptyTitle>No commitments</EmptyTitle>
        <EmptyDescription>
          {filtered
            ? "No commitments match this search."
            : "Monthly gifts and pledges appear here when they are recorded."}
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

function CrmRelationshipProperty({
  label,
  children,
  wide = false,
}: {
  label: string;
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <div
      className={
        wide
          ? "flex min-w-0 flex-col gap-1 sm:col-span-2"
          : "flex min-w-0 flex-col gap-1"
      }
    >
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm text-foreground">{children}</dd>
    </div>
  );
}

function CrmRelationshipDialog({
  relationship,
  onClose,
}: {
  relationship: CrmRelationshipRow | null;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);

  return (
    <Dialog
      open={relationship !== null}
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
    >
      {relationship ? (
        <DialogContent ref={dialogRef} initialFocus={dialogRef} scrollable>
          <DialogHeader>
            <DialogTitle>{relationship.displayName}</DialogTitle>
            <DialogDescription>
              {crmRelationshipDomainLabel(relationship.domain)} ·{" "}
              {crmRelationshipAuthority(relationship)}
            </DialogDescription>
          </DialogHeader>
          <dl className="grid grid-cols-1 gap-4 rounded-lg border px-4 py-3 sm:grid-cols-2">
            {crmRelationshipSecondaryLabel(relationship) ? (
              <CrmRelationshipProperty label="Detail" wide>
                {crmRelationshipSecondaryLabel(relationship)}
              </CrmRelationshipProperty>
            ) : null}
            <CrmRelationshipProperty label="Status">
              {relationship.status ? (
                <CrmStatusBadge status={relationship.status} />
              ) : (
                <CrmEmptyValue />
              )}
            </CrmRelationshipProperty>
            <CrmRelationshipProperty label="Contact">
              {relationship.primaryContactName ?? <CrmEmptyValue />}
            </CrmRelationshipProperty>
            {formatCrmCommitment(relationship) ? (
              <CrmRelationshipProperty label="Commitment">
                <span className="font-medium tabular-nums">
                  {formatCrmCommitment(relationship)}
                </span>
              </CrmRelationshipProperty>
            ) : null}
            {crmRelationshipMembersLabel(relationship) ? (
              <CrmRelationshipProperty label="Members">
                {crmRelationshipMembersLabel(relationship)}
              </CrmRelationshipProperty>
            ) : null}
            {relationship.location ? (
              <CrmRelationshipProperty label="Location">
                {relationship.location}
              </CrmRelationshipProperty>
            ) : null}
            <CrmRelationshipProperty label="Source">
              {crmRelationshipSource(relationship)}
            </CrmRelationshipProperty>
            <CrmRelationshipProperty label="Last activity">
              <span className="tabular-nums">
                {formatCrmDate(relationship.lastActivityAt) ?? (
                  <CrmEmptyValue />
                )}
              </span>
            </CrmRelationshipProperty>
            <CrmRelationshipProperty label="Updated">
              <span className="tabular-nums">
                {formatCrmDate(relationship.updatedAt) ?? <CrmEmptyValue />}
              </span>
            </CrmRelationshipProperty>
          </dl>
          <DialogFooter showCloseButton />
        </DialogContent>
      ) : null}
    </Dialog>
  );
}

export function crmRelationshipCardDate(
  relationship: CrmRelationshipRow,
  sortId: string | undefined,
): string | null {
  const updated = formatCrmDate(relationship.updatedAt);
  const lastActivity = formatCrmDate(relationship.lastActivityAt);

  if (sortId === "updatedAt" && updated) {
    return `Updated ${updated}`;
  }

  if (lastActivity) {
    return `Last activity ${lastActivity}`;
  }

  return updated ? `Updated ${updated}` : null;
}

function CrmRelationshipsMobileCard({
  relationship,
  rowIndex,
  sortId,
  onOpenDetails,
}: {
  relationship: CrmRelationshipRow;
  rowIndex: number;
  sortId: string | undefined;
  onOpenDetails: (row: CrmRelationshipRow) => void;
}) {
  const date = crmRelationshipCardDate(relationship, sortId);

  const detail =
    crmRelationshipMembersLabel(relationship) ??
    formatCrmCommitment(relationship);

  const description =
    crmRelationshipSecondaryLabel(relationship) ??
    (relationship.primaryContactName
      ? `Contact: ${relationship.primaryContactName}`
      : null);

  return (
    <div className="relative rounded-md transition-colors hover:bg-accent/40 has-focus-visible:ring-3 has-focus-visible:ring-ring/50">
      <Item variant="outline" size="sm" render={<div />}>
        <ItemContent className="min-w-0">
          <ItemTitle className="max-w-full">
            <CrmRelationshipName
              row={relationship}
              rowIndex={rowIndex}
              stretched
              onOpenDetails={onOpenDetails}
            />
          </ItemTitle>
          {description ? (
            <ItemDescription>{description}</ItemDescription>
          ) : null}
          {date ? (
            <p className="text-xs text-muted-foreground tabular-nums">{date}</p>
          ) : null}
        </ItemContent>
        <ItemFooter>
          <span className="flex min-w-0 flex-wrap items-center gap-1.5">
            <Badge variant="outline">
              {crmRelationshipDomainLabel(relationship.domain)}
            </Badge>
            {detail ? (
              <span className="text-xs text-muted-foreground wrap-anywhere tabular-nums">
                {detail}
              </span>
            ) : null}
          </span>
          {relationship.status ? (
            <CrmStatusBadge status={relationship.status} />
          ) : null}
        </ItemFooter>
      </Item>
    </div>
  );
}

const NO_RELATIONSHIPS: CrmRelationshipRow[] = [];

export default function Commitments() {
  const {
    configured,
    dataUpdatedAt,
    hasMore,
    isFetchingMore,
    isLoading,
    isUpdating,
    listKey,
    loadMore,
    missing,
    mode,
    onRefresh,
    onRetry,
    onSearchChange,
    onSortingChange,
    relationships: loadedRows,
    hasIncompleteRows,
    report,
    search,
    sorting,
    refreshError,
    tableError: queryError,
    totalCount,
  } = useAdminCrmRelationshipsGrid("pledges");

  const relationships = hasIncompleteRows ? NO_RELATIONSHIPS : loadedRows;
  const listLoading = isLoading || (isUpdating && relationships.length === 0);

  const tableError =
    queryError ??
    (hasIncompleteRows
      ? new Error("The commitment list is incomplete. Retry to load it again.")
      : null);

  const [openRelationship, setOpenRelationship] =
    useState<CrmRelationshipRow | null>(null);

  const [summaryOpen, setSummaryOpen] = useState(false);

  const columns = useMemo(
    () => getCrmRelationshipColumns({ onOpenDetails: setOpenRelationship }),
    [],
  );

  const keepVisible = useMemo(() => sorting.map((sort) => sort.id), [sorting]);

  const {
    panelRef,
    panelWidth,
    columnVisibility,
    columnSizing,
    onColumnVisibilityChange,
  } = useCrmGridLayout({
    columns,
    fillColumnId: CRM_RELATIONSHIP_FILL_COLUMN_ID,

    tiers: crmRelationshipColumnTiers(relationships),
    fillMinimums: CRM_RELATIONSHIP_FILL_MINIMUMS,
    keepVisible,
  });

  const virtualAllowance = useCrmVirtualAllowance(panelRef);

  const table = useTable({
    features: dataGridFeatures,
    data: relationships,
    columns,
    getRowId: (row) => row.id,
    state: { sorting, columnVisibility, columnSizing },
    onSortingChange,
    onColumnVisibilityChange,
    manualSorting: true,

    manualPagination: true,
  });

  const filtered = search.trim().length > 0;
  const isMobile = useIsMobile();

  const actionsBesideSearch =
    !isMobile &&
    panelWidth !== null &&
    panelWidth < RELATIONSHIP_TOOLBAR_ONE_ROW_WIDTH;

  const sortId = sorting[0]?.id;
  const totalRows = totalCount ?? relationships.length;

  const desktopActions = (
    <div className="ms-auto flex items-center gap-2">
      <CrmRefreshButton
        refreshing={isLoading || isUpdating}
        onRefresh={onRefresh}
      />

      <DataGridViewOptions table={table} />
    </div>
  );

  let searchAction: ReactNode;

  if (isMobile) {
    searchAction = (
      <CrmRefreshButton
        compact
        refreshing={isLoading || isUpdating}
        onRefresh={onRefresh}
      />
    );
  } else if (actionsBesideSearch) {
    searchAction = desktopActions;
  }

  let toolbarTrailing: ReactNode = null;

  if (isMobile) {
    toolbarTrailing = (
      <DataGridSortSelect
        label="Sort commitments"
        options={CRM_RELATIONSHIP_SORT_LABELS}
        extraOptions={CRM_RELATIONSHIP_EXTRA_SORT_LABELS}
        fallback="lastActivityAt:desc"
        sorting={sorting}
        onSortingChange={onSortingChange}
      />
    );
  } else if (!actionsBesideSearch) {
    toolbarTrailing = (
      <>
        <DataGridToolbarSpacer />
        {desktopActions}
      </>
    );
  }

  let footerSummary: ReactNode = null;

  if (isUpdating) {
    footerSummary = (
      <p role="status" className="text-xs text-muted-foreground">
        Updating commitments…
      </p>
    );
  } else if (relationships.length > 0) {
    footerSummary = (
      <p className="text-xs text-muted-foreground tabular-nums">
        {hasMore
          ? `${relationships.length} of ${totalRows} commitments loaded`
          : `${relationships.length} ${
              relationships.length === 1 ? "commitment" : "commitments"
            }`}
      </p>
    );
  } else if (isLoading) {
    footerSummary = <Skeleton aria-hidden="true" className="h-4 w-24" />;
  }

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        className="md:hidden"
        aria-label="Commitment summary"
        aria-controls={CRM_RELATIONSHIPS_SUMMARY_ID}
        aria-expanded={summaryOpen}
        onClick={() => setSummaryOpen((open) => !open)}
      >
        Summary
        <ChevronDown
          aria-hidden="true"
          className="in-aria-expanded:rotate-180"
        />
      </Button>
      <div className="relative flex flex-col gap-4">
        <CrmSkipLink targetId={CRM_RELATIONSHIPS_LIST_ID}>
          Skip to commitments
        </CrmSkipLink>
        <div
          id={CRM_RELATIONSHIPS_SUMMARY_ID}
          className={summaryOpen ? undefined : "max-md:hidden"}
        >
          <CrmRelationshipsMetrics report={report} isLoading={isLoading} />
        </div>

        {missing.length > 0 ? (
          <Alert variant="warning">
            <ShieldAlert />
            <AlertTitle>Commitments unavailable</AlertTitle>
            <AlertDescription>
              Commitments are not available in this environment.
            </AlertDescription>
          </Alert>
        ) : null}

        <div
          ref={panelRef}
          id={CRM_RELATIONSHIPS_LIST_ID}
          tabIndex={-1}
          className="min-w-0 scroll-mt-4 outline-none"
        >
          <DataGridPanel
            table={table}
            recordCount={relationships.length}
            label="Commitments"
            isLoading={listLoading}
            tableLayout={{ width: "fixed" }}

            virtual={crmVirtualOptions({
              rowCount: listLoading ? null : relationships.length,
              rowHeight: RELATIONSHIP_ROW_HEIGHT,
              hasMore,
              isFetchingMore,
              loadMore,
              listKey,
              dataUpdatedAt,
              noun: ["commitment", "commitments"],
              allowance: virtualAllowance,

              minViewportShare: 0.6,
            })}

            error={crmPanelError(tableError, {
              resource: "Commitments",
              onRetry: () => {
                runDetached(onRefresh());
              },
            })}
            refreshError={crmRefreshNotice(refreshError, {
              resource: "Commitments",
              onRetry,
            })}
            empty={<CrmRelationshipsEmptyState filtered={filtered} />}
            renderMobileRow={(row: DataGridRow<CrmRelationshipRow>) => (
              <CrmRelationshipsMobileCard
                relationship={row.original}
                rowIndex={row.index}
                sortId={sortId}
                onOpenDetails={setOpenRelationship}
              />
            )}
            toolbar={
              <>
                <CrmRelationshipsFilters
                  search={search}
                  onSearchChange={onSearchChange}
                  searchAction={searchAction}
                  growSearch={isMobile}
                />
                {toolbarTrailing}
              </>
            }
            footer={
              <div className="flex flex-col gap-4">
                {footerSummary}
                <CrmRelationshipsSourceBadges
                  configured={configured}
                  mode={mode}
                />
              </div>
            }
          />
        </div>
      </div>

      <CrmRelationshipDialog
        relationship={openRelationship}
        onClose={() => setOpenRelationship(null)}
      />
    </>
  );
}
