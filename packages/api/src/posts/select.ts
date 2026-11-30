import { custodyImagePath } from "@asym/database/media-address";
import { withholdPostImages } from "@asym/lib/posts/link-policy";

export const FEED_POST_SELECT =
  "id, tenant_id, missionary_id, ministry_assignment_id, title, content, media, image_url, post_type, type, visibility, status, like_count, prayer_count, fires_count, comment_count, created_at, updated_at, review_state, review_reason, worker_withheld, author_user_id";

export interface FeedPostRow extends Record<string, unknown> {
  id: string;
  worker_withheld?: boolean | null;
  author_user_id?: string | null;
  review_reason?: string | null;
}

export const FEED_POST_AUTHOR_SELECT =
  "id, author:profiles!missionary_id(id), post_author_public_name, post_author_photo";

function custodyMedia(media: unknown): unknown {
  if (!Array.isArray(media)) return media;
  return media.flatMap((item: unknown) => {
    if (!item || typeof item !== "object") return [];
    const { type, url } = item as { type?: unknown; url?: unknown };
    const path = type === "image" ? custodyImagePath(url) : null;
    return path ? [{ ...item, url: path }] : [];
  });
}

export function withheldImages(post: FeedPostRow): FeedPostRow {
  return {
    ...post,
    ...("media" in post ? { media: custodyMedia(post.media) } : {}),
    ...("image_url" in post ? { image_url: null } : {}),
    ...(typeof post.content === "string"
      ? { content: withholdPostImages(post.content) }
      : {}),
  };
}

export function forReader<T extends FeedPostRow>(
  post: T,
  userId: string,
): FeedPostRow {
  const withheld = withheldImages(post);
  if (post.author_user_id === userId) return withheld;
  const shown: FeedPostRow = { ...withheld, review_reason: null };
  delete shown.author_user_id;
  return shown;
}
