"use client";

import { videoNode, videoUrls } from "@asym/database/cms-video";
import { MENU_NAMES, SITE_DESTINATIONS } from "@asym/lib/cms/public-menu";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { useLoadRetry } from "@asym/ui/hooks";
import { Button } from "@asym/ui/components/shadcn/button";
import { Card, CardContent } from "@asym/ui/components/shadcn/card";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import type { Data } from "payload";
import { useState } from "react";
import { z } from "zod";

import {
  isString,
  isBoolean,
  isNumber,
  isJsonBodyArray,
  isJsonBodyRecord,
} from "../../../../../lib/value-guards";
import type {
  JsonBodyObject,
  JsonBodyValue,
} from "../../../../../lib/value-guards";
import { buildPageAddressMap } from "../../../../cms/page-address";
import { idOf } from "../../../../cms/tenancy/reference-id";
import { runDetached } from "../../../../../lib/detached";
import { documentReferenceId } from "../../collections/shared/document-workspace/use-document-release-head";
import type { SitePageSummary } from "../shared/page-tree-model";
import { useSitePages } from "../shared/use-site-pages";

const pageValue = z.custom<JsonBodyObject>(isJsonBodyRecord);

const namedParent = z.object({ title: z.string().trim().min(1) });

const pageText = z.object({
  title: z.string().nullish().catch(null),
  slug: z.string().nullish().catch(null),
  articleDate: z.string().nullish().catch(null),
  summary: z.string().nullish().catch(null),
  seoDescription: z.string().nullish().catch(null),
  legacyContentFallback: z.boolean().nullish().catch(null),
  missionaryId: z.string().nullish().catch(null),
  fundId: z.string().nullish().catch(null),
  content: pageValue.nullish().catch(null),
  layout: z.array(pageValue).nullish().catch(null),
});

const ignored = new Set([
  "id",
  "_id",
  "blockName",
  "blockType",
  "type",
  "style",
  "format",
  "version",
  "mode",
  "detail",
  "direction",
  "indent",
  "textFormat",
  "textStyle",
  "tag",
  "fieldsType",
  "linkType",
  "relationTo",
  "target",
]);

const sections = new Map([
  ["hero", "Hero"],
  ["rich-text", "Rich text"],
  ["media-feature", "Media feature"],
  ["gallery", "Gallery"],
  ["call-to-action", "Call to action"],
  ["cards", "Cards"],
  ["faq", "Frequently asked questions"],
  ["impact-stats", "Impact statistics"],
  ["testimonial", "Testimonial"],
  ["form", "Form"],
]);

const relationships = new Map([
  ["media", "Picture"],
  ["backgroundImage", "Picture"],
  ["form", "Form"],
]);

type Identify = (kind: string, value: JsonBodyValue) => string;

function identifyReferences(
  references: Map<string, Map<string, number>>,
): Identify {
  return (kind, value) => {
    const id = idOf(value);

    if (!id) {
      return `${kind} unavailable`;
    }

    const group = references.get(kind) ?? new Map<string, number>();
    const number = group.get(id) ?? group.size + 1;
    group.set(id, number);
    references.set(kind, group);

    return `${kind} ${number}`;
  };
}

function setting(label: string, enabled: boolean) {
  return `${label} — ${enabled ? "Yes" : "No"}`;
}

const textFormats = [
  "Bold",
  "Italic",
  "Strikethrough",
  "Underline",
  "Code",
  "Subscript",
  "Superscript",
  "Highlight",
  "Lowercase",
  "Uppercase",
  "Capitalize",
];

function blockDescription(node: JsonBodyObject) {
  if (!isString(node.type)) {
    return null;
  }

  switch (node.type) {
    case "quote": {
      return "Quotation";
    }

    case "list": {
      if (node.listType === "check") {
        return "Checklist";
      }

      if (node.listType === "number" || node.tag === "ol") {
        return `Numbered list starting at ${isNumber(node.start) ? node.start : 1}`;
      }

      return "Bulleted list";
    }

    case "listitem": {
      if (isBoolean(node.checked)) {
        return node.checked ? "Checked" : "Unchecked";
      }

      return isNumber(node.value) ? `Item ${node.value}` : "Item";
    }

    default: {
      return null;
    }
  }
}

function words(
  value: JsonBodyValue,
  identify: Identify,
  plain = false,
): string {
  if (value === null || value === undefined) {
    return "";
  }

  if (isBoolean(value)) {
    return value ? "Yes" : "No";
  }

  if (isNumber(value) || isString(value)) {
    return isString(value) && z.guid().safeParse(value).success
      ? ""
      : String(value);
  }

  if (isJsonBodyArray(value)) {
    return value
      .map((item) => words(item, identify, plain))
      .filter(Boolean)
      .join("\n");
  }

  if (value.type === "text" && isString(value.text)) {
    if (plain) {
      return value.text;
    }

    const mask = isNumber(value.format) ? value.format : 0;
    const formats = textFormats.filter((_, bit) => (mask & (2 ** bit)) !== 0);

    return formats.length
      ? `[${formats.join(", ")}: ${value.text}]`
      : value.text;
  }

  if (value.type === "horizontalrule") {
    return plain ? "" : "Divider";
  }

  if (value.type === "tab") {
    return plain ? "\t" : "Tab";
  }

  if (value.type === "linebreak") {
    return "\n";
  }

  if (value.relationTo === "media" || value.relationTo === "pages") {
    return identify(
      value.relationTo === "media" ? "Picture" : "Page",
      value.value,
    );
  }

  if (isJsonBodyArray(value.children)) {
    const content = value.children
      .map((item) => words(item, identify, plain))
      .join(value.type === "root" || value.type === "list" ? "\n" : "");

    if (value.type === "video") {
      const video = videoNode.safeParse(value).data;

      if (!video) {
        return ["Video without an address", content].filter(Boolean).join("\n");
      }

      const { name, watch } = videoUrls(video);

      return [
        `${name} video: ${watch}`,
        content,
        video.disposition === "captions" ? "Captions" : "Equivalent text",
      ].join("\n");
    }

    const link = words(value.fields ?? value.url ?? null, identify, plain);
    const text = [content, link].filter(Boolean).join(" ");

    if (plain) {
      return text;
    }

    const heading =
      value.type === "heading" &&
      isString(value.tag) &&
      /^h[1-6]$/.test(value.tag)
        ? `Heading ${value.tag.slice(1)}`
        : null;

    const alignment =
      isString(value.format) &&
      ["center", "justify", "left", "right", "start", "end"].includes(
        value.format,
      )
        ? `Align ${value.format}`
        : null;

    const indent =
      isNumber(value.indent) && value.indent > 0
        ? `Indent level ${value.indent}`
        : null;

    return [heading, blockDescription(value), indent, alignment, text]
      .filter(Boolean)
      .join(" · ");
  }

  return Object.entries(value)
    .filter(([key]) => !ignored.has(key))
    .map(([key, field]) => {
      const kind = relationships.get(key);

      if (kind && field !== null && field !== undefined) {
        if (key === "backgroundImage") {
          return `Background · ${identify(kind, field)}`;
        }

        return identify(kind, field);
      }

      if (isBoolean(field) && (key === "newTab" || key === "openInNewTab")) {
        return setting("Open in a new tab", field);
      }

      return words(field, identify, plain);
    })
    .filter(Boolean)
    .join("\n");
}

const written = new Set([
  "alt",
  "choices",
  "confirmation",
  "credit",
  "definition",
  "folder",
  "help",
  "introduction",
  "label",
  "questions",
  "submitLabel",
  "title",
]);

export function writtenText(value: JsonBodyValue): string {
  if (isString(value)) {
    return value;
  }

  const parts = isJsonBodyRecord(value)
    ? Object.entries(value).flatMap(([key, part]) =>
        written.has(key) ? [part] : [],
      )
    : value;

  return isJsonBodyArray(parts)
    ? parts.map(writtenText).filter(Boolean).join("\n")
    : "";
}

type PageInput = Data | null | undefined;

type ComparisonParent = { id: string | undefined; title: string | undefined };

function comparisonParents(
  inputs: PageInput[],
  pages: readonly SitePageSummary[] = [],
) {
  const parents = inputs.map((input) => {
    const value: unknown = input?.parentPage;
    const id = documentReferenceId.parse(value)?.toLowerCase();
    const supplied = namedParent.safeParse(value).data?.title;

    if (!id || supplied) {
      return { id, title: supplied };
    }

    const match = pages.find((page) => page.id.toLowerCase() === id);

    return {
      id,
      title: match && match.title !== match.id ? match.title : undefined,
    };
  });

  const ambiguous = parents.filter(
    ({ id, title }) =>
      id !== undefined &&
      title !== undefined &&
      parents.some(
        (other) =>
          other.id !== undefined && other.id !== id && other.title === title,
      ),
  );

  if (ambiguous.length > 0) {
    const addresses = buildPageAddressMap(pages);

    const known = ambiguous.every(
      ({ id }) => id !== undefined && addresses.has(id),
    );

    for (const parent of ambiguous) {
      parent.title =
        known && parent.id
          ? `${parent.title} (${addresses.get(parent.id)})`
          : undefined;
    }
  }

  return parents;
}

function comparisonText(
  input: PageInput,
  identify: Identify,
  parent: ComparisonParent | undefined,
  plain = false,
) {
  const parsed = pageText.safeParse(input);

  if (!parsed.success) {
    return null;
  }

  const page = parsed.data;

  const parentTitle =
    parent?.title ?? (parent?.id ? identify("Page", parent.id) : null);

  const layout = (page.layout ?? []).map((section, index) => {
    const type = isString(section.blockType)
      ? sections.get(section.blockType)
      : null;

    const name = isString(section.blockName) ? section.blockName.trim() : "";

    const heading = [
      `Section ${index + 1}`,
      type ?? "Unrecognized section",
      name,
    ]
      .filter(Boolean)
      .join(" · ");

    return [heading, words(section, identify, plain)]
      .filter(Boolean)
      .join("\n");
  });

  return [
    page.title,
    parentTitle && `Below ${parentTitle}`,
    page.slug && `Address part: ${page.slug}`,
    page.articleDate,
    page.summary,
    page.seoDescription && `Search description\n${page.seoDescription}`,
    page.missionaryId && identify("Missionary", page.missionaryId),
    page.fundId && identify("Fund", page.fundId),
    ...layout,
    isBoolean(page.legacyContentFallback) &&
      setting(
        "Use body text when there are no sections",
        page.legacyContentFallback,
      ),
    words(page.content, identify, plain),
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function comparePages(
  base: PageInput,
  current: PageInput,
  unsaved?: PageInput,
  pages: readonly SitePageSummary[] = [],
) {
  const references = new Map<string, Map<string, number>>();
  const identify = identifyReferences(references);

  const [before, pending, now] = comparisonParents(
    [base, unsaved, current],
    pages,
  );

  const original = comparisonText(base, identify, before);
  const local = comparisonText(unsaved, identify, pending);
  const remote = comparisonText(current, identify, now);

  return {
    original,
    copy: {
      original: () => comparisonText(base, identify, before, true),
      current: () => comparisonText(current, identify, now, true),
      local: () => comparisonText(unsaved, identify, pending, true),
    },
    current: remote,
    local,
    hasReferences: references.size > 0,
  };
}

function menuLink(item: JsonBodyObject, identify: Identify) {
  const destination = SITE_DESTINATIONS.find(
    (choice) => choice.value === item.sitePath,
  );

  return [
    isString(item.label) && item.label,
    item.kind === "group" && "Group",
    idOf(item.page) !== null && identify("Page", item.page),
    destination?.label ?? (isString(item.sitePath) && item.sitePath),
    isString(item.href) && item.href,
    item.openInNewTab === true && "Opens in a new tab",
    item.prominent === true && "Button",
  ]
    .filter(Boolean)
    .join(" · ");
}

function menuItems(value: JsonBodyValue) {
  return isJsonBodyArray(value) ? value.filter(isJsonBodyRecord) : [];
}

function hasPageDestination(input: PageInput) {
  const menu = pageValue.safeParse(input).data;

  return menuItems(menu?.items).some(
    (item) =>
      idOf(item.page) !== null ||
      menuItems(item.links).some((link) => idOf(link.page) !== null),
  );
}

function compareMenus(
  base: PageInput,
  current: PageInput,
  unsaved: PageInput,
  pages: readonly SitePageSummary[] | undefined,
  loading: boolean,
) {
  const references = new Map<string, Map<string, number>>();
  const fallback = identifyReferences(references);
  let numbered = false;
  const addresses = buildPageAddressMap(pages ?? []);
  const byId = new Map(pages?.map((page) => [page.id.toLowerCase(), page]));

  const identify: Identify = (kind, value) => {
    const id = idOf(value)?.toLowerCase();
    const page = byId.get(id ?? "");
    const number = fallback(kind, id);

    if (!id || !page) {
      numbered = true;

      return pages ? number : `${number}, details unavailable`;
    }

    const address = addresses.get(id);
    const title = page.untitled ? "Untitled page" : page.title;
    numbered ||= !address;

    return `${title} (${address ?? `${number}, address unavailable`})`;
  };

  function describeMenu(input: PageInput) {
    const menu = pageValue.safeParse(input).data;

    if (!menu) {
      return null;
    }

    const items = menuItems(menu.items);

    if (loading && hasPageDestination(input)) {
      return null;
    }

    const purpose =
      menu.purpose === "primary" || menu.purpose === "footer"
        ? MENU_NAMES[menu.purpose]
        : null;

    return [
      isString(menu.label) && menu.label,
      purpose,
      ...items.map((item, index) => {
        const links = menuItems(item.links);

        return [
          `${index + 1}. ${menuLink(item, identify)}`,
          ...links.map(
            (link, n) => `  ${index + 1}.${n + 1}. ${menuLink(link, identify)}`,
          ),
        ].join("\n");
      }),
    ]
      .filter(Boolean)
      .join("\n\n");
  }

  const original = describeMenu(base);
  const local = describeMenu(unsaved);
  const remote = describeMenu(current);

  return {
    original,
    copy: {
      original: () => original,
      current: () => remote,
      local: () => local,
    },
    local,
    current: remote,
    hasReferences: numbered,
  };
}

export function usePageComparison(
  base: PageInput,
  current: PageInput,
  unsaved?: PageInput,
  menu = false,
) {
  const needsTitle = comparisonParents([base, current, unsaved]).some(
    ({ id, title }) => id !== undefined && !title,
  );

  const site = documentReferenceId.parse(
    current?.site ?? base?.site ?? unsaved?.site,
  );

  const needsPages = menu
    ? [base, current, unsaved].some(hasPageDestination)
    : needsTitle;

  const pages = useSitePages(needsPages ? site : null);

  const comparison = menu
    ? compareMenus(base, current, unsaved, pages.data, pages.isLoading)
    : comparePages(base, current, unsaved, pages.data);

  return {
    ...comparison,
    menu,
    loading: menu && pages.isLoading ? "Loading page details…" : null,
    pageError: pages.error,
    loadingPages: pages.isFetching,
    keptPages: Boolean(pages.data),
    retryPages: pages.refetch,
  };
}

export function ComparisonGuide({
  text,
}: {
  text: ReturnType<typeof usePageComparison>;
}) {
  const announce = useStatusAnnouncer();

  const { failureView, retry, retrying, error, failedRetries } = useLoadRetry({
    error: text.pageError,
    loading: text.loadingPages,
    onRetry: async () => {
      const result = await text.retryPages();

      if (!result.isError) {
        announce("Page details loaded.");
      }

      return result;
    },
    landing: (from) => from?.querySelector("h3"),
  });

  return (
    <>
      {error ? (
        <div
          ref={failureView}
          className="col-span-full flex flex-wrap items-center gap-2"
        >
          {retrying ? null : (
            <p key={failedRetries} role="alert">
              {text.keptPages
                ? "The list of pages may be out of date."
                : "We couldn’t load the list of pages."}
            </p>
          )}
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={retry}
            disabled={retrying}
            focusableWhenDisabled
            aria-busy={retrying}
          >
            {retrying ? "Loading page details…" : "Try again"}
          </Button>
        </div>
      ) : null}
      {text.hasReferences ? (
        <p className="col-span-full text-sm text-muted-foreground">
          Numbers identify items only in this comparison.{" "}
          {text.menu
            ? "Page 1 refers to the same page in every column."
            : "For example, Picture 1 refers to the same picture in every column."}
        </p>
      ) : null}
    </>
  );
}

function selectCopy(text: HTMLTextAreaElement | null) {
  text?.focus();
  text?.select();
}

export function PageColumn({
  heading,
  text,
  copyText,
  loading,
}: {
  heading: string;
  text: string | null;
  copyText: () => string | null;
  loading: string | null;
}) {
  const [copyResult, setCopyResult] = useState<{
    text: string | null;
    kind: "copied" | "manual";
  } | null>(null);

  const feedback = copyResult?.text === text ? copyResult.kind : null;

  async function copy() {
    try {
      await navigator.clipboard.writeText(copyText() ?? "");
      setCopyResult({ text, kind: "copied" });
    } catch {
      setCopyResult({ text, kind: "manual" });
    }
  }

  return (
    <section className="min-w-0">
      <Card className="h-full">
        <CardContent className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-base font-medium">{heading}</h3>
            {text ? (
              <Button
                size="sm"
                variant="outline"
                aria-label={`Copy ${heading}`}
                onClick={() => runDetached(copy())}
              >
                Copy
              </Button>
            ) : null}
          </div>
          {feedback ? (
            <span role="status" className="text-sm">
              {feedback === "copied"
                ? "Copied"
                : "Text selected. Use your keyboard or the browser menu to copy it."}
            </span>
          ) : null}
          {feedback === "manual" && text ? (
            <Textarea
              readOnly
              ref={selectCopy}
              aria-label={heading}
              value={copyText() ?? ""}
            />
          ) : (
            <p className="select-text text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere">
              {text ?? loading ?? "This text is unavailable."}
            </p>
          )}
        </CardContent>
      </Card>
    </section>
  );
}
