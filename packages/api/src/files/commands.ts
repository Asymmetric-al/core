import type { z } from "zod";

import type { CommandRefusal } from "../posts/command-client";
import { ApiHttpError } from "../shared/api-http-error";

const MESSAGES = {
  file_type_not_allowed: "This type of file can’t be stored here.",
  file_size_not_allowed: "This file is empty or too large.",
  file_name_not_allowed: "This file name can’t be used. Rename the file.",
  title_not_allowed: "Enter a title of 1 to 160 characters.",
  file_not_checked: "This upload has ended. Upload the file again.",
  file_in_use: "This file is in use, so it can’t be removed.",
} as const;

function isKnownRefusal(
  message: string | undefined,
): message is keyof typeof MESSAGES {
  return message !== undefined && Object.hasOwn(MESSAGES, message);
}

export function fileRefusal(error: CommandRefusal): Error {
  if (error.code === "42501") {
    return new ApiHttpError(
      403,
      "You do not have permission to perform this action.",
    );
  }

  if (error.code === "P0002") {
    return new ApiHttpError(404, "File not found.");
  }

  if (isKnownRefusal(error.message)) {
    return new ApiHttpError(
      error.code === "55000" ? 409 : 400,
      MESSAGES[error.message],
      undefined,
      error.message,
    );
  }

  return new Error("A private file command failed.", { cause: error });
}

export function fileAnswer<T>(
  { data, error }: { data: unknown; error: CommandRefusal | null },
  answer: z.ZodType<T>,
): T {
  if (error) {
    throw fileRefusal(error);
  }

  return answer.parse(data);
}
