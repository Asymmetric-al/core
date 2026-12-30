"use client";

import { useMC } from "@asym/lib/mission-control/context";
import { useAsymForm } from "@asym/ui/components/primitives/tanstack-form";
import { Button } from "@asym/ui/components/shadcn/button";
import { Checkbox } from "@asym/ui/components/shadcn/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@asym/ui/components/shadcn/dialog";
import { FieldError, FieldLabel } from "@asym/ui/components/shadcn/field";
import { Inbox } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { z } from "zod";

import { useSupportConversation } from "../../hooks/use-support-conversation";
import { useSupportInboxes } from "../../hooks/use-support-inbox-settings";
import { useMoveSupportConversation } from "../../hooks/use-support-mutations";
import { supportWriteFailure } from "../../lib/api-client";

import type { SupportConversation } from "../../types";

import {
  isUnknownOutcome,
  RefusedWrite,
} from "@/features/mission-control/route-answer";

interface MoveProps {
  conversation: SupportConversation;
}

const moveReason = z
  .string()
  .trim()
  .regex(/^.{5,500}$/su, "Use 5–500 characters after trimming spaces.");

const resolutionConflict = z.object({
  code: z.literal("resolved_confirmation_required"),
});

function moveFailure(error: Error | null) {
  if (!error) {
    return null;
  }

  return isUnknownOutcome(error)
    ? "Couldn’t confirm the move. Check the current inbox before trying again."
    : supportWriteFailure(error, "Couldn’t move this conversation.");
}

function MoveForm({
  conversation,
  move,
  onClose,
}: MoveProps & {
  move: ReturnType<typeof useMoveSupportConversation>;
  onClose: () => void;
}) {
  const inboxes = useSupportInboxes();
  const detail = useSupportConversation(conversation.id);
  const [openedDuringRefresh] = useState(detail.isRefreshing);
  const [sourceInboxId] = useState(conversation.inboxId);
  const [confirmedInbox, setConfirmedInbox] = useState<string | null>(null);

  const sourceVerified =
    detail.isReady && (!openedDuringRefresh || detail.isFetchedAfterMount);

  const resolved =
    conversation.status === "resolved" ||
    (move.error instanceof RefusedWrite &&
      move.error.status === 409 &&
      resolutionConflict.safeParse(move.error.payload).success);

  const target = {
    conversationId: conversation.id,
    sourceInboxId,
    confirmResolved: resolved,
  };

  const available = inboxes.data.filter(
    (inbox) => inbox.tenantId === conversation.tenantId && inbox.id !== "",
  );

  const source = available.find((inbox) => inbox.id === conversation.inboxId);

  const destinations = available.filter(
    (inbox) => inbox.id !== conversation.inboxId,
  );

  const canMove = (destinationId: string, reason: string) =>
    !move.isPending &&
    !move.isSuccess &&
    !inboxes.isError &&
    sourceVerified &&
    source?.id === sourceInboxId &&
    destinations.some((inbox) => inbox.id === destinationId) &&
    moveReason.safeParse(reason).success &&
    (!resolved || confirmedInbox === destinationId);

  const form = useAsymForm({
    defaultValues: { destinationInboxId: "", reason: "" },
    onSubmit: async ({ value }) => {
      const destination = destinations.find(
        (inbox) => inbox.id === value.destinationInboxId,
      );

      if (!source || !destination || !canMove(destination.id, value.reason)) {
        return;
      }

      try {
        const result = await move.mutateAsync({
          ...target,
          destinationInboxId: destination.id,
          reason: value.reason.trim(),
        });

        toast.success(`Moved to ${destination.name}.`, {
          description: result.assigneeCleared
            ? "The conversation is now unassigned."
            : undefined,
        });
        onClose();
      } catch (error) {
        if (
          error instanceof RefusedWrite &&
          [400, 409].includes(error.status)
        ) {
          inboxes.refetch().catch(globalThis.reportError);
          await detail.refetch();
        }
      }
    },
  });

  const held = move.heldFor({ ...target, ...form.state.values });
  const failure = moveFailure(move.error);

  const unavailable = inboxes.isLoading
    ? "Loading inboxes…"
    : "Couldn’t verify the current inbox.";

  const readAgain = () => {
    if (held) {
      move.readAgain();
    } else {
      detail.refetch().catch(globalThis.reportError);
    }
  };

  if (openedDuringRefresh && !sourceVerified && move.isIdle && !held) {
    return (
      <>
        <DialogHeader>
          <DialogTitle>Move to inbox</DialogTitle>
          <DialogDescription>
            {detail.isRefreshing
              ? "Checking the current inbox…"
              : "Couldn’t verify the current inbox."}
          </DialogDescription>
        </DialogHeader>
        {!detail.isRefreshing && (
          <Button type="button" variant="outline" onClick={readAgain}>
            Read again
          </Button>
        )}
      </>
    );
  }

  const header = (
    <DialogHeader>
      <DialogTitle>Move to inbox</DialogTitle>
      <DialogDescription>
        <span className="wrap-anywhere">
          {sourceVerified && source && !inboxes.isError
            ? `Current inbox: ${source.name} (${source.inboundAddress})`
            : unavailable}
        </span>
      </DialogDescription>
      {failure ? <FieldError>{failure}</FieldError> : null}
    </DialogHeader>
  );

  if (!source || inboxes.isError) {
    return (
      <>
        {header}
        {!inboxes.isLoading && (
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              inboxes.refetch().catch(globalThis.reportError);
            }}
          >
            Try again
          </Button>
        )}
      </>
    );
  }

  if (
    !move.isPending &&
    (source.id !== sourceInboxId || destinations.length === 0)
  ) {
    return (
      <>
        {header}
        <p role="alert" className="text-sm text-muted-foreground">
          {source.id === sourceInboxId
            ? "No other inbox is available."
            : "The inbox changed. Reopen this dialog to review the new inbox."}
        </p>
        <DialogFooter>
          <Button type="button" onClick={onClose}>
            Done
          </Button>
        </DialogFooter>
      </>
    );
  }

  return (
    <>
      {header}
      <form
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();

          if (!form.state.isSubmitting) {
            form.handleSubmit().catch(globalThis.reportError);
          }
        }}
      >
        <form.AppField name="destinationInboxId">
          {(field) => (
            <field.SelectField
              label="Destination inbox"
              placeholder="Choose an inbox"
              disabled={move.isPending}
              options={destinations.map((inbox) => ({
                value: inbox.id,
                label: (
                  <span className="min-w-0 truncate">
                    {inbox.name} ({inbox.inboundAddress})
                  </span>
                ),
              }))}
            />
          )}
        </form.AppField>
        <form.AppField name="reason" validators={{ onChange: moveReason }}>
          {(field) => (
            <field.TextareaField
              label="Reason"
              disabled={move.isPending}
              description="Enter 5–500 characters for the audit log."
            />
          )}
        </form.AppField>
        {!failure && (held || detail.isError) ? (
          <FieldError>
            {held
              ? "Check an earlier change before moving this conversation."
              : "Couldn’t refresh this conversation."}
          </FieldError>
        ) : null}
        {held || detail.isError ? (
          <Button type="button" variant="outline" onClick={readAgain}>
            Read again
          </Button>
        ) : null}
        <form.Subscribe
          selector={({ values, isSubmitting }) =>
            [values, isSubmitting] as const
          }
        >
          {([{ destinationInboxId, reason }, isSubmitting]) => (
            <>
              {resolved ? (
                <FieldLabel>
                  <Checkbox
                    checked={confirmedInbox === destinationInboxId}
                    disabled={!destinationInboxId || move.isPending}
                    onCheckedChange={(checked) =>
                      setConfirmedInbox(checked ? destinationInboxId : null)
                    }
                  />
                  Move this conversation and keep it resolved.
                </FieldLabel>
              ) : null}
              <DialogFooter>
                <Button
                  variant="outline"
                  type="button"
                  onClick={onClose}
                  disabled={move.isPending}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  disabled={
                    isSubmitting || held || !canMove(destinationInboxId, reason)
                  }
                >
                  {move.isPending ? "Moving…" : "Move conversation"}
                </Button>
              </DialogFooter>
            </>
          )}
        </form.Subscribe>
      </form>
    </>
  );
}

export function ConversationInboxMove({ conversation }: MoveProps) {
  const { user, hasCapability } = useMC();
  const [open, setOpen] = useState(false);
  const [opening, setOpening] = useState(0);
  const move = useMoveSupportConversation();

  if (
    user?.tenantId !== conversation.tenantId ||
    !hasCapability("admin.dashboard.access")
  ) {
    return null;
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (move.isPending) {
          return;
        }

        if (next) {
          move.reset();
          setOpening((previous) => previous + 1);
        }

        setOpen(next);
      }}
    >
      <DialogTrigger
        render={
          <Button type="button" variant="ghost" size="sm">
            <Inbox aria-hidden="true" />
            Move to inbox
          </Button>
        }
      />
      <DialogContent scrollable showCloseButton={!move.isPending}>
        <MoveForm
          key={opening}
          conversation={conversation}
          move={move}
          onClose={() => setOpen(false)}
        />
      </DialogContent>
    </Dialog>
  );
}
