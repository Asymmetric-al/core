"use client";

import type { AccountingChart } from "@asym/api/admin/accounting/chart-answer";
import { ENTRY_REFUSED } from "@asym/api/admin/accounting/entries-answer";
import type { EntryPosted } from "@asym/api/admin/accounting/entries-answer";
import type {
  AskedTransfer,
  FundLoan,
} from "@asym/api/admin/accounting/fund-transfers-answer";
import type { Restriction } from "@asym/api/admin/accounting/restrictions-answer";
import { useId, useState } from "react";
import type { ReactNode, RefObject } from "react";

import { centsOf, inDollars, plainAmount } from "./amounts";
import { TickBox } from "./books-form";
import { ChangeForm } from "./change-form";
import { ChoiceField } from "./choice-field";
import { PRIVACY_NOTE, takesNoRestrictedMoney } from "./entries-words";
import {
  PostingFields,
  askedPosting,
  newPosting,
  postingProblems,
} from "./posting-fields";
import { PostingSteps } from "./posting-steps";
import { ReadingFailed } from "./reading-failed";
import { goesBack, isPlaced, sameEnd, wordsFor } from "./restrictions-words";
import { TextField } from "./text-field";
import { checkTransfer, postTransfer } from "./transfers-api";
import { LoadingChoice } from "./use-entries";
import { useTermsShown } from "./use-restrictions";

import type { TransferToPost } from "./transfers-api";
import type { Attempts, Sending } from "./use-change";

const WORDS = {
  checked: "Check this move",
  notChecked: "The move wasn’t checked",
  post: "Move the money",
};

const TRANSFER = {
  send: postTransfer,
  titles: {
    refused: "The money wasn’t moved",
    lost: "The move isn’t confirmed",
    saved: "The money was moved",
  },
};

export interface MoneyHeld {
  restriction: Restriction;
  name: string;
}

const Quote = ({ children }: { children: string }) => (
  <blockquote
    dir="auto"
    className="border-s-2 ps-3 wrap-anywhere whitespace-pre-wrap"
  >
    {children}
  </blockquote>
);

function Comparison({
  restriction,
  toFundId,
  toName,
}: {
  restriction: Restriction;
  toFundId: string;
  toName: string;
}) {
  const headingId = useId();
  const { terms, failed, retry } = useTermsShown();
  const theirs = sameEnd(terms, toFundId, restriction);
  const own = restriction.purpose ?? wordsFor(terms, restriction);

  const withoutWords = isPlaced(restriction)
    ? "Your team placed this gift, so what the donor accepted doesn’t describe it. See what your team decided, and why, under “Gifts your team placed” in “Donor terms”."
    : "No words were saved.";

  if (failed) {
    return (
      <ReadingFailed
        quiet
        title="The donors’ words couldn’t load."
        onRetry={retry}
      />
    );
  }

  if (terms === null) {
    return <LoadingChoice title="Loading what the donors asked for" />;
  }

  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-3 text-sm"
    >
      <h4 id={headingId} className="font-medium">
        What the donors asked for
      </h4>
      <div className="grid items-start gap-4 sm:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-2">
          <p className="text-muted-foreground">For this money</p>
          {own ? <Quote>{own}</Quote> : <p>{withoutWords}</p>}
        </div>
        <div className="flex min-w-0 flex-col gap-2">
          <p className="wrap-anywhere text-muted-foreground">
            {toName}, with the same end
          </p>
          {theirs.map(({ termsKey, words }) =>
            words ? (
              <Quote key={termsKey}>{words}</Quote>
            ) : (
              <p key={termsKey}>No words were saved.</p>
            ),
          )}
          {theirs.length === 0 ? (
            <p>
              None of its decided donor terms end in the same way. Money can
              still go there if a line of your opening does, or a gift your team
              placed there.
            </p>
          ) : null}
        </div>
      </div>
    </section>
  );
}

function TransferForm({
  id,
  chart,
  held,
  repayment,
  sending,
  onCancel,
  children,
}: {
  id: string;
  chart: AccountingChart;
  held: MoneyHeld | null;
  repayment: FundLoan | null;
  sending: Sending<AskedTransfer>;
  onCancel: () => void;
  children?: ReactNode;
}) {
  const restriction = held?.restriction ?? null;
  const [posting, setPosting] = useState(() => newPosting(chart.today));

  const [fromFund, setFromFund] = useState(
    repayment?.borrowerId ?? restriction?.fundId ?? "",
  );

  const [toFund, setToFund] = useState(repayment?.lenderId ?? "");
  const [lending, setLending] = useState(false);
  const [dueOn, setDueOn] = useState("");
  const [sameTerms, setSameTerms] = useState(false);

  const banks = chart.accounts.filter(
    ({ accountRole, retiredAt }) =>
      accountRole === "bank" && retiredAt === null,
  );

  const [account, setAccount] = useState(
    banks.length === 1 ? (banks[0]?.accountId ?? "") : "",
  );

  const initialCents = repayment?.openCents ?? restriction?.heldCents;

  const [amount, setAmount] = useState(
    initialCents === undefined ? "" : plainAmount(initialCents),
  );

  const cents = centsOf(amount);
  const to = chart.funds.find(({ fundId }) => fundId === toFund);

  const refusesIt = restriction !== null && to?.holdsAddedFees === true;

  const compares =
    restriction !== null &&
    to !== undefined &&
    !refusesIt &&
    !goesBack(restriction, toFund);

  const mustSay =
    compares && !restriction.restrictionKey.startsWith("opening:");

  const fields = {
    from: `${id}-from`,
    to: `${id}-to`,
    same: `${id}-same`,
    account: `${id}-account`,
    amount: `${id}-amount`,
  };

  const eligible = lending
    ? chart.funds.filter((fund) => fund.isActive)
    : chart.funds;

  const fundChoices = eligible.map(({ fundId, name, isActive }) => ({
    value: fundId,
    label: isActive ? name : `${name} (closed)`,
  }));

  const ordinaryTitle = held
    ? `Move to another fund: ${held.name}`
    : "Move money between funds";

  const description = () => {
    if (repayment) {
      return `The amount still owed is ${inDollars(repayment.openCents)}. You can pay part of it.`;
    }

    if (lending) {
      return "The fund that lends keeps its donors’ restrictions. You authorize the loan when you post it.";
    }

    return held
      ? "The money keeps its donors’ restriction in the other fund."
      : "Only money without donor restrictions moves here. To move restricted money, open Donor restrictions.";
  };

  return (
    <ChangeForm<AskedTransfer>
      id={id}
      title={
        repayment
          ? `Pay back ${repayment.lender} from ${repayment.borrower}`
          : ordinaryTitle
      }
      description={`${description()} ${PRIVACY_NOTE}`}
      reasonLabel="Why does this money move?"
      submitLabel="Check move"
      pendingLabel="Checking…"
      sending={sending}
      problems={[
        ...postingProblems(id, posting, chart.today),
        {
          id: fields.from,
          message: fromFund ? undefined : "Choose the fund it comes from.",
        },
        {
          id: fields.to,
          message:
            toFund && toFund !== fromFund
              ? undefined
              : "Choose the fund it goes to.",
        },
        {
          id: fields.to,
          message: refusesIt ? takesNoRestrictedMoney(to.name) : undefined,
        },
        {
          id: fields.same,
          message:
            mustSay && !sameTerms
              ? ENTRY_REFUSED.terms_not_compared
              : undefined,
        },
        {
          id: fields.account,
          message: account ? undefined : "Choose the bank account it’s in.",
        },
        {
          id: fields.amount,

          message:
            cents === null || cents === 0
              ? "Enter an amount in dollars and cents."
              : undefined,
        },
      ]}
      changeOf={(reason) => ({
        ...askedPosting(posting, reason),
        ...(repayment && {
          act: "repayment" as const,
          loanId: repayment.loanId,
        }),
        ...(lending && { act: "loan" as const, dueOn: dueOn || null }),
        accountId: account,
        fromFundId: fromFund,
        toFundId: toFund,
        restrictionKey: restriction?.restrictionKey ?? null,
        amountCents: cents ?? 0,
        sameTerms: compares && sameTerms,
      })}
      onCancel={onCancel}
      renderFields={(problemOf) => (
        <>
          {!held && !repayment ? (
            <ChoiceField
              id={`${id}-move`}
              label="How should the money move?"
              choices={[
                { value: "transfer", label: "For good" },
                { value: "loan", label: "As a loan" },
              ]}
              value={lending ? "loan" : "transfer"}
              onChange={(next) => {
                setLending(next === "loan");

                if (next === "loan") {
                  if (
                    !chart.funds.some(
                      (f) => f.isActive && f.fundId === fromFund,
                    )
                  ) {
                    setFromFund("");
                  }

                  if (!to?.isActive) {
                    setToFund("");
                  }
                }
              }}
            />
          ) : null}
          <PostingFields
            id={id}
            posting={posting}
            onChange={setPosting}
            problemOf={problemOf}
          />
          {lending ? (
            <TextField
              id={`${id}-due`}
              label="Pay back by"
              type="date"
              description="Optional"
              value={dueOn}
              onChange={setDueOn}
              problem={undefined}
            />
          ) : null}
          {repayment ? null : (
            <div className="grid items-start gap-3 sm:grid-cols-2">
              {restriction ? null : (
                <ChoiceField
                  id={fields.from}
                  label="From fund"
                  placeholder="Choose a fund"
                  choices={fundChoices}
                  value={fromFund}
                  onChange={setFromFund}
                  problem={problemOf(fields.from)}
                  required
                />
              )}
              <ChoiceField
                id={fields.to}
                label="To fund"
                placeholder="Choose a fund"
                choices={fundChoices.filter(({ value }) => value !== fromFund)}
                value={toFund === fromFund ? "" : toFund}
                onChange={(next) => {
                  setToFund(next);
                  setSameTerms(false);
                }}
                problem={problemOf(fields.to)}
                required
              />
            </div>
          )}
          {compares ? (
            <>
              <Comparison
                restriction={restriction}
                toFundId={toFund}
                toName={to.name}
              />
              <TickBox
                id={fields.same}
                checked={sameTerms}
                onChange={setSameTerms}
                problem={problemOf(fields.same)}
              >
                I compared what the donors of both funds asked for, and it’s the
                same. My reason below says why.
              </TickBox>
            </>
          ) : null}
          <div className="grid items-start gap-3 sm:grid-cols-2">
            <ChoiceField
              id={fields.account}
              label="Bank account"
              placeholder="Choose an account"
              choices={banks.map(({ accountId, number, name }) => ({
                value: accountId,
                label: `${number} ${name}`,
              }))}
              value={account}
              onChange={setAccount}
              problem={problemOf(fields.account)}
              required
              description="The money stays in this account. Only the fund it belongs to changes."
            />
            <TextField
              id={fields.amount}
              label="Amount to move"
              description={
                restriction
                  ? `It holds ${inDollars(restriction.heldCents)}.`
                  : undefined
              }
              value={amount}
              onChange={setAmount}
              problem={problemOf(fields.amount)}
              inputMode="decimal"
              required
            />
          </div>
        </>
      )}
    >
      {children}
    </ChangeForm>
  );
}

export function TransferWriter({
  chart,
  held = null,
  repayment = null,
  heading,
  unanswered,
  onPosted,
  onCancel,
}: {
  chart: AccountingChart;
  held?: MoneyHeld | null;
  repayment?: FundLoan | null | undefined;
  heading: RefObject<HTMLHeadingElement | null>;
  unanswered: Attempts<TransferToPost>;
  onPosted: (posted: EntryPosted) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const { legalEntityId } = chart;

  return (
    <PostingSteps<AskedTransfer, TransferToPost>
      id={id}
      words={WORDS}
      check={(transfer) => checkTransfer({ legalEntityId, transfer })}
      bodyOf={(transfer, previewSha256) => ({
        legalEntityId,
        transfer,
        previewSha256,
      })}
      rules={TRANSFER}
      heading={heading}
      unanswered={unanswered}
      onPosted={onPosted}
      renderForm={(sending, problem) => (
        <TransferForm
          id={id}
          chart={chart}
          held={held}
          repayment={repayment}
          sending={sending}
          onCancel={onCancel}
        >
          {problem}
        </TransferForm>
      )}
      onCancel={onCancel}
    />
  );
}
