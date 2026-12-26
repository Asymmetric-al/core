"use client";

import {
  CHECK_IN_MAX_CHARACTERS,
  canBeStored,
  countCharacters,
} from "@asym/api/check-in/answer";
import { createDraftResource, useRetainedDraft } from "@asym/ui/hooks";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useState } from "react";

import { CHECK_IN_KEY, saveCheckIn } from "@/components/check-in-data";

import type { CheckInAnswer, CheckInDraft } from "@asym/api/check-in/answer";

const SAVE_AFTER_MS = 3000;
const TRY_AGAIN_AFTER_MS = 15_000;
const NEAR_LIMIT = 400;
const AT_LIMIT = 100;

const LIMIT = CHECK_IN_MAX_CHARACTERS.toLocaleString("en-US");

const KEEP_OPEN =
  "Keep this tab open. Your text is only here until it’s saved.";

type Problem =
  | { readonly kind: "conflict"; readonly other: CheckInDraft | null }
  | { readonly kind: "refused"; readonly reason: string }
  | { readonly kind: "not_offered" }
  | { readonly kind: "unreachable" };

interface Writing {
  readonly text: string;
  readonly base: string | null;
  readonly unanswered: readonly string[];
  readonly problem: Problem | null;
}

export type CheckInStatus =
  | { readonly kind: "nothing_saved" | "saving" }
  | { readonly kind: "saved"; readonly draft: CheckInDraft }
  | {
      readonly kind: "not_saved";
      readonly reason: string;
      readonly canTryAgain: boolean;
    };

const writingResource = createDraftResource<Writing>("missionary-check-in");

export function useCheckInDraft() {
  return useRetainedDraft(writingResource);
}

const offered = (draft: CheckInDraft | null): CheckInAnswer => ({
  state: "offered",
  draft,
});

function reasonFor(problem: Problem): string {
  if (problem.kind === "conflict") {
    return "Choose which text to keep.";
  }

  if (problem.kind === "refused") {
    return problem.reason;
  }

  return problem.kind === "not_offered"
    ? "Check-ins aren’t available any more. Copy your text if you want to keep it."
    : KEEP_OPEN;
}

function limitNotice(length: number): string {
  const left = CHECK_IN_MAX_CHARACTERS - length;

  if (left < 0) {
    return `Not saved. This is over the limit of ${LIMIT} characters.`;
  }

  if (left <= AT_LIMIT) {
    return `${AT_LIMIT} or fewer characters left.`;
  }

  return left <= NEAR_LIMIT ? `${NEAR_LIMIT} or fewer characters left.` : "";
}

export function useCheckInWriting(
  draft: CheckInDraft | null,
  say: { status: (message: string) => void; limit: (message: string) => void },
) {
  const client = useQueryClient();
  const retained = useCheckInDraft();
  const [composing, setComposing] = useState(false);

  const writing = retained.value;
  const text = writing?.text ?? draft?.text ?? "";
  const length = countCharacters(text);
  const tooMany = Math.max(length - CHECK_IN_MAX_CHARACTERS, 0);
  const storable = tooMany === 0 && canBeStored(text);
  const problem = writing?.problem ?? null;

  const write = (next: string) => {
    const now = retained.read();

    retained.update({
      text: next,
      base: now ? now.base : (draft?.revision ?? null),
      unanswered: now?.unanswered ?? [],
      problem: now?.problem?.kind === "refused" ? null : (now?.problem ?? null),
    });

    if (!composing) {
      say.limit(limitNotice(countCharacters(next)));
    }
  };

  const save = async (): Promise<void> => {
    const sent = retained.beginSave();

    if (!sent) {
      return;
    }

    const outcome = await saveCheckIn({
      text: sent.value.text,
      expectedRevision: sent.value.base,
    });

    if (outcome.kind === "saved") {
      await client.cancelQueries({ queryKey: CHECK_IN_KEY });
    }

    if (!sent.isCurrent()) {
      retained.finishSave(sent, false);

      return;
    }

    if (outcome.kind === "saved") {
      client.setQueryData<CheckInAnswer>(CHECK_IN_KEY, offered(outcome.draft));
      retained.finishSave(sent, true, (value) => ({
        ...value,
        base: outcome.draft?.revision ?? null,
        unanswered: [],
        problem: null,
      }));
      say.status(outcome.draft ? "Draft saved." : "Your check-in is deleted.");

      return;
    }

    const lapsed = sent.metSessionEnd();
    retained.finishSave(sent, false);

    if (outcome.kind === "ended") {
      retained.revokeRead();

      return;
    }

    const now = retained.read();

    if (!now || (outcome.kind === "unreachable" && lapsed)) {
      return;
    }

    if (
      outcome.kind === "conflict" &&
      outcome.draft &&
      now.unanswered.includes(outcome.draft.text)
    ) {
      retained.update({
        ...now,
        base: outcome.draft.revision,
        unanswered: [],
        problem: null,
      });
      await save();

      return;
    }

    const next: Problem =
      outcome.kind === "conflict"
        ? { kind: "conflict", other: outcome.draft }
        : outcome;

    retained.update({
      ...now,
      unanswered:
        outcome.kind === "unreachable" &&
        !now.unanswered.includes(sent.value.text)
          ? [...now.unanswered, sent.value.text]
          : now.unanswered,
      problem: next,
    });

    if (next.kind !== "conflict") {
      say.status(`Not saved. ${reasonFor(next)}`);
    }
  };

  const due =
    retained.dirty &&
    !retained.isSaving &&
    retained.canAutosave &&
    storable &&
    !composing &&
    (problem === null || problem.kind === "unreachable");

  const wait = problem === null ? SAVE_AFTER_MS : TRY_AGAIN_AFTER_MS;

  const startSave = () => {
    save().catch(() => undefined);
  };

  const saveIfDue = useEffectEvent(() => {
    if (due) {
      startSave();
    }
  });

  useEffect(() => {
    if (!due) {
      return () => undefined;
    }

    const timer = setTimeout(() => saveIfDue(), wait);

    return () => clearTimeout(timer);
  }, [due, wait]);

  useEffect(() => {
    const saveWhenHidden = () => {
      if (document.visibilityState === "hidden") {
        saveIfDue();
      }
    };

    document.addEventListener("visibilitychange", saveWhenHidden);

    return () => {
      document.removeEventListener("visibilitychange", saveWhenHidden);
      saveIfDue();
    };
  }, []);

  const statusOf = (): CheckInStatus => {
    if (!writing) {
      return draft ? { kind: "saved", draft } : { kind: "nothing_saved" };
    }

    if (tooMany > 0) {
      return {
        kind: "not_saved",
        reason: `This is ${tooMany.toLocaleString("en-US")} ${tooMany === 1 ? "character" : "characters"} over the limit of ${LIMIT}. Shorten it to save it.`,
        canTryAgain: false,
      };
    }

    if (!storable) {
      return {
        kind: "not_saved",
        reason: "This text has a character that can’t be saved.",
        canTryAgain: false,
      };
    }

    if (problem) {
      return {
        kind: "not_saved",
        reason: reasonFor(problem),
        canTryAgain: problem.kind !== "conflict",
      };
    }

    return retained.isSaving || retained.canAutosave
      ? { kind: "saving" }
      : {
          kind: "not_saved",
          reason: KEEP_OPEN,
          canTryAgain: true,
        };
  };

  return {
    text,
    length,
    nearLimit: CHECK_IN_MAX_CHARACTERS - length <= NEAR_LIMIT,
    tooMany,
    storable,
    canWrite: retained.canWrite,
    isSaving: retained.isSaving,
    status: statusOf(),
    conflict: problem?.kind === "conflict" ? problem : null,
    write,
    setComposing,
    leaveField: () => {
      if (due && problem === null) {
        startSave();
      }
    },
    tryAgain: startSave,
    keepMine: () => {
      const now = retained.read();

      if (now?.problem?.kind !== "conflict") {
        return;
      }

      retained.update({
        ...now,
        base: now.problem.other?.revision ?? null,
        problem: null,
      });
      startSave();
    },
    takeOther: () => {
      const now = retained.read();

      if (now?.problem?.kind !== "conflict") {
        return;
      }

      client.setQueryData<CheckInAnswer>(
        CHECK_IN_KEY,
        offered(now.problem.other),
      );
      retained.discard();
    },
  };
}
