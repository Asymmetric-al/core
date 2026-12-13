"use client";

import { useAuth, useDocumentInfo } from "@payloadcms/ui";

import { getWebStudioCollectionConfig } from "../../collections/config";
import { NativeCollectionEditView } from "../../collections/shared/document-workspace/NativeCollectionEditView";
import { useRouter } from "../../routing";
import {
  MediaContainButton,
  MediaDeleteButton,
} from "../media-library-controls";

import type { DocumentViewClientProps } from "payload";

export function canContainMediaAsset(user: unknown): boolean {
  return (
    Boolean(user) &&
    typeof user === "object" &&
    (user as { canPublish?: unknown }).canPublish === true
  );
}

export function MediaNativeEditView(props: DocumentViewClientProps) {
  const { user } = useAuth();
  const { id, data, docPermissions } = useDocumentInfo();
  const router = useRouter();
  const alt = (data as { alt?: unknown } | undefined)?.alt;
  const label = typeof alt === "string" && alt.trim() ? alt : "This image";
  const canContain = canContainMediaAsset(user);

  return (
    <NativeCollectionEditView
      {...props}
      studioCollection="media"
      documentActions={
        typeof id === "string" && docPermissions?.update ? (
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
