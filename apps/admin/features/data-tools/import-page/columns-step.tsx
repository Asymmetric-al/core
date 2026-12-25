import {
  COLUMN_WORDS,
  columnName,
  IMPORT_WORDS,
  fieldUse,
  RULE_WORDS,
} from "@asym/api/admin/imports-migration/import-words";
import { Badge } from "@asym/ui/components/shadcn/badge";
import {
  FieldDescription,
  FieldError,
  FieldLegend,
  FieldSet,
} from "@asym/ui/components/shadcn/field";
import { RadioGroup } from "@asym/ui/components/shadcn/radio-group";
import { useId, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { ColumnRules, isMissingRule } from "./column-rules";
import { IdProblems } from "./id-report";
import { checkRows, confirmColumns } from "./import-api";
import type { ColumnChoice } from "./import-api";
import type { KeptColumns, Mapping } from "./kept-step";
import { Choice, Notice, SubmitButton } from "./parts";
import { answerBefore, SourceQuestion, sourceOf } from "./source-question";
import type { PreparedStepProps } from "./step-props";

const LEFT_OUT = "leave-out";
const USED = "use";
const FROM_SERVICE = "yes";
const NOT_FROM_SERVICE = "no";

function choiceOf(used: boolean | undefined) {
  if (used === undefined) {
    return null;
  }

  return used ? USED : LEFT_OUT;
}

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

export function ColumnsStep({
  view,
  prepared,
  columns: { mapping, draft, keep, partSaved, allSaved },
  busy,
  change,
}: PreparedStepProps & { columns: KeptColumns }) {
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const [missing, setMissing] = useState(false);
  const [unansweredAddress, setUnansweredAddress] = useState(false);
  const [unanswered, setUnanswered] = useState(false);
  const [needed, setNeeded] = useState<ReadonlySet<number>>(new Set());
  const { used, rules, typed, addressService: fromService } = draft;
  const { sources } = prepared;
  const answer = sources && (draft.source ?? answerBefore(sources));

  const named = mapping.columns.filter(
    ({ empty, refused }) => !empty || refused !== undefined,
  );

  const matched = named.filter(({ proposed }) => proposed !== null);
  const others = named.filter(({ proposed }) => proposed === null);
  const required = prepared.fields.filter((field) => field.required);

  const addresses = new Set(
    prepared.fields.flatMap(({ key, address }) => (address ? [key] : [])),
  );

  const asksAddress = matched.some(
    ({ column, proposed }) =>
      used.get(column) === true && proposed !== null && addresses.has(proposed),
  );

  const asked =
    sources !== undefined &&
    answer !== undefined &&
    matched.some(
      ({ column, proposed }) =>
        used.get(column) === true &&
        proposed !== null &&
        sources.fields.includes(proposed),
    )
      ? { sources, answer }
      : undefined;

  const rulesOf = (column: number) => rules.get(column) ?? {};

  const idProblems = (column: number) =>
    prepared.idReport?.find((each) => each.column === column)?.problems ?? [];

  const labelOf = (key: string | null) =>
    prepared.fields.find((field) => field.key === key)?.label ?? "";

  const isWaiting = (each: Mapping["columns"][number]) =>
    used.get(each.column) === true &&
    (isMissingRule(each, rulesOf(each.column)) ||
      (typed.get(each.column) ?? "").trim() !== "");

  const headerOf = ({ header, column }: Mapping["columns"][number]) =>
    header.trim() || columnName(column);

  const describedBy = ({ column, doubt }: Mapping["columns"][number]) =>
    [
      ...(doubt === undefined ? [] : [`${id}-${column}-doubt`]),
      ...(used.get(column) === false || idProblems(column).length === 0
        ? []
        : [`${id}-${column}-ids`]),
      ...(missing && !used.has(column) ? [`${id}-missing`] : []),
    ].join(" ") || undefined;

  return (
    <form
      ref={form}
      className="flex max-w-2xl flex-col gap-6"
      onSubmit={(event) => {
        event.preventDefault();

        if (busy) {
          return;
        }

        const undecided = matched.find(({ column }) => !used.has(column));

        if (undecided !== undefined) {
          setMissing(true);
          form.current
            ?.querySelector<HTMLElement>(
              `[data-column="${undecided.column}"] [role="radio"]`,
            )
            ?.focus();

          return;
        }

        const waiting = matched.filter(isWaiting);
        const [first] = waiting;

        if (first !== undefined) {
          flushSync(() => {
            setNeeded(new Set(waiting.map(({ column }) => column)));
          });

          const control = form.current?.querySelector<HTMLElement>(
            `[data-column="${first.column}"] [data-waits="true"]`,
          );

          (
            control?.querySelector<HTMLElement>('[role="radio"], button') ??
            control
          )?.focus();

          return;
        }

        if (asksAddress && fromService === undefined) {
          flushSync(() => {
            setUnansweredAddress(true);
          });
          form.current
            ?.querySelector<HTMLElement>('[data-address-source] [role="radio"]')
            ?.focus();

          return;
        }

        const addressService = asksAddress ? fromService : undefined;
        const source = asked && sourceOf(asked.answer);

        if (asked !== undefined && source === undefined) {
          flushSync(() => {
            setUnanswered(true);
          });
          form.current
            ?.querySelector<HTMLElement>(
              `[data-question="source"] ${asked.answer.picked === null ? '[role="radio"]' : "input:not([type=radio])"}`,
            )
            ?.focus();

          return;
        }

        const columns = named.map(({ column, proposed }): ColumnChoice =>
          used.get(column) === true
            ? { column, field: proposed, rules: rulesOf(column) }
            : { column, field: null },
        );

        change({
          same: `columns/${view.revision}/${JSON.stringify([columns, source, addressService ?? null])}`,
          carryOut: async (operationId) => {
            const { importId, revision } = await confirmColumns(
              {
                importId: view.id,
                operationId: operationId(0),
                expectedRevision: view.revision,
              },
              columns,
              source,
              addressService,
            );

            partSaved(revision);

            const checked = await checkRows({
              importId,
              operationId: operationId(1),
              expectedRevision: revision,
            });

            allSaved(checked.revision);

            return checked;
          },
        });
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
        {matched.length === 0
          ? COLUMN_WORDS.noMatches
          : COLUMN_WORDS.confirmNote}
      </p>
      {matched.map((each) => (
        <div
          key={each.column}
          data-column={each.column}
          className="flex flex-col gap-4 rounded-lg border p-4"
        >
          <FieldSet>
            <FieldLegend id={`${id}-${each.column}`} variant="label">
              <span className="flex flex-wrap items-center gap-2 wrap-anywhere">
                {headerOf(each)}{" "}
                <Badge variant="secondary">{IMPORT_WORDS.sameName}</Badge>
              </span>
            </FieldLegend>
            {each.doubt === undefined ? null : (
              <Notice
                id={`${id}-${each.column}-doubt`}
                title={each.doubt.happened}
                nextStep={each.doubt.nextStep}
              />
            )}
            <RadioGroup
              aria-labelledby={`${id}-${each.column}`}
              aria-describedby={describedBy(each)}
              aria-invalid={
                missing && !used.has(each.column) ? true : undefined
              }
              value={choiceOf(used.get(each.column))}
              onValueChange={(value: string) => {
                keep({
                  ...draft,
                  used: new Map(used).set(each.column, value === USED),
                });
                setMissing(false);
                setNeeded(
                  new Set(
                    [...needed].filter((column) => column !== each.column),
                  ),
                );
              }}
            >
              <Choice
                id={`${id}-${each.column}-use`}
                value={USED}
                hint={
                  each.doubt === undefined
                    ? undefined
                    : fieldUse(labelOf(each.proposed))
                }
              >
                {each.doubt === undefined
                  ? fieldUse(labelOf(each.proposed))
                  : RULE_WORDS.somethingElse}
              </Choice>
              <Choice id={`${id}-${each.column}-leave`} value={LEFT_OUT}>
                {COLUMN_WORDS.leaveOut}
              </Choice>
            </RadioGroup>
          </FieldSet>
          {used.get(each.column) === true ? (
            <ColumnRules
              column={each}
              rules={rulesOf(each.column)}
              hidden={view.hidden}
              needed={needed.has(each.column)}
              typed={typed.get(each.column) ?? ""}
              onChange={(given, token) => {
                keep({
                  ...draft,
                  rules: new Map(rules).set(each.column, given),
                  typed:
                    token === undefined
                      ? typed
                      : new Map(typed).set(each.column, token),
                });
              }}
            />
          ) : null}
          {used.get(each.column) === false ? null : (
            <IdProblems
              id={`${id}-${each.column}-ids`}
              problems={idProblems(each.column)}
            />
          )}
        </div>
      ))}
      {asksAddress ? (
        <AddressSource
          id={`${id}-address-source`}
          answer={fromService}
          missing={unansweredAddress}
          onAnswer={(next) => {
            keep({ ...draft, addressService: next });
            setUnansweredAddress(false);
          }}
        />
      ) : null}
      {asked === undefined ? null : (
        <SourceQuestion
          {...asked}
          missing={unanswered}
          onAnswer={(next) => {
            keep({ ...draft, source: next });
            setUnanswered(false);
          }}
        />
      )}
      {others.length === 0 ? null : (
        <section
          aria-labelledby={`${id}-others`}
          className="flex flex-col gap-2 text-sm"
        >
          <h4 id={`${id}-others`} className="font-medium">
            {COLUMN_WORDS.leftOut}
          </h4>
          {others.every(({ refused }) => refused !== undefined) ? null : (
            <p className="text-muted-foreground">{COLUMN_WORDS.leftOutNote}</p>
          )}
          <ul className="list-disc pl-5">
            {others.map((each) => (
              <li key={each.column} className="wrap-anywhere">
                {headerOf(each)}
                {[
                  each.refused?.happened,
                  each.refused?.nextStep,
                  each.doubt?.happened,
                ].map((text) =>
                  text === undefined ? null : (
                    <p key={text} className="text-muted-foreground">
                      {text}
                    </p>
                  ),
                )}
                <IdProblems problems={idProblems(each.column)} />
              </li>
            ))}
          </ul>
        </section>
      )}
      {missing ? (
        <FieldError id={`${id}-missing`}>{COLUMN_WORDS.confirmEach}</FieldError>
      ) : null}
      <SubmitButton busy={busy} busyText={COLUMN_WORDS.checking}>
        {COLUMN_WORDS.next}
      </SubmitButton>
    </form>
  );
}
