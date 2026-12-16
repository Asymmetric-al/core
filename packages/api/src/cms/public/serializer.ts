import {
  resolvePublicCmsCtaHref,
  sanitizePublicCmsHref,
} from "@asym/lib/cms/public-page";
import { z } from "zod";

import type { PublicRequestContext } from "./context";
import type {
  SerializedPublicFaqItem,
  SerializedPublicImpactStat,
  SerializedPublicLayoutBlock,
  SerializedPublicMedia,
  SerializedPublicMediaValue,
  SerializedPublicNavigation,
  SerializedPublicNavigationItem,
  SerializedPublicPage,
  SerializedPublicUpdate,
} from "./serialized";

/**
 * The allowlist public serializer (Phase 5 (Public Website Runtime Contract),
 * ruling A5; deep module `public-serializer`).
 *
 * Only explicitly named public-safe fields and the typed layout-block set are
 * emitted; new or unknown fields are excluded by default. The page output is
 * behavior-compatible with the shipped published-page serialization in
 * `apps/admin` (the parity baseline the proof-slice test guards).
 */

// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- The #522 public CMS serializers accept unvalidated documents, including private keys the output allowlist omits (AL-2728).
type SourceDocument = Record<string, unknown>;

type PageCtaContext = {
  pageType: string | null;
  missionaryId: string | null;
  fundId: string | null;
};

const optionalStringSchema = z.string().nullable().catch(null);
const requiredStringSchema = z.string().catch("");
const optionalBooleanSchema = z.boolean().catch(false);
const nullableBooleanSchema = z.boolean().nullable().catch(null);
const optionalNumberSchema = z.number().nullable().catch(null);

const idStringSchema = z
  .union([z.string(), z.number()])
  .transform(String)
  .nullable()
  .catch(null);

const relationshipIdSchema = z
  .union([
    z.string().min(1),
    z.number().transform(String),
    z
      .object({ id: z.union([z.string(), z.number()]).transform(String) })
      .transform((related) => related.id),
  ])
  .nullable()
  .catch(null);

const mediaVariantSchema = z
  .object({ url: optionalStringSchema })
  .transform((variant) => variant.url)
  .nullable()
  .catch(null);

const mediaObjectSchema = z.object({
  id: idStringSchema,
  alt: optionalStringSchema,
  url: optionalStringSchema,
  variants: z
    .object({
      thumbnail: mediaVariantSchema,
      card: mediaVariantSchema,
    })
    .catch({ thumbnail: null, card: null }),
  width: optionalNumberSchema,
  height: optionalNumberSchema,
  mimeType: optionalStringSchema,
  filename: optionalStringSchema,
  caption: optionalStringSchema,
});

const mediaValueSchema: z.ZodType<SerializedPublicMediaValue> = z
  .union([
    z.string(),
    z.number(),
    mediaObjectSchema.transform((media): SerializedPublicMedia => {
      const serialized: SerializedPublicMedia = {
        id: media.id,
        alt: media.alt,
        url: media.url,
        thumbnailURL: media.variants.thumbnail,
        cardURL: media.variants.card,
        width: media.width,
        height: media.height,
        mimeType: media.mimeType,
      };

      if (media.filename !== null) {
        serialized.filename = media.filename;
      }

      if (media.caption !== null) {
        serialized.caption = media.caption;
      }

      return serialized;
    }),
  ])
  .nullable()
  .catch(null);

const navigationItemSchema = z
  .object({
    id: optionalStringSchema,
    label: requiredStringSchema,
    href: optionalStringSchema,
    openInNewTab: optionalBooleanSchema,
  })
  .transform((item): SerializedPublicNavigationItem => ({
    id: item.id,
    label: item.label,
    href: sanitizePublicCmsHref(item.href),
    openInNewTab: item.openInNewTab,
  }));

const faqItemSchema = z
  .object({
    id: optionalStringSchema,
    question: requiredStringSchema,
    answer: requiredStringSchema,
  })
  .transform((item): SerializedPublicFaqItem => ({
    id: item.id,
    question: item.question,
    answer: item.answer,
  }));

const impactStatSchema = z
  .object({
    id: optionalStringSchema,
    value: requiredStringSchema,
    label: requiredStringSchema,
    description: optionalStringSchema,
  })
  .transform((item): SerializedPublicImpactStat => ({
    id: item.id,
    value: item.value,
    label: item.label,
    description: item.description,
  }));

const rawBlockSchema = z.object({
  id: optionalStringSchema,
  blockName: optionalStringSchema,
  blockType: z.string().optional(),
  eyebrow: optionalStringSchema,
  headline: requiredStringSchema,
  subheading: optionalStringSchema,
  backgroundImage: mediaValueSchema,
  primaryCtaLabel: optionalStringSchema,
  primaryCtaHref: optionalStringSchema,
  copy: optionalStringSchema,
  buttonLabel: optionalStringSchema,
  buttonHref: optionalStringSchema,
  openInNewTab: optionalBooleanSchema,
  heading: optionalStringSchema,
  body: z.unknown().optional(),
  title: optionalStringSchema,
  media: mediaValueSchema,
  mediaCaption: optionalStringSchema,
  items: z.array(z.unknown()).catch([]),
  quote: requiredStringSchema,
  attribution: optionalStringSchema,
});

const publicPageDocSchema = z.object({
  title: requiredStringSchema,
  slug: requiredStringSchema,
  summary: optionalStringSchema,
  layout: z.array(z.unknown()).nullable().catch(null),
  pageType: optionalStringSchema,
  missionaryId: optionalStringSchema,
  fundId: optionalStringSchema,
  legacyContentFallback: nullableBooleanSchema,
  updatedAt: optionalStringSchema,
});

const publicNavigationDocSchema = z.object({
  label: requiredStringSchema,
  items: z.array(z.unknown()).catch([]),
  updatedAt: optionalStringSchema,
});

const publicUpdateDocSchema = z.object({
  title: requiredStringSchema,
  slug: requiredStringSchema,
  excerpt: optionalStringSchema,
  missionary: relationshipIdSchema,
  publishedAt: optionalStringSchema,
  updatedAt: optionalStringSchema,
});

function parseArrayItems<T>(
  rawItems: readonly unknown[],
  schema: z.ZodType<T>,
): T[] {
  const result: T[] = [];

  for (const item of rawItems) {
    const parsed = schema.safeParse(item);

    if (parsed.success) {
      result.push(parsed.data);
    }
  }

  return result;
}

function serializePublicBlock(
  rawBlock: z.infer<typeof rawBlockSchema>,
  ctaContext: PageCtaContext,
): SerializedPublicLayoutBlock | null {
  const base = {
    id: rawBlock.id,
    blockName: rawBlock.blockName,
  };

  if (rawBlock.blockType === undefined) {
    return null;
  }

  switch (rawBlock.blockType) {
    case "hero": {
      return {
        ...base,
        blockType: "hero",
        eyebrow: rawBlock.eyebrow,
        headline: rawBlock.headline,
        subheading: rawBlock.subheading,
        backgroundImage: rawBlock.backgroundImage,
        primaryCtaLabel: rawBlock.primaryCtaLabel,
        primaryCtaHref: resolvePublicCmsCtaHref({
          rawHref: rawBlock.primaryCtaHref,
          ...ctaContext,
        }),
      };
    }

    case "call-to-action": {
      return {
        ...base,
        blockType: "call-to-action",
        headline: rawBlock.headline,
        copy: rawBlock.copy,
        buttonLabel: rawBlock.buttonLabel,
        buttonHref: resolvePublicCmsCtaHref({
          rawHref: rawBlock.buttonHref,
          ...ctaContext,
        }),
        openInNewTab: rawBlock.openInNewTab,
      };
    }

    case "rich-text": {
      return {
        ...base,
        blockType: "rich-text",
        heading: rawBlock.heading,
        body: rawBlock.body,
      };
    }

    case "media-feature": {
      return {
        ...base,
        blockType: "media-feature",
        title: rawBlock.title,
        body: optionalStringSchema.parse(rawBlock.body),
        media: rawBlock.media,
        mediaCaption: rawBlock.mediaCaption,
      };
    }

    case "faq": {
      return {
        ...base,
        blockType: "faq",
        heading: rawBlock.heading,
        items: parseArrayItems(rawBlock.items, faqItemSchema),
      };
    }

    case "impact-stats": {
      return {
        ...base,
        blockType: "impact-stats",
        heading: rawBlock.heading,
        items: parseArrayItems(rawBlock.items, impactStatSchema),
      };
    }

    case "testimonial": {
      return {
        ...base,
        blockType: "testimonial",
        quote: rawBlock.quote,
        attribution: rawBlock.attribution,
      };
    }

    default: {
      return null;
    }
  }
}

function serializePublicLayout(
  rawBlocks: readonly unknown[] | null,
  ctaContext: PageCtaContext,
): SerializedPublicLayoutBlock[] | null {
  if (rawBlocks === null) {
    return null;
  }

  const blocks: SerializedPublicLayoutBlock[] = [];

  for (const rawBlock of rawBlocks) {
    const parsed = rawBlockSchema.safeParse(rawBlock);

    if (!parsed.success) {
      continue;
    }

    const serialized = serializePublicBlock(parsed.data, ctaContext);

    if (serialized !== null) {
      blocks.push(serialized);
    }
  }

  return blocks;
}

/**
 * The context is a reserved signature seam. This serializer does not enforce
 * tenant or site ownership; callers must pass an authorized page document.
 */
export function serializePublicPage(
  _context: PublicRequestContext,
  doc: SourceDocument,
): SerializedPublicPage {
  const parsed = publicPageDocSchema.parse(doc);

  const ctaContext: PageCtaContext = {
    pageType: parsed.pageType,
    missionaryId: parsed.missionaryId,
    fundId: parsed.fundId,
  };

  const page: SerializedPublicPage = {
    id: String(doc.id),
    title: parsed.title,
    slug: parsed.slug,
    summary: parsed.summary,
    content: doc.content,
    layout: serializePublicLayout(parsed.layout, ctaContext),
    pageType: parsed.pageType,
    missionaryId: parsed.missionaryId,
    fundId: parsed.fundId,
    legacyContentFallback: parsed.legacyContentFallback,
  };

  if (parsed.updatedAt !== null) {
    page.updatedAt = parsed.updatedAt;
  }

  return page;
}

/**
 * The context is a reserved signature seam. This serializer does not enforce
 * tenant or site ownership; callers must pass an authorized navigation document.
 */
export function serializePublicNavigation(
  _context: PublicRequestContext,
  doc: SourceDocument,
): SerializedPublicNavigation {
  const parsed = publicNavigationDocSchema.parse(doc);

  const navigation: SerializedPublicNavigation = {
    id: String(doc.id),
    label: parsed.label,
    items: parseArrayItems(parsed.items, navigationItemSchema),
  };

  if (parsed.updatedAt !== null) {
    navigation.updatedAt = parsed.updatedAt;
  }

  return navigation;
}

/**
 * The context is a reserved signature seam. This serializer does not enforce
 * tenant or site ownership; callers must pass an authorized update document.
 */
export function serializePublicUpdate(
  _context: PublicRequestContext,
  doc: SourceDocument,
): SerializedPublicUpdate {
  const parsed = publicUpdateDocSchema.parse(doc);

  const update: SerializedPublicUpdate = {
    id: String(doc.id),
    title: parsed.title,
    slug: parsed.slug,
    excerpt: parsed.excerpt,
    content: doc.content,
    missionaryId: parsed.missionary,
    publishedAt: parsed.publishedAt,
  };

  if (parsed.updatedAt !== null) {
    update.updatedAt = parsed.updatedAt;
  }

  return update;
}
