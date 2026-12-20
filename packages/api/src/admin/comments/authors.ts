import { custodyImagePath } from "@asym/database/media-address";
import { z } from "zod";

import type { RequestSessionClient } from "../../shared/request-session-client";

const AUTHOR_BATCH = 150;

const authorRowSchema = z.object({
  user_id: z.string(),
  profile_id: z.string(),
  first_name: z.string().nullable(),
  last_name: z.string().nullable(),
  full_name: z.string().nullable(),
  avatar_url: z.string().nullable(),
});

export type CommentAuthor = {
  id: string;
  first_name: string | null;
  last_name: string | null;
  avatar_url: string | null;
  full_name: string;
};

export async function readCommentAuthors(
  client: RequestSessionClient,
  userIds: string[],
): Promise<Map<string, CommentAuthor>> {
  const authors = new Map<string, CommentAuthor>();

  for (let start = 0; start < userIds.length; start += AUTHOR_BATCH) {
    const { data, error } = await client.rpc("admin_comment_authors", {
      p_user_ids: userIds.slice(start, start + AUTHOR_BATCH),
    });

    if (error) {
      throw new Error(error.message);
    }

    for (const row of z.array(authorRowSchema).parse(data ?? [])) {
      authors.set(row.user_id, {
        id: row.profile_id,
        first_name: row.first_name,
        last_name: row.last_name,
        avatar_url:
          row.avatar_url && !custodyImagePath(row.avatar_url)
            ? row.avatar_url
            : null,
        full_name:
          row.full_name?.trim() ||
          [row.first_name, row.last_name].filter(Boolean).join(" ").trim(),
      });
    }
  }

  return authors;
}
