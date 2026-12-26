import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { Button } from "@asym/ui/components/shadcn/button";
import { Checkbox } from "@asym/ui/components/shadcn/checkbox";
import { DataGrid } from "@asym/ui/components/shadcn/data-grid";
import type { DataGridColumn } from "@asym/ui/components/shadcn/data-grid";
import { FieldLabel } from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@asym/ui/components/shadcn/select";
import { useEffect, useLayoutEffect, useState } from "react";
import { z } from "zod";

import { UnsavedCorrection } from "./correction-draft";
import type { CorrectionDraft } from "./correction-draft";
import { changedAt, editRows, refusalOf } from "./import-api";
import type { ReviewRow, RowEdit, RowGroup } from "./import-api";
import { Cells } from "./row-values";
import { Notice, Problem, TryAgain } from "./parts";
import { changeProblem, useImportChange } from "./use-import-change";

import { runDetached } from "@/lib/detached";

type Result = Awaited<ReturnType<typeof editRows>>;

type Replace = Extract<RowEdit, { action: "replace" }>;

function savedWords(action: RowEdit["action"], count: number) {
  if (action === "fix" || action === "replace") {
    return "Fix saved. Check the rows again when you finish.";
  }

  if (action === "undo") {
    return "Last fix undone.";
  }

  if (action === "restore") {
    return "Row put back.";
  }

  return count === 1 ? "One row left out." : `${count} rows left out.`;
}

export function useRowEdits({
  view,
  refresh,
  current,
  editable,
  rows,
  correction,
  group,
  onRowAccess,
}: {
  view: ImportAnswer;
  refresh: () => Promise<void>;
  current: boolean;
  editable: boolean;
  rows: readonly ReviewRow[];
  correction: CorrectionDraft;
  group: RowGroup;
  onRowAccess: (current: boolean) => void;
}) {
  const announce = useStatusAnnouncer();

  const [done, setDone] = useState<{
    revision: number;
    undo: string | undefined;
    said: string;
  }>();

  const [preview, setPreview] = useState<{
    revision: number;
    request: Replace;
    overBudget: boolean;
    changed: number;
  }>();

  const { draft, dismiss, keep } = correction;

  const change = useImportChange<Result>({
    importId: view.id,
    onOutOfDate: refresh,
    onRowAccess,
  });

  const planRevision = view.plan?.revision ?? 0;
  const waiting = done !== undefined && done.revision > view.revision;
  const busy = change.isPending || !current || waiting || !editable;
  const { reset, isIdle } = change;

  useEffect(() => {
    if (!editable && !isIdle) {
      reset();
    }
  }, [editable, isIdle, reset]);

  if (!editable && (preview || done)) {
    setPreview(undefined);
    setDone(undefined);
  }

  const send = (request: RowEdit) => {
    if (
      busy ||
      (draft &&
        (request.action !== "fix" || draft.planRevision !== planRevision))
    ) {
      return;
    }

    setPreview(undefined);
    const expectedRevision = view.revision;
    change.mutate(
      {
        same: JSON.stringify([expectedRevision, planRevision, request]),
        carryOut: async (operationId) => {
          const id = operationId(0);

          let result: Result;

          try {
            result = await editRows(
              {
                importId: view.id,
                operationId: id,
                expectedRevision,
              },
              planRevision,
              request,
            );
          } catch (error) {
            if (
              request.action === "fix" &&
              error instanceof Error &&
              (changedAt(error) ||
                refusalOf(error)?.code === "changed_elsewhere")
            ) {
              keep(request);
            }

            throw error;
          }

          if (request.action === "replace" && request.preview) {
            setPreview({
              revision: expectedRevision,
              request,
              changed: result.changed,
              overBudget: result.overBudget === true,
            });
            announce(
              result.overBudget
                ? `${result.changed} cells match. Narrow the search to save this change.`
                : `${result.changed} cells will change.`,
            );

            return result;
          }

          dismiss();

          const undo =
            (request.action === "fix" || request.action === "replace") &&
            result.operationRevision === expectedRevision + 1 &&
            result.revision === result.operationRevision
              ? id
              : undefined;

          const said = savedWords(request.action, result.changed);

          setDone({ revision: result.revision, said, undo });
          announce(said);

          return result;
        },
      },
      {
        onSuccess: () => {
          if (!(request.action === "replace" && request.preview)) {
            runDetached(refresh());
          }
        },
      },
    );
  };

  const time = changedAt(change.error);

  const winner =
    draft && current
      ? rows
          .find((row) => row.row === draft.row)
          ?.repairs?.find((cell) => cell.column === draft.column)
      : undefined;

  const withheld = winner?.value === null;

  useLayoutEffect(() => {
    if (withheld) {
      dismiss();
      reset();
    }
  }, [dismiss, reset, withheld]);

  const latest =
    draft &&
    draft.planRevision === planRevision &&
    view.revision > draft.revision
      ? (winner?.value ?? undefined)
      : undefined;

  const undo = done?.undo;

  const feedback = (
    <>
      {done ? <p className="text-sm font-medium">{done.said}</p> : null}
      {waiting && !change.isPending ? (
        <Notice
          title="Your change was saved."
          nextStep="Refresh to see the latest rows."
        >
          <TryAgain query={{ refetch: refresh }} />
        </Notice>
      ) : null}
      {time ? (
        <Notice
          title={`A colleague changed this import at ${new Date(time).toLocaleString()}.`}
          nextStep="Check the latest rows before trying again."
        >
          <TryAgain query={{ refetch: refresh }} />
        </Notice>
      ) : (
        <Problem error={change.error} otherwise={changeProblem(change.error)}>
          <TryAgain query={{ refetch: refresh }} />
        </Problem>
      )}
      {editable &&
      !withheld &&
      draft &&
      draft.planRevision === planRevision &&
      group === "needs_fixing" &&
      (view.plan?.needsFixing ?? 0) > 0 ? (
        <UnsavedCorrection
          draft={draft}
          busy={busy}
          latest={latest}
          retry={
            latest === undefined
              ? undefined
              : () =>
                  send({
                    action: "fix",
                    row: draft.row,
                    column: draft.column,
                    seen: latest,
                    value: draft.value,
                  })
          }
          dismiss={() => {
            dismiss();
            change.reset();
          }}
        />
      ) : null}
      {editable && undo && done?.revision === view.revision ? (
        <Button
          className="self-start"
          type="button"
          disabled={busy}
          variant="outline"
          onClick={() => send({ action: "undo", undoOperationId: undo })}
        >
          Undo last fix
        </Button>
      ) : null}
    </>
  );

  return {
    busy: busy || draft !== undefined,
    send,
    feedback,
    preview: preview?.revision === view.revision ? preview : undefined,
  };
}

type Edits = ReturnType<typeof useRowEdits>;

type Repair = NonNullable<ReviewRow["repairs"]>[number] & {
  row: number;
  problem: string;
};

function FindAndReplace({ cells, edits }: { cells: Repair[]; edits: Edits }) {
  const names = new Map(
    cells
      .filter((cell) => cell.value !== null)
      .map((cell) => [cell.column, cell.label]),
  );

  const [selected, setSelected] = useState<number>();
  const [find, setFind] = useState("");
  const [replacement, setReplacement] = useState("");
  const [whole, setWhole] = useState(false);
  const [matchCase, setMatchCase] = useState(false);

  const column =
    selected !== undefined && names.has(selected)
      ? selected
      : names.keys().next().value;

  if (column === undefined) {
    return null;
  }

  const request: Replace = {
    action: "replace",
    column,
    find,
    replacement,
    whole,
    matchCase,
    preview: true,
  };

  const count =
    JSON.stringify(edits.preview?.request) === JSON.stringify(request)
      ? edits.preview?.changed
      : undefined;

  const hasChanges = (count ?? 0) > 0;

  const items = [...names].map(([value, label]) => ({
    value,
    label: `${label} (column ${value})`,
  }));

  return (
    <div
      role="group"
      aria-label="Find and replace"
      className="flex min-w-0 flex-col gap-3 rounded-xl border p-3"
    >
      <p className="text-sm font-medium">Find and replace</p>
      <p className="text-sm text-muted-foreground">
        Search all problem cells in one column, including other pages.
      </p>
      <div className="grid min-w-0 gap-3 sm:grid-cols-3">
        <div className="flex min-w-0 flex-col gap-2">
          <FieldLabel htmlFor="repair-column">Column</FieldLabel>
          <Select
            items={items}
            value={column}
            onValueChange={(value) => setSelected(value ?? undefined)}
          >
            <SelectTrigger id="repair-column">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {items.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex min-w-0 flex-col gap-2">
          <FieldLabel htmlFor="find-cell">Find</FieldLabel>
          <Input
            id="find-cell"
            value={find}
            onChange={(event) => setFind(event.target.value)}
          />
        </div>
        <div className="flex min-w-0 flex-col gap-2">
          <FieldLabel htmlFor="replacement-cell">Replace with</FieldLabel>
          <Input
            id="replacement-cell"
            value={replacement}
            onChange={(event) => setReplacement(event.target.value)}
          />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <FieldLabel>
          <Checkbox checked={whole} onCheckedChange={setWhole} />
          Whole cell
        </FieldLabel>
        <FieldLabel>
          <Checkbox checked={matchCase} onCheckedChange={setMatchCase} />
          Match case
        </FieldLabel>
        {count === undefined ? (
          <Button
            type="button"
            disabled={edits.busy || !find}
            variant="outline"
            onClick={() => edits.send(request)}
          >
            Count changes
          </Button>
        ) : null}
        {count === 0 ? <p className="text-sm">No cells would change.</p> : null}
        {hasChanges && edits.preview?.overBudget ? (
          <p>
            {count} cells match. This change is too large to save at once.
            Narrow the search or split the file.
          </p>
        ) : null}
        {hasChanges && !edits.preview?.overBudget ? (
          <Button
            type="button"
            disabled={edits.busy}
            onClick={() => edits.send({ ...request, preview: false })}
          >
            Replace in {count} {count === 1 ? "cell" : "cells"}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export function ProblemGrid({
  rows,
  edits,
}: {
  rows: readonly ReviewRow[];
  edits: Edits;
}) {
  const cells = rows.flatMap((row) =>
    (row.repairs ?? []).map((repair, index) => ({
      ...repair,
      row: row.row,
      problem: row.problems[index]?.happened ?? "",
    })),
  );

  const columns: DataGridColumn<Repair>[] = [
    {
      id: "row",
      header: "Row",
      accessorKey: "row",
      editable: false,
      width: 72,
    },
    {
      id: "label",
      header: "Column",
      accessorKey: "label",
      editable: false,
      width: 144,
    },
    {
      id: "value",
      header: "Value in your file",
      accessorKey: "value",
      width: 218,
      cellLabel: (cell) => `${cell.label}, row ${cell.row}`,
      canEdit: (cell) => cell.value !== null && !edits.busy,
    },
    {
      id: "problem",
      header: "Problem",
      accessorKey: "problem",
      editable: false,
      width: 350,
      renderCell: (cell) => (
        <span className="block px-3 py-2 text-sm wrap-anywhere">
          {cell.problem}
        </span>
      ),
    },
    {
      id: "exclude",
      header: "Leave out",
      accessorKey: "row",
      editable: false,
      width: 270,
      renderCell: (cell) => (
        <div className="flex flex-wrap items-center gap-2 p-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={edits.busy}
            onClick={() => edits.send({ action: "exclude", row: cell.row })}
          >
            Leave out row {cell.row}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={edits.busy}
            aria-label={`All like this. Leave out all rows with this problem in ${cell.label}, column ${cell.column}`}
            onClick={() =>
              edits.send({
                action: "excludeGroup",
                column: cell.column,
                problem: cell.code,
              })
            }
          >
            All like this
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <FindAndReplace cells={cells} edits={edits} />
      <p className="text-sm text-muted-foreground">
        Press Enter on a value to edit it. Press Enter to save or Escape to
        cancel. “All like this” leaves out every row with that problem in the
        same column. Open a row’s details below the grid to check the other
        values and see how to fix it.
      </p>
      <DataGrid
        data={cells}
        columns={columns}
        className="min-w-0"
        config={{
          label: "Problem cells",
          enableSelection: false,
          enableRowDelete: false,
          enableRowAdd: false,
          enableSearch: false,
          enableSort: false,
          enableFilter: false,
          enablePaste: false,
          enableCopy: false,
          enableUndo: false,
          virtualizeRows: false,
          rowHeight: 76,
        }}
        callbacks={{
          onCellChange: (index, id, value) => {
            const cell = cells[index];
            const edited = z.string().safeParse(value);

            if (
              id === "value" &&
              cell &&
              cell.value !== null &&
              edited.success
            ) {
              edits.send({
                action: "fix",
                row: cell.row,
                column: cell.column,
                seen: cell.value,
                value: edited.data,
              });
            }
          },
        }}
      />
      <div className="flex flex-col gap-2 text-sm">
        {rows.map((row) => (
          <details key={row.row} className="rounded-xl border p-3">
            <summary className="cursor-pointer font-medium">
              Row {row.row} details
            </summary>
            <div className="mt-2 flex flex-col gap-2">
              {row.problems.map(({ label, happened, nextStep }, i) => (
                <div key={`${row.repairs?.[i]?.column}/${label}/${happened}`}>
                  <p className="wrap-anywhere">
                    {label}: {happened}
                  </p>
                  <p className="wrap-anywhere">{nextStep}</p>
                </div>
              ))}
              {row.cells !== null && row.cells.length > 0 ? (
                <Cells row={row.row} cells={row.cells} />
              ) : null}
            </div>
          </details>
        ))}
      </div>
    </div>
  );
}
