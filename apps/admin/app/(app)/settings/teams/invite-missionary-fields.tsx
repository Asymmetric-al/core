"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { readKeptLoad } from "@asym/database/load-failure";
import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import { Button, buttonVariants } from "@asym/ui/components/shadcn/button";
import { Label } from "@asym/ui/components/shadcn/label";
import { SearchableSelect } from "@asym/ui/components/shadcn/searchable-select";
import type { SearchableSelectOption } from "@asym/ui/components/shadcn/searchable-select";
import { useId } from "react";
import type { ReactNode } from "react";

import { runDetached } from "../../_lib/route-guards";

import {
  RereadFailed,
  WorkerBadges,
} from "@/features/mission-control/workers/worker-display";
import { useWorkers } from "@/features/mission-control/workers/workers-api";
import type { Worker } from "@/features/mission-control/workers/workers-api";

function useWorkersToInvite() {
  const query = useWorkers();
  const { data, loadError, refreshError } = readKeptLoad(query);
  const workers = data?.filter((worker) => !worker.hasLogin);

  return {
    workers,
    failed: loadError !== null,
    stale: refreshError !== null,
    none: workers?.length === 0,
    reading: query.isFetching,
    readAgain: () => runDetached(query.refetch({ cancelRefetch: false })),
  };
}

function workerOption(worker: Worker): SearchableSelectOption {
  return {
    value: worker.assignmentId,
    label: worker.publicAlias
      ? `${worker.displayName} (alias ${worker.publicAlias})`
      : worker.displayName,
  };
}

function WorkerChoice({ worker }: { worker: Worker }) {
  return (
    <span className="flex min-w-0 flex-col gap-1 whitespace-normal">
      <span className="wrap-anywhere">{worker.displayName}</span>
      {worker.publicAlias ? (
        <span className="text-xs wrap-anywhere text-muted-foreground">
          Alias: {worker.publicAlias}
        </span>
      ) : null}
      <WorkerBadges worker={worker} />
    </span>
  );
}

export function InviteMissionaryFields({
  assignmentId,
  onAssignmentIdChange,
  disabled,
}: {
  assignmentId: string | null;
  onAssignmentIdChange: (assignmentId: string | null) => void;
  disabled: boolean;
}) {
  const pickerId = useId();
  const labelId = useId();
  const hintId = useId();

  const { workers, failed, stale, none, reading, readAgain } =
    useWorkersToInvite();

  if (failed) {
    return (
      <Alert variant="destructive">
        <AlertDescription>
          <p>Workers could not be loaded.</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={readAgain}
            disabled={reading}
            focusableWhenDisabled
            aria-busy={reading || undefined}
          >
            Try again
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  const notice = stale ? (
    <RereadFailed
      title="Refresh the workers before creating an invitation"
      onRetry={readAgain}
    />
  ) : null;

  if (none) {
    if (notice) {
      return notice;
    }

    return (
      <Alert>
        <AlertDescription>
          <p>
            Every missionary signs in to a worker record. Add the worker first.
          </p>
          <Link
            href="/workers"
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            Open Workers
          </Link>
        </AlertDescription>
      </Alert>
    );
  }

  const chosen = workers?.find(
    (worker) => worker.assignmentId === assignmentId,
  );

  return (
    <div className="flex flex-col gap-1.5">
      {notice}
      <Label id={labelId} htmlFor={pickerId}>
        Worker record
      </Label>
      <SearchableSelect
        id={pickerId}
        aria-labelledby={labelId}
        aria-describedby={hintId}
        searchLabel="Search workers by name or alias"
        items={(workers ?? []).map(workerOption)}
        renderOption={(option) => {
          const worker = workers?.find(
            (entry) => entry.assignmentId === option.value,
          );

          return worker ? <WorkerChoice worker={worker} /> : option.label;
        }}
        value={chosen?.assignmentId ?? null}
        onValueChange={onAssignmentIdChange}
        disabled={disabled || !workers || stale}
        required
        placeholder={workers ? "Choose a worker" : "Loading workers…"}
      />
      <p id={hintId} className="text-xs text-muted-foreground">
        Workers who already sign in aren&apos;t listed.
      </p>
    </div>
  );
}

export function InviteMissionarySubmit({
  disabled,
  children,
}: {
  disabled: boolean;
  children: ReactNode;
}) {
  const { workers, failed, stale, none } = useWorkersToInvite();

  if (failed || none) {
    return null;
  }

  return (
    <Button type="submit" disabled={disabled || !workers || stale}>
      {children}
    </Button>
  );
}
