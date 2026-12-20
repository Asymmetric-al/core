import { custodyImagePath } from "@asym/database/media-address";
import type { Json, JsonObject } from "@asym/database/types";
import { withholdPostImages } from "@asym/lib/posts/link-policy";

export const FEED_POST_SELECT =
  "id, tenant_id, ministry_assignment_id, title, content, media, image_url, post_type, type, visibility, status, like_count, prayer_count, fires_count, comment_count, created_at, updated_at, review_state, review_reason, worker_withheld, author_user_id";

export interface FeedPostRow {
  id: string;
  tenant_id?: string | null;
  ministry_assignment_id?: string | null;
  title?: string | null;
  content?: string | null;
  media?: Json | null;
  image_url?: string | null;
  post_type?: string | null;
  type?: string | null;
  visibility?: string | null;
  status?: string | null;
  like_count?: number | null;
  prayer_count?: number | null;
  fires_count?: number | null;
  comment_count?: number | null;
  created_at?: string | null;
  updated_at?: string | null;
  review_state?: string | null;
  review_reason?: string | null;
  worker_withheld?: boolean | null;
  author_user_id?: string | null;
}

function isJsonObject(value: Json): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isString(value: string | null | undefined): value is string {
  return typeof value === "string";
}

function custodyMedia(media: Json | null | undefined): Json | null | undefined {
  if (!Array.isArray(media)) {
    return media;
  }

  return media.flatMap((item) => {
    if (!isJsonObject(item)) {
      return [];
    }

    const path = item.type === "image" ? custodyImagePath(item.url) : null;

    return path ? [{ ...item, url: path }] : [];
  });
}

export function withheldImages(post: FeedPostRow): FeedPostRow {
  const next: FeedPostRow = { ...post };

  if ("media" in post) {
    next.media = custodyMedia(post.media);
  }

  if ("image_url" in post) {
    next.image_url = null;
  }

  if (isString(post.content)) {
    next.content = withholdPostImages(post.content);
  }

  return next;
}

export function forReader(post: FeedPostRow, userId: string): FeedPostRow {
  const withheld = withheldImages(post);

  if (post.author_user_id === userId) {
    return withheld;
  }

  const shown: FeedPostRow = { ...withheld, review_reason: null };
  delete shown.author_user_id;

  return shown;
}
