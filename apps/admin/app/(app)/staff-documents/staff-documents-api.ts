import {
  STAFF_DOCUMENT,
  staffDocumentsSchema,
  startedStaffDocumentSchema,
} from "@asym/api/admin/staff-documents/contract";
import type { StaffDocument } from "@asym/api/admin/staff-documents/contract";
import { ownApiFetch } from "@asym/database/own-api";
import { z } from "zod";

const ROUTE = "/api/admin/staff-documents";
const TRY_AGAIN = "Something went wrong. Try again.";
const refusalSchema = z.object({ error: z.string() });

export const STAFF_DOCUMENTS_QUERY_KEY = ["admin", "staff-documents"] as const;
export const STAFF_DOCUMENT_ACCEPT = STAFF_DOCUMENT.contentTypes.join(",");

export class StaffDocumentError extends Error {
  override readonly name = "StaffDocumentError";
}

export const staffDocumentPath = (fileId: string) => `${ROUTE}/${fileId}`;

export function staffDocumentProblem(cause: Error | null): string | null {
  if (!cause) {
    return null;
  }

  return cause instanceof StaffDocumentError ? cause.message : TRY_AGAIN;
}

async function accepted(response: Response): Promise<Response> {
  if (response.ok) {
    return response;
  }

  const refusal = refusalSchema.safeParse(
    await response.json().catch(() => null),
  );

  throw new StaffDocumentError(
    refusal.success && response.status < 500 ? refusal.data.error : TRY_AGAIN,
  );
}

const jsonPost = (body: z.core.util.JSONType): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

export async function loadStaffDocuments(
  signal: AbortSignal,
): Promise<StaffDocument[]> {
  const response = await accepted(await ownApiFetch(ROUTE, { signal }));

  return staffDocumentsSchema.parse(await response.json()).documents;
}

function fileProblem(file: File | null): string | null {
  if (!file) {
    return "Choose a file.";
  }

  if (!STAFF_DOCUMENT.contentTypes.some((type) => type === file.type)) {
    return "Choose a PDF, JPEG or PNG file.";
  }

  if (file.size === 0) {
    return "This file is empty.";
  }

  return file.size > STAFF_DOCUMENT.maxBytes
    ? "This file is larger than 15 MB."
    : null;
}

export async function addStaffDocument({
  file,
  title,
}: {
  file: File | null;
  title: string;
}): Promise<void> {
  const problem = fileProblem(file);

  if (!file || problem !== null) {
    throw new StaffDocumentError(problem ?? TRY_AGAIN);
  }

  if (title.trim() === "") {
    throw new StaffDocumentError("Enter a title.");
  }

  const start = await accepted(
    await ownApiFetch(
      ROUTE,
      jsonPost({
        fileName: file.name,
        contentType: file.type,
        byteSize: file.size,
      }),
    ),
  );

  const { fileId, uploadUrl } = startedStaffDocumentSchema.parse(
    await start.json(),
  );

  const stored = await fetch(uploadUrl, {
    method: "PUT",
    headers: { "content-type": file.type },
    body: file,
  });

  if (!stored.ok) {
    throw new StaffDocumentError("The file could not be stored. Try again.");
  }

  await accepted(
    await ownApiFetch(
      staffDocumentPath(fileId),
      jsonPost({ title: title.trim() }),
    ),
  );
}

export async function removeStaffDocument(fileId: string): Promise<void> {
  await accepted(
    await ownApiFetch(staffDocumentPath(fileId), { method: "DELETE" }),
  );
}
