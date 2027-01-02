import { hasVisibleText } from "@asym/database/cms-text";
import { serializePublishedPageLike } from "./serialize-published-page";
import {
  isJsonBodyArray,
  isJsonBodyRecord,
  isString,
} from "../../../lib/value-guards";
import type { JsonBodyValue } from "../../../lib/value-guards";
import { proseProblem } from "../page-prose";

import type { WebStudioPreviewDocument } from "./serialize-published-page";

export type { WebStudioPreviewDocument } from "./serialize-published-page";

export const WEB_STUDIO_PREVIEW_COLLECTIONS = ["pages", "navigation"] as const;

export type WebStudioPreviewCollection =
  (typeof WEB_STUDIO_PREVIEW_COLLECTIONS)[number];

type WebStudioPreviewModel = {
  articleDate?: string;
  isArticle: boolean;
  bodyNotice: string | null;
  content?: unknown;
  id: string;
  layout?: WebStudioPreviewDocument["layout"];
  summary: string | null;
  title: string;
};

export function isWebStudioPreviewCollection(
  value: string,
): value is WebStudioPreviewCollection {
  return WEB_STUDIO_PREVIEW_COLLECTIONS.some((entry) => entry === value);
}

export function getWebStudioPreviewCollectionLabel(
  collection: WebStudioPreviewCollection,
) {
  return collection === "navigation" ? "Menu" : "Page";
}

function hasBodyContent(root: JsonBodyValue) {
  if (!isJsonBodyRecord(root) || !isJsonBodyArray(root.children)) {
    return false;
  }

  return root.children.some((node) => {
    if (!isJsonBodyRecord(node) || node.type !== "paragraph") {
      return true;
    }

    return (
      isJsonBodyArray(node.children) &&
      node.children.some(
        (child) =>
          isJsonBodyRecord(child) &&
          (child.type !== "text" ||
            (isString(child.text) && hasVisibleText(child.text))),
      )
    );
  });
}

export function buildWebStudioPreviewModel({
  doc,
}: {
  collection: "pages";
  doc: WebStudioPreviewDocument;
}): WebStudioPreviewModel {
  const page = serializePublishedPageLike(doc);
  const content = isJsonBodyRecord(page.content) ? page.content : null;
  const sections = isJsonBodyArray(page.layout) && page.layout.length > 0;
  const showBody = page.legacyContentFallback === true && !sections;
  let bodyNotice = proseProblem(content);

  if (!bodyNotice && !showBody && hasBodyContent(content?.root)) {
    bodyNotice = sections
      ? "Only the sections will appear on the public page. Copy any Body text you want to publish into a Rich Text section."
      : "Body text is saved but hidden. Turn on “Use body text when there are no sections” to publish it.";
  }

  return {
    articleDate: page.articleDate,
    isArticle: page.pageType === "article",
    bodyNotice,
    content: showBody && !bodyNotice ? content : null,
    id: page.id,
    layout: page.layout,
    summary: page.summary ?? null,
    title: page.title || "Untitled page",
  };
}
