"use client";

import type {
  BankAccount,
  BankComparison,
  BankReadBack,
} from "@asym/api/admin/accounting/bank-answer";
import { BANK_REFUSED } from "@asym/api/admin/accounting/bank-answer";
import { useId, useState } from "react";
import type { ReactNode, SubmitEvent } from "react";

import { TickBox } from "./books-form";
import { useProblems } from "./bank-forms";
import { ShownRows } from "./bank-rows";
import { accountName, bankAmount, counted, rowsInWords } from "./bank-words";
import { Day } from "./moment";

const focusOnShow = (heading: HTMLHeadingElement | null) => heading?.focus();

function Fact({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-muted-foreground">{term}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function WhatWasRead({
  readBack,
  currency,
}: {
  readBack: BankReadBack;
  currency: string;
}) {
  const {
    rowCount,
    moneyInCount,
    moneyInMinor,
    moneyOutCount,
    moneyOutMinor,
    pendingCount,
    leftOutCount,
    leftOutRanges,
  } = readBack;

  return (
    <dl className="grid gap-x-8 gap-y-3 text-sm sm:grid-cols-2">
      <Fact term="Money in">
        {bankAmount(moneyInMinor, currency)} in {counted(moneyInCount)}
      </Fact>
      <Fact term="Money out">
        {bankAmount(moneyOutMinor, currency)} in {counted(moneyOutCount)}
      </Fact>
      <Fact term="Rows">
        {counted(rowCount)}
        {pendingCount > 0
          ? `, ${pendingCount.toLocaleString("en-US")} pending`
          : null}
      </Fact>
      {leftOutCount > 0 ? (
        <Fact term="Left out, because the amount is zero">
          {counted(leftOutCount)}: {rowsInWords(leftOutRanges)}
        </Fact>
      ) : null}
    </dl>
  );
}

function Overlap({ overlap }: { overlap: BankComparison["overlaps"][number] }) {
  const { newInsideCount, newInsideRows, missingInsideCount } = overlap;

  return (
    <li className="flex flex-col gap-0.5">
      <p>
        An earlier statement covers <Day on={overlap.firstDate} /> to{" "}
        <Day on={overlap.lastDate} /> too.
      </p>
      {newInsideCount > 0 ? (
        <p className="text-muted-foreground">
          {counted(newInsideCount)} of this file{" "}
          {newInsideCount === 1 ? "falls" : "fall"} in those days and{" "}
          {newInsideCount === 1 ? "isn’t" : "aren’t"} in it:{" "}
          {rowsInWords(newInsideRows.map((row) => [row, row] as const))}
          {newInsideCount > newInsideRows.length ? " and more" : null}.
        </p>
      ) : null}
      {missingInsideCount > 0 ? (
        <p className="text-muted-foreground">
          {counted(missingInsideCount)} of that statement{" "}
          {missingInsideCount === 1 ? "isn’t" : "aren’t"} in this file.
        </p>
      ) : null}
    </li>
  );
}

function WhatIsHere({
  comparison,
  currency,
}: {
  comparison: BankComparison;
  currency: string;
}) {
  const id = useId();

  const {
    newCount,
    alreadyCount,
    alreadyRanges,
    changedCount,
    changedRows,
    letGoCount,
    edgeCount,
    edgeRows,
    overlaps,
  } = comparison;

  return (
    <section aria-labelledby={`${id}-here`} className="flex flex-col gap-3">
      <h4 id={`${id}-here`} className="text-sm font-medium">
        Compared with what is already here
      </h4>
      <dl className="grid gap-x-8 gap-y-3 text-sm sm:grid-cols-2">
        <Fact term="New">{counted(newCount)}</Fact>
        <Fact term="Counted as already imported">
          {counted(alreadyCount)}
          {alreadyCount > 0 ? `: ${rowsInWords(alreadyRanges)}` : null}
        </Fact>
        {changedCount > 0 ? (
          <Fact term="Changes a row that is here">{counted(changedCount)}</Fact>
        ) : null}
        {letGoCount > 0 ? (
          <Fact term="Only in the statement you replace">
            {counted(letGoCount)}, which will stop counting
          </Fact>
        ) : null}
      </dl>
      {overlaps.length > 0 ? (
        <ul className="flex flex-col gap-2 text-sm">
          {overlaps.map((overlap) => (
            <Overlap key={overlap.statementId} overlap={overlap} />
          ))}
        </ul>
      ) : null}
      {edgeCount > 0 ? (
        <ShownRows
          headingId={`${id}-edge`}
          title={`Check ${counted(edgeCount)} at the edge of an earlier statement`}
          description="They look exactly like rows that are already here, on a day where one statement ends or begins, and have no reference of the bank. Asym counts them as the same and won’t add them. If the bank really moved this money twice, import a file that covers the whole day."
          rows={edgeRows}
          currency={currency}
        />
      ) : null}
      {edgeCount > edgeRows.length ? (
        <p className="text-sm text-muted-foreground">
          The first {edgeRows.length} are shown.
        </p>
      ) : null}
      {changedCount > 0 ? (
        <ShownRows
          headingId={`${id}-changed`}
          title="Rows that change what is here"
          description="They have the reference of a row that is already here, and say something else."
          rows={changedRows}
          currency={currency}
        />
      ) : null}
      {changedCount > changedRows.length ? (
        <p className="text-sm text-muted-foreground">
          The first {changedRows.length} are shown.
        </p>
      ) : null}
    </section>
  );
}

export function StatementLook({
  account,
  replacing,
  readBack,
  comparison,
  pending,
  onImport,
  problem,
  renderButtons,
}: {
  account: BankAccount;
  replacing: boolean;
  readBack: BankReadBack;
  comparison: BankComparison;
  pending: boolean;
  onImport: (acceptsChanges: boolean) => void;
  problem: ReactNode;
  renderButtons: (submitLabel: string) => ReactNode;
}) {
  const id = useId();
  const [accepted, setAccepted] = useState(false);
  const { currency } = account;
  const asks = comparison.changedCount > 0;

  const problems = useProblems([
    {
      id: `${id}-accept`,
      message:
        asks && !accepted ? BANK_REFUSED.changes_not_accepted : undefined,
    },
  ]);

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (!pending && problems.check()) {
      onImport(accepted);
    }
  };

  return (
    <form
      noValidate
      onSubmit={submit}
      aria-labelledby={`${id}-title`}
      className="flex flex-col gap-4"
    >
      <div className="flex flex-col gap-1 text-sm">
        <h4
          id={`${id}-title`}
          ref={focusOnShow}
          tabIndex={-1}
          className="font-medium outline-none"
        >
          Look at what was read
        </h4>
        <p className="text-muted-foreground wrap-anywhere">
          Nothing is imported yet. {accountName(account)},{" "}
          <Day on={comparison.firstDate} /> to <Day on={comparison.lastDate} />.
          Compare these totals with your bank’s.
        </p>
      </div>
      {problems.list("This can’t be imported yet")}
      <WhatWasRead readBack={readBack} currency={currency} />
      <ShownRows
        headingId={`${id}-first`}
        title={
          readBack.rowCount > readBack.firstRows.length
            ? `The first ${readBack.firstRows.length} rows`
            : "The rows"
        }
        description="Check the dates and which way the money went."
        rows={readBack.firstRows}
        currency={currency}
      />
      <WhatIsHere comparison={comparison} currency={currency} />
      {asks ? (
        <TickBox
          id={`${id}-accept`}
          checked={accepted}
          onChange={setAccepted}
          problem={problems.problemOf(`${id}-accept`)}
        >
          I accept these changes. The earlier rows stay visible as replaced.
        </TickBox>
      ) : null}
      {problem}
      {renderButtons(replacing ? "Replace statement" : "Import statement")}
    </form>
  );
}
