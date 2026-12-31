"use client";

import type {
  MatchMembers,
  Reconciliation,
} from "@asym/api/admin/accounting/reconciliation-answer";
import { Button } from "@asym/ui/components/shadcn/button";
import { useId, useRef, useState } from "react";

import { useDayName } from "../moment";
import { ALL_OF_IT, Filters } from "./list-filters";
import { moneyWords } from "./reconciliation-words";
import { matchItems } from "./side-items";
import { SideList } from "./side-list";
import { useReconciliationChange } from "./use-reconciliation";

export function Members({ members }: { members: MatchMembers }) {
  const dayName = useDayName();

  const words = ({ date, amountCents, text, counts }: MatchMembers[number]) =>
    [
      date && amountCents !== null
        ? `${dayName(date)}: ${moneyWords(amountCents)}`
        : null,
      text,
      counts ? null : "no longer counts",
    ]
      .filter(Boolean)
      .join(" · ");

  return (
    <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
      {[
        { name: "Bank", side: members.filter(({ isBank }) => isBank) },
        { name: "Books", side: members.filter(({ isBank }) => !isBank) },
      ].map(({ name, side }) => (
        <div key={name} className="flex min-w-0 flex-col gap-0.5">
          <dt className="text-muted-foreground">{name}</dt>
          {side.length === 0 ? (
            <dd>Nothing: the other side cancels itself.</dd>
          ) : (
            side.map((member, index) => (
              <dd
                key={`${member.entryId}-${member.date}-${index}`}
                className="wrap-anywhere tabular-nums"
              >
                {words(member)}
              </dd>
            ))
          )}
        </div>
      ))}
    </dl>
  );
}

export function Matches({ shown }: { shown: Reconciliation }) {
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [filters, setFilters] = useState(ALL_OF_IT);
  const change = useReconciliationChange(shown, heading, () => undefined);

  const works = shown.mayWork && shown.state === "working";

  const { brokenMatches, figures } = shown;
  const isRest = figures.matchesBroken > brokenMatches.length;

  const breakLabel =
    brokenMatches.length === 1
      ? "Take apart the one that no longer counts"
      : `Take apart ${isRest ? "the first" : "all"} ${brokenMatches.length} that no longer count`;

  const undo = (kind: "undo" | "undoAll", matchIds: string[]) =>
    change.sending.send({
      kind,
      body: {
        legalEntityId: shown.legalEntityId,
        reconciliationId: shown.reconciliationId,
        matches: [],
        undo: matchIds,
        expectedRevision: shown.revision,
      },
    });

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-6">
      <h3
        id={headingId}
        ref={heading}
        tabIndex={-1}
        className="font-semibold outline-none"
      >
        What’s matched
      </h3>
      {change.problem}
      {change.done}
      {works && brokenMatches.length > 0 ? (
        <Button
          variant="outline"
          size="multiline"
          className="self-start"
          disabled={change.sending.pending}
          focusableWhenDisabled
          onClick={() => undo("undoAll", brokenMatches)}
        >
          {breakLabel}
        </Button>
      ) : null}
      <Filters
        label="Which matches to show"
        filters={filters}
        onChange={(next) => setFilters((now) => ({ ...now, ...next }))}
      />
      <SideList
        reconciliationId={shown.reconciliationId}
        list="matches"
        itemsOf={matchItems}
        title="Matches"
        empty="No match to show."
        filters={filters}
        keyOf={({ matchId }) => matchId}
      >
        {({ matchId, isBroken, members }) => (
          <>
            {isBroken ? (
              <p className="font-medium">
                A bank row in it no longer counts. Take this match apart.
              </p>
            ) : null}
            <Members members={members} />
            {works ? (
              <Button
                variant="outline"
                size="sm"
                className="self-start"
                disabled={change.sending.pending}
                focusableWhenDisabled
                aria-label={`Take apart the match of ${members.map(({ amountCents }) => moneyWords(amountCents ?? 0)).join(", ")}`}
                onClick={() => undo("undo", [matchId])}
              >
                Take apart
              </Button>
            ) : null}
          </>
        )}
      </SideList>
    </section>
  );
}
