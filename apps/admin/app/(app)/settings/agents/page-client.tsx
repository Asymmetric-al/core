"use client";

import type { Agent } from "@asym/api/admin/agents/answers";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { useMC } from "@asym/lib/mission-control/context";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button, ButtonLink } from "@asym/ui/components/shadcn/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@asym/ui/components/shadcn/collapsible";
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
  ItemFooter,
  ItemTitle,
} from "@asym/ui/components/shadcn/item";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { useRef, useState } from "react";
import type { ReactNode } from "react";

import { runDetached } from "../../_lib/route-guards";

import { AgentConnections } from "./agent-connections";
import { ConfirmEnding, Problem, RightsOf } from "./agent-parts";
import type { Ending } from "./agent-parts";
import { AgentRightsDialog } from "./agent-rights-dialog";
import { isPast, ownerText, stopText } from "./agent-text";
import {
  AGENTS_QUERY_KEY,
  loadAgents,
  stopAgent,
  stopAllAgents,
} from "./agents-api";
import { ProgramAddress } from "./program-address";
import { useAgentDates } from "./use-agent-dates";

const MOST_LIVE_AGENTS = 50;

const FIRST_PAGE: string | null = null;

type OnEnd = (ending: Ending, opener: HTMLElement) => void;

function Shell({
  actions,
  children,
}: {
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <PageShell
      title="Agents"
      description="Programs that work for one person here, with only the rights that person gave them."
      density="compact"
      actions={actions}
    >
      <div className="flex max-w-3xl flex-col gap-8">{children}</div>
    </PageShell>
  );
}

const agentCount = (count: number) =>
  count === 1 ? "1 agent" : `${count} agents`;

const stopOne = (agent: Agent): Ending => ({
  title: `Stop ${agent.name}?`,
  description:
    "It stops now and for good, and every program connected to it is disconnected. You can’t start it again, but you can make a new agent.",
  action: "Stop agent",
  pending: "Stopping…",
  run: async () => {
    const { changed } = await stopAgent(agent.id);

    return changed
      ? `${agent.name} stopped`
      : `${agent.name} was already stopped`;
  },
});

const stopEvery = (count: number): Ending => ({
  title: `Stop ${count === 1 ? "the one agent" : `all ${count} agents`}?`,
  description:
    "Every agent of your organization stops now and for good, also those of other people, and every program is disconnected. Nobody can start them again; each person can make new ones.",
  action: "Stop all agents",
  pending: "Stopping…",
  run: async () => {
    const { stopped } = await stopAllAgents();

    return `${agentCount(stopped)} stopped`;
  },
});

function AgentRow({
  agent,
  onChange,
  onEnd,
  onReadAgain,
}: {
  agent: Agent;
  onChange: (agent: Agent, opener: HTMLElement) => void;
  onEnd: OnEnd;
  onReadAgain: () => Promise<void>;
}) {
  const dates = useAgentDates();
  const programsButton = useRef<HTMLButtonElement>(null);
  const { expiresAt, stoppedAt } = agent;

  return (
    <Item variant="outline" render={<li aria-label={agent.name} />}>
      <ItemContent className="min-w-0 basis-64">
        <ItemTitle>
          <bdi className="wrap-anywhere">{agent.name}</bdi>
        </ItemTitle>
        <div className="flex flex-col gap-1 text-sm text-muted-foreground">
          <p>Works for {ownerText(agent)}.</p>
          <RightsOf agent={agent} />
          {agent.isActive && expiresAt !== null ? (
            <p>
              {isPast(expiresAt)
                ? `Its rights ended at ${dates.rightsEnd(expiresAt)}.`
                : `Until ${dates.rightsEnd(expiresAt)}.`}
            </p>
          ) : null}
          {agent.isActive ? null : (
            <p>
              {stopText(agent.stopCause)}
              {stoppedAt === null ? "" : `, ${dates.moment(stoppedAt)}`}.
            </p>
          )}
        </div>
      </ItemContent>
      {agent.isActive ? (
        <ItemActions className="flex-wrap self-start">
          {agent.isOwn ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-label={`Change rights of ${agent.name}`}
              onClick={(event) => onChange(agent, event.currentTarget)}
            >
              Change rights
            </Button>
          ) : null}
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label={`Stop ${agent.name}`}
            onClick={(event) => onEnd(stopOne(agent), event.currentTarget)}
          >
            Stop
          </Button>
        </ItemActions>
      ) : null}
      <ItemFooter>
        <Collapsible className="flex w-full flex-col items-start gap-2">
          <CollapsibleTrigger
            aria-label={`Programs of ${agent.name}`}
            render={
              <Button
                ref={programsButton}
                type="button"
                variant="ghost"
                size="sm"
              >
                Programs
                <ChevronDown data-icon="inline-end" aria-hidden="true" />
              </Button>
            }
          />
          <CollapsibleContent className="w-full">
            <AgentConnections
              agentId={agent.id}
              agentName={agent.name}
              onReadAgain={onReadAgain}
              programsButton={programsButton}
            />
          </CollapsibleContent>
        </Collapsible>
      </ItemFooter>
    </Item>
  );
}

function AgentsScreen() {
  const queryClient = useQueryClient();
  const [ending, setEnding] = useState<Ending | null>(null);

  const [editing, setEditing] = useState<{ agent: Agent | null } | null>(null);

  const opener = useRef<HTMLElement | null>(null);
  const live = useRef<HTMLHeadingElement>(null);

  const query = useInfiniteQuery({
    queryKey: [...AGENTS_QUERY_KEY, "list"],
    initialPageParam: FIRST_PAGE,
    queryFn: ({ pageParam, signal }) => loadAgents(pageParam, signal),
    getNextPageParam: (last) => last.next,
  });

  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: AGENTS_QUERY_KEY });

  const finalFocus = () =>
    opener.current?.isConnected ? opener.current : (live.current ?? true);

  const end: OnEnd = (next, from) => {
    opener.current = from;
    setEnding(next);
  };

  const pages = query.data?.pages ?? [];
  const [first] = pages;

  if (!first) {
    return (
      <Shell>
        {query.isError ? (
          <Problem
            title="The agents didn’t load"
            message={query.error.message}
            action="Try again"
            onAction={() => runDetached(query.refetch())}
          />
        ) : (
          <div
            role="status"
            aria-label="Loading the agents"
            className="flex flex-col gap-3"
          >
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-24 w-full" />
          </div>
        )}
      </Shell>
    );
  }

  const { canConnect, programAddress, rightsToGive } = first;
  const agents = pages.flatMap((page) => page.agents);
  const working = agents.filter(({ isActive }) => isActive);
  const stopped = agents.filter(({ isActive }) => !isActive);
  const isFull = working.length >= MOST_LIVE_AGENTS;

  const rows = (some: readonly Agent[]) =>
    some.map((agent) => (
      <AgentRow
        key={agent.id}
        agent={agent}
        onEnd={end}
        onReadAgain={refresh}
        onChange={(changed, from) => {
          opener.current = from;
          setEditing({ agent: changed });
        }}
      />
    ));

  return (
    <Shell
      actions={
        <div className="flex flex-wrap gap-2">
          {working.length > 0 ? (
            <Button
              type="button"
              variant="outline"
              onClick={(event) =>
                end(stopEvery(working.length), event.currentTarget)
              }
            >
              Stop all agents
            </Button>
          ) : null}
          {canConnect && !isFull ? (
            <Button
              type="button"
              onClick={(event) => {
                opener.current = event.currentTarget;
                setEditing({ agent: null });
              }}
            >
              New agent
            </Button>
          ) : null}
        </div>
      }
    >
      {query.isError ? (
        <Problem
          title="The agents weren’t read again"
          message={`${query.error.message} What you see below may be out of date.`}
          action="Try again"
          onAction={() => runDetached(query.refetch())}
        />
      ) : null}
      {programAddress ? (
        <ProgramAddress program={programAddress} />
      ) : (
        <Alert role="note">
          <AlertTitle>Connecting programs is switched off</AlertTitle>
          <AlertDescription>
            No program can connect or read anything through an agent now. You
            can still disconnect programs and stop agents.
          </AlertDescription>
        </Alert>
      )}
      {canConnect && isFull ? (
        <Alert role="note">
          <AlertTitle>
            Your organization has {MOST_LIVE_AGENTS} agents
          </AlertTitle>
          <AlertDescription>
            That is the most it can have. Stop one before you make a new one.
          </AlertDescription>
        </Alert>
      ) : null}
      <section className="flex flex-col gap-3" aria-labelledby="agents-working">
        <h2
          id="agents-working"
          ref={live}
          tabIndex={-1}
          className="text-base font-medium outline-none"
        >
          Working now
        </h2>
        {working.length > 0 ? (
          <ul className="flex flex-col gap-3">{rows(working)}</ul>
        ) : (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>
                {stopped.length > 0 ? "No agent works now" : "No agents yet"}
              </EmptyTitle>
              <EmptyDescription>
                With an agent, a program you use, such as an AI assistant, can
                read what you allow in Core. You choose what it can do and for
                how long, and you can stop it at any time.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
      </section>
      {stopped.length > 0 ? (
        <section
          className="flex flex-col gap-3"
          aria-labelledby="agents-stopped"
        >
          <h2 id="agents-stopped" className="text-base font-medium">
            Stopped
          </h2>
          <ul className="flex flex-col gap-3">{rows(stopped)}</ul>
        </section>
      ) : null}
      {query.hasNextPage ? (
        <div>
          <Button
            type="button"
            variant="outline"
            disabled={query.isFetchingNextPage}
            onClick={() => runDetached(query.fetchNextPage())}
          >
            {query.isFetchingNextPage ? "Loading more…" : "Show more"}
          </Button>
        </div>
      ) : null}
      <ConfirmEnding
        ending={ending}
        finalFocus={finalFocus}
        onClose={() => setEnding(null)}
        onSettled={refresh}
      />
      {editing ? (
        <AgentRightsDialog
          agent={editing.agent}
          lendable={rightsToGive}
          onClose={() => setEditing(null)}
          onReadAgain={refresh}
        />
      ) : null}
    </Shell>
  );
}

export default function AgentsPage() {
  const { capabilities } = useMC();

  if (!capabilities.includes("people.manage_members")) {
    return (
      <Shell>
        <Alert role="note">
          <AlertTitle>Only an administrator can manage agents</AlertTitle>
          <AlertDescription>
            <p>Ask an administrator of your organization.</p>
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

  return <AgentsScreen />;
}
