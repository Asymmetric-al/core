"use client";

import type { AccountingChart } from "@asym/api/admin/accounting/chart-answer";
import { ENTRY_REFUSED } from "@asym/api/admin/accounting/entries-answer";
import type { AskedNamedEntry } from "@asym/api/admin/accounting/named-entries-answer";
import { NAMED_WORDS_LIMIT } from "@asym/api/admin/accounting/named-facts";
import { useState } from "react";
import type { ReactNode } from "react";

import { centsOf } from "./amounts";
import { ChangeForm } from "./change-form";
import { ChoiceField } from "./choice-field";
import { oneLine } from "./entries-words";
import {
  ExpenseFields,
  NO_EXPENSE,
  askedExpense,
  expenseProblems,
} from "./expense-fields";
import { ACT_WORDS, NAMES_NOTE } from "./named-entries-words";
import {
  GOODS_ACCOUNTS,
  GOODS_ACCOUNT_WORDS,
  NamedPostingFields,
  accountChoices,
  amountProblem,
  isExpenseAccount,
  useNamedPosting,
} from "./named-fields";
import {
  NO_TERMS,
  TermsFields,
  askedTerms,
  termsProblems,
} from "./terms-fields";
import { TextField } from "./text-field";

import type { AskTerms } from "./ask-terms";
import type { Sending } from "./use-change";

const { title, description, reasonLabel } = ACT_WORDS.gift_in_kind;

function wordsProblem(said: string, fact: "given" | "valued") {
  const written = oneLine(said);

  if (!written) {
    return ENTRY_REFUSED[`${fact}_missing`];
  }

  return (written.match(/./gsu) ?? []).length > NAMED_WORDS_LIMIT
    ? ENTRY_REFUSED[`${fact}_too_long`]
    : undefined;
}

export function GiftInKindForm({
  id,
  chart,
  placeHelp,
  sending,
  onAsk,
  onCancel,
  children,
}: {
  id: string;
  chart: AccountingChart;
  placeHelp: string;
  sending: Sending<AskedNamedEntry>;
  onAsk: AskTerms;
  onCancel: () => void;
  children?: ReactNode;
}) {
  const named = useNamedPosting(id, chart.today);
  const [given, setGiven] = useState("");
  const [valued, setValued] = useState("");
  const [amount, setAmount] = useState("");
  const [fund, setFund] = useState("");
  const [account, setAccount] = useState("");
  const [expense, setExpense] = useState(NO_EXPENSE);
  const [terms, setTerms] = useState(NO_TERMS);

  const isExpense = isExpenseAccount(chart, account);

  const fields = {
    given: `${id}-given`,
    valued: `${id}-valued`,
    amount: `${id}-amount`,
    fund: `${id}-fund`,
    account: `${id}-account`,
  };

  return (
    <ChangeForm<AskedNamedEntry>
      id={id}
      title={title}
      description={`${description} ${NAMES_NOTE}`}
      reasonLabel={reasonLabel}
      submitLabel="Check entry"
      pendingLabel="Checking…"
      sending={sending}
      problems={[
        ...named.problems,
        { id: fields.given, message: wordsProblem(given, "given") },
        { id: fields.amount, message: amountProblem(amount) },
        { id: fields.valued, message: wordsProblem(valued, "valued") },
        { id: fields.fund, message: fund ? undefined : "Choose a fund." },
        {
          id: fields.account,
          message: account ? undefined : "Choose an account.",
        },
        ...(isExpense ? expenseProblems(id, expense) : []),
        ...termsProblems(id, terms, fund),
      ]}
      changeOf={(reason) => ({
        ...named.asked(reason),
        act: "gift_in_kind",
        amountCents: centsOf(amount) ?? 0,
        fundId: fund,
        accountId: account,
        ...askedExpense(isExpense ? expense : NO_EXPENSE),
        ...askedTerms(terms),
        given: oneLine(given),
        valued: oneLine(valued),
      })}
      onCancel={onCancel}
      renderFields={(problemOf) => (
        <>
          <NamedPostingFields id={id} named={named} problemOf={problemOf} />
          <TextField
            id={fields.given}
            label="What was given?"
            value={given}
            onChange={setGiven}
            problem={problemOf(fields.given)}
          />
          <div className="grid items-start gap-3 sm:grid-cols-2">
            <TextField
              id={fields.amount}
              label="Value"
              description="What it was worth on the day it was given."
              value={amount}
              onChange={setAmount}
              problem={problemOf(fields.amount)}
              inputMode="decimal"
            />
            <TextField
              id={fields.valued}
              label="How did you find its value?"
              description="For example, the price in a shop or an expert’s opinion."
              value={valued}
              onChange={setValued}
              problem={problemOf(fields.valued)}
            />
            <ChoiceField
              id={fields.fund}
              label="Fund"
              placeholder="Choose a fund"
              choices={chart.funds.map(({ fundId, name, isActive }) => ({
                value: fundId,
                label: isActive ? name : `${name} (closed)`,
              }))}
              value={fund}
              onChange={(next) => {
                setFund(next);
                setTerms((now) => ({ ...now, restrictionKey: "" }));
              }}
              problem={problemOf(fields.fund)}
            />
            <ChoiceField
              id={fields.account}
              {...GOODS_ACCOUNT_WORDS}
              placeholder="Choose an account"
              choices={accountChoices(chart, GOODS_ACCOUNTS)}
              value={account}
              onChange={setAccount}
              problem={problemOf(fields.account)}
            />
            {isExpense ? (
              <ExpenseFields
                id={id}
                draft={expense}
                placeHelp={placeHelp}
                problemOf={problemOf}
                onChange={setExpense}
              />
            ) : null}
          </div>
          <TermsFields
            id={id}
            legalEntityId={chart.legalEntityId}
            fundId={fund}
            fundName={
              chart.funds.find(({ fundId }) => fundId === fund)?.name ?? null
            }
            draft={terms}
            problemOf={problemOf}
            onAsk={onAsk}
            onChange={setTerms}
          />
        </>
      )}
    >
      {children}
    </ChangeForm>
  );
}
