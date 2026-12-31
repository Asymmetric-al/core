import { supportHubAdapter } from "../adapter";
import { listSupportMoves } from "../adapter/supabase";
import { resolveCurrentSupportAgentId } from "../route-helpers";

import type { SupportConversationFilter } from "../adapter";
import type { SupportHubContext } from "../route-helpers";

/**
 * Reads a filtered conversation list through the live adapter, scoped to the
 * bound request tenant. Access checks happen in the route handler
 * (`withSupportHubAccess`), not here.
 */
export async function listSupportConversations(
  filter: SupportConversationFilter = {},
) {
  return await supportHubAdapter.conversations.list(filter);
}

export async function listSupportConversationWindow(
  filter: SupportConversationFilter = {},
) {
  return await supportHubAdapter.conversations.listWindow(filter);
}

export async function listSupportConversationsFor(
  person: SupportHubContext,
  filter: SupportConversationFilter = {},
) {
  return await supportHubAdapter.conversations.listWindow(
    filter,
    async () => await resolveCurrentSupportAgentId(person),
  );
}

export async function countSupportConversations() {
  return await supportHubAdapter.conversations.count();
}

export async function getSupportConversation(id: string) {
  const conversation = await supportHubAdapter.conversations.get(id);

  if (!conversation) {
    return null;
  }

  return {
    ...conversation,
    moves: await listSupportMoves({ conversationId: id }),
  };
}

export async function listSupportConversationMessages(conversationId: string) {
  return await supportHubAdapter.conversations.listMessages(conversationId);
}
