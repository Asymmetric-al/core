"use client";

import type { AgentConnection } from "@asym/api/admin/agents/answers";
import { useListLoadOptions } from "@asym/database/load-failure";
import { Button } from "@asym/ui/components/shadcn/button";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import type { RefObject } from "react";

import { runDetached } from "../../_lib/route-guards";

import { ConfirmEnding, Problem } from "./agent-parts";
import type { Ending } from "./agent-parts";
import { endText, rightWords } from "./agent-text";
import {
  connectionsKey,
  endConnection,
  endProgram,
  loadConnections,
} from "./agents-api";
import { useAgentDates } from "./use-agent-dates";

export const PROGRAM_NAME_LABEL =
  "The name it gives itself, which Core can’t check";

export function ProgramName({ name }: { name: string }) {
  return <bdi className="block overflow-hidden wrap-anywhere">{name}</bdi>;
}

export const hasWebAddress = ({ clientId }: { clientId: string }) =>
  URL.canParse(clientId);

export const COMMAND_LINE =
  "Core’s own command line. It has no web address, so Core can’t check that it is the real one.";

const KEEPS_WHAT_IT_READ = "It may still have what it already read.";

const disconnect = (connection: AgentConnection): Ending => ({
  title: `Disconnect ${connection.programHost}?`,
  description: `This ends this connection now and for good. This program can’t read anything new through this connection after this. ${KEEPS_WHAT_IT_READ} To end all its connections, use Disconnect everywhere. To use it again, connect it again in the program.`,
  action: "Disconnect",
  pending: "Disconnecting…",
  run: async () => {
    const { changed } = await endConnection(connection.id);

    return changed
      ? `${connection.programHost} disconnected`
      : `${connection.programHost} was already disconnected`;
  },
});

const countOf = (connections: number) =>
  connections === 1 ? "1 connection" : `${connections} connections`;

const disconnectEverywhere = (connection: AgentConnection): Ending => ({
  title: `Disconnect ${connection.programHost} everywhere?`,
  description: `This ends every connection of this program in your organization, for every agent and every person, now and for good. This program can’t read anything new after this, unless someone connects it again. ${KEEPS_WHAT_IT_READ}`,
  action: "Disconnect everywhere",
  pending: "Disconnecting…",
  run: async () => {
    const { connections } = await endProgram(connection.clientId);

    return `${connection.programHost}: ${countOf(connections)} ended`;
  },
});

interface ConnectionControls {
  onReadAgain: () => Promise<void>;
  programsButton: RefObject<HTMLButtonElement | null>;
}

function ConnectionRow({
  connection,
  onReadAgain,
  programsButton,
}: ConnectionControls & { connection: AgentConnection }) {
  const dates = useAgentDates();
  const { programHost, endedAt } = connection;
  const isLive = connection.endCause === null;

  const [question, setQuestion] = useState<"one" | "everywhere" | null>(null);
  const disconnectButton = useRef<HTMLButtonElement>(null);
  const everywhereButton = useRef<HTMLButtonElement>(null);
  const opener = question === "one" ? disconnectButton : everywhereButton;

  return (
    <li className="flex flex-col gap-2 border-t py-3 first:border-t-0">
      <div className="flex flex-col gap-1 text-sm">
        <p className="font-medium wrap-anywhere">{programHost}</p>
        {hasWebAddress(connection) ? (
          <>
            <p className="text-muted-foreground">
              {PROGRAM_NAME_LABEL}:
              <ProgramName name={connection.programName} />
            </p>
            <p className="text-xs text-muted-foreground wrap-anywhere">
              {connection.clientId}
            </p>
          </>
        ) : (
          <p className="text-muted-foreground">{COMMAND_LINE}</p>
        )}
        <p>
          {connection.capabilities
            .map((capability) => rightWords(capability).label)
            .join(", ")}{" "}
          · {connection.legalEntityName}
        </p>
        <p className="text-muted-foreground">
          Connected {dates.moment(connection.connectedAt)}
          {connection.allowedBy === null ? null : ` by ${connection.allowedBy}`}
          {connection.refreshedAt === null
            ? null
            : `, last renewed ${dates.moment(connection.refreshedAt)}`}
          .
        </p>
        <p className="text-muted-foreground">
          {isLive
            ? `It ends ${dates.moment(connection.expiresAt)} at the latest.`
            : `${endText(connection)}${endedAt === null ? "" : `, ${dates.moment(endedAt)}`}.`}
        </p>
      </div>
      {isLive ? (
        <div className="flex flex-wrap gap-2">
          <Button
            ref={disconnectButton}
            type="button"
            variant="outline"
            size="sm"
            aria-label={`Disconnect ${programHost}`}
            onClick={() => setQuestion("one")}
          >
            Disconnect
          </Button>
          <Button
            ref={everywhereButton}
            type="button"
            variant="ghost"
            size="sm"
            aria-label={`Disconnect everywhere: ${programHost}`}
            onClick={() => setQuestion("everywhere")}
          >
            Disconnect everywhere
          </Button>
          {question ? (
            <ConfirmEnding
              ending={
                question === "one"
                  ? disconnect(connection)
                  : disconnectEverywhere(connection)
              }
              finalFocus={() =>
                opener.current ?? programsButton.current ?? true
              }
              onClose={() => setQuestion(null)}
              onSettled={onReadAgain}
            />
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

export function AgentConnections({
  agentId,
  agentName,
  onReadAgain,
  programsButton,
}: ConnectionControls & { agentId: string; agentName: string }) {
  const queryKey = connectionsKey(agentId);

  const query = useQuery({
    ...useListLoadOptions(queryKey, 0),
    queryKey,
    queryFn: ({ signal }) => loadConnections(agentId, signal),
  });

  if (query.isPending) {
    return (
      <div role="status" aria-label={`Loading the programs of ${agentName}`}>
        <Skeleton className="h-16 w-full" />
      </div>
    );
  }

  if (query.isError) {
    return (
      <Problem
        title="The programs didn’t load"
        message={query.error.message}
        action="Try again"
        onAction={() => runDetached(query.refetch())}
      />
    );
  }

  const { connections, hasMore } = query.data;

  if (connections.length === 0 && !hasMore) {
    return (
      <p className="text-sm text-muted-foreground">
        No program is connected to this agent.
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {hasMore ? (
        <p role="note" className="text-sm text-muted-foreground">
          Showing {countOf(connections.length)}, with active ones first. Some
          connections that ended in the last 90 days aren’t shown.
        </p>
      ) : null}
      <ul aria-label={`Programs of ${agentName}`}>
        {connections.map((connection) => (
          <ConnectionRow
            key={connection.id}
            connection={connection}
            onReadAgain={onReadAgain}
            programsButton={programsButton}
          />
        ))}
      </ul>
    </div>
  );
}
