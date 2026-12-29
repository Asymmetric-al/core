import type { SavedAnswer } from "@asym/api/admin/imports-migration/import-answers";
import { useLayoutEffect, useRef } from "react";

import { choiceFor, isComplete } from "./column-decisions";
import type { DecidedColumn } from "./column-decisions";
import { refusalOf, saveColumns, saveRowPick } from "./import-api";
import type { Edit } from "./import-api";
import type { Advice, KeptColumns, KeptRow, SentChoices } from "./kept-step";
import { sourceOf } from "./source-question";
import type { Prepared } from "./step-props";
import { useImportChange } from "./use-import-change";

import { runDetached } from "@/lib/detached";

const ABOUT_THE_CHOICE: ReadonlySet<string | undefined> = new Set([
  "column_refused",
  "columns_not_confirmed",
  "field_not_editable",
  "reason_not_usable",
  "request_refused",
  "restriction_blank",
  "restriction_repeated",
  "restriction_required",
  "source_name_not_usable",
  "source_not_named",
]);

export interface ChoiceSave {
  readonly same: string;
  readonly carryOut: (edit: Edit) => Promise<SavedAnswer>;
  readonly saved: (revision: number) => void;
  readonly refused: (advice: Advice) => void;
}

const isDue = (kept: {
  readonly isWriting?: boolean | undefined;
  readonly refused?: Advice | undefined;
}) => kept.isWriting !== true && kept.refused === undefined;

export function rowSave(row: KeptRow | null): ChoiceSave | undefined {
  const own = row?.unsaved;

  if (row === null || own === undefined || !isDue(own)) {
    return undefined;
  }

  const picked = {
    ...(own.headerRow !== undefined && { headerRow: own.headerRow }),
    ...(own.separator !== null && { separator: own.separator }),
  };

  return {
    same: `pick/${JSON.stringify([own.fit, picked])}`,
    carryOut: async (edit) => await saveRowPick(edit, picked),
    saved: (revision) => {
      row.saved(own, revision);
    },
    refused: (advice) => {
      row.refused(own, advice);
    },
  };
}

function columnsOf(
  { unsaved: { columns, source, address } }: KeptColumns,
  decided: readonly DecidedColumn[],
  sources: Prepared["sources"],
):
  | (Pick<SentChoices, "address" | "source"> & {
      readonly act: symbol;
      readonly found: readonly DecidedColumn[];
    })
  | undefined {
  const complete = decided.filter(isComplete);

  const first = complete.find(({ column: { column } }) => {
    const own = columns.get(column);

    return own !== undefined && isDue(own);
  });

  const act = first && columns.get(first.column.column)?.act;

  if (act !== undefined) {
    return {
      act,
      found: complete.filter(
        ({ column: { column } }) => columns.get(column)?.act === act,
      ),
    };
  }

  const ids = complete.filter(
    ({ field }) =>
      field !== undefined && sources?.fields.includes(field.key) === true,
  );

  if (
    source !== undefined &&
    isDue(source) &&
    sourceOf(source.answer) !== undefined &&
    ids.length > 0
  ) {
    return { act: source.act, found: ids, source };
  }

  const addresses = complete.filter(({ field }) => field?.address === true);

  return address !== undefined && isDue(address) && addresses.length > 0
    ? { act: address.act, found: addresses, address }
    : undefined;
}

export function columnsSave(
  columns: KeptColumns | null,
  decided: readonly DecidedColumn[],
  sources: Prepared["sources"],
  resetEdits: boolean,
): ChoiceSave | undefined {
  const next = columns && columnsOf(columns, decided, sources);

  if (columns === null || !next) {
    return undefined;
  }

  const { act, found, source, address } = next;
  const choices = found.map(choiceFor);
  const { unsaved } = columns;

  const sent: SentChoices = {
    source,
    address,
    columns: new Map(
      choices.flatMap((choice) => {
        const own = unsaved.columns.get(choice.column);

        return own === undefined ? [] : [[choice.column, { own, choice }]];
      }),
    ),
  };

  return {
    same: `choices/${JSON.stringify([columns.key, choices, source?.answer, address?.answer])}`,
    carryOut: async (edit) =>
      await saveColumns(
        edit,
        choices,
        source && sourceOf(source.answer),
        address?.answer,
        resetEdits,
      ),
    saved: (revision) => {
      columns.saved(sent, revision);
    },
    refused: (advice) => {
      columns.refused(act, advice);
    },
  };
}

export function useChoiceSaves({
  importId,
  revision,
  next,
  waits,
  refresh,
  onSaved,
  onRowAccess,
}: {
  importId: string;
  revision: number;
  next: ChoiceSave | undefined;
  waits: boolean;
  refresh: () => Promise<void>;
  onSaved: (revision: number) => void;
  onRowAccess: (current: boolean) => void;
}) {
  const own = useRef(0);
  const sending = useRef<Promise<void>>(null);
  const seen = useRef(0);

  const saving = useImportChange({
    importId,
    onRowAccess,
    onOutOfDate: refresh,
  });

  const { error, isPending, mutateAsync, reset } = saving;
  const lastSaved = saving.data?.revision ?? 0;

  useLayoutEffect(() => {
    if (waits || error !== null || sending.current !== null) {
      return;
    }

    if (next === undefined) {
      if (lastSaved > revision && lastSaved > seen.current) {
        seen.current = lastSaved;
        runDetached(refresh());
      }

      return;
    }

    const expectedRevision = Math.max(revision, own.current);

    const save = async () => {
      try {
        const answer = await mutateAsync({
          same: next.same,
          carryOut: async (operationId) =>
            await next.carryOut({
              importId,
              operationId: operationId(0),
              expectedRevision,
            }),
        });

        const saved = Math.min(answer.revision, expectedRevision + 1);
        own.current = saved;
        next.saved(saved);
        onSaved(saved);
      } catch (error_) {
        const refused = error_ instanceof Error ? refusalOf(error_) : undefined;

        if (refused !== undefined && ABOUT_THE_CHOICE.has(refused.code)) {
          next.refused({ happened: refused.error, nextStep: refused.nextStep });
          reset();
        }
      } finally {
        sending.current = null;
      }
    };

    sending.current = save();
  });

  return {
    error,
    isSaving: isPending || (next !== undefined && !waits && error === null),
    hasSaved: lastSaved > 0,
    letGo: reset,
    newest: async () => {
      await sending.current;

      return Math.max(revision, own.current);
    },
  };
}

export type ChoiceSaves = ReturnType<typeof useChoiceSaves>;
