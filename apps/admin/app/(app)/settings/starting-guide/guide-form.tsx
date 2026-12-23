"use client";

import { characterCount, GUIDE_LIMITS } from "@asym/api/starting-guide/answer";
import { LabeledField } from "@asym/ui/components/primitives/labeled-field";
import { Button } from "@asym/ui/components/shadcn/button";
import { Input } from "@asym/ui/components/shadcn/input";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { moved, newSuggestion } from "./guide-draft";
import type { EditedGuide, EditedSuggestion } from "./guide-draft";

interface TextFieldProps {
  label: string;
  value: string;
  limit: number;
  multiline?: boolean;
  onChange: (value: string) => void;
}

function TextField({
  label,
  value,
  limit,
  multiline = false,
  onChange,
}: TextFieldProps) {
  const used = characterCount(value);
  const count = `${used} of ${limit} characters`;

  return (
    <LabeledField
      label={label}
      description={count}
      error={
        used > limit
          ? `${count}. Shorten this by ${used - limit} to save.`
          : undefined
      }
    >
      {multiline ? (
        <Textarea
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : (
        <Input
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    </LabeledField>
  );
}

const nameOf = ({ heading }: EditedSuggestion, index: number) =>
  heading.trim() || `suggestion ${index + 1}`;

type FocusTarget =
  | { readonly part: "heading" | "up" | "down"; readonly key: string }
  | { readonly part: "undo" };

interface Removed {
  readonly suggestion: EditedSuggestion;
  readonly index: number;
}

export function GuideForm({
  guide,
  onChange,
}: {
  guide: EditedGuide;
  onChange: (guide: EditedGuide) => void;
}) {
  const headingId = useId();
  const form = useRef<HTMLDivElement>(null);
  const focusNext = useRef<FocusTarget | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [removed, setRemoved] = useState<Removed | null>(null);
  const { suggestions } = guide;
  const full = suggestions.length >= GUIDE_LIMITS.suggestions;

  useEffect(() => {
    const target = focusNext.current;

    if (!target) {
      return;
    }

    focusNext.current = null;

    const place =
      "key" in target
        ? form.current?.querySelector(`[data-suggestion="${target.key}"]`)
        : form.current;

    const control =
      target.part === "heading"
        ? place?.querySelector<HTMLElement>("input")
        : place?.querySelector<HTMLElement>(`[data-part="${target.part}"]`);

    control?.focus();
  });

  const change = (next: readonly EditedSuggestion[]) =>
    onChange({ ...guide, suggestions: next });

  const edit = (key: string, words: Partial<EditedSuggestion>) =>
    change(
      suggestions.map((suggestion) =>
        suggestion.key === key ? { ...suggestion, ...words } : suggestion,
      ),
    );

  const add = () => {
    const suggestion = newSuggestion();
    focusNext.current = { part: "heading", key: suggestion.key };
    setRemoved(null);
    setAnnouncement("");
    change([...suggestions, suggestion]);
  };

  const move = (
    suggestion: EditedSuggestion,
    index: number,
    part: "up" | "down",
  ) => {
    const to = part === "up" ? index - 1 : index + 1;
    focusNext.current = { part, key: suggestion.key };
    setAnnouncement(
      `${nameOf(suggestion, index)} is now ${to + 1} of ${suggestions.length}.`,
    );
    change(moved(suggestions, index, to));
  };

  const remove = (suggestion: EditedSuggestion, index: number) => {
    focusNext.current = { part: "undo" };
    setRemoved({ suggestion, index });
    setAnnouncement(`Removed ${nameOf(suggestion, index)}.`);
    change(suggestions.filter(({ key }) => key !== suggestion.key));
  };

  const undo = () => {
    if (!removed) {
      return;
    }

    focusNext.current = { part: "heading", key: removed.suggestion.key };
    setRemoved(null);
    setAnnouncement(`${nameOf(removed.suggestion, removed.index)} is back.`);
    change([
      ...suggestions.slice(0, removed.index),
      removed.suggestion,
      ...suggestions.slice(removed.index),
    ]);
  };

  return (
    <div ref={form} className="flex flex-col gap-8">
      <div className="flex flex-col gap-4">
        <TextField
          label="Title"
          value={guide.title}
          limit={GUIDE_LIMITS.title}
          onChange={(title) => onChange({ ...guide, title })}
        />
        <TextField
          label="Introduction (optional)"
          value={guide.introduction}
          limit={GUIDE_LIMITS.introduction}
          multiline
          onChange={(introduction) => onChange({ ...guide, introduction })}
        />
      </div>
      <section aria-labelledby={headingId} className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <h3 id={headingId} className="text-base font-semibold tracking-tight">
            Suggestions
          </h3>
          <p className="text-sm text-muted-foreground">
            Missionaries can use these in any order. You can add up to{" "}
            {GUIDE_LIMITS.suggestions}.
          </p>
        </div>
        {suggestions.length > 0 ? (
          <ol aria-labelledby={headingId} className="flex flex-col gap-4">
            {suggestions.map((suggestion, index) => {
              const name = nameOf(suggestion, index);

              return (
                <li
                  key={suggestion.key}
                  data-suggestion={suggestion.key}
                  className="flex flex-col gap-3 rounded-lg border border-border p-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-medium text-muted-foreground tabular-nums">
                      {index + 1} of {suggestions.length}
                    </span>
                    <span className="flex gap-1">
                      <Button
                        variant="ghost"
                        size="icon-touch"
                        data-part="up"
                        aria-label={`Move ${name} up`}
                        disabled={index === 0}
                        focusableWhenDisabled
                        onClick={() => move(suggestion, index, "up")}
                      >
                        <ArrowUp aria-hidden="true" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-touch"
                        data-part="down"
                        aria-label={`Move ${name} down`}
                        disabled={index === suggestions.length - 1}
                        focusableWhenDisabled
                        onClick={() => move(suggestion, index, "down")}
                      >
                        <ArrowDown aria-hidden="true" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-touch"
                        aria-label={`Remove ${name}`}
                        onClick={() => remove(suggestion, index)}
                      >
                        <Trash2 aria-hidden="true" />
                      </Button>
                    </span>
                  </div>
                  <TextField
                    label="Heading"
                    value={suggestion.heading}
                    limit={GUIDE_LIMITS.heading}
                    onChange={(heading) => edit(suggestion.key, { heading })}
                  />
                  <TextField
                    label="Advice"
                    value={suggestion.advice}
                    limit={GUIDE_LIMITS.advice}
                    multiline
                    onChange={(advice) => edit(suggestion.key, { advice })}
                  />
                </li>
              );
            })}
          </ol>
        ) : null}
        {removed ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted p-3">
            <p className="min-w-0 text-sm wrap-anywhere">
              Removed {nameOf(removed.suggestion, removed.index)}.
            </p>
            <Button
              variant="outline"
              size="multiline"
              data-part="undo"
              disabled={full}
              focusableWhenDisabled
              onClick={undo}
            >
              Undo
            </Button>
          </div>
        ) : null}
        <div className="flex flex-wrap items-center gap-3">
          <Button
            variant="outline"
            size="multiline"
            disabled={full}
            focusableWhenDisabled
            onClick={add}
          >
            <Plus aria-hidden="true" />
            Add suggestion
          </Button>
          {full ? (
            <p className="text-sm text-muted-foreground">
              That’s the most a guide can hold.
            </p>
          ) : null}
        </div>
      </section>
      <p role="status" className="sr-only">
        {announcement}
      </p>
    </div>
  );
}
