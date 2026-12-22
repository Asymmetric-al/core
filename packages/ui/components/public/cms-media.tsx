import { resolveRenderablePublicCmsImage } from "@asym/lib/cms/public-media";
import type { PublicCmsMediaInput } from "@asym/lib/cms/public-media";
import Image from "next/image";

import { cn } from "../../lib/utils";

type PublicCmsImageProps = {
  media: PublicCmsMediaInput;
  cmsBaseUrl: string | null | undefined;
  sizes?: string;
  priority?: boolean;
  className?: string;
};

export function PublicCmsImage({
  media,
  cmsBaseUrl,
  sizes,
  priority = false,
  className,
}: PublicCmsImageProps) {
  const image = resolveRenderablePublicCmsImage(media, cmsBaseUrl);

  if (!image) {
    return null;
  }

  return (
    <Image
      src={image.src}
      alt={image.alt}
      width={image.width}
      height={image.height}
      sizes={sizes}
      preload={priority}
      className={cn("h-auto w-full object-cover", className)}
    />
  );
}

type PublicCmsMediaFigureProps = {
  media: PublicCmsMediaInput;
  cmsBaseUrl: string | null | undefined;
  caption?: string | null;
  sizes?: string;
  priority?: boolean;
  className?: string;
};

export function PublicCmsMediaFigure({
  media,
  cmsBaseUrl,
  caption,
  sizes,
  priority = false,
  className,
}: PublicCmsMediaFigureProps) {
  const image = resolveRenderablePublicCmsImage(media, cmsBaseUrl);

  if (!image) {
    return null;
  }

  const figcaption = caption?.trim() ? caption : image.caption;

  return (
    <figure className={cn("my-8 space-y-3", className)}>
      <Image
        src={image.src}
        alt={image.alt}
        width={image.width}
        height={image.height}
        sizes={sizes}
        preload={priority}
        className="h-auto w-full rounded-xl object-cover"
      />
      {figcaption ? (
        <figcaption className="text-center text-sm text-muted-foreground">
          {figcaption}
        </figcaption>
      ) : null}
    </figure>
  );
}
