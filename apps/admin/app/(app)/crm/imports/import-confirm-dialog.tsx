"use client";

import { runDetached } from "../../_lib/route-guards";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@asym/ui/components/shadcn/alert-dialog";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import { useId, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";

import { useImportCommand } from "./use-import-command";

import type { Status } from "@asym/database/types";

export function ImportConfirmDialog({
  batchId,
  trigger,
  title,
  description,
  action,
  conflictNotice,
  focusAfterRef,
  run,
}: {
  batchId: string;
  trigger: string;
  title: string;
  description: string;
  action: string;
  conflictNotice: ReactNode;
  focusAfterRef: RefObject<HTMLElement | null>;
  run: (reason: string) => Promise<Status>;
}) {
  const reasonId = useId();
  const reasonHelpId = useId();
  const reasonErrorId = useId();
  const titleRef = useRef<HTMLHeadingElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const command = useImportCommand(batchId, run);
  const { error } = command;

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (command.inFlightRef.current) {
          return;
        }

        command.reset();
        setOpen(next);
      }}
    >
      <AlertDialogTrigger
        ref={triggerRef}
        render={
          <Button variant="outline" className="self-start">
            {trigger}
          </Button>
        }
      />
      <AlertDialogContent
        scrollable
        initialFocus={titleRef}
        finalFocus={() =>
          triggerRef.current?.isConnected
            ? triggerRef.current
            : focusAfterRef.current
        }
      >
        <AlertDialogHeader>
          <AlertDialogTitle ref={titleRef} tabIndex={-1}>
            {title}
          </AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <Field data-invalid={error ? true : undefined}>
          <FieldLabel htmlFor={reasonId}>Reason</FieldLabel>
          <Textarea
            id={reasonId}
            value={command.reason}
            maxLength={500}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? reasonErrorId : reasonHelpId}
            onChange={(event) => command.setReason(event.target.value)}
          />
          {error ? (
            <FieldError id={reasonErrorId}>{error.message}</FieldError>
          ) : (
            <FieldDescription id={reasonHelpId}>
              Kept with the import&apos;s record.
            </FieldDescription>
          )}
        </Field>
        {error?.status === 409 ? conflictNotice : null}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={command.busy}>Cancel</AlertDialogCancel>
          <Button
            type="button"
            variant="destructive"
            disabled={command.busy}
            onClick={() => runDetached(command.submit())}
          >
            {action}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
