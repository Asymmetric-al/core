"use client";

import { giftHoldResolutionAnswerSchema } from "@asym/api/admin/contribution-operations/answers";
import { ownApiFetch } from "@asym/database/own-api";
import { useLocaleFormat } from "@asym/lib/hooks/use-locale-format";
import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import { Card, CardContent } from "@asym/ui/components/shadcn/card";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import { Spinner } from "@asym/ui/components/shadcn/spinner";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { TriangleAlert } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";

import { invalidateContributionOperationQueries } from "./contribution-detail-query";
import { useSingleFlight } from "./single-flight";

import {
  isUnknownOutcome,
  RefusedWrite,
  UNKNOWN_CHANGE,
  UnknownOutcomeError,
  writeRoute,
} from "@/features/mission-control/route-answer";
import { runDetached } from "@/lib/detached";

export interface GiftHoldView {
  id: string;
  reason: string;
  label: string | null;
  createdAt: string | null;
  resolvedAt: string | null;
}

const REASON_REQUIRED = "A reason of 3 to 500 characters is required.";

const HOLD_TITLES = new Map<string, string>([
  ["name_mismatch", "Name differs from the donor record"],
  ["possible_duplicate", "Possible duplicate donor"],
  ["restricted_worker", "Restricted worker"],
  ["large_gift", "Large gift"],
  ["threshold_currency_unknown", "Currency outside the large-gift threshold"],
  ["auto_post_failed", "Automatic posting failed"],
  ["donor_legal_name_missing", "Donor legal name missing"],
  ["dispute_review", "Payment dispute review"],
  ["provider_adoption_review", "Payment provider review"],
]);

function holdTitle(reason: string): string {
  return HOLD_TITLES.get(reason) ?? "Hold";
}

async function resolveGiftHold(input: { holdId: string; reason: string }) {
  const answer = await writeRoute(
    () =>
      ownApiFetch("/api/admin/contributions/resolve-hold", {
        body: JSON.stringify(input),
        headers: { "content-type": "application/json" },
        method: "POST",
      }),
    giftHoldResolutionAnswerSchema,
    { refused: "Could not resolve the hold." },
  );

  if (answer.result.holdId.toLowerCase() !== input.holdId.toLowerCase()) {
    throw new UnknownOutcomeError(UNKNOWN_CHANGE);
  }

  return answer.result;
}

function ResolveHoldForm({ holdId }: { holdId: string }) {
  const queryClient = useQueryClient();
  const reasonId = useId();
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState<string | null>(null);

  const flight = useSingleFlight();

  const resolution = useMutation({
    mutationFn: resolveGiftHold,
    onError(error) {
      if (
        isUnknownOutcome(error) ||
        (error instanceof RefusedWrite && error.status === 409)
      ) {
        runDetached(invalidateContributionOperationQueries(queryClient));
      }
    },
    async onSuccess() {
      setReason("");
      toast.success("Hold resolved.");
      await invalidateContributionOperationQueries(queryClient);
    },
    onSettled: flight.settle,
  });

  const submit = () => {
    if (resolution.isPending) {
      return;
    }

    const trimmed = reason.trim();

    if (trimmed.length < 3 || trimmed.length > 500) {
      setReasonError(REASON_REQUIRED);

      return;
    }

    setReasonError(null);
    flight.start(() => resolution.mutate({ holdId, reason: trimmed }));
  };

  return (
    <form
      noValidate
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <Field data-invalid={Boolean(reasonError)}>
        <FieldLabel htmlFor={reasonId}>Resolution reason</FieldLabel>
        <Textarea
          id={reasonId}
          aria-invalid={Boolean(reasonError)}
          aria-describedby={
            reasonError
              ? `${reasonId}-hint ${reasonId}-error`
              : `${reasonId}-hint`
          }
          value={reason}
          onChange={(event) => {
            setReason(event.target.value);
            setReasonError(null);
          }}
          placeholder="Why this hold no longer blocks posting"
        />
        <FieldDescription id={`${reasonId}-hint`}>
          Use 3 to 500 characters.
        </FieldDescription>
        <FieldError
          id={`${reasonId}-error`}
          errors={reasonError ? [{ message: reasonError }] : []}
        />
      </Field>
      {resolution.isError ? (
        <Alert variant="destructive">
          <TriangleAlert aria-hidden="true" />
          <AlertDescription>{resolution.error.message}</AlertDescription>
        </Alert>
      ) : null}
      <div className="flex justify-end">
        <span role="status" className="sr-only">
          {resolution.isPending ? "Resolving hold…" : ""}
        </span>
        <Button
          type="submit"
          disabled={resolution.isPending}
          focusableWhenDisabled={resolution.isPending}
          aria-busy={resolution.isPending || undefined}
        >
          {resolution.isPending ? (
            <>
              <Spinner aria-hidden="true" data-icon="inline-start" />
              Resolving…
            </>
          ) : (
            "Resolve hold"
          )}
        </Button>
      </div>
    </form>
  );
}

function GiftHoldCard({
  hold,
  canResolve,
}: {
  hold: GiftHoldView;
  canResolve: boolean;
}) {
  const { formatDateTime } = useLocaleFormat();
  const titleId = useId();

  return (
    <Card role="group" aria-labelledby={titleId}>
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <p id={titleId} className="text-sm font-medium text-foreground">
            {holdTitle(hold.reason)}
          </p>
          {hold.label ? (
            <p className="text-sm text-muted-foreground">{hold.label}</p>
          ) : null}
          {hold.createdAt ? (
            <p className="text-xs text-muted-foreground">
              Held since {formatDateTime(hold.createdAt)}
            </p>
          ) : null}
        </div>
        {canResolve ? <ResolveHoldForm holdId={hold.id} /> : null}
      </CardContent>
    </Card>
  );
}

export function GiftHoldsPanel({
  holds,
  canResolve,
  closed = false,
}: {
  holds: readonly GiftHoldView[] | undefined;
  canResolve: boolean;
  closed?: boolean;
}) {
  const headingId = useId();
  const openHolds = (holds ?? []).filter((hold) => hold.resolvedAt === null);

  if (openHolds.length === 0) {
    return null;
  }

  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-3 border-t pt-6"
      data-testid="gift-holds-panel"
    >
      <div className="flex items-center justify-between gap-2">
        <h3 id={headingId} className="text-sm font-medium text-foreground">
          Gift holds
        </h3>
        <Badge variant={closed ? "outline" : "warning"}>
          {openHolds.length} {closed ? "on record" : "open"}
        </Badge>
      </div>
      <p className="text-sm text-muted-foreground">
        {closed
          ? "This gift is closed. Its holds stay as evidence."
          : "Approve and post stays blocked until every hold is resolved."}
      </p>
      {openHolds.map((hold) => (
        <GiftHoldCard
          key={hold.id}
          hold={hold}
          canResolve={canResolve && !closed}
        />
      ))}
    </section>
  );
}
