import { hasActiveFolderCommand } from "../folders/command-token";
import { tenantScoped } from "../tenancy/tenant-scoped";

import type { CollectionConfig } from "payload";

export const LibraryPlacements: CollectionConfig = tenantScoped(
  {
    slug: "library-placements",
    labels: { singular: "Library placement", plural: "Library placements" },
    authorship: false,
    versions: false,
    admin: {
      hidden: true,
      useAsTitle: "id",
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
        name: "page",
        type: "relationship",
        relationTo: "pages",
        required: true,
        index: true,
        maxDepth: 0,
      },
      {
        name: "folder",
        type: "relationship",
        relationTo: "library-folders",
        required: true,
        index: true,
        maxDepth: 0,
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
