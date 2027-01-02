import type { ClearAction } from "@asym/api/admin/imports-migration/column-labels";
import type {
  ImportAnswer,
  SavedAnswer,
} from "@asym/api/admin/imports-migration/import-answers";
import {
  CLEAR_NOTES,
  CLEAR_WORDS,
  MODE_WORDS,
  PAGE_WORDS,
} from "@asym/api/admin/imports-migration/import-words";
import { registerUnsavedWork } from "@asym/database/unsaved-work";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import { askBeforeUnload } from "./choice-saves";
import type { ClearPress } from "./column-clear";
import type { ModeColumn } from "./column-modes";
import { clearColumn } from "./import-api";
import { fitOf } from "./kept-step";
import { showsOwnChanges } from "./own-changes";
import type { ImportChange } from "./use-import-change";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";
import { runDetached } from "@/lib/detached";

interface UnsavedClear {
  readonly column: number;
  readonly label: string;
  readonly fit: string | undefined;
  readonly action: ClearAction;
  readonly same: string;
  readonly words: string;
}

const NONE: readonly UnsavedClear[] = [];

const unsavedKey = (importId: string) =>
  ["data-tools", "clears-not-saved", importId] as const;

const isAtStake = (
  { column, label, clear }: ModeColumn,
  own: UnsavedClear,
): boolean =>
  column === own.column &&
  label === own.label &&
  clear?.may.includes(own.action) === true;

export interface ColumnClears {
  readonly waits: boolean;
  readonly held: string | undefined;
  readonly unsaved: (column: ModeColumn) => string | undefined;
  readonly press: (column: ModeColumn, press: ClearPress) => void;
}

export function useColumnClears({
  view,
  waits,
  held,
  told,
  save,
}: {
  view: ImportAnswer;
  waits: boolean;
  held: string | undefined;
  told: string | undefined;
  save: (asked: ImportChange, onSaved: () => void) => Promise<SavedAnswer>;
}): ColumnClears {
  const client = useQueryClient();
  const announce = useStatusAnnouncer();
  const queryKey = unsavedKey(view.id);
  const mapping = view.prepared?.mapping;
  const fit = mapping ? fitOf(mapping) : undefined;

  const { data: unsaved = NONE } = useQuery<readonly UnsavedClear[]>({
    queryKey,
    queryFn: skipToken,
    gcTime: Number.POSITIVE_INFINITY,
  });

  const columns = view.hidden ? null : view.columnModes;

  const ended = columns
    ? unsaved.filter(
        (own) =>
          own.fit !== fit || !columns.some((each) => isAtStake(each, own)),
      )
    : NONE;

  useEffect(() => {
    if (ended.length > 0) {
      client.setQueryData<readonly UnsavedClear[]>(
        unsavedKey(view.id),
        (before = NONE) => before.filter((each) => !ended.includes(each)),
      );
    }
  }, [client, ended, view.id]);

  const note = (column: number, ...now: readonly UnsavedClear[]) => {
    client.setQueryData<readonly UnsavedClear[]>(queryKey, (before = NONE) => [
      ...before.filter((each) => each.column !== column),
      ...now,
    ]);
  };

  return {
    waits: waits || held !== undefined,
    held,
    unsaved: (shown) => {
      const own = unsaved.find(
        (each) => !ended.includes(each) && isAtStake(shown, each),
      );

      return own === undefined || own.same === told ? undefined : own.words;
    },
    press: ({ column, label, clear }, { action, seen }) => {
      const same = `clear/${view.revision}/${column}/${action}`;
      const asked = { column, label, fit, action, same };

      if (held !== undefined || !showsOwnChanges(client, view)) {
        if (seen !== undefined) {
          note(column, { ...asked, words: CLEAR_NOTES.notSaved });
        }

        return;
      }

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

      note(column);

      const saving = save(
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
          onUnsaved: (error) => {
            note(column, {
              ...asked,
              words: isUnknownOutcome(error)
                ? PAGE_WORDS.notKnown
                : CLEAR_NOTES.notSaved,
            });
          },
        },
        () => {
          announce("");
          announce(action === "confirm" ? CLEAR_WORDS.saved : MODE_WORDS.saved);
        },
      );

      const stopAsking = askBeforeUnload();
      const release = registerUnsavedWork(() => true);

      const finish = async () => {
        await Promise.allSettled([saving]);
        stopAsking();
        release();
      };

      runDetached(finish());
    },
  };
}
