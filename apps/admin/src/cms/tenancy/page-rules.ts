import { Forbidden, Locked } from "payload";
import { z } from "zod";

import {
  isJsonBodyRecord,
  isNumber,
  isObjectValue,
  isPlainObject,
  isString,
} from "../../../lib/value-guards";
import { isWebStudioUnavailable } from "../auth/web-studio-refusal";
import { articleRefusals, isPageFamily } from "../page-family";
import { isServicePortRequest } from "../ports/service-port";
import { availableStarterFamilies } from "../starters";
import {
  TEMPLATE_UNAVAILABLE,
  openCoreSession,
  readFund,
  readMissionary,
} from "./core-session";
import { CANONICAL_UUID, idOf } from "./reference-guard";

import type { JsonBodyValue } from "../../../lib/value-guards";
import type { FieldRefusal } from "./refusal";
import type { DocumentRule } from "./tenant-scoped";
import type {
  CollectionBeforeOperationHook,
  CollectionBeforeValidateHook,
  PayloadRequest,
} from "payload";

export { PAGE_FAMILIES, type PageFamily } from "../page-family";

const NO_SESSION =
  "Web Studio needs your signed-in session to check this reference. Sign in again and retry.";

const DRAFT_WRITE_KEY = "asym.cms.page-draft-write";
const RESTORE_AS_DRAFT_KEY = "asym.cms.page-restore-as-draft";

const beforeOperationSchema = z.object({
  operation: z.string(),
});

const draftWriteArgsSchema = z.object({
  draft: z.union([z.boolean(), z.string()]).optional(),
  unpublishAllLocales: z.union([z.boolean(), z.string()]).optional(),
});

const restoreVersionArgsSchema = z.object({
  id: z.union([z.string(), z.number()]),
});

const referenceValueSchema = z.union([
  z.string(),
  z.number(),
  z.object({ id: z.union([z.string(), z.number()]) }),
]);

const versionParentSchema = z.object({
  parent: referenceValueSchema.nullish(),
});

const lockDocumentSchema = z.object({
  updatedAt: z.union([z.string(), z.number(), z.date()]).optional(),
  user: z
    .object({
      value: referenceValueSchema.nullish(),
    })
    .nullish(),
});

function payloadFlagIsSet(value: boolean | string | undefined): boolean {
  return isString(value) ? value === "true" : Boolean(value);
}

function isRestoreAsDraft(req: PayloadRequest): boolean {
  return req.context[RESTORE_AS_DRAFT_KEY] === true;
}

function isDraftWrite(req: PayloadRequest): boolean {
  return req.context[DRAFT_WRITE_KEY] === true;
}

export const refusePublishedStatus: DocumentRule = ({ data, req }) =>
  data._status === "published" && !isServicePortRequest(req)
    ? [
        {
          path: "_status",
          message:
            "Web Studio saves changes to a page as a draft. Use Publish to make them public.",
        },
      ]
    : [];

export const recordPageWriteMode: CollectionBeforeOperationHook = (hookArg) => {
  const { args, req } = hookArg;
  const parsedOp = beforeOperationSchema.safeParse(hookArg);
  const operation = parsedOp.success ? parsedOp.data.operation : null;

  if (operation === "update" || operation === "restoreVersion") {
    const parsedArgs = draftWriteArgsSchema.safeParse(args);
    const draft = parsedArgs.success ? parsedArgs.data.draft : undefined;

    const unpublishAllLocales = parsedArgs.success
      ? parsedArgs.data.unpublishAllLocales
      : undefined;

    const isDraft =
      (draft === true || draft === "true") &&
      !payloadFlagIsSet(unpublishAllLocales);

    req.context[DRAFT_WRITE_KEY] = isDraft;
    req.context[RESTORE_AS_DRAFT_KEY] =
      operation === "restoreVersion" && isDraft;
  } else if (operation === "create") {
    req.context[RESTORE_AS_DRAFT_KEY] = false;
  }

  return args;
};

export const coerceRestoreAsDraft: CollectionBeforeValidateHook = ({
  data,
  operation,
  originalDoc,
  req,
}) => {
  if (
    operation === "update" &&
    data &&
    isJsonBodyRecord(originalDoc) &&
    req.context.isRestoringVersion === true
  ) {
    data.slug = originalDoc.slug;
    data.parentPage = originalDoc.parentPage ?? null;
  }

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
  const setting = req.payload.collections.pages?.config.lockDocuments;

  if (
    isPlainObject(setting) &&
    "duration" in setting &&
    isNumber(setting.duration)
  ) {
    return setting.duration;
  }

  return LOCK_SECONDS_DEFAULT;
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

    const parsed = versionParentSchema.safeParse(version);

    return parsed.success ? idOf(parsed.data.parent) : null;
  } catch (error) {
    if (isObjectValue(error) && "status" in error && error.status === 404) {
      return null;
    }

    throw error;
  }
}

export const refuseRestoreUnderLock: CollectionBeforeOperationHook = async (
  hookArg,
) => {
  const { args, req } = hookArg;
  const parsedOp = beforeOperationSchema.safeParse(hookArg);

  if (
    !parsedOp.success ||
    parsedOp.data.operation !== "restoreVersion" ||
    isServicePortRequest(req)
  ) {
    return args;
  }

  const parsedArgs = restoreVersionArgsSchema.safeParse(args);

  if (!parsedArgs.success) {
    return args;
  }

  const parent = await versionParent(req, parsedArgs.data.id);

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

  const [firstLock] = docs;

  if (!firstLock) {
    return args;
  }

  const parsedLock = lockDocumentSchema.safeParse(firstLock);

  if (!parsedLock.success) {
    throw new Locked(
      `Document with ID ${parent} is locked by another editor, so none of its versions can be restored until they leave it.`,
    );
  }

  const lock = parsedLock.data;

  const updatedAt =
    lock.updatedAt instanceof Date
      ? lock.updatedAt.getTime()
      : new Date(String(lock.updatedAt ?? "")).getTime();

  const fresh =
    Number.isNaN(updatedAt) ||
    Date.now() - updatedAt <= lockSeconds(req) * 1000;

  const holder = idOf(lock.user?.value);

  if (fresh && holder !== idOf(req.user?.id)) {
    throw new Locked(
      `Document with ID ${parent} is locked by another editor, so none of its versions can be restored until they leave it.`,
    );
  }

  return args;
};

export const refuseLiveWrite: DocumentRule = ({ operation, req }) =>
  operation === "update" && !isServicePortRequest(req) && !isDraftWrite(req)
    ? [
        {
          path: "_status",
          message:
            "Web Studio saves changes to a page as a draft. Use Publish to make them public.",
        },
      ]
    : [];

export const pageKeepsFamilyRule: DocumentRule = ({
  data,
  operation,
  originalDoc,
}) =>
  (operation === "update" || originalDoc?.family !== undefined) &&
  data.family !== undefined &&
  data.family !== originalDoc?.family
    ? [
        {
          path: "family",
          message: "A page keeps the kind it was created with.",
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

const isSet = (value: JsonBodyValue) => value !== null && value !== undefined;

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

  if (!isPageFamily(family)) {
    return [{ path: "family", message: "Choose a page family." }];
  }

  if (family === "article") {
    refusals.push(...articleRefusals(merged));
  } else if (isSet(merged.articleDate)) {
    refusals.push({
      path: "articleDate",
      message: "Only articles can have an article date.",
    });
  }

  for (const path of ["templateKey", "templateVersion", "templateDigest"]) {
    if (
      (operation === "update" || originalDoc?.family !== undefined) &&
      merged[path] !== originalDoc?.[path] &&
      (isSet(merged[path]) || isSet(originalDoc?.[path]))
    ) {
      refusals.push({
        path,
        message: "The starting template cannot be changed.",
      });
    }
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
    } else if (required && (!isString(value) || !CANONICAL_UUID.test(value))) {
      refusals.push({ path, message: "Must be a valid UUID reference." });
    }
  }

  if (refusals.length > 0) {
    return refusals;
  }

  const changed = (path: "missionaryId" | "fundId") =>
    operation === "create" || merged[path] !== originalDoc?.[path];

  const checks: ("missionaryId" | "fundId")[] = [];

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
    if (isWebStudioUnavailable(req)) {
      throw new Forbidden(req.t);
    }

    return checks.map((path) => ({ path, message: NO_SESSION }));
  }

  if (!(await availableStarterFamilies(req.payload)).includes(family)) {
    return checks.map((path) => ({ path, message: TEMPLATE_UNAVAILABLE }));
  }

  if (checks.includes("missionaryId") && isString(missionaryId)) {
    const missionary = await readMissionary(session, missionaryId);

    if (!missionary) {
      refusals.push({
        path: "missionaryId",
        message: "Missionary not found in this organization.",
      });
    }
  }

  if (checks.includes("fundId") && isString(fundId)) {
    const fund = await readFund(session, fundId);

    if (!fund) {
      refusals.push({
        path: "fundId",
        message: "Fund not found in this organization.",
      });
    }
  }

  return refusals;
};
