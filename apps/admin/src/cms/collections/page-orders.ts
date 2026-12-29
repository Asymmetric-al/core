import { tenantScoped } from "../tenancy/tenant-scoped";
import { siteField } from "./site-field";

import type { CollectionConfig } from "payload";

export const PageOrders: CollectionConfig = tenantScoped(
  {
    slug: "page-orders",
    labels: { singular: "Page order", plural: "Page orders" },
    authorship: true,
    versions: false,
    admin: {
      hidden: true,
      enableRichTextLink: false,
      enableRichTextRelationship: false,
    },
    fields: [
      siteField(),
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
        name: "position",
        type: "number",
        required: true,
        min: 0,
        defaultValue: 0,
      },
    ],
  },
  {
    actorCreate: false,
    actorUpdate: false,
    actorDelete: false,
    keepsServiceId: false,
  },
);
