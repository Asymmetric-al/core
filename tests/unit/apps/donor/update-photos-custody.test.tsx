// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import React from "react";
import { afterEach, expect, test } from "vitest";

import { FeaturedUpdateHero } from "../../../../apps/donor/features/donor/components/featured-update-hero";
import { UpdateRailThumbnail } from "../../../../apps/donor/features/donor/components/update-rail-thumbnail";

const ADDRESS = "/api/media/0b9f8a52-3c1e-4d7a-9e21-5f6a7b8c9d0e";

afterEach(() => {
  cleanup();
});

test("WP7 2a: the updates rail loads an update's custody photo from its own address, unoptimized", () => {
  const { container } = render(
    <UpdateRailThumbnail image={ADDRESS} initials="AL" />,
  );

  expect(container.querySelector("img")?.src).toBe(
    new URL(ADDRESS, document.baseURI).href,
  );
});

test("WP7 2b: the updates rail loads an author's custody photo from its own address, unoptimized", () => {
  const { container } = render(
    <UpdateRailThumbnail image={null} authorAvatar={ADDRESS} initials="AL" />,
  );

  expect(container.querySelector("img")?.src).toBe(
    new URL(ADDRESS, document.baseURI).href,
  );
});

test("WP7 2a: the featured update loads its custody photo from its own address, unoptimized", () => {
  const { container } = render(
    <FeaturedUpdateHero
      isLoading={false}
      post={{
        id: "post-1",
        tenant_id: "tenant-1",
        ministry_assignment_id: "worker-1",
        like_count: 0,
        prayer_count: 0,
        fires_count: 0,
        comment_count: 0,
        updated_at: "2026-11-01T10:00:00.000Z",
        title: "New classroom",
        content: "<p>We opened it.</p>",
        created_at: "2026-11-01T10:00:00.000Z",
        media: [{ url: ADDRESS, type: "image" }],
        author: null,
        post_author_public_name: "Anna Lee",
      }}
    />,
  );

  expect(container.querySelector("img")?.src).toBe(
    new URL(ADDRESS, document.baseURI).href,
  );
});
