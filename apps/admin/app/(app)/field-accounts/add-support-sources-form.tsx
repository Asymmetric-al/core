"use client";

import { SUPPORT_SOURCES_PER_SAVE } from "@asym/api/field-accounts/support-source-answer";
import { Button } from "@asym/ui/components/shadcn/button";
import { Checkbox } from "@asym/ui/components/shadcn/checkbox";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import { Item, ItemContent, ItemGroup } from "@asym/ui/components/shadcn/item";
import { useEffect, useId, useRef, useState } from "react";
import type { KeyboardEvent, SubmitEvent } from "react";

import { tellApart } from "../accounting/fund-mapping-words";
import { SaveProblem } from "./save-problem";
import { SourcesReading } from "./support-source-list";
import {
  NOT_COUNTED_YET,
  kindInWords,
  namesInWords,
  placeInWords,
} from "./support-source-words";
import { isStale } from "./support-sources-api";
import { useSetSources, useSupportSources } from "./use-support-sources";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";

import type { SourcesAsked } from "./support-sources-api";
import type { SupportAssignment } from "@asym/api/field-accounts/answer";
import type { SupportSource } from "@asym/api/field-accounts/support-source-answer";

const SEARCH_DELAY = 300;

const neverSaveOnEnter = (event: KeyboardEvent) => {
  if (event.key === "Enter") {
    event.preventDefault();
  }
};

type Chosen = ReadonlyMap<string, SupportSource>;

const fundsOf = (missionary: SupportSource): SupportSource[] =>
  missionary.funds.map((fund) => ({
    ...fund,
    kind: "fund",
    missionaryName: missionary.name,
    funds: [],
  }));

const byId = (sources: readonly SupportSource[]): Chosen =>
  new Map(sources.map((source) => [source.id, source]));

const withFunds = (sources: readonly SupportSource[]) =>
  byId(sources.flatMap((source) => [source, ...fundsOf(source)]));

function withoutNested(sources: SupportSource[]) {
  const nested = new Set(
    sources.flatMap(({ funds }) => funds.map(({ id }) => id)),
  );

  return sources.filter(({ id }) => !nested.has(id));
}

function useDelayed(text: string) {
  const [delayed, setDelayed] = useState(text);

  useEffect(() => {
    const timer = setTimeout(() => setDelayed(text), SEARCH_DELAY);

    return () => clearTimeout(timer);
  }, [text]);

  return delayed;
}

function problemWith(chosen: Chosen) {
  if (chosen.size === 0) {
    return "Tick at least one missionary or fund.";
  }

  return chosen.size > SUPPORT_SOURCES_PER_SAVE
    ? `Tick ${SUPPORT_SOURCES_PER_SAVE} or fewer at a time. You ticked ${chosen.size}.`
    : undefined;
}

function SourceChoice({
  source,
  name,
  supportAssignmentId,
  ticked,
  disabled,
  onTick,
}: {
  source: SupportSource;
  name: string;
  supportAssignmentId: string;
  ticked: boolean;
  disabled: boolean;
  onTick: (ticked: boolean) => void;
}) {
  const id = useId();
  const words = `${kindInWords(source)}${placeInWords(source, supportAssignmentId)}`;

  if (source.countsFor?.supportAssignmentId === supportAssignmentId) {
    return (
      <div className="flex flex-col gap-1.5 pl-7">
        <p className="font-medium">{name}</p>
        <p className="text-muted-foreground">{words}</p>
      </div>
    );
  }

  return (
    <Field orientation="horizontal">
      <Checkbox
        id={id}
        checked={ticked}
        disabled={disabled}
        onCheckedChange={onTick}
        aria-describedby={`${id}-words`}
        expandTouchTarget
      />
      <FieldContent className="min-w-0">
        <FieldLabel htmlFor={id}>{name}</FieldLabel>
        <FieldDescription id={`${id}-words`}>{words}</FieldDescription>
      </FieldContent>
    </Field>
  );
}

function WhatWillHappen({
  chosen,
  label,
}: {
  chosen: readonly Pick<SupportSource, "name" | "version" | "countsFor">[];
  label: string;
}) {
  const first = chosen.filter(({ version }) => version === 0);
  const moved = chosen.filter(({ countsFor }) => countsFor);

  const later = chosen.filter(
    ({ version, countsFor }) => version > 0 && !countsFor,
  );

  const places = [
    ...new Map(
      moved.map(({ countsFor }) => [
        countsFor?.supportAssignmentId,
        countsFor?.label,
      ]),
    ).values(),
  ];

  const named = (some: typeof chosen) =>
    namesInWords(some.map(({ name }) => name));

  return (
    <div className="flex flex-col gap-1 text-sm">
      <p>Chosen: {chosen.map(({ name }) => name).join(", ")}</p>
      {first.length > 0 ? (
        <p>
          {`Every gift to ${named(first)} will count for ${label}, earlier ones too. For earlier gifts, this can’t be changed on this page.`}
        </p>
      ) : null}
      {later.length > 0 ? (
        <p>
          {`Gifts to ${named(later)} will count for ${label} from now on. Earlier ones stay as they are.`}
        </p>
      ) : null}
      {moved.length > 0 ? (
        <p>
          {`From now on, gifts to ${named(moved)} count for ${label} ${
            places.length > 1
              ? "and no longer where they counted before"
              : `instead of ${places[0]}`
          }. Earlier ones stay as they are.`}
        </p>
      ) : null}
      <p className="text-muted-foreground">{NOT_COUNTED_YET}</p>
    </div>
  );
}

export function AddSupportSourcesForm({
  assignment: { supportAssignmentId, label, legalEntity },
  onAdded,
  onCancel,
}: {
  assignment: SupportAssignment;
  onAdded: (count: number) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [typed, setTyped] = useState("");
  const [chosen, setChosen] = useState<Chosen>(new Map());
  const [dropped, setDropped] = useState<readonly SupportSource[]>([]);
  const [checked, setChecked] = useState(false);
  const search = useDelayed(typed.trim());

  const asked: SourcesAsked = { legalEntityId: legalEntity.id, list: "all" };

  if (search) {
    asked.search = search;
  }

  const reading = useSupportSources(asked, withoutNested);

  const countsHere = ({ countsFor }: SupportSource) =>
    countsFor?.supportAssignmentId === supportAssignmentId;

  const { save, reset, error, isPending } = useSetSources({
    supportAssignmentId,
    onSaved: ({ sources }) => onAdded(sources.length),
    onRefused: (failure) => {
      if (!isStale(failure)) {
        return;
      }

      const now = withFunds(reading.lastRead());

      const isUnchanged = (source: SupportSource) =>
        now.get(source.id)?.version === source.version;

      setDropped([...chosen.values()].filter((each) => !isUnchanged(each)));
      setChosen(byId([...chosen.values()].filter(isUnchanged)));
    },
  });

  const known = withFunds(reading.sources);

  const settled = byId(
    [...chosen.values()].flatMap((source) => {
      const latest = known.get(source.id) ?? source;

      return countsHere(latest) ? [] : [latest];
    }),
  );

  const outcomeUnknown = isUnknownOutcome(error);
  const choice = isPending || outcomeUnknown ? chosen : settled;

  useEffect(() => {
    heading.current?.focus();
  }, []);

  const names = tellApart([
    ...new Map([...byId(dropped), ...choice, ...known]).values(),
  ]);

  const nameOf = (source: SupportSource) => names.get(source.id) ?? source.name;
  const problem = checked ? problemWith(choice) : undefined;
  const gone = dropped.filter(({ id: target }) => !choice.has(target));

  const tick = (source: SupportSource, ticked: boolean) => {
    const next = new Map(settled);

    const along = [
      source,
      ...fundsOf(source).filter(({ countsFor }) => !countsFor),
    ];

    for (const each of along) {
      if (ticked) {
        next.set(each.id, each);
      } else {
        next.delete(each.id);
      }
    }

    setChosen(next);

    if (outcomeUnknown) {
      reset();
    }
  };

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    setChecked(true);

    if (isPending || problemWith(choice)) {
      return;
    }

    setChecked(false);
    setDropped([]);
    setChosen(choice);
    save({
      legalEntityId: legalEntity.id,
      supportAssignmentId,
      sources: [...choice.values()].map(({ kind, id: target, version }) => ({
        kind,
        id: target,
        version,
      })),
    });
  };

  const choiceOf = (source: SupportSource) => (
    <SourceChoice
      key={source.id}
      source={source}
      name={nameOf(source)}
      supportAssignmentId={supportAssignmentId}
      ticked={choice.has(source.id)}
      disabled={isPending}
      onTick={(ticked) => tick(source, ticked)}
    />
  );

  return (
    <form
      noValidate
      aria-labelledby={id}
      onSubmit={submit}
      className="flex flex-col gap-4"
    >
      <h4 ref={heading} id={id} tabIndex={-1} className="font-medium">
        Add to {label}
      </h4>
      <SaveProblem failure={error}>
        {gone.length > 0 ? (
          <p>No longer ticked: {gone.map(nameOf).join(", ")}.</p>
        ) : null}
      </SaveProblem>
      <div className="sm:max-w-sm">
        <Field>
          <FieldLabel htmlFor={`${id}-search`}>
            Find a missionary or fund
          </FieldLabel>
          <Input
            id={`${id}-search`}
            type="search"
            autoComplete="off"
            maxLength={200}
            value={typed}
            aria-describedby={`${id}-along`}
            onChange={(event) => setTyped(event.target.value)}
            onKeyDown={neverSaveOnEnter}
          />
          <FieldDescription id={`${id}-along`}>
            Ticking a missionary also ticks their funds that count nowhere yet.
          </FieldDescription>
        </Field>
      </div>
      <SourcesReading
        reading={reading}
        none={
          search
            ? "No missionary or fund has that name."
            : "This legal entity has no missionary or fund yet."
        }
      >
        <ItemGroup
          ref={reading.items}
          aria-label="Missionaries and funds"
          tabIndex={-1}
          className="gap-2"
          onKeyDown={neverSaveOnEnter}
        >
          {reading.sources.map((source) => (
            <Item key={source.id} variant="outline" size="sm" tabIndex={-1}>
              <ItemContent className="min-w-0 gap-3">
                {choiceOf(source)}
                {source.funds.length > 0 ? (
                  <div className="flex flex-col gap-3 pl-7">
                    {fundsOf(source).map(choiceOf)}
                  </div>
                ) : null}
              </ItemContent>
            </Item>
          ))}
        </ItemGroup>
      </SourcesReading>
      <p role="status" className="sr-only">
        {choice.size > 0 ? `${choice.size} chosen` : null}
      </p>
      {choice.size > 0 ? (
        <WhatWillHappen
          label={label}
          chosen={[...choice.values()].map((source) => ({
            ...source,
            name: nameOf(source),
          }))}
        />
      ) : null}
      {problem ? <FieldError>{problem}</FieldError> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={isPending} focusableWhenDisabled>
          {isPending ? "Saving…" : "Save"}
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={onCancel}
          disabled={isPending}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}
