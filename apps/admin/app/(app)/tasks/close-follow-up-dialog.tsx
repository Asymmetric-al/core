"use client";

import { MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY } from "@asym/database/hooks";
import type {
  MissionControlFollowUpAnswer,
  MissionControlNeedsAttentionItem,
} from "@asym/database/hooks";
import { ownApiFetch } from "@asym/database/own-api";
import { useLocaleFormat } from "@asym/lib/hooks/use-locale-format";
import type { DataGridPanelError } from "@asym/ui/components/data-grid-panel";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@asym/ui/components/shadcn/dialog";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@asym/ui/components/shadcn/field";
import {
  RadioGroup,
  RadioGroupItem,
} from "@asym/ui/components/shadcn/radio-group";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { toast } from "sonner";
import { z } from "zod";

import { reloadThenFocus } from "./reload-then-focus";
import type { ReloadFollowUps } from "./reload-then-focus";
import { runDetached } from "../_lib/route-guards";
import { useSingleFlight } from "../contributions/single-flight";
import { writeRoute } from "@/features/mission-control/route-answer";

const CHOICES = {
  in_place: {
    label: "What was asked for is in place",
    hint: "You saw it with the payment provider, or made the change there.",
  },
  not_in_place: {
    label: "What was asked for is not in place",
    hint: "You checked with the payment provider, and nothing more needs to happen.",
  },
  dismissed: {
    label: "Nobody needs to act on this",
    hint: "The follow-up is dismissed without an answer about the request.",
  },
} satisfies Record<
  MissionControlFollowUpAnswer,
  { label: string; hint: string }
>;

const closeAnswer = z.object({
  result: z.object({
    outcome: z.enum(["settled", "dismissed", "already_closed"]),
  }),
});

const CLOSED_TOASTS = {
  settled: "Answer recorded. Follow-up closed.",
  dismissed: "Follow-up dismissed.",
  already_closed:
    "This follow-up was already closed. Nothing more was recorded.",
} satisfies Record<z.infer<typeof closeAnswer>["result"]["outcome"], string>;

function OutcomeField({
  id,
  outcomes,
  value,
  missing,
  disabled,
  onChange,
}: {
  id: string;
  outcomes: readonly MissionControlFollowUpAnswer[];
  value: MissionControlFollowUpAnswer | "";
  missing: boolean;
  disabled: boolean;
  onChange: (outcome: MissionControlFollowUpAnswer) => void;
}) {
  return (
    <FieldSet className="gap-3">
      <FieldLegend id={`${id}-legend`} variant="label">
        What did you find with the payment provider?
      </FieldLegend>
      <RadioGroup
        aria-labelledby={`${id}-legend`}
        aria-describedby={missing ? `${id}-outcome-error` : undefined}
        aria-invalid={missing ? true : undefined}
        value={value}
        disabled={disabled}
        onValueChange={onChange}
      >
        {outcomes.map((outcome) => (
          <Field key={outcome} orientation="horizontal">
            <RadioGroupItem
              id={`${id}-${outcome}`}
              value={outcome}
              aria-describedby={`${id}-${outcome}-hint`}
            />
            <FieldContent>
              <FieldLabel htmlFor={`${id}-${outcome}`}>
                {CHOICES[outcome].label}
              </FieldLabel>
              <FieldDescription id={`${id}-${outcome}-hint`}>
                {CHOICES[outcome].hint}
              </FieldDescription>
            </FieldContent>
          </Field>
        ))}
      </RadioGroup>
      {missing ? (
        <FieldError id={`${id}-outcome-error`}>Choose an answer.</FieldError>
      ) : null}
    </FieldSet>
  );
}

const onlyAnswer = ({
  answers = [],
}: MissionControlNeedsAttentionItem): MissionControlFollowUpAnswer | "" =>
  answers.length === 1 ? (answers[0] ?? "") : "";

export function CloseFollowUpDialog({
  item,
  reload,
  refreshError,
  focusAfter,
  onClose,
}: {
  item: MissionControlNeedsAttentionItem;
  reload: ReloadFollowUps;
  refreshError: DataGridPanelError | null;
  focusAfter: (closed: boolean) => HTMLElement | null;
  onClose: () => void;
}) {
  const id = useId();
  const { formatDateTime } = useLocaleFormat();
  const popup = useRef<HTMLDivElement>(null);
  const closed = useRef(false);
  const queryClient = useQueryClient();
  const flight = useSingleFlight();
  const [read, setRead] = useState(item);
  const [updatedAfter, setUpdatedAfter] = useState<Error | null>(null);
  const outcomes = read.answers ?? [];
  const onlyDismiss = onlyAnswer(read) === "dismissed";

  const [outcome, setOutcome] = useState(() => onlyAnswer(item));

  const [reason, setReason] = useState("");
  const [checked, setChecked] = useState(false);
  const outcomeMissing = checked && outcome === "";
  const reasonMissing = checked && reason.trim().length < 3;

  const closing = useMutation({
    mutationFn: (input: {
      lastSeenAt: string;
      outcome: MissionControlFollowUpAnswer;
      reason: string;
    }) =>
      writeRoute(
        () =>
          ownApiFetch(
            `/api/admin/recurring/follow-ups/${encodeURIComponent(item.id)}/close`,
            {
              body: JSON.stringify(input),
              headers: { "content-type": "application/json" },
              method: "POST",
            },
          ),
        closeAnswer,
        { refused: "Could not close the follow-up." },
      ),
    retry: false,
    onError() {
      const focused = document.activeElement;

      if (focused === document.body || focused?.matches(":disabled")) {
        popup.current?.focus();
      }
    },
    onSettled() {
      flight.settle();

      return queryClient.invalidateQueries({
        queryKey: MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY,
      });
    },
    onSuccess({ result }) {
      closed.current = true;
      toast.success(CLOSED_TOASTS[result.outcome]);
      onClose();
    },
  });

  if (
    closing.error &&
    closing.error !== updatedAfter &&
    item.lastSeenAt !== read.lastSeenAt
  ) {
    setUpdatedAfter(closing.error);
    setRead(item);
    setOutcome(onlyAnswer(item));
    setChecked(false);
  }

  const submit = () => {
    const given = reason.trim();
    setChecked(true);

    if (outcome === "" || given.length < 3 || closing.isPending) {
      return;
    }

    flight.start(() =>
      closing.mutate({ lastSeenAt: read.lastSeenAt, outcome, reason: given }),
    );
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !closing.isPending) {
          onClose();
        }
      }}
    >
      <DialogContent
        ref={popup}
        scrollable
        finalFocus={() => focusAfter(closed.current)}
      >
        <DialogHeader>
          <DialogTitle className="mr-6">
            {onlyDismiss ? "Dismiss this follow-up" : "Close this follow-up"}
          </DialogTitle>
          <DialogDescription>
            <span className="wrap-anywhere">{read.summary}</span>
          </DialogDescription>
        </DialogHeader>
        <form
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          {onlyDismiss ? null : (
            <OutcomeField
              id={id}
              outcomes={outcomes}
              value={outcome}
              missing={outcomeMissing}
              disabled={closing.isPending}
              onChange={setOutcome}
            />
          )}
          <Field data-invalid={reasonMissing ? true : undefined}>
            <FieldLabel htmlFor={`${id}-reason`}>Reason</FieldLabel>
            <Textarea
              id={`${id}-reason`}
              value={reason}
              maxLength={500}
              disabled={closing.isPending}
              aria-invalid={reasonMissing ? true : undefined}
              aria-describedby={
                reasonMissing
                  ? `${id}-reason-hint ${id}-reason-error`
                  : `${id}-reason-hint`
              }
              onChange={(event) => setReason(event.target.value)}
            />
            <FieldDescription id={`${id}-reason-hint`}>
              {onlyDismiss
                ? "Your reason is kept in the audit log. Nothing is sent to the payment provider, and no gift or payment changes."
                : "Your answer is kept in the audit log. Nothing is sent to the payment provider, and the monthly gift does not change. The request stays unconfirmed until the payment provider confirms it."}
            </FieldDescription>
            {reasonMissing ? (
              <FieldError id={`${id}-reason-error`}>
                Give a reason of at least 3 characters.
              </FieldError>
            ) : null}
          </Field>
          {closing.isError ? (
            <Alert variant="destructive">
              <AlertDescription>
                <p>{closing.error.message}</p>
                {closing.error === updatedAfter ? (
                  <p>
                    This is the follow-up as of{" "}
                    {formatDateTime(read.lastSeenAt, {
                      dateStyle: "medium",
                      timeStyle: "short",
                    })}
                    . Your reason is kept.
                  </p>
                ) : null}
              </AlertDescription>
            </Alert>
          ) : null}
          {refreshError ? (
            <Alert variant="destructive">
              <AlertTitle>{refreshError.title}</AlertTitle>
              <AlertDescription>
                <p>This follow-up may be out of date. Your reason is kept.</p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    runDetached(reloadThenFocus(reload, () => popup.current))
                  }
                >
                  Retry
                </Button>
              </AlertDescription>
            </Alert>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={closing.isPending}
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={closing.isPending}>
              {onlyDismiss ? "Dismiss follow-up" : "Close follow-up"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
