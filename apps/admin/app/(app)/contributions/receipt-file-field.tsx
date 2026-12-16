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
import { ownApiFetch } from "@asym/database/own-api";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@asym/ui/components/shadcn/dialog";
import { Input } from "@asym/ui/components/shadcn/input";
import { Label } from "@asym/ui/components/shadcn/label";
import {
  RadioGroup,
  RadioGroupItem,
} from "@asym/ui/components/shadcn/radio-group";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useOwnApiDownload } from "@asym/ui/hooks";
import { useMutation, useQueryClient, useQuery } from "@tanstack/react-query";
import { Clock } from "lucide-react";
import { useId, useState } from "react";

import {
  ADMIN_CONTRIBUTION_DETAIL_QUERY_KEY,
  contributionDetailQueryKey,
  invalidateContributionOperationQueries,
} from "./contribution-detail-query";
import { RECEIPT_QUEUED_MESSAGE, receiptReplayMessage } from "./queued-receipt";

import type { ContributionSourceSurface } from "@asym/api/admin/contribution-operations";

import {
  RefusedWrite,
  writeRouteWithRefusal,
} from "@/features/mission-control/route-answer";

type ReceiptFileFieldState =
  | ReceiptFileState
  | { state: "none" }
  | { state: "forbidden" };

const PENDING_LINES: Readonly<Record<ReceiptFilePendingReason, string>> = {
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

async function fetchReceiptFileState(
  contributionId: string,
): Promise<ReceiptFileFieldState> {
  const response = await ownApiFetch(receiptFileStateUrl(contributionId), {
    headers: { accept: "application/json" },
  });

  if (response.status === 404) {
    return { state: "none" };
  }

  if (response.status === 403) {
    return { state: "forbidden" };
  }

  if (!response.ok) {
    throw new Error(READ_FAILED_LINE);
  }

  const parsed = receiptFileStateSchema.safeParse(await response.json());

  if (!parsed.success) {
    throw new Error(READ_FAILED_LINE);
  }

  return parsed.data;
}

function pendingLine(state: ReceiptFileFieldState): string {
  if (state.state === "none") {
    return NO_RECEIPT_LINE;
  }

  if (state.state === "forbidden") {
    return FORBIDDEN_LINE;
  }

  if (state.state === "unavailable") {
    return receiptFileUnavailableMessage(state.reason);
  }

  if (state.state === "pending") {
    return PENDING_LINES[state.reason];
  }

  return READ_FAILED_LINE;
}

export function ReceiptFileField({
  contributionId,
}: {
  contributionId: string;
}) {
  const { download, buttonProps } = useOwnApiDownload();

  const query = useQuery({
    queryKey: [
      ...ADMIN_CONTRIBUTION_DETAIL_QUERY_KEY,
      contributionId,
      "receipt-file",
    ],
    queryFn: () => fetchReceiptFileState(contributionId),
    refetchOnWindowFocus: false,
    retry: false,
    staleTime: 30_000,
  });

  if (query.isPending) {
    return <Skeleton className="h-8 w-28" />;
  }

  if (query.isError) {
    return (
      <span className="flex flex-wrap items-center gap-2">
        <span className="text-muted-foreground">{READ_FAILED_LINE}</span>
        <Button
          variant="outline"
          size="sm"
          disabled={query.isFetching}
          onClick={() => void query.refetch()}
        >
          Retry
        </Button>
      </span>
    );
  }

  if (query.data.state === "ready") {
    return (
      <Button
        variant="outline"
        size="sm"
        {...buttonProps}
        onClick={() => void download(receiptFilePdfUrl(contributionId))}
      >
        Download PDF
      </Button>
    );
  }

  if (
    query.data.state === "pending" &&
    query.data.reason === "awaiting_safe_reissue"
  ) {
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
      {query.data.state === "pending" && (
        <Clock aria-hidden className="size-4" />
      )}
      {pendingLine(query.data)}
    </span>
  );
}

export function LinkedReceiptResendForm({
  contributionId,
  stagedGiftId,
  parentId,
  expectedFactsVersion,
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
  const [key, setKey] = useState("");
  const [result, setResult] = useState("");
  const queryClient = useQueryClient();

  const mutation = useMutation({
    retry: false,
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
        void queryClient.invalidateQueries({
          queryKey: contributionDetailQueryKey(contributionId),
        });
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

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        disabled={disabled || mutation.isPending || mutation.isSuccess}
        onClick={() => {
          setKey(crypto.randomUUID());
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
              {previousVersion
                ? `This confirms non-delivery of the earlier receipt and requests version ${expectedFactsVersion}.`
                : "One email will go to the donor."}{" "}
              Confirm that the provider case or event proves this exact delivery
              did not reach them.
            </DialogDescription>
          </DialogHeader>
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();

              if (!mutation.isPending) {
                mutation.mutate();
              }
            }}
          >
            <div className="grid gap-2">
              <Label htmlFor={`${prefix}-identifier`}>
                Provider message ID or submission key
              </Label>
              <Input
                id={`${prefix}-identifier`}
                value={identifier}
                required
                maxLength={256}
                onChange={(event) => setIdentifier(event.target.value)}
              />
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
                value={reference}
                required
                maxLength={160}
                onChange={(event) => setReference(event.target.value)}
              />
            </div>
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
              <Button
                type="submit"
                disabled={
                  disabled ||
                  mutation.isPending ||
                  !identifier.trim() ||
                  !/^[A-Za-z0-9][A-Za-z0-9_./:-]{1,159}$/.test(reference.trim())
                }
              >
                Authorize one resend
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
