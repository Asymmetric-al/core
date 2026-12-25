import { describe, expect, it } from "vitest";

import { buildMissionaryPortalSnapshot } from "../../../../../packages/api/src/missionary-portal/model";
import { getMissionaryPortalSnapshot } from "../../../../../packages/api/src/missionary-portal/service";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { NO_MONTHLY_SUPPORT } from "../../../../../packages/api/tests/fixtures/monthly-support";

const PHOTO = "0b9f8a52-3c1e-4d7a-9e21-5f6a7b8c9d0e";

type Input = Parameters<typeof buildMissionaryPortalSnapshot>[0];

type PostRow = NonNullable<Input["posts"]>[number];

const base = {
  profile: {
    id: "profile-1",
    email: "missionary@example.com",
    first_name: "Jane",
    last_name: "Missionary",
    full_name: "Jane Missionary",
    display_name: null,
    phone: null,
    avatar_url: null,
  },
  missionary: {
    id: "missionary-1",
    tenant_id: "tenant-1",
    profile_id: "profile-1",
    bio: null,
    mission_field: null,
    funding_goal: null,
    current_funding: null,
    tagline: null,
    location: null,
    phone: null,
    timezone: null,
    region: null,
    cover_url: null,
    social_links: null,
  } satisfies Input["missionary"] & { profile_id: string },
  donations: [],
  donors: [],
  tasks: [],
};

function post(overrides: Partial<PostRow>): PostRow {
  return {
    id: "post-1",
    title: "New classroom",
    content: "<p>We opened it.</p>",
    post_type: "Update",
    visibility: "public",
    status: "published",
    created_at: "2026-11-01T10:00:00.000Z",
    like_count: 0,
    prayer_count: 0,
    comment_count: 0,
    image_url: null,
    media: [],
    ...overrides,
  };
}

describe("WP7 2a: Home's picture of an update", () => {
  it("is its first custody image at its canonical address, and never an old web address", () => {
    const snapshot = buildMissionaryPortalSnapshot({
      ...base,
      monthlySupport: NO_MONTHLY_SUPPORT,
      posts: [
        post({
          id: "a",
          image_url: "https://images.unsplash.com/photo-1",
          media: [
            { type: "image", url: "https://example.test/editor-images/a.png" },
            { type: "image", url: `/missionary/api/media/${PHOTO}` },
          ],
        }),
        post({
          id: "b",
          image_url: "https://images.unsplash.com/photo-2",
          media: [{ type: "image", url: "https://example.test/b.png" }],
        }),
      ],
    });

    expect(
      snapshot.ministryUpdates?.map((update) => [update.id, update.imageUrl]),
    ).toEqual([
      ["a", `/api/media/${PHOTO}`],
      ["b", null],
    ]);
  });

  it("carries review state and withheld status from post rows and selects them in the portal read", async () => {
    const snapshot = buildMissionaryPortalSnapshot({
      ...base,
      monthlySupport: NO_MONTHLY_SUPPORT,
      posts: [
        post({
          id: "approved",
          review_state: "approved",
          worker_withheld: false,
        }),
        post({
          id: "submitted",
          review_state: "submitted",
          worker_withheld: false,
        }),
        post({
          id: "withheld",
          review_state: "approved",
          worker_withheld: true,
        }),
      ],
    });

    expect(
      snapshot.ministryUpdates?.map((update) => ({
        id: update.id,
        reviewState: update.reviewState,
        workerWithheld: update.workerWithheld,
      })),
    ).toEqual([
      { id: "approved", reviewState: "approved", workerWithheld: false },
      { id: "submitted", reviewState: "submitted", workerWithheld: false },
      { id: "withheld", reviewState: "approved", workerWithheld: true },
    ]);

    let postsSelect = "";

    const client = createFakeSupabaseClient(async (input) => {
      const url = postgrestRequestUrl(input);
      const resource = url.pathname.split("/").at(-1);

      if (resource === "missionary_task_page") {
        return Response.json({ tasks: [], next: null });
      }

      if (resource === "missionary_monthly_support") {
        return Response.json(NO_MONTHLY_SUPPORT);
      }

      if (resource === "profiles") {
        return Response.json({ id: "profile-1", tenant_id: "tenant-1" });
      }

      if (resource === "missionary_own_workspace_record") {
        return Response.json({ id: "missionary-1", profile_id: "profile-1" });
      }

      if (resource === "posts") {
        postsSelect = url.searchParams.get("select") ?? "";
      }

      return Response.json([]);
    });

    await getMissionaryPortalSnapshot({
      sessionClient: client,
      assignmentId: "assignment-1",
      tenantId: "tenant-1",
      profileId: "profile-1",
      loginEmail: null,
    });

    const columns = postsSelect.split(",").map((column) => column.trim());
    expect(columns).toContain("review_state");
    expect(columns).toContain("worker_withheld");
  });
});
