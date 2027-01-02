"use client";

import { RECONCILIATION_REFUSED } from "@asym/api/admin/accounting/reconciliation-answer";
import type {
  ReconcilableAccount,
  Reconciliations,
} from "@asym/api/admin/accounting/reconciliation-answer";
import {
  TenantLink as Link,
  useTenantRouter,
} from "@asym/auth/tenant-navigation";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button, ButtonLink } from "@asym/ui/components/shadcn/button";
import { useId, useRef, useState } from "react";
import type { ReactNode } from "react";

import { inDollars } from "../amounts";
import { ChangeForm } from "../change-form";
import { ChoiceField } from "../choice-field";
import { Day, useDayName } from "../moment";
import { reconciliationHref } from "./reconciliation-address";
import {
  NOT_BANK_MATCH,
  STATE_WORDS,
  twoPeopleAbove,
} from "./reconciliation-words";
import { StatementForm } from "./statement-form";
import type { Opening } from "./statement-form";
import { useReconciliationChange } from "./use-reconciliation";

import type { ReconciliationAsked } from "./reconciliation-api";
import type { Sending } from "../use-change";

type Task = { kind: "link" } | { kind: "statement"; opening: Opening | null };

const NONE = "none";

const isDropped = ({ state }: { state: keyof typeof STATE_WORDS }) =>
  state === "dropped";

const bankName = ({ label, last4 }: ReconcilableAccount) =>
  last4 === null ? label : `${label} (ends in ${last4})`;

const ledgerName = ({
  number,
  name,
  isRetired,
}: Reconciliations["ledgerAccounts"][number]) =>
  [number, name, isRetired ? "(retired)" : null].filter(Boolean).join(" ");

function LinkForm({
  all,
  account,
  overtaken,
  sending,
  onCancel,
  children,
}: {
  all: Reconciliations;
  account: ReconcilableAccount;
  overtaken: boolean;
  sending: Sending<ReconciliationAsked>;
  onCancel: () => void;
  children?: ReactNode;
}) {
  const id = useId();
  const [opened] = useState(account);
  const [chosen, setChosen] = useState(account.accountId ?? "");

  const nowLedger = all.ledgerAccounts.find(
    ({ accountId }) => accountId === account.accountId,
  );

  const taken = new Set(
    all.bankAccounts
      .filter((one) => one.bankAccountId !== account.bankAccountId)
      .map(({ accountId }) => accountId),
  );

  const choices = all.ledgerAccounts
    .filter(
      ({ accountId, isRetired, hasLines }) =>
        accountId === chosen ||
        accountId === account.accountId ||
        ((!isRetired || hasLines === true) && !taken.has(accountId)),
    )
    .map((ledger) => ({ value: ledger.accountId, label: ledgerName(ledger) }));

  const chosenProblem = {
    id: `${id}-account`,
    message: chosen ? undefined : "Choose an account of your books.",
  };

  return (
    <ChangeForm<ReconciliationAsked>
      id={id}
      title="Its account in your books"
      reasonLabel="How do you know it’s this one?"
      reasonDescription="For example: “The bank’s name and the last four digits are the same.” Your team and your accountant will see this."
      submitLabel="Save account"
      sending={sending}
      problems={[chosenProblem]}
      changeOf={(reason) => ({
        kind: "link",
        body: {
          legalEntityId: all.legalEntityId,
          bankAccountId: account.bankAccountId,
          accountId: chosen === NONE ? null : chosen,
          reason,
          expectedRevision: (overtaken ? account : opened).linkRevision,
        },
      })}
      onCancel={onCancel}
      renderFields={(problemOf) => (
        <ChoiceField
          id={chosenProblem.id}
          label="Account of your books"
          placeholder="Choose an account"
          required
          description={
            choices.length === 0
              ? "Every bank account of your books is taken. Add one under Accounts on the Accounting page."
              : "You can change this until a reconciliation is finished. Work that isn’t finished is dropped when you change it."
          }
          choices={
            opened.accountId === null && account.accountId === null
              ? choices
              : [...choices, { value: NONE, label: "None yet" }]
          }
          value={chosen}
          onChange={setChosen}
          problem={problemOf(chosenProblem.id)}
          autoFocus
        />
      )}
    >
      {children}
      {overtaken ? (
        <p className="text-sm font-medium wrap-anywhere">
          {nowLedger
            ? `It’s now ${ledgerName(nowLedger)}.`
            : "It has no account of your books now."}
        </p>
      ) : null}
    </ChangeForm>
  );
}

function PastReconciliations({
  account,
  headingId,
}: {
  account: ReconcilableAccount;
  headingId: string;
}) {
  const dayName = useDayName();

  const standingOf = ({
    state,
    evidenceChanged,
    evidenceAccepted,
    earlierChangedTo,
  }: (typeof account.reconciliations)[number]) => {
    if (evidenceChanged && evidenceAccepted === undefined) {
      return "The bank evidence changed. This record doesn’t say whether anyone accepted the change.";
    }

    if (evidenceChanged && evidenceAccepted) {
      return "The bank evidence changed, and it was accepted";
    }

    if (evidenceChanged) {
      return "The bank evidence changed";
    }

    if (state === "dropped") {
      return "Doesn’t count: its account in your books was changed";
    }

    if (earlierChangedTo === null) {
      return null;
    }

    return state === "working"
      ? "First put an earlier one right"
      : "Doesn’t count: an earlier one changed";
  };

  const newest = [...account.reconciliations].sort(
    (one, other) =>
      Number(isDropped(one)) - Number(isDropped(other)) ||
      other.number - one.number,
  );

  return (
    <ul
      aria-labelledby={headingId}
      className="flex flex-col divide-y divide-border"
    >
      {newest.map((one) => (
        <li
          key={one.reconciliationId}
          className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3 text-sm"
        >
          <div className="flex min-w-0 flex-1 basis-40 flex-wrap items-center gap-2">
            <span className="font-medium">
              To <Day on={one.endDate} />
            </span>
            <Badge variant={one.state === "finished" ? "secondary" : "outline"}>
              {STATE_WORDS[one.state]}
            </Badge>
            {standingOf(one) ? (
              <span className="basis-full font-medium">{standingOf(one)}</span>
            ) : null}
          </div>
          <span className="tabular-nums">{inDollars(one.closingCents)}</span>
          <ButtonLink
            variant="outline"
            size="sm"
            aria-label={`${one.state === "working" ? "Go on with" : "Open"} the reconciliation to ${dayName(one.endDate)}`}
            render={
              <Link
                href={reconciliationHref({
                  reconciliation: one.reconciliationId,
                })}
              />
            }
          >
            {one.state === "working" ? "Go on" : "Open"}
          </ButtonLink>
        </li>
      ))}
    </ul>
  );
}

function AccountSection({
  all,
  account,
}: {
  all: Reconciliations;
  account: ReconcilableAccount;
}) {
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const router = useTenantRouter();
  const [task, setTask] = useState<Task | null>(null);

  const change = useReconciliationChange(null, heading, (done) => {
    setTask(null);

    if (done.reconciliationId !== null) {
      router.push(
        reconciliationHref({ reconciliation: done.reconciliationId }),
      );
    }
  });

  const ledger = all.ledgerAccounts.find(
    ({ accountId }) => accountId === account.accountId,
  );

  const last = account.reconciliations
    .filter((one) => !isDropped(one))
    .sort((one, other) => one.number - other.number)
    .at(-1);

  const finished = account.reconciliations.some(
    ({ state }) => state === "finished",
  );

  const inDollarsOnly = account.currency.toLowerCase() === "usd";

  const start = (next: Task) => {
    change.reset();
    setTask(next);
  };

  const shared = {
    sending: change.sending,
    children: change.problem,
    onCancel: () => {
      change.reset();
      setTask(null);
      heading.current?.focus();
    },
  };

  const hasBegun = last?.state === "working";
  const mayBegin = ledger !== undefined && !hasBegun;

  const closedWords = () => {
    if (change.sending.pending) {
      return null;
    }

    if (!ledger) {
      return "This bank account has no account of your books any more. Choose one first.";
    }

    return hasBegun
      ? "The next reconciliation of this account has begun. Find it in the list below."
      : null;
  };

  const opening =
    ledger && last === undefined
      ? {
          fromNothing: !all.hasOpening,
          openingDate: all.openingDate,
          bookCents: ledger.openingBookCents,
          items: [],
        }
      : null;

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2
          id={headingId}
          ref={heading}
          tabIndex={-1}
          className="text-lg font-semibold tracking-tight wrap-anywhere outline-none"
        >
          {bankName(account)}
        </h2>
        {inDollarsOnly ? (
          <p className="text-sm wrap-anywhere text-muted-foreground">
            {ledger
              ? `In your books: ${ledgerName(ledger)}`
              : "Say first which account of your books this bank account is."}
          </p>
        ) : (
          <p className="text-sm text-muted-foreground">
            {RECONCILIATION_REFUSED.currency_not_supported}
          </p>
        )}
      </div>
      {change.done}
      {task?.kind === "link" ? (
        <LinkForm
          all={all}
          account={account}
          overtaken={change.overtaken}
          {...shared}
        />
      ) : null}
      {task?.kind === "statement" ? (
        <StatementForm
          {...shared}
          legalEntityId={all.legalEntityId}
          bankAccountId={account.bankAccountId}
          today={all.today}
          after={last?.endDate ?? null}
          opening={task.opening}
          existing={null}
          closedWords={closedWords()}
        />
      ) : null}
      {all.mayWork && inDollarsOnly && task === null ? (
        <div className="flex flex-wrap gap-2 *:h-auto *:min-h-9 *:max-w-full *:whitespace-normal">
          {mayBegin ? (
            <Button onClick={() => start({ kind: "statement", opening })}>
              {last ? "Reconcile the next statement" : "Reconcile a statement"}
            </Button>
          ) : null}
          {finished ? null : (
            <Button variant="outline" onClick={() => start({ kind: "link" })}>
              {ledger ? "Change its account" : "Choose its account"}
            </Button>
          )}
        </div>
      ) : null}
      {account.reconciliations.length > 0 ? (
        <PastReconciliations account={account} headingId={headingId} />
      ) : null}
      {ledger && !last ? (
        <p className="text-sm text-muted-foreground">
          Nothing is reconciled yet.
        </p>
      ) : null}
    </section>
  );
}

export function Overview({ all }: { all: Reconciliations }) {
  return (
    <div className="flex flex-col gap-8">
      <div className="flex max-w-prose flex-col gap-1 text-sm text-muted-foreground">
        <p>{NOT_BANK_MATCH}</p>
        {all.mayWork ? null : (
          <p>
            Finance staff and administrators of this organization can reconcile.
          </p>
        )}
        {all.twoPeople ? (
          <p>{RECONCILIATION_REFUSED.second_person_needed}</p>
        ) : null}
        {all.twoPeople || all.twoPeopleOverCents === null ? null : (
          <p>{twoPeopleAbove(all.twoPeopleOverCents)}</p>
        )}
      </div>
      {all.bankAccounts.length === 0 ? (
        <p className="text-sm">
          There’s no bank account here yet. Add one and import its statement
          under Bank activity on the Accounting page.
        </p>
      ) : (
        all.bankAccounts.map((account) => (
          <AccountSection
            key={account.bankAccountId}
            all={all}
            account={account}
          />
        ))
      )}
    </div>
  );
}
