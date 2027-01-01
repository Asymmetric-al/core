"use client";

import { checkSessionPerson } from "@asym/database/document-scope";
import { sessionHoldEnded, watchSessionEnd } from "@asym/database/session-hold";
import { useConfig, useDocumentInfo, useLocale } from "@payloadcms/ui";
import { useQuery } from "@tanstack/react-query";
import { formatAdminURL } from "payload/shared";
import { useEffect, useState } from "react";
import { z } from "zod";

import { sameInstant } from "../../../../../cms/stale-document";
import { createPublishNotice } from "./publish-notice";

import type { WebStudioCollectionConfig } from "../../config";
import type { PageVisibility } from "@asym/api/cms/publish/page-publication";

export type DocumentReleaseHeadStatus =
  | "idle"
  | "loading"
  | "ready"
  | "unavailable";

export type DocumentReleaseHead = {
  id: string;
  status: "live" | "withdrawn";
  visibility?: PageVisibility;
  hasUnavailableFund?: boolean | null;
  hasEmptyGivingList?: boolean | null;
  isSubjectGivingOff?: boolean | null;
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
  addressChanging?: boolean | undefined;
  addressBlockingMessage?: string | undefined;
  parentBlockingMessage?: string | undefined;
  plannedPath?: string | undefined;
  oldLinksCanFollow?: boolean | undefined;
  canReplace?: boolean | undefined;
  confirmationScope?: string | undefined;
  canPublish: boolean;
  orgDefaultReach: "listed" | "link_only" | null;
  latestVersionId: string | null;
  latestVersionUpdatedAt?: string | null;
  formSection?: number | undefined;
  missingPagePaths?: (string | null)[] | null;
  hiddenPagePaths?: string[];
  replacedMenuPaths?: string[];
  linksToEmptyGivingList?: boolean | null;
  siteHost: string | null;
  head: DocumentReleaseHead | null;
  siteNavigations: SiteNavigationSummary[];
};

const recordIdValue = z.union([
  z.number().transform(String),
  z.string().trim().min(1),
]);

export const documentRecordId = recordIdValue.nullable().catch(null);

export const documentReferenceId = z
  .union([
    z.object({ id: recordIdValue }).transform(({ id }) => id),
    recordIdValue,
  ])
  .nullable()
  .catch(null);

const optionalText = z.string().nullable().catch(null);

const reachValue = z.enum(["listed", "link_only"]).nullable().catch(null);

const releaseHeadValue = z
  .object({
    id: z.string(),
    status: z.enum(["live", "withdrawn"]),
    visibility: z
      .enum(["shown", "giving_off", "not_shown", "unchecked"])
      .optional()
      .catch(undefined),
    hasUnavailableFund: z.boolean().nullable().optional().catch(null),
    hasEmptyGivingList: z.boolean().nullable().optional().catch(null),
    isSubjectGivingOff: z.boolean().nullable().optional().catch(null),
    path: optionalText,
    releaseId: optionalText,
    headRevision: z.number().catch(0),
    reach: reachValue,
    sourceVersionId: optionalText,
    sourceUpdatedAt: optionalText,
    withdrawalCause: z
      .enum(["manual", "worker_restriction"])
      .nullable()
      .catch(null),
    publishedAt: optionalText,
    updatedAt: optionalText,
  })
  .nullable()
  .catch(null);

const siteNavigationValue = z.object({
  id: z.string(),
  label: z.string(),
  updatedAt: z.string(),
});

export const releaseHeadPayload = z.object({
  addressChanging: z.boolean().optional(),
  addressBlockingMessage: z.string().min(1).optional(),
  parentBlockingMessage: z.string().min(1).optional(),
  plannedPath: z.string().min(1).optional().catch(undefined),
  oldLinksCanFollow: z.boolean().optional(),
  canReplace: z.boolean().optional(),
  confirmationScope: z.string().optional(),
  canPublish: z.boolean(),
  orgDefaultReach: reachValue,
  latestVersionId: optionalText,
  latestVersionUpdatedAt: z.string().nullish().catch(undefined),
  formSection: z.int().nonnegative().optional(),
  missingPagePaths: z
    .array(z.string().nullable())
    .nullable()
    .optional()
    .catch(null),
  hiddenPagePaths: z.array(z.string()).optional().catch(undefined),
  replacedMenuPaths: z.array(z.string()).optional().catch(undefined),
  linksToEmptyGivingList: z.boolean().nullable().optional().catch(null),
  siteHost: z.string().min(1).nullable().catch(null),
  head: releaseHeadValue,
  siteNavigations: z
    .array(z.unknown())
    .catch([])
    .transform((items) =>
      items.flatMap((item) => {
        const navigation = siteNavigationValue.safeParse(item);

        return navigation.success ? [navigation.data] : [];
      }),
    ),
}) satisfies z.ZodType<DocumentReleaseHeadPayload>;

function releaseTargetKey(
  ...parts: readonly (string | null | undefined)[]
): string {
  return parts.join("|");
}

function studioDocKind(
  slug: WebStudioCollectionConfig["slug"],
): "page" | "navigation" | null {
  if (slug === "pages") {
    return "page";
  }

  if (slug === "navigation") {
    return "navigation";
  }

  return null;
}

export function releaseHeadStatus(
  targetKey: string | null,
  isError: boolean,
  hasData: boolean,
): DocumentReleaseHeadStatus {
  if (!targetKey) {
    return "idle";
  }

  if (isError) {
    return "unavailable";
  }

  return hasData ? "ready" : "loading";
}

async function readAgainAfterSessionEnd(
  read: () => Promise<Response>,
  signal: AbortSignal,
): Promise<Response> {
  const metSessionEnd = watchSessionEnd();
  const response = await read();

  if (response.status === 401) {
    checkSessionPerson();
  }

  if (response.ok || !metSessionEnd()) {
    return response;
  }

  await sessionHoldEnded(signal);

  return await read();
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

  const locale = useLocale()?.code || "en";

  const docKind = studioDocKind(studioConfig.slug);

  const documentId = documentRecordId.parse(id);
  const siteId = documentReferenceId.parse(data?.site);
  const tenantId = documentReferenceId.parse(data?.tenant);

  const [publishNotice] = useState(createPublishNotice);

  useEffect(
    () => (docKind && documentId ? publishNotice.hide : undefined),
    [docKind, documentId, publishNotice],
  );

  const enabled = Boolean(
    docKind &&
    documentId &&
    documentId === documentRecordId.parse(data?.id) &&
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

  const query = useQuery<DocumentReleaseHeadPayload | null>({
    queryKey,
    enabled,
    gcTime: 0,
    staleTime: 0,
    refetchOnWindowFocus: true,
    refetchInterval: ({ state }) =>
      state.status === "success" &&
      state.data &&
      state.data.head?.status !== "withdrawn"
        ? 30_000
        : false,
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
        const response = await readAgainAfterSessionEnd(
          () =>
            fetch(url, {
              method: "GET",
              credentials: "include",
              cache: "no-store",
              signal,
            }),
          signal,
        );

        if (!response.ok) {
          await response.text().catch(() => undefined);

          if (
            !signal.aborted &&
            [401, 403, 404, 409].includes(response.status)
          ) {
            setConfirmed(null);
          }

          throw new Error("The publication state request failed.");
        }

        const raw: unknown = await response.json();

        if (signal.aborted) {
          return null;
        }

        const decoded = releaseHeadPayload.safeParse(raw);

        if (!decoded.success) {
          throw new Error("The publication state response is malformed.");
        }

        const parsed = decoded.data;

        if (docKind === "page" && parsed.head?.status === "live") {
          parsed.head.visibility ??= "unchecked";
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

  let activeData: DocumentReleaseHeadPayload | null = null;

  if (targetKey && query.isSuccess && query.data) {
    activeData = query.data;
  } else if (targetKey && confirmed?.key === targetKey) {
    activeData = confirmed.data;
  }

  const confirmedData =
    targetKey && query.isSuccess && !query.isFetching && query.data
      ? query.data
      : null;

  const confirmedHead = confirmedData ? confirmedData.head : null;

  const status = releaseHeadStatus(
    targetKey,
    query.isError,
    activeData !== null,
  );

  return {
    apiRoute: api,
    publishNotice,
    docKind,
    documentId,
    siteId,
    locale: locale || "en",
    data: activeData,
    confirmedHead,
    confirmedSiteHost: confirmedData ? confirmedData.siteHost : null,
    status,
    forgetConfirmed: () =>
      setConfirmed((current) => (current?.key === targetKey ? null : current)),
    refetch: query.refetch,
  };
}

export function useOpenVersionId(
  {
    data,
    documentId,
  }: Pick<ReturnType<typeof useDocumentReleaseHead>, "data" | "documentId">,
  openSavedAt: string | null,
): string | null {
  const latestVersionId = data?.latestVersionId ?? null;
  const latestSavedAt = data?.latestVersionUpdatedAt ?? null;

  const [known, setKnown] = useState<{
    documentId: string | null;
    savedAt: string;
    versionId: string;
  } | null>(null);

  if (latestSavedAt === null) {
    return latestVersionId;
  }

  if (sameInstant(latestSavedAt, openSavedAt)) {
    if (
      latestVersionId !== null &&
      (known?.documentId !== documentId ||
        known.savedAt !== latestSavedAt ||
        known.versionId !== latestVersionId)
    ) {
      setKnown({
        documentId,
        savedAt: latestSavedAt,
        versionId: latestVersionId,
      });
    }

    return latestVersionId;
  }

  return known?.documentId === documentId &&
    sameInstant(known.savedAt, openSavedAt)
    ? known.versionId
    : null;
}
