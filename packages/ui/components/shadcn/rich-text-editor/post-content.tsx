"use client";

import { withAppBasePath } from "@asym/database/app-base-path";
import { SafeHtml } from "@asym/lib/components/safe-html";
import { withholdPostImages } from "@asym/lib/posts/link-policy";
import * as React from "react";

import { cn } from "@asym/ui/lib/utils";

import { isRichText } from "./helpers";
import { RichTextViewer } from "./rich-text-viewer";

export interface PostContentProps {
  value: string;
  richTextClassName?: string;
  htmlClassName?: string;
}

export function PostContent({
  value,
  richTextClassName,
  htmlClassName,
}: PostContentProps) {
  const shown = React.useMemo(
    () => withholdPostImages(value, withAppBasePath),
    [value],
  );

  if (!value) {
    return null;
  }

  const richTextClasses = richTextClassName ?? htmlClassName;
  const htmlClasses = htmlClassName ?? richTextClassName;

  if (isRichText(shown)) {
    return <RichTextViewer value={shown} className={richTextClasses} />;
  }

  return (
    <SafeHtml
      className={cn(
        "tiptap prose prose-sm sm:prose-base max-w-none dark:prose-invert",
        htmlClasses,
      )}
      html={shown}
    />
  );
}
