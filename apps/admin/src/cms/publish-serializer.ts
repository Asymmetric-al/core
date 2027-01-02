import { createHash } from "node:crypto";

import {
  isReservedPublicPageSlug,
  hasReservedPagePrefix,
  resolvePublicCmsCtaHref,
  sanitizePublicCmsHref,
} from "@asym/lib/cms/public-page";
import {
  normalizeCoreHost,
  readCoreLinkTargets,
  readLinkedPageAddress,
  readPublicLinkAddress,
} from "@asym/lib/payments/checkout-designations";

import {
  isBoolean,
  isJsonBodyArray,
  isJsonBodyRecord,
  isNumber,
  isString,
} from "../../lib/value-guards";
import { budgetLimit, withinBudget } from "@asym/lib/cms/capacity-profile";
import type { DraftLink } from "@asym/lib/cms/public-menu";
import {
  checkMenu,
  MAX_MENU_ITEMS,
  PAGE_DELETED,
  WRITE_VISIBLE_TEXT,
} from "@asym/lib/cms/public-menu";
import { FORM_PUBLICATION_REFUSAL } from "./form-placement";
import { articleRefusals, isPageFamily } from "./page-family";
import type { PageFamily } from "./page-family";
import {
  requirePageWithinBudget,
  requirePicturesWithinBudget,
  requireSectionsWithinBudget,
  requireTextWithinBudget,
} from "./page-capacity";
import { pageProseRefusals } from "./page-prose";
import { projectCards, repeaterPublishProblem } from "./page-repeaters";
import { sectionProblem, unsupportedSection } from "./section-rules";

import type { JsonBodyObject, JsonBodyValue } from "../../lib/value-guards";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SAFE_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export type SitePageSubject = {
  missionaryId: string | null;
  fundId: string | null;
};

export type ReferenceSourceMap = {
  workers: ReadonlyMap<string, string[]>;
  funds: ReadonlyMap<string, string[]>;
};

type MutableSourceMaps = {
  workers: Map<string, Set<string>>;
  funds: Map<string, Set<string>>;
};

type SanitizedLexicalContainer = {
  type: string;
  children: JsonBodyObject[];
  version: 1;
  tag?: string;
  listType?: string;
  start?: number;
  value?: number;
  checked?: boolean;
  format?: string | number;
};

type CanonicalJsonValue =
  | boolean
  | number
  | string
  | null
  | CanonicalJsonValue[]
  | { [key: string]: CanonicalJsonValue };

function normalizeUuid(value: JsonBodyValue): string | null {
  if (isString(value)) {
    const trimmed = value.trim();

    if (UUID_RE.test(trimmed)) {
      return trimmed.toLowerCase();
    }
  }

  if (isJsonBodyRecord(value)) {
    const id = value.id;

    if (isString(id)) {
      const trimmed = id.trim();

      if (UUID_RE.test(trimmed)) {
        return trimmed.toLowerCase();
      }
    }
  }

  return null;
}

function optionalText(value: JsonBodyValue): string | null {
  return isString(value) && value.length > 0 ? value : null;
}

function addSource(map: Map<string, Set<string>>, id: string, label: string) {
  let set = map.get(id);

  if (!set) {
    set = new Set<string>();
    map.set(id, set);
  }

  set.add(label);
}

function freezeSourceMaps(maps: MutableSourceMaps): ReferenceSourceMap {
  const workers = new Map<string, string[]>();

  for (const [id, labels] of maps.workers.entries()) {
    workers.set(id, [...labels]);
  }

  const funds = new Map<string, string[]>();

  for (const [id, labels] of maps.funds.entries()) {
    funds.set(id, [...labels]);
  }

  return { workers, funds };
}

export class PageAddressRefusalError extends Error {
  readonly reason: string;
  readonly advice: string;

  constructor(
    message: string,
    reason: string,
    advice = "Choose another address for this page.",
  ) {
    super(message);
    this.name = "PageAddressRefusalError";
    this.reason = reason;
    this.advice = advice;
  }
}

export function normalizeSitePagePath(
  rawSlug: JsonBodyValue,
  parentPath?: string,
): string {
  if (!isString(rawSlug)) {
    throw new Error("Page slug is required.");
  }

  if (rawSlug !== rawSlug.trim() || rawSlug.length === 0) {
    throw new Error("Page slug must be normalized.");
  }

  if (!SAFE_SLUG_RE.test(rawSlug)) {
    throw new Error("Page slug contains unsupported characters.");
  }

  if (!parentPath && rawSlug === "home") {
    return "/";
  }

  const slug = parentPath ? `${parentPath.slice(1)}/${rawSlug}` : rawSlug;
  const parts = slug.split("/");

  if (
    (parentPath !== undefined && !parentPath.startsWith("/")) ||
    parentPath === "/" ||
    !withinBudget("page.addressParts", parts.length).ok ||
    !withinBudget("page.addressCharacters", slug.length).ok ||
    parts.some(
      (part) =>
        !withinBudget("page.addressPartCharacters", part.length).ok ||
        !SAFE_SLUG_RE.test(part),
    )
  ) {
    const message = `Choose a shorter address with at most ${budgetLimit("page.addressParts")} parts and ${budgetLimit("page.addressCharacters")} characters.`;

    throw withinBudget("page.addressParts", parts.length).ok
      ? new PageAddressRefusalError(message, "This web address is too long.")
      : new PageAddressRefusalError(
          message,
          "This web address has too many parts.",
          "Choose another parent page.",
        );
  }

  if (isReservedPublicPageSlug(slug) || hasReservedPagePrefix(slug)) {
    throw new PageAddressRefusalError(
      `Page slug "${rawSlug}" is reserved.`,
      "This web address is reserved.",
    );
  }

  return `/${slug}`;
}

function normalizeOwnHosts(
  ownHosts: ReadonlySet<string> | undefined,
): Set<string> {
  const normalized = new Set<string>();

  if (!ownHosts) {
    return normalized;
  }

  for (const host of ownHosts) {
    const clean = normalizeCoreHost(host);

    if (clean) {
      normalized.add(clean);
    }
  }

  return normalized;
}

function invertPagePaths(
  sitePagePaths: ReadonlyMap<string, string>,
): Map<string, string> {
  const byPath = new Map<string, string>();

  for (const [pageId, pagePath] of sitePagePaths.entries()) {
    byPath.set(pagePath.toLowerCase(), pageId);
  }

  return byPath;
}

function collectPageSubjectRefs(
  pageId: string,
  sourceLabel: string,
  sitePageSubjects: ReadonlyMap<string, SitePageSubject> | undefined,
  workerIds: Set<string>,
  fundIds: Set<string>,
  sources: MutableSourceMaps,
) {
  const subject = sitePageSubjects?.get(pageId);

  if (!subject) {
    return;
  }

  if (subject.missionaryId) {
    workerIds.add(subject.missionaryId);
    addSource(sources.workers, subject.missionaryId, sourceLabel);
  }

  if (subject.fundId) {
    fundIds.add(subject.fundId);
    addSource(sources.funds, subject.fundId, sourceLabel);
  }
}

function collectAddressRefs(
  href: string | null,
  sourceLabel: string,
  ownHosts: ReadonlySet<string>,
  pageIdByPath: ReadonlyMap<string, string>,
  sitePageSubjects: ReadonlyMap<string, SitePageSubject> | undefined,
  workerIds: Set<string>,
  fundIds: Set<string>,
  referencedPagePaths: Set<string>,
  sources: MutableSourceMaps,
  selfPath?: string | null,
) {
  if (!href) {
    return;
  }

  const targets = readCoreLinkTargets(href, ownHosts);

  if (targets.unreadable) {
    throw new Error(
      `${sourceLabel} links to ${href}, an address Web Studio cannot read. Write it as https://name.example/path, with no user name, empty port or encoded character in the name.`,
    );
  }

  for (const id of targets.workerIds) {
    workerIds.add(id);
    addSource(sources.workers, id, sourceLabel);
  }

  for (const id of targets.fundIds) {
    fundIds.add(id);
    addSource(sources.funds, id, sourceLabel);
  }

  for (const pagePath of targets.pagePaths) {
    if (pagePath === selfPath) {
      continue;
    }

    referencedPagePaths.add(pagePath);
    const linkedPageId = pageIdByPath.get(pagePath);

    if (linkedPageId) {
      collectPageSubjectRefs(
        linkedPageId,
        sourceLabel,
        sitePageSubjects,
        workerIds,
        fundIds,
        sources,
      );
    }
  }
}

type SerializeContext = {
  oldLinks?: ReadonlyMap<string, string>;
  subject: SitePageSubject & { pageType: string };
  mediaAltById: ReadonlyMap<string, string>;
  sitePagePaths: ReadonlyMap<string, string>;
  pageIdByPath: ReadonlyMap<string, string>;
  sitePageSubjects?: ReadonlyMap<string, SitePageSubject>;
  ownHosts: ReadonlySet<string>;
  selfPath: string;
  mediaIds: Set<string>;
  workerIds: Set<string>;
  fundIds: Set<string>;
  referencedPagePaths: Set<string>;
  sources: MutableSourceMaps;
};

function currentLink(ctx: SerializeContext, href: string | null) {
  return href ? (ctx.oldLinks?.get(href) ?? href) : null;
}

const ALLOWED_LEXICAL_NODE_TYPES = new Set([
  "root",
  "paragraph",
  "heading",
  "list",
  "listitem",
  "quote",
  "text",
  "linebreak",
  "tab",
  "link",
  "autolink",
  "horizontalrule",
  "video",
  "upload",
  "relationship",
]);

function sanitizeLexicalNode(
  node: JsonBodyValue,
  ctx: SerializeContext,
  sourceLabel: string,
): JsonBodyObject[] {
  if (!isJsonBodyRecord(node)) {
    return [];
  }

  const type = isString(node.type) ? node.type : "";

  if (!ALLOWED_LEXICAL_NODE_TYPES.has(type)) {
    return [];
  }

  if (type === "video") {
    return [node];
  }

  if (type === "text") {
    return [
      {
        type: "text",
        text: isString(node.text) ? node.text : "",
        format: isNumber(node.format) ? node.format : 0,
        version: 1,
      },
    ];
  }

  if (type === "linebreak" || type === "tab" || type === "horizontalrule") {
    return [{ type, version: 1 }];
  }

  if (type === "upload" || type === "relationship") {
    if (node.relationTo !== "media") {
      return [];
    }

    const mediaId = normalizeUuid(node.value);

    if (!mediaId) {
      return [];
    }

    ctx.mediaIds.add(mediaId);

    return [
      {
        type: "upload",
        relationTo: "media",
        mediaId,
        alt: ctx.mediaAltById.get(mediaId) ?? "",
        version: 1,
      },
    ];
  }

  const rawChildren = isJsonBodyArray(node.children) ? node.children : [];
  const children: JsonBodyObject[] = [];

  for (const child of rawChildren) {
    children.push(...sanitizeLexicalNode(child, ctx, sourceLabel));
  }

  if (type === "link" || type === "autolink") {
    const fields: JsonBodyObject = isJsonBodyRecord(node.fields)
      ? node.fields
      : {};

    let resolvedUrl: string | null = null;
    let linkedPageId: string | null = null;

    if (fields.linkType === "internal") {
      const doc = isJsonBodyRecord(fields.doc) ? fields.doc : null;

      if (doc?.relationTo === "pages") {
        const pageId = normalizeUuid(doc.value);

        if (!pageId) {
          throw new Error(`${sourceLabel} links to a page that is not live.`);
        }

        resolvedUrl = ctx.sitePagePaths.get(pageId) ?? null;

        if (!resolvedUrl) {
          throw new Error(`${sourceLabel} links to a page that is not live.`);
        }

        linkedPageId = pageId;
      }
    } else {
      resolvedUrl = currentLink(
        ctx,
        sanitizePublicCmsHref(fields.url ?? node.url),
      );
    }

    if (!resolvedUrl) {
      return children;
    }

    if (linkedPageId) {
      collectPageSubjectRefs(
        linkedPageId,
        sourceLabel,
        ctx.sitePageSubjects,
        ctx.workerIds,
        ctx.fundIds,
        ctx.sources,
      );
    }

    collectAddressRefs(
      resolvedUrl,
      sourceLabel,
      ctx.ownHosts,
      ctx.pageIdByPath,
      ctx.sitePageSubjects,
      ctx.workerIds,
      ctx.fundIds,
      ctx.referencedPagePaths,
      ctx.sources,
      ctx.selfPath,
    );

    return [
      {
        type: "link",
        fields: {
          linkType: "custom",
          url: resolvedUrl,
          newTab: fields.newTab === true,
        },
        children,
        version: 1,
      },
    ];
  }

  const base: SanitizedLexicalContainer = { type, children, version: 1 };

  if (type === "heading" && isString(node.tag)) {
    base.tag = node.tag;
  }

  if (type === "list") {
    if (isString(node.listType)) {
      base.listType = node.listType;
    }

    if (isString(node.tag)) {
      base.tag = node.tag;
    }

    if (isNumber(node.start)) {
      base.start = node.start;
    }
  }

  if (type === "listitem" && isNumber(node.value)) {
    base.value = node.value;
  }

  if (type === "listitem" && isBoolean(node.checked)) {
    base.checked = node.checked;
  }

  if (isString(node.format) || isNumber(node.format)) {
    base.format = node.format;
  }

  return [base];
}

function sanitizeRichText(
  value: JsonBodyValue,
  ctx: SerializeContext,
  sourceLabel: string,
): JsonBodyObject | null {
  if (!isJsonBodyRecord(value)) {
    return null;
  }

  const cleanRoots = sanitizeLexicalNode(value.root, ctx, sourceLabel);
  const cleanRoot = cleanRoots[0] ?? null;

  if (!cleanRoot) {
    return null;
  }

  return { root: cleanRoot };
}

function requireOpenableButton(
  href: string | null,
  typed: string,
  blockName: string,
): string {
  if (href !== null && readPublicLinkAddress(href) !== null) {
    return href;
  }

  const address = typed.trim();

  const problem = address
    ? `has a button link visitors cannot open: ${address}`
    : "has no button link";

  throw new Error(
    `${blockName} ${problem}. Write a page address such as /about-us, or a full https:// address.`,
  );
}

function serializeBlock(
  block: JsonBodyValue,
  ctx: SerializeContext,
  index: number,
): JsonBodyObject {
  if (!isJsonBodyRecord(block)) {
    throw new Error(unsupportedSection(""));
  }

  if (block.blockType === "form") {
    throw new Error(FORM_PUBLICATION_REFUSAL);
  }

  const problem =
    sectionProblem(block, index) ?? repeaterPublishProblem(block, index);

  if (problem) {
    throw new Error(problem);
  }

  const blockType = isString(block.blockType) ? block.blockType : "";

  function missing(field: string, repair: string): never {
    throw new Error(
      `Section ${index + 1} > ${field} — ${repair} or remove this section.`,
    );
  }

  switch (blockType) {
    case "hero": {
      const headline =
        optionalText(block.headline) ??
        missing("Hero > Headline", "Write a headline");

      const bgId = normalizeUuid(block.backgroundImage);

      if (bgId) {
        ctx.mediaIds.add(bgId);
      }

      const primaryCtaLabel = optionalText(block.primaryCtaLabel);

      const blockName = `Hero block "${headline}"`;

      const ctaHref = currentLink(
        ctx,
        resolvePublicCmsCtaHref({
          ...ctx.subject,
          label: primaryCtaLabel,
          rawHref: block.primaryCtaHref,
        }),
      );

      collectAddressRefs(
        ctaHref,
        blockName,
        ctx.ownHosts,
        ctx.pageIdByPath,
        ctx.sitePageSubjects,
        ctx.workerIds,
        ctx.fundIds,
        ctx.referencedPagePaths,
        ctx.sources,
        ctx.selfPath,
      );

      const typedHref = optionalText(block.primaryCtaHref);

      if (typedHref?.trim()) {
        requireOpenableButton(ctaHref, typedHref, blockName);
      }

      return {
        blockType: "hero",
        eyebrow: optionalText(block.eyebrow),
        headline,
        subheading: optionalText(block.subheading),
        backgroundImageId: bgId,
        backgroundImageAlt: bgId ? (ctx.mediaAltById.get(bgId) ?? "") : null,
        primaryCtaLabel,
        primaryCtaHref: ctaHref,
      };
    }

    case "rich-text": {
      const heading = optionalText(block.heading);

      const label = heading
        ? `Rich-text block "${heading}"`
        : "Rich-text block";

      requireTextWithinBudget(block.body, `The text in section ${index + 1}`);

      const body =
        sanitizeRichText(block.body, ctx, label) ??
        missing("Rich Text > Body", "Add content");

      return {
        blockType: "rich-text",
        heading,
        body,
      };
    }

    case "gallery": {
      if (!isJsonBodyArray(block.images) || !block.images.length) {
        throw new Error("Choose at least one picture for the gallery.");
      }

      const images = block.images.map((row) => {
        const mediaId = isJsonBodyRecord(row) ? normalizeUuid(row.media) : null;

        if (!mediaId) {
          throw new Error("Choose each gallery picture from your media.");
        }

        ctx.mediaIds.add(mediaId);

        return { mediaId, mediaAlt: ctx.mediaAltById.get(mediaId) ?? "" };
      });

      return { blockType: "gallery", images };
    }

    case "media-feature": {
      const mediaId =
        normalizeUuid(block.media) ??
        missing("Media Feature > Media", "Choose an image");

      ctx.mediaIds.add(mediaId);

      return {
        blockType: "media-feature",
        title: optionalText(block.title),
        body: optionalText(block.body),
        mediaId,
        mediaAlt: ctx.mediaAltById.get(mediaId) ?? "",
        mediaCaption: optionalText(block.mediaCaption),
      };
    }

    case "call-to-action": {
      const headline =
        optionalText(block.headline) ??
        missing("Call To Action > Headline", "Write a headline");

      const buttonLabel =
        optionalText(block.buttonLabel) ??
        missing("Call To Action > Button text", "Add button text");

      const typedHref =
        optionalText(block.buttonHref) ??
        missing("Call To Action > Button link", "Add a button link");

      const shownName = buttonLabel.trim() || headline.trim();

      const blockName = shownName
        ? `Call-to-action block "${shownName}"`
        : "Call-to-action block";

      if (!headline.trim()) {
        throw new Error(
          `${blockName} has a headline of only spaces. ${WRITE_VISIBLE_TEXT}`,
        );
      }

      if (!buttonLabel.trim()) {
        throw new Error(
          `${blockName} has button text of only spaces. ${WRITE_VISIBLE_TEXT}`,
        );
      }

      const resolvedHref = currentLink(
        ctx,
        resolvePublicCmsCtaHref({
          ...ctx.subject,
          label: buttonLabel,
          rawHref: block.buttonHref,
        }),
      );

      collectAddressRefs(
        resolvedHref,
        blockName,
        ctx.ownHosts,
        ctx.pageIdByPath,
        ctx.sitePageSubjects,
        ctx.workerIds,
        ctx.fundIds,
        ctx.referencedPagePaths,
        ctx.sources,
        ctx.selfPath,
      );

      const buttonHref = requireOpenableButton(
        resolvedHref,
        typedHref,
        blockName,
      );

      return {
        blockType: "call-to-action",
        headline,
        copy: optionalText(block.copy),
        buttonLabel,
        buttonHref,
        openInNewTab: block.openInNewTab === true,
      };
    }

    case "cards": {
      const cards = projectCards(block, ctx.subject);

      const items = cards.items.map((item) => {
        const buttonHref = currentLink(ctx, item.buttonHref);

        collectAddressRefs(
          buttonHref,
          `Card "${item.title}"`,
          ctx.ownHosts,
          ctx.pageIdByPath,
          ctx.sitePageSubjects,
          ctx.workerIds,
          ctx.fundIds,
          ctx.referencedPagePaths,
          ctx.sources,
          ctx.selfPath,
        );

        return { ...item, buttonHref };
      });

      return { ...cards, items };
    }

    case "faq": {
      const rawItems = isJsonBodyArray(block.items) ? block.items : [];

      const items = rawItems.flatMap((item) => {
        if (!isJsonBodyRecord(item)) {
          return [];
        }

        const question = optionalText(item.question);
        const answer = optionalText(item.answer);

        return question && answer ? [{ question, answer }] : [];
      });

      return {
        schemaVersion: 1,
        blockType: "faq",
        heading: optionalText(block.heading),
        items,
      };
    }

    case "impact-stats": {
      const rawItems = isJsonBodyArray(block.items) ? block.items : [];

      const items = rawItems.flatMap((item) => {
        if (!isJsonBodyRecord(item)) {
          return [];
        }

        const label = optionalText(item.label);
        const value = optionalText(item.value);

        return label && value
          ? [{ label, value, description: optionalText(item.description) }]
          : [];
      });

      return {
        schemaVersion: 1,
        blockType: "impact-stats",
        heading: optionalText(block.heading),
        items,
      };
    }

    case "testimonial": {
      const quote =
        optionalText(block.quote) ??
        missing("Testimonial > Quote", "Write a quote");

      const attribution =
        optionalText(block.attribution) ??
        missing("Testimonial > Attribution", "Name the person quoted");

      return {
        blockType: "testimonial",
        quote,
        attribution,
        role: optionalText(block.role),
      };
    }

    default: {
      throw new Error(unsupportedSection(blockType));
    }
  }
}

const ADDRESS_FIELDS: ReadonlySet<string> = new Set([
  "primaryCtaHref",
  "buttonHref",
  "href",
  "url",
]);

export function readLinkAddresses(value: JsonBodyValue, field = ""): string[] {
  const pending = [{ value, field }];
  const addresses: string[] = [];

  while (pending.length > 0) {
    const entry = pending.pop();

    if (isString(entry?.value)) {
      if (ADDRESS_FIELDS.has(entry.field)) {
        addresses.push(entry.value);
      }
    } else if (isJsonBodyArray(entry?.value)) {
      for (const item of entry.value) {
        pending.push({ value: item, field: "" });
      }
    } else if (isJsonBodyRecord(entry?.value)) {
      for (const [key, item] of Object.entries(entry.value)) {
        pending.push({ value: item, field: key });
      }
    }
  }

  return addresses.reverse();
}

export type SerializedPagePublish = {
  slug: string;
  path: string;
  subjectKind: PageFamily;
  ministryAssignmentId: string | null;
  fundId: string | null;
  body: JsonBodyObject & { content: JsonBodyObject | null };
  mediaAssetIds: string[];
  referencedWorkerIds: string[];
  referencedFundIds: string[];
  referencedPagePaths: string[];
  referenceSources: ReferenceSourceMap;
};

export type SerializedNavigationPublish = {
  body: JsonBodyObject;
  referencedWorkerIds: string[];
  referencedFundIds: string[];
  referencedPagePaths: string[];
  referenceSources: ReferenceSourceMap;
};

export function serializePageForPublish(
  doc: JsonBodyObject,
  options: {
    parentPath?: string;
    oldLinks?: ReadonlyMap<string, string>;
    mediaAltById: ReadonlyMap<string, string>;
    sitePagePaths: ReadonlyMap<string, string>;
    sitePageSubjects?: ReadonlyMap<string, SitePageSubject>;
    ownHosts?: ReadonlySet<string>;
  },
): SerializedPagePublish {
  const [problem] = pageProseRefusals(doc);

  if (problem) {
    const location =
      problem.path === "content"
        ? "Body text"
        : `Section ${Number(problem.path.split(".")[1]) + 1} > Rich Text > Body`;

    throw new Error(`${location} — ${problem.message}`);
  }

  const path = normalizeSitePagePath(doc.slug, options.parentPath);
  const slug = path.slice(1) || "home";
  const title = optionalText(doc.title);

  if (!title) {
    throw new Error("Page title is required.");
  }

  const family = doc.family === undefined ? "standard" : doc.family;

  if (!isPageFamily(family)) {
    throw new Error("Unknown page kind.");
  }

  if (family === "article") {
    const [issue] = articleRefusals(doc, true);

    if (issue) {
      throw new Error(issue.message);
    }
  }

  const ministryAssignmentId =
    family === "missionary" ? normalizeUuid(doc.missionaryId) : null;

  const fundId = family === "project" ? normalizeUuid(doc.fundId) : null;

  if (family === "missionary" && !ministryAssignmentId) {
    throw new Error("Missionary page requires a valid missionaryId.");
  }

  if (family === "project" && !fundId) {
    throw new Error("Project page requires a valid fundId.");
  }

  const sources: MutableSourceMaps = {
    workers: new Map<string, Set<string>>(),
    funds: new Map<string, Set<string>>(),
  };

  if (ministryAssignmentId) {
    addSource(sources.workers, ministryAssignmentId, "Page subject");
  }

  if (fundId) {
    addSource(sources.funds, fundId, "Page subject");
  }

  const ctx: SerializeContext = {
    oldLinks: options.oldLinks,
    subject: {
      pageType: family === "missionary" ? "missionary_giving" : family,
      missionaryId: ministryAssignmentId,
      fundId,
    },
    mediaAltById: options.mediaAltById,
    sitePagePaths: options.sitePagePaths,
    pageIdByPath: invertPagePaths(options.sitePagePaths),
    sitePageSubjects: options.sitePageSubjects,
    ownHosts: normalizeOwnHosts(options.ownHosts),
    selfPath: path,
    mediaIds: new Set<string>(),
    workerIds: new Set<string>(),
    fundIds: new Set<string>(),
    referencedPagePaths: new Set<string>(),
    sources,
  };

  const rawLayout = isJsonBodyArray(doc.layout) ? doc.layout : [];
  requireSectionsWithinBudget(rawLayout.length);

  const sections = rawLayout.map((value, index) => ({
    block: serializeBlock(value, ctx, index),
    index,
  }));

  const blocks = sections.map(({ block }) => block);

  const legacyContentFallback = doc.legacyContentFallback === true;

  const showsContent = blocks.length === 0 && legacyContentFallback;

  if (showsContent) {
    requireTextWithinBudget(doc.content, "The body text");
  }

  const content = showsContent
    ? sanitizeRichText(doc.content, ctx, "Page content")
    : null;

  const body = {
    schemaVersion: 1,
    family,
    title,
    ...(family === "article" && { articleDate: doc.articleDate }),
    slug,
    path,
    summary: optionalText(doc.summary),
    seoDescription: optionalText(doc.seoDescription),
    missionaryId: ministryAssignmentId,
    fundId,
    blocks,
    content,
    legacyContentFallback,
  };

  requirePicturesWithinBudget(ctx.mediaIds.size);
  requirePageWithinBudget(body, sections);

  return {
    slug,
    path,
    subjectKind: family,
    ministryAssignmentId,
    fundId,
    body,
    mediaAssetIds: [...ctx.mediaIds].sort(),
    referencedWorkerIds: [...ctx.workerIds].sort(),
    referencedFundIds: [...ctx.fundIds].sort(),
    referencedPagePaths: [...ctx.referencedPagePaths].sort(),
    referenceSources: freezeSourceMaps(sources),
  };
}

type PublishedMenuLink = {
  label: string;
  href: string;
  openInNewTab: boolean;
  pageId?: string;
  prominent?: true;
};

type PublishedMenuItem =
  | PublishedMenuLink
  | { label: string; items: PublishedMenuLink[] };

export function serializeNavigationForPublish(
  doc: JsonBodyObject,
  sitePagePaths: ReadonlyMap<string, string>,
  sitePageSubjects?: ReadonlyMap<string, SitePageSubject>,
  ownHosts?: ReadonlySet<string>,
  siteHosts: ReadonlySet<string> = ownHosts ?? new Set(),
  oldLinks: ReadonlyMap<string, string> = new Map(),
  use: "publish" | "preview" = "publish",
): SerializedNavigationPublish {
  const label = optionalText(doc.label);

  if (!label) {
    throw new Error("Navigation label is required.");
  }

  const normalizedOwnHosts = normalizeOwnHosts(ownHosts);
  const pageIdByPath = invertPagePaths(sitePagePaths);
  const workerIds = new Set<string>();
  const fundIds = new Set<string>();
  const referencedPagePaths = new Set<string>();

  const sources: MutableSourceMaps = {
    workers: new Map<string, Set<string>>(),
    funds: new Map<string, Set<string>>(),
  };

  const checked = checkMenu(
    doc.purpose,
    doc.items,
    isString(doc.id) || doc.purpose === undefined ? MAX_MENU_ITEMS : 0,
    isString(doc.id) ? doc.items : undefined,
  );

  const problem = checked.problems.find(
    ({ message }) => use === "publish" || message !== PAGE_DELETED,
  );

  if (problem) {
    throw new Error(
      problem.path === "items"
        ? problem.message
        : `${problem.label.replace(/ > Label$/, "")}: ${problem.message}`,
    );
  }

  const seen = new Set<string>();

  function serializeLink(item: DraftLink): PublishedMenuLink[] {
    const sourceLabel = `Navigation item "${item.label}"`;
    const moved = item.href ? oldLinks.get(item.href) : undefined;

    const href = item.page
      ? sitePagePaths.get(item.page)
      : (moved ?? item.href);

    if (!href) {
      if (use === "preview") {
        return [];
      }

      throw new Error(
        `${item.position}: ${sourceLabel} links to a page that is not live.`,
      );
    }

    const address = readPublicLinkAddress(href);

    if (use === "publish" && !item.prominent && address) {
      if (seen.has(address)) {
        throw new Error(
          `${sourceLabel} repeats a destination. Remove one link.`,
        );
      }

      seen.add(address);
    }

    const path = readLinkedPageAddress(href, siteHosts);
    const pageId = item.page ?? (path ? pageIdByPath.get(path) : undefined);

    if (pageId) {
      collectPageSubjectRefs(
        pageId,
        sourceLabel,
        sitePageSubjects,
        workerIds,
        fundIds,
        sources,
      );
    }

    collectAddressRefs(
      href,
      sourceLabel,
      normalizedOwnHosts,
      pageIdByPath,
      sitePageSubjects,
      workerIds,
      fundIds,
      referencedPagePaths,
      sources,
    );

    const link: PublishedMenuLink = {
      label: item.label,
      href,
      openInNewTab: item.openInNewTab,
    };

    if (pageId && (item.page || moved || path !== "/")) {
      link.pageId = pageId;
    }

    if (item.prominent) {
      link.prominent = true;
    }

    return [link];
  }

  const items = checked.items.flatMap<PublishedMenuItem>((item) =>
    "items" in item
      ? [{ label: item.label, items: item.items.flatMap(serializeLink) }]
      : serializeLink(item),
  );

  return {
    body: {
      schemaVersion: 2,
      purpose: checked.purpose,
      label,
      items,
    },
    referencedWorkerIds: [...workerIds].sort(),
    referencedFundIds: [...fundIds].sort(),
    referencedPagePaths: [...referencedPagePaths].sort(),
    referenceSources: freezeSourceMaps(sources),
  };
}

function canonicalize(value: JsonBodyValue): CanonicalJsonValue {
  if (isJsonBodyArray(value)) {
    return value.map(canonicalize);
  }

  if (isJsonBodyRecord(value)) {
    const out: { [key: string]: CanonicalJsonValue } = {};

    for (const key of Object.keys(value).sort()) {
      const next = value[key];

      if (next !== undefined) {
        out[key] = canonicalize(next);
      }
    }

    return out;
  }

  return value ?? null;
}

export function computePublishDigest(input: {
  pageSlug: string | null;
  pageBody: JsonBodyObject | null;
  navigationBody: JsonBodyObject | null;
  locale: string;
  reach: "listed" | "link_only";
}): string {
  const canonical = JSON.stringify(canonicalize(input));

  return createHash("sha256").update(canonical).digest("hex");
}
