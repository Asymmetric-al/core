import type {
  SavedAnswer,
  Separator,
} from "@asym/api/admin/imports-migration/import-answers";
import { PAGE_WORDS } from "@asym/api/admin/imports-migration/import-words";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, useRef } from "react";

import { changedAt, importScope, isOutOfDate, refusalOf } from "./import-api";
import { isAway, keepSavedIn, useLostChanges } from "./own-changes";
import { isSignedOut, isWithdrawn } from "./polling";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";

const REPEATS = 3;
const FIRST_WAIT_MS = 500;

const CHANGES_THE_PAGE: ReadonlySet<string | undefined> = new Set([
  "clear_not_confirmed",
  "clear_not_held",
  "column_always_used",
  "column_cannot_clear",
  "column_cannot_replace",
  "field_not_editable",
  "nothing_editable",
  "replace_not_held",
  "required_field_not_editable",
  "restriction_required",
  "restriction_repeated",
  "check_out_of_date",
]);

export class Content {
  readonly #text: string;

  constructor(text: string) {
    this.#text = text;
  }

  isSameAs(other: Content | undefined): boolean {
    return other !== undefined && this.#text === other.#text;
  }
}

interface Named {
  readonly same: string;
  readonly content?: Content;
}

type Answered = SavedAnswer | undefined;

export interface ImportChange<
  Answer extends Answered = SavedAnswer,
> extends Named {
  readonly resume?: boolean;
  readonly requestedRead?: {
    readonly fileId: string;
    readonly separator?: Separator;
    readonly sheet?: number;
  };
  readonly requiresRun?: boolean;
  readonly refreshOnRefusal?: boolean;
  readonly isForColumn?: boolean;
  readonly carryOut: (operationId: (step: number) => string) => Promise<Answer>;
  readonly onUnsaved?: (error: Error) => void;
  readonly keep?: (error: Error) => boolean;
  readonly losesNothing?: boolean;
  readonly onEnded?: (error: Error | null) => void;
}

interface Sent<Answer extends Answered> {
  readonly request: ImportChange<Answer>;
  readonly ids: string[];
}

const isRepeat = (asked: Named, before: Named): boolean =>
  asked.same === before.same &&
  (asked.content === undefined
    ? before.content === undefined
    : asked.content.isSameAs(before.content));

export const isConfirm = ({ same }: Named): boolean =>
  same.startsWith("confirm/");

const isDenied = (error: Error): boolean =>
  refusalOf(error)?.code === "access_refused";

const endsAccess = (
  error: Error,
  {
    isForColumn,
    requiresRun,
  }: Pick<ImportChange, "isForColumn" | "requiresRun">,
): boolean =>
  isWithdrawn(error) && !((isForColumn || requiresRun) && isDenied(error));

export const changeProblem = (error: Error | null): string =>
  isUnknownOutcome(error) ? PAGE_WORDS.notKnown : PAGE_WORDS.notDone;

export function useImportChange<Answer extends Answered = SavedAnswer>({
  importId,
  onSaved,
  onOutOfDate,
  onFailed,
  onRowAccess,
  onRunRefused,
  isThere = true,
  comesBack = false,
  movesUp = false,
  hasUnsaved,
  isAnswered,
  isShown,
  isPartly,
  onLetGo,
}: {
  importId?: string;
  onSaved?: (
    saved: Answer,
    asked: ImportChange<Answer>,
  ) => Promise<void> | void;
  onOutOfDate?: (error: Error) => Promise<void>;
  onFailed?: (asked: ImportChange<Answer>) => void;
  onRowAccess?: (current: boolean, error?: Error | null) => void;
  onRunRefused?: () => void;
  isThere?: boolean;
  comesBack?: boolean;
  movesUp?: boolean;
  hasUnsaved?: () => boolean;
  isAnswered?: () => boolean;
  isShown?: () => boolean;
  isPartly?: (saved: Answer) => boolean;
  onLetGo?: () => void;
}) {
  const client = useQueryClient();

  const known = useRef<Sent<Answer>>(null);
  const isOnItsWay = useRef(false);
  const unanswered = useRef<ImportChange<Answer>>(null);

  const letGo = () => {
    unanswered.current = null;
    onLetGo?.();
  };

  const movesUpNow = () =>
    movesUp || !isThere || (importId !== undefined && isAway(client, importId));

  const { isLeft, lose } = useLostChanges(importId, {
    isThere,
    comesBack,
    hasUnsaved: () =>
      (unanswered.current !== null &&
        movesUpNow() &&
        isAnswered?.() !== true) ||
      hasUnsaved?.() === true,
    isConfirm: () =>
      unanswered.current !== null && isConfirm(unanswered.current),
    letGo: () => {
      letGo();

      if (!isOnItsWay.current) {
        change.reset();
      }
    },
  });

  const answerTo = async (error: Error, asked: ImportChange<Answer>) => {
    const partlySaved = (known.current?.ids.length ?? 0) > 1;

    if (!isUnknownOutcome(error)) {
      known.current = null;
    }

    if (asked.requiresRun && isDenied(error)) {
      onRunRefused?.();

      return;
    }

    if (onRowAccess && endsAccess(error, asked)) {
      onRowAccess(false, error);

      return;
    }

    if (
      isLeft.current ||
      (asked.refreshOnRefusal && refusalOf(error) !== undefined) ||
      changedAt(error) !== undefined ||
      partlySaved ||
      known.current?.request.resume ||
      isWithdrawn(error) ||
      isOutOfDate(error) ||
      CHANGES_THE_PAGE.has(refusalOf(error)?.code)
    ) {
      await onOutOfDate?.(error);
    } else {
      onFailed?.(asked);
    }
  };

  const change = useMutation({
    ...(importId && { mutationKey: importScope(importId) }),
    gcTime: 0,
    mutationFn: async (asked: ImportChange<Answer>) => {
      const before = known.current;

      const sent: Sent<Answer> =
        before !== null && isRepeat(asked, before.request)
          ? before
          : { request: asked, ids: [] };

      known.current = sent;
      const { ids, request } = sent;
      const { carryOut } = asked.resume ? request : asked;

      return await carryOut((step) => (ids[step] ??= crypto.randomUUID()));
    },
    retry: (count, error) => isUnknownOutcome(error) && count < REPEATS,
    retryDelay: (count) => FIRST_WAIT_MS * 2 ** count,
    onMutate: () => {
      isOnItsWay.current = true;
      unanswered.current = null;
    },
    onError: async (error, asked) => {
      const isKept =
        asked.losesNothing === true || asked.keep?.(error) === true;

      await answerTo(error, asked);

      if (isKept || (endsAccess(error, asked) && !isSignedOut(error))) {
        return;
      }

      if (!isLeft.current && asked.onUnsaved) {
        asked.onUnsaved(error);

        return;
      }

      unanswered.current = asked;

      if (isLeft.current) {
        lose(isConfirm(asked));
      }
    },
    onSuccess: async (saved, asked) => {
      known.current = null;
      await onSaved?.(saved, asked);

      if (
        isPartly?.(saved) === true &&
        (isLeft.current || isShown?.() === false)
      ) {
        lose(isConfirm(asked));
        onLetGo?.();
      }
    },
    onSettled: (saved, error, asked) => {
      isOnItsWay.current = false;

      if (importId !== undefined && saved !== undefined) {
        keepSavedIn(client, importId, saved.revision);
      }

      asked.onEnded?.(error);
    },
  });

  const { reset: clear } = change;

  const reset = useCallback(() => {
    unanswered.current = null;
    clear();
  }, [clear]);

  return { ...change, reset, lose };
}
