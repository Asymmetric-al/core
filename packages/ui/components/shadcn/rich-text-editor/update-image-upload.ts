import { custodyImagePath } from "@asym/database/media-address";
import { ownApiFetch } from "@asym/database/own-api";

const UPDATE_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];
const UPDATE_IMAGE_MAX_BYTES = 15_728_640;

const jsonPost = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

async function messageOf(response: Response, fallback: string) {
  const body = await response.json().catch(() => null);

  return typeof body?.error === "string" && body.error ? body.error : fallback;
}

export async function uploadUpdateImage(file: File): Promise<string> {
  if (!UPDATE_IMAGE_TYPES.includes(file.type)) {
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

  const answer = await start.json().catch(() => null);

  const path =
    typeof answer?.assetId === "string" &&
    custodyImagePath(`/api/media/${answer.assetId}`);

  if (
    !path ||
    typeof answer.signedUrl !== "string" ||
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
