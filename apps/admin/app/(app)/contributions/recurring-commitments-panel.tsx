"use client";

import { parseMoneyToMinorUnits } from "@asym/api/money";
import { StaffCommitment } from "@asym/api/donate/recurring-contract";
import type { StaffCommitmentRow } from "@asym/api/donate/recurring-contract";
import { ownApiFetch } from "@asym/database/own-api";
import { formatCents } from "@asym/missionary/components/money-units";
import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import { Card, CardContent } from "@asym/ui/components/shadcn/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@asym/ui/components/shadcn/collapsible";
import {
  Field,
  FieldError,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { Spinner } from "@asym/ui/components/shadcn/spinner";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, TriangleAlert } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import { z } from "zod";

import {
  isUnknownOutcome,
  readRouteAnswer,
  RefusedWrite,
  writeRoute,
} from "@/features/mission-control/route-answer";

const RECURRING_KEY = ["admin", "recurring-commitments"] as const;

const REASON_REQUIRED = "A reason of 3 to 500 characters is required.";

const listAnswer = z.object({
  commitments: z.array(StaffCommitment),
  canCancel: z.boolean(),
  canAdopt: z.boolean(),
});

const cancelAnswer = z.object({
  result: z.object({ outcome: z.string(), group_id: z.uuid() }),
});

const adoptAnswer = z.object({
  result: z.object({ outcome: z.string(), case_id: z.uuid() }),
});

const STATUS_LABELS: Record<StaffCommitmentRow["status"], string> = {
  pending: "Starting",
  active: "Active",
  past_due: "Past due",
  stop_pending: "Stop pending",
  cancelled: "Cancelled",
  not_started: "Not started",
};

const AMOUNT_STATUS = {
  failed: "The amount change failed. The monthly amount is unchanged.",
  pending: "Amount change pending. The last confirmed amount is shown.",
  uncertain:
    "Amount change unconfirmed. The last confirmed amount is shown. Check the subscription with the payment provider.",
};

const CASE_LABELS: Record<StaffCommitmentRow["cases"][number]["kind"], string> =
  {
    amount_mismatch: "Paid amount differs from the commitment",
    retry_fired_anyway: "Payment collected after the gift stopped",
    unexpected_period: "Payment for an unexpected month",
  };

const CANCELLABLE = new Set(["pending", "active", "past_due"]);

function formatGiftDate(value: string) {
  return new Date(`${value}T00:00:00Z`).toLocaleDateString("en-US", {
    day: "numeric",
    month: "long",
    timeZone: "UTC",
    year: "numeric",
  });
}

function statusVariant(status: StaffCommitmentRow["status"]) {
  if (status === "past_due") {
    return "destructive" as const;
  }

  return status === "active" ? ("success" as const) : ("outline" as const);
}

async function loadCommitments(donorId: string | undefined) {
  const query = donorId ? `?donorId=${encodeURIComponent(donorId)}` : "";

  const words = {
    refused: "Could not load monthly gifts.",
    unread: "Could not read the monthly gifts.",
  };

  let response: Response;

  try {
    response = await ownApiFetch(`/api/admin/recurring${query}`);
  } catch {
    throw new Error(words.unread);
  }

  if (response.status === 403) {
    return { commitments: [], canCancel: false, canAdopt: false };
  }

  return await readRouteAnswer(response, listAnswer, words);
}

export function RecurringCommitmentsPanel({
  donorId,
  title = "Monthly gifts",
}: {
  donorId?: string;
  title?: string;
}) {
  const [open, setOpen] = useState(false);

  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className="flex flex-col gap-3"
      data-testid="recurring-commitments-panel"
    >
      <CollapsibleTrigger
        render={
          <Button variant="outline" className="self-start">
            {title}
            <ChevronRight
              aria-hidden="true"
              className="transition-transform in-data-panel-open:rotate-90"
            />
          </Button>
        }
      />
      <CollapsibleContent>
        {open ? <RecurringCommitmentsList donorId={donorId} /> : null}
      </CollapsibleContent>
    </Collapsible>
  );
}

function RecurringCommitmentsList({ donorId }: { donorId?: string }) {
  const list = useQuery({
    queryKey: [...RECURRING_KEY, donorId ?? "all"],
    queryFn: () => loadCommitments(donorId),
  });

  if (list.isPending) {
    return <Skeleton className="h-24 w-full" />;
  }

  if (list.isError) {
    return (
      <Alert variant="destructive">
        <TriangleAlert aria-hidden="true" />
        <AlertDescription>{list.error.message}</AlertDescription>
      </Alert>
    );
  }

  const { commitments, canCancel, canAdopt } = list.data;

  if (commitments.length === 0) {
    return <p className="text-sm text-muted-foreground">No monthly gifts.</p>;
  }

  return (
    <div className="flex flex-col gap-3">
      {commitments.map((commitment) => (
        <CommitmentCard
          key={commitment.group_id}
          commitment={commitment}
          canCancel={canCancel}
          canAdopt={canAdopt}
        />
      ))}
    </div>
  );
}

function CommitmentCard({
  commitment,
  canCancel,
  canAdopt,
}: {
  commitment: StaffCommitmentRow;
  canCancel: boolean;
  canAdopt: boolean;
}) {
  const titleId = useId();
  const label = commitment.lines.map((line) => line.label).join(", ");

  const stopFailed =
    commitment.status === "stop_pending" && commitment.stop_failed;

  return (
    <Card role="group" aria-labelledby={titleId}>
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p id={titleId} className="text-sm font-medium text-foreground">
              {formatCents(commitment.amount_cents, commitment.currency)} a
              month · {label}
            </p>
            <div className="flex flex-wrap gap-2">
              <Badge
                variant={
                  stopFailed ? "destructive" : statusVariant(commitment.status)
                }
              >
                {stopFailed ? "Stop failed" : STATUS_LABELS[commitment.status]}
              </Badge>
              {commitment.invoice_status === "payment_failed" ? (
                <Badge variant="destructive">Last payment failed</Badge>
              ) : null}
              {commitment.needs_proof ? (
                <Badge variant="warning">Needs proof</Badge>
              ) : null}
              {commitment.ctrl_state === "managed" ? null : (
                <Badge variant="warning">Not controlled by Core</Badge>
              )}
            </div>
          </div>
          {commitment.status === "stop_pending" ? (
            <p role="status">
              Payments may continue until the payment provider confirms the
              stop.
            </p>
          ) : null}
          {commitment.amount_change ? (
            <p role="status">{AMOUNT_STATUS[commitment.amount_change]}</p>
          ) : null}
          <p className="text-sm text-muted-foreground">
            {commitment.next_date
              ? `Next gift ${formatGiftDate(commitment.next_date)}`
              : `Gift day ${formatGiftDate(commitment.anchor_date)}`}
          </p>
        </div>
        {commitment.cases.map((invoiceCase) => (
          <div key={invoiceCase.case_id} className="flex flex-col gap-3">
            <p className="text-sm text-foreground">
              {CASE_LABELS[invoiceCase.kind]}: paid{" "}
              {formatCents(invoiceCase.paid_cents, invoiceCase.currency)}
              {invoiceCase.expected_cents === null
                ? ""
                : `, expected ${formatCents(invoiceCase.expected_cents, invoiceCase.currency)}`}
            </p>
            {canAdopt ? (
              <AdoptCaseForm
                caseId={invoiceCase.case_id}
                commitment={commitment}
                paidCents={invoiceCase.paid_cents}
              />
            ) : null}
          </div>
        ))}
        {canCancel &&
        (CANCELLABLE.has(commitment.status) || stopFailed) &&
        commitment.ctrl_state === "managed" ? (
          <CancelCommitmentForm commitment={commitment} />
        ) : null}
      </CardContent>
    </Card>
  );
}

function useReasonField() {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);

  const check = () => {
    const trimmed = reason.trim();

    if (trimmed.length < 3 || trimmed.length > 500) {
      setError(REASON_REQUIRED);

      return null;
    }

    setError(null);

    return trimmed;
  };

  return { reason, setReason, error, setError, check };
}

function ReasonField({
  label,
  field,
}: {
  label: string;
  field: ReturnType<typeof useReasonField>;
}) {
  const id = useId();

  return (
    <Field data-invalid={Boolean(field.error)}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Textarea
        id={id}
        aria-invalid={Boolean(field.error)}
        aria-describedby={field.error ? `${id}-error` : undefined}
        value={field.reason}
        onChange={(event) => {
          field.setReason(event.target.value);
          field.setError(null);
        }}
      />
      <FieldError
        id={`${id}-error`}
        errors={field.error ? [{ message: field.error }] : []}
      />
    </Field>
  );
}

function SubmitButton({
  pending,
  idle,
  busy,
}: {
  pending: boolean;
  idle: string;
  busy: string;
}) {
  return (
    <div className="flex justify-end">
      <span role="status" className="sr-only">
        {pending ? busy : ""}
      </span>
      <Button
        type="submit"
        disabled={pending}
        focusableWhenDisabled={pending}
        aria-busy={pending || undefined}
      >
        {pending ? (
          <>
            <Spinner aria-hidden="true" data-icon="inline-start" />
            {busy}
          </>
        ) : (
          idle
        )}
      </Button>
    </div>
  );
}

function CancelCommitmentForm({
  commitment,
}: {
  commitment: StaffCommitmentRow;
}) {
  const queryClient = useQueryClient();
  const field = useReasonField();
  const [requestKey] = useState(() => crypto.randomUUID());

  const cancel = useMutation({
    mutationFn: (reason: string) =>
      writeRoute(
        () =>
          ownApiFetch(
            `/api/admin/recurring/${encodeURIComponent(commitment.group_id)}/cancel`,
            {
              body: JSON.stringify({ reason, revision: commitment.revision }),
              headers: {
                "content-type": "application/json",
                "idempotency-key": requestKey,
              },
              method: "POST",
            },
          ),
        cancelAnswer,
        { refused: "Could not cancel the monthly gift." },
      ),
    onError(error) {
      if (
        isUnknownOutcome(error) ||
        (error instanceof RefusedWrite && error.status === 409)
      ) {
        void queryClient.invalidateQueries({ queryKey: RECURRING_KEY });
      }
    },
    async onSuccess({ result }) {
      field.setReason("");
      toast.success(
        result.outcome === "already_ended"
          ? "This monthly gift has already ended."
          : "Stop requested. Payments may continue until the provider confirms.",
      );
      await queryClient.invalidateQueries({ queryKey: RECURRING_KEY });
    },
  });

  return (
    <form
      noValidate
      className="flex flex-col gap-3 border-t pt-4"
      onSubmit={(event) => {
        event.preventDefault();

        const reason = field.check();

        if (reason && !cancel.isPending) {
          cancel.mutate(reason);
        }
      }}
    >
      <ReasonField label="Reason to cancel" field={field} />
      {cancel.isError ? (
        <Alert variant="destructive">
          <TriangleAlert aria-hidden="true" />
          <AlertDescription>{cancel.error.message}</AlertDescription>
        </Alert>
      ) : null}
      <SubmitButton
        pending={cancel.isPending}
        idle={
          commitment.status === "stop_pending"
            ? "Retry stop"
            : "Cancel monthly gift"
        }
        busy="Requesting stop…"
      />
    </form>
  );
}

function AdoptCaseForm({
  caseId,
  commitment,
  paidCents,
}: {
  caseId: string;
  commitment: StaffCommitmentRow;
  paidCents: number;
}) {
  const queryClient = useQueryClient();
  const field = useReasonField();
  const [amountError, setAmountError] = useState<string | null>(null);
  const single = commitment.lines.length === 1;

  const [amounts, setAmounts] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      commitment.lines.map((line) => [
        line.line_id,
        ((single ? paidCents : line.amount_cents) / 100).toFixed(2),
      ]),
    ),
  );

  const adopt = useMutation({
    mutationFn: (input: {
      lines: { line_id: string; amount_cents: number }[];
      reason: string;
    }) =>
      writeRoute(
        () =>
          ownApiFetch(
            `/api/admin/recurring/invoice-cases/${encodeURIComponent(caseId)}/adopt`,
            {
              body: JSON.stringify(input),
              headers: { "content-type": "application/json" },
              method: "POST",
            },
          ),
        adoptAnswer,
        { refused: "Could not adopt the payment." },
      ),
    async onSuccess() {
      field.setReason("");
      toast.success("Payment adopted as a gift.");
      await queryClient.invalidateQueries({ queryKey: RECURRING_KEY });
    },
  });

  const readLines = () => {
    try {
      const lines = commitment.lines.map((line) => ({
        line_id: line.line_id,
        amount_cents: parseMoneyToMinorUnits(
          amounts[line.line_id] ?? "",
          commitment.currency,
        ),
      }));

      if (lines.some((line) => line.amount_cents <= 0)) {
        throw new Error("positive");
      }

      setAmountError(null);

      return lines;
    } catch {
      setAmountError("Enter an amount above zero for each line.");

      return null;
    }
  };

  return (
    <form
      noValidate
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();

        const lines = readLines();
        const reason = field.check();

        if (lines && reason && !adopt.isPending) {
          adopt.mutate({ lines, reason });
        }
      }}
    >
      {commitment.lines.map((line) => (
        <AmountField
          key={line.line_id}
          label={`Amount for ${line.label}`}
          value={amounts[line.line_id] ?? ""}
          invalid={Boolean(amountError)}
          onChange={(value) => {
            setAmounts((current) => ({ ...current, [line.line_id]: value }));
            setAmountError(null);
          }}
        />
      ))}
      {amountError ? (
        <p className="text-sm text-destructive">{amountError}</p>
      ) : null}
      <ReasonField label="Reason to adopt" field={field} />
      {adopt.isError ? (
        <Alert variant="destructive">
          <TriangleAlert aria-hidden="true" />
          <AlertDescription>{adopt.error.message}</AlertDescription>
        </Alert>
      ) : null}
      <SubmitButton
        pending={adopt.isPending}
        idle="Adopt as gift"
        busy="Adopting…"
      />
    </form>
  );
}

function AmountField({
  label,
  value,
  invalid,
  onChange,
}: {
  label: string;
  value: string;
  invalid: boolean;
  onChange: (value: string) => void;
}) {
  const id = useId();

  return (
    <Field data-invalid={invalid}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input
        id={id}
        inputMode="decimal"
        aria-invalid={invalid}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </Field>
  );
}
