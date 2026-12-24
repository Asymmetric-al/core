"use client";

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
import { AlertCircle, CircleDashed, Link2 } from "lucide-react";
import { useEffect, useId, useRef } from "react";
import type { ReactNode, RefObject } from "react";

import { runDetached } from "../_lib/route-guards";
import { isNotAllowed } from "./accounting-api";
import { CONNECTION_QUERY_KEY, loadConnection } from "./connection-api";
import {
  ENVIRONMENTS,
  NOT_ALLOWED,
  PROVIDERS,
  resultWords,
} from "./connection-words";
import { Moment } from "./moment";
import { useBeginConnection, useConfirmConnection } from "./use-connection";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";

function Problem({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Alert variant="destructive">
      <AlertCircle aria-hidden="true" />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );
}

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

function ConnectionContent({
  answer,
  result,
  canManage,
  canOffer,
  heading,
  onStep,
}: {
  answer: AccountingConnection;
  result: ConnectResult | null;
  canManage: boolean;
  canOffer: boolean;
  heading: RefObject<HTMLHeadingElement | null>;
  onStep: () => void;
}) {
  const begin = useBeginConnection();
  const confirm = useConfirmConnection(heading);
  const { candidate, connection, legalEntityId, legalEntityName } = answer;
  const returned = result ? resultWords(result, answer) : null;
  const leaving = begin.isPending || begin.isSuccess;
  const problemsId = useId();
  const confirmProblem = connection ? null : confirm.error;
  const hasProblem = Boolean(returned || begin.error || confirmProblem);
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
          {isNotAllowed(begin.error) ? NOT_ALLOWED : begin.error.message}
        </Problem>
      ) : null}
      {confirmProblem ? (
        <Problem
          title={
            isUnknownOutcome(confirmProblem)
              ? "The connection isn’t confirmed"
              : "The company wasn’t connected"
          }
        >
          {isNotAllowed(confirmProblem) ? NOT_ALLOWED : confirmProblem.message}
        </Problem>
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

  if (candidate && canOffer) {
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

  if (!canOffer) {
    return problems;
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

const badgeWords = ({
  connection,
  candidate,
  canConnect,
}: AccountingConnection) => {
  if (connection) {
    return "Connected, setup not finished";
  }

  if (candidate) {
    return "Waiting for your check";
  }

  return canConnect ? "Not connected" : "Not available yet";
};

export function ConnectionSection({
  canManage,
  canOffer,
  result,
  onStep,
}: {
  canManage: boolean;
  canOffer: boolean;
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

  const { data, isPending } = answer;

  useEffect(() => {
    if (returned.current && !isPending) {
      returned.current = false;
      heading.current?.focus();
    }
  }, [isPending]);

  if (data && data.state !== "found") {
    return null;
  }

  const provider = data?.connection.connection?.provider ?? "quickbooks_online";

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
          {data ? (
            <Badge variant="outline">
              {data.connection.connection ? (
                <Link2 aria-hidden="true" />
              ) : (
                <CircleDashed aria-hidden="true" />
              )}
              {badgeWords(data.connection)}
            </Badge>
          ) : null}
        </div>
        <p className="text-sm text-muted-foreground">
          If you keep the books of this legal entity in QuickBooks Online, you
          can connect that one company to Asym.
        </p>
      </div>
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
      {data ? (
        <div className="flex flex-col gap-6">
          <ConnectionContent
            answer={data.connection}
            result={result}
            canManage={canManage}
            canOffer={canOffer}
            heading={heading}
            onStep={onStep}
          />
        </div>
      ) : null}
      {isPending ? <Skeleton className="h-40 rounded-lg" /> : null}
    </section>
  );
}
