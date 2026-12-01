import { createHash } from "node:crypto";

import { sanitizePublicCmsHref } from "@asym/lib/cms/public-page";

import { isSafeExternalHref } from "./tenancy/navigation-rules";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const RESERVED_PUBLISH_SLUGS = new Set([
  "_next",
  "admin",
  "api",
  "auth",
  "checkout",
  "cookies",
  "donor-dashboard",
  "forgot-password",
  "help",
  "invite",
  "lang",
  "login",
  "maplibre",
  "missionary",
  "no-access",
  "privacy",
  "register",
  "sign",
  "terms",
  "web-studio",
]);

function normalizeUuid(value: unknown): string | null {
  if (typeof value === "string" && UUID_RE.test(value)) {
    return value.toLowerCase();
  }
  if (value && typeof value === "object") {
    const id = (value as { id?: unknown }).id;
    if (typeof id === "string" && UUID_RE.test(id)) {
      return id.toLowerCase();
    }
  }
  return null;
}

function optionalText(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function normalizeSitePagePath(rawSlug: unknown): string {
  if (typeof rawSlug !== "string") {
    throw new Error("Page slug is required.");
  }
  if (rawSlug !== rawSlug.trim() || rawSlug.length === 0) {
    throw new Error("Page slug must be normalized.");
  }
  if (!SAFE_SLUG_RE.test(rawSlug)) {
    throw new Error("Page slug contains unsupported characters.");
  }
  if (rawSlug === "home") {
    return "/";
  }
  if (RESERVED_PUBLISH_SLUGS.has(rawSlug)) {
    throw new Error(`Page slug "${rawSlug}" is reserved.`);
  }
  return `/${rawSlug}`;
}

function collectQueryRefs(
  href: string | null,
  workerIds: Set<string>,
  fundIds: Set<string>,
) {
  if (!href) return;
  let parsed: URL;
  try {
    parsed = new URL(href, "https://site.local");
  } catch {
    return;
  }
  for (const key of ["missionary_id", "missionaryId"]) {
    for (const val of parsed.searchParams.getAll(key)) {
      const id = normalizeUuid(val);
      if (id) workerIds.add(id);
    }
  }
  for (const key of ["fund_id", "fundId"]) {
    for (const val of parsed.searchParams.getAll(key)) {
      const id = normalizeUuid(val);
      if (id) fundIds.add(id);
    }
  }
}

type SerializeContext = {
  mediaAltById: ReadonlyMap<string, string>;
  sitePagePaths: ReadonlyMap<string, string>;
  mediaIds: Set<string>;
  workerIds: Set<string>;
  fundIds: Set<string>;
};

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
  "upload",
  "relationship",
]);

function sanitizeLexicalNode(
  node: unknown,
  ctx: SerializeContext,
): Record<string, unknown> | null {
  if (!node || typeof node !== "object" || Array.isArray(node)) return null;
  const raw = node as Record<string, unknown>;
  const type = typeof raw.type === "string" ? raw.type : "";
  if (!ALLOWED_LEXICAL_NODE_TYPES.has(type)) return null;

  if (type === "text") {
    return {
      type: "text",
      text: typeof raw.text === "string" ? raw.text : "",
      format: typeof raw.format === "number" ? raw.format : 0,
      version: 1,
    };
  }

  if (type === "linebreak" || type === "tab" || type === "horizontalrule") {
    return { type, version: 1 };
  }

  if (type === "upload" || type === "relationship") {
    if (raw.relationTo !== "media") return null;
    const mediaId = normalizeUuid(raw.value);
    if (!mediaId) return null;
    ctx.mediaIds.add(mediaId);
    return {
      type: "upload",
      relationTo: "media",
      mediaId,
      alt: ctx.mediaAltById.get(mediaId) ?? "",
      version: 1,
    };
  }

  const rawChildren = Array.isArray(raw.children) ? raw.children : [];
  const children = rawChildren
    .map((child) => sanitizeLexicalNode(child, ctx))
    .filter((child): child is Record<string, unknown> => child !== null);

  if (type === "link" || type === "autolink") {
    const fields =
      raw.fields && typeof raw.fields === "object"
        ? (raw.fields as Record<string, unknown>)
        : {};
    let resolvedUrl: string | null = null;
    if (fields.linkType === "internal") {
      const doc =
        fields.doc && typeof fields.doc === "object"
          ? (fields.doc as Record<string, unknown>)
          : null;
      if (doc?.relationTo === "pages") {
        const pageId = normalizeUuid(doc.value);
        if (pageId) {
          resolvedUrl = ctx.sitePagePaths.get(pageId) ?? null;
        }
      }
    } else {
      resolvedUrl = sanitizePublicCmsHref(fields.url ?? raw.url);
    }
    if (!resolvedUrl) {
      return children.length > 0
        ? { type: "paragraph", children, version: 1 }
        : null;
    }
    collectQueryRefs(resolvedUrl, ctx.workerIds, ctx.fundIds);
    return {
      type: "link",
      fields: {
        linkType: "custom",
        url: resolvedUrl,
        newTab: fields.newTab === true,
      },
      children,
      version: 1,
    };
  }

  const base: Record<string, unknown> = { type, children, version: 1 };
  if (type === "heading" && typeof raw.tag === "string") {
    base.tag = raw.tag;
  }
  if (type === "list") {
    if (typeof raw.listType === "string") base.listType = raw.listType;
    if (typeof raw.tag === "string") base.tag = raw.tag;
    if (typeof raw.start === "number") base.start = raw.start;
  }
  if (type === "listitem" && typeof raw.value === "number") {
    base.value = raw.value;
  }
  if (typeof raw.format === "string" || typeof raw.format === "number") {
    base.format = raw.format;
  }
  return base;
}

function sanitizeRichText(
  value: unknown,
  ctx: SerializeContext,
): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const root = (value as { root?: unknown }).root;
  const cleanRoot = sanitizeLexicalNode(root, ctx);
  if (!cleanRoot) return null;
  return { root: cleanRoot };
}

function serializeBlock(
  block: unknown,
  ctx: SerializeContext,
): Record<string, unknown> | null {
  if (!block || typeof block !== "object" || Array.isArray(block)) return null;
  const raw = block as Record<string, unknown>;
  const blockType = typeof raw.blockType === "string" ? raw.blockType : "";

  switch (blockType) {
    case "hero": {
      const headline = optionalText(raw.headline);
      if (!headline) return null;
      const bgId = normalizeUuid(raw.backgroundImage);
      if (bgId) ctx.mediaIds.add(bgId);
      const ctaHref = sanitizePublicCmsHref(raw.primaryCtaHref);
      collectQueryRefs(ctaHref, ctx.workerIds, ctx.fundIds);
      return {
        blockType: "hero",
        eyebrow: optionalText(raw.eyebrow),
        headline,
        subheading: optionalText(raw.subheading),
        backgroundImageId: bgId,
        backgroundImageAlt: bgId ? (ctx.mediaAltById.get(bgId) ?? "") : null,
        primaryCtaLabel: optionalText(raw.primaryCtaLabel),
        primaryCtaHref: ctaHref,
      };
    }
    case "rich-text": {
      const body = sanitizeRichText(raw.body, ctx);
      if (!body) return null;
      return {
        blockType: "rich-text",
        heading: optionalText(raw.heading),
        body,
      };
    }
    case "media-feature": {
      const mediaId = normalizeUuid(raw.media);
      if (!mediaId) return null;
      ctx.mediaIds.add(mediaId);
      return {
        blockType: "media-feature",
        title: optionalText(raw.title),
        body: optionalText(raw.body),
        mediaId,
        mediaAlt: ctx.mediaAltById.get(mediaId) ?? "",
        mediaCaption: optionalText(raw.mediaCaption),
      };
    }
    case "call-to-action": {
      const headline = optionalText(raw.headline);
      const buttonLabel = optionalText(raw.buttonLabel);
      const buttonHref = sanitizePublicCmsHref(raw.buttonHref);
      if (!headline || !buttonLabel || !buttonHref) return null;
      collectQueryRefs(buttonHref, ctx.workerIds, ctx.fundIds);
      return {
        blockType: "call-to-action",
        headline,
        copy: optionalText(raw.copy),
        buttonLabel,
        buttonHref,
        openInNewTab: raw.openInNewTab === true,
      };
    }
    case "faq": {
      const items = (Array.isArray(raw.items) ? raw.items : [])
        .map((item) => {
          if (!item || typeof item !== "object") return null;
          const row = item as Record<string, unknown>;
          const question = optionalText(row.question);
          const answer = optionalText(row.answer);
          return question && answer ? { question, answer } : null;
        })
        .filter((item): item is { question: string; answer: string } =>
          Boolean(item),
        );
      return {
        blockType: "faq",
        heading: optionalText(raw.heading),
        items,
      };
    }
    case "impact-stats": {
      const items = (Array.isArray(raw.items) ? raw.items : [])
        .map((item) => {
          if (!item || typeof item !== "object") return null;
          const row = item as Record<string, unknown>;
          const label = optionalText(row.label);
          const value = optionalText(row.value);
          return label && value
            ? { label, value, description: optionalText(row.description) }
            : null;
        })
        .filter(
          (
            item,
          ): item is {
            label: string;
            value: string;
            description: string | null;
          } => Boolean(item),
        );
      return {
        blockType: "impact-stats",
        heading: optionalText(raw.heading),
        items,
      };
    }
    case "testimonial": {
      const quote = optionalText(raw.quote);
      const attribution = optionalText(raw.attribution);
      if (!quote || !attribution) return null;
      return {
        blockType: "testimonial",
        quote,
        attribution,
        role: optionalText(raw.role),
      };
    }
    default:
      return null;
  }
}

export type SerializedPagePublish = {
  slug: string;
  path: string;
  subjectKind: "standard" | "missionary" | "project";
  ministryAssignmentId: string | null;
  fundId: string | null;
  body: Record<string, unknown>;
  mediaAssetIds: string[];
  referencedWorkerIds: string[];
  referencedFundIds: string[];
};

export function serializePageForPublish(
  doc: Record<string, unknown>,
  options: {
    mediaAltById: ReadonlyMap<string, string>;
    sitePagePaths: ReadonlyMap<string, string>;
  },
): SerializedPagePublish {
  const path = normalizeSitePagePath(doc.slug);
  const slug = String(doc.slug);
  const title = optionalText(doc.title);
  if (!title) {
    throw new Error("Page title is required.");
  }
  const family =
    doc.family === "missionary" || doc.family === "project"
      ? doc.family
      : "standard";
  const ministryAssignmentId =
    family === "missionary" ? normalizeUuid(doc.missionaryId) : null;
  const fundId = family === "project" ? normalizeUuid(doc.fundId) : null;
  if (family === "missionary" && !ministryAssignmentId) {
    throw new Error("Missionary page requires a valid missionaryId.");
  }
  if (family === "project" && !fundId) {
    throw new Error("Project page requires a valid fundId.");
  }

  const ctx: SerializeContext = {
    mediaAltById: options.mediaAltById,
    sitePagePaths: options.sitePagePaths,
    mediaIds: new Set<string>(),
    workerIds: new Set<string>(),
    fundIds: new Set<string>(),
  };

  const blocks = (Array.isArray(doc.layout) ? doc.layout : [])
    .map((block) => serializeBlock(block, ctx))
    .filter((block): block is Record<string, unknown> => block !== null);

  const legacyContentFallback = doc.legacyContentFallback === true;
  const content =
    blocks.length === 0 && legacyContentFallback
      ? sanitizeRichText(doc.content, ctx)
      : null;

  return {
    slug,
    path,
    subjectKind: family,
    ministryAssignmentId,
    fundId,
    body: {
      schemaVersion: 1,
      family,
      title,
      slug,
      path,
      summary: optionalText(doc.summary),
      seoDescription: optionalText(doc.seoDescription),
      missionaryId: ministryAssignmentId,
      fundId,
      blocks,
      content,
      legacyContentFallback,
    },
    mediaAssetIds: [...ctx.mediaIds].sort(),
    referencedWorkerIds: [...ctx.workerIds].sort(),
    referencedFundIds: [...ctx.fundIds].sort(),
  };
}

export function serializeNavigationForPublish(
  doc: Record<string, unknown>,
  sitePagePaths: ReadonlyMap<string, string>,
): Record<string, unknown> {
  const label = optionalText(doc.label);
  if (!label) {
    throw new Error("Navigation label is required.");
  }
  const rawItems = Array.isArray(doc.items) ? doc.items : [];
  const items = rawItems.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error("Invalid navigation item.");
    }
    const row = item as Record<string, unknown>;
    const itemLabel = optionalText(row.label);
    if (!itemLabel) {
      throw new Error("Navigation item label is required.");
    }
    const pageId = normalizeUuid(row.page);
    const rawHref = optionalText(row.href);
    if (Boolean(pageId) === Boolean(rawHref)) {
      throw new Error(
        "Each navigation item must reference either one page or one external URL.",
      );
    }
    let href: string;
    if (pageId) {
      const resolved = sitePagePaths.get(pageId);
      if (!resolved) {
        throw new Error(`Navigation references unknown page ${pageId}.`);
      }
      href = resolved;
    } else if (rawHref && isSafeExternalHref(rawHref)) {
      href = rawHref;
    } else {
      throw new Error("Navigation external href is invalid.");
    }
    return {
      label: itemLabel,
      href,
      openInNewTab: row.openInNewTab === true,
    };
  });
  return {
    label,
    items,
  };
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const next = (value as Record<string, unknown>)[key];
      if (next !== undefined) {
        out[key] = canonicalize(next);
      }
    }
    return out;
  }
  return value;
}

export function computePublishDigest(input: {
  pageSlug: string | null;
  pageBody: Record<string, unknown> | null;
  navigationBody: Record<string, unknown> | null;
  locale: string;
  reach: "listed" | "link_only";
}): string {
  const canonical = JSON.stringify(canonicalize(input));
  return createHash("sha256").update(canonical).digest("hex");
}
