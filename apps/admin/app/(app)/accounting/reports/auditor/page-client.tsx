"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button, ButtonLink } from "@asym/ui/components/shadcn/button";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, Download } from "lucide-react";
import { useEffect, useId, useRef } from "react";

import { PERIODS_QUERY_KEY } from "../../accounting-api";
import { ReportsHeldNotice } from "../../book-check";
import { Moment, useDayName, useMonthName } from "../../moment";
import { ReadingFailed } from "../../reading-failed";
import { SECTIONS } from "../../section-ids";
import { usePeriods } from "../../use-periods";
import { ReportLinks } from "../report-choices";
import {
  NotOurBooks,
  Notice,
  ReportDoorway,
  ReportShell,
} from "../report-shell";
import { downloadYear, failureWords, isRefusedYear } from "./auditor-api";
import { BEFORE_SENDING, FILE_HOLDS, exportYears } from "./auditor-words";

import type { ExportYear } from "./auditor-words";

const FRAME = {
  title: "For your auditor",
  description:
    "Download the same files for a closed fiscal year each time. Totals by region are separate.",
};

function YearsSkeleton() {
  return (
    <div role="status" aria-label="Loading your fiscal years">
      <Skeleton className="h-48 rounded-lg" />
    </div>
  );
}

export function AuditorExportLoading() {
  return (
    <ReportShell frame={FRAME}>
      <YearsSkeleton />
    </ReportShell>
  );
}

function WordList({
  title,
  items,
}: {
  title: string;
  items: readonly string[];
}) {
  const headingId = useId();

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h2 id={headingId} className="text-lg font-semibold tracking-tight">
        {title}
      </h2>
      <ul className="flex list-disc flex-col gap-1 pl-5 text-sm text-muted-foreground">
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </section>
  );
}

function StillToDo({ year }: { year: ExportYear }) {
  const monthName = useMonthName();

  return year.over ? (
    <>
      <p>The file is ready once these months are closed for good:</p>
      <ul className="flex list-disc flex-col gap-0.5 pl-5">
        {year.missing.map(({ start, need }) => (
          <li key={start}>
            {monthName(start)} {need}
          </li>
        ))}
      </ul>
      <div>
        <ButtonLink
          variant="outline"
          size="sm"
          render={<Link href={`/accounting#${SECTIONS.periods}`} />}
        >
          Go to your months
        </ButtonLink>
      </div>
    </>
  ) : (
    <p>
      This year isn’t over yet. The file is ready once every month of it is
      closed for good.
    </p>
  );
}

function YearItem({
  year,
  legalEntityId,
}: {
  year: ExportYear;
  legalEntityId: string;
}) {
  const headingId = useId();
  const warningId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const dayName = useDayName();
  const queryClient = useQueryClient();
  const name = `${dayName(year.start)} to ${dayName(year.end)}`;
  const ready = year.lastClose !== null;
  const wasReady = useRef(ready);

  const { mutate, data, error, isPending, variables } = useMutation({
    mutationFn: (file: "zip" | "regions") =>
      downloadYear({
        legalEntityId,
        yearStart: year.start,
        file,
      }),
    onError: async (failure) => {
      if (isRefusedYear(failure)) {
        await queryClient.invalidateQueries({ queryKey: PERIODS_QUERY_KEY });
      }
    },
  });

  useEffect(() => {
    if (
      wasReady.current &&
      !ready &&
      document.activeElement === document.body
    ) {
      heading.current?.focus();
    }

    wasReady.current = ready;
  }, [ready]);

  return (
    <li
      aria-labelledby={headingId}
      className="flex flex-col gap-3 py-4 text-sm"
    >
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3
            id={headingId}
            ref={heading}
            tabIndex={-1}
            className="font-medium outline-none"
          >
            {name}
          </h3>
          <Badge variant={ready ? "default" : "outline"}>
            {ready ? "Ready to download" : "Not closed yet"}
          </Badge>
        </div>
        {ready ? (
          <Button
            variant="outline"
            size="sm"
            aria-label={`Download the file for ${name}`}
            aria-busy={(isPending && variables === "zip") || undefined}
            disabled={isPending}
            focusableWhenDisabled
            onClick={() => mutate("zip")}
          >
            <Download aria-hidden="true" />
            {isPending && variables === "zip" ? "Making the file…" : "Download"}
          </Button>
        ) : null}
      </div>
      <div className="flex flex-col gap-2 text-muted-foreground">
        {year.lastClose ? (
          <p className="wrap-anywhere">
            Its last month was closed for good{" "}
            <Moment at={year.lastClose.changedAt} />
            {year.lastClose.changedByName
              ? ` by ${year.lastClose.changedByName}`
              : null}
            .
          </p>
        ) : (
          <StillToDo year={year} />
        )}
        {year.booksStart ? (
          <p>
            Your books in Asym start on {dayName(year.booksStart)}. The file has
            their opening balances and nothing else from before that day.
          </p>
        ) : null}
      </div>
      {ready ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
          <p
            id={warningId}
            className="min-w-0 flex-1 basis-64 text-muted-foreground"
          >
            Totals by region can show where a worker lives when few people work
            in a region. Only send this file to someone who needs it.
          </p>
          <Button
            variant="outline"
            size="sm"
            aria-label={`Download totals by region for ${name}`}
            aria-describedby={warningId}
            aria-busy={(isPending && variables === "regions") || undefined}
            disabled={isPending}
            focusableWhenDisabled
            onClick={() => mutate("regions")}
          >
            <Download aria-hidden="true" />
            {isPending && variables === "regions"
              ? "Making the file…"
              : "Totals by region (CSV)"}
          </Button>
        </div>
      ) : null}
      <div role="status" className="flex flex-col gap-1 empty:hidden">
        {isPending ? (
          <p>
            Asym is making the file. A year with many entries can take a few
            minutes. Keep this page open.
          </p>
        ) : null}
        {data ? (
          <>
            <p>
              {variables === "regions"
                ? "Totals by region were downloaded."
                : "The file was downloaded."}{" "}
              Its SHA-256 digest is below.
            </p>
            <p className="font-mono wrap-anywhere">{data}</p>
            {variables === "regions" ? null : (
              <p className="text-muted-foreground">
                Give it to your auditor too. It shows that the file is the one
                Asym made. Asym keeps it with a record of who downloaded the
                file and when.
              </p>
            )}
          </>
        ) : null}
      </div>
      {error ? (
        <Alert variant="destructive" role="alert">
          <AlertCircle aria-hidden="true" />
          <AlertTitle>The file wasn’t downloaded</AlertTitle>
          <AlertDescription>{failureWords(error)}</AlertDescription>
        </Alert>
      ) : null}
    </li>
  );
}

function Years() {
  const headingId = useId();
  const { shown, failed, retry } = usePeriods();
  const years = shown ? exportYears(shown) : [];

  if (shown && shown.state !== "native") {
    return <NotOurBooks what="This file comes" />;
  }

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h2 id={headingId} className="text-lg font-semibold tracking-tight">
        Your fiscal years
      </h2>
      {failed ? (
        <ReadingFailed
          title={
            shown
              ? "These years may be out of date"
              : "Your years couldn’t load"
          }
          old={shown !== null}
          onRetry={retry}
        />
      ) : null}
      {shown || failed ? null : <YearsSkeleton />}
      {shown && years.length === 0 ? (
        <Notice title="No fiscal year yet">
          Your books in Asym have no months yet.
        </Notice>
      ) : null}
      {shown && years.length > 0 ? (
        <ul
          aria-labelledby={headingId}
          className="flex flex-col divide-y divide-border"
        >
          {years.map((year) => (
            <YearItem
              key={year.start}
              year={year}
              legalEntityId={shown.legalEntityId}
            />
          ))}
        </ul>
      ) : null}
    </section>
  );
}

export function AuditorExportPage() {
  return (
    <ReportDoorway frame={FRAME} loading={<AuditorExportLoading />}>
      {({ name }) => (
        <ReportShell frame={FRAME}>
          <div className="flex flex-col gap-6">
            <ReportsHeldNotice />
            <ReportLinks address={null} />
            <p className="text-sm wrap-anywhere">{name}</p>
            <WordList title="Before you send it" items={BEFORE_SENDING} />
            <Years />
            <WordList title="What the file holds" items={FILE_HOLDS} />
          </div>
        </ReportShell>
      )}
    </ReportDoorway>
  );
}
