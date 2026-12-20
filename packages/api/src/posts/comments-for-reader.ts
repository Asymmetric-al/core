import { z } from "zod";

export interface CommentsForReaderRpcClient {
  rpc: (
    fn: "post_comments_for_reader",
    args: { p_post_id: string },
  ) => PromiseLike<{ data: unknown; error: unknown }>;
}

const commentForReaderSchema = z.object({
  id: z.string(),
  post_id: z.string(),
  parent_id: z.string().nullable(),
  content: z.string(),
  created_at: z.string().nullable(),
  updated_at: z.string().nullable(),
  author_name: z.string().nullable(),
  author_avatar_url: z.string().nullable(),
});

const commentsForReaderSchema = z.array(commentForReaderSchema);

export type CommentForReader = z.infer<typeof commentForReaderSchema>;

export class CommentsForReaderError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "CommentsForReaderError";
  }
}

export async function readCommentsForReader(
  client: CommentsForReaderRpcClient,
  postId: string,
): Promise<CommentForReader[]> {
  const { data, error } = await client.rpc("post_comments_for_reader", {
    p_post_id: postId,
  });

  if (error !== null && error !== undefined) {
    throw new CommentsForReaderError("post_comments_for_reader failed", {
      cause: error,
    });
  }

  const result = commentsForReaderSchema.safeParse(data);

  if (!result.success) {
    throw new CommentsForReaderError(
      Array.isArray(data)
        ? "post_comments_for_reader returned a malformed row"
        : "post_comments_for_reader returned a non-array result",
    );
  }

  return result.data;
}
