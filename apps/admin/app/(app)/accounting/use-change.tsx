"use client";

import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import { AlertCircle, CircleCheck } from "lucide-react";
import { useRef, useState } from "react";
import type { RefObject } from "react";

import { ACCOUNTING_QUERY_KEY, isNotAllowed } from "./accounting-api";
import { NOT_ALLOWED } from "./books-words";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";

export interface Sent<Change> {
  change: Change;
  commandId: string;
}

export interface Sending<Change> {
  pending: boolean;
  send: (change: Change) => void;
  stored: string | null;
  onStored: (asWritten: boolean) => void;
}

export type Fate = "stored" | "overtaken" | "unknown";

export interface ChangeTitles {
  refused: string;
  lost: string;
  saved: string;
}

export interface ChangeRules<Change, Shown> {
  send: (change: Change, commandId: string) => Promise<void>;
  latest: (queryClient: QueryClient) => Shown | null;
  fateOf: (sent: Sent<Change>, shown: Shown) => Fate;
  titlesOf: (change: Change) => ChangeTitles;
  overtaken: string;
}

function ChangeProblem({
  error,
  fate,
  titles,
  overtaken,
}: {
  error: Error;
  fate: Fate;
  titles: ChangeTitles;
  overtaken: string;
}) {
  const lost = isUnknownOutcome(error);

  const overtakenUnseen = lost && fate === "overtaken";

  if (lost && fate === "stored") {
    return null;
  }

  const said = isNotAllowed(error) ? NOT_ALLOWED : error.message;

  return (
    <Alert variant="destructive">
      <AlertCircle aria-hidden="true" />
      <AlertTitle>
        {lost && fate === "unknown" ? titles.lost : titles.refused}
      </AlertTitle>
      <AlertDescription>{overtakenUnseen ? overtaken : said}</AlertDescription>
    </Alert>
  );
}

function SavedUnseen({ title }: { title: string }) {
  return (
    <Alert role="status">
      <CircleCheck aria-hidden="true" />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>
        This page couldn’t load the change, so what you see below is older.
      </AlertDescription>
    </Alert>
  );
}

export function useChange<Change, Shown>(
  rules: ChangeRules<Change, Shown>,
  shown: Shown,
  heading: RefObject<HTMLHeadingElement | null>,
  close: () => void,
) {
  const queryClient = useQueryClient();
  const attempt = useRef({ id: "", content: "" });
  const [announced, setAnnounced] = useState<string | null>(null);

  const fateNow = async (sent: Sent<Change>) => {
    await queryClient.invalidateQueries({ queryKey: ACCOUNTING_QUERY_KEY });
    const latest = rules.latest(queryClient);

    return latest === null ? "unknown" : rules.fateOf(sent, latest);
  };

  const finish = () => {
    close();
    heading.current?.focus();
  };

  const forget = () => {
    attempt.current = { id: "", content: "" };
  };

  const mutation = useMutation({
    mutationFn: ({ change, commandId }: Sent<Change>) =>
      rules.send(change, commandId),
    onSuccess: async (_, sent) => {
      if ((await fateNow(sent)) !== "unknown") {
        forget();
        setAnnounced(rules.titlesOf(sent.change).saved);
      }

      finish();
    },
    onError: async (error, sent) => {
      const lost = isUnknownOutcome(error);

      if (!lost) {
        forget();
      }

      const fate = await fateNow(sent);

      if (fate === "overtaken" || (fate === "stored" && !lost)) {
        forget();
        finish();
      }
    },
  });

  const send = (change: Change) => {
    const content = JSON.stringify(change);

    if (attempt.current.content !== content) {
      attempt.current = { id: crypto.randomUUID(), content };
    }

    setAnnounced(null);
    mutation.mutate({ change, commandId: attempt.current.id });
  };

  const stored =
    mutation.status === "error" &&
    isUnknownOutcome(mutation.error) &&
    rules.fateOf(mutation.variables, shown) === "stored"
      ? mutation.variables.change
      : null;

  const onStored = (asWritten: boolean) => {
    if (stored === null) {
      return;
    }

    forget();
    setAnnounced(rules.titlesOf(stored).saved);

    if (!asWritten) {
      return;
    }

    const { activeElement, body } = document;
    const section = heading.current?.closest("section");

    if (activeElement === body || section?.contains(activeElement)) {
      finish();
    } else {
      close();
    }
  };

  const reset = () => {
    setAnnounced(null);
    mutation.reset();
  };

  const sending: Sending<Change> = {
    pending: mutation.isPending,
    send,
    stored: stored === null ? null : JSON.stringify(stored),
    onStored,
  };

  const problem =
    mutation.status === "error" ? (
      <ChangeProblem
        error={mutation.error}
        fate={rules.fateOf(mutation.variables, shown)}
        titles={rules.titlesOf(mutation.variables.change)}
        overtaken={rules.overtaken}
      />
    ) : null;

  const savedUnseen =
    mutation.status === "success" &&
    rules.fateOf(mutation.variables, shown) === "unknown" ? (
      <SavedUnseen title={rules.titlesOf(mutation.variables.change).saved} />
    ) : null;

  const saved = (
    <>
      <p role="status" className="sr-only">
        {announced}
      </p>
      {savedUnseen}
    </>
  );

  return { sending, reset, problem, saved };
}
