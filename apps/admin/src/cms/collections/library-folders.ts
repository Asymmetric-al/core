import { hasActiveFolderCommand } from "../folders/command-token";
import { tenantScoped } from "../tenancy/tenant-scoped";

import type { CollectionConfig } from "payload";

export const LibraryFolders: CollectionConfig = tenantScoped(
  {
    slug: "library-folders",
    labels: { singular: "Library folder", plural: "Library folders" },
    authorship: false,
    versions: false,
    admin: {
      hidden: true,
      useAsTitle: "name",
      enableRichTextLink: false,
      enableRichTextRelationship: false,
    },
    fields: [
      {
        name: "site",
        type: "relationship",
        relationTo: "site-presentations",
        required: true,
        index: true,
        maxDepth: 0,
        admin: { hidden: true },
      },
      {
        name: "locale",
        type: "text",
        required: true,
        defaultValue: "en",
        admin: { hidden: true },
      },
      {
        name: "name",
        type: "text",
        required: true,
      },
      {
        name: "normalizedName",
        type: "text",
        required: true,
        index: true,
      },
      {
        name: "parent",
        type: "relationship",
        relationTo: "library-folders",
        required: false,
        index: true,
        maxDepth: 0,
      },
      {
        name: "revision",
        type: "number",
        required: true,
        defaultValue: 1,
      },
    ],
  },
  {
    actorCreate: true,
    actorUpdate: true,
    actorDelete: true,
    keepsServiceId: false,
    actorGate: hasActiveFolderCommand,
    gateRead: true,
  },
);
