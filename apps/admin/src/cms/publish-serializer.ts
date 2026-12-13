import { createHash } from "node:crypto";

import { sanitizePublicCmsHref } from "@asym/lib/cms/public-page";
import {
  normalizeCoreHost,
  readCoreLinkTargets,
} from "@asym/lib/payments/checkout-designations";

import { isSafeExternalHref } from "./tenancy/navigation-rules";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SAFE_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const RESERVED_PUBLISH_SLUGS = new Set([
  "_next",
  "admin",
  "api",
  "auth",
  "care",
  "checkout",
  "cookies",
  "donor-dashboard",
  "forgot-password",
  "funds",
  "help",
  "index",
  "invite",
  "lang",
  "login",
  "maplibre",
  "missionaries",
  "missionary",
  "no-access",
  "privacy",
  "projects",
  "register",
  "sign",
  "terms",
  "web-studio",
  "workers",
]);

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

function normalizeUuid(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();

    if (UUID_RE.test(trimmed)) {
      return trimmed.toLowerCase();
    }
  }

  if (value && typeof value === "object") {
    const id = (value as { id?: unknown }).id;

    if (typeof id === "string") {
      const trimmed = id.trim();

      if (UUID_RE.test(trimmed)) {
        return trimmed.toLowerCase();
      }
    }
  }

  return null;
}

function optionalText(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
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

type SerializeContext = {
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

function sanitizeLexicalNodes(
  nodes: unknown[],
  ctx: SerializeContext,
  sourceLabel: string,
): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];

  for (const child of nodes) {
    out.push(...sanitizeLexicalNode(child, ctx, sourceLabel));
  }

  return out;
}

function sanitizeLexicalNode(
  node: unknown,
  ctx: SerializeContext,
  sourceLabel: string,
): Array<Record<string, unknown>> {
  if (!node || typeof node !== "object" || Array.isArray(node)) {
    return [];
  }

  const raw = node as Record<string, unknown>;
  const type = typeof raw.type === "string" ? raw.type : "";

  if (!ALLOWED_LEXICAL_NODE_TYPES.has(type)) {
    return [];
  }

  if (type === "text") {
    return [
      {
        type: "text",
        text: typeof raw.text === "string" ? raw.text : "",
        format: typeof raw.format === "number" ? raw.format : 0,
        version: 1,
      },
    ];
  }

  if (type === "linebreak" || type === "tab" || type === "horizontalrule") {
    return [{ type, version: 1 }];
  }

  if (type === "upload" || type === "relationship") {
    if (raw.relationTo !== "media") {
      return [];
    }

    const mediaId = normalizeUuid(raw.value);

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

  const rawChildren = Array.isArray(raw.children) ? raw.children : [];
  const children = sanitizeLexicalNodes(rawChildren, ctx, sourceLabel);

  if (type === "link" || type === "autolink") {
    const fields =
      raw.fields && typeof raw.fields === "object"
        ? (raw.fields as Record<string, unknown>)
        : {};

    let resolvedUrl: string | null = null;
    let linkedPageId: string | null = null;

    if (fields.linkType === "internal") {
      const doc =
        fields.doc && typeof fields.doc === "object"
          ? (fields.doc as Record<string, unknown>)
          : null;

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
      resolvedUrl = sanitizePublicCmsHref(fields.url ?? raw.url);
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

  const base: Record<string, unknown> = { type, children, version: 1 };

  if (type === "heading" && typeof raw.tag === "string") {
    base.tag = raw.tag;
  }

  if (type === "list") {
    if (typeof raw.listType === "string") {
      base.listType = raw.listType;
    }

    if (typeof raw.tag === "string") {
      base.tag = raw.tag;
    }

    if (typeof raw.start === "number") {
      base.start = raw.start;
    }
  }

  if (type === "listitem" && typeof raw.value === "number") {
    base.value = raw.value;
  }

  if (type === "listitem" && typeof raw.checked === "boolean") {
    base.checked = raw.checked;
  }

  if (typeof raw.format === "string" || typeof raw.format === "number") {
    base.format = raw.format;
  }

  return [base];
}

function sanitizeRichText(
  value: unknown,
  ctx: SerializeContext,
  sourceLabel: string,
): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }

  const root = (value as { root?: unknown }).root;
  const cleanRoots = sanitizeLexicalNode(root, ctx, sourceLabel);
  const cleanRoot = cleanRoots[0] ?? null;

  if (!cleanRoot) {
    return null;
  }

  return { root: cleanRoot };
}

function serializeBlock(
  block: unknown,
  ctx: SerializeContext,
): Record<string, unknown> | null {
  if (!block || typeof block !== "object" || Array.isArray(block)) {
    return null;
  }

  const raw = block as Record<string, unknown>;
  const blockType = typeof raw.blockType === "string" ? raw.blockType : "";

  switch (blockType) {
    case "hero": {
      const headline = optionalText(raw.headline);

      if (!headline) {
        return null;
      }

      const bgId = normalizeUuid(raw.backgroundImage);

      if (bgId) {
        ctx.mediaIds.add(bgId);
      }

      const ctaHref = sanitizePublicCmsHref(raw.primaryCtaHref);
      collectAddressRefs(
        ctaHref,
        `Hero block "${headline}"`,
        ctx.ownHosts,
        ctx.pageIdByPath,
        ctx.sitePageSubjects,
        ctx.workerIds,
        ctx.fundIds,
        ctx.referencedPagePaths,
        ctx.sources,
        ctx.selfPath,
      );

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
      const heading = optionalText(raw.heading);

      const label = heading
        ? `Rich-text block "${heading}"`
        : "Rich-text block";

      const body = sanitizeRichText(raw.body, ctx, label);

      if (!body) {
        return null;
      }

      return {
        blockType: "rich-text",
        heading,
        body,
      };
    }

    case "media-feature": {
      const mediaId = normalizeUuid(raw.media);

      if (!mediaId) {
        return null;
      }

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

      if (!headline || !buttonLabel || !buttonHref) {
        return null;
      }

      collectAddressRefs(
        buttonHref,
        `Call-to-action block "${buttonLabel}"`,
        ctx.ownHosts,
        ctx.pageIdByPath,
        ctx.sitePageSubjects,
        ctx.workerIds,
        ctx.fundIds,
        ctx.referencedPagePaths,
        ctx.sources,
        ctx.selfPath,
      );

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
          if (!item || typeof item !== "object") {
            return null;
          }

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
          if (!item || typeof item !== "object") {
            return null;
          }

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

      if (!quote || !attribution) {
        return null;
      }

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
  referencedPagePaths: string[];
  referenceSources: ReferenceSourceMap;
};

export type SerializedNavigationPublish = {
  body: Record<string, unknown>;
  referencedWorkerIds: string[];
  referencedFundIds: string[];
  referencedPagePaths: string[];
  referenceSources: ReferenceSourceMap;
};

export function serializePageForPublish(
  doc: Record<string, unknown>,
  options: {
    mediaAltById: ReadonlyMap<string, string>;
    sitePagePaths: ReadonlyMap<string, string>;
    sitePageSubjects?: ReadonlyMap<string, SitePageSubject>;
    ownHosts?: ReadonlySet<string>;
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

  const blocks = (Array.isArray(doc.layout) ? doc.layout : [])
    .map((block) => serializeBlock(block, ctx))
    .filter((block): block is Record<string, unknown> => block !== null);

  const legacyContentFallback = doc.legacyContentFallback === true;

  const content =
    blocks.length === 0 && legacyContentFallback
      ? sanitizeRichText(doc.content, ctx, "Page content")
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
    referencedPagePaths: [...ctx.referencedPagePaths].sort(),
    referenceSources: freezeSourceMaps(sources),
  };
}

export function serializeNavigationForPublish(
  doc: Record<string, unknown>,
  sitePagePaths: ReadonlyMap<string, string>,
  sitePageSubjects?: ReadonlyMap<string, SitePageSubject>,
  ownHosts?: ReadonlySet<string>,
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

    const sourceLabel = `Navigation item "${itemLabel}"`;
    let href: string;

    if (pageId) {
      const resolved = sitePagePaths.get(pageId);

      if (!resolved) {
        throw new Error(`${sourceLabel} links to a page that is not live.`);
      }

      href = resolved;
      collectPageSubjectRefs(
        pageId,
        sourceLabel,
        sitePageSubjects,
        workerIds,
        fundIds,
        sources,
      );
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
    } else if (rawHref && isSafeExternalHref(rawHref)) {
      href = rawHref;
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
    body: {
      label,
      items,
    },
    referencedWorkerIds: [...workerIds].sort(),
    referencedFundIds: [...fundIds].sort(),
    referencedPagePaths: [...referencedPagePaths].sort(),
    referenceSources: freezeSourceMaps(sources),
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
