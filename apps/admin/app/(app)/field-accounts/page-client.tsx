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
import { useIsFetching, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, NotebookTabs, RefreshCw } from "lucide-react";
import { useId } from "react";
import type { ReactNode } from "react";

import { Day, useDayName } from "../_lib/moment";
import { runDetached } from "../_lib/route-guards";
import { standingOf } from "./cycles/cycle-words";
import { useSupportCycles } from "./cycles/cycles-api";
import { useSubmittedExpenses } from "./expenses/submitted-expenses-api";
import {
  DOORWAY_QUERY_KEY,
  FIELD_ACCOUNTS_QUERY_KEY,
  isNoAccess,
  loadFieldAccounts,
} from "./field-accounts-api";
import { MissionaryView } from "./publication/missionary-view";
import { useReimbursements } from "./reimbursements/reimbursements-api";
import { SupportAssignments } from "./support-assignments";
import { WayTo } from "./way-to";
import { WayToChecks } from "./way-to-checks";

import type {
  FieldAccountsBlock,
  FieldAccountsDoorway,
  FieldAccountsDoorwayAnswer,
} from "@asym/api/field-accounts/answer";

const TIME_FORMAT: Intl.DateTimeFormatOptions = {
  dateStyle: "medium",
  timeStyle: "short",
};

const NOT_STARTED = "Field Accounts haven’t started yet";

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

function About() {
  const headingId = useId();

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-1">
      <h2 id={headingId} className="text-lg font-semibold tracking-tight">
        What a field account is
      </h2>
      <p className="max-w-prose text-sm text-muted-foreground">
        A field account is your organization’s own record of the support it sets
        aside for one ministry. It isn’t a bank account, and it isn’t a worker’s
        own money.
      </p>
    </section>
  );
}

function NotStarted({ legalEntity, observedAt }: FieldAccountsDoorway) {
  const { formatDateTime } = useLocaleFormat();
  const statusId = useId();

  return (
    <div className="flex flex-col gap-8">
      <section aria-labelledby={statusId}>
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <NotebookTabs aria-hidden="true" />
            </EmptyMedia>
            <EmptyTitle>
              <h2 id={statusId}>{NOT_STARTED}</h2>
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
      <About />
      <p role="status" className="text-sm text-muted-foreground">
        Checked{" "}
        <time dateTime={observedAt}>
          {formatDateTime(observedAt, TIME_FORMAT)}
        </time>
      </p>
    </div>
  );
}

function NotStartedNote() {
  const headingId = useId();

  return (
    <section
      aria-labelledby={headingId}
      className="flex max-w-prose flex-col gap-1 text-sm text-muted-foreground"
    >
      <h2
        id={headingId}
        className="text-lg font-semibold tracking-tight text-foreground"
      >
        {NOT_STARTED}
      </h2>
      <p>No activity is recorded here yet.</p>
      <p>
        Gifts go on as before. See them in{" "}
        <Link href="/contributions" className="underline underline-offset-4">
          Contributions
        </Link>
        .
      </p>
    </section>
  );
}

function Doorway({
  answer,
  withAssignments,
}: {
  answer: FieldAccountsDoorwayAnswer;
  withAssignments: boolean;
}) {
  const { capabilities } = useMC();
  const id = useId();
  const block = answer.state === "blocked" ? answer.reason : null;

  if (
    answer.state === "found" &&
    answer.doorway.status === "practice_started" &&
    capabilities.includes("field_accounts.start")
  ) {
    return (
      <section
        aria-labelledby={id}
        className="flex max-w-prose flex-col gap-1 text-sm"
      >
        <h2 id={id} className="text-lg font-semibold tracking-tight">
          Practice only
        </h2>
        <p className="wrap-anywhere">{answer.doorway.legalEntity.name}</p>
        {answer.doorway.practice.map(({ currency, throughDate }) => (
          <p key={currency}>
            {currency.toUpperCase()} Field Accounts started at zero on{" "}
            <Day on={throughDate} />.
          </p>
        ))}
        <p>These dates apply only to sample data.</p>
      </section>
    );
  }

  if (withAssignments && block !== "legal_entity_missing") {
    return <NotStartedNote />;
  }

  return answer.state === "blocked" ? (
    <Blocked reason={answer.reason} />
  ) : (
    <NotStarted {...answer.doorway} />
  );
}

function SetUp() {
  return (
    <WayTo
      title="How Field Accounts begin"
      description="Check what came before the first day and review the opening."
    >
      <ButtonLink
        variant="outline"
        size="sm"
        render={<Link href="/field-accounts/set-up" />}
      >
        Set up Field Accounts
      </ButtonLink>
    </WayTo>
  );
}

function SubmittedExpenses() {
  const { data, isError } = useSubmittedExpenses();

  return data && !isError ? (
    <WayTo
      title="Submitted expenses"
      description="What people paid for their work and sent to be reviewed."
    >
      <ButtonLink
        variant="outline"
        size="sm"
        render={<Link href="/field-accounts/expenses" />}
      >
        See submitted expenses
      </ButtonLink>
    </WayTo>
  ) : null;
}

function Reimbursements() {
  const { data, isError } = useReimbursements("ready");

  return data && !isError ? (
    <WayTo
      title="Reimbursements"
      description="What your organization owes people for approved expenses, and the payments finance recorded."
    >
      <ButtonLink
        variant="outline"
        size="sm"
        render={<Link href="/field-accounts/reimbursements" />}
      >
        See reimbursements
      </ButtonLink>
    </WayTo>
  ) : null;
}

const EVERY_CYCLE =
  "Lock the figures of a period, for one legal entity and currency at a time.";

function SupportCycles() {
  const dayName = useDayName();
  const { data, isError } = useSupportCycles(null);
  const [first] = data?.pages ?? [];

  const only = first?.scopes.length === 1 ? first.cycle : null;

  return first && !isError ? (
    <WayTo
      title="Support cycles"
      description={(only && standingOf(only, dayName)) ?? EVERY_CYCLE}
    >
      <ButtonLink
        variant="outline"
        size="sm"
        render={<Link href="/field-accounts/cycles" />}
      >
        See support cycles
      </ButtonLink>
    </WayTo>
  ) : null;
}

function Records() {
  return (
    <WayTo
      title="Records"
      description="How long Asym keeps the records of Field Accounts, and why."
    >
      <ButtonLink
        variant="outline"
        size="sm"
        render={<Link href="/settings/records" />}
      >
        See records & exports
      </ButtonLink>
    </WayTo>
  );
}

function FieldAccountsContent({
  canViewAssignments,
  canManageAssignments,
  canManagePeople,
  canPublish,
  canPrepareOpening,
  canReviewExpenses,
  canReimburse,
  canCloseCycles,
  canManageRecords,
}: {
  canViewAssignments: boolean;
  canManageAssignments: boolean;
  canManagePeople: boolean;
  canPublish: boolean;
  canPrepareOpening: boolean;
  canReviewExpenses: boolean;
  canReimburse: boolean;
  canCloseCycles: boolean;
  canManageRecords: boolean;
}) {
  const queryClient = useQueryClient();

  const isFetching = useIsFetching({ queryKey: FIELD_ACCOUNTS_QUERY_KEY }) > 0;

  const { data, error, isError, isPending } = useQuery({
    queryKey: DOORWAY_QUERY_KEY,
    queryFn: ({ signal }) => loadFieldAccounts(signal),
    retry: false,
  });

  const refresh = () =>
    runDetached(
      queryClient.invalidateQueries({ queryKey: FIELD_ACCOUNTS_QUERY_KEY }),
    );

  if (isNoAccess(error)) {
    return <NoAccess />;
  }

  const hasLegalEntity =
    data !== undefined &&
    !isError &&
    (data.state === "found" || data.reason !== "legal_entity_missing");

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
        {data ? (
          <Doorway answer={data} withAssignments={canViewAssignments} />
        ) : null}
        {canViewAssignments ? (
          <>
            <SupportAssignments
              canCreate={canManageAssignments}
              canManagePeople={canManagePeople}
            />
            <About />
          </>
        ) : null}
        {canPrepareOpening && hasLegalEntity ? <SetUp /> : null}
        {canCloseCycles ? <SupportCycles /> : null}
        {canReviewExpenses ? <SubmittedExpenses /> : null}
        {canReimburse ? <Reimbursements /> : null}
        <WayToChecks />
        {canPublish && data && !isError ? <MissionaryView /> : null}
        {canManageRecords && data && !isError ? <Records /> : null}
      </div>
    </Shell>
  );
}

export default function FieldAccountsPage() {
  const { capabilities } = useMC();

  return capabilities.includes("field_accounts.view") ? (
    <FieldAccountsContent
      canViewAssignments={capabilities.includes(
        "field_accounts.view_assignments",
      )}
      canManageAssignments={capabilities.includes(
        "field_accounts.manage_assignments",
      )}
      canPublish={capabilities.includes("field_accounts.manage_publication")}
      canManagePeople={capabilities.includes("field_accounts.manage_people")}
      canPrepareOpening={capabilities.includes(
        "field_accounts.prepare_opening",
      )}
      canReviewExpenses={capabilities.includes("expenses.review")}
      canReimburse={capabilities.includes("expenses.reimburse")}
      canCloseCycles={capabilities.includes("field_accounts.close_cycles")}
      canManageRecords={capabilities.includes("field_accounts.manage_records")}
    />
  ) : (
    <NoAccess />
  );
}
