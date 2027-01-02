import {
  budgetLimit,
  CAPACITY_PROFILE,
  safeLimit,
} from "@asym/lib/cms/capacity-profile";
import { createHash, randomUUID } from "node:crypto";
import { normalizesToNothing } from "@asym/api/admin/workers/safety-text";
import { pictureRefusal } from "@asym/api/cms/media/picture-use";
import {
  fulfilSitePublish,
  PictureRefusalError,
  publicationBusyStatus,
  PUBLISH_ACCESS_CHANGED,
  PUBLISH_CODES,
  PUBLISH_REVOKED,
  PUBLISH_UNKNOWN,
} from "@asym/api/cms/publish/fulfil";
import {
  readBlockedPagePictures,
  withdrawToPage,
  readGivingListEmpty,
  readSitePageBranch,
  prepareSitePageBranch,
  readSitePublishResult,
  readWebStudioReleaseHead,
} from "@asym/api/cms/publish/reads";
import { readPagePublicationHeads } from "@asym/api/cms/publish/page-publication";
import { databaseStaffRefusal } from "@asym/api/identity/staff-refusal";
import { ApiHttpError } from "@asym/api/shared/http-errors";
import { isSessionRootPath } from "@asym/auth/organization-name";
import { rpcArgs, toJson } from "@asym/database/types";
import { MENU_NAMES } from "@asym/lib/cms/public-menu";
import { isPublicSiteScreen } from "@asym/lib/cms/public-page";
import {
  opensGivingList,
  readLinkedPageAddress,
} from "@asym/lib/payments/checkout-designations";
import { Forbidden } from "payload";
import { z } from "zod";

import { isCallable, isJsonBodyRecord, isString } from "../../lib/value-guards";
import {
  canPublishWebStudio,
  outsideWebsite,
  readPublishingActor,
} from "./access/tenant-context";
import {
  markWebStudioRefusal,
  webStudioRefusalResponse,
} from "./auth/web-studio-refusal";
import { addressEndpoints } from "./address-endpoints";
import {
  ParentPageRequiredError,
  plannedPageAddress,
  publicationAddresses,
  refusedAddressAdvice,
} from "./publication-addresses";
import { readPagePublication } from "./page-publication";
import { readPayloadJsonBody } from "./payload-request-json";
import {
  actorFind,
  actorLatestPageVersions,
  requireEditingActor,
} from "./ports/actor-port";
import { firstFormSection, FORM_PUBLICATION_REFUSAL } from "./form-placement";
import {
  readPublishDocuments,
  recordPublishCapacity,
} from "./ports/service-port";
import {
  computePublishDigest,
  PageAddressRefusalError,
  readLinkAddresses,
  serializeNavigationForPublish,
  serializePageForPublish,
} from "./publish-serializer";
import {
  publishReceipt,
  publishResult,
  withdrawalResult,
} from "./publish-result";
import { pageVersionSave } from "./stale-document";
import {
  openCoreSession,
  readLiveSitePages,
  readPublishHosts,
} from "./tenancy/core-session";

import type { JsonBodyObject, JsonBodyValue } from "../../lib/value-guards";
import type {
  ReferenceSourceMap,
  SerializedNavigationPublish,
} from "./publish-serializer";
import type { CoreSession } from "./tenancy/core-session";
import type { Json } from "@asym/database/types";
import type { Endpoint, PayloadRequest } from "payload";

const sitePublishIntentResponseSchema = z.object({
  intent_id: z.string(),
  resolved_reach: z.enum(["listed", "link_only"]),
});

const withdrawSiteReleaseResponseSchema = z.object({
  already_withdrawn: z.boolean().optional(),
  head_id: z.string(),
  withdrawn_release_id: z.string().nullable().optional(),
  head_revision: z.coerce.number().optional(),
});

export function parseSitePublishIntentResponse(value: Json | undefined): {
  intentId: string;
  resolvedReach: "listed" | "link_only";
} | null {
  const parsed = sitePublishIntentResponseSchema.safeParse(value);

  if (!parsed.success) {
    return null;
  }

  return {
    intentId: parsed.data.intent_id.toLowerCase(),
    resolvedReach: parsed.data.resolved_reach,
  };
}

export function parseWithdrawSiteReleaseResponse(value: Json | undefined): {
  alreadyWithdrawn?: boolean;
  headId: string;
  withdrawnReleaseId: string | null;
  headRevision: number;
} | null {
  const parsed = withdrawSiteReleaseResponseSchema.safeParse(value);

  if (!parsed.success) {
    return null;
  }

  return {
    ...(parsed.data.already_withdrawn ? { alreadyWithdrawn: true } : undefined),
    headId: parsed.data.head_id.toLowerCase(),
    withdrawnReleaseId: parsed.data.withdrawn_release_id
      ? parsed.data.withdrawn_release_id.toLowerCase()
      : null,
    headRevision: parsed.data.head_revision ?? 0,
  };
}

const NO_STORE = { "Cache-Control": "private, no-store" };

const HEX_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const uuid = z
  .string()
  .regex(HEX_UUID)
  .transform((value) => value.toLowerCase());

const savedAt = z.iso
  .datetime({ offset: true })
  .transform((value) => new Date(value).toISOString());

const publishBodySchema = z
  .object({
    siteId: uuid,
    requestKey: uuid.optional(),
    branchDigest: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
    expected: z
      .strictObject({
        pageReleaseId: uuid.nullable(),
        navigationReleaseId: uuid.nullable(),
      })
      .optional(),
    page: z
      .object({
        docId: uuid,
        versionId: uuid,
        versionUpdatedAt: savedAt.nullish(),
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
  .strict()
  .refine(
    (choice) =>
      !choice.branchDigest || Boolean(choice.page && choice.requestKey),
  )
  .refine((choice) =>
    choice.requestKey === undefined
      ? choice.expected === undefined
      : choice.expected !== undefined &&
        (!choice.page || Boolean(choice.page.versionUpdatedAt)) &&
        (Boolean(choice.page) || choice.expected.pageReleaseId === null) &&
        (Boolean(choice.navigation) ||
          choice.expected.navigationReleaseId === null),
  );

const withdrawBodySchema = z
  .object({
    siteId: uuid,
    docKind: z.enum(["page", "navigation"]),
    docId: uuid,
    locale: z.string().trim().min(1).max(32).optional(),
    reason: z.string().min(1).max(safeLimit("publish.reasonCharacters")),
    expectedReleaseId: uuid,
    replacementReleaseId: uuid.optional(),
  })
  .strict();

function json(body: JsonBodyValue, status = 200) {
  return Response.json(body, { status, headers: NO_STORE });
}

function requirePublishingActor(req: PayloadRequest) {
  const actor = readPublishingActor(req);

  if (!actor) {
    throw new Forbidden(req.t);
  }

  return actor;
}

async function openSession(req: PayloadRequest, open: typeof openCoreSession) {
  const session = await open(req);

  if (session) {
    return session;
  }

  markWebStudioRefusal(req, "no_session");
  throw new Forbidden(req.t);
}

async function visiblePicturePage(
  req: PayloadRequest,
  find: typeof actorFind,
  session: CoreSession,
  siteId: string,
  locale: string,
  pageId: string,
  livePages: ReadonlyMap<string, string>,
) {
  const path = livePages.get(pageId);

  if (!path) {
    return null;
  }

  const [page] = await find(req, {
    collection: "pages",
    draft: true,
    limit: 1,
    where: { and: [{ site: { equals: siteId } }, { id: { equals: pageId } }] },
    select: { id: true },
  });

  if (page?.id !== pageId) {
    return null;
  }

  const heads = await readPagePublicationHeads(session.client, {
    tenantId: session.tenantId,
    docIds: [pageId],
    locale,
  });

  const head = heads.ok ? heads.value.get(pageId) : undefined;

  return head?.status === "live" &&
    (head.visibility === "shown" || head.visibility === "giving_off")
    ? path
    : null;
}

function mergeReferenceSources(
  pageSources: ReferenceSourceMap | null | undefined,
  navSources: ReferenceSourceMap | null | undefined,
): ReferenceSourceMap {
  const workers = new Map<string, string[]>();
  const funds = new Map<string, string[]>();

  for (const map of [pageSources, navSources]) {
    if (!map) {
      continue;
    }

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
  detailText: string | undefined,
  sources?: ReferenceSourceMap,
): string {
  if (!sources || detailText === undefined) {
    return message;
  }

  const match = /^(worker_id|fund_id)=([0-9a-f-]{36})$/i.exec(
    detailText.trim(),
  );

  if (!match) {
    return message;
  }

  const kind = match[1]?.toLowerCase();
  const id = match[2]?.toLowerCase() ?? "";

  const labels =
    kind === "worker_id" ? sources.workers.get(id) : sources.funds.get(id);

  if (!labels || labels.length === 0) {
    return message;
  }

  return `${labels.join(", ")}: ${message}`;
}

function publishConflict(
  code:
    | "live_release_changed"
    | "request_key_used"
    | "intent_expired"
    | "destination_changed",
) {
  const messages = {
    destination_changed:
      "The destination changed or is unavailable. Choose another listed page or withdraw without a replacement.",
    request_key_used:
      "This confirmation has already been used. Review your choices and confirm again.",
    intent_expired:
      "This confirmation expired. Review your latest save and confirm again.",
    live_release_changed:
      "The published version changed. Review it before continuing.",
  };

  return json({ code, error: messages[code] }, 409);
}

function publishWaitExpired(withdrawal: boolean) {
  return json(
    {
      code: PUBLISH_CODES.busy,
      error: withdrawal
        ? "Somebody else is publishing on this website or changing a worker's record. Nothing was withdrawn. Try again."
        : "Somebody else is publishing on this website or changing a worker's record. Nothing was published. Try again.",
    },
    503,
  );
}

function mapRpcError(
  error: {
    code?: string;
    hint?: string | null;
    message?: string;
    details?: string;
    detail?: string;
  },
  command?:
    | { kind: "publish"; sources: ReferenceSourceMap }
    | { kind: "withdraw" },
): Response {
  const sources = command?.kind === "publish" ? command.sources : undefined;

  if (error.code === "55P03") {
    return publishWaitExpired(command?.kind === "withdraw");
  }

  const staffRefusal = databaseStaffRefusal(error);

  if (staffRefusal) {
    return staffRefusal;
  }

  if (
    error.hint === "request_key_used" ||
    error.hint === "live_release_changed" ||
    error.hint === "intent_expired"
  ) {
    return publishConflict(error.hint);
  }

  if (
    error.hint === "branch_changed" ||
    error.hint === "branch_blocked" ||
    error.hint === "page_parent_required"
  ) {
    return json(
      {
        code: error.hint,
        error: error.message ?? "Check the page addresses again.",
      },
      error.hint === "branch_changed" ? 409 : 400,
    );
  }

  const baseMessage = error.message || "Request refused";

  const message = prefixItemSource(
    baseMessage,
    error.details ?? error.detail,
    sources,
  );

  if (sources && error.code === "42501" && error.hint === "site_unavailable") {
    return json(
      { code: PUBLISH_CODES.missingOrOutsideScope, error: message },
      403,
    );
  }

  if (
    sources &&
    error.code === "42501" &&
    !error.hint &&
    !error.details &&
    !error.detail
  ) {
    return json({ code: PUBLISH_CODES.revoked, error: PUBLISH_REVOKED }, 403);
  }

  if (error.code === "42501") {
    return json({ error: message }, 403);
  }

  if (
    error.code === "22023" ||
    error.code === "22004" ||
    error.code === "23514"
  ) {
    return json({ error: message }, 400);
  }

  if (error.code === "P0002") {
    return json(
      {
        code: sources ? PUBLISH_CODES.missingOrOutsideScope : undefined,
        error: message,
      },
      404,
    );
  }

  if (
    error.code === "23505" ||
    (error.code === "40001" && error.hint === "release_changed")
  ) {
    return json({ error: message }, 409);
  }

  const busy = command && publicationBusyStatus(error.code);

  if (command && busy) {
    const retryMessage =
      command.kind === "withdraw"
        ? "Nothing was withdrawn. Try again."
        : "Nothing was published. Try again.";

    return json(
      {
        code: PUBLISH_CODES.busy,
        error: busy === 409 ? message : retryMessage,
      },
      busy,
    );
  }

  if (error.code === "40001" || error.code === "55006") {
    return json({ error: message }, 409);
  }

  return json(
    {
      code: command ? PUBLISH_CODES.unknown : undefined,
      error: "Could not complete request; retry safely.",
    },
    503,
  );
}

function mapReadRefusal(
  reason:
    | "page_not_found"
    | "page_version_moved"
    | "navigation_not_found"
    | "navigation_moved",
): Response {
  switch (reason) {
    case "page_not_found": {
      return json(
        {
          code: PUBLISH_CODES.missingOrOutsideScope,
          error: "Page version not found on this website.",
        },
        404,
      );
    }

    case "page_version_moved": {
      return json(
        {
          code: PUBLISH_CODES.stale,
          error:
            "This page changed since you opened it. Reload the latest draft before publishing.",
        },
        409,
      );
    }

    case "navigation_not_found": {
      return json(
        {
          code: PUBLISH_CODES.missingOrOutsideScope,
          error: "Navigation menu not found on this website.",
        },
        404,
      );
    }

    case "navigation_moved": {
      return json(
        {
          code: PUBLISH_CODES.stale,
          error:
            "This navigation menu changed since you opened it. Reload before publishing.",
        },
        409,
      );
    }

    default: {
      const exhaustive: never = reason;

      return json(
        { error: `Unhandled publish refusal: ${String(exhaustive)}` },
        500,
      );
    }
  }
}

const resultBody = z
  .strictObject({
    siteId: uuid,
    requestKey: uuid,
    withdrawal: z.boolean().optional(),
    replacementReleaseId: uuid.optional(),
  })
  .refine((value) => !value.replacementReleaseId || value.withdrawal === true);

function unconfirmed() {
  return json({ code: PUBLISH_CODES.unknown, error: PUBLISH_UNKNOWN }, 503);
}

function resultError(error: { code?: string; hint?: string | null }) {
  if (error.code === "42501") {
    return (
      databaseStaffRefusal(error) ??
      json(
        {
          code: PUBLISH_CODES.revoked,
          error: PUBLISH_ACCESS_CHANGED,
        },
        403,
      )
    );
  }

  if (
    error.hint === "request_key_used" ||
    error.hint === "live_release_changed"
  ) {
    return publishConflict(error.hint);
  }

  return unconfirmed();
}

function resultHandler(open: typeof openCoreSession): Endpoint["handler"] {
  return async (req) => {
    const actor = requirePublishingActor(req);
    const body = await readPayloadJsonBody(req, resultBody, json);

    if (!body.ok) {
      return body.response;
    }

    if (outsideWebsite(actor, body.value.siteId)) {
      return webStudioRefusalResponse("site_mismatch");
    }

    const session = await openSession(req, open);

    try {
      const { data, error } = await readSitePublishResult(session.client, {
        tenantId: actor.tenantId,
        siteId: body.value.siteId,
        requestKey: body.value.requestKey,
        withdrawal: body.value.withdrawal ?? false,
        fingerprint: body.value.replacementReleaseId,
      });

      if (error) {
        return resultError(error);
      }

      const result = (
        body.value.withdrawal ? withdrawalResult : publishResult
      ).safeParse(data);

      return result.success && result.data.status !== "pending"
        ? json(result.data)
        : unconfirmed();
    } catch {
      return unconfirmed();
    }
  };
}

type PublishChoice = z.infer<typeof publishBodySchema>;

function confirmationOf(choice: PublishChoice) {
  if (!choice.requestKey || !choice.expected) {
    return null;
  }

  const fingerprint = createHash("sha256")
    .update(
      JSON.stringify({
        siteId: choice.siteId,
        page: choice.page ?? null,
        navigation: choice.navigation ?? null,
        reach: choice.reach ?? null,
        locale: choice.locale ?? "en",
        expected: choice.expected,
        branchDigest: choice.branchDigest,
      }),
    )
    .digest("hex");

  return { siteId: choice.siteId, requestKey: choice.requestKey, fingerprint };
}

async function previousReceipt(
  session: CoreSession,
  confirmation: NonNullable<ReturnType<typeof confirmationOf>>,
) {
  try {
    const { data, error } = await readSitePublishResult(session.client, {
      tenantId: session.tenantId,
      ...confirmation,
    });

    if (error) {
      return resultError(error);
    }

    const outcome = publishResult.safeParse(data);

    if (!outcome.success) {
      return unconfirmed();
    }

    if (outcome.data.status === "expired") {
      return publishConflict("intent_expired");
    }

    if (outcome.data.status !== "published") {
      return null;
    }

    const receipt = publishReceipt.safeParse(data);

    return receipt.success &&
      receipt.data.siteId === confirmation.siteId &&
      receipt.data.tenantId === session.tenantId &&
      receipt.data.alreadyFulfilled
      ? json({ ...receipt.data, code: PUBLISH_CODES.replay })
      : unconfirmed();
  } catch {
    return unconfirmed();
  }
}

const publishOutcome = z.object({
  code: z.string().optional(),
  intentId: uuid.optional(),
});

function servingBuild() {
  const sha =
    process.env.VERCEL_GIT_COMMIT_SHA ??
    process.env.GIT_SHA ??
    process.env.GITHUB_SHA ??
    process.env.NEXT_PUBLIC_GIT_SHA;

  return sha && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(sha)
    ? sha.toLowerCase()
    : null;
}

const publishPorts = {
  audit: recordPublishCapacity,
  open: openCoreSession,
  read: readPublishDocuments,
  fulfil: fulfilSitePublish,
  find: actorFind,
};

function publishHandler({
  audit,
  open,
  read,
  fulfil,
  find,
}: typeof publishPorts): Endpoint["handler"] {
  const execute = async (
    req: PayloadRequest,
    session: CoreSession,
    tenantId: string,
    choice: PublishChoice,
    opened: (intentId: string) => Promise<boolean>,
  ): Promise<Response> => {
    const { siteId, page, navigation, reach } = choice;
    const locale = choice.locale || "en";
    const confirmation = confirmationOf(choice);

    if (confirmation) {
      const previous = await previousReceipt(session, confirmation);

      if (previous) {
        return previous;
      }
    }

    const draftRefusal = async (response: Response) =>
      (confirmation && (await previousReceipt(session, confirmation))) ??
      response;

    const picturesUnavailable = new Error(
      "We couldn’t check the pictures. Try publishing again.",
    );

    const serializationRefusal = (error: Error | null) =>
      draftRefusal(
        json(
          {
            code:
              error === picturesUnavailable ? PUBLISH_CODES.busy : undefined,
            error: error?.message ?? "Document is not publishable.",
          },
          error === picturesUnavailable ? 503 : 400,
        ),
      );

    let ownHosts: ReadonlySet<string>;
    let liveSitePages: Map<string, string>;

    try {
      [ownHosts, liveSitePages] = await Promise.all([
        readPublishHosts(session),
        readLiveSitePages(session, siteId, locale),
      ]);
    } catch {
      return json(
        {
          code: PUBLISH_CODES.busy,
          error:
            "Couldn't check the website's addresses and live pages. Try again.",
        },
        503,
      );
    }

    const initialRead = await read(req.payload, {
      tenantId,
      siteId,
      page: page ?? null,
      navigation: navigation ?? null,
    });

    if (!initialRead.ok) {
      return await draftRefusal(mapReadRefusal(initialRead.reason));
    }

    if (firstFormSection(initialRead.pageVersion?.version) !== undefined) {
      return json({ error: FORM_PUBLICATION_REFUSAL }, 400);
    }

    const chosenPage = page
      ? {
          ...page,
          versionUpdatedAt:
            page.versionUpdatedAt ?? initialRead.pageVersion?.updatedAt ?? null,
        }
      : null;

    async function serialize(
      documents: Extract<Awaited<ReturnType<typeof read>>, { ok: true }>,
      livePages: Map<string, string>,
    ) {
      const { pageVersion, navigationDoc, sitePageSubjects } = documents;

      const resolved = await publicationAddresses({
        req,
        find,
        session,
        siteId,
        livePages,
        pageId: pageVersion?.parent,
        page: pageVersion?.version,
        navigation: navigationDoc,
        ownHosts,
      });

      const sitePagePaths = new Map([...livePages, ...documents.sitePagePaths]);

      if (pageVersion && resolved.path) {
        sitePagePaths.set(pageVersion.parent, resolved.path);
      }

      const pageDocument = resolved.page;

      const serializePage = (mediaAltById: ReadonlyMap<string, string>) =>
        pageDocument
          ? serializePageForPublish(pageDocument, {
              parentPath: resolved.parentPath,
              oldLinks: resolved.oldLinks,
              mediaAltById,
              sitePagePaths,
              sitePageSubjects,
              ownHosts,
            })
          : null;

      let serialized = serializePage(new Map());

      if (serialized && serialized.mediaAssetIds.length > 0) {
        let descriptions: ReadonlyMap<string, string>;

        try {
          descriptions = await documents.readMediaAlt(serialized.mediaAssetIds);
        } catch {
          throw picturesUnavailable;
        }

        serialized = serializePage(descriptions);
      }

      return {
        serializedPage: serialized,
        serializedNav: navigationDoc
          ? serializeNavigationForPublish(
              navigationDoc,
              sitePagePaths,
              sitePageSubjects,
              ownHosts,
              resolved.linkedHosts.siteHosts,
              resolved.oldMenuLinks,
            )
          : null,
      };
    }

    let serializedPage: ReturnType<typeof serializePageForPublish> | null =
      null;

    let serializedNav: SerializedNavigationPublish | null = null;

    try {
      ({ serializedPage, serializedNav } = await serialize(
        initialRead,
        liveSitePages,
      ));
    } catch (error) {
      return await serializationRefusal(error instanceof Error ? error : null);
    }

    const { data: intentData, error: intentError } = await session.client.rpc(
      "request_site_publish",
      rpcArgs("request_site_publish", {
        ...(confirmation && choice.expected
          ? {
              p_request_key: confirmation.requestKey,
              p_request_fingerprint: confirmation.fingerprint,
              p_expected_page_release_id: choice.expected.pageReleaseId,
              p_expected_navigation_release_id:
                choice.expected.navigationReleaseId,
            }
          : undefined),
        p_tenant_id: tenantId,
        p_site_id: siteId,
        p_page_doc_id: page?.docId ?? null,
        p_page_version_id: page?.versionId ?? null,
        p_page_version_updated_at: chosenPage?.versionUpdatedAt ?? null,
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
        p_navigation_referenced_fund_ids:
          serializedNav?.referencedFundIds ?? [],
        p_page_referenced_page_paths: serializedPage?.referencedPagePaths ?? [],
        p_navigation_referenced_page_paths:
          serializedNav?.referencedPagePaths ?? [],
        p_page_body:
          serializedPage?.body !== undefined && serializedPage.body !== null
            ? toJson({
                ...serializedPage.body,
                ...(choice.branchDigest
                  ? { branchDigest: choice.branchDigest }
                  : undefined),
              })
            : null,
        p_navigation_body:
          serializedNav?.body !== undefined && serializedNav.body !== null
            ? toJson(serializedNav.body)
            : null,
      }),
    );

    const initialSources = mergeReferenceSources(
      serializedPage?.referenceSources,
      serializedNav?.referenceSources,
    );

    if (intentError) {
      return mapRpcError(intentError, {
        kind: "publish",
        sources: initialSources,
      });
    }

    const parsedIntent = parseSitePublishIntentResponse(intentData);

    if (!parsedIntent) {
      return json({ error: "Failed to open publish intent." }, 500);
    }

    if (
      confirmation &&
      z.object({ already_fulfilled: z.literal(true) }).safeParse(intentData)
        .success
    ) {
      return (await previousReceipt(session, confirmation)) ?? unconfirmed();
    }

    const { intentId, resolvedReach } = parsedIntent;

    if (!(await opened(intentId))) {
      return unconfirmed();
    }

    const verifiedRead = await read(req.payload, {
      tenantId,
      siteId,
      page: chosenPage,
      navigation: navigation ?? null,
      verifySourceLock: true,
    });

    if (!verifiedRead.ok) {
      return await draftRefusal(mapReadRefusal(verifiedRead.reason));
    }

    let verifiedLiveSitePages: Map<string, string>;

    try {
      verifiedLiveSitePages = await readLiveSitePages(session, siteId, locale);
    } catch {
      return json(
        {
          code: PUBLISH_CODES.busy,
          error:
            "Couldn't check the website's addresses and live pages. Try again.",
        },
        503,
      );
    }

    try {
      ({ serializedPage, serializedNav } = await serialize(
        verifiedRead,
        verifiedLiveSitePages,
      ));
    } catch (error) {
      return await serializationRefusal(error instanceof Error ? error : null);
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
      const fulfilled = await fulfil({
        intentId,
        pageDocId: page?.docId ?? null,
        pageVersionId: page?.versionId ?? null,
        pageVersionUpdatedAt: chosenPage?.versionUpdatedAt ?? null,
        pageSlug: serializedPage?.slug ?? null,
        pageBody: serializedPage?.body ?? null,
        pageMediaAssetIds: serializedPage?.mediaAssetIds ?? [],
        pageReferencedWorkerIds: serializedPage?.referencedWorkerIds ?? [],
        pageReferencedFundIds: serializedPage?.referencedFundIds ?? [],
        pageReferencedPagePaths: serializedPage?.referencedPagePaths ?? [],
        navigationDocId: navigation?.docId ?? null,
        navigationUpdatedAt: navigation?.updatedAt ?? null,
        navigationBody: serializedNav?.body ?? null,
        navigationReferencedWorkerIds: serializedNav?.referencedWorkerIds ?? [],
        navigationReferencedFundIds: serializedNav?.referencedFundIds ?? [],
        navigationReferencedPagePaths: serializedNav?.referencedPagePaths ?? [],
        contentDigest,
      });

      if (confirmation && fulfilled.alreadyFulfilled) {
        return (await previousReceipt(session, confirmation)) ?? unconfirmed();
      }

      return json(fulfilled, 200);
    } catch (error) {
      if (error instanceof PictureRefusalError) {
        const [picture] = await find(req, {
          collection: "media",
          where: { id: { equals: error.assetId } },
          limit: 1,
        }).catch(() => []);

        const childId = error.pageId === page?.docId ? undefined : error.pageId;

        const childPath = childId
          ? await visiblePicturePage(
              req,
              find,
              session,
              siteId,
              locale,
              childId,
              verifiedLiveSitePages,
            ).catch(() => null)
          : null;

        if (
          picture?.id !== error.assetId ||
          !isString(picture.alt) ||
          (childId && !childPath)
        ) {
          return json(
            { error: "A picture is unavailable. Choose another picture." },
            400,
          );
        }

        return json(
          {
            code: error.code,
            error:
              (childPath ? `Check the page at ${childPath}. ` : "") +
              pictureRefusal(picture.alt, error.reason),
          },
          400,
        );
      }

      if (error instanceof ApiHttpError) {
        if (
          confirmation &&
          (error.code === "intent_expired" ||
            error.code === "live_release_changed")
        ) {
          return publishConflict(error.code);
        }

        if (
          error.code === "branch_changed" ||
          error.code === "branch_blocked" ||
          error.code === "page_parent_required"
        ) {
          return json({ code: error.code, error: error.message }, error.status);
        }

        if (error.code === "address_reserved") {
          return json({ code: error.code, error: error.message }, 409);
        }

        if (confirmation && error.code === "intent_already_fulfilled") {
          return (
            (await previousReceipt(session, confirmation)) ?? unconfirmed()
          );
        }

        return json(
          {
            code: error.code,
            error: prefixItemSource(error.message, error.code, verifiedSources),
          },
          error.status,
        );
      }

      return json({ code: PUBLISH_CODES.unknown, error: PUBLISH_UNKNOWN }, 500);
    }
  };

  return async (req): Promise<Response> => {
    const actor = readPublishingActor(req);

    if (!actor) {
      if (!req.user) {
        throw new Forbidden(req.t);
      }

      return json({ code: PUBLISH_CODES.revoked, error: PUBLISH_REVOKED }, 403);
    }

    const body = await readPayloadJsonBody(req, publishBodySchema, json);

    if (!body.ok) {
      return body.response;
    }

    const { siteId, page, navigation } = body.value;

    if (outsideWebsite(actor, siteId)) {
      return webStudioRefusalResponse(
        "site_mismatch",
        PUBLISH_CODES.missingOrOutsideScope,
      );
    }

    if (!page && !navigation) {
      return json(
        { error: "Choose a page, a navigation menu, or both to publish." },
        400,
      );
    }

    const session = await openSession(req, open);
    const attempt = randomUUID();
    const build = servingBuild();

    const evidence = {
      attempt,
      siteId,
      requestKey: body.value.requestKey ?? null,
      pageId: page?.docId ?? null,
      navigationId: navigation?.docId ?? null,
      build,
      profile: CAPACITY_PROFILE.version,
    };

    let intentId: string | null = null;

    const record = async (phase: Parameters<typeof audit>[1]["phase"]) => {
      try {
        await audit(req, { ...evidence, phase, intentId });

        return true;
      } catch {
        req.payload.logger?.error({
          event: "cms.publish.capacity.failed",
          attempt,
          phase,
        });

        return false;
      }
    };

    if (!(await record("started"))) {
      return unconfirmed();
    }

    const opened = async (id: string) => {
      intentId = id;

      return await record("intent");
    };

    const response = await execute(
      req,
      session,
      actor.tenantId,
      body.value,
      opened,
    );

    const receipt = publishOutcome.safeParse(await response.clone().json());

    if (receipt.success && response.ok && receipt.data.intentId) {
      intentId = receipt.data.intentId;
      await record(
        receipt.data.code === PUBLISH_CODES.replay ? "replay" : "published",
      );
    } else {
      const unknown =
        response.ok ||
        (response.status >= 500 && receipt.data?.code !== PUBLISH_CODES.busy) ||
        receipt.data?.code === PUBLISH_CODES.unknown;

      await record(unknown ? "unknown" : "refused");
    }

    return response;
  };
}

function withdrawHandler(open: typeof openCoreSession): Endpoint["handler"] {
  return async (req): Promise<Response> => {
    const actor = requirePublishingActor(req);
    const body = await readPayloadJsonBody(req, withdrawBodySchema, json);

    if (!body.ok) {
      return body.response;
    }

    if (outsideWebsite(actor, body.value.siteId)) {
      return webStudioRefusalResponse("site_mismatch");
    }

    if (normalizesToNothing(body.value.reason)) {
      return json(
        { error: "A reason is required to withdraw a published document." },
        400,
      );
    }

    const session = await openSession(req, open);

    const { replacementReleaseId, docKind, locale } = body.value;

    if (
      replacementReleaseId &&
      (docKind !== "page" || (locale && locale !== "en"))
    ) {
      return json({ error: "Choose a page on this website." }, 400);
    }

    const { data, error } = replacementReleaseId
      ? await withdrawToPage(session.client, {
          tenantId: actor.tenantId,
          ...body.value,
          replacementReleaseId,
        })
      : await session.client.rpc("withdraw_site_release", {
          p_tenant_id: actor.tenantId,
          p_site_id: body.value.siteId,
          p_doc_kind: body.value.docKind,
          p_doc_id: body.value.docId,
          p_locale: body.value.locale || "en",
          p_reason: body.value.reason,
          p_expected_release_id: body.value.expectedReleaseId,
        });

    if (replacementReleaseId && error?.hint === "destination_changed") {
      return publishConflict("destination_changed");
    }

    if (error) {
      return mapRpcError(error, { kind: "withdraw" });
    }

    const parsedWithdraw = parseWithdrawSiteReleaseResponse(data);

    if (!parsedWithdraw) {
      return json({ error: "Failed to withdraw release." }, 500);
    }

    return json({
      ...parsedWithdraw,
      status: "withdrawn",
    });
  };
}

type DraftLinkChecks = {
  addressBlockingMessage?: string;
  parentBlockingMessage?: string;
  plannedPath?: string;
  missingPagePaths?: (string | null)[] | null;
  hiddenPagePaths?: string[];
  replacedMenuPaths?: string[];
  linksToEmptyGivingList?: boolean | null;
};

const FILE_ADDRESS_RE = /^\/(?:_next|api|maplibre)(?:\/|$)|\.[^/]*$/;

function readUnopenedPage(
  href: string,
  siteHosts: ReadonlySet<string>,
  openPaths: ReadonlySet<string>,
): string | null {
  const address = readLinkedPageAddress(href, siteHosts);

  return address === null ||
    openPaths.has(address) ||
    isPublicSiteScreen(address) ||
    FILE_ADDRESS_RE.test(address)
    ? null
    : address;
}

async function readHiddenPagePaths(
  { client, tenantId }: CoreSession,
  locale: string,
  linked: ReadonlyMap<string, string>,
): Promise<string[]> {
  const heads = await readPagePublicationHeads(client, {
    tenantId,
    docIds: [...linked.keys()],
    locale,
  }).catch(() => null);

  return heads?.ok
    ? [...linked].flatMap(([docId, path]) => {
        const head = heads.value.get(docId);

        return head?.status === "live" && head.visibility === "not_shown"
          ? [path]
          : [];
      })
    : [];
}

async function readDraftChecks(
  session: CoreSession,
  input: {
    siteId: string;
    locale: string;
    docId: string;
    docKind: "page" | "navigation";
    saved: Promise<unknown>;
    req: PayloadRequest;
    find: typeof actorFind;
  },
): Promise<DraftLinkChecks> {
  const [livePages, saved] = await Promise.all([
    readLiveSitePages(session, input.siteId, input.locale).catch(() => null),
    input.saved.catch(() => null),
  ]);

  const isPage = input.docKind === "page";

  if (
    !isJsonBodyRecord(saved) ||
    (!livePages &&
      (!isPage ||
        (saved.parentPage !== null && saved.parentPage !== undefined)))
  ) {
    return { missingPagePaths: null };
  }

  const addressInput = {
    req: input.req,
    find: input.find,
    session,
    siteId: input.siteId,
    livePages: livePages ?? new Map<string, string>(),
    pageId: isPage ? input.docId : undefined,
    page: isPage ? saved : null,
  };

  let plan: Awaited<ReturnType<typeof plannedPageAddress>>;

  try {
    plan = await plannedPageAddress(addressInput);
  } catch (error) {
    if (error instanceof ParentPageRequiredError) {
      return { parentBlockingMessage: error.message };
    }

    if (!(error instanceof PageAddressRefusalError)) {
      return { missingPagePaths: null };
    }

    const advice = await refusedAddressAdvice(addressInput, error).catch(
      () => error.advice,
    );

    return { addressBlockingMessage: `${error.reason} ${advice}` };
  }

  const plannedPath = plan.path;

  if (isPage && firstFormSection(saved) !== undefined) {
    return { plannedPath };
  }

  if (!livePages) {
    return { plannedPath, missingPagePaths: null };
  }

  try {
    const ownHosts = await readPublishHosts(session);

    const resolved = await publicationAddresses(
      {
        ...addressInput,
        navigation: isPage ? null : saved,
        ownHosts,
      },
      plan,
    );

    const pagePath = resolved.path ?? "/";
    const sitePagePaths = new Map(livePages);

    if (isPage) {
      sitePagePaths.set(input.docId, pagePath);
    }

    const { body } = resolved.page
      ? serializePageForPublish(resolved.page, {
          parentPath: resolved.parentPath,
          oldLinks: resolved.oldLinks,
          mediaAltById: new Map(),
          sitePagePaths,
          ownHosts,
        })
      : serializeNavigationForPublish(
          saved,
          sitePagePaths,
          undefined,
          ownHosts,
          resolved.linkedHosts.siteHosts,
          resolved.oldMenuLinks,
        );

    const links = readLinkAddresses(body);

    const { siteHosts, uncheckedHosts } = resolved.linkedHosts;

    const openPaths = new Set([
      ...[...sitePagePaths.values()].filter((path) => !isSessionRootPath(path)),
      ...resolved.redirects,
    ]);

    const missing = new Set<string>();
    const replacedMenuPaths = new Set<string>();

    for (const href of links) {
      const path = readUnopenedPage(href, siteHosts, openPaths);

      if (path && resolved.replacedMenuPaths.has(path)) {
        replacedMenuPaths.add(path);
      } else if (path) {
        missing.add(path);
      }
    }

    const hasUncheckedPage = links.some(
      (href) =>
        readUnopenedPage(href, siteHosts, openPaths) === null &&
        readUnopenedPage(href, uncheckedHosts, openPaths) !== null,
    );

    const linkedAddresses = new Set(
      links.map((href) => readLinkedPageAddress(href, siteHosts)),
    );

    const linkedPages = new Map(
      [...sitePagePaths].filter(
        ([docId, path]) =>
          docId !== input.docId &&
          linkedAddresses.has(path) &&
          openPaths.has(path),
      ),
    );

    const linksToGivingList = links.some((href) =>
      opensGivingList(href, { siteHosts, pagePath }),
    );

    const mayLinkToGivingList =
      linksToGivingList ||
      links.some((href) =>
        opensGivingList(href, { siteHosts: uncheckedHosts, pagePath }),
      );

    const [isGivingListEmpty, hiddenPagePaths] = await Promise.all([
      mayLinkToGivingList &&
        readGivingListEmpty(session.client, { tenantId: session.tenantId }),
      readHiddenPagePaths(session, input.locale, linkedPages),
    ]);

    return {
      plannedPath,
      hiddenPagePaths: hiddenPagePaths.sort(),
      replacedMenuPaths: [...replacedMenuPaths].sort(),
      missingPagePaths:
        hasUncheckedPage && missing.size === 0
          ? null
          : [...[...missing].sort(), ...(hasUncheckedPage ? [null] : [])],
      linksToEmptyGivingList:
        isGivingListEmpty && !linksToGivingList ? null : isGivingListEmpty,
    };
  } catch {
    return { plannedPath, missingPagePaths: null };
  }
}

function addressChange(
  ordinary: boolean | undefined,
  livePath: string | null,
  saved: JsonBodyObject | undefined,
  plannedPath?: string,
) {
  if (!livePath || !saved || !plannedPath || plannedPath === livePath) {
    return { addressChanging: false, oldLinksCanFollow: false };
  }

  const family = saved.family ?? "standard";

  return {
    addressChanging: true,
    oldLinksCanFollow:
      ordinary &&
      (family === "standard" || family === "article") &&
      livePath !== "/" &&
      plannedPath !== "/",
  };
}

function headsHandler({
  open,
  find,
}: typeof publishPorts): Endpoint["handler"] {
  return async (req): Promise<Response> => {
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

    if (outsideWebsite(actor, siteId)) {
      return webStudioRefusalResponse("site_mismatch");
    }

    const session = await open(req);

    if (!session) {
      return json(
        {
          error:
            "Publication state is unavailable without a signed-in Core session.",
        },
        503,
      );
    }

    const latestVersion =
      docKind === "page" && isCallable(req.payload?.findVersions)
        ? actorLatestPageVersions(req, { id: docId, siteId })
            .then((result) => {
              const newest = result.docs[0];

              return newest && isString(newest.id)
                ? {
                    id: newest.id.toLowerCase(),
                    updatedAt: pageVersionSave.parse(newest),
                    version: isJsonBodyRecord(newest.version)
                      ? newest.version
                      : undefined,
                  }
                : null;
            })
            .catch(() => null)
        : Promise.resolve(null);

    const canPublish = canPublishWebStudio(actor);

    const [headRead, navDocs, latestPageVersion, draftChecks] =
      await Promise.all([
        readWebStudioReleaseHead(session.client, {
          checkAddressSource: canPublish,
          tenantId: actor.tenantId,
          siteId,
          docKind,
          docId,
          locale,
        }),
        docKind === "page"
          ? find(req, {
              collection: "navigation",
              where: { site: { equals: siteId } },
            })
          : Promise.resolve([]),
        latestVersion,
        canPublish
          ? readDraftChecks(session, {
              req,
              find,
              siteId,
              locale,
              docId,
              docKind,
              saved:
                docKind === "page"
                  ? latestVersion.then((latest) => latest?.version)
                  : find(req, {
                      collection: "navigation",
                      where: {
                        and: [
                          { id: { equals: docId } },
                          { site: { equals: siteId } },
                        ],
                      },
                    }).then(([menu]) => menu),
            })
          : undefined,
      ]);

    if (!headRead.ok) {
      return json({ error: "Could not read publication state." }, 503);
    }

    return json({
      canPublish,
      ...(canPublish
        ? {
            canReplace: headRead.value.canReplace,
            ...addressChange(
              headRead.value.canReplace,
              headRead.value.head?.status === "live"
                ? headRead.value.head.path
                : null,
              latestPageVersion?.version,
              draftChecks?.plannedPath,
            ),
            confirmationScope: createHash("sha256")
              .update(
                [actor.tenantId, actor.userId, actor.assignmentId].join(":"),
              )
              .digest("hex"),
          }
        : undefined),
      orgDefaultReach: headRead.value.orgDefaultReach,
      formSection: firstFormSection(latestPageVersion?.version),
      latestVersionId: latestPageVersion?.id ?? null,
      latestVersionUpdatedAt: latestPageVersion?.updatedAt ?? null,
      ...draftChecks,
      siteHost: headRead.value.siteHost,
      head: headRead.value.head,
      siteNavigations: navDocs.map((nav) => {
        const name =
          nav.purpose === "footer" ? MENU_NAMES.footer : MENU_NAMES.primary;

        const label = isString(nav.label) ? nav.label.trim() : "";

        return {
          id: nav.id.toLowerCase(),
          label:
            label && label.toLowerCase() !== name.toLowerCase()
              ? `${name} — ${label}`
              : name,
          updatedAt: isString(nav.updatedAt) ? nav.updatedAt : "",
        };
      }),
    });
  };
}

const PAGE_PUBLICATION_MAX_IDS = budgetLimit("publish.standingRows");

function parsePageIds(raw: string | null): string[] | null {
  const ids = [
    ...new Set(
      (raw ?? "")
        .split(",")
        .map((id) => id.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];

  return ids.length > 0 &&
    ids.length <= PAGE_PUBLICATION_MAX_IDS &&
    ids.every((id) => HEX_UUID.test(id))
    ? ids
    : null;
}

function pagePublicationHandler({
  open,
}: typeof publishPorts): Endpoint["handler"] {
  return async (req): Promise<Response> => {
    const actor = requireEditingActor(req);

    const url = new URL(
      req.url ??
        "https://admin.local/web-studio/api/web-studio/page-publication",
    );

    const ids = parsePageIds(url.searchParams.get("ids"));
    const locale = url.searchParams.get("locale")?.trim() || "en";

    if (!ids) {
      return json(
        {
          error: `Between 1 and ${PAGE_PUBLICATION_MAX_IDS} page IDs are required.`,
        },
        400,
      );
    }

    const session = await open(req);

    if (!session) {
      return json(
        {
          error:
            "Publication state is unavailable without a signed-in Core session.",
        },
        503,
      );
    }

    const publication = await readPagePublication(req, session, {
      tenantId: actor.tenantId,
      ids,
      locale,
    });

    return publication
      ? json(publication)
      : json({ error: "Could not read publication state." }, 503);
  };
}

const switchedOn = z
  .literal("1")
  .optional()
  .transform((value) => value === "1");

const reviewQuery = z.object({
  prepares: switchedOn,
  resume: switchedOn,
  siteId: uuid,
  docId: uuid,
  search: z
    .string()
    .max(budgetLimit("publish.branchSearchCharacters"))
    .default(""),
  offset: z.coerce
    .number()
    .int()
    .min(0)
    .max(budgetLimit("publish.branchPages") + 1)
    .default(0),
});

const prepareBody = reviewQuery.omit({ prepares: true, resume: true }).extend({
  path: z.string().min(1).max(2048),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  prepared: z.int().min(0).max(budgetLimit("publish.branchPages")),
});

function prepareBranchHandler(
  open: typeof openCoreSession,
): Endpoint["handler"] {
  return async (req) => {
    const actor = requirePublishingActor(req);
    const body = await readPayloadJsonBody(req, prepareBody, json);

    if (!body.ok) {
      return body.response;
    }

    if (outsideWebsite(actor, body.value.siteId)) {
      return webStudioRefusalResponse("site_mismatch");
    }

    const session = await openSession(req, open);

    try {
      const result = await prepareSitePageBranch(session.client, {
        tenantId: actor.tenantId,
        ...body.value,
      });

      return result.error ? mapRpcError(result.error) : json(result.progress);
    } catch {
      return json(
        { error: "We couldn’t prepare these pages. Try again." },
        503,
      );
    }
  };
}

async function branchPictureAdvice(
  req: PayloadRequest,
  find: typeof actorFind,
  session: CoreSession,
  siteId: string,
  live: ReadonlyMap<string, string>,
  affected: ReadonlyMap<string, string>,
) {
  const messages = new Map<string, string>();

  const pageIds = [...affected.keys()].filter(
    (id) => live.get(id) === affected.get(id),
  );

  if (!pageIds.length) {
    return messages;
  }

  const pages = await find(req, {
    collection: "pages",
    draft: true,
    where: { and: [{ site: { equals: siteId } }, { id: { in: pageIds } }] },
    select: { id: true },
    limit: pageIds.length,
  });

  const visible = new Map<string, string>();

  for (const page of pages) {
    if (isString(page.id) && pageIds.includes(page.id)) {
      const path = live.get(page.id);

      if (path) {
        visible.set(page.id, path);
      }
    }
  }

  const problems = await readBlockedPagePictures(
    session.client,
    session.tenantId,
    siteId,
    visible,
  );

  if (!problems.size) {
    return messages;
  }

  const assetIds = [
    ...new Set([...problems.values()].map((answer) => answer.assetId)),
  ];

  const media = await find(req, {
    collection: "media",
    where: { id: { in: assetIds } },
    select: { id: true, alt: true },
    limit: assetIds.length,
  });

  const labels = new Map(media.map((picture) => [picture.id, picture.alt]));

  for (const [pageId, problem] of problems) {
    const label = labels.get(problem.assetId);

    if (isString(label) && label.trim()) {
      messages.set(pageId, pictureRefusal(label, problem.reason));
    }
  }

  return messages;
}

function pageBranchHandler({
  open,
  find,
}: typeof publishPorts): Endpoint["handler"] {
  return async (req): Promise<Response> => {
    const actor = requirePublishingActor(req);

    const parsed = reviewQuery.safeParse(
      Object.fromEntries(
        new URL(req.url ?? "https://admin.local").searchParams,
      ),
    );

    if (!parsed.success) {
      return json({ error: "Choose a page on this website." }, 400);
    }

    const { siteId, docId } = parsed.data;

    if (outsideWebsite(actor, siteId)) {
      return webStudioRefusalResponse("site_mismatch");
    }

    const session = await openSession(req, open);

    try {
      const [page] = await find(req, {
        collection: "pages",
        draft: true,
        limit: 1,
        where: {
          and: [{ site: { equals: siteId } }, { id: { equals: docId } }],
        },
      });

      if (!page) {
        return mapReadRefusal("page_not_found");
      }

      const livePages = await readLiveSitePages(session, siteId, "en");

      const { path } = await plannedPageAddress({
        req,
        find,
        session,
        siteId,
        livePages,
        pageId: docId,
        page,
      });

      if (!path) {
        return json({ error: "Enter an address for this page." }, 400);
      }

      const result = await readSitePageBranch(session.client, {
        tenantId: actor.tenantId,
        ...parsed.data,
        path,
      });

      if (result.error) {
        return mapRpcError(result.error);
      }

      const review = result.review;

      const rootBlocker =
        page.family === "article" && review.count > 0
          ? "Move the pages below this page first."
          : review.rootBlocker;

      const advice = await branchPictureAdvice(
        req,
        find,
        session,
        siteId,
        livePages,
        result.pictures,
      ).catch(() => null);

      const rows = review.rows.map((row) => ({
        ...row,
        blocker: advice?.get(row.pageId) ?? row.blocker,
      }));

      return json({ path, ...review, rows, rootBlocker });
    } catch (error) {
      if (error instanceof ParentPageRequiredError) {
        return json({ error: error.message }, 400);
      }

      return json({ error: "Could not check the addresses. Try again." }, 503);
    }
  };
}

export function createPublishEndpoints(ports: typeof publishPorts) {
  const webStudioPublishEndpoint: Endpoint = {
    method: "post",
    path: "/web-studio/publish",
    handler: publishHandler(ports),
  };

  const webStudioPublishResultEndpoint: Endpoint = {
    method: "post",
    path: "/web-studio/publish-result",
    handler: resultHandler(ports.open),
  };

  const webStudioWithdrawEndpoint: Endpoint = {
    method: "post",
    path: "/web-studio/withdraw",
    handler: withdrawHandler(ports.open),
  };

  const webStudioHeadsEndpoint: Endpoint = {
    method: "get",
    path: "/web-studio/heads",
    handler: headsHandler(ports),
  };

  const webStudioPageBranchEndpoint: Endpoint = {
    method: "get",
    path: "/web-studio/page-branch",
    handler: pageBranchHandler(ports),
  };

  const webStudioPrepareBranchEndpoint: Endpoint = {
    method: "post",
    path: "/web-studio/prepare-branch",
    handler: prepareBranchHandler(ports.open),
  };

  const webStudioPagePublicationEndpoint: Endpoint = {
    method: "get",
    path: "/web-studio/page-publication",
    handler: pagePublicationHandler(ports),
  };

  return {
    ...addressEndpoints(
      async (req) => {
        const actor = requirePublishingActor(req);
        const session = await openSession(req, ports.open);

        if (session.tenantId !== actor.tenantId) {
          throw new Forbidden(req.t);
        }

        return {
          ...session,
          refuseWebsite: (siteId: string) =>
            outsideWebsite(actor, siteId)
              ? webStudioRefusalResponse("site_mismatch")
              : null,
        };
      },
      json,
      mapRpcError,
    ),
    webStudioPublishEndpoint,
    webStudioPublishResultEndpoint,
    webStudioWithdrawEndpoint,
    webStudioHeadsEndpoint,
    webStudioPageBranchEndpoint,
    webStudioPrepareBranchEndpoint,
    webStudioPagePublicationEndpoint,
  };
}

export const {
  webStudioAddressesEndpoint,
  webStudioAddressTargetsEndpoint,
  webStudioRepairEndpoint,
  webStudioPublishEndpoint,
  webStudioPublishResultEndpoint,
  webStudioWithdrawEndpoint,
  webStudioHeadsEndpoint,
  webStudioPageBranchEndpoint,
  webStudioPrepareBranchEndpoint,
  webStudioPagePublicationEndpoint,
} = createPublishEndpoints(publishPorts);
