"use client";

import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import { useDocumentInfo } from "@payloadcms/ui";

import { isSaveCheckedCollection } from "../../../cms/stale-document";
import { isString } from "../../../../lib/value-guards";
import { usePathname } from "../routing";
import { DocumentLeaveGuard } from "../collections/shared/document-workspace/document-leave-guard";
import { saveAdvice } from "./web-studio-save-message";
import { isSaveUnsettled, useOpenSaveStatus } from "./web-studio-save-status";
import { loadedSaveKey, useLoadedSave } from "./web-studio-loaded-save";
import { versionsDocumentId } from "./web-studio-document-save";

export function VersionsLoadedSave() {
  const { collectionSlug, data } = useDocumentInfo();
  const pathname = usePathname() ?? "";

  const collection = isSaveCheckedCollection(collectionSlug)
    ? collectionSlug
    : null;

  const id = collection ? versionsDocumentId(pathname, collection) : null;
  const savedAt: unknown = data?.updatedAt;

  const status = useOpenSaveStatus(
    collection && id ? loadedSaveKey(collection, id) : null,
  );

  useLoadedSave(collection, id, isString(savedAt) ? savedAt : null);

  if (!isSaveUnsettled(status)) {
    return null;
  }

  return (
    <>
      <DocumentLeaveGuard isUnsaved={false} holdsPreview={false} />
      {status?.outcome.kind === "retrying" && !status.inFlight.size ? (
        <div className="fixed inset-x-4 bottom-4 z-50 mx-auto max-w-lg">
          <Alert variant="warning">
            <AlertDescription>
              {saveAdvice({
                action: "restore",
                unconfirmed: status.hasUnconfirmedSave,
                atRisk: false,
                reason: status.outcome.cause,
              })}
            </AlertDescription>
          </Alert>
        </div>
      ) : null}
    </>
  );
}
