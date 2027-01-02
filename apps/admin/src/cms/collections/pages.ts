import {
  createLegacyRichTextField,
  createPageLayoutField,
  PAGE_FAMILY_OPTIONS,
  webStudioCreateFlowView,
} from "./page-builders";
import { siteField } from "./site-field";
import { pagesGeneratePreviewURL } from "../../cms-ui/web-studio/adapters/preview-url";
import { studioDocumentEditViews } from "../../cms-ui/web-studio/shell/document-tabs";
import { pagesBaseFilter } from "../folders/base-filter";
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
import { checkFormPlacements } from "../tenancy/form-rules";
import { pageProseRule } from "../page-prose";
import { validateStartingTemplate } from "../starters";
import { sectionRule } from "../section-rules";
import {
  answerPagesBusy,
  pageTreeRule,
  keepPageChildren,
  onePagePlacement,
} from "../tenancy/page-tree";
import { checkpointPage, checkpointConflict } from "../tenancy/page-history";
import { refuseEditedDelete } from "../tenancy/stale-save";
import { tenantScoped } from "../tenancy/tenant-scoped";

import type { CollectionConfig } from "payload";

export const Pages: CollectionConfig = tenantScoped(
  {
    slug: "pages",
    authorship: true,
    hooks: {
      afterChange: [checkpointPage],
      afterError: [checkpointConflict, answerPagesBusy],
      beforeOperation: [
        refuseRestoreUnderLock,
        recordPageWriteMode,
        onePagePlacement,
      ],
      beforeValidate: [
        coerceRestoreAsDraft,
        ({ data, operation }) =>
          operation === "create" &&
          data?.family === "article" &&
          data.articleDate === undefined
            ? { ...data, articleDate: new Date().toISOString().slice(0, 10) }
            : data,
      ],
      beforeDelete: [keepPageChildren, refuseEditedDelete("pages")],
    },
    admin: {
      baseFilter: pagesBaseFilter,
      defaultColumns: ["title", "slug", "family", "updatedAt"],
      useAsTitle: "title",
      preview: pagesGeneratePreviewURL,
      enableRichTextRelationship: false,
      components: {
        views: {
          list: {
            Component:
              "/src/cms-ui/web-studio/pages/list/PagesNativeListView.tsx#PagesNativeListView",
          },
          edit: studioDocumentEditViews(
            "/src/cms-ui/web-studio/pages/document/PagesNativeEditViewServer.tsx#PagesNativeEditViewServer",
            true,
          ),
          ...webStudioCreateFlowView(
            "/src/cms-ui/web-studio/flows/StandardPageFromTemplateView.tsx#StandardPageFromTemplateView",
          ),
        },
      },
    },
    versions: {
      maxPerDoc: 0,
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
        label: "Kind",
        admin: { isClearable: false, readOnly: true, condition: () => false },
        options: [...PAGE_FAMILY_OPTIONS],
      },
      {
        name: "title",
        type: "text",
        required: true,
      },
      {
        name: "parentPage",
        type: "relationship",
        relationTo: "pages",
        index: true,
        maxDepth: 0,
        admin: { hidden: true },
      },
      {
        name: "slug",
        type: "text",
        required: true,
        index: true,
        admin: {
          components: {
            Field:
              "/src/cms-ui/web-studio/pages/document/PageAddressField.tsx#PageAddressField",
          },
        },
      },
      {
        name: "articleDate",
        type: "text",
        label: "Article date",
        admin: {
          components: {
            Field:
              "/src/cms-ui/web-studio/pages/document/ArticleDateField.tsx#ArticleDateField",
          },
          condition: (data) => data?.family === "article",
        },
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
        name: "templateVersion",
        type: "number",
        admin: { readOnly: true, hidden: true },
      },
      {
        name: "templateDigest",
        type: "text",
        admin: { readOnly: true, hidden: true },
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
      sectionRule,
      checkFormPlacements,
      pageProseRule,
      pageKeepsFamilyRule,
      pageKeepsSiteRule,
      validateStartingTemplate,
      pageFamilyRule,
      pageTreeRule,
    ],
  },
);
