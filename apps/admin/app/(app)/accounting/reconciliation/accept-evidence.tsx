"use client";

import { EXCEPTION_NEEDS_AUTHORITY } from "@asym/api/admin/accounting/close-answer";
import type { BankEvidence } from "@asym/api/admin/accounting/reconciliation-answer";
import { Button } from "@asym/ui/components/shadcn/button";
import { useId, useRef, useState } from "react";
import type { ReactNode } from "react";

import { runDetached } from "../../_lib/route-guards";
import { WaitsForCheck } from "../book-check";
import { WAITS_ON_ACCOUNTING } from "../book-check-words";
import { TickBox } from "../books-form";
import { ChangeForm } from "../change-form";
import { ChangedMeanwhile, useChangesSince } from "../changed-meanwhile";
import { Moment, useMonthName } from "../moment";
import { ReadingFailed } from "../reading-failed";
import { useBookHold } from "../use-book-check";
import { useAcceptance, useEvidence } from "./use-evidence";

import type { AcceptanceAsked } from "./reconciliation-api";

const ACCEPT = "Accept this change";

const CHECK_AGAIN = "Check the rows listed above again, and confirm it.";

const versionOf = ({ revision, changesSha256 }: BankEvidence) =>
  `${revision}-${changesSha256}`;

function Accepted({ exceptions }: Pick<BankEvidence, "exceptions">) {
  const titleId = useId();

  return exceptions.length > 0 ? (
    <div className="flex flex-col gap-2 text-sm">
      <h4 id={titleId} className="font-medium">
        What was accepted
      </h4>
      <ul
        aria-labelledby={titleId}
        className="flex flex-col divide-y divide-border"
      >
        {exceptions.map((one) => (
          <li key={one.sequence} className="flex flex-col gap-1 py-2">
            <p>
              Accepted <Moment at={one.acceptedAt} />
              {one.acceptedByName ? ` by ${one.acceptedByName}` : null}
            </p>
            <p className="wrap-anywhere text-muted-foreground">
              Why: {one.reason}
            </p>
            {one.countsNow ? null : (
              <p className="font-medium">
                The bank evidence changed again since.
              </p>
            )}
          </li>
        ))}
      </ul>
    </div>
  ) : null;
}

function Accepting({
  shown,
  closedMonth,
}: {
  shown: BankEvidence;
  closedMonth: string;
}) {
  const id = useId();
  const headingId = useId();
  const waitsId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [asking, setAsking] = useState(false);
  const [checkedAt, setCheckedAt] = useState(0);
  const month = useMonthName()(closedMonth);
  const held = useBookHold() !== null;
  const { isAccepted, mayAccept } = shown;
  const changes = useChangesSince(asking ? versionOf(shown) : null);
  const checked = checkedAt === changes;
  const againId = `${id}-again`;

  const ask = (now: boolean) => {
    setAsking(now);
    setCheckedAt(0);
  };

  const { sending, problem, saved, reset } = useAcceptance(shown, heading, () =>
    ask(false),
  );

  const act = () => {
    if (isAccepted) {
      return problem;
    }

    if (!mayAccept) {
      return <p className="text-sm font-medium">{EXCEPTION_NEEDS_AUTHORITY}</p>;
    }

    if (asking) {
      return (
        <ChangeForm
          id={id}
          title={ACCEPT}
          description="The bank rows listed above are accepted, and no later change."
          reasonLabel="Why do you accept it?"
          submitLabel={ACCEPT}
          sending={sending}
          problems={[
            { id: againId, message: checked ? undefined : CHECK_AGAIN },
          ]}
          changeOf={(reason): AcceptanceAsked => ({
            legalEntityId: shown.legalEntityId,
            reconciliationId: shown.reconciliationId,
            expectedRevision: shown.revision,
            changesSha256: shown.changesSha256,
            reason,
          })}
          onCancel={() => {
            reset();
            ask(false);
            heading.current?.focus();
          }}
          renderQuestion={(problemOf) => (
            <>
              <ChangedMeanwhile
                changes={changes}
                says="The bank evidence changed while you were writing. The rows listed above are up to date."
              />
              {changes > 0 ? (
                <TickBox
                  id={againId}
                  checked={checked}
                  onChange={(now) => setCheckedAt(now ? changes : 0)}
                  problem={problemOf(againId)}
                >
                  I checked the rows listed above again.
                </TickBox>
              ) : null}
            </>
          )}
        >
          {problem}
        </ChangeForm>
      );
    }

    return (
      <>
        {problem}
        <Button
          type="button"
          variant="outline"
          className="self-start"
          disabled={held}
          focusableWhenDisabled
          aria-describedby={held ? waitsId : undefined}
          onClick={() => {
            reset();
            ask(true);
          }}
        >
          {ACCEPT}
        </Button>
        <WaitsForCheck id={waitsId} says={WAITS_ON_ACCOUNTING} />
      </>
    );
  };

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <h3
        id={headingId}
        ref={heading}
        tabIndex={-1}
        className="text-sm font-medium outline-none"
      >
        {isAccepted
          ? "The bank evidence changed, and it was accepted"
          : "The bank evidence changed after the month closed"}
      </h3>
      {saved}
      <p className="text-sm text-muted-foreground">
        {isAccepted
          ? `Later reconciliations count again. If ${month} is reopened, this one has to be put right before the month closes again.`
          : `${month} is closed for good, so there are two ways. Reopen that month under “Periods”, then this reconciliation, and put it right. Or accept the change with a reason: the month stays closed, and later reconciliations count again.`}
      </p>
      {act()}
      <Accepted exceptions={shown.exceptions} />
    </section>
  );
}

export function AcceptEvidence({
  reconciliationId,
  children,
}: {
  reconciliationId: string;
  children: (answer: BankEvidence | undefined) => ReactNode;
}) {
  const { data, isError, refetch } = useEvidence(reconciliationId);

  return (
    <>
      {children(data)}
      {isError ? (
        <ReadingFailed
          title="Whether this can be accepted couldn’t load"
          old={data !== undefined}
          onRetry={() => runDetached(refetch())}
        />
      ) : null}
      {!isError &&
      data &&
      data.closedMonth !== null &&
      data.found > 0 &&
      data.found === data.items.length ? (
        <Accepting shown={data} closedMonth={data.closedMonth} />
      ) : null}
    </>
  );
}
