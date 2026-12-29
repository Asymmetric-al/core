import { isText } from "../../../lib/guards";
import {
  isRawBlock,
  parseCallToActionBlock,
  parseCardsBlock,
  parseFaqBlock,
  parseGalleryBlock,
  parseHeroBlock,
  parseImpactStatsBlock,
  parseMediaFeatureBlock,
  parseRichTextBlock,
  parseTestimonialBlock,
} from "./block-data";
import type { RawBlock } from "./block-data";
import {
  CallToActionSection,
  CardsSection,
  FaqSection,
  GallerySection,
  HeroSection,
  ImpactStatsSection,
  MediaFeatureSection,
  RichTextSection,
  TestimonialSection,
} from "./block-sections";
import type { PublicBlockSectionProps } from "./block-sections";

import type { PublicBlockSurface } from "./surface";
import type { PublicCmsField } from "@asym/lib/cms/public-page";
import type { ComponentType, ReactNode } from "react";

interface BlockRenderContext {
  key: string;
  surface: PublicBlockSurface;
}

export interface PublicBlockDefinition<TData> {
  parse: (raw: RawBlock) => TData;
  render: (raw: RawBlock, context: BlockRenderContext) => ReactNode;
}

function defineBlock<TData>(
  parse: (raw: RawBlock) => TData,
  Section: ComponentType<PublicBlockSectionProps<TData>>,
): PublicBlockDefinition<TData> {
  return {
    parse,
    render: (raw, { key, surface }) => (
      <Section key={key} blockKey={key} data={parse(raw)} surface={surface} />
    ),
  };
}

export const publicBlockRegistry = {
  gallery: defineBlock(parseGalleryBlock, GallerySection),
  hero: defineBlock(parseHeroBlock, HeroSection),
  "rich-text": defineBlock(parseRichTextBlock, RichTextSection),
  "media-feature": defineBlock(parseMediaFeatureBlock, MediaFeatureSection),
  "call-to-action": defineBlock(parseCallToActionBlock, CallToActionSection),
  cards: defineBlock(parseCardsBlock, CardsSection),
  faq: defineBlock(parseFaqBlock, FaqSection),
  "impact-stats": defineBlock(parseImpactStatsBlock, ImpactStatsSection),
  testimonial: defineBlock(parseTestimonialBlock, TestimonialSection),
} as const;

export type PublicBlockType = keyof typeof publicBlockRegistry;

export function isPublicBlockType(value: unknown): value is PublicBlockType {
  return typeof value === "string" && Object.hasOwn(publicBlockRegistry, value);
}

export const PUBLIC_BLOCK_TYPES = Object.freeze(
  Object.keys(publicBlockRegistry).filter(isPublicBlockType),
);

export function renderPublicBlocks(
  layout: readonly unknown[] | PublicCmsField,
  options: {
    keyPrefix: string;
    surface: PublicBlockSurface;
    preview?: boolean;
  },
): ReactNode[] {
  if (!Array.isArray(layout)) {
    return [];
  }

  const rendered: ReactNode[] = [];
  const entries: readonly unknown[] = layout;

  for (const entry of entries) {
    const key = `${options.keyPrefix}-layout-${rendered.length}`;

    if (options.preview && isRawBlock(entry) && isText(entry.previewProblem)) {
      rendered.push(<p key={key}>{entry.previewProblem}</p>);
      continue;
    }

    if (
      options.preview &&
      options.surface.renderFormPreview &&
      isRawBlock(entry) &&
      entry.blockType === "form"
    ) {
      rendered.push(options.surface.renderFormPreview(entry, key));
      continue;
    }

    if (
      !isRawBlock(entry) ||
      !isPublicBlockType(entry.blockType) ||
      (entry.schemaVersion !== undefined && entry.schemaVersion !== 1)
    ) {
      continue;
    }

    const definition: PublicBlockDefinition<unknown> =
      publicBlockRegistry[entry.blockType];

    rendered.push(
      definition.render(entry, {
        key,
        surface: options.surface,
      }),
    );
  }

  return rendered;
}
