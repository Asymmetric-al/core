"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Field,
  FieldError,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@asym/ui/components/shadcn/select";
import { useId, useRef, useState } from "react";
import type { ReactNode } from "react";

import { ChangeForm } from "./change-form";
import { ChartList } from "./chart-list";
import { nameProblem, numberProblem } from "./chart-words";
import { Moment } from "./moment";
import { reconciliationHref } from "./reconciliation/reconciliation-address";
import { TextField } from "./text-field";
import { useChartChange } from "./use-chart-change";

import type { ChartChange } from "./accounting-api";
import type { Sending } from "./use-change";
import type {
  Account,
  AccountKind,
  AccountingChart,
} from "@asym/api/admin/accounting/chart-answer";

type Task =
  | { action: "add" }
  | { action: "change" | "retire"; account: Account };

const hasAnother = (
  { accounts }: AccountingChart,
  { accountId, accountRole }: Account,
) =>
  accounts.some(
    (other) =>
      other.accountId !== accountId &&
      other.accountRole === accountRole &&
      other.retiredAt === null,
  );

const asItIsNow = (chart: AccountingChart, account: Account) =>
  chart.accounts.find(({ accountId }) => accountId === account.accountId) ??
  account;

const kindCanChange = (chart: AccountingChart, account: Account) =>
  !asItIsNow(chart, account).kindIsFixed && hasAnother(chart, account);

function HeldByBank({
  chart,
  account,
}: {
  chart: AccountingChart;
  account: Account;
}) {
  const { fixedByBankAccount } = asItIsNow(chart, account);

  return fixedByBankAccount !== null && hasAnother(chart, account) ? (
    <p className="text-sm wrap-anywhere text-muted-foreground">
      It is linked to the bank account “{fixedByBankAccount}”, so what it’s for
      can’t change. Change the link first, in{" "}
      <Link
        href={reconciliationHref()}
        className="underline underline-offset-4"
      >
        Bank reconciliation
      </Link>
      . If that bank account has finished reconciliations, reopen all of them
      before that, the latest one first.
    </p>
  ) : null;
}

function UseField({
  id,
  kinds,
  value,
  onChange,
  problem,
}: {
  id: string;
  kinds: readonly AccountKind[];
  value: string;
  onChange: (accountRole: string) => void;
  problem: string | undefined;
}) {
  const items = kinds.map((kind) => ({
    value: kind.accountRole,
    label: kind.starterName,
  }));

  return (
    <Field data-invalid={problem !== undefined}>
      <FieldLabel htmlFor={id}>What is it for?</FieldLabel>
      <div className="sm:w-72">
        <Select
          value={value || null}
          items={items}
          onValueChange={(next) => onChange(next ?? "")}
        >
          <SelectTrigger
            id={id}
            autoFocus
            className="w-full"
            aria-invalid={problem !== undefined}
            aria-describedby={problem ? `${id}-problem` : undefined}
          >
            <SelectValue placeholder="Choose what it’s for" />
          </SelectTrigger>
          <SelectContent>
            {items.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {problem ? <FieldError id={`${id}-problem`}>{problem}</FieldError> : null}
    </Field>
  );
}

function AccountForm({
  chart,
  account,
  sending,
  onCancel,
  children,
}: {
  chart: AccountingChart;
  account: Account | null;
  sending: Sending<ChartChange>;
  onCancel: () => void;
  children?: ReactNode;
}) {
  const id = useId();

  const [accountUse, setAccountUse] = useState<string>(
    account?.accountRole ?? "",
  );

  const [number, setNumber] = useState(account?.number ?? "");
  const [name, setName] = useState(account?.name ?? "");

  const canChangeUse = account === null || kindCanChange(chart, account);
  const givenUse = canChangeUse ? accountUse : account.accountRole;

  const choices = chart.kinds.filter(
    ({ several, accountRole }) =>
      several || accountRole === account?.accountRole,
  );

  const chosen = choices.find(({ accountRole }) => accountRole === givenUse);

  const others = chart.accounts
    .filter(({ accountId }) => accountId !== account?.accountId)
    .map((other) => other.number);

  const unchanged =
    account !== null &&
    account.accountRole === givenUse &&
    account.number === number.trim() &&
    account.name === name.trim();

  const nothingChanged = canChangeUse
    ? "Change the number, the name or the use."
    : "Change the number or the name.";

  const changeOf = (reason: string): ChartChange | null => {
    if (!chosen) {
      return null;
    }

    const body = {
      legalEntityId: chart.legalEntityId,
      accountRole: chosen.accountRole,
      number: number.trim(),
      name: name.trim(),
      reason,
    };

    return account
      ? {
          kind: "change",
          body: {
            ...body,
            action: "change",
            accountId: account.accountId,
            expectedRevision: account.revision,
          },
        }
      : { kind: "add", body: { ...body, action: "add" } };
  };

  return (
    <ChangeForm
      id={id}
      title={account ? `Change ${account.name}` : "Add an account"}
      reasonLabel={
        account ? "Why does it change?" : "Why do you need this account?"
      }
      submitLabel={account ? "Save account" : "Add account"}
      sending={sending}
      problems={[
        {
          id: `${id}-use`,
          message: chosen ? undefined : "Choose what the account is for.",
        },
        { id: `${id}-number`, message: numberProblem(number, others) },
        {
          id: `${id}-name`,
          message:
            nameProblem(name) ?? (unchanged ? nothingChanged : undefined),
        },
      ]}
      changeOf={changeOf}
      onCancel={onCancel}
      renderFields={(problemOf) => (
        <>
          {canChangeUse ? (
            <UseField
              id={`${id}-use`}
              kinds={choices}
              value={accountUse}
              onChange={setAccountUse}
              problem={problemOf(`${id}-use`)}
            />
          ) : (
            <HeldByBank chart={chart} account={account} />
          )}
          <div className="flex flex-wrap items-start gap-3">
            <div className="w-full sm:w-48">
              <TextField
                id={`${id}-number`}
                label="Number"
                value={number}
                onChange={setNumber}
                problem={problemOf(`${id}-number`)}
                autoFocus={!canChangeUse}
              />
            </div>
            <div className="min-w-0 flex-1 basis-56">
              <TextField
                id={`${id}-name`}
                label="Name"
                value={name}
                onChange={setName}
                problem={problemOf(`${id}-name`)}
              />
            </div>
          </div>
        </>
      )}
    >
      {children}
    </ChangeForm>
  );
}

function RetireForm({
  chart,
  account,
  sending,
  onCancel,
  children,
}: {
  chart: AccountingChart;
  account: Account;
  sending: Sending<ChartChange>;
  onCancel: () => void;
  children?: ReactNode;
}) {
  const id = useId();

  return (
    <ChangeForm
      id={id}
      title={`Retire ${account.name}?`}
      description="It takes nothing new, but what is already on it can still be settled. It stays on record, and you can’t bring it back."
      reasonLabel="Why are you retiring it?"
      submitLabel="Retire account"
      destructive
      sending={sending}
      problems={[]}
      changeOf={(reason): ChartChange => ({
        kind: "retire",
        body: {
          action: "retire",
          legalEntityId: chart.legalEntityId,
          accountId: account.accountId,
          expectedRevision: account.revision,
          reason,
        },
      })}
      onCancel={onCancel}
    >
      {children}
    </ChangeForm>
  );
}

function AccountButtons({
  account,
  canRetire,
  onTask,
}: {
  account: Account;
  canRetire: boolean;
  onTask: (task: Task) => void;
}) {
  const { name } = account;

  return (
    <span className="flex gap-2">
      <Button
        variant="outline"
        size="sm"
        aria-label={`Change ${name}`}
        onClick={() => onTask({ action: "change", account })}
      >
        Change
      </Button>
      {canRetire ? (
        <Button
          variant="outline"
          size="sm"
          aria-label={`Retire ${name}`}
          onClick={() => onTask({ action: "retire", account })}
        >
          Retire
        </Button>
      ) : null}
    </span>
  );
}

export function Accounts({
  chart,
  canManage,
}: {
  chart: AccountingChart;
  canManage: boolean;
}) {
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [task, setTask] = useState<Task | null>(null);
  const change = useChartChange(chart, heading, () => setTask(null));
  const live = chart.accounts.filter(({ retiredAt }) => retiredAt === null);
  const retired = chart.accounts.filter(({ retiredAt }) => retiredAt !== null);

  const leave = () => {
    setTask(null);
    change.reset();
    heading.current?.focus();
  };

  const open = (next: Task) => {
    change.reset();
    setTask(next);
  };

  const chosen = task && task.action !== "add" ? task.account : null;

  const shared = {
    chart,
    sending: change.sending,
    onCancel: leave,
  };

  const forms = {
    add: (
      <AccountForm {...shared} account={null}>
        {change.problem}
      </AccountForm>
    ),
    change: chosen ? (
      <AccountForm key={chosen.accountId} {...shared} account={chosen}>
        {change.problem}
      </AccountForm>
    ) : null,
    retire: chosen ? (
      <RetireForm key={chosen.accountId} {...shared} account={chosen}>
        {change.problem}
      </RetireForm>
    ) : null,
  };

  const form = canManage && task ? forms[task.action] : null;

  const buttonsFor = (account: Account) =>
    canManage && !form ? (
      <AccountButtons
        account={account}
        canRetire={account.retiredAt === null && hasAnother(chart, account)}
        onTask={open}
      />
    ) : null;

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2
          id={headingId}
          ref={heading}
          tabIndex={-1}
          className="text-lg font-semibold tracking-tight outline-none"
        >
          Chart of accounts
        </h2>
        <p className="text-sm text-muted-foreground">
          Asym finds each account by what it’s for, so you can change its number
          and name at any time.
        </p>
      </div>
      {change.saved}
      {form ?? (
        <>
          {change.problem}
          {canManage ? (
            <Button
              variant="outline"
              className="self-start"
              onClick={() => open({ action: "add" })}
            >
              Add account
            </Button>
          ) : (
            <p className="text-sm text-muted-foreground">
              Finance staff and administrators of this organization can change
              these accounts.
            </p>
          )}
        </>
      )}
      <ChartList
        kinds={chart.kinds}
        entries={live}
        keyOf={({ accountId }) => accountId}
      >
        {buttonsFor}
      </ChartList>
      {retired.length > 0 ? (
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-medium">Retired accounts</h3>
            <Badge variant="outline">{retired.length}</Badge>
          </div>
          <p className="text-sm text-muted-foreground">
            These take nothing new. What is already on them can still be
            settled.
          </p>
          <ChartList
            kinds={chart.kinds}
            entries={retired}
            keyOf={({ accountId }) => accountId}
          >
            {(account) => (
              <>
                {account.retiredAt ? (
                  <span className="text-muted-foreground">
                    Retired <Moment at={account.retiredAt} />
                  </span>
                ) : null}
                {buttonsFor(account)}
              </>
            )}
          </ChartList>
        </div>
      ) : null}
    </section>
  );
}
