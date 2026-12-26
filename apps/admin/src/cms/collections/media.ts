import { isNativeCollectionWebStudioEnabled } from "../../cms-ui/web-studio/feature-flags";
import { studioDocumentEditViews } from "../../cms-ui/web-studio/shell/document-tabs";
import { tenantScoped } from "../tenancy/tenant-scoped";

import type { CollectionConfig } from "payload";

const mediaAdmin: NonNullable<CollectionConfig["admin"]> = {
  defaultColumns: ["alt", "credit", "folder", "updatedAt"],
  useAsTitle: "alt",
  enableRichTextLink: false,
};

if (isNativeCollectionWebStudioEnabled("media")) {
  mediaAdmin.components = {
    views: {
      edit: studioDocumentEditViews(
        "/src/cms-ui/web-studio/media/document/MediaNativeEditViewServer.tsx#MediaNativeEditViewServer",
      ),
      list: {
        Component:
          "/src/cms-ui/web-studio/media/list/MediaNativeListView.tsx#MediaNativeListView",
      },
    },
  };
}

export const Media: CollectionConfig = tenantScoped(
  {
    slug: "media",
    authorship: true,
    versions: false,
    admin: mediaAdmin,
    fields: [
      {
        name: "alt",
        label: "Alt text",
        type: "text",
        required: true,
      },
      {
        name: "credit",
        type: "text",
      },
      {
        name: "folder",
        type: "text",
      },
    ],
  },
  {
    actorCreate: false,
    actorUpdate: true,
    actorDelete: false,
    keepsServiceId: true,
  },
);
