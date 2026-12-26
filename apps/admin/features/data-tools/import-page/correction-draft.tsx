import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";
import { Button } from "@asym/ui/components/shadcn/button";
import { useState } from "react";

import type { RowEdit } from "./import-api";

type Fix = Extract<RowEdit, { action: "fix" }>;

interface Draft extends Pick<Fix, "row" | "column" | "value"> {
  fileId: string;
  mappingVersion: number;
  revision: number;
  planRevision: number;
}

export function useCorrectionDraft(
  view: ImportAnswer | undefined,
  clear: boolean,
) {
  const [draft, setDraft] = useState<Draft>();
  const mapping = view?.prepared?.mapping;
  const fileId = mapping?.fileId;
  const mappingVersion = mapping?.version;

  const visible = (column: number) =>
    view !== undefined &&
    !view.hidden &&
    !view.confirmed &&
    view.prepared?.file &&
    mapping?.confirmed &&
    mapping.columns.some(
      (item) =>
        item.column === column &&
        item.field !== null &&
        !item.refused &&
        !item.doubt,
    );

  const fits =
    draft &&
    fileId === draft.fileId &&
    mappingVersion === draft.mappingVersion &&
    visible(draft.column);

  if (draft && (clear || (view !== undefined && !fits))) {
    setDraft(undefined);
  }

  return {
    draft: fits && !clear ? draft : undefined,
    dismiss: () => setDraft(undefined),
    keep: ({ row, column, value }: Fix) => {
      if (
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
      }
    },
  };
}

export type CorrectionDraft = ReturnType<typeof useCorrectionDraft>;

export function UnsavedCorrection({
  draft,
  dismiss,
  latest,
  retry,
  busy,
}: {
  draft: Draft;
  dismiss: () => void;
  latest?: string | undefined;
  retry?: () => void;
  busy?: boolean;
}) {
  return (
    <div className="flex flex-col gap-2 text-sm">
      <p className="font-medium">
        Your unsaved edit for row {draft.row}, column {draft.column}
      </p>
      <dl className="grid gap-2 wrap-anywhere">
        <div>
          <dt>Your value</dt>
          <dd className="whitespace-pre-wrap">{draft.value || "Empty"}</dd>
        </div>
        {latest === undefined ? null : (
          <div>
            <dt>Saved value</dt>
            <dd className="whitespace-pre-wrap">{latest || "Empty"}</dd>
          </div>
        )}
      </dl>
      {retry === undefined ? (
        <p>
          A colleague changed this import. You can copy your value and review
          the checked rows.
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {retry && latest !== draft.value ? (
          <Button type="button" disabled={busy} onClick={retry}>
            Save my value
          </Button>
        ) : null}
        <Button type="button" variant="outline" onClick={dismiss}>
          Dismiss my edit
        </Button>
      </div>
    </div>
  );
}
