import {
  COLUMN_WORDS,
  columnsLeftOut,
  columnParts,
  DATE_FORMAT_WORDS,
  LEFT_OUT_WORDS,
  savedChoiceIs,
} from "@asym/api/admin/imports-migration/import-words";
import { Button } from "@asym/ui/components/shadcn/button";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import {
  FieldDescription,
  FieldError,
  FieldLegend,
  FieldSet,
} from "@asym/ui/components/shadcn/field";
import { RadioGroup } from "@asym/ui/components/shadcn/radio-group";
import { useCallback, useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import { flushSync } from "react-dom";

import { ColumnCard } from "./column-card";
import {
  canLeaveOut,
  decideColumn,
  choiceFor,
  hasSavedChoices,
  isComplete,
  nameOf,
  openPoints,
} from "./column-decisions";
import type {
  DecidedColumn,
  OfferedField,
  OpenPoint,
} from "./column-decisions";
import { IdProblems } from "./id-report";
import { checkRows, confirmColumns, readImport, refusalOf } from "./import-api";
import type { ColumnChoice } from "./import-api";
import type { Decision, KeptColumns, Mapping, SentChoices } from "./kept-step";
import { LeaveOutSeveral } from "./leave-out-several";
import { ResetEdits, Choice, SubmitButton } from "./parts";
import { answerBefore, SourceQuestion, sourceOf } from "./source-question";
import type { PreparedStepProps } from "./step-props";
import { NotSaved } from "./unsaved-notice";
import { Content } from "./use-import-change";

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
      <ul id={`${id}-items`} className="list-disc pl-5">
        {points.map(({ about, columns, words }, index) => (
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

function savedWords(
  { field, reason, rules }: Mapping["columns"][number],
  fields: ReadonlyMap<string, OfferedField>,
): string {
  if (field === null) {
    return savedChoiceIs(
      reason === undefined
        ? []
        : [COLUMN_WORDS.leaveOut, LEFT_OUT_WORDS[reason]],
    );
  }

  const format = rules?.dateFormat;

  return savedChoiceIs([
    fields.get(field)?.label ?? COLUMN_WORDS.lostFieldShort,
    ...(format === undefined ? [] : [DATE_FORMAT_WORDS[format]]),
  ]);
}

export function ColumnsStep({
  view,
  prepared,
  decided,
  columns: {
    mapping,
    draft,
    unsaved,
    hasDraft,
    decide,
    giveRules,
    finishWriting,
    answerSource,
    answerAddress,
    saved: markSaved,
    allSaved,
    sourceBeforeSave,
  },
  isHeld,
  resetEdits,
  onReset,
  newest,
  busy,
  change,
  children,
}: PreparedStepProps & {
  columns: KeptColumns;
  decided: readonly DecidedColumn[];
  isHeld: boolean;
  resetEdits: boolean;
  onReset: (isChosen: boolean) => void;
  children: ReactNode;
}) {
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const announce = useStatusAnnouncer();
  const [asked, setAsked] = useState<readonly OpenPoint[]>([]);
  const [hasOwnSource] = useState(unsaved.source !== undefined);
  const { addressService: fromService } = draft;
  const { sources } = prepared;
  const answer = sources && (draft.source ?? answerBefore(sources));

  const needsReview = mapping.hasEdits === true && !resetEdits && hasDraft;
  const refused = mapping.columns.filter((each) => each.refused !== undefined);

  const fieldsByKey = new Map(
    prepared.fields.map((field) => [field.key, field]),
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

  const source = answer && sourceOf(answer);

  const stableSource =
    source !== undefined && "id" in source && source.id === sources?.chosen;

  const offer = !view.hidden && stableSource ? mapping.offer : undefined;
  const [accepted, setAccepted] = useState<typeof offer>();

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
      decide([column], decision);

      setAsked((previous) =>
        previous.map((point) => ({
          ...point,
          columns: point.columns.filter((each) => each !== column),
        })),
      );
    },
    [decide, setAsked],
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

  const send = (
    answers: readonly DecidedColumn[],
    remembered?: typeof offer,
  ) => {
    const addressService = answers.some(({ field }) => field?.address)
      ? fromService
      : undefined;

    const originalSource = answer && sourceOf(sourceBeforeSave ?? answer);

    const byColumn = new Map(answers.map((each) => [each.column.column, each]));

    const columns = mapping.columns.flatMap((each): readonly ColumnChoice[] => {
      if (each.refused !== undefined) {
        return [{ column: each.column, field: null }];
      }

      const found = byColumn.get(each.column);

      return found === undefined ? [] : [choiceFor(found)];
    });

    const choices = new Map(columns.map((choice) => [choice.column, choice]));

    const sent: SentChoices = {
      source: unsaved.source,
      address: unsaved.address,
      columns: new Map(
        [...unsaved.columns].flatMap(([column, own]) => {
          const choice = choices.get(column);

          return choice === undefined ? [] : [[column, { own, choice }]];
        }),
      ),
    };

    const isChecked = view.plan !== null || view.check?.state === "running";

    let seen: number | undefined;
    let recorded: Awaited<ReturnType<typeof confirmColumns>> | undefined;

    change({
      same: "columns",
      content: new Content(
        JSON.stringify([
          view.id,
          mapping.fileId,
          mapping.headerRow,
          mapping.separator,
          columns,
          originalSource,
          addressService,
          remembered,
        ]),
      ),
      resume: true,
      carryOut: async (operationId) => {
        const importId = view.id;
        seen ??= await newest();
        const revision = seen + 1;

        const partSaved = (after: number) => {
          markSaved(sent, after, true);
        };

        try {
          recorded ??= await confirmColumns(
            {
              importId,
              operationId: operationId(0),
              expectedRevision: seen,
            },
            columns,
            source,
            addressService,
            resetEdits,
            remembered,
          );
          const savedIn = Math.min(recorded.revision, revision);
          partSaved(savedIn);

          if (savedIn === view.revision && isChecked) {
            allSaved();

            return recorded;
          }

          const checked = await checkRows({
            importId,
            operationId: operationId(1),
            expectedRevision: savedIn,
          });

          allSaved();

          return checked;
        } catch (error) {
          if (!isUnknownOutcome(error)) {
            setAccepted(undefined);
          }

          if (
            !isUnknownOutcome(error) &&
            !(
              recorded !== undefined &&
              error instanceof Error &&
              refusalOf(error)?.code === "changed_elsewhere"
            )
          ) {
            throw error;
          }

          const latest = await readImport(
            importId,
            new AbortController().signal,
          ).catch(() => undefined);

          if (
            latest === undefined ||
            latest.id !== importId ||
            latest.revision < revision ||
            !hasSavedChoices(
              latest.prepared,
              mapping,
              columns,
              source,
              addressService,
              latest.hidden,
              revision - view.revision,
            )
          ) {
            throw error;
          }

          if (latest.plan !== null || latest.check !== null) {
            partSaved(revision);
            allSaved();

            return { importId, revision: latest.revision };
          }

          if (recorded === undefined && latest.revision === revision) {
            partSaved(revision);
          }

          throw error;
        }
      },
    });
  };

  const sourceControl = sources && answer && (
    <SourceQuestion
      sources={sources}
      answer={answer}
      optional={question === undefined}
      missing={
        asked.some((point) => point.about === "source") && source === undefined
      }
      onAnswer={(next) => {
        answerSource(next);
        setAsked(asked.filter(({ about }) => about !== "source"));
        setAccepted(undefined);
      }}
      onWritten={() => finishWriting("source")}
    />
  );

  const hasOnlyRemembered =
    decided.some(({ column }) => column.proposedAs === "remembered") &&
    decided.every(({ decision, column, proposed }) =>
      proposed === undefined
        ? decision === undefined || decision.way === "leave"
        : (decision === undefined || decision.way === "proposed") &&
          column.proposedAs === "remembered" &&
          column.proposed === proposed.key,
    );

  const accept = () => {
    if (!offer) {
      return;
    }

    const decisions = new Map(draft.decisions);

    for (const { column, proposed } of decided) {
      if (proposed) {
        decisions.set(column.column, { way: "proposed", field: proposed.key });
      }
    }

    const matches = decided.map(({ column }) =>
      decideColumn(
        column,
        { ...draft, decisions },
        fieldsByKey,
        prepared.country,
        view.hidden,
      ),
    );

    const remaining = openPoints(matches, prepared, {
      address:
        matches.some(({ field }) => field?.address) &&
        fromService === undefined,
      source: false,
    });

    if (remaining.length === 0) {
      send(matches, offer);

      return;
    }

    flushSync(() => {
      for (const [column, decision] of decisions) {
        if (decision.way === "proposed") {
          decide([column], decision);
        }
      }

      setAccepted(offer);
      setAsked(remaining);
    });

    goTo(remaining[0]);
  };

  return (
    <form
      ref={form}
      className="flex max-w-2xl flex-col gap-6"
      onSubmit={(event) => {
        event.preventDefault();

        if (busy || needsReview) {
          return;
        }

        if (points.length === 0) {
          send(decided, hasOnlyRemembered ? accepted : undefined);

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
      {question === undefined && sourceControl && !view.hidden ? (
        <details className="flex flex-col gap-3" open={hasOwnSource}>
          <summary className="cursor-pointer text-sm font-medium">
            {COLUMN_WORDS.bySource}
          </summary>
          {sourceControl}
        </details>
      ) : null}
      {offer && hasOnlyRemembered ? (
        <div className="flex flex-col items-start gap-2">
          <p id={`${id}-remembered`} className="text-sm text-muted-foreground">
            {COLUMN_WORDS.rememberedNote}
          </p>
          <Button
            type="button"
            variant="outline"
            size="multiline"
            focusableWhenDisabled
            disabled={busy || needsReview}
            aria-describedby={`${id}-remembered`}
            onClick={accept}
          >
            {COLUMN_WORDS.rememberedConfirm}
          </Button>
        </div>
      ) : null}
      {undecided.length < 2 ? null : (
        <LeaveOutSeveral
          undecided={undecided}
          onLeaveOut={(columns, reason) => {
            flushSync(() => {
              decide(columns, { way: "leave", reason });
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
        const own = unsaved.columns.get(column);

        const isUnsaved =
          isHeld ||
          own?.refused !== undefined ||
          (needsReview && isComplete(each) && own?.isWriting !== true);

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
            unsaved={isUnsaved ? own : undefined}
            saved={savedWords(each.column, fieldsByKey)}
            onDecide={onDecide}
            onRules={giveRules}
            onWritten={finishWriting}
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
          onAnswer={answerAddress}
        />
      ) : null}
      {question ? sourceControl : null}
      {unsaved.source?.refused === undefined ? null : (
        <NotSaved id={`${id}-source`} refused={unsaved.source.refused} />
      )}
      <RefusedColumns columns={refused} problemsOf={problemsOf} />
      {lacksDecision ? (
        <FieldError id={`${id}-missing`}>{COLUMN_WORDS.confirmEach}</FieldError>
      ) : null}
      {mapping?.hasEdits ? (
        <ResetEdits
          checked={resetEdits}
          noteId={needsReview ? `${id}-tick` : undefined}
          onChange={onReset}
        />
      ) : null}
      <BeforeNext id={`${id}-open`} points={points} />
      <SubmitButton
        busy={busy}
        waits={points.length > 0 || needsReview}
        busyText={COLUMN_WORDS.checking}
        describedBy={
          [
            ...(points.length === 0
              ? []
              : [`${id}-open-heading`, `${id}-open-items`]),
            ...(needsReview ? [`${id}-tick`] : []),
          ].join(" ") || undefined
        }
      >
        {COLUMN_WORDS.next}
      </SubmitButton>
      {children}
    </form>
  );
}
