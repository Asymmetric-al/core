import { sessionCookie, withRequestStore } from "./next-request-store";
import {
  offlineCaller,
  offlineFetch,
  tenantId,
  assignmentId,
} from "./offline-supabase";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

import { GET, POST } from "../../src/posts/comments";

/**
 * TDD — finding 06 Gap 3: posts/comments GET reads post_comments (+ joined
 * profiles) via the user-scoped client with no explicit auth call. Add an
 * explicit auth check rather than relying on RLS alone.
 *
 * WP2b, first release (AL-2675; plan 5.4): the caller is now resolved through
 * `getAuthContext`, so that the session client sends the tenant and
 * assignment the resolver selected. The two original assertions are kept as
 * they were, on that seam.
 */

const POST_ID = "00000000-0000-4000-8000-0000000000a1";

function ctx(postId = POST_ID) {
  return { params: Promise.resolve({ postId }) };
}

function request() {
  return new NextRequest(`https://example.com/api/posts/${POST_ID}/comments`, {
    headers: {
      cookie: `__Host-sb-127-auth-token=${sessionCookie()}`,
      "x-asym-role-class": "missionary",
    },
  });
}

function readComments() {
  const incoming = request();

  return withRequestStore(incoming, () => GET(incoming, ctx()));
}

function comments(authenticated = true) {
  const from = vi.fn();
  const rpc = vi.fn();

  const requests = offlineCaller(
    async (url, req) => {
      if (url.pathname === "/rest/v1/rpc/post_comments_for_reader") {
        rpc("post_comments_for_reader", await req.json());

        return Response.json([]);
      }

      from(url.pathname.replace("/rest/v1/", ""));
      expect(url.pathname).toBe("/rest/v1/posts");
      expect(url.searchParams.get("id")).toBe(`eq.${POST_ID}`);
      expect(url.searchParams.get("tenant_id")).toBe(`eq.${tenantId}`);

      return Response.json([{ id: POST_ID }]);
    },
    { role: "missionary", authenticated },
  );

  return { from, rpc, requests };
}

describe("posts/comments GET — explicit auth check (finding 06 Gap 3)", () => {
  it("returns 401 for an unauthenticated caller and never queries comments", async () => {
    const { from, rpc, requests } = comments(false);
    const res = await readComments();
    expect(res.status).toBe(401);
    expect(from).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
    expect(requests).toHaveLength(1);
  });

  it("returns comments for an authenticated caller (feature still works; AL-2671: through post_comments_for_reader, not the comment rows)", async () => {
    const { from, rpc } = comments();
    const res = await readComments();
    expect(res.status).toBe(200);
    expect(from).toHaveBeenCalledWith("posts");
    expect(from).not.toHaveBeenCalledWith("post_comments");
    expect(rpc).toHaveBeenCalledWith("post_comments_for_reader", {
      p_post_id: POST_ID,
    });
  });

  it("reads with a session client that sends the resolved tenant and assignment (D-18, AL-2671 N6 PR 1: the client names its cookie from the request's own address)", async () => {
    const { requests } = comments();
    expect((await readComments()).status).toBe(200);
    expect(requests[0]?.method).toBe("GET");
    expect(requests.map((req) => new URL(req.url).pathname)).toEqual([
      "/auth/v1/user",
      "/rest/v1/profiles",
      "/rest/v1/rpc/current_user_assignments",
      "/rest/v1/posts",
      "/rest/v1/rpc/post_comments_for_reader",
    ]);

    for (const req of requests.slice(3)) {
      expect(req.headers.get("x-asym-tenant")).toBe(tenantId);
      expect(req.headers.get("x-asym-assignment")).toBe(assignmentId);
      expect(req.headers.get("authorization")).toBe("Bearer offline-user");
    }
  });
});

describe("posts/comments POST — comments are not saved yet", () => {
  it("refuses the comment, says nothing was posted, and sends no database request", async () => {
    const requests = offlineFetch(() => {
      throw new Error("Unexpected database request");
    });

    const res = await POST(request(), ctx());
    expect(res.status).toBe(403);
    await expect(res.json()).resolves.toEqual({
      error: "Comments can’t be saved yet. Nothing was posted.",
    });
    expect(requests).toHaveLength(0);
  });
});
