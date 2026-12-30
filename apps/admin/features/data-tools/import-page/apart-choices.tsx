import {
  COLUMN_WORDS,
  DATE_FORMAT_WORDS,
  LEFT_OUT_WORDS,
  RULE_WORDS,
} from "@asym/api/admin/imports-migration/import-words";
import { Button } from "@asym/ui/components/shadcn/button";
import { useId } from "react";

import { nameOf } from "./column-decisions";
import type { DecidedColumn } from "./column-decisions";
import { leftAfter } from "./kept-step";
import type { ApartChoices, ApartColumn } from "./kept-step";
import { sourceOf } from "./source-question";
import type { Prepared } from "./step-props";

type Now = readonly DecidedColumn[];

function fittedColumn(
  apart: ApartColumn,
  { fields }: Prepared,
  decided: Now,
): ApartColumn | undefined {
  const { decision, rules } = apart;

  const now = decided.find(
    ({ column }) =>
      column.column === apart.column && column.header === apart.header,
  )?.column;

  const override = rules?.override;
  const isReason = override !== undefined && "reason" in override;

  if (now === undefined || (isReason && now.doubt === undefined)) {
    return undefined;
  }

  const storedReason = now.rules?.override && { kept: true as const };

  const kept: ApartColumn = {
    ...apart,
    rules: rules && {
      ...rules,
      override: isReason ? override : storedReason,
    },
  };

  if (decision === undefined) {
    return kept;
  }

  if (decision.way === "leave") {
    return now.restriction === undefined ? kept : undefined;
  }

  const { field } = decision;

  const isTaken = decided.some(
    (each) => each.field?.key === field && each.column.column !== now.column,
  );

  const isOffered =
    fields.some(({ key }) => key === field) &&
    (now.restriction === undefined || now.restriction === field);

  if (isTaken || !isOffered) {
    return undefined;
  }

  return decision.way === "proposed" && now.proposed !== field
    ? { ...kept, decision: { way: "field", field } }
    : kept;
}

export function fittingAmong(
  { columns, source, address }: ApartChoices,
  prepared: Prepared,
  decided: Now,
): ApartChoices {
  const { sources, fields } = prepared;
  const picked = source && sourceOf(source);

  const isSourceKnown =
    sources !== undefined &&
    (picked === undefined ||
      "name" in picked ||
      sources.known.some(({ id }) => id === picked.id));

  return {
    columns: columns.flatMap(
      (each) => fittedColumn(each, prepared, decided) ?? [],
    ),
    source: isSourceKnown ? source : undefined,
    address: fields.some((field) => field.address) ? address : undefined,
  };
}

function wordsOf(
  { decision, rules }: ApartColumn,
  fields: Prepared["fields"],
): string {
  const chosen =
    decision === undefined || decision.way === "leave"
      ? []
      : [
          fields.find(({ key }) => key === decision.field)?.label ??
            COLUMN_WORDS.lostField,
        ];

  const leftOut =
    decision?.way === "leave"
      ? [
          COLUMN_WORDS.leaveOut,
          ...(decision.reason === null
            ? []
            : [LEFT_OUT_WORDS[decision.reason]]),
        ]
      : [];

  const format = rules?.dateFormat;

  return [
    ...chosen,
    ...leftOut,
    ...(format === undefined ? [] : [DATE_FORMAT_WORDS[format]]),
  ].join(", ");
}

function ApartItem({
  apart,
  fields,
  hidden,
}: {
  apart: ApartColumn;
  fields: Prepared["fields"];
  hidden: boolean;
}) {
  const { column, header, rules, typed } = apart;
  const words = wordsOf(apart, fields);
  const override = rules?.override;

  const reason =
    override !== undefined && "reason" in override
      ? override.reason.trim()
      : "";

  const blanks = [...(rules?.blankTokens ?? []), typed.trim()].filter(
    (text) => text !== "",
  );

  return (
    <li className="wrap-anywhere">
      <bdi>{nameOf({ column, header })}</bdi>
      {words === "" ? null : `: ${words}`}
      {reason === "" ? null : (
        <p>
          {hidden ? RULE_WORDS.reasonHidden : `${RULE_WORDS.reason}: ${reason}`}
        </p>
      )}
      {hidden || blanks.length === 0 ? null : (
        <p>{`${RULE_WORDS.blankTokens}: ${blanks.join(", ")}`}</p>
      )}
    </li>
  );
}

function ApartList({
  title,
  apart: { columns, source, address },
  prepared: { fields, sources },
  hidden,
}: {
  title: string;
  apart: ApartChoices;
  prepared: Prepared;
  hidden: boolean;
}) {
  const id = useId();

  const system =
    source &&
    (source.name.trim() ||
      sources?.known.find(({ id: known }) => known === source.picked)?.label);

  if (columns.length === 0 && !system && address === undefined) {
    return null;
  }

  return (
    <div className="flex flex-col gap-1">
      <p id={id}>{title}</p>
      <ul aria-labelledby={id} className="list-disc pl-5">
        {columns.map((each) => (
          <ApartItem
            key={`${each.column}/${each.header}`}
            apart={each}
            fields={fields}
            hidden={hidden}
          />
        ))}
        {system ? (
          <li className="wrap-anywhere">
            {`${COLUMN_WORDS.whichSource} `}
            <bdi>{system}</bdi>
          </li>
        ) : null}
        {address === undefined ? null : (
          <li>
            {`${COLUMN_WORDS.addressSource} ${address ? COLUMN_WORDS.fromService : COLUMN_WORDS.notFromService}`}
          </li>
        )}
      </ul>
    </div>
  );
}

export function ApartChoicesList({
  apart,
  prepared,
  decided,
  hidden,
  busy,
  onTakeBack,
  onClose,
}: {
  apart: ApartChoices;
  prepared: Prepared;
  decided: Now;
  hidden: boolean;
  busy: boolean;
  onTakeBack: ((fitting: ApartChoices) => void) | undefined;
  onClose: () => void;
}) {
  const id = useId();
  const fitting = fittingAmong(apart, prepared, decided);

  const fits =
    fitting.columns.length > 0 ||
    fitting.source !== undefined ||
    fitting.address !== undefined;

  return (
    <section
      aria-labelledby={id}
      className="mt-2 flex flex-col gap-2 text-foreground"
    >
      <h4 id={id} className="font-medium">
        {COLUMN_WORDS.yourChoices}
      </h4>
      <ApartList
        title={COLUMN_WORDS.fitAgain}
        apart={fitting}
        prepared={prepared}
        hidden={hidden}
      />
      <ApartList
        title={COLUMN_WORDS.fitNoMore}
        apart={leftAfter(apart, fitting)}
        prepared={prepared}
        hidden={hidden}
      />
      <div className="flex flex-wrap gap-2">
        {fits && onTakeBack !== undefined ? (
          <Button
            type="button"
            variant="outline"
            size="multiline"
            aria-disabled={busy ? true : undefined}
            onClick={() => {
              if (!busy) {
                onTakeBack(fitting);
              }
            }}
          >
            {COLUMN_WORDS.takeBack}
          </Button>
        ) : null}
        <Button
          type="button"
          variant="outline"
          size="multiline"
          onClick={onClose}
        >
          {COLUMN_WORDS.closeKept}
        </Button>
      </div>
    </section>
  );
}
