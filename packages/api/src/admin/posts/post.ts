import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

import { withStaffPostAuthors } from "./index";
import { withOperation } from "../../shared/with-operation";

export const GET = withOperation<{ params: Promise<{ postId: string }> }>(
  async ({ auth: ctx, sessionClient }, routeContext) => {
    const resolved = await routeContext?.params;
    const postId = resolved?.postId;

    if (!postId) {
      return NextResponse.json({ error: "Post not found" }, { status: 404 });
    }

    const { data: post, error } = await sessionClient
      .from("posts")
      .select("*")
      .eq("id", postId)
      .eq("tenant_id", ctx.tenantId)
      .single();

    if (error || !post) {
      return NextResponse.json({ error: "Post not found" }, { status: 404 });
    }

    const [named] = await withStaffPostAuthors(sessionClient, [
      post as unknown as { id: string },
    ]);

    return NextResponse.json(
      { post: named },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  },
  { capability: "admin.dashboard.access" },
);

export async function PATCH(
  _request: NextRequest,
  _context: { params: Promise<{ postId: string }> },
) {
  return NextResponse.json({ error: "Read-only demo" }, { status: 403 });
}

export async function DELETE(
  _request: NextRequest,
  _context: { params: Promise<{ postId: string }> },
) {
  return NextResponse.json({ error: "Read-only demo" }, { status: 403 });
}
