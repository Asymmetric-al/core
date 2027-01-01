"use client";

import { useLocaleFormat } from "@asym/lib/hooks/use-locale-format";

import { useMoney } from "./expense-money";

import type {
  ExpenseDecision,
  OwnExpense,
} from "@asym/api/field-accounts/expenses/claim-answer";

export const SUBMISSION_UNAVAILABLE =
  "Details of your last submission are unavailable. Your finance team can’t see your changes yet.";

export function Day({ value }: { value: string }) {
  const { formatDate } = useLocaleFormat();

  return (
    <time dateTime={value}>
      {formatDate(value, { dateStyle: "medium", timeZone: "UTC" })}
    </time>
  );
}

function Moment({ value }: { value: string }) {
  const { formatDateTime } = useLocaleFormat();

  return (
    <time dateTime={value}>
      {formatDateTime(value, { dateStyle: "medium", timeStyle: "short" })}
    </time>
  );
}

type Reimbursement = NonNullable<ExpenseDecision["reimbursement"]>;

function standingOf(
  { stage, coveredMinor, overpaidMinor }: Reimbursement,
  owes: string,
  sum: (amountMinor: number) => string,
) {
  if (stage === "recorded") {
    return `Payment recorded by finance: ${sum(coveredMinor)}.`;
  }

  if (stage === "overpaid") {
    return `Payment recorded by finance: ${sum(coveredMinor + overpaidMinor)}. That is ${sum(overpaidMinor)} more than what was owed.`;
  }

  const next = {
    ready: "Finance hasn’t handed it over yet.",
    waiting: "Finance is processing it.",
    partly_paid: `Partially paid: finance recorded ${sum(coveredMinor)}.`,
    returned: "Finance is resolving a returned payment.",
  };

  return `${owes} ${next[stage]}`;
}

function Owed({
  expense: { currency, legalEntityName },
  owedMinor,
  reimbursement,
}: {
  expense: OwnExpense;
  owedMinor: number;
  reimbursement: ExpenseDecision["reimbursement"];
}) {
  const money = useMoney();
  const sum = (amountMinor: number) => money({ amountMinor, currency });
  const owes = `${legalEntityName} owes you ${sum(owedMinor)}.`;

  return (
    <span>
      {reimbursement
        ? standingOf(reimbursement, owes, sum)
        : `${owes} This page doesn’t show whether it was paid: ask your finance team.`}
    </span>
  );
}

function Decision({
  expense,
  decision,
}: {
  expense: OwnExpense;
  decision: ExpenseDecision;
}) {
  if (decision.disposition === "approved") {
    return (
      <>
        Approved <Moment value={decision.decidedAt} />.{" "}
        {decision.owedMinor === null ? null : (
          <Owed
            expense={expense}
            owedMinor={decision.owedMinor}
            reimbursement={decision.reimbursement}
          />
        )}
      </>
    );
  }

  const asked = decision.disposition === "needs_information";

  return (
    <>
      {asked ? "Your reviewer asked" : "Declined"}{" "}
      <Moment value={decision.decidedAt} />:{" "}
      <bdi className="font-medium wrap-anywhere">{decision.note}</bdi>
    </>
  );
}

export const isAboveCardLimit = ({ amountMinor, cardLimitMinor }: OwnExpense) =>
  amountMinor > (cardLimitMinor ?? amountMinor);

export function CardLimit({ expense }: { expense: OwnExpense }) {
  const money = useMoney();
  const { currency, sent, version } = expense;
  const amountMinor = expense.cardLimitMinor ?? null;

  if (amountMinor === null) {
    return null;
  }

  if (amountMinor === 0) {
    return "Your organization’s card paid for this, so nothing more can be sent. If you paid some of it yourself, ask your finance team.";
  }

  const left = `Your organization’s card paid part of this. You can send up to ${money({ amountMinor, currency })}.`;

  return sent?.version !== version && isAboveCardLimit(expense)
    ? `${left} Change the amount before you send it.`
    : left;
}

export function ExpenseState({
  expense,
  canWrite,
}: {
  expense: OwnExpense;
  canWrite: boolean;
}) {
  const money = useMoney();
  const { sent, version, dayIsCovered, cardLimitMinor } = expense;

  if (sent?.sentAt === null) {
    return SUBMISSION_UNAVAILABLE;
  }

  if (sent) {
    const { decision, previousSubmission } = sent;
    const isNewest = sent.version === version;

    const isAnswered =
      isNewest && decision !== null && decision.disposition !== "approved";

    const lastSent =
      sent.amountMinor === undefined
        ? "Last sent on"
        : `Last sent ${money(sent)} on`;

    return (
      <span className="flex flex-col gap-1">
        <span className="tabular-nums wrap-anywhere">
          {isNewest ? "Sent" : lastSent} <Moment value={sent.sentAt} />.
        </span>
        {decision ? (
          <span>
            <Decision expense={expense} decision={decision} />
          </span>
        ) : null}
        {isNewest ? null : (
          <span>Your finance team can’t see your changes yet.</span>
        )}
        {isAnswered || !isNewest ? (
          <span className="tabular-nums wrap-anywhere">
            <CardLimit expense={expense} />
          </span>
        ) : null}
        {isAnswered && cardLimitMinor !== 0 ? (
          <span>
            {canWrite
              ? "You can change it and send it again."
              : "It can’t be changed here now. Ask your finance team."}
          </span>
        ) : null}
        {previousSubmission ? (
          <span className="text-muted-foreground tabular-nums wrap-anywhere">
            Previously submitted {money(previousSubmission)}.
          </span>
        ) : null}
      </span>
    );
  }

  return dayIsCovered ? (
    <>Draft. Not sent yet.</>
  ) : (
    <>
      Draft. Expenses weren’t turned on yet on this day, so it can’t be sent
      here. Ask your finance team.
    </>
  );
}
