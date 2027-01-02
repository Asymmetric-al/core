import { z } from "zod";

export const WEB_STUDIO_SAVE_KEY_HEADER = "x-asym-web-studio-save-key";

export const WEB_STUDIO_RECEIPT_CHECKED_HEADER =
  "x-asym-web-studio-receipt-checked";

export const WEB_STUDIO_ACKNOWLEDGED_AT_HEADER =
  "x-asym-web-studio-acknowledged-at";

export const saveKeySchema = z.guid().lowercase();

export const SAVE_IN_PROGRESS = {
  status: 503,
  data: { code: "save_in_progress" },
  message: "This save is still in progress. Try again shortly.",
} as const;

export const SAVE_KEY_USED = {
  status: 409,
  data: { code: "save_key_used" },
  message: "This request was already used for a different change.",
} as const;

export const SAVED_DOCUMENT_GONE = {
  status: 410,
  data: { code: "saved_document_gone" },
  message: "This was saved and has since been deleted.",
} as const;

export const INVALID_SAVE_KEY = {
  status: 400,
  data: { code: "invalid_save_key" },
  message: "A save needs a valid key and one document.",
} as const;
