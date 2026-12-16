"use client";

import { ImageOff } from "lucide-react";
import Image from "next/image";
import { useCallback, useState } from "react";

export function PublishedImage({
  src,
  alt,
  width,
  slot,
}: {
  src: string;
  alt: string;
  width: number;
  slot: "banner" | "feature" | "photo";
}) {
  const [failed, setFailed] = useState(false);

  const checkInitialLoad = useCallback((image: HTMLImageElement | null) => {
    if (image?.complete) {
      setFailed(image.naturalWidth === 0);
    }
  }, []);

  return (
    <span
      onErrorCapture={() => setFailed(true)}
      onLoadCapture={() => setFailed(false)}
      className={`relative block overflow-hidden bg-muted ${slot === "photo" ? "aspect-square w-32" : "aspect-video w-full"} ${slot === "banner" ? "" : "rounded-md"}`}
    >
      <Image
        unoptimized
        src={src}
        alt={alt}
        width={width}
        height={slot === "photo" ? width : (width * 9) / 16}
        loading={slot === "banner" ? "eager" : "lazy"}
        decoding="async"
        ref={checkInitialLoad}
        className={`m-0 size-full ${slot === "feature" ? "object-contain" : "object-cover"} ${failed ? "opacity-0" : ""}`}
      />
      {failed ? (
        <span
          aria-hidden="true"
          className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-3 text-center text-sm text-muted-foreground"
        >
          <ImageOff className="size-6 shrink-0" />
          <span className="font-medium">Image unavailable</span>
          {alt ? (
            <span className="line-clamp-2 wrap-anywhere">{alt}</span>
          ) : null}
        </span>
      ) : null}
    </span>
  );
}
