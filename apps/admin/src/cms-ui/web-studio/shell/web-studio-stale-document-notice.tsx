"use client";

import { reloadDocument } from "@asym/database/document-reload";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";

import { useStaleDocument } from "./web-studio-loaded-save";
import {
  useWebStudioRefusalNotice,
  useWebStudioStaleRefusal,
} from "./web-studio-refusal-notice";
import { STALE_DOCUMENT_MESSAGE } from "../../../cms/stale-document";

export function WebStudioStaleDocumentNotice() {
  const stale = useStaleDocument();
  const openRefusal = useWebStudioRefusalNotice();
  const closedRefusal = useWebStudioStaleRefusal();

  if (!stale || openRefusal || closedRefusal) {
    return null;
  }

  return (
    <div className="fixed inset-x-4 bottom-4 z-50 mx-auto max-w-lg">
      <Alert variant="destructive">
        <AlertTitle>Your changes are not being saved</AlertTitle>
        <AlertDescription>
          {STALE_DOCUMENT_MESSAGE}
          <Button
            className="mt-2"
            size="sm"
            variant="outline"
            onClick={() => reloadDocument()}
          >
            Reload
          </Button>
        </AlertDescription>
      </Alert>
    </div>
  );
}
