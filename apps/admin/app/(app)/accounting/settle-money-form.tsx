"use client";

import type { AccountingChart } from "@asym/api/admin/accounting/chart-answer";
import { ENTRY_REFUSED } from "@asym/api/admin/accounting/entries-answer";
import {
  ACTIVITY_REGIONS,
  EXPENSE_FUNCTIONS,
} from "@asym/api/admin/accounting/expense-answers";
import { MONEY_BLOCKED } from "@asym/api/admin/accounting/settle-money-answer";
import type {
  AskedMoney,
  MoneyPreview,
  MoneyToDecide,
  SettledMoney,
} from "@asym/api/admin/accounting/settle-money-answer";
import { useId, useState } from "react";
import type { ReactNode, RefObject } from "react";

import { inDollars } from "./amounts";
import { ChangeForm } from "./change-form";
import { ChoiceField } from "./choice-field";
import { PLACE_HELP, PURPOSE_HELP, oneLine } from "./entries-words";
import { PLACES, PURPOSES } from "./expense-fields";
import { ONE_TREATMENT_WORDS, decisionInWords } from "./evidence-words";
import { Day, useDayName } from "./moment";
import { MonthChoice } from "./month-decision";
import { CheckedSteps } from "./posting-steps";
import { RecordedLines } from "./release-lines";
import { Held } from "./release-review";
import { NAMELESS_FUND } from "./restrictions-words";
import { checkMoney, postMoney } from "./settle-money-api";
import {
  AMOUNTS,
  LATE_MONEY_WORDS,
  NO_ACCOUNT,
  PAYOUT_COUNTED,
  answersFor,
  confirmationWords,
  moneyRefusalWords,
  moneySize,
  settledName,
  waitingName,
  whyItWaits,
} from "./settle-money-words";
import { useEntries } from "./use-entries";

import type { Choice } from "./choice-field";
import type { CheckedStep } from "./posting-steps";
import type { MoneyToPost } from "./settle-money-api";
import type { PostingAttempts } from "./unanswered-postings";
import type { Sending } from "./use-change";

export type MoneyTask =
  | { how: "decide" | "confirm"; money: MoneyToDecide }
  | { how: "takeBack"; money: SettledMoney };

interface Asked {
  money: AskedMoney;
  reason: string;
}

interface FormOf<Money> {
  id: string;
  money: Money;
  sending: Sending<Asked>;
  onCancel: () => void;
  children?: ReactNode;
}

const REASON_NOTE =
  "Your team and your accountant will see this. Don’t write the names of donors or workers, or anything about their care or safety.";

const HOW_DO_YOU_KNOW = "How do you know what it was?";

const WORDS = {
  decide: {
    checked: "Check this decision",
    notChecked: "Your decision wasn’t checked",
    post: "Post it",
    refused: "Nothing was posted",
    lost: "Your decision isn’t confirmed",
    saved: "Your decision was posted",
    again: "Your decision was already posted",
  },
  confirm: {
    checked: "Check what moved back",
    notChecked: "What moved back wasn’t checked",
    post: "Post it",
    refused: "Nothing was posted",
    lost: "What moved back isn’t confirmed",
    saved: "The money that moved back was posted",
    again: "The money that moved back was already posted",
  },
  takeBack: {
    checked: "Check what this takes back",
    notChecked: "This wasn’t checked",
    post: "Take it back",
    refused: "Nothing was taken back",
    lost: "Taking it back isn’t confirmed",
    saved: "Your decision was taken back",
    again: "Your decision was already taken back",
  },
} satisfies Record<MoneyTask["how"], Record<string, string>>;

const fundChoices = (
  { funds: known }: Pick<MoneyToDecide, "funds">,
  { funds }: Pick<AccountingChart, "funds">,
): Choice[] =>
  known
    ? known.map(({ fundId, fundName, amount }) => ({
        value: fundId,
        label: fundName ?? NAMELESS_FUND,
        note: `${inDollars(amount)} in your opening balances`,
      }))
    : funds.map(({ fundId, name, isActive }) => ({
        value: fundId,
        label: isActive ? name : `${name} (closed)`,
      }));

const theOnly = (choices: readonly Choice[]) =>
  choices.length === 1 ? (choices[0]?.value ?? "") : "";

const missing = (isMissing: boolean, message: string) =>
  isMissing ? message : undefined;

function DecideForm({
  id,
  money,
  chart,
  sending,
  onCancel,
  children,
}: FormOf<MoneyToDecide> & { chart: AccountingChart }) {
  const dayName = useDayName();
  const { legalEntityId } = chart;
  const { first } = useEntries({ legalEntityId }, {});
  const funds = fundChoices(money, chart);
  const [answer, setAnswer] = useState("");
  const [account, setAccount] = useState("");
  const [fundId, setFundId] = useState(theOnly(funds));
  const [purpose, setPurpose] = useState("");
  const [place, setPlace] = useState("");

  const role = money.roles.find((one) => one === answer) ?? null;
  const isCost = role === "expense";

  const accounts = chart.accounts
    .filter(
      ({ accountRole, retiredAt }) =>
        accountRole === role && retiredAt === null,
    )
    .map(({ accountId, number, name }) => ({
      value: accountId,
      label: `${number} ${name}`,
    }));

  const accountId = account || theOnly(accounts);
  const expenseFunction = EXPENSE_FUNCTIONS.find((one) => one === purpose);
  const activityRegion = ACTIVITY_REGIONS.find((one) => one === place);
  const hasNoAccount = role !== null && accounts.length === 0;

  const ids = {
    role: `${id}-role`,
    account: `${id}-account`,
    fund: `${id}-fund`,
    purpose: `${id}-purpose`,
    place: `${id}-place`,
  };

  return (
    <ChangeForm<Asked>
      id={id}
      title={`What was this money? ${waitingName(money)}, ${dayName(money.happenedOn)}, ${moneySize(money)}`}
      description={`${whyItWaits(money, dayName)} The amount and the day stay what your payment processor says.`}
      reasonLabel={HOW_DO_YOU_KNOW}
      reasonDescription={REASON_NOTE}
      submitLabel="Check it"
      pendingLabel="Checking…"
      sending={sending}
      problems={[
        { id: ids.role, message: missing(role === null, "Say what it was.") },
        {
          id: ids.account,
          message: hasNoAccount
            ? NO_ACCOUNT
            : missing(role !== null && accountId === "", "Choose an account."),
        },
        {
          id: ids.fund,
          message: missing(
            !money.fundIsFixed && fundId === "",
            "Choose a fund.",
          ),
        },
        {
          id: ids.purpose,
          message: missing(
            isCost && expenseFunction === undefined,
            ENTRY_REFUSED.expense_function_needed,
          ),
        },
        {
          id: ids.place,
          message: missing(
            isCost && activityRegion === undefined,
            ENTRY_REFUSED.activity_region_needed,
          ),
        },
      ]}
      changeOf={(reason) =>
        role === null
          ? null
          : {
              money: {
                moneyId: money.moneyId,
                treatment: null,
                role,
                accountId,
                fundId: money.fundIsFixed ? null : fundId,
                expenseFunction: (isCost && expenseFunction) || null,
                activityRegion: (isCost && activityRegion) || null,
              },
              reason: oneLine(reason),
            }
      }
      onCancel={onCancel}
      renderFields={(problemOf) => (
        <div className="grid items-start gap-3 sm:grid-cols-2">
          <ChoiceField
            id={ids.role}
            label="What was it?"
            placeholder="Choose an answer"
            choices={answersFor(money)}
            value={answer}
            onChange={(next) => {
              setAnswer(next);
              setAccount("");
            }}
            problem={problemOf(ids.role)}
            autoFocus
          />
          {hasNoAccount ? (
            <p
              id={ids.account}
              tabIndex={-1}
              className="text-sm text-muted-foreground outline-none"
            >
              {NO_ACCOUNT}
            </p>
          ) : null}
          {accounts.length > 0 ? (
            <ChoiceField
              id={ids.account}
              label="Account"
              placeholder="Choose an account"
              choices={accounts}
              value={accountId}
              onChange={setAccount}
              problem={problemOf(ids.account)}
            />
          ) : null}
          {money.fundIsFixed ? (
            <p className="text-sm text-muted-foreground sm:col-span-2">
              Asym takes it from the fund that has this money in your books.
            </p>
          ) : (
            <ChoiceField
              id={ids.fund}
              label="Fund"
              placeholder="Choose a fund"
              choices={funds}
              value={fundId}
              onChange={setFundId}
              problem={problemOf(ids.fund)}
            />
          )}
          {isCost ? (
            <>
              <ChoiceField
                id={ids.purpose}
                label="What was it for?"
                placeholder="Choose an answer"
                choices={PURPOSES}
                value={purpose}
                onChange={setPurpose}
                problem={problemOf(ids.purpose)}
                description={PURPOSE_HELP}
              />
              <ChoiceField
                id={ids.place}
                label="Where was the activity?"
                placeholder="Choose a place"
                choices={PLACES}
                value={place}
                onChange={setPlace}
                problem={problemOf(ids.place)}
                description={first ? PLACE_HELP[first.activityLocation] : ""}
              />
            </>
          ) : null}
        </div>
      )}
    >
      {children}
    </ChangeForm>
  );
}

const ConfirmForm = ({
  id,
  money,
  sending,
  onCancel,
  children,
}: FormOf<MoneyToDecide>) => (
  <ChangeForm<Asked>
    id={id}
    title={`Confirm: ${waitingName(money)}, ${moneySize(money)}`}
    description={confirmationWords(money)}
    reasonLabel={
      money.amount < 0
        ? "How do you know it was taken back?"
        : "How do you know it came back?"
    }
    reasonDescription={REASON_NOTE}
    submitLabel="Check it"
    pendingLabel="Checking…"
    sending={sending}
    problems={[]}
    changeOf={(reason) => ({
      money: { moneyId: money.moneyId, treatment: null, confirm: true },
      reason: oneLine(reason),
    })}
    onCancel={onCancel}
  >
    {children}
  </ChangeForm>
);

const TakeBackForm = ({
  id,
  money,
  sending,
  onCancel,
  children,
}: FormOf<SettledMoney>) => (
  <ChangeForm<Asked>
    id={id}
    title={`Take back: ${settledName(money)}, ${moneySize(money)}`}
    description="Asym posts the same entry the other way round. After that this money waits for a decision again."
    reasonLabel="Why do you take it back?"
    reasonDescription={REASON_NOTE}
    submitLabel="Check it"
    pendingLabel="Checking…"
    sending={sending}
    problems={[]}
    changeOf={(reason) => ({
      money: { moneyId: money.moneyId, treatment: null, takeBack: true },
      reason: oneLine(reason),
    })}
    onCancel={onCancel}
  >
    {children}
  </ChangeForm>
);

function CheckedMoney({
  asked,
  preview: { money, decision, blocks, recorded },
  busy,
  checkAgain,
}: CheckedStep<Asked, MoneyPreview>) {
  const { accountingDate } = money;
  const chosen = asked.money.treatment;

  const choosing =
    decision.state === "choose"
      ? decisionInWords(decision, true, LATE_MONEY_WORDS, AMOUNTS)
      : null;

  const asks =
    decision.treatments.length > 0 && (choosing !== null || chosen !== null);

  return (
    <>
      <Held blocks={blocks} blocked={MONEY_BLOCKED} />
      <div className="flex flex-col gap-0.5 text-sm">
        <p className="font-medium">
          {settledName(money)}: {moneySize(money)}
        </p>
        <p className="wrap-anywhere text-muted-foreground">
          Why: {asked.reason}
        </p>
        {accountingDate === null ? null : (
          <p>
            It goes into your books on <Day on={accountingDate} />.
          </p>
        )}
        {money.payoutCounted ? <p>{PAYOUT_COUNTED}</p> : null}
        {choosing ? (
          <p>
            {choosing.title}. {choosing.who}
          </p>
        ) : null}
      </div>
      {asks ? (
        <MonthChoice
          label="Where does this go in your books?"
          words={ONE_TREATMENT_WORDS}
          decision={decision}
          chosen={chosen}
          disabled={busy}
          onChoose={(treatment) =>
            checkAgain({ ...asked, money: { ...asked.money, treatment } })
          }
        />
      ) : null}
      {recorded.length > 0 ? (
        <RecordedLines lines={recorded} gifts={[]} currency="usd" />
      ) : null}
    </>
  );
}

export function MoneySteps({
  task,
  chart,
  heading,
  unanswered,
  onPosted,
  onCancel,
}: {
  task: MoneyTask;
  chart: AccountingChart;
  heading: RefObject<HTMLHeadingElement | null>;
  unanswered: PostingAttempts<MoneyToPost>;
  onPosted: (says: string) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const dayName = useDayName();
  const { legalEntityId } = chart;
  const words = WORDS[task.how];

  const nameOf = (fundId: string) =>
    chart.funds.find((fund) => fund.fundId === fundId)?.name;

  return (
    <CheckedSteps
      changesAt={`${id}-${task.how === "decide" ? "role" : "reason"}`}
      words={words}
      check={({ money }: Asked) => checkMoney({ legalEntityId, money })}
      bodyOf={({ money, reason }, previewSha256): MoneyToPost => ({
        legalEntityId,
        money,
        reason,
        previewSha256,
      })}
      unanswered={unanswered}
      rules={{
        send: (body, commandId) =>
          postMoney(unanswered.pending(body) ?? body, commandId),
        titles: words,
      }}
      heading={heading}
      refusalsOf={({ refusals }) =>
        refusals.map((refusal) => ({
          key: `${refusal.reason}-${refusal.fundId}`,
          words: moneyRefusalWords(refusal, { nameOf, dayName }),
        }))
      }
      onPosted={({ outcome }) =>
        onPosted(outcome === "exact_replay" ? words.again : words.saved)
      }
      renderForm={(sending, children) => {
        const form = { id, sending, onCancel, children };

        if (task.how === "takeBack") {
          return <TakeBackForm {...form} money={task.money} />;
        }

        return task.how === "confirm" ? (
          <ConfirmForm {...form} money={task.money} />
        ) : (
          <DecideForm {...form} money={task.money} chart={chart} />
        );
      }}
      renderChecked={(step) => <CheckedMoney {...step} />}
      onCancel={onCancel}
    />
  );
}
