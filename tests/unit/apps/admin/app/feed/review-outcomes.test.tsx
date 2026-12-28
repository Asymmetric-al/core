// @vitest-environment jsdom
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, test, vi } from "vitest";

import { Toaster } from "@asym/ui/components/shadcn/sonner";

import { toast } from "../../../../../../packages/ui/node_modules/sonner/dist/index.js";
import { dropFocusLikeABrowser } from "../../drop-focus-like-a-browser";
import {
  identity,
  mount,
  NOTHING_CHANGED,
  stubServer,
  WORKER,
} from "./review-queue-fixture";

let stopDropping: () => void;

beforeEach(() => {
  identity.capabilities = ["updates.review", "safety.restrict_publication"];
  stopDropping = dropFocusLikeABrowser();
  vi.stubGlobal("matchMedia", (media: string) =>
    Object.assign(new EventTarget(), {
      media,
      matches: false,
      addListener() {},
      removeListener() {},
    }),
  );
  render(<Toaster />);
});

afterEach(() => {
  stopDropping();
  toast.dismiss();
});

function announced() {
  return [...document.querySelectorAll("[aria-live='polite']")]
    .map((region) => region.textContent)
    .join(" ");
}

function heading(name: string) {
  return screen.getByRole("heading", { level: 3, name });
}

function press(button: HTMLElement) {
  button.focus();
  expect(document.activeElement).toBe(button);
  fireEvent.click(button);
}

async function openTab(name: string) {
  fireEvent.click(await screen.findByRole("tab", { name }));
}

async function decide(open: string, submit: string) {
  const opener = await screen.findByRole("button", { name: open });
  press(opener);
  const dialog = await screen.findByRole("dialog");

  await waitFor(() =>
    expect(dialog.contains(document.activeElement)).toBe(true),
  );

  fireEvent.change(within(dialog).getByRole("textbox", { name: "Reason" }), {
    target: { value: "Shared a location" },
  });
  press(within(dialog).getByRole("button", { name: submit }));

  return { dialog, opener };
}

const REVISION = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

function serveProfile(outcome: "approved" | "rejected" | "withdrawn") {
  let state = "submitted";

  return stubServer({
    profiles: () =>
      Response.json({
        revisions: [
          {
            id: REVISION,
            ministry_assignment_id: WORKER,
            display_name: "River",
            story: "Working with families",
            tagline: "Serving",
            review_state: state,
            photo_asset_id: null,
            worker: {
              display_name: "Sam Rivera",
              public_alias: null,
              security_level: "standard",
              security_level_source: "manual",
              do_not_publish: false,
            },
          },
        ],
        hasMore: false,
      }),
    profileDecision: () => {
      state = outcome;

      return Response.json({ success: true });
    },
  });
}

test("introduces the cards in every moderation tab with an Updates heading", async () => {
  serveProfile("approved");
  mount();
  expect(
    screen.getByRole("heading", { level: 1, name: "Moderation" }),
  ).toBeTruthy();

  for (const [tab, card] of [
    ["Queue", "Clinic opens"],
    ["All posts", "Term two begins"],
    ["Profiles", "Sam Rivera"],
  ] as const) {
    await openTab(tab);
    const updates = within(screen.getByRole("region", { name: "Updates" }));
    const title = await updates.findByRole("heading", { level: 3, name: card });
    const headings = updates.getAllByRole("heading");
    expect(headings[0]).toBe(
      updates.getByRole("heading", { level: 2, name: "Updates" }),
    );
    expect(headings.indexOf(title)).toBeGreaterThan(0);
  }
});

describe("FR-90: a decision on an update is announced, and focus stays on the page's own work", () => {
  it("approve in All posts: keeps focus on Approve while it is sent, says so, then moves to the update's heading once Approve is gone", async () => {
    const answer = Promise.withResolvers<undefined>();
    const { faults } = stubServer();
    faults.push({ wait: answer.promise });
    mount();
    await openTab("All posts");

    const approve = await screen.findByRole("button", {
      name: "Approve Clinic opens",
    });

    press(approve);
    await waitFor(() =>
      expect(approve.getAttribute("aria-disabled")).toBe("true"),
    );
    expect(document.activeElement).toBe(approve);
    expect(announced()).not.toContain("was approved");

    answer.resolve(undefined);
    await waitFor(() =>
      expect(announced()).toContain("“Clinic opens” was approved."),
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(heading("Clinic opens")),
    );
  });

  it("approve in the queue: moves to the update that took its place", async () => {
    const { queue } = stubServer();
    queue.live.review_state = "submitted";
    mount();
    await screen.findByText("Live update");
    press(screen.getByRole("button", { name: "Approve Clinic opens" }));

    await waitFor(() =>
      expect(screen.queryByText("Waiting update")).toBeNull(),
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(heading("Term two begins")),
    );
  });

  it("approve the last one in a queue the person chose: moves to the page's heading", async () => {
    stubServer();
    mount();
    await screen.findByText("Waiting update");
    await openTab("All posts");
    await screen.findByText("Live update");
    await openTab("Queue");
    press(await screen.findByRole("button", { name: "Approve Clinic opens" }));

    await expect(
      screen.findByText("No updates in this list"),
    ).resolves.toBeTruthy();
    expect(
      screen.getByText(
        "Only updates awaiting review appear here. See All posts for other updates.",
      ),
    ).toBeTruthy();
    expect(
      screen.queryByText(
        "Ministry updates will appear here when they are posted.",
      ),
    ).toBeNull();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("heading", { level: 1, name: "Moderation" }),
      ),
    );
  });

  it("approve the last one when the page then shows All posts by itself: follows the update there", async () => {
    stubServer();
    mount();
    await screen.findByText("Waiting update");
    press(screen.getByRole("button", { name: "Approve Clinic opens" }));

    await expect(screen.findByText("Live update")).resolves.toBeTruthy();
    await waitFor(() =>
      expect(document.activeElement).toBe(heading("Clinic opens")),
    );
  });

  it.each([
    {
      decision: "don't approve",
      open: "Don’t approve Clinic opens",
      submit: "Don’t approve",
      card: "Clinic opens",
      says: "“Clinic opens” was not approved.",
    },
    {
      decision: "withdraw",
      open: "Withdraw Term two begins",
      submit: "Withdraw update",
      card: "Term two begins",
      says: "“Term two begins” was withdrawn.",
    },
  ])(
    "$decision in All posts: says so and moves to the update's heading, since the button that opened the dialog is gone",
    async ({ open, submit, card, says }) => {
      stubServer();
      mount();
      await openTab("All posts");
      await decide(open, submit);

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await waitFor(() => expect(announced()).toContain(says));
      await waitFor(() => expect(document.activeElement).toBe(heading(card)));
    },
  );

  it("don't approve in the queue: moves on though the dialog leaves with its update", async () => {
    const { queue } = stubServer();
    queue.live.review_state = "submitted";
    mount();
    await screen.findByText("Live update");
    await decide("Don’t approve Clinic opens", "Don’t approve");

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() =>
      expect(document.activeElement).toBe(heading("Term two begins")),
    );
  });

  it("a saved publication policy is announced, and focus returns to its button", async () => {
    stubServer();
    mount();
    await screen.findByText("Waiting update");

    const { opener } = await decide(
      "Publication policy for Lee",
      "Save policy",
    );

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() =>
      expect(announced()).toContain(
        "The publication policy for Lee was saved.",
      ),
    );
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it("a decision whose answer was lost is not announced as made, and focus stays with its update while its buttons are held", async () => {
    const { faults, reads } = stubServer();
    mount();
    await openTab("All posts");
    await screen.findByText("Live update");
    faults.push("dropped");
    await decide("Withdraw Term two begins", "Withdraw update");
    reads.fail = true;

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(announced()).not.toContain("was withdrawn");
  });

  it("a refused approval is not announced as made, and leaves focus on Approve beside its reason", async () => {
    const { faults } = stubServer();
    faults.push("fail");
    mount();
    await screen.findByText("Waiting update");

    const approve = screen.getByRole("button", {
      name: "Approve Clinic opens",
    });

    press(approve);

    await expect(screen.findByText(NOTHING_CHANGED)).resolves.toBeTruthy();
    expect(announced()).not.toContain("was approved");
    await waitFor(() =>
      expect(approve.getAttribute("aria-disabled")).not.toBe("true"),
    );
    expect(document.activeElement).toBe(approve);
  });

  it("leaves focus where the person moved it while the decision was sent", async () => {
    const answer = Promise.withResolvers<undefined>();
    const { faults } = stubServer();
    faults.push({ wait: answer.promise });
    mount();
    await openTab("All posts");
    press(await screen.findByRole("button", { name: "Approve Clinic opens" }));
    const search = screen.getByLabelText("Search loaded updates");
    search.focus();
    answer.resolve(undefined);

    await waitFor(() => expect(announced()).toContain("was approved"));
    await expect(
      screen.findByRole("button", { name: "Withdraw Clinic opens" }),
    ).resolves.toBeTruthy();
    expect(document.activeElement).toBe(search);
  });
});

describe("FR-90: a decision on a profile revision is announced, and focus stays with its card", () => {
  it("approve", async () => {
    serveProfile("approved");
    mount();
    await openTab("Profiles");
    press(
      await screen.findByRole("button", {
        name: "Approve waiting revision for Sam Rivera",
      }),
    );

    await waitFor(() =>
      expect(announced()).toContain(
        "The profile revision for Sam Rivera was approved.",
      ),
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(heading("Sam Rivera")),
    );
  });

  it.each([
    {
      decision: "rejected" as const,
      open: "Reject waiting revision for Sam Rivera",
      submit: "Reject revision",
    },
    {
      decision: "withdrawn" as const,
      open: "Withdraw waiting revision for Sam Rivera",
      submit: "Withdraw revision",
    },
  ])("$decision", async ({ decision, open, submit }) => {
    serveProfile(decision);
    mount();
    await openTab("Profiles");
    await decide(open, submit);

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() =>
      expect(announced()).toContain(
        `The profile revision for Sam Rivera was ${decision}.`,
      ),
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(heading("Sam Rivera")),
    );
  });

  it("a saved profile policy is named as the profile's", async () => {
    serveProfile("approved");
    mount();
    await openTab("Profiles");

    const { opener } = await decide(
      "Profile publication policy for Sam Rivera",
      "Save policy",
    );

    await waitFor(() =>
      expect(announced()).toContain(
        "The profile publication policy for Sam Rivera was saved.",
      ),
    );
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });
});

describe("FR-91: a refused decision puts focus on the reason, never on the page behind the dialog", () => {
  it("in the update's dialog, and again when it is refused in the same words", async () => {
    const { faults, sent } = stubServer();
    faults.push("fail", "fail");
    mount();
    await screen.findByText("Waiting update");

    const { dialog } = await decide(
      "Don’t approve Clinic opens",
      "Don’t approve",
    );

    const alert = await within(dialog).findByRole("alert");
    expect(alert.textContent).toBe(NOTHING_CHANGED);
    await waitFor(() => expect(document.activeElement).toBe(alert));

    press(within(dialog).getByRole("button", { name: "Don’t approve" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    await waitFor(() =>
      expect(document.activeElement).toBe(within(dialog).getByRole("alert")),
    );
  });

  it("but leaves focus on a policy choice the person moved to while it was sent", async () => {
    const answer = Promise.withResolvers<undefined>();
    const { faults } = stubServer();
    faults.push({ wait: answer.promise, outcome: "fail" });
    mount();
    await screen.findByText("Waiting update");

    const { dialog } = await decide(
      "Publication policy for Lee",
      "Save policy",
    );

    const choice = within(dialog).getByRole("radio", {
      name: "Review each update first",
    });

    choice.focus();
    answer.resolve(undefined);
    await expect(within(dialog).findByRole("alert")).resolves.toBeTruthy();
    expect(document.activeElement).toBe(choice);
  });
});
