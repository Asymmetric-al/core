import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";
import {
  cellName,
  cellsWillChange,
  columnChoice,
  CORRECTION_WORDS,
  leaveOutAlike,
  leaveOutRow,
  replaceIn,
  REVIEW_WORDS,
  rowDetails,
  rowsNowLeftOut,
  tooManyToReplace,
} from "@asym/api/admin/imports-migration/import-words";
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
import { useQueryClient } from "@tanstack/react-query";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { RefObject } from "react";
import { z } from "zod";

import { UnsavedCorrection } from "./correction-draft";
import type { CorrectionDraft } from "./correction-draft";
import { changedAt, editRows, refusalOf } from "./import-api";
import type { ReviewRow, RowEdit, RowGroup } from "./import-api";
import { isOnItsWay } from "./own-changes";
import { Cells } from "./row-values";
import { Notice, Problem, TryAgain } from "./parts";
import { isWithdrawn } from "./polling";
import { changeProblem, Content, useImportChange } from "./use-import-change";

type Result = Awaited<ReturnType<typeof editRows>>;

type Replace = Extract<RowEdit, { action: "replace" }>;

const lostToAnother = (error: Error): boolean =>
  changedAt(error) !== undefined ||
  refusalOf(error)?.code === "changed_elsewhere";

function savedWords(action: RowEdit["action"], count: number) {
  if (action === "fix" || action === "replace") {
    return CORRECTION_WORDS.fixSaved;
  }

  if (action === "undo") {
    return CORRECTION_WORDS.fixUndone;
  }

  if (action === "restore") {
    return CORRECTION_WORDS.putBack;
  }

  return rowsNowLeftOut(count);
}

export function useRowEdits({
  view,
  refresh,
  current,
  editable,
  rows,
  correction,
  group,
  heading,
  isChanging,
  onRowAccess,
}: {
  view: ImportAnswer;
  refresh: () => Promise<void>;
  current: boolean;
  editable: boolean;
  rows: readonly ReviewRow[];
  correction: CorrectionDraft;
  group: RowGroup;
  heading: RefObject<HTMLHeadingElement | null>;
  isChanging: boolean;
  onRowAccess: (current: boolean) => void;
}) {
  const client = useQueryClient();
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

  const { draft, dismiss, giveUp, keep, onTry } = correction;
  const [kept, setKept] = useState<Error>();

  const change = useImportChange<Result & { preview?: boolean }>({
    importId: view.id,
    onSaved: (result) => (result.preview ? undefined : refresh()),
    onOutOfDate: refresh,
    onRowAccess,
    movesUp: true,
  });

  const planRevision = view.plan?.revision ?? 0;
  const waiting = done !== undefined && done.revision > view.revision;
  const busy = isChanging || !current || waiting || !editable;

  if (!editable && (preview || done)) {
    setPreview(undefined);
    setDone(undefined);
  }

  const send = (request: RowEdit) => {
    if (
      busy ||
      isOnItsWay(client, view.id) ||
      (draft &&
        (request.action !== "fix" || draft.planRevision !== planRevision))
    ) {
      return;
    }

    setPreview(undefined);

    if (request.action === "fix") {
      onTry();
    }

    const expectedRevision = view.revision;
    change.mutate({
      same: `edit/${expectedRevision}/${planRevision}`,
      content: new Content(JSON.stringify(request)),
      losesNothing: request.action === "replace" && request.preview,
      keep: (error) => {
        const isKept =
          request.action === "fix" &&
          !isWithdrawn(error) &&
          keep(request, lostToAnother(error));

        if (isKept) {
          setKept(error);
        }

        return isKept;
      },
      carryOut: async (operationId) => {
        const id = operationId(0);

        const result = await editRows(
          {
            importId: view.id,
            operationId: id,
            expectedRevision,
          },
          planRevision,
          request,
        );

        if (request.action === "replace" && request.preview) {
          setPreview({
            revision: expectedRevision,
            request,
            changed: result.changed,
            overBudget: result.overBudget === true,
          });
          announce(
            result.overBudget
              ? tooManyToReplace(result.changed)
              : cellsWillChange(result.changed),
          );

          return { ...result, preview: true };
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
    });
  };

  const isGivenUp = draft === undefined && change.error === kept;
  const error = isGivenUp ? null : change.error;
  const isLate = changedAt(error) !== undefined;

  const winner =
    draft && current
      ? rows
          .find((row) => row.row === draft.row)
          ?.repairs?.find((cell) => cell.column === draft.column)
      : undefined;

  const withheld = winner?.value === null;
  const mustGiveUp = withheld && !isChanging;

  const onWithheld = useEffectEvent(() => {
    giveUp();
  });

  useLayoutEffect(() => {
    if (mustGiveUp) {
      onWithheld();
    }
  }, [mustGiveUp]);

  const latest =
    draft &&
    draft.planRevision === planRevision &&
    view.revision > draft.revision
      ? (winner?.value ?? undefined)
      : undefined;

  const isSavedAnyway =
    draft !== undefined && latest === draft.value && !isChanging;

  const onSavedAnyway = useEffectEvent(dismiss);

  useLayoutEffect(() => {
    if (isSavedAnyway) {
      onSavedAnyway();
    }
  }, [isSavedAnyway]);

  const undo = done?.undo;

  const isAsking =
    editable &&
    !withheld &&
    draft?.planRevision === planRevision &&
    group === "needs_fixing" &&
    (view.plan?.needsFixing ?? 0) > 0;

  const [offersRetry, setOffersRetry] = useState(false);
  const canRetry = latest !== undefined;

  if (canRetry !== offersRetry && (canRetry || !busy)) {
    setOffersRetry(canRetry);
  }

  const offersUndo =
    editable && undo !== undefined && done?.revision === view.revision;

  const offered = [
    isAsking,
    isAsking && offersRetry,
    offersUndo,
    preview !== undefined,
  ].filter(Boolean).length;

  const before = useRef(offered);

  useEffect(() => {
    if (offered < before.current && document.activeElement === document.body) {
      heading.current?.focus();
    }

    before.current = offered;
  }, [heading, offered]);

  const feedback = (
    <>
      {done ? <p className="text-sm font-medium">{done.said}</p> : null}
      {waiting && !change.isPending ? (
        <Notice
          title={CORRECTION_WORDS.changeSaved}
          nextStep={CORRECTION_WORDS.seeLatest}
        >
          <TryAgain query={{ refetch: refresh }} />
        </Notice>
      ) : null}
      <Problem
        error={error}
        otherwise={changeProblem(error)}
        nextStep={isLate ? CORRECTION_WORDS.checkLatest : undefined}
      >
        <TryAgain query={{ refetch: refresh }} />
      </Problem>
      {draft && isAsking ? (
        <UnsavedCorrection
          importId={view.id}
          draft={draft}
          busy={busy}
          isChanging={isChanging}
          latest={latest}
          offersRetry={offersRetry}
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
      {offersUndo ? (
        <Button
          className="self-start"
          type="button"
          disabled={busy}
          variant="outline"
          onClick={() => send({ action: "undo", undoOperationId: undo })}
        >
          {CORRECTION_WORDS.undoLast}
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
  nextStep: string;
};

function Counted({
  count,
  isTooMany,
  busy,
  onReplace,
}: {
  count: number;
  isTooMany: boolean;
  busy: boolean;
  onReplace: () => void;
}) {
  const result = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (document.activeElement === document.body) {
      result.current?.focus();
    }
  }, []);

  return (
    <div
      ref={result}
      tabIndex={-1}
      className="rounded-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      {count === 0 ? (
        <p className="text-sm">{CORRECTION_WORDS.noChanges}</p>
      ) : null}
      {count > 0 && isTooMany ? <p>{tooManyToReplace(count)}</p> : null}
      {count > 0 && !isTooMany ? (
        <Button type="button" disabled={busy} onClick={onReplace}>
          {replaceIn(count)}
        </Button>
      ) : null}
    </div>
  );
}

function FindAndReplace({
  names,
  first,
  edits,
}: {
  names: ReadonlyMap<number, string>;
  first: number | undefined;
  edits: Edits;
}) {
  const [selected, setSelected] = useState<number>();
  const [find, setFind] = useState("");
  const [replacement, setReplacement] = useState("");
  const [whole, setWhole] = useState(false);
  const [matchCase, setMatchCase] = useState(false);

  const column =
    selected !== undefined && names.has(selected)
      ? selected
      : (first ?? names.keys().next().value);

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

  const items = [...names].map(([value, label]) => ({
    value,
    label: columnChoice(label, value),
  }));

  return (
    <div
      role="group"
      aria-label={CORRECTION_WORDS.findAndReplace}
      className="flex min-w-0 flex-col gap-3 rounded-xl border p-3"
    >
      <p className="text-sm font-medium">{CORRECTION_WORDS.findAndReplace}</p>
      <p className="text-sm text-muted-foreground">
        {CORRECTION_WORDS.findWhere}
      </p>
      <div className="grid min-w-0 gap-3 sm:grid-cols-3">
        <div className="flex min-w-0 flex-col gap-2">
          <FieldLabel htmlFor="repair-column">
            {CORRECTION_WORDS.column}
          </FieldLabel>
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
          <FieldLabel htmlFor="find-cell">{CORRECTION_WORDS.find}</FieldLabel>
          <Input
            id="find-cell"
            value={find}
            onChange={(event) => setFind(event.target.value)}
          />
        </div>
        <div className="flex min-w-0 flex-col gap-2">
          <FieldLabel htmlFor="replacement-cell">
            {CORRECTION_WORDS.replaceWith}
          </FieldLabel>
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
          {CORRECTION_WORDS.wholeCell}
        </FieldLabel>
        <FieldLabel>
          <Checkbox checked={matchCase} onCheckedChange={setMatchCase} />
          {CORRECTION_WORDS.matchCase}
        </FieldLabel>
        {count === undefined ? (
          <Button
            type="button"
            disabled={edits.busy || !find}
            variant="outline"
            onClick={() => edits.send(request)}
          >
            {CORRECTION_WORDS.countChanges}
          </Button>
        ) : (
          <Counted
            count={count}
            isTooMany={edits.preview?.overBudget === true}
            busy={edits.busy}
            onReplace={() => edits.send({ ...request, preview: false })}
          />
        )}
      </div>
    </div>
  );
}

export function ProblemGrid({
  names,
  rows,
  edits,
}: {
  names: ReadonlyMap<number, string>;
  rows: readonly ReviewRow[];
  edits: Edits;
}) {
  const grid = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!edits.busy) {
      grid.current
        ?.querySelector('[role="gridcell"]:focus')
        ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    }
  }, [edits.busy]);

  const cells = rows.flatMap((row) =>
    (row.repairs ?? []).map((repair, index) => ({
      ...repair,
      row: row.row,
      problem: row.problems[index]?.happened ?? "",
      nextStep: row.problems[index]?.nextStep ?? "",
    })),
  );

  const columns: DataGridColumn<Repair>[] = [
    {
      id: "row",
      header: CORRECTION_WORDS.row,
      accessorKey: "row",
      editable: false,
      width: 72,
    },
    {
      id: "label",
      header: CORRECTION_WORDS.column,
      accessorKey: "label",
      editable: false,
      width: 144,
    },
    {
      id: "value",
      header: CORRECTION_WORDS.valueInFile,
      accessorKey: "value",
      width: 218,
      cellLabel: (cell) => cellName(cell.label, cell.row),
      canEdit: (cell) => cell.value !== null && !edits.busy,
    },
    {
      id: "problem",
      header: REVIEW_WORDS.problem,
      accessorKey: "problem",
      editable: false,
      width: 350,
      renderCell: (cell) => (
        <div className="px-3 py-2 text-sm wrap-anywhere">
          <p>{cell.problem}</p>
          <p className="text-muted-foreground">{cell.nextStep}</p>
        </div>
      ),
    },
    {
      id: "exclude",
      header: CORRECTION_WORDS.leaveOut,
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
            {leaveOutRow(cell.row)}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={edits.busy}
            aria-label={leaveOutAlike(cell.label, cell.column)}
            onClick={() =>
              edits.send({
                action: "excludeGroup",
                column: cell.column,
                problem: cell.code,
              })
            }
          >
            {CORRECTION_WORDS.allLikeThis}
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div ref={grid} className="flex min-w-0 flex-col gap-3">
      <FindAndReplace
        names={names}
        first={
          cells.find(({ column, value }) => value !== null && names.has(column))
            ?.column
        }
        edits={edits}
      />
      <p className="text-sm text-muted-foreground">
        {CORRECTION_WORDS.gridHelp}
      </p>
      <DataGrid
        data={cells}
        columns={columns}
        className="min-w-0"
        config={{
          label: CORRECTION_WORDS.problemCells,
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
              {rowDetails(row.row)}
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
