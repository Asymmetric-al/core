"use client";

import {
  CHECK_IN_MAX_CHARACTERS,
  canBeStored,
  countCharacters,
} from "@asym/api/check-in/answer";
import { createDraftResource, useRetainedDraft } from "@asym/ui/hooks";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useRef } from "react";

import { CHECK_IN_KEY, saveCheckIn } from "@/components/check-in-data";

import type {
  CheckInAnswer,
  CheckInDraft,
  CheckInSaved,
} from "@asym/api/check-in/answer";

const SAVE_AFTER_MS = 3000;
const TRY_AGAIN_AFTER_MS = 15_000;
const NEAR_LIMIT = 400;
const AT_LIMIT = 100;

const LIMIT = CHECK_IN_MAX_CHARACTERS.toLocaleString("en-US");

const KEEP_OPEN =
  "Keep this tab open. Your text is only here until it’s saved.";

type Problem =
  | { readonly kind: "conflict"; readonly stored: CheckInSaved }
  | { readonly kind: "refused"; readonly reason: string }
  | { readonly kind: "not_offered" }
  | { readonly kind: "unreachable" };

interface Writing {
  readonly text: string;
  readonly base: string | null;
  readonly unanswered: readonly string[];
  readonly problem: Problem | null;
}

type Attempt = "saved" | "again" | "stop";

export type CheckInStatus =
  | { readonly kind: "nothing_saved" | "saving" }
  | { readonly kind: "saved"; readonly draft: CheckInDraft }
  | {
      readonly kind: "not_saved";
      readonly reason: string;
      readonly canTryAgain: boolean;
    };

const writingResource = createDraftResource<Writing>("missionary-check-in");

let openPages = 0;

const isAway = () => openPages === 0 || document.visibilityState === "hidden";

const pause = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

const fits = (text: string) =>
  countCharacters(text) <= CHECK_IN_MAX_CHARACTERS && canBeStored(text);

const canSend = (writing: Writing | null): writing is Writing =>
  writing !== null &&
  (writing.problem === null || writing.problem.kind === "unreachable") &&
  fits(writing.text);

export function useCheckInDraft() {
  return useRetainedDraft(writingResource);
}

const offered = ({ keptDays, draft }: CheckInSaved): CheckInAnswer => ({
  state: "offered",
  keptDays,
  draft,
});

const endsProblem = (next: string, problem: Problem | null) =>
  problem?.kind === "refused" ||
  (problem?.kind === "not_offered" && next === "");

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
  const composing = useRef(false);
  const running = useRef<Promise<Attempt> | null>(null);

  const writing = retained.value;
  const text = writing?.text ?? draft?.text ?? "";
  const length = countCharacters(text);
  const tooMany = Math.max(length - CHECK_IN_MAX_CHARACTERS, 0);
  const storable = fits(text);
  const problem = writing?.problem ?? null;

  const write = (next: string) => {
    const now = retained.read();
    const standing = now?.problem ?? null;

    retained.update({
      text: next,
      base: now ? now.base : (draft?.revision ?? null),
      unanswered: now?.unanswered ?? [],
      problem: endsProblem(next, standing) ? null : standing,
    });

    if (!composing.current) {
      say.limit(limitNotice(countCharacters(next)));
    }
  };

  const attempt = async (): Promise<Attempt> => {
    const sent = retained.beginSave();

    if (!sent) {
      return "again";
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

      return "stop";
    }

    if (outcome.kind === "saved") {
      if (client.getQueryState(CHECK_IN_KEY)) {
        client.setQueryData<CheckInAnswer>(CHECK_IN_KEY, offered(outcome));
      }

      retained.finishSave(sent, true, (value) => ({
        ...value,
        base: outcome.draft?.revision ?? null,
        unanswered: [],
        problem: null,
      }));
      say.status(outcome.draft ? "Draft saved." : "Your check-in is deleted.");

      return "saved";
    }

    const lapsed = sent.metSessionEnd();
    retained.finishSave(sent, false);

    if (outcome.kind === "ended") {
      retained.revokeRead();

      return "stop";
    }

    const now = retained.read();

    if (!now || (outcome.kind === "unreachable" && lapsed)) {
      return "stop";
    }

    if (
      outcome.kind === "conflict" &&
      now.unanswered.includes(outcome.draft?.text ?? "")
    ) {
      retained.update({
        ...now,
        base: outcome.draft?.revision ?? null,
        unanswered: [],
        problem: null,
      });

      return await attempt();
    }

    const next: Problem =
      outcome.kind === "conflict"
        ? { kind: "conflict", stored: outcome }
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

    return next.kind === "unreachable" ? "again" : "stop";
  };

  const save = async (): Promise<Attempt> => {
    running.current ??= attempt().finally(() => {
      running.current = null;
    });

    return await running.current;
  };

  const saveUntilBack = async (): Promise<void> => {
    if (!isAway() || !canSend(retained.read())) {
      return;
    }

    const result = await save();

    if (result === "stop") {
      return;
    }

    if (result === "again") {
      await pause(TRY_AGAIN_AFTER_MS);
    }

    await saveUntilBack();
  };

  const due =
    retained.dirty &&
    !retained.isSaving &&
    retained.canAutosave &&
    canSend(writing);

  const wait = problem === null ? SAVE_AFTER_MS : TRY_AGAIN_AFTER_MS;

  const startSave = () => {
    save().catch(() => undefined);
  };

  const saveIfDue = useEffectEvent(() => {
    if (due) {
      startSave();
    }
  });

  const saveWhileAway = useEffectEvent(() => {
    if (retained.canAutosave) {
      saveUntilBack().catch(() => undefined);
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
    const onVisibilityChange = () => saveWhileAway();

    openPages += 1;
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      openPages -= 1;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      saveWhileAway();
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
    conflict: problem?.kind === "conflict" ? problem.stored : null,
    write,
    startComposing: () => {
      composing.current = true;
    },
    endComposing: () => {
      composing.current = false;
      say.limit(limitNotice(countCharacters(retained.read()?.text ?? text)));
    },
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
        base: now.problem.stored.draft?.revision ?? null,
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
        offered(now.problem.stored),
      );
      retained.discard();
    },
  };
}
