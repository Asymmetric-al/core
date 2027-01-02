"use client";

import type {
  Account,
  AccountingChart,
} from "@asym/api/admin/accounting/chart-answer";
import { ENTRY_REFUSED } from "@asym/api/admin/accounting/entries-answer";
import { useState } from "react";

import { centsOf } from "./amounts";
import {
  EvidenceFileField,
  evidenceProblem,
  useEvidenceFile,
} from "./evidence-file";
import {
  PostingFields,
  askedPosting,
  newPosting,
  postingProblems,
} from "./posting-fields";

import type { Choice } from "./choice-field";

export const accountChoices = (
  { accounts }: AccountingChart,
  roles: readonly Account["accountRole"][],
) =>
  accounts.flatMap(({ accountId, accountRole, number, name, retiredAt }) =>
    retiredAt === null && roles.includes(accountRole)
      ? [{ value: accountId, label: `${number} ${name}` } satisfies Choice]
      : [],
  );

export const GOODS_ACCOUNTS = [
  "expense",
  "other_asset",
  "property_and_equipment",
] as const satisfies readonly Account["accountRole"][];

export const GOODS_ACCOUNT_WORDS = {
  label: "What is it in your books?",
  description:
    "An expense if it’s already used. An asset if you still have it.",
};

export const isExpenseAccount = (
  { accounts }: AccountingChart,
  account: string,
) =>
  accounts.some(
    ({ accountId, accountRole }) =>
      accountId === account && accountRole === "expense",
  );

export function onlyBankOf(chart: AccountingChart) {
  const [bank, ...others] = accountChoices(chart, ["bank"]);

  return bank && others.length === 0 ? bank.value : "";
}

export const amountProblem = (amount: string) =>
  (centsOf(amount) ?? 0) > 0
    ? undefined
    : "Enter an amount in dollars and cents.";

export function useNamedPosting(id: string, today: string) {
  const [posting, setPosting] = useState(() => newPosting(today));
  const file = useEvidenceFile();
  const shows = file.name !== "" || posting.reference.trim() !== "";

  return {
    posting,
    setPosting,
    file,
    problems: [
      ...postingProblems(id, posting, today),
      {
        id: `${id}-reference`,
        message: shows ? undefined : ENTRY_REFUSED.evidence_missing,
      },
      { id: `${id}-file`, message: evidenceProblem(file) },
    ],
    asked: (reason: string) => ({
      ...askedPosting(posting, reason),
      fileId: file.fileId,
    }),
  };
}

export function NamedPostingFields({
  id,
  named: { posting, setPosting, file },
  problemOf,
}: {
  id: string;
  named: ReturnType<typeof useNamedPosting>;
  problemOf: (id: string) => string | undefined;
}) {
  return (
    <>
      <PostingFields
        id={id}
        posting={posting}
        onChange={setPosting}
        problemOf={problemOf}
        referenceHelp="A number or a name that leads to a letter, bill or list that shows this. Needed when you add no file."
      />
      <EvidenceFileField
        id={`${id}-file`}
        file={file}
        problem={problemOf(`${id}-file`)}
      />
    </>
  );
}
