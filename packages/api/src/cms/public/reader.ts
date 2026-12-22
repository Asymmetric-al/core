import type { PublicRequestContext } from "./context";
import type {
  SerializedPublicNavigation,
  SerializedPublicPage,
  SerializedPublicTenantSummary,
  SerializedPublicUpdate,
} from "./serialized";

export type PublicPageTypeConfig = {
  key: string;
  collection: string;
  lookupField: string;
  operationalReferenceKind: string | null;
};

export const PUBLIC_PAGE_TYPES = {
  page: {
    key: "page",
    collection: "pages",
    lookupField: "slug",
    operationalReferenceKind: null,
  },
  "missionary-giving-page": {
    key: "missionary-giving-page",
    collection: "missionary-giving-pages",
    lookupField: "missionaryId",
    operationalReferenceKind: "missionary",
  },
  "project-page": {
    key: "project-page",
    collection: "project-pages",
    lookupField: "slug",
    operationalReferenceKind: "fund",
  },
} as const satisfies Readonly<Record<string, PublicPageTypeConfig>>;

export type PublishedPageQuery = {
  pageType: string;
  key: string;
};

export type PublishedUpdatesQuery = {
  limit?: number;
};

export const PUBLISHED_UPDATES_DEFAULT_LIMIT = 5;
export const PUBLISHED_UPDATES_MAX_LIMIT = 20;

export function clampPublishedUpdatesLimit(limit: number | undefined): number {
  if (limit === undefined || Number.isNaN(limit)) {
    return PUBLISHED_UPDATES_DEFAULT_LIMIT;
  }

  const floored = Math.floor(limit);

  return Math.min(Math.max(floored, 1), PUBLISHED_UPDATES_MAX_LIMIT);
}

export type PublishedPageResult =
  | {
      status: "found";
      page: SerializedPublicPage;
      tenant: SerializedPublicTenantSummary;
    }
  | { status: "bad-request"; error: string }
  | { status: "not-found" }
  | { status: "unavailable"; error: string };

export type PublishedNavigationResult =
  | {
      status: "found";
      navigation: SerializedPublicNavigation | null;
      tenant: SerializedPublicTenantSummary;
    }
  | { status: "unavailable"; error: string };

export type PublishedUpdatesResult =
  | {
      status: "found";
      updates: SerializedPublicUpdate[];
      tenant: SerializedPublicTenantSummary;
    }
  | { status: "unavailable"; error: string };

export interface PublishedContentReader {
  getPublishedPage: (
    context: PublicRequestContext,
    query: PublishedPageQuery,
  ) => Promise<PublishedPageResult>;
  getNavigation: (
    context: PublicRequestContext,
  ) => Promise<PublishedNavigationResult>;
  getUpdates: (
    context: PublicRequestContext,
    query?: PublishedUpdatesQuery,
  ) => Promise<PublishedUpdatesResult>;
}
