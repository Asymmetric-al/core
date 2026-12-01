import { normalizesToNothing } from "@asym/api/admin/workers/safety-text";
import { fulfilSitePublish } from "@asym/api/cms/publish/fulfil";
import { ApiHttpError, ensureJsonBody } from "@asym/api/shared/http-errors";
import { Forbidden } from "payload";
import { z } from "zod";

import {
  canPublishWebStudio,
  readPublishingActor,
} from "./access/tenant-context";
import { markWebStudioRefusal } from "./auth/web-studio-refusal";
import { actorFind, requireEditingActor } from "./ports/actor-port";
import { readPublishDocuments } from "./ports/service-port";
import {
  computePublishDigest,
  serializeNavigationForPublish,
  serializePageForPublish,
  type ReferenceSourceMap,
  type SerializedNavigationPublish,
} from "./publish-serializer";
import { openCoreSession } from "./tenancy/core-session";

import type { Endpoint, PayloadRequest } from "payload";

const NO_STORE = { "Cache-Control": "private, no-store" };

const HEX_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const uuid = z
  .string()
  .regex(HEX_UUID)
  .transform((value) => value.toLowerCase());

const publishBodySchema = z
  .object({
    siteId: uuid,
    page: z
      .object({
        docId: uuid,
        versionId: uuid,
      })
      .strict()
      .nullish(),
    navigation: z
      .object({
        docId: uuid,
        updatedAt: z.string().min(1),
      })
      .strict()
      .nullish(),
    reach: z.enum(["listed", "link_only"]).nullish(),
    locale: z.string().trim().min(1).max(32).optional(),
  })
  .strict();

const withdrawBodySchema = z
  .object({
    siteId: uuid,
    docKind: z.enum(["page", "navigation"]),
    docId: uuid,
    locale: z.string().trim().min(1).max(32).optional(),
    reason: z.string().min(1).max(500),
  })
  .strict();

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: NO_STORE });
}

function requirePublishingActor(req: PayloadRequest) {
  const actor = readPublishingActor(req);
  if (!actor) throw new Forbidden(req.t);
  return actor;
}

async function openSession(req: PayloadRequest) {
  const session = await openCoreSession(req);
  if (session) return session;
  markWebStudioRefusal(req, "no_session");
  throw new Forbidden(req.t);
}

type Parsed<T> = { ok: true; value: T } | { ok: false; response: Response };

async function readBody<T>(
  req: PayloadRequest,
  schema: z.ZodType<T>,
): Promise<Parsed<T>> {
  try {
    const raw = await ensureJsonBody(req as unknown as Request);
    return { ok: true, value: schema.parse(raw) };
  } catch (error) {
    if (error instanceof ApiHttpError && error.status === 415) {
      return {
        ok: false,
        response: json({ errors: [{ message: error.message }] }, 415),
      };
    }
    return {
      ok: false,
      response: json({ error: "Invalid request body" }, 400),
    };
  }
}

function mergeReferenceSources(
  pageSources: ReferenceSourceMap | null | undefined,
  navSources: ReferenceSourceMap | null | undefined,
): ReferenceSourceMap {
  const workers = new Map<string, string[]>();
  const funds = new Map<string, string[]>();
  for (const map of [pageSources, navSources]) {
    if (!map) continue;
    for (const [id, labels] of map.workers.entries()) {
      workers.set(id, [...new Set([...(workers.get(id) ?? []), ...labels])]);
    }
    for (const [id, labels] of map.funds.entries()) {
      funds.set(id, [...new Set([...(funds.get(id) ?? []), ...labels])]);
    }
  }
  return { workers, funds };
}

function prefixItemSource(
  message: string,
  detailText: unknown,
  sources?: ReferenceSourceMap,
): string {
  if (!sources || typeof detailText !== "string") return message;
  const match = /^(worker_id|fund_id)=([0-9a-f-]{36})$/i.exec(
    detailText.trim(),
  );
  if (!match) return message;
  const kind = match[1]?.toLowerCase();
  const id = match[2]?.toLowerCase() ?? "";
  const labels =
    kind === "worker_id" ? sources.workers.get(id) : sources.funds.get(id);
  if (!labels || labels.length === 0) return message;
  return `${labels.join(", ")}: ${message}`;
}

function mapRpcError(
  error: { code?: string; message?: string; details?: string; detail?: string },
  sources?: ReferenceSourceMap,
): Response {
  const baseMessage = error.message || "Request refused";
  const message = prefixItemSource(
    baseMessage,
    error.details ?? error.detail,
    sources,
  );
  if (error.code === "42501") return json({ error: message }, 403);
  if (
    error.code === "22023" ||
    error.code === "22004" ||
    error.code === "23514"
  ) {
    return json({ error: message }, 400);
  }
  if (error.code === "P0002") return json({ error: message }, 404);
  if (
    error.code === "40001" ||
    error.code === "23505" ||
    error.code === "55006"
  ) {
    return json({ error: message }, 409);
  }
  return json({ error: "Could not complete request; retry safely." }, 503);
}

function mapReadRefusal(
  reason:
    | "page_not_found"
    | "page_version_moved"
    | "navigation_not_found"
    | "navigation_moved",
): Response {
  switch (reason) {
    case "page_not_found":
      return json({ error: "Page version not found on this Site." }, 404);
    case "page_version_moved":
      return json(
        {
          error:
            "This page changed since you opened it. Reload the latest draft before publishing.",
        },
        409,
      );
    case "navigation_not_found":
      return json({ error: "Navigation menu not found on this Site." }, 404);
    case "navigation_moved":
      return json(
        {
          error:
            "This navigation menu changed since you opened it. Reload before publishing.",
        },
        409,
      );
  }
}

export const webStudioPublishEndpoint: Endpoint = {
  method: "post",
  path: "/web-studio/publish",
  handler: async (req): Promise<Response> => {
    const actor = requirePublishingActor(req);
    const body = await readBody(req, publishBodySchema);
    if (!body.ok) return body.response;
    const { siteId, page, navigation, reach } = body.value;
    const locale = body.value.locale || "en";
    if (!page && !navigation) {
      return json(
        { error: "Choose a page, a navigation menu, or both to publish." },
        400,
      );
    }

    const session = await openSession(req);
    const initialRead = await readPublishDocuments(req.payload as never, {
      tenantId: actor.tenantId,
      siteId,
      page: page ?? null,
      navigation: navigation ?? null,
    });
    if (!initialRead.ok) {
      return mapReadRefusal(initialRead.reason);
    }

    let serializedPage: ReturnType<typeof serializePageForPublish> | null =
      null;
    let serializedNav: SerializedNavigationPublish | null = null;
    try {
      if (initialRead.pageVersion) {
        serializedPage = serializePageForPublish(
          initialRead.pageVersion.version,
          {
            mediaAltById: initialRead.mediaAltById,
            sitePagePaths: initialRead.sitePagePaths,
            sitePageSubjects: initialRead.sitePageSubjects,
          },
        );
      }
      if (initialRead.navigationDoc) {
        serializedNav = serializeNavigationForPublish(
          initialRead.navigationDoc,
          initialRead.sitePagePaths,
          initialRead.sitePageSubjects,
        );
      }
    } catch (error) {
      return json(
        {
          error:
            error instanceof Error
              ? error.message
              : "Document is not publishable.",
        },
        400,
      );
    }

    const { data: intentData, error: intentError } = await (
      session.client as unknown as {
        rpc: (
          name: "request_site_publish",
          params: Record<string, unknown>,
        ) => Promise<{
          data: unknown;
          error: {
            code?: string;
            message?: string;
            details?: string;
            detail?: string;
          } | null;
        }>;
      }
    ).rpc("request_site_publish", {
      p_tenant_id: actor.tenantId,
      p_site_id: siteId,
      p_page_doc_id: page?.docId ?? null,
      p_page_version_id: page?.versionId ?? null,
      p_page_slug: serializedPage?.slug ?? null,
      p_subject_kind: serializedPage?.subjectKind ?? null,
      p_ministry_assignment_id: serializedPage?.ministryAssignmentId ?? null,
      p_fund_id: serializedPage?.fundId ?? null,
      p_referenced_worker_ids: serializedPage?.referencedWorkerIds ?? [],
      p_referenced_fund_ids: serializedPage?.referencedFundIds ?? [],
      p_navigation_doc_id: navigation?.docId ?? null,
      p_navigation_updated_at: navigation?.updatedAt ?? null,
      p_reach: reach ?? null,
      p_locale: locale,
      p_navigation_referenced_worker_ids:
        serializedNav?.referencedWorkerIds ?? [],
      p_navigation_referenced_fund_ids: serializedNav?.referencedFundIds ?? [],
    });

    const initialSources = mergeReferenceSources(
      serializedPage?.referenceSources,
      serializedNav?.referenceSources,
    );
    if (intentError) {
      return mapRpcError(intentError, initialSources);
    }

    const intentRecord =
      intentData && typeof intentData === "object"
        ? (intentData as Record<string, unknown>)
        : null;
    const intentId =
      typeof intentRecord?.intent_id === "string"
        ? intentRecord.intent_id.toLowerCase()
        : null;
    const resolvedReach =
      intentRecord?.resolved_reach === "listed" ||
      intentRecord?.resolved_reach === "link_only"
        ? intentRecord.resolved_reach
        : null;
    if (!intentId || !resolvedReach) {
      return json({ error: "Failed to open publish intent." }, 500);
    }

    const verifiedRead = await readPublishDocuments(req.payload as never, {
      tenantId: actor.tenantId,
      siteId,
      page: page ?? null,
      navigation: navigation ?? null,
    });
    if (!verifiedRead.ok) {
      return mapReadRefusal(verifiedRead.reason);
    }

    try {
      if (verifiedRead.pageVersion) {
        serializedPage = serializePageForPublish(
          verifiedRead.pageVersion.version,
          {
            mediaAltById: verifiedRead.mediaAltById,
            sitePagePaths: verifiedRead.sitePagePaths,
            sitePageSubjects: verifiedRead.sitePageSubjects,
          },
        );
      }
      if (verifiedRead.navigationDoc) {
        serializedNav = serializeNavigationForPublish(
          verifiedRead.navigationDoc,
          verifiedRead.sitePagePaths,
          verifiedRead.sitePageSubjects,
        );
      }
    } catch (error) {
      return json(
        {
          error:
            error instanceof Error
              ? error.message
              : "Document is not publishable.",
        },
        400,
      );
    }

    const contentDigest = computePublishDigest({
      pageSlug: serializedPage?.slug ?? null,
      pageBody: serializedPage?.body ?? null,
      navigationBody: serializedNav?.body ?? null,
      locale,
      reach: resolvedReach,
    });
    const verifiedSources = mergeReferenceSources(
      serializedPage?.referenceSources,
      serializedNav?.referenceSources,
    );

    try {
      const fulfilled = await fulfilSitePublish({
        intentId,
        pageDocId: page?.docId ?? null,
        pageVersionId: page?.versionId ?? null,
        pageSlug: serializedPage?.slug ?? null,
        pageBody: serializedPage?.body ?? null,
        pageMediaAssetIds: serializedPage?.mediaAssetIds ?? [],
        pageReferencedWorkerIds: serializedPage?.referencedWorkerIds ?? [],
        pageReferencedFundIds: serializedPage?.referencedFundIds ?? [],
        navigationDocId: navigation?.docId ?? null,
        navigationUpdatedAt: navigation?.updatedAt ?? null,
        navigationBody: serializedNav?.body ?? null,
        navigationReferencedWorkerIds: serializedNav?.referencedWorkerIds ?? [],
        navigationReferencedFundIds: serializedNav?.referencedFundIds ?? [],
        contentDigest,
      });
      return json(fulfilled, 200);
    } catch (error) {
      if (error instanceof ApiHttpError) {
        return json(
          {
            error: prefixItemSource(error.message, error.code, verifiedSources),
          },
          error.status,
        );
      }
      return json({ error: "Publish fulfillment failed." }, 500);
    }
  },
};

export const webStudioWithdrawEndpoint: Endpoint = {
  method: "post",
  path: "/web-studio/withdraw",
  handler: async (req): Promise<Response> => {
    const actor = requirePublishingActor(req);
    const body = await readBody(req, withdrawBodySchema);
    if (!body.ok) return body.response;
    if (normalizesToNothing(body.value.reason)) {
      return json(
        { error: "A reason is required to withdraw a published document." },
        400,
      );
    }
    const session = await openSession(req);
    const { data, error } = await (
      session.client as unknown as {
        rpc: (
          name: "withdraw_site_release",
          params: Record<string, unknown>,
        ) => Promise<{
          data: unknown;
          error: { code?: string; message?: string } | null;
        }>;
      }
    ).rpc("withdraw_site_release", {
      p_tenant_id: actor.tenantId,
      p_site_id: body.value.siteId,
      p_doc_kind: body.value.docKind,
      p_doc_id: body.value.docId,
      p_locale: body.value.locale || "en",
      p_reason: body.value.reason,
    });
    if (error) {
      return mapRpcError(error);
    }
    const record =
      data && typeof data === "object"
        ? (data as Record<string, unknown>)
        : null;
    if (!record || typeof record.head_id !== "string") {
      return json({ error: "Failed to withdraw release." }, 500);
    }
    return json({
      headId: record.head_id.toLowerCase(),
      withdrawnReleaseId:
        typeof record.withdrawn_release_id === "string"
          ? record.withdrawn_release_id.toLowerCase()
          : null,
      headRevision: Number(record.head_revision ?? 0),
      status: "withdrawn",
    });
  },
};

export const webStudioHeadsEndpoint: Endpoint = {
  method: "get",
  path: "/web-studio/heads",
  handler: async (req): Promise<Response> => {
    const actor = requireEditingActor(req);
    const url = new URL(
      req.url ?? "https://admin.local/web-studio/api/web-studio/heads",
    );
    const docKind = url.searchParams.get("docKind");
    const docIdRaw = url.searchParams.get("docId");
    const siteIdRaw = url.searchParams.get("siteId");
    const locale = url.searchParams.get("locale")?.trim() || "en";
    if (
      (docKind !== "page" && docKind !== "navigation") ||
      !docIdRaw ||
      !HEX_UUID.test(docIdRaw) ||
      !siteIdRaw ||
      !HEX_UUID.test(siteIdRaw)
    ) {
      return json(
        { error: "Valid docKind, docId, and siteId are required." },
        400,
      );
    }
    const docId = docIdRaw.toLowerCase();
    const siteId = siteIdRaw.toLowerCase();
    const session = await openSession(req);

    const [headRes, defaultRes, navDocs, latestPageVersion] = await Promise.all(
      [
        session.client
          .from("site_release_heads")
          .select("id, status, path, release_id, head_revision, updated_at")
          .eq("tenant_id", actor.tenantId)
          .eq("site_id", siteId)
          .eq("doc_kind", docKind)
          .eq("doc_id", docId)
          .eq("locale", locale)
          .maybeSingle(),
        session.client
          .from("publication_reach_defaults")
          .select("default_reach")
          .eq("tenant_id", actor.tenantId)
          .maybeSingle(),
        docKind === "page"
          ? actorFind(req, {
              collection: "navigation",
              where: { site: { equals: siteId } },
            })
          : Promise.resolve([]),
        docKind === "page" && typeof req.payload?.findVersions === "function"
          ? req.payload
              .findVersions({
                collection: "pages",
                depth: 0,
                limit: 1,
                overrideAccess: false,
                pagination: false,
                req,
                sort: "-updatedAt",
                user: req.user,
                where: {
                  and: [
                    { parent: { equals: docId } },
                    { latest: { equals: true } },
                    { "version.tenant": { equals: actor.tenantId } },
                  ],
                },
              })
              .then((result) =>
                typeof result.docs[0]?.id === "string"
                  ? result.docs[0].id.toLowerCase()
                  : null,
              )
              .catch(() => null)
          : Promise.resolve(null),
      ],
    );

    if (headRes.error || defaultRes.error) {
      return json({ error: "Could not read publication state." }, 503);
    }

    const rawHead = headRes.data as {
      id?: string;
      status?: string;
      path?: string | null;
      release_id?: string | null;
      head_revision?: number;
      updated_at?: string;
    } | null;

    let releaseInfo: {
      reach: "listed" | "link_only" | null;
      sourceVersionId: string | null;
      publishedAt: string | null;
    } = { reach: null, sourceVersionId: null, publishedAt: null };

    if (rawHead?.release_id) {
      const relRes = await session.client
        .from("site_releases")
        .select("id, reach, doc_version_id, published_at")
        .eq("tenant_id", actor.tenantId)
        .eq("id", rawHead.release_id)
        .maybeSingle();
      if (relRes.error) {
        return json({ error: "Could not read publication state." }, 503);
      }
      const rel = relRes.data as {
        reach?: string;
        doc_version_id?: string | null;
        published_at?: string | null;
      } | null;
      if (rel) {
        releaseInfo = {
          reach:
            rel.reach === "listed" || rel.reach === "link_only"
              ? rel.reach
              : null,
          sourceVersionId:
            typeof rel.doc_version_id === "string"
              ? rel.doc_version_id.toLowerCase()
              : null,
          publishedAt:
            typeof rel.published_at === "string" ? rel.published_at : null,
        };
      }
    }

    const rawDefault = defaultRes.data as { default_reach?: string } | null;
    const orgDefaultReach =
      rawDefault?.default_reach === "listed" ||
      rawDefault?.default_reach === "link_only"
        ? rawDefault.default_reach
        : null;

    return json({
      canPublish: canPublishWebStudio(actor),
      orgDefaultReach,
      latestVersionId: latestPageVersion,
      head:
        rawHead && typeof rawHead.id === "string"
          ? {
              id: rawHead.id.toLowerCase(),
              status: rawHead.status === "live" ? "live" : "withdrawn",
              path: typeof rawHead.path === "string" ? rawHead.path : null,
              releaseId:
                typeof rawHead.release_id === "string"
                  ? rawHead.release_id.toLowerCase()
                  : null,
              headRevision: Number(rawHead.head_revision ?? 0),
              reach: releaseInfo.reach,
              sourceVersionId: releaseInfo.sourceVersionId,
              publishedAt: releaseInfo.publishedAt,
              updatedAt:
                typeof rawHead.updated_at === "string"
                  ? rawHead.updated_at
                  : null,
            }
          : null,
      siteNavigations: navDocs.map((nav) => ({
        id: String(nav.id).toLowerCase(),
        label: typeof nav.label === "string" ? nav.label : "Navigation",
        updatedAt: typeof nav.updatedAt === "string" ? nav.updatedAt : "",
      })),
    });
  },
};
