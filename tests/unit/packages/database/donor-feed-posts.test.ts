import { assert, afterEach, describe, expect, it, vi } from "vitest";

import {
  DONOR_FEED_POSTS_QUERY_KEY,
  fetchDonorFeedPosts,
  formatPostRelativeTime,
  mapToRecentUpdate,
  postAuthorName,
  postImages,
  postInitials,
  postPlainText,
  postReadTime,
  postTitle,
} from "../../../../packages/database/hooks/donor-feed-posts";
import type { DonorFeedPost } from "../../../../packages/database/hooks/donor-feed-posts";

const PHOTO_A = "0b9f8a52-3c1e-4d7a-9e21-5f6a7b8c9d0e";
const PHOTO_C = "1c0e9b63-4d2f-4e8b-8f32-6a7b8c9d0e1f";

function makePost(overrides: Partial<DonorFeedPost> = {}): DonorFeedPost {
  return {
    id: "11111111-1111-1111-1111-111111111111",
    tenant_id: "tenant-1",
    ministry_assignment_id: "worker-1",
    content: "<p>Clean water is flowing in the northern village.</p>",
    media: [{ url: `/api/media/${PHOTO_A}`, type: "image" }],
    like_count: 12,
    prayer_count: 4,
    fires_count: 2,
    comment_count: 3,
    created_at: "2026-07-03T09:00:00.000Z",
    updated_at: "2026-07-03T09:00:00.000Z",
    author: {
      id: "profile-1",
      avatar_url: `/api/media/${PHOTO_C}`,
    },
    post_author_public_name: "Grace Miller",
    user_liked: true,
    user_prayed: false,
    ...overrides,
  };
}

describe("formatPostRelativeTime", () => {
  const now = new Date("2026-07-03T12:00:00.000Z");

  it("returns 'Just now' under an hour", () => {
    expect(formatPostRelativeTime("2026-07-03T11:30:00.000Z", now)).toBe(
      "Just now",
    );
  });

  it("returns hours for same-day posts", () => {
    expect(formatPostRelativeTime("2026-07-03T09:00:00.000Z", now)).toBe(
      "3h ago",
    );
  });

  it("returns 'Yesterday' one day back", () => {
    expect(formatPostRelativeTime("2026-07-02T10:00:00.000Z", now)).toBe(
      "Yesterday",
    );
  });

  it("returns days within a week", () => {
    expect(formatPostRelativeTime("2026-06-30T12:00:00.000Z", now)).toBe(
      "3d ago",
    );
  });

  it("falls back to a short date beyond a week", () => {
    expect(formatPostRelativeTime("2026-06-01T12:00:00.000Z", now)).toBe(
      "Jun 1",
    );
  });
});

describe("postAuthorName", () => {
  it("names the author by the post's public author name (AL-2678 r1)", () => {
    expect(postAuthorName(makePost())).toBe("Grace Miller");
  });

  it("falls back to Missionary when the post has no public author name (D-18, AL-2678 r1: the ruling's fallback replaces Ministry Partner, and the profile's names are no longer read)", () => {
    for (const name of [null, "", "   "]) {
      const post = makePost({
        author: { id: "p", avatar_url: null },
        post_author_public_name: name,
      });

      expect(postAuthorName(post)).toBe("Missionary");
    }
  });
});

describe("postInitials", () => {
  it("uppercases the first letter of the first and last word of the public author name (AL-2678 r1)", () => {
    expect(postInitials(makePost())).toBe("GM");
    expect(postInitials(makePost({ post_author_public_name: "cedar" }))).toBe(
      "C",
    );
  });

  it("returns an empty string when no public author name is present", () => {
    const post = makePost({
      author: { id: "p", avatar_url: null },
      post_author_public_name: null,
    });

    expect(postInitials(post)).toBe("");
  });
});

describe("postTitle", () => {
  it("strips HTML and collapses whitespace", () => {
    const post = makePost({
      content: "<p>Clean water   is\nflowing.</p>",
    });

    expect(postTitle(post)).toBe("Clean water is flowing.");
  });

  it("truncates long content with an ellipsis", () => {
    const post = makePost({ content: "a".repeat(120) });
    const title = postTitle(post, 80);
    expect(title.length).toBeLessThanOrEqual(81);
    expect(title.endsWith("…")).toBe(true);
  });

  it("falls back for empty content", () => {
    expect(postTitle(makePost({ content: "   " }))).toBe("Ministry Update");
  });

  it("prefers the post's own title over a body excerpt", () => {
    const post = makePost({
      title: "  Wells completed in Kajiado  ",
      content: "<p>Clean water is flowing in the northern village.</p>",
    });

    expect(postTitle(post)).toBe("Wells completed in Kajiado");
  });

  it("derives a title from the body when the post title is blank", () => {
    const post = makePost({ title: "   ", content: "<p>Short note.</p>" });
    expect(postTitle(post)).toBe("Short note.");
  });
});

describe("postReadTime", () => {
  it("counts whitespace-separated words across paragraphs", () => {
    const paragraph = Array.from({ length: 250 }, () => "word").join(" ");

    const post = makePost({
      content: `<p>${paragraph}</p><p>${paragraph}</p><p>${paragraph}</p><p>${paragraph}</p>`,
    });

    // 1,000 words at about 200 words a minute.
    expect(postReadTime(post)).toBe("5 min read");
  });

  it("does not split on letters such as s", () => {
    const sentence = Array.from({ length: 400 }, () => "sisters").join(" ");
    expect(postReadTime(makePost({ content: `<p>${sentence}</p>` }))).toBe(
      "2 min read",
    );
  });

  it("never reports less than one minute", () => {
    expect(postReadTime(makePost({ content: "<p>Short note.</p>" }))).toBe(
      "1 min read",
    );
  });
});

describe("postImages", () => {
  it("returns only image media URLs", () => {
    const post = makePost({
      media: [
        { url: `/api/media/${PHOTO_A}`, type: "image" },
        { url: "https://cdn.example/b.mp4", type: "video" },
        { url: `/api/media/${PHOTO_C}?variant=w960`, type: "image" },
      ],
    });

    expect(postImages(post)).toEqual([
      `/api/media/${PHOTO_A}`,
      `/api/media/${PHOTO_C}?variant=w960`,
    ]);
  });

  it("WP7 2a: returns an update's custody photos only; an old web address is withheld", () => {
    const post = makePost({
      media: [
        { url: "https://cdn.example/a.jpg", type: "image" },
        { url: `/missionary/api/media/${PHOTO_A}`, type: "image" },
        { url: `https://cdn.example/api/media/${PHOTO_C}`, type: "image" },
      ],
    });

    expect(postImages(post)).toEqual([`/api/media/${PHOTO_A}`]);
    expect(
      mapToRecentUpdate(
        makePost({
          media: [{ url: "https://cdn.example/a.jpg", type: "image" }],
        }),
      ).image,
    ).toBeUndefined();
  });

  it("returns an empty array when there is no media", () => {
    expect(postImages(makePost({ media: [] }))).toEqual([]);
  });
});

describe("mapToRecentUpdate", () => {
  it("maps a post to the RecentUpdate widget shape", () => {
    const now = new Date("2026-07-03T12:00:00.000Z");
    expect(mapToRecentUpdate(makePost(), now)).toEqual({
      id: "11111111-1111-1111-1111-111111111111",
      author: "Grace Miller",
      title: "Clean water is flowing in the northern village.",
      time: "3h ago",
      image: `/api/media/${PHOTO_A}`,
      avatar: "GM",
      authorAvatar: `/api/media/${PHOTO_C}`,
    });
  });

  it("WP7 2b: withholds a non-custody author photo address from RecentUpdate", () => {
    const now = new Date("2026-07-03T12:00:00.000Z");

    const update = mapToRecentUpdate(
      makePost({
        author: {
          id: "profile-1",
          avatar_url: "https://cdn.example/grace.jpg",
        },
      }),
      now,
    );

    expect(update.authorAvatar).toBeUndefined();
  });

  it("omits the image when the post has none", () => {
    const now = new Date("2026-07-03T12:00:00.000Z");
    const update = mapToRecentUpdate(makePost({ media: [] }), now);
    expect(update.image).toBeUndefined();
  });
});

describe("fetchDonorFeedPosts", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("requests /api/posts with the given params and returns the posts array", async () => {
    const posts = [makePost()];

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ posts }),
    });

    vi.stubGlobal("fetch", fetchMock);

    const options = {
      limit: 5,
      missionaryId: "missionary-9",
    };

    const result = await fetchDonorFeedPosts(options);

    const url: unknown = fetchMock.mock.calls[0]?.[0];
    assert.isString(url);
    expect(url).toContain("/api/posts?");
    expect(url).toContain("limit=5");
    expect(url).toContain("status=published");
    expect(url).not.toContain("missionaryId");
    expect(result).toEqual(posts);
  });

  it("defaults to an empty array when the payload omits posts", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({}),
      }),
    );
    await expect(fetchDonorFeedPosts()).resolves.toEqual([]);
  });

  it("throws the server error message on a non-OK response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 503,
        json: async () => ({ error: "Admin client unavailable" }),
      }),
    );
    await expect(fetchDonorFeedPosts()).rejects.toThrow(
      "Admin client unavailable",
    );
  });

  it("throws a status-based message when the body has no error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 401,
        json: async () => {
          throw new Error("no body");
        },
      }),
    );
    await expect(fetchDonorFeedPosts()).rejects.toThrow("401");
  });
});

describe("DONOR_FEED_POSTS_QUERY_KEY", () => {
  it("is a stable base key", () => {
    expect(DONOR_FEED_POSTS_QUERY_KEY).toBe("donor-feed-posts");
  });
});

// The update composer stores TipTap JSON, not HTML.
describe("TipTap JSON post content", () => {
  const json = JSON.stringify({
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: "Clean water" }] },
      { type: "paragraph", content: [{ type: "text", text: "is flowing." }] },
    ],
  });

  it("reads the words, not the JSON", () => {
    expect(postPlainText(json)).toBe("Clean water is flowing.");
    expect(postTitle(makePost({ content: json }))).toBe(
      "Clean water is flowing.",
    );
  });

  it("still reads HTML content", () => {
    expect(postPlainText("<p>Clean <b>water</b></p>")).toBe("Clean water");
  });

  it("separates nested blocks and hard breaks while preserving inline words", () => {
    const content = JSON.stringify({
      type: "doc",
      content: [
        {
          type: "bulletList",
          content: [
            {
              type: "listItem",
              content: [
                {
                  type: "paragraph",
                  content: [{ type: "text", text: "Clean" }],
                },
              ],
            },
            {
              type: "listItem",
              content: [
                {
                  type: "paragraph",
                  content: [
                    { type: "text", text: "wa" },
                    { type: "text", text: "ter", marks: [{ type: "bold" }] },
                    { type: "hardBreak" },
                    { type: "text", text: "is flowing" },
                  ],
                },
              ],
            },
          ],
        },
      ],
    });

    expect(postPlainText(content)).toBe("Clean water is flowing");
  });

  it("ignores null text and null content fields in stored rich-text nodes", () => {
    const content = JSON.stringify({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Hello" },
            { type: "text", text: null },
          ],
        },
        {
          type: "paragraph",
          content: null,
        },
      ],
    });

    expect(postPlainText(content)).toBe("Hello");
  });
});
