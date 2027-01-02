"use client";

import type { AccountingChart } from "@asym/api/admin/accounting/chart-answer";
import { ENTRY_REFUSED } from "@asym/api/admin/accounting/entries-answer";
import { HISTORY_GIFT_LIMIT } from "@asym/api/admin/accounting/named-entries-answer";
import type {
  AskedNamedEntry,
  HistoryGift,
  NamedChoices,
} from "@asym/api/admin/accounting/named-entries-answer";
import { Button } from "@asym/ui/components/shadcn/button";
import { FieldError } from "@asym/ui/components/shadcn/field";
import { useState } from "react";
import type { ReactNode } from "react";

import { centsOf, inDollars } from "./amounts";
import { AskTermsNotice, giftsWords } from "./ask-terms";
import { TickBox } from "./books-form";
import { ChangeForm } from "./change-form";
import { ChoiceField } from "./choice-field";
import {
  ExpenseFields,
  NO_EXPENSE,
  askedExpense,
  expenseProblems,
} from "./expense-fields";
import { useDayName } from "./moment";
import {
  ACT_WORDS,
  NAMES_NOTE,
  fundWords,
  giftName,
  giftsTogether,
  undecidedOf,
  whyNotNow,
} from "./named-entries-words";
import {
  GOODS_ACCOUNTS,
  GOODS_ACCOUNT_WORDS,
  NamedPostingFields,
  accountChoices,
  amountProblem,
  isExpenseAccount,
  onlyBankOf,
  useNamedPosting,
} from "./named-fields";
import { TextField } from "./text-field";

import type { AskTerms, UndecidedTerms } from "./ask-terms";
import type { Sending } from "./use-change";

const { title, description, reasonLabel } = ACT_WORDS.gift_from_history;

const undecidedWords = (terms: UndecidedTerms) =>
  `Nobody has decided yet how your books treat ${giftsWords(terms)}.`;

const totalOf = (amounts: readonly { amountCents: number }[]) =>
  amounts.reduce((sum, { amountCents }) => sum + amountCents, 0);

function giftsProblem(gifts: readonly HistoryGift[]) {
  if (gifts.length === 0) {
    return "Choose at least one gift.";
  }

  if (new Set(gifts.map(({ inKind }) => inKind)).size > 1) {
    return ENTRY_REFUSED.gift_in_kind_beside_money;
  }

  return gifts.length > HISTORY_GIFT_LIMIT
    ? `Choose ${HISTORY_GIFT_LIMIT} gifts or fewer, and record the others with another entry.`
    : undefined;
}

export function WaitingGifts({
  gifts,
  onOpen,
}: {
  gifts: readonly HistoryGift[];
  onOpen: (entryId: string) => void;
}) {
  const dayName = useDayName();

  return (
    <ul className="flex flex-col gap-3 text-sm">
      {gifts.map((gift) => {
        const { giftId, entryId } = gift;

        return (
          <li key={giftId} className="flex flex-col gap-0.5">
            <span>{giftName(gift, dayName)}</span>
            <span className="text-muted-foreground">{whyNotNow(gift)}</span>
            {entryId ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="self-start"
                onClick={() => onOpen(entryId)}
              >
                Open that entry
              </Button>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

interface FeeDraft {
  amount: string;
  fund: string;
  account: string;
}

const feeIds = (id: string) => ({
  amount: `${id}-fee-amount`,
  fund: `${id}-fee-fund`,
  account: `${id}-fee-account`,
  expense: `${id}-fee`,
});

function feeProblems(
  id: string,
  { amount, fund, account }: FeeDraft,
  funds: NamedChoices["feeFunds"],
  total: number,
) {
  const ids = feeIds(id);
  const from = funds.find(({ fundId }) => fundId === fund);
  const isAbove = (centsOf(amount) ?? 0) > total;

  return [
    {
      id: ids.amount,
      message: isAbove ? ENTRY_REFUSED.fee_above_gifts : amountProblem(amount),
    },
    {
      id: ids.fund,
      message: from ? undefined : "Choose the fund that pays the fee.",
    },
    {
      id: ids.account,
      message: account ? undefined : ENTRY_REFUSED.fee_account_does_not_fit,
    },
  ];
}

export function HistoryGiftsForm({
  id,
  chart,
  placeHelp,
  gifts,
  feeFundId,
  feeFunds,
  renderMore,
  onOpen,
  sending,
  onAsk,
  onCancel,
  children,
}: {
  id: string;
  chart: AccountingChart;
  placeHelp: string;
  gifts: readonly HistoryGift[];
  feeFundId: string | null;
  feeFunds: NamedChoices["feeFunds"];
  renderMore: ReactNode;
  onOpen: (entryId: string) => void;
  sending: Sending<AskedNamedEntry>;
  onAsk: AskTerms;
  onCancel: () => void;
  children?: ReactNode;
}) {
  const dayName = useDayName();
  const named = useNamedPosting(id, chart.today);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [arrivedAt, setArrivedAt] = useState(() => onlyBankOf(chart));
  const [goodsAt, setGoodsAt] = useState("");
  const [goodsExpense, setGoodsExpense] = useState(NO_EXPENSE);
  const [keptFee, setKeptFee] = useState(false);

  const [fee, setFee] = useState<FeeDraft>({
    amount: "",
    fund: feeFundId ?? "",
    account: "",
  });

  const [expense, setExpense] = useState(NO_EXPENSE);

  const ready = gifts.filter((gift) => whyNotNow(gift) === null);
  const waiting = gifts.filter((gift) => whyNotNow(gift) !== null);
  const chosen = ready.filter(({ giftId }) => ticked.has(giftId));

  const protectedFunds = new Set(
    chosen.flatMap((gift) =>
      gift.funds.filter((part) => !part.ownMoney).map((part) => part.fundId),
    ),
  );

  const funds = feeFunds.filter(({ fundId }) => !protectedFunds.has(fundId));
  const undecided = undecidedOf(chosen);
  const isGoods = chosen.length > 0 && chosen.every(({ inKind }) => inKind);
  const isExpense = isGoods && isExpenseAccount(chart, goodsAt);
  const hasFee = keptFee && !isGoods;
  const total = totalOf(chosen);
  const kept = hasFee ? (centsOf(fee.amount) ?? 0) : 0;
  const month = named.posting.date.slice(0, 7);
  const isEarlier = chosen.some(({ date }) => date.slice(0, 7) < month);

  const fees = feeIds(id);

  const fields = {
    gifts: `${id}-gifts`,
    account: `${id}-account`,
    hasFee: `${id}-has-fee`,
    expense: `${id}-goods`,
    termsOf: ({
      fundId,
      termsKey,
    }: Pick<UndecidedTerms, "fundId" | "termsKey">) =>
      `${id}-terms-${fundId}-${termsKey}`,
  };

  const tick = (giftId: string, isChosen: boolean) =>
    setTicked((now) => {
      const next = new Set(now);

      if (isChosen) {
        next.add(giftId);
      } else {
        next.delete(giftId);
      }

      return next;
    });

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
        { id: fields.gifts, message: giftsProblem(chosen) },
        ...undecided.map((terms) => ({
          id: fields.termsOf(terms),
          message: undecidedWords(terms),
        })),
        isGoods
          ? {
              id: fields.account,
              message: goodsAt ? undefined : "Choose an account.",
            }
          : {
              id: fields.account,
              message: arrivedAt
                ? undefined
                : "Choose where the money arrived.",
            },
        ...(isExpense ? expenseProblems(fields.expense, goodsExpense) : []),
        ...(hasFee
          ? [
              ...feeProblems(id, fee, funds, total),
              ...expenseProblems(fees.expense, expense),
            ]
          : []),
      ]}
      changeOf={(reason) => ({
        ...named.asked(reason),
        act: "gift_from_history",
        giftIds: chosen.map(({ giftId }) => giftId),
        accountId: isGoods ? goodsAt : arrivedAt,
        ...askedExpense(isExpense ? goodsExpense : NO_EXPENSE),
        fee: hasFee
          ? {
              amountCents: kept,
              fundId: fee.fund,
              accountId: fee.account,
              ...askedExpense(expense),
            }
          : null,
      })}
      onCancel={onCancel}
      renderFields={(problemOf) => (
        <>
          <NamedPostingFields id={id} named={named} problemOf={problemOf} />
          <section
            aria-labelledby={`${fields.gifts}-title`}
            className="flex flex-col gap-3"
          >
            <h4 id={`${fields.gifts}-title`} className="text-sm font-medium">
              Which gifts does this entry record?
            </h4>
            <div
              id={fields.gifts}
              role="group"
              tabIndex={-1}
              aria-labelledby={`${fields.gifts}-title`}
              aria-describedby={
                problemOf(fields.gifts) ? `${fields.gifts}-problem` : undefined
              }
              className="flex flex-col gap-3 rounded-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              {ready.map((gift) => (
                <TickBox
                  key={gift.giftId}
                  id={`${fields.gifts}-${gift.giftId}`}
                  checked={ticked.has(gift.giftId)}
                  onChange={(isChosen) => tick(gift.giftId, isChosen)}
                  problem={undefined}
                >
                  <span className="flex flex-col gap-0.5">
                    <span>{giftName(gift, dayName)}</span>{" "}
                    <span className="font-normal text-muted-foreground">
                      {gift.funds.map(fundWords).join(", ")}
                    </span>
                  </span>
                </TickBox>
              ))}
              {problemOf(fields.gifts) ? (
                <FieldError id={`${fields.gifts}-problem`} role={undefined}>
                  {problemOf(fields.gifts)}
                </FieldError>
              ) : null}
            </div>
            {renderMore}
            {chosen.length > 0 ? (
              <p role="status" className="text-sm">
                {giftsTogether(chosen.length, total)}
              </p>
            ) : null}
            {undecided.map((terms) => (
              <AskTermsNotice
                key={fields.termsOf(terms)}
                id={fields.termsOf(terms)}
                terms={terms}
                onAsk={onAsk}
                afterwards={fields.gifts}
              >
                <p>{undecidedWords(terms)}</p>
              </AskTermsNotice>
            ))}
            {isEarlier ? (
              <p className="text-sm text-muted-foreground">
                Some of these gifts are from an earlier month than this entry.
                If that month is still open, consider dating the entry in it.
              </p>
            ) : null}
          </section>
          {waiting.length > 0 ? (
            <section
              aria-labelledby={`${fields.gifts}-waiting`}
              className="flex flex-col gap-3"
            >
              <h4
                id={`${fields.gifts}-waiting`}
                className="text-sm font-medium"
              >
                Can’t be recorded yet
              </h4>
              <WaitingGifts gifts={waiting} onOpen={onOpen} />
            </section>
          ) : null}
          {isGoods ? (
            <ChoiceField
              id={fields.account}
              {...GOODS_ACCOUNT_WORDS}
              placeholder="Choose an account"
              choices={accountChoices(chart, GOODS_ACCOUNTS)}
              value={goodsAt}
              onChange={setGoodsAt}
              problem={problemOf(fields.account)}
            />
          ) : (
            <>
              <ChoiceField
                id={fields.account}
                label="Where did the money arrive?"
                placeholder="Choose an account"
                choices={accountChoices(chart, ["bank", "other_asset"])}
                value={arrivedAt}
                onChange={setArrivedAt}
                problem={problemOf(fields.account)}
              />
              <TickBox
                id={fields.hasFee}
                checked={hasFee}
                onChange={setKeptFee}
                problem={undefined}
              >
                The other system kept a fee
              </TickBox>
            </>
          )}
          {isExpense ? (
            <div className="grid items-start gap-3 sm:grid-cols-2">
              <ExpenseFields
                id={fields.expense}
                draft={goodsExpense}
                placeHelp={placeHelp}
                problemOf={problemOf}
                onChange={setGoodsExpense}
              />
            </div>
          ) : null}
          {hasFee ? (
            <div
              role="group"
              aria-label="The fee of the other system"
              className="grid items-start gap-3 sm:grid-cols-2"
            >
              {funds.length === 0 ? (
                <p className="text-sm sm:col-span-2" role="status">
                  {ENTRY_REFUSED.fee_fund_unavailable}
                </p>
              ) : null}
              <TextField
                id={fees.amount}
                label="Fee"
                description="It’s recorded as an expense of its own, so the gifts keep their full amounts."
                value={fee.amount}
                onChange={(amount) => setFee({ ...fee, amount })}
                problem={problemOf(fees.amount)}
                inputMode="decimal"
              />
              <ChoiceField
                id={fees.fund}
                label="Which fund pays the fee?"
                placeholder="Choose a fund"
                choices={funds.map(({ fundId, name }) => ({
                  value: fundId,
                  label: name,
                }))}
                value={
                  funds.some(({ fundId }) => fundId === fee.fund)
                    ? fee.fund
                    : ""
                }
                onChange={(fund) => setFee({ ...fee, fund })}
                problem={problemOf(fees.fund)}
              />
              <ChoiceField
                id={fees.account}
                label="Account for the fee"
                placeholder="Choose an account"
                choices={accountChoices(chart, ["expense"])}
                value={fee.account}
                onChange={(next) => setFee({ ...fee, account: next })}
                problem={problemOf(fees.account)}
              />
              <ExpenseFields
                id={fees.expense}
                draft={expense}
                placeHelp={placeHelp}
                problemOf={problemOf}
                onChange={setExpense}
              />
            </div>
          ) : null}
          {kept > 0 && kept <= total ? (
            <p role="status" className="text-sm">
              {inDollars(total - kept)} arrives after the fee.
            </p>
          ) : null}
        </>
      )}
    >
      {children}
    </ChangeForm>
  );
}
