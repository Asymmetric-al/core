import type { SavedAnswer } from "@asym/api/admin/imports-migration/import-answers";
import { PAGE_WORDS } from "@asym/api/admin/imports-migration/import-words";
import { useMutation } from "@tanstack/react-query";
import { useRef } from "react";

import { isOutOfDate, refusalOf } from "./import-api";
import { isWithdrawn } from "./polling";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";

const REPEATS = 3;
const FIRST_WAIT_MS = 500;

const FIELD_REFUSALS: ReadonlySet<string | undefined> = new Set([
  "field_not_editable",
  "nothing_editable",
  "required_field_not_editable",
  "restriction_required",
]);

export interface ImportChange<Answer extends SavedAnswer = SavedAnswer> {
  readonly same: string;
  readonly carryOut: (operationId: (step: number) => string) => Promise<Answer>;
}

export const changeProblem = (error: Error | null): string =>
  isUnknownOutcome(error) ? PAGE_WORDS.notKnown : PAGE_WORDS.notDone;

export function useImportChange<Answer extends SavedAnswer = SavedAnswer>({
  onSaved,
  onOutOfDate,
  onFailed,
}: {
  onSaved?: (saved: Answer) => Promise<void> | void;
  onOutOfDate?: () => Promise<void>;
  onFailed?: () => void;
}) {
  const known = useRef<{ readonly same: string; readonly ids: string[] }>(null);

  return useMutation({
    mutationFn: async ({ same, carryOut }: ImportChange<Answer>) => {
      if (known.current?.same !== same) {
        known.current = { same, ids: [] };
      }

      const { ids } = known.current;

      return await carryOut((step) => (ids[step] ??= crypto.randomUUID()));
    },
    retry: (count, error) => isUnknownOutcome(error) && count < REPEATS,
    retryDelay: (count) => FIRST_WAIT_MS * 2 ** count,
    onError: async (error) => {
      const partlySaved = (known.current?.ids.length ?? 0) > 1;

      if (!isUnknownOutcome(error)) {
        known.current = null;
      }

      if (
        partlySaved ||
        isWithdrawn(error) ||
        isOutOfDate(error) ||
        FIELD_REFUSALS.has(refusalOf(error)?.code)
      ) {
        await onOutOfDate?.();
      } else {
        onFailed?.();
      }
    },
    onSuccess: async (saved) => {
      known.current = null;
      await onSaved?.(saved);
    },
  });
}
