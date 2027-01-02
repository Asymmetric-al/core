"use client";

import type { AccountingEntries } from "@asym/api/admin/accounting/entries-answer";
import { donorRestrictionSchema } from "@asym/api/admin/accounting/entries-answer";
import type {
  JournalAnswer,
  JournalLine,
} from "@asym/api/admin/accounting/journal-answer";
import { useId } from "react";
import { inDollars } from "./amounts";
import { ChoiceField } from "./choice-field";
import { RESTRICTION_WORDS } from "./entries-words";
import type { JournalSelection } from "./journal-file";
import { RESTRICTION_BY_HAND, RestrictionField } from "./restriction-field";

export function JournalMatches({
  legalEntityId,
  fundId,
  line,
  role,
  change,
  payments,
  answered,
  ask,
}: {
  legalEntityId: string;
  fundId: string;
  line: JournalLine;
  role: AccountingEntries["rolesByHand"][number];
  change: (selection: JournalSelection, label?: string) => void;
  payments: Extract<JournalAnswer, { outcome: "payments" }>["payments"];
  answered: boolean;
  ask: boolean;
}) {
  const id = useId();
  const amount = inDollars(Math.abs(line.cents));

  if (role.accountRole === "bank" && line.cents < 0) {
    if (!payments.length) {
      return null;
    }

    const choices = payments.map(({ id: payment, reference }) => ({
      value: payment,
      label: reference ?? `Payment of ${amount}`,
    }));

    return (
      <div>
        {payments.map((p) =>
          p.entryId ? (
            <p key={p.id}>
              {p.reference ?? amount} ·{" "}
              {p.possible
                ? "This payment may already be booked"
                : "Already booked"}{" "}
              in entry {p.entryReference ?? p.entryId}.
            </p>
          ) : null,
        )}
        {ask ? (
          <ChoiceField
            id={id}
            label={`Payment for row ${line.row}`}
            description={`Is this bank payment of ${amount} a recorded reimbursement?`}
            placeholder="Choose a payment"
            choices={[...choices, { value: "none", label: "Another payment" }]}
            value={line.factId ?? (answered ? "none" : "")}
            onChange={(value) =>
              change(
                value === "none" ? {} : { fact: "payment", factId: value },
                choices.find((one) => one.value === value)?.label,
              )
            }
          />
        ) : null}
      </div>
    );
  }

  if (role.donorRestrictions.length < 2) {
    return null;
  }

  return (
    <fieldset className="grid gap-2">
      <legend className="mb-2">
        Row {line.row} · {line.account} · {amount}
      </legend>
      <ChoiceField
        id={id}
        label="Did donors restrict it?"
        placeholder="Choose an answer"
        choices={role.donorRestrictions.map((value) => ({
          value,
          label: RESTRICTION_WORDS[value] ?? "",
        }))}
        value={line.restriction ?? ""}
        onChange={(value) =>
          change({
            restriction: donorRestrictionSchema.parse(value),
            restrictionKey: undefined,
          })
        }
      />
      {line.restriction === "with_donor_restrictions" ? (
        <RestrictionField
          id={`${id}-key`}
          legalEntityId={legalEntityId}
          fundId={fundId}
          takesOut={line.cents > 0}
          description={RESTRICTION_BY_HAND}
          value={line.restrictionKey ?? ""}
          problem={undefined}
          onChange={(restrictionKey, _, label) =>
            change(
              { restriction: "with_donor_restrictions", restrictionKey },
              label,
            )
          }
        />
      ) : null}
    </fieldset>
  );
}
