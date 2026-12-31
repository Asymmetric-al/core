"use client";

import { ENTRY_REFUSED } from "@asym/api/admin/accounting/entries-answer";
import type { EntryDetail } from "@asym/api/admin/accounting/entries-answer";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { Alert, AlertTitle } from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import { CircleCheck } from "lucide-react";
import { useId } from "react";
import type { ReactNode } from "react";

import { inDollars } from "./amounts";
import { CORRECTION_WORDS, KIND_WORDS, SOURCE_WORDS } from "./entries-words";
import { EntryLines } from "./entry-lines";
import { Day, Moment } from "./moment";
import { ReadingStatus, useEntry } from "./use-entries";

import type { Writing } from "./entry-form";

const TITLES = {
  loading: "Loading this entry",
  failed: "This entry couldn’t load",
  old: "This may be out of date",
};

function Fact({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-muted-foreground">{term}</dt>
      <dd className="wrap-anywhere">{children}</dd>
    </div>
  );
}

function Source({
  source: { event, contributionId, releaseSequence },
}: {
  source: NonNullable<EntryDetail["source"]>;
}) {
  const release = `release ${releaseSequence}`;
  const what = `A ${SOURCE_WORDS[event]}`;

  return contributionId ? (
    <>
      <Link
        href={`/contributions/${contributionId}`}
        className="underline underline-offset-4"
      >
        {event === "gift_posted" ? what : `${what} of a gift`} in Contributions
      </Link>
      , posted by {release}
    </>
  ) : (
    `${what}, posted by ${release}`
  );
}

function EntryFacts({ entry }: { entry: EntryDetail }) {
  const dates = entry.source?.dates;

  return (
    <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
      <Fact term="Total">
        <span className="tabular-nums">{inDollars(entry.amountCents)}</span>
      </Fact>
      <Fact term="Kind">{KIND_WORDS[entry.entryKind]}</Fact>
      {entry.source ? (
        <Fact term="Comes from">
          <Source source={entry.source} />
        </Fact>
      ) : null}
      {dates ? (
        <>
          <Fact term="Money moved">
            <Day on={dates.happenedOn} />
          </Fact>
          <Fact term="Recorded in Asym">
            <Day on={dates.recordedOn} />
          </Fact>
          <Fact term="Date in your books">
            <Day on={dates.accountingDate} />
          </Fact>
          <Fact term="Date in outside accounting software">
            None, because Asym keeps these books
          </Fact>
        </>
      ) : null}
      {entry.reason ? <Fact term="Why">{entry.reason}</Fact> : null}
      {entry.reference ? <Fact term="Reference">{entry.reference}</Fact> : null}
      <Fact term="Posted">
        <Moment at={entry.postedAt} />
        {entry.postedByName ? ` by ${entry.postedByName}` : null}
      </Fact>
    </dl>
  );
}

function FromSource({
  source,
  onOpen,
}: Pick<EntryDetail, "source"> & { onOpen: (entryId: string) => void }) {
  const giftEntryId = source?.giftEntryId;
  const returnsEntryId = source?.returnsEntryId;

  return (
    <div className="flex flex-col gap-3 text-sm">
      <p className="text-muted-foreground">{ENTRY_REFUSED.entry_from_source}</p>
      {source?.dates && !giftEntryId ? (
        <p className="text-muted-foreground">
          Its gift is from before your books opened, so it has no entry here.
        </p>
      ) : null}
      {giftEntryId || returnsEntryId ? (
        <div className="flex flex-wrap gap-2">
          {giftEntryId ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => onOpen(giftEntryId)}
            >
              Open the entry of the gift
            </Button>
          ) : null}
          {returnsEntryId ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => onOpen(returnsEntryId)}
            >
              Open the entry of the refund that failed
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function Corrections({
  entry,
  canManage,
  onOpen,
  onCorrect,
}: {
  entry: EntryDetail;
  canManage: boolean;
  onOpen: (entryId: string) => void;
  onCorrect?: (writing: Writing) => void;
}) {
  const { correctsEntryId, correctedBy } = entry;

  if (entry.origin === "source_fact") {
    return <FromSource source={entry.source} onOpen={onOpen} />;
  }

  if (entry.origin === "opening") {
    return (
      <p className="text-sm text-muted-foreground">
        {ENTRY_REFUSED.entry_is_opening}
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-3 text-sm">
      {entry.origin === "restriction_release" && !correctedBy ? (
        <p className="text-muted-foreground">
          {correctsEntryId
            ? "This took a release back, so the restriction holds the money again."
            : `A release can’t be changed. To undo it, reverse it${onCorrect ? "" : " under Entries"}. Then the restriction holds the money again.`}
        </p>
      ) : null}
      {correctedBy ? (
        <p>
          {correctedBy.correction === "reversal"
            ? "This entry was reversed."
            : "Another entry corrects this one."}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {correctsEntryId ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => onOpen(correctsEntryId)}
          >
            Open the entry it corrects
          </Button>
        ) : null}
        {correctedBy ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => onOpen(correctedBy.entryId)}
          >
            {correctedBy.correction === "reversal"
              ? "Open the reversal"
              : "Open the correction"}
          </Button>
        ) : null}
        {canManage && onCorrect && !correctedBy ? (
          <>
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                onCorrect({ correction: "reversal", original: entry })
              }
            >
              Reverse entry
            </Button>
            {entry.origin === "restriction_release" ? null : (
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  onCorrect({ correction: "adjustment", original: entry })
                }
              >
                Post a correction
              </Button>
            )}
          </>
        ) : null}
      </div>
    </div>
  );
}

export function EntryPage({
  legalEntityId,
  entryId,
  justPosted,
  postedTitle = "The entry was posted",
  canManage,
  onOpen,
  onCorrect,
  onBack,
  backLabel = "Back to all entries",
}: {
  legalEntityId: string;
  entryId: string;
  justPosted: boolean;
  postedTitle?: string;
  canManage: boolean;
  onOpen: (entryId: string) => void;
  onCorrect?: (writing: Writing) => void;
  onBack: () => void;
  backLabel?: string;
}) {
  const headingId = useId();
  const { entry, failed, retry } = useEntry({ legalEntityId }, entryId);

  return (
    <div className="flex flex-col gap-4">
      <Button
        variant="outline"
        size="sm"
        className="self-start"
        onClick={onBack}
      >
        {backLabel}
      </Button>
      {justPosted ? (
        <Alert role="status">
          <CircleCheck aria-hidden="true" />
          <AlertTitle>{postedTitle}</AlertTitle>
        </Alert>
      ) : null}
      <ReadingStatus
        titles={TITLES}
        shown={entry !== null}
        failed={failed}
        retry={retry}
      />
      {entry ? (
        <section aria-labelledby={headingId} className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center gap-2">
            <h3 id={headingId} className="text-sm font-medium">
              Entry of <Day on={entry.entryDate} />
            </h3>
            {entry.correction ? (
              <Badge variant="outline">
                {CORRECTION_WORDS[entry.correction]}
              </Badge>
            ) : null}
          </div>
          <EntryFacts entry={entry} />
          <EntryLines lines={entry.lines} funds={entry.funds} />
          <Corrections
            entry={entry}
            canManage={canManage}
            onOpen={onOpen}
            onCorrect={onCorrect}
          />
        </section>
      ) : null}
    </div>
  );
}
