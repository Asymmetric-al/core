import { Placeholder } from "@tiptap/extension-placeholder";
import { StarterKit } from "@tiptap/starter-kit";

import { isAllowedPostLinkHref } from "./helpers";
import { ResizableImageExtension } from "./image-view";

const LINK_HTML_ATTRIBUTES = {
  class: "text-primary underline cursor-pointer",
  target: "_blank",
  rel: "noopener noreferrer",
};

export type RichTextFormatting = "all" | "message";

function createStarterKit({
  formatting = "all",
  openOnClick,
}: {
  formatting?: RichTextFormatting;
  openOnClick: boolean;
}) {
  return StarterKit.configure({
    ...(formatting === "message" && {
      code: false,
      codeBlock: false,
      strike: false,
    }),
    heading: {
      levels: [1, 2],
    },
    link: {
      openOnClick,
      defaultProtocol: "https",
      isAllowedUri: (url) => isAllowedPostLinkHref(url),
      HTMLAttributes: LINK_HTML_ATTRIBUTES,
    },
    underline: formatting === "all" && { HTMLAttributes: {} },
    bulletList: {
      HTMLAttributes: {
        class: "list-disc pl-4 space-y-1",
      },
    },
    orderedList: {
      HTMLAttributes: {
        class: "list-decimal pl-4 space-y-1",
      },
    },
    blockquote: {
      HTMLAttributes: {
        class: "border-l-4 border-primary pl-4 italic",
      },
    },
  });
}

interface CreateDefaultExtensionsOptions {
  /** Shown for body paragraphs when using the Placeholder extension. */
  placeholder?: string;
  formatting?: RichTextFormatting;
}

export const viewerExtensions = [
  createStarterKit({ openOnClick: true }),
  ResizableImageExtension.configure({
    inline: false,
    allowBase64: false,
    HTMLAttributes: {
      decoding: "async",
      loading: "lazy",
    },
  }),
];

export function createDefaultExtensions(
  options?: CreateDefaultExtensionsOptions,
) {
  const placeholderText = options?.placeholder?.trim() || "Write something…";
  const formatting = options?.formatting ?? "all";

  return [
    createStarterKit({ formatting, openOnClick: false }),
    ...(formatting === "all"
      ? [
          ResizableImageExtension.configure({
            inline: false,
            allowBase64: false,
            HTMLAttributes: {
              decoding: "async",
              loading: "lazy",
            },
          }),
        ]
      : []),
    Placeholder.configure({
      placeholder: ({ node }) => {
        if (node.type.name === "heading") {
          return `Heading ${node.attrs.level}`;
        }

        return placeholderText;
      },
      includeChildren: true,
    }),
  ];
}
