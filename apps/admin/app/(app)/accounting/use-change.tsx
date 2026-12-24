"use client";

import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import { AlertCircle, CircleCheck } from "lucide-react";
import { useState } from "react";
import type { RefObject } from "react";

import { ACCOUNTING_QUERY_KEY, isNotAllowed } from "./accounting-api";
import { NOT_ALLOWED } from "./books-words";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";

export interface Sent<Change> {
  change: Change;
  commandId: string;
}

export type Fate = "stored" | "overtaken" | "unknown";

export interface ChangeTitles {
  refused: string;
  lost: string;
  saved: string;
}

export interface ChangeRules<Change, Shown, Answer = void> {
  send: (change: Change, commandId: string) => Promise<Answer>;
  latest: (queryClient: QueryClient) => Shown | null;
  fateOf: (sent: Sent<Change>, shown: Shown) => Fate;
  titlesOf: (change: Change) => ChangeTitles;
  overtaken: string;
}

export interface Attempts<Change> {
  idOf: (change: Change) => string;
  forget: (change: Change) => void;
}

function lastAttempt<Change>(): Attempts<Change> {
  let last = { id: "", content: "" };

  return {
    idOf: (change) => {
      const content = JSON.stringify(change);

      if (last.content !== content) {
        last = { id: crypto.randomUUID(), content };
      }

      return last.id;
    },
    forget: () => {
      last = { id: "", content: "" };
    },
  };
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
      <AlertDescription>
        {fate === "overtaken" ? overtaken : said}
      </AlertDescription>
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

export function useChange<Change, Shown, Answer = void>(
  rules: ChangeRules<Change, Shown, Answer>,
  shown: Shown,
  heading: RefObject<HTMLHeadingElement | null>,
  close: (answer: Answer | null) => void,
  kept?: Attempts<Change>,
) {
  const queryClient = useQueryClient();
  const [own] = useState(lastAttempt<Change>);
  const attempts = kept ?? own;

  const fateNow = async (sent: Sent<Change>) => {
    await queryClient.invalidateQueries({ queryKey: ACCOUNTING_QUERY_KEY });
    const latest = rules.latest(queryClient);

    return latest === null ? "unknown" : rules.fateOf(sent, latest);
  };

  const finish = (answer: Answer | null) => {
    close(answer);
    heading.current?.focus();
  };

  const mutation = useMutation({
    mutationFn: ({ change, commandId }: Sent<Change>) =>
      rules.send(change, commandId),
    onSuccess: async (answer, sent) => {
      if ((await fateNow(sent)) !== "unknown") {
        attempts.forget(sent.change);
      }

      finish(answer);
    },
    onError: async (error, sent) => {
      if (!isUnknownOutcome(error)) {
        attempts.forget(sent.change);
      }

      if ((await fateNow(sent)) !== "unknown") {
        attempts.forget(sent.change);
        finish(null);
      }
    },
  });

  const send = (change: Change) =>
    mutation.mutate({ change, commandId: attempts.idOf(change) });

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

  return {
    send,
    pending: mutation.isPending,
    refused: mutation.status === "error" && !isUnknownOutcome(mutation.error),
    reset: mutation.reset,
    problem,
    savedUnseen,
  };
}
