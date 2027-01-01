import type { AuthenticatedContext } from "@asym/auth/context";
import type { z } from "zod";

import { answerOf, CommandError } from "./commands";
import type { CommandResult } from "./commands";
import { receivingEnvironment } from "./switch";
import { ApiHttpError } from "../../shared/api-http-error";

export interface ReceivingCaller {
  tenantId: string;
  membershipId: string | null | undefined;
  actorUserId: string;
}

export const KEY_READS_MAIL =
  "This key is or was saved here for reading arriving mail. Create another key in Resend for sending.";

const NOT_ADMITTED = new Set(["42501", "22004"]);

const notAdministrator = () =>
  new ApiHttpError(
    403,
    "Tenant administrator access is required to manage the Resend connection.",
    undefined,
    "42501",
  );

export const receivingCaller = ({
  tenantId,
  assignment,
  userId,
}: Pick<
  AuthenticatedContext,
  "tenantId" | "assignment" | "userId"
>): ReceivingCaller => ({
  tenantId,
  membershipId: assignment?.assignmentId,
  actorUserId: userId,
});

export function personOf({ membershipId, actorUserId }: ReceivingCaller) {
  if (!membershipId) {
    throw notAdministrator();
  }

  return {
    p_membership_id: membershipId,
    p_actor_user_id: actorUserId,
    p_environment: receivingEnvironment(),
  };
}

export function administratorAnswer<Answer>(
  schema: z.ZodType<Answer>,
  result: CommandResult,
): Answer {
  try {
    return answerOf(schema, result);
  } catch (error) {
    throw error instanceof CommandError && NOT_ADMITTED.has(error.code)
      ? notAdministrator()
      : error;
  }
}
