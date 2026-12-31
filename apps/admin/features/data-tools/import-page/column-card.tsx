import { LEFT_OUT_REASONS } from "@asym/api/admin/imports-migration/column-labels";
import type { LeftOutReason } from "@asym/api/admin/imports-migration/column-labels";
import {
  COLUMN_WORDS,
  fieldUse,
  LABEL_WORDS,
  LEFT_OUT_WORDS,
  RULE_WORDS,
} from "@asym/api/admin/imports-migration/import-words";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { FieldLabel } from "@asym/ui/components/shadcn/field";
import { RadioGroup } from "@asym/ui/components/shadcn/radio-group";
import { SearchableSelect } from "@asym/ui/components/shadcn/searchable-select";
import { memo } from "react";

import type { DecidedColumn, OfferedField } from "./column-decisions";
import { ColumnRules } from "./column-rules";
import { IdProblems } from "./id-report";
import type { GivenRules } from "./import-api";
import type { Decision, OwnColumn } from "./kept-step";
import { Choice, Notice } from "./parts";
import type { Prepared } from "./step-props";
import { NotSaved } from "./unsaved-notice";

type Unsaved = Pick<OwnColumn, "refused">;

const PROPOSED = "proposed";
const PICKED = "field";
const LEFT_OUT = "leave";

export function ReasonChoice({
  id,
  label,
  reason,
  missing,
  describedBy,
  onReason,
}: {
  id: string;
  label: string;
  reason: LeftOutReason | null;
  missing: boolean;
  describedBy?: string;
  onReason: (reason: LeftOutReason) => void;
}) {
  return (
    <div className="flex flex-col gap-3">
      <p id={id} className="text-sm font-medium">
        {label}
      </p>
      <RadioGroup
        data-reasons
        aria-labelledby={id}
        aria-describedby={missing ? describedBy : undefined}
        aria-invalid={missing ? true : undefined}
        value={reason}
        onValueChange={(value: string) => {
          const chosen = LEFT_OUT_REASONS.find((each) => each === value);

          if (chosen !== undefined) {
            onReason(chosen);
          }
        }}
      >
        {LEFT_OUT_REASONS.map((each) => (
          <Choice key={each} id={`${id}-${each}`} value={each}>
            {LEFT_OUT_WORDS[each]}
          </Choice>
        ))}
      </RadioGroup>
    </div>
  );
}

function PickField({
  id,
  field,
  fields,
  lost,
  onPick,
}: {
  id: string;
  field: OfferedField | undefined;
  fields: readonly OfferedField[];
  lost: boolean;
  onPick: (key: string | null) => void;
}) {
  return (
    <div className="flex max-w-sm flex-col gap-2" data-pick>
      <FieldLabel htmlFor={id}>{COLUMN_WORDS.field}</FieldLabel>
      <SearchableSelect
        id={id}
        aria-label={COLUMN_WORDS.field}
        aria-describedby={lost ? `${id}-lost` : undefined}
        searchLabel={COLUMN_WORDS.searchField}
        placeholder={COLUMN_WORDS.chooseField}
        items={fields.map(({ key, label }) => ({ value: key, label }))}
        value={field?.key ?? null}
        onValueChange={onPick}
      />
      {lost ? (
        <p id={`${id}-lost`} className="text-sm text-muted-foreground">
          {COLUMN_WORDS.lostField}
        </p>
      ) : null}
    </div>
  );
}

function FieldChoice({
  id,
  decided: { column, decision, proposed, lostField },
  canPick,
  describedBy,
  missing,
  onDecide,
}: {
  id: string;
  decided: DecidedColumn;
  canPick: boolean;
  describedBy: string | undefined;
  missing: boolean;
  onDecide: (decision: Decision) => void;
}) {
  const isLostProposal = lostField && decision?.way === "proposed";
  const isDoubted = column.doubt !== undefined;
  const fixed = column.restriction !== undefined;

  if (fixed && proposed === undefined) {
    return <p className="text-sm">{COLUMN_WORDS.keepRestriction}</p>;
  }

  const selected = fixed && decision !== undefined ? PROPOSED : decision?.way;

  return (
    <RadioGroup
      aria-labelledby={id}
      aria-describedby={describedBy}
      aria-invalid={missing ? true : undefined}
      value={isLostProposal ? PICKED : (selected ?? null)}
      onValueChange={(value: string) => {
        if (value === PROPOSED && proposed !== undefined) {
          onDecide({
            way: column.proposed === proposed.key ? "proposed" : "field",
            field: proposed.key,
          });
        } else if (value === PICKED) {
          onDecide({ way: "field", field: null });
        } else {
          onDecide({ way: "leave", reason: null });
        }
      }}
    >
      {proposed === undefined ? null : (
        <Choice
          id={`${id}-use`}
          value={PROPOSED}
          hint={isDoubted ? fieldUse(proposed.label) : undefined}
        >
          {isDoubted ? RULE_WORDS.somethingElse : fieldUse(proposed.label)}
        </Choice>
      )}
      {canPick && !fixed ? (
        <Choice id={`${id}-pick`} value={PICKED}>
          {proposed === undefined
            ? COLUMN_WORDS.chooseField
            : COLUMN_WORDS.chooseAnother}
        </Choice>
      ) : null}
      {fixed ? null : (
        <Choice id={`${id}-leave`} value={LEFT_OUT}>
          {COLUMN_WORDS.leaveOut}
        </Choice>
      )}
    </RadioGroup>
  );
}

function Examples({ id, texts }: { id: string; texts: readonly string[] }) {
  return texts.length === 0 ? null : (
    <div id={id} className="text-sm text-muted-foreground">
      <p id={`${id}-label`}>{COLUMN_WORDS.examples}</p>
      <ul aria-labelledby={`${id}-label`} className="list-disc pl-5">
        {texts.map((text, place) => (
          <li key={`${place}/${text}`} className="wrap-anywhere">
            {text}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Card({
  id,
  decided,
  fields,
  problems,
  hidden,
  missing,
  missingId,
  needed,
  unsaved,
  saved,
  onDecide,
  onRules,
  onWritten,
}: {
  id: string;
  decided: DecidedColumn;
  fields: readonly OfferedField[];
  problems: NonNullable<Prepared["idReport"]>[number]["problems"];
  hidden: boolean;
  missing: boolean;
  missingId: string;
  needed: boolean;
  unsaved: Unsaved | undefined;
  saved: string;
  onDecide: (column: number, decision: Decision) => void;
  onRules: (
    column: number,
    rules: GivenRules | undefined,
    typed?: string,
  ) => void;
  onWritten: (column: number) => void;
}) {
  const { column, name, decision, field, label, lostField, ruled } = decided;
  const isLeftOut = decision?.way === "leave";

  const described = [
    ...(label === undefined ? [] : [`${id}-label`]),
    ...(column.examples.length === 0 ? [] : [`${id}-examples`]),
    ...(column.doubt === undefined ? [] : [`${id}-doubt`]),
    ...(isLeftOut || problems.length === 0 ? [] : [`${id}-ids`]),
    ...(missing ? [missingId] : []),
    ...(unsaved === undefined ? [] : [`${id}-unsaved`]),
  ];

  return (
    <div
      role="group"
      aria-labelledby={id}
      data-column={column.column}
      className="flex min-w-0 flex-col gap-4 rounded-lg border p-4"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <h4 id={id} className="min-w-0 text-sm font-medium wrap-anywhere">
          <bdi>{name}</bdi>
        </h4>
        {label === undefined ? null : (
          <Badge
            id={`${id}-label`}
            data-label={label}
            variant="secondary"
            size="multiline"
          >
            {LABEL_WORDS[label]}
          </Badge>
        )}
      </div>
      <Examples id={`${id}-examples`} texts={column.examples} />
      {column.doubt === undefined ? null : (
        <Notice
          id={`${id}-doubt`}
          title={column.doubt.happened}
          nextStep={column.doubt.nextStep}
        />
      )}
      <FieldChoice
        id={id}
        decided={decided}
        canPick={fields.length > 0}
        describedBy={described.join(" ") || undefined}
        missing={missing}
        onDecide={(next) => onDecide(column.column, next)}
      />
      {fields.length === 0 && lostField ? (
        <p className="text-sm text-muted-foreground">
          {COLUMN_WORDS.lostField}
        </p>
      ) : null}
      {fields.length > 0 &&
      column.restriction === undefined &&
      (decision?.way === "field" || lostField) ? (
        <PickField
          id={`${id}-field`}
          field={field}
          fields={fields}
          lost={lostField}
          onPick={(key) => {
            onDecide(column.column, { way: "field", field: key });
          }}
        />
      ) : null}
      {isLeftOut ? (
        <ReasonChoice
          id={`${id}-why`}
          label={COLUMN_WORDS.whyLeaveOut}
          reason={decision.reason}
          missing={missing}
          describedBy={missingId}
          onReason={(reason) => {
            onDecide(column.column, { way: "leave", reason });
          }}
        />
      ) : null}
      {ruled === undefined ? null : (
        <ColumnRules
          key={ruled.kind}
          column={ruled}
          rules={decided.rules}
          hidden={hidden}
          needed={needed}
          typed={decided.typed}
          onChange={(given, token) =>
            onRules(
              column.column,
              given === decided.rules ? undefined : given,
              token,
            )
          }
          onWritten={() => onWritten(column.column)}
        />
      )}
      {unsaved === undefined ? null : (
        <NotSaved
          id={`${id}-unsaved`}
          refused={unsaved.refused}
          saved={saved}
        />
      )}
      {isLeftOut ? null : <IdProblems id={`${id}-ids`} problems={problems} />}
    </div>
  );
}

export const ColumnCard = memo(Card, (before, after) => {
  const a = before.decided;
  const b = after.decided;

  return (
    before.id === after.id &&
    before.fields === after.fields &&
    before.problems === after.problems &&
    before.hidden === after.hidden &&
    before.missing === after.missing &&
    before.missingId === after.missingId &&
    before.needed === after.needed &&
    before.unsaved === after.unsaved &&
    before.saved === after.saved &&
    before.onDecide === after.onDecide &&
    before.onRules === after.onRules &&
    before.onWritten === after.onWritten &&
    a.column === b.column &&
    a.decision === b.decision &&
    a.typed === b.typed &&
    a.rules.dateFormat === b.rules.dateFormat &&
    a.rules.country === b.rules.country &&
    a.rules.blankTokens === b.rules.blankTokens &&
    a.rules.override === b.rules.override
  );
});
