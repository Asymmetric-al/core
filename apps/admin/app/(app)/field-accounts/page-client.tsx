"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { useLocaleFormat } from "@asym/lib/hooks/use-locale-format";
import { useMC } from "@asym/lib/mission-control/context";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button, ButtonLink } from "@asym/ui/components/shadcn/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@asym/ui/components/shadcn/empty";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle, NotebookTabs, RefreshCw } from "lucide-react";
import { useId } from "react";
import type { ReactNode } from "react";

import { runDetached } from "../_lib/route-guards";
import {
  FIELD_ACCOUNTS_QUERY_KEY,
  isNoAccess,
  loadFieldAccounts,
} from "./field-accounts-api";

import type {
  FieldAccountsBlock,
  FieldAccountsDoorway,
} from "@asym/api/field-accounts/answer";

const TIME_FORMAT: Intl.DateTimeFormatOptions = {
  dateStyle: "medium",
  timeStyle: "short",
};

const BLOCKS: Record<
  FieldAccountsBlock,
  { title: string; description: string }
> = {
  legal_entity_missing: {
    title: "No legal entity yet",
    description:
      "Field accounts are kept for a legal entity, and your organization has none yet. Contact support to add yours.",
  },
  multi_entity_not_ready: {
    title: "More than one legal entity",
    description:
      "You can see more than one legal entity, and this page can’t show them one by one yet. Field Accounts haven’t started for any of them. Asym has to finish them first, so there’s nothing for your team to do. Gifts go on as before.",
  },
};

function Shell({
  actions,
  children,
}: {
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <PageShell
      title="Field Accounts"
      description="See whether Field Accounts have started for your organization."
      density="compact"
      actions={actions}
    >
      {children}
    </PageShell>
  );
}

function NoAccess() {
  return (
    <Shell>
      <Alert role="note">
        <AlertTitle>No access to Field Accounts</AlertTitle>
        <AlertDescription>
          <p>
            Your active assignment can’t open Field Accounts. Ask an
            administrator of this organization.
          </p>
          <div className="pt-2">
            <ButtonLink variant="outline" render={<Link href="/" />}>
              Go to home
            </ButtonLink>
          </div>
        </AlertDescription>
      </Alert>
    </Shell>
  );
}

function Loading() {
  return (
    <div role="status" aria-busy="true">
      <span className="sr-only">Loading Field Accounts</span>
      <Skeleton className="h-72 rounded-lg" />
    </div>
  );
}

function Blocked({ reason }: { reason: FieldAccountsBlock }) {
  const { title, description } = BLOCKS[reason];

  return (
    <Alert role="note">
      <AlertCircle aria-hidden="true" />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>{description}</AlertDescription>
    </Alert>
  );
}

function ReadProblem({ hasReading }: { hasReading: boolean }) {
  return (
    <Alert variant={hasReading ? "warning" : "destructive"}>
      <AlertCircle aria-hidden="true" />
      <AlertTitle>
        {hasReading ? "Couldn’t refresh" : "Field Accounts couldn’t load"}
      </AlertTitle>
      <AlertDescription>
        {hasReading
          ? "This is the last reading. It may be out of date."
          : "Check your connection, then use Refresh to try again."}
      </AlertDescription>
    </Alert>
  );
}

function NotStarted({ legalEntity, observedAt }: FieldAccountsDoorway) {
  const { formatDateTime } = useLocaleFormat();
  const statusId = useId();
  const aboutId = useId();

  return (
    <div className="flex flex-col gap-8">
      <section aria-labelledby={statusId}>
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <NotebookTabs aria-hidden="true" />
            </EmptyMedia>
            <EmptyTitle>
              <h2 id={statusId}>Field Accounts haven’t started yet</h2>
            </EmptyTitle>
            <p className="text-sm text-muted-foreground wrap-anywhere">
              {legalEntity.name}
            </p>
            <EmptyDescription>
              Asym has to finish Field Accounts first, so there’s nothing for
              your team to do. Gifts go on as before. See them in{" "}
              <Link href="/contributions">Contributions</Link>.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      </section>
      <section aria-labelledby={aboutId} className="flex flex-col gap-1">
        <h2 id={aboutId} className="text-lg font-semibold tracking-tight">
          What a field account is
        </h2>
        <p className="max-w-prose text-sm text-muted-foreground">
          A field account is your organization’s own record of the support it
          sets aside for one ministry. It isn’t a bank account, and it isn’t a
          worker’s own money.
        </p>
      </section>
      <p role="status" className="text-sm text-muted-foreground">
        Checked{" "}
        <time dateTime={observedAt}>
          {formatDateTime(observedAt, TIME_FORMAT)}
        </time>
      </p>
    </div>
  );
}

function FieldAccountsContent() {
  const { data, error, isError, isFetching, isPending, refetch } = useQuery({
    queryKey: FIELD_ACCOUNTS_QUERY_KEY,
    queryFn: ({ signal }) => loadFieldAccounts(signal),
    retry: false,
  });

  const refresh = () => runDetached(refetch());

  if (isNoAccess(error)) {
    return <NoAccess />;
  }

  return (
    <Shell
      actions={
        <Button
          variant="outline"
          size="sm"
          onClick={refresh}
          disabled={isFetching}
          focusableWhenDisabled
        >
          <RefreshCw aria-hidden="true" />
          Refresh
        </Button>
      }
    >
      <div className="flex flex-col gap-6">
        {isError ? <ReadProblem hasReading={data !== undefined} /> : null}
        {isPending ? <Loading /> : null}
        {data?.state === "blocked" ? <Blocked reason={data.reason} /> : null}
        {data?.state === "found" ? <NotStarted {...data.doorway} /> : null}
      </div>
    </Shell>
  );
}

export default function FieldAccountsPage() {
  const { capabilities } = useMC();

  return capabilities.includes("field_accounts.view") ? (
    <FieldAccountsContent />
  ) : (
    <NoAccess />
  );
}
