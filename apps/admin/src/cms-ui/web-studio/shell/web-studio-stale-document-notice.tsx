"use client";

import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { reloadDocument } from "@asym/database/document-reload";
import { Button } from "@asym/ui/components/shadcn/button";

import { PageConflict } from "../pages/document/PageConflict";
import { loadedSaveKey, useStaleDocument } from "./web-studio-loaded-save";
import {
  useWebStudioRefusalNotice,
  useWebStudioStaleRefusal,
} from "./web-studio-refusal-notice";
import { useSaveStatus } from "./web-studio-save-status";
import {
  LOST_ANSWER_MESSAGE,
  EDITING_MOVED_MESSAGE,
  readInstant,
  STALE_DOCUMENT_MESSAGE,
} from "../../../cms/stale-document";
import type { SaveCheckedCollection } from "../../../cms/stale-document";
import { reloadWebStudioDocument } from "../../../cms/web-studio-document-load";

const DOCUMENT_NAMES: Record<SaveCheckedCollection, string> = {
  forms: "form",
  media: "image",
  navigation: "menu",
  pages: "page",
};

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

  const confirmed = readInstant(stale.acknowledgedAt) !== null;

  const staleMessage = status?.isOutcomeUnknown
    ? LOST_ANSWER_MESSAGE
    : STALE_DOCUMENT_MESSAGE;

  const otherMessage =
    stale.code === "editing_moved" ? EDITING_MOVED_MESSAGE : staleMessage;

  const message =
    stale.code === "locked"
      ? `${stale.editor ?? "Someone else"} is editing this ${DOCUMENT_NAMES[stale.collection]}. Your unsaved changes are still here. Compare or copy them before you reload.`
      : otherMessage;

  return (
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
            {stale.collection === "pages" ||
            stale.collection === "navigation" ? (
              <PageConflict
                collection={stale.collection}
                key={stale.id}
                id={stale.id}
              />
            ) : null}
            <Button
              size="sm"
              variant="outline"
              onClick={
                stale.collection === "navigation"
                  ? reloadDocument
                  : reloadWebStudioDocument
              }
            >
              Reload
            </Button>
          </div>
        </AlertDescription>
      </Alert>
    </div>
  );
}
