// @vitest-environment jsdom
import { afterEach, assert, expect, test, vi } from "vitest";

import { reviewFocus } from "../../../../../../apps/admin/app/(app)/feed/review-focus";

const UPDATES = ["First", "Second", "Third"];

function queue(dialogOpen = () => false) {
  document.body.innerHTML = `<main><h1>Moderation</h1><section>${UPDATES.map(
    (name) =>
      `<article data-review-card="${name}"><h3 role="heading">${name}</h3><button>Approve ${name}</button></article>`,
  ).join("")}</section></main>`;

  const region = document.querySelector("section");
  assert.isNotNull(region);

  return reviewFocus({ region: () => region, dialogOpen });
}

function decideAndRemove(name: string, dialogOpen?: () => boolean) {
  const focus = queue(dialogOpen);
  const card = document.querySelector(`[data-review-card="${name}"]`);
  const button = card?.querySelector("button");
  assert(card && button);
  button.focus();
  focus.acting(button);
  card.remove();
  focus.settled();

  return focus;
}

afterEach(() => {
  document.body.replaceChildren();
});

test.each([
  { decided: "First", next: "Second" },
  { decided: "Second", next: "Third" },
  { decided: "Third", next: "Second" },
])(
  "after $decided leaves the queue, focus goes to $next, the update now in its place or the last one left",
  async ({ decided, next }) => {
    decideAndRemove(decided);
    await vi.waitFor(() =>
      expect(document.activeElement?.textContent).toBe(next),
    );
    expect(document.activeElement?.tagName).toBe("H3");
  },
);

test("focus skips the same position on another page that arrived before the decision settled", async () => {
  const focus = queue();
  const card = document.querySelector<HTMLElement>("[data-review-card]");
  const button = card?.querySelector("button");
  assert(card && button);
  card.dataset.reviewPage = "100";
  button.focus();
  focus.acting(button);
  card.remove();

  for (const other of document.querySelectorAll<HTMLElement>(
    "[data-review-card]",
  )) {
    other.dataset.reviewPage = "0";
  }

  focus.settled();
  await vi.waitFor(() => expect(document.activeElement?.tagName).toBe("H1"));
});

test("focus stays out of the list while a dialog is open, and goes there once it has closed", async () => {
  const dialog = { open: true };
  const focus = decideAndRemove("First", () => dialog.open);

  await new Promise<void>((resolve) => {
    setTimeout(resolve, 20);
  });
  expect(document.activeElement).toBe(document.body);

  dialog.open = false;
  focus.settled();
  await vi.waitFor(() =>
    expect(document.activeElement?.textContent).toBe("Second"),
  );
});
