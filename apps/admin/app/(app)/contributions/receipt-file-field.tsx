"use client";

import {
  contributionActionAnswerSchema,
  contributionOperatorRefusalSchema,
} from "@asym/api/admin/contribution-operations/answers";
import { isStaleContributionErrorMessage } from "@asym/api/admin/contribution-operations/catalog";
import {
  receiptFileStateSchema,
  receiptFileUnavailableMessage,
} from "@asym/api/receipt-files/staff-state";
import type {
  ReceiptFilePendingReason,
  ReceiptFileState,
} from "@asym/api/receipt-files/staff-state";
import { readKeptLoad, useListLoadOptions } from "@asym/database/load-failure";
import { ownApiFetch } from "@asym/database/own-api";
import { Button } from "@asym/ui/components/shadcn/button";
import { Checkbox } from "@asym/ui/components/shadcn/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@asym/ui/components/shadcn/dialog";
import { FieldDescription } from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import { Label } from "@asym/ui/components/shadcn/label";
import {
  RadioGroup,
  RadioGroupItem,
} from "@asym/ui/components/shadcn/radio-group";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import {
  focusOn,
  useFocusHandoff,
  useLoadRetry,
  useOwnApiDownload,
} from "@asym/ui/hooks";
import { useMutation, useQueryClient, useQuery } from "@tanstack/react-query";
import { Clock } from "lucide-react";
import { useCallback, useId, useRef, useState } from "react";

import {
  contributionDetailQueryKey,
  invalidateContributionOperationQueries,
} from "./contribution-detail-query";
import { RECEIPT_QUEUED_MESSAGE, receiptReplayMessage } from "./queued-receipt";
import { useSingleFlight } from "./single-flight";

import type { ContributionSourceSurface } from "@asym/api/admin/contribution-operations";

import {
  RefusedWrite,
  writeRouteWithRefusal,
} from "@/features/mission-control/route-answer";
import { runDetached } from "@/lib/detached";

const PENDING_LINES: Readonly<Record<ReceiptFilePendingReason, string>> = {
  awaiting_answer:
    "Waiting: say what the donor received, and the receipt is made by itself.",
  awaiting_safe_reissue: "Being reissued",
  awaiting_render:
    "In the queue: files are made every 30 minutes, ten at a time. Reopen the gift to check.",
  renderer_not_configured: "Not made: PDF rendering is not turned on yet.",
  render_failed:
    "Not made: rendering failed three times and will not retry on its own.",
  template_unknown: "Not made: its receipt template is not known.",
};

const NO_RECEIPT_LINE = "No receipt for this gift.";
const FORBIDDEN_LINE = "You can't download receipt files.";
const READ_FAILED_LINE = "Couldn't check the receipt file.";

export function receiptFileStateUrl(contributionId: string): string {
  return `/api/admin/contributions/${encodeURIComponent(
    contributionId,
  )}/receipt-file`;
}

export function receiptFilePdfUrl(contributionId: string): string {
  return `${receiptFileStateUrl(contributionId)}/pdf`;
}

function ReceiptFileStatus({ file }: { file: ReceiptFileState }) {
  if (file.state === "pending" && file.reason === "awaiting_safe_reissue") {
    return (
      <div role="status" className="grid gap-1">
        <span className="inline-flex items-center gap-1">
          <Clock aria-hidden className="size-4" />
          Being reissued
        </span>
        <span className="text-muted-foreground">
          Waiting for a replacement PDF with the current public names.
        </span>
      </div>
    );
  }

  return (
    <span
      role="status"
      className="inline-flex items-center gap-1 text-muted-foreground"
    >
      {file.state === "pending" && (
        <>
          <Clock aria-hidden className="size-4" />
          {PENDING_LINES[file.reason]}
        </>
      )}
      {file.state === "unavailable" &&
        receiptFileUnavailableMessage(file.reason)}
      {file.state === "ready" && "The PDF was ready at the last check."}
    </span>
  );
}

type ReceiptFileFieldState =
  | ReceiptFileState
  | { state: "forbidden" }
  | { state: "none" };

export function ReceiptFileField({
  contributionId,
}: {
  contributionId: string;
}) {
  const { download, buttonProps } = useOwnApiDownload();
  const fieldRef = useRef<HTMLDivElement>(null);
  const downloadRef = useRef<HTMLButtonElement>(null);
  const retryRef = useRef<HTMLButtonElement>(null);

  const landInField = useCallback(
    () =>
      downloadRef.current ??
      fieldRef.current?.querySelector<HTMLElement>("[role='status']") ??
      fieldRef.current,
    [],
  );

  const downloadHandoff = useFocusHandoff(
    () => focusOn(retryRef.current) || focusOn(landInField()),
  );

  const queryKey = [
    ...contributionDetailQueryKey(contributionId),
    "receipt-file",
  ];

  const query = useQuery<ReceiptFileFieldState>({
    queryKey,
    queryFn: async ({ signal }) => {
      const response = await ownApiFetch(receiptFileStateUrl(contributionId), {
        headers: { accept: "application/json" },
        signal,
      });

      if (response.status === 403) {
        return { state: "forbidden" };
      }

      if (response.status === 404) {
        return { state: "none" };
      }

      if (!response.ok) {
        throw Object.assign(new Error(READ_FAILED_LINE), {
          status: response.status,
        });
      }

      return receiptFileStateSchema.parse(
        await response.json().catch(() => null),
      );
    },
    ...useListLoadOptions(queryKey, 0),
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
    staleTime: 30_000,
  });

  const {
    error: retryError,
    retrying,
    retry,
    failureView,
  } = useLoadRetry({
    error: query.error,
    loading: query.isFetching,
    onRetry: () => query.refetch({ cancelRefetch: false }),
    landing: landInField,
    retryRef,
    resetKey: contributionId,
  });

  if (query.isPending && !retryError) {
    return (
      <div ref={fieldRef}>
        <Skeleton className="h-8 w-28" />
      </div>
    );
  }

  const file =
    query.data &&
    query.data.state !== "forbidden" &&
    query.data.state !== "none"
      ? query.data
      : undefined;

  const { data, loadError, refreshError } = readKeptLoad({
    data: file,
    error: query.isPending ? retryError : query.error,
  });

  if (
    !loadError &&
    (query.data?.state === "forbidden" || query.data?.state === "none")
  ) {
    return (
      <div ref={fieldRef}>
        <span role="status" className="text-muted-foreground">
          {query.data.state === "forbidden" ? FORBIDDEN_LINE : NO_RECEIPT_LINE}
        </span>
      </div>
    );
  }

  if (data?.state === "ready" && !refreshError) {
    const rechecking = query.fetchStatus !== "idle";

    return (
      <div ref={fieldRef}>
        <span key="receipt-file-download" ref={downloadHandoff}>
          <Button
            ref={downloadRef}
            variant="outline"
            size="sm"
            {...buttonProps}
            disabled={buttonProps.disabled || rechecking}
            focusableWhenDisabled
            onClick={() => {
              if (!rechecking) {
                runDetached(download(receiptFilePdfUrl(contributionId)));
              }
            }}
          >
            Download PDF
          </Button>
        </span>
      </div>
    );
  }

  return (
    <div ref={fieldRef} key="receipt-file-retry-panel" className="grid gap-1">
      {data ? <ReceiptFileStatus file={data} /> : null}
      {loadError || refreshError ? (
        <span
          key="receipt-file-retry-notice"
          ref={failureView}
          className="flex flex-wrap items-center gap-2"
        >
          <span role="status" className="text-muted-foreground">
            {refreshError
              ? "This receipt file status may be out of date."
              : READ_FAILED_LINE}
          </span>
          <Button
            ref={retryRef}
            variant="outline"
            size="sm"
            disabled={retrying || query.isFetching}
            focusableWhenDisabled
            onClick={retry}
          >
            Retry
          </Button>
        </span>
      ) : null}
    </div>
  );
}

export function LinkedReceiptResendForm({
  contributionId,
  stagedGiftId,
  parentId,
  expectedFactsVersion,
  previouslyAccepted,
  previousVersion,
  revision,
  sourceSurface,
  onQueued,
  disabled,
}: {
  contributionId: string;
  stagedGiftId: string;
  parentId: string;
  expectedFactsVersion?: number | null;
  previouslyAccepted?: boolean;
  previousVersion?: boolean;
  revision?: string | null;
  sourceSurface: ContributionSourceSurface;
  onQueued?: () => void;
  disabled: boolean;
}) {
  const prefix = useId();
  const [open, setOpen] = useState(false);

  const [kind, setKind] = useState<"provider_case" | "provider_event">(
    "provider_case",
  );

  const [reference, setReference] = useState("");
  const [identifier, setIdentifier] = useState("");
  const [copyConfirmed, setCopyConfirmed] = useState(false);
  const [key, setKey] = useState("");
  const [result, setResult] = useState("");
  const queryClient = useQueryClient();

  const needsCopyConfirmation = Boolean(
    previouslyAccepted && Boolean(expectedFactsVersion) && !previousVersion,
  );

  let confirmationSummary = "One email will go to the donor.";

  if (previousVersion) {
    confirmationSummary = `This confirms non-delivery of the earlier receipt and requests version ${expectedFactsVersion}.`;
  } else if (needsCopyConfirmation) {
    confirmationSummary = `The provider accepted an earlier email for receipt version ${expectedFactsVersion}. Only the latest copy is in question.`;
  }

  const flight = useSingleFlight();

  const mutation = useMutation({
    retry: false,
    onSettled: flight.settle,
    mutationFn: () =>
      writeRouteWithRefusal(
        () =>
          ownApiFetch("/api/admin/contribution-operations/actions", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              actionType: "resend_receipt",
              contributionId,
              stagedGiftId,
              sourceSurface,
              expectedRevision: revision,
              idempotencyKey: key,
              payload: {
                resendOf: parentId,
                expectedFactsVersion: expectedFactsVersion ?? undefined,
                ...(needsCopyConfirmation && { copy: copyConfirmed }),
              },
              receiptEvidence: {
                kind,
                identifier: identifier.trim(),
                reference: reference.trim(),
              },
            }),
          }),
        contributionActionAnswerSchema,
        contributionOperatorRefusalSchema,
        {
          refused: "The linked resend was refused.",
          unknown:
            "The outcome is unknown. Retry this request to check the same delivery.",
        },
      ),
    onError: (error) => {
      if (
        (error instanceof RefusedWrite && error.status === 409) ||
        isStaleContributionErrorMessage(error.message)
      ) {
        runDetached(
          queryClient.invalidateQueries({
            queryKey: contributionDetailQueryKey(contributionId),
          }),
        );
      }
    },
    onSuccess: async (answer) => {
      setResult(
        answer.result.idempotentReplay
          ? receiptReplayMessage(answer.result.receiptRequest)
          : (answer.result.receiptOutcome?.reason ?? RECEIPT_QUEUED_MESSAGE),
      );
      setOpen(false);
      setReference("");
      setIdentifier("");
      await invalidateContributionOperationQueries(queryClient);

      if (!answer.result.idempotentReplay) {
        onQueued?.();
      }
    },
  });

  const canSubmit =
    !disabled &&
    !mutation.isPending &&
    (!needsCopyConfirmation || copyConfirmed) &&
    Boolean(identifier.trim()) &&
    /^[A-Za-z0-9][A-Za-z0-9_./:-]{1,159}$/.test(reference.trim());

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        disabled={disabled || mutation.isPending || mutation.isSuccess}
        onClick={() => {
          setKey(crypto.randomUUID());
          setCopyConfirmed(false);
          mutation.reset();
          setOpen(true);
        }}
      >
        Review linked resend
      </Button>
      <span role="status">{result}</span>
      <Dialog
        open={open}
        onOpenChange={(value) => {
          if (!mutation.isPending) {
            setOpen(value);
          }
        }}
      >
        <DialogContent scrollable>
          <DialogHeader>
            <DialogTitle>Authorize one linked resend?</DialogTitle>
            <DialogDescription>
              {confirmationSummary} Confirm that the provider case or event
              proves this exact delivery did not reach the donor.
            </DialogDescription>
          </DialogHeader>
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();

              if (canSubmit) {
                flight.start(() => mutation.mutate());
              }
            }}
          >
            <div className="grid gap-2">
              <Label htmlFor={`${prefix}-identifier`}>
                Provider message ID or submission key
              </Label>
              <Input
                id={`${prefix}-identifier`}
                aria-describedby={`${prefix}-identifier-help`}
                value={identifier}
                required
                maxLength={256}
                onChange={(event) => setIdentifier(event.target.value)}
              />
              <FieldDescription id={`${prefix}-identifier-help`}>
                Find the message ID in your email provider’s log for this
                receipt email, or ask your email administrator for its
                submission key.
              </FieldDescription>
            </div>
            <fieldset className="grid gap-2">
              <legend>Evidence type</legend>
              <RadioGroup
                value={kind}
                onValueChange={(value) =>
                  setKind(
                    value === "provider_event"
                      ? "provider_event"
                      : "provider_case",
                  )
                }
              >
                <Label htmlFor={`${prefix}-provider-case`}>
                  <RadioGroupItem
                    id={`${prefix}-provider-case`}
                    value="provider_case"
                  />
                  Provider case
                </Label>
                <Label htmlFor={`${prefix}-provider-event`}>
                  <RadioGroupItem
                    id={`${prefix}-provider-event`}
                    value="provider_event"
                  />
                  Provider event
                </Label>
              </RadioGroup>
            </fieldset>
            <div className="grid gap-2">
              <Label htmlFor={`${prefix}-ref`}>Evidence reference</Label>
              <Input
                id={`${prefix}-ref`}
                aria-describedby={`${prefix}-ref-help`}
                value={reference}
                required
                maxLength={160}
                onChange={(event) => setReference(event.target.value)}
              />
              <FieldDescription id={`${prefix}-ref-help`}>
                {kind === "provider_case"
                  ? "Enter the case number from the reply where your email provider confirmed the email wasn’t delivered."
                  : "Enter the event ID from the delivery log for this email’s failure, bounce or suppression."}{" "}
                Use 2–160 characters. Start with a letter or digit, then use
                only A–Z, a–z, 0–9 or <code>_./:-</code>.
              </FieldDescription>
            </div>
            {needsCopyConfirmation && (
              <Label htmlFor={`${prefix}-copy`}>
                <Checkbox
                  id={`${prefix}-copy`}
                  checked={copyConfirmed}
                  onCheckedChange={setCopyConfirmed}
                  disabled={mutation.isPending}
                />
                I authorize another copy of receipt version{" "}
                {expectedFactsVersion} for this donor.
              </Label>
            )}
            {mutation.isError && <p role="alert">{mutation.error.message}</p>}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={mutation.isPending}
                onClick={() => setOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={!canSubmit}>
                Authorize one resend
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
