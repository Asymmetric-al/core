"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { Button } from "@asym/ui/components/shadcn/button";
import { CircleAlert } from "lucide-react";
import { useState } from "react";
import type { ReactNode } from "react";

import {
  FILE_HAS_TO_WAIT,
  SHOWS_WORDS,
  accountTitle,
  balanceWords,
  excessWords,
  findingWords,
  fundNames,
  waitsForFile,
} from "./opening-words";
import { counted } from "./bank-words";
import { TickBox } from "./books-form";
import { Day } from "./moment";

import type {
  OpeningFinding,
  OpeningReview,
  OpeningReviewLine,
} from "@asym/api/admin/accounting/opening-answer";

export const lineId = (id: string, line: number) => `${id}-line-${line}`;

const NO_FUND = "";

const EDITED = "edited";

export interface EditedLine {
  line: number | null;
  fundId: string | null;
  editor: ReactNode;
}

function byFund({ lines }: OpeningReview, edited: EditedLine | null) {
  const groups = new Map<string, OpeningReviewLine[]>();

  for (const line of lines) {
    const fundId = line.fundId ?? NO_FUND;
    const group = groups.get(fundId);

    if (group) {
      group.push(line);
    } else {
      groups.set(fundId, [line]);
    }
  }

  const editedFund = edited ? (edited.fundId ?? NO_FUND) : null;

  if (editedFund !== null && !groups.has(editedFund)) {
    groups.set(editedFund, []);
  }

  return [...groups].map(([fundId, group]) => ({ fundId, lines: group }));
}

function findingsByLine({ findings }: OpeningReview) {
  const found = new Map<number, OpeningFinding[]>();

  for (const finding of findings) {
    if (finding.line !== null) {
      found.set(finding.line, [...(found.get(finding.line) ?? []), finding]);
    }
  }

  return found;
}

function Lasting({
  line: { perpetual, endsOn, dateAlone = null },
}: {
  line: OpeningReviewLine;
}) {
  if (endsOn !== null && dateAlone === null) {
    return (
      <>
        , with <Day on={endsOn} /> as its last day
      </>
    );
  }

  if (endsOn !== null) {
    return dateAlone ? (
      <>
        , until <Day on={endsOn} />
      </>
    ) : (
      <>
        , until it’s spent and <Day on={endsOn} /> has passed
      </>
    );
  }

  if (perpetual === null) {
    return null;
  }

  return perpetual ? ", kept forever" : ", until it’s spent";
}

const opensAtNothing = ({ balance, closingBalance }: OpeningReviewLine) =>
  balance === 0 && (closingBalance === null || closingBalance === 0);

export function Facts({
  line,
  files,
}: {
  line: OpeningReviewLine;
  files: OpeningReview["files"];
}) {
  const file = files.find(({ fileId }) => fileId === line.fileId);

  return (
    <div className="flex flex-col wrap-anywhere *:empty:hidden">
      <p>{line.source ? `From: ${line.source}` : null}</p>
      <p>
        {line.closingBalance === null
          ? null
          : `Old books: ${balanceWords(line.closingBalance)}`}
      </p>
      <p>
        {line.reason
          ? `${opensAtNothing(line) ? "Why nothing is owed" : "Why it differs"}: ${line.reason}`
          : null}
      </p>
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
            Open the gift <span className="sr-only">of line {line.line}</span>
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
    <li className="flex gap-1.5">
      <CircleAlert
        aria-hidden="true"
        className="mt-0.5 size-4 shrink-0 text-destructive"
      />
      <span className="min-w-0 wrap-anywhere">{children}</span>
    </li>
  );
}

function LineTitle({ id, line }: { id: string; line: OpeningReviewLine }) {
  return (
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
  );
}

function LineItem({
  id,
  line,
  files,
  filesCanBeAdded,
  findings,
  nameOf,
  onEdit,
  onRemove,
}: {
  id: string;
  line: OpeningReviewLine;
  files: OpeningReview["files"];
  filesCanBeAdded: boolean;
  findings: readonly OpeningFinding[];
  nameOf: (fundId: string) => string;
  onEdit: ((line: number) => void) | null;
  onRemove: (line: number) => void;
}) {
  return (
    <li className="flex flex-col gap-2 py-3 text-sm">
      <LineTitle id={id} line={line} />
      <div className="text-muted-foreground">
        <Facts line={line} files={files} />
      </div>
      {findings.length > 0 ? (
        <ul className="flex flex-col gap-1">
          {findings.map((finding) => (
            <Missing key={finding.reason}>
              {findingWords(finding, nameOf)}
            </Missing>
          ))}
        </ul>
      ) : null}
      {waitsForFile(findings, filesCanBeAdded) ? (
        <p className="text-muted-foreground">{FILE_HAS_TO_WAIT}</p>
      ) : null}
      {onEdit ? (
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
      ) : null}
    </li>
  );
}

function EditedItem({
  title = null,
  editor,
}: {
  title?: ReactNode;
  editor: ReactNode;
}) {
  return (
    <li className="flex flex-col gap-2 py-3 text-sm">
      {title}
      {editor}
    </li>
  );
}

function sumWords(lines: readonly OpeningReviewLine[]) {
  const excess = lines.reduce((sum, { balance }) => sum + (balance ?? 0), 0);
  const open = lines.filter(({ balance }) => balance === null).length;

  if (open === 0) {
    return { equal: excess === 0, words: excessWords(excess) };
  }

  const waiting = `${counted(open, "line has", "lines have")} no amount yet.`;

  return {
    equal: excess === 0,
    words: excess === 0 ? waiting : `${excessWords(excess)} ${waiting}`,
  };
}

export function OpeningLines({
  id,
  review,
  edited,
  onEdit,
  onRemove,
}: {
  id: string;
  review: OpeningReview;
  edited: EditedLine | null;
  onEdit: ((line: number) => void) | null;
  onRemove: (line: number) => void;
}) {
  const [onlyMissing, setOnlyMissing] = useState(false);
  const nameOf = fundNames(review);
  const missing = findingsByLine(review);
  const few = onlyMissing && missing.size > 0;

  const shows = ({ line }: OpeningReviewLine) =>
    !few || missing.has(line) || edited?.line === line;

  const itemOf = (line: OpeningReviewLine) =>
    edited?.line === line.line ? (
      <EditedItem
        key={EDITED}
        title={<LineTitle id={id} line={line} />}
        editor={edited.editor}
      />
    ) : (
      <LineItem
        key={line.line}
        id={id}
        line={line}
        files={review.files}
        filesCanBeAdded={review.filesCanBeAdded}
        findings={missing.get(line.line) ?? []}
        nameOf={nameOf}
        onEdit={onEdit}
        onRemove={onRemove}
      />
    );

  return (
    <>
      {missing.size > 0 && review.lines.length > 1 ? (
        <div className="flex flex-col gap-1">
          <TickBox
            id={`${id}-only-missing`}
            checked={onlyMissing}
            onChange={setOnlyMissing}
            problem={undefined}
          >
            Show only the lines that miss something
          </TickBox>
          <p role="status" className="text-muted-foreground">
            {few
              ? `You see ${missing.size} of ${counted(review.lines.length, "line")}.`
              : null}
          </p>
        </div>
      ) : null}
      {byFund(review, edited).map(({ fundId, lines }) => {
        const headingId = `${id}-fund-${fundId}`;
        const { equal, words } = sumWords(lines);

        const items = lines.flatMap((line) =>
          shows(line) ? [itemOf(line)] : [],
        );

        if (edited?.line === null && (edited.fundId ?? NO_FUND) === fundId) {
          items.push(<EditedItem key={EDITED} editor={edited.editor} />);
        }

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
              {lines.length > 0 ? (
                <p
                  className={
                    equal
                      ? "text-muted-foreground"
                      : "border-l-2 border-destructive pl-3"
                  }
                >
                  {words}
                </p>
              ) : null}
            </div>
            <ul
              aria-labelledby={headingId}
              className="flex flex-col divide-y divide-border"
            >
              {items}
            </ul>
          </div>
        );
      })}
    </>
  );
}
