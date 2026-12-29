"use client";

import { runDetached } from "../../_lib/route-guards";

import { TenantLink } from "@asym/auth/tenant-navigation";
import {
  ImportRequestError,
  importApi,
  useActiveImport,
} from "@asym/database/hooks";
import { readKeptLoad } from "@asym/database/load-failure";
import { DataGridRefreshNotice } from "@asym/ui/components/data-grid-panel";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button, ButtonLink } from "@asym/ui/components/shadcn/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@asym/ui/components/shadcn/card";
import { DataTableResponsive } from "@asym/ui/components/shadcn/data-table";
import type { ColumnDef } from "@asym/ui/components/shadcn/data-table";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import { Copy } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { RefObject } from "react";
import { toast } from "sonner";

import { ImportAddressConfirmation } from "./import-address-confirmation";
import { ImportConfirmDialog } from "./import-confirm-dialog";
import {
  IMPORT_KIND_ROWS,
  IMPORT_STATE_BADGES,
  IMPORT_STATE_LABELS,
  canCommit,
  canConfirmAddresses,
  canReverse,
  canStop,
  formatImportDay,
  formatImportTotal,
  importEntityLabel,
  importProblemMessage,
  importProgressText,
  problemText,
  resumablePhase,
  reversalRows,
} from "./import-model";
import { rowProblem, rowValue } from "./import-row-problem";
import { useImportCommand } from "./use-import-command";

import type { ImportRowError, Status, Summary } from "@asym/database/types";

const importTable = {
  enableRowSelection: false,
  enableFilters: false,
  enablePagination: false,
  manualPagination: true,
  enableSorting: false,
  enableColumnVisibility: false,
  enableKeyboardNavigation: false,
  enableViewToggle: false,
  mobileBreakpoint: 0,
};

interface CountRow {
  kind: keyof Summary["counts"];
  label: string;
  expected: number;
  actual: number | undefined;
}

const fileColumns: ColumnDef<CountRow>[] = [
  { accessorKey: "label", header: "Records" },
  {
    accessorKey: "expected",
    header: "In the file",
    cell: ({ row }) => (
      <span className="tabular-nums">{row.original.expected}</span>
    ),
  },
];

const processedColumns: ColumnDef<CountRow>[] = [
  ...fileColumns,
  {
    accessorKey: "actual",
    header: "Processed",
    cell: ({ row }) => (
      <span className="tabular-nums">{row.original.actual}</span>
    ),
  },
];

const reversalColumns: ColumnDef<ReturnType<typeof reversalRows>[number]>[] = [
  { accessorKey: "label", header: "Result" },
  {
    accessorKey: "records",
    header: "Records",
    cell: ({ row }) => (
      <span className="tabular-nums">{row.original.records}</span>
    ),
  },
];

function RowProblem({
  error,
  source,
}: {
  error: ImportRowError;
  source: string | null;
}) {
  const value = rowValue(error);

  return (
    <div className="flex flex-col gap-1 wrap-anywhere whitespace-normal">
      <p>{rowProblem(error, source)}</p>
      {value.shown === null ? null : (
        <p>
          In the file:{" "}
          <code dir="ltr" className="font-mono text-xs">
            {value.shown}
          </code>
        </p>
      )}
      {value.hidden ? (
        <p className="text-muted-foreground">
          {`What the file says isn't shown here. Look at row ${error.row_no} in your file.`}
        </p>
      ) : null}
      <code className="font-mono text-xs text-muted-foreground">
        {error.code}
      </code>
    </div>
  );
}

function errorColumns(source: string | null): ColumnDef<ImportRowError>[] {
  return [
    {
      accessorKey: "row_no",
      header: "Row",
      cell: ({ row }) => (
        <span className="tabular-nums">{row.original.row_no}</span>
      ),
    },
    {
      accessorKey: "code",
      header: "Problem",
      cell: ({ row }) => <RowProblem error={row.original} source={source} />,
    },
  ];
}

function ReversalTable({ status }: { status: Status }) {
  if (!status.reversal) {
    return status.state === "reversed" ? (
      <p className="text-sm text-muted-foreground">
        This import was reversed. We can’t show what happened to its records
        right now. Reload the page in a few minutes.
      </p>
    ) : null;
  }

  const label = "What happened to its records";

  return (
    <div className="flex flex-col gap-3">
      <h2 className="text-sm font-medium">{label}</h2>
      <DataTableResponsive
        label={label}
        config={importTable}
        columns={reversalColumns}
        data={reversalRows(status)}
        getRowId={(row) => row.label}
      />
      {status.reversal.people_kept > 0 ? (
        <p className="text-sm text-muted-foreground">
          Kept people have been used or changed in Core since the import. A gift
          from this same file counts.
        </p>
      ) : null}
    </div>
  );
}

function SummaryTable({ status }: { status: Status }) {
  const { expected, actual } = status;
  const undone = status.reversal !== null || status.state === "reversed";

  if (!expected) {
    return null;
  }

  const totals = Object.entries(expected.totals);

  const tableLabel = undone
    ? "What this import had brought in"
    : "What the file holds";

  return (
    <div className="flex flex-col gap-4">
      {undone ? <h2 className="text-sm font-medium">{tableLabel}</h2> : null}
      <DataTableResponsive
        label={tableLabel}
        config={importTable}
        columns={actual ? processedColumns : fileColumns}
        data={IMPORT_KIND_ROWS.map(({ kind, label }) => ({
          kind,
          label,
          expected: expected.counts[kind],
          actual: actual?.counts[kind],
        }))}
        getRowId={(row) => row.kind}
      />
      <dl className="grid gap-2 text-sm sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <dt className="text-muted-foreground">New records</dt>
          <dd className="tabular-nums">{expected.created}</dd>
        </div>
        <div className="flex flex-col gap-1">
          <dt className="text-muted-foreground">Already in Core</dt>
          <dd className="tabular-nums">{expected.unchanged}</dd>
        </div>
        {totals.map(([key, amount]) => {
          const total = formatImportTotal(key, amount);

          const entity = importEntityLabel(status.legal_entities, total.entity);

          return (
            <div key={key} className="flex flex-col gap-1">
              <dt className="wrap-anywhere text-muted-foreground">
                {`Gift total, ${entity.name ?? "legal entity"}`}
                {entity.shortId === null ? null : (
                  <>
                    {" "}
                    <span className="font-mono text-xs">{entity.shortId}</span>
                  </>
                )}
              </dt>
              <dd className="tabular-nums">{total.amount}</dd>
            </div>
          );
        })}
      </dl>
    </div>
  );
}

function RejectedRows({
  batchId,
  status,
}: {
  batchId: string;
  status: Status;
}) {
  const [more, setMore] = useState<ImportRowError[]>([]);
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const rows = [...status.errors, ...more];
  const last = rows.at(-1);
  const columns = useMemo(() => errorColumns(status.source), [status.source]);

  if (status.rejected === 0) {
    return null;
  }

  async function loadMore() {
    if (!last) {
      return;
    }

    setLoading(true);
    setFailure(null);

    try {
      const page = await importApi.read_import_batch({
        p_batch_id: batchId,
        p_after: last.row_no,
      });

      setMore((current) => [...current, ...page.errors]);
    } catch (error) {
      setFailure(
        error instanceof ImportRequestError
          ? error.message
          : "More rejected rows could not be read.",
      );
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <Alert variant="destructive">
        <AlertTitle>
          {status.rejected === 1
            ? "The file has 1 rejected row"
            : `The file has ${status.rejected} rejected rows`}
        </AlertTitle>
        <AlertDescription>
          Nothing can be imported until the file is fixed. Correct these rows
          and start a new import. A row can have more than one problem, so check
          the file again after you fix it.
        </AlertDescription>
      </Alert>
      <DataTableResponsive
        label="Rejected rows"
        config={importTable}
        columns={columns}
        data={rows}
        getRowId={(row) => String(row.row_no)}
      />
      {rows.length < status.rejected ? (
        <Button
          variant="outline"
          className="self-start"
          disabled={loading}
          onClick={() => {
            runDetached(loadMore());
          }}
        >
          Show more rejected rows
        </Button>
      ) : null}
      {failure ? <FieldError>{failure}</FieldError> : null}
    </div>
  );
}

export function ActiveImportNotice({ batchId }: { batchId?: string }) {
  const active = useActiveImport();
  const { data, loadError, refreshError } = readKeptLoad(active);

  if (loadError) {
    return (
      <Alert variant="destructive">
        <AlertTitle>Could not check for an existing import</AlertTitle>
        <AlertDescription>
          <Button
            type="button"
            variant="outline"
            onClick={() => runDetached(active.refetch())}
          >
            Try again
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  const id = data?.batch_id;

  if (!id || id === batchId) {
    if (refreshError) {
      return (
        <DataGridRefreshNotice
          className="px-0"
          error={{
            title: "Couldn’t check for an existing import",
            message:
              "This is the last check. Any new import may be out of date.",
            onRetry: () => {
              runDetached(active.refetch());
            },
          }}
        />
      );
    }

    return null;
  }

  return (
    <>
      {refreshError ? (
        <DataGridRefreshNotice
          className="px-0"
          error={{
            title: "Couldn’t check for an existing import",
            message:
              "This is the last check. The open import below may be out of date.",
            onRetry: () => {
              runDetached(active.refetch());
            },
          }}
        />
      ) : null}
      <Alert role="status">
        <AlertTitle>An import is still open</AlertTitle>
        <AlertDescription>
          <p>
            You can check a new file, but the current import or reversal must
            finish before you can import or reverse another batch.
          </p>
          <ButtonLink
            variant="outline"
            render={<TenantLink href={`/crm/imports?batch=${id}`} />}
          >
            Open current import
          </ButtonLink>
        </AlertDescription>
      </Alert>
    </>
  );
}

function ReasonAction({
  batchId,
  label,
  description,
  action,
  run,
}: {
  batchId: string;
  label: string;
  description: string;
  action: string;
  run: (reason: string) => Promise<Status>;
}) {
  const id = useId();

  const { reason, setReason, busy, error, submit } = useImportCommand(
    batchId,
    run,
  );

  return (
    <form
      noValidate
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        runDetached(submit());
      }}
    >
      <Field data-invalid={error ? true : undefined}>
        <FieldLabel htmlFor={id}>{label}</FieldLabel>
        <Textarea
          id={id}
          value={reason}
          maxLength={500}
          aria-invalid={error ? true : undefined}
          onChange={(event) => setReason(event.target.value)}
        />
        <FieldDescription>{description}</FieldDescription>
        {error ? <FieldError>{error.message}</FieldError> : null}
      </Field>
      {error?.status === 409 ? <ActiveImportNotice batchId={batchId} /> : null}
      <Button type="submit" className="self-start" disabled={busy}>
        {action}
      </Button>
    </form>
  );
}

function BatchActions({
  status,
  titleRef,
}: {
  status: Status;
  titleRef: RefObject<HTMLElement | null>;
}) {
  const batchId = status.batch_id;
  const phase = resumablePhase(status);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    let timer: number | undefined;

    if (canReverse(status, now) && status.reverse_until) {
      const remaining = Date.parse(status.reverse_until) - Date.now();

      timer = window.setTimeout(
        () => setNow(Date.now()),
        Math.min(Math.max(remaining, 0), 2_147_483_647),
      );
    }

    return () => window.clearTimeout(timer);
  }, [status, now]);

  if (canCommit(status) && status.digest && status.expected) {
    const digest = status.digest;
    const expected = status.expected;

    return (
      <ReasonAction
        batchId={batchId}
        label="Reason for importing"
        description="The counts and totals above are what will be written. Gifts are posted as recorded outside Asym, with no receipt and no email. Once it has started, you can say whether its donors may claim online accounts."
        action="Import these records"
        run={(reason) =>
          importApi.commit_import({
            p_batch_id: batchId,
            p_digest: digest,
            p_expected: expected,
            p_reason: reason,
          })
        }
      />
    );
  }

  if (phase) {
    return (
      <div className="flex flex-col gap-6">
        <ReasonAction
          batchId={batchId}
          label="Reason for resuming"
          description="The import carries on where it stopped, under your assignment. Nothing already written is written again."
          action="Resume"
          run={(reason) =>
            importApi.resume_import({
              p_batch_id: batchId,
              p_phase: phase,
              p_reason: reason,
            })
          }
        />
        {canStop(status) ? (
          <ImportConfirmDialog
            key="stop"
            batchId={batchId}
            trigger="Stop this import"
            title="Stop this import for good?"
            description="Frees the way for the next import. People this import added are archived, unless something else in Core has used them since. Gifts and funds it already wrote stay. It can't be resumed."
            action="Stop import"
            conflictNotice={<ActiveImportNotice batchId={batchId} />}
            focusAfterRef={titleRef}
            run={(reason) =>
              importApi.reverse_import({
                p_batch_id: batchId,
                p_action: "stop",
                p_reason: reason,
              })
            }
          />
        ) : null}
      </div>
    );
  }

  if (canReverse(status, now) && status.reverse_until) {
    return (
      <div className="flex flex-col gap-3">
        <p className="text-sm text-muted-foreground">
          {`Wrong file? You can archive the people it added until ${formatImportDay(status.reverse_until)}.`}
        </p>
        <ImportConfirmDialog
          key="reverse"
          batchId={batchId}
          trigger="Prepare reversal"
          title="Archive the people this import added?"
          description="Only people nothing else in Core has used since are archived. Gifts and funds stay. Donors who have already claimed their record keep it. Nobody else from this import can claim."
          action="Archive untouched people"
          conflictNotice={<ActiveImportNotice batchId={batchId} />}
          focusAfterRef={titleRef}
          run={(reason) =>
            importApi.reverse_import({
              p_batch_id: batchId,
              p_action: "reverse",
              p_reason: reason,
            })
          }
        />
      </div>
    );
  }

  return null;
}

async function copyImportId(batchId: string) {
  try {
    await navigator.clipboard.writeText(batchId);
    toast.success("Import ID copied");
  } catch {
    toast.error("Could not copy to clipboard");
  }
}

export function ImportBatchPanel({ status }: { status: Status }) {
  const titleRef = useRef<HTMLDivElement>(null);
  const progress = importProgressText(status);
  const problem = importProblemMessage(status);

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center gap-3 wrap-anywhere">
          <CardTitle ref={titleRef} tabIndex={-1}>
            {status.source === null ? "Import" : `Import from ${status.source}`}
          </CardTitle>
          {status.discarded ? (
            <Badge variant="secondary">Discarded</Badge>
          ) : (
            <Badge variant={IMPORT_STATE_BADGES[status.state]}>
              {IMPORT_STATE_LABELS[status.state]}
            </Badge>
          )}
        </div>
        {status.created_at === null ? null : (
          <CardDescription>{`Started ${formatImportDay(status.created_at)}`}</CardDescription>
        )}
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="self-start justify-self-start"
          onClick={() => runDetached(copyImportId(status.batch_id))}
        >
          <Copy aria-hidden="true" />
          Copy import ID
        </Button>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        {progress ? (
          <div className="flex flex-col gap-1">
            <p role="status" aria-live="polite" className="text-sm">
              {progress}
            </p>
            <p className="text-sm text-muted-foreground">
              Core works through imports in turns, at least every 10 minutes.
              You can leave this page.
            </p>
          </div>
        ) : null}
        {status.discard_at ? (
          <p className="text-sm text-muted-foreground">
            {`If nothing changes, this draft and its file can be discarded from ${formatImportDay(status.discard_at)}.`}
          </p>
        ) : null}
        {status.problem ? (
          <Alert variant={status.state === "paused" ? "warning" : "default"}>
            <AlertTitle>
              {status.state === "paused"
                ? "The import stopped and is waiting"
                : "The import reported a problem"}
            </AlertTitle>
            <AlertDescription>
              {problem ? (
                <p>{problem}</p>
              ) : (
                <>
                  <code className="font-mono text-xs">{status.problem}</code>
                  <span className="sr-only">
                    : {problemText(status.problem)}
                  </span>
                </>
              )}
            </AlertDescription>
          </Alert>
        ) : null}
        {status.state === "stopped" ? (
          <Alert>
            <AlertTitle>This import was stopped</AlertTitle>
            <AlertDescription>
              People records it created that nothing else had touched were
              archived; gifts and funds it wrote stay. It can&apos;t be resumed.
              Start a new import to bring in the rest.
            </AlertDescription>
          </Alert>
        ) : null}
        {status.state === "reversing" ? null : (
          <ReversalTable status={status} />
        )}
        <SummaryTable status={status} />
        <RejectedRows
          key={`${status.batch_id}:${status.rejected}`}
          batchId={status.batch_id}
          status={status}
        />
        <BatchActions status={status} titleRef={titleRef} />
        {canConfirmAddresses(status) ? (
          <ImportAddressConfirmation status={status} />
        ) : null}
      </CardContent>
    </Card>
  );
}
