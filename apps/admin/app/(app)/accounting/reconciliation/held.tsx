"use client";

import type { FinishedReconciliation } from "@asym/api/admin/accounting/reconciliation-answer";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useId, useState } from "react";
import type { ReactNode } from "react";

import { runDetached } from "../../_lib/route-guards";
import { Day, Moment } from "../moment";
import { ReadingFailed } from "../reading-failed";
import { FromBooksToStatement, FundShares } from "./figures";
import { Members } from "./matches";
import { Pages } from "./pages";
import { moneyWords, openWords } from "./reconciliation-words";
import { useFinished } from "./use-reconciliation";

interface Place {
  reconciliationId: string;
  sequence: number;
}

function HeldList<Item>({
  place: { reconciliationId, sequence },
  title,
  total,
  itemsOf,
  children,
}: {
  place: Place;
  title: string;
  total: number;
  itemsOf: (found: FinishedReconciliation) => readonly Item[];
  children: (item: Item) => ReactNode;
}) {
  const titleId = useId();
  const [offset, setOffset] = useState(0);

  const { data, isError, isPlaceholderData, refetch } = useFinished(
    reconciliationId,
    sequence,
    offset,
  );

  const items = data ? itemsOf(data.found) : [];

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-2">
      <h4 id={titleId} className="font-medium">
        {title}: {total.toLocaleString("en-US")}
      </h4>
      {isError ? (
        <ReadingFailed
          title="This list couldn’t load"
          onRetry={() => runDetached(refetch())}
        />
      ) : null}
      <ul
        aria-labelledby={titleId}
        aria-busy={isPlaceholderData}
        className="flex flex-col divide-y divide-border"
      >
        {items.map((item, index) => (
          <li key={(data?.offset ?? 0) + index} className="py-2 wrap-anywhere">
            {children(item)}
          </li>
        ))}
      </ul>
      <Pages
        what={title}
        offset={data?.offset ?? offset}
        shown={items.length}
        total={total}
        changing={isPlaceholderData}
        onOffset={setOffset}
      />
    </section>
  );
}

export function Held(place: Place) {
  const { data, error, refetch } = useFinished(
    place.reconciliationId,
    place.sequence,
    0,
  );

  if (!data) {
    return error ? (
      <ReadingFailed
        title="What was finished couldn’t load"
        onRetry={() => runDetached(refetch())}
      />
    ) : (
      <div role="status" aria-label="Loading what was finished">
        <Skeleton className="h-40 rounded-lg" />
      </div>
    );
  }

  const { figures, recordedAt, recordedByName, openTotal, matchesTotal } =
    data.found;

  return (
    <div className="flex flex-col gap-6 rounded-lg border border-border p-4 text-sm">
      <p className="text-muted-foreground">
        As it was when it was finished <Moment at={recordedAt} />
        {recordedByName ? ` by ${recordedByName}` : null}. It covered{" "}
        <Day on={figures.startsOn} /> to <Day on={figures.endDate} />. Funds and
        people have the names they have today.
      </p>
      <FromBooksToStatement figures={figures} />
      <FundShares figures={figures} />
      <HeldList
        place={place}
        title="Not at the bank yet"
        total={openTotal}
        itemsOf={({ openList }) => openList}
      >
        {(item) => (
          <>
            {openWords(item.amountCents)}, <Day on={item.date} />:{" "}
            {moneyWords(item.amountCents)}
            {item.reference ? ` · Reference ${item.reference}` : null}
            {item.reason ? ` · ${item.reason}` : null}
          </>
        )}
      </HeldList>
      <HeldList
        place={place}
        title="Matches"
        total={matchesTotal}
        itemsOf={({ matches }) => matches}
      >
        {(members) => <Members members={members} />}
      </HeldList>
    </div>
  );
}
