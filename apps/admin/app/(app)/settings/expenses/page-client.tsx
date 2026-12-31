"use client";

import {
  readKeptLoad,
  readRefusalKind,
  useListLoadOptions,
} from "@asym/database/load-failure";
import { useMC } from "@asym/lib/mission-control/context";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import { Button } from "@asym/ui/components/shadcn/button";
import { Field, FieldLabel } from "@asym/ui/components/shadcn/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@asym/ui/components/shadcn/select";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { notFound } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";

import { runDetached } from "../../_lib/route-guards";
import { ProblemSummary } from "../../field-accounts/problem-summary";
import { ReadProblem } from "../../field-accounts/read-problem";
import {
  EXPENSE_PROGRAM_QUERY_KEY,
  expenseProgramQueryKey,
  loadExpenseProgram,
} from "./expense-program-api";
import {
  ExpenseProgramForm,
  useExpenseProgramDraft,
} from "./expense-program-form";
import {
  ChangedSince,
  MissingFirst,
  NotAvailableYet,
  ProgramStatus,
  SavedNotice,
} from "./program-status";
import {
  isSameChange,
  useSaveExpenseProgram,
} from "./use-save-expense-program";

import type {
  ExpenseProgramAnswer,
  ExpenseProgramSetup,
} from "@asym/api/field-accounts/expenses/program-answer";
import type { QueryKey } from "@tanstack/react-query";

function Shell({ children }: { children: ReactNode }) {
  return (
    <PageShell
      title="Expenses"
      description="Let missionaries send what they spent on their work. This is optional, and off until you turn it on."
      density="compact"
    >
      <div className="flex max-w-2xl flex-col gap-8">{children}</div>
    </PageShell>
  );
}

function EntityChoice({
  legalEntities,
  value,
  onChange,
  ref,
}: {
  legalEntities: ExpenseProgramAnswer["legalEntities"];
  value: string | null;
  onChange: (id: string | null) => void;
  ref?: RefObject<HTMLButtonElement | null>;
}) {
  const id = useId();

  return (
    <Field>
      <FieldLabel htmlFor={id}>Legal entity</FieldLabel>
      <Select
        value={value}
        items={Object.fromEntries(
          legalEntities.map((entity) => [entity.id, entity.name]),
        )}
        onValueChange={onChange}
      >
        <SelectTrigger ref={ref} id={id} className="w-full">
          <SelectValue placeholder="Choose a legal entity" />
        </SelectTrigger>
        <SelectContent>
          {legalEntities.map((entity) => (
            <SelectItem key={entity.id} value={entity.id}>
              {entity.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  );
}

function Setup({
  setup,
  queryKey,
  onRefresh,
  statusRef,
}: {
  setup: ExpenseProgramSetup;
  queryKey: QueryKey;
  onRefresh: (() => void) | undefined;
  statusRef: RefObject<HTMLElement | null>;
}) {
  const { capabilities } = useMC();

  const {
    save,
    saved,
    changedSince,
    unanswered,
    sendAgain,
    error,
    isPending,
    awaitingSavedSetup,
  } = useSaveExpenseProgram(setup, queryKey);

  const form = useExpenseProgramDraft(setup);
  const mayCancel = capabilities.includes("expenses.cancel_program");

  const maySet =
    capabilities.includes("expenses.activate_program") &&
    capabilities.includes("expenses.assign_reviewer") &&
    (setup.planned === null || mayCancel);

  const repeats =
    unanswered !== null &&
    form.change !== null &&
    isSameChange(unanswered, form.change);

  const mayRetry = unanswered?.state === "off" ? mayCancel : maySet && repeats;

  return (
    <>
      <ProblemSummary failure={error}>
        {mayRetry ? (
          <Button
            type="button"
            variant="outline"
            disabled={isPending}
            onClick={sendAgain}
          >
            Send it again
          </Button>
        ) : null}
      </ProblemSummary>
      {changedSince ? (
        <ChangedSince takesFocus={!saved || saved.superseded} />
      ) : null}
      {saved && !changedSince ? (
        <SavedNotice key={saved.version} saved={saved} />
      ) : null}
      {awaitingSavedSetup && onRefresh ? (
        <div className="flex flex-col items-start gap-3">
          <p role="status" className="text-sm">
            The setup below is out of date. Refresh it before making another
            change.
          </p>
          <Button type="button" variant="outline" onClick={onRefresh}>
            Refresh setup
          </Button>
        </div>
      ) : null}
      {setup.canStart ? null : <NotAvailableYet />}
      <ProgramStatus
        ref={statusRef}
        setup={setup}
        isPending={isPending || awaitingSavedSetup}
        onTurnOff={
          mayCancel
            ? (version) =>
                save(
                  { legalEntityId: setup.legalEntityId, state: "off" },
                  version,
                )
            : undefined
        }
      />
      <MissingFirst setup={setup} />
      {maySet ? (
        <ExpenseProgramForm
          setup={setup}
          form={form}
          isPending={isPending}
          awaitingSavedSetup={awaitingSavedSetup}
          repeats={repeats}
          onSave={save}
        />
      ) : null}
    </>
  );
}

function ExpensesScreen() {
  const queryClient = useQueryClient();
  const [chosen, setChosen] = useState<string | null>(null);

  const [keptEntities, setKeptEntities] = useState<
    ExpenseProgramAnswer["legalEntities"]
  >([]);

  const entityField = useRef<HTMLButtonElement>(null);
  const statusRegion = useRef<HTMLElement>(null);
  const problem = useRef<HTMLDivElement>(null);
  const loading = useRef<HTMLDivElement>(null);
  const tryAgain = useRef<HTMLButtonElement>(null);
  const retryFocus = useRef(false);

  const queryKey = expenseProgramQueryKey(chosen);

  const query = useQuery({
    ...useListLoadOptions(EXPENSE_PROGRAM_QUERY_KEY),
    queryKey,
    queryFn: ({ signal }) => loadExpenseProgram(chosen, signal),
    placeholderData: (previous, previousQuery) =>
      previous && readRefusalKind(previousQuery?.state.error) === null
        ? { legalEntities: previous.legalEntities, setup: null }
        : undefined,
  });

  const { data, loadError, refreshError } = readKeptLoad(query);
  const refused = readRefusalKind(loadError) !== null;

  if (
    data !== undefined &&
    !query.isPlaceholderData &&
    data.legalEntities !== keptEntities
  ) {
    setKeptEntities(data.legalEntities);
  } else if (refused && keptEntities.length > 0) {
    setKeptEntities([]);
  }

  const known = refused ? [] : (data?.legalEntities ?? keptEntities);
  const setup = data?.setup;
  const failure = loadError ?? refreshError;

  const isLoading =
    query.isPending || query.isPlaceholderData || query.isFetching;

  const refresh = () => runDetached(query.refetch());

  const retry = () => {
    retryFocus.current = true;

    if (refused && chosen !== null) {
      queryClient.removeQueries({
        queryKey: expenseProgramQueryKey(null),
        exact: true,
      });
      setChosen(null);

      return;
    }

    runDetached(query.refetch());
  };

  useEffect(() => {
    if (!retryFocus.current) {
      return;
    }

    const active = document.activeElement;

    const ownsFocus =
      active === null ||
      active === document.body ||
      active === loading.current ||
      active === tryAgain.current;

    if (!ownsFocus) {
      retryFocus.current = false;

      return;
    }

    if (isLoading) {
      if (failure === null) {
        loading.current?.focus();
      }

      return;
    }

    retryFocus.current = false;

    if (failure) {
      problem.current?.focus();
    } else if (setup) {
      statusRegion.current?.focus();
    } else if (known.length > 1) {
      entityField.current?.focus();
    }
  }, [isLoading, failure, known.length, setup]);

  return (
    <Shell>
      {known.length > 1 ? (
        <EntityChoice
          ref={entityField}
          legalEntities={known}
          value={chosen}
          onChange={(id) => {
            retryFocus.current = false;
            setChosen(id);
          }}
        />
      ) : null}
      {failure ? (
        <div className="flex flex-col items-start gap-3">
          <ReadProblem
            ref={problem}
            warning={refreshError !== null}
            title={
              refreshError
                ? "The setup wasn’t read again"
                : "The setup didn’t load"
            }
            description={
              refreshError
                ? `${refreshError.message} What you see below may be out of date.`
                : failure.message
            }
          />
          <Button
            ref={tryAgain}
            type="button"
            variant="outline"
            disabled={query.isFetching}
            focusableWhenDisabled
            onClick={retry}
          >
            Try again
          </Button>
        </div>
      ) : null}
      {query.isPending || query.isPlaceholderData ? (
        <div
          ref={loading}
          tabIndex={-1}
          role="status"
          aria-label="Loading the expense setup"
          className="flex flex-col gap-3"
        >
          <Skeleton className="h-6 w-60" />
          <Skeleton className="h-32 w-full" />
          <Skeleton className="h-48 w-full" />
        </div>
      ) : null}
      {setup ? (
        <Setup
          key={setup.legalEntityId}
          setup={setup}
          queryKey={queryKey}
          statusRef={statusRegion}
          onRefresh={refreshError || query.isFetching ? undefined : refresh}
        />
      ) : null}
    </Shell>
  );
}

export default function ExpensesPage() {
  const { capabilities } = useMC();

  if (!capabilities.includes("expenses.manage_program")) {
    notFound();
  }

  return <ExpensesScreen />;
}
