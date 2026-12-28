// @vitest-environment jsdom
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { assert, describe, expect, it, test, vi } from "vitest";
import { READ_FAILED_TOO } from "../../../../../../apps/admin/features/mission-control/unconfirmed-write-alert";
import { getQueryClient } from "../../../../../../packages/database/providers/query-client";
import {
  identity,
  NOTHING_CHANGED,
  unconfirmed,
  stubServer,
  mount,
  WORKER,
} from "./review-queue-fixture";

function holdDecision() {
  const { promise: wait, resolve: release }: PromiseWithResolvers<void> =
    Promise.withResolvers();

  return { wait, release };
}

test("keeps the notice that a rejection could not be confirmed on the page when the refresh removes its update from the queue (WP7 1b fix round, V3)", async () => {
  const { faults, queue } = stubServer();
  faults.push("lost");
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
  expect(queue.waiting.review_state).toBe("rejected");
  await waitFor(() =>
    expect(
      screen.queryByRole("button", { name: "Don’t approve Clinic opens" }),
    ).toBeNull(),
  );
  const notice = await screen.findByText(unconfirmed("Clinic opens"));
  expect(notice.closest("[role='alert']")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  expect(
    screen.queryByText(/Couldn’t confirm whether your decision/),
  ).toBeNull();
});

describe("an unconfirmed decision (WP7 1c, items 19, 20, 21 and 22)", () => {
  const unconfirmedAlerts = () =>
    screen
      .queryAllByRole("alert")
      .filter((alert) =>
        alert.textContent?.includes("Couldn’t confirm whether"),
      );

  async function rejectWaiting(reason = "Names a partner church") {
    fireEvent.click(
      screen.getByRole("button", { name: "Don’t approve Clinic opens" }),
    );
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Reason" }), {
      target: { value: reason },
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Don’t approve" }),
    );

    return dialog;
  }

  it("is announced once, by the page's notice, while its update stays in the queue, and the list is reloaded (item 19)", async () => {
    const { fetcher, faults, sent } = stubServer();
    faults.push("dropped");
    mount();
    await screen.findByText("Waiting update");
    const before = fetcher.mock.calls.length;
    await rejectWaiting();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await expect(
      screen.findByText(unconfirmed("Clinic opens")),
    ).resolves.toBeTruthy();
    expect(unconfirmedAlerts()).toHaveLength(1);
    expect(screen.getByText("Waiting update")).toBeTruthy();
    expect(sent).toHaveLength(1);
    await waitFor(() =>
      expect(fetcher.mock.calls.length).toBeGreaterThan(before + 1),
    );
  });

  it("ends its notice once a later decision on that update is answered (item 19)", async () => {
    const { faults } = stubServer();
    faults.push("dropped");
    mount();
    await screen.findByText("Waiting update");
    await rejectWaiting();
    await expect(
      screen.findByText(unconfirmed("Clinic opens")),
    ).resolves.toBeTruthy();
    await rejectWaiting();
    await waitFor(() => expect(unconfirmedAlerts()).toHaveLength(0));
  });

  it("keeps one notice for each update whose answer was lost, naming each (item 19)", async () => {
    const { faults } = stubServer();
    faults.push("lost", "lost");
    mount();
    await screen.findByText("Waiting update");
    await rejectWaiting();
    await screen.findByText(unconfirmed("Clinic opens"));
    fireEvent.click(screen.getByRole("tab", { name: "All posts" }));
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Withdraw Term two begins",
      }),
    );
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Reason" }), {
      target: { value: "Shared a location" },
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Withdraw update" }),
    );
    await expect(
      screen.findByText(unconfirmed("Term two begins")),
    ).resolves.toBeTruthy();
    expect(screen.getByText(unconfirmed("Clinic opens"))).toBeTruthy();
    expect(unconfirmedAlerts()).toHaveLength(2);
  });

  it("calls a refusal whose words cannot be read a refusal, never unconfirmed (item 20)", async () => {
    stubServer({ review: () => new Response("not json", { status: 409 }) });
    mount();
    await screen.findByText("Waiting update");
    const dialog = await rejectWaiting();
    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      "Nothing was changed. Reload the update and try again.",
    );
    expect(unconfirmedAlerts()).toHaveLength(0);
  });

  it("says the route could not know as unconfirmed, never as the route's own words (item 22)", async () => {
    stubServer({
      review: () =>
        Response.json(
          {
            error:
              "Couldn’t confirm whether that went through. Check the update before you try again.",
            code: "UNCONFIRMED",
          },
          { status: 503 },
        ),
    });
    mount();
    await screen.findByText("Waiting update");
    await rejectWaiting();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await expect(
      screen.findByText(unconfirmed("Clinic opens")),
    ).resolves.toBeTruthy();
    expect(unconfirmedAlerts()).toHaveLength(1);
  });

  it("gives a publication-policy change whose answer was lost a notice of its own (item 22)", async () => {
    identity.capabilities = ["updates.review", "safety.restrict_publication"];
    const { faults } = stubServer();
    faults.push("lost");
    mount();
    await screen.findByText("Waiting update");
    fireEvent.click(
      screen.getByRole("button", { name: "Publication policy for Lee" }),
    );
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Reason" }), {
      target: { value: "New to the field" },
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Save policy" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await expect(
      screen.findByText(
        "Couldn’t confirm whether your change to Lee’s publication policy went through. Check the policy before you try again.",
      ),
    ).resolves.toBeTruthy();
    expect(unconfirmedAlerts()).toHaveLength(1);
  });

  it("titles the rejection dialog from the same read as its words and version (item 21)", async () => {
    const { queue } = stubServer();
    mount();
    await screen.findByText("Waiting update");
    fireEvent.click(
      screen.getByRole("button", { name: "Don’t approve Clinic opens" }),
    );
    const dialog = await screen.findByRole("dialog");
    queue.waiting = {
      ...queue.waiting,
      title: "Clinic reopened",
      content: "<p>Waiting update, revised</p>",
      content_version: 3,
    };
    await getQueryClient().invalidateQueries({ queryKey: ["moderation"] });
    await screen.findByText("Waiting update, revised");
    expect(
      within(dialog).getByRole("heading", {
        name: "Don’t approve “Clinic opens”",
      }),
    ).toBeTruthy();
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Reason" }), {
      target: { value: "Names a partner church" },
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Don’t approve" }),
    );
    await expect(
      within(dialog).findByRole("heading", {
        name: "Don’t approve “Clinic reopened”",
      }),
    ).resolves.toBeTruthy();
    expect(within(dialog).getByText("Waiting update, revised")).toBeTruthy();
  });

  it.each([
    ["fail", NOTHING_CHANGED],
    ["forbidden", "You can’t review this update."],
  ] as const)(
    "keeps the notice when a later decision on that update is answered %s, which says nothing about the earlier one (fix round F2)",
    async (fault, words) => {
      const { faults } = stubServer();
      faults.push("dropped", fault);
      mount();
      await screen.findByText("Waiting update");
      await rejectWaiting();
      await expect(
        screen.findByText(unconfirmed("Clinic opens")),
      ).resolves.toBeTruthy();
      const dialog = await rejectWaiting();
      expect((await within(dialog).findByRole("alert")).textContent).toBe(
        words,
      );
      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(unconfirmedAlerts()).toHaveLength(1);
    },
  );

  it.each([502, 503, 504])(
    "calls a %i the route cannot have written unconfirmed, whatever its body says (fix round F2)",
    async (status) => {
      stubServer({
        review: () => Response.json({ error: "Bad gateway" }, { status }),
      });
      mount();
      await screen.findByText("Waiting update");
      await rejectWaiting();
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await expect(
        screen.findByText(unconfirmed("Clinic opens")),
      ).resolves.toBeTruthy();
    },
  );

  it("announces a lost answer again when the same decision is lost again, still with one notice (fix round F3)", async () => {
    const { faults } = stubServer();
    faults.push("dropped", "dropped");
    mount();
    await screen.findByText("Waiting update");
    await rejectWaiting();
    const first = await screen.findByText(unconfirmed("Clinic opens"));
    await rejectWaiting();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() =>
      expect(screen.getByText(unconfirmed("Clinic opens"))).not.toBe(first),
    );
    expect(unconfirmedAlerts()).toHaveLength(1);
  });

  it("names a changed update in the rejection dialog as its card does, never by the title it had (fix round F4)", async () => {
    const { queue } = stubServer();
    mount();
    await screen.findByText("Waiting update");
    fireEvent.click(
      screen.getByRole("button", { name: "Don’t approve Clinic opens" }),
    );
    const dialog = await screen.findByRole("dialog");
    queue.waiting = {
      ...queue.waiting,
      title: null,
      content: "<p>Waiting update, revised</p>",
      content_version: 3,
    };
    await getQueryClient().invalidateQueries({ queryKey: ["moderation"] });
    await screen.findByText("Waiting update, revised");
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Reason" }), {
      target: { value: "Names a partner church" },
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Don’t approve" }),
    );
    await expect(
      within(dialog).findByRole("heading", {
        name: "Don’t approve “Lee”",
      }),
    ).resolves.toBeTruthy();
  });

  it("announces an earlier lost approval after the later rejection was refused", async () => {
    const gate = holdDecision();
    const { faults } = stubServer();
    faults.push({ wait: gate.wait, outcome: "dropped" }, "fail");
    mount();
    await screen.findByText("Waiting update");
    fireEvent.click(
      screen.getByRole("button", { name: "Approve Clinic opens" }),
    );
    const dialog = await rejectWaiting();
    await within(dialog).findByText(NOTHING_CHANGED);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    gate.release();
    await expect(
      screen.findByText(unconfirmed("Clinic opens")),
    ).resolves.toBeTruthy();
  });

  it("announces an earlier lost policy change after a later change was refused", async () => {
    identity.capabilities.push("safety.restrict_publication");
    const gate = holdDecision();
    const { faults, queue, sent } = stubServer();
    faults.push({ wait: gate.wait, outcome: "dropped" }, "fail");

    const save = async () => {
      fireEvent.click(
        await screen.findByRole("button", {
          name: "Publication policy for Lee",
        }),
      );
      const dialog = await screen.findByRole("dialog");
      fireEvent.change(
        within(dialog).getByRole("textbox", { name: "Reason" }),
        { target: { value: "Field review" } },
      );
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Save policy" }),
      );

      return dialog;
    };

    mount();
    await save();
    await waitFor(() => expect(sent).toHaveLength(1));
    queue.waiting.id = "another-update";
    await getQueryClient().invalidateQueries({ queryKey: ["moderation"] });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const dialog = await save();
    await within(dialog).findByText(NOTHING_CHANGED);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    gate.release();
    await expect(
      screen.findByText(/Couldn’t confirm whether your change to Lee/),
    ).resolves.toBeTruthy();
  });

  it("lets only the latest decision sent on an update speak for it: an earlier approval lost after a later rejection was answered says nothing (fix round F5)", async () => {
    const gate = holdDecision();
    const { faults, fetcher } = stubServer();
    faults.push({ wait: gate.wait, outcome: "dropped" });
    mount();
    await screen.findByText("Waiting update");
    fireEvent.click(
      screen.getByRole("button", { name: "Approve Clinic opens" }),
    );
    await rejectWaiting();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const before = fetcher.mock.calls.length;
    gate.release();
    await waitFor(() =>
      expect(fetcher.mock.calls.length).toBeGreaterThan(before),
    );
    expect(unconfirmedAlerts()).toHaveLength(0);
  });

  it("lets only the latest decision sent on an update speak for it: an earlier approval that succeeds after a later rejection was lost leaves the notice (fix round F5)", async () => {
    const gate = holdDecision();
    const { faults, fetcher } = stubServer();
    faults.push({ wait: gate.wait }, "dropped");
    mount();
    await screen.findByText("Waiting update");
    fireEvent.click(
      screen.getByRole("button", { name: "Approve Clinic opens" }),
    );
    await rejectWaiting();
    await expect(
      screen.findByText(unconfirmed("Clinic opens")),
    ).resolves.toBeTruthy();
    const before = fetcher.mock.calls.length;
    gate.release();
    await waitFor(() =>
      expect(fetcher.mock.calls.length).toBeGreaterThan(before),
    );
    expect(unconfirmedAlerts()).toHaveLength(1);
  });
});

test.each([
  ["Don’t approve Clinic opens", "Don’t approve", false],
  ["Withdraw Term two begins", "Withdraw update", true],
  ["Publication policy for Lee", "Save policy", false],
] as const)(
  "mounts the notice after the %s dialog releases the page",
  async (trigger, submit, allPosts) => {
    identity.capabilities.push("safety.restrict_publication");
    const { faults } = stubServer();
    faults.push("dropped");
    mount();
    await screen.findByText("Waiting update");

    if (allPosts) {
      fireEvent.click(screen.getByRole("tab", { name: "All posts" }));
    }

    fireEvent.click(await screen.findByRole("button", { name: trigger }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Reason" }), {
      target: { value: "Field review" },
    });
    const refresh = holdDecision();

    const reload = vi
      .spyOn(getQueryClient(), "invalidateQueries")
      .mockReturnValueOnce(refresh.wait);

    try {
      fireEvent.click(within(dialog).getByRole("button", { name: submit }));
      await waitFor(() =>
        expect(reload).toHaveBeenCalledWith({ queryKey: ["moderation"] }),
      );
      expect(screen.getByRole("dialog")).toBe(dialog);
      expect(screen.queryByText("Not confirmed")).toBeNull();
    } finally {
      refresh.release();
      reload.mockRestore();
    }

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Not confirmed",
    );
  },
);

describe("an unconfirmed decision holds its item until a read shows it (note 7)", () => {
  const RIVER = {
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
      security_level: "standard",
      security_level_source: "manual",
      do_not_publish: false,
    },
  };

  const down = () => Response.json({ error: "Down" }, { status: 500 });

  async function reloadButton(text: string) {
    const alert = (await screen.findByText(text)).closest("[role='alert']");
    assert.instanceOf(alert, HTMLElement);

    await expect(
      within(alert).findByText(READ_FAILED_TOO),
    ).resolves.toBeTruthy();
    expect(within(alert).queryByRole("button", { name: "Dismiss" })).toBeNull();

    return within(alert).getByRole("button", {
      name: "Reload moderation data",
      description: text,
    });
  }

  function leaveAndReturn(view: { unmount: () => void }) {
    view.unmount();
    getQueryClient().clear();

    return mount();
  }

  const unavailable = (element: HTMLElement) =>
    element.hasAttribute("disabled") ||
    element.getAttribute("aria-disabled") === "true";

  it("keeps an update held after a lost rejection whose read failed, with no Dismiss, across leaving the page, until a read shows it", async () => {
    const { faults, reads, sent } = stubServer();
    faults.push("dropped");
    const view = mount();
    await screen.findByText("Waiting update");
    reads.fail = true;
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
    await reloadButton(unconfirmed("Clinic opens"));
    leaveAndReturn(view);
    const reload = await reloadButton(unconfirmed("Clinic opens"));
    reads.fail = false;
    fireEvent.click(reload);
    await screen.findByText("Waiting update");
    await waitFor(() =>
      expect(screen.queryByText(unconfirmed("Clinic opens"))).toBeNull(),
    );
    expect(sent).toHaveLength(1);
    expect(
      unavailable(
        screen.getByRole("button", { name: "Don’t approve Clinic opens" }),
      ),
    ).toBe(false);
  });

  it("keeps a profile revision held after a lost decision whose read failed, across leaving the page, until its revision is read", async () => {
    const profiles = { fail: false };

    const { sent } = stubServer({
      profiles: () =>
        profiles.fail
          ? down()
          : Response.json({ revisions: [RIVER], hasMore: false }),
      profileDecision: () => {
        throw new TypeError("Failed to fetch");
      },
    });

    const view = mount();
    fireEvent.click(await screen.findByRole("tab", { name: "Profiles" }));
    await screen.findByText("Working with families");
    profiles.fail = true;
    fireEvent.click(
      screen.getByRole("button", {
        name: "Approve waiting revision for River",
      }),
    );

    const text =
      "Couldn’t confirm your decision on River. Check its status before trying again.";

    await reloadButton(text);
    leaveAndReturn(view);
    fireEvent.click(await screen.findByRole("tab", { name: "Profiles" }));
    const reload = await reloadButton(text);
    profiles.fail = false;
    fireEvent.click(reload);
    await screen.findByText("Working with families");
    await waitFor(() => expect(screen.queryByText(text)).toBeNull());
    expect(sent).toHaveLength(1);
  });

  it("keeps a publication policy whose change was lost unavailable while the policies cannot be read, across leaving the page", async () => {
    identity.capabilities = ["updates.review", "safety.restrict_publication"];
    const policies = { fail: false };

    const { faults, sent } = stubServer({
      profiles: () => Response.json({ revisions: [RIVER], hasMore: false }),
      policies: () =>
        policies.fail ? down() : Response.json({ policies: [] }),
    });

    faults.push("lost");
    const view = mount();
    fireEvent.click(await screen.findByRole("tab", { name: "Profiles" }));
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Profile publication policy for River",
      }),
    );
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Reason" }), {
      target: { value: "Field review" },
    });
    policies.fail = true;
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Save policy" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    const text =
      "Couldn’t confirm whether your change to River’s publication policy went through. Check the policy before you try again.";

    await reloadButton(text);

    const trigger = () =>
      screen.getByRole("button", {
        name: "Profile publication policy for River",
      });

    expect(unavailable(trigger())).toBe(true);
    leaveAndReturn(view);
    fireEvent.click(await screen.findByRole("tab", { name: "Profiles" }));
    await screen.findByText("Working with families");
    const reload = await reloadButton(text);
    expect(
      screen.queryByRole("button", {
        name: "Profile publication policy for River",
      }),
    ).toBeNull();
    policies.fail = false;
    fireEvent.click(
      screen.getByRole("button", { name: "Retry publication policies" }),
    );
    await waitFor(() => expect(unavailable(trigger())).toBe(true));
    fireEvent.click(reload);
    await waitFor(() => expect(screen.queryByText(text)).toBeNull());
    expect(unavailable(trigger())).toBe(false);
    expect(sent).toHaveLength(1);
  });

  it("keeps an update held when the reads succeed but neither list shows it", async () => {
    const { faults, queue } = stubServer();
    faults.push("dropped");
    mount();
    await screen.findByText("Waiting update");
    fireEvent.click(
      screen.getByRole("button", { name: "Don’t approve Clinic opens" }),
    );
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Reason" }), {
      target: { value: "Names a partner church" },
    });
    queue.waiting.id = "another-update";
    queue.live.id = "another-live";
    queue.held.id = "another-held";
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Don’t approve" }),
    );
    await expect(
      reloadButton(unconfirmed("Clinic opens")),
    ).resolves.toBeTruthy();
  });
});
