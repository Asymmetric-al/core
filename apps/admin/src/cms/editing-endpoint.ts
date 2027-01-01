import { commitTransaction, initTransaction, killTransaction } from "payload";
import { z } from "zod";

import { canLockDocument } from "./document-locks";
import { EDITING_PATH, editingAnswer } from "./editor-calls";
import { readPayloadJsonBody } from "./payload-request-json";
import { requireEditingActor } from "./ports/actor-port";
import { readEditing, takeOverEditing } from "./ports/service-port";
import { SAVE_CHECKED_COLLECTIONS } from "./stale-document";

import type { JsonBodyValue } from "../../lib/value-guards";
import type { Endpoint } from "payload";

const editedDocument = z.object({
  collection: z.enum(SAVE_CHECKED_COLLECTIONS),
  id: z.guid().toLowerCase(),
});

const takeover = editedDocument.extend(
  editingAnswer.pick({ generation: true, holder: true, savedAt: true }).shape,
);

function answer(body: JsonBodyValue, status = 200) {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

const unavailable = () =>
  answer({ error: "This document is unavailable." }, 404);

export const webStudioEditingReadEndpoint: Endpoint = {
  method: "get",
  path: EDITING_PATH,
  handler: async (req) => {
    requireEditingActor(req);

    const asked = editedDocument.safeParse(
      Object.fromEntries(
        new URL(req.url ?? "https://admin.local").searchParams,
      ),
    );

    if (!asked.success) {
      return answer({ error: "Choose a document." }, 400);
    }

    const { collection, id } = asked.data;

    const editing = (await canLockDocument(req, collection, id))
      ? await readEditing(req, asked.data)
      : null;

    return editing ? answer(editing) : unavailable();
  },
};

export const webStudioTakeoverEndpoint: Endpoint = {
  method: "post",
  path: EDITING_PATH,
  handler: async (req) => {
    requireEditingActor(req);
    const asked = await readPayloadJsonBody(req, takeover, answer);

    if (!asked.ok) {
      return asked.response;
    }

    const { collection, id, ...shown } = asked.value;

    if (!(await canLockDocument(req, collection, id))) {
      return unavailable();
    }

    await initTransaction(req);

    try {
      const editing = await takeOverEditing(req, { collection, id }, shown);
      await commitTransaction(req);

      return answer(editing);
    } catch (error) {
      await killTransaction(req);
      throw error;
    }
  },
};
