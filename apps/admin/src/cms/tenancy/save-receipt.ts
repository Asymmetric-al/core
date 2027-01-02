import { createHash } from "node:crypto";

import { APIError, initTransaction, killTransaction } from "payload";
import { z } from "zod";

import { isObjectValue, isString } from "../../../lib/value-guards";
import { readEditingActor } from "../access/tenant-context";
import { actorFindOne } from "../ports/actor-port";
import {
  insertSaveReceipt,
  lockSaveReceipt,
  lockNewestSave,
} from "../ports/service-port";
import {
  INVALID_SAVE_KEY,
  SAVED_DOCUMENT_GONE,
  SAVE_KEY_USED,
  SAVE_IN_PROGRESS,
  saveKeySchema,
  WEB_STUDIO_SAVE_KEY_HEADER,
  WEB_STUDIO_RECEIPT_CHECKED_HEADER,
  WEB_STUDIO_ACKNOWLEDGED_AT_HEADER,
} from "../save-key";
import {
  isSaveCheckedCollection,
  readInstant,
  STALE_DOCUMENT_CODE,
  WEB_STUDIO_LOADED_AT_HEADER,
} from "../stale-document";

import type { JsonBodyObject } from "../../../lib/value-guards";
import type { RequestedFields } from "../ports/actor-port";
import type { SaveCommand } from "../ports/service-port";
import type { StaleDocument } from "../stale-document";
import type {
  CollectionAfterChangeHook,
  CollectionAfterErrorHook,
  CollectionAfterOperationHook,
  CollectionBeforeOperationHook,
  CollectionBeforeChangeHook,
  PayloadRequest,
} from "payload";

const writeKind = z.object({
  operation: z.enum(["create", "update", "restoreVersion"]),
});

const write = writeKind.extend({
  args: z.object({
    id: z.string().optional(),
    duplicateFromID: z.string().optional(),
    data: z.unknown().optional(),
    autosave: z.boolean().optional(),
    draft: z.boolean().optional(),
    publishAllLocales: z.boolean().optional(),
    unpublishAllLocales: z.boolean().optional(),
    depth: z.number().optional(),
    where: z.unknown().optional(),
  }),
});

type Write = z.infer<typeof write>;

const PENDING = "webStudioPendingSave";

type PendingSave = {
  command: SaveCommand;
  transaction: string | number;
  nested: number;
  recorded: boolean;
};

const pending = new WeakMap<object, PendingSave>();

function pendingSave(req: PayloadRequest) {
  const token = req.context?.[PENDING];

  return isObjectValue(token) ? pending.get(token) : undefined;
}

async function withinSave(req: PayloadRequest) {
  const current = pendingSave(req);

  if (
    !current &&
    req.headers?.has(WEB_STUDIO_SAVE_KEY_HEADER) &&
    readEditingActor(req)
  ) {
    throw new Error("The pending save is missing.");
  }

  if (current && current.transaction !== (await req.transactionID)) {
    throw new Error("The original save transaction ended.");
  }

  return current;
}

export const verifySaveTransaction: CollectionBeforeChangeHook = async ({
  req,
  data,
}) => {
  await withinSave(req);

  return data;
};

export const saveReceiptLoggingLevels = {
  ReplayedSaveError: false,
  SaveReceiptRefusal: false,
} as const;

class ReplayedSaveError extends Error {
  override name = "ReplayedSaveError";
  readonly status: number;
  readonly response: JsonBodyObject;

  constructor(status: number, response: JsonBodyObject) {
    super("This save was already recorded.");
    this.status = status;
    this.response = response;
  }
}

function refuse(
  reason:
    | typeof SAVE_IN_PROGRESS
    | typeof SAVE_KEY_USED
    | typeof SAVED_DOCUMENT_GONE
    | typeof INVALID_SAVE_KEY
    | { message: string; status: 409; data: StaleDocument },
): never {
  const error = new APIError(reason.message, reason.status, reason.data);
  error.name = "SaveReceiptRefusal";
  throw error;
}

function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function messageFor(
  req: PayloadRequest,
  command: SaveCommand,
  { autosave, draft, duplicateFromID }: Write["args"],
) {
  if (command.operation === "create") {
    const singular =
      req.payload.collections[command.collection]?.config.labels.singular;

    const label = isString(singular) ? singular : command.collection;

    return req.t(
      duplicateFromID
        ? "general:successfullyDuplicated"
        : "general:successfullyCreated",
      { label },
    );
  }

  if (autosave) {
    return req.t("version:autosavedSuccessfully");
  }

  return req.t(
    draft ? "version:draftSavedSuccessfully" : "general:updatedSuccessfully",
  );
}

function acknowledge(req: PayloadRequest, savedAt: string) {
  req.responseHeaders ??= new Headers();
  req.responseHeaders.set(WEB_STUDIO_ACKNOWLEDGED_AT_HEADER, savedAt);
}

async function recordedDocument(
  req: PayloadRequest,
  command: SaveCommand,
  args: Write["args"] & RequestedFields,
) {
  const receipt = await lockSaveReceipt(req, command);

  if (receipt === "busy") {
    refuse(SAVE_IN_PROGRESS);
  }

  if (!receipt) {
    req.responseHeaders ??= new Headers();
    req.responseHeaders.set(WEB_STUDIO_RECEIPT_CHECKED_HEADER, "1");

    return null;
  }

  if (receipt.actor !== command.actor || receipt.digest !== command.digest) {
    refuse(SAVE_KEY_USED);
  }

  const { collection, operation } = command;
  const { id, savedAt: acknowledgedAt } = receipt;

  const doc = await actorFindOne(req, {
    collection,
    where: { id: { equals: id } },
    draft: true,
    depth: args.depth ?? req.payload.config.defaultDepth,
    select: args.select,
    populate: args.populate,
  });

  if (!doc) {
    refuse(SAVED_DOCUMENT_GONE);
  }

  if (operation === "create") {
    acknowledge(req, acknowledgedAt);

    return doc;
  }

  const latest = isString(doc.updatedAt)
    ? readInstant(doc.updatedAt)
    : await lockNewestSave(req, collection, id);

  if (latest === null) {
    refuse(SAVED_DOCUMENT_GONE);
  }

  if (latest !== Date.parse(acknowledgedAt)) {
    const loaded = readInstant(req.headers.get(WEB_STUDIO_LOADED_AT_HEADER));

    const stale: StaleDocument = {
      code: STALE_DOCUMENT_CODE,
      collection,
      id,
      acknowledgedAt,
      loadedAt: loaded === null ? null : new Date(loaded).toISOString(),
      savedAt: new Date(latest).toISOString(),
    };

    refuse({
      message:
        "Your change was saved. Someone saved again afterwards. Reload to see the latest changes.",
      status: 409,
      data: stale,
    });
  }

  acknowledge(req, acknowledgedAt);

  return doc;
}

const TEMPLATE_DIGEST = "webStudioTemplateDigest";

async function checkTemplate(req: PayloadRequest, command: SaveCommand) {
  const ownsTransaction = await initTransaction(req);

  try {
    const doc = await recordedDocument(req, command, { depth: 0 });

    return doc ? Response.json({ id: doc.id, collectionSlug: "pages" }) : null;
  } finally {
    if (ownsTransaction) {
      await killTransaction(req);
    }
  }
}

export async function createWithReceipt(
  req: PayloadRequest,
  body: JsonBodyObject,
  create: () => Promise<Response>,
) {
  const key = req.headers.get(WEB_STUDIO_SAVE_KEY_HEADER);
  const actor = readEditingActor(req);

  if (key === null || !actor) {
    return await create();
  }

  if (!saveKeySchema.safeParse(key).success) {
    refuse(INVALID_SAVE_KEY);
  }

  const command: SaveCommand = {
    key,
    actor: actor.userId,
    tenant: actor.tenantId,
    collection: "pages",
    operation: "create",
    digest: digest(
      JSON.stringify({
        assignment: actor.assignmentId,
        website: actor.siteId,
        collection: "pages",
        operation: "create",
        draft: true,
        template: body,
      }),
    ),
  };

  const prior = await checkTemplate(req, command);

  if (prior) {
    return prior;
  }

  req.context[TEMPLATE_DIGEST] = command.digest;

  try {
    const response = await create();

    return response.ok
      ? response
      : ((await checkTemplate(req, command)) ?? response);
  } catch (error) {
    if (error instanceof ReplayedSaveError) {
      return Response.json(error.response, { status: error.status });
    }

    throw error;
  } finally {
    Reflect.deleteProperty(req.context, TEMPLATE_DIGEST);
  }
}

async function replay(
  req: PayloadRequest,
  command: SaveCommand,
  args: Write["args"] & RequestedFields,
) {
  const doc = await recordedDocument(req, command, args);

  if (!doc) {
    return;
  }

  if (req.context[TEMPLATE_DIGEST] === command.digest) {
    throw new ReplayedSaveError(200, { id: doc.id, collectionSlug: "pages" });
  }

  const { operation } = command;

  if (operation === "restore" && command.collection === "pages") {
    throw new ReplayedSaveError(200, {
      ...doc,
      message: req.t("version:restoredSuccessfully"),
    });
  }

  throw new ReplayedSaveError(
    operation === "create" && !args.duplicateFromID ? 201 : 200,
    {
      doc,
      message: messageFor(req, command, args),
    },
  );
}

export async function checkSaveReceipt(
  hook: Parameters<CollectionBeforeOperationHook>[0],
  actorCreate: boolean,
): Promise<typeof hook.args> {
  const { req, collection, args } = hook;
  const key = req.headers?.get(WEB_STUDIO_SAVE_KEY_HEADER);

  if (
    key === null ||
    key === undefined ||
    !isSaveCheckedCollection(collection.slug)
  ) {
    return args;
  }

  const kind = writeKind.safeParse(hook);
  const actor = readEditingActor(req);

  if (!kind.success || !actor) {
    return args;
  }

  const transaction = await req.transactionID;
  const outer = pendingSave(req);

  if (outer) {
    if (outer.transaction !== transaction) {
      throw new Error("The original save transaction ended.");
    }

    outer.nested += 1;

    return args;
  }

  if (!actorCreate && kind.data.operation === "create") {
    return args;
  }

  if (transaction === undefined) {
    throw new Error("A save receipt needs an active transaction.");
  }

  const parsed = write.safeParse(hook);

  if (!parsed.success) {
    refuse(INVALID_SAVE_KEY);
  }

  const input = parsed.data;
  const select = "select" in args ? args.select : undefined;
  const populate = "populate" in args ? args.populate : undefined;

  const {
    id,
    duplicateFromID,
    autosave,
    draft,
    data,
    where,
    unpublishAllLocales,
  } = input.args;

  if (
    !saveKeySchema.safeParse(key).success ||
    where !== undefined ||
    (input.operation !== "create" && !id)
  ) {
    refuse(INVALID_SAVE_KEY);
  }

  const operation =
    input.operation === "restoreVersion" ||
    (collection.slug === "navigation" &&
      input.operation === "update" &&
      isObjectValue(data) &&
      "restoreVersion" in data)
      ? "restore"
      : input.operation;

  const collectionName = collection.slug;
  const templateDigest = req.context[TEMPLATE_DIGEST];

  const command: SaveCommand = {
    actor: actor.userId,
    tenant: actor.tenantId,
    key,
    operation,
    collection: collectionName,
    digest:
      operation === "create" &&
      collectionName === "pages" &&
      isString(templateDigest)
        ? templateDigest
        : digest(
            JSON.stringify({
              assignment: actor.assignmentId,
              website: actor.siteId,
              collection: collectionName,
              operation,
              id,
              duplicateFromID,
              select,
              populate,
              autosave,
              draft,
              publishAllLocales: input.args.publishAllLocales,
              unpublishAllLocales,
              loadedAt: req.headers.get(WEB_STUDIO_LOADED_AT_HEADER),
              data,
            }),
          ),
  };

  await replay(req, command, { ...input.args, select, populate });
  const token = {};
  req.context[PENDING] = token;
  pending.set(token, { command, transaction, nested: 0, recorded: false });

  return args;
}

export const recordSaveReceipt: CollectionAfterChangeHook<{
  id: string | number;
}> = async ({ req, doc }) => {
  const current = await withinSave(req);

  if (current && current.nested === 0) {
    const id = String(doc.id);
    const latest = await lockNewestSave(req, current.command.collection, id);

    if (latest === null) {
      throw new Error("The saved document has no saved time.");
    }

    const savedAt = new Date(latest).toISOString();
    await insertSaveReceipt(req, current.command, id, savedAt);
    current.recorded = true;
    acknowledge(req, savedAt);
  }

  return doc;
};

export const finishSaveReceipt: CollectionAfterOperationHook = async ({
  req,
  operation,
  result,
}) => {
  if (
    operation !== "create" &&
    operation !== "updateByID" &&
    operation !== "restoreVersion" &&
    operation !== "update"
  ) {
    return result;
  }

  const current = await withinSave(req);

  if (!current) {
    return result;
  }

  if (current.nested > 0) {
    current.nested -= 1;
  } else {
    if (!current.recorded) {
      throw new Error("The save has no receipt.");
    }

    Reflect.deleteProperty(req.context, PENDING);
  }

  return result;
};

export const answerSaveReceipt: CollectionAfterErrorHook = ({ error, req }) => {
  Reflect.deleteProperty(req.context, PENDING);

  return error instanceof ReplayedSaveError
    ? { status: error.status, response: error.response }
    : undefined;
};
