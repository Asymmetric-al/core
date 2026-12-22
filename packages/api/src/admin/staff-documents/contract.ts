import { z } from "zod";

import { FILE_KINDS } from "../../files/kinds";

export const STAFF_DOCUMENT = FILE_KINDS.staff_document;
export const STAFF_DOCUMENT_TITLE_MAX = 160;

export const startStaffDocumentSchema = z.strictObject({
  fileName: z.string().min(1).max(255),
  contentType: z.string(),
  byteSize: z.number().int().positive(),
});

export const finishStaffDocumentSchema = z.strictObject({
  title: z.string().trim().min(1).max(STAFF_DOCUMENT_TITLE_MAX),
});

export const startedStaffDocumentSchema = z.object({
  fileId: z.uuid(),
  uploadUrl: z.url(),
});

export const staffDocumentsSchema = z.object({
  documents: z.array(
    z.object({
      fileId: z.uuid(),
      title: z.string(),
      contentType: z.string(),
      byteSize: z.number(),
      addedAt: z.string(),
    }),
  ),
});

export type StaffDocument = z.infer<
  typeof staffDocumentsSchema
>["documents"][number];
