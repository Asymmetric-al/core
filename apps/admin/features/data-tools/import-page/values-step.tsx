import type { ValuesAnswer } from "@asym/api/admin/imports-migration/import-answers";
import {
  VALUE_WORDS,
  alsoWrittenAs,
  columnParts,
  columnValuesLabel,
  matchValueLabel,
  rowsWithValue,
  savedChoiceIs,
  showFewerSpellings,
  showFewerSpellingsFor,
  showMoreSpellings,
  showMoreSpellingsFor,
  valuesShown,
} from "@asym/api/admin/imports-migration/import-words";
import { FilterBar } from "@asym/ui/components/primitives/filter-bar";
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
import { useId, useLayoutEffect, useState } from "react";
import type { ReactNode } from "react";

import { importKey, readValues } from "./import-api";
import { optionColumns } from "./kept-step";
import type { OwnPicks } from "./own-picks";
import { Notice, TryAgain } from "./parts";
import { isWithdrawn } from "./polling";
import { PLAIN_TABLE } from "./row-values";
import type { StepProps } from "./step-props";
import { NotSaved } from "./unsaved-notice";
import { useSayShown } from "./use-say-shown";
import { useValueSearch } from "./use-value-search";

type Value = ValuesAnswer["values"][number];

interface Choice extends Value {
  readonly label: string;
  readonly choices: { value: string; label: string }[];
  readonly busy: boolean;
  readonly noteId: string;
  readonly alsoId: string | undefined;
  readonly saved: string | undefined;
  readonly select: (optionId: string | null, option: string) => void;
}

const LEAVE = "leave";
const matchKey = (id: string | null) => (id === null ? LEAVE : `option/${id}`);

function Pick({ value }: { value: Choice }) {
  const {
    alsoId,
    busy,
    choices,
    decided,
    label,
    noteId,
    optionId,
    saved,
    source,
  } = value;

  const current = decided ? matchKey(optionId) : null;

  const told = [alsoId, saved === undefined ? undefined : noteId]
    .filter((id) => id !== undefined)
    .join(" ");

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Select
        items={choices}
        value={current}
        wrapLabels
        readOnly={busy}
        onValueChange={(key) => {
          const picked = choices.find((item) => item.value === key);

          if (!busy && picked !== undefined && key !== current) {
            value.select(
              key === LEAVE ? null : picked.value.slice("option/".length),
              picked.label,
            );
          }
        }}
      >
        <SelectTrigger
          aria-label={matchValueLabel(source, label)}
          aria-describedby={told === "" ? undefined : told}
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
      {saved === undefined ? null : (
        <NotSaved id={noteId} refused={undefined} saved={saved} />
      )}
    </div>
  );
}

const SHOWN_SPELLINGS = 5;

function Source({
  value: { alsoId, otherSpellings, source, spellings },
}: {
  value: Choice;
}) {
  const [expanded, setExpanded] = useState(false);
  const expandable = spellings.length > SHOWN_SPELLINGS;
  const hiddenCount = spellings.length - SHOWN_SPELLINGS;

  const shown =
    expanded || !expandable ? spellings : spellings.slice(0, SHOWN_SPELLINGS);

  const shownOthers = expanded || !expandable ? otherSpellings : shown.length;
  const { before, names } = alsoWrittenAs(shown, shownOthers);

  return (
    <div className="min-w-0">
      <bdi className="block font-medium whitespace-pre-wrap wrap-anywhere">
        {source}
      </bdi>
      {alsoId === undefined ? null : (
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <p
            id={alsoId}
            className="text-sm whitespace-normal wrap-anywhere text-muted-foreground"
          >
            {before}
            {columnParts(names).map(({ type, value }, part) =>
              type === "element" ? (
                <bdi key={`${part}/${value}`} className="whitespace-pre-wrap">
                  {value}
                </bdi>
              ) : (
                value
              ),
            )}
          </p>
          {expandable ? (
            <Button
              type="button"
              variant="link"
              size="inline"
              aria-expanded={expanded}
              aria-label={
                expanded
                  ? showFewerSpellingsFor(source)
                  : showMoreSpellingsFor(source, hiddenCount)
              }
              onClick={() => {
                setExpanded((open) => !open);
              }}
            >
              {expanded ? showFewerSpellings : showMoreSpellings(hiddenCount)}
            </Button>
          ) : null}
        </div>
      )}
    </div>
  );
}

const COLUMNS: ColumnDef<Choice>[] = [
  {
    id: "source",
    header: VALUE_WORDS.source,
    cell: ({ row }) => <Source value={row.original} />,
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
      <Source value={original} />
      <span className="text-muted-foreground">
        {rowsWithValue(original.rows)}
      </span>
      <Pick value={original} />
    </div>
  ),
};

interface ValuesProps extends Pick<StepProps, "busy" | "view"> {
  readonly picks: OwnPicks;
  readonly isHeld: boolean;
  readonly upTo: number;
  readonly onPicked: (isOnlyOne: boolean) => void;
  readonly reload: () => void;
  readonly reading: boolean;
}

const rowId = ({ row }: Choice) => String(row);

function ColumnValues({
  header,
  column,
  field,
  view,
  busy,
  picks: { values: own, drop, lost },
  isHeld,
  upTo,
  onPicked,
  reload,
  reading,
}: ValuesProps & {
  readonly header: string;
  readonly column: number;
  readonly field: string;
}) {
  const id = useId();
  const { typed, setTyped, search } = useValueSearch();
  const [pages, setPages] = useState<readonly number[]>();
  const after = pages?.at(-1) ?? 0;
  const place = `${after}/${search}`;

  const [last, setLast] = useState<{
    readonly place: string;
    readonly list: ValuesAnswer;
  }>();

  const { data, error, refetch } = useQuery({
    queryKey: [
      ...importKey(view.id, view.hidden),
      "values",
      view.revision,
      column,
      after,
      search,
    ],
    queryFn: async ({ signal }) => {
      try {
        return await readValues(view.id, column, after, search, signal);
      } catch (error_) {
        if (error_ instanceof Error && isWithdrawn(error_)) {
          reload();
        }

        throw error_;
      }
    },
    gcTime: 0,
    retry: false,
  });

  const isOther =
    data !== undefined &&
    (data.revision < view.revision || data.revision > upTo);

  const isWithheld = isWithdrawn(error);
  const newest = isOther || isWithheld ? undefined : data;

  if (
    newest === undefined
      ? isWithheld && last !== undefined
      : last?.list !== newest
  ) {
    setLast(newest && { place, list: newest });
  }

  const failed = isOther || (error !== null && !(isWithheld && reading));
  const list = !isOther && last?.place === place ? last.list : undefined;
  const mine = list && own.shownIn(column, list);
  const found = list && own.foundIn(column, list);
  const missed = list && own.missedIn(column, list);

  useLayoutEffect(() => {
    if (found !== undefined && found.length > 0) {
      drop(found);
    }

    for (const each of missed ?? []) {
      lost(each, each.seenIn);
    }
  });

  const choices = [
    ...(list?.options.map(({ id: key, label }) => ({
      value: matchKey(key),
      label,
    })) ?? []),
    { value: LEAVE, label: VALUE_WORDS.leave },
  ];

  const labelOf = ({
    decided,
    optionId,
  }: Pick<Value, "decided" | "optionId">) =>
    decided
      ? choices.find(({ value }) => value === matchKey(optionId))?.label
      : undefined;

  const rows = list?.values.map((item): Choice => {
    const kept = mine?.get(item.row);
    const picked = kept && { decided: true, optionId: kept.optionId };
    const saved = labelOf(item);

    return {
      ...item,
      ...(picked && labelOf(picked) !== undefined && picked),
      label: list.label,
      choices,
      busy,
      noteId: `${id}-${item.row}`,
      alsoId: item.spellings.length > 0 ? `${id}-${item.row}-also` : undefined,
      saved:
        isHeld && kept !== undefined && kept.savedIn === undefined
          ? savedChoiceIs(saved === undefined ? [] : [saved])
          : undefined,
      select: (optionId, option) => {
        onPicked(
          own.pick(
            { column, field, option, optionId, seenIn: list.revision },
            item,
          ),
        );
      },
    };
  });

  const next = list?.nextAfterRow ?? null;
  const isPaged = pages !== undefined || next !== null;
  const title = columnValuesLabel(list?.label ?? header);
  const none = search === "" ? VALUE_WORDS.empty : VALUE_WORDS.noResults;

  const shown =
    rows?.length === 0
      ? none
      : rows &&
        valuesShown(
          rows.length,
          isPaged ? (pages?.length ?? 0) + 1 : undefined,
        );

  useSayShown(place, shown);

  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-3">
      <h4 id={id} className="font-medium wrap-anywhere">
        {title}
      </h4>
      <FilterBar
        search={{
          value: typed,
          label: VALUE_WORDS.search,
          placeholder: VALUE_WORDS.search,
          onChange: (input) => {
            setTyped(input.slice(0, 200));
            setPages(undefined);
          },
        }}
      />
      {!failed && !list ? <p role="status">{VALUE_WORDS.loading}</p> : null}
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
      {rows && rows.length > 0 ? (
        <DataTableResponsive
          label={title}
          columns={COLUMNS}
          data={rows}
          getRowId={rowId}
          config={PLAIN_TABLE}
          mobileCardConfig={NARROW}
        />
      ) : null}
      {rows?.length === 0 ? <p>{none}</p> : null}
      {isPaged ? (
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            disabled={after === 0 || busy}
            focusableWhenDisabled
            onClick={() => setPages(pages?.slice(0, -1))}
          >
            {VALUE_WORDS.previous}
          </Button>
          <Button
            variant="outline"
            disabled={next === null || busy}
            focusableWhenDisabled
            onClick={() => {
              if (next !== null) {
                setPages([...(pages ?? []), next]);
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
  waits,
  statusId,
  checkAgain,
  review,
  children,
  ...step
}: ValuesProps & {
  readonly waits: boolean;
  readonly statusId: string;
  readonly checkAgain: () => void;
  readonly review: () => void;
  readonly children: ReactNode;
}) {
  const { view, busy } = step;
  const checked = view.plan !== null;
  const goOn = checked ? review : checkAgain;

  return (
    <>
      <p>{VALUE_WORDS.explain}</p>
      <p className="text-sm text-muted-foreground">{VALUE_WORDS.omitted}</p>
      {optionColumns(view).map(({ column, field, header }) =>
        field === null ? null : (
          <ColumnValues
            key={JSON.stringify([column, field])}
            {...step}
            header={header}
            column={column}
            field={field}
          />
        ),
      )}
      {checked ? null : <p>{VALUE_WORDS.changed}</p>}
      <Button
        type="button"
        className="self-start"
        aria-disabled={busy || waits ? true : undefined}
        aria-describedby={waits ? statusId : undefined}
        onClick={() => {
          if (!busy && !waits) {
            goOn();
          }
        }}
      >
        {checked ? VALUE_WORDS.review : VALUE_WORDS.check}
      </Button>
      {children}
    </>
  );
}
