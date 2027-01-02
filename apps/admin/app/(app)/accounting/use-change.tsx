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

import { runDetached } from "../_lib/route-guards";
import {
  ACCOUNTING_QUERY_KEY,
  isNotAllowed,
  isUsedForSomethingElse,
} from "./accounting-api";
import { NOT_ALLOWED } from "./books-words";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";

export interface Sent<Change> {
  change: Change;
  commandId: string;
}

interface Attempt<Change> extends Sent<Change> {
  earlier: readonly Change[];
  unsure: boolean;
}

export interface Sending<Change> {
  pending: boolean;
  send: (change: Change) => void;
  stored: string | null;
  onStored: (asWritten: boolean) => void;
}

export type Fate = "stored" | "earlier" | "overtaken" | "later" | "unknown";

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
  editable?: string;
  repeatable?: boolean;
  staysOpen?: boolean;
  refusedForGood?: (error: Error) => boolean;
  finalWords?: (stored: Change | null) => string;
}

export interface Attempts<Change> {
  next: (change: Change) => { commandId: string; unsure: boolean };
  lose: (change: Change) => void;
  forget: (change: Change) => void;
}

const EARLIER = "Your earlier version was saved. Check what it says now.";

const EDITABLE =
  "That was your earlier version. To change it, close this form and edit it from the list.";

const MAY_BE_SAVED = "An earlier try may still have gone through.";

const earlierIn = <Change, Shown, Answer>(
  { fateOf }: ChangeRules<Change, Shown, Answer>,
  { commandId, earlier }: Attempt<Change>,
  shown: Shown,
) =>
  earlier.find((change) => fateOf({ change, commandId }, shown) === "stored") ??
  null;

function fateIn<Change, Shown, Answer>(
  rules: ChangeRules<Change, Shown, Answer>,
  attempt: Attempt<Change>,
  shown: Shown,
): Fate {
  const { fateOf } = rules;
  const { change, commandId, earlier } = attempt;
  const fate = fateOf({ change, commandId }, shown);

  if (fate === "earlier" && earlier.length === 0) {
    return "stored";
  }

  const earlierStored =
    fate === "overtaken" && earlierIn(rules, attempt, shown) !== null;

  return earlierStored ? "earlier" : fate;
}

function ChangeProblem({
  error,
  unsure,
  fate,
  titles,
  overtaken,
}: {
  error: Error;
  unsure: boolean;
  fate: Fate;
  titles: ChangeTitles;
  overtaken: string;
}) {
  const lost = isUnknownOutcome(error);
  const unanswered = lost || unsure;

  if (fate === "stored" && unanswered) {
    return null;
  }

  const refusal = isNotAllowed(error) ? NOT_ALLOWED : error.message;
  const said = unanswered && fate === "overtaken" ? overtaken : refusal;
  const unconfirmed = unanswered && (fate === "unknown" || fate === "later");

  return (
    <Alert variant="destructive">
      <AlertCircle aria-hidden="true" />
      <AlertTitle>{unconfirmed ? titles.lost : titles.refused}</AlertTitle>
      <AlertDescription>
        <p>{fate === "earlier" ? EARLIER : said}</p>
        {unconfirmed && !lost ? <p>{MAY_BE_SAVED}</p> : null}
      </AlertDescription>
    </Alert>
  );
}

function EarlierSaved({ title, says }: { title: string; says: string }) {
  return (
    <Alert role="status">
      <CircleCheck aria-hidden="true" />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>
        <p className="wrap-anywhere">{says}</p>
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
  close: (answer: Answer | null) => void | Promise<void>,
  attempts?: Attempts<Change>,
) {
  const queryClient = useQueryClient();

  const request = useRef({
    id: "",
    versions: new Map<string, Change>(),
    unsure: false,
    lost: false,
  });

  const unanswered = useRef(new Map<string, string>());

  const [announced, setAnnounced] = useState<string | null>(null);
  const [settled, setSettled] = useState<Fate | null>(null);
  const [kept, setKept] = useState<string | null>(null);

  const fateNow = async (sent: Attempt<Change>) => {
    await queryClient.invalidateQueries({ queryKey: ACCOUNTING_QUERY_KEY });
    const latest = rules.latest(queryClient);

    return latest === null ? "unknown" : fateIn(rules, sent, latest);
  };

  const finish = async (answer: Answer | null) => {
    const { activeElement, body } = document;
    const section = heading.current?.closest("section");

    const here =
      activeElement === null ||
      activeElement === body ||
      section?.contains(activeElement);

    request.current.unsure = false;
    await close(answer);

    if (here) {
      heading.current?.focus();
    }
  };

  const forget = ({ change, commandId }: Sent<Change>) => {
    attempts?.forget(change);

    for (const [content, id] of unanswered.current) {
      if (id === commandId) {
        unanswered.current.delete(content);
      }
    }

    request.current = {
      id: "",
      versions: new Map(),
      unsure: false,
      lost: false,
    };
  };

  const mutation = useMutation({
    mutationFn: ({ change, commandId }: Attempt<Change>) =>
      rules.send(change, commandId),
    onSuccess: async (answer, sent) => {
      const seen = await fateNow(sent);

      if (rules.repeatable && seen === "stored") {
        setSettled(seen);
      }

      if (seen !== "unknown") {
        forget(sent);
        setAnnounced(rules.titlesOf(sent.change).saved);
      } else if (rules.repeatable) {
        forget(sent);
      }

      await finish(answer);
    },
    onError: async (error, sent) => {
      const lost = isUnknownOutcome(error);
      const used = isUsedForSomethingElse(error);

      const definitelyRefused =
        !lost && (used || rules.refusedForGood?.(error) === true);

      if (lost) {
        attempts?.lose(sent.change);
        unanswered.current.set(JSON.stringify(sent.change), sent.commandId);
        request.current.unsure = true;
        request.current.lost = true;
      } else if (definitelyRefused || !sent.unsure) {
        forget(sent);
      }

      const seen = await fateNow(sent);
      const fate = used && sent.earlier.length > 0 ? "earlier" : seen;

      if (
        fate === "unknown" ||
        fate === "later" ||
        (fate === "stored" && lost)
      ) {
        return;
      }

      if (fate === "overtaken" && rules.staysOpen) {
        setSettled(fate);
        forget(sent);

        return;
      }

      if (fate === "earlier" && rules.staysOpen) {
        setSettled(fate);
        setKept(rules.editable ?? EDITABLE);
        forget(sent);

        return;
      }

      const earlierWentThrough =
        fate === "earlier" || (fate === "stored" && sent.unsure);

      if (rules.finalWords && earlierWentThrough) {
        const latest = rules.latest(queryClient);

        const earlier = latest === null ? null : earlierIn(rules, sent, latest);

        setKept(rules.finalWords(fate === "stored" ? sent.change : earlier));
      } else if (fate === "stored" && sent.unsure) {
        setAnnounced(rules.titlesOf(sent.change).saved);
      }

      setSettled(fate);
      forget(sent);
      await finish(null);
    },
  });

  const nextAttempt = (change: Change): Attempt<Change> => {
    if (attempts) {
      return { change, ...attempts.next(change), earlier: [] };
    }

    const content = JSON.stringify(change);
    const { id, versions, unsure } = request.current;
    const same = unsure || versions.has(content);
    const waiting = same ? undefined : unanswered.current.get(content);
    const lost = same ? request.current.lost : waiting !== undefined;
    const commandId = same ? id : (waiting ?? crypto.randomUUID());
    const earlier = new Map(same ? versions : []);
    earlier.delete(content);

    request.current = {
      id: commandId,
      versions: new Map([...earlier, [content, change]]),
      unsure: lost,
      lost,
    };

    return { change, commandId, earlier: [...earlier.values()], unsure: lost };
  };

  const send = (change: Change) => {
    const attempt = nextAttempt(change);
    setAnnounced(null);
    setSettled(null);
    setKept(null);
    mutation.mutate(attempt);
  };

  const fate =
    mutation.variables === undefined
      ? "unknown"
      : (settled ?? fateIn(rules, mutation.variables, shown));

  const lost = isUnknownOutcome(mutation.error);

  const definitelyRefused =
    mutation.status === "error" &&
    !lost &&
    (isUsedForSomethingElse(mutation.error) ||
      rules.refusedForGood?.(mutation.error) === true);

  const unsure =
    mutation.status === "error" &&
    mutation.variables.unsure &&
    !definitelyRefused;

  const unsettled =
    mutation.status === "error" && settled === null && (unsure || lost)
      ? mutation.variables
      : null;

  const storedIn = (attempt: Attempt<Change>): Sent<Change> | null => {
    if (fate === "stored") {
      return attempt;
    }

    const change =
      rules.finalWords && fate === "earlier"
        ? earlierIn(rules, attempt, shown)
        : null;

    return change === null ? null : { ...attempt, change };
  };

  const stored = unsettled === null ? null : storedIn(unsettled);

  const onStored = (asWritten: boolean) => {
    if (stored === null) {
      return;
    }

    setSettled("stored");

    if (rules.finalWords) {
      forget(stored);
      setKept(rules.finalWords(stored.change));
      runDetached(finish(null));
    } else if (asWritten) {
      forget(stored);
      setAnnounced(rules.titlesOf(stored.change).saved);
      runDetached(finish(null));
    } else {
      setKept(rules.editable ?? EDITABLE);
    }
  };

  const reset = () => {
    request.current.unsure = false;
    setAnnounced(null);
    setSettled(null);
    setKept(null);
    mutation.reset();
  };

  const sending: Sending<Change> = {
    pending: mutation.isPending,
    send,
    stored: stored === null ? null : JSON.stringify(stored.change),
    onStored,
  };

  const refused =
    mutation.status === "error" ? (
      <ChangeProblem
        error={mutation.error}
        unsure={unsure}
        fate={fate}
        titles={rules.titlesOf(mutation.variables.change)}
        overtaken={rules.overtaken}
      />
    ) : null;

  const problem =
    kept !== null && mutation.variables !== undefined ? (
      <EarlierSaved
        title={rules.titlesOf(mutation.variables.change).saved}
        says={kept}
      />
    ) : (
      refused
    );

  const savedUnseen =
    mutation.status === "success" && fate === "unknown" ? (
      <SavedUnseen title={rules.titlesOf(mutation.variables.change).saved} />
    ) : null;

  const saved = (
    <>
      <p
        role="status"
        className={rules.repeatable && announced ? undefined : "sr-only"}
      >
        {announced}
      </p>
      {savedUnseen}
    </>
  );

  return {
    sending,
    announced: announced !== null,
    refused: mutation.status === "error" && unsettled === null,
    lastTryRefused: mutation.status === "error" && !lost,
    reset,
    problem,
    saved,
  };
}
