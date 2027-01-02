import { budgetLimit } from "@asym/lib/cms/capacity-profile";
import {
  declaration,
  libraryDetails,
  preparationAction,
  preparationState,
  uploadStatus,
} from "@asym/api/cms/media/receipt";
import type { UploadStatus } from "@asym/api/cms/media/receipt";
import { documentStorageKey } from "@asym/database/document-storage";
import { getDocumentScope } from "@asym/database/document-scope";
import { withAppBasePath } from "@asym/database/app-base-path";
import { ownApiFetch } from "@asym/database/own-api";
import { z } from "zod";

import { runDetached } from "../../../../lib/detached";
import { DOCUMENT_NAMES, heldByAnother } from "../../../cms/stale-document";
import {
  DELETE_TIME_LIMIT_MS,
  unknownDeletion,
} from "../shell/web-studio-document-delete";
import { askWhoEdits } from "../shell/web-studio-editing";
import { runWithin } from "../shell/web-studio-save-request";
import type { JsonBodyValue } from "../../../../lib/value-guards";

const HEX_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const BYTES_PER_MB = 1024 * 1024;

export const MEDIA_UPLOAD_MAX_BYTES = budgetLimit("picture.uploadBytes");
export const MEDIA_UPLOAD_MAX_SIZE = `${MEDIA_UPLOAD_MAX_BYTES / BYTES_PER_MB} MB`;

export const MEDIA_UPLOAD_MAX_MEGAPIXELS =
  budgetLimit("picture.pixels") / 1_000_000;

export const MEDIA_UPLOAD_TYPES = ["image/jpeg", "image/png", "image/webp"];
export const MEDIA_TEXT_MAX_LENGTH = budgetLimit("picture.textCharacters");

const REGISTER_PATH = "/web-studio/api/web-studio/media/register";
const REMOVE_PATH = "/web-studio/api/web-studio/media/remove";
const NO_CONNECTION = "Check your connection and try again.";

export type MediaVariant = "w320" | "w960" | "w1600";

export type MediaDetails = {
  alt: string;
  credit: string | null;
  folder: string | null;
};

export type MediaDetailsField = keyof MediaDetails;

export type MediaUploadStage = "start" | "upload" | "finalize" | "register";

export type MediaUploadOutcome =
  | { ok: true; id: string }
  | {
      ok: false;
      stage: MediaUploadStage;
      message: string;
      assetId?: string;
      checkStatus?: boolean;
    };

export type MediaDeleteFailure = {
  ok: false;
  message: string;
  fileDeleted?: boolean;
  isUnknown?: boolean;
};

export type MediaDeleteOutcome = { ok: true } | MediaDeleteFailure;

const DETAIL_LABELS: Record<MediaDetailsField, string> = {
  alt: "Alt text",
  credit: "Credit",
  folder: "Folder",
};

export function mediaDetailsErrors(
  details: MediaDetails,
): Partial<Record<MediaDetailsField, string>> {
  const errors: Partial<Record<MediaDetailsField, string>> = {};

  if (!details.alt.trim()) {
    errors.alt = "Describe the image for people who cannot see it.";
  }

  for (const field of ["alt", "credit", "folder"] as const) {
    if ((details[field]?.trim().length ?? 0) > MEDIA_TEXT_MAX_LENGTH) {
      errors[field] =
        `${DETAIL_LABELS[field]} can be at most ${MEDIA_TEXT_MAX_LENGTH} characters.`;
    }
  }

  return errors;
}

export function mediaAddress(
  id: string,
  variant?: MediaVariant,
): string | null {
  if (!HEX_UUID.test(id)) {
    return null;
  }

  const path = `/api/media/${id.toLowerCase()}`;

  return withAppBasePath(variant ? `${path}?variant=${variant}` : path);
}

async function attempt(request: () => Promise<Response>) {
  try {
    return await request();
  } catch {
    return null;
  }
}

const mediaId = z
  .string()
  .regex(HEX_UUID)
  .transform((value) => value.toLowerCase());

const mediaStartAnswer = z.object({
  assetId: mediaId,
  signedUrl: z.url({ protocol: /^https?$/ }),
});

const mediaRegistrationAnswer = z.object({ id: mediaId });

const mediaContainmentAnswer = z.object({
  assetId: mediaId,
  status: z.literal("contained"),
});

const mediaDeletionAnswer = z.object({
  assetId: mediaId,
  status: z.literal("deleted"),
});

const sentence = z.string().trim().min(1);

const mediaErrorAnswer = z.union([
  z.object({ error: sentence }),
  z.object({ errors: z.array(z.object({ message: sentence })).min(1) }),
]);

async function parseAnswer<T>(
  response: Response,
  schema: z.ZodType<T>,
): Promise<T | null> {
  const parsed = schema.safeParse(await response.json().catch(() => undefined));

  return parsed.success ? parsed.data : null;
}

async function messageOf(response: Response, fallback: string) {
  const answer = await parseAnswer(response, mediaErrorAnswer);

  if (!answer) {
    return fallback;
  }

  if ("error" in answer) {
    return answer.error;
  }

  const [firstError] = answer.errors;

  return firstError?.message ?? fallback;
}

const jsonPost = (body: JsonBodyValue): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

export type RecoveryEntry = Omit<UploadStatus, "status"> & {
  status: UploadStatus["status"] | "added" | "conflict";
  saved?: MediaDetails;
};

function operationStorageKey() {
  const scope = getDocumentScope();

  return scope
    ? documentStorageKey(`web-studio.upload.${scope.assignmentId}`)
    : null;
}

export function rememberUpload(operationId?: string) {
  try {
    const key = operationStorageKey();

    if (!key) {
      return null;
    }

    if (operationId) {
      localStorage.setItem(key, operationId);
    }

    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function forgetUpload(operationId: string | null) {
  try {
    const key = operationStorageKey();

    if (key && operationId && localStorage.getItem(key) === operationId) {
      localStorage.removeItem(key);
    }
  } catch {
    return false;
  }

  return true;
}

const recordSchema = z.object({
  id: mediaId,
  alt: z.string(),
  credit: z.string().nullish(),
  folder: z.string().nullish(),
});

async function libraryEntries(ids: string[]) {
  const rows = budgetLimit("studio.listRows");
  const entries = new Map<string, MediaDetails>();
  let rest = ids;

  while (rest.length > 0) {
    const query = new URLSearchParams({
      "where[id][in]": rest.slice(0, rows).join(","),
      depth: "0",
      limit: String(Math.min(rest.length, rows)),
    });

    const response = await fetch(
      withAppBasePath(`/web-studio/api/media?${query}`),
      { cache: "no-store", credentials: "same-origin" },
    );

    if (!response.ok) {
      throw new Error("We can’t check the library right now.");
    }

    const { docs } = z
      .object({ docs: z.array(recordSchema) })
      .parse(await response.json());

    for (const doc of docs) {
      entries.set(doc.id, {
        alt: doc.alt,
        credit: doc.credit ?? null,
        folder: doc.folder ?? null,
      });
    }

    rest = rest.slice(rows);
  }

  return entries;
}

async function readStatus(operationId?: string) {
  const path = operationId
    ? `/api/cms/media/status?operationId=${operationId}`
    : "/api/cms/media/status";

  const response = await ownApiFetch(path, {
    method: "GET",
    signal: AbortSignal.timeout(budgetLimit("picture.statusRequestTime")),
  });

  if (!response.ok) {
    throw new Error("We can’t check your uploads right now.");
  }

  const { uploads } = z
    .object({
      uploads: z.array(uploadStatus).max(budgetLimit("picture.statusRows")),
    })
    .parse(await response.json());

  return uploads;
}

export async function readUploads(
  pending: readonly { assetId: string; operationId: string | null }[] = [],
  knownOlderImages = new Set<string>(),
): Promise<RecoveryEntry[]> {
  const last = mediaId.safeParse(rememberUpload()).data;

  const uploads = (await readStatus()).filter(
    (item) => item.operationId !== null || !knownOlderImages.has(item.assetId),
  );

  const keys = new Set([last, ...pending.map((item) => item.operationId)]);

  for (const key of keys) {
    if (key && !uploads.some((item) => item.operationId === key)) {
      const [recent] = await readStatus(key);

      if (recent?.operationId === key) {
        uploads.push(recent);
      }
    }
  }

  const ready = uploads
    .filter((item) => item.status === "ready")
    .map((item) => item.assetId);

  const library = ready.length
    ? await libraryEntries(ready)
    : new Map<string, MediaDetails>();

  const entries: RecoveryEntry[] = [];

  for (const item of uploads) {
    const saved = library.get(item.assetId);

    if (saved) {
      if (!item.operationId) {
        knownOlderImages.add(item.assetId);
      }

      if (
        (item.operationId && (!item.registered || item.operationId === last)) ||
        pending.some((entry) => entry.assetId === item.assetId)
      ) {
        const changed =
          !item.registered &&
          item.details &&
          (item.details.alt !== saved.alt ||
            item.details.credit !== saved.credit ||
            item.details.folder !== saved.folder);

        entries.push({
          ...item,
          saved,
          status: changed ? "conflict" : "added",
          next: item.operationId && !item.registered ? "library" : "none",
        });
      }

      continue;
    }

    if (!item.registered || item.status === "ready") {
      entries.push(item);
    }
  }

  return entries;
}

export async function abandonUpload(operationId: string) {
  const response = await ownApiFetch(
    "/api/cms/media/abandon",
    jsonPost({ operationId }),
  );

  if (!response.ok) {
    throw new Error("We couldn’t confirm whether the upload stopped.");
  }

  return z.object({ status: z.string() }).parse(await response.json()).status;
}

export function imageSize(bytes: number) {
  if (bytes < 1024) {
    return "<1 KB";
  }

  const mb = bytes >= BYTES_PER_MB;
  const size = bytes / (mb ? BYTES_PER_MB : 1024);

  return `${size.toLocaleString(undefined, { maximumFractionDigits: 1 })} ${mb ? "MB" : "KB"}`;
}

function describeDetails(details: MediaDetails) {
  return [
    details.alt,
    details.credit ?? "No credit",
    details.folder ?? "No folder",
  ].join(" · ");
}

async function uploadRefusal(response: Response, fallback: string) {
  if (response.status === 409) {
    const side = z.union([declaration, libraryDetails]);

    const conflict = await parseAnswer(
      response.clone(),
      z.object({ original: side, requested: side }),
    );

    if (conflict) {
      const describe = (entry: z.infer<typeof side>) =>
        "details" in entry
          ? `${entry.mimeType} · ${imageSize(entry.byteSize)} · ${describeDetails(entry.details)}`
          : describeDetails(entry);

      return `The file or its details changed. Saved — ${describe(conflict.original)}. You chose — ${describe(conflict.requested)}. Nothing was replaced.`;
    }
  }

  return await messageOf(response, fallback);
}

async function readImage(file: File) {
  const bytes = await file.arrayBuffer();
  const hash = await crypto.subtle.digest("SHA-256", bytes);

  const sha256 = Array.from(new Uint8Array(hash), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");

  return { bytes, sha256 };
}

type SendOptions = {
  operationId: string;
  signal?: AbortSignal;
  stage?: (message: string) => void;
};

export async function registerUploadedMedia(
  assetId: string,
  details: MediaDetails,
  saved?: MediaDetails,
): Promise<MediaUploadOutcome> {
  const notAdded = (message: string): MediaUploadOutcome => ({
    ok: false,
    stage: "register",
    assetId,
    message,
  });

  const response = await attempt(() =>
    fetch(withAppBasePath(REGISTER_PATH), {
      ...jsonPost({ assetId, ...details, saved }),
      credentials: "same-origin",
    }),
  );

  if (!response) {
    return notAdded(`We could not confirm the library entry. ${NO_CONNECTION}`);
  }

  if (!response.ok) {
    return notAdded(
      await uploadRefusal(response, "We could not confirm the library entry."),
    );
  }

  const added = await parseAnswer(response, mediaRegistrationAnswer);

  if (added?.id !== assetId.toLowerCase()) {
    return notAdded(
      "The image was stored, but the library's answer could not be read. Try again.",
    );
  }

  return { ok: true, id: added.id };
}

export function preparingSince(since: string) {
  return `Preparing your picture since ${new Date(since).toLocaleString()}`;
}

const finalizeAnswer = z.strictObject({
  asset: preparationState
    .extend({ id: mediaId, next: uploadStatus.shape.next })
    .strict()
    .refine(
      (item) =>
        item.next === preparationAction(item.status) &&
        (item.status !== "ready" || item.reason === null) &&
        (item.status !== "preparing" || Boolean(item.since)),
    ),
});

function watchPreparation(assetId: string, options?: SendOptions) {
  let active = true;

  const check = async () => {
    if (!active || !options?.stage || options.signal?.aborted) {
      return;
    }

    const entries = await readStatus(options.operationId).catch(() => []);
    const current = entries.find((item) => item.assetId === assetId);

    if (!active || options.signal?.aborted) {
      return;
    }

    options.stage(
      current?.status === "preparing" && current.since
        ? preparingSince(current.since)
        : "Checking the uploaded image…",
    );
    timer = setTimeout(() => {
      runDetached(check());
    }, 3000);
  };

  let timer = setTimeout(() => {
    runDetached(check());
  }, 2000);

  return () => {
    active = false;
    clearTimeout(timer);
  };
}

export async function finishUpload(
  assetId: string,
  details: MediaDetails,
  options?: SendOptions,
): Promise<MediaUploadOutcome> {
  options?.stage?.("Checking the uploaded image…");

  const done = watchPreparation(assetId, options);
  const timeout = AbortSignal.timeout(budgetLimit("picture.finishRequestTime"));

  const finalized = await attempt(() =>
    ownApiFetch("/api/cms/media/finalize", {
      ...jsonPost({ assetId }),
      signal: options?.signal
        ? AbortSignal.any([timeout, options.signal])
        : timeout,
    }),
  );

  done();

  if (!finalized) {
    const delayed = timeout.aborted && !options?.signal?.aborted;

    return {
      checkStatus: delayed,
      ok: false,
      stage: "finalize",
      assetId,
      message: delayed
        ? "This is taking longer than usual."
        : `The image could not be checked. ${NO_CONNECTION}`,
    };
  }

  const answer = await parseAnswer(finalized.clone(), finalizeAnswer);

  if (answer?.asset.id === assetId && answer.asset.status !== "ready") {
    const { status, since } = answer.asset;

    return {
      ok: false,
      stage: "finalize",
      assetId,
      checkStatus: true,
      message:
        status === "preparing" && since
          ? preparingSince(since)
          : "Check your uploads for the next step.",
    };
  }

  if (!finalized.ok) {
    return {
      ok: false,
      stage: "finalize",
      assetId,
      message: await messageOf(finalized, "The image could not be checked."),
    };
  }

  if (
    answer?.asset.id !== assetId ||
    options?.signal?.aborted ||
    finalized.status !== 200
  ) {
    return {
      ok: false,
      stage: "finalize",
      assetId,
      message:
        "We couldn’t confirm that this image is ready. Check your uploads.",
    };
  }

  options?.stage?.("Adding the image to the library…");

  return await registerUploadedMedia(assetId, details);
}

export async function uploadMediaFile(
  file: File,
  details: MediaDetails,
  options?: SendOptions,
): Promise<MediaUploadOutcome> {
  if (!MEDIA_UPLOAD_TYPES.includes(file.type)) {
    return {
      ok: false,
      stage: "start",
      message: "Choose a JPEG, PNG or WebP image.",
    };
  }

  const extension = file.name
    .slice(file.name.lastIndexOf(".") + 1)
    .toLowerCase();

  const types = new Map([
    ["jpg", "image/jpeg"],
    ["jpeg", "image/jpeg"],
    ["jpe", "image/jpeg"],
    ["jfif", "image/jpeg"],
    ["pjpeg", "image/jpeg"],
    ["pjp", "image/jpeg"],
    ["png", "image/png"],
    ["webp", "image/webp"],
  ]);

  if (file.name.includes(".") && types.get(extension) !== file.type) {
    return {
      ok: false,
      stage: "start",
      message:
        "The file name doesn’t match the picture type. Choose another picture.",
    };
  }

  if (!file.size) {
    return {
      ok: false,
      stage: "start",
      message: "This file is empty. Choose another image.",
    };
  }

  if (file.size > MEDIA_UPLOAD_MAX_BYTES) {
    return {
      ok: false,
      stage: "start",
      message: `This image is larger than ${MEDIA_UPLOAD_MAX_SIZE}.`,
    };
  }

  const [detailsError] = Object.values(mediaDetailsErrors(details));

  if (detailsError) {
    return { ok: false, stage: "start", message: detailsError };
  }

  const { operationId = crypto.randomUUID(), signal, stage } = options ?? {};
  stage?.("Checking the image…");
  const source = await readImage(file).catch(() => null);

  if (!source || source.bytes.byteLength !== file.size || signal?.aborted) {
    return {
      ok: false,
      stage: "start",
      message: "We couldn’t read the image. Choose the file again.",
    };
  }

  rememberUpload(operationId);

  const start = await attempt(() =>
    ownApiFetch("/api/cms/media/start", {
      ...jsonPost({
        operationId,
        sha256: source.sha256,
        details,
        byteSize: file.size,
        mimeType: file.type,
      }),
      signal,
    }),
  );

  if (!start) {
    return {
      ok: false,
      stage: "start",
      message: `We couldn’t confirm whether the upload started. ${NO_CONNECTION}`,
    };
  }

  if (!start.ok) {
    return {
      ok: false,
      stage: "start",
      message: await uploadRefusal(
        start,
        "We couldn’t confirm whether the upload started.",
      ),
    };
  }

  const started = await parseAnswer(start, mediaStartAnswer);

  if (!started) {
    return {
      ok: false,
      stage: "start",
      message: "We couldn’t confirm whether the upload started. Try again.",
    };
  }

  const { assetId, signedUrl } = started;

  stage?.("Sending the image…");

  const stored = await attempt(() =>
    fetch(signedUrl, {
      method: "PUT",
      headers: { "content-type": file.type },
      body: source.bytes,
      signal,
    }),
  );

  if (!stored?.ok) {
    return {
      ok: false,
      stage: "upload",
      assetId,
      message:
        "We couldn’t confirm whether the image arrived. Check your uploads.",
    };
  }

  return await finishUpload(assetId, details, options);
}

export async function deleteMediaFile(id: string): Promise<MediaDeleteOutcome> {
  const now = await askWhoEdits({ collection: "media", id });

  if (now === null) {
    return {
      ok: false,
      message: "We couldn’t check who is editing this image. Try again.",
    };
  }

  if (now !== "gone" && now.state === "another") {
    return { ok: false, message: heldByAnother(DOCUMENT_NAMES.media) };
  }

  const deleted = await runWithin(undefined, DELETE_TIME_LIMIT_MS, (signal) =>
    ownApiFetch("/api/cms/media/delete", {
      ...jsonPost({ assetId: id }),
      signal,
    }),
  );

  if (!deleted) {
    return {
      ok: false,
      message: unknownDeletion("the image"),
      isUnknown: true,
    };
  }

  if (!deleted.ok && deleted.status !== 404) {
    return {
      ok: false,
      message: await messageOf(deleted, "The image could not be deleted."),
    };
  }

  const removed = await runWithin(undefined, DELETE_TIME_LIMIT_MS, (signal) =>
    fetch(withAppBasePath(REMOVE_PATH), {
      ...jsonPost({ assetId: id }),
      credentials: "same-origin",
      signal,
    }),
  );

  if (removed?.ok) {
    const entry = await parseAnswer(removed, mediaRegistrationAnswer);

    if (entry?.id === id.toLowerCase()) {
      return { ok: true };
    }
  }

  const file = deleted.ok
    ? await parseAnswer(deleted, mediaDeletionAnswer)
    : null;

  const fallback = "We could not confirm removal from the library. Try again.";

  return {
    ok: false,
    ...(file?.assetId === id.toLowerCase() && { fileDeleted: true }),
    message:
      removed && !removed.ok ? await messageOf(removed, fallback) : fallback,
  };
}

export async function containMediaFile(
  id: string,
  reason: string,
): Promise<MediaDeleteOutcome> {
  const response = await attempt(() =>
    ownApiFetch("/api/cms/media/contain", jsonPost({ assetId: id, reason })),
  );

  if (!response) {
    return {
      ok: false,
      message: `The image could not be contained. ${NO_CONNECTION}`,
    };
  }

  if (!response.ok) {
    return {
      ok: false,
      message: await messageOf(response, "The image could not be contained."),
    };
  }

  const contained = await parseAnswer(response, mediaContainmentAnswer);

  if (contained?.assetId !== id.toLowerCase()) {
    return {
      ok: false,
      message: "We could not confirm containment. Try again.",
    };
  }

  return { ok: true };
}
