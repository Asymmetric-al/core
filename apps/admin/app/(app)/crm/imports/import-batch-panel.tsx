"use client";

import { runDetached } from "../../_lib/route-guards";

import { TenantLink } from "@asym/auth/tenant-navigation";
import {
  ImportRequestError,
  importApi,
  importBatchQueryKey,
  useActiveImport,
} from "@asym/database/hooks";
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
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";
import type { SubmitEvent } from "react";

import {
  IMPORT_KIND_ROWS,
  IMPORT_STATE_BADGES,
  IMPORT_STATE_LABELS,
  canCommit,
  canReverse,
  canStop,
  formatImportTotal,
  importProblemMessage,
  importProgressText,
  problemText,
  resumablePhase,
} from "./import-model";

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

const errorColumns: ColumnDef<ImportRowError>[] = [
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
    cell: ({ row }) => (
      <>
        <code className="font-mono text-xs">{row.original.code}</code>
        <span className="sr-only">: {problemText(row.original.code)}</span>
      </>
    ),
  },
];

function SummaryTable({
  expected,
  actual,
}: {
  expected: Summary | null;
  actual: Summary | null;
}) {
  if (!expected) {
    return null;
  }

  const totals = Object.entries(expected.totals);

  return (
    <div className="flex flex-col gap-4">
      <DataTableResponsive
        label="What the file holds"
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

          return (
            <div key={key} className="flex flex-col gap-1">
              <dt className="text-muted-foreground">
                Gift total, legal entity{" "}
                <span className="font-mono text-xs">
                  {total.entity.slice(0, 8)}
                </span>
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
          and start a new import.
        </AlertDescription>
      </Alert>
      <DataTableResponsive
        label="Rejected rows"
        config={importTable}
        columns={errorColumns}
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

  if (active.error) {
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

  const id = active.data?.batch_id;

  if (!id || id === batchId) {
    return null;
  }

  return (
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
  const queryClient = useQueryClient();
  const [reason, setReason] = useState("");

  const [error, setError] = useState<{
    message: string;
    status?: number;
  } | null>(null);

  const [busy, setBusy] = useState(false);

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();

    const trimmed = reason.trim();

    if (trimmed === "") {
      setError({
        message: "Give a reason. It is kept with the import's record.",
      });

      return;
    }

    setBusy(true);
    setError(null);

    try {
      const next = await run(trimmed);

      const queryKey = importBatchQueryKey(next.batch_id);
      await queryClient.cancelQueries({ queryKey, exact: true });
      queryClient.setQueryData(queryKey, next);
      setReason("");
    } catch (error_) {
      setError(
        error_ instanceof ImportRequestError
          ? error_
          : { message: "The import could not be changed." },
      );
      runDetached(
        queryClient.invalidateQueries({
          queryKey: importBatchQueryKey(batchId),
        }),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      noValidate
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        runDetached(submit(event));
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

function BatchActions({ status }: { status: Status }) {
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
        description="The counts and totals above are what will be written. Gifts are posted as recorded outside Asym, with no receipt and no email."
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
          <ReasonAction
            batchId={batchId}
            label="Reason for stopping"
            description="Ends this import for good and frees the way for the next one. People records it created that nothing else has touched since are archived; gifts and funds it already wrote stay. It can't be resumed."
            action="Stop this import"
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
      <ReasonAction
        batchId={batchId}
        label="Reason for reversing"
        description={`Archives only the people records nothing else has touched since. Gifts and funds stay. Possible until ${new Date(status.reverse_until).toLocaleDateString("en-US", { dateStyle: "long" })}.`}
        action="Reverse this import"
        run={(reason) =>
          importApi.reverse_import({
            p_batch_id: batchId,
            p_action: "reverse",
            p_reason: reason,
          })
        }
      />
    );
  }

  return null;
}

export function ImportBatchPanel({ status }: { status: Status }) {
  const progress = importProgressText(status);
  const problem = importProblemMessage(status);

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center gap-3">
          <CardTitle>Import batch</CardTitle>
          {status.discarded ? (
            <Badge variant="secondary">Discarded</Badge>
          ) : (
            <Badge variant={IMPORT_STATE_BADGES[status.state]}>
              {IMPORT_STATE_LABELS[status.state]}
            </Badge>
          )}
        </div>
        <CardDescription>
          <span className="font-mono text-xs">{status.batch_id}</span>
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        {progress ? (
          <p role="status" aria-live="polite" className="text-sm">
            {progress}
          </p>
        ) : null}
        {status.discard_at ? (
          <p className="text-sm text-muted-foreground">
            {`If nothing changes, this draft and its file can be discarded from ${new Date(status.discard_at).toLocaleDateString("en-US", { dateStyle: "long" })}.`}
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
        <SummaryTable expected={status.expected} actual={status.actual} />
        <RejectedRows
          key={`${status.batch_id}:${status.rejected}`}
          batchId={status.batch_id}
          status={status}
        />
        <BatchActions status={status} />
      </CardContent>
    </Card>
  );
}
