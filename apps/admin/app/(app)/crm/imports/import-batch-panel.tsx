"use client";

import {
  ImportRequestError,
  importApi,
  importBatchQueryKey,
} from "@asym/database/hooks";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@asym/ui/components/shadcn/card";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@asym/ui/components/shadcn/table";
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
  importProgressText,
  problemText,
  resumablePhase,
} from "./import-model";

import type { ImportRowError, Status, Summary } from "@asym/database/types";

function messageOf(error: unknown, fallback: string): string {
  return error instanceof ImportRequestError ? error.message : fallback;
}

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
      <Table>
        <TableCaption className="sr-only">What the file holds</TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead>Records</TableHead>
            <TableHead>In the file</TableHead>
            {actual ? <TableHead>Written to Core</TableHead> : null}
          </TableRow>
        </TableHeader>
        <TableBody>
          {IMPORT_KIND_ROWS.map(({ kind, label }) => (
            <TableRow key={kind}>
              <TableCell>{label}</TableCell>
              <TableCell>
                <span className="tabular-nums">{expected.counts[kind]}</span>
              </TableCell>
              {actual ? (
                <TableCell>
                  <span className="tabular-nums">{actual.counts[kind]}</span>
                </TableCell>
              ) : null}
            </TableRow>
          ))}
        </TableBody>
      </Table>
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
      setFailure(messageOf(error, "More rejected rows could not be read."));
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
      <Table>
        <TableCaption className="sr-only">Rejected rows</TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead>Row</TableHead>
            <TableHead>Problem</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={row.row_no}>
              <TableCell>
                <span className="tabular-nums">{row.row_no}</span>
              </TableCell>
              <TableCell>
                <code className="font-mono text-xs">{row.code}</code>
                <span className="sr-only">: {problemText(row.code)}</span>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {rows.length < status.rejected ? (
        <Button
          variant="outline"
          className="self-start"
          disabled={loading}
          onClick={() => {
            void loadMore();
          }}
        >
          Show more rejected rows
        </Button>
      ) : null}
      {failure ? <FieldError>{failure}</FieldError> : null}
    </div>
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
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();

    const trimmed = reason.trim();

    if (trimmed === "") {
      setError("Give a reason. It is kept with the import's record.");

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
      setError(messageOf(error_, "The import could not be changed."));
      void queryClient.invalidateQueries({
        queryKey: importBatchQueryKey(batchId),
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      noValidate
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        void submit(event);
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
        {error ? <FieldError>{error}</FieldError> : null}
      </Field>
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
    if (!canReverse(status, now) || !status.reverse_until) {
      return;
    }

    const remaining = Date.parse(status.reverse_until) - Date.now();

    const timer = window.setTimeout(
      () => setNow(Date.now()),
      Math.min(Math.max(remaining, 0), 2_147_483_647),
    );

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

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center gap-3">
          <CardTitle>Import batch</CardTitle>
          <Badge variant={IMPORT_STATE_BADGES[status.state]}>
            {IMPORT_STATE_LABELS[status.state]}
          </Badge>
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
        {status.problem ? (
          <Alert variant={status.state === "paused" ? "warning" : "default"}>
            <AlertTitle>
              {status.state === "paused"
                ? "The import stopped and is waiting"
                : "The import reported a problem"}
            </AlertTitle>
            <AlertDescription>
              {status.problem === "row_too_large_remaining_rows_unchecked" ? (
                <p>
                  A row exceeded the read limit. Later rows were not checked.
                  Shorten the row and start a new import.
                </p>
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
