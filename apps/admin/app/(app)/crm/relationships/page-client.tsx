"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import {
  CRM_RELATIONSHIP_DOMAIN_OPTIONS,
  useAdminCrmRelationshipsGrid,
} from "@asym/database/hooks";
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
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button, buttonVariants } from "@asym/ui/components/shadcn/button";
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
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@asym/ui/components/shadcn/toggle-group";
import {
  Activity,
  ArrowLeft,
  ChevronDown,
  HandCoins,
  Home,
  Network,
  ShieldAlert,
  StickyNote,
} from "lucide-react";
import { useMemo, useState } from "react";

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
  CrmRelationshipDomain,
  CrmRelationshipReport,
  CrmRelationshipRow,
} from "@asym/database/types";
import type { DataGridRow } from "@asym/ui/components/data-grid-panel";
import type { ReactNode } from "react";

import {
  CRM_PAGE_META,
  CRM_RELATIONSHIPS_PAGE_META,
} from "@/components/table-page-meta";

/** Estimated relationship row height (name plus a secondary line). */
const RELATIONSHIP_ROW_HEIGHT = 56;

const ALL_DOMAINS = "all";
const DETAIL_PLACEHOLDER = <span aria-hidden="true" className="block h-lh" />;

/** Server sort choices for phones, where the table headers are not shown. */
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

/** Header sorts a wide screen can set, labelled if a phone shows them. */
const CRM_RELATIONSHIP_EXTRA_SORT_LABELS = {
  "status:asc": "Status: A–Z",
  "status:desc": "Status: Z–A",
} satisfies Record<string, string>;

/** The relationships list's box: the "Skip to relationships" target. */
const CRM_RELATIONSHIPS_LIST_ID = "crm-relationships-list";
const CRM_RELATIONSHIPS_SUMMARY_ID = "crm-relationships-summary";

/**
 * Below this panel width the toolbar cannot hold the search, every type
 * filter and the actions on one row, so Refresh and View join the search's
 * row and the types take the second (two rows, not three, at 1024).
 */
const RELATIONSHIP_TOOLBAR_ONE_ROW_WIDTH = 1120;

/**
 * Detail for the commitments figure: how many active pledges it covers, and
 * how many have no schedule that converts to a monthly amount.
 */
export function describeActivePledges(
  pledgeCount: number,
  unknownFrequencyCount: number,
): string {
  const active = `${pledgeCount} active ${pledgeCount === 1 ? "pledge" : "pledges"}`;

  return unknownFrequencyCount > 0
    ? `${active}, ${unknownFrequencyCount} with no monthly schedule left out`
    : active;
}

function describeRelationships(counts: CrmRelationshipReport["domainCounts"]) {
  const parts: string[] = [];

  for (const { value, label } of CRM_RELATIONSHIP_DOMAIN_OPTIONS) {
    const count = counts[value];

    if (count > 0) {
      const plural = value === "activity" ? "Activities" : label;
      const noun = count === 1 ? crmRelationshipDomainLabel(value) : plural;
      parts.push(`${count}\u00A0${noun.toLowerCase()}`);
    }
  }

  return parts.length > 0 ? (
    <span className="wrap-anywhere">{parts.join(", ")}</span>
  ) : null;
}

/**
 * The report's four figures in the shared metric cards, one row of four from
 * 1024 up (compact on phones), so the first relationship starts soon after
 * the page heading. Each card has one line saying what its figure counts,
 * from the data where it can be, so the row reads evenly.
 */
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
  // A cached report stays on screen through a failed refresh; never a
  // stand-in zero, which would read as a real total.
  let state: MetricState = "unavailable";

  if (report) {
    state = "ready";
  } else if (isLoading) {
    state = "loading";
  }

  const commitments = report?.activeCommitments;

  // A report without the commitments summary (an API and client contract
  // mismatch) is unavailable for this one figure, never $0.00. A summary
  // with no active pledges is a real zero.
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
      )
    : null;

  const excludedCare = report?.excludedCareActivityCount;
  const counts = report?.domainCounts;

  const relationshipsDetail = counts ? describeRelationships(counts) : null;

  let activityDetail: string | null = null;

  if (excludedCare !== undefined) {
    activityDetail =
      excludedCare > 0
        ? `Leaves out ${excludedCare} private care ${excludedCare === 1 ? "entry" : "entries"}`
        : "From Member Care";
  }

  return (
    <MetricGrid
      label="Relationship summary"
      busy={state === "loading"}
      className="lg:grid-cols-4"
    >
      <MetricCard
        compactOnPhone
        icon={Network}
        label="Relationships"
        state={state}
        value={report?.totalRows}
        detail={relationshipsDetail ?? DETAIL_PLACEHOLDER}
      />
      <MetricCard
        compactOnPhone
        icon={HandCoins}
        label="Monthly commitments"
        state={commitmentsState}
        value={monthly}
        detail={pledges ?? DETAIL_PLACEHOLDER}
      />
      <MetricCard
        compactOnPhone
        icon={Home}
        label="Households"
        state={
          state === "ready" && report?.householdCount === undefined
            ? "unavailable"
            : state
        }
        value={report?.householdCount}
        detail="Donors with a spouse on record"
      />
      <MetricCard
        compactOnPhone
        icon={Activity}
        label="Activity"
        state={
          state === "ready" && report?.recentActivityCount === undefined
            ? "unavailable"
            : state
        }
        value={report?.recentActivityCount}
        detail={activityDetail ?? DETAIL_PLACEHOLDER}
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
            Totals cover all CRM relationships you can access in this
            organization. Search and type filters only affect the list.
          </p>
          <p>
            Commitments are a read-only summary. Contributions holds the full
            gift records. We convert only active pledges with known schedules to
            monthly totals for each currency.
          </p>
          <p>
            Activity comes from Member Care. Sensitive care entries are always
            left out.
          </p>
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

export function CrmRelationshipsFilters({
  search,
  domains,
  onSearchChange,
  onDomainToggle,
  clearDomains,
  searchAction,
  growSearch = false,
}: {
  search: string;
  domains: CrmRelationshipDomain[];
  onSearchChange: (value: string) => void;
  onDomainToggle: (value: CrmRelationshipDomain) => void;
  clearDomains: () => void;
  /**
   * Controls kept on the search's row: Refresh on phones, Refresh and View
   * on a narrow desktop panel, so the type filters start the next row.
   */
  searchAction?: ReactNode;
  /** The search takes the row's spare width (phones). */
  growSearch?: boolean;
}) {
  const searchBox = (
    <DataGridSearch
      label="Search CRM relationships"
      placeholder={growSearch ? "Search…" : "Search relationships…"}
      value={search}
      onValueChange={onSearchChange}
      className={growSearch ? "min-w-0 flex-1" : undefined}
    />
  );

  return (
    <>
      {searchAction !== undefined &&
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
      )}
      {/* Wrapped, so every type stays in view (two rows on phones). */}
      <ToggleGroup
        multiple
        aria-label="Relationship types"
        spacing={1.5}
        value={domains.length ? domains : [ALL_DOMAINS]}
        onValueChange={(next) => {
          if (next.includes(ALL_DOMAINS) && domains.length > 0) {
            clearDomains();

            return;
          }

          // One press changes one chip; pressing All while it is on sends
          // no domain change, so All stays on.
          const changed =
            CRM_RELATIONSHIP_DOMAIN_OPTIONS.find(
              (option) =>
                next.includes(option.value) !== domains.includes(option.value),
            )?.value ?? null;

          if (changed) {
            onDomainToggle(changed);
          }
        }}
        className="w-auto flex-wrap"
      >
        {[
          { label: "All", value: ALL_DOMAINS },
          ...CRM_RELATIONSHIP_DOMAIN_OPTIONS,
        ].map((option) => (
          <ToggleGroupItem
            key={option.value}
            value={option.value}
            // The item brings the toggle behavior; Button keeps the chip look.
            render={(props, state) => (
              <Button
                {...props}
                className={undefined}
                size="sm"
                variant={state.pressed ? "default" : "outline"}
              />
            )}
          >
            {option.label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </>
  );
}

function CrmRelationshipsEmptyState({ filtered }: { filtered: boolean }) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <Network aria-hidden="true" />
        </EmptyMedia>
        <EmptyTitle>No CRM relationships</EmptyTitle>
        <EmptyDescription>
          {filtered
            ? "No relationship records match this search or type."
            : "Relationships appear as donors, households and pledges are recorded."}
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

/**
 * Every field of a relationship without a CRM record (pledges, activity,
 * missionaries): what the narrower grid tiers and phone cards leave out.
 */
function CrmRelationshipDialog({
  relationship,
  onClose,
}: {
  relationship: CrmRelationshipRow | null;
  onClose: () => void;
}) {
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
        <DialogContent className="sm:max-w-lg">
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

/**
 * The card's date: the one the list is ordered by (updated, the default, or
 * last activity), otherwise the last activity, so every card says when.
 */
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
  sortId,
  onOpenDetails,
}: {
  relationship: CrmRelationshipRow;
  sortId: string | undefined;
  onOpenDetails: (row: CrmRelationshipRow) => void;
}) {
  const date = crmRelationshipCardDate(relationship, sortId);

  // The card's detail: a household's members or a pledge's commitment. The
  // source authority is the same on nearly every row, so it is not repeated.
  const detail =
    crmRelationshipMembersLabel(relationship) ??
    formatCrmCommitment(relationship);

  const description =
    crmRelationshipSecondaryLabel(relationship) ??
    (relationship.primaryContactName
      ? `Contact: ${relationship.primaryContactName}`
      : null);

  return (
    // The primary stretches over the card, so the whole card opens it.
    <div className="relative rounded-md transition-colors hover:bg-accent/40 has-focus-visible:ring-3 has-focus-visible:ring-ring/50">
      <Item variant="outline" size="sm" render={<div />}>
        <ItemContent className="min-w-0">
          <ItemTitle className="max-w-full">
            <CrmRelationshipName
              row={relationship}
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

export default function CrmRelationshipsPageClient() {
  const {
    clearDomains,
    configured,
    domains,
    hasMore,
    isFetchingMore,
    isLoading,
    loadMore,
    missing,
    mode,
    onDomainToggle,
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
  } = useAdminCrmRelationshipsGrid();

  const relationships = hasIncompleteRows ? NO_RELATIONSHIPS : loadedRows;

  const tableError =
    queryError ??
    (hasIncompleteRows
      ? new Error(
          "The relationship list is incomplete. Retry to load it again.",
        )
      : null);

  const [openRelationship, setOpenRelationship] =
    useState<CrmRelationshipRow | null>(null);

  const [summaryOpen, setSummaryOpen] = useState(false);

  const columns = useMemo(
    () => getCrmRelationshipColumns({ onOpenDetails: setOpenRelationship }),
    [],
  );

  // The sorted column stays on screen at every panel width.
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
    // Contact and commitment are columns only while most loaded rows have
    // them; otherwise they fold under the name.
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
    // The hook pages by cursor; show every loaded row.
    manualPagination: true,
  });

  const filtered = search.trim().length > 0 || domains.length > 0;
  const isMobile = useIsMobile();

  const actionsBesideSearch =
    !isMobile &&
    panelWidth !== null &&
    panelWidth < RELATIONSHIP_TOOLBAR_ONE_ROW_WIDTH;

  const sortId = sorting[0]?.id;
  const totalRows = totalCount ?? relationships.length;

  const desktopActions = (
    <div className="ms-auto flex items-center gap-2">
      <CrmRefreshButton refreshing={isLoading} onRefresh={onRefresh} />
      {/* Columns only exist in the table layout. */}
      <DataGridViewOptions table={table} />
    </div>
  );

  let searchAction: ReactNode;

  if (isMobile) {
    searchAction = (
      <CrmRefreshButton compact refreshing={isLoading} onRefresh={onRefresh} />
    );
  } else if (actionsBesideSearch) {
    searchAction = desktopActions;
  }

  let toolbarTrailing: ReactNode = null;

  if (isMobile) {
    toolbarTrailing = (
      // Phones get cards without headers, so sorting moves here.
      <DataGridSortSelect
        label="Sort relationships"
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

  if (relationships.length > 0) {
    footerSummary = (
      <p className="text-xs text-muted-foreground tabular-nums">
        {hasMore
          ? `${relationships.length} of ${totalRows} relationships loaded`
          : `${relationships.length} ${
              relationships.length === 1 ? "relationship" : "relationships"
            }`}
      </p>
    );
  } else if (isLoading) {
    footerSummary = <Skeleton aria-hidden="true" className="h-4 w-24" />;
  }

  return (
    <PageShell
      title={CRM_RELATIONSHIPS_PAGE_META.title}
      description={
        isMobile ? undefined : CRM_RELATIONSHIPS_PAGE_META.description
      }
      density={CRM_PAGE_META.density}
      actions={
        <div className="flex flex-wrap items-center gap-1.5 md:gap-2">
          <Link
            href="/crm"
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            <ArrowLeft aria-hidden="true" />
            CRM
          </Link>
          <Link
            href="/crm/notes"
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            <StickyNote aria-hidden="true" />
            Notes
          </Link>
          <Button
            variant="outline"
            size="sm"
            className="md:hidden"
            aria-label="Relationship summary"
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
        </div>
      }
    >
      <div className="relative flex flex-col gap-6">
        {/* The summary, the type filters and the toolbar put dozens of Tab
            stops before the first relationship. */}
        <CrmSkipLink targetId={CRM_RELATIONSHIPS_LIST_ID}>
          Skip to relationships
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
            <AlertTitle>CRM relationships unavailable</AlertTitle>
            <AlertDescription>
              CRM relationships are not available in this environment.
            </AlertDescription>
          </Alert>
        ) : null}

        {/* Measured so the name column can take the width the others
            leave; the skip link's target. */}
        <div
          ref={panelRef}
          id={CRM_RELATIONSHIPS_LIST_ID}
          tabIndex={-1}
          className="min-w-0 scroll-mt-4 outline-none"
        >
          <DataGridPanel
            table={table}
            recordCount={relationships.length}
            label="CRM relationships"
            isLoading={isLoading}
            tableLayout={{ width: "fixed" }}
            // Long lists scroll inside the panel and load the next page near
            // the end; phones get a "Load more" button.
            virtual={crmVirtualOptions({
              rowCount:
                isLoading && relationships.length === 0
                  ? null
                  : relationships.length,
              rowHeight: RELATIONSHIP_ROW_HEIGHT,
              hasMore,
              isFetchingMore,
              loadMore,
              noun: ["relationship", "relationships"],
              allowance: virtualAllowance,
              // The summary strip, a wrapping toolbar and the sources footer
              // leave little room at 1024x900; keep 60% of the window for
              // rows rather than a five-row slot.
              minViewportShare: 0.6,
            })}
            // An access denial reads "Access required", without a Retry.
            error={crmPanelError(tableError, {
              resource: "CRM relationships",
              onRetry: () => {
                runDetached(onRefresh());
              },
            })}
            refreshError={crmRefreshNotice(refreshError, {
              resource: "CRM relationships",
              onRetry,
            })}
            empty={<CrmRelationshipsEmptyState filtered={filtered} />}
            renderMobileRow={(row: DataGridRow<CrmRelationshipRow>) => (
              <CrmRelationshipsMobileCard
                relationship={row.original}
                sortId={sortId}
                onOpenDetails={setOpenRelationship}
              />
            )}
            toolbar={
              <>
                <CrmRelationshipsFilters
                  search={search}
                  domains={domains}
                  onSearchChange={onSearchChange}
                  onDomainToggle={onDomainToggle}
                  clearDomains={clearDomains}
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
    </PageShell>
  );
}
