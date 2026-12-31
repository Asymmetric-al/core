import type { supportUnassignedConversationsAnswer } from "@asym/api/admin/support-hub/answers";
import type { SupportConversation } from "@asym/database/hooks";
import { hashKey } from "@tanstack/react-query";
import type {
  InfiniteData,
  Query,
  QueryClient,
  QueryKey,
} from "@tanstack/react-query";
import { z } from "zod";

import { isSupportTransferredError } from "./api-client";
import { supportHubQueryKeys } from "./query-keys";

interface ConversationList {
  conversations: SupportConversation[];
  restOfMine?: SupportConversation[] | undefined;
}

type UnassignedPages = InfiniteData<
  z.output<typeof supportUnassignedConversationsAnswer>
>;

function withoutConversation(list: UnassignedPages, conversationId: string) {
  const status = list.pages
    .flatMap((page) => page.conversations)
    .find(({ id }) => id === conversationId)?.status;

  if (!status || status === "resolved") {
    return list;
  }

  const oneLess = (count: number) => Math.max(0, count - 1);

  return {
    ...list,
    pages: list.pages.map((page) => ({
      ...page,
      conversations: page.conversations.filter(
        ({ id }) => id !== conversationId,
      ),
      total: oneLess(page.total),
      byStatus: { ...page.byStatus, [status]: oneLess(page.byStatus[status]) },
    })),
  };
}

function readsOf(conversationId: string): QueryKey[] {
  return [
    supportHubQueryKeys.conversation(conversationId),
    supportHubQueryKeys.messages(conversationId),
    supportHubQueryKeys.replyDesk(conversationId),
  ];
}

export function leaveSupportConversation(
  client: QueryClient,
  conversationId: string,
) {
  for (const queryKey of readsOf(conversationId)) {
    client.removeQueries({ queryKey, exact: true });
  }
}

export function forgetSupportConversation(
  client: QueryClient,
  conversationId: string,
  answering?: QueryKey,
) {
  const reads = readsOf(conversationId);

  const isAboutSomethingElse = ({ queryKey }: Pick<Query, "queryKey">) =>
    !reads.some((read) => hashKey(read) === hashKey(queryKey));

  const isAnswering = ({ queryKey }: Pick<Query, "queryKey">) =>
    answering !== undefined && hashKey(answering) === hashKey(queryKey);

  client
    .cancelQueries(
      {
        queryKey: supportHubQueryKeys.root,
        type: "active",
        predicate: (query) => !isAnswering(query),
      },
      { revert: false, silent: true },
    )
    .catch(globalThis.reportError);

  for (const queryKey of reads) {
    const query = client.getQueryCache().find({ queryKey, exact: true });

    if (
      query &&
      (isAnswering(query) || isSupportTransferredError(query.state.error))
    ) {
      query.setState({ data: undefined, dataUpdatedAt: 0 });

      continue;
    }

    query?.setState({
      data: undefined,
      dataUpdatedAt: 0,
      error: null,
      status: "pending",
      fetchStatus: "idle",
    });
  }

  const aboutIt = z.object({ conversationId: z.literal(conversationId) });
  const writes = client.getMutationCache();

  for (const write of writes.getAll()) {
    if (aboutIt.safeParse(write.state.variables).success) {
      writes.remove(write);
    }
  }

  client.removeQueries({
    queryKey: supportHubQueryKeys.root,
    type: "inactive",
    predicate: (query) =>
      query.getObserversCount() === 0 || query.state.data !== undefined,
  });

  const histories = client.getQueryCache().findAll({
    queryKey: supportHubQueryKeys.inboxes,
    predicate: ({ queryKey }) => queryKey.at(-1) === "moves",
  });

  for (const history of histories) {
    const moves: unknown = history.state.data;

    if (Array.isArray(moves)) {
      history.setState({
        data: moves.filter((move) => !aboutIt.safeParse(move).success),
      });
    }
  }

  const isAnother = ({ id }: SupportConversation) => id !== conversationId;

  client.setQueryData<ConversationList>(
    supportHubQueryKeys.conversations,
    (list) =>
      list && {
        ...list,
        conversations: list.conversations.filter(isAnother),
        restOfMine: list.restOfMine?.filter(isAnother),
      },
  );
  client.setQueriesData<UnassignedPages>(
    { queryKey: supportHubQueryKeys.unassignedAll },
    (list) => list && withoutConversation(list, conversationId),
  );
  client
    .invalidateQueries({
      queryKey: supportHubQueryKeys.root,
      predicate: isAboutSomethingElse,
    })
    .catch(globalThis.reportError);
}
