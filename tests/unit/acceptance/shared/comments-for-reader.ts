import type pg from "pg";

import { readRow, readText } from "../../../fixtures/pg-results";

export type ReaderComment = {
  id: string;
  author_name: string | null;
  author_avatar_url: string | null;
};

export type CommentAuthor = {
  user_id: string;
  display_name: string | null;
  avatar_url: string | null;
};

export const commentsForReaderSql = (post: string) =>
  `select id::text as id, author_name, author_avatar_url from public.post_comments_for_reader('${post}'::uuid) order by created_at, id`;

function readOptionalText(value: unknown) {
  return value === null ? null : readText(value);
}

function readReaderComment(value: unknown): ReaderComment {
  const row = readRow(value);

  return {
    id: readText(row.id),
    author_name: readOptionalText(row.author_name),
    author_avatar_url: readOptionalText(row.author_avatar_url),
  };
}

export async function commentAuthorsOf(
  db: pg.Client,
  rows: readonly unknown[],
): Promise<CommentAuthor[]> {
  const comments = rows.map(readReaderComment);

  if (comments.length === 0) {
    return [];
  }

  const owners = await db.query<{ id: string; user_id: string | null }>(
    "select id::text as id, user_id::text as user_id from public.post_comments where id = any($1::uuid[])",
    [comments.map((comment) => comment.id)],
  );

  const ownerOf = new Map(owners.rows.map((row) => [row.id, row.user_id]));
  const authors = new Map<string, CommentAuthor>();

  for (const comment of comments) {
    const user = ownerOf.get(comment.id);

    if (user && !authors.has(user)) {
      authors.set(user, {
        user_id: user,
        display_name: comment.author_name,
        avatar_url: comment.author_avatar_url,
      });
    }
  }

  return [...authors.values()].sort((a, b) =>
    a.user_id.localeCompare(b.user_id),
  );
}

export async function asCommentAuthors<
  R extends { rows?: readonly Record<string, unknown>[] | null },
>(
  db: pg.Client,
  result: R,
  keys: readonly (keyof CommentAuthor)[] = [
    "user_id",
    "display_name",
    "avatar_url",
  ],
) {
  const authors = await commentAuthorsOf(db, result.rows ?? []);

  return {
    ...result,
    rows: authors.map((author) =>
      Object.fromEntries(keys.map((key) => [key, author[key]])),
    ),
  };
}
