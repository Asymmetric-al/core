"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { readKeptLoad } from "@asym/database/load-failure";
import { useMC } from "@asym/lib/mission-control/context";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import { Button } from "@asym/ui/components/shadcn/button";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { ChevronLeft } from "lucide-react";
import { useParams, useSearchParams } from "next/navigation";

import { WorkerIdentityAccess } from "./identity-access";
import { LiftDialog } from "./lift-dialog";
import { WithdrawnPages } from "./restriction-pages";
import { UpdateReaders } from "./update-readers";
import { UPDATES_CAPABILITY } from "./update-readers-api";
import { AliasCheckFailed, AliasWarningNotice } from "./worker-alias";
import { WorkerCountry } from "./worker-country";
import {
  ConfirmLevelDialog,
  InviteDialog,
  RestrictDialog,
  RevealDialog,
} from "./worker-dialogs";
import { RestrictionEffects, WorkerBadges, loginLabel } from "./worker-display";
import { workerViewOf, workersHref } from "./worker-view";
import type { WorkerView } from "./worker-view";
import {
  LEVEL_LABELS,
  MEMBERS_CAPABILITY,
  NOT_PERMITTED_TEXT,
  SAFETY_CAPABILITY,
  SECURITY_CHANGE,
  WorkerRequestError,
  isUnreviewed,
  useAliasWarnings,
  useWorker,
  workerQueryKey,
} from "./workers-api";
import type { Worker } from "./workers-api";
import { NOT_CONFIRMED } from "../unconfirmed-write-alert";
import { useRereadAfterUnknown } from "../use-reread-after-unknown";
import type { ReadSource } from "../use-reread-after-unknown";

const BACK_LABELS: Record<WorkerView, string> = {
  all: "Workers",
  unreviewed: "Unreviewed workers",
  alias: "Workers who need a different alias",
  funds: "Funds that show a worker’s withheld name",
};

function BackToWorkers() {
  const { capabilities } = useMC();

  const view = workerViewOf(
    useSearchParams().get("review"),
    capabilities.includes(SAFETY_CAPABILITY),
  );

  return (
    <Link
      href={workersHref(view)}
      className="inline-flex min-h-8 items-center gap-1 rounded-sm text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring"
    >
      <ChevronLeft aria-hidden="true" className="size-4" />
      {BACK_LABELS[view]}
    </Link>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-0.5 sm:flex-row sm:gap-4">
      <dt className="text-sm text-muted-foreground sm:w-40">{label}</dt>
      <dd className="text-sm">{value}</dd>
    </div>
  );
}

function AliasNotice({ assignmentId }: { assignmentId: string }) {
  const warnings = useAliasWarnings(true);
  const kept = readKeptLoad(warnings);

  const warning = kept.data?.find((item) => item.assignmentId === assignmentId);

  return (
    <>
      {warnings.isError ? (
        <AliasCheckFailed
          stale={kept.refreshError !== null}
          onRetry={() => {
            warnings
              .refetch({ cancelRefetch: false })
              .catch(globalThis.reportError);
          }}
        />
      ) : null}
      {warning ? <AliasWarningNotice warning={warning} /> : null}
    </>
  );
}

function WorkerControls({
  worker,
  canInvite,
  read,
  securityHeld,
}: {
  worker: Worker;
  canInvite: boolean;
  read: ReadSource;
  securityHeld: boolean;
}) {
  const raised = worker.securityLevel !== "standard" || worker.doNotPublish;

  return (
    <section aria-label="Safety settings" className="flex flex-col gap-4">
      {securityHeld ? null : <AliasNotice assignmentId={worker.assignmentId} />}
      <div className="flex flex-wrap gap-2">
        {isUnreviewed(worker) ? (
          <ConfirmLevelDialog worker={worker} read={read} />
        ) : null}
        <RestrictDialog worker={worker} read={read} />
        {raised ? <LiftDialog worker={worker} read={read} /> : null}
        {worker.hasLegalIdentity === true ? (
          <RevealDialog worker={worker} />
        ) : null}
        {canInvite && !worker.hasLogin ? (
          <InviteDialog worker={worker} />
        ) : null}
      </div>
      <WithdrawnPages assignmentId={worker.assignmentId} />
      <RestrictionEffects />
    </section>
  );
}

function WorkerDetails({
  worker,
  canChange,
  canInvite,
  canReview,
  read,
  securityHeld,
}: {
  worker: Worker;
  canChange: boolean;
  canInvite: boolean;
  canReview: boolean;
  read: ReadSource;
  securityHeld: boolean;
}) {
  const unlessHeld = (value: string) => (securityHeld ? NOT_CONFIRMED : value);

  return (
    <div className="flex flex-col gap-6">
      <WorkerBadges worker={worker} unconfirmed={securityHeld} />
      <dl className="flex flex-col gap-3">
        <Row
          label="Level"
          value={unlessHeld(LEVEL_LABELS[worker.securityLevel])}
        />
        <Row
          label="Public alias"
          value={unlessHeld(worker.publicAlias ?? "None")}
        />
        <Row
          label="Do not publish"
          value={unlessHeld(worker.doNotPublish ? "Yes" : "No")}
        />
        <Row label="Login" value={loginLabel(worker)} />
        {canChange && worker.hasLegalIdentity !== null ? (
          <Row
            label="Legal name"
            value={
              worker.hasLegalIdentity ? "Recorded, hidden" : "Not recorded"
            }
          />
        ) : null}
      </dl>
      {canChange ? (
        <WorkerControls
          key={worker.assignmentId}
          worker={worker}
          canInvite={canInvite}
          read={read}
          securityHeld={securityHeld}
        />
      ) : (
        <p className="text-sm text-muted-foreground">{NOT_PERMITTED_TEXT}</p>
      )}
      {canReview ? (
        <UpdateReaders
          key={`readers-${worker.assignmentId}`}
          assignmentId={worker.assignmentId}
          workerName={worker.displayName}
        />
      ) : null}
    </div>
  );
}

export function WorkerRecord() {
  const params = useParams<{ assignmentId: string }>();
  const assignmentId = params?.assignmentId ?? "";
  const { capabilities } = useMC();
  const canChange = capabilities.includes(SAFETY_CAPABILITY);
  const canInvite = capabilities.includes(MEMBERS_CAPABILITY);
  const query = useWorker(assignmentId);
  const { data: worker } = readKeptLoad(query);

  const securityHeld = useRereadAfterUnknown(
    workerQueryKey(assignmentId),
    query,
  ).held(SECURITY_CHANGE);

  if (query.isError && !worker) {
    const error = query.error;

    const message =
      error instanceof WorkerRequestError &&
      (error.status === 403 || error.status === 404)
        ? error.message
        : "Workers could not be loaded.";

    return (
      <PageShell title="Worker" breadcrumbs={<BackToWorkers />}>
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
          <span>{message}</span>
          {error instanceof WorkerRequestError &&
          (error.status === 403 || error.status === 404) ? null : (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                query
                  .refetch({ cancelRefetch: false })
                  .catch(globalThis.reportError);
              }}
            >
              Try again
            </Button>
          )}
        </div>
      </PageShell>
    );
  }

  if (!worker) {
    return (
      <PageShell title="Worker" breadcrumbs={<BackToWorkers />}>
        <div className="flex flex-col gap-3" aria-hidden="true">
          <Skeleton className="h-6 w-48" />
          <Skeleton className="h-4 w-64" />
          <Skeleton className="h-4 w-64" />
        </div>
      </PageShell>
    );
  }

  let aliasLine: string | undefined;

  if (securityHeld) {
    aliasLine = `Public alias: ${NOT_CONFIRMED}`;
  } else if (worker.publicAlias) {
    aliasLine = `Public alias: ${worker.publicAlias}`;
  }

  return (
    <PageShell
      title={worker.displayName}
      description={aliasLine}
      breadcrumbs={<BackToWorkers />}
    >
      {query.isError ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
          <span>This worker could not be read again.</span>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              query
                .refetch({ cancelRefetch: false })
                .catch(globalThis.reportError);
            }}
          >
            Try again
          </Button>
        </div>
      ) : null}
      <WorkerDetails
        worker={worker}
        canChange={canChange}
        canInvite={canInvite}
        canReview={capabilities.includes(UPDATES_CAPABILITY)}
        read={query}
        securityHeld={securityHeld}
      />
      {query.isError || securityHeld ? null : (
        <WorkerIdentityAccess
          key={worker.partyId}
          worker={worker}
          showReveal={!canChange || worker.hasLegalIdentity !== true}
        />
      )}
      <WorkerCountry
        key={`country-${worker.partyId}`}
        worker={worker}
        canChange={canChange}
      />
    </PageShell>
  );
}
