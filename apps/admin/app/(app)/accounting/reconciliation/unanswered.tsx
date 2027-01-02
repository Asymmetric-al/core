"use client";

import type { Reconciliation } from "@asym/api/admin/accounting/reconciliation-answer";
import { createContext, use, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";

import { unansweredPostings } from "../unanswered-postings";

import type { ReconciliationAsked } from "./reconciliation-api";
import type { EntryToPost } from "../accounting-api";
import type { Attempts } from "../use-change";

interface Act {
  asked: ReconciliationAsked;
  commandId: string;
  unsure: boolean;
  seen: Reconciliation | null;
}

export interface RowPosting {
  entry: EntryToPost;
  commandId: string;
  state: "sent" | "unanswered" | "posted";
}

function actKey({ kind, body }: ReconciliationAsked) {
  const { expectedRevision: _, ...concerns } = body;

  return JSON.stringify([kind, concerns]);
}

function createActs() {
  const kept = new Map<string, Act>();

  const attempts: Attempts<ReconciliationAsked> = {
    next: (asked) => {
      const key = actKey(asked);

      const act = kept.get(key) ?? {
        asked,
        commandId: crypto.randomUUID(),
        unsure: false,
        seen: null,
      };

      kept.set(key, act);

      return { commandId: act.commandId, unsure: act.unsure };
    },
    lose: (asked) => {
      const act = kept.get(actKey(asked));

      if (act) {
        kept.set(actKey(asked), { ...act, unsure: true });
      }
    },
    forget: (asked) => {
      kept.delete(actKey(asked));
    },
  };

  return {
    attempts,
    firstOf: (asked: ReconciliationAsked, seen: Reconciliation | null) => {
      const act = kept.get(actKey(asked));

      if (!act) {
        return { asked, seen, unsure: false };
      }

      const first = { ...act, seen: act.seen ?? seen };
      kept.set(actKey(asked), first);

      return first;
    },
  };
}

function createPostings() {
  const rows = new Map<string, RowPosting>();
  const lastSent = new Map<string, RowPosting>();
  const attemptsOfRow = new Map<string, Attempts<EntryToPost>>();
  const listeners = new Set<() => void>();

  const change = (rowId: string, posting: RowPosting | null) => {
    if (posting) {
      rows.set(rowId, posting);
    } else {
      rows.delete(rowId);
    }

    for (const listener of listeners) {
      listener();
    }
  };

  const createAttempts = (rowId: string): Attempts<EntryToPost> => {
    const attempts = unansweredPostings();

    return {
      next: (entry) => {
        const attempt = attempts.next(entry);
        const { commandId } = attempt;
        const posting: RowPosting = { entry, commandId, state: "sent" };
        lastSent.set(rowId, posting);
        change(rowId, posting);

        return attempt;
      },
      lose: (entry) => {
        attempts.lose(entry);
        const posting = rows.get(rowId);

        if (posting) {
          change(rowId, { ...posting, state: "unanswered" });
        }
      },
      forget: (entry) => {
        attempts.forget(entry);

        if (rows.get(rowId)?.state !== "posted") {
          change(rowId, null);
        }
      },
    };
  };

  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    of: (rowId: string) => rows.get(rowId) ?? null,
    attemptsOf: (rowId: string) => {
      const attempts = attemptsOfRow.get(rowId) ?? createAttempts(rowId);
      attemptsOfRow.set(rowId, attempts);

      return attempts;
    },
    posted: (rowId: string) => {
      const posting = lastSent.get(rowId);

      if (posting) {
        change(rowId, { ...posting, state: "posted" });
      }
    },
  };
}

const createUnanswered = () => ({
  acts: createActs(),
  postings: createPostings(),
});

const Unanswered = createContext<ReturnType<typeof createUnanswered> | null>(
  null,
);

export function UnansweredProvider({ children }: { children: ReactNode }) {
  const [unanswered] = useState(createUnanswered);

  return <Unanswered value={unanswered}>{children}</Unanswered>;
}

function useUnanswered() {
  const unanswered = use(Unanswered);

  if (!unanswered) {
    throw new Error("UnansweredProvider is missing");
  }

  return unanswered;
}

export const useActs = () => useUnanswered().acts;

export function useRowPosting(rowId: string) {
  const { postings } = useUnanswered();
  const read = () => postings.of(rowId);
  const posting = useSyncExternalStore(postings.subscribe, read, read);

  return { postings, posting };
}
