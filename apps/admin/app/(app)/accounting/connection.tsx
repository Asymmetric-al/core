"use client";

import type { BookChanges } from "@asym/api/admin/accounting/book-changes-answer";
import { CONNECTION_REFUSED } from "@asym/api/admin/accounting/connection-answer";
import type {
  AccountingConnection,
  ConnectionProvider,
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
import { moveWords, plannedIn } from "./book-changes-words";
import { NOT_ALLOWED } from "./books-words";
import type { BooksInAsym } from "./books-words";
import { ChangeOfBooks } from "./change-of-books";
import { CONNECTION_QUERY_KEY, loadConnection } from "./connection-api";
import type { ConfirmConnection, ConnectReturn } from "./connection-api";
import { Problem, ReturnNotice } from "./connection-problem";
import { CompanyDetails, CompanyReview, reviewOf } from "./connection-review";
import {
  EITHER_HOW,
  EITHER_PROVIDER,
  NOT_LOADED,
  PROVIDERS,
  PROVIDER_WORDS,
  mayHaveArrived,
  resultWords,
} from "./connection-words";
import { Moment } from "./moment";
import { useBeginConnection, useConfirmConnection } from "./use-connection";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";

function beginWords(
  error: Error,
  provider: ConnectionProvider,
  canRetry: boolean,
) {
  if (isNotAllowed(error)) {
    return NOT_ALLOWED;
  }

  return isUnknownOutcome(error) && !canRetry
    ? `${PROVIDER_WORDS[provider].place} didn’t open. Nothing was connected.`
    : error.message;
}

function confirmWords(
  error: Error | null,
  asked: ConfirmConnection | undefined,
  answer: AccountingConnection,
  blockedBy: BooksInAsym | null,
  changes: BookChanges | undefined,
) {
  if (!error || !asked) {
    return null;
  }

  if (asked.move) {
    return moveWords(
      error,
      asked,
      plannedIn(changes),
      reviewOf(answer)?.attemptId === asked.attemptId,
    );
  }

  const { connection, canConnect } = answer;

  const title = "The connection wasn’t made";

  if (!isUnknownOutcome(error)) {
    return {
      title,
      description: isNotAllowed(error) ? NOT_ALLOWED : error.message,
    };
  }

  if (!connection && (blockedBy || !canConnect)) {
    return {
      title,
      description: blockedBy
        ? CONNECTION_REFUSED[blockedBy]
        : "The answer was lost, but this page checked again.",
    };
  }

  if (!connection) {
    return { title: "Connection not confirmed", description: error.message };
  }

  const { company } = PROVIDER_WORDS[connection.provider];

  return connection.attemptId === asked.attemptId &&
    connection.companyIdEnding === asked.company.companyIdEnding
    ? null
    : {
        title: "Another one is connected",
        description: `The ${company} below was connected in the meantime. The one you checked wasn’t connected.`,
      };
}

const isAnswered = (
  { status, error, variables }: ReturnType<typeof useConfirmConnection>,
  attemptId: string | undefined,
  outdated: boolean,
) =>
  variables?.attemptId === attemptId &&
  (status === "success" ||
    (status === "error" &&
      !isUnknownOutcome(error) &&
      (outdated || !variables?.move)));

function ConnectedUnseen({ provider }: { provider: ConnectionProvider }) {
  const { company } = PROVIDER_WORDS[provider];

  return (
    <Alert role="status">
      <CircleCheck aria-hidden="true" />
      <AlertTitle>The connection was made</AlertTitle>
      <AlertDescription>
        This page couldn’t refresh, so it doesn’t show the {company} yet.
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
  changes,
  heading,
  choiceHeading,
  moveHeading,
  onStep,
}: {
  answer: AccountingConnection;
  confirm: ReturnType<typeof useConfirmConnection>;
  result: ConnectReturn | null;
  canManage: boolean;
  blockedBy: BooksInAsym | null;
  changes: BookChanges | undefined;
  heading: RefObject<HTMLHeadingElement | null>;
  choiceHeading: RefObject<HTMLHeadingElement | null>;
  moveHeading: RefObject<HTMLHeadingElement | null>;
  onStep: () => void;
}) {
  const begin = useBeginConnection(heading);
  const { connection, legalEntityId, legalEntityName } = answer;
  const returned = result ? resultWords(result, answer, blockedBy) : null;
  const leaving = begin.isPending || begin.isSuccess;
  const problemsId = useId();

  const unconfirmed = confirmWords(
    confirm.error,
    confirm.variables,
    answer,
    blockedBy,
    changes,
  );

  const hasProblem = [returned, begin.error, unconfirmed].some(Boolean);
  const describedBy = hasProblem ? problemsId : undefined;

  const start = (provider: ConnectionProvider) => {
    onStep();
    confirm.reset();
    begin.mutate({
      legalEntityId,
      provider,
      replacesSequence: connection
        ? (changes?.currentSequence ?? undefined)
        : undefined,
    });
  };

  const problems = hasProblem ? (
    <div id={problemsId} className="flex flex-col gap-4">
      {returned ? (
        <Problem title={returned.title}>{returned.description}</Problem>
      ) : null}
      {begin.isError ? (
        <Problem title="The sign-in didn’t start">
          {beginWords(
            begin.error,
            begin.variables.provider,
            answer.canConnect && !blockedBy,
          )}
        </Problem>
      ) : null}
      {unconfirmed ? (
        <Problem title={unconfirmed.title}>{unconfirmed.description}</Problem>
      ) : null}
    </div>
  ) : null;

  const review = reviewOf(answer);

  const startButton = (provider: ConnectionProvider, words: string) => (
    <Button
      key={provider}
      variant={review || answer.providers.length > 1 ? "outline" : "default"}
      onClick={() => start(provider)}
      aria-describedby={describedBy}
      disabled={confirm.isPending || leaving}
      focusableWhenDisabled
    >
      {leaving && begin.variables?.provider === provider
        ? `Opening ${PROVIDER_WORDS[provider].place}…`
        : words}
    </Button>
  );

  const startButtons = (
    <div className="flex flex-wrap gap-2">
      {answer.providers.map((name) =>
        startButton(name, `Sign in to ${PROVIDER_WORDS[name].place}`),
      )}
    </div>
  );

  const companyReview = review ? (
    <CompanyReview
      key={review.attemptId}
      review={review}
      replaced={
        connection && changes ? { name: connection.companyName, changes } : null
      }
      legalEntityName={legalEntityName}
      canManage={canManage}
      connecting={confirm.isPending}
      leaving={leaving}
      describedBy={describedBy}
      heading={choiceHeading}
      onConnect={(company, move) => {
        onStep();
        begin.reset();
        confirm.mutate({
          legalEntityId,
          provider: review.provider,
          attemptId: review.attemptId,
          company,
          move,
        });
      }}
    >
      {startButton(review.provider, PROVIDER_WORDS[review.provider].startAgain)}
      {answer.providers
        .filter((name) => name !== review.provider)
        .map((name) =>
          startButton(name, `Use ${PROVIDER_WORDS[name].place} instead`),
        )}
    </CompanyReview>
  ) : null;

  if (connection) {
    return (
      <>
        {changes ? null : problems}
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
            accounts of this {PROVIDER_WORDS[connection.provider].company} to
            your gifts, and Asym can’t do that yet. Until then, keep your books
            the way you do today.
          </p>
        </div>
        {changes ? (
          <ChangeOfBooks
            heading={moveHeading}
            problems={problems}
            changes={changes}
            saved={confirm.isSuccess && confirm.variables.move !== undefined}
            canConnect={answer.canConnect}
            canManage={canManage}
            reviewing={review !== null}
          >
            {companyReview ?? startButtons}
          </ChangeOfBooks>
        ) : null}
      </>
    );
  }

  if (confirm.isSuccess) {
    return <ConnectedUnseen provider={confirm.variables.provider} />;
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

  if (companyReview) {
    return (
      <>
        {problems}
        {companyReview}
      </>
    );
  }

  const [only, ...more] = answer.providers;

  return (
    <>
      {problems}
      <p className="text-sm">
        {only && more.length === 0 ? PROVIDER_WORDS[only].how : EITHER_HOW}
      </p>
      {canManage ? (
        startButtons
      ) : (
        <p className="text-sm text-muted-foreground">
          Finance staff and administrators of this organization can connect it.
        </p>
      )}
    </>
  );
}

function badgeWords(
  { connection, candidate, choice, canConnect }: AccountingConnection,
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

  return candidate || choice ? "Waiting for your check" : "Not connected";
}

function titleOf({
  connection,
  candidate,
  choice,
  providers,
}: Pick<AccountingConnection, "providers"> & Partial<AccountingConnection>) {
  const known = connection ?? candidate ?? choice;
  const [only, ...more] = known ? [known.provider] : providers;

  return only && more.length === 0 ? PROVIDERS[only] : EITHER_PROVIDER;
}

export function ConnectionSection({
  canManage,
  blockedBy,
  changes,
  changesPending,
  result,
  onStep,
}: {
  canManage: boolean;
  blockedBy: BooksInAsym | null;
  changes: BookChanges | undefined;
  changesPending: boolean;
  result: ConnectReturn | null;
  onStep: () => void;
}) {
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const choiceHeading = useRef<HTMLHeadingElement>(null);
  const moveHeading = useRef<HTMLHeadingElement>(null);
  const returned = useRef(result);

  const answer = useQuery({
    queryKey: CONNECTION_QUERY_KEY,
    queryFn: ({ signal }) => loadConnection(signal),
    retry: false,
  });

  const confirm = useConfirmConnection(heading, moveHeading);
  const { data, isPending } = answer;
  const settled = !isPending && !changesPending;

  useEffect(() => {
    if (returned.current && settled) {
      const choice = mayHaveArrived(returned.current.result)
        ? (choiceHeading.current ?? moveHeading.current)
        : null;

      returned.current = null;
      (choice ?? heading.current)?.focus();
    }
  }, [settled]);

  if (data && data.state !== "found") {
    return result ? <ReturnNotice result={result} /> : null;
  }

  const unloaded =
    result && answer.isError && !data
      ? resultWords(result, NOT_LOADED, blockedBy)
      : null;

  const read = data?.connection;

  const shown =
    read &&
    isAnswered(
      confirm,
      (read.candidate ?? read.choice)?.attemptId,
      answer.isError,
    )
      ? { ...read, candidate: null, choice: null }
      : read;

  const justDone =
    shown &&
    confirm.variables &&
    !confirm.isPending &&
    !confirmWords(confirm.error, confirm.variables, shown, blockedBy, changes);

  const justConnected =
    justDone && !confirm.variables?.move ? shown.connection : null;

  const name = titleOf(shown ?? { providers: result ? [result.provider] : [] });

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
            {name}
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
          For a legal entity that keeps its books in {name}.
        </p>
      </div>
      <p role="status" className="sr-only">
        {justConnected
          ? `The ${PROVIDER_WORDS[justConnected.provider].company} was connected.`
          : null}
        {justDone && confirm.variables?.move ? "The change is planned." : null}
      </p>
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
            changes={changes}
            heading={heading}
            choiceHeading={choiceHeading}
            moveHeading={moveHeading}
            onStep={onStep}
          />
        </div>
      ) : null}
      {isPending ? <Skeleton className="h-40 rounded-lg" /> : null}
    </section>
  );
}
