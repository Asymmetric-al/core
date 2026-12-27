"use client";

import type { AgentConnection } from "@asym/api/admin/agents/answers";
import { Button } from "@asym/ui/components/shadcn/button";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useQuery } from "@tanstack/react-query";

import { runDetached } from "../../_lib/route-guards";

import { Problem } from "./agent-parts";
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

const disconnect = (connection: AgentConnection): Ending => ({
  title: `Disconnect ${connection.programHost}?`,
  description:
    "This ends its access to this agent now and for good. To use it again, connect it again in the program.",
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
  description:
    "This ends every connection of this program in your organization, for every agent and every person, now and for good.",
  action: "Disconnect everywhere",
  pending: "Disconnecting…",
  run: async () => {
    const { connections } = await endProgram(connection.clientId);

    return `${connection.programHost}: ${countOf(connections)} ended`;
  },
});

function ConnectionRow({
  connection,
  onEnd,
}: {
  connection: AgentConnection;
  onEnd: (ending: Ending, opener: HTMLElement) => void;
}) {
  const dates = useAgentDates();
  const { programHost, endedAt } = connection;
  const isLive = connection.endCause === null;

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
            type="button"
            variant="outline"
            size="sm"
            aria-label={`Disconnect ${programHost}`}
            onClick={(event) =>
              onEnd(disconnect(connection), event.currentTarget)
            }
          >
            Disconnect
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={`Disconnect everywhere: ${programHost}`}
            onClick={(event) =>
              onEnd(disconnectEverywhere(connection), event.currentTarget)
            }
          >
            Disconnect everywhere
          </Button>
        </div>
      ) : null}
    </li>
  );
}

export function AgentConnections({
  agentId,
  agentName,
  onEnd,
}: {
  agentId: string;
  agentName: string;
  onEnd: (ending: Ending, opener: HTMLElement) => void;
}) {
  const query = useQuery({
    queryKey: connectionsKey(agentId),
    queryFn: ({ signal }) => loadConnections(agentId, signal),
  });

  if (query.isPending) {
    return (
      <div role="status" aria-label={`Loading the programs of ${agentName}`}>
        <Skeleton className="h-16 w-full" />
      </div>
    );
  }

  const connections = query.data?.connections ?? [];

  return (
    <div className="flex flex-col gap-3">
      {query.isError ? (
        <Problem
          title="The programs didn’t load"
          message={query.error.message}
          action="Try again"
          onAction={() => runDetached(query.refetch())}
        />
      ) : null}
      {query.data && connections.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No program is connected to this agent.
        </p>
      ) : null}
      {connections.length > 0 ? (
        <ul aria-label={`Programs of ${agentName}`}>
          {connections.map((connection) => (
            <ConnectionRow
              key={connection.id}
              connection={connection}
              onEnd={onEnd}
            />
          ))}
        </ul>
      ) : null}
    </div>
  );
}
