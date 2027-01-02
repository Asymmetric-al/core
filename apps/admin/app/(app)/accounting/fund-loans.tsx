"use client";

import type {
  FundLoan,
  FundLoans,
  OpeningPair,
} from "@asym/api/admin/accounting/fund-transfers-answer";
import { Button } from "@asym/ui/components/shadcn/button";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import type { RefObject } from "react";

import { runDetached } from "../_lib/route-guards";
import { ENTRIES_QUERY_KEY } from "./accounting-api";
import { centsOf, inDollars } from "./amounts";
import { focusSoon } from "./books-form";
import { ChoiceField } from "./choice-field";
import { Day } from "./moment";
import { ReadingFailed } from "./reading-failed";
import { TextField } from "./text-field";
import { loadLoans, loanAnchor, recordOpeningLoan } from "./transfers-api";
import { useChange } from "./use-change";
import { LoadingChoice } from "./use-entries";

interface Actions {
  canManage: boolean;
  onRepay: (loan: FundLoan) => void;
  onOpen: (entryId: string) => void;
}

const stillToMatch = (
  data: FundLoans,
  side: "lender" | "borrower",
  fundId: string,
) =>
  data.unpaired.find((row) => row.side === side && row.fundId === fundId)
    ?.amountCents ?? 0;

interface Match {
  pair: OpeningPair;
  known: string[];
  lent: number;
  borrowed: number;
}

function matchedLoan({ pair, known, lent, borrowed }: Match, shown: FundLoans) {
  if (!known.length && !shown.loans.length) {
    return (
      stillToMatch(shown, "lender", pair.lenderId) <= lent - pair.amountCents &&
      stillToMatch(shown, "borrower", pair.borrowerId) <=
        borrowed - pair.amountCents
    );
  }

  return shown.loans.some(
    (loan) =>
      loan.fromOpening &&
      loan.lenderId === pair.lenderId &&
      loan.borrowerId === pair.borrowerId &&
      loan.lentCents === pair.amountCents &&
      !known.includes(loan.loanId),
  );
}

function OpeningLoans({
  heading,
  data,
  canManage,
  openingEntryId,
}: {
  data: FundLoans;
  heading: RefObject<HTMLHeadingElement | null>;
  canManage: boolean;
  openingEntryId: string;
}) {
  const { unpaired, suggestions, legalEntityId } = data;
  const id = useId();

  const [lenderId, lender] = useState("");
  const [borrowerId, borrower] = useState("");
  const [amount, setAmount] = useState("");

  const choices = (side: "lender" | "borrower") =>
    unpaired.flatMap((fund) =>
      fund.side === side ? [{ value: fund.fundId, label: fund.name }] : [],
    );

  const name = (fundId: string) =>
    unpaired.find((f) => f.fundId === fundId)?.name;

  const change = useChange<
    Match,
    FundLoans,
    Awaited<ReturnType<typeof recordOpeningLoan>>
  >(
    {
      send: ({ pair }, commandId) =>
        recordOpeningLoan(
          { ...pair, openingEntryId, legalEntityId },
          commandId,
        ),

      latest: (client) =>
        client.getQueryData<FundLoans>([
          ...ENTRIES_QUERY_KEY,
          "loans",
          legalEntityId,
        ]) ?? null,
      fateOf: ({ change: sent }, shown) => {
        if (shown.openingEntryId !== openingEntryId) {
          return "overtaken";
        }

        return matchedLoan(sent, shown) ? "stored" : "unknown";
      },
      repeatable: true,
      titlesOf: () => ({
        refused: "The amounts weren’t matched",
        lost: "Check the opening again",
        saved: "Loan matched",
      }),
      overtaken: "Check the amounts still to match.",
    },
    data,
    heading,
    () => {
      lender("");
      borrower("");
      setAmount("");
    },
  );

  const amountCents = centsOf(amount);
  const valid = amountCents !== null && amountCents > 0;

  const { sending } = change;
  const { pending } = sending;

  const settle = useEffectEvent(() => sending.onStored(true));

  useEffect(() => {
    if (sending.stored !== null) {
      settle();
    }
  }, [sending.stored]);

  const finished = change.announced && !unpaired.length;

  useEffect(() => {
    if (finished) {
      focusSoon(heading, { onlyIfLost: true });
    }
  }, [finished, heading]);

  if (!unpaired.length) {
    return (
      <>
        {change.problem}
        {change.saved}
      </>
    );
  }

  const send = (pair: OpeningPair) =>
    sending.send({
      pair,
      known: data.loans.map(({ loanId }) => loanId),
      lent: stillToMatch(data, "lender", pair.lenderId),
      borrowed: stillToMatch(data, "borrower", pair.borrowerId),
    });

  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <h4 id={id} className="font-medium">
        Loans still to match in the opening
      </h4>
      <p>
        These amounts are already in the books. Matching them won’t post another
        entry.
      </p>
      <ul>
        {unpaired.map((fund) => (
          <li key={`${fund.side}-${fund.fundId}`}>
            {fund.name} {fund.side === "lender" ? "lent" : "borrowed"}{" "}
            {inDollars(fund.amountCents)}
          </li>
        ))}
      </ul>
      {canManage ? <p>A match can’t be undone.</p> : null}
      {canManage
        ? suggestions.map((pair) => (
            <Button
              key={`${pair.lenderId}-${pair.borrowerId}`}
              variant="outline"
              disabled={pending}
              onClick={() => send(pair)}
            >
              Match {inDollars(pair.amountCents)} from {name(pair.lenderId)} to{" "}
              {name(pair.borrowerId)}
            </Button>
          ))
        : null}
      {canManage && !suggestions.length ? (
        <div className="flex flex-wrap items-end gap-3">
          <ChoiceField
            id={`${id}-lender`}
            choices={choices("lender")}
            value={lenderId}
            onChange={lender}
            label="Fund that lent"
          />
          <ChoiceField
            id={`${id}-borrower`}
            choices={choices("borrower")}
            value={borrowerId}
            onChange={borrower}
            label="Fund that borrowed"
          />
          <TextField
            id={`${id}-amount`}
            label="Amount to match"
            value={amount}
            onChange={setAmount}
            problem={
              amount && !valid
                ? "Enter a positive amount in dollars and cents."
                : undefined
            }
            inputMode="decimal"
          />
          <Button
            disabled={
              pending ||
              !lenderId ||
              !borrowerId ||
              lenderId === borrowerId ||
              !valid
            }
            onClick={() => {
              if (valid) {
                send({ lenderId, borrowerId, amountCents });
              }
            }}
          >
            Match loan
          </Button>
        </div>
      ) : null}
      {change.problem}
      {change.saved}
    </section>
  );
}

function LoanRow({
  loan,
  onRepay,
  onOpen,
  canManage,
  openingEntryId,
}: Actions & { loan: FundLoan; openingEntryId: string | null }) {
  const {
    lender,
    borrower,
    lentCents,
    paidCents,
    openCents,
    dueOn,
    late,
    entryIds,
    fromOpening,
  } = loan;

  const row = useRef<HTMLLIElement>(null);
  const id = loanAnchor(loan.loanId);
  useEffect(() => {
    if (window.location.hash === `#${id}`) {
      focusSoon(row);
    }
  }, [id]);

  return (
    <li
      ref={row}
      id={id}
      tabIndex={-1}
      className="flex scroll-mt-20 flex-col gap-2 py-3 wrap-anywhere"
    >
      <p className="font-medium">
        {lender} lent {inDollars(lentCents)} to {borrower}
      </p>
      <p>
        Paid back {inDollars(paidCents)} · Open {inDollars(openCents)}
      </p>
      {dueOn ? (
        <p>
          Pay back by <Day on={dueOn} />
        </p>
      ) : null}
      {late ? <p>This loan is overdue.</p> : null}
      <div className="flex flex-wrap gap-2">
        {canManage && openCents > 0 ? (
          <Button size="sm" variant="outline" onClick={() => onRepay(loan)}>
            Pay back
            <span className="sr-only">
              {" "}
              {lender} from {borrower}
            </span>
          </Button>
        ) : null}
        {fromOpening && openingEntryId ? (
          <Button
            size="sm"
            variant="link"
            onClick={() => onOpen(openingEntryId)}
          >
            View opening
          </Button>
        ) : null}
        {entryIds.map((entryId, index) => (
          <Button
            key={entryId}
            size="sm"
            variant="link"
            onClick={() => onOpen(entryId)}
          >
            View entry {index + 1}
            <span className="sr-only">
              {" "}
              for {lender} to {borrower}
            </span>
          </Button>
        ))}
      </div>
    </li>
  );
}

export function LoansBetweenFunds({
  legalEntityId,
  ...actions
}: Actions & { legalEntityId: string }) {
  const id = useId();

  const heading = useRef<HTMLHeadingElement>(null);

  const { data, isError, refetch } = useQuery({
    queryKey: [...ENTRIES_QUERY_KEY, "loans", legalEntityId],
    queryFn: ({ signal }) => loadLoans(legalEntityId, signal),
    retry: false,
  });

  if (isError) {
    return (
      <ReadingFailed
        quiet
        title="Loans between funds couldn’t load."
        onRetry={() => {
          runDetached(refetch());
        }}
      />
    );
  }

  if (!data) {
    return <LoadingChoice title="Loading loans between funds" />;
  }

  return (
    <section aria-labelledby={id} className="flex flex-col gap-2 text-sm">
      <h3 tabIndex={-1} ref={heading} id={id} className="font-medium">
        Loans between funds
      </h3>
      {data.openingEntryId ? (
        <OpeningLoans
          heading={heading}
          data={data}
          canManage={actions.canManage}
          openingEntryId={data.openingEntryId}
        />
      ) : null}
      {data.loans.length > 0 ? (
        <>
          <ul className="divide-y divide-border">
            {data.loans.map((loan) => (
              <LoanRow
                key={loan.loanId}
                loan={loan}
                openingEntryId={data.openingEntryId}
                {...actions}
              />
            ))}
          </ul>
          <p className="text-muted-foreground">
            To forgive a loan, move the amount for good from the lender to the
            borrower, then record a repayment for the same amount.
          </p>
        </>
      ) : null}
      {!data.loans.length && !data.unpaired.length ? (
        <p>No loans between funds yet.</p>
      ) : null}
    </section>
  );
}
