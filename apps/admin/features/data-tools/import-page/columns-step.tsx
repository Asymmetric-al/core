import {
  COLUMN_WORDS,
  columnsLeftOut,
} from "@asym/api/admin/imports-migration/import-words";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import {
  FieldDescription,
  FieldError,
  FieldLegend,
  FieldSet,
} from "@asym/ui/components/shadcn/field";
import { RadioGroup } from "@asym/ui/components/shadcn/radio-group";
import { useId, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { ColumnCard } from "./column-card";
import {
  canLeaveOut,
  choiceFor,
  decideColumn,
  nameOf,
  openPoints,
} from "./column-decisions";
import type { OpenPoint } from "./column-decisions";
import { IdProblems } from "./id-report";
import { checkRows, confirmColumns, readImport } from "./import-api";
import type { ColumnChoice, Edit } from "./import-api";
import type { Decision, KeptColumns, Mapping } from "./kept-step";
import { LeaveOutSeveral } from "./leave-out-several";
import { Choice, SubmitButton } from "./parts";
import { answerBefore, SourceQuestion, sourceOf } from "./source-question";
import type { PreparedStepProps } from "./step-props";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";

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
}: {
  id: string;
  points: readonly OpenPoint[];
}) {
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
      <ul className="list-disc pl-5">
        {points.map(({ words }) => (
          <li key={words} className="wrap-anywhere">
            {words}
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
  columns: { mapping, draft, keep, partSaved, allSaved },
  busy,
  change,
}: PreparedStepProps & { columns: KeptColumns }) {
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const announce = useStatusAnnouncer();
  const [asked, setAsked] = useState<readonly OpenPoint[]>([]);
  const { decisions, rules, typed, addressService: fromService } = draft;
  const { sources } = prepared;
  const answer = sources && (draft.source ?? answerBefore(sources));

  const refused = mapping.columns.filter((each) => each.refused !== undefined);

  const decided = mapping.columns.flatMap((each) =>
    each.empty || each.refused !== undefined
      ? []
      : [decideColumn(each, draft, prepared)],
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

  const wasAsked = (about: OpenPoint["about"], column?: number) =>
    asked.some(
      (point) =>
        point.about === about &&
        (column === undefined || point.columns.includes(column)),
    );

  const settle = (column: number) => {
    setAsked(
      asked.map((point) => ({
        ...point,
        columns: point.columns.filter((each) => each !== column),
      })),
    );
  };

  const isMissing = (column: number) =>
    points.some(
      ({ about, columns }) =>
        (about === "field" || about === "reason") &&
        columns.includes(column) &&
        wasAsked(about, column),
    );

  const lacksDecision = decided.some(({ column }) => isMissing(column.column));

  const problemsOf = (column: number) =>
    prepared.idReport?.find((each) => each.column === column)?.problems ?? [];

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

    const columns = mapping.columns.flatMap((each): readonly ColumnChoice[] => {
      if (each.refused !== undefined) {
        return [{ column: each.column, field: null }];
      }

      const found = decided.find(({ column }) => column === each);

      return found === undefined ? [] : [choiceFor(found)];
    });

    let recorded: Awaited<ReturnType<typeof confirmColumns>> | undefined;

    change({
      same: `columns/${JSON.stringify([view.id, mapping.fileId, mapping.headerRow, mapping.separator, columns, source, addressService])}`,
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
              keep({
                ...draft,
                decisions: new Map([
                  ...decisions,
                  ...columns.map((column): [number, Decision] => [
                    column,
                    { way: "leave", reason },
                  ]),
                ]),
              });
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
            missing={isMissing(column)}
            missingId={`${id}-missing`}
            needed={wasAsked("rules", column)}
            onDecide={(decision) => {
              keep({
                ...draft,
                decisions: new Map(decisions).set(column, decision),
              });
              settle(column);
            }}
            onRules={(given, token) => {
              keep({
                ...draft,
                rules: new Map(rules).set(column, given),
                typed:
                  token === undefined
                    ? typed
                    : new Map(typed).set(column, token),
              });
            }}
          />
        );
      })}
      {asksAddress ? (
        <AddressSource
          id={`${id}-address-source`}
          answer={fromService}
          missing={wasAsked("address") && fromService === undefined}
          onAnswer={(next) => {
            keep({ ...draft, addressService: next });
          }}
        />
      ) : null}
      {question === undefined ? null : (
        <SourceQuestion
          {...question}
          missing={wasAsked("source") && source === undefined}
          onAnswer={(next) => {
            keep({ ...draft, source: next });
            setAsked(asked.filter(({ about }) => about !== "source"));
          }}
        />
      )}
      <RefusedColumns columns={refused} problemsOf={problemsOf} />
      {lacksDecision ? (
        <FieldError id={`${id}-missing`}>{COLUMN_WORDS.confirmEach}</FieldError>
      ) : null}
      <BeforeNext id={`${id}-open`} points={points} />
      <SubmitButton
        busy={busy}
        waits={points.length > 0}
        busyText={COLUMN_WORDS.checking}
        describedBy={points.length === 0 ? undefined : `${id}-open`}
      >
        {COLUMN_WORDS.next}
      </SubmitButton>
    </form>
  );
}
