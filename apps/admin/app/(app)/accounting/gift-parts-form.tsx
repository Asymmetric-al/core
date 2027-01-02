"use client";

import type { AccountingChart } from "@asym/api/admin/accounting/chart-answer";
import { ENTRY_REFUSED } from "@asym/api/admin/accounting/entries-answer";
import { NAMED_PART_LIMIT } from "@asym/api/admin/accounting/named-entries-answer";
import type {
  AskedNamedEntry,
  GiftPart,
} from "@asym/api/admin/accounting/named-entries-answer";
import { Button } from "@asym/ui/components/shadcn/button";
import { useState } from "react";
import type { ReactNode } from "react";

import { centsOf, inDollars } from "./amounts";
import { focusField } from "./books-form";
import { ChangeForm } from "./change-form";
import { ChoiceField } from "./choice-field";
import { useDayName } from "./moment";
import {
  ACT_WORDS,
  NAMES_NOTE,
  partKey,
  partName,
} from "./named-entries-words";
import {
  NamedPostingFields,
  accountChoices,
  amountProblem,
  onlyBankOf,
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
import type { GiftAct } from "./named-entries-words";
import type { TermsDraft } from "./terms-fields";
import type { Sending } from "./use-change";

const SHOWN_AT_ONCE = 10;

interface PartDraft {
  amount: string;
  terms: TermsDraft;
}

const NEW_PART: PartDraft = { amount: "", terms: NO_TERMS };

const isGiven = ({ amount }: PartDraft) => amount.trim() !== "";

const asksTerms = ({ act, termsKnown }: GiftPart) =>
  act === "condition_met" && !termsKnown;

function askedPart(part: GiftPart, { amount, terms }: PartDraft) {
  return {
    giftLineId: part.giftLineId,
    openingLine: part.openingLine,
    amountCents: centsOf(amount) ?? 0,
    ...(asksTerms(part)
      ? askedTerms(terms)
      : { donorRestriction: null, restrictionKey: null }),
  };
}

function partProblem({ standsCents }: GiftPart, { amount }: PartDraft) {
  return (centsOf(amount) ?? 0) > standsCents
    ? ENTRY_REFUSED.more_than_stands
    : amountProblem(amount);
}

function PartFields({
  id,
  part,
  draft,
  legalEntityId,
  problemOf,
  onAsk,
  onChange,
  onRemove,
}: {
  id: string;
  part: GiftPart;
  draft: PartDraft;
  legalEntityId: string;
  problemOf: (id: string) => string | undefined;
  onAsk: AskTerms;
  onChange: (draft: PartDraft) => void;
  onRemove: (() => void) | null;
}) {
  const dayName = useDayName();
  const name = partName(part, dayName);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <TextField
            id={id}
            label={name}
            description={`${inDollars(part.standsCents)} still waits.`}
            value={draft.amount}
            onChange={(amount) => onChange({ ...draft, amount })}
            problem={problemOf(id)}
            inputMode="decimal"
          />
        </div>
        {onRemove ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={`Remove ${name}`}
            onClick={onRemove}
          >
            Remove
          </Button>
        ) : null}
      </div>
      {asksTerms(part) && isGiven(draft) ? (
        <div
          role="group"
          aria-label={`What the donor said about ${name}`}
          className="flex flex-col gap-3"
        >
          <TermsFields
            id={id}
            legalEntityId={legalEntityId}
            fundId={part.fundId}
            fundName={part.fundName}
            draft={draft.terms}
            problemOf={problemOf}
            onAsk={onAsk}
            onChange={(terms) => onChange({ ...draft, terms })}
          />
        </div>
      ) : null}
    </div>
  );
}

export function GiftPartsForm({
  id,
  act,
  parts,
  chart,
  sending,
  onAsk,
  onCancel,
  children,
}: {
  id: string;
  act: GiftAct;
  parts: readonly GiftPart[];
  chart: AccountingChart;
  sending: Sending<AskedNamedEntry>;
  onAsk: AskTerms;
  onCancel: () => void;
  children?: ReactNode;
}) {
  const dayName = useDayName();
  const named = useNamedPosting(id, chart.today);

  const [drafts, setDrafts] = useState<ReadonlyMap<string, PartDraft>>(
    new Map(),
  );

  const [chosen, setChosen] = useState<readonly string[]>([]);
  const [account, setAccount] = useState(() => onlyBankOf(chart));
  const picks = parts.length > SHOWN_AT_ONCE;
  const { title, description, reasonLabel } = ACT_WORDS[act];

  const shown = picks
    ? chosen.flatMap((key) => parts.find((part) => partKey(part) === key) ?? [])
    : parts;

  const fields = {
    parts: `${id}-parts`,
    account: `${id}-account`,
    partOf: (part: GiftPart) => `${id}-part-${partKey(part)}`,
  };

  const draftOf = (part: GiftPart) => drafts.get(partKey(part)) ?? NEW_PART;
  const given = shown.filter((part) => isGiven(draftOf(part)));
  const [first] = shown;

  const missing =
    first && !picks
      ? {
          id: fields.partOf(first),
          message: "Enter an amount for at least one part.",
        }
      : { id: fields.parts, message: "Choose at least one gift." };

  const change = (part: GiftPart, draft: PartDraft) =>
    setDrafts((now) => new Map([...now, [partKey(part), draft]]));

  const asked = (reason: string): AskedNamedEntry => {
    const words = {
      ...named.asked(reason),
      parts: given.map((part) => askedPart(part, draftOf(part))),
    };

    return act === "condition_met"
      ? { ...words, act }
      : { ...words, act, accountId: account };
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
        ...(shown.length === 0 || (!picks && given.length === 0)
          ? [missing]
          : []),
        ...(picks ? shown : given).flatMap((part) => [
          {
            id: fields.partOf(part),
            message: partProblem(part, draftOf(part)),
          },
          ...(asksTerms(part) && isGiven(draftOf(part))
            ? termsProblems(
                fields.partOf(part),
                draftOf(part).terms,
                part.fundId,
              )
            : []),
        ]),
        {
          id: fields.account,
          message:
            act === "agent_money_passed_on" && !account
              ? "Choose the bank account it left."
              : undefined,
        },
      ]}
      changeOf={asked}
      onCancel={onCancel}
      renderFields={(problemOf) => (
        <>
          <NamedPostingFields id={id} named={named} problemOf={problemOf} />
          {act === "agent_money_passed_on" ? (
            <ChoiceField
              id={fields.account}
              label="Which bank account did it leave?"
              placeholder="Choose an account"
              choices={accountChoices(chart, ["bank"])}
              value={account}
              onChange={setAccount}
              problem={problemOf(fields.account)}
            />
          ) : null}
          <div
            role="group"
            aria-label={
              act === "condition_met"
                ? "How much of the condition was met"
                : "How much was passed on"
            }
            className="flex flex-col gap-4"
          >
            {shown.map((part) => (
              <PartFields
                key={partKey(part)}
                id={fields.partOf(part)}
                part={part}
                draft={draftOf(part)}
                legalEntityId={chart.legalEntityId}
                problemOf={problemOf}
                onAsk={onAsk}
                onChange={(draft) => change(part, draft)}
                onRemove={
                  picks
                    ? () => {
                        setChosen((now) =>
                          now.filter((key) => key !== partKey(part)),
                        );
                        focusField(fields.parts);
                      }
                    : null
                }
              />
            ))}
            {picks && chosen.length < NAMED_PART_LIMIT ? (
              <ChoiceField
                id={fields.parts}
                label={chosen.length === 0 ? "Add a gift" : "Add another gift"}
                placeholder="Choose a gift"
                choices={parts.flatMap((part) =>
                  chosen.includes(partKey(part))
                    ? []
                    : [
                        {
                          value: partKey(part),
                          label: `${partName(part, dayName)} · ${inDollars(part.standsCents)}`,
                        },
                      ],
                )}
                value=""
                onChange={(key) => {
                  if (key) {
                    setChosen((now) => [...now, key]);
                  }
                }}
                problem={problemOf(fields.parts)}
              />
            ) : null}
          </div>
        </>
      )}
    >
      {children}
    </ChangeForm>
  );
}
