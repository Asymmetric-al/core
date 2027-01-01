"use client";

import { Button } from "@asym/ui/components/shadcn/button";
import {
  FieldDescription,
  FieldLegend,
  FieldSet,
} from "@asym/ui/components/shadcn/field";
import { useId } from "react";

import { BOOKS_REFUSED } from "@asym/api/admin/accounting/answer";
import { CHART_LIMIT } from "@asym/api/admin/accounting/native-choices";

import { ChartList } from "./chart-list";
import { byClass, nameProblem, numberProblem } from "./chart-words";
import { TextField } from "./text-field";

import type { AccountKind } from "@asym/api/admin/accounting/chart-answer";
import type {
  AccountRole,
  ChartEntry,
} from "@asym/api/admin/accounting/native-choices";

export interface DraftAccount extends ChartEntry {
  key: string;
}

export const draftOf = (entries: readonly ChartEntry[]): DraftAccount[] =>
  entries.map((entry) => ({ ...entry, key: crypto.randomUUID() }));

export const starterChart = (kinds: readonly AccountKind[]): ChartEntry[] =>
  kinds.map(({ accountRole, starterNumber, starterName }) => ({
    accountRole,
    number: starterNumber,
    name: starterName,
  }));

export function completeChart(
  saved: readonly ChartEntry[],
  kinds: readonly AccountKind[],
) {
  const chart = [...saved];

  for (const missing of starterChart(kinds)) {
    if (!saved.some(({ accountRole }) => accountRole === missing.accountRole)) {
      const taken = chart.some(({ number }) => number === missing.number);
      chart.push({ ...missing, number: taken ? "" : missing.number });
    }
  }

  return chart;
}

export const chartOfDraft = (draft: readonly DraftAccount[]): ChartEntry[] =>
  draft.map(({ accountRole, number, name }) => ({
    accountRole,
    number: number.trim(),
    name: name.trim(),
  }));

export const numberId = (id: string, key: string) => `${id}-${key}-number`;

export const nameId = (id: string, key: string) => `${id}-${key}-name`;

export const chartProblems = (id: string, draft: readonly DraftAccount[]) =>
  draft.flatMap(({ key, number, name }) => {
    const others = draft.flatMap((other) =>
      other.key === key ? [] : [other.number],
    );

    return [
      { id: numberId(id, key), message: numberProblem(number, others) },
      { id: nameId(id, key), message: nameProblem(name) },
    ].flatMap((problem) =>
      problem.message === undefined
        ? []
        : [{ id: problem.id, name, message: problem.message }],
    );
  });

function AccountFields({
  id,
  account,
  label,
  messageOf,
  onChange,
  onRemove,
}: {
  id: string;
  account: DraftAccount;
  label: string;
  messageOf: (id: string) => string | undefined;
  onChange: (change: Partial<ChartEntry>) => void;
  onRemove: (() => void) | null;
}) {
  const numberField = numberId(id, account.key);
  const nameField = nameId(id, account.key);

  return (
    <FieldSet className="gap-2">
      <FieldLegend variant="label">{label}</FieldLegend>
      <div className="flex flex-wrap items-start gap-3">
        <div className="w-full sm:w-48">
          <TextField
            id={numberField}
            label="Number"
            value={account.number}
            onChange={(number) => onChange({ number })}
            problem={messageOf(numberField)}
          />
        </div>
        <div className="min-w-0 flex-1 basis-56">
          <TextField
            id={nameField}
            label="Name"
            value={account.name}
            onChange={(name) => onChange({ name })}
            problem={messageOf(nameField)}
          />
        </div>
        {onRemove ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="self-end"
            aria-label={`Remove ${account.name.trim() || "this account"}`}
            onClick={onRemove}
          >
            Remove
          </Button>
        ) : null}
      </div>
    </FieldSet>
  );
}

export function ChartFields({
  id,
  kinds,
  draft,
  editing,
  onEdit,
  onChange,
  messageOf,
}: {
  id: string;
  kinds: readonly AccountKind[];
  draft: readonly DraftAccount[];
  editing: boolean;
  onEdit: () => void;
  onChange: (draft: DraftAccount[]) => void;
  messageOf: (id: string) => string | undefined;
}) {
  const headingId = useId();
  const full = draft.length >= CHART_LIMIT;

  const liveOf = (accountRole: AccountRole) =>
    draft.filter((account) => account.accountRole === accountRole).length;

  const add = (accountRole: AccountRole) =>
    onChange([
      ...draft,
      { key: crypto.randomUUID(), accountRole, number: "", name: "" },
    ]);

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h3 id={headingId} className="text-sm font-medium">
          Chart of accounts
        </h3>
        <FieldDescription>
          Your books start with these accounts. Asym finds each one by what it’s
          for, so you can use your own numbers and names, now or later.
        </FieldDescription>
      </div>
      {editing ? (
        <div className="flex flex-col gap-6">
          <p role="status" className="text-sm empty:hidden">
            {full ? BOOKS_REFUSED.chart_too_long : null}
          </p>
          {byClass(kinds, draft).map(({ accountClass, title, entries }) => (
            <div key={accountClass} className="flex flex-col gap-4">
              <h4 className="text-sm font-medium text-muted-foreground">
                {title}
              </h4>
              {entries.map(({ kind, entry }, index) => (
                <div key={entry.key} className="flex flex-col gap-2">
                  <AccountFields
                    id={id}
                    account={entry}
                    label={kind.starterName}
                    messageOf={messageOf}
                    onChange={(change) =>
                      onChange(
                        draft.map((account) =>
                          account.key === entry.key
                            ? { ...account, ...change }
                            : account,
                        ),
                      )
                    }
                    onRemove={
                      liveOf(kind.accountRole) > 1
                        ? () =>
                            onChange(
                              draft.filter(({ key }) => key !== entry.key),
                            )
                        : null
                    }
                  />
                  {kind.several &&
                  !full &&
                  entries[index + 1]?.kind.accountRole !== kind.accountRole ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="self-start"
                      aria-label={`Add another account for ${kind.starterName}`}
                      onClick={() => add(kind.accountRole)}
                    >
                      Add another
                    </Button>
                  ) : null}
                </div>
              ))}
            </div>
          ))}
        </div>
      ) : (
        <>
          <ChartList kinds={kinds} entries={draft} keyOf={({ key }) => key} />
          <Button
            type="button"
            variant="outline"
            className="self-start"
            onClick={onEdit}
          >
            Change numbers and names
          </Button>
        </>
      )}
    </section>
  );
}
