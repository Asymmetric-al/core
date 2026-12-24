"use client";

import { CONNECTION_REFUSED } from "@asym/api/admin/accounting/connection-answer";
import type {
  AccountingConnection,
  ConnectResult,
  ConnectedCompany,
} from "@asym/api/admin/accounting/connection-answer";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle, CircleCheck, CircleDashed, Link2 } from "lucide-react";
import { useEffect, useId, useRef } from "react";
import type { RefObject } from "react";

import { runDetached } from "../_lib/route-guards";
import { isNotAllowed } from "./accounting-api";
import { NOT_ALLOWED } from "./books-words";
import type { BooksInAsym } from "./books-words";
import { CONNECTION_QUERY_KEY, loadConnection } from "./connection-api";
import type { ConfirmConnection } from "./connection-api";
import { Problem, ReturnNotice } from "./connection-problem";
import {
  ENVIRONMENTS,
  NOT_LOADED,
  PROVIDERS,
  resultWords,
} from "./connection-words";
import { Moment } from "./moment";
import { useBeginConnection, useConfirmConnection } from "./use-connection";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";

function CompanyDetails({
  company,
  legalEntityName,
}: {
  company: ConnectedCompany;
  legalEntityName: string;
}) {
  const details = [
    ["Accounting software", PROVIDERS[company.provider]],
    ["Company", company.companyName],
    ["Company ID", `Ends in ${company.companyIdEnding}`],
    ["Type", ENVIRONMENTS[company.environment]],
    ["Country", company.country ?? "Not given"],
    ["Home currency", company.currency ?? "Not given"],
    ["Legal entity in Asym", legalEntityName],
  ];

  return (
    <dl className="grid gap-3 text-sm sm:grid-cols-2">
      {details.map(([term, value]) => (
        <div key={term} className="flex min-w-0 flex-col gap-0.5">
          <dt className="text-muted-foreground">{term}</dt>
          <dd className="font-medium wrap-anywhere">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function beginWords(error: Error, canRetry: boolean) {
  if (isNotAllowed(error)) {
    return NOT_ALLOWED;
  }

  return isUnknownOutcome(error) && !canRetry
    ? "QuickBooks didn’t open. Nothing was connected."
    : error.message;
}

function confirmWords(
  error: Error | null,
  asked: ConfirmConnection | undefined,
  { connection, canConnect }: AccountingConnection,
  blockedBy: BooksInAsym | null,
) {
  if (!error) {
    return null;
  }

  if (!isUnknownOutcome(error)) {
    return {
      title: "The company wasn’t connected",
      description: isNotAllowed(error) ? NOT_ALLOWED : error.message,
    };
  }

  if (!connection && (blockedBy || !canConnect)) {
    return {
      title: "The company wasn’t connected",
      description: blockedBy
        ? CONNECTION_REFUSED[blockedBy]
        : "The answer was lost, but this page checked again.",
    };
  }

  if (!connection) {
    return { title: "Connection not confirmed", description: error.message };
  }

  return connection.attemptId === asked?.attemptId
    ? null
    : {
        title: "Another company is connected",
        description:
          "The company below was connected in the meantime. The one you checked wasn’t connected.",
      };
}

const isAnswered = (
  { status, error, variables }: ReturnType<typeof useConfirmConnection>,
  attemptId: string | undefined,
) =>
  variables?.attemptId === attemptId &&
  (status === "success" || (status === "error" && !isUnknownOutcome(error)));

function ConnectedUnseen() {
  return (
    <Alert role="status">
      <CircleCheck aria-hidden="true" />
      <AlertTitle>The company was connected</AlertTitle>
      <AlertDescription>
        This page couldn’t refresh, so it doesn’t show the company yet.
      </AlertDescription>
    </Alert>
  );
}

function ConnectionContent({
  answer,
  confirm,
  result,
  canManage,
  blockedBy,
  heading,
  onStep,
}: {
  answer: AccountingConnection;
  confirm: ReturnType<typeof useConfirmConnection>;
  result: ConnectResult | null;
  canManage: boolean;
  blockedBy: BooksInAsym | null;
  heading: RefObject<HTMLHeadingElement | null>;
  onStep: () => void;
}) {
  const begin = useBeginConnection(heading);
  const { candidate, connection, legalEntityId, legalEntityName } = answer;
  const returned = result ? resultWords(result, answer, blockedBy) : null;
  const leaving = begin.isPending || begin.isSuccess;
  const problemsId = useId();

  const unconfirmed = confirmWords(
    confirm.error,
    confirm.variables,
    answer,
    blockedBy,
  );

  const hasProblem = [returned, begin.error, unconfirmed].some(Boolean);
  const describedBy = hasProblem ? problemsId : undefined;

  const start = () => {
    onStep();
    confirm.reset();
    begin.mutate(legalEntityId);
  };

  const problems = hasProblem ? (
    <div id={problemsId} className="flex flex-col gap-4">
      {returned ? (
        <Problem title={returned.title}>{returned.description}</Problem>
      ) : null}
      {begin.error ? (
        <Problem title="The sign-in didn’t start">
          {beginWords(begin.error, answer.canConnect && !blockedBy)}
        </Problem>
      ) : null}
      {unconfirmed ? (
        <Problem title={unconfirmed.title}>{unconfirmed.description}</Problem>
      ) : null}
    </div>
  ) : null;

  if (connection) {
    return (
      <>
        {problems}
        <CompanyDetails
          company={connection}
          legalEntityName={legalEntityName}
        />
        <div className="flex flex-col gap-2 text-sm">
          <p className="wrap-anywhere">
            Connected <Moment at={connection.connectedAt} />
            {connection.connectedByName
              ? ` by ${connection.connectedByName}`
              : null}
          </p>
          <p>
            This isn’t ready for accounting yet. The next step is matching the
            accounts of this company to your gifts, and Asym can’t do that yet.
            Until then, keep your books the way you do today.
          </p>
        </div>
      </>
    );
  }

  if (confirm.isSuccess) {
    return <ConnectedUnseen />;
  }

  if (blockedBy) {
    const why = CONNECTION_REFUSED[blockedBy];

    const said = [
      returned?.description,
      begin.error?.message,
      unconfirmed?.description,
    ].includes(why);

    return (
      <>
        {problems}
        {said ? null : <p className="text-sm">{why}</p>}
      </>
    );
  }

  if (!answer.canConnect) {
    return (
      <>
        {problems}
        <p className="text-sm">
          Connecting isn’t available yet, and there’s nothing for your team to
          turn on. Keep your books the way you do today.
        </p>
      </>
    );
  }

  if (candidate) {
    return (
      <>
        {problems}
        <div className="flex flex-col gap-1">
          <h3 className="text-sm font-medium">Is this the right company?</h3>
          <p className="text-sm text-muted-foreground">
            Check the name and the company ID. Two companies can have the same
            name.
          </p>
        </div>
        <CompanyDetails company={candidate} legalEntityName={legalEntityName} />
        <div className="flex flex-col gap-2 text-sm">
          <p>
            Asym will keep access to this company’s accounting data, so it can
            send the entries your team approves once that’s available.
            Connecting sends nothing and changes no gift.
          </p>
          <p>You can’t disconnect or change the company in Asym yet.</p>
          <p className="text-muted-foreground">
            This sign-in ends <Moment at={candidate.expiresAt} />.
          </p>
        </div>
        {canManage ? (
          <div className="flex flex-wrap gap-2">
            <Button
              onClick={() => {
                onStep();
                begin.reset();
                confirm.mutate({
                  legalEntityId,
                  attemptId: candidate.attemptId,
                });
              }}
              aria-describedby={describedBy}
              disabled={confirm.isPending || leaving}
              focusableWhenDisabled
            >
              {confirm.isPending ? "Connecting…" : "Connect this company"}
            </Button>
            <Button
              variant="outline"
              onClick={start}
              aria-describedby={describedBy}
              disabled={confirm.isPending || leaving}
              focusableWhenDisabled
            >
              {leaving ? "Opening QuickBooks…" : "Choose another company"}
            </Button>
          </div>
        ) : null}
      </>
    );
  }

  return (
    <>
      {problems}
      <p className="text-sm">
        You sign in at QuickBooks and choose one company. Then you check it here
        before anything is connected.
      </p>
      {canManage ? (
        <Button
          className="self-start"
          onClick={start}
          aria-describedby={describedBy}
          disabled={leaving}
          focusableWhenDisabled
        >
          {leaving ? "Opening QuickBooks…" : "Sign in to QuickBooks"}
        </Button>
      ) : (
        <p className="text-sm text-muted-foreground">
          Finance staff and administrators of this organization can connect it.
        </p>
      )}
    </>
  );
}

function badgeWords(
  { connection, candidate, canConnect }: AccountingConnection,
  blockedBy: BooksInAsym | null,
  confirmed: boolean,
) {
  if (connection || confirmed) {
    return "Connected, setup not finished";
  }

  if (blockedBy) {
    return "Not connected";
  }

  if (!canConnect) {
    return "Not available yet";
  }

  return candidate ? "Waiting for your check" : "Not connected";
}

export function ConnectionSection({
  canManage,
  blockedBy,
  result,
  onStep,
}: {
  canManage: boolean;
  blockedBy: BooksInAsym | null;
  result: ConnectResult | null;
  onStep: () => void;
}) {
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const returned = useRef(result !== null);

  const answer = useQuery({
    queryKey: CONNECTION_QUERY_KEY,
    queryFn: ({ signal }) => loadConnection(signal),
    retry: false,
  });

  const confirm = useConfirmConnection(heading);
  const { data, isPending } = answer;

  useEffect(() => {
    if (returned.current && !isPending) {
      returned.current = false;
      heading.current?.focus();
    }
  }, [isPending]);

  if (data && data.state !== "found") {
    return result ? <ReturnNotice result={result} /> : null;
  }

  const unloaded =
    result && answer.isError && !data
      ? resultWords(result, NOT_LOADED, blockedBy)
      : null;

  const read = data?.connection;

  const shown =
    read && isAnswered(confirm, read.candidate?.attemptId)
      ? { ...read, candidate: null }
      : read;

  const provider = shown?.connection?.provider ?? "quickbooks_online";

  return (
    <section
      aria-labelledby={headingId}
      aria-busy={isPending}
      className="flex flex-col gap-4"
    >
      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <h2
            id={headingId}
            ref={heading}
            tabIndex={-1}
            className="text-lg font-semibold tracking-tight outline-none"
          >
            {PROVIDERS[provider]}
          </h2>
          {shown ? (
            <Badge variant="outline">
              {shown.connection || confirm.isSuccess ? (
                <Link2 aria-hidden="true" />
              ) : (
                <CircleDashed aria-hidden="true" />
              )}
              {badgeWords(shown, blockedBy, confirm.isSuccess)}
            </Badge>
          ) : null}
        </div>
        <p className="text-sm text-muted-foreground">
          For a legal entity that keeps its books in QuickBooks Online.
        </p>
      </div>
      {unloaded ? (
        <Problem title={unloaded.title}>{unloaded.description}</Problem>
      ) : null}
      {answer.isError ? (
        <Alert variant={data ? "warning" : "destructive"}>
          <AlertCircle aria-hidden="true" />
          <AlertTitle>
            {data ? "This may be out of date" : "This section couldn’t load"}
          </AlertTitle>
          <AlertDescription>
            <Button
              variant="outline"
              size="sm"
              onClick={() => runDetached(answer.refetch())}
            >
              Try again
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      {shown ? (
        <div className="flex flex-col gap-6">
          <ConnectionContent
            answer={shown}
            confirm={confirm}
            result={result}
            canManage={canManage}
            blockedBy={blockedBy}
            heading={heading}
            onStep={onStep}
          />
        </div>
      ) : null}
      {isPending ? <Skeleton className="h-40 rounded-lg" /> : null}
    </section>
  );
}
