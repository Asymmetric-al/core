"use client";

import { isSessionHeld } from "@asym/database/session-hold";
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

import {
  MAYBE_CREATED,
  useUnconfirmedCreate,
} from "./web-studio-document-create";
import {
  dismissWebStudioRefusal,
  useWebStudioRefusalNotice,
  useWebStudioStaleRefusal,
} from "./web-studio-refusal-notice";
import { useUnconfirmedSave } from "./web-studio-save-status";
import { WEB_STUDIO_REFUSAL_MESSAGES } from "../../../cms/auth/web-studio-refusal";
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

const RECOVERY: Record<WebStudioRefusal, string> = {
  no_session: "Sign in again as the same person in another tab.",
  no_selection: "Choose the original organization and website in another tab.",
  scope_mismatch: "Switch back to the original organization in another tab.",
  site_mismatch:
    "Switch back to the original website in another tab, if it is still available.",
};

const mayLoseText = (refusal: WebStudioRefusal) =>
  refusal === "no_session" && !isSessionHeld();

function recovery(refusal: WebStudioRefusal, action: "save" | "try") {
  return mayLoseText(refusal)
    ? `Copy your text first. ${RECOVERY[refusal]}`
    : `${RECOVERY[refusal]} Then ${action} again here.`;
}

function createMessage(refusal: WebStudioRefusal) {
  const outcome = mayLoseText(refusal)
    ? MAYBE_CREATED
    : "You won't get a second one.";

  return `We couldn’t confirm that this was created. Keep this form open. ${recovery(refusal, "try")} ${outcome}`;
}

function refusalMessage(
  refusal: WebStudioRefusal,
  unsaved: boolean,
  pending: boolean,
) {
  if (pending) {
    return `We couldn’t confirm the save. ${recovery(refusal, "save")}`;
  }

  return unsaved
    ? `Your changes are still here. ${recovery(refusal, "save")} Reloading will discard your changes.`
    : WEB_STUDIO_REFUSAL_MESSAGES[refusal];
}

function WebStudioStaleNotice({
  refusal,
  unsaved,
  pending,
}: {
  refusal: WebStudioRefusal;
  unsaved: boolean;
  pending: boolean;
}) {
  return (
    <div className="fixed inset-x-4 bottom-4 z-50 mx-auto max-w-lg">
      <Alert role="status" variant="destructive">
        <AlertTitle>{TITLES[refusal]}</AlertTitle>
        <AlertDescription>
          {refusalMessage(refusal, unsaved, pending)}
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
  const stale = useWebStudioStaleRefusal();
  const unconfirmed = useUnconfirmedCreate();

  const unsaved = useSyncExternalStore(
    subscribeUnsavedForms,
    hasUnsavedForm,
    () => false,
  );

  const pending = useUnconfirmedSave();

  if (stale !== null) {
    return (
      <WebStudioStaleNotice
        refusal={stale}
        unsaved={unsaved}
        pending={pending}
      />
    );
  }

  if (refusal === null) {
    return null;
  }

  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open) {
          dismissWebStudioRefusal(unconfirmed);
        }
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{TITLES[refusal]}</AlertDialogTitle>
          <AlertDialogDescription>
            {unconfirmed
              ? createMessage(refusal)
              : refusalMessage(refusal, unsaved, pending)}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          {unconfirmed ? (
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
