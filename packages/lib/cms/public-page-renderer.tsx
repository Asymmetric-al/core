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

function isStringValue(value: unknown): value is string {
  return typeof value === "string";
}

function isNumberValue(value: unknown): value is number {
  return typeof value === "number";
}

function isBooleanValue(value: unknown): value is boolean {
  return typeof value === "boolean";
}

type LexicalRootContainer = { readonly root?: unknown };

function isLexicalRootContainer(
  value: LexicalRootContainer | null | undefined,
): value is LexicalRootContainer {
  return value !== null && typeof value === "object";
}

export function isLexicalObject(value: unknown): value is object {
  return value !== null && typeof value === "object";
}

function getChildren(node: LexicalNode): LexicalNode[] {
  return Array.isArray(node.children)
    ? node.children.filter(isLexicalObject)
    : [];
}

function releaseImageWidth(slot: "banner" | "feature" | "photo"): number {
  switch (slot) {
    case "banner": {
      return 1600;
    }

    case "photo": {
      return 320;
    }

    case "feature": {
      return 960;
    }

    default: {
      const exhaustive: never = slot;
      throw new Error(`Unhandled release image slot: ${String(exhaustive)}`);
    }
  }
}

function releaseImageClassName(slot: "banner" | "feature" | "photo"): string {
  switch (slot) {
    case "photo": {
      return "aspect-square w-32 rounded-md object-cover";
    }

    case "banner": {
      return "aspect-video w-full object-cover";
    }

    case "feature": {
      return "aspect-video w-full rounded-md object-contain";
    }

    default: {
      const exhaustive: never = slot;
      throw new Error(`Unhandled release image slot: ${String(exhaustive)}`);
    }
  }
}

export function renderReleaseImage(
  image: ReleaseImage | null,
  slot: "banner" | "feature" | "photo",
) {
  if (!image || !isReleaseAssetId(image.assetId)) {
    return null;
  }

  const width = releaseImageWidth(slot);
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
      className={releaseImageClassName(slot)}
    />
  );
}

function renderInlineText(node: LexicalNode, key: string): ReactNode {
  let content: ReactNode = isStringValue(node.text) ? node.text : null;
  const format = isNumberValue(node.format) ? node.format : 0;

  if ((format & 1) === 1) {
    content = <strong key={`${key}-strong`}>{content}</strong>;
  }

  if ((format & 2) === 2) {
    content = <em key={`${key}-em`}>{content}</em>;
  }

  return content;
}

function renderLink(node: LexicalNode, children: ReactNode, key: string) {
  const fields: { url?: unknown; newTab?: unknown } = isLexicalObject(
    node.fields,
  )
    ? node.fields
    : {};

  const url = fields.url ?? node.url;
  const href = isStringValue(url) ? readPublicLinkAddress(url) : null;

  if (href === null) {
    return <Fragment key={key}>{children}</Fragment>;
  }

  return fields.newTab === true ? (
    <a key={key} href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  ) : (
    <a key={key} href={href}>
      {children}
    </a>
  );
}

function renderHeading(node: LexicalNode, children: ReactNode, key: string) {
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

function renderLexicalNode(node: LexicalNode, key: string): ReactNode {
  const renderChildren = (parent: LexicalNode, parentKey: string) =>
    getChildren(parent).map((child, index) =>
      renderLexicalNode(child, `${parentKey}-${index}`),
    );

  switch (node.type) {
    case "text": {
      return renderInlineText(node, key);
    }

    case "upload": {
      if (node.relationTo !== "media") {
        return null;
      }

      const mediaId = isStringValue(node.mediaId) ? node.mediaId : null;
      const alt = node.alt;
      const image = readReleaseImage(mediaId, isStringValue(alt) ? alt : null);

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
      return renderLink(node, renderChildren(node, key), key);
    }

    case "heading": {
      return renderHeading(node, renderChildren(node, key), key);
    }

    case "list": {
      if (node.listType === "number" || node.tag === "ol") {
        return (
          <ol
            key={key}
            start={isNumberValue(node.start) ? node.start : undefined}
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

              if (child.type !== "listitem" || !isBooleanValue(child.checked)) {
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
          value={isNumberValue(node.value) ? node.value : undefined}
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

export function renderPublicCmsPageContent(
  content: LexicalRootContainer | null | undefined,
  pageId: string,
): ReactNode[] | null {
  if (!isLexicalRootContainer(content)) {
    return null;
  }

  const root = content.root;

  if (!isLexicalObject(root)) {
    return null;
  }

  const children = getChildren(root);

  if (!children.length) {
    return null;
  }

  const rendered = children.flatMap((node, index) => {
    const result = renderLexicalNode(node, `${pageId}-${index}`);

    return result !== null &&
      result !== undefined &&
      result !== false &&
      result !== ""
      ? [result]
      : [];
  });

  return rendered.length ? rendered : null;
}
