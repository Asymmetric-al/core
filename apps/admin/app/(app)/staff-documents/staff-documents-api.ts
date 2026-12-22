import {
  STAFF_DOCUMENT,
  finishStaffDocumentSchema,
  staffDocumentsSchema,
  startStaffDocumentSchema,
  startedStaffDocumentSchema,
} from "@asym/api/admin/staff-documents/contract";
import type { StaffDocument } from "@asym/api/admin/staff-documents/contract";
import { ownApiFetch } from "@asym/database/own-api";
import { z } from "zod";

const ROUTE = "/api/admin/staff-documents";
const TRY_AGAIN = "Something went wrong. Try again.";

const refusalSchema = z.object({
  error: z.string(),
  code: z.string().optional(),
});

export const STAFF_DOCUMENTS_QUERY_KEY = ["admin", "staff-documents"] as const;
export const STAFF_DOCUMENT_ACCEPT = STAFF_DOCUMENT.contentTypes.join(",");

export type StaffDocumentField = "file" | "title";

export class StaffDocumentError extends Error {
  override readonly name = "StaffDocumentError";
  readonly field: StaffDocumentField | null;
  readonly uploadEnded: boolean;

  constructor(
    message: string,
    {
      field = null,
      uploadEnded = false,
    }: { field?: StaffDocumentField | null; uploadEnded?: boolean } = {},
  ) {
    super(message);
    this.field = field;
    this.uploadEnded = uploadEnded;
  }
}

export const staffDocumentPath = (fileId: string) => `${ROUTE}/${fileId}`;

export function staffDocumentProblem(cause: Error | null): string | null {
  if (!cause) {
    return null;
  }

  return cause instanceof StaffDocumentError ? cause.message : TRY_AGAIN;
}

function fieldOf(code: string | undefined): StaffDocumentField | null {
  if (code === "title_not_allowed") {
    return "title";
  }

  return code?.startsWith("file_") ? "file" : null;
}

async function accepted(response: Response): Promise<Response> {
  if (response.ok) {
    return response;
  }

  const refused = response.status < 500;

  const refusal = refusalSchema.safeParse(
    await response.json().catch(() => null),
  );

  throw refusal.success && refused
    ? new StaffDocumentError(refusal.data.error, {
        field: fieldOf(refusal.data.code),
        uploadEnded: refusal.data.code !== "already_added",
      })
    : new StaffDocumentError(TRY_AGAIN, { uploadEnded: refused });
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

export interface NewStaffDocument {
  file: File;
  title: string;
}

function checked<T>(
  schema: z.ZodType<T>,
  value: z.core.util.JSONType,
  field: StaffDocumentField,
): T {
  const result = schema.safeParse(value);

  if (!result.success) {
    throw new StaffDocumentError(result.error.issues[0]?.message ?? TRY_AGAIN, {
      field,
    });
  }

  return result.data;
}

const uploadOf = (file: File) => ({
  fileName: file.name,
  contentType: file.type,
  byteSize: file.size,
});

export function checkStaffDocument(
  file: File | null,
  title: string,
): NewStaffDocument {
  if (!file) {
    throw new StaffDocumentError("Choose a file.", { field: "file" });
  }

  checked(startStaffDocumentSchema, uploadOf(file), "file");

  return {
    file,
    title: checked(finishStaffDocumentSchema, { title }, "title").title,
  };
}

async function uploadFile(file: File): Promise<string> {
  const start = await accepted(
    await ownApiFetch(ROUTE, jsonPost(uploadOf(file))),
  );

  const { fileId, uploadUrl } = startedStaffDocumentSchema.parse(
    await start.json(),
  );

  const stored = await fetch(uploadUrl, {
    method: "PUT",
    credentials: "omit",
    headers: { "content-type": file.type },
    body: file,
  });

  if (!stored.ok) {
    throw new StaffDocumentError("The file could not be stored. Try again.");
  }

  return fileId;
}

export function createStaffDocumentAdder() {
  let uploaded: { file: File; fileId: string } | null = null;

  return async ({ file, title }: NewStaffDocument): Promise<void> => {
    if (uploaded?.file !== file) {
      uploaded = { file, fileId: await uploadFile(file) };
    }

    try {
      await accepted(
        await ownApiFetch(
          staffDocumentPath(uploaded.fileId),
          jsonPost({ title }),
        ),
      );
    } catch (error) {
      if (error instanceof StaffDocumentError && error.uploadEnded) {
        uploaded = null;
      }

      throw error;
    }
  };
}

export async function removeStaffDocument(fileId: string): Promise<void> {
  const response = await ownApiFetch(staffDocumentPath(fileId), {
    method: "DELETE",
  });

  if (response.status !== 404) {
    await accepted(response);
  }
}
