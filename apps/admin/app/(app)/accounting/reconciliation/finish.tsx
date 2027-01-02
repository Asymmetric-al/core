"use client";

import type { Reconciliation } from "@asym/api/admin/accounting/reconciliation-answer";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import { AlertCircle } from "lucide-react";
import { useId, useRef, useState } from "react";

import { WaitsForCheck } from "../book-check";
import { WAITS_ON_ACCOUNTING } from "../book-check-words";
import { TickBox } from "../books-form";
import { ChangeForm } from "../change-form";
import { ChangedMeanwhile, useChangesSince } from "../changed-meanwhile";
import { Moment } from "../moment";
import { useBookHold } from "../use-book-check";
import { FromBooksToStatement, FundShares } from "./figures";
import { Held } from "./held";
import { STILL_OPEN } from "./list-filters";
import { bookKey, finishProblems, openWords } from "./reconciliation-words";
import { BookItem, bookItems } from "./side-items";
import { SideList } from "./side-list";
import { useReconciliationChange } from "./use-reconciliation";

import type { ReconciliationAsked } from "./reconciliation-api";

export function History({ shown }: { shown: Reconciliation }) {
  const headingId = useId();
  const [open, setOpen] = useState<number | null>(null);

  if (shown.events.length === 0) {
    return null;
  }

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <h4 id={headingId} className="text-sm font-medium">
        What happened to it
      </h4>
      <ol
        aria-labelledby={headingId}
        className="flex flex-col divide-y divide-border"
      >
        {shown.events.map((one) => (
          <li key={one.sequence} className="flex flex-col gap-2 py-3 text-sm">
            <p>
              {one.event === "finished" ? "Finished" : "Reopened"}{" "}
              <Moment at={one.recordedAt} />
              {one.recordedByName ? ` by ${one.recordedByName}` : null}
            </p>
            <p className="wrap-anywhere text-muted-foreground">
              {one.event === "finished" ? "Checked" : "Why"}: {one.reason}
            </p>
            {one.event === "finished" ? (
              <Button
                variant="outline"
                size="sm"
                className="self-start"
                aria-expanded={open === one.sequence}
                onClick={() =>
                  setOpen(open === one.sequence ? null : one.sequence)
                }
              >
                {open === one.sequence
                  ? "Hide what it said"
                  : "Show what it said"}
              </Button>
            ) : null}
            {open === one.sequence ? (
              <Held
                reconciliationId={shown.reconciliationId}
                sequence={one.sequence}
              />
            ) : null}
          </li>
        ))}
      </ol>
    </section>
  );
}

const FINISHING = {
  title: "Say what you checked",
  description:
    "Finishing protects this balance: nothing dated on or before the last day can change it until somebody reopens this reconciliation.",
  reasonLabel: "What did you check?",
  reasonDescription:
    "For example: “I compared the closing balance and the open checks with the paper statement.” Your team and your accountant will see this.",
  submitLabel: "Finish reconciliation",
  pendingLabel: "Finishing…",
};

const REOPENING = {
  title: "Reopen this reconciliation",
  description:
    "What it said when it was finished stays readable. Until it’s finished again, this account isn’t reconciled for these days.",
  reasonLabel: "Why are you reopening it?",
  submitLabel: "Reopen",
};

const CHECKED_AGAIN = "I checked this reconciliation again.";

const versionOf = ({ state, revision, figures }: Reconciliation) =>
  state === "working" ? JSON.stringify([revision, figures]) : `${revision}`;

export function Finish({ shown }: { shown: Reconciliation }) {
  const id = useId();
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [asking, setAsking] = useState<"finish" | "reopen" | null>(null);
  const [written, setWritten] = useState("");
  const [checkedAt, setCheckedAt] = useState(0);
  const problems = finishProblems(shown);
  const isWorking = shown.state === "working";
  const action = isWorking ? "finish" : "reopen";
  const isAsking = asking === action;
  const waitsId = useId();
  const held = useBookHold() !== null;
  const mayAsk = shown.mayWork && !isAsking;
  const mayFinish = mayAsk && isWorking && problems.length === 0;
  const mayReopen = mayAsk && !isWorking && shown.canReopen;

  const changes = useChangesSince(
    asking === null ? null : versionOf(shown),
    asking ?? undefined,
  );

  const checked = checkedAt === changes;

  const change = useReconciliationChange(
    shown,
    heading,
    () => setAsking(null),
    null,
    checked,
  );

  const againId = `${id}-again`;

  const settle = (reason: string): ReconciliationAsked => ({
    kind: action,
    body: {
      legalEntityId: shown.legalEntityId,
      reconciliationId: shown.reconciliationId,
      action,
      reason,
      expectedRevision: shown.revision,
    },
  });

  const ask = () => {
    change.reset();
    setCheckedAt(0);
    setAsking(action);
  };

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-6">
      <h3
        id={headingId}
        ref={heading}
        tabIndex={-1}
        className="font-semibold outline-none"
      >
        {isWorking ? "Finish this reconciliation" : "This one is finished"}
      </h3>
      {change.done}
      {isWorking && problems.length > 0 ? (
        <Alert role="note">
          <AlertCircle aria-hidden="true" />
          <AlertTitle>It can’t be finished yet</AlertTitle>
          <AlertDescription>
            <ul className="flex list-disc flex-col gap-1 pl-5">
              {problems.map((problem) => (
                <li key={problem}>{problem}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      ) : null}
      <SideList
        reconciliationId={shown.reconciliationId}
        list="books"
        itemsOf={bookItems}
        title="In your books, not at the bank yet"
        description={
          isWorking
            ? "Deposits on the way and payments not cashed by the last day. They wait for a later statement."
            : "Deposits on the way and payments not cashed by the last day, which wait for a later statement. Entries added since it was finished can appear here, and moves between Funds cancel out."
        }
        empty="Nothing: the bank has everything your books have."
        filters={STILL_OPEN}
        keyOf={bookKey}
      >
        {(line) => (
          <BookItem line={line}>
            <Badge variant="outline">
              {openWords(line, shown.openingList, shown.figures)}
            </Badge>
          </BookItem>
        )}
      </SideList>
      <div className="max-w-xl">
        <FromBooksToStatement figures={shown.figures} />
      </div>
      <FundShares figures={shown.figures} />
      {isAsking ? (
        <ChangeForm
          key={action}
          id={id}
          {...(isWorking ? FINISHING : REOPENING)}
          sending={change.sending}
          problems={[
            {
              id: againId,
              message: checked ? undefined : `Confirm: ${CHECKED_AGAIN}`,
            },
          ]}
          changeOf={(reason) => {
            setWritten(reason);

            return settle(reason);
          }}
          onCancel={() => {
            change.reset();
            setAsking(null);
            heading.current?.focus();
          }}
          renderQuestion={(problemOf) => (
            <>
              <ChangedMeanwhile
                changes={changes}
                says="This reconciliation changed while you were writing. What you see here is up to date."
              />
              {changes > 0 ? (
                <TickBox
                  id={againId}
                  checked={checked}
                  onChange={(now) => setCheckedAt(now ? changes : 0)}
                  problem={problemOf(againId)}
                >
                  {CHECKED_AGAIN}
                </TickBox>
              ) : null}
            </>
          )}
        >
          {change.problem}
        </ChangeForm>
      ) : (
        <>
          {change.problem}
          {change.problem && asking && written ? (
            <p className="text-sm wrap-anywhere text-muted-foreground">
              You wrote: {written}
            </p>
          ) : null}
        </>
      )}
      {mayFinish || mayReopen ? (
        <div className="flex flex-col gap-2">
          <Button
            variant={isWorking ? "default" : "outline"}
            className="self-start"
            disabled={held}
            focusableWhenDisabled
            aria-describedby={held ? waitsId : undefined}
            onClick={ask}
          >
            {isWorking ? FINISHING.submitLabel : REOPENING.submitLabel}
          </Button>
          <WaitsForCheck id={waitsId} says={WAITS_ON_ACCOUNTING} />
        </div>
      ) : null}
      {!isWorking && !shown.canReopen ? (
        <p className="text-sm text-muted-foreground">
          Only the last finished one can be reopened. If a month it covers is
          hard closed, reopen that month first under “Periods”, then this
          reconciliation.
        </p>
      ) : null}
      <History shown={shown} />
    </section>
  );
}
