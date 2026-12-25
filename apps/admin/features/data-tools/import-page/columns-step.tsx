import {
  COLUMN_WORDS,
  columnName,
  IMPORT_WORDS,
  fieldUse,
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

import { checkRows, confirmColumns } from "./import-api";
import { Choice, SubmitButton } from "./parts";
import type { Prepared, PreparedStepProps } from "./step-props";

const LEFT_OUT = "leave-out";
const USED = "use";
const FROM_SERVICE = "yes";
const NOT_FROM_SERVICE = "no";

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

const answeredBefore = ({ confirmed, columns }: Mapping) =>
  confirmed
    ? columns.find(({ fromAddressService: given }) => given !== undefined)
        ?.fromAddressService
    : undefined;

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
  mapping,
  busy,
  change,
}: PreparedStepProps & { mapping: Mapping }) {
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const [used, setUsed] = useState(() => chosenBefore(mapping));
  const [missing, setMissing] = useState(false);
  const [fromService, setFromService] = useState(() => answeredBefore(mapping));
  const [unanswered, setUnanswered] = useState(false);

  const named = mapping.columns.filter(({ empty }) => !empty);
  const matched = named.filter(({ proposed }) => proposed !== null);
  const others = named.filter(({ proposed }) => proposed === null);
  const required = prepared.fields.filter((field) => field.required);

  const addresses = new Set(
    prepared.fields.flatMap(({ key, address }) => (address ? [key] : [])),
  );

  const asksSource = matched.some(
    ({ column, proposed }) =>
      used.get(column) === true && proposed !== null && addresses.has(proposed),
  );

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

        if (asksSource && fromService === undefined) {
          setUnanswered(true);
          form.current
            ?.querySelector<HTMLElement>('[data-address-source] [role="radio"]')
            ?.focus();

          return;
        }

        const addressService = asksSource ? fromService : undefined;

        const columns = named.map(({ column, proposed }) => ({
          column,
          field: used.get(column) === true ? proposed : null,
        }));

        change({
          same: `columns/${view.revision}/${JSON.stringify([columns, addressService ?? null])}`,
          carryOut: async (operationId) => {
            const { importId, revision } = await confirmColumns(
              {
                importId: view.id,
                operationId: operationId(0),
                expectedRevision: view.revision,
              },
              columns,
              addressService,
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
          className="rounded-lg border p-4"
        >
          <FieldSet>
            <FieldLegend id={`${id}-${each.column}`} variant="label">
              <span className="flex flex-wrap items-center gap-2 wrap-anywhere">
                {headerOf(each)}{" "}
                <Badge variant="secondary">{IMPORT_WORDS.sameName}</Badge>
              </span>
            </FieldLegend>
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
              <Choice id={`${id}-${each.column}-use`} value={USED}>
                {fieldUse(labelOf(each.proposed))}
              </Choice>
              <Choice id={`${id}-${each.column}-leave`} value={LEFT_OUT}>
                {COLUMN_WORDS.leaveOut}
              </Choice>
            </RadioGroup>
          </FieldSet>
        </div>
      ))}
      {asksSource ? (
        <AddressSource
          id={`${id}-source`}
          answer={fromService}
          missing={unanswered}
          onAnswer={(answer) => {
            setFromService(answer);
            setUnanswered(false);
          }}
        />
      ) : null}
      {others.length === 0 ? null : (
        <section
          aria-labelledby={`${id}-others`}
          className="flex flex-col gap-2 text-sm"
        >
          <h4 id={`${id}-others`} className="font-medium">
            {COLUMN_WORDS.leftOut}
          </h4>
          <p className="text-muted-foreground">{COLUMN_WORDS.leftOutNote}</p>
          <ul className="list-disc pl-5">
            {others.map((each) => (
              <li key={each.column} className="wrap-anywhere">
                {headerOf(each)}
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
