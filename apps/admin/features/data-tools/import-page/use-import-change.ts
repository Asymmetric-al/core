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

export interface ImportChange<Answer extends SavedAnswer = SavedAnswer> {
  readonly same: string;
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
  readonly losesNothing?: boolean;
}

export const isConfirm = ({ same }: Pick<ImportChange, "same">): boolean =>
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
}) {
  const client = useQueryClient();

  const known = useRef<{
    readonly request: ImportChange<Answer>;
    readonly ids: string[];
  }>(null);

  const { isLeft, lose } = useLostChanges(importId);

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

  return useMutation({
    ...(importId && { mutationKey: importScope(importId) }),
    gcTime: 0,
    mutationFn: async (asked: ImportChange<Answer>) => {
      if (known.current?.request.same !== asked.same) {
        known.current = { request: asked, ids: [] };
      }

      const { ids, request } = known.current;
      const { carryOut } = asked.resume ? request : asked;

      return await carryOut((step) => (ids[step] ??= crypto.randomUUID()));
    },
    retry: (count, error) => isUnknownOutcome(error) && count < REPEATS,
    retryDelay: (count) => FIRST_WAIT_MS * 2 ** count,
    onError: async (error, asked) => {
      const { onUnsaved } = asked;
      const say = () => onUnsaved?.(error);
      await answerTo(error, asked);

      if (!isLeft.current) {
        say();
      } else if (asked.losesNothing !== true) {
        lose(isConfirm(asked), say);
      }
    },
    onSuccess: async (saved, asked) => {
      known.current = null;
      await onSaved?.(saved, asked);
    },
    onSettled: (saved) => {
      if (importId !== undefined && saved !== undefined) {
        keepSavedIn(client, importId, saved.revision);
      }
    },
  });
}
