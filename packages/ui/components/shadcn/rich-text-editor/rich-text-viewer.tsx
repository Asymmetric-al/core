"use client";

import { careImageSource } from "@asym/database/media-address";
import { SafeHtml } from "@asym/lib/components/safe-html";
import { renderToReactElement } from "@tiptap/static-renderer";
import * as React from "react";

import { cn } from "@asym/ui/lib/utils";

import { viewerExtensions } from "./extensions";
import { parseContent } from "./helpers";
import { normalizeImageWidth } from "./image-resize";

import type { JSONContent } from "@tiptap/react";

import "./tiptap.css";

function filterCareImages(node: JSONContent): JSONContent | null {
  if (node.type === "image") {
    const allowed = careImageSource(node.attrs?.src);

    if (!allowed) {
      return null;
    }

    const rawAttrs = node.attrs ?? {};
    const safeAttrs: Record<string, unknown> = { src: allowed };

    if (typeof rawAttrs.alt === "string") {
      safeAttrs.alt = rawAttrs.alt;
    }

    if (typeof rawAttrs.title === "string") {
      safeAttrs.title = rawAttrs.title;
    }

    if (rawAttrs.width !== undefined) {
      safeAttrs.width = normalizeImageWidth(rawAttrs.width);
    }

    return {
      ...node,
      attrs: safeAttrs,
    };
  }

  if (!Array.isArray(node.content)) {
    return node;
  }

  const nextContent: JSONContent[] = [];

  for (const child of node.content) {
    const filtered = filterCareImages(child);

    if (filtered) {
      nextContent.push(filtered);
    }
  }

  return { ...node, content: nextContent };
}

export interface RichTextViewerProps {
  /** Stored value — JSON string or legacy plain text / HTML. */
  value: string;
  className?: string;
  /**
   * Type scale. `responsive` (default) grows from small to base type at the
   * `sm` breakpoint; `sm` stays small for dense lists such as timelines.
   */
  size?: "responsive" | "sm";
  imagePolicy?: "default" | "care";
}

export function RichTextViewer({
  value,
  className,
  size = "responsive",
  imagePolicy = "default",
}: RichTextViewerProps) {
  const content = React.useMemo(() => parseContent(value), [value]);

  const contentClassName = cn(
    "tiptap prose prose-sm max-w-none dark:prose-invert",
    size === "responsive" && "sm:prose-base",
    className,
  );

  const renderedContent = React.useMemo(() => {
    if (typeof content !== "object") {
      return null;
    }

    try {
      const sanitizedContent =
        imagePolicy === "care"
          ? (filterCareImages(content) ?? { type: "doc", content: [] })
          : content;

      return renderToReactElement({
        content: sanitizedContent,
        extensions: viewerExtensions,
      });
    } catch {
      return null;
    }
  }, [content, imagePolicy]);

  if (!value) {
    return null;
  }

  if (typeof content !== "object") {
    return (
      <SafeHtml
        className={contentClassName}
        html={content}
        imagePolicy={imagePolicy}
      />
    );
  }

  return <div className={contentClassName}>{renderedContent}</div>;
}
