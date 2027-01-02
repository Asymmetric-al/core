"use client";

import type { ShownFund } from "@asym/api/admin/accounting/chart-answer";
import type { EntryDetail } from "@asym/api/admin/accounting/entries-answer";
import { PAYOUT_RELEASE_BLOCKED } from "@asym/api/admin/accounting/payout-releases-answer";
import type {
  PayoutShare,
  ReviewedPayout,
} from "@asym/api/admin/accounting/payout-releases-answer";
import type {
  AskedPayout,
  PayoutPreview,
} from "@asym/api/admin/accounting/payouts-by-hand-answer";
import { useId, useState } from "react";
import type { ReactNode, RefObject } from "react";

import { inDollars, plainAmount, signedCentsOf } from "./amounts";
import { focusField } from "./books-form";
import { ChangeForm } from "./change-form";
import { ChoiceField } from "./choice-field";
import { PRIVACY_NOTE, oneLine } from "./entries-words";
import { ONE_TREATMENT_WORDS, decisionInWords } from "./evidence-words";
import { Day, useDayName } from "./moment";
import { MonthChoice } from "./month-decision";
import {
  LATE_PAYOUT_WORDS,
  PAYOUTS,
  payoutLineInWords,
  payoutName,
} from "./payout-release-words";
import { checkPayout, postPayout } from "./payouts-by-hand-api";
import { payoutRefusalWords, previewName } from "./payouts-by-hand-words";
import { CheckedSteps } from "./posting-steps";
import { RecordedLines } from "./release-lines";
import { Held } from "./release-review";
import { TextField } from "./text-field";

import type { PayoutToPost } from "./payouts-by-hand-api";
import type { CheckedStep } from "./posting-steps";
import type { PostingAttempts } from "./unanswered-postings";
import type { Sending } from "./use-change";

export type PayoutFunds = readonly Omit<ShownFund, "restrictionClass">[];

type SettledStep = Pick<
  ReviewedPayout,
  "factId" | "event" | "amount" | "happenedOn" | "byHand"
>;

export type BookedStep = Pick<EntryDetail, "entryId"> & {
  factId: string;
  name: string;
};

interface Asked {
  payout: AskedPayout;
  reason: string;
}

interface Part {
  fundId: string;
  name: string;
  known: number | null;
  amount: string;
}

interface Writing {
  legalEntityId: string;
  heading: RefObject<HTMLHeadingElement | null>;
  unanswered: PostingAttempts<PayoutToPost>;
  onPosted: (
    answer: Awaited<ReturnType<typeof postPayout>>,
  ) => void | Promise<void>;
  onCancel: () => void;
}

const HIDDEN_FUND = "A missionary’s fund";

const NOT_AN_AMOUNT =
  "Enter an amount in dollars and cents, or leave it empty.";

const REASON_NOTE = `Your team and your accountant will see this. ${PRIVACY_NOTE}`;

const knownPart = ({ fundId, fundName, amount }: PayoutShare): Part => ({
  fundId,
  name: fundName ?? HIDDEN_FUND,
  known: amount,
  amount: plainAmount(amount),
});

const partCents = ({ amount }: Part) =>
  amount.trim() === "" ? 0 : signedCentsOf(amount);

function PartsForm({
  id,
  step: { factId, event, amount, happenedOn, byHand },
  funds,
  sending,
  onCancel,
  children,
}: {
  id: string;
  step: SettledStep;
  funds: PayoutFunds;
  sending: Sending<Asked>;
  onCancel: () => void;
  children?: ReactNode;
}) {
  const dayName = useDayName();

  const [parts, setParts] = useState(() =>
    (byHand?.known ?? []).map(knownPart),
  );

  const totalId = `${id}-total`;
  const fieldOf = ({ fundId }: Part) => `${id}-${fundId}`;
  const read = parts.map((part) => ({ part, cents: partCents(part) }));
  const unreadable = read.some(({ cents }) => cents === null);
  const total = read.reduce((sum, { cents }) => sum + (cents ?? 0), 0);
  const difference = amount - total;
  const taken = new Set(parts.map(({ fundId }) => fundId));

  const others = funds.flatMap(({ fundId, name, isActive }) =>
    taken.has(fundId)
      ? []
      : [{ value: fundId, label: isActive ? name : `${name} (closed)` }],
  );

  const matched =
    difference === 0
      ? `These parts add up to the whole payout, ${inDollars(amount)}.`
      : `These parts add up to ${inDollars(total)}, and the payout is ${inDollars(amount)}. The difference is ${inDollars(difference)}.`;

  const says = unreadable
    ? "Fix the amount Asym can’t read to see the total."
    : matched;

  const add = (chosen: string) => {
    const fund = funds.find(({ fundId }) => fundId === chosen);

    if (fund) {
      setParts([
        ...parts,
        {
          fundId: fund.fundId,
          name: fund.name,
          known: null,
          amount: unreadable || difference === 0 ? "" : plainAmount(difference),
        },
      ]);
      focusField(`${id}-${fund.fundId}`);
    }
  };

  return (
    <ChangeForm<Asked>
      id={id}
      title={`Whose money is this? ${payoutName({ event, amount })}, ${dayName(happenedOn)}, ${inDollars(amount)}`}
      description="Give each fund its part of this payout. Asym filled in what it knows. The amount and the day stay what your payment processor says."
      reasonLabel="How do you know whose money it is?"
      reasonDescription={REASON_NOTE}
      submitLabel="Check payout"
      pendingLabel="Checking…"
      sending={sending}
      problems={[
        ...read.map(({ part, cents }) => ({
          id: fieldOf(part),
          message:
            cents === null ? `${part.name}: ${NOT_AN_AMOUNT}` : undefined,
        })),
        {
          id: totalId,
          message:
            difference === 0
              ? undefined
              : `Divide the whole payout. The difference is ${inDollars(difference)}.`,
        },
      ]}
      changeOf={(reason) => ({
        payout: {
          factId,
          treatment: null,
          shares: read.flatMap(({ part: { fundId }, cents }) =>
            cents === null || cents === 0 ? [] : [{ fundId, amount: cents }],
          ),
        },
        reason: oneLine(reason),
      })}
      onCancel={onCancel}
      renderFields={(problemOf) => (
        <>
          <div className="grid items-start gap-3 sm:grid-cols-2">
            {parts.map((part, place) => (
              <TextField
                key={part.fundId}
                id={fieldOf(part)}
                label={part.name}
                description={
                  part.known === null
                    ? undefined
                    : `Asym knows of ${inDollars(part.known)}.`
                }
                value={part.amount}
                onChange={(next) =>
                  setParts(
                    parts.map((one) =>
                      one.fundId === part.fundId
                        ? { ...one, amount: next }
                        : one,
                    ),
                  )
                }
                problem={problemOf(fieldOf(part))}
                autoFocus={place === 0}
              />
            ))}
            {others.length > 0 ? (
              <ChoiceField
                id={`${id}-add`}
                label={parts.length > 0 ? "Add another fund" : "Add a fund"}
                placeholder="Choose a fund"
                choices={others}
                value=""
                onChange={add}
                autoFocus={parts.length === 0}
              />
            ) : null}
          </div>
          <p
            id={totalId}
            tabIndex={-1}
            aria-live="polite"
            className="rounded-sm text-sm tabular-nums outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            {says}
          </p>
        </>
      )}
    >
      {children}
    </ChangeForm>
  );
}

function CheckedPayout({
  asked,
  requested,
  preview: { mayChoose, refusals, payout, decision, blocks, recorded },
  busy,
  stale,
  checkAgain,
}: CheckedStep<Asked, PayoutPreview>) {
  const { accountingDate, amount } = payout;

  const showDecision =
    decision !== null && refusals.length === 0 && blocks.length === 0;

  const confirmed =
    decision !== null &&
    decision.treatment !== null &&
    decision.treatment === asked.payout.treatment &&
    decision.treatments.includes(decision.treatment)
      ? decision.treatment
      : null;

  const chosen = stale
    ? (decision?.treatments.find((one) => one === requested.payout.treatment) ??
      null)
    : confirmed;

  const asks =
    showDecision &&
    mayChoose &&
    decision.treatments.length > 0 &&
    (decision.state === "choose" || confirmed !== null || chosen !== null);

  const choosing =
    !stale && showDecision && decision.state !== "ready"
      ? decisionInWords(decision, mayChoose, LATE_PAYOUT_WORDS, PAYOUTS)
      : null;

  return (
    <>
      <Held blocks={blocks} blocked={PAYOUT_RELEASE_BLOCKED} />
      <div className="flex flex-col gap-0.5 text-sm">
        <p className="font-medium">
          {previewName(payout)}, {inDollars(amount)}
        </p>
        <p className="wrap-anywhere text-muted-foreground">
          Why: {asked.reason}
        </p>
        {stale || accountingDate === null ? null : (
          <p>
            It goes into your books on <Day on={accountingDate} />.
          </p>
        )}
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
          onChoose={(next) =>
            checkAgain({
              ...asked,
              payout: { ...asked.payout, treatment: next },
            })
          }
        />
      ) : null}
      {!stale && recorded.length > 0 ? (
        <RecordedLines
          lines={recorded}
          gifts={[]}
          currency="usd"
          wordsOf={payoutLineInWords}
        />
      ) : null}
    </>
  );
}

function PayoutSteps({
  legalEntityId,
  nameOf,
  ...steps
}: Writing & {
  nameOf: (fundId: string | null) => string | undefined;
  changesAt: string;
  words: { checked: string; notChecked: string; post: string };
  titles: { refused: string; lost: string; saved: string };
  renderForm: (sending: Sending<Asked>, problem: ReactNode) => ReactNode;
}) {
  const dayName = useDayName();
  const { titles, ...others } = steps;

  return (
    <CheckedSteps
      {...others}
      check={({ payout }: Asked) => checkPayout({ legalEntityId, payout })}
      bodyOf={({ payout, reason }, previewSha256): PayoutToPost => ({
        legalEntityId,
        payout,
        reason,
        previewSha256,
      })}
      rules={{
        send: (body, commandId) =>
          postPayout(steps.unanswered.pending(body) ?? body, commandId),
        titles,
      }}
      refusalsOf={(preview) =>
        preview.refusals.map((refusal) => ({
          key: `${refusal.reason}-${refusal.fundId}`,
          words: payoutRefusalWords(
            refusal,
            nameOf,
            dayName,
            preview.payout.event === "payout_taken_back",
          ),
        }))
      }
      renderChecked={(step) => <CheckedPayout {...step} />}
    />
  );
}

export function PayoutSettling({
  step,
  funds,
  ...writing
}: Writing & { step: SettledStep; funds: PayoutFunds }) {
  const id = useId();
  const [first] = step.byHand?.known ?? [];

  return (
    <PayoutSteps
      {...writing}
      nameOf={(fundId) => funds.find((fund) => fund.fundId === fundId)?.name}
      changesAt={first ? `${id}-${first.fundId}` : ""}
      words={{
        checked: "Check this payout",
        notChecked: "The payout wasn’t checked",
        post: "Post this payout",
      }}
      titles={{
        refused: "The payout wasn’t posted",
        lost: "The payout isn’t confirmed",
        saved: "The payout was posted",
      }}
      renderForm={(sending, problem) => (
        <PartsForm
          id={id}
          step={step}
          funds={funds}
          sending={sending}
          onCancel={writing.onCancel}
        >
          {problem}
        </PartsForm>
      )}
    />
  );
}

export function PayoutTakingBack({
  step: { factId, name },
  ...writing
}: Writing & { step: BookedStep }) {
  const id = useId();

  return (
    <PayoutSteps
      {...writing}
      nameOf={() => undefined}
      changesAt={`${id}-reason`}
      words={{
        checked: "Check what this takes back",
        notChecked: "This wasn’t checked",
        post: "Take it back",
      }}
      titles={{
        refused: "Nothing was taken back",
        lost: "Taking it back isn’t confirmed",
        saved: "The payout step was taken back",
      }}
      renderForm={(sending, problem) => (
        <ChangeForm<Asked>
          id={id}
          title={`Take back: ${name}`}
          description="Asym posts the same entry the other way round. After that the step waits again under “Payouts to your bank”."
          reasonLabel="Why do you take it back?"
          reasonDescription={REASON_NOTE}
          submitLabel="Check"
          pendingLabel="Checking…"
          sending={sending}
          problems={[]}
          changeOf={(reason) => ({
            payout: { factId, treatment: null, takeBack: true },
            reason: oneLine(reason),
          })}
          onCancel={writing.onCancel}
        >
          {problem}
        </ChangeForm>
      )}
    />
  );
}
