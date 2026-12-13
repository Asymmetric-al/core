import { Locked } from "payload";

import { openCoreSession, readFund, readMissionary } from "./core-session";
import { CANONICAL_UUID, idOf } from "./reference-guard";
import { isServicePortRequest } from "../ports/service-port";

import type { FieldRefusal } from "./refusal";
import type { DocumentRule } from "./tenant-scoped";
import type {
  CollectionBeforeOperationHook,
  CollectionBeforeValidateHook,
  PayloadRequest,
} from "payload";

export const PAGE_FAMILIES = ["standard", "missionary", "project"] as const;

export type PageFamily = (typeof PAGE_FAMILIES)[number];

const NO_SESSION =
  "Web Studio needs your signed-in session to check this reference. Sign in again and retry.";

const DRAFT_WRITE = Symbol("asym.cms.page-draft-write");
const RESTORE_AS_DRAFT = Symbol("asym.cms.page-restore-as-draft");

export const refusePublishedStatus: DocumentRule = ({ data, req }) =>
  data._status === "published" && !isServicePortRequest(req)
    ? [
        {
          path: "_status",
          message: "Publishing is not available in Web Studio yet.",
        },
      ]
    : [];

export const recordPageWriteMode: CollectionBeforeOperationHook = ({
  args,
  operation,
  req,
}) => {
  const ctx = req.context as Record<PropertyKey, unknown>;

  if (operation === "update" || operation === "restoreVersion") {
    const { draft, unpublishAllLocales } = args as {
      draft?: unknown;
      unpublishAllLocales?: unknown;
    };

    const isDraft =
      (draft === true || draft === "true") &&
      !payloadFlagIsSet(unpublishAllLocales);

    ctx[DRAFT_WRITE] = isDraft;
    ctx[RESTORE_AS_DRAFT] = operation === "restoreVersion" && isDraft;
  } else if (operation === "create") {
    ctx[RESTORE_AS_DRAFT] = false;
  }

  return args;
};

function isRestoreAsDraft(req: PayloadRequest): boolean {
  return (
    (req.context as Record<PropertyKey, unknown>)[RESTORE_AS_DRAFT] === true
  );
}

export const coerceRestoreAsDraft: CollectionBeforeValidateHook = ({
  data,
  operation,
  req,
}) => {
  if (
    operation === "update" &&
    data &&
    !isServicePortRequest(req) &&
    isRestoreAsDraft(req) &&
    data._status === "published"
  ) {
    return { ...data, _status: "draft" };
  }

  return data;
};

const LOCK_SECONDS_DEFAULT = 300;

function lockSeconds(req: PayloadRequest): number {
  const setting = (
    req.payload.collections as Record<
      string,
      { config?: { lockDocuments?: unknown } } | undefined
    >
  ).pages?.config?.lockDocuments;

  const duration =
    setting && typeof setting === "object"
      ? (setting as { duration?: unknown }).duration
      : undefined;

  return typeof duration === "number" ? duration : LOCK_SECONDS_DEFAULT;
}

async function versionParent(
  req: PayloadRequest,
  id: string | number,
): Promise<string | null> {
  try {
    const version = await req.payload.findVersionByID({
      collection: "pages",
      context: req.context,
      depth: 0,
      id: String(id),
      overrideAccess: false,
      req,
    });

    return idOf((version as { parent?: unknown } | null)?.parent);
  } catch (error) {
    if ((error as { status?: unknown } | null)?.status === 404) {
      return null;
    }

    throw error;
  }
}

export const refuseRestoreUnderLock: CollectionBeforeOperationHook = async ({
  args,
  operation,
  req,
}) => {
  if (operation !== "restoreVersion" || isServicePortRequest(req)) {
    return args;
  }

  const versionId = (args as { id?: unknown }).id;

  if (typeof versionId !== "string" && typeof versionId !== "number") {
    return args;
  }

  const parent = await versionParent(req, versionId);

  if (!parent) {
    return args;
  }

  const { docs } = await req.payload.find({
    collection: "payload-locked-documents",
    context: req.context,
    depth: 0,
    limit: 1,
    overrideAccess: false,
    pagination: false,
    req,
    sort: "-updatedAt",
    where: {
      and: [
        { "document.relationTo": { equals: "pages" } },
        { "document.value": { equals: parent } },
      ],
    },
  });

  const lock = docs[0] as
    | { updatedAt?: unknown; user?: { value?: unknown } }
    | undefined;

  if (!lock) {
    return args;
  }

  const updatedAt = new Date(String(lock.updatedAt)).getTime();
  const fresh = Date.now() - updatedAt <= lockSeconds(req) * 1000;
  const holder = idOf(lock.user?.value);

  if (fresh && holder !== idOf(req.user?.id)) {
    throw new Locked(
      `Document with ID ${parent} is locked by another editor, so none of its versions can be restored until they leave it.`,
    );
  }

  return args;
};

function payloadFlagIsSet(value: unknown): boolean {
  return typeof value === "string" ? value === "true" : Boolean(value);
}

function isDraftWrite(req: PayloadRequest): boolean {
  return (req.context as Record<PropertyKey, unknown>)[DRAFT_WRITE] === true;
}

export const refuseLiveWrite: DocumentRule = ({ operation, req }) =>
  operation === "update" && !isServicePortRequest(req) && !isDraftWrite(req)
    ? [
        {
          path: "_status",
          message:
            "Web Studio saves changes to a page as a draft until publishing is available.",
        },
      ]
    : [];

export const pageKeepsSiteRule: DocumentRule = ({
  data,
  operation,
  originalDoc,
}) =>
  operation === "update" &&
  data.site !== undefined &&
  idOf(data.site) !== idOf(originalDoc?.site)
    ? [{ path: "site", message: "A page stays on the Site it was made for." }]
    : [];

const isSet = (value: unknown) => value !== null && value !== undefined;

export const pageFamilyRule: DocumentRule = async ({
  merged,
  operation,
  originalDoc,
  req,
}) => {
  const refusals: FieldRefusal[] = [];
  const family = merged.family ?? "standard";
  const missionaryId = merged.missionaryId;
  const fundId = merged.fundId;

  if (!PAGE_FAMILIES.includes(family as PageFamily)) {
    return [{ path: "family", message: "Choose a page family." }];
  }

  const needs = {
    missionaryId: family === "missionary",
    fundId: family === "project",
  };

  for (const [path, required] of Object.entries(needs)) {
    const value = merged[path];

    if (required && !isSet(value)) {
      refusals.push({
        path,
        message: "This page family needs this reference.",
      });
    } else if (!required && isSet(value)) {
      refusals.push({
        path,
        message: "This page family does not take this reference.",
      });
    } else if (
      required &&
      (typeof value !== "string" || !CANONICAL_UUID.test(value))
    ) {
      refusals.push({ path, message: "Must be a valid UUID reference." });
    }
  }

  if (refusals.length > 0) {
    return refusals;
  }

  const changed = (path: "missionaryId" | "fundId") =>
    operation === "create" || merged[path] !== originalDoc?.[path];

  const checks: Array<"missionaryId" | "fundId"> = [];

  if (family === "missionary" && changed("missionaryId")) {
    checks.push("missionaryId");
  }

  if (family === "project" && changed("fundId")) {
    checks.push("fundId");
  }

  if (checks.length === 0) {
    return refusals;
  }

  const session = await openCoreSession(req);

  if (!session) {
    return checks.map((path) => ({ path, message: NO_SESSION }));
  }

  if (checks.includes("missionaryId")) {
    const missionary = await readMissionary(session, missionaryId as string);

    if (!missionary) {
      refusals.push({
        path: "missionaryId",
        message: "Missionary not found in this organization.",
      });
    }
  }

  if (checks.includes("fundId")) {
    const fund = await readFund(session, fundId as string);

    if (!fund) {
      refusals.push({
        path: "fundId",
        message: "Fund not found in this organization.",
      });
    }
  }

  return refusals;
};
