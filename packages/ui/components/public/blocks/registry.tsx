import {
  isRawBlock,
  parseCallToActionBlock,
  parseFaqBlock,
  parseHeroBlock,
  parseImpactStatsBlock,
  parseMediaFeatureBlock,
  parseRichTextBlock,
  parseTestimonialBlock,
} from "./block-data";
import type { RawBlock } from "./block-data";
import {
  CallToActionSection,
  FaqSection,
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
  hero: defineBlock(parseHeroBlock, HeroSection),
  "rich-text": defineBlock(parseRichTextBlock, RichTextSection),
  "media-feature": defineBlock(parseMediaFeatureBlock, MediaFeatureSection),
  "call-to-action": defineBlock(parseCallToActionBlock, CallToActionSection),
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
  options: { keyPrefix: string; surface: PublicBlockSurface },
): ReactNode[] {
  if (!Array.isArray(layout)) {
    return [];
  }

  const rendered: ReactNode[] = [];
  const entries: readonly unknown[] = layout;

  for (const entry of entries) {
    if (!isRawBlock(entry) || !isPublicBlockType(entry.blockType)) {
      continue;
    }

    const definition: PublicBlockDefinition<unknown> =
      publicBlockRegistry[entry.blockType];

    rendered.push(
      definition.render(entry, {
        key: `${options.keyPrefix}-layout-${rendered.length}`,
        surface: options.surface,
      }),
    );
  }

  return rendered;
}
