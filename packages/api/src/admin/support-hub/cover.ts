import { z } from "zod";

import { setsUpAddresses } from "./address-setup";
import { supportCoverAnswer } from "./answers";
import type { SupportCover } from "./answers";
import { commandAnswer, SupportConflictError } from "./conflict";
import type { SupportCommandPorts } from "./conflict";
import { requireRequestsOn, takesRequests } from "./recorded-request";
import type {
  createSupportInboxSchema,
  saveInboxCoverSchema,
  setSupportAgentSchema,
} from "./schemas";

const COVER_REFUSALS = {
  empty: "Choose at least one person.",
  changed:
    "Somebody else changed who covers this inbox. Look at it again, then save.",
  unavailable:
    "One of these people isn’t a support agent any more. Look at the list again, then save.",
} as const;

const AGENT_REFUSALS = {
  unavailable: "This person can’t work in Support Hub any more.",
  incomplete:
    "This person has no name or no email address that Support Hub may show, so they can’t answer anyone.",
  address_taken:
    "An older support agent has the email address of this person. Core can’t tell whether it’s the same person.",
} as const;

const INBOX_REFUSALS = {
  empty: "Choose at least one person.",
  name_taken: "There is already an inbox with this name.",
  unavailable:
    "One of these people isn’t a support agent any more. Look at the list again, then save.",
} as const;

const storedCover = supportCoverAnswer.omit({ takesRequests: true });
const saved = storedCover.extend({ outcome: z.literal("saved") });

const savedCover = z.union([
  saved,
  z.object({ outcome: z.enum(["empty", "changed", "unavailable"]) }),
]);

const savedInbox = z.union([
  saved,
  z.object({ outcome: z.enum(["empty", "name_taken", "unavailable"]) }),
]);

const savedAgent = z.union([
  saved,
  z.object({ outcome: z.enum(["unavailable", "incomplete", "address_taken"]) }),
]);

function toCover(answer: z.input<typeof storedCover>): SupportCover {
  return { ...storedCover.parse(answer), takesRequests: takesRequests() };
}

export async function readSupportCover({
  session,
  tenantId,
}: SupportCommandPorts): Promise<SupportCover> {
  return toCover(
    commandAnswer(
      "read_support_cover",
      storedCover,
      await session.rpc("read_support_cover", { p_tenant_id: tenantId }),
    ),
  );
}

export async function saveInboxCover(
  { session, tenantId }: SupportCommandPorts,
  inboxId: string,
  {
    requestId,
    userIds,
    expectedUserIds,
  }: z.output<typeof saveInboxCoverSchema>,
): Promise<SupportCover> {
  const answer = commandAnswer(
    "set_support_inbox_cover",
    savedCover,
    await session.rpc("set_support_inbox_cover", {
      p_tenant_id: tenantId,
      p_request_id: requestId,
      p_inbox_id: inboxId,
      p_user_ids: userIds,
      p_expected_user_ids: expectedUserIds,
    }),
  );

  if (answer.outcome !== "saved") {
    throw new SupportConflictError(
      `cover_${answer.outcome}`,
      COVER_REFUSALS[answer.outcome],
    );
  }

  return toCover(answer);
}

export async function setSupportAgent(
  { session, tenantId }: SupportCommandPorts,
  { requestId, userId, isAgent }: z.output<typeof setSupportAgentSchema>,
): Promise<SupportCover> {
  const answer = commandAnswer(
    "set_support_agent",
    savedAgent,
    await session.rpc("set_support_agent", {
      p_tenant_id: tenantId,
      p_request_id: requestId,
      p_user_id: userId,
      p_active: isAgent,
    }),
  );

  if (answer.outcome !== "saved") {
    throw new SupportConflictError(
      `agent_${answer.outcome}`,
      AGENT_REFUSALS[answer.outcome],
    );
  }

  return toCover(answer);
}

export async function createSupportInbox(
  { session, tenantId }: SupportCommandPorts,
  { requestId, name, userIds }: z.output<typeof createSupportInboxSchema>,
): Promise<SupportCover> {
  if (!setsUpAddresses()) {
    requireRequestsOn();
  }

  const answer = commandAnswer(
    "create_support_inbox",
    savedInbox,
    await session.rpc("create_support_inbox", {
      p_tenant_id: tenantId,
      p_request_id: requestId,
      p_name: name,
      p_user_ids: userIds,
    }),
  );

  if (answer.outcome !== "saved") {
    throw new SupportConflictError(
      `inbox_${answer.outcome}`,
      INBOX_REFUSALS[answer.outcome],
    );
  }

  return toCover(answer);
}
