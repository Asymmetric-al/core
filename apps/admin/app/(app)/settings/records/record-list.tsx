"use client";

import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Item,
  ItemContent,
  ItemGroup,
  ItemTitle,
} from "@asym/ui/components/shadcn/item";
import { ScrollArea } from "@asym/ui/components/shadcn/scroll-area";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@asym/ui/components/shadcn/sheet";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useId, useRef, useState } from "react";
import type { RefObject } from "react";

import { Day, useDayName } from "../../_lib/moment";
import { runDetached } from "../../_lib/route-guards";
import { ReadProblem } from "../../field-accounts/read-problem";
import { useShowMore } from "../../field-accounts/show-more";
import { useRecordList } from "./records-api";
import {
  CAUSES,
  dayIn,
  kindName,
  recordTitle,
  standingOf,
} from "./records-words";

import type { ListedCause } from "./records-words";
import type {
  FieldRecord,
  RecordKind,
  WithheldCause,
} from "@asym/api/field-accounts/records/answer";

type Opened = { kind: RecordKind; cause: ListedCause | null };

export type OpenRecords = (opened: Opened, opener: HTMLButtonElement) => void;

const WITHHELD: Record<WithheldCause, string> = {
  protected_person: "It is about a protected person.",
  protection_level_not_reviewed:
    "Nobody has reviewed the security level of a person in it.",
};

function RecordItem({
  kind,
  record,
  observedAt,
}: {
  kind: RecordKind;
  record: FieldRecord;
  observedAt: string;
}) {
  const id = useId();
  const dayName = useDayName();
  const { cause, held, keepNoLongerThan, recordedAt, withheld } = record;
  const isPastLimit = cause === "past_limit" || cause === "held_past_limit";

  return (
    <Item variant="outline" size="sm" tabIndex={-1} aria-labelledby={id}>
      <ItemContent className="min-w-0 gap-1">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
          <div className="min-w-0 wrap-anywhere">
            <ItemTitle id={id}>
              <span dir="auto">{recordTitle(kind.purpose, record)}</span>
            </ItemTitle>
          </div>
          {held ? <Badge variant="outline">Legal hold</Badge> : null}
        </div>
        <p>
          {standingOf(kind, record, observedAt, (at) => dayName(dayIn(at)))}
        </p>
        {isPastLimit && keepNoLongerThan ? (
          <p>
            The longest period ended on <Day on={dayIn(keepNoLongerThan)} />.
          </p>
        ) : null}
        {withheld ? <p>{WITHHELD[withheld]}</p> : null}
        <p className="text-muted-foreground">
          In Asym since <Day on={dayIn(recordedAt)} />.
        </p>
      </ItemContent>
    </Item>
  );
}

function RecordList({
  legalEntityId,
  opened: { kind, cause },
  observedAt,
}: {
  legalEntityId: string;
  opened: Opened;
  observedAt: string;
}) {
  const items = useRef<HTMLDivElement>(null);

  const query = useRecordList({
    legalEntityId,
    purpose: kind.purpose,
    cause,
  });

  const records = query.data?.pages.flatMap((page) => page.records) ?? [];

  const showMore = useShowMore(items, records.length, async () => {
    const more = await query.fetchNextPage({ cancelRefetch: false });

    return more.isSuccess;
  });

  if (query.isPending && query.isPaused) {
    return <p role="status">Waiting for a connection.</p>;
  }

  if (query.isPending) {
    return (
      <div role="status">
        <span className="sr-only">Loading the records</span>
        <Skeleton className="h-24 rounded-lg" />
      </div>
    );
  }

  if (query.isLoadingError) {
    return (
      <>
        <ReadProblem
          title="These records couldn’t load"
          description="Check your connection, then try again."
        />
        <Button
          variant="outline"
          size="sm"
          disabled={query.isFetching}
          focusableWhenDisabled
          onClick={() => runDetached(query.refetch())}
        >
          Try again
        </Button>
      </>
    );
  }

  return (
    <>
      {query.isRefetchError ? (
        <ReadProblem
          warning
          title="Couldn’t refresh these records"
          description="What you see may be out of date."
        />
      ) : null}
      {records.length === 0 ? (
        <p className="text-sm">There is no such record any more.</p>
      ) : (
        <ItemGroup
          ref={items}
          aria-label={kindName(kind.purpose)}
          className="w-full gap-2"
        >
          {records.map((record) => (
            <RecordItem
              key={record.key}
              kind={kind}
              record={record}
              observedAt={observedAt}
            />
          ))}
        </ItemGroup>
      )}
      {query.isFetchNextPageError ? (
        <ReadProblem
          title="The next ones couldn’t load"
          description="Check your connection, then show more again."
        />
      ) : null}
      {query.hasNextPage ? (
        <Button
          variant="outline"
          size="sm"
          disabled={query.isFetching}
          focusableWhenDisabled
          onClick={() => runDetached(showMore())}
        >
          Show more
        </Button>
      ) : null}
    </>
  );
}

export function useRecordsPanel(
  legalEntityId: string,
  observedAt: string,
  notice: RefObject<HTMLElement | null>,
) {
  const [open, setOpen] = useState(false);
  const [opened, setOpened] = useState<Opened | null>(null);
  const opener = useRef<HTMLButtonElement | null>(null);

  const onOpen: OpenRecords = (next, button) => {
    opener.current = button;
    setOpened(next);
    setOpen(true);
  };

  return {
    onOpen,
    panel: (
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent
          className="w-full sm:max-w-lg"
          finalFocus={() =>
            opener.current?.isConnected ? opener.current : notice.current
          }
        >
          {opened ? (
            <>
              <SheetHeader className="pr-12">
                <SheetTitle>{kindName(opened.kind.purpose)}</SheetTitle>
                <SheetDescription>
                  {opened.cause === null
                    ? "What Asym holds now, the newest first."
                    : `Only these: ${CAUSES[opened.cause].title}.`}
                </SheetDescription>
              </SheetHeader>
              <ScrollArea className="min-h-0 flex-1">
                <div className="flex flex-col items-start gap-3 px-4 pb-6">
                  <RecordList
                    key={`${opened.kind.purpose}/${opened.cause}`}
                    legalEntityId={legalEntityId}
                    opened={opened}
                    observedAt={observedAt}
                  />
                </div>
              </ScrollArea>
            </>
          ) : null}
        </SheetContent>
      </Sheet>
    ),
  };
}
