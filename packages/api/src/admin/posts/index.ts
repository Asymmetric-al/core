import { custodyImagePath } from "@asym/database/media-address";
import type { Database } from "@asym/database/types";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { withheldImages } from "../../posts/select";
import {
  ApiHttpError,
  logApiError,
  toErrorResponse,
} from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { REVIEW_STATES } from "../moderation-answers";

import type { RequestSessionClient } from "../../shared/request-session-client";
import type { ModerationPostsAnswer } from "../moderation-answers";

const staffPostAuthorRowSchema = z.object({
  post_id: z.string(),
  author_public_name: z.string().nullable(),
  author_photo: z.string().nullable(),
});

const staffPostAuthorRowsSchema = z.array(staffPostAuthorRowSchema);
const reviewStateSchema = z.enum(REVIEW_STATES);
const stringSchema = z.string();

type StaffPostAuthor = ModerationPostsAnswer["posts"][number]["author"];

type ModerationPost = ModerationPostsAnswer["posts"][number];

type PostRow = Omit<
  Database["public"]["Tables"]["posts"]["Row"],
  "post_author_photo" | "post_author_public_name"
> & {
  post_author_photo?: string | null;
  post_author_public_name?: string | null;
};

function parseReviewState(
  value: string | null | undefined,
): ModerationPost["review_state"] {
  if (value === undefined) {
    return undefined;
  }

  const parsed = reviewStateSchema.safeParse(value);

  return parsed.success ? parsed.data : null;
}

export async function withStaffPostAuthors(
  sessionClient: RequestSessionClient,
  posts: readonly PostRow[],
): Promise<ModerationPost[]> {
  if (posts.length === 0) {
    return [];
  }

  const { data, error } = await sessionClient.rpc("staff_post_authors", {
    p_post_ids: posts.map((post) => post.id),
  });

  if (error) {
    throw error;
  }

  const parsed = staffPostAuthorRowsSchema.safeParse(data ?? []);

  if (!parsed.success) {
    throw new ApiHttpError(500, "Invalid staff post authors response.");
  }

  const authors = new Map<string, StaffPostAuthor>(
    parsed.data.map((row) => [
      row.post_id,
      row.author_public_name !== null || row.author_photo !== null
        ? {
            full_name: row.author_public_name,
            first_name: null,
            last_name: null,
            avatar_url: custodyImagePath(row.author_photo),
          }
        : null,
    ]),
  );

  return posts.map((post) => {
    const sanitized = withheldImages(post);
    const sanitizedContent = stringSchema.safeParse(sanitized.content);

    return {
      ...post,
      ...sanitized,
      id: post.id,
      title: post.title,
      content: sanitizedContent.success ? sanitizedContent.data : post.content,
      post_type: post.post_type,
      status: post.status,
      review_state: parseReviewState(post.review_state),
      review_reason: post.review_reason,
      content_version: post.content_version,
      worker_withheld: post.worker_withheld,
      ministry_assignment_id: post.ministry_assignment_id,
      visibility: post.visibility,
      created_at: post.created_at,
      like_count: post.like_count,
      prayer_count: post.prayer_count,
      fires_count: post.fires_count,
      comment_count: post.comment_count,
      author: authors.get(post.id) ?? null,
    };
  });
}

const listOf = (value: string | null) =>
  (value ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);

export const GET = withOperation(
  async ({ auth: ctx, request, sessionClient }) => {
    const { searchParams } = new URL(request.url);
    const limit = Number.parseInt(searchParams.get("limit") || "50", 10);
    const offset = Number.parseInt(searchParams.get("offset") || "0", 10);
    const statuses = listOf(searchParams.get("status"));
    const reviewStates = listOf(searchParams.get("reviewState"));
    const visibility = searchParams.get("visibility");
    const postType = searchParams.get("postType");

    let query = sessionClient
      .from("posts")
      .select("*", { count: "exact" })
      .eq("tenant_id", ctx.tenantId)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(offset, offset + limit - 1);

    const [singleStatus] = statuses;

    if (statuses.length === 1 && singleStatus !== undefined) {
      query = query.eq("status", singleStatus);
    } else if (statuses.length > 1) {
      query = query.in("status", statuses);
    }

    const [singleReviewState] = reviewStates;

    if (reviewStates.length === 1 && singleReviewState !== undefined) {
      query = query.eq("review_state", singleReviewState);
    } else if (reviewStates.length > 1) {
      query = query.in("review_state", reviewStates);
    }

    if (visibility) {
      query = query.eq("visibility", visibility);
    }

    if (postType) {
      query = query.eq("post_type", postType);
    }

    const page = await query;
    const pastEnd = offset > 0 && limit > 0 && page.error?.code === "PGRST103";

    const {
      data: posts,
      error,
      count: filteredCount,
    } = pastEnd ? await query.range(0, 0).limit(0) : page;

    if (error) {
      logApiError("admin.posts.list", error);

      return toErrorResponse(error);
    }

    const canReuseCount =
      filteredCount !== null &&
      !visibility &&
      !postType &&
      statuses.length <= 1 &&
      reviewStates.length <= 1;

    const counted = (status?: string, reviewState?: string) => {
      if (
        canReuseCount &&
        singleStatus === status &&
        singleReviewState === reviewState
      ) {
        return { count: filteredCount, error: null };
      }

      let countQuery = sessionClient
        .from("posts")
        .select("*", { count: "exact", head: true })
        .eq("tenant_id", ctx.tenantId);

      if (status) {
        countQuery = countQuery.eq("status", status);
      }

      return reviewState
        ? countQuery.eq("review_state", reviewState)
        : countQuery;
    };

    const flagged = await counted("flagged");
    const hidden = await counted("hidden");
    const total = await counted();
    const waiting = await counted("published", "submitted");

    const countError =
      flagged.error ?? hidden.error ?? total.error ?? waiting.error;

    if (countError) {
      logApiError("admin.posts.counts", countError);

      return NextResponse.json(
        { error: "Post counts unavailable" },
        { status: 500 },
      );
    }

    if (
      filteredCount === null ||
      flagged.count === null ||
      hidden.count === null ||
      total.count === null ||
      waiting.count === null
    ) {
      return NextResponse.json(
        { error: "Post counts unavailable" },
        { status: 500 },
      );
    }

    return NextResponse.json(
      {
        total: filteredCount,
        posts: await withStaffPostAuthors(sessionClient, posts ?? []),
        stats: {
          total: total.count,
          flagged: flagged.count,
          hidden: hidden.count,
          waiting: waiting.count,
        },
      } satisfies ModerationPostsAnswer,
      { headers: { "Cache-Control": "private, no-store" } },
    );
  },
  { capability: "admin.dashboard.access" },
);

export async function POST(_request: NextRequest) {
  return NextResponse.json({ error: "Read-only demo" }, { status: 403 });
}
