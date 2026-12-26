import type { SupportConversation } from "@asym/database/hooks";
import { hashKey } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";

import { supportHubQueryKeys } from "./query-keys";

interface ConversationList {
  conversations: SupportConversation[];
}

export function forgetSupportConversation(
  client: QueryClient,
  conversationId: string,
) {
  const reads = [
    supportHubQueryKeys.conversation(conversationId),
    supportHubQueryKeys.messages(conversationId),
  ];

  for (const queryKey of reads) {
    client.getQueryCache().find({ queryKey, exact: true })?.setState({
      data: undefined,
      dataUpdatedAt: 0,
      error: null,
      status: "pending",
    });
  }

  client.removeQueries({
    queryKey: supportHubQueryKeys.root,
    type: "inactive",
  });
  client.setQueryData<ConversationList>(
    supportHubQueryKeys.conversations,
    (list) =>
      list && {
        ...list,
        conversations: list.conversations.filter(
          ({ id }) => id !== conversationId,
        ),
      },
  );
  client
    .invalidateQueries({
      queryKey: supportHubQueryKeys.root,
      predicate: ({ queryKey }) =>
        !reads.some((read) => hashKey(read) === hashKey(queryKey)),
    })
    .catch(globalThis.reportError);
}
