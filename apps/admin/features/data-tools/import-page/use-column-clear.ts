import type { ClearAction } from "@asym/api/admin/imports-migration/column-labels";
import type {
  ImportAnswer,
  SavedAnswer,
} from "@asym/api/admin/imports-migration/import-answers";
import {
  CLEAR_NOTES,
  CLEAR_WORDS,
  MODE_WORDS,
} from "@asym/api/admin/imports-migration/import-words";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import { askBeforeUnload } from "./choice-saves";
import type { ClearPress } from "./column-clear";
import type { ModeColumn } from "./column-modes";
import { clearColumn, importScope } from "./import-api";
import type { ImportChange } from "./use-import-change";

import { runDetached } from "@/lib/detached";

interface UnsavedClear {
  readonly column: number;
  readonly label: string;
  readonly fileId: string | undefined;
  readonly action: ClearAction;
  readonly same: string;
  readonly words: string;
}

const NONE: readonly UnsavedClear[] = [];

const isAtStake = ({ clear }: ModeColumn, action: ClearAction): boolean =>
  clear?.may.includes(action) === true ||
  (action === "take_back" && clear?.isOn === true);

export interface ColumnClears {
  readonly waits: boolean;
  readonly unsaved: (column: ModeColumn) => string | undefined;
  readonly press: (column: ModeColumn, press: ClearPress) => void;
}

export function useColumnClears({
  view,
  waits,
  last,
  isPending,
  send,
}: {
  view: ImportAnswer;
  waits: boolean;
  last: string | undefined;
  isPending: boolean;
  send: (asked: ImportChange, onSaved: () => void) => Promise<SavedAnswer>;
}): ColumnClears {
  const client = useQueryClient();
  const announce = useStatusAnnouncer();
  const queryKey = [...importScope(view.id), "clears-not-saved"];
  const fileId = view.prepared?.file?.id;
  const isSaving = isPending && last?.startsWith("clear/") === true;

  const { data: unsaved = NONE } = useQuery<readonly UnsavedClear[]>({
    queryKey,
    queryFn: skipToken,
  });

  useEffect(() => (isSaving ? askBeforeUnload() : undefined), [isSaving]);

  const note = (column: number, ...now: readonly UnsavedClear[]) => {
    client.setQueryData<readonly UnsavedClear[]>(queryKey, (before = NONE) => [
      ...before.filter((each) => each.column !== column),
      ...now,
    ]);
  };

  return {
    waits,
    unsaved: (shown) => {
      const own = unsaved.find(
        (each) =>
          each.column === shown.column &&
          each.label === shown.label &&
          each.fileId === fileId,
      );

      return own !== undefined &&
        own.same !== last &&
        isAtStake(shown, own.action)
        ? own.words
        : undefined;
    },
    press: ({ column, label, clear }, { action, seen }) => {
      const same = `clear/${view.revision}/${column}/${action}`;
      const asked = { column, label, fileId, action, same };

      if (seen !== undefined && seen.since !== clear?.since) {
        note(column, {
          ...asked,
          words:
            seen.values === clear?.values
              ? CLEAR_NOTES.matchesChanged
              : CLEAR_NOTES.changed,
        });

        return;
      }

      const save = async () => {
        try {
          await send(
            {
              same,
              isForColumn: true,
              carryOut: async (operationId) =>
                await clearColumn(
                  {
                    importId: view.id,
                    operationId: operationId(0),
                    expectedRevision: view.revision,
                  },
                  {
                    planRevision: view.plan?.revision ?? 0,
                    column,
                    action,
                    values: seen?.values ?? undefined,
                  },
                ),
            },
            () => {
              announce("");
              announce(
                action === "confirm" ? CLEAR_WORDS.saved : MODE_WORDS.saved,
              );
            },
          );
        } catch {
          note(column, { ...asked, words: CLEAR_NOTES.notSaved });
        }
      };

      note(column);
      runDetached(save());
    },
  };
}
