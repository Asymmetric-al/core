import { ClipboardList, FileText, ImageIcon, LayoutList } from "lucide-react";

import { isString } from "../../../../lib/value-guards";
import { resolvePageAddress } from "../../../cms/page-address";
import { WEB_STUDIO_COLLECTION_PREFERENCE_MAP } from "../preferences/keys";

import type { JsonBodyObject } from "../../../../lib/value-guards";

export type WebStudioCollectionSlug =
  | "forms"
  | "media"
  | "navigation"
  | "pages";

export const WEB_STUDIO_COLLECTION_SLUGS: readonly WebStudioCollectionSlug[] = [
  "forms",
  "media",
  "navigation",
  "pages",
];

export function isWebStudioCollectionSlug(
  slug: string,
): slug is WebStudioCollectionSlug {
  return (
    slug === "forms" ||
    slug === "media" ||
    slug === "navigation" ||
    slug === "pages"
  );
}

export type WebStudioCollectionConfig = {
  createLabel: string;
  createHref?: string;
  description: string;
  hasDrafts: boolean;
  hasVersions: boolean;
  listPath: string;
  previewMode: "none" | "private" | "public-link";
  previewPathForData?: (data: JsonBodyObject | undefined) => string | null;
  preferences: (typeof WEB_STUDIO_COLLECTION_PREFERENCE_MAP)[WebStudioCollectionSlug];
  sectionLabel: string;
  slug: WebStudioCollectionSlug;
  titleSingular: string;
  titlePlural: string;
  icon: typeof FileText;
};

export const WEB_STUDIO_COLLECTION_CONFIGS: Record<
  WebStudioCollectionSlug,
  WebStudioCollectionConfig
> = {
  forms: {
    createLabel: "New form",
    description: "Prepare questions and try them on a draft page.",
    hasDrafts: false,
    hasVersions: false,
    icon: ClipboardList,
    listPath: "/web-studio/collections/forms",
    previewMode: "none",
    preferences: WEB_STUDIO_COLLECTION_PREFERENCE_MAP.forms,
    sectionLabel: "Forms",
    slug: "forms",
    titlePlural: "Forms",
    titleSingular: "Form",
  },
  media: {
    createLabel: "New media record",
    description:
      "Alt text, credit and folder for the images used across the public website.",
    hasDrafts: false,
    hasVersions: false,
    icon: ImageIcon,
    listPath: "/web-studio/collections/media",
    previewMode: "none",
    preferences: WEB_STUDIO_COLLECTION_PREFERENCE_MAP.media,
    sectionLabel: "Media",
    slug: "media",
    titlePlural: "Media",
    titleSingular: "Media asset",
  },
  navigation: {
    createLabel: "New navigation",
    description: "Menus and links for the public website.",
    hasDrafts: false,
    hasVersions: false,
    icon: LayoutList,
    listPath: "/web-studio/collections/navigation",
    previewMode: "private",
    preferences: WEB_STUDIO_COLLECTION_PREFERENCE_MAP.navigation,
    sectionLabel: "Navigation",
    slug: "navigation",
    titlePlural: "Navigation",
    titleSingular: "Navigation",
  },
  pages: {
    createLabel: "New page",
    createHref: "/web-studio/pages/new-from-template",
    description: "Website pages with drafts and publishing.",
    hasDrafts: true,
    hasVersions: true,
    icon: FileText,
    listPath: "/web-studio/collections/pages",
    previewMode: "public-link",
    preferences: WEB_STUDIO_COLLECTION_PREFERENCE_MAP.pages,
    previewPathForData: (data) => {
      if (
        data?.family !== undefined &&
        data.family !== "standard" &&
        data.family !== "article"
      ) {
        return null;
      }

      if (isString(data?.path) && data.path.startsWith("/")) {
        return data.path;
      }

      const address = resolvePageAddress(data);

      const hasParent =
        data?.parentPage !== null &&
        data?.parentPage !== undefined &&
        data?.parentPage !== "";

      return address ?? (hasParent ? null : "/");
    },
    sectionLabel: "Pages",
    slug: "pages",
    titlePlural: "Pages",
    titleSingular: "Page",
  },
};

export function getWebStudioCollectionConfig(
  slug: WebStudioCollectionSlug,
): WebStudioCollectionConfig {
  return WEB_STUDIO_COLLECTION_CONFIGS[slug];
}

export const WEB_STUDIO_COLLECTION_GROUPS: readonly {
  id: "content" | "site";
  label: string;
  slugs: readonly WebStudioCollectionSlug[];
}[] = [
  {
    id: "content",
    label: "Content",
    slugs: ["pages", "forms"],
  },
  {
    id: "site",
    label: "Website",
    slugs: ["navigation", "media"],
  },
];

export const WEB_STUDIO_COLLECTIONS: readonly WebStudioCollectionConfig[] =
  WEB_STUDIO_COLLECTION_SLUGS.map(getWebStudioCollectionConfig);

export const WEB_STUDIO_GROUPED_COLLECTIONS = WEB_STUDIO_COLLECTION_GROUPS.map(
  ({ id, label, slugs }) => ({
    id,
    label,
    collections: slugs.map(getWebStudioCollectionConfig),
  }),
);
