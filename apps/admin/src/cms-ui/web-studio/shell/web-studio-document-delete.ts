import { WEB_STUDIO_API_PATH } from "@asym/auth/web-studio";
import { budgetLimit } from "@asym/lib/cms/capacity-profile";

import { WEB_STUDIO_REFUSAL_HEADER } from "../../../cms/auth/web-studio-refusal";
import {
  DOCUMENT_NAMES,
  isSaveCheckedCollection,
} from "../../../cms/stale-document";
import {
  isGone,
  loadedSaveKey,
  noteDeletion,
  numberQuestion,
  readLoadedSave,
  refuseEditing,
} from "./web-studio-loaded-save";
import { runWithin } from "./web-studio-save-request";

const DELETE_TIME_LIMIT_MS = budgetLimit("save.requestTime");

type DocumentDelete = { readonly key: string; readonly name: string };

export function documentDeleteOf(
  method: string,
  pathname: string,
): DocumentDelete | null {
  const [collection, id, ...rest] = pathname
    .slice(WEB_STUDIO_API_PATH.length + 1)
    .split("/");

  return method === "DELETE" &&
    isSaveCheckedCollection(collection) &&
    id &&
    rest.length === 0
    ? { key: loadedSaveKey(collection, id), name: DOCUMENT_NAMES[collection] }
    : null;
}

export const unknownDeletion = (what: string): string =>
  `We don’t know yet whether ${what} was deleted. Check your connection, then try again.`;

export const answerToDelete = (
  send: (signal: AbortSignal) => Promise<Response>,
): Promise<Response | null> =>
  runWithin(undefined, DELETE_TIME_LIMIT_MS, async (signal) => {
    const response = await send(signal);
    await response.clone().arrayBuffer();

    return response;
  });

export async function sendDocumentDelete(
  { key, name }: DocumentDelete,
  send: (signal: AbortSignal) => Promise<Response>,
): Promise<Response> {
  const question = numberQuestion();
  noteDeletion(key, "sent");

  const response = await answerToDelete(send);

  if (response?.ok) {
    noteDeletion(key, "done");

    return response;
  }

  const isRefused =
    response?.status === 423 &&
    !response.headers.has(WEB_STUDIO_REFUSAL_HEADER);

  const isNews = question >= (readLoadedSave(key)?.heard ?? 0);
  noteDeletion(key, "failed");
  refuseEditing(key, "another", isRefused && isNews);

  return (
    response ??
    Response.json(
      {
        errors: isGone(key)
          ? []
          : [{ message: unknownDeletion(`this ${name}`) }],
      },
      { status: 503 },
    )
  );
}
