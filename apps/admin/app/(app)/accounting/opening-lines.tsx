"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { Button } from "@asym/ui/components/shadcn/button";
import { CircleAlert } from "lucide-react";
import type { ReactNode } from "react";

import {
  SHOWS_WORDS,
  accountTitle,
  balanceWords,
  excessWords,
  findingWords,
  fundNames,
} from "./opening-words";
import { Day } from "./moment";

import type {
  OpeningFinding,
  OpeningReview,
  OpeningReviewLine,
} from "@asym/api/admin/accounting/opening-answer";

export const lineId = (id: string, line: number) => `${id}-line-${line}`;

const NO_FUND = "";

function byFund({ lines }: OpeningReview) {
  const groups = new Map<string, OpeningReviewLine[]>();

  for (const line of lines) {
    const fundId = line.fundId ?? NO_FUND;
    groups.set(fundId, [...(groups.get(fundId) ?? []), line]);
  }

  return [...groups].map(([fundId, group]) => ({ fundId, lines: group }));
}

function Lasting({ line: { perpetual, endsOn } }: { line: OpeningReviewLine }) {
  if (endsOn !== null) {
    return (
      <>
        , until <Day on={endsOn} />
      </>
    );
  }

  if (perpetual === null) {
    return null;
  }

  return perpetual ? ", kept forever" : ", until it’s spent";
}

function Facts({
  line,
  files,
}: {
  line: OpeningReviewLine;
  files: OpeningReview["files"];
}) {
  const file = files.find(({ fileId }) => fileId === line.fileId);

  return (
    <div className="flex flex-col text-muted-foreground wrap-anywhere *:empty:hidden">
      <p>{line.source ? `From: ${line.source}` : null}</p>
      <p>
        {line.closingBalance === null
          ? null
          : `Old books: ${balanceWords(line.closingBalance)}`}
      </p>
      <p>{line.reason ? `Why it differs: ${line.reason}` : null}</p>
      {line.purpose ? (
        <p>
          For: {line.purpose}
          <Lasting line={line} />
        </p>
      ) : null}
      <p>{line.giftReference ? `Gift: ${line.giftReference}` : null}</p>
      {line.giftId ? (
        <p>
          <Link
            href={`/contributions/${line.giftId}`}
            className="underline underline-offset-4"
          >
            Open the gift
            <span className="sr-only"> of line {line.line}</span>
          </Link>
        </p>
      ) : null}
      <p>
        {file ? `Shown by: ${file.label} (${SHOWS_WORDS[file.shows]})` : null}
      </p>
    </div>
  );
}

function Missing({ children }: { children: ReactNode }) {
  return (
    <li className="flex gap-1.5 text-destructive">
      <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0 wrap-anywhere">{children}</span>
    </li>
  );
}

function LineItem({
  id,
  line,
  review,
  findings,
  actions,
  editor,
}: {
  id: string;
  line: OpeningReviewLine;
  review: OpeningReview;
  findings: readonly OpeningFinding[];
  actions: ReactNode;
  editor: ReactNode;
}) {
  const nameOf = fundNames(review);

  return (
    <li className="flex flex-col gap-2 py-3 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <h5
          id={lineId(id, line.line)}
          tabIndex={-1}
          className="min-w-0 flex-1 basis-48 font-medium wrap-anywhere outline-none focus-visible:underline"
        >
          <span className="font-normal text-muted-foreground">
            Line {line.line}
          </span>{" "}
          {accountTitle(line)}
        </h5>
        <span className="tabular-nums">
          {line.balance === null ? "No amount yet" : balanceWords(line.balance)}
        </span>
      </div>
      {editor ?? (
        <>
          <Facts line={line} files={review.files} />
          {findings.length > 0 ? (
            <ul className="flex flex-col gap-1">
              {findings.map((finding) => (
                <Missing key={finding.reason}>
                  {findingWords(finding, nameOf)}
                </Missing>
              ))}
            </ul>
          ) : null}
          {actions}
        </>
      )}
    </li>
  );
}

export function OpeningLines({
  id,
  review,
  editorOf,
  onEdit,
  onRemove,
}: {
  id: string;
  review: OpeningReview;
  editorOf: (line: OpeningReviewLine) => ReactNode;
  onEdit: ((line: number) => void) | null;
  onRemove: (line: number) => void;
}) {
  const nameOf = fundNames(review);

  return byFund(review).map(({ fundId, lines }) => {
    const headingId = `${id}-fund-${fundId}`;
    const excess = lines.reduce((sum, { balance }) => sum + (balance ?? 0), 0);

    return (
      <div key={fundId} className="flex flex-col">
        <div className="flex flex-col gap-0.5 border-b border-border pb-2 text-sm">
          <h4
            id={headingId}
            tabIndex={-1}
            className="font-medium wrap-anywhere outline-none focus-visible:underline"
          >
            {fundId === NO_FUND ? "No fund yet" : nameOf(fundId)}
          </h4>
          <p
            className={
              excess === 0 ? "text-muted-foreground" : "text-destructive"
            }
          >
            {excessWords(excess)}
          </p>
        </div>
        <ul
          aria-labelledby={headingId}
          className="flex flex-col divide-y divide-border"
        >
          {lines.map((line) => (
            <LineItem
              key={line.line}
              id={id}
              line={line}
              review={review}
              findings={review.findings.filter(
                (finding) => finding.line === line.line,
              )}
              editor={editorOf(line)}
              actions={
                onEdit ? (
                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      aria-label={`Change line ${line.line}`}
                      onClick={() => onEdit(line.line)}
                    >
                      Change
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`Remove line ${line.line}`}
                      onClick={() => onRemove(line.line)}
                    >
                      Remove
                    </Button>
                  </div>
                ) : null
              }
            />
          ))}
        </ul>
      </div>
    );
  });
}
