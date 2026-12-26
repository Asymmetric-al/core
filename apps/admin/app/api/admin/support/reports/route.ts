import {
  listSupportConversationMessages,
  listSupportConversationWindow,
  withSupportHubAccess,
  toApiErrorResponse,
} from "@asym/api/admin/support-hub";

const MESSAGE_READS_IN_FLIGHT = 20;

async function listMessagesInGroups(conversationIds: readonly string[]) {
  const messages: Awaited<ReturnType<typeof listSupportConversationMessages>> =
    [];

  for (
    let start = 0;
    start < conversationIds.length;
    start += MESSAGE_READS_IN_FLIGHT
  ) {
    const group = await Promise.all(
      conversationIds
        .slice(start, start + MESSAGE_READS_IN_FLIGHT)
        .map((id) => listSupportConversationMessages(id)),
    );

    for (const threadMessages of group) {
      for (const message of threadMessages) {
        messages.push(message);
      }
    }
  }

  return messages;
}

/**
 * Phase 7 report endpoint — returns the raw conversations + messages the
 * Phase 6 aggregator (`apps/admin/features/support-hub/lib/report-aggregations.ts`)
 * needs to compute a `SupportReportSeries`. The UI continues to call the
 * pure aggregator client-side for now; this endpoint lets server-side
 * consumers (Phase 8 inbound runtime, future scheduled exports) get the
 * same shape without going through the TanStack DB collections.
 */
export async function GET(request: Request) {
  return await withSupportHubAccess(request, async () => {
    try {
      const url = new URL(request.url);
      const conversationId = url.searchParams.get("conversationId");

      const { conversations, truncated, limit } =
        await listSupportConversationWindow({});

      const messages = conversationId
        ? await listSupportConversationMessages(conversationId)
        : await listMessagesInGroups(
            conversations.map((conversation) => conversation.id),
          );

      return Response.json({ conversations, messages, truncated, limit });
    } catch (error) {
      return toApiErrorResponse(error, "Failed to load report data.");
    }
  });
}
