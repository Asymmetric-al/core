// @vitest-environment jsdom
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { getQueryClient } from "../../../../../../packages/database/providers/query-client";
import {
  identity,
  mount,
  stubServer,
  unconfirmed,
  WORKER,
} from "./review-queue-fixture";

const UNREAD = "The moderation data couldn’t be read.";

const author = { first_name: "Lee", last_name: null, avatar_url: null };

const revision = {
  id: "pending",
  ministry_assignment_id: WORKER,
  display_name: "River",
  story: null,
  tagline: null,
  photo_asset_id: null,
  review_state: "submitted",
};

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

  it.each([
    "review queue",
    "profile revisions",
    "posts",
    "comments",
    "publication policies",
  ])(
    "returns focus to the Moderation heading when Retry %s recovers",
    async (name) => {
      const { reads } = stubServer();
      mount();
      await screen.findByText("Waiting update");

      if (name === "profile revisions") {
        fireEvent.click(screen.getByRole("tab", { name: "Profiles" }));
        await screen.findByText("No profile revisions yet.");
      }

      reads.fail = true;
      await act(() => getQueryClient().refetchQueries());

      const retry = await screen.findByRole("button", {
        name: `Retry ${name}`,
      });

      retry.focus();
      expect(document.activeElement).toBe(retry);
      reads.fail = false;
      fireEvent.click(retry);
      await waitFor(() => expect(retry.isConnected).toBe(false));
      expect(document.activeElement).toBe(
        screen.getByRole("heading", { level: 1, name: "Moderation" }),
      );
    },
  );

  it("leaves focus on search when staff move there while retrying the queue", async () => {
    const { reads } = stubServer();
    mount();
    await screen.findByText("Waiting update");
    reads.fail = true;
    await act(() => getQueryClient().refetchQueries());

    const retry = await screen.findByRole("button", {
      name: "Retry review queue",
    });

    const search = screen.getByLabelText("Search loaded updates");
    reads.fail = false;
    retry.focus();
    fireEvent.click(retry);
    search.focus();
    await waitFor(() => expect(retry.isConnected).toBe(false));
    expect(document.activeElement).toBe(search);
  });

  it("keeps a revision and Next when approval cannot refresh, but never restores a refused revision from cache", async () => {
    let status = 200;

    const { sent } = stubServer({
      profiles: () =>
        Response.json({ revisions: [revision], hasMore: true }, { status }),
      profileDecision: () => {
        status = 500;

        return Response.json({ success: true });
      },
    });

    mount();
    fireEvent.click(await screen.findByRole("tab", { name: "Profiles" }));

    const profiles = within(
      screen.getByRole("region", { name: "Profile revisions" }),
    );

    fireEvent.click(
      await profiles.findByRole("button", { name: /Approve waiting revision/ }),
    );
    await profiles.findByRole("alert");
    expect(profiles.getByText("River")).toBeTruthy();
    expect(profiles.getByRole("button", { name: "Next" })).toBeTruthy();
    expect(profiles.getByText(/may be out of date/i)).toBeTruthy();
    status = 403;
    fireEvent.click(
      profiles.getByRole("button", { name: "Retry profile revisions" }),
    );
    await profiles.findByText("Couldn’t load profile revisions.");
    expect(profiles.queryByText("River")).toBeNull();
    expect(profiles.queryByRole("button", { name: "Next" })).toBeNull();
    status = 500;
    await act(() => getQueryClient().refetchQueries());
    expect(profiles.getByText("Couldn’t load profile revisions.")).toBeTruthy();
    expect(profiles.queryByText("River")).toBeNull();
    expect(sent).toHaveLength(1);
  });

  it("keeps an approved profile read-only until its new state is known", async () => {
    let status = 200;
    let state = "submitted";

    const { sent } = stubServer({
      profiles: () =>
        Response.json(
          { revisions: [{ ...revision, review_state: state }], hasMore: false },
          { status },
        ),
      profileDecision: () => {
        state = "approved";
        status = 500;

        return Response.json({ success: true });
      },
    });

    mount();
    fireEvent.click(await screen.findByRole("tab", { name: "Profiles" }));
    fireEvent.click(
      await screen.findByRole("button", { name: /Approve waiting revision/ }),
    );

    const retry = await screen.findByRole("button", {
      name: "Retry profile revisions",
    });

    expect(screen.getByText("River")).toBeTruthy();

    for (const action of ["Withdraw", "Reject", "Approve"]) {
      const button = screen.getByRole("button", {
        name: new RegExp(`^${action} waiting revision`),
      });

      fireEvent.click(button);
      expect(screen.queryByRole("dialog")).toBeNull();
    }

    expect(sent).toHaveLength(1);
    status = 200;
    fireEvent.click(retry);
    fireEvent.click(
      await screen.findByRole("button", { name: /Withdraw approved revision/ }),
    );
    await screen.findByText(/removes it from public profile reads/);
  });

  it.each([
    { trigger: /Withdraw waiting revision/, submit: "Withdraw revision" },
    { trigger: /Profile publication policy for/, submit: "Save policy" },
  ])(
    "requires a new decision when the value behind $submit changes during recovery",
    async ({ trigger, submit }) => {
      identity.capabilities = ["updates.review", "safety.restrict_publication"];
      let changed = false;

      const { reads, sent } = stubServer({
        profiles: () =>
          Response.json({
            revisions: [
              { ...revision, review_state: changed ? "approved" : "submitted" },
            ],
            hasMore: false,
          }),
        policies: () =>
          Response.json({
            policies: [
              {
                ministry_assignment_id: WORKER,
                path: "profile",
                mode: changed ? "automatic" : "review",
                reason: "Field review",
              },
            ],
          }),
      });

      mount();
      fireEvent.click(await screen.findByRole("tab", { name: "Profiles" }));
      fireEvent.click(await screen.findByRole("button", { name: trigger }));
      const dialog = await screen.findByRole("dialog");
      fireEvent.change(
        within(dialog).getByRole("textbox", { name: "Reason" }),
        {
          target: { value: "Check this profile" },
        },
      );
      const save = within(dialog).getByRole("button", { name: submit });
      reads.fail = true;
      await act(() => getQueryClient().refetchQueries());
      await waitFor(() => expect(save).toHaveProperty("disabled", true));
      changed = true;
      reads.fail = false;
      await act(() => getQueryClient().refetchQueries());
      await screen.findByText("Approved");
      fireEvent.click(save);
      expect(sent).toHaveLength(0);
      expect(within(dialog).getByRole("status").textContent).toMatch(/close/i);
    },
  );

  it("joins repeated profile retries and withdraws revisions as soon as a 403 arrives, before its body", async () => {
    const retryAnswer = Promise.withResolvers<Response>();
    const delayedBody = Promise.withResolvers<unknown>();
    const { fetcher } = stubServer();
    let reads = 0;

    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (!url.includes("/profile-revisions")) {
        return await fetcher(url, init);
      }

      reads += 1;

      if (reads === 1) {
        return Response.json({ revisions: [revision], hasMore: true });
      }

      return reads === 3
        ? await retryAnswer.promise
        : Response.json({}, { status: 500 });
    });
    mount();
    fireEvent.click(await screen.findByRole("tab", { name: "Profiles" }));
    await screen.findByText("River");
    await act(() => getQueryClient().refetchQueries());

    const retry = await screen.findByRole("button", {
      name: "Retry profile revisions",
    });

    fireEvent.click(retry);
    fireEvent.click(retry);
    const refused = new Response(null, { status: 403 });
    vi.spyOn(refused, "json").mockReturnValue(delayedBody.promise);

    try {
      await act(async () => {
        retryAnswer.resolve(refused);
        await retryAnswer.promise;
      });
      expect(reads).toBe(3);
      await screen.findByText("Couldn’t load profile revisions.");
      expect(screen.queryByText("River")).toBeNull();
      expect(screen.queryByRole("button", { name: "Next" })).toBeNull();
    } finally {
      delayedBody.resolve({ error: "Forbidden" });
    }

    await act(() => getQueryClient().refetchQueries());
    expect(screen.queryByText("River")).toBeNull();
  });

  it("closes a profile policy editor on the refusal headers without waiting for a reason", async () => {
    identity.capabilities = ["updates.review", "safety.restrict_publication"];
    const body = Promise.withResolvers<unknown>();
    const refused = new Response(null, { status: 403 });
    vi.spyOn(refused, "json").mockReturnValue(body.promise);
    let allowed = true;

    stubServer({
      profiles: () => Response.json({ revisions: [revision], hasMore: false }),
      policies: () => (allowed ? Response.json({ policies: [] }) : refused),
    });
    mount();
    fireEvent.click(await screen.findByRole("tab", { name: "Profiles" }));
    const editor = { name: /Profile publication policy for/ };
    fireEvent.click(await screen.findByRole("button", editor));
    const dialog = await screen.findByRole("dialog");
    allowed = false;
    const reading = getQueryClient().refetchQueries();

    try {
      await waitFor(() => expect(dialog.isConnected).toBe(false));
      expect(screen.queryByRole("button", editor)).toBeNull();
      expect(screen.getByText("River")).toBeTruthy();
      await waitFor(() =>
        expect(document.activeElement).toBe(
          screen.getByRole("heading", { name: /^Worker /, level: 3 }),
        ),
      );
    } finally {
      body.resolve({ error: "Policy access was withdrawn" });
      await reading;
    }

    await screen.findByText("Policy access was withdrawn");
  });

  it("lands focus on the card heading when an unsubmitted dialog closes after a refresh disables its opener", async () => {
    const { reads } = stubServer();
    mount();
    await screen.findByText("Waiting update");

    const opener = screen.getByRole("button", {
      name: "Don’t approve Clinic opens",
    });

    opener.focus();
    fireEvent.click(opener);
    const dialog = await screen.findByRole("dialog");

    await waitFor(() =>
      expect(dialog.contains(document.activeElement)).toBe(true),
    );

    reads.fail = true;
    await act(() => getQueryClient().refetchQueries());
    await waitFor(() => expect(opener).toHaveProperty("disabled", true));

    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("heading", { name: "Clinic opens", level: 3 }),
      ),
    );
  });

  it("marks profile cards with their page offset so focus handoff stays on the same page", async () => {
    const revisions = Array.from({ length: 20 }, (_, index) => ({
      id: `rev-${index}`,
      ministry_assignment_id: WORKER,
      display_name: `Revision ${index + 1}`,
      story: null,
      tagline: null,
      photo_asset_id: null,
      review_state: "submitted",
    }));

    answerReads((url) => {
      if (url.endsWith("/profile-revisions?offset=0")) {
        return Response.json({ revisions, hasMore: true });
      }

      return url.endsWith("/profile-revisions?offset=20")
        ? Response.json({
            revisions: [
              { ...revision, id: "rev-20", display_name: "Page Two" },
            ],
            hasMore: false,
          })
        : undefined;
    });

    mount();
    fireEvent.click(await screen.findByRole("tab", { name: "Profiles" }));
    const first = await screen.findByText("Revision 1");
    expect(
      first.closest("[data-review-card]")?.getAttribute("data-review-page"),
    ).toBe("0");

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    const second = await screen.findByText("Page Two");
    expect(
      second.closest("[data-review-card]")?.getAttribute("data-review-page"),
    ).toBe("20");
  });

  it("offers no profile policy editor after a refusal, including when the next read fails", async () => {
    identity.capabilities = ["updates.review", "safety.restrict_publication"];
    let status = 200;
    stubServer({
      profiles: () => Response.json({ revisions: [revision], hasMore: false }),
      policies: () =>
        status === 200
          ? Response.json({ policies: [] })
          : Response.json({ error: `Policies ${status}` }, { status }),
    });
    mount();
    fireEvent.click(await screen.findByRole("tab", { name: "Profiles" }));

    const editor = { name: /Profile publication policy for/ };
    await screen.findByRole("button", editor);

    for (const code of [403, 500]) {
      status = code;
      await act(() => getQueryClient().refetchQueries());
      await screen.findByText(`Policies ${code}`);
      expect(screen.queryByRole("button", editor)).toBeNull();
      expect(screen.getByText("River")).toBeTruthy();
    }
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
      Response.json({}, { status: 500 }),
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
    await act(() => getQueryClient().refetchQueries());
    await profiles.findByRole("alert");
    expect(
      profiles.getByText("No profile revisions on this page."),
    ).toBeTruthy();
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
