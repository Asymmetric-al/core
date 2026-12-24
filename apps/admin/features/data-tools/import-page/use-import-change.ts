import type { SavedAnswer } from "@asym/api/admin/imports-migration/import-answers";
import { PAGE_WORDS } from "@asym/api/admin/imports-migration/import-words";
import { useMutation } from "@tanstack/react-query";
import { useRef } from "react";

import { refusalOf } from "./import-api";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";

const REPEATS = 3;
const FIRST_WAIT_MS = 500;

export interface ImportChange {
  readonly same: string;
  readonly carryOut: (
    operationId: (step: number) => string,
  ) => Promise<SavedAnswer>;
}

export const changeProblem = (error: Error | null): string =>
  isUnknownOutcome(error) ? PAGE_WORDS.notKnown : PAGE_WORDS.notDone;

export function useImportChange({
  onSaved,
  onOutOfDate,
}: {
  onSaved: (saved: SavedAnswer) => Promise<void> | void;
  onOutOfDate?: () => Promise<void>;
}) {
  const known = useRef<{ readonly same: string; readonly ids: string[] }>(null);

  return useMutation({
    mutationFn: async ({ same, carryOut }: ImportChange) => {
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

      if (partlySaved || refusalOf(error)?.code === "changed_elsewhere") {
        await onOutOfDate?.();
      }
    },
    onSuccess: async (saved) => {
      known.current = null;
      await onSaved(saved);
    },
  });
}
