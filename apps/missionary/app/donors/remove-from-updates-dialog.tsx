"use client";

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
import * as React from "react";

import type { PartnerUpdateAccess } from "./use-partner-update-access";

export function RemoveFromUpdatesDialog({
  partnerName,
  access,
  returnFocusTo,
}: {
  partnerName: string;
  access: PartnerUpdateAccess;
  returnFocusTo: React.RefObject<HTMLElement | null>;
}) {
  const cancelRef = React.useRef<HTMLButtonElement | null>(null);

  return (
    <AlertDialog
      open={access.isOpen}
      onOpenChange={(open, details) => {
        if (open) {
          return;
        }

        if (access.isSaving) {
          details.cancel();

          return;
        }

        access.close();
      }}
    >
      <AlertDialogContent initialFocus={cancelRef} finalFocus={returnFocusTo}>
        <AlertDialogHeader>
          <AlertDialogTitle>
            Remove {partnerName} from your partners-only updates?
          </AlertDialogTitle>
          <AlertDialogDescription>
            The account linked to this partner won’t be able to read them, even
            after a gift to you. If this person signs in with an account that
            isn’t linked to this partner, that account isn’t affected. They can
            still read your public updates, and you can let them back in at any
            time.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {access.error ? (
          <p role="alert" className="text-sm text-destructive">
            {access.error}
          </p>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogCancel ref={cancelRef} disabled={access.isSaving}>
            Cancel
          </AlertDialogCancel>
          <Button
            type="button"
            variant="destructive"
            disabled={access.isSaving}
            focusableWhenDisabled={access.isSaving}
            onClick={() => {
              access.remove().catch(() => undefined);
            }}
          >
            {access.isSaving ? "Removing…" : "Remove"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
