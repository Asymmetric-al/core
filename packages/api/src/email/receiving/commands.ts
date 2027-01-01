import type { Json } from "@asym/database/types";
import type { z } from "zod";

import { withoutAddress } from "../address";

export interface CommandResult {
  data: Json;
  error: { code: string } | null;
}

export class CommandError extends Error {
  readonly code: string;

  constructor(code: string) {
    super("A receiving command failed.");
    this.name = "CommandError";
    this.code = code;
  }
}

export function answerOf<Answer>(
  schema: z.ZodType<Answer>,
  { data, error }: CommandResult,
): Answer {
  if (error) {
    throw new CommandError(error.code);
  }

  const answer = schema.safeParse(data);

  if (!answer.success) {
    throw new CommandError("unreadable_answer");
  }

  return answer.data;
}

export function reportCause(what: string, cause: unknown): void {
  console.error(
    what,
    cause instanceof CommandError
      ? { code: cause.code }
      : {
          message: withoutAddress(
            cause instanceof Error ? cause.message : String(cause),
          ),
        },
  );
}
