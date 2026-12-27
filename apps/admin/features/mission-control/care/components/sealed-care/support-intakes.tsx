"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { DataGridRefreshNotice } from "@asym/ui/components/data-grid-panel";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import {
  Button,
  ButtonLink,
  buttonVariants,
} from "@asym/ui/components/shadcn/button";
import { ArrowDown, AlertCircle } from "lucide-react";
import { useState } from "react";

import { useSealedCareIntakes } from "../../hooks/use-care";
import { CaseCard } from "./case-card";
import { IntakeItem } from "./intake-item";

type IntakeQuery = ReturnType<typeof useSealedCareIntakes>;

function IntakeList({
  query,
  empty,
  more,
}: {
  query: IntakeQuery;
  empty: string;
  more: string;
}) {
  const items = query.data?.pages.flatMap((page) => page.items) ?? [];

  if (items.length === 0 && query.isRefetchError) {
    return null;
  }

  return (
    <div className="flex flex-col items-start gap-3">
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{empty}</p>
      ) : (
        <ul className="flex w-full flex-col gap-2">
          {items.map((intake) => (
            <IntakeItem key={intake.id} intake={intake} />
          ))}
        </ul>
      )}
      {query.isFetchNextPageError ? (
        <p role="alert" className="text-sm">
          Couldn’t load more. Try again.
        </p>
      ) : null}
      {query.hasNextPage ? (
        <Button
          variant="outline"
          size="sm"
          disabled={query.isFetching || query.isRefetchError}
          focusableWhenDisabled
          onClick={() => {
            query.fetchNextPage().catch(globalThis.reportError);
          }}
        >
          {query.isFetchingNextPage ? "Loading…" : more}
        </Button>
      ) : null}
    </div>
  );
}

function LoadFailure({ query }: { query: IntakeQuery }) {
  return (
    <Alert variant="destructive">
      <AlertTitle>Couldn’t load the conversations from Support</AlertTitle>
      <AlertDescription>
        <p>There may be some for you to read.</p>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            query.refetch().catch(globalThis.reportError);
          }}
        >
          Try again
        </Button>
      </AlertDescription>
    </Alert>
  );
}

function IntakeRefreshNotice({
  query,
  closed = false,
}: {
  query: IntakeQuery;
  closed?: boolean;
}) {
  if (!query.isRefetchError) {
    return null;
  }

  return (
    <DataGridRefreshNotice
      className="px-0"
      error={{
        title: closed
          ? "Couldn’t refresh closed conversations"
          : "Couldn’t refresh conversations from Support",
        message: closed
          ? "The list of closed conversations may be out of date."
          : "This list may be out of date. Check again to see what’s waiting for you.",
        retryLabel: closed ? "Retry closed list" : "Retry",
        onRetry: () => {
          query.refetch({ cancelRefetch: false }).catch(globalThis.reportError);
        },
      }}
    />
  );
}

function ClosedIntakes() {
  const query = useSealedCareIntakes(true);

  if (query.isPending) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Loading closed conversations…
      </p>
    );
  }

  return query.data ? (
    <>
      <IntakeList
        query={query}
        empty="No conversation is closed."
        more="Load more closed conversations"
      />
      <IntakeRefreshNotice query={query} closed />
    </>
  ) : (
    <LoadFailure query={query} />
  );
}

function NobodyReceives({ waiting }: { waiting: number }) {
  return (
    <Alert variant="warning" role="note">
      <AlertTitle>Conversations wait for a receiving carer</AlertTitle>
      <AlertDescription>
        <p>
          {waiting === 1
            ? "Support sealed 1 conversation, and nobody can open it now."
            : `Support sealed ${waiting} conversations, and nobody can open them now.`}{" "}
          They stay sealed until you choose somebody with Member Care access.
        </p>
        <ButtonLink
          variant="outline"
          size="sm"
          render={<Link href="/care/settings" />}
        >
          Choose who receives them
        </ButtonLink>
      </AlertDescription>
    </Alert>
  );
}

function hasIntakeSection(query: IntakeQuery) {
  const first = query.data?.pages[0];

  if (!first || query.isRefetchError) {
    return query.isError;
  }

  return (
    first.receives || first.items.length > 0 || first.waiting_for_receiver > 0
  );
}

function IntakeStatus({ query }: { query: IntakeQuery }) {
  const first = query.data?.pages[0];

  if (!first || query.isRefetchError || first.waiting_for_receiver > 0) {
    const status = first
      ? "Choose a receiving carer"
      : "Couldn’t load conversations";

    return (
      <>
        <AlertCircle aria-hidden="true" />
        <span className="sr-only">
          {query.isRefetchError ? "Couldn’t refresh conversations" : status}
        </span>
      </>
    );
  }

  if (first.items.length === 0) {
    return <ArrowDown aria-hidden="true" />;
  }

  return (
    <>
      {first.items.length}
      {first.has_more ? "+" : null}
      <span className="sr-only">
        {first.items.length === 1 && !first.has_more
          ? " open conversation"
          : " open conversations"}
      </span>
    </>
  );
}

export function SupportIntakeShortcut({ query }: { query: IntakeQuery }) {
  const visible = hasIntakeSection(query);

  return (
    <a
      href="#care-support"
      className={buttonVariants({
        variant: "outline",
        size: "sm",
        className: visible ? undefined : "invisible",
      })}
      aria-hidden={!visible}
      tabIndex={visible ? undefined : -1}
    >
      From Support
      <span className="inline-flex w-7 justify-center tabular-nums">
        {visible ? <IntakeStatus query={query} /> : null}
      </span>
    </a>
  );
}

function IntakeOverview({
  first,
  query,
}: {
  first: NonNullable<IntakeQuery["data"]>["pages"][number];
  query: IntakeQuery;
}) {
  const [closedShown, setClosedShown] = useState(false);
  const listed = first.receives || first.items.length > 0;

  return (
    <>
      {!query.isRefetchError && first.waiting_for_receiver > 0 ? (
        <NobodyReceives waiting={first.waiting_for_receiver} />
      ) : null}
      {listed ? (
        <CaseCard
          title="Conversations from Support"
          description={
            first.receives
              ? "Support sealed these for Member Care. Only the people who receive them can open them, and each opening is on record."
              : "A new reply came for a sealed case you are on."
          }
        >
          <div className="flex flex-col gap-4">
            <IntakeList
              query={query}
              empty="Nothing is waiting."
              more="Load more conversations"
            />
            {first.receives && closedShown ? <ClosedIntakes /> : null}
            {first.receives ? (
              <div>
                <Button
                  variant="ghost"
                  size="sm"
                  className="-ms-3"
                  aria-expanded={closedShown}
                  onClick={() => setClosedShown((shown) => !shown)}
                >
                  {closedShown
                    ? "Hide closed conversations"
                    : "Show closed conversations"}
                </Button>
              </div>
            ) : null}
          </div>
        </CaseCard>
      ) : null}
      <IntakeRefreshNotice query={query} />
    </>
  );
}

export function SupportIntakes({ query }: { query: IntakeQuery }) {
  const first = query.data?.pages[0];

  if (!hasIntakeSection(query)) {
    return null;
  }

  return (
    <div
      id="care-support"
      tabIndex={-1}
      className="flex scroll-mt-20 flex-col gap-6"
    >
      {first ? (
        <IntakeOverview first={first} query={query} />
      ) : (
        <LoadFailure query={query} />
      )}
    </div>
  );
}
