import {
  COLUMN_WORDS,
  columnName,
  IMPORT_WORDS,
  fieldUse,
  RULE_WORDS,
} from "@asym/api/admin/imports-migration/import-words";
import { Badge } from "@asym/ui/components/shadcn/badge";
import {
  FieldError,
  FieldLegend,
  FieldSet,
} from "@asym/ui/components/shadcn/field";
import { RadioGroup } from "@asym/ui/components/shadcn/radio-group";
import { useId, useRef, useState } from "react";

import { ColumnRules, isMissingRule, startingRules } from "./column-rules";
import { IdProblems } from "./id-report";
import { checkRows, confirmColumns } from "./import-api";
import type { ColumnChoice } from "./import-api";
import { Choice, Notice, SubmitButton } from "./parts";
import type { Prepared, PreparedStepProps } from "./step-props";

const LEFT_OUT = "leave-out";
const USED = "use";

type Mapping = NonNullable<Prepared["mapping"]>;

function choiceOf(used: boolean | undefined) {
  if (used === undefined) {
    return null;
  }

  return used ? USED : LEFT_OUT;
}

const chosenBefore = ({ confirmed, columns }: Mapping) =>
  new Map(
    confirmed
      ? columns.map(({ column, field }) => [column, field !== null] as const)
      : [],
  );

export function ColumnsStep({
  view,
  prepared,
  mapping,
  busy,
  change,
}: PreparedStepProps & { mapping: Mapping }) {
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const [used, setUsed] = useState(() => chosenBefore(mapping));
  const [missing, setMissing] = useState(false);
  const [needed, setNeeded] = useState(false);

  const [rules, setRules] = useState(
    () =>
      new Map(
        mapping.columns.map(
          (each) =>
            [each.column, startingRules(each, prepared.country)] as const,
        ),
      ),
  );

  const named = mapping.columns.filter(({ empty }) => !empty);
  const matched = named.filter(({ proposed }) => proposed !== null);
  const others = named.filter(({ proposed }) => proposed === null);
  const required = prepared.fields.filter((field) => field.required);

  const rulesOf = (column: number) => rules.get(column) ?? {};

  const idProblems = (column: number) =>
    prepared.idReport?.find((each) => each.column === column)?.problems ?? [];

  const labelOf = (key: string | null) =>
    prepared.fields.find((field) => field.key === key)?.label ?? "";

  const headerOf = ({ header, column }: Mapping["columns"][number]) =>
    header.trim() || columnName(column);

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

        const waiting = matched.find(
          (each) =>
            used.get(each.column) === true &&
            isMissingRule(each, rulesOf(each.column)),
        );

        if (waiting !== undefined) {
          setNeeded(true);

          const control = form.current?.querySelector<HTMLElement>(
            `[data-column="${waiting.column}"] [data-waits="true"]`,
          );

          (
            control?.querySelector<HTMLElement>('[role="radio"], button') ??
            control
          )?.focus();

          return;
        }

        const columns = named.map(({ column, proposed }): ColumnChoice =>
          used.get(column) === true
            ? { column, field: proposed, rules: rulesOf(column) }
            : { column, field: null },
        );

        change({
          same: `columns/${view.revision}/${JSON.stringify(columns)}`,
          carryOut: async (operationId) => {
            const { importId, revision } = await confirmColumns(
              {
                importId: view.id,
                operationId: operationId(0),
                expectedRevision: view.revision,
              },
              columns,
            );

            return await checkRows({
              importId,
              operationId: operationId(1),
              expectedRevision: revision,
            });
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
                title={each.doubt.happened}
                nextStep={each.doubt.nextStep}
              />
            )}
            <RadioGroup
              aria-labelledby={`${id}-${each.column}`}
              {...(missing && !used.has(each.column)
                ? {
                    "aria-describedby": `${id}-missing`,
                    "aria-invalid": true,
                  }
                : {})}
              value={choiceOf(used.get(each.column))}
              onValueChange={(value: string) => {
                setUsed(new Map(used).set(each.column, value === USED));
                setMissing(false);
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
              needed={needed}
              onChange={(given) => {
                setRules(new Map(rules).set(each.column, given));
              }}
            />
          ) : null}
          {used.get(each.column) === false ? null : (
            <IdProblems problems={idProblems(each.column)} />
          )}
        </div>
      ))}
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
                {[each.refused, each.doubt].map((advice) =>
                  advice === undefined ? null : (
                    <p key={advice.happened} className="text-muted-foreground">
                      {advice.happened}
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
