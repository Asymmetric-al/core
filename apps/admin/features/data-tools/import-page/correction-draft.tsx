import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";
import {
  CORRECTION_WORDS,
  REVIEW_WORDS,
  unsavedEdit,
} from "@asym/api/admin/imports-migration/import-words";
import { Button } from "@asym/ui/components/shadcn/button";
import { useQueryClient } from "@tanstack/react-query";
import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import type { RowEdit } from "./import-api";
import { isOnItsWay, useIsChanging, useLostChanges } from "./own-changes";

type Fix = Extract<RowEdit, { action: "fix" }>;

interface Draft extends Pick<Fix, "row" | "column" | "value"> {
  fileId: string;
  mappingVersion: number;
  revision: number;
  planRevision: number;
}

export function correctableColumns({
  prepared,
}: ImportAnswer): ReadonlyMap<number, string> {
  const labels = new Map(
    prepared?.fields.map(({ key, label }) => [key, label]),
  );

  return new Map(
    prepared?.mapping?.columns.flatMap(
      ({ column, field, refused, doubt, rules }) => {
        const label = field === null ? undefined : labels.get(field);

        return label === undefined ||
          refused ||
          (doubt && rules?.override === undefined)
          ? []
          : [[column, label] as const];
      },
    ),
  );
}

export function useCorrectionDraft({
  importId,
  view,
  clear,
}: {
  importId: string;
  view: ImportAnswer | undefined;
  clear: boolean;
}) {
  const [draft, setDraft] = useState<Draft>();
  const [gone, setGone] = useState(0);
  const told = useRef(0);
  const isTrying = useRef(false);
  const isChanging = useIsChanging(importId);

  const { isLeft, lose, settle, comeBack } = useLostChanges(importId, {
    hasUnsaved: () => draft !== undefined && !isTrying.current,
    letGo: () => {
      told.current = gone;
      setDraft(undefined);
    },
  });

  const onGone = useEffectEvent(() => {
    if (gone > told.current) {
      told.current = gone;
      lose();
    }
  });

  useLayoutEffect(() => {
    if (gone > 0) {
      onGone();
    }
  }, [gone]);

  const mapping = view?.prepared?.mapping;
  const fileId = mapping?.fileId;
  const mappingVersion = mapping?.version;

  const visible = (column: number) =>
    view !== undefined &&
    !view.hidden &&
    !view.confirmed &&
    view.prepared?.file &&
    mapping?.confirmed &&
    correctableColumns(view).has(column);

  const fits =
    draft &&
    fileId === draft.fileId &&
    mappingVersion === draft.mappingVersion &&
    visible(draft.column);

  if (draft && clear) {
    setDraft(undefined);
  } else if (draft && view !== undefined && !fits && !isChanging) {
    setDraft(undefined);
    setGone(gone + 1);
  }

  return {
    draft: fits && !clear ? draft : undefined,
    onTry: () => {
      isTrying.current = true;
    },
    dismiss: () => {
      settle();
      setDraft(undefined);
    },
    giveUp: () => {
      if (comeBack()) {
        lose();
      }

      setDraft(undefined);
    },
    keep: ({ row, column, value }: Fix, isContested: boolean): boolean => {
      isTrying.current = false;

      if (
        isContested &&
        fileId &&
        mappingVersion !== undefined &&
        view?.plan &&
        visible(column)
      ) {
        setDraft({
          row,
          column,
          value,
          fileId,
          mappingVersion,
          revision: view.revision,
          planRevision: view.plan.revision,
        });
      } else if (draft === undefined) {
        return false;
      }

      if (isLeft.current) {
        lose();
      }

      return true;
    },
  };
}

export type CorrectionDraft = ReturnType<typeof useCorrectionDraft>;

export function UnsavedCorrection({
  importId,
  draft,
  dismiss,
  isChanging,
  latest,
  offersRetry,
  retry,
  busy,
}: {
  importId: string;
  draft: Draft;
  dismiss: () => void;
  isChanging: boolean;
  latest?: string | undefined;
  offersRetry?: boolean;
  retry?: (() => void) | undefined;
  busy?: boolean;
}) {
  const client = useQueryClient();

  return (
    <div className="flex flex-col gap-2 text-sm">
      <p className="font-medium">{unsavedEdit(draft.row, draft.column)}</p>
      <dl className="grid gap-2 wrap-anywhere">
        <div>
          <dt>{CORRECTION_WORDS.yourValue}</dt>
          <dd className="whitespace-pre-wrap">
            {draft.value || REVIEW_WORDS.empty}
          </dd>
        </div>
        {latest === undefined ? null : (
          <div>
            <dt>{CORRECTION_WORDS.savedValue}</dt>
            <dd className="whitespace-pre-wrap">
              {latest || REVIEW_WORDS.empty}
            </dd>
          </div>
        )}
      </dl>
      {retry === undefined ? <p>{CORRECTION_WORDS.copyYourValue}</p> : null}
      <div className="flex flex-wrap gap-2">
        {offersRetry ? (
          <Button
            type="button"
            aria-disabled={busy ? true : undefined}
            onClick={retry}
          >
            {CORRECTION_WORDS.saveYours}
          </Button>
        ) : null}
        <Button
          type="button"
          variant="outline"
          aria-disabled={isChanging ? true : undefined}
          onClick={() => {
            if (!isOnItsWay(client, importId)) {
              dismiss();
            }
          }}
        >
          {CORRECTION_WORDS.dismissYours}
        </Button>
      </div>
    </div>
  );
}
