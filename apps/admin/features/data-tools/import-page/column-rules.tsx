import { risksRestriction } from "@asym/api/admin/imports-migration/column-labels";
import type { ImportColumnAnswer } from "@asym/api/admin/imports-migration/import-answers";
import {
  blankTokensChosen,
  dateReadAs,
  datesNotRead,
  mostTokens,
  RULE_WORDS,
  somebodySaid,
  tokenAdded,
} from "@asym/api/admin/imports-migration/import-words";
import { COUNTRIES } from "@asym/lib/import/cells";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { Button } from "@asym/ui/components/shadcn/button";
import { Checkbox } from "@asym/ui/components/shadcn/checkbox";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@asym/ui/components/shadcn/collapsible";
import {
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import { RadioGroup } from "@asym/ui/components/shadcn/radio-group";
import { SearchableSelect } from "@asym/ui/components/shadcn/searchable-select";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import { ChevronDownIcon } from "lucide-react";
import { useId, useRef, useState } from "react";
import { flushSync } from "react-dom";

import type { GivenRules } from "./import-api";
import { Choice } from "./parts";
import type { Prepared } from "./step-props";

const LONGEST_TOKEN = 100;
const MOST_TOKENS = 20;
const LONGEST_REASON = 500;

const regions = new Intl.DisplayNames("en-US", { type: "region" });

const COUNTRY_ITEMS = COUNTRIES.map((code) => ({
  value: code,
  label: regions.of(code) ?? code,
})).sort((left, right) => left.label.localeCompare(right.label, "en-US"));

export type RuledColumn = ImportColumnAnswer &
  Pick<Prepared["fields"][number], "blankTokens" | "kind">;

interface RuleProps {
  readonly column: RuledColumn;
  readonly rules: GivenRules;
  readonly hidden: boolean;
  readonly needed: boolean;
  readonly typed: string;
  readonly onChange: (rules: GivenRules, typed?: string) => void;
}

const waitsForFormat = ({ kind, dates }: RuledColumn, rules: GivenRules) =>
  kind === "date" &&
  dates !== undefined &&
  dates.choices.length > 0 &&
  rules.dateFormat === undefined;

const waitsForCountry = ({ kind }: RuledColumn, rules: GivenRules) =>
  kind === "phone" && rules.country === undefined;

const storedReason = (
  { rules: stored }: ImportColumnAnswer,
  { override }: GivenRules,
) =>
  override !== undefined && "kept" in override ? stored?.override : undefined;

const writtenReason = ({ override }: GivenRules) =>
  override !== undefined && "reason" in override ? override.reason : "";

const waitsForReason = (column: ImportColumnAnswer, rules: GivenRules) =>
  column.doubt !== undefined &&
  storedReason(column, rules) === undefined &&
  writtenReason(rules).trim() === "";

const isRestriction = ({ restriction, kind }: RuledColumn) =>
  restriction !== undefined || kind === "restriction";

const blanksRestriction = (column: RuledColumn, rules: GivenRules) =>
  isRestriction(column) && rules.blankTokens?.some(risksRestriction) === true;

export const isMissingRule = (
  column: RuledColumn,
  rules: GivenRules,
): boolean =>
  waitsForFormat(column, rules) ||
  waitsForCountry(column, rules) ||
  waitsForReason(column, rules) ||
  blanksRestriction(column, rules);

function SomethingElse({ column, rules, hidden, needed, onChange }: RuleProps) {
  const id = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const stored = storedReason(column, rules);
  const written = writtenReason(rules);
  const [isWriting, setIsWriting] = useState(written.trim() === "");
  const isMissing = needed && waitsForReason(column, rules);

  const isWithheld =
    stored === undefined ? hidden && !isWriting : stored.reason === null;

  const said =
    stored === undefined ? null : (
      <p className="text-sm">{somebodySaid(stored)}</p>
    );

  if (isWithheld) {
    return (
      <div role="group" aria-labelledby={id} className="flex flex-col gap-2">
        <p id={id} className="text-sm font-medium">
          {RULE_WORDS.reason}
        </p>
        {said}
        <p className="text-sm text-muted-foreground">
          {RULE_WORDS.reasonHidden}
        </p>
        <Button
          type="button"
          variant="outline"
          size="multiline"
          className="self-start"
          onClick={() => {
            flushSync(() => {
              setIsWriting(true);
              onChange({ ...rules, override: { reason: "" } });
            });
            field.current?.focus();
          }}
        >
          {RULE_WORDS.newReason}
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <FieldLabel htmlFor={`${id}-reason`}>{RULE_WORDS.reason}</FieldLabel>
      {said}
      <Textarea
        ref={field}
        id={`${id}-reason`}
        data-waits={waitsForReason(column, rules)}
        maxLength={LONGEST_REASON}
        aria-describedby={isMissing ? `${id}-note ${id}-missing` : `${id}-note`}
        aria-invalid={isMissing ? true : undefined}
        value={stored?.reason ?? written}
        onChange={({ target }) => {
          setIsWriting(true);
          onChange({ ...rules, override: { reason: target.value } });
        }}
      />
      <FieldDescription id={`${id}-note`}>
        {RULE_WORDS.reasonNote}
      </FieldDescription>
      {isMissing ? (
        <FieldError id={`${id}-missing`}>{RULE_WORDS.reasonNeeded}</FieldError>
      ) : null}
    </div>
  );
}

type Dates = NonNullable<ImportColumnAnswer["dates"]>;

function aboutFormats({ differs, choices }: Dates): string {
  const isMixed = choices.every(({ unread }) => unread > 0);

  return [
    ...(differs || !isMixed ? [RULE_WORDS.dateBothWays] : []),
    ...(isMixed ? [RULE_WORDS.dateMixed, RULE_WORDS.dateMixedNote] : []),
  ].join(" ");
}

const aboutFormat = (
  { cell, reads, unread }: Dates["choices"][number],
  readable: number,
): string | undefined =>
  [
    ...(cell === null || reads === null ? [] : [dateReadAs(cell, reads)]),
    ...(unread === 0 ? [] : [datesNotRead(unread, readable)]),
  ].join(". ") || undefined;

function DateFormatChoice({ column, rules, needed, onChange }: RuleProps) {
  const id = useId();
  const { dates } = column;
  const isMissing = needed && waitsForFormat(column, rules);

  if (dates === undefined || dates.choices.length === 0) {
    return (
      <p className="text-sm">
        {RULE_WORDS.noDates} {RULE_WORDS.noDatesNextStep}
      </p>
    );
  }

  const { choices, proposed, readable } = dates;

  const notes = [
    ...(proposed === null ? [`${id}-note`] : []),
    ...(isMissing ? [`${id}-missing`] : []),
  ];

  return (
    <FieldSet className="gap-3">
      <FieldLegend id={id} variant="label">
        {RULE_WORDS.dateFormat}
      </FieldLegend>
      {proposed === null ? (
        <FieldDescription id={`${id}-note`}>
          {aboutFormats(dates)} {isMissing ? null : RULE_WORDS.dateNextStep}
        </FieldDescription>
      ) : null}
      <RadioGroup
        aria-labelledby={id}
        aria-describedby={notes.length === 0 ? undefined : notes.join(" ")}
        aria-invalid={isMissing ? true : undefined}
        data-waits={waitsForFormat(column, rules)}
        value={rules.dateFormat ?? null}
        onValueChange={(value: string) => {
          onChange({
            ...rules,
            dateFormat: choices.find(({ format }) => format === value)?.format,
          });
        }}
      >
        {choices.map((choice) => (
          <Choice
            key={choice.format}
            id={`${id}-${choice.format}`}
            value={choice.format}
            hint={aboutFormat(choice, readable)}
          >
            {choice.label}
          </Choice>
        ))}
      </RadioGroup>
      {isMissing ? (
        <FieldError id={`${id}-missing`}>{RULE_WORDS.dateNextStep}</FieldError>
      ) : null}
    </FieldSet>
  );
}

function CountryChoice({ column, rules, needed, onChange }: RuleProps) {
  const id = useId();
  const isMissing = needed && waitsForCountry(column, rules);

  return (
    <div
      className="flex max-w-sm flex-col gap-2"
      data-waits={waitsForCountry(column, rules)}
    >
      <FieldLabel htmlFor={id}>{RULE_WORDS.country}</FieldLabel>
      <SearchableSelect
        id={id}
        aria-label={RULE_WORDS.country}
        searchLabel={RULE_WORDS.searchCountry}
        placeholder={RULE_WORDS.chooseCountry}
        items={COUNTRY_ITEMS}
        aria-describedby={isMissing ? `${id}-note ${id}-missing` : `${id}-note`}
        aria-invalid={isMissing ? true : undefined}
        value={rules.country ?? null}
        onValueChange={(country) => {
          onChange({ ...rules, country: country ?? undefined });
        }}
      />
      <FieldDescription id={`${id}-note`}>
        {RULE_WORDS.countryNote}
      </FieldDescription>
      {isMissing ? (
        <FieldError id={`${id}-missing`}>{RULE_WORDS.countryNeeded}</FieldError>
      ) : null}
    </div>
  );
}

const isSame = (left: string, right: string) =>
  left.trim().toLowerCase() === right.trim().toLowerCase();

function BlankTokens({
  column,
  rules,
  needed,
  typed,
  onChange,
  hidden,
}: RuleProps) {
  const id = useId();
  const { blankTokens: offered } = column;
  const { blankTokens: chosen = [] } = rules;

  const [listed, setListed] = useState(() => [
    ...offered,
    ...chosen.filter((token) => !offered.some((each) => isSame(each, token))),
  ]);

  const [added, setAdded] = useState("");
  const shown = hidden ? offered : listed;
  const announce = useStatusAnnouncer();
  const isFull = chosen.length >= MOST_TOKENS;
  const conflict = blanksRestriction(column, rules);
  const isWaiting = needed && typed.trim() !== "";
  const [isOpen, setIsOpen] = useState(chosen.length > 0 || typed !== "");

  const choose = (token: string, isChosen: boolean, left?: string) => {
    const others = chosen.filter((each) => !isSame(each, token));

    if (isChosen && others.length >= MOST_TOKENS) {
      announce(mostTokens(MOST_TOKENS));

      return;
    }

    const next = isChosen ? [...others, token] : others;

    onChange({ ...rules, blankTokens: next }, left);
    setAdded(isChosen && left !== undefined ? tokenAdded(token) : "");

    if (isChosen && next.length === MOST_TOKENS) {
      announce(mostTokens(MOST_TOKENS));
    }
  };

  const add = () => {
    const token = typed.trim();

    if (token === "" || isRestriction(column)) {
      return;
    }

    const known = listed.find((each) => isSame(each, token));

    if (known === undefined && !isFull) {
      setListed([...listed, token]);
    }

    choose(known ?? token, true, "");
  };

  return (
    <Collapsible
      open={isOpen || isWaiting || conflict}
      onOpenChange={setIsOpen}
    >
      <div className="-ml-4">
        <CollapsibleTrigger
          render={
            <Button type="button" variant="ghost" size="multiline">
              {blankTokensChosen(chosen.length)}
              <ChevronDownIcon aria-hidden="true" data-icon="inline-end" />
            </Button>
          }
        />
      </div>
      <CollapsibleContent>
        <FieldSet className="gap-3 pt-2" aria-describedby={`${id}-note`}>
          <FieldLegend className="sr-only">
            {RULE_WORDS.blankTokens}
          </FieldLegend>
          <FieldDescription id={`${id}-note`}>
            {RULE_WORDS.blankTokensNote}
          </FieldDescription>
          <div className="flex flex-wrap gap-x-6 gap-y-3">
            {shown.map((token, index) => {
              const checked = chosen.some((each) => isSame(each, token));
              const invalid = conflict && checked && risksRestriction(token);

              return (
                <div key={token} className="flex min-w-0 items-center gap-2">
                  <Checkbox
                    id={`${id}-${index}`}
                    expandTouchTarget
                    data-waits={invalid}
                    aria-invalid={invalid ? true : undefined}
                    aria-describedby={invalid ? `${id}-conflict` : undefined}
                    checked={checked}
                    onCheckedChange={(isChosen) => {
                      choose(token, isChosen);
                    }}
                  />
                  <FieldLabel htmlFor={`${id}-${index}`}>
                    <span className="wrap-anywhere">{token}</span>
                  </FieldLabel>
                </div>
              );
            })}
          </div>
          {conflict ? (
            <FieldError id={`${id}-conflict`}>
              {RULE_WORDS.uncheckRestriction}
            </FieldError>
          ) : null}
          <span role="status" className="sr-only">
            {hidden ? "" : added}
          </span>
          {hidden && typed.trim() !== "" ? (
            <FieldDescription tabIndex={-1} data-waits="true">
              {RULE_WORDS.finishBlank}
            </FieldDescription>
          ) : null}
          {hidden || isRestriction(column) ? null : (
            <div className="flex max-w-sm flex-col gap-2">
              <FieldLabel htmlFor={`${id}-other`}>
                {RULE_WORDS.otherToken}
              </FieldLabel>
              <div className="flex gap-2">
                <Input
                  id={`${id}-other`}
                  maxLength={LONGEST_TOKEN}
                  data-waits={typed.trim() !== ""}
                  aria-describedby={isWaiting ? `${id}-waiting` : undefined}
                  aria-invalid={isWaiting ? true : undefined}
                  value={typed}
                  onChange={({ target }) => {
                    onChange(rules, target.value);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      add();
                    }
                  }}
                />
                <Button type="button" variant="outline" onClick={add}>
                  {RULE_WORDS.addToken}
                </Button>
              </div>
              {isWaiting ? (
                <FieldError id={`${id}-waiting`}>
                  {RULE_WORDS.tokenNotAdded}
                </FieldError>
              ) : null}
              {isFull ? (
                <FieldDescription>{mostTokens(MOST_TOKENS)}</FieldDescription>
              ) : null}
            </div>
          )}
        </FieldSet>
      </CollapsibleContent>
    </Collapsible>
  );
}

export function ColumnRules(props: RuleProps) {
  const { column } = props;
  const { doubt, kind, blankTokens } = column;

  return (
    <>
      {doubt === undefined ? null : <SomethingElse {...props} />}
      {kind === "date" ? <DateFormatChoice {...props} /> : null}
      {kind === "phone" ? <CountryChoice {...props} /> : null}
      {blankTokens.length === 0 ? null : <BlankTokens {...props} />}
    </>
  );
}
