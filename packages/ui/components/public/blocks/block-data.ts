import { readReleaseImage } from "@asym/lib/cms/release-image";
import type { ReleaseImage } from "@asym/lib/cms/release-image";
import { readPublicLinkAddress } from "@asym/lib/payments/checkout-designations";

import { isObjectValue, isText } from "../../../lib/guards";

export interface RawBlock {
  readonly id?: unknown;
  readonly blockType?: unknown;
  readonly schemaVersion?: unknown;
  readonly previewProblem?: unknown;
  readonly eyebrow?: unknown;
  readonly headline?: unknown;
  readonly subheading?: unknown;
  readonly primaryCtaLabel?: unknown;
  readonly primaryCtaHref?: unknown;
  readonly backgroundImage?: unknown;
  readonly backgroundImageId?: unknown;
  readonly backgroundImageAlt?: unknown;
  readonly heading?: unknown;
  readonly body?: unknown;
  readonly title?: unknown;
  readonly images?: unknown;
  readonly media?: unknown;
  readonly mediaId?: unknown;
  readonly mediaAlt?: unknown;
  readonly mediaCaption?: unknown;
  readonly copy?: unknown;
  readonly buttonLabel?: unknown;
  readonly buttonHref?: unknown;
  readonly openInNewTab?: unknown;
  readonly text?: unknown;
  readonly introduction?: unknown;
  readonly items?: unknown;
  readonly question?: unknown;
  readonly answer?: unknown;
  readonly value?: unknown;
  readonly label?: unknown;
  readonly description?: unknown;
  readonly quote?: unknown;
  readonly attribution?: unknown;
  readonly role?: unknown;
}

type TextField = Exclude<keyof RawBlock, "items">;

export interface CallToAction {
  label: string;
  href: string;
}

export interface HeroBlockData {
  eyebrow: string | null;
  headline: string | null;
  subheading: string | null;
  backgroundImage: unknown;
  releaseImage: ReleaseImage | null;
  primaryAction: CallToAction | null;
}

export interface RichTextBlockData {
  heading: string | null;
  body: unknown;
}

export interface MediaFeatureBlockData {
  title: string | null;
  body: string | null;
  media: unknown;
  releaseImage: ReleaseImage | null;
  mediaCaption: string | null;
}

export interface CallToActionBlockData {
  headline: string | null;
  copy: string | null;
  action: CallToAction | null;
  openInNewTab: boolean;
}

export interface FaqBlockData {
  current?: boolean;
  heading: string | null;
  items: { question: string | null; answer: string | null }[];
}

export interface ImpactStatsBlockData {
  current?: boolean;
  heading: string | null;
  items: {
    value: string | null;
    label: string | null;
    description: string | null;
  }[];
}

export interface TestimonialBlockData {
  quote: string | null;
  attribution: string | null;
  role: string | null;
}

const DEFAULT_ACTION_LABEL = "Open";

export function isRawBlock(value: unknown): value is RawBlock {
  return isObjectValue(value) && !Array.isArray(value);
}

function readString(raw: RawBlock, field: TextField): string | null {
  const value = raw[field];

  return isText(value) ? value : null;
}

function readText(raw: RawBlock, field: TextField): string | null {
  const value = readString(raw, field);

  return value?.trim() ? value : null;
}

function readItems(raw: RawBlock): RawBlock[] {
  const { items } = raw;

  return Array.isArray(items) ? items.filter(isRawBlock) : [];
}

export function parseHeroBlock(raw: RawBlock): HeroBlockData {
  const label = readText(raw, "primaryCtaLabel");
  const href = readPublicLinkAddress(readString(raw, "primaryCtaHref"));

  return {
    eyebrow: readText(raw, "eyebrow"),
    headline: readText(raw, "headline"),
    subheading: readText(raw, "subheading"),
    backgroundImage: raw.backgroundImage ?? null,
    releaseImage: readReleaseImage(
      isText(raw.backgroundImageId) ? raw.backgroundImageId : null,
      readString(raw, "backgroundImageAlt"),
    ),
    primaryAction: label && href ? { label, href } : null,
  };
}

export function parseRichTextBlock(raw: RawBlock): RichTextBlockData {
  return { heading: readText(raw, "heading"), body: raw.body ?? null };
}

export function parseGalleryBlock(raw: RawBlock) {
  const images: readonly unknown[] = Array.isArray(raw.images)
    ? raw.images
    : [];

  return images.flatMap((image) => {
    const releaseImage = isRawBlock(image)
      ? readReleaseImage(
          readString(image, "mediaId"),
          readString(image, "mediaAlt"),
        )
      : null;

    const id = isRawBlock(image)
      ? (readString(image, "mediaId") ?? readString(image, "id"))
      : null;

    return id ? [{ id, media: image, releaseImage }] : [];
  });
}

export function parseMediaFeatureBlock(raw: RawBlock): MediaFeatureBlockData {
  return {
    title: readText(raw, "title"),
    body: readText(raw, "body"),
    media: raw.media ?? null,
    releaseImage: readReleaseImage(
      isText(raw.mediaId) ? raw.mediaId : null,
      readString(raw, "mediaAlt"),
    ),
    mediaCaption: readText(raw, "mediaCaption"),
  };
}

export function parseCallToActionBlock(raw: RawBlock): CallToActionBlockData {
  const href = readPublicLinkAddress(readString(raw, "buttonHref"));

  return {
    headline: readText(raw, "headline"),
    copy: readText(raw, "copy"),
    action: href
      ? { label: readText(raw, "buttonLabel") ?? DEFAULT_ACTION_LABEL, href }
      : null,
    openInNewTab: raw.openInNewTab === true,
  };
}

export type CardsBlockData = ReturnType<typeof parseCardsBlock>;

export function parseCardsBlock(raw: RawBlock) {
  return {
    heading: readText(raw, "heading"),
    introduction: readText(raw, "introduction"),
    items: readItems(raw).map((item) => {
      const label = readText(item, "buttonLabel");
      const href = readPublicLinkAddress(readString(item, "buttonHref"));

      return {
        title: readText(item, "title"),
        text: readText(item, "text"),
        action:
          label && href
            ? { label, href, openInNewTab: item.openInNewTab === true }
            : null,
      };
    }),
  };
}

export function parseFaqBlock(raw: RawBlock): FaqBlockData {
  return {
    current: raw.schemaVersion === 1 || undefined,
    heading: readText(raw, "heading"),
    items: readItems(raw).map((item) => ({
      question: readText(item, "question"),
      answer: readText(item, "answer"),
    })),
  };
}

export function parseImpactStatsBlock(raw: RawBlock): ImpactStatsBlockData {
  return {
    current: raw.schemaVersion === 1 || undefined,
    heading: readText(raw, "heading"),
    items: readItems(raw).map((item) => ({
      value: readText(item, "value"),
      label: readText(item, "label"),
      description: readText(item, "description"),
    })),
  };
}

export function parseTestimonialBlock(raw: RawBlock): TestimonialBlockData {
  return {
    quote: readText(raw, "quote"),
    attribution: readText(raw, "attribution"),
    role: readText(raw, "role"),
  };
}
