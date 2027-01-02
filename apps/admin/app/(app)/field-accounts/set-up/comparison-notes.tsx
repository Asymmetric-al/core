"use client";

import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { Progress as ProgressBar } from "@asym/ui/components/shadcn/progress";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { AlertCircle } from "lucide-react";
import { useId } from "react";

import { ReadProblem } from "../read-problem";
import { changesInWords, countOf } from "./comparison-words";

import type { Shadow } from "./comparison-words";
import type { useOpeningShadow } from "./opening-shadow-api";
import type { Progress, useComparison } from "./use-comparison";

type Comparison = ReturnType<typeof useComparison>;

const NEWER = "A newer comparison was started. It is shown here.";

export function Reading({
  query,
  onAgain,
}: {
  query: ReturnType<typeof useOpeningShadow>;
  onAgain: () => void;
}) {
  if (query.isPaused) {
    return (
      <p role="status" className="text-sm">
        Waiting for a connection.
      </p>
    );
  }

  if (query.isPending) {
    return (
      <div role="status" aria-busy="true" className="w-full">
        <span className="sr-only">Loading the comparison</span>
        <Skeleton className="h-24 rounded-lg" />
      </div>
    );
  }

  if (!query.isError || query.isFetchNextPageError) {
    return null;
  }

  return (
    <>
      {query.data ? (
        <ReadProblem
          warning
          title="Couldn’t refresh"
          description="This is the last reading. It may be out of date."
        />
      ) : (
        <ReadProblem
          title="Couldn’t read the comparison"
          description="Check your connection, then try again."
        />
      )}
      <Button
        variant="outline"
        disabled={query.isFetching}
        focusableWhenDisabled
        onClick={onAgain}
      >
        Try again
      </Button>
    </>
  );
}

const isDone = ({ giftsDone, giftsExpected }: Progress) =>
  giftsDone >= giftsExpected;

const percentOf = ({ giftsDone, giftsExpected }: Progress) =>
  giftsExpected > 0 ? Math.min(100, (giftsDone / giftsExpected) * 100) : 100;

const resultInWords = (result: NonNullable<Shadow["result"]>) =>
  result.outcome === "matches" ? "The figures match." : "The figures differ.";

function statusInWords(
  { running, progress, ended, about }: Comparison,
  shadow: Shadow | null,
) {
  if (running) {
    return progress && isDone(progress)
      ? "Comparing the figures"
      : "Working through the gifts";
  }

  if (about && shadow && shadow.version > about.version) {
    return NEWER;
  }

  if (about && shadow?.version === about.version) {
    if (shadow.result) {
      return resultInWords(shadow.result);
    }

    if (!about.begun) {
      return "The comparison started.";
    }
  }

  if (ended?.outcome === "paused") {
    return "Paused.";
  }

  return ended?.outcome === "out_of_date" ? "This comparison can’t go on." : "";
}

function problemInWords(
  { about }: Comparison,
  shadow: Shadow | null,
  unfinished: Shadow | null,
) {
  if (!about) {
    return "The comparison didn’t start";
  }

  const isBehind = (shadow?.version ?? 0) < about.version;

  if (!about.begun) {
    return isBehind ? "The comparison may have started" : null;
  }

  return isBehind || unfinished?.version === about.version
    ? "The comparison stopped"
    : null;
}

export function Problem({
  comparison,
  shadow,
  unfinished,
}: {
  comparison: Comparison;
  shadow: Shadow | null;
  unfinished: Shadow | null;
}) {
  const { error, running } = comparison;

  const title =
    error && !running ? problemInWords(comparison, shadow, unfinished) : null;

  return error && title ? (
    <ReadProblem title={title} description={error.message} />
  ) : null;
}

export function Standing({
  comparison,
  shadow,
  unfinished,
}: {
  comparison: Comparison;
  shadow: Shadow | null;
  unfinished: Shadow | null;
}) {
  const { running } = comparison;
  const progress = running ? comparison.progress : unfinished;
  const status = statusInWords(comparison, shadow);
  const isSeen = running || status === NEWER;

  return (
    <>
      <p role="status" className={isSeen ? "text-sm font-medium" : "sr-only"}>
        {status}
      </p>
      {running || unfinished ? (
        <div className="flex w-full max-w-prose flex-col gap-2 text-sm">
          {progress ? (
            <p className="tabular-nums">
              {`${progress.giftsDone.toLocaleString("en-US")} of ${countOf(progress.giftsExpected, "gift", "gifts")}`}
            </p>
          ) : null}
          {running ? (
            <>
              <ProgressBar
                aria-label="Gifts worked through"
                value={progress ? percentOf(progress) : null}
              />
              <p className="text-muted-foreground">
                Keep this page open while it runs. If you leave, you or a
                colleague can continue later.
              </p>
            </>
          ) : (
            <p>
              This comparison isn’t finished. What is done so far is kept. You
              or a colleague can continue it.
            </p>
          )}
        </div>
      ) : null}
    </>
  );
}

export function OutOfDate({
  changes,
  hasResult,
  canCompare,
}: {
  changes: string[];
  hasResult: boolean;
  canCompare: boolean;
}) {
  const titleId = useId();

  return (
    <Alert role="note" variant="warning" aria-labelledby={titleId}>
      <AlertCircle aria-hidden="true" />
      <AlertTitle id={titleId}>
        {hasResult
          ? "This result is out of date"
          : "This comparison can’t go on"}
      </AlertTitle>
      <AlertDescription>
        <ul aria-label="What changed" className="list-disc ps-4">
          {changesInWords(changes).map((change) => (
            <li key={change}>{change}</li>
          ))}
        </ul>
        {canCompare ? (
          <p>
            {hasResult
              ? "Compare again before you rely on it."
              : "Compare again to start a new one."}
          </p>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}

export function LaterGifts({ since }: { since: number }) {
  return (
    <p className="max-w-prose text-sm">
      {countOf(
        since,
        "gift was posted or changed after this comparison, so the result doesn’t show it as it is now. Compare again to include that.",
        "gifts were posted or changed after this comparison, so the result doesn’t show them as they are now. Compare again to include that.",
      )}
    </p>
  );
}
