// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  EngagementError,
  httpEngagementTransport,
  toEngagementFailure,
} from "../../../../packages/ui/components/ministry-update/engagement-transport";

function answer(body: BodyInit | null, status = 200) {
  const fetch = vi.fn(async () => new Response(body, { status }));
  vi.stubGlobal("fetch", fetch);

  return fetch;
}

function answerJson(body: unknown, status = 200) {
  return answer(JSON.stringify(body), status);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the HTTP engagement transport reads the comments route", () => {
  it("keeps a full comment row and never the author's id", async () => {
    answerJson({
      comments: [
        {
          id: "c1",
          parent_id: "c0",
          content: "Praying for you",
          created_at: "2026-11-01T10:00:00.000Z",
          user: {
            id: "author-1",
            first_name: "Ruth",
            last_name: "Mwangi",
            avatar_url: "https://example.test/ruth.png",
          },
        },
      ],
    });

    await expect(
      httpEngagementTransport.listComments("update-1"),
    ).resolves.toEqual([
      {
        id: "c1",
        parent_id: "c0",
        content: "Praying for you",
        created_at: "2026-11-01T10:00:00.000Z",
        user: {
          id: null,
          first_name: "Ruth",
          last_name: "Mwangi",
          avatar_url: "https://example.test/ruth.png",
        },
      },
    ]);
  });

  it("fills each missing or malformed field on its own", async () => {
    answerJson({
      comments: [
        { id: 7, content: null, created_at: 5, user: "Ruth" },
        null,
        "a sentence",
        { parent_id: 3, user: { first_name: 1, last_name: "Mwangi" } },
      ],
    });

    const blankAuthor = {
      id: null,
      first_name: "",
      last_name: "",
      avatar_url: null,
    };

    await expect(
      httpEngagementTransport.listComments("update-1"),
    ).resolves.toEqual([
      {
        id: "comment-0",
        parent_id: null,
        content: "",
        created_at: null,
        user: blankAuthor,
      },
      {
        id: "comment-1",
        parent_id: null,
        content: "",
        created_at: null,
        user: blankAuthor,
      },
      {
        id: "comment-2",
        parent_id: null,
        content: "",
        created_at: null,
        user: blankAuthor,
      },
      {
        id: "comment-3",
        parent_id: null,
        content: "",
        created_at: null,
        user: { ...blankAuthor, last_name: "Mwangi" },
      },
    ]);
  });

  it.each([
    ["no comment list", { comments: "none" }],
    ["no body at all", null],
  ])("rejects %s as an unavailable comment list", async (_name, body) => {
    answerJson(body);

    await expect(
      httpEngagementTransport.listComments("update-1"),
    ).rejects.toMatchObject({ code: "unavailable", retryable: true });
  });

  it("rejects an unreadable comments reply and accepts an explicitly empty list", async () => {
    answerJson({ comments: [] });
    await expect(
      httpEngagementTransport.listComments("update-1"),
    ).resolves.toEqual([]);
    answer("not json");

    await expect(
      httpEngagementTransport.listComments("update-1"),
    ).rejects.toMatchObject({ code: "unavailable", retryable: true });
  });
});

describe("the HTTP engagement transport reads reaction and comment answers", () => {
  it.each([
    [{ applied: true }, true],
    [{ applied: "true" }, false],
    [{ success: true }, false],
    [null, false],
  ])("reads %j as applied: %s", async (body, applied) => {
    answerJson(body);

    await expect(
      httpEngagementTransport.setReaction("update-1", "love", true),
    ).resolves.toEqual({ applied });
  });

  it.each([
    [{ success: true }, true],
    [{ success: "true" }, false],
    [null, false],
  ])("reads %j as persisted: %s", async (body, persisted) => {
    answerJson(body);

    await expect(
      httpEngagementTransport.addComment("update-1", "Amen"),
    ).resolves.toEqual({ persisted });
  });

  it("rejects a comment the server refuses, and does not call it worth retrying", async () => {
    answerJson({ error: "Comments can’t be saved yet." }, 403);

    await expect(
      httpEngagementTransport.addComment("update-1", "Amen"),
    ).rejects.toMatchObject({ code: "unavailable", retryable: false });
  });

  it("sends love to the like route", async () => {
    const fetch = answerJson({ applied: true });

    await httpEngagementTransport.setReaction("update 1", "love", false);

    expect(fetch).toHaveBeenCalledWith(
      expect.stringContaining("/api/posts/update%201/like"),
      expect.objectContaining({ method: "DELETE" }),
    );
  });
});

describe("the HTTP engagement transport reports failures", () => {
  it.each([
    [401, "unauthenticated", false],
    [404, "not_found", false],
    [503, "unavailable", true],
    [409, "unavailable", false],
  ])("maps status %i to %s", async (status, code, retryable) => {
    answerJson({ error: "refused" }, status);

    const failure = await httpEngagementTransport
      .listComments("update-1")
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(EngagementError);
    expect(failure).toMatchObject({ code, retryable, status });
  });

  it("maps a network failure to a retryable unavailable error", async () => {
    const cause = new TypeError("Failed to fetch");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(cause));

    const failure = await httpEngagementTransport
      .addComment("update-1", "Amen")
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(EngagementError);
    expect(failure).toMatchObject({
      code: "unavailable",
      retryable: true,
      cause,
    });
  });

  it("passes an abort through unchanged", async () => {
    const abort = new Error("Stopped");
    abort.name = "AbortError";
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(abort));

    await expect(httpEngagementTransport.listComments("update-1")).rejects.toBe(
      abort,
    );
  });
});

describe("an engagement failure handed to onError", () => {
  it("keeps an error as it is", () => {
    const failure = new EngagementError("not_found", "gone");

    expect(toEngagementFailure(failure)).toBe(failure);
  });

  it("carries a rejection that is not an error as the cause of an unavailable failure", () => {
    const failure = toEngagementFailure("refused");

    expect(failure).toBeInstanceOf(EngagementError);
    expect(failure).toMatchObject({
      code: "unavailable",
      retryable: false,
      cause: "refused",
    });
  });
});
