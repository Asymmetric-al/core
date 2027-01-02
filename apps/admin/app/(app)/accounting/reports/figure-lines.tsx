"use client";

import type {
  AccountingReport,
  ReportLine,
} from "@asym/api/admin/accounting/reports-answer";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@asym/ui/components/shadcn/sheet";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import {
  TableBody,
  TableCell,
  TableRow,
} from "@asym/ui/components/shadcn/table";
import { AlertCircle, RefreshCw } from "lucide-react";
import { useRef, useState } from "react";
import type { RefObject } from "react";

import { inDollars } from "../amounts";
import {
  CORRECTION_WORDS,
  PURPOSE_WORDS,
  RESTRICTION_WORDS,
} from "../entries-words";
import { EntryPage } from "../entry-page";
import { Day, useDayName } from "../moment";
import { ReadingFailed } from "../reading-failed";
import {
  Amount,
  EmptyCell,
  PlainCell,
  ReportTable,
  RowHead,
  shownCents,
} from "./report-table";
import type { Opened } from "./report-table";
import { entriesInWords, lineFundName, linesInWords } from "./report-words";
import { isReportChanged } from "./reports-api";
import { useLines } from "./use-reports";

function LineRow({ line, onOpen }: { line: ReportLine; onOpen: () => void }) {
  const dayName = useDayName();
  const { donorRestriction, expenseFunction, debitCents, creditCents } = line;

  return (
    <TableRow>
      <RowHead>
        <Day on={line.entryDate} />
        {line.correction ? (
          <>
            {" "}
            <Badge variant="outline">{CORRECTION_WORDS[line.correction]}</Badge>
          </>
        ) : null}
        <div className="text-muted-foreground">
          {[
            `${line.accountNumber} ${line.accountName}`,
            lineFundName(line.fundName),
            RESTRICTION_WORDS[donorRestriction],
            expenseFunction && PURPOSE_WORDS[expenseFunction].title,
          ]
            .filter(Boolean)
            .join(" · ")}
        </div>
      </RowHead>
      {debitCents === null ? <EmptyCell /> : <PlainCell cents={debitCents} />}
      {creditCents === null ? <EmptyCell /> : <PlainCell cents={creditCents} />}
      <TableCell>
        <div className="flex justify-end">
          <Button
            variant="outline"
            size="sm"
            aria-label={`Open the entry of ${dayName(line.entryDate)}, line ${line.ordinal}`}
            onClick={onOpen}
          >
            Open
          </Button>
        </div>
      </TableCell>
    </TableRow>
  );
}

const ReadAgain = ({ onReadAgain }: { onReadAgain: () => void }) => (
  <Button type="button" variant="outline" size="sm" onClick={onReadAgain}>
    Read the report again
  </Button>
);

function Lines({
  report,
  opened: { label, figure },
  onOpen,
  onReadAgain,
}: {
  report: AccountingReport;
  opened: Opened;
  onOpen: (entryId: string) => void;
  onReadAgain: () => void;
}) {
  const { first, newer, lines, error, more, loadingMore, loadMore, retry } =
    useLines(report, figure.behind);

  if (isReportChanged(error)) {
    return (
      <Alert variant="warning">
        <RefreshCw aria-hidden="true" />
        <AlertTitle>Your books changed</AlertTitle>
        <AlertDescription>
          <p>They changed since this report was read.</p>
          <ReadAgain onReadAgain={onReadAgain} />
        </AlertDescription>
      </Alert>
    );
  }

  const failed = error ? (
    <ReadingFailed
      title={first ? "More lines couldn’t load" : "The lines couldn’t load"}
      onRetry={retry}
    />
  ) : null;

  if (!first) {
    return (
      failed ?? (
        <div role="status" aria-label="Loading the lines">
          <Skeleton className="h-40 rounded-lg" />
        </div>
      )
    );
  }

  const missingRevision =
    first.periodRevision === undefined || report.periodRevision === undefined;

  const addsUp =
    Math.abs(first.debitCents - first.creditCents) === Math.abs(figure.cents);

  return (
    <>
      <p className="text-sm">
        {first.count === 0
          ? "No line is behind this figure."
          : `${linesInWords(first.count)}, newest first: ${inDollars(first.debitCents)} in debits and ${inDollars(first.creditCents)} in credits.`}
      </p>
      {addsUp ? null : (
        <Alert variant="destructive">
          <AlertCircle aria-hidden="true" />
          <AlertTitle>These lines don’t add up</AlertTitle>
          <AlertDescription>
            What was read doesn’t add up to the figure. Read the report again.
            If you still see this, contact support.
          </AlertDescription>
        </Alert>
      )}
      {missingRevision || first.periodRevision !== report.periodRevision ? (
        <Alert variant="warning">
          <RefreshCw aria-hidden="true" />
          <AlertTitle>
            {missingRevision
              ? "Asym can’t tell whether a month was closed or reopened"
              : "A month was closed or reopened"}
          </AlertTitle>
          <AlertDescription>
            <p>
              {missingRevision
                ? "The report or its lines lack the record of month changes needed to check this."
                : "That was after this report was read, so what it says about its months may be old."}
            </p>
            {newer === 0 ? <ReadAgain onReadAgain={onReadAgain} /> : null}
          </AlertDescription>
        </Alert>
      ) : null}
      {newer > 0 ? (
        <div className="flex flex-col items-start gap-2">
          <p className="text-sm text-muted-foreground">
            {entriesInWords(newer)} came in since the report was read. This list
            leaves {newer === 1 ? "it" : "them"} out, as the figure does.
          </p>
          <ReadAgain onReadAgain={onReadAgain} />
        </div>
      ) : null}
      {lines.length > 0 ? (
        <ReportTable
          caption={`The lines of ${label}`}
          first="Date, account and fund"
          columns={["Debit", "Credit", "Entry"]}
        >
          <TableBody>
            {lines.map((line) => (
              <LineRow
                key={`${line.entryId}-${line.ordinal}`}
                line={line}
                onOpen={() => onOpen(line.entryId)}
              />
            ))}
          </TableBody>
        </ReportTable>
      ) : null}
      {failed}
      {more && !failed ? (
        <Button
          variant="outline"
          className="self-start"
          disabled={loadingMore}
          focusableWhenDisabled
          onClick={loadMore}
        >
          {loadingMore ? "Loading…" : "Show more lines"}
        </Button>
      ) : null}
    </>
  );
}

function OpenedFigure({
  report,
  opened,
  title,
  onReadAgain,
}: {
  report: AccountingReport;
  opened: Opened;
  title: RefObject<HTMLSpanElement | null>;
  onReadAgain: () => void;
}) {
  const [entryId, setEntryId] = useState<string | null>(null);

  const show = (next: string | null) => {
    setEntryId(next);
    title.current?.focus();
  };

  return entryId === null ? (
    <Lines
      report={report}
      opened={opened}
      onOpen={show}
      onReadAgain={onReadAgain}
    />
  ) : (
    <EntryPage
      key={entryId}
      legalEntityId={report.legalEntityId}
      entryId={entryId}
      canManage={false}
      onOpen={show}
      onBack={() => show(null)}
      backLabel="Back to the lines"
    />
  );
}

export function FigureLines({
  report,
  opened,
  open,
  about,
  onClose,
  onReadAgain,
}: {
  report: AccountingReport;
  opened: Opened | null;
  open: boolean;
  about: string;
  onClose: () => void;
  onReadAgain: () => void;
}) {
  const title = useRef<HTMLSpanElement>(null);

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          onClose();
        }
      }}
    >
      <SheetContent className="w-full sm:max-w-2xl" initialFocus={title}>
        {opened ? (
          <>
            <SheetHeader className="pr-12">
              <SheetTitle>
                <span
                  ref={title}
                  tabIndex={-1}
                  className="wrap-anywhere outline-none"
                >
                  {opened.label}
                </span>
              </SheetTitle>
              <SheetDescription>
                <span className="font-medium text-foreground tabular-nums">
                  <Amount cents={shownCents(opened)} />
                  {opened.side ? ` ${opened.side}` : null}
                </span>{" "}
                {about}
              </SheetDescription>
            </SheetHeader>
            <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 pb-6">
              <OpenedFigure
                key={opened.label}
                report={report}
                opened={opened}
                title={title}
                onReadAgain={onReadAgain}
              />
            </div>
          </>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}
