"use client";

import type {
  EvidenceLine,
  Restriction,
} from "@asym/api/admin/accounting/restrictions-answer";
import type { ShownFund } from "@asym/api/admin/accounting/chart-answer";
import { Button } from "@asym/ui/components/shadcn/button";
import { useState } from "react";

import { inDollars } from "./amounts";
import { ChoiceField } from "./choice-field";
import { useDayName } from "./moment";
import { NAMELESS_FUND, accountWords, fitsEnd } from "./restrictions-words";
import { LoadingChoice } from "./use-entries";
import { useEvidence } from "./use-restrictions";

const lineId = ({
  entryId,
  ordinal,
}: Pick<EvidenceLine, "entryId" | "ordinal">) => `${entryId}/${ordinal}`;

const leftWords = ({
  remainingCents,
  leftTogetherCents,
}: Pick<EvidenceLine, "remainingCents" | "leftTogetherCents">) =>
  leftTogetherCents === null
    ? `${inDollars(remainingCents)} left`
    : `${inDollars(remainingCents)} left, ${inDollars(leftTogetherCents)} with the other lines of this expense`;

export function EvidencePicker({
  id,
  legalEntityId,
  restriction,
  funds,
  chosen,
  problem,
  onChoose,
}: {
  id: string;
  legalEntityId: string;
  restriction: Restriction;
  funds: readonly ShownFund[];
  chosen: readonly Pick<EvidenceLine, "entryId" | "ordinal">[];
  problem: string | undefined;
  onChoose: (line: EvidenceLine) => void;
}) {
  const dayName = useDayName();
  const [fundId, setFundId] = useState(restriction.fundId);
  const reading = useEvidence({ legalEntityId }, fundId);
  const taken = new Set(chosen.map(lineId));

  const lines = reading.lines.filter(
    (line) => fitsEnd(line, restriction.endsBy) && !taken.has(lineId(line)),
  );

  const own = funds.some((fund) => fund.fundId === restriction.fundId)
    ? []
    : [{ value: restriction.fundId, label: NAMELESS_FUND }];

  const what =
    restriction.endsBy === "placed_in_service"
      ? "Add a purchase"
      : "Add an expense";

  return (
    <div className="flex flex-col gap-3">
      <div className="grid items-start gap-3 sm:grid-cols-2">
        <ChoiceField
          id={`${id}-fund`}
          label="Fund that paid"
          choices={[
            ...own,
            ...funds.map(({ fundId: value, name, isActive }) => ({
              value,
              label: isActive ? name : `${name} (closed)`,
            })),
          ]}
          value={fundId}
          onChange={setFundId}
          problem={problem}
        />
        {lines.length > 0 ? (
          <ChoiceField
            id={id}
            label={what}
            placeholder="Choose one, newest first"
            required={chosen.length === 0}
            choices={lines.map((line) => ({
              value: lineId(line),
              label: `${dayName(line.entryDate)} · ${accountWords(line)} · ${leftWords(line)}`,
              note: line.reason ?? line.reference ?? undefined,
            }))}
            value=""
            onChange={(value) => {
              const line = lines.find((one) => lineId(one) === value);

              if (line) {
                onChoose(line);
              }
            }}
          />
        ) : null}
      </div>
      {reading.loading ? (
        <LoadingChoice title="Loading what this fund paid" />
      ) : null}
      {!reading.loading && !reading.failed && lines.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {reading.more
            ? "None of the newest ones fit."
            : "This fund has nothing more that fits."}
        </p>
      ) : null}
      {reading.failed ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
          <p>What this fund paid couldn’t load.</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={reading.retry}
          >
            Try again
          </Button>
        </div>
      ) : null}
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
          {reading.loadingMore ? "Loading…" : "Load older ones"}
        </Button>
      ) : null}
    </div>
  );
}
