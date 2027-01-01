"use client";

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
import { idOf } from "../../../../cms/tenancy/reference-id";
import { runDetached } from "../../../../../lib/detached";
import { documentReferenceId } from "../../collections/shared/document-workspace/use-document-release-head";
import type { SitePageSummary } from "../shared/page-tree-model";
import { useSitePages } from "../shared/use-site-pages";

const pageValue = z.custom<JsonBodyObject>(isJsonBodyRecord);

const parentPage = z.union([
  z.object({ title: z.string().trim().min(1) }),
  documentReferenceId,
]);

const pageText = z.object({
  parentPage,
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

function words(value: JsonBodyValue, identify: Identify): string {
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
      .map((item) => words(item, identify))
      .filter(Boolean)
      .join("\n");
  }

  if (value.type === "text" && isString(value.text)) {
    return value.text;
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
      .map((item) => words(item, identify))
      .join(value.type === "root" || value.type === "list" ? "\n" : "");

    if (value.type === "video") {
      const source = JSON.stringify([
        value.provider,
        value.videoId,
        value.hash,
      ]);

      return [
        identify("Video", source),
        content,
        isNumber(value.start) && `Start at ${value.start} seconds`,
        value.disposition === "captions" ? "Captions" : "Equivalent text",
      ]
        .filter(Boolean)
        .join("\n");
    }

    const link = words(value.fields ?? value.url ?? null, identify);

    return [content, link].filter(Boolean).join(" ");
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

      return words(field, identify);
    })
    .filter(Boolean)
    .join("\n");
}

type PageInput = Data | null | undefined;

function comparisonText(
  input: PageInput,
  identify: Identify,
  pages: readonly SitePageSummary[],
) {
  const parsed = pageText.safeParse(input);

  if (!parsed.success) {
    return null;
  }

  const page = parsed.data;
  const parent = page.parentPage;
  let parentTitle = null;

  if (isString(parent)) {
    const match = pages.find(
      ({ id }) => id.toLowerCase() === parent.toLowerCase(),
    );

    parentTitle =
      match && match.title !== match.id
        ? match.title
        : identify("Page", parent);
  } else {
    parentTitle = parent?.title;
  }

  const layout = (page.layout ?? []).map((section, index) => {
    const type = isString(section.blockType)
      ? sections.get(section.blockType)
      : null;

    const heading = `Section ${index + 1} · ${type ?? "Unrecognized section"}`;

    return [heading, words(section, identify)].filter(Boolean).join("\n");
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
    words(page.content, identify),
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
  const original = comparisonText(base, identify, pages);
  const local = comparisonText(unsaved, identify, pages);

  const remote = comparisonText(current, identify, pages);

  return {
    original,
    current: remote,
    local,
    hasReferences: references.size > 0,
  };
}

export function usePageComparison(
  base: PageInput,
  current: PageInput,
  unsaved?: PageInput,
) {
  const needsTitle = [base, current, unsaved].some((page) =>
    isString(parentPage.parse(page?.parentPage)),
  );

  const site = documentReferenceId.parse(current?.site ?? base?.site);
  const pages = useSitePages(needsTitle ? site : null);

  return comparePages(base, current, unsaved, pages.data);
}

export function ReferenceGuide() {
  return (
    <p className="col-span-full text-sm text-muted-foreground">
      Numbers identify items only in this comparison. For example, Picture 1
      refers to the same picture in every column.
    </p>
  );
}

function selectCopy(text: HTMLTextAreaElement | null) {
  text?.focus();
  text?.select();
}

export function PageColumn({
  heading,
  text,
  loading = false,
}: {
  heading: string;
  text: string | null;
  loading?: boolean;
}) {
  const [feedback, setFeedback] = useState<"copied" | "manual" | null>(null);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text ?? "");
      setFeedback("copied");
    } catch {
      setFeedback("manual");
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
              value={text}
            />
          ) : (
            <p className="select-text text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere">
              {loading
                ? "Loading the draft…"
                : (text ?? "This text is unavailable.")}
            </p>
          )}
        </CardContent>
      </Card>
    </section>
  );
}
