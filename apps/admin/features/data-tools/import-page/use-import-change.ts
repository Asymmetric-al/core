import type {
  SavedAnswer,
  Separator,
} from "@asym/api/admin/imports-migration/import-answers";
import { PAGE_WORDS } from "@asym/api/admin/imports-migration/import-words";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";

import { changedAt, importScope, isOutOfDate, refusalOf } from "./import-api";
import { keepSavedIn, useLostChanges } from "./own-changes";
import { isWithdrawn } from "./polling";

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

interface Named {
  readonly same: string;
  readonly content?: () => string;
}

export interface ImportChange<
  Answer extends SavedAnswer = SavedAnswer,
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
}

interface Sent<Answer extends SavedAnswer> {
  readonly request: ImportChange<Answer>;
  readonly ids: string[];
}

const isRepeat = (asked: Named, before: Named): boolean =>
  asked.same === before.same && asked.content?.() === before.content?.();

export const isConfirm = ({ same }: Named): boolean =>
  same.startsWith("confirm/");

export const changeProblem = (error: Error | null): string =>
  isUnknownOutcome(error) ? PAGE_WORDS.notKnown : PAGE_WORDS.notDone;

export function useImportChange<Answer extends SavedAnswer = SavedAnswer>({
  importId,
  onSaved,
  onOutOfDate,
  onFailed,
  onRowAccess,
  onRunRefused,
  comesBack = false,
  isShown,
  isPartly,
  onLost,
}: {
  importId?: string;
  onSaved?: (
    saved: Answer,
    asked: ImportChange<Answer>,
  ) => Promise<void> | void;
  onOutOfDate?: () => Promise<void>;
  onFailed?: () => void;
  onRowAccess?: (current: boolean, error?: Error | null) => void;
  onRunRefused?: () => void;
  comesBack?: boolean;
  isShown?: () => boolean;
  isPartly?: (saved: Answer) => boolean;
  onLost?: () => void;
}) {
  const client = useQueryClient();

  const known = useRef<Sent<Answer>>(null);

  const { isLeft, lose } = useLostChanges(importId, {
    comesBack,
    letGo: () => {
      change.reset();
    },
  });

  const tellAbove = (asked: ImportChange<Answer>): boolean => {
    if (!isLeft.current && isShown?.() !== false) {
      return false;
    }

    lose(isConfirm(asked));
    onLost?.();

    return true;
  };

  const answerTo = async (
    error: Error,
    { isForColumn, requiresRun, refreshOnRefusal }: ImportChange<Answer>,
  ) => {
    const partlySaved = (known.current?.ids.length ?? 0) > 1;

    if (!isUnknownOutcome(error)) {
      known.current = null;
    }

    const isDenied = refusalOf(error)?.code === "access_refused";

    if (requiresRun && isDenied && onRunRefused) {
      onRunRefused();

      return;
    }

    if (isWithdrawn(error) && onRowAccess && !(isForColumn && isDenied)) {
      onRowAccess(false, error);

      return;
    }

    if (
      isLeft.current ||
      (refreshOnRefusal && refusalOf(error) !== undefined) ||
      changedAt(error) !== undefined ||
      partlySaved ||
      known.current?.request.resume ||
      isWithdrawn(error) ||
      isOutOfDate(error) ||
      CHANGES_THE_PAGE.has(refusalOf(error)?.code)
    ) {
      await onOutOfDate?.();
    } else {
      onFailed?.();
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
    onError: async (error, asked) => {
      const isKept =
        asked.losesNothing === true || asked.keep?.(error) === true;

      await answerTo(error, asked);

      if (!isKept && !tellAbove(asked)) {
        asked.onUnsaved?.(error);
      }
    },
    onSuccess: async (saved, asked) => {
      known.current = null;
      await onSaved?.(saved, asked);

      if (isPartly?.(saved) === true) {
        tellAbove(asked);
      }
    },
    onSettled: (saved) => {
      if (importId !== undefined && saved !== undefined) {
        keepSavedIn(client, importId, saved.revision);
      }
    },
  });

  return change;
}
