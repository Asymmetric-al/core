"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { readKeptLoad } from "@asym/database/load-failure";
import { useMC } from "@asym/lib/mission-control/context";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import { Button, buttonVariants } from "@asym/ui/components/shadcn/button";
import { DataTableResponsive } from "@asym/ui/components/shadcn/data-table";
import type { ColumnDef } from "@asym/ui/components/shadcn/data-table";
import {
  Empty,
  EmptyHeader,
  EmptyTitle,
} from "@asym/ui/components/shadcn/empty";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemTitle,
} from "@asym/ui/components/shadcn/item";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { ChevronRight } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useMemo } from "react";
import type { ReactNode } from "react";

import {
  FundNamesCheckFailed,
  FundNamesList,
  FundNamesSummary,
} from "./fund-names";
import { AliasCheckFailed, AliasWarningsSummary } from "./worker-alias";
import { CreateWorkerDialog } from "./worker-dialogs";
import { RereadFailed, WorkerBadges, loginLabel } from "./worker-display";
import { workerViewOf, workersHref } from "./worker-view";
import type { WorkerView } from "./worker-view";
import {
  SAFETY_CAPABILITY,
  isUnreviewed,
  useAliasWarnings,
  useFundNames,
  useWorkers,
} from "./workers-api";
import type { Worker } from "./workers-api";

const PAGE_SIZE = 20;

const VIEW_LABELS: Record<WorkerView, string> = {
  all: "Workers",
  unreviewed: "Unreviewed workers",
  alias: "Workers who need a different public alias",
  funds: "Funds that show a worker’s withheld name",
};

const VIEW_EMPTY: Record<WorkerView, string> = {
  all: "No workers yet.",
  unreviewed: "No worker's security level is waiting for review.",
  alias: "No worker needs a different public alias.",
  funds: "No fund shows a worker’s withheld name.",
};

function workerColumns(view: WorkerView): ColumnDef<Worker>[] {
  return [
    {
      id: "displayName",
      accessorKey: "displayName",
      header: "Name",
      cell: ({ row }) => (
        <div className="flex flex-col">
          <Link
            href={workersHref(view, row.original.assignmentId)}
            className="font-medium underline-offset-4 hover:underline"
          >
            {row.original.displayName}
          </Link>
          {row.original.publicAlias ? (
            <span className="text-xs text-muted-foreground">
              Alias: {row.original.publicAlias}
            </span>
          ) : null}
        </div>
      ),
    },
    {
      id: "security",
      header: "Security",
      cell: ({ row }) => <WorkerBadges worker={row.original} />,
    },
    {
      id: "login",
      header: "Login",
      cell: ({ row }) => loginLabel(row.original),
    },
  ];
}

function WorkerCard({ worker, view }: { worker: Worker; view: WorkerView }) {
  const nameId = `worker-name-${worker.assignmentId}`;
  const detailsId = `worker-details-${worker.assignmentId}`;

  return (
    <Item
      size="sm"
      variant="outline"
      render={
        <Link
          href={workersHref(view, worker.assignmentId)}
          aria-labelledby={nameId}
          aria-describedby={detailsId}
        />
      }
    >
      <ItemContent className="min-w-0 gap-2">
        <ItemTitle id={nameId} className="max-w-full">
          <span className="wrap-anywhere">{worker.displayName}</span>
        </ItemTitle>
        <div id={detailsId} className="flex flex-col gap-2">
          {worker.publicAlias ? (
            <span className="text-xs wrap-anywhere text-muted-foreground">
              Alias: {worker.publicAlias}
            </span>
          ) : null}
          <WorkerBadges worker={worker} />
          <span className="text-xs text-muted-foreground">
            Login: {loginLabel(worker)}
          </span>
        </div>
      </ItemContent>
      <ItemActions>
        <ChevronRight
          aria-hidden="true"
          className="size-4 text-muted-foreground"
        />
      </ItemActions>
    </Item>
  );
}

export const WORKERS_TITLE = "Workers";

export const WORKERS_DESCRIPTION =
  "Workers of this organization and their security level.";

export function WorkersDirectorySkeleton() {
  return (
    <PageShell
      title={WORKERS_TITLE}
      description={WORKERS_DESCRIPTION}
      density="compact"
    >
      <div className="flex flex-col gap-2" aria-hidden="true">
        <Skeleton className="h-9 w-56" />
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-full" />
      </div>
    </PageShell>
  );
}

const FILTER_LABELS: Record<WorkerView, string> = {
  all: "All workers",
  unreviewed: "Unreviewed",
  alias: "Alias to change",
  funds: "Funds to change",
};

function ReviewFilter({
  view,
  offered,
}: {
  view: WorkerView;
  offered: { alias: boolean; funds: boolean };
}) {
  const views: WorkerView[] = ["all", "unreviewed"];

  for (const option of ["alias", "funds"] as const) {
    if (offered[option] || view === option) {
      views.push(option);
    }
  }

  return (
    <nav aria-label="Filter workers" className="flex flex-wrap gap-2">
      {views.map((option) => (
        <Link
          key={option}
          href={workersHref(option)}
          aria-current={option === view ? "page" : undefined}
          className={buttonVariants({
            variant: option === view ? "secondary" : "outline",
            size: "sm",
          })}
        >
          {FILTER_LABELS[option]}
        </Link>
      ))}
    </nav>
  );
}

export function WorkersDirectory() {
  const { capabilities } = useMC();
  const canChange = capabilities.includes(SAFETY_CAPABILITY);
  const view = workerViewOf(useSearchParams().get("review"), canChange);

  const columns = useMemo(() => workerColumns(view), [view]);
  const workers = useWorkers();
  const warnings = useAliasWarnings(canChange);
  const fundNames = useFundNames(canChange);
  const keptWorkers = readKeptLoad(workers);
  const keptWarnings = readKeptLoad(warnings);
  const keptFunds = readKeptLoad(fundNames);
  const funds = keptFunds.data ?? [];
  const openFunds = funds.filter((fund) => fund.isActive).length;
  const warned = new Set(keptWarnings.data?.map((item) => item.assignmentId));

  const isShown: Record<WorkerView, (worker: Worker) => boolean> = {
    all: () => true,
    unreviewed: isUnreviewed,
    alias: (worker) => warned.has(worker.assignmentId),
    funds: () => false,
  };

  const shown = (keptWorkers.data ?? []).filter(isShown[view]);

  const viewCheck = {
    all: null,
    unreviewed: null,
    alias: keptWarnings,
    funds: keptFunds,
  }[view];

  let listArea: ReactNode = (
    <DataTableResponsive
      columns={columns}
      data={shown}
      label={VIEW_LABELS[view]}
      getRowId={(worker) => worker.assignmentId}
      searchColumnId="displayName"
      searchPlaceholder="Search workers"
      mobileCardConfig={{
        renderCard: ({ original }) => (
          <WorkerCard worker={original} view={view} />
        ),
      }}
      initialState={{ pagination: { pageIndex: 0, pageSize: PAGE_SIZE } }}
      config={{
        enableRowSelection: false,
        enableColumnVisibility: false,
        enableSorting: false,
        enableFilters: true,
        enablePagination: true,
        enableKeyboardNavigation: false,
      }}
    />
  );

  if (keptWorkers.loadError) {
    listArea = (
      <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
        <span>Workers could not be loaded.</span>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            workers
              .refetch({ cancelRefetch: false })
              .catch(globalThis.reportError);
          }}
        >
          Try again
        </Button>
      </div>
    );
  } else if (viewCheck?.loadError) {
    listArea = null;
  } else if (
    keptWorkers.data === undefined ||
    (viewCheck !== null && viewCheck.data === undefined)
  ) {
    listArea = (
      <div className="flex flex-col gap-2" aria-hidden="true">
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-full" />
      </div>
    );
  } else if (view === "funds" && funds.length > 0) {
    listArea = <FundNamesList funds={funds} workers={keptWorkers.data} />;
  } else if (shown.length === 0) {
    listArea =
      keptWorkers.refreshError || viewCheck?.refreshError ? null : (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>{VIEW_EMPTY[view]}</EmptyTitle>
          </EmptyHeader>
        </Empty>
      );
  }

  return (
    <PageShell
      title={WORKERS_TITLE}
      description={WORKERS_DESCRIPTION}
      density="compact"
      actions={
        <>
          <Link
            href="/workers/country-risk"
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            Country risk
          </Link>
          {canChange ? <CreateWorkerDialog read={workers} /> : null}
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {warnings.isError ? (
          <AliasCheckFailed
            stale={keptWarnings.refreshError !== null}
            onRetry={() => {
              warnings
                .refetch({ cancelRefetch: false })
                .catch(globalThis.reportError);
            }}
          />
        ) : null}
        {warned.size > 0 && view !== "alias" ? (
          <AliasWarningsSummary count={warned.size} />
        ) : null}
        {fundNames.isError ? (
          <FundNamesCheckFailed
            stale={keptFunds.refreshError !== null}
            onRetry={() => {
              fundNames
                .refetch({ cancelRefetch: false })
                .catch(globalThis.reportError);
            }}
          />
        ) : null}
        {openFunds > 0 && view !== "funds" ? (
          <FundNamesSummary count={openFunds} />
        ) : null}
        <ReviewFilter
          view={view}
          offered={{ alias: warned.size > 0, funds: funds.length > 0 }}
        />
        {keptWorkers.refreshError ? (
          <RereadFailed
            title="Couldn’t refresh the workers"
            onRetry={() => {
              workers
                .refetch({ cancelRefetch: false })
                .catch(globalThis.reportError);
            }}
          />
        ) : null}
        {listArea}
      </div>
    </PageShell>
  );
}
