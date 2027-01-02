import { expect, test } from "vitest";

import {
  followSchema,
  postSchema,
} from "../../../../packages/database/collections/schemas/content";
import {
  donorSchema,
  missionarySchema,
} from "../../../../packages/database/collections/schemas/people";

test("drops the legacy logins from a donor projection", () => {
  const donor = donorSchema.partial().parse({
    id: "partner",
    missionary_id: "login",
    profile_id: "login",
  });

  expect(donor).toEqual({ id: "partner" });
});

test("drops the legacy login from a worker projection", () => {
  const worker = missionarySchema.partial().parse({
    id: "worker",
    profile_id: "login",
  });

  expect(worker).toEqual({ id: "worker" });
});

test.each(["worker", null])(
  "keeps the assignment %s on posts and follows",
  (key) => {
    const row = {
      id: "row",
      tenant_id: "tenant",
      ministry_assignment_id: key,
      created_at: "2026-12-12",
    };

    const post = postSchema.parse({
      ...row,
      content: "Update",
      media: [],
      like_count: 0,
      prayer_count: 0,
      fires_count: 0,
      comment_count: 0,
      updated_at: "2026-12-12",
    });

    const follow = followSchema.parse({
      ...row,
      donor_id: "partner",
      status: "approved",
      is_donor: true,
      approved_at: null,
      notification_frequency: null,
      muted: false,
    });

    expect(post).toMatchObject(row);
    expect(follow).toMatchObject(row);
  },
);
