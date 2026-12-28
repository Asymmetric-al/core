// @vitest-environment jsdom
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { assert, describe, expect, it, test } from "vitest";
import { getQueryClient } from "../../../../../../packages/database/providers/query-client";
import {
  identity,
  WORKER,
  NOTHING_CHANGED,
  stubServer,
  mount,
} from "./review-queue-fixture";

describe("Mission Control's review queue (AL-2680, WP7 pull request 1)", () => {
  it("lists the updates waiting for review and approves one with the version it shows, then reloads the queue (fix round S4)", async () => {
    const { fetcher, sent } = stubServer();
    mount();
    await expect(screen.findByText("Waiting update")).resolves.toBeTruthy();
    expect(
      fetcher.mock.calls.some(([url]) =>
        url.includes("reviewState=submitted&status=published"),
      ),
    ).toBe(true);
    const before = fetcher.mock.calls.length;
    fireEvent.click(
      screen.getByRole("button", { name: "Approve Clinic opens" }),
    );
    await waitFor(() =>
      expect(sent).toEqual([
        {
          url: "/api/admin/posts/waiting/review",
          method: "POST",
          body: { decision: "approve", version: 2 },
        },
      ]),
    );
    await waitFor(() =>
      expect(fetcher.mock.calls.length).toBeGreaterThan(before + 1),
    );
  });

  it("keeps the last policy after approval when the refresh fails, then removes it and its control on refusal", async () => {
    identity.capabilities = ["updates.review", "safety.restrict_publication"];
    let status = 200;

    const { reads, sent } = stubServer({
      policies: () =>
        status === 200
          ? Response.json({
              policies: [
                {
                  ministry_assignment_id: WORKER,
                  path: "update",
                  mode: "automatic",
                  reason: "Trusted writer",
                },
              ],
            })
          : Response.json({ error: `Policies ${status}` }, { status }),
    });

    const policy = /Lee’s updates publish without review/;
    mount();
    await screen.findByText(policy);
    reads.fail = true;
    fireEvent.click(
      screen.getByRole("button", { name: "Approve Clinic opens" }),
    );
    await screen.findByRole("button", { name: "Retry review queue" });
    expect(sent).toHaveLength(1);
    expect(screen.getByText("Waiting update")).toBeTruthy();
    expect(screen.getByText(policy)).toBeTruthy();
    expect(screen.queryByText("Publication policy unavailable")).toBeNull();

    for (const name of [
      "Approve Clinic opens",
      "Don’t approve Clinic opens",
      "Publication policy for Lee",
    ]) {
      fireEvent.click(screen.getByRole("button", { name }));
      expect(screen.queryByRole("dialog")).toBeNull();
    }

    expect(sent).toHaveLength(1);
    reads.fail = false;

    for (const code of [403, 500]) {
      status = code;
      fireEvent.click(
        screen.getByRole("button", { name: "Retry publication policies" }),
      );
      await screen.findByText(`Policies ${code}`);
      expect(screen.queryByText(policy)).toBeNull();
      expect(screen.getByText("Publication policy unavailable")).toBeTruthy();
      expect(
        screen.queryByRole("button", { name: "Publication policy for Lee" }),
      ).toBeNull();
      expect(screen.getByText("Waiting update")).toBeTruthy();
    }

    fireEvent.click(screen.getByRole("button", { name: "Retry review queue" }));
    await screen.findByRole("tab", { name: "All posts", selected: true });
    fireEvent.click(screen.getByRole("button", { name: "Retry posts" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Approve Clinic opens" }),
      ).toBeNull(),
    );
    expect(
      screen.getByRole("button", { name: "Withdraw Clinic opens" }),
    ).toBeTruthy();
    expect(sent).toHaveLength(1);
  });

  it("checks the reason when it is sent: a blank one gets a field error, aria-invalid, its description and focus, and nothing is sent; a reason is sent (WP7 1b, item 1)", async () => {
    const { sent } = stubServer();
    mount();
    await screen.findByText("Waiting update");
    fireEvent.click(
      screen.getByRole("button", { name: "Don’t approve Clinic opens" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain(
      "every feed but its author’s and a reviewer’s",
    );

    const submit = within(dialog).getByRole("button", {
      name: "Don’t approve",
    });

    assert.instanceOf(submit, HTMLButtonElement);

    const reason = within(dialog).getByRole("textbox", { name: "Reason" });

    for (const blank of ["", "  ​ "]) {
      fireEvent.change(reason, { target: { value: blank } });
      expect(submit.disabled).toBe(false);
      fireEvent.click(submit);
      const error = await within(dialog).findByText("Give a reason.");
      expect(reason.getAttribute("aria-invalid")).toBe("true");
      expect(reason.getAttribute("aria-describedby")?.split(" ")).toContain(
        error.id,
      );
      expect(document.activeElement).toBe(reason);
    }

    expect(sent).toEqual([]);
    fireEvent.change(reason, {
      target: { value: "Names a partner church" },
    });
    expect(within(dialog).queryByText("Give a reason.")).toBeNull();
    expect(reason.getAttribute("aria-invalid")).toBeNull();
    fireEvent.click(submit);
    await waitFor(() =>
      expect(sent).toEqual([
        {
          url: "/api/admin/posts/waiting/review",
          method: "POST",
          body: {
            decision: "reject",
            version: 2,
            reason: "Names a partner church",
          },
        },
      ]),
    );
  });

  it("binds a rejection to the version its dialog opened on: after the list refreshes with new words the server refuses it, and the dialog says the update changed and shows the new words (WP7 1b, item 2)", async () => {
    const { sent, queue } = stubServer();
    mount();
    await screen.findByText("Waiting update");
    fireEvent.click(
      screen.getByRole("button", { name: "Don’t approve Clinic opens" }),
    );
    const dialog = await screen.findByRole("dialog");
    queue.waiting = {
      ...queue.waiting,
      content: "<p>Waiting update, revised</p>",
      content_version: 3,
    };
    await getQueryClient().invalidateQueries({ queryKey: ["moderation"] });
    await screen.findByText("Waiting update, revised");
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Reason" }), {
      target: { value: "Names a partner church" },
    });

    const versions = () =>
      sent.map(({ body }) => {
        assert(body instanceof Object && !Array.isArray(body));
        assert("version" in body);

        return body.version;
      });

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Don’t approve" }),
    );
    await waitFor(() => expect(versions()).toEqual([2]));
    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      "The update changed since it was read",
    );
    expect(
      within(dialog).getByText(
        "This update changed after you opened it. Its words now:",
      ),
    ).toBeTruthy();
    expect(within(dialog).getByText("Waiting update, revised")).toBeTruthy();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Don’t approve" }),
    );
    await waitFor(() => expect(versions()).toEqual([2, 3]));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  describe("a rejection is bound to one version at a time, the one its dialog shows (WP7 1b fix round, V2)", () => {
    const CHANGED = "This update changed after you opened it. Its words now:";

    async function openRejection() {
      const server = stubServer();
      mount();
      await screen.findByText("Waiting update");
      fireEvent.click(
        screen.getByRole("button", { name: "Don’t approve Clinic opens" }),
      );
      const dialog = await screen.findByRole("dialog");
      fireEvent.change(
        within(dialog).getByRole("textbox", { name: "Reason" }),
        { target: { value: "Names a partner church" } },
      );

      const authorEdits = async (words: string, version: number) => {
        server.queue.waiting = {
          ...server.queue.waiting,
          content: `<p>${words}</p>`,
          content_version: version,
        };
        await getQueryClient().invalidateQueries({ queryKey: ["moderation"] });
        await screen.findAllByText(words);
      };

      const versions = () =>
        server.sent.map(({ body }) => {
          assert(body instanceof Object && !Array.isArray(body));
          assert("version" in body);

          return body.version;
        });

      const send = async (expected: (number | undefined)[]) => {
        fireEvent.click(
          within(dialog).getByRole("button", { name: "Don’t approve" }),
        );
        await waitFor(() => expect(versions()).toEqual(expected));
        await waitFor(() =>
          expect(
            within(dialog).queryByRole("button", { name: "Cancel" }),
          ).toHaveProperty("disabled", false),
        );
      };

      const sendLast = async (expected: (number | undefined)[]) => {
        fireEvent.click(
          within(dialog).getByRole("button", { name: "Don’t approve" }),
        );
        await waitFor(() => expect(versions()).toEqual(expected));
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      };

      return { ...server, dialog, authorEdits, send, sendLast };
    }

    it("moves from 2 to 3 only when 2 is refused, and stays on 3 when the update reaches 4 while it is open: the click after 4 arrives is refused and 4 is shown", async () => {
      const { dialog, authorEdits, send, sendLast } = await openRejection();
      await authorEdits("Waiting update, revised", 3);
      await send([2]);
      expect(within(dialog).getByText(CHANGED)).toBeTruthy();
      expect(within(dialog).getByText("Waiting update, revised")).toBeTruthy();
      await authorEdits("Waiting update, revised again", 4);
      expect(within(dialog).getByText("Waiting update, revised")).toBeTruthy();
      expect(
        within(dialog).queryByText("Waiting update, revised again"),
      ).toBeNull();
      await send([2, 3]);
      expect((await within(dialog).findByRole("alert")).textContent).toContain(
        "The update changed since it was read",
      );
      await expect(
        within(dialog).findByText("Waiting update, revised again"),
      ).resolves.toBeTruthy();
      await sendLast([2, 3, 4]);
    });

    it("keeps the version it opened on after a failure that is not a refusal as changed, even when a refresh then brings newer words: the next click sends that version and is refused", async () => {
      const { dialog, authorEdits, send, sendLast, faults } =
        await openRejection();

      faults.push("fail");
      await send([2]);
      expect((await within(dialog).findByRole("alert")).textContent).toContain(
        NOTHING_CHANGED,
      );
      await authorEdits("Waiting update, revised", 3);
      expect(within(dialog).queryByText(CHANGED)).toBeNull();
      await send([2, 2]);
      await expect(within(dialog).findByText(CHANGED)).resolves.toBeTruthy();
      expect(within(dialog).getByText("Waiting update, revised")).toBeTruthy();
      await sendLast([2, 2, 3]);
    });

    it("keeps 3 after a retry at 3 fails, and sends 3 again", async () => {
      const { dialog, authorEdits, send, sendLast, faults } =
        await openRejection();

      await authorEdits("Waiting update, revised", 3);
      await send([2]);
      faults.push("fail");
      await send([2, 3]);
      expect(within(dialog).getByText(CHANGED)).toBeTruthy();
      expect(within(dialog).getByText("Waiting update, revised")).toBeTruthy();
      await sendLast([2, 3, 3]);
    });

    it("never shows another staff member’s cached version when a conflict cannot refresh", async () => {
      const { dialog, queue, reads, send } = await openRejection();
      queue.waiting.content_version = 3;
      getQueryClient().setQueryData(
        ["moderation", "tenant-a", "user-b", "admin", "admin", "review", 0],
        {
          posts: [
            { ...queue.waiting, content: "<p>Another reader’s copy</p>" },
          ],
        },
      );
      reads.fail = true;
      await send([2]);
      expect(within(dialog).getByRole("alert").textContent).toContain(
        "The update changed since it was read",
      );
      expect(within(dialog).queryByText("Another reader’s copy")).toBeNull();
      expect(within(dialog).queryByText(CHANGED)).toBeNull();
    });

    it("scrolls inside the viewport, so long changed words leave the reason and the buttons reachable", async () => {
      const { dialog } = await openRejection();
      expect(dialog.className).toContain("overflow-y-auto");
    });
  });

  it("cannot withdraw a newer post from an outdated list, even from a dialog that was already open", async () => {
    const { queue, reads, sent } = stubServer();
    mount();
    fireEvent.click(await screen.findByRole("tab", { name: "All posts" }));
    const withdraw = { name: "Withdraw Term two begins" };
    fireEvent.click(await screen.findByRole("button", withdraw));
    const dialog = await screen.findByRole("dialog");
    const reason = within(dialog).getByRole("textbox", { name: "Reason" });
    fireEvent.change(reason, { target: { value: "Shared a location" } });
    queue.live.content_version = 6;
    queue.live.content = "<p>Revised update</p>";
    reads.fail = true;
    await act(() => getQueryClient().refetchQueries());
    await screen.findByText("Couldn’t refresh posts");
    expect(screen.getByText("Live update")).toBeTruthy();

    const submit = within(dialog).getByRole("button", {
      name: "Withdraw update",
    });

    const form = submit.closest("form");
    assert.isNotNull(form);
    fireEvent.submit(form);
    expect(sent).toHaveLength(0);
    expect(submit).toHaveProperty("disabled", true);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByRole("button", withdraw));
    expect(screen.queryByRole("dialog")).toBeNull();
    reads.fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry posts" }));
    await screen.findByText("Revised update");
    fireEvent.click(screen.getByRole("button", withdraw));
    await screen.findByRole("dialog");
    expect(sent).toHaveLength(0);
  });

  it("never transfers an open withdrawal to another version when the failed list recovers in the background", async () => {
    const { queue, reads, sent } = stubServer();
    mount();
    fireEvent.click(await screen.findByRole("tab", { name: "All posts" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Withdraw Term two begins" }),
    );
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Reason" }), {
      target: { value: "Shared a location" },
    });
    reads.fail = true;
    await act(() => getQueryClient().refetchQueries());
    await screen.findByText("Couldn’t refresh posts");
    queue.live.content_version = 6;
    queue.live.content = "<p>Revised update</p>";
    reads.fail = false;
    await act(() => getQueryClient().refetchQueries());
    await screen.findByText("Revised update");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Withdraw update" }),
    );
    expect(sent).toHaveLength(0);
    expect(within(dialog).getByRole("status").textContent).toMatch(/close/i);
  });

  it("withdraws an approved update from All posts with a reason, and offers no withdrawal on one still waiting there", async () => {
    const { sent } = stubServer();
    mount();
    await screen.findByText("Waiting update");
    fireEvent.click(screen.getByRole("tab", { name: "All posts" }));
    await screen.findByText("Live update");
    expect(
      screen.queryByRole("button", { name: "Withdraw Clinic opens" }),
    ).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Withdraw Term two begins" }),
    );
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Reason" }), {
      target: { value: "Shared a location" },
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Withdraw update" }),
    );
    await waitFor(() =>
      expect(sent).toEqual([
        {
          url: "/api/admin/posts/live/review",
          method: "POST",
          body: { decision: "withdraw", reason: "Shared a location" },
        },
      ]),
    );
  });

  it("checks the reason of a withdrawal and of a publication policy the same way when it is sent (WP7 1b, item 1)", async () => {
    identity.capabilities = ["updates.review", "safety.restrict_publication"];
    const { sent } = stubServer();
    mount();
    await screen.findByText("Waiting update");
    fireEvent.click(screen.getByRole("tab", { name: "All posts" }));
    await screen.findByText("Live update");

    for (const [open, send] of [
      ["Withdraw Term two begins", "Withdraw update"],
      ["Publication policy for Lee", "Save policy"],
    ] as const) {
      const entry = screen.getAllByRole("button", { name: open })[0];
      assert.isDefined(entry);
      fireEvent.click(entry);
      const dialog = await screen.findByRole("dialog");
      const reason = within(dialog).getByRole("textbox", { name: "Reason" });
      fireEvent.click(within(dialog).getByRole("button", { name: send }));
      const error = await within(dialog).findByText("Give a reason.");
      expect(reason.getAttribute("aria-invalid")).toBe("true");
      expect(reason.getAttribute("aria-describedby")?.split(" ")).toContain(
        error.id,
      );
      expect(document.activeElement).toBe(reason);
      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    }

    expect(sent).toEqual([]);
  });

  it("shows the server's refusal beside the update, keeps it in the queue and reloads the queue, since the refusal means it changed (fix round A3)", async () => {
    const { fetcher } = stubServer({
      review: () =>
        Response.json(
          { error: "The update changed since it was read" },
          { status: 409 },
        ),
    });

    mount();
    await screen.findByText("Waiting update");
    const before = fetcher.mock.calls.length;
    fireEvent.click(
      screen.getByRole("button", { name: "Approve Clinic opens" }),
    );
    expect((await screen.findByRole("alert")).textContent).toContain(
      "The update changed since it was read",
    );
    expect(screen.getByText("Waiting update")).toBeTruthy();
    await waitFor(() =>
      expect(fetcher.mock.calls.length).toBeGreaterThan(before + 1),
    );
  });

  it("reserves Published for the approved, unrestricted update across Queue and All posts", async () => {
    stubServer();
    mount();
    await screen.findByText("Waiting update");
    expect(screen.queryByText("Published")).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "All posts" }));
    await screen.findByText("Held update");
    const published = screen.getByText("Published").closest("li");
    assert.instanceOf(published, HTMLElement);
    expect(within(published).getByText("Live update")).toBeTruthy();
    expect(within(published).getByText("Approved")).toBeTruthy();
  });

  it.each([
    ["rejected", "Not approved"],
    ["withdrawn", "Withdrawn"],
  ])(
    "shows a %s decision without Published in All posts",
    async (state, label) => {
      const { queue } = stubServer();
      queue.live.review_state = state;
      mount();
      await screen.findByText("Waiting update");
      fireEvent.click(screen.getByRole("tab", { name: "All posts" }));
      await screen.findByText(label);
      expect(screen.queryByText("Published")).toBeNull();
    },
  );

  it("marks a withheld update in All posts and says who still sees it (fix round C5)", async () => {
    stubServer();
    mount();
    await screen.findByText("Waiting update");
    fireEvent.click(screen.getByRole("tab", { name: "All posts" }));
    await screen.findByText("Held update");
    expect(screen.getAllByText("Withheld")).toHaveLength(1);
    expect(
      screen.getByText(
        "Withheld while its worker is restricted: off every feed but its author’s and a reviewer’s.",
      ),
    ).toBeTruthy();
  });
});

describe("the publication policy of a missionary path (AL-2680, WP7 pull request 1)", () => {
  it("shows each update's policy, and lets staff who may restrict publication set it with a reason", async () => {
    identity.capabilities = ["updates.review", "safety.restrict_publication"];
    const { sent } = stubServer();
    mount();
    await screen.findByText("Waiting update");
    expect(
      screen.getByText(
        "Lee’s updates publish without review if staff have confirmed the missionary’s security level as Standard and the missionary is not marked do not publish",
      ),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Publication policy for Lee" }),
    );
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(
      within(dialog).getByRole("radio", { name: "Review each update first" }),
    );
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Reason" }), {
      target: { value: "New to the field" },
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Save policy" }),
    );
    await waitFor(() =>
      expect(sent).toEqual([
        {
          url: "/api/admin/publication-policies",
          method: "PUT",
          body: {
            ministryAssignmentId: WORKER,
            path: "update",
            mode: "review",
            reason: "New to the field",
          },
        },
      ]),
    );
  });

  it("keeps a confirmed policy save visible but read-only until the policies refresh", async () => {
    identity.capabilities = ["updates.review", "safety.restrict_publication"];
    const { reads, sent } = stubServer();
    const editor = { name: "Publication policy for Lee" };
    const review = { name: "Review each update first" };
    mount();
    await screen.findByText(/Lee’s updates publish without review/);
    fireEvent.click(screen.getByRole("button", editor));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("radio", review));
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Reason" }), {
      target: { value: "New to the field" },
    });
    reads.fail = true;
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Save policy" }),
    );

    const retry = await screen.findByRole("button", {
      name: "Retry publication policies",
    });

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent).toHaveLength(1);
    reads.fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry review queue" }));
    await waitFor(() =>
      expect(screen.queryByText("Couldn’t refresh review queue")).toBeNull(),
    );
    fireEvent.click(screen.getByRole("button", editor));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("Lee’s updates wait for review")).toBeTruthy();
    fireEvent.click(retry);
    await waitFor(() => expect(retry.isConnected).toBe(false));
    fireEvent.click(screen.getByRole("button", editor));
    const reopened = await screen.findByRole("dialog");
    expect(
      within(reopened).getByRole("radio", { ...review, checked: true }),
    ).toBeTruthy();
    expect(sent).toHaveLength(1);
  });

  it("shows no policy and offers no control while the policies are unknown, and says so when they fail to load (fix round A2)", async () => {
    identity.capabilities = ["updates.review", "safety.restrict_publication"];
    stubServer({
      policies: () => Response.json({ error: "unavailable" }, { status: 500 }),
    });
    mount();
    await screen.findByText("Waiting update");
    expect(
      (await screen.findAllByText("Publication policy unavailable")).length,
    ).toBeGreaterThan(0);
    expect(
      screen.queryByText(/updates (wait for review|publish without review)/),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Publication policy for/ }),
    ).toBeNull();
  });

  it("opens the policy dialog on the stored mode every time, not on a choice left unsaved (fix round A2)", async () => {
    identity.capabilities = ["updates.review", "safety.restrict_publication"];
    stubServer();
    mount();
    await screen.findByText("Waiting update");

    const open = async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Publication policy for Lee" }),
      );

      return await screen.findByRole("dialog");
    };

    let dialog = await open();
    fireEvent.click(
      within(dialog).getByRole("radio", { name: "Review each update first" }),
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    dialog = await open();
    expect(
      within(dialog)
        .getByRole("radio", { name: "Publish without review" })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("shows the mode the server stored once a policy is saved, from a stand-in that refuses what the route refuses and stores what it accepts (fix round F6)", async () => {
    identity.capabilities = ["updates.review", "safety.restrict_publication"];
    stubServer();
    mount();
    await screen.findByText("Waiting update");
    expect(
      screen.getByText(
        "Lee’s updates publish without review if staff have confirmed the missionary’s security level as Standard and the missionary is not marked do not publish",
      ),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Publication policy for Lee" }),
    );
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(
      within(dialog).getByRole("radio", { name: "Review each update first" }),
    );
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Reason" }), {
      target: { value: "New to the field" },
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Save policy" }),
    );
    await expect(
      screen.findByText("Lee’s updates wait for review"),
    ).resolves.toBeTruthy();
  });

  it("says in the policy dialog that publishing without review needs a security level staff have confirmed as Standard and a missionary not marked do not publish (AL-2911)", async () => {
    identity.capabilities = ["updates.review", "safety.restrict_publication"];
    stubServer();
    mount();
    await screen.findByText("Waiting update");
    fireEvent.click(
      screen.getByRole("button", { name: "Publication policy for Lee" }),
    );
    const dialog = await screen.findByRole("dialog");

    expect(
      within(dialog).getByRole("radio", {
        name: "Publish without review",
        description:
          "Applies only if staff have confirmed the missionary’s security level as Standard and the missionary is not marked do not publish. Otherwise nothing is published without review.",
      }),
    ).toBeTruthy();
  });

  it("offers no policy control to staff without that permission", async () => {
    stubServer();
    mount();
    await screen.findByText("Waiting update");
    expect(
      screen.queryByRole("button", { name: /Publication policy for/ }),
    ).toBeNull();
  });
});

test("reviews the displayed profile revision and selects its own policy path", async () => {
  identity.capabilities = ["updates.review", "safety.restrict_publication"];
  const revisionId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

  const { sent } = stubServer({
    profiles: () =>
      Response.json({
        revisions: [
          {
            id: revisionId,
            ministry_assignment_id: WORKER,
            display_name: "River",
            story: "Working with families",
            tagline: "Serving",
            review_state: "submitted",
            photo_asset_id: null,
            worker: {
              display_name: "River",
              public_alias: null,
              security_level: "standard",
              security_level_source: "manual",
              do_not_publish: false,
            },
          },
        ],
        hasMore: false,
      }),
    profileDecision: () => Response.json({ success: true }),
  });

  mount();
  fireEvent.click(await screen.findByRole("tab", { name: "Profiles" }));
  await screen.findByText("Working with families");
  fireEvent.click(
    screen.getByRole("button", { name: "Approve waiting revision for River" }),
  );
  await waitFor(() =>
    expect(sent).toContainEqual({
      method: "POST",
      url: "/api/admin/profile-revisions",
      body: { revisionId, decision: "approve" },
    }),
  );
  fireEvent.click(
    screen.getByRole("button", {
      name: "Profile publication policy for River",
    }),
  );
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(
    within(dialog).getByRole("radio", {
      name: "Publish without review",
      description:
        "Applies only if staff have confirmed the missionary’s security level as Standard and the missionary is not marked do not publish. Otherwise nothing is published without review.",
    }),
  );
  fireEvent.change(within(dialog).getByRole("textbox"), {
    target: { value: "Reviewed by staff" },
  });
  fireEvent.click(within(dialog).getByRole("button", { name: "Save policy" }));
  await waitFor(() =>
    expect(sent).toContainEqual({
      method: "PUT",
      url: "/api/admin/publication-policies",
      body: {
        ministryAssignmentId: WORKER,
        path: "profile",
        mode: "automatic",
        reason: "Reviewed by staff",
      },
    }),
  );
});

describe("profile review card worker identity (R3)", () => {
  it("titles the card by the worker record, shows alias and safety badges beside proposed fields, and names decision buttons after the worker", async () => {
    identity.capabilities = ["updates.review", "safety.restrict_publication"];
    const revisionId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    stubServer({
      profiles: () =>
        Response.json({
          revisions: [
            {
              id: revisionId,
              ministry_assignment_id: WORKER,
              display_name: "Jordan Hale",
              story: "Serving across the valley",
              tagline: "Valley work",
              review_state: "submitted",
              photo_asset_id: null,
              worker: {
                display_name: "Sam Rivera",
                public_alias: "Cedar",
                security_level: "sensitive",
                security_level_source: "unreviewed_default",
                do_not_publish: true,
              },
            },
          ],
          hasMore: false,
        }),
      policies: () =>
        Response.json({
          policies: [
            {
              ministry_assignment_id: WORKER,
              path: "profile",
              mode: "review",
              reason: "Default",
            },
          ],
        }),
    });
    mount();
    fireEvent.click(await screen.findByRole("tab", { name: "Profiles" }));

    const heading = await screen.findByRole("heading", {
      level: 3,
      name: "Sam Rivera",
    });

    expect(heading).toBeTruthy();
    expect(
      screen.queryByRole("heading", { level: 3, name: "Jordan Hale" }),
    ).toBeNull();
    expect(screen.getByText("Cedar")).toBeTruthy();
    expect(screen.getByText("Sensitive")).toBeTruthy();
    expect(screen.getByText("Do not publish")).toBeTruthy();
    expect(screen.getByText("Security level unreviewed")).toBeTruthy();
    expect(screen.getByText("Proposed public name")).toBeTruthy();
    expect(screen.getByText("Jordan Hale")).toBeTruthy();

    const approveBtn = screen.getByRole("button", {
      name: "Approve waiting revision for Sam Rivera",
    });

    const rejectBtn = screen.getByRole("button", {
      name: "Reject waiting revision for Sam Rivera",
    });

    const withdrawBtn = screen.getByRole("button", {
      name: "Withdraw waiting revision for Sam Rivera",
    });

    const policyBtn = screen.getByRole("button", {
      name: "Profile publication policy for Sam Rivera",
    });

    expect(screen.queryByRole("button", { name: /Jordan Hale/ })).toBeNull();
    expect(
      approveBtn.compareDocumentPosition(rejectBtn) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      rejectBtn.compareDocumentPosition(withdrawBtn) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      withdrawBtn.compareDocumentPosition(policyBtn) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("gives two unnamed profiles distinct worker-scoped accessible names for every decision button", async () => {
    identity.capabilities = ["updates.review", "safety.restrict_publication"];
    const WORKER_TWO = "6f7a1c2e-0000-4000-8000-000000000002";
    stubServer({
      profiles: () =>
        Response.json({
          revisions: [
            {
              id: "dddddddd-dddd-4ddd-8ddd-ddddddddddd1",
              ministry_assignment_id: WORKER,
              display_name: null,
              story: "First unnamed bio",
              tagline: null,
              review_state: "submitted",
              photo_asset_id: null,
              worker: {
                display_name: "Alex Rivera",
                public_alias: null,
                security_level: "standard",
                security_level_source: "manual",
                do_not_publish: false,
              },
            },
            {
              id: "dddddddd-dddd-4ddd-8ddd-ddddddddddd2",
              ministry_assignment_id: WORKER_TWO,
              display_name: null,
              story: "Second unnamed bio",
              tagline: null,
              review_state: "submitted",
              photo_asset_id: null,
              worker: {
                display_name: "Priya Nair",
                public_alias: "North Star",
                security_level: "restricted",
                security_level_source: "manual",
                do_not_publish: false,
              },
            },
          ],
          hasMore: false,
        }),
      policies: () =>
        Response.json({
          policies: [
            {
              ministry_assignment_id: WORKER,
              path: "profile",
              mode: "review",
              reason: "Default",
            },
            {
              ministry_assignment_id: WORKER_TWO,
              path: "profile",
              mode: "review",
              reason: "Default",
            },
          ],
        }),
    });
    mount();
    fireEvent.click(await screen.findByRole("tab", { name: "Profiles" }));
    await screen.findByRole("heading", { level: 3, name: "Alex Rivera" });
    expect(
      screen.getByRole("heading", { level: 3, name: "Priya Nair" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /Unnamed profile/ }),
    ).toBeNull();
    expect(
      screen.getByRole("button", {
        name: "Approve waiting revision for Alex Rivera",
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Approve waiting revision for Priya Nair",
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Reject waiting revision for Alex Rivera",
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Reject waiting revision for Priya Nair",
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Withdraw waiting revision for Alex Rivera",
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Withdraw waiting revision for Priya Nair",
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Profile publication policy for Alex Rivera",
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Profile publication policy for Priya Nair",
      }),
    ).toBeTruthy();
  });

  it("A6: distinguishes waiting and approved decision buttons for the same worker so each Withdraw button names its revision", async () => {
    identity.capabilities = ["updates.review", "safety.restrict_publication"];
    const waitingId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1";
    const approvedId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee2";

    const { sent } = stubServer({
      profiles: () =>
        Response.json({
          revisions: [
            {
              id: waitingId,
              ministry_assignment_id: WORKER,
              display_name: "Sam Field",
              story: "Waiting story",
              tagline: "Waiting tagline",
              review_state: "submitted",
              photo_asset_id: null,
              worker: {
                display_name: "Sam Rivera",
                public_alias: "Cedar",
                security_level: "standard",
                security_level_source: "manual",
                do_not_publish: false,
              },
            },
            {
              id: approvedId,
              ministry_assignment_id: WORKER,
              display_name: "Sam Field",
              story: "Approved live story",
              tagline: "Live tagline",
              review_state: "approved",
              photo_asset_id: null,
              worker: {
                display_name: "Sam Rivera",
                public_alias: "Cedar",
                security_level: "standard",
                security_level_source: "manual",
                do_not_publish: false,
              },
            },
          ],
          hasMore: false,
        }),
      profileDecision: () => Response.json({ success: true }),
    });

    mount();
    fireEvent.click(await screen.findByRole("tab", { name: "Profiles" }));
    await screen.findByText("Approved live story");

    expect(
      screen.queryAllByRole("button", { name: "Withdraw Sam Rivera" }),
    ).toHaveLength(0);
    expect(
      screen.getByRole("button", {
        name: "Approve waiting revision for Sam Rivera",
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Reject waiting revision for Sam Rivera",
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Withdraw waiting revision for Sam Rivera",
      }),
    ).toBeTruthy();

    const withdrawApproved = screen.getByRole("button", {
      name: "Withdraw approved revision for Sam Rivera",
    });

    fireEvent.click(withdrawApproved);
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Reason" }), {
      target: { value: "Pause live profile" },
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Withdraw revision" }),
    );
    await waitFor(() =>
      expect(sent).toContainEqual({
        method: "POST",
        url: "/api/admin/profile-revisions",
        body: {
          revisionId: approvedId,
          decision: "withdraw",
          reason: "Pause live profile",
        },
      }),
    );
  });
});
