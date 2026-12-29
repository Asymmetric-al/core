import type { z } from "zod";

import type { CommandRefusal } from "../posts/command-client";
import { ApiHttpError } from "../shared/api-http-error";
import { FILES_CLOSED } from "./uploads-closed";

export const FILE_MESSAGES = {
  file_uploads_closed: FILES_CLOSED,
  file_type_not_allowed: "This type of file can’t be stored here.",
  file_size_not_allowed: "This file is empty or too large.",
  file_name_not_allowed: "This file name can’t be used. Rename the file.",
  too_many_unfinished_uploads:
    "You have 20 uploads that are not saved yet. Save them first, or try again in three hours.",
  file_not_checked: "This upload has ended. Upload the file again.",
  file_already_kept: "This file is already saved.",
  file_changed: "This upload changed while it was checked. Upload it again.",
  hold_reason_not_allowed: "Enter a reason of 1 to 500 characters.",
} as const;

export function isKnownRefusal(
  message: string | undefined,
): message is keyof typeof FILE_MESSAGES {
  return message !== undefined && Object.hasOwn(FILE_MESSAGES, message);
}

export function fileFault(reason: string): ApiHttpError {
  return new ApiHttpError(
    500,
    "A private file command failed.",
    undefined,
    undefined,
    { cause: new Error(reason) },
  );
}

export function fileNotPermitted(): ApiHttpError {
  return new ApiHttpError(
    403,
    "You do not have permission to perform this action.",
  );
}

export function fileNotFound(): ApiHttpError {
  return new ApiHttpError(404, "File not found.");
}

export function fileRefusal(error: CommandRefusal): ApiHttpError {
  if (error.code === "42501") {
    return fileNotPermitted();
  }

  if (error.code === "P0002") {
    return fileNotFound();
  }

  if (isKnownRefusal(error.message)) {
    return new ApiHttpError(
      error.code === "55000" ? 409 : 400,
      FILE_MESSAGES[error.message],
      undefined,
      error.message,
    );
  }

  return fileFault(`The database answered ${error.code ?? "without a code"}.`);
}

export function fileAnswer<T>(
  { data, error }: { data: unknown; error: CommandRefusal | null },
  answer: z.ZodType<T>,
): T {
  if (error) {
    throw fileRefusal(error);
  }

  const parsed = answer.safeParse(data);

  if (!parsed.success) {
    throw fileFault("The database gave an answer of another shape.");
  }

  return parsed.data;
}
