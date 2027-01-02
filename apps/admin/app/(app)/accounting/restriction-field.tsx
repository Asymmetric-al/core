"use client";

import { Button } from "@asym/ui/components/shadcn/button";
import type { ReactNode } from "react";

import { inDollars } from "./amounts";
import { ChoiceField } from "./choice-field";
import { useDayName } from "./moment";
import { restrictionLabel, sinceWords } from "./restrictions-words";
import { LoadingChoice } from "./use-entries";
import { useRestrictions, useTermsShown } from "./use-restrictions";

export const RESTRICTION_BY_HAND =
  "Income that a restricted gift earns can belong to the same restriction. A fund gets a new restriction only from a gift or from the opening.";

const NONE: readonly string[] = [];

export function CouldNotLoad({
  id,
  title,
  onRetry,
}: {
  id: string;
  title: string;
  onRetry: () => void;
}) {
  return (
    <div
      id={id}
      role="alert"
      tabIndex={-1}
      className="flex flex-wrap items-center gap-3 text-sm outline-none"
    >
      <p>{title}</p>
      <Button type="button" variant="outline" size="sm" onClick={onRetry}>
        Try again
      </Button>
    </div>
  );
}

export function RestrictionField({
  id,
  legalEntityId,
  fundId,
  value,
  takesOut,
  description,
  decided = NONE,
  none = null,
  onChange,
  problem,
}: {
  id: string;
  legalEntityId: string;
  fundId: string;
  value: string;
  takesOut: boolean;
  description?: string;
  decided?: readonly string[];
  none?: ReactNode;
  onChange: (
    restrictionKey: string,
    restricted: boolean,
    label: string,
  ) => void;
  problem: string | undefined;
}) {
  const { terms } = useTermsShown();
  const dayName = useDayName();
  const reading = useRestrictions({ legalEntityId }, fundId);

  if (reading.failed && reading.first === null) {
    return (
      <CouldNotLoad
        id={id}
        title="The restrictions of this fund couldn’t load."
        onRetry={reading.retry}
      />
    );
  }

  if (reading.first === null) {
    return (
      <div id={id} tabIndex={-1} className="outline-none">
        <LoadingChoice title="Loading the restrictions of this fund" />
      </div>
    );
  }

  const offered = [
    ...reading.restrictions.filter(
      ({ restricted, heldCents, restrictionKey }) =>
        restricted || (heldCents > 0 && (takesOut || restrictionKey === value)),
    ),
    ...decided.flatMap((restrictionKey) =>
      reading.restrictions.some((one) => one.restrictionKey === restrictionKey)
        ? []
        : [
            {
              fundId,
              restrictionKey,
              purpose: null,
              restricted: true,
              heldCents: 0,
            },
          ],
    ),
  ];

  if (offered.length === 0 && !reading.more && none !== null) {
    return none;
  }

  return (
    <div className="flex flex-col gap-2">
      <ChoiceField
        id={id}
        label="Which restriction does it belong to?"
        placeholder="Choose a restriction"
        required
        choices={offered.map((one) => ({
          value: one.restrictionKey,
          label: [
            restrictionLabel(one, terms),
            sinceWords(one, dayName),
            one.restricted ? null : "no longer restricts",
            `holds ${inDollars(one.heldCents)}`,
          ]
            .filter(Boolean)
            .join(" · "),
        }))}
        value={value}
        onChange={(restrictionKey) => {
          const selected = offered.find(
            (one) => one.restrictionKey === restrictionKey,
          );

          if (selected) {
            onChange(
              restrictionKey,
              selected.restricted,
              restrictionLabel(selected, terms),
            );
          }
        }}
        problem={problem}
        description={description}
      />
      {reading.more ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="self-start"
          disabled={reading.loadingMore}
          focusableWhenDisabled
          onClick={reading.loadMore}
        >
          {reading.loadingMore ? "Loading…" : "Load more restrictions"}
        </Button>
      ) : null}
    </div>
  );
}
