import type {
  FileStartAnswer,
  Separator,
} from "@asym/api/admin/imports-migration/import-answers";
import { separatorSchema } from "@asym/api/admin/imports-migration/import-answers";
import {
  FILE_WORDS,
  PAGE_WORDS,
  rowName,
  valuesIn,
} from "@asym/api/admin/imports-migration/import-words";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  FieldDescription,
  FieldError,
  FieldLegend,
  FieldSet,
} from "@asym/ui/components/shadcn/field";
import { RadioGroup } from "@asym/ui/components/shadcn/radio-group";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useQuery } from "@tanstack/react-query";
import { useId, useLayoutEffect, useRef, useState } from "react";

import { IdReport } from "./id-report";
import {
  confirmHeaderRow,
  importKey,
  isOutage,
  readFileStart,
  refusalOf,
} from "./import-api";
import type { RowDraft } from "./kept-step";
import { ResetEdits, Choice, Problem, SubmitButton, TryAgain } from "./parts";
import { askAgain, isWithdrawn } from "./polling";
import type { PreparedStepProps } from "./step-props";

const CHECK_AGAIN_MS = 3000;

const SEPARATORS: readonly (readonly [Separator, string])[] = [
  [",", FILE_WORDS.comma],
  [";", FILE_WORDS.semicolon],
  ["\t", FILE_WORDS.tab],
];

const isBeingChecked = (error: Error | null) =>
  refusalOf(error)?.code === "file_being_checked";

const startOf = (
  { cells, count }: FileStartAnswer["rows"][number],
  hide: boolean,
) =>
  hide || cells === null
    ? `${valuesIn(count)}. ${PAGE_WORDS.hiddenValues}.`
    : cells.join(" | ");

export function HeaderRow({
  view,
  prepared,
  reading,
  revalidate,
  busy,
  change,
  kept,
  onKeep,
  onReplace,
  onRowAccess,
}: PreparedStepProps & {
  reading: boolean;
  revalidate: () => void;
  kept: RowDraft | undefined;
  onKeep: (row: RowDraft) => void;
  onReplace: () => void;
  onRowAccess: (current: boolean) => void;
}) {
  const id = useId();
  const rows = useRef<HTMLDivElement>(null);
  const { file, mapping } = prepared;

  const { separator: chosen, headerRow } = kept ?? {
    separator: mapping?.separator ?? null,
    headerRow: mapping?.headerRow,
  };

  const [reviewed, setReviewed] = useState<number>();
  const resetEdits = mapping?.hasEdits === true && reviewed === view.revision;
  const needsReview = mapping?.hasEdits === true && !resetEdits;

  const [missing, setMissing] = useState(false);
  const previewed = useRef(false);

  const checkPreviewAccess = () => {
    if (previewed.current) {
      revalidate();
    }

    previewed.current = true;
  };

  const start = useQuery({
    queryKey: [
      ...importKey(view.id, view.hidden),
      "file",
      view.revision,
      chosen,
    ],
    queryFn: async ({ signal }) => {
      checkPreviewAccess();

      return await readFileStart(view.id, chosen, signal);
    },
    refetchOnMount: "always",
    gcTime: 0,
    retry: askAgain,
    refetchInterval: ({ state }) =>
      isBeingChecked(state.error) ? CHECK_AGAIN_MS : false,
  });

  const withdrawn =
    isWithdrawn(start.error) ||
    (!view.hidden &&
      start.data?.rows.some((row) => row.cells === null) === true);

  const current = start.isSuccess && start.fetchStatus === "idle" && !withdrawn;

  useLayoutEffect(() => {
    if (withdrawn) {
      previewed.current = false;
    }

    if (withdrawn || current) {
      onRowAccess(!withdrawn);
    }
  }, [current, onRowAccess, withdrawn]);

  const separator = chosen ?? start.data?.separator ?? null;
  const beingChecked = isBeingChecked(start.error);
  const found = current ? start.data.rows : undefined;
  const hide = view.hidden || reading;
  const name = current && !hide ? file?.name : null;

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="min-w-0 text-sm wrap-anywhere">
          <span className="font-medium">{FILE_WORDS.yourFile}</span>{" "}
          <span className="text-muted-foreground">
            {name ?? FILE_WORDS.hiddenName}
          </span>
        </p>
        <Button type="button" variant="outline" size="sm" onClick={onReplace}>
          {FILE_WORDS.replace}
        </Button>
      </div>
      {reading ? null : <IdReport report={prepared.idReport ?? []} />}
      {start.isPending || start.isFetching ? (
        <div role="status" aria-label={PAGE_WORDS.loading}>
          <Skeleton className="h-40 w-full" />
        </div>
      ) : null}
      {beingChecked ? (
        <p role="status" className="text-sm">
          {FILE_WORDS.checking}
        </p>
      ) : (
        <Problem error={start.error} otherwise={PAGE_WORDS.notLoaded}>
          {start.error !== null && isOutage(start.error) ? (
            <TryAgain query={start} />
          ) : null}
        </Problem>
      )}
      {beingChecked || (found === undefined && chosen === null) ? null : (
        <form
          className="flex flex-col gap-6"
          onSubmit={(event) => {
            event.preventDefault();

            if (busy || needsReview || !current) {
              return;
            }

            if (headerRow === undefined || separator === null) {
              setMissing(true);
              rows.current
                ?.querySelector<HTMLElement>('[role="radio"]')
                ?.focus();

              return;
            }

            change({
              same: `row/${view.revision}/${headerRow}/${separator}`,
              carryOut: async (operationId) =>
                await confirmHeaderRow(
                  {
                    importId: view.id,
                    operationId: operationId(0),
                    expectedRevision: view.revision,
                  },
                  headerRow,
                  separator,
                  resetEdits,
                ),
            });
          }}
        >
          <FieldSet className="gap-3">
            <FieldLegend id={`${id}-separator`} variant="label">
              {FILE_WORDS.separator}
            </FieldLegend>
            {separator === null ? (
              <FieldDescription>{FILE_WORDS.separatorUnknown}</FieldDescription>
            ) : null}
            <RadioGroup
              aria-labelledby={`${id}-separator`}
              value={separator}
              onValueChange={(value: string) => {
                onKeep({
                  separator: separatorSchema.parse(value),
                  headerRow: undefined,
                });
              }}
            >
              <div className="flex flex-wrap gap-x-6 gap-y-3">
                {SEPARATORS.map(([value, label]) => (
                  <Choice key={label} id={`${id}-${label}`} value={value}>
                    {label}
                  </Choice>
                ))}
              </div>
            </RadioGroup>
          </FieldSet>
          {found?.length === 0 && separator !== null ? (
            <div role="status" className="text-sm">
              <p className="font-medium">{FILE_WORDS.noRows}</p>
              <p className="text-muted-foreground">
                {FILE_WORDS.noRowsNextStep}
              </p>
            </div>
          ) : null}
          {found === undefined || found.length === 0 ? null : (
            <>
              <FieldSet className="gap-3">
                <FieldLegend id={`${id}-rows`} variant="label">
                  {FILE_WORDS.nameRow}
                </FieldLegend>
                <FieldDescription id={`${id}-note`}>
                  {FILE_WORDS.nameRowNote}
                </FieldDescription>
                <RadioGroup
                  ref={rows}
                  aria-labelledby={`${id}-rows`}
                  aria-describedby={
                    missing ? `${id}-note ${id}-missing` : `${id}-note`
                  }
                  value={headerRow === undefined ? null : `${headerRow}`}
                  onValueChange={(value: string) => {
                    onKeep({ separator: chosen, headerRow: Number(value) });
                    setMissing(false);
                  }}
                >
                  {found.map((each) => (
                    <Choice
                      key={each.row}
                      id={`${id}-row-${each.row}`}
                      value={`${each.row}`}
                      hint={startOf(each, hide)}
                      shortHint
                    >
                      {rowName(each.row)}
                    </Choice>
                  ))}
                </RadioGroup>
                {missing ? (
                  <FieldError id={`${id}-missing`}>
                    {FILE_WORDS.chooseRow}
                  </FieldError>
                ) : null}
              </FieldSet>
              {mapping?.hasEdits ? (
                <ResetEdits
                  checked={resetEdits}
                  onChange={(checked) =>
                    setReviewed(checked ? view.revision : undefined)
                  }
                />
              ) : null}
              <SubmitButton busy={busy || needsReview}>
                {FILE_WORDS.takeRow}
              </SubmitButton>
            </>
          )}
        </form>
      )}
    </div>
  );
}
