// @vitest-environment jsdom
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import {
  identity,
  mount,
  stubServer,
  unconfirmed,
  WORKER,
} from "./review-queue-fixture";

const UNREAD = "The moderation data couldn’t be read.";

const author = { first_name: "Lee", last_name: null, avatar_url: null };

function waitingRow(fields: { review_state?: string } = {}) {
  return {
    id: "waiting",
    title: "Clinic opens",
    content: "<p>Waiting update</p>",
    status: "published",
    review_state: "submitted",
    review_reason: null,
    post_type: "Update",
    visibility: "public",
    ministry_assignment_id: WORKER,
    content_version: 2,
    worker_withheld: false,
    created_at: "2026-11-10T12:00:00Z",
    author,
    ...fields,
  };
}

function answerReads(read: (url: string) => Response | undefined) {
  const { fetcher } = stubServer();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) =>
      (init?.method ?? "GET") === "GET"
        ? await (read(url) ?? fetcher(url, init))
        : await fetcher(url, init),
    ),
  );
}

const postsAnswer = (posts: unknown) =>
  Response.json({
    posts,
    total: 1,
    stats: { total: 1, flagged: 0, hidden: 0, waiting: 1 },
  });

describe("The moderation page reads each answer through its route's schema", () => {
  it("says updates of the wrong shape couldn't be read, and shows no counts", async () => {
    answerReads((url) =>
      url.includes("/api/admin/posts")
        ? Response.json({ posts: "none", total: 1, stats: { total: 1 } })
        : undefined,
    );
    mount();
    await expect(
      screen.findByText("Couldn’t load review queue"),
    ).resolves.toBeTruthy();
    expect(screen.getAllByText(UNREAD).length).toBeGreaterThan(0);
    expect(
      screen.queryByRole("region", { name: "Moderation summary" }),
    ).toBeNull();
  });

  it("says the same of a review state the page does not know", async () => {
    answerReads((url) =>
      url.includes("/api/admin/posts")
        ? postsAnswer([waitingRow({ review_state: "escalated" })])
        : undefined,
    );
    mount();
    await expect(
      screen.findByText("Couldn’t load review queue"),
    ).resolves.toBeTruthy();
    expect(screen.getAllByText(UNREAD).length).toBeGreaterThan(0);
    expect(screen.queryByText("Waiting update")).toBeNull();
  });

  it("says comments of the wrong shape couldn't be read", async () => {
    answerReads((url) =>
      url.includes("/api/admin/comments")
        ? Response.json({ comments: [{ id: 7 }], total: 1 })
        : undefined,
    );
    mount();
    await expect(
      screen.findByText("Couldn’t load comments"),
    ).resolves.toBeTruthy();
    expect(screen.getAllByText(UNREAD).length).toBeGreaterThan(0);
  });

  it.each([
    { total: 0, message: "No comments yet." },
    { total: null, message: "No recent comments to show. Total unavailable." },
  ])(
    "reports an empty comments list once when the total is $total",
    async ({ total, message }) => {
      answerReads((url) =>
        url.includes("/api/admin/comments")
          ? Response.json({ comments: [], total })
          : undefined,
      );
      mount();

      const comments = within(
        screen.getByRole("region", { name: "Recent comments" }),
      );

      const status = comments.getByRole("status", { name: "Loading comments" });

      await comments.findByText(message);
      expect(comments.getByRole("status")).toBe(status);
      expect(status.textContent).toBe(message);
      expect(comments.queryByText(/Showing|0 of 0/)).toBeNull();
      expect(comments.queryByRole("list")).toBeNull();
    },
  );

  it("shows a refusal in the page's own words when the route's are not text", async () => {
    answerReads((url) =>
      url.includes("/api/admin/comments")
        ? Response.json({ error: { message: "x" } }, { status: 500 })
        : undefined,
    );
    mount();
    await expect(
      screen.findByText("Couldn’t load comments"),
    ).resolves.toBeTruthy();
    expect(screen.getByText("Could not load moderation data.")).toBeTruthy();
  });

  it("says profile revisions couldn't be loaded when a worker's security level is one the page does not know", async () => {
    stubServer({
      profiles: () =>
        Response.json({
          revisions: [
            {
              id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
              ministry_assignment_id: WORKER,
              display_name: "River",
              story: "Working with families",
              tagline: "Serving",
              review_state: "submitted",
              photo_asset_id: null,
              worker: {
                display_name: "River",
                public_alias: null,
                security_level: "secret",
                security_level_source: "manual",
                do_not_publish: false,
              },
            },
          ],
          hasMore: false,
        }),
    });
    mount();
    fireEvent.click(await screen.findByRole("tab", { name: "Profiles" }));
    await expect(
      screen.findByText("Couldn’t load profile revisions."),
    ).resolves.toBeTruthy();
    expect(screen.queryByText("River")).toBeNull();
  });

  it("updates the loading status when there are no profile revisions", async () => {
    stubServer();
    mount();
    fireEvent.click(await screen.findByRole("tab", { name: "Profiles" }));

    const profiles = within(
      screen.getByRole("region", { name: "Profile revisions" }),
    );

    const status = profiles.getByRole("status");
    expect(status.textContent).toBe("Loading profile revisions…");
    await profiles.findByText("No profile revisions yet.");
    expect(profiles.getByRole("status")).toBe(status);
    expect(status.textContent).toBe("No profile revisions yet.");
    expect(profiles.queryByRole("button")).toBeNull();
  });

  it("lets staff return to earlier profile revisions when the next page fails or comes back empty", async () => {
    const revisions = Array.from({ length: 20 }, (_, index) => ({
      id: String(index),
      ministry_assignment_id: WORKER,
      display_name: `Revision ${index + 1}`,
      story: null,
      tagline: null,
      photo_asset_id: null,
      review_state: "withdrawn",
    }));

    const secondPage = [
      Response.json({}, { status: 503 }),
      Response.json({ revisions: [], hasMore: false }),
    ];

    answerReads((url) => {
      if (url.endsWith("/profile-revisions?offset=0")) {
        return Response.json({ revisions, hasMore: true });
      }

      return url.endsWith("/profile-revisions?offset=20")
        ? secondPage.shift()
        : undefined;
    });
    mount();
    fireEvent.click(await screen.findByRole("tab", { name: "Profiles" }));

    const profiles = within(
      screen.getByRole("region", { name: "Profile revisions" }),
    );

    fireEvent.click(await profiles.findByRole("button", { name: "Next" }));

    const alert = await profiles.findByRole("alert");
    expect(alert.textContent).toContain("Couldn’t load profile revisions.");
    expect(profiles.getByRole("button", { name: "Previous" })).toBeTruthy();
    expect(profiles.queryByRole("button", { name: "Next" })).toBeNull();
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    await expect(
      profiles.findByText("No profile revisions on this page."),
    ).resolves.toBeTruthy();
    expect(profiles.queryByRole("alert")).toBeNull();
    expect(profiles.queryByRole("button", { name: "Next" })).toBeNull();
    fireEvent.click(profiles.getByRole("button", { name: "Previous" }));
    await expect(profiles.findByText("Revision 1")).resolves.toBeTruthy();
    expect(profiles.queryByRole("button", { name: "Previous" })).toBeNull();
  });

  it("says a publication policy is unavailable when its mode is one the page does not know", async () => {
    identity.capabilities = ["updates.review", "safety.restrict_publication"];
    stubServer({
      policies: () =>
        Response.json({
          policies: [
            {
              ministry_assignment_id: WORKER,
              path: "update",
              mode: "paused",
              reason: "Trusted writer",
            },
          ],
        }),
    });
    mount();
    await screen.findByText("Waiting update");
    expect(
      (await screen.findAllByText("Publication policy unavailable")).length,
    ).toBeGreaterThan(0);
  });

  it("calls a decision whose answer is not its receipt unconfirmed (item 8)", async () => {
    stubServer({ review: () => Response.json({ ok: true }) });
    mount();
    await screen.findByText("Waiting update");
    fireEvent.click(
      screen.getByRole("button", { name: "Don’t approve Clinic opens" }),
    );
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Reason" }), {
      target: { value: "Names a partner church" },
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Don’t approve" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await expect(
      screen.findByText(unconfirmed("Clinic opens")),
    ).resolves.toBeTruthy();
  });
});
