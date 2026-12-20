"use client";

import { custodyImageSource } from "@asym/database/media-address";
import { Image } from "@tiptap/extension-image";
import { ReactNodeViewRenderer } from "@tiptap/react";

import { ResizableImageView } from "./image-node-view";
import { isImageWidthAttribute, normalizeImageWidth } from "./image-resize";

export const ResizableImageExtension = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      src: {
        default: null,
        renderHTML: (attributes) => {
          const source: unknown = attributes.src;

          return { src: custodyImageSource(source) ?? source };
        },
      },
      width: {
        default: "100%",
        renderHTML: (attributes) => {
          const attribute: unknown = attributes.width;

          const width = normalizeImageWidth(
            isImageWidthAttribute(attribute) ? attribute : null,
          );

          if (width === "100%") {
            return {};
          }

          return { style: `width: ${width}` };
        },
        parseHTML: (element) =>
          normalizeImageWidth(
            element.style.width || element.getAttribute("width") || "100%",
          ),
      },
    };
  },

  addNodeView() {
    return ReactNodeViewRenderer(ResizableImageView);
  },
});
