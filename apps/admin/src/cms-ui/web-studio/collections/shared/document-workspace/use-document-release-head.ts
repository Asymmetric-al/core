"use client";

import { useConfig, useDocumentInfo, useLocale } from "@payloadcms/ui";
import { useQuery } from "@tanstack/react-query";
import { formatAdminURL } from "payload/shared";
import { useState } from "react";

import type { WebStudioCollectionConfig } from "../../config";

export type DocumentReleaseHeadStatus =
  | "idle"
  | "loading"
  | "ready"
  | "unavailable";

export type DocumentReleaseHead = {
  id: string;
  status: "live" | "withdrawn";
  path: string | null;
  releaseId: string | null;
  headRevision: number;
  reach: "listed" | "link_only" | null;
  sourceVersionId: string | null;
  sourceUpdatedAt: string | null;
  withdrawalCause: "manual" | "worker_restriction" | null;
  publishedAt: string | null;
  updatedAt: string | null;
};

export type SiteNavigationSummary = {
  id: string;
  label: string;
  updatedAt: string;
};

export type DocumentReleaseHeadPayload = {
  canPublish: boolean;
  orgDefaultReach: "listed" | "link_only" | null;
  latestVersionId: string | null;
  siteHost: string | null;
  head: DocumentReleaseHead | null;
  siteNavigations: SiteNavigationSummary[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function recordId(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }

  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function parseReach(value: unknown): "listed" | "link_only" | null {
  return value === "listed" || value === "link_only" ? value : null;
}

function parseHead(value: unknown): DocumentReleaseHead | null {
  if (!isRecord(value) || typeof value.id !== "string") {
    return null;
  }

  const status =
    value.status === "live" || value.status === "withdrawn"
      ? value.status
      : null;

  if (!status) {
    return null;
  }

  return {
    id: value.id,
    status,
    path: typeof value.path === "string" ? value.path : null,
    releaseId: typeof value.releaseId === "string" ? value.releaseId : null,
    headRevision:
      typeof value.headRevision === "number" ? value.headRevision : 0,
    reach: parseReach(value.reach),
    sourceVersionId:
      typeof value.sourceVersionId === "string" ? value.sourceVersionId : null,
    sourceUpdatedAt:
      typeof value.sourceUpdatedAt === "string" ? value.sourceUpdatedAt : null,
    withdrawalCause:
      value.withdrawalCause === "manual" ||
      value.withdrawalCause === "worker_restriction"
        ? value.withdrawalCause
        : null,
    publishedAt:
      typeof value.publishedAt === "string" ? value.publishedAt : null,
    updatedAt: typeof value.updatedAt === "string" ? value.updatedAt : null,
  };
}

function parsePayload(raw: unknown): DocumentReleaseHeadPayload | null {
  if (!isRecord(raw) || typeof raw.canPublish !== "boolean") {
    return null;
  }

  const siteNavigations: SiteNavigationSummary[] = [];

  if (Array.isArray(raw.siteNavigations)) {
    for (const item of raw.siteNavigations) {
      if (
        isRecord(item) &&
        typeof item.id === "string" &&
        typeof item.label === "string" &&
        typeof item.updatedAt === "string"
      ) {
        siteNavigations.push({
          id: item.id,
          label: item.label,
          updatedAt: item.updatedAt,
        });
      }
    }
  }

  return {
    canPublish: raw.canPublish,
    orgDefaultReach: parseReach(raw.orgDefaultReach),
    latestVersionId:
      typeof raw.latestVersionId === "string" ? raw.latestVersionId : null,
    siteHost:
      typeof raw.siteHost === "string" && raw.siteHost !== ""
        ? raw.siteHost
        : null,
    head: parseHead(raw.head),
    siteNavigations,
  };
}

function releaseTargetKey(
  ...parts: readonly (string | null | undefined)[]
): string {
  return parts.join("|");
}

export function useDocumentReleaseHead(
  studioConfig: WebStudioCollectionConfig,
) {
  const {
    id,
    collectionSlug,
    data,
    docPermissions,
    isInitializing,
    isTrashed,
    lastUpdateTime,
    versionCount,
  } = useDocumentInfo();

  const {
    config: {
      routes: { api },
    },
  } = useConfig();

  const locale = useLocale()?.code ?? "";

  const docKind: "page" | "navigation" | null =
    studioConfig.slug === "pages"
      ? "page"
      : studioConfig.slug === "navigation"
        ? "navigation"
        : null;

  const documentId = recordId(id);
  const siteId = recordId(isRecord(data?.site) ? data.site.id : data?.site);

  const tenantId = recordId(
    isRecord(data?.tenant) ? data.tenant.id : data?.tenant,
  );

  const enabled = Boolean(
    docKind &&
    documentId &&
    documentId === recordId(data?.id) &&
    siteId &&
    tenantId &&
    collectionSlug === studioConfig.slug &&
    docPermissions?.read &&
    !isInitializing &&
    !isTrashed,
  );

  const targetKey = enabled
    ? releaseTargetKey(api, docKind, documentId, siteId, tenantId, locale)
    : null;

  const [confirmed, setConfirmed] = useState<{
    key: string;
    data: DocumentReleaseHeadPayload;
  } | null>(null);

  const queryKey = [
    "web-studio",
    "release-head",
    api,
    docKind,
    documentId,
    siteId,
    tenantId,
    locale,
    lastUpdateTime,
    versionCount,
    data?.updatedAt,
  ] as const;

  const query = useQuery({
    queryKey,
    enabled,
    gcTime: 0,
    staleTime: 0,
    retry: false,
    placeholderData: () => undefined,
    queryFn: async ({ signal }) => {
      if (!docKind || !documentId || !siteId) {
        return null;
      }

      const params = new URLSearchParams({
        docKind,
        docId: documentId,
        siteId,
      });

      if (locale) {
        params.set("locale", locale);
      }

      const url = formatAdminURL({
        apiRoute: api,
        path: `/web-studio/heads?${params}`,
      });

      try {
        const response = await fetch(url, {
          method: "GET",
          credentials: "include",
          cache: "no-store",
          signal,
        });

        if (!response.ok) {
          if (typeof response.text === "function") {
            await response.text().catch(() => undefined);
          }

          throw new Error();
        }

        const raw: unknown = await response.json();

        if (signal.aborted) {
          return null;
        }

        const parsed = parsePayload(raw);

        if (!parsed) {
          throw new Error();
        }

        setConfirmed({
          key: releaseTargetKey(
            api,
            docKind,
            documentId,
            siteId,
            tenantId,
            locale,
          ),
          data: parsed,
        });

        return parsed;
      } catch {
        throw new Error("The publication state is unavailable.");
      }
    },
  });

  const activeData =
    targetKey && query.isSuccess && query.data
      ? query.data
      : targetKey && confirmed?.key === targetKey
        ? confirmed.data
        : null;

  const confirmedData =
    targetKey && query.isSuccess && !query.isFetching && query.data
      ? query.data
      : null;

  const confirmedHead = confirmedData ? confirmedData.head : null;

  const status: DocumentReleaseHeadStatus = targetKey
    ? query.isError
      ? "unavailable"
      : activeData
        ? "ready"
        : "loading"
    : "idle";

  return {
    apiRoute: api,
    docKind,
    documentId,
    siteId,
    locale: locale || "en",
    data: activeData,
    confirmedHead,
    confirmedSiteHost: confirmedData ? confirmedData.siteHost : null,
    status,
    refetch: query.refetch,
  };
}
