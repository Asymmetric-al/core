import { isReservedPublicPageSlug } from "@asym/lib/cms/public-page";

import { isString } from "../../../lib/value-guards";
import {
  createLegacyRichTextField,
  createPageLayoutField,
  PAGE_FAMILY_OPTIONS,
  webStudioCreateFlowView,
} from "./page-builders";
import { siteField } from "./site-field";
import { pagesGeneratePreviewURL } from "../../cms-ui/web-studio/adapters/preview-url";
import { isNativePagesWebStudioEnabled } from "../../cms-ui/web-studio/feature-flags";
import { studioDocumentEditViews } from "../../cms-ui/web-studio/shell/document-tabs";
import { pageEditor } from "../page-editor";
import {
  coreRichTextDocumentSchema,
  prepareDraftEditor,
} from "../rich-text-document-schema";
import {
  coerceRestoreAsDraft,
  pageFamilyRule,
  pageKeepsFamilyRule,
  pageKeepsSiteRule,
  recordPageWriteMode,
  refuseLiveWrite,
  refusePublishedStatus,
  refuseRestoreUnderLock,
} from "../tenancy/page-rules";
import { pageProseRule } from "../page-prose";
import { sectionRule } from "../section-rules";
import { tenantScoped } from "../tenancy/tenant-scoped";

import type { CollectionConfig } from "payload";

const nativePagesAdmin = isNativePagesWebStudioEnabled()
  ? {
      components: {
        views: {
          list: {
            Component:
              "/src/cms-ui/web-studio/pages/list/PagesNativeListView.tsx#PagesNativeListView",
          },
          edit: studioDocumentEditViews(
            "/src/cms-ui/web-studio/pages/document/PagesNativeEditView.tsx#PagesNativeEditView",
          ),
          ...webStudioCreateFlowView(
            "/src/cms-ui/web-studio/flows/StandardPageFromTemplateView.tsx#StandardPageFromTemplateView",
          ),
        },
      },
    }
  : {};

export const Pages: CollectionConfig = tenantScoped(
  {
    slug: "pages",
    authorship: true,
    hooks: {
      beforeOperation: [refuseRestoreUnderLock, recordPageWriteMode],
      beforeValidate: [coerceRestoreAsDraft],
    },
    admin: {
      defaultColumns: ["title", "slug", "family", "updatedAt"],
      useAsTitle: "title",
      preview: pagesGeneratePreviewURL,
      enableRichTextRelationship: false,
      ...nativePagesAdmin,
    },
    versions: {
      maxPerDoc: 50,
      drafts: {
        autosave: {
          interval: 2000,
          showSaveDraftButton: true,
        },
        validate: true,
      },
    },
    fields: [
      siteField(),
      {
        name: "family",
        type: "select",
        required: true,
        defaultValue: "standard",
        admin: { isClearable: false, readOnly: true },
        options: [...PAGE_FAMILY_OPTIONS],
      },
      {
        name: "title",
        type: "text",
        required: true,
      },
      {
        name: "slug",
        type: "text",
        required: true,
        index: true,
      },
      {
        name: "summary",
        type: "textarea",
      },
      {
        name: "seoDescription",
        type: "textarea",
        label: "Search description",
        admin: {
          description: "Shown under the page title in search results.",
        },
      },
      {
        name: "templateKey",
        type: "text",
        label: "Starter",
        index: true,
        admin: {
          readOnly: true,
          position: "sidebar",
          description: "The starter this page began from.",
        },
      },
      {
        name: "missionaryId",
        type: "text",
        label: "Missionary ID",
        index: true,
        admin: {
          readOnly: true,
          position: "sidebar",
          condition: (data) => data?.family === "missionary",
        },
      },
      {
        name: "fundId",
        type: "text",
        label: "Fund ID",
        index: true,
        admin: {
          readOnly: true,
          position: "sidebar",
          condition: (data) => data?.family === "project",
        },
      },
      createPageLayoutField(),
      {
        name: "content",
        type: "richText",
        editor: pageEditor,
        jsonSchema: [coreRichTextDocumentSchema],
        hooks: { afterRead: [prepareDraftEditor] },
        label: "Body text",
        admin: {
          description:
            "Shown on the public page only when it has no layout sections.",
          disabled: { column: true, filter: true, groupBy: true },
        },
      },
      createLegacyRichTextField(),
    ],
  },
  {
    actorCreate: true,
    actorUpdate: true,
    actorDelete: true,
    keepsServiceId: false,
    rules: [
      refusePublishedStatus,
      refuseLiveWrite,
      ({ merged }) =>
        isString(merged.slug) &&
        merged.slug !== "home" &&
        isReservedPublicPageSlug(merged.slug)
          ? [
              {
                path: "slug",
                message: "This address is reserved. Choose another page slug.",
              },
            ]
          : [],
      sectionRule,
      pageProseRule,
      pageKeepsFamilyRule,
      pageKeepsSiteRule,
      pageFamilyRule,
    ],
  },
);
