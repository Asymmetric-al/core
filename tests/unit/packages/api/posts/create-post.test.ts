import type { AuthenticatedContext } from "@asym/auth/context";
import { membershipsForRole } from "../../../../fixtures/auth-memberships";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
  parsePostgrestJsonBody,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { createMissionaryPost } from "../../../../../packages/api/src/posts/create";
import { FEED_POST_SELECT } from "../../../../../packages/api/src/posts/select";
import { postWriteSchema } from "../../../../../packages/api/src/schemas/posts";

const doc = (text: string) =>
  JSON.stringify({
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  });

const auth = {
  isAuthenticated: true,
  userId: "user-1",
  profileId: "profile-1",
  tenantId: "tenant-1",
  role: "missionary",
  email: null,
  memberships: membershipsForRole("missionary", "tenant-1"),
} satisfies AuthenticatedContext;

const createKey = "0b8f9e2a-5c1d-4e6f-8a7b-9c0d1e2f3a4b";

function sessionClient(
  refusal: { code: string; message: string; hint?: string } | null = null,
  readBack: "row" | "fails" = "row",
) {
  const rpc = vi.fn<
    (
      name: string,
      args: unknown,
    ) => Promise<{
      data:
        | { id: string; revision?: string; changed?: boolean }
        | string
        | null;
      error: typeof refusal;
    }>
  >(async () =>
    refusal
      ? { data: null, error: refusal }
      : {
          data: { id: "post-1", revision: "2026-11-11T12:00:01.000Z" },
          error: null,
        },
  );

  const reads: [string, ...unknown[]][] = [];

  const created = {
    id: "post-1",
    media: [{ type: "image", url: "https://example.org/old.jpg" }],
    image_url: "https://example.org/cover.jpg",
    title: "Clinic opens",
    content: doc("We opened."),
    status: "published",
    visibility: "partners_only",
    post_type: "Milestone",
    review_state: "submitted",
  };

  const client = createFakeSupabaseClient(async (input, init) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);

    if (pathname.startsWith("/rest/v1/rpc/")) {
      const result = await rpc(
        pathname.slice("/rest/v1/rpc/".length),
        await parsePostgrestJsonBody(init, z.json()),
      );

      return result.error
        ? Response.json(result.error, { status: 400 })
        : Response.json(result.data);
    }

    reads.push(["from", pathname.replace("/rest/v1/", "")]);

    for (const [key, value] of searchParams) {
      if (key === "select") {
        reads.push(["select", value]);
      } else {
        reads.push([
          value.slice(0, value.indexOf(".")),
          key,
          value.slice(value.indexOf(".") + 1),
        ]);
      }
    }

    return readBack === "row"
      ? Response.json(created)
      : Response.json({ message: "read-back detail" }, { status: 400 });
  });

  return { client, rpc, reads };
}

describe("postWriteSchema", () => {
  it("fills the defaults a new update needs", () => {
    expect(postWriteSchema.parse({ content: doc("Hi") })).toEqual({
      content: doc("Hi"),
      post_type: "Update",
      visibility: "public",
      status: "published",
      media: [],
    });
  });

  it("stores the composer's partners choice as partners_only", () => {
    expect(
      postWriteSchema.parse({ content: doc("Hi"), visibility: "partners" })
        .visibility,
    ).toBe("partners_only");
  });

  it("rejects visibility, types and states the feeds can't show", () => {
    for (const bad of [
      { visibility: "private" },
      { post_type: "Newsletter" },
      { status: "archived" },
    ]) {
      expect(() =>
        postWriteSchema.parse({ content: doc("Hi"), ...bad }),
      ).toThrow(z.ZodError);
    }
  });

  it("trims the title and drops an empty one", () => {
    expect(
      postWriteSchema.parse({ content: doc("Hi"), title: "  Clinic opens " })
        .title,
    ).toBe("Clinic opens");
    expect(
      postWriteSchema.parse({ content: doc("Hi"), title: "   " }).title,
    ).toBeUndefined();
  });

  it("refuses an update with no words or images", () => {
    expect(() => postWriteSchema.parse({ content: doc("   ") })).toThrow(
      z.ZodError,
    );
    expect(() => postWriteSchema.parse({ content: "" })).toThrow(z.ZodError);
  });

  it("only accepts image or video media with real URLs", () => {
    expect(() =>
      postWriteSchema.parse({
        content: doc("Hi"),
        // oxlint-disable-next-line no-script-url -- AL-2728: The post schema must reject this script URL as image media.
        media: [{ url: "javascript:alert(1)", type: "image" }],
      }),
    ).toThrow(z.ZodError);
  });
});

describe("createMissionaryPost: the missionary submits through the own-ministry lane on their own token (AL-2680, WP7 pull request 1, invariant 1)", () => {
  it("submits every attribute and the create key in one call to create_ministry_update and reads the update back on the same token", async () => {
    const { client, rpc, reads } = sessionClient();

    const result = await createMissionaryPost({
      supabase: client,
      auth,
      createKey,
      input: postWriteSchema.parse({
        title: "Clinic opens",
        content: doc("We opened."),
        post_type: "Milestone",
        visibility: "partners",
        status: "published",
      }),
    });

    expect(rpc).toHaveBeenCalledExactlyOnceWith("create_ministry_update", {
      p_tenant_id: "tenant-1",
      p_create_key: createKey,
      p_title: "Clinic opens",
      p_content: doc("We opened."),
      p_media: [],
      p_visibility: "partners_only",
      p_post_type: "Milestone",
      p_publish: true,
    });
    expect(FEED_POST_SELECT).not.toContain("*");
    expect(reads).toEqual([
      ["from", "posts"],
      ["select", FEED_POST_SELECT.replaceAll(" ", "")],
      ["eq", "id", "post-1"],
    ]);

    const post: unknown = expect.objectContaining({
      id: "post-1",
      review_state: "submitted",
      media: [],
      image_url: null,
    });

    expect(result).toEqual({
      ok: true,
      revision: "2026-11-11T12:00:01.000Z",
      post,
    });
  });

  it("saves drafts unpublished", async () => {
    const { client, rpc } = sessionClient();
    await createMissionaryPost({
      supabase: client,
      auth,
      createKey,
      input: postWriteSchema.parse({ content: doc("Later"), status: "draft" }),
    });
    expect(rpc).toHaveBeenCalledWith(
      "create_ministry_update",
      expect.objectContaining({ p_publish: false, p_title: null }),
    );
  });

  it("answers 403 when the lane refuses the caller (42501) and 400 with the command's words when it refuses the update (22023)", async () => {
    const input = postWriteSchema.parse({ content: doc("Hi") });

    const refused = sessionClient({
      code: "42501",
      message:
        "tenant_guard: the caller does not hold the authority this command requires",
    });

    await expect(
      createMissionaryPost({
        supabase: refused.client,
        auth,
        createKey,
        input,
      }),
    ).resolves.toEqual({ ok: false, status: 403, error: "Forbidden" });

    const invalid = sessionClient({
      code: "22023",
      message: "Unknown visibility",
    });

    await expect(
      createMissionaryPost({
        supabase: invalid.client,
        auth,
        createKey,
        input,
      }),
    ).resolves.toEqual({ ok: false, status: 400, error: "Unknown visibility" });
  });

  it("answers the workspace's one 409 WORKER_RECORD_NOT_SET_UP, with its sentence, when the lane cannot place the caller, by either of its hints (fix round S1; D-18, AL-2678 WP5 rest part C: one plain state on every workspace write)", async () => {
    const input = postWriteSchema.parse({ content: doc("Hi") });

    const unlinked = sessionClient({
      code: "42501",
      message:
        "tenant_guard: the caller's worker record is not linked to their sign-in",
      hint: "worker_not_linked",
    });

    const notSetUp = {
      ok: false,
      status: 409,
      error:
        "Your sign-in isn’t connected to a worker record in this organization yet. An administrator here can connect it by inviting you to your record.",
      code: "WORKER_RECORD_NOT_SET_UP",
    };

    await expect(
      createMissionaryPost({
        supabase: unlinked.client,
        auth,
        createKey,
        input,
      }),
    ).resolves.toEqual(notSetUp);

    const unplaced = sessionClient({
      code: "42501",
      message: "tenant_guard: the caller has no ministry in this tenant",
      hint: "worker_record_not_set_up",
    });

    await expect(
      createMissionaryPost({
        supabase: unplaced.client,
        auth,
        createKey,
        input,
      }),
    ).resolves.toEqual(notSetUp);
  });

  it("is done once the command returned an id: a failed read-back still answers the new update's id and the revision its own write stored (fix round A1; WP7 1e, issue 2850 item 28)", async () => {
    const log = vi.spyOn(console, "error").mockReturnValue(undefined);
    const { client } = sessionClient(null, "fails");

    const result = await createMissionaryPost({
      supabase: client,
      auth,
      createKey,
      input: postWriteSchema.parse({ content: doc("Hi") }),
    });

    expect(result).toEqual({
      ok: true,
      post: { id: "post-1" },
      revision: "2026-11-11T12:00:01.000Z",
    });
    expect(log).toHaveBeenCalledWith(expect.any(String), expect.anything());
    log.mockRestore();
  });

  it("WP7 1e fix round F4: a command that committed but named no revision answers the bare id and reads nothing back, so no read's updated_at stands in for a revision", async () => {
    const log = vi.spyOn(console, "error").mockReturnValue(undefined);
    const { client, rpc, reads } = sessionClient();
    rpc.mockResolvedValueOnce({ data: "post-1", error: null });

    const result = await createMissionaryPost({
      supabase: client,
      auth,
      createKey,
      input: postWriteSchema.parse({ content: doc("Hi") }),
    });

    expect(result).toEqual({ ok: true, post: { id: "post-1" } });
    expect(reads).toEqual([]);
    log.mockRestore();
  });

  it("answers a fixed sentence, never the database's words, for any other failure of the command (fix round A1)", async () => {
    const log = vi.spyOn(console, "error").mockReturnValue(undefined);

    const failed = sessionClient({
      code: "XX000",
      message: "relation detail from the database",
    });

    await expect(
      createMissionaryPost({
        supabase: failed.client,
        auth,
        createKey,
        input: postWriteSchema.parse({ content: doc("Hi") }),
      }),
    ).resolves.toEqual({
      ok: false,
      status: 500,
      error: "Couldn’t save that update. Nothing was changed.",
    });
    expect(log).toHaveBeenCalledWith(expect.any(String), expect.anything());
    log.mockRestore();
  });

  it("answers 409 with the update's id, and reads nothing back, when the key's update changed elsewhere (AL-3339 ISM-06)", async () => {
    const { client, rpc, reads } = sessionClient();
    rpc.mockResolvedValueOnce({
      data: { id: "post-1", changed: true },
      error: null,
    });

    await expect(
      createMissionaryPost({
        supabase: client,
        auth,
        createKey,
        input: postWriteSchema.parse({ content: doc("Hi") }),
      }),
    ).resolves.toEqual({
      ok: false,
      status: 409,
      error:
        "This update changed while you were editing. Reload it before saving again.",
      id: "post-1",
    });
    expect(reads).toEqual([]);
  });
});
