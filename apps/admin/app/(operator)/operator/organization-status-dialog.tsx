"use client";

import { statusReasonSchema } from "@asym/api/operator/tenant-answers";
import type {
  OperatorOrganization,
  OrganizationStatus,
  OrganizationStatusAnswer,
} from "@asym/api/operator/tenant-answers";
import { useAsymForm } from "@asym/ui/components/primitives/tanstack-form";
import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@asym/ui/components/shadcn/alert-dialog";
import { Button } from "@asym/ui/components/shadcn/button";
import { useMutation } from "@tanstack/react-query";
import { useRef } from "react";
import { z } from "zod";

import {
  changeOrganizationStatus,
  isSessionRefusedWrite,
} from "./operator-organizations-api";
import { SessionRefusedAlert } from "./session-refused-alert";

import { isUnconfirmedWrite } from "@/features/mission-control/use-reread-after-unknown";
import { runDetached } from "@/lib/detached";

export interface StatusChange {
  organization: OperatorOrganization;
  status: OrganizationStatus;
}

const WORDS: Record<
  OrganizationStatus,
  { title: string; action: string; pending: string; effects: string[] }
> = {
  suspended: {
    title: "Suspend",
    action: "Suspend organization",
    pending: "Suspending…",
    effects: [
      "The public website and checkout stop answering, and no new gift can start.",
      "Staff and missionaries lose access to this organization. Donors lose their portal, except the page where they stop monthly gifts.",
      "Monthly gifts already running are not stopped. The payment provider keeps charging donors until each gift is stopped.",
      "You can reactivate the organization later.",
    ],
  },
  active: {
    title: "Reactivate",
    action: "Reactivate organization",
    pending: "Reactivating…",
    effects: [
      "Staff, missionaries and donors get their access back.",
      "The public website and giving return without publishing again, and held gifts continue.",
      "Invitations that expired in the meantime have to be sent again.",
    ],
  },
  closed: {
    title: "Close",
    action: "Close permanently",
    pending: "Closing…",
    effects: [
      "Closing is permanent. Nobody can reopen this organization.",
      "The public website, giving and all access stay off. Donors also lose the page where they stop monthly gifts.",
      "Nothing is deleted, and nothing is exported.",
      "Closing is refused while gifts, monthly gifts, refunds or disputes are unsettled.",
    ],
  },
};

const SUSPEND_FIRST =
  "This organization is active. Suspend it first if it has traffic, because new gifts can keep arriving while you settle the old ones.";

function StatusForm({
  change: { organization, status },
  onClose,
  onChanged,
  onUnconfirmed,
  onRefused,
  onCheckSession,
  onPending,
}: {
  change: StatusChange;
  onClose: () => void;
  onChanged: (answer: OrganizationStatusAnswer) => void;
  onUnconfirmed: (error: Error) => void;
  onRefused: () => void;
  onCheckSession: () => void;
  onPending: (pending: boolean) => void;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const submitting = useRef(false);
  const words = WORDS[status];
  const closing = status === "closed";

  const write = useMutation({
    mutationFn: changeOrganizationStatus,
    onMutate: () => onPending(true),
    onSettled: () => onPending(false),
  });

  const message = write.error?.message;

  const sessionRefused =
    write.error !== null && isSessionRefusedWrite(write.error);

  const refusal =
    sessionRefused || isUnconfirmedWrite(write.error) ? undefined : message;

  const form = useAsymForm({
    defaultValues: { reason: "", confirmation: "" },
    validators: {
      onChange: z.object({
        reason: statusReasonSchema,
        confirmation: z
          .string()
          .refine(
            (typed) => !closing || typed.trim() === organization.slug,
            `Type ${organization.slug} exactly.`,
          ),
      }),
    },
    onSubmit: async ({ value }) => {
      try {
        onChanged(
          await write.mutateAsync({
            tenantId: organization.id,
            status,
            reason: value.reason.trim(),
          }),
        );
      } catch (error) {
        if (isUnconfirmedWrite(error)) {
          onUnconfirmed(error);
        } else {
          onRefused();
        }
      }
    },
  });

  async function submit() {
    if (submitting.current) {
      return;
    }

    submitting.current = true;

    try {
      await form.handleSubmit();
    } finally {
      submitting.current = false;
    }

    if (!form.state.isValid) {
      formRef.current
        ?.querySelector<HTMLElement>('[aria-invalid="true"]')
        ?.focus();
    }
  }

  return (
    <form
      ref={formRef}
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        runDetached(submit());
      }}
    >
      <AlertDialogHeader>
        <AlertDialogTitle>
          <span className="wrap-anywhere">
            {words.title} {organization.name}?
          </span>
        </AlertDialogTitle>
        <AlertDialogDescription render={<div />}>
          <ul className="flex list-disc flex-col gap-1 pl-4 text-left">
            {words.effects.map((effect) => (
              <li key={effect}>{effect}</li>
            ))}
          </ul>
        </AlertDialogDescription>
      </AlertDialogHeader>
      {closing && organization.status === "active" ? (
        <Alert variant="warning" role="note">
          <AlertDescription>{SUSPEND_FIRST}</AlertDescription>
        </Alert>
      ) : null}
      <form.AppField name="reason">
        {(field) => (
          <field.TextareaField
            label="Reason"
            description="Staff who may read the organization’s audit log can read this. Leave out personal details."
            disabled={write.isPending}
          />
        )}
      </form.AppField>
      {closing ? (
        <form.AppField name="confirmation">
          {(field) => (
            <field.TextField
              label={`Type ${organization.slug} to confirm`}
              autoComplete="off"
              disabled={write.isPending}
            />
          )}
        </form.AppField>
      ) : null}
      {sessionRefused ? (
        <SessionRefusedAlert onCheckSession={onCheckSession} />
      ) : null}
      {refusal ? (
        <Alert variant="destructive">
          <AlertDescription>{refusal}</AlertDescription>
        </Alert>
      ) : null}
      <AlertDialogFooter>
        <AlertDialogCancel
          type="button"
          disabled={write.isPending}
          onClick={onClose}
        >
          Cancel
        </AlertDialogCancel>
        <Button
          type="submit"
          variant={status === "active" ? "default" : "destructive"}
          disabled={write.isPending}
        >
          {write.isPending ? words.pending : words.action}
        </Button>
      </AlertDialogFooter>
    </form>
  );
}

export function OrganizationStatusDialog({
  change,
  finalFocus,
  onClose,
  ...outcomes
}: {
  change: StatusChange | null;
  finalFocus: () => HTMLElement | boolean;
  onClose: () => void;
  onChanged: (answer: OrganizationStatusAnswer) => void;
  onUnconfirmed: (error: Error) => void;
  onRefused: () => void;
  onCheckSession: () => void;
}) {
  const pending = useRef(false);

  return (
    <AlertDialog
      open={change !== null}
      onOpenChange={(open) => {
        if (!open && !pending.current) {
          onClose();
        }
      }}
    >
      {change ? (
        <AlertDialogContent scrollable finalFocus={finalFocus}>
          <StatusForm
            change={change}
            onClose={onClose}
            onPending={(now) => {
              pending.current = now;
            }}
            {...outcomes}
          />
        </AlertDialogContent>
      ) : null}
    </AlertDialog>
  );
}
