import { resolveRenderablePublicCmsImage } from "@asym/lib/cms/public-media";

export type PublicCmsLayoutInput =
  | null
  | undefined
  | boolean
  | number
  | string
  | readonly PublicCmsLayoutInput[]
  | { readonly [key: string]: PublicCmsLayoutInput };

type PublicCmsLayoutRecord = { readonly [key: string]: PublicCmsLayoutInput };

type MediaBearingBlock =
  | {
      kind: "hero-image";
      key: string;
      block: { backgroundImage: PublicCmsLayoutInput };
    }
  | {
      kind: "media-figure";
      key: string;
      block: { media: PublicCmsLayoutInput; mediaCaption: string | null };
    };

function isLayoutArray(
  value: PublicCmsLayoutInput,
): value is readonly PublicCmsLayoutInput[] {
  return Array.isArray(value);
}

function isLayoutRecord(
  value: PublicCmsLayoutInput,
): value is PublicCmsLayoutRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isLayoutString(value: PublicCmsLayoutInput): value is string {
  return typeof value === "string";
}

export function readMediaBearingBlocks(
  layout: PublicCmsLayoutInput,
  cmsBaseUrl: string | null | undefined,
): MediaBearingBlock[] {
  if (!isLayoutArray(layout)) {
    return [];
  }

  const blocks: MediaBearingBlock[] = [];

  for (const [index, value] of layout.entries()) {
    if (!isLayoutRecord(value)) {
      continue;
    }

    const key = isLayoutString(value.id) ? value.id : `block-${index}`;

    if (value.blockType === "hero") {
      if (resolveRenderablePublicCmsImage(value.backgroundImage, cmsBaseUrl)) {
        blocks.push({
          kind: "hero-image",
          key,
          block: { backgroundImage: value.backgroundImage },
        });
      }

      continue;
    }

    if (
      value.blockType === "media-feature" &&
      resolveRenderablePublicCmsImage(value.media, cmsBaseUrl)
    ) {
      blocks.push({
        kind: "media-figure",
        key,
        block: {
          media: value.media,
          mediaCaption: isLayoutString(value.mediaCaption)
            ? value.mediaCaption
            : null,
        },
      });
    }
  }

  return blocks;
}
