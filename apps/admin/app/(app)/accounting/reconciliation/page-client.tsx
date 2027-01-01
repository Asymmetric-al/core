"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { useMC } from "@asym/lib/mission-control/context";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { ButtonLink } from "@asym/ui/components/shadcn/button";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import type { UseQueryResult } from "@tanstack/react-query";
import { Landmark } from "lucide-react";
import { useSearchParams } from "next/navigation";
import type { ReactNode } from "react";

import { runDetached } from "../../_lib/route-guards";
import { isNoAccess } from "../accounting-api";
import { NoAccess } from "../doorway-states";
import { ReadingFailed } from "../reading-failed";
import { Overview } from "./overview";
import { readAddress, reconciliationHref } from "./reconciliation-address";
import type { View } from "./reconciliation-address";
import { BlockedError } from "./reconciliation-api";
import { TITLE } from "./reconciliation-words";
import { useReconciliation, useReconciliations } from "./use-reconciliation";
import { Work } from "./work";
import { UnansweredProvider } from "./unanswered";

function Shell({
  inside = false,
  children,
}: {
  inside?: boolean;
  children: ReactNode;
}) {
  return (
    <PageShell
      title={TITLE}
      description="Show that your books and a bank statement say the same, to the cent."
      density="compact"
      breadcrumbs={
        <ButtonLink
          variant="outline"
          size="sm"
          render={<Link href={inside ? reconciliationHref() : "/accounting"} />}
        >
          {inside ? "Back to all bank accounts" : "Back to Accounting"}
        </ButtonLink>
      }
    >
      {children}
    </PageShell>
  );
}

const Reading = () => (
  <div role="status" aria-label="Loading your reconciliations">
    <Skeleton className="h-96 rounded-lg" />
  </div>
);

export function ReconciliationLoading() {
  return (
    <Shell>
      <Reading />
    </Shell>
  );
}

function ReadStates<Found>({
  query,
  isGone = false,
  children,
}: {
  query: UseQueryResult<Found>;
  isGone?: boolean;
  children: (found: Found) => ReactNode;
}) {
  const { data, error, refetch } = query;

  if (error instanceof BlockedError) {
    return (
      <Alert role="note">
        <Landmark aria-hidden="true" />
        <AlertTitle>Nothing to reconcile here</AlertTitle>
        <AlertDescription>{error.message}</AlertDescription>
      </Alert>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      {error && !isGone ? (
        <ReadingFailed
          title={
            data === undefined
              ? "This couldn’t load"
              : "This may be out of date"
          }
          old={data !== undefined}
          onRetry={() => runDetached(refetch())}
        />
      ) : null}
      {data === undefined ? null : children(data)}
      {data === undefined && !error ? <Reading /> : null}
    </div>
  );
}

const isNotFound = (error: Error | null) =>
  error !== null && "status" in error && error.status === 404;

function AllAccounts() {
  const query = useReconciliations();

  if (isNoAccess(query.error)) {
    return <NoAccess />;
  }

  return (
    <Shell>
      <ReadStates query={query}>{(all) => <Overview all={all} />}</ReadStates>
    </Shell>
  );
}

function OneReconciliation({
  reconciliationId,
  view,
}: {
  reconciliationId: string;
  view: View | null;
}) {
  const query = useReconciliation(reconciliationId);
  const isGone = isNoAccess(query.error);
  const mayStillRead = !isGone || (query.data && isNotFound(query.error));

  return (
    <Shell inside>
      <div className="flex flex-col gap-6">
        {isGone ? (
          <Alert role="note">
            <Landmark aria-hidden="true" />
            <AlertTitle>This reconciliation isn’t here</AlertTitle>
            <AlertDescription>
              It may have been dropped when its account in your books changed.
            </AlertDescription>
          </Alert>
        ) : null}
        {mayStillRead ? (
          <ReadStates query={query} isGone={isGone}>
            {(found) => (
              <Work
                key={found.reconciliationId}
                shown={found}
                isGone={isGone}
                view={view}
              />
            )}
          </ReadStates>
        ) : null}
      </div>
    </Shell>
  );
}

export default function ReconciliationPage() {
  const { capabilities } = useMC();
  const address = readAddress(new URLSearchParams(useSearchParams()));

  if (!capabilities.includes("accounting.view")) {
    return <NoAccess />;
  }

  return (
    <UnansweredProvider>
      {address.reconciliation === null ? (
        <AllAccounts />
      ) : (
        <OneReconciliation
          reconciliationId={address.reconciliation}
          view={address.view}
        />
      )}
    </UnansweredProvider>
  );
}
