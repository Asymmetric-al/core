"use client";

import { NEAR_DAYS } from "@asym/api/admin/accounting/reconciliation-answer";
import type {
  BankSide,
  BookSide,
  MatchInput,
  Reconciliation,
} from "@asym/api/admin/accounting/reconciliation-answer";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { CircleCheck } from "lucide-react";
import { useId, useRef, useState } from "react";

import { counted } from "../bank-words";
import { useDayName } from "../moment";
import {
  ChoiceChanged,
  ChosenBar,
  noChoice,
  toggled,
  useStillThere,
} from "./chosen";
import { EnterRow } from "./enter-row";
import { ALL_OF_IT, Filters, STILL_OPEN } from "./list-filters";
import { Proposals } from "./proposals";
import { bookInput, bookKey, moneyWords } from "./reconciliation-words";
import { BankItem, BookItem, bankItems, bookItems } from "./side-items";
import type { Ticking } from "./side-items";
import { SideList } from "./side-list";
import { useReconciliationChange } from "./use-reconciliation";

export function Matching({ shown }: { shown: Reconciliation }) {
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const dayName = useDayName();
  const [picked, setPicked] = useState(() => noChoice(shown.revision));
  const [entering, setEntering] = useState<BankSide | null>(null);
  const [posted, setPosted] = useState(false);
  const { chosen, left } = useStillThere(shown, picked);

  const works = shown.mayWork && shown.state === "working";
  const [filters, setFilters] = useState(works ? STILL_OPEN : ALL_OF_IT);

  const change = useReconciliationChange(shown, heading, () =>
    setPicked(noChoice(shown.revision)),
  );

  const send = (matches: MatchInput[]) => {
    setPosted(false);
    change.sending.send({
      kind: "match",
      body: {
        legalEntityId: shown.legalEntityId,
        reconciliationId: shown.reconciliationId,
        matches,
        undo: [],
        expectedRevision: shown.revision,
      },
    });
  };

  const bankTicking = (row: BankSide): Ticking | null =>
    works && row.counts && row.matchId === null
      ? {
          checked: chosen.bank.has(row.observationId),
          onChange: (checked) =>
            setPicked({
              ...chosen,
              bank: toggled(chosen.bank, row.observationId, row, checked),
            }),
        }
      : null;

  const bookTicking = (line: BookSide): Ticking | null =>
    works && line.matchId === null && !line.isMatchedLater
      ? {
          checked: chosen.books.has(bookKey(line)),
          onChange: (checked) =>
            setPicked({
              ...chosen,
              books: toggled(chosen.books, bookKey(line), line, checked),
            }),
        }
      : null;

  const leave = () => {
    setEntering(null);
    heading.current?.focus();
  };

  const lists = (
    <>
      <Proposals
        proposals={shown.proposals}
        pending={change.sending.pending}
        onMatch={works ? send : null}
      />
      <Filters
        label="Which rows and lines to show"
        filters={filters}
        onChange={(next) => setFilters((now) => ({ ...now, ...next }))}
        withOpen
      />
      <div className="grid gap-8 lg:grid-cols-2">
        <SideList
          reconciliationId={shown.reconciliationId}
          list="bank"
          itemsOf={bankItems}
          title="From the bank"
          description="Rows of the bank’s statements up to the last day."
          empty="No bank row to show."
          filters={filters}
          keyOf={(row) => row.observationId}
        >
          {(row) => {
            const ticking = bankTicking(row);

            return (
              <BankItem row={row} ticking={ticking}>
                {ticking && shown.matchToTakeApart === null ? (
                  <div className="flex flex-col items-start *:min-h-8">
                    {row.lineAfter === null ? null : (
                      <p className="text-muted-foreground">
                        {`Your books have a line of the same amount on ${dayName(row.lineAfter)}. If it is this payment, reverse that entry. If it was already corrected, correct its last correction back to nothing instead. Then enter it here with the bank’s day.`}
                      </p>
                    )}
                    <Button
                      variant="link"
                      size="inline"
                      aria-label={`Not in your books? Enter it: ${dayName(row.date)}, ${moneyWords(row.amountCents)}`}
                      onClick={() => {
                        setPosted(false);
                        setEntering(row);
                      }}
                    >
                      Not in your books? Enter it
                    </Button>
                  </div>
                ) : null}
              </BankItem>
            );
          }}
        </SideList>
        <SideList
          reconciliationId={shown.reconciliationId}
          list="books"
          itemsOf={bookItems}
          title="From your books"
          description="Lines of this account up to the last day."
          empty="No line to show."
          filters={filters}
          keyOf={bookKey}
        >
          {(line) => <BookItem line={line} ticking={bookTicking(line)} />}
        </SideList>
      </div>
      {works ? (
        <>
          {change.sending.pending ? null : <ChoiceChanged left={left} />}
          <ChosenBar
            chosen={chosen}
            pending={change.sending.pending}
            heading={heading}
            onMatch={() => {
              setPicked(chosen);

              const books = [...chosen.books].sort(([one], [other]) =>
                one < other ? -1 : 1,
              );

              send([
                {
                  bank: [...chosen.bank.keys()].sort(),
                  books: books.flatMap(([, line]) => bookInput(line) ?? []),
                },
              ]);
            }}
            onChange={setPicked}
          />
        </>
      ) : null}
    </>
  );

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h3
          id={headingId}
          ref={heading}
          tabIndex={-1}
          className="font-semibold outline-none"
        >
          Match the bank with your books
        </h3>
        <p className="text-sm text-muted-foreground">
          {works
            ? "Tick what belongs together on both sides, one or several. A match must be equal to the cent."
            : "What the bank says and what your books say, side by side."}
        </p>
        {shown.figures.rowsPending > 0 ? (
          <p className="text-sm text-muted-foreground">
            {counted(shown.figures.rowsPending)} still pending at the bank
            {shown.figures.rowsPending === 1 ? " doesn’t" : " don’t"} count yet.
          </p>
        ) : null}
        {works && shown.proposals.pendingNear ? (
          <p className="text-sm text-muted-foreground">
            {`The other half of a line may be a pending row. So Asym doesn’t propose a line with the same amount as a pending row at most ${NEAR_DAYS} days away, or one with the same amount and the line’s own reference, however old, unless a posted row in those days has the same reference. That includes pending rows just before or after the statement. You can still match such a line by hand.`}
          </p>
        ) : null}
      </div>
      {change.problem}
      {change.done}
      {posted ? (
        <Alert role="status">
          <CircleCheck aria-hidden="true" />
          <AlertTitle>The entry was posted</AlertTitle>
          <AlertDescription>Now match it with its bank row.</AlertDescription>
        </Alert>
      ) : null}
      {entering ? (
        <EnterRow
          key={entering.observationId}
          shown={shown}
          row={entering}
          heading={heading}
          onPosted={() => {
            setPicked({
              ...noChoice(shown.revision),
              bank: new Map([[entering.observationId, entering]]),
            });
            setPosted(true);
            setEntering(null);
          }}
          onCancel={leave}
        />
      ) : (
        lists
      )}
    </section>
  );
}
