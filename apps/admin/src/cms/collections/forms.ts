import { newPublicForm } from "@asym/lib/cms/public-form";
import { z } from "zod";

import { studioDocumentEditViews } from "../../cms-ui/web-studio/shell/document-tabs";
import {
  checkForm,
  pagesWithForm,
  protectPlacedForm,
} from "../tenancy/form-rules";
import { refuseEditedDelete } from "../tenancy/stale-save";
import { tenantScoped } from "../tenancy/tenant-scoped";
import { sameSitePageOptions } from "./page-builders";
import { siteField } from "./site-field";

import type { CollectionConfig } from "payload";

export const Forms: CollectionConfig = tenantScoped(
  {
    slug: "forms",
    labels: { singular: "Form", plural: "Forms" },
    authorship: true,
    versions: false,
    admin: {
      defaultColumns: ["title", "updatedAt"],
      useAsTitle: "title",
      enableRichTextLink: false,
      enableRichTextRelationship: false,
      components: {
        views: {
          list: {
            Component:
              "/src/cms-ui/web-studio/forms/FormsViews.tsx#FormsListView",
          },
          edit: studioDocumentEditViews(
            "/src/cms-ui/web-studio/forms/FormsEditViewServer.tsx#FormsEditViewServer",
          ),
        },
      },
    },
    endpoints: [
      {
        method: "get",
        path: "/:id/placements",
        handler: async (req) => {
          const id = z.guid().safeParse(req.routeParams?.id);

          if (!id.success) {
            return Response.json({ error: "Choose a form." }, { status: 400 });
          }

          return Response.json(
            { docs: await pagesWithForm(req, id.data) },
            {
              headers: { "Cache-Control": "private, no-store" },
            },
          );
        },
      },
    ],
    hooks: { beforeDelete: [refuseEditedDelete("forms"), protectPlacedForm] },
    fields: [
      siteField(),
      {
        name: "locale",
        type: "text",
        required: true,
        defaultValue: "en",
        admin: { hidden: true },
      },
      { name: "title", type: "text", required: true, label: "Form title" },
      {
        name: "purposeLocked",
        type: "checkbox",
        defaultValue: false,
        admin: { hidden: true },
        access: { create: () => false, update: () => false },
      },
      {
        name: "definition",
        type: "json",
        required: true,
        defaultValue: () => newPublicForm("general_inquiry"),
        admin: {
          components: {
            Field: "/src/cms-ui/web-studio/forms/FormBuilder.tsx#FormBuilder",
          },
        },
      },
      {
        name: "confirmationPage",
        type: "relationship",
        relationTo: "pages",
        filterOptions: sameSitePageOptions,
        admin: {
          components: {
            Field:
              "/src/cms-ui/web-studio/forms/FormBuilder.tsx#ConfirmationPage",
          },
        },
      },
    ],
  },
  {
    actorCreate: true,
    actorUpdate: true,
    actorDelete: true,
    keepsServiceId: false,
    rules: [checkForm],
  },
);
