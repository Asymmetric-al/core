"use client";

import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";

import { loadedSaveKey, useStaleDocument } from "./web-studio-loaded-save";
import {
  useWebStudioRefusalNotice,
  useWebStudioStaleRefusal,
} from "./web-studio-refusal-notice";
import { useSaveStatus } from "./web-studio-save-status";
import {
  LOST_ANSWER_MESSAGE,
  STALE_DOCUMENT_MESSAGE,
} from "../../../cms/stale-document";
import { reloadWebStudioDocument } from "../../../cms/web-studio-document-load";

export function WebStudioStaleDocumentNotice() {
  const stale = useStaleDocument();
  const openRefusal = useWebStudioRefusalNotice();
  const closedRefusal = useWebStudioStaleRefusal();

  const status = useSaveStatus(
    stale ? loadedSaveKey(stale.collection, stale.id) : null,
  );

  if (!stale || openRefusal || closedRefusal) {
    return null;
  }

  return (
    <div className="fixed inset-x-4 bottom-4 z-50 mx-auto max-w-lg">
      <Alert variant="destructive">
        <AlertTitle>Your changes are not being saved</AlertTitle>
        <AlertDescription>
          {status?.isOutcomeUnknown
            ? LOST_ANSWER_MESSAGE
            : STALE_DOCUMENT_MESSAGE}
          <Button
            className="mt-2"
            size="sm"
            variant="outline"
            onClick={() => reloadWebStudioDocument()}
          >
            Reload
          </Button>
        </AlertDescription>
      </Alert>
    </div>
  );
}
