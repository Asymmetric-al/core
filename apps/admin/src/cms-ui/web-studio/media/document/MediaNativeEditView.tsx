"use client";

import { useAuth, useDocumentInfo } from "@payloadcms/ui";

import {
  isJsonBodyRecord,
  isPlainObject,
  isString,
} from "../../../../../lib/value-guards";
import { getWebStudioCollectionConfig } from "../../collections/config";
import { NativeCollectionEditView } from "../../collections/shared/document-workspace/NativeCollectionEditView";
import { useRouter } from "../../routing";
import {
  MediaContainButton,
  MediaDeleteButton,
} from "../media-library-controls";

import type { JsonBodyValue } from "../../../../../lib/value-guards";
import type { AuthenticatedUser, DocumentViewClientProps } from "payload";

export function canContainMediaAsset(
  user: AuthenticatedUser | JsonBodyValue,
): boolean {
  return isJsonBodyRecord(user) && user.canPublish === true;
}

export function MediaNativeEditView(props: DocumentViewClientProps) {
  const { user } = useAuth();
  const { id, data, docPermissions } = useDocumentInfo();
  const router = useRouter();

  const alt =
    isPlainObject(data) && "alt" in data && isString(data.alt)
      ? data.alt
      : null;

  const label = alt && alt.trim() ? alt : "This image";
  const canContain = canContainMediaAsset(user);

  return (
    <NativeCollectionEditView
      {...props}
      studioCollection="media"
      documentActions={
        isString(id) && docPermissions?.update ? (
          <div className="flex flex-wrap items-center gap-2">
            {canContain ? (
              <MediaContainButton
                id={id}
                label={label}
                onContained={() => router.refresh()}
              />
            ) : null}
            <MediaDeleteButton
              id={id}
              label={label}
              onDeleted={() =>
                router.push(getWebStudioCollectionConfig("media").listPath)
              }
            />
          </div>
        ) : null
      }
    />
  );
}
