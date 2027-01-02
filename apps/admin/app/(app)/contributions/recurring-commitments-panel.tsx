"use client";

import { runDetached } from "../_lib/route-guards";

import { PROCESSING_FEE_NAME } from "@asym/api/donate/fee-policy";
import { minorUnitExponent, parseMoneyToMinorUnits } from "@asym/api/money";
import {
  pauseStanding,
  StaffAdoption,
  StaffCommitment,
} from "@asym/api/donate/recurring-contract";
import type {
  StaffAllocation,
  StaffCommitmentRow,
} from "@asym/api/donate/recurring-contract";
import { TenantFragmentLink, TenantLink } from "@asym/auth/tenant-navigation";
import { readKeptLoad, useListLoadOptions } from "@asym/database/load-failure";
import { ownApiFetch } from "@asym/database/own-api";
import {
  formatCents,
  moneyCurrency,
} from "@asym/missionary/components/money-units";
import { useAsymForm } from "@asym/ui/components/primitives/tanstack-form";
import { DataGridRefreshNotice } from "@asym/ui/components/data-grid-panel";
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

import { ASKED_TO_BE_ANONYMOUS } from "./hub-model";
import { invalidateContributionOperationQueries } from "./contribution-detail-query";
import { useSingleFlight } from "./single-flight";

import {
  isUnknownOutcome,
  readRoute,
  RefusedWrite,
  writeRoute,
} from "@/features/mission-control/route-answer";

const RECURRING_KEY = ["admin", "recurring-commitments"] as const;

const REASON_REQUIRED = "A reason of 3 to 500 characters is required.";

const listAnswer = z.object({
  commitments: z.array(StaffCommitment),
  nextCursor: z.guid().optional(),
  canCancel: z.boolean(),
  canAdopt: z.boolean(),
});

const STOP_OUTCOMES = [
  "stop_requested",
  "already_stopping",
  "already_ended",
  "stop_recorded",
] as const;

const cancelAnswer = z.object({
  result: z.object({ outcome: z.enum(STOP_OUTCOMES), group_id: z.guid() }),
});

const adoptAnswer = z.object({
  result: StaffAdoption,
});

const STATUS_LABELS: Record<StaffCommitmentRow["status"], string> = {
  pending: "Starting",
  active: "Active",
  past_due: "Past due",
  stop_pending: "Stop pending",
  cancelled: "Cancelled",
  not_started: "Not started",
};

const CONTROL_LABELS = {
  control_lost: "Can’t stop payments here",
  quarantined: "View only",
};

const AMOUNT_STATUS = {
  failed: "The amount change failed. The monthly amount is unchanged.",
  pending: "Amount change pending. The last confirmed amount is shown.",
  uncertain:
    "Amount change unconfirmed. The last confirmed amount is shown. Check the subscription with the payment provider.",
};

const SKIP_STATUS = {
  requested: (date: string) =>
    `The donor asked to skip the gift on ${date}. It is not set yet.`,
  confirmed: (date: string) =>
    `The gift on ${date} will be skipped, as the donor asked. It is set at the payment provider.`,
  uncertain: (date: string) =>
    `The donor asked to skip the gift on ${date}. We could not confirm it. Check the subscription with the payment provider.`,
  failed: (date: string) =>
    `The donor asked to skip the gift on ${date}, but the skip failed. The gift is still planned.`,
};

function formatGiftDate(value: string) {
  return new Date(`${value}T00:00:00Z`).toLocaleDateString("en-US", {
    day: "numeric",
    month: "long",
    timeZone: "UTC",
    year: "numeric",
  });
}

const RESUME_BLOCKED = new Map([
  ["account_disconnected", "the payment account is disconnected"],
  ["card_missing", "the subscription has no card"],
  ["card_expired", "the card has expired"],
  ["collection_changed", "the subscription was changed outside this system"],
  ["subscription_inactive", "the subscription is no longer active"],
]);

type GiftPause = NonNullable<StaffCommitmentRow["pause"]>;

const PAUSE_STATUS: Record<GiftPause["state"], (pause: GiftPause) => string> = {
  requested: () =>
    "The donor asked to pause this gift. It is not set at the payment provider yet.",
  paused: ({ starts_on: start, resumes_on: end, confirming }) => {
    const from = start ? ` from ${formatGiftDate(start)}` : "";

    if (end && confirming) {
      return `Paused by the donor${from}. Resumes on ${formatGiftDate(end)}. This change is not confirmed at the payment provider yet.`;
    }

    return end
      ? `Paused by the donor${from}. Resumes on ${formatGiftDate(end)}.`
      : `Paused by the donor${from}, until the donor resumes it.`;
  },
  uncertain: () =>
    "The donor asked to pause this gift. We could not confirm it. Check the subscription with the payment provider.",
  failed: () =>
    "The donor asked to pause this gift, but the pause failed. The next gift is still planned.",
  resume_requested: () =>
    "The gift is about to start again. It is not confirmed at the payment provider yet.",
  resume_uncertain: () =>
    "The gift should have started again. We could not confirm it. Check the subscription with the payment provider.",
  resume_blocked: ({ reason, resumes_on: end }) => {
    const why =
      RESUME_BLOCKED.get(reason ?? "") ?? "it could not be started again";

    return end
      ? `Paused by the donor. Resumes on ${formatGiftDate(end)}, but it cannot start again yet: ${why}.`
      : `The pause is over, but the gift is still paused: ${why}.`;
  },
  changed: ({ provider_paused: paused }) =>
    paused
      ? "This gift is paused at the payment provider, outside this system. No gifts are collected while it is paused."
      : "The subscription was changed at the payment provider, outside this system. Check whether it collects gifts.",
};

const CASE_LABELS: Record<StaffCommitmentRow["cases"][number]["kind"], string> =
  {
    amount_mismatch: "Paid amount differs from the commitment",
    retry_fired_anyway: "Payment collected after the gift stopped",
    unexpected_period: "Payment for an unexpected month",
    skipped_date_paid: "Payment for a date the donor asked to skip",
    paused_date_paid: "Payment for a date the donor had paused",
  };

export type MonthlyGiftsView = "all" | "stopping";

const CANCELLABLE = new Set(["pending", "active", "past_due"]);

const STOP_REQUESTED =
  "Stop requested. Payments may continue until the provider confirms.";

const STOP_TOASTS = {
  already_ended: "This monthly gift has already ended.",
  already_stopping: STOP_REQUESTED,
  stop_recorded:
    "Stop recorded. Core cannot send it while the account is outside its control. Payments may continue. Confirm the stop with the payment provider.",
  stop_requested: STOP_REQUESTED,
} satisfies Record<(typeof STOP_OUTCOMES)[number], string>;

function stopLabel(recordOnly: boolean, status: string) {
  if (recordOnly) {
    return "Record stop";
  }

  return status === "stop_pending" ? "Retry stop" : "Cancel monthly gift";
}

function shouldRefresh(error: Error) {
  return (
    isUnknownOutcome(error) ||
    (error instanceof RefusedWrite && error.status === 409)
  );
}

function statusVariant(status: StaffCommitmentRow["status"]) {
  if (status === "past_due") {
    return "destructive" as const;
  }

  return status === "active" ? ("success" as const) : ("outline" as const);
}

const STANDING_BADGES = {
  paused: { label: "Paused", variant: "outline" },
  unconfirmed: { label: "Unconfirmed", variant: "warning" },
} as const;

function statusBadge({ status, stop_failed, pause }: StaffCommitmentRow) {
  if (status === "stop_pending" && stop_failed) {
    return { label: "Stop failed", variant: "destructive" as const };
  }

  const standing = status === "active" ? pauseStanding(pause) : null;

  return standing
    ? STANDING_BADGES[standing]
    : { label: STATUS_LABELS[status], variant: statusVariant(status) };
}

function loadCommitments(
  donorId: string | undefined,
  stopping: boolean,
  after: string | undefined,
  signal: AbortSignal,
) {
  const query = new URLSearchParams();

  if (donorId) {
    query.set("donorId", donorId);
  }

  if (stopping) {
    query.set("status", "stop_pending");
  }

  if (after) {
    query.set("after", after);
  }

  return readRoute(
    () =>
      ownApiFetch(`/api/admin/recurring${query.size ? `?${query}` : ""}`, {
        signal,
      }),
    listAnswer,
    {
      refused: "Could not load monthly gifts.",
      unread: "Could not read the monthly gifts.",
    },
  );
}

function useCommitmentsList(
  donorId: string | undefined,
  stopping: boolean,
  after: string | undefined,
) {
  const baseKey = [
    ...RECURRING_KEY,
    donorId ?? "all",
    stopping ? "stopping" : "every",
  ] as const;

  const loadOptions = useListLoadOptions(baseKey, 0);

  const list = useQuery({
    queryKey: [
      ...RECURRING_KEY,
      donorId ?? "all",
      stopping ? "stopping" : "every",
      after,
    ],
    queryFn: ({ signal }) => loadCommitments(donorId, stopping, after, signal),
    refetchOnMount: "always",
    refetchInterval: ({ state }) =>
      state.data?.commitments.some(
        (gift) =>
          gift.ctrl_state === "managed" &&
          ((gift.status === "stop_pending" && !gift.stop_failed) ||
            gift.amount_change === "pending" ||
            gift.skip?.state === "requested" ||
            gift.pause?.state === "requested" ||
            gift.pause?.confirming === true ||
            gift.pause?.state === "resume_requested" ||
            (gift.status === "pending" && !gift.has_subscription)),
      )
        ? 5000
        : false,
    ...loadOptions,
  });

  return { list, kept: readKeptLoad(list) };
}

function invoiceFee(
  commitment: StaffCommitmentRow,
  invoice: StaffCommitmentRow["cases"][number],
) {
  const fees = commitment.lines.filter((line) => line.is_fee_cover);
  const fee = invoice.fee_cover;

  if (fee === null || fee === undefined) {
    return fees.length ? "unverified" : null;
  }

  if (
    fee === "unverified" ||
    fees.length !== 1 ||
    fees[0]?.line_id !== fee.line_id ||
    commitment.lines.length === 1 ||
    invoice.currency.toLowerCase() !== commitment.currency.toLowerCase() ||
    fee.amount_cents >= invoice.paid_cents
  ) {
    return "unverified";
  }

  return fee;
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
  describedBy,
}: {
  pending: boolean;
  idle: string;
  busy: string;
  describedBy?: string;
}) {
  return (
    <div className="flex justify-end">
      <span role="status" className="sr-only">
        {pending ? busy : ""}
      </span>
      <Button
        type="submit"
        aria-describedby={describedBy}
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
  titleId,
}: {
  commitment: StaffCommitmentRow;
  titleId: string;
}) {
  const queryClient = useQueryClient();
  const field = useReasonField();
  const [requestKey] = useState(() => crypto.randomUUID());
  const recordOnly = commitment.ctrl_state !== "managed";
  const noticeId = useId();

  const flight = useSingleFlight();

  const cancel = useMutation({
    onSettled: flight.settle,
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
      if (shouldRefresh(error)) {
        runDetached(queryClient.invalidateQueries({ queryKey: RECURRING_KEY }));
      }
    },
    async onSuccess({ result }) {
      field.setReason("");
      toast.success(STOP_TOASTS[result.outcome]);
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
          flight.start(() => cancel.mutate(reason));
        }
      }}
    >
      {recordOnly ? (
        <p id={noticeId} className="text-sm text-muted-foreground">
          Core cannot reach this payment account. Recording the stop sends
          nothing to the payment provider. Payments may continue, so confirm the
          stop with the payment provider.
        </p>
      ) : null}
      <ReasonField
        label={recordOnly ? "Reason to stop" : "Reason to cancel"}
        field={field}
      />
      {cancel.isError ? (
        <Alert variant="destructive">
          <TriangleAlert aria-hidden="true" />
          <AlertDescription>{cancel.error.message}</AlertDescription>
        </Alert>
      ) : null}
      <SubmitButton
        describedBy={recordOnly ? `${titleId} ${noticeId}` : titleId}
        pending={cancel.isPending}
        idle={stopLabel(recordOnly, commitment.status)}
        busy={recordOnly ? "Recording stop…" : "Requesting stop…"}
      />
    </form>
  );
}

function allocationInput(cents: number, currency: string) {
  const exponent = minorUnitExponent(currency);
  const digits = String(cents).padStart(exponent + 1, "0");

  return exponent === 0
    ? digits
    : `${digits.slice(0, -exponent)}.${digits.slice(-exponent)}`;
}

function allocationLabel(line: StaffCommitmentRow["lines"][number]) {
  return line.is_fee_cover ? PROCESSING_FEE_NAME : line.label;
}

const adoptionReason = z
  .string()
  .trim()
  .min(3, REASON_REQUIRED)
  .max(500, REASON_REQUIRED);

function AmountField({
  label,
  value,
  errorId,
  onChange,
}: {
  label: string;
  value: string;
  errorId?: string;
  onChange: (value: string) => void;
}) {
  const id = useId();

  return (
    <Field data-invalid={Boolean(errorId)}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input
        id={id}
        inputMode="decimal"
        aria-invalid={Boolean(errorId)}
        aria-describedby={errorId}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </Field>
  );
}

function AdoptCaseForm({
  caseId,
  caseLines,
  currency,
  fee,
  paidCents,
  onIssue,
}: {
  caseId: string;
  caseLines: StaffCommitmentRow["lines"];
  currency: string;
  fee: z.infer<typeof StaffAllocation> | null;
  paidCents: number;
  onIssue: (message: string | null) => void;
}) {
  const queryClient = useQueryClient();
  const errorId = useId();
  const [amountError, setAmountError] = useState<string | null>(null);
  const destinations = caseLines.filter((line) => !line.is_fee_cover);
  const balance = paidCents - (fee?.amount_cents ?? 0);
  const single = destinations.length === 1;

  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: RECURRING_KEY }),
      invalidateContributionOperationQueries(queryClient),
    ]);

  const showConflict = (result: z.infer<typeof StaffAdoption>) => {
    if (result.outcome !== "allocation_conflict" || result.case_id !== caseId) {
      return;
    }

    const amounts = result.recorded_lines.map((item) => {
      const line = caseLines.find(
        (candidate) => candidate.line_id === item.line_id,
      );

      return `${line ? allocationLabel(line) : "Original destination"} ${formatCents(item.amount_cents, currency)}`;
    });

    onIssue(
      `This payment was already adopted. Your split was not applied. Recorded allocation — ${amounts.join(", ")}.`,
    );
  };

  const flight = useSingleFlight();

  const adopt = useMutation({
    onSettled: flight.settle,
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
    async onError(error) {
      if (!shouldRefresh(error)) {
        return;
      }

      const parsed =
        error instanceof RefusedWrite
          ? adoptAnswer.safeParse(error.payload)
          : null;

      if (
        parsed?.success &&
        parsed.data.result.outcome === "allocation_conflict"
      ) {
        showConflict(parsed.data.result);
      } else {
        onIssue(error.message);
      }

      await refresh();
    },
    async onSuccess({ result }) {
      if (result.outcome === "allocation_conflict") {
        showConflict(result);
      } else {
        toast.success(
          result.outcome === "already_adopted"
            ? "This payment was already adopted with the same allocation."
            : "Payment adopted as a gift.",
        );
      }

      await refresh();
    },
  });

  const readLines = (amounts: Record<string, string>) => {
    try {
      const lines = destinations
        .map((line) => {
          const amount = amounts[line.line_id]?.trim();

          return {
            line_id: line.line_id,
            amount_cents: amount ? parseMoneyToMinorUnits(amount, currency) : 0,
          };
        })
        .filter((line) => line.amount_cents !== 0);

      if (lines.some((line) => line.amount_cents < 0)) {
        throw new Error("negative");
      }

      if (
        !lines.length ||
        lines.reduce((sum, line) => sum + line.amount_cents, 0) !== balance
      ) {
        setAmountError(
          `The amounts must add up to ${formatCents(balance, currency)}.`,
        );

        return null;
      }

      setAmountError(null);

      return fee ? [...lines, fee] : lines;
    } catch {
      setAmountError("Enter a positive amount or leave the destination blank.");

      return null;
    }
  };

  const form = useAsymForm({
    defaultValues: {
      reason: "",
      amounts: Object.fromEntries(
        destinations.map((line) => [
          line.line_id,
          allocationInput(single ? balance : line.amount_cents, currency),
        ]),
      ),
    },
    onSubmit: ({ value }) => {
      const lines = readLines(value.amounts);

      if (lines && !adopt.isPending) {
        onIssue(null);
        flight.start(() =>
          adopt.mutate({ lines, reason: value.reason.trim() }),
        );
      }
    },
  });

  return (
    <form
      noValidate
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();

        runDetached(form.handleSubmit());
      }}
    >
      {single ? null : (
        <p className="text-sm text-muted-foreground">
          Leave a destination blank or enter zero to exclude it.
        </p>
      )}
      <form.Field name="amounts">
        {(field) =>
          destinations.map((line) => (
            <AmountField
              key={line.line_id}
              label={`Amount for ${allocationLabel(line)}`}
              value={field.state.value[line.line_id] ?? ""}
              errorId={amountError ? errorId : undefined}
              onChange={(value) => {
                field.handleChange({
                  ...field.state.value,
                  [line.line_id]: value,
                });
                setAmountError(null);
              }}
            />
          ))
        }
      </form.Field>
      {amountError ? (
        <p id={errorId} role="alert" className="text-sm text-destructive">
          {amountError}
        </p>
      ) : null}
      <form.AppField name="reason" validators={{ onSubmit: adoptionReason }}>
        {(field) => <field.TextareaField label="Reason to adopt" />}
      </form.AppField>
      {adopt.isError && !shouldRefresh(adopt.error) ? (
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

const cardTitleId = (groupId: string) => `commitment-${groupId}`;

const HISTORY_LINK =
  "self-start text-sm underline underline-offset-4 pointer-coarse:py-3";

function OtherGiftLink({
  groupId,
  listed,
  donorId,
  children,
}: {
  groupId: string;
  listed: boolean;
  donorId: string | null;
  children: string;
}) {
  if (listed) {
    return (
      <TenantFragmentLink
        href={`#${cardTitleId(groupId)}`}
        className={HISTORY_LINK}
        onClick={(event) => {
          event.preventDefault();
          document
            .querySelector<HTMLElement>(`#${cardTitleId(groupId)}`)
            ?.focus();
        }}
      >
        {children}
      </TenantFragmentLink>
    );
  }

  return donorId ? (
    <TenantLink
      href={`/crm?donor=${encodeURIComponent(donorId)}`}
      className={HISTORY_LINK}
    >
      {children}
    </TenantLink>
  ) : (
    <p className="text-sm text-muted-foreground">{children}</p>
  );
}

function RestartHistory({
  commitment,
  listed,
  onRecord,
}: {
  commitment: StaffCommitmentRow;
  listed: ReadonlySet<string>;
  onRecord: boolean;
}) {
  const donorId = onRecord ? null : commitment.donor_id;
  const before = commitment.restart_of;

  return (
    <>
      {before ? (
        <OtherGiftLink
          groupId={before.group_id}
          listed={listed.has(before.group_id)}
          donorId={donorId}
        >
          {`Follows the gift stopped on ${formatGiftDate(before.stopped_on)}`}
        </OtherGiftLink>
      ) : null}
      {(commitment.restarted_as ?? []).map((next) => {
        const day = formatGiftDate(next.started_on);
        const confirmed = next.state !== "unconfirmed";

        return (
          <OtherGiftLink
            key={next.group_id}
            groupId={next.group_id}
            listed={listed.has(next.group_id)}
            donorId={confirmed ? donorId : null}
          >
            {confirmed
              ? `Started again on ${day}`
              : `Started again on ${day}, but the first payment is not confirmed yet`}
          </OtherGiftLink>
        );
      })}
    </>
  );
}

function CommitmentCard({
  commitment,
  canCancel,
  canAdopt,
  listed,
  onRecord,
}: {
  commitment: StaffCommitmentRow;
  canCancel: boolean;
  canAdopt: boolean;
  listed: ReadonlySet<string>;
  onRecord: boolean;
}) {
  const titleId = cardTitleId(commitment.group_id);
  const [adoptionIssue, setAdoptionIssue] = useState<string | null>(null);
  const label = commitment.lines.map((line) => line.label).join(", ");

  const stopNotice =
    commitment.ctrl_state === "managed"
      ? "Payments may continue until the payment provider confirms the stop."
      : "The stop request is recorded. Core cannot send it while the account is outside its control. Payments may continue. Confirm the stop with the payment provider.";

  const stopFailed =
    commitment.status === "stop_pending" && commitment.stop_failed;

  const badge = statusBadge(commitment);

  const awaitingSubscription =
    commitment.status === "pending" && !commitment.has_subscription;

  return (
    <Card role="group" aria-labelledby={titleId}>
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div
              id={titleId}
              tabIndex={-1}
              className="min-w-0 scroll-mt-24 text-sm"
            >
              <p className="font-medium text-foreground">
                {commitment.donor_label ??
                  (commitment.needs_proof
                    ? "Unverified donor"
                    : "Donor not shown")}
                {" · "}
                {formatCents(commitment.amount_cents, commitment.currency)} a
                month · {label}
              </p>
              <p className="break-all text-muted-foreground">
                Commitment {commitment.group_id}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Badge variant={badge.variant}>{badge.label}</Badge>
              {commitment.invoice_status === "payment_failed" ? (
                <Badge variant="destructive">Last payment failed</Badge>
              ) : null}
              {commitment.invoice_status !== "payment_failed" &&
              commitment.has_failed_invoice ? (
                <Badge variant="warning">Earlier payment failed</Badge>
              ) : null}
              {commitment.needs_proof ? (
                <Badge variant="warning">Needs proof</Badge>
              ) : null}
              {commitment.is_anonymous ? (
                <Badge variant="outline">{ASKED_TO_BE_ANONYMOUS}</Badge>
              ) : null}
              {commitment.ctrl_state === "managed" ? null : (
                <Badge variant="warning">
                  {CONTROL_LABELS[commitment.ctrl_state]}
                </Badge>
              )}
            </div>
          </div>
          {awaitingSubscription && commitment.ctrl_state === "managed" ? (
            <p role="status">
              You can cancel this gift once the payment provider finishes setup.
            </p>
          ) : null}
          {commitment.status === "stop_pending" ? (
            <p role="status">{stopNotice}</p>
          ) : null}
          {commitment.amount_change ? (
            <p role="status">{AMOUNT_STATUS[commitment.amount_change]}</p>
          ) : null}
          {commitment.pause ? (
            <p role="status">
              {PAUSE_STATUS[commitment.pause.state](commitment.pause)}
            </p>
          ) : null}
          {commitment.skip ? (
            <p role="status">
              {SKIP_STATUS[commitment.skip.state](
                formatGiftDate(commitment.skip.date),
              )}
            </p>
          ) : null}
          <p className="text-sm text-muted-foreground">
            {commitment.next_date
              ? `Next gift ${formatGiftDate(commitment.next_date)}`
              : `Gift day ${formatGiftDate(commitment.anchor_date)}`}
          </p>
          {commitment.skipped_dates && commitment.skipped_dates.length > 0 ? (
            <p className="text-sm text-muted-foreground">
              Skipped by the donor ·{" "}
              {commitment.skipped_dates.map(formatGiftDate).join(", ")}
            </p>
          ) : null}
          {commitment.paused_dates && commitment.paused_dates.length > 0 ? (
            <p className="text-sm text-muted-foreground">
              Not taken while paused ·{" "}
              {commitment.paused_dates.map(formatGiftDate).join(", ")}
            </p>
          ) : null}
          <RestartHistory
            commitment={commitment}
            listed={listed}
            onRecord={onRecord}
          />
        </div>
        {adoptionIssue ? (
          <Alert variant="warning">
            <TriangleAlert aria-hidden="true" />
            <AlertDescription>{adoptionIssue}</AlertDescription>
          </Alert>
        ) : null}
        {commitment.cases.map((invoiceCase) => {
          const fee = invoiceFee(commitment, invoiceCase);

          const caseLines = invoiceCase.lines ?? null;

          const adoptable =
            canAdopt &&
            fee !== "unverified" &&
            commitment.ctrl_state !== "quarantined" &&
            invoiceCase.kind !== "retry_fired_anyway" &&
            invoiceCase.paid_cents > 0 &&
            moneyCurrency(invoiceCase.currency) !== null;

          return (
            <div key={invoiceCase.case_id} className="flex flex-col gap-3">
              <p className="text-sm text-foreground">
                {CASE_LABELS[invoiceCase.kind]}: paid{" "}
                {formatCents(invoiceCase.paid_cents, invoiceCase.currency)}
                {invoiceCase.expected_cents === null
                  ? ""
                  : `, expected ${formatCents(invoiceCase.expected_cents, invoiceCase.currency)}`}
              </p>
              {fee === "unverified" ? (
                <p className="text-sm text-muted-foreground">
                  The processing fee could not be checked. This payment stays in
                  review.
                </p>
              ) : null}
              {fee !== null && fee !== "unverified" ? (
                <p className="text-sm text-muted-foreground">
                  The processing fee is fixed at{" "}
                  {formatCents(fee.amount_cents, invoiceCase.currency)} for this
                  payment.
                </p>
              ) : null}
              {adoptable && caseLines === null ? (
                <p className="text-sm text-muted-foreground">
                  The destinations of this payment could not be read. Reload
                  this page before you adopt it.
                </p>
              ) : null}
              {adoptable && caseLines !== null ? (
                <AdoptCaseForm
                  caseId={invoiceCase.case_id}
                  caseLines={caseLines}
                  currency={invoiceCase.currency}
                  fee={fee}
                  paidCents={invoiceCase.paid_cents}
                  onIssue={setAdoptionIssue}
                />
              ) : null}
            </div>
          );
        })}
        {canCancel &&
        !awaitingSubscription &&
        ((commitment.ctrl_state === "managed" &&
          (CANCELLABLE.has(commitment.status) || stopFailed)) ||
          (commitment.ctrl_state === "control_lost" &&
            CANCELLABLE.has(commitment.status))) ? (
          <CancelCommitmentForm commitment={commitment} titleId={titleId} />
        ) : null}
      </CardContent>
    </Card>
  );
}

const DONOR_RECORD_HINT =
  "Gifts marked “Unverified donor” or “Donor not shown” aren’t listed on this record. Look in Contributions or CRM Relationships.";

function emptyMessage(
  donorId: string | undefined,
  stopping: boolean,
  after: string | undefined,
) {
  if (after) {
    return "No older monthly gifts.";
  }

  if (stopping) {
    return "No monthly gifts are waiting to be stopped.";
  }

  return donorId
    ? "No monthly gifts to show for this donor."
    : "No monthly gifts.";
}

function RecurringCommitmentsList({
  donorId,
  stopping,
}: {
  donorId?: string;
  stopping: boolean;
}) {
  const [cursors, setCursors] = useState<string[]>([]);
  const after = cursors.at(-1);

  const { list, kept } = useCommitmentsList(donorId, stopping, after);

  const newer = after ? (
    <Button
      type="button"
      variant="outline"
      onClick={() => setCursors((current) => current.slice(0, -1))}
    >
      Newer gifts
    </Button>
  ) : null;

  if (kept.loadError) {
    return (
      <Alert variant="destructive">
        <TriangleAlert aria-hidden="true" />
        <AlertDescription>
          {kept.loadError.message}
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={list.isFetching}
              onClick={() => {
                runDetached(list.refetch());
              }}
            >
              Retry loading monthly gifts
            </Button>
            {newer}
          </div>
        </AlertDescription>
      </Alert>
    );
  }

  if (kept.data === undefined) {
    return <Skeleton className="h-24 w-full" />;
  }

  const { commitments, canCancel, canAdopt, nextCursor } = kept.data;
  const listed = new Set(commitments.map((gift) => gift.group_id));

  const note = [
    commitments.length === 0 ? emptyMessage(donorId, stopping, after) : null,
    donorId ? DONOR_RECORD_HINT : null,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className="flex flex-col gap-3">
      {kept.refreshError ? (
        <DataGridRefreshNotice
          className="px-0"
          error={{
            title: "Couldn't refresh monthly gifts",
            message: "This is the last loaded list. It may be out of date.",
            retryLabel: "Retry refreshing monthly gifts",
            onRetry: () => {
              runDetached(list.refetch());
            },
          }}
        />
      ) : null}
      {commitments.map((commitment) => (
        <CommitmentCard
          key={commitment.group_id}
          commitment={commitment}
          canCancel={canCancel}
          canAdopt={canAdopt}
          listed={listed}
          onRecord={donorId !== undefined}
        />
      ))}
      {note ? <p className="text-sm text-muted-foreground">{note}</p> : null}
      {newer || nextCursor ? (
        <div className="flex flex-wrap justify-end gap-2">
          {newer}
          {nextCursor ? (
            <Button
              type="button"
              variant="outline"
              onClick={() => setCursors((current) => [...current, nextCursor])}
            >
              Older gifts
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function RecurringCommitmentsPanel({
  donorId,
  view = null,
  onViewChange,
}: {
  donorId?: string;
  view?: MonthlyGiftsView | null;
  onViewChange?: (view: "all" | null) => void;
}) {
  const [open, setOpen] = useState(view !== null);
  const [shownView, setShownView] = useState(view);

  if (shownView !== view) {
    setShownView(view);
    setOpen(view !== null);
  }

  const stopping = view === "stopping";

  return (
    <Collapsible
      open={open}
      onOpenChange={(next) => {
        setOpen(next);

        if (!next && view !== null) {
          onViewChange?.(null);
        }
      }}
      className="flex flex-col gap-3"
      data-testid="recurring-commitments-panel"
    >
      <CollapsibleTrigger
        render={
          <Button variant="outline" className="self-start">
            Monthly gifts
            <ChevronRight
              aria-hidden="true"
              className="transition-transform in-data-panel-open:rotate-90"
            />
          </Button>
        }
      />
      <CollapsibleContent className="flex flex-col gap-3">
        {open && stopping ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-muted-foreground">
              Showing only requested stops.
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onViewChange?.("all")}
            >
              Show all monthly gifts
            </Button>
          </div>
        ) : null}
        {open ? (
          <RecurringCommitmentsList
            key={`${donorId}:${stopping}`}
            donorId={donorId}
            stopping={stopping}
          />
        ) : null}
      </CollapsibleContent>
    </Collapsible>
  );
}
