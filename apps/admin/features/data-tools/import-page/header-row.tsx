import type {
  FileStartAnswer,
  Separator,
} from "@asym/api/admin/imports-migration/import-answers";
import { separatorSchema } from "@asym/api/admin/imports-migration/import-answers";
import {
  FILE_WORDS,
  PAGE_WORDS,
  rowName,
  rowsToAdd,
  valuesIn,
} from "@asym/api/admin/imports-migration/import-words";
import {
  FieldDescription,
  FieldError,
  FieldLegend,
  FieldSet,
} from "@asym/ui/components/shadcn/field";
import { Button } from "@asym/ui/components/shadcn/button";
import { RadioGroup } from "@asym/ui/components/shadcn/radio-group";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";

import {
  confirmHeaderRow,
  importKey,
  isOutage,
  readFileAgain,
  readFileStart,
  refusalOf,
} from "./import-api";
import type { readInTurn } from "./import-turns";
import type { KeptRow, RowDraft } from "./kept-step";
import {
  ResetEdits,
  Choice,
  Notice,
  Problem,
  SubmitButton,
  TryAgain,
} from "./parts";
import { askAgain, isWithdrawn } from "./polling";
import type { PreparedFile, PreparedStepProps } from "./step-props";
import { NotSaved } from "./unsaved-notice";
import { runDetached } from "@/lib/detached";

const CHECK_AGAIN_MS = 3000;

const SEPARATORS: readonly (readonly [Separator, string])[] = [
  [",", FILE_WORDS.comma],
  [";", FILE_WORDS.semicolon],
  ["\t", FILE_WORDS.tab],
];

export function ApartFileChoice({
  choice,
  busy,
  onTakeBack,
  onClose,
}: {
  choice: RowDraft;
  busy: boolean;
  onTakeBack: (() => void) | undefined;
  onClose: () => void;
}) {
  const id = useId();
  const { headerRow, separator } = choice;
  const label = SEPARATORS.find(([value]) => value === separator)?.[1];

  return (
    <section
      aria-labelledby={id}
      className="mt-2 flex flex-col gap-2 text-foreground"
    >
      <h4 id={id} className="font-medium">
        {FILE_WORDS.earlierChoice}
      </h4>
      <p>
        {[headerRow === undefined ? undefined : rowName(headerRow), label]
          .filter(Boolean)
          .join(" · ")}
      </p>
      <div className="flex flex-wrap gap-2">
        {onTakeBack === undefined ? null : (
          <Button
            type="button"
            variant="outline"
            size="multiline"
            aria-disabled={busy || undefined}
            onClick={() => {
              if (!busy) {
                onTakeBack();
              }
            }}
          >
            {FILE_WORDS.takeBackChoice}
          </Button>
        )}
        <Button
          type="button"
          variant="outline"
          size="multiline"
          onClick={onClose}
        >
          {FILE_WORDS.closeChoice}
        </Button>
      </div>
    </section>
  );
}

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
  onRowAccess,
  onPreview,
  busy,
  change,
  file,
  row: { shown, unsaved, keep },
  resetsEdits,
  onReset,
  newest,
  children,
}: PreparedStepProps & {
  children: ReactNode;
  reading: boolean;
  revalidate: () => void;
  onRowAccess: (current: boolean, error?: Error | null) => void;
  onPreview: (visible: boolean) => void;
  file: PreparedFile;
  row: KeptRow;
  resetsEdits: boolean;
  onReset: (isChosen: boolean) => void;
}) {
  const client = useQueryClient();
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const rows = useRef<HTMLDivElement>(null);
  const asked = useRef(false);
  const { mapping } = prepared;

  const [tried, setTried] = useState<Separator | null>(
    shown.tried ?? file.separator,
  );

  const { separator: chosen, headerRow } = shown;

  const [missing, setMissing] = useState(false);
  const previewed = useRef(false);

  const checkPreviewAccess = () => {
    if (previewed.current) {
      revalidate();
    }

    previewed.current = true;
  };

  const [readIn, setReadIn] = useState(0);

  const start = useQuery({
    queryKey: [
      ...importKey(view.id, view.hidden),
      "file",
      file.id,
      file.readRevision,
      readIn,
      chosen,
      file.sheet,
    ],
    queryFn: async ({ signal }) => {
      checkPreviewAccess();

      return await readFileStart(
        {
          importId: view.id,
          fileId: file.id,
          expectedRevision: await newest(),
          sheet: file.sheet,
        },
        chosen,
        signal,
      );
    },
    gcTime: 0,
    refetchOnMount: "always",
    retry: askAgain,
    refetchInterval: ({ state }) =>
      isBeingChecked(state.error) ? CHECK_AGAIN_MS : false,
  });

  const { isPending, status } = start;

  const stale =
    refusalOf(start.error)?.code === "changed_elsewhere" ? start.error : null;

  const [refreshed, setRefreshed] = useState<Error | null>(null);
  const refreshing = stale !== null && refreshed !== stale;

  useEffect(() => {
    if (stale === null) {
      return;
    }

    const refresh = async () => {
      const queryKey = importKey(view.id, view.hidden);
      await client.invalidateQueries({ queryKey, exact: true });

      const latest =
        client.getQueryData<Awaited<ReturnType<typeof readInTurn>>>(queryKey);

      setReadIn((before) =>
        latest === undefined || latest.view.revision === view.revision
          ? before
          : latest.view.revision,
      );
      setRefreshed(stale);
    };

    runDetached(refresh());
  }, [client, stale, view.id, view.hidden, view.revision]);

  useEffect(() => {
    if (status !== "pending" && asked.current) {
      asked.current = false;

      if (document.activeElement === document.body) {
        root.current?.closest("section")?.querySelector("h3")?.focus();
      }
    }
  }, [status]);

  if (tried === null && chosen === null && start.data?.separator) {
    setTried(start.data.separator);
  }

  const separator = chosen ?? start.data?.separator ?? null;
  const beingChecked = isBeingChecked(start.error);

  const withheld = start.data?.withheld === true;

  const withdrawn =
    isWithdrawn(start.error) ||
    (!view.hidden &&
      !withheld &&
      start.data?.rows.some((row) => row.cells === null) === true);

  const current = start.isSuccess && start.fetchStatus === "idle" && !withdrawn;

  useLayoutEffect(() => {
    if (withdrawn) {
      previewed.current = false;
    }

    if (withdrawn || current) {
      onRowAccess(!withdrawn, start.error);
    }
  }, [current, onRowAccess, start.error, withdrawn]);

  useLayoutEffect(() => {
    onPreview(current && !withheld);

    return () => onPreview(false);
  }, [current, onPreview, withheld]);
  const found = current ? start.data.rows : undefined;
  const hide = view.hidden || reading;
  const known = file.state === "stopped" ? tried : file.separator;
  const isOther = separator !== null && separator !== known;

  const isMapped =
    !isOther &&
    mapping?.headerRow === headerRow &&
    mapping?.separator === file.separator &&
    mapping?.sheet === file.sheet;

  const needsReview = mapping?.hasEdits === true && !resetsEdits && !isMapped;
  const hasRows = found !== undefined && found.length > 0 && !withheld;
  const isUnread = refusalOf(start.error)?.code === "file_over_limits";
  const isTold = isUnread && (isOther || file.state === "stopped");

  const canChoose =
    chosen !== null ||
    found !== undefined ||
    (!isPending && (isUnread || file.otherSeparator));

  const loading =
    isPending || refreshing ? (
      <div role="status" aria-label={PAGE_WORDS.loading}>
        <Skeleton className="h-40 w-full" />
      </div>
    ) : null;

  const headerAt = found?.findIndex(({ row }) => row === headerRow) ?? -1;

  return (
    <div ref={root} className="flex max-w-2xl flex-col gap-6">
      {canChoose ? null : loading}
      {beingChecked ? (
        <p role="status" className="text-sm">
          {FILE_WORDS.checking}
        </p>
      ) : (
        <Problem
          error={isTold || refreshing ? null : start.error}
          otherwise={PAGE_WORDS.notLoaded}
        >
          {start.error !== null && isOutage(start.error) ? (
            <TryAgain
              query={{
                refetch: async () => {
                  asked.current = true;
                  await start.refetch();
                },
              }}
            />
          ) : null}
        </Problem>
      )}
      {beingChecked || !canChoose ? null : (
        <form
          className="flex flex-col gap-6"
          onSubmit={(event) => {
            event.preventDefault();

            if (busy || isPending || needsReview || !current) {
              return;
            }

            if (isOther) {
              if (!hasRows) {
                return;
              }

              change({
                requestedRead: { fileId: file.id, separator },
                same: `separator/${view.revision}/${file.id}/${file.readRevision}/${separator}`,
                carryOut: async (operationId) =>
                  await readFileAgain(
                    {
                      importId: view.id,
                      operationId: operationId(0),
                      expectedRevision: await newest(),
                      readRevision: file.readRevision,
                    },
                    file.id,
                    { separator },
                  ),
              });

              return;
            }

            const place =
              file.sheet === null
                ? separator !== null && { separator }
                : { sheet: file.sheet };

            if (headerRow === undefined || place === false) {
              setMissing(true);
              rows.current
                ?.querySelector<HTMLElement>('[role="radio"]')
                ?.focus();

              return;
            }

            change({
              same: `row/${view.revision}/${headerRow}/${JSON.stringify(place)}`,
              carryOut: async (operationId) =>
                await confirmHeaderRow(
                  {
                    importId: view.id,
                    operationId: operationId(0),
                    expectedRevision: await newest(),
                  },
                  headerRow,
                  place,
                  resetsEdits,
                ),
            });
          }}
        >
          {file.sheet === null ? (
            <FieldSet className="gap-3">
              <FieldLegend id={`${id}-separator`} variant="label">
                {FILE_WORDS.separator}
              </FieldLegend>
              <FieldDescription id={`${id}-separator-note`}>
                {separator === null
                  ? FILE_WORDS.separatorUnknown
                  : FILE_WORDS.separatorNote}
              </FieldDescription>
              <RadioGroup
                aria-labelledby={`${id}-separator`}
                aria-describedby={`${id}-separator-note`}
                value={separator}
                onValueChange={(value: string) => {
                  keep({
                    separator: separatorSchema.parse(value),
                    headerRow: undefined,
                    tried,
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
          ) : null}
          {loading}
          {isUnread && chosen !== null && isOther ? (
            <Notice
              title={FILE_WORDS.separatorWrong}
              nextStep={FILE_WORDS.separatorWrongNextStep}
            />
          ) : null}
          {found !== undefined && withheld ? (
            <Notice
              title={FILE_WORDS.withheld}
              nextStep={FILE_WORDS.withheldNextStep}
            />
          ) : null}
          {found?.length === 0 &&
          (separator !== null || file.sheet !== null) ? (
            <div role="status" className="text-sm">
              <p className="font-medium">{FILE_WORDS.noRows}</p>
              <p className="text-muted-foreground">
                {FILE_WORDS.noRowsNextStep}
              </p>
            </div>
          ) : null}
          {isOther && hasRows ? (
            <>
              <section
                aria-label={FILE_WORDS.firstRows}
                className="flex flex-col gap-2 text-sm"
              >
                <h4 className="font-medium">{FILE_WORDS.firstRows}</h4>
                <ul className="flex flex-col gap-1 text-muted-foreground">
                  {found.map((each) => (
                    <li key={each.row} className="line-clamp-2 wrap-anywhere">
                      {startOf(each, hide)}
                    </li>
                  ))}
                </ul>
              </section>
              {mapping?.hasEdits ? (
                <ResetEdits checked={resetsEdits} onChange={onReset} />
              ) : null}
              <SubmitButton busy={busy} waits={needsReview}>
                {FILE_WORDS.otherSeparator}
              </SubmitButton>
            </>
          ) : null}
          {isOther || !hasRows || file.state === "stopped" ? null : (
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
                  aria-invalid={missing ? true : undefined}
                  value={headerRow === undefined ? null : `${headerRow}`}
                  onValueChange={(value: string) => {
                    keep({
                      separator: chosen,
                      headerRow: Number(value),
                      tried,
                    });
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
              {file.summary === null || headerAt === -1 ? null : (
                <p className="text-sm">
                  {rowsToAdd(
                    (file.summary.allRows ?? file.summary.rows) - headerAt - 1,
                  )}
                </p>
              )}
              {mapping?.hasEdits ? (
                <ResetEdits checked={resetsEdits} onChange={onReset} />
              ) : null}
              <SubmitButton busy={busy} waits={needsReview}>
                {FILE_WORDS.takeRow}
              </SubmitButton>
            </>
          )}
          {unsaved?.refused === undefined ? null : (
            <NotSaved id={`${id}-refused`} refused={unsaved.refused} />
          )}
          {children}
        </form>
      )}
    </div>
  );
}
