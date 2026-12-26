import type { SavedAnswer } from "@asym/api/admin/imports-migration/import-answers";
import { PAGE_WORDS } from "@asym/api/admin/imports-migration/import-words";
import { useMutation } from "@tanstack/react-query";
import { useRef } from "react";

import { changedAt, importScope, refusalOf } from "./import-api";
import { isWithdrawn } from "./polling";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";

const REPEATS = 3;
const FIRST_WAIT_MS = 500;

export interface ImportChange<Answer extends SavedAnswer = SavedAnswer> {
  readonly same: string;
  readonly requiresRun?: boolean;
  readonly carryOut: (operationId: (step: number) => string) => Promise<Answer>;
}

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
  onSaved?: (saved: Answer) => Promise<void> | void;
  onOutOfDate?: () => Promise<void>;
  onFailed?: () => void;
  onRowAccess?: (current: boolean) => void;
  onRunRefused?: () => void;
}) {
  const known = useRef<{ readonly same: string; readonly ids: string[] }>(null);

  return useMutation({
    ...(importId && { mutationKey: importScope(importId) }),
    gcTime: 0,
    mutationFn: async ({ same, carryOut }: ImportChange<Answer>) => {
      if (known.current?.same !== same) {
        known.current = { same, ids: [] };
      }

      const { ids } = known.current;

      return await carryOut((step) => (ids[step] ??= crypto.randomUUID()));
    },
    retry: (count, error) => isUnknownOutcome(error) && count < REPEATS,
    retryDelay: (count) => FIRST_WAIT_MS * 2 ** count,
    onError: async (error, { requiresRun }) => {
      const partlySaved = (known.current?.ids.length ?? 0) > 1;

      if (!isUnknownOutcome(error)) {
        known.current = null;
      }

      if (
        requiresRun &&
        refusalOf(error)?.code === "access_refused" &&
        onRunRefused
      ) {
        onRunRefused();

        return;
      }

      if (isWithdrawn(error) && onRowAccess) {
        onRowAccess(false);

        return;
      }

      onFailed?.();

      if (
        partlySaved ||
        isWithdrawn(error) ||
        changedAt(error) !== undefined ||
        refusalOf(error)?.code === "changed_elsewhere"
      ) {
        await onOutOfDate?.();
      }
    },
    onSuccess: async (saved) => {
      known.current = null;
      await onSaved?.(saved);
    },
  });
}
