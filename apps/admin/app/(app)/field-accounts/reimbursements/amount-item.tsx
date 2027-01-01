"use client";

import { Button } from "@asym/ui/components/shadcn/button";
import { Checkbox } from "@asym/ui/components/shadcn/checkbox";
import {
  Item,
  ItemContent,
  ItemMedia,
  ItemTitle,
} from "@asym/ui/components/shadcn/item";
import { useId } from "react";

import { Day, Moment } from "../../_lib/moment";
import { DownloadPackage } from "./download-package";
import { HANDOFF_WAYS, money, stillOwed } from "./reimbursement-words";

import type {
  PaymentRecord,
  Reimbursement,
} from "@asym/api/field-accounts/reimbursements/answer";

export type AmountQuestion =
  | { kind: "payment"; amount: Reimbursement }
  | { kind: "return"; amount: Reimbursement; record: PaymentRecord }
  | { kind: "correction"; amount: Reimbursement; record: PaymentRecord };

export type Ask<Question> = (
  question: Question,
  opener: HTMLButtonElement,
) => void;

function Standing({ amount }: { amount: Reimbursement }) {
  const { stage, currency, coveredMinor, overpaidMinor } = amount;
  const rest = money(stillOwed(amount), currency);

  if (stage === "partly_paid") {
    return (
      <p>
        {money(coveredMinor, currency)} is recorded. {rest} is still owed.
      </p>
    );
  }

  if (stage === "returned") {
    return <p>Money came back. {rest} is owed again.</p>;
  }

  return stage === "overpaid" ? (
    <p>{money(overpaidMinor, currency)} more than the amount owed was paid.</p>
  ) : null;
}

function Handoff({
  handoff,
}: {
  handoff: NonNullable<Reimbursement["handoff"]>;
}) {
  const id = useId();

  return (
    <div className="flex flex-col items-start gap-2 pb-1">
      <p id={id} className="text-muted-foreground wrap-anywhere">
        Payment package {handoff.number} was handed over to {handoff.handedTo}{" "}
        on <Day on={handoff.handedOn} /> {HANDOFF_WAYS[handoff.method]}
        {handoff.reference ? `, reference ${handoff.reference}` : null}.
      </p>
      <DownloadPackage of={handoff} describedBy={id} />
    </div>
  );
}

function Recorded({
  amount,
  record,
  onAsk,
}: {
  amount: Reimbursement;
  record: PaymentRecord;
  onAsk: Ask<AmountQuestion> | null;
}) {
  const id = useId();
  const { kind, amountMinor, happenedOn, reference, corrected } = record;
  const kept = record.kept ?? [];

  const keptHere =
    kept.find(({ amountId }) => amountId === amount.amountId)?.keptMinor ?? 0;

  const canReturn =
    kind === "payment" &&
    !corrected &&
    kept.some(({ keptMinor }) => keptMinor > 0);

  const canCorrect =
    !corrected && (kind === "return" || keptHere === amountMinor);

  return (
    <li className="flex flex-col items-start gap-2">
      <p id={id} className="wrap-anywhere">
        {money(Math.abs(amountMinor), amount.currency)}{" "}
        {kind === "payment" ? "was paid on" : "came back on"}{" "}
        {happenedOn ? <Day on={happenedOn} /> : "a day that isn’t known"}
        {reference ? `, reference ${reference}` : null}. Recorded by finance.
        {corrected
          ? " This was a mistake and was corrected. It doesn’t count."
          : null}
      </p>
      {onAsk && (canReturn || canCorrect) ? (
        <div className="flex flex-wrap gap-2">
          {canReturn ? (
            <Button
              variant="outline"
              size="sm"
              aria-describedby={id}
              onClick={({ currentTarget }) =>
                onAsk({ kind: "return", amount, record }, currentTarget)
              }
            >
              Record returned payment
            </Button>
          ) : null}
          {canCorrect ? (
            <Button
              variant="ghost"
              size="sm"
              aria-describedby={id}
              onClick={({ currentTarget }) =>
                onAsk({ kind: "correction", amount, record }, currentTarget)
              }
            >
              Correct a mistake
            </Button>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

export function AmountItem({
  amount,
  onAsk = null,
  chosen,
  onChoose,
}: {
  amount: Reimbursement;
  onAsk?: Ask<AmountQuestion> | null;
  chosen?: boolean;
  onChoose?: ((chosen: boolean) => void) | undefined;
}) {
  const id = useId();
  const name = `${id}-payee ${id}-merchant`;
  const ask = amount.isYou ? null : onAsk;
  const isOwed = stillOwed(amount) > 0;

  const facts = amount.records.filter(
    ({ kind }) => kind === "payment" || kind === "return",
  );

  return (
    <Item
      variant="outline"
      size="sm"
      role="listitem"
      tabIndex={-1}
      aria-labelledby={name}
    >
      {onChoose && !amount.isYou ? (
        <ItemMedia>
          <Checkbox
            checked={chosen ?? false}
            onCheckedChange={onChoose}
            aria-labelledby={name}
            expandTouchTarget
          />
        </ItemMedia>
      ) : null}
      <ItemContent className="min-w-0 gap-1">
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
          <div className="min-w-0 wrap-anywhere">
            <ItemTitle id={`${id}-payee`}>
              <span dir="auto">{amount.payee}</span>
            </ItemTitle>
          </div>
          <p className="font-medium tabular-nums">
            {money(amount.owedMinor, amount.currency)}
          </p>
        </div>
        <p className="wrap-anywhere">
          <span id={`${id}-merchant`} dir="auto">
            {amount.merchant}
          </span>
          , <Day on={amount.incurredOn} />
        </p>
        <p className="text-muted-foreground wrap-anywhere">
          {amount.legalEntityName}
        </p>
        {amount.handoff ? <Handoff handoff={amount.handoff} /> : null}
        {amount.packages.map((prepared) => (
          <p key={prepared.packageId} className="wrap-anywhere">
            In payment package {prepared.number}, prepared on{" "}
            <Moment at={prepared.preparedAt} /> by{" "}
            <span dir="auto">{prepared.preparedBy}</span>.
          </p>
        ))}
        <Standing amount={amount} />
        {facts.length > 0 ? (
          <ul className="flex flex-col gap-3 pt-1">
            {facts.map((record) => (
              <Recorded
                key={record.recordId}
                amount={amount}
                record={record}
                onAsk={ask}
              />
            ))}
          </ul>
        ) : null}
        {amount.isYou && amount.stage !== "recorded" ? (
          <p>
            This is your own expense. Another person hands it over and records
            its payment.
          </p>
        ) : null}
        {ask && amount.handoff ? (
          <div className="pt-2">
            <Button
              variant={isOwed ? "default" : "outline"}
              size="sm"
              aria-describedby={name}
              onClick={({ currentTarget }) =>
                ask({ kind: "payment", amount }, currentTarget)
              }
            >
              {isOwed
                ? "Record payment confirmation"
                : "Record another payment"}
            </Button>
          </div>
        ) : null}
      </ItemContent>
    </Item>
  );
}
