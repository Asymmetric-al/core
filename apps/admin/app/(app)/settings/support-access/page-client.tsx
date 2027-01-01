"use client";

import type {
  SupportResource,
  SupportVisit,
} from "@asym/api/admin/operator-support/contract";
import { useLocaleFormat } from "@asym/lib/hooks/use-locale-format";
import { useMC } from "@asym/lib/mission-control/context";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Empty,
  EmptyDescription,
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
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { notFound } from "next/navigation";
import { useId, useRef, useState } from "react";
import type { ReactNode } from "react";

import { runDetached } from "../../_lib/route-guards";
import { ConfirmEnding, Problem } from "../agents/agent-parts";
import type { Ending } from "../agents/agent-parts";

import {
  SCOPE_WORDS,
  SUPPORT_ACCESS_QUERY_KEY,
  endSupportAccess,
  loadSupportAccess,
  nextReadIn,
  operatorName,
} from "./support-access-api";

const ENDED_WORDS = {
  ended: "Ended early",
  expired: "Ran out",
  withdrawn: "Stopped",
} as const;

function useMoment() {
  const { formatDateTime } = useLocaleFormat();

  return (at: string) =>
    formatDateTime(at, { dateStyle: "medium", timeStyle: "short" });
}

function Shell({ children }: { children: ReactNode }) {
  return (
    <PageShell
      title="Asym support access"
      description="When someone from Asym can look into your organization to help, why, and until when."
      density="compact"
    >
      <div className="flex max-w-3xl flex-col gap-8">{children}</div>
    </PageShell>
  );
}

function Fact({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap gap-x-2">
      <dt>{term}</dt>
      <dd className="min-w-0 wrap-anywhere text-foreground">{children}</dd>
    </div>
  );
}

function VisitRow({
  visit,
  onEnd,
}: {
  visit: SupportVisit;
  onEnd: (visit: SupportVisit, opener: HTMLElement) => void;
}) {
  const moment = useMoment();
  const nameId = useId();
  const name = operatorName(visit);

  return (
    <Item variant="outline" render={<li aria-labelledby={nameId} />}>
      <ItemContent className="min-w-0 basis-64">
        <ItemTitle>
          <bdi id={nameId} className="wrap-anywhere">
            {name}
          </bdi>
          {visit.state === "open" ? (
            <Badge variant="secondary">Open now</Badge>
          ) : null}
        </ItemTitle>
        <dl className="flex flex-col gap-1 text-sm text-muted-foreground">
          <Fact term="Reason">{visit.reason}</Fact>
          <Fact term="Opened">{moment(visit.openedAt)}</Fact>
          {visit.state === "open" ? (
            <Fact term="Ends by itself">{moment(visit.expiresAt)}</Fact>
          ) : (
            <Fact term={ENDED_WORDS[visit.state]}>
              {visit.state === "withdrawn"
                ? "This person is no longer an Asym operator"
                : moment(visit.endedAt ?? visit.expiresAt)}
            </Fact>
          )}
        </dl>
      </ItemContent>
      {visit.state === "open" ? (
        <ItemActions className="self-start">
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label={`End access of ${name}`}
            onClick={(event) => onEnd(visit, event.currentTarget)}
          >
            End access
          </Button>
        </ItemActions>
      ) : null}
    </Item>
  );
}

function Scope({ scope }: { scope: readonly SupportResource[] }) {
  const headingId = useId();

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <h2 id={headingId} className="text-base font-medium">
        What they can see
      </h2>
      <p className="text-sm text-muted-foreground">
        Someone with access can read only what is listed here. They can’t change
        anything. They don’t see donors, missionaries, notes, care records or
        support conversations.
      </p>
      <ul className="flex list-disc flex-col gap-1 ps-5 text-sm">
        {scope.map((resource) => (
          <li key={resource}>{SCOPE_WORDS[resource]}</li>
        ))}
      </ul>
    </section>
  );
}

const endVisit = (visit: SupportVisit): Ending => ({
  title: `End the access of ${operatorName(visit)}?`,
  description:
    "It ends now, and they can’t read anything more with it. If they still need to help you, they have to open a new one with a reason, and you will see it here.",
  action: "End access",
  pending: "Ending…",
  run: async () => {
    const { outcome } = await endSupportAccess(visit.grantId);

    return outcome === "ended" ? "Access ended" : "Access had already ended";
  },
});

function SupportAccessScreen() {
  const queryClient = useQueryClient();
  const [ending, setEnding] = useState<Ending | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const openNow = useRef<HTMLHeadingElement>(null);
  const openId = useId();
  const earlierId = useId();

  const query = useQuery({
    queryKey: SUPPORT_ACCESS_QUERY_KEY,
    queryFn: ({ signal }) => loadSupportAccess(signal),
    refetchInterval: ({ state }) => nextReadIn(state.data?.visits),
  });

  const readAgain = () => runDetached(query.refetch());

  if (!query.data) {
    return (
      <Shell>
        {query.isError ? (
          <Problem
            title="Support access didn’t load"
            message={query.error.message}
            action="Try again"
            onAction={readAgain}
          />
        ) : (
          <div
            role="status"
            aria-label="Loading support access"
            className="flex flex-col gap-3"
          >
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-24 w-full" />
          </div>
        )}
      </Shell>
    );
  }

  const { scope, visits } = query.data;
  const open = visits.filter(({ state }) => state === "open");
  const earlier = visits.filter(({ state }) => state !== "open");

  const rows = (some: readonly SupportVisit[]) => (
    <ul className="flex flex-col gap-3">
      {some.map((visit) => (
        <VisitRow
          key={visit.grantId}
          visit={visit}
          onEnd={(chosen, from) => {
            opener.current = from;
            setEnding(endVisit(chosen));
          }}
        />
      ))}
    </ul>
  );

  return (
    <Shell>
      {query.isError ? (
        <Problem
          title="Support access wasn’t read again"
          message={`${query.error.message} What you see below may be out of date.`}
          action="Try again"
          onAction={readAgain}
        />
      ) : null}
      <section aria-labelledby={openId} className="flex flex-col gap-3">
        <h2
          id={openId}
          ref={openNow}
          tabIndex={-1}
          className="text-base font-medium outline-none"
        >
          Open now
        </h2>
        {open.length > 0 ? (
          rows(open)
        ) : (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>Nobody from Asym has access now</EmptyTitle>
              <EmptyDescription>
                When someone opens access to help you, they have to give a
                reason. It ends by itself after an hour at most.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
      </section>
      <Scope scope={scope} />
      {earlier.length > 0 ? (
        <section aria-labelledby={earlierId} className="flex flex-col gap-3">
          <h2 id={earlierId} className="text-base font-medium">
            Earlier
          </h2>
          {rows(earlier)}
        </section>
      ) : null}
      <ConfirmEnding
        ending={ending}
        onClose={() => setEnding(null)}
        onSettled={() =>
          queryClient.invalidateQueries({ queryKey: SUPPORT_ACCESS_QUERY_KEY })
        }
        finalFocus={() =>
          opener.current?.isConnected
            ? opener.current
            : (openNow.current ?? true)
        }
      />
    </Shell>
  );
}

export default function SupportAccessPage() {
  const { capabilities } = useMC();

  if (!capabilities.includes("people.manage_members")) {
    notFound();
  }

  return <SupportAccessScreen />;
}
