export interface CommentsForReaderRpcClient {
  rpc(
    fn: "post_comments_for_reader",
    args: { p_post_id: string },
  ): PromiseLike<{ data: unknown; error: unknown }>;
}

export interface CommentForReader {
  id: string;
  post_id: string;
  parent_id: string | null;
  content: string;
  created_at: string | null;
  updated_at: string | null;
  author_name: string | null;
  author_avatar_url: string | null;
}

export class CommentsForReaderError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "CommentsForReaderError";
  }
}

const nullableText = (value: unknown): value is string | null =>
  value === null || typeof value === "string";

export async function readCommentsForReader(
  client: CommentsForReaderRpcClient,
  postId: string,
): Promise<CommentForReader[]> {
  const { data, error } = await client.rpc("post_comments_for_reader", {
    p_post_id: postId,
  });
  if (error) {
    throw new CommentsForReaderError("post_comments_for_reader failed", {
      cause: error,
    });
  }
  if (!Array.isArray(data)) {
    throw new CommentsForReaderError(
      "post_comments_for_reader returned a non-array result",
    );
  }
  return (data as unknown[]).map((row) => {
    const record = (row ?? {}) as Record<string, unknown>;
    if (
      typeof record.id !== "string" ||
      typeof record.post_id !== "string" ||
      !nullableText(record.parent_id) ||
      typeof record.content !== "string" ||
      !nullableText(record.created_at) ||
      !nullableText(record.updated_at) ||
      !nullableText(record.author_name) ||
      !nullableText(record.author_avatar_url)
    ) {
      throw new CommentsForReaderError(
        "post_comments_for_reader returned a malformed row",
      );
    }
    return {
      id: record.id,
      post_id: record.post_id,
      parent_id: record.parent_id,
      content: record.content,
      created_at: record.created_at,
      updated_at: record.updated_at,
      author_name: record.author_name,
      author_avatar_url: record.author_avatar_url,
    };
  });
}
