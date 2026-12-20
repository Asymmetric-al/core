import { normalizeStoredPostContent } from "@asym/lib/posts/link-policy";

import { z } from "zod";

import type { MediaItem } from "@asym/database/types";

export type AccessLevel = "view" | "comment";

export type PostStatus = NonNullable<Post["status"]>;

export type ReviewState = NonNullable<Post["review_state"]>;

/** The kinds of update a missionary can share (stored values). */
export const POST_TYPES = [
  "Update",
  "Story",
  "Prayer Request",
  "Milestone",
] as const;

export type PostType = (typeof POST_TYPES)[number];

/** Post types read in sentence case ("Prayer request"). */
export function postTypeLabel(postType: Post["post_type"]) {
  return postType === "Prayer Request" ? "Prayer request" : postType;
}

/** Who can see an update. Stored rows say "partners_only". */
export type Visibility = "public" | "partners";

export const VISIBILITY_LABELS: Record<Visibility, string> = {
  public: "Public",
  partners: "Partners only",
};

export function normalizeVisibility(value: Post["visibility"]): Visibility {
  return value === "partners_only" || value === "partners"
    ? "partners"
    : "public";
}

export type WorkerFeedUiState = {
  postType: Post["post_type"];
  postTitle: string;
  postContent: Post["content"];
  activeTab: PostStatus;
  isLoading: boolean;
  isSaving: boolean;
  editingPostId: string | null;
  lastSaved: Date | null;
  postPrivacy: Visibility;
  selectedMedia: MediaItem[];
  isUploading: boolean;
  isLoadingRequests: boolean;
};

const followerRequest = z.looseObject({
  id: z.string(),
  donor_id: z.string().nullish(),
  name: z.string().nullish(),
  avatar_url: z.string().nullish(),
  is_donor: z.boolean().nullish(),
  access_level: z.string().nullish(),
  status: z.string().nullish(),
  created_at: z.string().nullish(),
  initials: z.string().nullish(),
});

export type FollowerRequest = z.infer<typeof followerRequest>;

export const followerResponse = z.looseObject({
  requests: z.array(followerRequest).nullish(),
});

const mediaItem: z.ZodType<MediaItem> = z.looseObject({
  url: z.string(),
  type: z.enum(["image", "video"]),
  width: z.number().optional(),
  height: z.number().optional(),
});

export const postRow = z.looseObject({
  id: z.string(),
  post_type: z.string().nullish(),
  title: z.string().nullish(),
  content: z.string().nullish(),
  created_at: z.string().nullish(),
  updated_at: z.string().nullish(),
  media: z.array(mediaItem).nullish(),
  visibility: z.string().nullish(),
  status: z.enum(["published", "draft"]).nullish(),
  review_state: z
    .enum(["submitted", "approved", "rejected", "withdrawn"])
    .nullish(),
  review_reason: z.string().nullish(),
  author: z
    .looseObject({
      id: z.string().nullish(),
      avatar_url: z.string().nullish(),
    })
    .nullish(),
  post_author_public_name: z.string().nullish(),
  like_count: z.number().nullish(),
  likes_count: z.number().nullish(),
  prayer_count: z.number().nullish(),
  prayers_count: z.number().nullish(),
  fires_count: z.number().nullish(),
  comment_count: z.number().nullish(),
  user_liked: z.boolean().nullish(),
  user_prayed: z.boolean().nullish(),
  user_fired: z.boolean().nullish(),
  comments: z.array(z.unknown()).nullish(),
});

export type Post = z.infer<typeof postRow>;

export const postsResponse = z.looseObject({
  posts: z.array(postRow).nullish(),
});

export interface FeedCommentAuthor {
  full_name?: string;
  avatar_url?: string | null;
}

export interface FeedComment {
  id: string;
  content: string;
  created_at: string;
  avatar?: string | null;
  author?: FeedCommentAuthor;
  isWorker?: boolean;
  replies?: FeedComment[];
}

/**
 * One list after a save: the saved post stays in place (or joins at the top)
 * when it belongs to the list, and leaves it otherwise.
 */
export function placeSavedPost(list: Post[], saved: Post, belongs: boolean) {
  if (!belongs) {
    return list.filter((post) => post.id !== saved.id);
  }

  return list.some((post) => post.id === saved.id)
    ? list.map((post) => (post.id === saved.id ? saved : post))
    : [saved, ...list];
}

export type SavedWords = Pick<
  Post,
  "title" | "content" | "post_type" | "visibility" | "status" | "media"
>;

type CanonicalJsonValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly CanonicalJsonValue[]
  | { readonly [key: string]: CanonicalJsonValue };

type CanonicalJsonObject = { readonly [key: string]: CanonicalJsonValue };

export function isStringValue(
  value: string | null | undefined,
): value is string {
  return typeof value === "string";
}

function isCanonicalJsonValue(value: unknown): value is CanonicalJsonValue {
  if (
    value === null ||
    value === undefined ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return true;
  }

  if (Array.isArray(value)) {
    return value.every(isCanonicalJsonValue);
  }

  if (typeof value === "object") {
    return Object.values(value).every(isCanonicalJsonValue);
  }

  return false;
}

function isCanonicalJsonObject(
  value: CanonicalJsonValue,
): value is CanonicalJsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isStoredDocObject(value: unknown): value is CanonicalJsonObject {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    (value as { type?: unknown }).type === "doc" &&
    isCanonicalJsonValue(value)
  );
}

function canonicalizeJson(value: CanonicalJsonValue): CanonicalJsonValue {
  if (Array.isArray(value)) {
    return value.map(canonicalizeJson);
  }

  if (isCanonicalJsonObject(value)) {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, entryValue]) => [key, canonicalizeJson(entryValue)]),
    );
  }

  return value;
}

export function answeredWithRow(post: Pick<Post, "created_at" | "updated_at">) {
  return isStringValue(post.created_at) || isStringValue(post.updated_at);
}

function sortedJson(value: CanonicalJsonValue) {
  return JSON.stringify(canonicalizeJson(value));
}

function storedContent(content: Post["content"]): CanonicalJsonValue {
  if (!isStringValue(content)) {
    return content;
  }

  try {
    const parsed: unknown = JSON.parse(content);

    return isStoredDocObject(parsed) ? parsed : content;
  } catch {
    return content;
  }
}

function canonicalMediaList(items: readonly MediaItem[]): CanonicalJsonValue {
  return items.map((item) => ({ ...item }));
}

export function holdsSavedWords(row: Post, saved: SavedWords) {
  return (
    (row.title?.trim() || null) === (saved.title?.trim() || null) &&
    sortedJson(storedContent(row.content)) ===
      sortedJson(
        storedContent(
          isStringValue(saved.content)
            ? normalizeStoredPostContent(saved.content)
            : saved.content,
        ),
      ) &&
    row.post_type === saved.post_type &&
    normalizeVisibility(row.visibility) ===
      normalizeVisibility(saved.visibility) &&
    row.status === saved.status &&
    sortedJson(canonicalMediaList(row.media ?? [])) ===
      sortedJson(canonicalMediaList(saved.media ?? []))
  );
}

export function typedPost(
  earlier: Post | undefined,
  id: string,
  saved: SavedWords,
  revision?: string,
): Post {
  return {
    ...earlier,
    ...saved,
    visibility:
      normalizeVisibility(saved.visibility) === "partners"
        ? "partners_only"
        : "public",
    id,
    created_at: earlier?.created_at ?? new Date().toISOString(),
    review_state: undefined,
    updated_at: revision,
  };
}

export type Hold = { words: SavedWords; changed: boolean; refresh?: boolean };

export type Ledger = {
  holds: Readonly<Record<string, Hold>>;
  revisions: Readonly<Record<string, string | null>>;
  gone: readonly string[];
};

export const LEDGER_GONE_LIMIT = 50;

function onlyEntry<Value>(
  record: Readonly<Record<string, Value>>,
  key: string | null,
) {
  if (key === null) {
    return Object.fromEntries<Value>([]);
  }

  for (const [entryKey, entryValue] of Object.entries(record)) {
    if (entryKey === key) {
      return Object.fromEntries<Value>([[entryKey, entryValue]]);
    }
  }

  return Object.fromEntries<Value>([]);
}

export function boundLedger(ledger: Ledger, open: string | null): Ledger {
  return {
    holds: onlyEntry(ledger.holds, open),
    revisions: onlyEntry(ledger.revisions, open),
    gone: ledger.gone.slice(-LEDGER_GONE_LIMIT),
  };
}

export function rememberGone(gone: readonly string[], postId: string) {
  return (gone.includes(postId) ? gone : [...gone, postId]).slice(
    -LEDGER_GONE_LIMIT,
  );
}

export type DraftMove = {
  postId: string;
  read: number;
  apply: (list: Post[]) => Post[];
};

export function recordDraftMove(
  moves: readonly DraftMove[],
  move: DraftMove,
  readsUnderWay: number,
): DraftMove[] {
  if (readsUnderWay <= 0) {
    return [];
  }

  return [...moves.filter((entry) => entry.postId !== move.postId), move];
}
