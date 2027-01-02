import { WEB_STUDIO_API_PATH } from "@asym/auth/web-studio";

import { WEB_STUDIO_REFUSAL_HEADER } from "../../../cms/auth/web-studio-refusal";
import { isSaveCheckedCollection } from "../../../cms/stale-document";
import {
  loadedSaveKey,
  noteDeletion,
  refuseEditing,
} from "./web-studio-loaded-save";

export function deletedDocument(
  method: string,
  pathname: string,
): string | null {
  const [collection, id, ...rest] = pathname
    .slice(WEB_STUDIO_API_PATH.length + 1)
    .split("/");

  return method === "DELETE" &&
    isSaveCheckedCollection(collection) &&
    id &&
    rest.length === 0
    ? loadedSaveKey(collection, id)
    : null;
}

export async function followDelete(
  key: string,
  answered: Promise<Response>,
): Promise<Response> {
  let isDeleted = false;
  noteDeletion(key, "sent");

  try {
    const response = await answered;
    isDeleted = response.ok;

    if (
      response.status === 423 &&
      !response.headers.has(WEB_STUDIO_REFUSAL_HEADER)
    ) {
      refuseEditing(key, "another");
    }

    return response;
  } finally {
    if (!isDeleted) {
      noteDeletion(key, "failed");
    }
  }
}
