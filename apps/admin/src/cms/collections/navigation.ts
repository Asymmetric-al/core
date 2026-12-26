import { MAX_LABEL, MAX_MENU_ITEMS } from "@asym/lib/cms/public-menu";

import { sameSitePageOptions } from "./page-builders";
import { siteField } from "./site-field";
import { isNativeCollectionWebStudioEnabled } from "../../cms-ui/web-studio/feature-flags";
import { studioDocumentEditViews } from "../../cms-ui/web-studio/shell/document-tabs";
import {
  blankAsNull,
  incompleteLinkRefusals,
  navigationItemsRule,
} from "../tenancy/navigation-rules";
import { refuse } from "../tenancy/refusal";
import { tenantScoped } from "../tenancy/tenant-scoped";

import { isString } from "../../../lib/value-guards";

import type { JsonBodyValue } from "../../../lib/value-guards";
import type { CollectionConfig, FieldHookArgs, TypeWithID } from "payload";

const navigationAdmin: NonNullable<CollectionConfig["admin"]> = {
  defaultColumns: ["label", "updatedAt"],
  useAsTitle: "label",
  enableRichTextLink: false,
  enableRichTextRelationship: false,
};

if (isNativeCollectionWebStudioEnabled("navigation")) {
  navigationAdmin.components = {
    views: {
      list: {
        Component:
          "/src/cms-ui/web-studio/navigation/list/NavigationNativeListView.tsx#NavigationNativeListView",
      },
      edit: studioDocumentEditViews(
        "/src/cms-ui/web-studio/navigation/document/NavigationNativeEditView.tsx#NavigationNativeEditView",
      ),
    },
  };
}

export const Navigation: CollectionConfig = tenantScoped(
  {
    slug: "navigation",
    authorship: true,
    versions: false,
    admin: navigationAdmin,
    fields: [
      siteField(),
      {
        name: "label",
        type: "text",
        required: true,
      },
      {
        name: "items",
        type: "array",
        required: true,
        hooks: {
          beforeValidate: [
            ({ req, value }: FieldHookArgs<TypeWithID, JsonBodyValue>) => {
              const refusals = incompleteLinkRefusals(value);

              if (refusals.length > 0) {
                refuse(req, "navigation", refusals);
              }

              return value;
            },
          ],
        },
        maxRows: MAX_MENU_ITEMS,
        fields: [
          {
            name: "label",
            type: "text",
            required: true,
            admin: { description: `Up to ${MAX_LABEL} characters.` },
          },
          {
            name: "page",
            type: "relationship",
            relationTo: "pages",
            filterOptions: sameSitePageOptions,
          },
          {
            name: "href",
            label: "Web address",
            type: "text",
            hooks: {
              beforeValidate: [
                ({ value }: { value?: JsonBodyValue }) => blankAsNull(value),
              ],
            },
          },
          {
            name: "openInNewTab",
            label: "Open in a new tab",
            type: "checkbox",
            defaultValue: false,
            admin: {
              condition: (_data, siblingData) =>
                isString(siblingData?.href) && siblingData.href.trim() !== "",
            },
          },
        ],
      },
    ],
  },
  {
    actorCreate: true,
    actorUpdate: true,
    actorDelete: true,
    keepsServiceId: false,
    rules: [navigationItemsRule],
  },
);
