import { requireLimit } from "@asym/lib/cms/capacity-profile";
import { commitTransaction, initTransaction, killTransaction } from "payload";
import { z } from "zod";

import { readEditingActor } from "./access/tenant-context";
import { canLockDocument } from "./document-locks";
import { DOCUMENT_GONE, EDITING_PATH, editingAnswer } from "./editor-calls";
import { readPayloadJsonBody } from "./payload-request-json";
import { requireEditingActor } from "./ports/actor-port";
import { readEditing, takeOverEditing } from "./ports/service-port";
import { SAVE_CHECKED_COLLECTIONS } from "./stale-document";

import type { JsonBodyValue } from "../../lib/value-guards";
import type { Editing } from "./editor-calls";
import type { SaveCheckedCollection } from "./stale-document";
import type { Endpoint, PayloadRequest } from "payload";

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

const unavailable = () => answer(DOCUMENT_GONE, 404);

async function editingFor(
  req: PayloadRequest,
  document: z.infer<typeof editedDocument>,
): Promise<Editing | null> {
  return (await canLockDocument(req, document.collection, document.id))
    ? await readEditing(req, document)
    : null;
}

export async function whoElseEdits(
  req: PayloadRequest,
  collection: SaveCheckedCollection,
  id: string,
): Promise<Editing | null> {
  const asked = editedDocument.safeParse({ collection, id });

  if (!asked.success || !readEditingActor(req)) {
    return null;
  }

  try {
    const editing = await editingFor(req, asked.data);

    return editing?.state === "another" ? editing : null;
  } catch {
    req.payload.logger.warn(
      "Could not read who is editing the document that opens.",
    );

    return null;
  }
}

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

    requireLimit("save.editLockSeconds");
    const editing = await editingFor(req, asked.data);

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
