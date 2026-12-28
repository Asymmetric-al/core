"use client";

import type {
  BankEvidence,
  BankObservation,
  BankStatement,
} from "@asym/api/admin/accounting/bank-answer";
import { FILES_CLOSED } from "@asym/api/files/uploads-closed";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import { AlertCircle, CircleCheck } from "lucide-react";
import { useId, useRef, useState } from "react";

import {
  AccountForm,
  ConfirmForm,
  WithdrawConfirmationForm,
  WithdrawStatementForm,
} from "./bank-forms";
import { StatementImport } from "./bank-import";
import { BankRowLine } from "./bank-rows";
import { Statements } from "./bank-statements";
import {
  DIRECTIONS,
  SOURCES,
  STANDINGS,
  accountName,
  bankAmount,
  changedWords,
} from "./bank-words";
import { TickBox } from "./books-form";
import { ChoiceField } from "./choice-field";
import { Moment, useDayName } from "./moment";
import { useBank, useBankChange } from "./use-bank";
import { LoadingChoice, ReadingStatus } from "./use-entries";

import type { BankChanged, BankFilters } from "./bank-api";

type Task =
  | { at: "account" }
  | { at: "import"; replaces: BankStatement | null }
  | { at: "confirm"; replaces: BankObservation | null }
  | { at: "withdraw_statement"; statement: BankStatement }
  | { at: "withdraw_confirmation"; observation: BankObservation };

const TITLES = {
  loading: "Loading your bank activity",
  failed: "Bank activity didn’t load",
  old: "This list may be old",
};

const ALL = "all";

function Filters({
  evidence: { accounts, statements },
  filters,
  onChange,
}: {
  evidence: BankEvidence;
  filters: BankFilters;
  onChange: (filters: BankFilters) => void;
}) {
  const id = useId();
  const dayName = useDayName();

  const inAccount = statements.filter(
    ({ bankAccountId }) =>
      filters.bankAccountId === undefined ||
      filters.bankAccountId === bankAccountId,
  );

  return (
    <div
      role="group"
      aria-label="Which rows to show"
      className="flex flex-col gap-3"
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <ChoiceField
          id={`${id}-account`}
          label="Bank account"
          choices={[
            { value: ALL, label: "All bank accounts" },
            ...accounts.map((account) => ({
              value: account.bankAccountId,
              label: accountName(account),
            })),
          ]}
          value={filters.bankAccountId ?? ALL}
          onChange={(value) => {
            const { bankAccountId: _, statementId: __, ...rest } = filters;
            onChange(value === ALL ? rest : { ...rest, bankAccountId: value });
          }}
        />
        <ChoiceField
          id={`${id}-statement`}
          label="Statement"
          choices={[
            { value: ALL, label: "All statements" },
            ...inAccount.map(({ statementId, firstDate, lastDate }) => ({
              value: statementId,
              label: `${dayName(firstDate)} to ${dayName(lastDate)}`,
            })),
          ]}
          value={filters.statementId ?? ALL}
          onChange={(value) => {
            const { statementId: _, ...rest } = filters;
            onChange(value === ALL ? rest : { ...rest, statementId: value });
          }}
        />
      </div>
      <TickBox
        id={`${id}-earlier`}
        checked={filters.earlier === "shown"}
        onChange={(shown) => {
          const { earlier: _, ...rest } = filters;
          onChange(shown ? { ...rest, earlier: "shown" } : rest);
        }}
        problem={undefined}
      >
        Show earlier rows that were withdrawn or replaced
      </TickBox>
    </div>
  );
}

function ObservationItem({
  observation,
  evidence,
  onReplace,
  onWithdraw,
}: {
  observation: BankObservation;
  evidence: BankEvidence;
  onReplace: (() => void) | null;
  onWithdraw: (() => void) | null;
}) {
  const dayName = useDayName();
  const { standing, sourceLane, statementId, rowNumber } = observation;

  const name = `the confirmation of ${dayName(observation.bankDate)}, ${DIRECTIONS[observation.direction].toLowerCase()} ${bankAmount(observation.amountMinor, observation.currency)}`;

  const account = evidence.accounts.find(
    ({ bankAccountId }) => bankAccountId === observation.bankAccountId,
  );

  const statement = evidence.statements.find(
    (one) => one.statementId === statementId,
  );

  const from = [
    account ? accountName(account) : null,
    statement
      ? `Statement of ${dayName(statement.firstDate)} to ${dayName(statement.lastDate)}, row ${rowNumber}`
      : null,
  ].filter((part) => part !== null);

  return (
    <li className="flex flex-col gap-1 py-3 text-sm">
      <BankRowLine row={observation} currency={observation.currency}>
        <Badge
          variant={sourceLane === "staff_confirmed" ? "secondary" : "outline"}
        >
          {SOURCES[sourceLane]}
        </Badge>
        {standing === "current" ? null : (
          <Badge variant="secondary">{STANDINGS[standing]}</Badge>
        )}
      </BankRowLine>
      {observation.explanation ? (
        <p className="wrap-anywhere">
          How it is known: {observation.explanation}
        </p>
      ) : null}
      <div className="flex flex-col gap-0.5 text-muted-foreground">
        <p className="wrap-anywhere">{from.join(" · ")}</p>
        {sourceLane === "staff_confirmed" ? (
          <p className="wrap-anywhere">
            Confirmed <Moment at={observation.recordedAt} />
            {observation.recordedByName
              ? ` by ${observation.recordedByName}`
              : null}
          </p>
        ) : null}
        {standing === "current" && observation.bookingStatus === "pending" ? (
          <p>Still pending, so it can’t confirm a match.</p>
        ) : null}
        {observation.withdrawalReason ? (
          <p className="wrap-anywhere">
            Why it was withdrawn: {observation.withdrawalReason}
          </p>
        ) : null}
      </div>
      {onReplace && onWithdraw ? (
        <div className="flex flex-wrap gap-2 pt-1">
          <Button
            variant="outline"
            size="sm"
            aria-label={`Replace ${name}`}
            onClick={onReplace}
          >
            Replace
          </Button>
          <Button
            variant="outline"
            size="sm"
            aria-label={`Withdraw ${name}`}
            onClick={onWithdraw}
          >
            Withdraw
          </Button>
        </div>
      ) : null}
    </li>
  );
}

function Changed({
  changed,
  filesCanBeAdded,
}: {
  changed: BankChanged;
  filesCanBeAdded: boolean;
}) {
  const { title, details } = changedWords(changed, filesCanBeAdded);

  return (
    <Alert role="status">
      <CircleCheck aria-hidden="true" />
      <AlertTitle>{title}</AlertTitle>
      {details.length > 0 ? (
        <AlertDescription>{details.join(" ")}</AlertDescription>
      ) : null}
    </Alert>
  );
}

export function BankActivity({
  legalEntityId,
  canManage,
}: {
  legalEntityId: string;
  canManage: boolean;
}) {
  const headingId = useId();
  const rowsId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [task, setTask] = useState<Task | null>(null);
  const [filters, setFilters] = useState<BankFilters>({});
  const [changed, setChanged] = useState<BankChanged | null>(null);
  const reading = useBank(legalEntityId, filters);
  const { first, observations } = reading;
  const filesClosed = first?.filesCanBeAdded === false;
  const filesOpen = first?.filesCanBeAdded === true && !reading.failed;

  const change = useBankChange(heading, (done) => {
    setTask(null);
    setChanged(done);
  });

  const start = (next: Task) => {
    change.reset();
    setChanged(null);
    setTask(next);
  };

  const leave = () => {
    change.reset();
    setTask(null);
    heading.current?.focus();
  };

  const shared = {
    legalEntityId,
    sending: change.sending,
    onCancel: leave,
    children: change.problem,
  };

  const form = (evidence: BankEvidence) => {
    switch (task?.at) {
      case "account": {
        return <AccountForm {...shared} />;
      }

      case "import": {
        return (
          <StatementImport
            key={task.replaces?.statementId ?? "new"}
            legalEntityId={legalEntityId}
            accounts={evidence.accounts}
            replaces={task.replaces}
            change={change}
            onCancel={leave}
          />
        );
      }

      case "confirm": {
        return (
          <ConfirmForm
            key={task.replaces?.observationId ?? "new"}
            {...shared}
            accounts={evidence.accounts}
            today={evidence.today}
            replaces={task.replaces}
          />
        );
      }

      case "withdraw_statement": {
        return <WithdrawStatementForm {...shared} statement={task.statement} />;
      }

      case "withdraw_confirmation": {
        return (
          <WithdrawConfirmationForm
            {...shared}
            observation={task.observation}
          />
        );
      }

      case undefined: {
        return null;
      }

      default: {
        return task satisfies null | undefined;
      }
    }
  };

  const filtered = Object.keys(filters).length > 0;
  const busy = task !== null;
  const settled = !busy && !reading.failed;
  const askOlder = reading.olderFailed ? "Try again" : "Show older rows";

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2
          id={headingId}
          ref={heading}
          tabIndex={-1}
          className="text-lg font-semibold tracking-tight outline-none"
        >
          Bank activity
        </h2>
        <p className="text-sm text-muted-foreground">
          What your bank statements say, and what your team confirmed by hand.
          Nothing here changes a gift or your books.
        </p>
        {filesClosed ? (
          <p className="text-sm text-muted-foreground">{FILES_CLOSED}</p>
        ) : null}
        {canManage || !filesOpen ? null : (
          <p className="text-sm text-muted-foreground">
            Finance staff and administrators of this organization can import
            statements.
          </p>
        )}
      </div>
      <ReadingStatus
        titles={TITLES}
        shown={first !== null}
        failed={reading.failed}
        retry={reading.retry}
      />
      {changed ? (
        <Changed changed={changed} filesCanBeAdded={!filesClosed} />
      ) : null}
      {first && canManage ? form(first) : null}
      {first && canManage && !busy ? (
        <div className="flex flex-wrap gap-2">
          {first.accounts.length > 0 ? (
            <>
              {filesClosed ? null : (
                <Button
                  variant="outline"
                  onClick={() => start({ at: "import", replaces: null })}
                >
                  Import a statement
                </Button>
              )}
              <Button
                variant="outline"
                onClick={() => start({ at: "confirm", replaces: null })}
              >
                Confirm by hand
              </Button>
            </>
          ) : null}
          <Button variant="outline" onClick={() => start({ at: "account" })}>
            Add a bank account
          </Button>
        </div>
      ) : null}
      {first && first.accounts.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {canManage
            ? `Add a bank account to ${filesClosed ? "confirm by hand what it shows" : "import its statements"}.`
            : "There’s no bank account here yet."}
        </p>
      ) : null}
      {first && first.accounts.length > 0 ? (
        <>
          <Statements
            statements={first.statements}
            accounts={first.accounts}
            canManage={canManage}
            changeable={settled}
            filesCanBeAdded={first.filesCanBeAdded}
            onReplace={(statement) =>
              start({ at: "import", replaces: statement })
            }
            onWithdraw={(statement) =>
              start({ at: "withdraw_statement", statement })
            }
          />
          <section aria-labelledby={rowsId} className="flex flex-col gap-3">
            <h3 id={rowsId} className="text-sm font-medium">
              Rows
            </h3>
            <Filters evidence={first} filters={filters} onChange={setFilters} />
            {reading.changing ? <LoadingChoice title={TITLES.loading} /> : null}
            {!reading.changing && observations.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {filtered
                  ? "No row matches these choices."
                  : "There are no rows yet."}
              </p>
            ) : null}
            {observations.length > 0 ? (
              <ul
                aria-labelledby={rowsId}
                aria-busy={reading.changing}
                className="flex flex-col divide-y divide-border"
              >
                {observations.map((observation) => {
                  const offered =
                    canManage &&
                    settled &&
                    observation.standing === "current" &&
                    observation.sourceLane === "staff_confirmed";

                  return (
                    <ObservationItem
                      key={observation.observationId}
                      observation={observation}
                      evidence={first}
                      onReplace={
                        offered
                          ? () =>
                              start({ at: "confirm", replaces: observation })
                          : null
                      }
                      onWithdraw={
                        offered
                          ? () =>
                              start({
                                at: "withdraw_confirmation",
                                observation,
                              })
                          : null
                      }
                    />
                  );
                })}
              </ul>
            ) : null}
            {reading.olderFailed ? (
              <Alert variant="destructive">
                <AlertCircle aria-hidden="true" />
                <AlertTitle>Older rows didn’t load</AlertTitle>
              </Alert>
            ) : null}
            {reading.more && !reading.changing ? (
              <Button
                variant="outline"
                className="self-start"
                disabled={reading.loadingMore}
                focusableWhenDisabled
                onClick={reading.loadMore}
              >
                {reading.loadingMore ? "Loading…" : askOlder}
              </Button>
            ) : null}
          </section>
        </>
      ) : null}
    </section>
  );
}
