"use client";

import type { ConnectionRequest } from "@asym/api/admin/agents/answers";
import { loadDocument } from "@asym/database/document-reload";
import { useMC } from "@asym/lib/mission-control/context";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { useId, useState } from "react";
import type { ReactNode } from "react";
import { z } from "zod";

import { runDetached } from "../../../_lib/route-guards";

import { Problem } from "../agent-parts";
import { AGENTS_QUERY_KEY, loadAgents, startConnection } from "../agents-api";
import { Consent } from "./consent";

const REQUEST_FIELD = "core_request";

const START_AGAIN = "Go back to the program and start again there.";

function Shell({ children }: { children: ReactNode }) {
  return (
    <PageShell title="Connect a program" density="compact">
      <div className="flex max-w-2xl flex-col gap-8">{children}</div>
    </PageShell>
  );
}

const takeFocus = (note: HTMLDivElement | null) => note?.focus();

function Note({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Alert role="note">
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );
}

function Outcome({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();

  return (
    <Alert
      ref={takeFocus}
      role="group"
      tabIndex={-1}
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-text`}
    >
      <AlertTitle id={`${id}-title`}>{title}</AlertTitle>
      <AlertDescription id={`${id}-text`}>{children}</AlertDescription>
    </Alert>
  );
}

export function ConnectLoading() {
  return (
    <Shell>
      <div
        role="status"
        aria-label="Checking who the program is"
        className="flex flex-col gap-3"
      >
        <Skeleton className="h-8 w-60" />
        <Skeleton className="h-32 w-full" />
        <Skeleton className="h-32 w-full" />
      </div>
    </Shell>
  );
}

export type Decided =
  | { readonly kind: "allowed"; readonly location: string }
  | { readonly kind: "refused"; readonly location: string | null };

type Leave = (address: string) => void;

function DecidedNote({
  decided: { kind, location },
  leave,
}: {
  decided: Decided;
  leave: Leave;
}) {
  return (
    <Outcome title={kind === "allowed" ? "Allowed" : "Refused"}>
      <p>
        {kind === "allowed"
          ? "The program finishes the connection now. If this page stays open, go back to it yourself within a minute."
          : "The program got no access. You can close this page."}
      </p>
      {location === null ? null : (
        <div className="pt-2">
          <Button
            type="button"
            variant="outline"
            onClick={() => leave(location)}
          >
            Go back to the program
          </Button>
        </div>
      )}
    </Outcome>
  );
}

function Asked({
  requestId,
  query,
  leave,
}: {
  requestId: string;
  query: string;
  leave: Leave;
}) {
  const [decided, setDecided] = useState<Decided | null>(null);

  const request = useQuery<ConnectionRequest>({
    queryKey: [...AGENTS_QUERY_KEY, "request", requestId, query],
    queryFn: () => startConnection(requestId, query),
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });

  const agents = useQuery({
    queryKey: [...AGENTS_QUERY_KEY, "own"],
    queryFn: ({ signal }) => loadAgents(null, signal),
    refetchOnWindowFocus: "always",
  });

  const readAgain = async () => {
    await Promise.all([request.refetch(), agents.refetch()]);
  };

  if (decided) {
    return (
      <Shell>
        <DecidedNote decided={decided} leave={leave} />
      </Shell>
    );
  }

  const failed = request.error ?? (agents.data ? null : agents.error);

  const readProblem = failed ? (
    <Problem
      title="The program can’t be connected now"
      message={failed.message}
      action="Try again"
      onAction={() => runDetached(readAgain())}
    />
  ) : null;

  if (!request.data || !agents.data) {
    return readProblem ? <Shell>{readProblem}</Shell> : <ConnectLoading />;
  }

  if (!request.data.isOpen) {
    return (
      <Shell>
        <Outcome title="This request is over">
          It was answered already, or more than 15 minutes passed. {START_AGAIN}
        </Outcome>
      </Shell>
    );
  }

  return (
    <Shell>
      <Consent
        request={request.data}
        readProblem={readProblem}
        agents={agents.data.agents.filter(
          ({ isActive, isOwn }) => isActive && isOwn,
        )}
        rightsToGive={agents.data.rightsToGive}
        onReadAgain={readAgain}
        onDecided={(next) => {
          setDecided(next);

          if (next.location !== null) {
            leave(next.location);
          }
        }}
      />
    </Shell>
  );
}

export default function ConnectPage({
  leave = loadDocument,
}: {
  leave?: Leave;
}) {
  const { capabilities } = useMC();
  const asked = new URLSearchParams(useSearchParams().toString());
  const requestId = z.guid().safeParse(asked.get(REQUEST_FIELD));
  asked.delete(REQUEST_FIELD);

  if (!capabilities.includes("people.manage_members")) {
    return (
      <Shell>
        <Note title="Only an administrator can connect a program">
          Ask an administrator of your organization.
        </Note>
      </Shell>
    );
  }

  return requestId.success ? (
    <Asked
      key={requestId.data}
      requestId={requestId.data}
      query={`?${asked.toString()}`}
      leave={leave}
    />
  ) : (
    <Shell>
      <Note title="This link isn’t complete">{START_AGAIN}</Note>
    </Shell>
  );
}
