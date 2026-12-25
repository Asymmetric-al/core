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
import { useSetSources, useSupportSources } from "./use-support-sources";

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
    forMissionary: true,
    funds: [],
  }));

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
    ? `Tick ${SUPPORT_SOURCES_PER_SAVE} or fewer at a time.`
    : undefined;
}

function SourceChoice({
  source,
  name,
  supportAssignmentId,
  ticked,
  onTick,
}: {
  source: SupportSource;
  name: string;
  supportAssignmentId: string;
  ticked: boolean;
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
  chosen: readonly { name: string; version: number }[];
  label: string;
}) {
  const first = chosen.filter(({ version }) => version === 0);
  const later = chosen.filter(({ version }) => version > 0);

  const named = (some: typeof chosen) =>
    namesInWords(some.map(({ name }) => name));

  return (
    <div className="flex flex-col gap-1 text-sm">
      <p>Chosen: {chosen.map(({ name }) => name).join(", ")}</p>
      {first.length > 0 ? (
        <p>
          {`Every gift to ${named(first)} will count for ${label}, earlier ones too.`}
        </p>
      ) : null}
      {later.length > 0 ? (
        <p>
          {`Gifts to ${named(later)} will count for ${label} from now on. Earlier ones stay as they are.`}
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
  const [checked, setChecked] = useState(false);
  const search = useDelayed(typed.trim());

  const asked: SourcesAsked = { legalEntityId: legalEntity.id, list: "all" };

  if (search) {
    asked.search = search;
  }

  const reading = useSupportSources(asked, withoutNested);

  const { save, error, isPending } = useSetSources({
    onSaved: ({ sources }) => onAdded(sources.length),
    onRefused: () => setChosen(new Map()),
  });

  useEffect(() => {
    heading.current?.focus();
  }, []);

  const names = tellApart([
    ...new Map(
      [
        ...chosen.values(),
        ...reading.sources.flatMap((source) => [source, ...fundsOf(source)]),
      ].map((source) => [source.id, source]),
    ).values(),
  ]);

  const nameOf = (source: SupportSource) => names.get(source.id) ?? source.name;
  const problem = checked ? problemWith(chosen) : undefined;

  const tick = (source: SupportSource, ticked: boolean) => {
    const next = new Map(chosen);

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
  };

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    setChecked(true);

    if (isPending || problemWith(chosen)) {
      return;
    }

    setChecked(false);
    save({
      legalEntityId: legalEntity.id,
      supportAssignmentId,
      sources: [...chosen.values()].map(({ kind, id: target, version }) => ({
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
      ticked={chosen.has(source.id)}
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
      <SaveProblem failure={error} />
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
            onChange={(event) => setTyped(event.target.value)}
            onKeyDown={neverSaveOnEnter}
          />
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
      {chosen.size > 0 ? (
        <WhatWillHappen
          label={label}
          chosen={[...chosen.values()].map((source) => ({
            name: nameOf(source),
            version: source.version,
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
