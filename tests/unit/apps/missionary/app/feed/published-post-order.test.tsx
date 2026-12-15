/** @vitest-environment jsdom */

import { cleanup, render, screen } from "@testing-library/react";
import React from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { Post } from "../../../../../../apps/missionary/app/feed/feed-model";

// The reaction bar talks to the engagement service; the order of the
// update's own content is what this test is about.
vi.mock("@asym/ui/components/ministry-update", () => ({
  MinistryUpdateMediaUnavailable: () => <div>Photo unavailable</div>,
  ReactionBar: () => <div data-testid="reactions" />,
}));

// Use the real read-only renderer without loading the unrelated editor barrel.
vi.mock("@asym/ui/components/shadcn/rich-text-editor", async () => ({
  PostContent: (
    await import("../../../../../../packages/ui/components/shadcn/rich-text-editor/post-content")
  ).PostContent,
}));

const { PublishedPostCard } =
  await import("../../../../../../apps/missionary/app/feed/feed-post-card");

afterEach(cleanup);

const post = {
  id: "post-1",
  post_type: "Story",
  title: "New classroom",
  content: "<p>We opened it this week.</p>",
  created_at: "2026-11-01T10:00:00.000Z",
  visibility: "public",
  status: "published",
  author: { id: "profile-1", avatar_url: null },
  post_author_public_name: "Anna Lee",
  media: [
    { url: "/api/media/0b9f8a52-3c1e-4d7a-9e21-5f6a7b8c9d0e", type: "image" },
  ],
} as unknown as Post;

function follows(earlier: Node, later: Node) {
  return Boolean(
    earlier.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING,
  );
}

test("shows the author the same order supporters see: title, photo, then text", () => {
  render(
    <PublishedPostCard
      post={post}
      onEdit={vi.fn<() => void>()}
      onDelete={vi.fn<() => void>()}
    />,
  );

  const title = screen.getByRole("heading", { name: "New classroom" });
  const photo = screen.getByAltText("New classroom");
  const text = screen.getByText("We opened it this week.");

  expect(follows(title, photo)).toBe(true);
  expect(follows(photo, text)).toBe(true);
  expect(follows(text, screen.getByTestId("reactions"))).toBe(true);
});
