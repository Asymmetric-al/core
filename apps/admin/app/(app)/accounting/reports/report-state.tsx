"use client";

import type { AccountingReport } from "@asym/api/admin/accounting/reports-answer";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { Hourglass, RefreshCw } from "lucide-react";
import { useId } from "react";

import { runDetached } from "../../_lib/route-guards";
import { ReadingFailed } from "../reading-failed";
import { entriesInWords, gapsInWords } from "./report-words";
import { useGaps } from "./use-reports";

export function WorkingReport({ reasons }: { reasons: readonly string[] }) {
  const titleId = useId();

  if (reasons.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        Every month in this report is hard closed. This isn’t an issued
        statement.
      </p>
    );
  }

  return (
    <Alert role="note" aria-labelledby={titleId}>
      <Hourglass aria-hidden="true" />
      <AlertTitle id={titleId} className="line-clamp-none">
        This is a working report: its figures can still change
      </AlertTitle>
      <AlertDescription>
        <ul className="flex flex-col gap-0.5">
          {reasons.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
      </AlertDescription>
    </Alert>
  );
}

export function NewerEntries({
  report,
  reading,
  onReadAgain,
}: {
  report: AccountingReport;
  reading: boolean;
  onReadAgain: () => void;
}) {
  const { data } = useGaps(report);
  const newer = (data?.entries ?? 0) - report.mark.entries;

  return newer > 0 ? (
    <Alert variant="warning" role="status">
      <RefreshCw aria-hidden="true" />
      <AlertTitle className="line-clamp-none">
        {entriesInWords(newer)} came in since this report was read
      </AlertTitle>
      <AlertDescription>
        <p>The figures below don’t include {newer === 1 ? "it" : "them"}.</p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="print:hidden"
          disabled={reading}
          focusableWhenDisabled
          onClick={onReadAgain}
        >
          {reading ? "Reading…" : "Read again"}
        </Button>
      </AlertDescription>
    </Alert>
  ) : null;
}

export function Missing({ report }: { report: AccountingReport }) {
  const headingId = useId();
  const { data, isError, refetch } = useGaps(report);

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h3 id={headingId} className="text-sm font-medium">
        What this report may be missing
      </h3>
      {isError ? (
        <ReadingFailed
          quiet
          old={data !== undefined}
          title={
            data
              ? "This list may be out of date"
              : "What’s missing couldn’t be checked"
          }
          onRetry={() => runDetached(refetch())}
        />
      ) : null}
      {data || isError ? null : (
        <div role="status" aria-label="Checking what’s missing">
          <Skeleton className="h-12 rounded-lg" />
        </div>
      )}
      <ul className="flex list-disc flex-col gap-1 pl-5 text-sm text-muted-foreground">
        {data
          ? gapsInWords(data).map((words) => <li key={words}>{words}</li>)
          : null}
        <li>
          Asym can’t know about anything nobody recorded, such as a bill nobody
          entered.
        </li>
      </ul>
    </section>
  );
}
