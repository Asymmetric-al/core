import { z } from "zod";

import type { JsonBodyValue } from "../../lib/value-guards";

import type { PageFamily } from "./page-family";

export type CmsPageFamily = PageFamily;

export type CmsRichTextNode = {
  type: JsonBodyValue;
  version: number;
  [key: string]: JsonBodyValue;
};

export type CmsRichTextDocument = {
  root: {
    type: string;
    children: CmsRichTextNode[];
    direction: "ltr" | "rtl" | null;
    format: "left" | "start" | "center" | "right" | "end" | "justify" | "";
    indent: number;
    version: number;
  };
  [key: string]: JsonBodyValue;
};

const cmsRichTextFieldValueSchema: z.ZodType<JsonBodyValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.undefined(),
    z.array(cmsRichTextFieldValueSchema),
    z.record(z.string(), cmsRichTextFieldValueSchema),
  ]),
);

const cmsRichTextNodeSchema = z
  .object({
    type: cmsRichTextFieldValueSchema,
    version: z.number(),
  })
  .catchall(cmsRichTextFieldValueSchema);

export const cmsRichTextDocumentSchema: z.ZodType<CmsRichTextDocument> = z
  .object({
    root: z.object({
      type: z.string(),
      children: z.array(cmsRichTextNodeSchema),
      direction: z.union([z.literal("ltr"), z.literal("rtl"), z.null()]),
      format: z.union([
        z.literal("left"),
        z.literal("start"),
        z.literal("center"),
        z.literal("right"),
        z.literal("end"),
        z.literal("justify"),
        z.literal(""),
      ]),
      indent: z.number(),
      version: z.number(),
    }),
  })
  .catchall(cmsRichTextFieldValueSchema);

export type CmsLayoutBlock =
  | {
      eyebrow?: string | null;
      headline: string;
      subheading?: string | null;
      backgroundImage?: string | null;
      primaryCtaLabel?: string | null;
      primaryCtaHref?: string | null;
      id?: string | null;
      blockName?: string | null;
      blockType: "hero";
    }
  | {
      heading?: string | null;
      body: CmsRichTextDocument;
      id?: string | null;
      blockName?: string | null;
      blockType: "rich-text";
    }
  | {
      title?: string | null;
      body?: string | null;
      media: string;
      mediaCaption?: string | null;
      id?: string | null;
      blockName?: string | null;
      blockType: "media-feature";
    }
  | {
      headline: string;
      copy?: string | null;
      buttonLabel: string;
      buttonHref: string;
      openInNewTab?: boolean | null;
      id?: string | null;
      blockName?: string | null;
      blockType: "call-to-action";
    }
  | {
      heading?: string | null;
      items: {
        question: string;
        answer: string;
        id?: string | null;
      }[];
      id?: string | null;
      blockName?: string | null;
      blockType: "faq";
    }
  | {
      heading?: string | null;
      items: {
        label: string;
        value: string;
        description?: string | null;
        id?: string | null;
      }[];
      id?: string | null;
      blockName?: string | null;
      blockType: "impact-stats";
    }
  | {
      quote: string;
      attribution: string;
      role?: string | null;
      id?: string | null;
      blockName?: string | null;
      blockType: "testimonial";
    };

export type CmsLayoutBlocks = CmsLayoutBlock[];

export type CmsRichTextValue = CmsRichTextDocument;

export type PageCreateFields = {
  parentPage?: string;
  site: string;
  family: CmsPageFamily;
  title: string;
  slug: string;
  summary?: string | null;
  articleDate?: string | null;
  templateKey: string;
  templateVersion: number;
  templateDigest: string;
  missionaryId?: string | null;
  fundId?: string | null;
  layout: CmsLayoutBlocks;
  content: CmsRichTextValue;
  legacyContentFallback: boolean;
};
