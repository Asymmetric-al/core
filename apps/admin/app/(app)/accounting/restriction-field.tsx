"use client";

import { Button } from "@asym/ui/components/shadcn/button";

import { inDollars } from "./amounts";
import { ChoiceField } from "./choice-field";
import { useDayName } from "./moment";
import { restrictionLabel, sinceWords } from "./restrictions-words";
import { LoadingChoice } from "./use-entries";
import { useRestrictions, useTermsShown } from "./use-restrictions";

export function RestrictionField({
  id,
  legalEntityId,
  fundId,
  value,
  takesOut,
  onChange,
  problem,
}: {
  id: string;
  legalEntityId: string;
  fundId: string;
  value: string;
  takesOut: boolean;
  onChange: (restrictionKey: string, restricted: boolean) => void;
  problem: string | undefined;
}) {
  const { terms } = useTermsShown();
  const dayName = useDayName();
  const reading = useRestrictions({ legalEntityId }, fundId);

  if (reading.failed && reading.first === null) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
        <p>The restrictions of this fund couldn’t load.</p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={reading.retry}
        >
          Try again
        </Button>
      </div>
    );
  }

  if (reading.first === null) {
    return <LoadingChoice title="Loading the restrictions of this fund" />;
  }

  const offered = reading.restrictions.filter(
    ({ restricted, heldCents, restrictionKey }) =>
      restricted || (heldCents > 0 && (takesOut || restrictionKey === value)),
  );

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
        onChange={(restrictionKey) =>
          onChange(
            restrictionKey,
            offered.find((one) => one.restrictionKey === restrictionKey)
              ?.restricted ?? true,
          )
        }
        problem={problem}
        description="Income that a restricted gift earns can belong to the same restriction. A fund gets a new restriction only from a gift or from the opening."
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
