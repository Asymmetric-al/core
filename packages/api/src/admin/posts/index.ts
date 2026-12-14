import { custodyImagePath } from "@asym/database/media-address";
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

import type { RequestSessionClient } from "../../shared/request-session-client";
import type { ModerationPostsAnswer } from "../moderation-answers";

const staffPostAuthorRowSchema = z.object({
  post_id: z.string(),
  author_public_name: z.string().nullable(),
  author_photo: z.string().nullable(),
});

const staffPostAuthorRowsSchema = z.array(staffPostAuthorRowSchema);

type StaffPostAuthor = ModerationPostsAnswer["posts"][number]["author"];

type ModerationPostRow = Omit<ModerationPostsAnswer["posts"][number], "author">;

export async function withStaffPostAuthors<T extends { id: string }>(
  sessionClient: RequestSessionClient,
  posts: T[],
): Promise<(T & { author: StaffPostAuthor })[]> {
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

  return posts.map((post) => ({
    ...(withheldImages(post) as T),
    author: authors.get(post.id) ?? null,
  }));
}

const listOf = (value: string | null) =>
  (value ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);

export const GET = withOperation(
  async ({ auth: ctx, request, sessionClient }) => {
    const { searchParams } = new URL(request.url);
    const limit = parseInt(searchParams.get("limit") || "50");
    const offset = parseInt(searchParams.get("offset") || "0");
    const statuses = listOf(searchParams.get("status"));
    const reviewStates = listOf(searchParams.get("reviewState"));
    const visibility = searchParams.get("visibility");
    const postType = searchParams.get("postType");

    let query = sessionClient
      .from("posts")
      .select("*", { count: "exact" })
      .eq("tenant_id", ctx.tenantId)
      .order("created_at", { ascending: false })
      .range(offset, offset + limit - 1);

    if (statuses.length === 1) {
      query = query.eq("status", statuses[0]!);
    } else if (statuses.length > 1) {
      query = query.in("status", statuses);
    }

    if (reviewStates.length === 1) {
      query = query.eq("review_state", reviewStates[0]!);
    } else if (reviewStates.length > 1) {
      query = query.in("review_state", reviewStates);
    }

    if (visibility) {
      query = query.eq("visibility", visibility);
    }

    if (postType) {
      query = query.eq("post_type", postType);
    }

    const { data: posts, error, count: filteredCount } = await query;

    if (error) {
      logApiError("admin.posts.list", error);

      return toErrorResponse(error);
    }

    const counted = (column?: "status" | "review_state", value?: string) => {
      let count = sessionClient
        .from("posts")
        .select("*", { count: "exact", head: true })
        .eq("tenant_id", ctx.tenantId);

      if (column && value) {
        count = count.eq(column, value);
      }

      return count;
    };

    const flagged = await counted("status", "flagged");
    const hidden = await counted("status", "hidden");
    const total = await counted();
    const waiting = await counted("review_state", "submitted");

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
        posts: await withStaffPostAuthors(
          sessionClient,
          (posts ?? []) as unknown as ModerationPostRow[],
        ),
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
