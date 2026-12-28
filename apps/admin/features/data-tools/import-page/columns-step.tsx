import {
  COLUMN_WORDS,
  columnsLeftOut,
  columnParts,
  moreColumns,
} from "@asym/api/admin/imports-migration/import-words";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import {
  FieldDescription,
  FieldError,
  FieldLegend,
  FieldSet,
} from "@asym/ui/components/shadcn/field";
import { RadioGroup } from "@asym/ui/components/shadcn/radio-group";
import { useCallback, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { ColumnCard } from "./column-card";
import {
  canLeaveOut,
  choiceFor,
  decideColumn,
  nameOf,
  openPoints,
} from "./column-decisions";
import type { DecidedColumn, OpenPoint } from "./column-decisions";
import { IdProblems } from "./id-report";
import { checkRows, confirmColumns, readImport } from "./import-api";
import type { ColumnChoice, Edit, GivenRules } from "./import-api";
import type { Decision, KeptColumns, Mapping } from "./kept-step";
import { LeaveOutSeveral } from "./leave-out-several";
import { Choice, SubmitButton } from "./parts";
import { answerBefore, SourceQuestion, sourceOf } from "./source-question";
import type { PreparedStepProps } from "./step-props";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";

const NO_PROBLEMS: Parameters<typeof IdProblems>[0]["problems"] = [];

const FROM_SERVICE = "yes";
const NOT_FROM_SERVICE = "no";

function serviceChoice(answer: boolean | undefined) {
  if (answer === undefined) {
    return null;
  }

  return answer ? FROM_SERVICE : NOT_FROM_SERVICE;
}

function AddressSource({
  id,
  answer,
  missing,
  onAnswer,
}: {
  id: string;
  answer: boolean | undefined;
  missing: boolean;
  onAnswer: (answer: boolean) => void;
}) {
  return (
    <div data-address-source className="rounded-lg border p-4">
      <FieldSet>
        <FieldLegend id={id} variant="label">
          {COLUMN_WORDS.addressSource}
        </FieldLegend>
        <FieldDescription id={`${id}-note`}>
          {COLUMN_WORDS.addressSourceNote}
        </FieldDescription>
        <RadioGroup
          aria-labelledby={id}
          aria-describedby={missing ? `${id}-note ${id}-missing` : `${id}-note`}
          aria-invalid={missing}
          value={serviceChoice(answer)}
          onValueChange={(value: string) => {
            onAnswer(value === FROM_SERVICE);
          }}
        >
          <Choice id={`${id}-yes`} value={FROM_SERVICE}>
            {COLUMN_WORDS.fromService}
          </Choice>
          <Choice id={`${id}-no`} value={NOT_FROM_SERVICE}>
            {COLUMN_WORDS.notFromService}
          </Choice>
        </RadioGroup>
        {missing ? (
          <FieldError id={`${id}-missing`}>
            {COLUMN_WORDS.answerFirst}
          </FieldError>
        ) : null}
      </FieldSet>
    </div>
  );
}

function RefusedColumns({
  columns,
  problemsOf,
}: {
  columns: Mapping["columns"];
  problemsOf: (column: number) => Parameters<typeof IdProblems>[0]["problems"];
}) {
  const id = useId();

  return columns.length === 0 ? null : (
    <section aria-labelledby={id} className="flex flex-col gap-2 text-sm">
      <h4 id={id} className="font-medium">
        {COLUMN_WORDS.leftOut}
      </h4>
      <ul className="list-disc pl-5">
        {columns.map((each) => (
          <li key={each.column} className="wrap-anywhere">
            {nameOf(each)}
            {[each.refused?.happened, each.refused?.nextStep].map((text) =>
              text === undefined ? null : (
                <p key={text} className="text-muted-foreground">
                  {text}
                </p>
              ),
            )}
            <IdProblems problems={problemsOf(each.column)} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function BeforeNext({
  id,
  points,
  decided,
}: {
  id: string;
  points: readonly OpenPoint[];
  decided: readonly DecidedColumn[];
}) {
  const open = new Set(points.flatMap(({ columns }) => columns));
  const limit = 5;

  const summary =
    open.size > limit
      ? decided.filter(({ column }) => open.has(column.column)).slice(0, limit)
      : [];

  const shown =
    summary.length === 0
      ? points
      : points.filter(({ columns }) => columns.length === 0);

  return points.length === 0 ? null : (
    <section
      id={id}
      aria-labelledby={`${id}-heading`}
      tabIndex={-1}
      className="flex flex-col gap-2 rounded-lg border p-4 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <h4 id={`${id}-heading`} className="font-medium">
        {COLUMN_WORDS.beforeNext}
      </h4>
      <ul id={`${id}-items`} className="list-disc pl-5">
        {summary.map(({ column, name }) => (
          <li key={column.column} className="wrap-anywhere">
            <bdi>{name}</bdi>
          </li>
        ))}
        {summary.length > 0 ? (
          <li>{moreColumns(open.size - summary.length)}</li>
        ) : null}
        {shown.map(({ about, columns, words }, index) => (
          <li
            key={`${about}/${columns[0] ?? "all"}/${index}`}
            className="wrap-anywhere"
          >
            {words instanceof Object ? (
              <>
                {words.before}
                {columnParts(words.names).map(({ type, value }, part) =>
                  type === "element" ? (
                    <bdi key={`${part}/${value}`}>{value}</bdi>
                  ) : (
                    value
                  ),
                )}
                {words.after}
              </>
            ) : (
              words
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

const PLACES: Readonly<
  Record<OpenPoint["about"], (column: number | undefined) => string>
> = {
  field: (column) => `[data-column="${column}"]`,
  reason: (column) => `[data-column="${column}"] [data-reasons]`,
  twice: (column) => `[data-column="${column}"]`,
  rules: (column) => `[data-column="${column}"] [data-waits="true"]`,
  address: () => "[data-address-source]",
  source: () => '[data-question="source"]',
  file: () => "",
};

const ANY_CONTROL = '[role="radio"], [role="combobox"], button';

const FIRST: Readonly<Partial<Record<OpenPoint["about"], string>>> = {
  field: '[data-pick] [role="combobox"]',
  twice: '[role="radio"][aria-checked="true"]',
  source: "input:not([type=radio])",
};

function controlFor(
  form: HTMLElement,
  { about, columns }: OpenPoint,
): HTMLElement | null {
  const selector = PLACES[about](columns.at(about === "twice" ? -1 : 0));

  if (selector === "") {
    return null;
  }

  const place = form.querySelector<HTMLElement>(selector);

  if (place === null) {
    return null;
  }

  const first = FIRST[about];

  return (
    (first === undefined ? null : place.querySelector<HTMLElement>(first)) ??
    place.querySelector<HTMLElement>(ANY_CONTROL) ??
    place
  );
}

async function checkSavedRows(edit: Edit, previousVersion: number | undefined) {
  try {
    return await checkRows(edit);
  } catch (error) {
    if (!isUnknownOutcome(error) || previousVersion === undefined) {
      throw error;
    }

    const latest = await readImport(
      edit.importId,
      new AbortController().signal,
    ).catch(() => undefined);

    if (
      latest?.prepared?.mapping?.version === previousVersion + 1 &&
      latest.prepared.mapping.confirmed &&
      latest.revision > edit.expectedRevision &&
      (latest.plan !== null || latest.check?.state === "running")
    ) {
      return { importId: edit.importId, revision: latest.revision };
    }

    throw error;
  }
}

export function ColumnsStep({
  view,
  prepared,
  columns: { mapping, draft, keep, partSaved, allSaved, sourceBeforeSave },
  busy,
  change,
}: PreparedStepProps & { columns: KeptColumns }) {
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const announce = useStatusAnnouncer();
  const [asked, setAsked] = useState<readonly OpenPoint[]>([]);
  const { addressService: fromService } = draft;
  const { sources } = prepared;
  const answer = sources && (draft.source ?? answerBefore(sources));

  const refused = mapping.columns.filter((each) => each.refused !== undefined);

  const fieldsByKey = new Map(
    prepared.fields.map((field) => [field.key, field]),
  );

  const decided = mapping.columns.flatMap((each) =>
    each.empty || each.refused !== undefined
      ? []
      : [decideColumn(each, draft, fieldsByKey, prepared.country)],
  );

  const undecided = decided.filter(canLeaveOut);
  const required = prepared.fields.filter((field) => field.required);
  const asksAddress = decided.some(({ field }) => field?.address === true);

  const question =
    sources !== undefined &&
    answer !== undefined &&
    decided.some(
      ({ field }) => field !== undefined && sources.fields.includes(field.key),
    )
      ? { sources, answer }
      : undefined;

  const source = question && sourceOf(question.answer);

  const points = openPoints(decided, prepared, {
    address: asksAddress && fromService === undefined,
    source: question !== undefined && source === undefined,
  });

  const askedFor = (about: OpenPoint["about"]) =>
    new Set(
      asked.flatMap((point) => (point.about === about ? point.columns : [])),
    );

  const needed = askedFor("rules");
  const missingFields = askedFor("field");
  const missingReasons = askedFor("reason");

  const missing = new Set(
    points.flatMap(({ about, columns }) => {
      if (about !== "field" && about !== "reason") {
        return [];
      }

      const askedColumns = about === "field" ? missingFields : missingReasons;

      return columns.filter((column) => askedColumns.has(column));
    }),
  );

  const lacksDecision = missing.size > 0;

  const onDecide = useCallback(
    (column: number, decision: Decision) => {
      keep((before) => ({
        ...before,
        decisions: new Map(before.decisions).set(column, decision),
      }));

      setAsked((previous) =>
        previous.map((point) => ({
          ...point,
          columns: point.columns.filter((each) => each !== column),
        })),
      );
    },
    [keep, setAsked],
  );

  const onRules = useCallback(
    (column: number, given: GivenRules, token?: string) => {
      keep((before) => ({
        ...before,
        rules: new Map(before.rules).set(column, given),
        typed:
          token === undefined
            ? before.typed
            : new Map(before.typed).set(column, token),
      }));
    },
    [keep],
  );

  const problems = new Map(
    prepared.idReport?.map((each) => [each.column, each.problems]),
  );

  const problemsOf = (column: number) => problems.get(column) ?? NO_PROBLEMS;

  const goTo = (point: OpenPoint | undefined) => {
    const target =
      point === undefined || form.current === null
        ? null
        : controlFor(form.current, point);

    (
      target ??
      form.current?.querySelector<HTMLElement>(
        points.length === 0 ? '[type="submit"]' : `[id="${id}-open"]`,
      )
    )?.focus();
  };

  const send = () => {
    const addressService = asksAddress ? fromService : undefined;

    const originalSource =
      question && sourceOf(sourceBeforeSave ?? question.answer);

    const byColumn = new Map(decided.map((each) => [each.column.column, each]));

    const columns = mapping.columns.flatMap((each): readonly ColumnChoice[] => {
      if (each.refused !== undefined) {
        return [{ column: each.column, field: null }];
      }

      const found = byColumn.get(each.column);

      return found === undefined ? [] : [choiceFor(found)];
    });

    let recorded: Awaited<ReturnType<typeof confirmColumns>> | undefined;

    change({
      same: `columns/${JSON.stringify([view.id, mapping.fileId, mapping.headerRow, mapping.separator, columns, originalSource, addressService])}`,
      resume: true,
      carryOut: async (operationId) => {
        recorded ??= await confirmColumns(
          {
            importId: view.id,
            operationId: operationId(0),
            expectedRevision: view.revision,
          },
          columns,
          source,
          addressService,
        );

        const { importId } = recorded;
        const revision = view.revision + 1;
        partSaved(revision);

        const checked = await checkSavedRows(
          { importId, operationId: operationId(1), expectedRevision: revision },
          mapping.version,
        );

        allSaved(checked.revision);

        return checked;
      },
    });
  };

  return (
    <form
      ref={form}
      className="flex max-w-2xl flex-col gap-6"
      onSubmit={(event) => {
        event.preventDefault();

        if (busy) {
          return;
        }

        if (points.length === 0) {
          send();

          return;
        }

        flushSync(() => {
          setAsked(points);
        });
        goTo(points[0]);
      }}
    >
      {required.length === 0 ? null : (
        <div className="text-sm">
          <p id={`${id}-required`}>{COLUMN_WORDS.required}</p>
          <ul aria-labelledby={`${id}-required`} className="list-disc pl-5">
            {required.map(({ key, label }) => (
              <li key={key}>{label}</li>
            ))}
          </ul>
        </div>
      )}
      <p className="text-sm text-muted-foreground">
        {prepared.fields.length === 0
          ? COLUMN_WORDS.noFields
          : COLUMN_WORDS.confirmNote}
      </p>
      {undecided.length < 2 ? null : (
        <LeaveOutSeveral
          undecided={undecided}
          onLeaveOut={(columns, reason) => {
            flushSync(() => {
              keep((before) => ({
                ...before,
                decisions: new Map([
                  ...before.decisions,
                  ...columns.map((column): [number, Decision] => [
                    column,
                    { way: "leave", reason },
                  ]),
                ]),
              }));
            });
            announce(columnsLeftOut(columns.length));
            form.current
              ?.querySelector<HTMLElement>(`[id="${id}-open"], [type="submit"]`)
              ?.focus();
          }}
        />
      )}
      {decided.map((each) => {
        const { column } = each.column;

        return (
          <ColumnCard
            key={column}
            id={`${id}-${column}`}
            decided={each}
            fields={prepared.fields}
            problems={problemsOf(column)}
            hidden={view.hidden}
            missing={missing.has(column)}
            missingId={`${id}-missing`}
            needed={needed.has(column)}
            onDecide={onDecide}
            onRules={onRules}
          />
        );
      })}
      {asksAddress ? (
        <AddressSource
          id={`${id}-address-source`}
          answer={fromService}
          missing={
            asked.some((point) => point.about === "address") &&
            fromService === undefined
          }
          onAnswer={(next) => {
            keep((before) => ({ ...before, addressService: next }));
          }}
        />
      ) : null}
      {question === undefined ? null : (
        <SourceQuestion
          {...question}
          missing={
            asked.some((point) => point.about === "source") &&
            source === undefined
          }
          onAnswer={(next) => {
            keep((before) => ({ ...before, source: next }));
            setAsked(asked.filter(({ about }) => about !== "source"));
          }}
        />
      )}
      <RefusedColumns columns={refused} problemsOf={problemsOf} />
      {lacksDecision ? (
        <FieldError id={`${id}-missing`}>{COLUMN_WORDS.confirmEach}</FieldError>
      ) : null}
      <BeforeNext id={`${id}-open`} points={points} decided={decided} />
      <SubmitButton
        busy={busy}
        waits={points.length > 0}
        busyText={COLUMN_WORDS.checking}
        describedBy={
          points.length === 0
            ? undefined
            : `${id}-open-heading ${id}-open-items`
        }
      >
        {COLUMN_WORDS.next}
      </SubmitButton>
    </form>
  );
}
