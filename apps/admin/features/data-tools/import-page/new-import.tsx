"use client";

import {
  NEW_IMPORT_WORDS,
  PAGE_WORDS,
} from "@asym/api/admin/imports-migration/import-words";
import { useTenantRouter } from "@asym/auth/tenant-navigation";
import { readKeptLoad, useListLoadOptions } from "@asym/database/load-failure";
import { DataGridRefreshNotice } from "@asym/ui/components/data-grid-panel";
import {
  FieldError,
  FieldLegend,
  FieldSet,
} from "@asym/ui/components/shadcn/field";
import { RadioGroup } from "@asym/ui/components/shadcn/radio-group";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { focusOn, pageHeading, useFocusHandoff } from "@asym/ui/hooks";
import { useQuery } from "@tanstack/react-query";
import { useQueryState } from "nuqs";
import { useId, useRef, useState } from "react";

import { IMPORTS_ADDRESS } from "../tabs";
import { kindsKey, readKinds, startImport } from "./import-api";
import { Choice, Problem, SubmitButton, TryAgain } from "./parts";
import { changeProblem, useImportChange } from "./use-import-change";

import { runDetached } from "@/lib/detached";

export function NewImport() {
  const id = useId();
  const router = useTenantRouter();
  const choices = useRef<HTMLDivElement>(null);
  const loadFailureRef = useRef<HTMLDivElement>(null);
  const emptyNoticeRef = useRef<HTMLDivElement>(null);
  const [linked] = useQueryState("kind");
  const [chosen, setChosen] = useState<string>();
  const [missing, setMissing] = useState(false);

  const offered = useQuery({
    ...useListLoadOptions(kindsKey),
    queryKey: kindsKey,
    queryFn: async ({ signal }) => await readKinds(signal),
  });

  const { data, loadError, refreshError } = readKeptLoad(offered);

  const retryHandoff = useFocusHandoff((from) => {
    if (offered.isPending) {
      return false;
    }

    return (
      focusOn(
        choices.current?.querySelector<HTMLElement>(
          '[role="radio"][aria-checked="true"]',
        ) ?? choices.current?.querySelector<HTMLElement>('[role="radio"]'),
      ) ||
      focusOn(emptyNoticeRef.current) ||
      focusOn(loadFailureRef.current) ||
      focusOn(pageHeading(from))
    );
  });

  const start = useImportChange({
    onSaved: ({ importId }) => {
      router.push(`${IMPORTS_ADDRESS}/${importId}`);
    },
  });

  if (offered.isPending) {
    return (
      <div role="status" aria-label={PAGE_WORDS.loading}>
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }

  if (!data) {
    return (
      <div key="load-failure" ref={loadFailureRef}>
        <div ref={retryHandoff}>
          <Problem
            error={loadError}
            otherwise={loadError?.message ?? PAGE_WORDS.notLoaded}
          >
            <TryAgain query={offered} />
          </Problem>
        </div>
      </div>
    );
  }

  const notice = refreshError ? (
    <div key="refresh-notice" ref={retryHandoff}>
      <DataGridRefreshNotice
        className="px-0"
        error={{
          title: PAGE_WORDS.notRefreshed,
          message: PAGE_WORDS.notRefreshedNote,
          onRetry: () => runDetached(offered.refetch({ cancelRefetch: false })),
        }}
      />
    </div>
  ) : null;

  if (data.kinds.length === 0) {
    return (
      <div
        key="empty-kinds"
        ref={emptyNoticeRef}
        className="flex flex-col gap-1 text-sm"
      >
        {notice}
        <p className="font-medium">{NEW_IMPORT_WORDS.noKinds}</p>
        <p className="text-muted-foreground">
          {NEW_IMPORT_WORDS.noKindsNextStep}
        </p>
      </div>
    );
  }

  const busy = start.isPending || start.isSuccess;

  const kind = data.kinds.find(
    (each) => each.kind === (chosen ?? linked),
  )?.kind;

  const form = (
    <form
      className="flex max-w-xl flex-col gap-6"
      onSubmit={(event) => {
        event.preventDefault();

        if (busy) {
          return;
        }

        if (kind === undefined) {
          setMissing(true);
          choices.current
            ?.querySelector<HTMLElement>('[role="radio"]')
            ?.focus();

          return;
        }

        start.mutate({
          same: kind,
          carryOut: async (operationId) =>
            await startImport(kind, operationId(0)),
        });
      }}
    >
      <FieldSet>
        <FieldLegend id={`${id}-name`}>{NEW_IMPORT_WORDS.choose}</FieldLegend>
        <RadioGroup
          ref={choices}
          aria-labelledby={`${id}-name`}
          aria-describedby={missing ? `${id}-missing` : undefined}
          value={kind ?? null}
          onValueChange={(value: string) => {
            setChosen(value);
            setMissing(false);
          }}
        >
          {data.kinds.map((each) => (
            <Choice
              key={each.kind}
              id={`${id}-${each.kind}`}
              value={each.kind}
              hint={NEW_IMPORT_WORDS.peopleImport}
            >
              {each.label}
            </Choice>
          ))}
        </RadioGroup>
        {missing ? (
          <FieldError id={`${id}-missing`}>
            {NEW_IMPORT_WORDS.chooseFirst}
          </FieldError>
        ) : null}
      </FieldSet>
      <Problem error={start.error} otherwise={changeProblem(start.error)} />
      <SubmitButton busy={busy}>{NEW_IMPORT_WORDS.start}</SubmitButton>
    </form>
  );

  return (
    <>
      {notice}
      {form}
    </>
  );
}
