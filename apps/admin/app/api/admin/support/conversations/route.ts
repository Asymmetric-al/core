import {
  listSupportConversationWindow,
  withSupportHubAccess,
  toApiErrorResponse,
} from "@asym/api/admin/support-hub";
import { z } from "zod";

const statusFilterSchema = z.enum([
  "open",
  "pending",
  "snoozed",
  "resolved",
  "all",
]);

export async function GET(request: Request) {
  return await withSupportHubAccess(request, async () => {
    try {
      const url = new URL(request.url);
      const rawStatus = url.searchParams.get("status");

      const status =
        rawStatus === null || rawStatus === ""
          ? undefined
          : statusFilterSchema.parse(rawStatus);

      const { conversations, truncated, limit } =
        await listSupportConversationWindow({
          inboxId: url.searchParams.get("inboxId") ?? undefined,
          status,
          assigneeAgentId: url.searchParams.get("assigneeAgentId") ?? undefined,
          q: url.searchParams.get("q") ?? undefined,
          labelSlugs:
            url.searchParams.get("labels")?.split(",").filter(Boolean) ??
            undefined,
        });

      return Response.json({ conversations, truncated, limit });
    } catch (error) {
      return toApiErrorResponse(error, "Failed to list support conversations.");
    }
  });
}
