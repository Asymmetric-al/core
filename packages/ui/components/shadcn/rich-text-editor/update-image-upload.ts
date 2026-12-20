import { custodyImagePath } from "@asym/database/media-address";
import { ownApiFetch } from "@asym/database/own-api";

import { hasErrorText } from "../../../lib/api-body";
import { isObjectValue, isText } from "../../../lib/guards";

const UPDATE_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const UPDATE_IMAGE_MAX_BYTES = 15_728_640;

type MediaRequestBody =
  | { byteSize: number; mimeType: string }
  | { assetId: string };

interface UploadTicket {
  assetId: string;
  signedUrl: string;
}

const jsonPost = (body: MediaRequestBody): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

function isUploadTicket(answer: unknown): answer is UploadTicket {
  return (
    isObjectValue(answer) &&
    "assetId" in answer &&
    isText(answer.assetId) &&
    "signedUrl" in answer &&
    isText(answer.signedUrl)
  );
}

async function messageOf(response: Response, fallback: string) {
  const body: unknown = await response.json().catch(() => null);

  return hasErrorText(body) && body.error ? body.error : fallback;
}

export async function uploadUpdateImage(file: File): Promise<string> {
  if (!UPDATE_IMAGE_TYPES.has(file.type)) {
    throw new Error("Choose a JPEG, PNG or WebP image.");
  }

  if (file.size <= 0) {
    throw new Error("This image is empty. Choose another file.");
  }

  if (file.size > UPDATE_IMAGE_MAX_BYTES) {
    throw new Error("This image is larger than 15 MB.");
  }

  const start = await ownApiFetch(
    "/api/updates/media/start",
    jsonPost({ byteSize: file.size, mimeType: file.type }),
  );

  if (!start.ok) {
    throw new Error(await messageOf(start, "The upload could not start."));
  }

  const answer: unknown = await start.json().catch(() => null);

  if (!isUploadTicket(answer)) {
    throw new Error("The upload could not start. Try again.");
  }

  const path = custodyImagePath(`/api/media/${answer.assetId}`);

  if (
    !path ||
    !URL.canParse(answer.signedUrl) ||
    !["http:", "https:"].includes(new URL(answer.signedUrl).protocol)
  ) {
    throw new Error("The upload could not start. Try again.");
  }

  const stored = await fetch(answer.signedUrl, {
    method: "PUT",
    headers: { "content-type": file.type },
    body: file,
  });

  if (!stored.ok) {
    throw new Error("The image could not be stored. Try again.");
  }

  const finalized = await ownApiFetch(
    "/api/updates/media/finalize",
    jsonPost({ assetId: answer.assetId }),
  );

  if (!finalized.ok) {
    throw new Error(
      await messageOf(finalized, "The image could not be checked."),
    );
  }

  return path;
}
