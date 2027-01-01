"use client";

import { Button } from "@asym/ui/components/shadcn/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@asym/ui/components/shadcn/collapsible";
import { Item, ItemContent } from "@asym/ui/components/shadcn/item";
import { ChevronDown, ChevronUp } from "lucide-react";
import { useId, useState } from "react";
import type { ReactNode } from "react";

import { Day, useDayName } from "../../_lib/moment";
import { Fact, Facts } from "./facts";
import {
  canOpen,
  countryName,
  countsOf,
  dayIn,
  inNumbers,
  keptFor,
  kindName,
  isOneOfSeveral,
  lengthIn,
  ruleName,
  rulesOf,
  startName,
  versionWords,
} from "./records-words";

import type { OpenRecords } from "./record-list";
import type { AskAboutRecords } from "./records-dialog";
import type { Rule } from "./records-words";
import type { RecordKind } from "@asym/api/field-accounts/records/answer";

function KindShell({
  purpose,
  children,
}: {
  purpose: string;
  children: ReactNode;
}) {
  const id = useId();

  return (
    <Item variant="outline" size="sm" aria-labelledby={id}>
      <ItemContent className="min-w-0 gap-3">
        <h4 id={id} className="font-medium">
          {kindName(purpose)}
        </h4>
        {children}
      </ItemContent>
    </Item>
  );
}

export function HiddenKind({ purpose }: { purpose: string }) {
  return (
    <KindShell purpose={purpose}>
      <p className="text-muted-foreground">You can’t open these records.</p>
    </KindShell>
  );
}

function KeptFacts({ rule }: { rule: Rule }) {
  return (
    <>
      <Fact term="Kept for">{keptFor(rule)}</Fact>
      {rule.schedule ? (
        <Fact term="Kept because">{rule.schedule.keptBecause}</Fact>
      ) : null}
    </>
  );
}

function ChangePeriod({
  name,
  rule: { schedule, choice },
  onAsk,
}: {
  name: string;
  rule: Rule;
  onAsk: AskAboutRecords | null;
}) {
  return onAsk && schedule && isOneOfSeveral({ schedule, choice }) ? (
    <Button
      variant="outline"
      size="sm"
      onClick={({ currentTarget }) =>
        onAsk({ kind: "period", of: { name, schedule, choice } }, currentTarget)
      }
    >
      Change the period <span className="sr-only">of {name}</span>
    </Button>
  ) : null;
}

function RuleGroup({
  purpose,
  rule,
  onAsk,
}: {
  purpose: string;
  rule: Rule;
  onAsk: AskAboutRecords | null;
}) {
  const id = useId();

  return (
    <div
      role="group"
      aria-labelledby={id}
      className="flex flex-col items-start gap-2"
    >
      <p id={id} className="font-medium">
        {ruleName(rule)}
      </p>
      <Facts>
        <KeptFacts rule={rule} />
      </Facts>
      <ChangePeriod
        name={`${kindName(purpose)} (${ruleName(rule)})`}
        rule={rule}
        onAsk={onAsk}
      />
    </div>
  );
}

function ReviewFacts({
  rule: { schedule, choice },
  jurisdiction,
}: {
  rule: Rule;
  jurisdiction: string;
}) {
  return schedule === null ? null : (
    <Facts>
      <Fact term="Country">{countryName(jurisdiction)}</Fact>
      <Fact term="Version">
        {schedule.version}, in use since{" "}
        <Day on={dayIn(schedule.effectiveFrom)} />
      </Fact>
      <Fact term="Shortest period">
        {lengthIn(schedule.keepAtLeast, schedule.unit)}
      </Fact>
      <Fact term="Longest period">
        {schedule.keepAtMost === null
          ? "None"
          : lengthIn(schedule.keepAtMost, schedule.unit)}
      </Fact>
      <Fact term="Use">{schedule.useLimits}</Fact>
      <Fact term="Copies">{schedule.copies}</Fact>
      <Fact term="Based on">
        <ul>
          {schedule.sources.map((source) => (
            <li key={source}>{source}</li>
          ))}
        </ul>
      </Fact>
      <Fact term="Reviewed by">
        {schedule.reviewedBy}, on <Day on={schedule.reviewedOn} />
      </Fact>
      <Fact term="Next review">
        <Day on={schedule.reviewDueOn} />
      </Fact>
      {choice ? (
        <Fact term="Your choice">
          {lengthIn(choice.length, choice.unit)}, chosen by {choice.chosenBy} on{" "}
          <Day on={dayIn(choice.effectiveAt)} />: {choice.reason}
        </Fact>
      ) : null}
    </Facts>
  );
}

function KindDetails({
  kind,
  rules,
  jurisdiction,
  observedAt,
}: {
  kind: RecordKind;
  rules: readonly Rule[];
  jurisdiction: string;
  observedAt: string;
}) {
  const id = useId();
  const dayName = useDayName();
  const others = kind.schedules.filter(({ inEffect }) => !inEffect);

  return (
    <div className="flex flex-col gap-4 pt-1">
      {rules.map((rule) => (
        <div
          key={rule.relationship ?? "everybody"}
          className="flex flex-col gap-2"
        >
          {rules.length > 1 && rule.schedule ? (
            <p className="font-medium">{ruleName(rule)}</p>
          ) : null}
          <ReviewFacts rule={rule} jurisdiction={jurisdiction} />
        </div>
      ))}
      {others.length === 0 ? null : (
        <div className="flex flex-col gap-1">
          <p id={id} className="text-muted-foreground">
            Other versions
          </p>
          <ul aria-labelledby={id} className="flex flex-col gap-1">
            {others.map((schedule) => (
              <li key={`${schedule.schedule}/${schedule.version}`}>
                {versionWords(schedule, observedAt, (at) => dayName(dayIn(at)))}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

export function KindOfRecord({
  kind,
  jurisdiction,
  observedAt,
  onAsk,
  onOpen,
}: {
  kind: RecordKind;
  jurisdiction: string;
  observedAt: string;
  onAsk: AskAboutRecords | null;
  onOpen: OpenRecords;
}) {
  const [showsDetails, setShowsDetails] = useState(false);
  const name = kindName(kind.purpose);
  const rules = rulesOf(kind);
  const only = rules.length === 1 ? rules[0] : undefined;

  return (
    <KindShell purpose={kind.purpose}>
      {only
        ? null
        : rules.map((rule) => (
            <RuleGroup
              key={rule.relationship ?? "everybody"}
              purpose={kind.purpose}
              rule={rule}
              onAsk={onAsk}
            />
          ))}
      <Facts>
        {only ? <KeptFacts rule={only} /> : null}
        <Fact term="Starts from">{startName(kind.startsFrom)}</Fact>
        <Fact term="Records">{countsOf(kind)}</Fact>
        {kind.held > 0 ? (
          <Fact term="Under a legal hold">{inNumbers(kind.held)}</Fact>
        ) : null}
        {kind.fixed > 0 ? (
          <Fact term="With a recorded date">{inNumbers(kind.fixed)}</Fact>
        ) : null}
      </Facts>
      <Collapsible open={showsDetails} onOpenChange={setShowsDetails}>
        <div className="flex flex-wrap gap-2">
          {only ? <ChangePeriod name={name} rule={only} onAsk={onAsk} /> : null}
          {onAsk && kind.due > 0 ? (
            <Button
              variant="outline"
              size="sm"
              onClick={({ currentTarget }) =>
                onAsk({ kind: "results", of: kind }, currentTarget)
              }
            >
              Record the dates <span className="sr-only">of {name}</span>
            </Button>
          ) : null}
          {canOpen(kind) ? (
            <Button
              variant="outline"
              size="sm"
              onClick={({ currentTarget }) =>
                onOpen({ kind, cause: null }, currentTarget)
              }
            >
              See the records <span className="sr-only">of {name}</span>
            </Button>
          ) : null}
          {kind.schedules.length > 0 ? (
            <CollapsibleTrigger
              render={
                <Button variant="ghost" size="sm">
                  Details <span className="sr-only">of {name}</span>
                  {showsDetails ? (
                    <ChevronUp aria-hidden="true" />
                  ) : (
                    <ChevronDown aria-hidden="true" />
                  )}
                </Button>
              }
            />
          ) : null}
        </div>
        <CollapsibleContent>
          <KindDetails
            kind={kind}
            rules={rules}
            jurisdiction={jurisdiction}
            observedAt={observedAt}
          />
        </CollapsibleContent>
      </Collapsible>
    </KindShell>
  );
}
