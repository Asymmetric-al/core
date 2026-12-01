"use client";

import {
  CapabilityResolutionError,
  resolveAssignmentCapabilities,
} from "@asym/auth/capabilities";
import { useAuth, useDocumentInfo } from "@payloadcms/ui";

import { getWebStudioCollectionConfig } from "../../collections/config";
import { NativeCollectionEditView } from "../../collections/shared/document-workspace/NativeCollectionEditView";
import { useRouter } from "../../routing";
import {
  MediaContainButton,
  MediaDeleteButton,
} from "../media-library-controls";

import type { StaffSubrole } from "@asym/database/types";
import type { DocumentViewClientProps } from "payload";

type MediaUserRecord = {
  tenantId?: unknown;
  assignmentId?: unknown;
  staffRole?: unknown;
  isTenantAdmin?: unknown;
};

export function canContainMediaAsset(user: unknown): boolean {
  if (!user || typeof user !== "object") return false;
  const record = user as MediaUserRecord;
  const tenantId =
    typeof record.tenantId === "string" && record.tenantId.length > 0
      ? record.tenantId
      : "media-ui-tenant";
  const assignmentId =
    typeof record.assignmentId === "string" && record.assignmentId.length > 0
      ? record.assignmentId
      : "media-ui-assignment";
  const staffRole =
    typeof record.staffRole === "string" && record.staffRole.length > 0
      ? (record.staffRole as StaffSubrole)
      : null;
  try {
    return resolveAssignmentCapabilities({
      assignmentId,
      tenantId,
      membershipRole: "staff",
      staffRole,
      isTenantAdmin: record.isTenantAdmin === true,
    }).includes("web_studio.publish");
  } catch (error) {
    if (error instanceof CapabilityResolutionError) return false;
    throw error;
  }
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
