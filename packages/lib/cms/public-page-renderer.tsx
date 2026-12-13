import { custodyImagePath } from "@asym/database/media-address";
import Image from "next/image";
import { Fragment } from "react";

import { isReleaseAssetId, readReleaseImage } from "./release-image";
import type { ReleaseImage } from "./release-image";
import { readPublicLinkAddress } from "../payments/checkout-designations";

import type { ReactNode } from "react";

type LexicalNode = {
  mediaId?: unknown;
  relationTo?: unknown;
  alt?: unknown;
  checked?: unknown;
  children?: unknown;
  listType?: unknown;
  start?: unknown;
  value?: unknown;
  fields?: unknown;
  format?: unknown;
  tag?: unknown;
  text?: unknown;
  type?: unknown;
  url?: unknown;
};

export function renderReleaseImage(
  image: ReleaseImage | null,
  slot: "banner" | "feature" | "photo",
) {
  if (!image || !isReleaseAssetId(image.assetId)) {
    return null;
  }

  const width = slot === "banner" ? 1600 : slot === "photo" ? 320 : 960;
  const src = custodyImagePath(`/api/media/${image.assetId}?variant=w${width}`);

  if (!src) {
    return null;
  }

  return (
    <Image
      unoptimized
      src={src}
      alt={image.alt}
      width={width}
      height={slot === "photo" ? 320 : (width * 9) / 16}
      loading={slot === "banner" ? "eager" : "lazy"}
      decoding="async"
      className={
        slot === "photo"
          ? "aspect-square w-32 rounded-md object-cover"
          : slot === "banner"
            ? "aspect-video w-full object-cover"
            : "aspect-video w-full rounded-md object-contain"
      }
    />
  );
}

export function renderPublicCmsPageContent(
  content: unknown,
  pageId: string,
): ReactNode[] | null {
  if (!content || typeof content !== "object") {
    return null;
  }

  const root = (content as { root?: unknown }).root;

  if (!isLexicalNode(root)) {
    return null;
  }

  const children = getChildren(root);

  if (!children.length) {
    return null;
  }

  const rendered = children.flatMap((node, index) => {
    const result = renderLexicalNode(node, `${pageId}-${index}`);

    return result ? [result] : [];
  });

  return rendered.length ? rendered : null;
}

function renderInlineText(node: LexicalNode, key: string): ReactNode {
  let content: ReactNode = typeof node.text === "string" ? node.text : null;
  const format = typeof node.format === "number" ? node.format : 0;

  if ((format & 1) === 1) {
    content = <strong key={`${key}-strong`}>{content}</strong>;
  }

  if ((format & 2) === 2) {
    content = <em key={`${key}-em`}>{content}</em>;
  }

  return content;
}

function renderChildren(node: LexicalNode, key: string) {
  return getChildren(node).map((child, index) =>
    renderLexicalNode(child, `${key}-${index}`),
  );
}

function renderLexicalNode(node: LexicalNode, key: string): ReactNode {
  switch (node.type) {
    case "text": {
      return renderInlineText(node, key);
    }

    case "upload": {
      const image =
        node.relationTo === "media"
          ? readReleaseImage(node.mediaId, node.alt)
          : null;

      return image ? (
        <figure key={key}>{renderReleaseImage(image, "feature")}</figure>
      ) : null;
    }

    case "linebreak": {
      return <br key={key} />;
    }

    case "tab": {
      return (
        <span key={key} className="whitespace-pre">
          {"\t"}
        </span>
      );
    }

    case "horizontalrule": {
      return <hr key={key} />;
    }

    case "link": {
      return renderLink(node, key);
    }

    case "heading": {
      return renderHeading(node, key);
    }

    case "list": {
      if (node.listType === "number" || node.tag === "ol") {
        return (
          <ol
            key={key}
            start={typeof node.start === "number" ? node.start : undefined}
          >
            {renderChildren(node, key)}
          </ol>
        );
      }

      if (node.listType === "check") {
        return (
          <ul key={key}>
            {getChildren(node).map((child, index) => {
              const itemKey = `${key}-${index}`;

              if (
                child.type !== "listitem" ||
                typeof child.checked !== "boolean"
              ) {
                return renderLexicalNode(child, itemKey);
              }

              return (
                <li key={itemKey}>
                  <input
                    type="checkbox"
                    checked={child.checked}
                    disabled
                    readOnly
                    aria-labelledby={itemKey}
                  />
                  <div id={itemKey}>{renderChildren(child, itemKey)}</div>
                </li>
              );
            })}
          </ul>
        );
      }

      return <ul key={key}>{renderChildren(node, key)}</ul>;
    }

    case "ul": {
      return <ul key={key}>{renderChildren(node, key)}</ul>;
    }

    case "ol": {
      return <ol key={key}>{renderChildren(node, key)}</ol>;
    }

    case "listitem": {
      return (
        <li
          key={key}
          value={typeof node.value === "number" ? node.value : undefined}
        >
          {renderChildren(node, key)}
        </li>
      );
    }

    case "quote": {
      return <blockquote key={key}>{renderChildren(node, key)}</blockquote>;
    }

    case "paragraph": {
      return <p key={key}>{renderChildren(node, key)}</p>;
    }

    default: {
      return getChildren(node).length ? (
        <div key={key}>{renderChildren(node, key)}</div>
      ) : null;
    }
  }
}

function renderLink(node: LexicalNode, key: string) {
  const fields: { url?: unknown; newTab?: unknown } = isLexicalNode(node.fields)
    ? node.fields
    : {};

  const href = readPublicLinkAddress(fields.url ?? node.url);

  if (href === null) {
    return <Fragment key={key}>{renderChildren(node, key)}</Fragment>;
  }

  return fields.newTab === true ? (
    <a key={key} href={href} target="_blank" rel="noopener noreferrer">
      {renderChildren(node, key)}
    </a>
  ) : (
    <a key={key} href={href}>
      {renderChildren(node, key)}
    </a>
  );
}

function renderHeading(node: LexicalNode, key: string) {
  const children = renderChildren(node, key);

  switch (node.tag) {
    case "h3": {
      return <h3 key={key}>{children}</h3>;
    }

    case "h4": {
      return <h4 key={key}>{children}</h4>;
    }

    case "h5": {
      return <h5 key={key}>{children}</h5>;
    }

    case "h6": {
      return <h6 key={key}>{children}</h6>;
    }

    default: {
      return <h2 key={key}>{children}</h2>;
    }
  }
}

function isLexicalNode(value: unknown): value is LexicalNode {
  return Boolean(value && typeof value === "object");
}

function getChildren(node: LexicalNode) {
  return Array.isArray(node.children)
    ? node.children.filter(isLexicalNode)
    : [];
}
