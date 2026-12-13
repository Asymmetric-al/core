"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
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

import { CreateWorkerDialog } from "./worker-dialogs";
import { WorkerBadges } from "./worker-display";
import { SAFETY_CAPABILITY, isUnreviewed, useWorkers } from "./workers-api";
import type { Worker } from "./workers-api";

const PAGE_SIZE = 20;

function workerHref(worker: Worker, unreviewedOnly: boolean) {
  const path = `/workers/${encodeURIComponent(worker.assignmentId)}`;

  return unreviewedOnly ? `${path}?review=unreviewed` : path;
}

function workerColumns(unreviewedOnly: boolean): ColumnDef<Worker>[] {
  return [
    {
      id: "displayName",
      accessorKey: "displayName",
      header: "Name",
      cell: ({ row }) => (
        <div className="flex flex-col">
          <Link
            href={workerHref(row.original, unreviewedOnly)}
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
      cell: ({ row }) => (row.original.hasLogin ? "Linked" : "None"),
    },
  ];
}

function WorkerCard({
  worker,
  unreviewedOnly,
}: {
  worker: Worker;
  unreviewedOnly: boolean;
}) {
  const nameId = `worker-name-${worker.assignmentId}`;
  const detailsId = `worker-details-${worker.assignmentId}`;

  return (
    <Item
      size="sm"
      variant="outline"
      render={
        <Link
          href={workerHref(worker, unreviewedOnly)}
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
            Login: {worker.hasLogin ? "Linked" : "None"}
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

function ReviewFilter({ unreviewedOnly }: { unreviewedOnly: boolean }) {
  return (
    <nav aria-label="Filter workers" className="flex flex-wrap gap-2">
      <Link
        href="/workers"
        aria-current={unreviewedOnly ? undefined : "page"}
        className={buttonVariants({
          variant: unreviewedOnly ? "outline" : "secondary",
          size: "sm",
        })}
      >
        All workers
      </Link>
      <Link
        href="/workers?review=unreviewed"
        aria-current={unreviewedOnly ? "page" : undefined}
        className={buttonVariants({
          variant: unreviewedOnly ? "secondary" : "outline",
          size: "sm",
        })}
      >
        Unreviewed
      </Link>
    </nav>
  );
}

export function WorkersDirectory() {
  const unreviewedOnly = useSearchParams().get("review") === "unreviewed";

  const columns = useMemo(
    () => workerColumns(unreviewedOnly),
    [unreviewedOnly],
  );

  const workers = useWorkers();
  const { capabilities } = useMC();

  const shown = (workers.data ?? []).filter(
    (worker) => !unreviewedOnly || isUnreviewed(worker),
  );

  return (
    <PageShell
      title={WORKERS_TITLE}
      description={WORKERS_DESCRIPTION}
      density="compact"
      actions={
        capabilities.includes(SAFETY_CAPABILITY) ? (
          <CreateWorkerDialog read={workers} />
        ) : undefined
      }
    >
      <div className="flex flex-col gap-4">
        <ReviewFilter unreviewedOnly={unreviewedOnly} />
        {workers.isError ? (
          <div
            role="alert"
            className="flex flex-wrap items-center gap-2 text-sm"
          >
            <span>Workers could not be loaded.</span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void workers.refetch()}
            >
              Try again
            </Button>
          </div>
        ) : workers.isPending ? (
          <div className="flex flex-col gap-2" aria-hidden="true">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        ) : shown.length === 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>
                {unreviewedOnly
                  ? "No worker's security level is waiting for review."
                  : "No workers yet."}
              </EmptyTitle>
            </EmptyHeader>
          </Empty>
        ) : (
          <DataTableResponsive
            columns={columns}
            data={shown}
            label={unreviewedOnly ? "Unreviewed workers" : "Workers"}
            getRowId={(worker) => worker.assignmentId}
            searchColumnId="displayName"
            searchPlaceholder="Search workers"
            mobileCardConfig={{
              renderCard: ({ original }) => (
                <WorkerCard worker={original} unreviewedOnly={unreviewedOnly} />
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
        )}
      </div>
    </PageShell>
  );
}
