"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { Button } from "@asym/ui/components/shadcn/button";
import { Item, ItemContent, ItemGroup } from "@asym/ui/components/shadcn/item";
import { useId } from "react";

import { Fact, Facts } from "./facts";
import {
  CAUSES,
  canOpen,
  countryName,
  holdName,
  inNumbers,
  inOneList,
  kindName,
} from "./records-words";
import { reviewQueue } from "./review-queue";

import type { OpenRecords } from "./record-list";
import type { QueueEntry } from "./review-queue";
import type { RecordEntity } from "@asym/api/field-accounts/records/answer";

const WORKERS_TO_REVIEW = "/workers?review=unreviewed";

function CauseItem({
  entry: { cause, listed, kinds, holds },
  jurisdiction,
  onOpen,
}: {
  entry: QueueEntry;
  jurisdiction: string;
  onOpen: OpenRecords;
}) {
  const id = useId();
  const { title, means, who, needed, todo } = CAUSES[cause];

  const isAboutReviews =
    cause === "no_reviewed_schedule" || cause === "schedule_review_due";

  return (
    <Item variant="outline" size="sm" aria-labelledby={id}>
      <ItemContent className="min-w-0 gap-3">
        <h3 id={id} className="font-medium">
          {title}
        </h3>
        <Facts>
          <Fact term="What it means">{means}</Fact>
          <Fact term="Who acts">{who}</Fact>
          <Fact term="What is needed">
            {needed}
            {isAboutReviews ? ` Country: ${countryName(jurisdiction)}.` : null}
          </Fact>
          <Fact term="What you can do">
            {cause === "protection_level_not_reviewed" ? (
              <Link
                href={WORKERS_TO_REVIEW}
                className="underline underline-offset-4"
              >
                {todo}
              </Link>
            ) : (
              todo
            )}
          </Fact>
        </Facts>
        <ul
          aria-label={`${title}: what it concerns`}
          className="flex flex-wrap items-center gap-2"
        >
          {kinds.map(({ kind, records }) => {
            const name = kindName(kind.purpose);

            const words =
              records === 0 ? name : `${name}: ${inNumbers(records)}`;

            return (
              <li key={kind.purpose} className="min-w-0 max-w-full">
                {records > 0 && canOpen(kind) ? (
                  <Button
                    variant="outline"
                    size="multiline"
                    onClick={({ currentTarget }) =>
                      onOpen({ kind, cause: listed }, currentTarget)
                    }
                  >
                    {words}
                  </Button>
                ) : (
                  words
                )}
              </li>
            );
          })}
          {holds.map((hold) => (
            <li key={hold.id} className="wrap-anywhere">
              {holdName(hold)}, placed by {hold.placedBy}
            </li>
          ))}
        </ul>
      </ItemContent>
    </Item>
  );
}

export function NeedsReview({
  entity,
  others,
  onOpen,
}: {
  entity: RecordEntity;
  others: readonly RecordEntity[];
  onOpen: OpenRecords;
}) {
  const id = useId();
  const queue = reviewQueue(entity);

  const waiting = others.filter((other) => reviewQueue(other).length > 0);

  return (
    <section
      aria-labelledby={id}
      className="flex w-full flex-col items-start gap-3"
    >
      <h2 id={id} className="text-lg font-semibold tracking-tight">
        Needs records review
      </h2>
      {queue.length === 0 ? (
        <p className="text-sm">Nothing needs records review.</p>
      ) : (
        <ItemGroup aria-labelledby={id} className="w-full gap-2">
          {queue.map((entry) => (
            <CauseItem
              key={entry.cause}
              entry={entry}
              jurisdiction={entity.jurisdiction}
              onOpen={onOpen}
            />
          ))}
        </ItemGroup>
      )}
      {waiting.length === 0 ? null : (
        <p className="text-sm">
          Also look at {inOneList(waiting.map(({ name }) => name))}.
        </p>
      )}
    </section>
  );
}
