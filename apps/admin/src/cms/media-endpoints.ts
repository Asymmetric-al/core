import { ApiHttpError } from "@asym/api/shared/http-errors";
import { Forbidden } from "payload";
import { z } from "zod";

import { isAnotherOrganizationRefusal } from "./another-organization";
import { markWebStudioRefusal } from "./auth/web-studio-refusal";
import { parsePayloadJsonBody } from "./payload-request-json";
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
  .max(500)
  .nullish()
  .transform((value) => value || null);

const registerSchema = z
  .object({
    assetId,
    alt: z.string().trim().min(1).max(500),
    credit: optionalText,
    folder: optionalText,
  })
  .strict();

const removeSchema = z.object({ assetId }).strict();

const UNREADABLE_MESSAGE =
  "The media library could not read this file just now. Try again.";

function json(body: JsonBodyValue, status = 200) {
  return Response.json(body, { status });
}

type Parsed<T> = { ok: true; value: T } | { ok: false; response: Response };

async function openSession(req: PayloadRequest) {
  const session = await openCoreSession(req);

  if (session) {
    return session;
  }

  markWebStudioRefusal(req, "no_session");
  throw new Forbidden(req.t);
}

async function readBody<T>(
  req: PayloadRequest,
  schema: z.ZodType<T>,
): Promise<Parsed<T>> {
  try {
    return { ok: true, value: await parsePayloadJsonBody(req, schema) };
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

function registerHandler(
  registerRecord: typeof registerMediaRecord,
): Endpoint["handler"] {
  return async (req): Promise<Response> => {
    const actor = requireEditingActor(req);
    const body = await readBody(req, registerSchema);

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

    try {
      const doc = await registerRecord(req.payload, {
        id: custody.asset.id,
        tenantId: actor.tenantId,
        alt: body.value.alt,
        credit: body.value.credit,
        folder: body.value.folder,
      });

      return json({ id: doc.id });
    } catch (error) {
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
    const body = await readBody(req, removeSchema);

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
