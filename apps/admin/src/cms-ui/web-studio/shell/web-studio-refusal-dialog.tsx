"use client";

import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@asym/ui/components/shadcn/alert-dialog";
import { Button } from "@asym/ui/components/shadcn/button";

import { useSyncExternalStore } from "react";

import { useCreateRecovery } from "./web-studio-document-create";
import {
  dismissWebStudioRefusal,
  useRefusedCall,
  useWebStudioRefusalNotice,
} from "./web-studio-refusal-notice";
import { useUnconfirmedSave } from "./web-studio-save-status";
import { saveAdvice } from "./web-studio-save-message";
import {
  hasUnsavedForm,
  reloadWebStudioDocument,
  subscribeUnsavedForms,
} from "../../../cms/web-studio-document-load";

import type { WebStudioRefusal } from "../../../cms/auth/web-studio-refusal";

const TITLES: Record<WebStudioRefusal, string> = {
  no_session: "Your session has ended",
  no_selection: "Choose an organization first",
  site_mismatch: "This page is for a website that isn't open now",
  scope_mismatch: "This page belongs to another organization",
};

function WebStudioStaleNotice({
  refusal,
  unsaved,
  message,
}: {
  refusal: WebStudioRefusal;
  unsaved: boolean;
  message: string;
}) {
  return (
    <div className="fixed inset-x-4 bottom-4 z-50 mx-auto max-w-lg">
      <Alert role="status" variant="destructive">
        <AlertTitle>{TITLES[refusal]}</AlertTitle>
        <AlertDescription>
          {message}
          <Button
            className="mt-2"
            size="sm"
            variant="outline"
            onClick={() => reloadWebStudioDocument()}
          >
            {unsaved ? "Reload without saving" : "Reload"}
          </Button>
        </AlertDescription>
      </Alert>
    </div>
  );
}

export function WebStudioRefusalDialog() {
  const refusal = useWebStudioRefusalNotice();
  const call = useRefusedCall();
  const creation = useCreateRecovery(call?.savedKey);
  const retry = creation?.action === "try";

  const hasEdits = useSyncExternalStore(
    subscribeUnsavedForms,
    hasUnsavedForm,
    () => false,
  );

  const pending = useUnconfirmedSave(call?.savedKey);
  const unsaved = hasEdits && !call?.restore;
  const reason = call?.refusal;

  if (!reason) {
    return null;
  }

  const message = saveAdvice({
    action: call.restore ? "restore" : "save",
    unconfirmed: pending,
    ...creation,
    reason,
    atRisk: retry ? creation.atRisk : unsaved,
    notice: true,
  });

  if (!refusal) {
    return (
      <WebStudioStaleNotice
        refusal={reason}
        unsaved={unsaved}
        message={message}
      />
    );
  }

  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open) {
          dismissWebStudioRefusal(retry);
        }
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{TITLES[reason]}</AlertDialogTitle>
          <AlertDialogDescription>{message}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          {retry ? (
            <AlertDialogCancel>Keep form open</AlertDialogCancel>
          ) : (
            <>
              <AlertDialogCancel>
                {unsaved ? "Keep form open" : "Not now"}
              </AlertDialogCancel>
              <AlertDialogAction onClick={() => reloadWebStudioDocument()}>
                {unsaved ? "Reload without saving" : "Reload"}
              </AlertDialogAction>
            </>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
