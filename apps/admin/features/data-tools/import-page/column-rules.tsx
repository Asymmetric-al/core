import type { ImportColumnAnswer } from "@asym/api/admin/imports-migration/import-answers";
import {
  dateReadAs,
  RULE_WORDS,
  somebodySaid,
} from "@asym/api/admin/imports-migration/import-words";
import { COUNTRIES } from "@asym/lib/import/cells";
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
import { useId, useState } from "react";

import type { GivenRules } from "./import-api";
import { Choice } from "./parts";

const LONGEST_TOKEN = 100;
const MOST_TOKENS = 20;
const LONGEST_REASON = 500;

const regions = new Intl.DisplayNames("en-US", { type: "region" });

const COUNTRY_ITEMS = COUNTRIES.map((code) => ({
  value: code,
  label: regions.of(code) ?? code,
})).sort((left, right) => left.label.localeCompare(right.label, "en-US"));

interface RuleProps {
  readonly column: ImportColumnAnswer;
  readonly rules: GivenRules;
  readonly needed: boolean;
  readonly onChange: (rules: GivenRules) => void;
}

const waitsForFormat = ({ dates }: ImportColumnAnswer, rules: GivenRules) =>
  dates !== undefined &&
  dates.choices.length > 0 &&
  rules.dateFormat === undefined;

const waitsForCountry = ({ kind }: ImportColumnAnswer, rules: GivenRules) =>
  kind === "phone" && rules.country === undefined;

const waitsForReason = ({ doubt }: ImportColumnAnswer, rules: GivenRules) =>
  doubt !== undefined && (rules.override?.reason.trim() ?? "") === "";

export const isMissingRule = (
  column: ImportColumnAnswer,
  rules: GivenRules,
): boolean =>
  waitsForFormat(column, rules) ||
  waitsForCountry(column, rules) ||
  waitsForReason(column, rules);

export function startingRules(
  { kind, dates, rules }: ImportColumnAnswer,
  country: string | undefined,
): GivenRules {
  const reason = rules?.override?.reason;

  return {
    dateFormat: rules?.dateFormat ?? dates?.proposed ?? undefined,
    country: rules?.country ?? (kind === "phone" ? country : undefined),
    blankTokens: rules?.blankTokens,
    override: reason ? { reason } : undefined,
  };
}

function SomethingElse({ column, rules, needed, onChange }: RuleProps) {
  const id = useId();
  const isMissing = needed && waitsForReason(column, rules);
  const before = column.rules?.override;

  return (
    <div className="flex flex-col gap-2">
      <FieldLabel htmlFor={id}>{RULE_WORDS.reason}</FieldLabel>
      {before === undefined ? null : (
        <p className="text-sm">{somebodySaid(before)}</p>
      )}
      <Textarea
        id={id}
        data-waits={waitsForReason(column, rules)}
        maxLength={LONGEST_REASON}
        aria-describedby={isMissing ? `${id}-note ${id}-missing` : `${id}-note`}
        aria-invalid={isMissing ? true : undefined}
        value={rules.override?.reason ?? ""}
        onChange={({ target }) => {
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

function DateFormatChoice({ column, rules, needed, onChange }: RuleProps) {
  const id = useId();
  const { choices = [], proposed = null } = column.dates ?? {};
  const isMissing = needed && waitsForFormat(column, rules);

  if (choices.length === 0) {
    return <p className="text-sm">{RULE_WORDS.noDates}</p>;
  }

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
          {RULE_WORDS.dateBothWays} {RULE_WORDS.dateNextStep}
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
        {choices.map(({ format, label, cell, reads }) => (
          <Choice
            key={format}
            id={`${id}-${format}`}
            value={format}
            hint={
              cell === null || reads === null
                ? undefined
                : dateReadAs(cell, reads)
            }
          >
            {label}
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
  offered,
  rules,
  onChange,
}: Pick<RuleProps, "onChange" | "rules"> & {
  readonly offered: readonly string[];
}) {
  const id = useId();
  const { blankTokens: chosen = [] } = rules;

  const [listed, setListed] = useState(() => [
    ...offered,
    ...chosen.filter((token) => !offered.some((each) => isSame(each, token))),
  ]);

  const [typed, setTyped] = useState("");
  const [isOpen, setIsOpen] = useState(chosen.length > 0);

  const choose = (token: string, isChosen: boolean) => {
    const others = chosen.filter((each) => !isSame(each, token));

    onChange({
      ...rules,
      blankTokens: isChosen ? [...others, token] : others,
    });
  };

  const add = () => {
    const token = typed.trim();

    if (token === "" || chosen.length >= MOST_TOKENS) {
      return;
    }

    const known = listed.find((each) => isSame(each, token));

    if (known === undefined) {
      setListed([...listed, token]);
    }

    choose(known ?? token, true);
    setTyped("");
  };

  return (
    <Collapsible open={isOpen} onOpenChange={setIsOpen}>
      <CollapsibleTrigger
        render={
          <Button type="button" variant="ghost" size="sm" className="-ml-3">
            {RULE_WORDS.blankTokens}
            <ChevronDownIcon aria-hidden="true" data-icon="inline-end" />
          </Button>
        }
      />
      <CollapsibleContent>
        <FieldSet className="gap-3 pt-2" aria-describedby={`${id}-note`}>
          <FieldLegend className="sr-only">
            {RULE_WORDS.blankTokens}
          </FieldLegend>
          <FieldDescription id={`${id}-note`}>
            {RULE_WORDS.blankTokensNote}
          </FieldDescription>
          <div className="flex flex-wrap gap-x-6 gap-y-3">
            {listed.map((token, index) => (
              <div key={token} className="flex min-w-0 items-center gap-2">
                <Checkbox
                  id={`${id}-${index}`}
                  expandTouchTarget
                  checked={chosen.some((each) => isSame(each, token))}
                  onCheckedChange={(isChosen) => {
                    choose(token, isChosen);
                  }}
                />
                <FieldLabel htmlFor={`${id}-${index}`}>
                  <span className="wrap-anywhere">{token}</span>
                </FieldLabel>
              </div>
            ))}
          </div>
          <div className="flex max-w-sm flex-col gap-2">
            <FieldLabel htmlFor={`${id}-other`}>
              {RULE_WORDS.otherToken}
            </FieldLabel>
            <div className="flex gap-2">
              <Input
                id={`${id}-other`}
                maxLength={LONGEST_TOKEN}
                value={typed}
                onChange={({ target }) => {
                  setTyped(target.value);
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
          </div>
        </FieldSet>
      </CollapsibleContent>
    </Collapsible>
  );
}

export function ColumnRules(props: RuleProps) {
  const { column, rules, onChange } = props;
  const { doubt, dates, kind, blankTokens = [] } = column;

  return (
    <>
      {doubt === undefined ? null : <SomethingElse {...props} />}
      {dates === undefined ? null : <DateFormatChoice {...props} />}
      {kind === "phone" ? <CountryChoice {...props} /> : null}
      {blankTokens.length === 0 ? null : (
        <BlankTokens offered={blankTokens} rules={rules} onChange={onChange} />
      )}
    </>
  );
}
