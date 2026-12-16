"use client";

import { cn } from "@asym/ui/lib/utils";
import { ImageOff } from "lucide-react";
import Image from "next/image";
import { useState } from "react";

type CollectionImageProps = { src: string } & (
  | { size: 32 | 40 }
  | { size: "preview"; alt: string }
);

export function CollectionImage(props: CollectionImageProps) {
  const [unavailable, setUnavailable] = useState(false);
  const { src, size } = props;

  const dimensions = cn(
    size === 32 && "size-8",
    size === 40 && "size-10",
    size === "preview" && "h-40 w-full",
  );

  if (unavailable) {
    return (
      <span
        role="img"
        aria-label="Image unavailable"
        className={cn(
          "flex shrink-0 items-center justify-center gap-2 rounded-md bg-muted text-sm text-muted-foreground",
          dimensions,
          size !== "preview" && "border",
        )}
      >
        <ImageOff className="size-4" aria-hidden="true" />
        {size === "preview" ? "Image unavailable" : null}
      </span>
    );
  }

  return (
    <Image
      alt={props.size === "preview" ? props.alt : ""}
      src={src}
      width={size === "preview" ? 640 : size}
      height={size === "preview" ? 160 : size}
      onError={() => setUnavailable(true)}
      unoptimized
      className={cn(
        "shrink-0 object-cover",
        dimensions,
        size !== "preview" && "rounded-md border",
      )}
    />
  );
}
