import { budgetLimit } from "@asym/lib/cms/capacity-profile";
import { validations } from "payload";
import { z } from "zod";

import { isJsonBodyRecord } from "../../../lib/value-guards";
import { readEditingActor } from "../access/tenant-context";
import { ARTICLE_SECTIONS } from "../page-family";
import { pageEditor } from "../page-editor";
import {
  coreRichTextDocumentSchema,
  prepareDraftEditor,
} from "../rich-text-document-schema";
import { checkSectionTypes, PAGE_LAYOUT_BLOCK_SLUGS } from "../section-rules";
import { idOf } from "../tenancy/reference-guard";

import type {
  Block,
  Field,
  FilterOptions,
  PayloadRequest,
  Where,
} from "payload";

export const PAGE_FAMILY_OPTIONS = [
  { label: "Page", value: "standard" },
  { label: "Article", value: "article" },
  { label: "Missionary page", value: "missionary" },
  { label: "Project page", value: "project" },
] as const;

const tenantFilterDataSchema = z.object({
  tenant: z.string().min(1),
});

const siteFilterDataSchema = z.object({
  site: z.union([
    z.string(),
    z.number(),
    z.object({ id: z.union([z.string(), z.number()]) }),
  ]),
});

function resolveDocumentTenant(
  parsedTenant: string | null,
  req: PayloadRequest,
): string | null {
  if (parsedTenant !== null) {
    return parsedTenant;
  }

  return readEditingActor(req)?.tenantId ?? null;
}

export const sameTenantOptions: FilterOptions = ({ data, req }) => {
  const parsedTenant = tenantFilterDataSchema.safeParse(data);

  const tenant = resolveDocumentTenant(
    parsedTenant.success ? parsedTenant.data.tenant : null,
    req,
  );

  return tenant ? { tenant: { equals: tenant } } : false;
};

export const sameSitePageOptions: FilterOptions = ({ data, req }) => {
  const parsedTenant = tenantFilterDataSchema.safeParse(data);

  const tenant = resolveDocumentTenant(
    parsedTenant.success ? parsedTenant.data.tenant : null,
    req,
  );

  const parsedSite = siteFilterDataSchema.safeParse(data);
  const site = parsedSite.success ? idOf(parsedSite.data.site) : null;

  if (!tenant || !site) {
    return false;
  }

  const where: Where = {
    and: [{ tenant: { equals: tenant } }, { site: { equals: site } }],
  };

  return where;
};

const pageLayoutBlocks: Block[] = [
  {
    slug: PAGE_LAYOUT_BLOCK_SLUGS.hero,
    labels: {
      singular: "Hero Section",
      plural: "Hero Sections",
    },
    fields: [
      {
        name: "eyebrow",
        type: "text",
      },
      {
        name: "headline",
        type: "text",
        required: true,
      },
      {
        name: "subheading",
        type: "textarea",
      },
      {
        name: "backgroundImage",
        type: "relationship",
        relationTo: "media",
        admin: {
          components: {
            Field:
              "/src/cms-ui/web-studio/media/PicturePicker.tsx#PicturePicker",
          },
        },
        filterOptions: sameTenantOptions,
      },
      {
        name: "primaryCtaLabel",
        label: "Button text",
        type: "text",
      },
      {
        name: "primaryCtaHref",
        label: "Button link",
        type: "text",
      },
    ],
  },
  {
    slug: PAGE_LAYOUT_BLOCK_SLUGS.richText,
    labels: {
      singular: "Rich Text Section",
      plural: "Rich Text Sections",
    },
    fields: [
      {
        name: "heading",
        type: "text",
      },
      {
        name: "body",
        type: "richText",
        editor: pageEditor,
        required: true,
        validate: (value, options) =>
          validations.richText(value, {
            ...options,
            required:
              !isJsonBodyRecord(options.data) ||
              options.data.family !== "article",
          }),
        jsonSchema: [coreRichTextDocumentSchema],
        hooks: { afterRead: [prepareDraftEditor] },
      },
    ],
  },
  {
    slug: PAGE_LAYOUT_BLOCK_SLUGS.mediaFeature,
    labels: {
      singular: "Media Feature",
      plural: "Media Features",
    },
    fields: [
      {
        name: "title",
        type: "text",
      },
      {
        name: "body",
        type: "textarea",
      },
      {
        name: "media",
        type: "relationship",
        relationTo: "media",
        admin: {
          components: {
            Field:
              "/src/cms-ui/web-studio/media/PicturePicker.tsx#PicturePicker",
          },
        },
        required: true,
        filterOptions: sameTenantOptions,
      },
      {
        name: "mediaCaption",
        type: "text",
      },
    ],
  },
  {
    slug: PAGE_LAYOUT_BLOCK_SLUGS.gallery,
    labels: { singular: "Gallery", plural: "Galleries" },
    fields: [
      {
        name: "images",
        type: "array",
        labels: { singular: "Picture", plural: "Pictures" },
        required: true,
        minRows: 1,
        fields: [
          {
            name: "media",
            label: "Picture",
            type: "relationship",
            relationTo: "media",
            admin: {
              components: {
                Field:
                  "/src/cms-ui/web-studio/media/PicturePicker.tsx#PicturePicker",
              },
            },
            required: true,
            filterOptions: sameTenantOptions,
          },
        ],
      },
    ],
  },
  {
    slug: PAGE_LAYOUT_BLOCK_SLUGS.callToAction,
    labels: {
      singular: "Call To Action",
      plural: "Calls To Action",
    },
    fields: [
      {
        name: "headline",
        type: "text",
        required: true,
      },
      {
        name: "copy",
        type: "textarea",
      },
      {
        name: "buttonLabel",
        label: "Button text",
        type: "text",
        required: true,
      },
      {
        name: "buttonHref",
        label: "Button link",
        type: "text",
        required: true,
      },
      {
        name: "openInNewTab",
        type: "checkbox",
        defaultValue: false,
      },
    ],
  },
  {
    slug: PAGE_LAYOUT_BLOCK_SLUGS.cards,
    labels: { singular: "Cards", plural: "Cards" },
    fields: [
      { name: "heading", type: "text" },
      {
        name: "introduction",
        type: "textarea",
        admin: {
          description: `Introduce the cards in up to ${budgetLimit("section.introductionCharacters")} characters.`,
        },
      },
      {
        name: "items",
        type: "array",
        label: "Cards",
        labels: { singular: "Card", plural: "Cards" },
        required: true,
        minRows: 1,
        maxRows: budgetLimit("cards.items"),
        admin: {
          description: `Add up to ${budgetLimit("cards.items")} cards. Each can link to a page or website.`,
        },
        fields: [
          { name: "title", type: "text", required: true },
          { name: "text", type: "textarea", required: true },
          { name: "buttonLabel", label: "Link label", type: "text" },
          { name: "buttonHref", label: "Link address", type: "text" },
          {
            name: "openInNewTab",
            label: "Open in a new tab",
            type: "checkbox",
            defaultValue: false,
          },
        ],
      },
    ],
  },
  {
    slug: PAGE_LAYOUT_BLOCK_SLUGS.faq,
    labels: {
      singular: "FAQ",
      plural: "FAQs",
    },
    fields: [
      {
        name: "heading",
        type: "text",
      },
      {
        name: "items",
        type: "array",
        required: true,
        admin: {
          description: `Add up to ${budgetLimit("faq.items")} questions.`,
        },
        fields: [
          {
            name: "question",
            type: "text",
            required: true,
          },
          {
            name: "answer",
            type: "textarea",
            required: true,
          },
        ],
      },
    ],
  },
  {
    slug: PAGE_LAYOUT_BLOCK_SLUGS.impactStats,
    labels: {
      singular: "Impact Stats",
      plural: "Impact Stats",
    },
    fields: [
      {
        name: "heading",
        type: "text",
      },
      {
        name: "items",
        type: "array",
        required: true,
        admin: {
          description: `Add up to ${budgetLimit("impactStats.items")} numbers.`,
        },
        fields: [
          {
            name: "label",
            type: "text",
            required: true,
          },
          {
            name: "value",
            type: "text",
            admin: {
              description:
                "Visitors see the number you write here, without any calculation from gifts or people.",
            },
            required: true,
          },
          {
            name: "description",
            type: "text",
          },
        ],
      },
    ],
  },
  {
    slug: PAGE_LAYOUT_BLOCK_SLUGS.testimonial,
    labels: {
      singular: "Testimonial",
      plural: "Testimonials",
    },
    fields: [
      {
        name: "quote",
        type: "textarea",
        required: true,
      },
      {
        name: "attribution",
        type: "text",
        required: true,
      },
      {
        name: "role",
        type: "text",
      },
    ],
  },
  {
    slug: PAGE_LAYOUT_BLOCK_SLUGS.form,
    labels: { singular: "Form", plural: "Forms" },
    fields: [
      {
        name: "form",
        type: "relationship",
        relationTo: "forms",
        required: true,
        filterOptions: sameSitePageOptions,
        admin: {
          allowCreate: false,
          allowEdit: false,
          components: {
            Field: "/src/cms-ui/web-studio/forms/FormPicker.tsx#FormPicker",
          },
        },
      },
    ],
  },
];

export function createPageLayoutField(name = "layout"): Field {
  return {
    name,
    type: "blocks",
    blocks: pageLayoutBlocks,
    filterOptions: ({ data }) =>
      isJsonBodyRecord(data) && data.family === "article"
        ? ARTICLE_SECTIONS
        : true,
    hooks: { beforeValidate: [checkSectionTypes] },
    labels: {
      singular: "Layout section",
      plural: "Layout sections",
    },
    admin: {
      components: {
        beforeInput: [
          "/src/cms-ui/web-studio/pages/document/UndoSectionRemoval.tsx#UndoSectionRemoval",
        ],
      },
      disabled: { column: true, filter: true, groupBy: true },
    },
  };
}

export function createLegacyRichTextField(
  name = "legacyContentFallback",
): Field {
  return {
    name,
    type: "checkbox",
    label: "Use body text when there are no sections",
    defaultValue: true,
    admin: {
      description:
        "When the page has no layout sections, the public page shows the body text instead.",
      disabled: { column: true, filter: true, groupBy: true },
    },
  };
}

export function webStudioCreateFlowView(Component: string) {
  return {
    webStudioCreate: { Component, path: "/create", exact: true },
  };
}
