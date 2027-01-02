import {
  MAX_LABEL,
  MAX_MENU_ITEMS,
  MENU_NAMES,
  SITE_DESTINATIONS,
  GROUP_LIMIT,
} from "@asym/lib/cms/public-menu";

import { sameSitePageOptions } from "./page-builders";
import { siteField } from "./site-field";
import { studioDocumentEditViews } from "../../cms-ui/web-studio/shell/document-tabs";
import {
  blankAsNull,
  incompleteLinkRefusals,
  navigationItemsRule,
  uniqueMenuRule,
} from "../tenancy/navigation-rules";
import {
  prepareMenuRestore,
  protectMenu,
  checkpointMenu,
} from "../tenancy/menu-history";
import { checkpointConflict } from "../tenancy/page-history";
import { refuse } from "../tenancy/refusal";
import { refuseEditedDelete } from "../tenancy/stale-save";
import { tenantScoped } from "../tenancy/tenant-scoped";

import { isJsonBodyArray, isString } from "../../../lib/value-guards";

import type { JsonBodyValue } from "../../../lib/value-guards";
import type {
  CollectionConfig,
  Field,
  FieldHookArgs,
  TypeWithID,
} from "payload";

function onCreate(fallback: "primary" | "link") {
  return ({ operation, value }: FieldHookArgs<TypeWithID, JsonBodyValue>) =>
    operation === "create" && value === undefined ? fallback : value;
}

function linkFields(): Field[] {
  return [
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
      name: "sitePath",
      type: "select",
      label: "Website destination",
      options: SITE_DESTINATIONS,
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
  ];
}

export const Navigation: CollectionConfig = tenantScoped(
  {
    slug: "navigation",
    authorship: true,
    versions: false,
    hooks: {
      beforeOperation: [prepareMenuRestore],
      beforeChange: [protectMenu],
      afterChange: [checkpointMenu],
      beforeDelete: [refuseEditedDelete("navigation")],
      afterError: [checkpointConflict],
    },
    admin: {
      defaultColumns: ["purpose", "label", "updatedAt"],
      useAsTitle: "label",
      enableRichTextLink: false,
      enableRichTextRelationship: false,
      components: {
        views: {
          list: {
            Component:
              "/src/cms-ui/web-studio/navigation/list/NavigationNativeListView.tsx#NavigationNativeListView",
          },
          edit: studioDocumentEditViews(
            "/src/cms-ui/web-studio/navigation/document/NavigationNativeEditViewServer.tsx#NavigationNativeEditViewServer",
          ),
        },
      },
    },
    fields: [
      siteField(),
      {
        name: "purpose",
        type: "select",
        label: "Menu",
        required: true,
        defaultValue: "primary",
        hooks: { beforeValidate: [onCreate("primary")] },
        options: Object.entries(MENU_NAMES).map(([value, label]) => ({
          value,
          label,
        })),
      },
      {
        name: "label",
        type: "text",
        required: true,
      },
      {
        name: "items",
        admin: {
          components: {
            Field:
              "/src/cms-ui/web-studio/navigation/document/NavigationItemsField.tsx#NavigationItemsField",
          },
        },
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
            name: "kind",
            type: "select",
            required: true,
            defaultValue: "link",
            hooks: { beforeValidate: [onCreate("link")] },
            options: [
              { label: "Link", value: "link" },
              { label: "Group", value: "group" },
            ],
          },
          ...linkFields(),
          {
            name: "prominent",
            label: "Show as a button",
            type: "checkbox",
            defaultValue: false,
            admin: {
              condition: (data, row) =>
                row?.prominent === true ||
                (data?.purpose !== "footer" && row?.kind !== "group"),
            },
          },
          {
            name: "links",
            label: "Links",
            type: "array",
            maxRows: GROUP_LIMIT,
            admin: {
              condition: (_data, row) =>
                row?.kind === "group" ||
                (isJsonBodyArray(row?.links) && row.links.length > 0),
            },
            fields: linkFields(),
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
    rules: [navigationItemsRule, uniqueMenuRule],
  },
);
