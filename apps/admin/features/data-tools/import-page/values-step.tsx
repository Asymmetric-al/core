import type { ValuesAnswer } from "@asym/api/admin/imports-migration/import-answers";
import {
  VALUE_WORDS,
  columnValuesLabel,
  matchValueLabel,
  rowsWithValue,
} from "@asym/api/admin/imports-migration/import-words";
import { FilterBar } from "@asym/ui/components/primitives/filter-bar";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { Button } from "@asym/ui/components/shadcn/button";
import { DataTableResponsive } from "@asym/ui/components/shadcn/data-table";
import type { ColumnDef } from "@asym/ui/components/shadcn/data-table";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@asym/ui/components/shadcn/select";
import { useQuery } from "@tanstack/react-query";
import { useId, useLayoutEffect, useRef, useState } from "react";

import type { RefObject } from "react";
import { chooseValue, importKey, readValues } from "./import-api";
import { optionColumns } from "./kept-step";
import { Notice, TryAgain } from "./parts";
import { PLAIN_TABLE } from "./row-values";
import type { StepProps } from "./step-props";
import { UnsavedNotice } from "./unsaved-notice";
import { useValueSearch } from "./use-value-search";

type Value = ValuesAnswer["values"][number];

interface Choice extends Value {
  readonly label: string;
  readonly choices: { value: string; label: string }[];
  readonly busy: boolean;
  readonly locked: boolean;
  readonly select: (optionId: string | null) => void;
}

const LEAVE = "leave";
const matchKey = (id: string | null) => (id === null ? LEAVE : `option/${id}`);

function Pick({ value }: { value: Choice }) {
  const { decided, optionId, label, source, choices, select, locked, busy } =
    value;

  const current = decided ? matchKey(optionId) : null;

  if (locked) {
    return (
      <span className="wrap-anywhere">
        {choices.find((item) => item.value === current)?.label ??
          VALUE_WORDS.choose}
      </span>
    );
  }

  return (
    <Select
      items={choices}
      value={current}
      wrapLabels
      readOnly={busy}
      onValueChange={(picked) => {
        if (!busy && picked !== null && picked !== current) {
          select(picked === LEAVE ? null : picked.slice("option/".length));
        }
      }}
    >
      <SelectTrigger
        data-value-row={value.row}
        aria-label={matchValueLabel(source, label)}
        className="w-full"
      >
        <SelectValue placeholder={VALUE_WORDS.choose} />
      </SelectTrigger>
      <SelectContent>
        {choices.map(({ value: key, label: name }) => (
          <SelectItem key={key} value={key}>
            {name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function Source({ value }: { value: string }) {
  return (
    <bdi className="block font-medium whitespace-pre-wrap wrap-anywhere">
      {value}
    </bdi>
  );
}

const COLUMNS: ColumnDef<Choice>[] = [
  {
    id: "source",
    header: VALUE_WORDS.source,
    cell: ({ row }) => <Source value={row.original.source} />,
  },
  {
    id: "rows",
    header: VALUE_WORDS.count,
    cell: ({ row }) => row.original.rows,
  },
  {
    id: "option",
    header: VALUE_WORDS.choice,
    cell: ({ row }) => <Pick value={row.original} />,
  },
];

const NARROW = {
  renderCard: ({ original }: { original: Choice }) => (
    <div className="flex min-w-0 flex-col gap-2">
      <Source value={original.source} />
      <span className="text-muted-foreground">
        {rowsWithValue(original.rows)}
      </span>
      <Pick value={original} />
    </div>
  ),
};

export interface PendingValue {
  readonly column: number;
  readonly row: number;
  readonly source: string;
  readonly revision: number;
  readonly optionId: string | null;
}

interface LastChoice {
  readonly error: Error | null;
  readonly takeChoice: (
    column: number,
    revision: number,
  ) => PendingValue | null;
  readonly rememberChoice: (item: PendingValue) => void;
  readonly heading: RefObject<HTMLHeadingElement | null>;
  readonly failedChoice: string | undefined;
  readonly showSaved: () => void;
}

interface PageProps extends StepProps, LastChoice {
  readonly header: string;
  readonly column: number;
  readonly reload: () => void;
}

function ColumnValues({
  header,
  column,
  view,
  busy,
  change,
  reload,
  error,
  takeChoice,
  rememberChoice,
  heading,
  failedChoice,
  showSaved,
}: PageProps) {
  const id = useId();
  const { typed, setTyped, search } = useValueSearch();
  const [pages, setPages] = useState<number[]>([]);
  const after = pages.at(-1) ?? 0;

  const [choice, setChoice] = useState<{
    row: number;
    source: string;
    optionId: string | null;
  }>();

  const section = useRef<HTMLElement>(null);
  const announce = useStatusAnnouncer();

  const { data, isError, refetch } = useQuery({
    queryKey: [
      ...importKey(view.id, view.hidden),
      "values",
      view.revision,
      column,
      after,
      search,
    ],
    queryFn: async ({ signal }) =>
      await readValues(view.id, column, after, search, signal),
    gcTime: 0,
    retry: false,
  });

  useLayoutEffect(() => {
    if (busy || !data) {
      return;
    }

    const last = takeChoice(column, data.revision);

    if (!last) {
      return;
    }

    const saved = data.values.find(
      (item) => item.row === last.row && item.source === last.source,
    );

    if (saved?.decided && saved.optionId === last.optionId) {
      announce(VALUE_WORDS.saved);
    }

    requestAnimationFrame(() => {
      if (
        document.activeElement === document.body ||
        document.activeElement === heading.current
      ) {
        section.current
          ?.querySelector<HTMLButtonElement>(`[data-value-row="${last.row}"]`)
          ?.focus();
      }
    });
  }, [data, busy, announce, column, takeChoice, heading]);

  const choices = [
    ...(data?.options.map(({ id: key, label }) => ({
      value: matchKey(key),
      label,
    })) ?? []),
    { value: LEAVE, label: VALUE_WORDS.leave },
  ];

  const failure = failedChoice?.startsWith(`value/${column}/`) ? error : null;

  const kept =
    failure &&
    choice &&
    choices.some(({ value }) => value === matchKey(choice.optionId)) &&
    !view.prepared?.mapping?.hasEdits
      ? choice
      : undefined;

  const rows = data?.values.map((item): Choice => ({
    ...item,
    ...(kept &&
      kept.row === item.row &&
      kept.source === item.source && {
        optionId: kept.optionId,
        decided: true,
      }),
    label: data.label,
    choices,
    busy,
    locked: view.prepared?.mapping?.hasEdits === true,
    select: (optionId) => {
      setChoice({ row: item.row, source: item.source, optionId });
      rememberChoice({
        column,
        row: item.row,
        source: item.source,
        revision: data.revision,
        optionId,
      });
      announce(VALUE_WORDS.saving);
      change({
        same: `value/${column}/${JSON.stringify([view.id, data.revision, item.row, optionId])}`,
        carryOut: async (operationId) =>
          await chooseValue(
            {
              importId: view.id,
              operationId: operationId(0),
              expectedRevision: data.revision,
            },
            column,
            item.row,
            optionId,
          ),
      });
    },
  }));

  const failed =
    isError || (data !== undefined && data.revision !== view.revision);

  const unsaved =
    kept && !failed
      ? rows?.find(
          (item) => item.row === kept.row && item.source === kept.source,
        )
      : undefined;

  const next = data?.nextAfterRow ?? null;
  const title = columnValuesLabel(data?.label ?? header);

  return (
    <section
      ref={section}
      aria-labelledby={id}
      className="flex min-w-0 flex-col gap-3"
    >
      <h4 id={id} className="font-medium wrap-anywhere">
        {title}
      </h4>
      {failure && data ? (
        <UnsavedNotice
          error={failure}
          changedMeanwhile={false}
          hasUnsaved={unsaved !== undefined}
          busy={busy}
          onSave={() => unsaved?.select(unsaved.optionId)}
          onShowSaved={showSaved}
        />
      ) : null}
      <FilterBar
        search={{
          value: typed,
          label: VALUE_WORDS.search,
          placeholder: VALUE_WORDS.search,
          onChange: (input) => {
            setTyped(input.slice(0, 200));
            setPages([]);
          },
        }}
      />
      {!failed && !data ? <p role="status">{VALUE_WORDS.loading}</p> : null}
      {failed ? (
        <Notice title={VALUE_WORDS.failed} nextStep={VALUE_WORDS.reload}>
          <TryAgain
            query={{
              refetch: async () => {
                reload();
                await refetch();
              },
            }}
          />
        </Notice>
      ) : null}
      {!failed && rows && rows.length > 0 ? (
        <DataTableResponsive
          label={title}
          columns={COLUMNS}
          data={rows}
          config={PLAIN_TABLE}
          mobileCardConfig={NARROW}
        />
      ) : null}
      {!failed && rows?.length === 0 ? (
        <p>{search === "" ? VALUE_WORDS.empty : VALUE_WORDS.noResults}</p>
      ) : null}
      {pages.length > 0 || next !== null ? (
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            disabled={pages.length === 0 || busy}
            onClick={() => setPages(pages.slice(0, -1))}
          >
            {VALUE_WORDS.previous}
          </Button>
          <Button
            variant="outline"
            disabled={next === null || busy}
            onClick={() => {
              if (next !== null) {
                setPages([...pages, next]);
              }
            }}
          >
            {VALUE_WORDS.next}
          </Button>
        </div>
      ) : null}
    </section>
  );
}

export function ValuesStep({
  checkAgain,
  review,
  reload,
  ...step
}: StepProps &
  LastChoice & {
    readonly checkAgain: () => void;
    readonly review: () => void;
    readonly reload: () => void;
  }) {
  const { view, busy } = step;
  const checked = view.plan !== null;

  return (
    <>
      <p>{VALUE_WORDS.explain}</p>
      <p className="text-sm text-muted-foreground">{VALUE_WORDS.omitted}</p>
      {view.prepared?.mapping?.hasEdits ? <p>{VALUE_WORDS.edited}</p> : null}
      {optionColumns(view).map(({ column, field, header }) => (
        <ColumnValues
          key={JSON.stringify([column, field])}
          {...step}
          header={header}
          column={column}
          reload={reload}
        />
      ))}
      {checked ? null : <p>{VALUE_WORDS.changed}</p>}
      <Button
        type="button"
        className="self-start"
        disabled={busy || step.error !== null}
        onClick={checked ? review : checkAgain}
      >
        {checked ? VALUE_WORDS.review : VALUE_WORDS.check}
      </Button>
    </>
  );
}
