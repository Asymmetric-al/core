"use client";

import { useInfiniteQuery, useQuery } from "@tanstack/react-query";

import { z } from "zod";

import { ownApiFetch } from "@asym/database/own-api";

import { runDetached } from "../detached";
import { readErrorBody } from "../http/parse-json-response";
import { readKeptLoad, useListLoadOptions } from "../load-failure";
import { custodyImagePath } from "../media-address";

/**
 * View shape for the dashboard "Ministry Updates" widget, with `authorAvatar`.
 */
interface DonorRecentUpdate {
  id: string | number;
  author: string;
  title: string;
  time?: string;
  image?: string;
  avatar: string;
  /** The author's photo, for when the update has none. */
  authorAvatar?: string;
}

export type DonorFeedPostMedia = {
  type: string;
  url: string;
};

export type DonorFeedPost = {
  id: string;
  tenant_id?: string | null;
  ministry_assignment_id?: string | null;
  title?: string | null;
  content?: string | null;
  media?: DonorFeedPostMedia[] | null;
  post_type?: string | null;
  like_count?: number | null;
  prayer_count?: number | null;
  fires_count?: number | null;
  comment_count?: number | null;
  created_at?: string | null;
  updated_at?: string | null;
  author?: {
    id: string;
    avatar_url: string | null;
  } | null;
  post_author_public_name?: string | null;
  user_liked?: boolean;
  user_prayed?: boolean;
};

const donorFeedPostSchema: z.ZodType<DonorFeedPost> = z.looseObject({
  id: z.string(),
  tenant_id: z.string().nullish(),
  ministry_assignment_id: z.string().nullish(),
  title: z.string().nullish(),
  content: z.string().nullish(),
  media: z
    .array(z.looseObject({ type: z.string(), url: z.string() }))
    .nullish(),
  post_type: z.string().nullish(),
  like_count: z.number().nullish(),
  prayer_count: z.number().nullish(),
  fires_count: z.number().nullish(),
  comment_count: z.number().nullish(),
  created_at: z.string().nullish(),
  updated_at: z.string().nullish(),
  author: z
    .looseObject({ id: z.string(), avatar_url: z.string().nullable() })
    .nullish(),
  post_author_public_name: z.string().nullish(),
  user_liked: z.boolean().optional(),
  user_prayed: z.boolean().optional(),
});

const donorFeedPostsResponseSchema = z.looseObject({
  posts: z.array(donorFeedPostSchema).nullish(),
});

/**
 * Donor feed posts.
 *
 * Thin client hooks over the SERVER endpoint `GET /api/posts`
 * (`@asym/api/posts`). The donor portal feed and dashboard "Ministry Updates"
 * widget need the tenant-scoped, auth-gated, server-redacted feed, so they
 * read the HTTP endpoint (which resolves `tenant_id`/`user_*` interactions
 * server-side) rather than raw client collections. The pure mappers below are
 * exported so both surfaces derive their view shapes from the same, tested
 * logic.
 */

export const DONOR_FEED_POSTS_QUERY_KEY = "donor-feed-posts";

export interface DonorFeedPostsOptions {
  /** Page size (defaults to the endpoint's own default of 10). */
  limit?: number;
  /** Updates to skip, for paging (defaults to 0). */
  offset?: number;
  /** Post status filter (defaults to "published"). */
  status?: string;
  /** React Query `enabled` toggle. */
  enabled?: boolean;
}

async function fetchDonorFeedPostsResponse(
  options: DonorFeedPostsOptions,
): Promise<DonorFeedPost[]> {
  const params = new URLSearchParams();
  params.set("status", options.status ?? "published");

  if (options.limit !== undefined) {
    params.set("limit", String(options.limit));
  }

  if (options.offset !== undefined && options.offset !== 0) {
    params.set("offset", String(options.offset));
  }

  const response = await ownApiFetch(`/api/posts?${params.toString()}`, {
    headers: { accept: "application/json" },
  });

  if (!response.ok) {
    const { error } = await readErrorBody(response);

    const message =
      error === undefined || error === ""
        ? `Failed to load updates (${response.status})`
        : error;

    throw Object.assign(new Error(message), { status: response.status });
  }

  let payload: unknown;

  try {
    payload = await response.json();
  } catch (error) {
    if (!(error instanceof SyntaxError)) {
      throw error;
    }

    throw new Error("Request returned an unexpected response.", {
      cause: error,
    });
  }

  const body = donorFeedPostsResponseSchema.safeParse(payload);

  if (!body.success) {
    throw new Error("Request returned an unexpected response.", {
      cause: body.error,
    });
  }

  return body.data.posts ?? [];
}

function accessDenied(error: Error | null): boolean {
  return (
    error !== null &&
    "status" in error &&
    (error.status === 401 || error.status === 403)
  );
}

/**
 * Fetch the donor feed directly (used by the hook; exported for testing).
 */
export function fetchDonorFeedPosts(
  options: DonorFeedPostsOptions = {},
): Promise<DonorFeedPost[]> {
  return fetchDonorFeedPostsResponse(options);
}

export function useDonorFeedPosts(
  options: Omit<DonorFeedPostsOptions, "offset"> = {},
) {
  const { enabled = true, status = "published", limit } = options;

  const query = useQuery({
    ...useListLoadOptions([DONOR_FEED_POSTS_QUERY_KEY]),
    queryKey: [DONOR_FEED_POSTS_QUERY_KEY, status, limit ?? null],
    queryFn: () => fetchDonorFeedPostsResponse({ status, limit }),
    enabled,
    staleTime: 30_000,
  });

  const data = accessDenied(query.error) ? undefined : query.data;

  return {
    data: data ?? [],
    hasData: data !== undefined,
    isFetching: query.isFetching,
    isLoading: query.isLoading,
    /**
     * Nothing has loaded, and the latest attempt has not failed: a refetch
     * with nothing cached clears an earlier error.
     */
    isPending: query.isPending,
    /**
     * A fetch is waiting for the connection. Offline, a first load is
     * pending yet not loading, so this tells it from an empty feed.
     */
    isPaused: query.isPaused,
    error: query.error,
    refetch: () => query.refetch({ cancelRefetch: false }),
  };
}

/** Updates per page on the donor Updates feed. */
export const DONOR_FEED_PAGE_SIZE = 20;

/**
 * The loaded pages as one list, each update once. Pages are read by offset
 * from a newest-first feed, so an update published between page loads pushes
 * one already shown onto the next page; it stays where it first appeared.
 */
function uniqueUpdates(pages: DonorFeedPost[][]): DonorFeedPost[] {
  const seen = new Set<DonorFeedPost["id"]>();

  return pages.flat().filter((post) => {
    if (seen.has(post.id)) {
      return false;
    }

    seen.add(post.id);

    return true;
  });
}

/**
 * The donor Updates feed, a page at a time. The endpoint returns a bare list,
 * so a full page means there may be more; a short page is the end of the feed.
 */
export function useDonorFeedPostPages(
  options: Omit<DonorFeedPostsOptions, "limit"> = {},
) {
  const { enabled = true, status = "published" } = options;

  const query = useInfiniteQuery({
    ...useListLoadOptions([DONOR_FEED_POSTS_QUERY_KEY]),
    queryKey: [
      DONOR_FEED_POSTS_QUERY_KEY,
      "pages",
      status,
      DONOR_FEED_PAGE_SIZE,
    ],
    queryFn: ({ pageParam }) =>
      fetchDonorFeedPostsResponse({
        status,
        limit: DONOR_FEED_PAGE_SIZE,
        offset: pageParam,
      }),
    initialPageParam: 0,
    getNextPageParam: (lastPage, allPages) =>
      lastPage.length < DONOR_FEED_PAGE_SIZE
        ? undefined
        : allPages.length * DONOR_FEED_PAGE_SIZE,
    enabled,
    staleTime: 30_000,
  });

  const { data } = readKeptLoad(query);

  return {
    data: data ? uniqueUpdates(data.pages) : [],
    hasData: data !== undefined,
    isLoading: query.isLoading,
    /**
     * Nothing has loaded and no load has failed. Unlike an empty `data`, it
     * tells a load that has not answered (running, or offline waiting for
     * the connection) from a feed that loaded with no updates.
     */
    isPending: query.isPending,
    /**
     * A fetch is waiting for the connection. Offline, a load or retry with
     * nothing cached clears the error yet is not loading (`isLoading` needs
     * a running fetch), so it has not answered.
     */
    isPaused: query.isPaused,
    /**
     * A fetch is running: a first load, a page load or a refresh. A refresh
     * over loaded pages is neither `isLoading` nor `isLoadingMore`, so this
     * is how to tell it has not answered yet.
     */
    isFetching: query.isFetching,
    error: query.error,
    hasMore: query.hasNextPage,
    isLoadingMore: query.isFetchingNextPage,
    accessDenied: accessDenied(query.error),
    isNextPageError: query.isFetchNextPageError,
    retry: () => {
      if (query.isFetchNextPageError) {
        runDetached(query.fetchNextPage({ cancelRefetch: false }));
      } else {
        runDetached(query.refetch({ cancelRefetch: false }));
      }
    },
    loadMore: () => {
      if (query.hasNextPage && !query.isFetching && !query.isPaused) {
        runDetached(query.fetchNextPage({ cancelRefetch: false }));
      }
    },
  };
}

// --- Pure view mappers (shared by the feed page + dashboard widget) ---

/**
 * Relative "time ago" label. `now` is injectable so callers/tests stay
 * deterministic; app code passes `new Date()`.
 */
export function formatPostRelativeTime(
  isoDate: string,
  now: Date = new Date(),
): string {
  const date = new Date(isoDate);
  const diffMs = now.getTime() - date.getTime();
  const diffHours = Math.floor(diffMs / (1000 * 60 * 60));
  const diffDays = Math.floor(diffHours / 24);

  if (diffHours < 1) {
    return "Just now";
  }

  if (diffHours < 24) {
    return `${diffHours}h ago`;
  }

  if (diffDays === 1) {
    return "Yesterday";
  }

  if (diffDays < 7) {
    return `${diffDays}d ago`;
  }

  return date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/** Author display name, with a neutral fallback. */
export function postAuthorName(
  post: Pick<DonorFeedPost, "post_author_public_name">,
): string {
  const name = post.post_author_public_name?.trim() ?? "";

  return name.length > 0 ? name : "Missionary";
}

/** Two-letter author initials (empty string when no name is present). */
export function postInitials(post: DonorFeedPost): string {
  const words = (post.post_author_public_name ?? "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);

  const first = words[0]?.charAt(0) ?? "";
  const last = words.length > 1 ? (words.at(-1)?.charAt(0) ?? "") : "";

  return `${first}${last}`.toUpperCase();
}

/** The author's category label (e.g. "Prayer Request"), if any. */
export function postCategory(post: DonorFeedPost): string | undefined {
  return post.post_type?.trim() || undefined;
}

const richTextNodeSchema = z.object({
  type: z.string().nullish(),
  text: z.string().nullish(),
  get content() {
    return z.array(richTextNodeSchema).nullish();
  },
});

type RichTextNode = z.output<typeof richTextNodeSchema>;

function nodeText(node: RichTextNode): string {
  if (node.type === "text") {
    return node.text ?? "";
  }

  if (node.type === "hardBreak") {
    return " ";
  }

  const text = (node.content ?? []).map(nodeText).join("");

  return node.type && RICH_TEXT_BLOCKS.has(node.type) ? `${text} ` : text;
}

const RICH_TEXT_BLOCKS = new Set([
  "doc",
  "paragraph",
  "heading",
  "blockquote",
  "codeBlock",
  "listItem",
  "bulletList",
  "orderedList",
  "taskList",
  "taskItem",
  "table",
  "tableRow",
  "tableCell",
  "tableHeader",
]);

/**
 * A post's words as plain text. The update composer stores TipTap JSON;
 * older posts hold HTML. Blocks are separated by a space.
 */
export function postPlainText(content: string): string {
  if (content.trimStart().startsWith("{")) {
    try {
      const doc = richTextNodeSchema.safeParse(JSON.parse(content));

      if (doc.success && doc.data.type === "doc") {
        return nodeText(doc.data).replaceAll(/\s+/g, " ").trim();
      }
    } catch {
      // Not JSON: read it as HTML below.
    }
  }

  return content
    .replaceAll(/<[^>]*>/g, " ")
    .replaceAll(/\s+/g, " ")
    .trim();
}

/**
 * The post's own headline when the author supplied one; otherwise a short,
 * plain-text title from its content, truncated with an ellipsis.
 */
export function postTitle(post: DonorFeedPost, maxLength = 80): string {
  const ownTitle = post.title?.trim();

  if (ownTitle) {
    return ownTitle;
  }

  const text =
    post.content === undefined || post.content === null
      ? ""
      : postPlainText(post.content);

  if (text.length === 0) {
    return "Ministry Update";
  }

  if (text.length <= maxLength) {
    return text;
  }

  return `${text.slice(0, maxLength)}…`;
}

/**
 * Reading-time estimate from the post's body at about 200 words a minute,
 * never less than one minute.
 */
export function postReadTime(post: DonorFeedPost): string | undefined {
  if (post.content === undefined || post.content === null) {
    return undefined;
  }

  const words = postPlainText(post.content).split(" ").filter(Boolean).length;

  return `${Math.max(1, Math.round(words / 200))} min read`;
}

export function postImages(post: DonorFeedPost): string[] {
  return (post.media ?? []).flatMap((item) => {
    const path = item.type === "image" ? custodyImagePath(item.url) : null;

    return path ? [path] : [];
  });
}

/**
 * Map a feed post to the dashboard "Ministry Updates" widget shape.
 */
export function mapToRecentUpdate(
  post: DonorFeedPost,
  now: Date = new Date(),
): DonorRecentUpdate {
  const [image] = postImages(post);
  const authorAvatar = custodyImagePath(post.author?.avatar_url);

  const update: DonorRecentUpdate = {
    id: post.id,
    author: postAuthorName(post),
    title: postTitle(post),
    time:
      post.created_at === undefined || post.created_at === null
        ? undefined
        : formatPostRelativeTime(post.created_at, now),
    avatar: postInitials(post),
  };

  if (image !== undefined && image !== "") {
    update.image = image;
  }

  if (authorAvatar !== null && authorAvatar !== "") {
    update.authorAvatar = authorAvatar;
  }

  return update;
}
