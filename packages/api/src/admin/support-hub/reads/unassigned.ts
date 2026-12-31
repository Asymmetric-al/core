import { SUPPORT_CONVERSATION_STATUSES } from "@asym/database/collections/support-hub.schema";
import { z } from "zod";

import { decodeBase64Url, encodeBase64Url } from "../../shared/list-query";
import { supportHubAdapter } from "../adapter";

const statusSchema = z.enum(SUPPORT_CONVERSATION_STATUSES);

const cursorSchema = z
  .string()
  .transform((value, context) => {
    try {
      return z.json().parse(JSON.parse(decodeBase64Url(value)));
    } catch {
      context.addIssue("The page cursor does not fit this list.");

      return z.NEVER;
    }
  })
  .pipe(
    z.strictObject({
      updatedAt: z.iso.datetime({ offset: true }),
      id: z.string().min(1),
    }),
  );

export async function listUnassignedSupportConversations(
  searchParams: URLSearchParams,
) {
  const status = searchParams.get("status") || "all";
  const labelSlugs = searchParams.getAll("label").filter(Boolean);
  const cursor = searchParams.get("cursor");

  const { next, ...page } =
    await supportHubAdapter.conversations.listUnassigned({
      status: status === "all" ? null : statusSchema.parse(status),
      inboxId: searchParams.get("inboxId") || null,
      labelSlugs: labelSlugs.length > 0 ? labelSlugs : null,
      term: searchParams.get("q")?.trim() || null,
      after: cursor ? cursorSchema.parse(cursor) : null,
    });

  return {
    ...page,
    nextCursor: next && encodeBase64Url(JSON.stringify(next)),
  };
}
