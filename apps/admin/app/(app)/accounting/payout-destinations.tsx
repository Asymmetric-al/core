"use client";

import type {
  DestinationBank,
  DestinationProblem,
  PayoutDestination,
  PayoutDestinations as Found,
} from "@asym/api/admin/accounting/payout-destinations-answer";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import { useId, useRef, useState } from "react";
import type { ReactNode } from "react";

import { ChangeForm } from "./change-form";
import { ChoiceField } from "./choice-field";
import { Day } from "./moment";
import {
  DESTINATIONS_TITLE,
  bankName,
  payoutsCounted,
} from "./payout-release-words";
import { ReadingFailed } from "./reading-failed";
import { amountInWords } from "./settlements/payout-words";
import {
  sameDestination,
  useDestinationChange,
  usePayoutDestinations,
} from "./use-payout-destinations";

import type { DestinationAsked } from "./payout-destinations-api";
import type { Sending } from "./use-change";

const NONE = "none";

const PROBLEMS: Record<DestinationProblem, string> = {
  destination_not_linked:
    "Say which of your bank accounts this is. Until then, payouts that arrive there wait.",
  bank_not_in_books:
    "This bank account has no account in your books yet, so payouts that arrive there wait. Choose one under “Bank reconciliation”.",
  bank_account_retired:
    "Its account in your books is retired, so payouts that arrive there wait. Choose another one under “Bank reconciliation”.",
};

function DestinationForm({
  destination,
  banks,
  legalEntityId,
  sending,
  onCancel,
  children,
}: {
  destination: PayoutDestination;
  banks: readonly DestinationBank[];
  legalEntityId: string;
  sending: Sending<DestinationAsked>;
  onCancel: () => void;
  children?: ReactNode;
}) {
  const id = useId();
  const { settlementAccountId, destinationId, revision } = destination;
  const [chosen, setChosen] = useState(destination.bankAccountId ?? "");

  const choices = banks
    .filter(({ currency }) => currency.toLowerCase() === "usd")
    .map((bank) => ({ value: bank.bankAccountId, label: bankName(bank) }));

  const problem = {
    id: `${id}-bank`,
    message: chosen ? undefined : "Choose a bank account.",
  };

  return (
    <ChangeForm<DestinationAsked>
      id={id}
      title="Bank account these payouts go to"
      reasonLabel="How do you know it’s this one?"
      reasonDescription="For example: “The last four digits at the payment processor are the same.” Your team and your accountant will see this."
      submitLabel="Save bank account"
      sending={sending}
      problems={[problem]}
      changeOf={(reason) => ({
        legalEntityId,
        settlementAccountId,
        destinationId,
        bankAccountId: chosen === NONE ? null : chosen,
        reason,
        expectedRevision: revision,
      })}
      onCancel={onCancel}
      renderFields={(problemOf) => (
        <ChoiceField
          id={problem.id}
          label="Your bank account"
          placeholder="Choose a bank account"
          description={
            choices.length === 0
              ? "There’s no bank account in US dollars here yet. Add one under “Bank activity” first."
              : "A change counts for payouts you haven’t released yet."
          }
          choices={
            destination.bankAccountId === null
              ? choices
              : [...choices, { value: NONE, label: "Not known anymore" }]
          }
          value={chosen}
          onChange={setChosen}
          problem={problemOf(problem.id)}
          autoFocus
        />
      )}
    >
      {children}
    </ChangeForm>
  );
}

function Destination({
  destination,
  bank,
  children,
}: {
  destination: PayoutDestination;
  bank: DestinationBank | undefined;
  children: ReactNode;
}) {
  const { destinationId, lastPayout, livemode, payouts, problem } = destination;

  return (
    <li className="flex flex-col gap-2 py-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <p className="font-medium wrap-anywhere">
          {bank ? bankName(bank) : "Bank account not chosen yet"}
        </p>
        {livemode ? null : <Badge variant="outline">Test</Badge>}
      </div>
      <p className="text-muted-foreground wrap-anywhere">
        {payoutsCounted(payouts)} so far, the last one of{" "}
        {amountInWords(lastPayout.amount, lastPayout.currency)} for{" "}
        <Day on={lastPayout.arrivalDate} />. Your payment processor calls this
        account {destinationId}.
      </p>
      {problem ? <p>{PROBLEMS[problem]}</p> : null}
      {children}
    </li>
  );
}

function Destinations({ found }: { found: Found }) {
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [open, setOpen] = useState<PayoutDestination | null>(null);
  const change = useDestinationChange(found, heading, () => setOpen(null));
  const { bankAccounts, destinations, legalEntityId, mayChange } = found;

  if (destinations.length === 0) {
    return null;
  }

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h3
        id={headingId}
        ref={heading}
        tabIndex={-1}
        className="text-base font-medium outline-none"
      >
        {DESTINATIONS_TITLE}
      </h3>
      {change.saved}
      {open === null ? change.problem : null}
      <ul
        aria-labelledby={headingId}
        className="flex flex-col divide-y divide-border"
      >
        {destinations.map((destination) => {
          const bank = bankAccounts.find(
            ({ bankAccountId }) => bankAccountId === destination.bankAccountId,
          );

          const words = bank ? "Change bank account" : "Choose bank account";

          return (
            <Destination
              key={`${destination.settlementAccountId}-${destination.destinationId}`}
              destination={destination}
              bank={bank}
            >
              {open !== null && sameDestination(open, destination) ? (
                <DestinationForm
                  key={destination.revision}
                  destination={destination}
                  banks={bankAccounts}
                  legalEntityId={legalEntityId}
                  sending={change.sending}
                  onCancel={() => {
                    change.reset();
                    setOpen(null);
                    heading.current?.focus();
                  }}
                >
                  {change.problem}
                </DestinationForm>
              ) : null}
              {mayChange && open === null ? (
                <Button
                  variant="outline"
                  size="sm"
                  className="self-start"
                  aria-label={`${words}: ${destination.destinationId}`}
                  onClick={() => {
                    change.reset();
                    setOpen(destination);
                  }}
                >
                  {words}
                </Button>
              ) : null}
            </Destination>
          );
        })}
      </ul>
      {mayChange ? null : (
        <p className="text-sm text-muted-foreground">
          Finance staff and administrators of this organization can choose the
          bank account.
        </p>
      )}
    </section>
  );
}

export function PayoutDestinations({
  legalEntityId,
}: {
  legalEntityId: string;
}) {
  const { found, failed, retry } = usePayoutDestinations(legalEntityId);

  return (
    <>
      {failed ? (
        <ReadingFailed
          title={
            found
              ? "These bank accounts may be old"
              : "The bank accounts of your payouts couldn’t load"
          }
          old={found !== null}
          onRetry={retry}
        />
      ) : null}
      {found ? <Destinations found={found} /> : null}
    </>
  );
}
