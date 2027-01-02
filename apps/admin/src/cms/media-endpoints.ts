import { budgetLimit } from "@asym/lib/cms/capacity-profile";
import { readCmsUploads } from "@asym/api/cms/media/reads";
import { libraryDetails } from "@asym/api/cms/media/receipt";
import { ApiHttpError } from "@asym/api/shared/http-errors";
import { Forbidden } from "payload";
import { z } from "zod";

import { isAnotherOrganizationRefusal } from "./another-organization";
import { markWebStudioRefusal } from "./auth/web-studio-refusal";
import { readPayloadJsonBody } from "./payload-request-json";
import { requireEditingActor } from "./ports/actor-port";
import { deleteMediaRecord, registerMediaRecord } from "./ports/service-port";
import { openCoreSession, readMediaCustody } from "./tenancy/core-session";

import type { JsonBodyValue } from "../../lib/value-guards";
import type { Endpoint, PayloadRequest } from "payload";

const HEX_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const assetId = z
  .string()
  .regex(HEX_UUID)
  .transform((value) => value.toLowerCase());

const optionalText = z
  .string()
  .trim()
  .max(budgetLimit("picture.textCharacters"))
  .nullish()
  .transform((value) => value || null);

const detailSchema = z
  .object({
    alt: z.string().trim().min(1).max(budgetLimit("picture.textCharacters")),
    credit: optionalText,
    folder: optionalText,
  })
  .strict();

const registerSchema = detailSchema.extend({
  assetId,
  saved: libraryDetails.optional(),
});

const removeSchema = z.object({ assetId }).strict();

const UNREADABLE_MESSAGE =
  "The media library could not read this file just now. Try again.";

function json(body: JsonBodyValue, status = 200) {
  return Response.json(body, { status });
}

async function openSession(req: PayloadRequest) {
  const session = await openCoreSession(req);

  if (session) {
    return session;
  }

  markWebStudioRefusal(req, "no_session");
  throw new Forbidden(req.t);
}

type Details = z.infer<typeof detailSchema>;

function detailConflict(original: Details, requested: Details) {
  if (
    original.alt === requested.alt &&
    original.credit === requested.credit &&
    original.folder === requested.folder
  ) {
    return null;
  }

  return json(
    {
      error:
        "The saved details are different. Your changes haven’t replaced them.",
      original,
      requested,
    },
    409,
  );
}

function registerHandler(
  registerRecord: typeof registerMediaRecord,
): Endpoint["handler"] {
  return async (req): Promise<Response> => {
    const actor = requireEditingActor(req);
    const body = await readPayloadJsonBody(req, registerSchema, json);

    if (!body.ok) {
      return body.response;
    }

    const session = await openSession(req);
    const custody = await readMediaCustody(session, body.value.assetId);

    if (custody.kind === "unreadable") {
      return json({ error: UNREADABLE_MESSAGE }, 503);
    }

    if (custody.kind === "missing") {
      return json(
        { error: "No file with this id is in this organization." },
        404,
      );
    }

    if (custody.asset.status === "uploading") {
      return json({ error: "The file has not finished uploading." }, 409);
    }

    if (custody.asset.status !== "ready") {
      return json(
        { error: "No file with this id is in this organization." },
        404,
      );
    }

    const { assetId: id, saved, ...requested } = body.value;

    try {
      const [receipt] = await readCmsUploads(session.client, session.tenantId, {
        assetId: id,
      });

      if (receipt?.assetId !== id || receipt.status !== "ready") {
        return json({ error: "This upload isn’t available." }, 404);
      }

      const changed =
        receipt.details && detailConflict(receipt.details, requested);

      if (changed) {
        return changed;
      }

      const doc = await registerRecord(req.payload, {
        id: custody.asset.id,
        tenantId: actor.tenantId,
        alt: body.value.alt,
        credit: body.value.credit,
        folder: body.value.folder,
      });

      const stored = libraryDetails.safeParse({
        alt: doc.alt,
        credit: doc.credit,
        folder: doc.folder,
      });

      if (!stored.success || doc.id !== id) {
        return json({ error: UNREADABLE_MESSAGE }, 503);
      }

      const current = await readMediaCustody(session, id);

      if (current.kind === "unreadable") {
        return json({ error: UNREADABLE_MESSAGE }, 503);
      }

      if (current.kind !== "found" || current.asset.status !== "ready") {
        return json(
          { error: "The image is no longer available. Check the library." },
          409,
        );
      }

      const conflict = detailConflict(stored.data, saved ?? requested);

      if (conflict) {
        return conflict;
      }

      if (receipt.operationId && !receipt.registered) {
        const { confirmCmsMediaRegistration } =
          await import("@asym/api/storage/media-store");

        if (!(await confirmCmsMediaRegistration(actor, id))) {
          return json({ error: UNREADABLE_MESSAGE }, 503);
        }
      }

      return json({ id });
    } catch (error) {
      if (error instanceof ApiHttpError) {
        return json({ error: error.message }, error.status);
      }

      if (isAnotherOrganizationRefusal(error)) {
        return json(
          { error: "This file is in another organization's library." },
          409,
        );
      }

      throw error;
    }
  };
}

function removeHandler(
  deleteRecord: typeof deleteMediaRecord,
): Endpoint["handler"] {
  return async (req): Promise<Response> => {
    const actor = requireEditingActor(req);
    const body = await readPayloadJsonBody(req, removeSchema, json);

    if (!body.ok) {
      return body.response;
    }

    const session = await openSession(req);
    const custody = await readMediaCustody(session, body.value.assetId);

    if (custody.kind === "unreadable") {
      return json({ error: UNREADABLE_MESSAGE }, 503);
    }

    if (custody.kind === "found" && custody.asset.status !== "deleted") {
      return json({ error: "Delete the stored file first." }, 409);
    }

    try {
      await deleteRecord(req.payload, body.value.assetId, actor.tenantId);
    } catch (error) {
      if (!isAnotherOrganizationRefusal(error)) {
        throw error;
      }
    }

    return json({ id: body.value.assetId });
  };
}

export function createMediaEndpoints(
  registerRecord: typeof registerMediaRecord,
  deleteRecord: typeof deleteMediaRecord,
) {
  const register: Endpoint = {
    method: "post",
    path: "/web-studio/media/register",
    handler: registerHandler(registerRecord),
  };

  const remove: Endpoint = {
    method: "post",
    path: "/web-studio/media/remove",
    handler: removeHandler(deleteRecord),
  };

  return { register, remove };
}

export const {
  register: webStudioMediaRegisterEndpoint,
  remove: webStudioMediaRemoveEndpoint,
} = createMediaEndpoints(registerMediaRecord, deleteMediaRecord);
