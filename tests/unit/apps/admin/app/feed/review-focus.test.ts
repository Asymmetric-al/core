// @vitest-environment jsdom
import { afterEach, assert, expect, test, vi } from "vitest";

import { reviewFocus } from "../../../../../../apps/admin/app/(app)/feed/review-focus";

const UPDATES = ["First", "Second", "Third"];

function queue() {
  document.body.innerHTML = `<main><h1>Moderation</h1><section>${UPDATES.map(
    (name) =>
      `<article data-review-card="${name}"><h3 role="heading">${name}</h3><button>Approve ${name}</button></article>`,
  ).join("")}</section></main>`;

  const region = document.querySelector("section");
  assert.isNotNull(region);

  return reviewFocus({ region: () => region, dialogOpen: () => false });
}

function decideAndRemove(name: string) {
  const focus = queue();
  const card = document.querySelector(`[data-review-card="${name}"]`);
  const button = card?.querySelector("button");
  assert(card && button);
  button.focus();
  focus.acting(button);
  card.remove();
  focus.settled();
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
