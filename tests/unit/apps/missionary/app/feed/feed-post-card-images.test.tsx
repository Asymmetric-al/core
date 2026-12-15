/** @vitest-environment jsdom */

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import React from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

vi.mock("@asym/ui/components/ministry-update", () => ({
  MinistryUpdateMediaUnavailable: () => <div>Photo unavailable</div>,
  ReactionBar: () => <button type="button">Love 0</button>,
}));

vi.mock("@asym/ui/components/shadcn/rich-text-editor", async () => ({
  PostContent: (
    await import("../../../../../../packages/ui/components/shadcn/rich-text-editor/post-content")
  ).PostContent,
}));

const { PublishedPostCard } =
  await import("../../../../../../apps/missionary/app/feed/feed-post-card");

type Post = Parameters<typeof PublishedPostCard>[0]["post"];

const PHOTO_A = "0b9f8a52-3c1e-4d7a-9e21-5f6a7b8c9d0e";
const PHOTO_B = "1c0e9b63-4d2f-4e8b-8f32-6a7b8c9d0e1f";

beforeEach(() => {
  vi.stubEnv("CORE_APP_BASE_PATH", "/missionary");
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: () => false,
  }));

  for (const name of ["ResizeObserver", "IntersectionObserver"]) {
    vi.stubGlobal(
      name,
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
        takeRecords() {
          return [];
        }
      },
    );
  }
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function post(overrides: Partial<Post>): Post {
  return {
    id: "post-1",
    post_type: "Story",
    title: "New classroom",
    content: "<p>We opened it this week.</p>",
    created_at: "2026-11-01T10:00:00.000Z",
    visibility: "public",
    status: "published",
    author: { id: "profile-1", avatar_url: null },
    post_author_public_name: "Anna Lee",
    media: [],
    ...overrides,
  } as unknown as Post;
}

const sources = () =>
  Array.from(document.querySelectorAll("img")).map((img) =>
    img.getAttribute("src"),
  );

function show(entry: Post) {
  render(
    <PublishedPostCard
      post={entry}
      onEdit={vi.fn<() => void>()}
      onDelete={vi.fn<() => void>()}
    />,
  );
}

test("WP7 2a: shows an update's custody photos at the missionary app's own address, unoptimized, and none of its old web addresses", () => {
  show(
    post({
      media: [
        { url: "https://images.unsplash.com/photo-1", type: "image" },
        { url: `/api/media/${PHOTO_A}`, type: "image" },
        { url: `/api/media/${PHOTO_B}?variant=w960`, type: "image" },
      ],
    } as Partial<Post>),
  );
  expect(sources()).toEqual([
    new URL(`/missionary/api/media/${PHOTO_A}`, document.baseURI).href,
    new URL(`/missionary/api/media/${PHOTO_B}?variant=w960`, document.baseURI)
      .href,
  ]);
  expect(
    screen.getByRole("region", { name: "Photos from New classroom" }),
  ).toBeTruthy();
});

test("WP7 2a: shows no photo frame when every photo of an update has an old web address", () => {
  show(
    post({
      media: [
        { url: "https://images.unsplash.com/photo-1", type: "image" },
        { url: "https://example.test/editor-images/a.png", type: "image" },
      ],
    } as Partial<Post>),
  );
  expect(sources()).toEqual([]);
  expect(screen.queryByText("Photo unavailable")).toBeNull();
  expect(screen.queryByRole("region")).toBeNull();
});

test("WP7 2a: shows the custody images in an update's text at the app's own address and none of its other images", async () => {
  show(
    post({
      content: JSON.stringify({
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "Hello" }] },
          {
            type: "image",
            attrs: { src: "https://example.test/editor-images/old.png" },
          },
          { type: "image", attrs: { src: `/api/media/${PHOTO_A}` } },
        ],
      }),
    }),
  );
  await waitFor(() => expect(screen.getByText("Hello")).toBeTruthy());
  await waitFor(() =>
    expect(sources()).toEqual([`/missionary/api/media/${PHOTO_A}`]),
  );
});

test("WP7 2a: an older update's HTML shows its text without its images", () => {
  show(
    post({
      content:
        '<p>Old <img src="https://example.test/a.png" alt="a"> words</p>',
    }),
  );
  expect(screen.getByText(/Old\s+words/)).toBeTruthy();
  expect(sources()).toEqual([]);
});

test("WP7 2b: renders a custody author avatar at the missionary app path and withholds a legacy author address", async () => {
  const loadedSources: string[] = [];
  vi.stubGlobal(
    "Image",
    class {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      referrerPolicy = "";
      crossOrigin: string | null = null;
      #src = "";
      get src() {
        return this.#src;
      }
      set src(value: string) {
        this.#src = value;
        loadedSources.push(value);
        queueMicrotask(() => this.onload?.());
      }
    },
  );
  show(
    post({
      author: {
        id: "profile-1",
        avatar_url: "https://cdn.example/legacy.jpg",
      },
    }),
  );
  expect(loadedSources).toEqual([]);
  cleanup();
  show(
    post({
      author: {
        id: "profile-1",
        avatar_url: `/api/media/${PHOTO_A}`,
      },
    }),
  );
  await waitFor(() =>
    expect(loadedSources).toEqual([`/missionary/api/media/${PHOTO_A}`]),
  );
});
