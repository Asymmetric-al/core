"use client";

import { Badge } from "@asym/ui/components/shadcn/badge";
import { useAuth, useDocumentInfo } from "@payloadcms/ui";
import { useState } from "react";

import {
  isJsonBodyRecord,
  isPlainObject,
  isString,
} from "../../../../../lib/value-guards";
import { getWebStudioCollectionConfig } from "../../collections/config";
import { NativeCollectionEditView } from "../../collections/shared/document-workspace/NativeCollectionEditView";
import { PicturePanel } from "../PicturePanel";
import { useRouter } from "../../routing";
import {
  loadedSaveKey,
  useHasHeardGone,
  useIsDocumentHeld,
} from "../../shell/web-studio-loaded-save";
import {
  MediaContainButton,
  MediaDeleteButton,
} from "../media-library-controls";

import type { JsonBodyValue } from "../../../../../lib/value-guards";
import type { StudioEditViewProps } from "../../collections/shared/document-workspace/NativeCollectionEditView";
import type { AuthenticatedUser } from "payload";

export function canContainMediaAsset(
  user: AuthenticatedUser | JsonBodyValue,
): boolean {
  return isJsonBodyRecord(user) && user.canPublish === true;
}

export function MediaNativeEditView({
  custody,
  ...props
}: StudioEditViewProps & { custody?: "contained" | "deleted" | null }) {
  const { user } = useAuth();
  const { id, data, docPermissions } = useDocumentInfo();
  const router = useRouter();

  const saveKey = isString(id) ? loadedSaveKey("media", id) : null;
  const isHeld = useIsDocumentHeld(saveKey, props.otherEditor);
  const isGone = useHasHeardGone(saveKey);

  const alt =
    isPlainObject(data) && "alt" in data && isString(data.alt)
      ? data.alt
      : null;

  const label = alt && alt.trim() ? alt : "This image";

  const [confirmed, setConfirmed] = useState<{
    id: string;
    status: "contained" | "deleted";
  } | null>(null);

  const status = confirmed && confirmed.id === id ? confirmed.status : custody;
  const deleted = custody === "deleted" || status === "deleted";
  const contained = !deleted && status === "contained";
  const canContain = !deleted && !contained && canContainMediaAsset(user);

  return (
    <NativeCollectionEditView
      {...props}
      studioCollection="media"
      hideMediaPreview={contained || deleted}
      documentPanel={
        isString(id) && docPermissions?.update && !contained && !deleted ? (
          <div className="p-4">
            <PicturePanel key={id} assetId={id} />
          </div>
        ) : null
      }
      documentActions={
        isString(id) && docPermissions?.update ? (
          <div className="flex flex-wrap items-center gap-2">
            {deleted ? <Badge variant="secondary">File deleted</Badge> : null}
            {contained ? (
              <Badge variant="secondary">Image contained</Badge>
            ) : null}
            {canContain ? (
              <MediaContainButton
                id={id}
                label={label}
                onContained={() => {
                  setConfirmed({ id, status: "contained" });
                  router.refresh();
                }}
              />
            ) : null}
            <MediaDeleteButton
              id={id}
              label={label}
              fileDeleted={deleted}
              isHeld={isHeld && !isGone}
              onFileDeleted={() => setConfirmed({ id, status: "deleted" })}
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
