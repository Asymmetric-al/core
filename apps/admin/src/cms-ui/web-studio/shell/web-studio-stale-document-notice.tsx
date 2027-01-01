"use client";

import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { reloadDocument } from "@asym/database/document-reload";
import { Button } from "@asym/ui/components/shadcn/button";
import { createPortal } from "react-dom";

import { PageConflict } from "../pages/document/PageConflict";
import { useTopDrawer } from "./web-studio-leave-question";
import { loadedSaveKey, useStaleDocument } from "./web-studio-loaded-save";
import {
  useWebStudioRefusalNotice,
  useWebStudioStaleRefusal,
} from "./web-studio-refusal-notice";
import { useSaveStatus } from "./web-studio-save-status";
import {
  DOCUMENT_NAMES,
  LOST_ANSWER_MESSAGE,
  readInstant,
  STALE_DOCUMENT_MESSAGE,
} from "../../../cms/stale-document";

export function WebStudioStaleDocumentNotice() {
  const stale = useStaleDocument();
  const openRefusal = useWebStudioRefusalNotice();
  const closedRefusal = useWebStudioStaleRefusal();
  const drawer = useTopDrawer();

  const status = useSaveStatus(
    stale ? loadedSaveKey(stale.collection, stale.id) : null,
  );

  if (!stale || openRefusal || closedRefusal) {
    return null;
  }

  const confirmed = readInstant(stale.acknowledgedAt) !== null;

  const message = status?.isOutcomeUnknown
    ? LOST_ANSWER_MESSAGE
    : STALE_DOCUMENT_MESSAGE;

  const notice = (
    <div className="fixed inset-x-4 bottom-4 z-50 mx-auto max-w-lg">
      <Alert variant="destructive">
        <AlertTitle>
          {confirmed
            ? "A newer version was saved"
            : "Your changes are not being saved"}
        </AlertTitle>
        <AlertDescription>
          {confirmed
            ? `Your last change was saved. After that, somebody else saved this ${DOCUMENT_NAMES[stale.collection]}. Copy anything else you want to keep, then reload.`
            : message}
          <div className="mt-2 flex flex-wrap gap-2">
            <PageConflict
              collection={stale.collection}
              key={stale.id}
              id={stale.id}
            />
            <Button size="sm" variant="outline" onClick={reloadDocument}>
              Reload
            </Button>
          </div>
        </AlertDescription>
      </Alert>
    </div>
  );

  return drawer ? createPortal(notice, drawer) : notice;
}
