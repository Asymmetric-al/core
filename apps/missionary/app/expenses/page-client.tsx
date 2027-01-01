"use client";

import { PageHeader } from "@asym/ui/components/page-header";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { ReadProblem } from "../resources/resource-states";
import { ExpenseCheck } from "./expense-check";
import { ExpenseChangeError, changeExpense } from "./expense-commands";
import { Day } from "./expense-details";
import { ExpenseForm } from "./expense-form";
import { ExpenseList } from "./expense-list";
import { useMoney } from "./expense-money";
import { Landing } from "./landing";

import { OfferedPageTitle, PageNotFound } from "@/components/offered-page";
import {
  ExpenseHistoryMismatchError,
  OWN_EXPENSES_KEY,
  useOwnExpenses,
} from "@/components/own-expenses-data";

import type { ExpenseChange, ExpenseContent } from "./expense-commands";
import type {
  OwnExpense,
  OwnExpenses,
} from "@asym/api/field-accounts/expenses/claim-answer";

const TITLE = "Expenses";

type View =
  | { step: "list"; returned: boolean; notice?: string }
  | { step: "write"; claimId: null; from: 0; commandId: string }
  | { step: "write"; claimId: string; from: number }
  | { step: "saved" | "check"; claimId: string; version: number };

const NOTICES = {
  send: "Sent to your finance team.",
  put_away: "Put away. It isn’t in your list any more.",
};

const listView = (notice?: string): View => ({
  step: "list",
  returned: true,
  notice,
});

function afterRefresh(
  view: View,
  expense: OwnExpense | null,
  choices: OwnExpenses["choices"],
): View {
  if (view.step === "list") {
    return view;
  }

  if (expense?.sent?.decision?.disposition === "approved") {
    return listView(
      "Your finance team approved this expense. You can’t save changes to it.",
    );
  }

  if (expense?.cardLimitMinor === 0) {
    return listView(
      "Your organization’s card paid for this expense. You can’t change or send it any more.",
    );
  }

  if (view.step === "write") {
    if (view.claimId !== null && !expense) {
      return listView(
        "This expense isn’t in your list any more, so you can’t change it.",
      );
    }

    return choices.length === 0 ? listView() : view;
  }

  if (view.step === "saved" && (!expense || expense.version < view.version)) {
    return view;
  }

  if (!expense) {
    return listView("This expense isn’t in your list any more.");
  }

  if (expense.sent?.version === expense.version) {
    return listView("This expense has already been sent.");
  }

  if (
    !choices.some(
      (choice) => choice.supportAssignmentId === expense.supportAssignmentId,
    )
  ) {
    return listView("You can’t change or send this expense here now.");
  }

  if (expense.version !== view.version) {
    return listView("This expense changed. Check it again before you send it.");
  }

  return view.step === "saved" ? { ...view, step: "check" } : view;
}

function useExpenseChange(show: (view: View) => void) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (change: ExpenseChange) => changeExpense(change),
    onError: () =>
      queryClient.invalidateQueries({ queryKey: OWN_EXPENSES_KEY }),
    onSuccess: async ({ claimId, version }, { action }) => {
      await queryClient.invalidateQueries({ queryKey: OWN_EXPENSES_KEY });
      show(
        action === "save"
          ? { step: "saved", claimId, version }
          : listView(NOTICES[action]),
      );
    },
  });
}

function ChangeProblem({
  error,
  children,
}: {
  error: Error | null;
  children?: ReactNode;
}) {
  const alert = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (error) {
      alert.current?.focus();
    }
  }, [error]);

  if (!error) {
    return null;
  }

  const lost =
    error instanceof ExpenseChangeError && error.code === "unconfirmed";

  return (
    <div className="max-w-2xl">
      <Alert ref={alert} tabIndex={-1} variant="destructive">
        <AlertTitle>
          {lost ? "We’re not sure it worked" : "That didn’t work"}
        </AlertTitle>
        <AlertDescription>
          <p>{error.message}</p>
          {children}
        </AlertDescription>
      </Alert>
    </div>
  );
}

function StoredNow({ expense }: { expense: OwnExpense }) {
  const money = useMoney();

  return (
    <p>
      It now says: {money(expense)}, {expense.merchant},{" "}
      <Day value={expense.incurredOn} />, {expense.businessPurpose}. If you save
      again, what you typed takes its place.
    </p>
  );
}

function Workspace({
  own,
  incomplete,
  fetchNextPage,
}: {
  own: OwnExpenses | undefined;
  incomplete: boolean;
  fetchNextPage: ReturnType<typeof useOwnExpenses>["fetchNextPage"];
}) {
  const [view, setView] = useState<View>({ step: "list", returned: false });
  const running = useRef(false);
  const checkedOlder = useRef(false);
  const change = useExpenseChange(setView);

  const run = (command: ExpenseChange) => {
    if (running.current) {
      return;
    }

    running.current = true;

    if (command.action === "put_away") {
      setView(listView());
    }

    change.mutate(command, {
      onSettled: () => {
        running.current = false;
      },
    });
  };

  const go = (next: View) => {
    change.reset();
    setView(next);
  };

  const back = () => go(listView());

  const claimId = view.step === "list" ? null : view.claimId;

  const expense = own?.expenses.find((one) => one.claimId === claimId) ?? null;
  const missing = claimId !== null && !expense;
  const missingEdit = view.step === "write" && missing && own?.hasMore === true;
  const waiting = !own || (incomplete && missing) || missingEdit;
  const available = own?.choices ?? [];

  useEffect(() => {
    if (incomplete) {
      return;
    }

    if (missingEdit && !checkedOlder.current) {
      fetchNextPage({ cancelRefetch: false }).catch(() => undefined);
    }

    checkedOlder.current = missingEdit;
  }, [fetchNextPage, incomplete, missingEdit]);

  const choices = expense
    ? available.filter(
        ({ legalEntityId }) => legalEntityId === expense.legalEntityId,
      )
    : available;

  const next = waiting ? view : afterRefresh(view, expense, choices);

  if (next !== view) {
    setView(next);

    return null;
  }

  const staleSave =
    change.variables?.action === "save" &&
    change.error instanceof ExpenseChangeError &&
    change.error.code === "stale";

  const conflict = view.step === "write" && staleSave ? expense : null;

  const save = (content: ExpenseContent) => {
    if (waiting || view.step !== "write") {
      return;
    }

    run(
      view.claimId === null
        ? {
            action: "save",
            claimId: null,
            expectedVersion: 0,
            commandId: view.commandId,
            ...content,
          }
        : {
            action: "save",
            claimId: view.claimId,
            expectedVersion: conflict?.version ?? view.from,
            ...content,
          },
    );
  };

  const list = view.step === "list" || view.step === "saved";

  const workspace = (
    <div
      className="flex flex-col gap-6"
      hidden={waiting && view.step === "write"}
    >
      <ChangeProblem
        key={conflict?.version}
        error={staleSave && list ? null : change.error}
      >
        {conflict ? <StoredNow expense={conflict} /> : null}
      </ChangeProblem>
      {view.step === "write" ? (
        <ExpenseForm
          key={claimId}
          choices={choices}
          expense={expense}
          retryVersion={conflict?.version}
          isPending={change.isPending}
          onSave={save}
          onLeave={back}
        />
      ) : null}
      {view.step === "check" && expense ? (
        <ExpenseCheck
          expense={expense}
          isPending={change.isPending}
          isSending={change.isPending && change.variables.action === "send"}
          onSend={() =>
            run({
              action: "send",
              claimId: view.claimId,
              expectedVersion: view.version,
            })
          }
          onChange={() =>
            go({
              step: "write",
              claimId: expense.claimId,
              from: expense.version,
            })
          }
          onLeave={back}
        />
      ) : null}
      {list ? (
        <div role="status">
          <span key={change.submittedAt}>
            {view.step === "list"
              ? view.notice
              : "Saved. The list below doesn’t show it yet."}
          </span>
        </div>
      ) : null}
      {list && own ? (
        <>
          {own.choices.length > 0 ? (
            <Button
              type="button"
              className="self-start"
              disabled={change.isPending}
              onClick={() =>
                go({
                  step: "write",
                  claimId: null,
                  from: 0,
                  commandId: crypto.randomUUID(),
                })
              }
            >
              Add an expense
            </Button>
          ) : (
            <p>
              Your organization doesn’t take new expenses here right now. You
              can still read the ones below.
            </p>
          )}
          <Landing
            arrival={view.step !== "list" || view.returned ? view : false}
          >
            Your expenses
          </Landing>
          <ExpenseList
            expenses={own.expenses}
            openAssignments={
              new Set(
                own.choices.map(
                  ({ supportAssignmentId }) => supportAssignmentId,
                ),
              )
            }
            isPending={change.isPending}
            onCheck={(one) =>
              go({
                step: "check",
                claimId: one.claimId,
                version: one.version,
              })
            }
            onChange={(one) =>
              go({ step: "write", claimId: one.claimId, from: one.version })
            }
            onPutAway={(one) =>
              run({
                action: "put_away",
                claimId: one.claimId,
                expectedVersion: one.version,
              })
            }
          />
        </>
      ) : null}
    </div>
  );

  return (
    <>
      {workspace}
      {missingEdit && !incomplete ? (
        <>
          <p role="status">
            Your changes are hidden until we find this expense. Show older
            expenses to keep looking.
          </p>
          <Button
            type="button"
            variant="outline"
            className="self-start"
            onClick={back}
          >
            Cancel changes
          </Button>
        </>
      ) : null}
    </>
  );
}

export default function ExpensesPage() {
  const own = useOwnExpenses();

  if (own.data?.state === "not_found") {
    return <PageNotFound />;
  }

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6 pb-20 rtl:text-right">
      {own.data ? (
        <>
          <OfferedPageTitle title={TITLE} />
          <PageHeader
            title={TITLE}
            description="Write down what you paid for your ministry yourself, then send it to your finance team."
          />
        </>
      ) : null}
      <ReadProblem
        load={own}
        description={(error) =>
          error instanceof ExpenseHistoryMismatchError
            ? error.message
            : undefined
        }
      />
      {own.isPending ? null : (
        <Workspace
          own={own.data}
          incomplete={own.isFetching || own.isError}
          fetchNextPage={own.fetchNextPage}
        />
      )}
      {own.hasNextPage ? (
        <Button
          type="button"
          variant="outline"
          className="self-start"
          disabled={own.isFetching}
          focusableWhenDisabled
          onClick={() => {
            own.fetchNextPage().catch(() => undefined);
          }}
        >
          {own.isFetchingNextPage ? "Loading…" : "Show older expenses"}
        </Button>
      ) : null}
      {own.isPending || (own.isFetching && !own.data) ? (
        <div role="status">
          <span className="sr-only">Loading this page</span>
          <Skeleton aria-busy="true" className="h-20 max-w-2xl rounded-lg" />
        </div>
      ) : null}
    </div>
  );
}
