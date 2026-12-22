import { z } from "zod";

import { FILE_MESSAGES } from "../../files/commands";
import { FILE_KINDS } from "../../files/kinds";

export const STAFF_DOCUMENT = FILE_KINDS.staff_document;
export const STAFF_DOCUMENT_TITLE_MAX = 160;

const INVALID = "Invalid request.";
const EMPTY = "This file is empty.";
const NAME = FILE_MESSAGES.file_name_not_allowed;
const TITLE = FILE_MESSAGES.title_not_allowed;
const ONE_LINE = /^[^\p{Cc}\p{Cs}]*$/u;

export const startStaffDocumentSchema = z.strictObject(
  {
    fileName: z.string(NAME).min(1, NAME).max(255, NAME).regex(ONE_LINE, NAME),
    contentType: z.enum(
      STAFF_DOCUMENT.contentTypes,
      "Choose a PDF, JPEG or PNG file.",
    ),
    byteSize: z
      .number(EMPTY)
      .int(EMPTY)
      .positive(EMPTY)
      .max(STAFF_DOCUMENT.maxBytes, "This file is larger than 15 MB."),
  },
  INVALID,
);

export const finishStaffDocumentSchema = z.strictObject(
  {
    title: z
      .string(TITLE)
      .trim()
      .min(1, TITLE)
      .max(STAFF_DOCUMENT_TITLE_MAX, TITLE)
      .regex(ONE_LINE, TITLE),
  },
  INVALID,
);

export const startedStaffDocumentSchema = z.object({
  fileId: z.uuid(),
  uploadUrl: z.url({ protocol: /^https?$/ }),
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
