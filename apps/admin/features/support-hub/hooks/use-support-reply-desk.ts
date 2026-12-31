"use client";

import { supportReplyDeskAnswer } from "@asym/api/admin/support-hub/answers";
import { useQuery } from "@tanstack/react-query";

import {
  supportApiQueryDefaults,
  supportInboxGet,
  supportInboxRefresh,
} from "../lib/api-client";
import { supportHubQueryKeys } from "../lib/query-keys";

export function useSupportReplyDesk(conversationId: string) {
  return useQuery({
    queryKey: supportHubQueryKeys.replyDesk(conversationId),
    queryFn: (context) =>
      supportInboxGet(
        context,
        `/api/admin/support/conversations/${conversationId}/email-reply`,
        supportReplyDeskAnswer,
      ),
    ...supportApiQueryDefaults,
    ...supportInboxRefresh,
    refetchInterval: (desk) =>
      desk.state.data?.enabled === false
        ? false
        : supportInboxRefresh.refetchInterval(desk),
    refetchOnWindowFocus: (desk) =>
      desk.state.data?.enabled === false ? false : "always",
  });
}
