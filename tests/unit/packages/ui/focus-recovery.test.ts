// @vitest-environment jsdom
import { assert, afterEach, expect, test } from "vitest";

import {
  focusHeadingIfLost,
  focusIsLost,
  pageHeading,
} from "../../../../packages/ui/hooks/load-retry";

function page() {
  const container = document.createElement("div");
  container.innerHTML = `<h1>Recurring gifts</h1><button type="button">Try again</button>`;
  document.body.append(container);

  const heading = container.querySelector("h1");
  const button = container.querySelector("button");
  assert.isNotNull(heading);
  assert.isNotNull(button);

  return { container, heading, button };
}

afterEach(() => {
  document.body.replaceChildren();
});

test("treats focus on the body as lost", () => {
  const { button } = page();
  expect(focusIsLost()).toBe(true);
  button.focus();
  expect(focusIsLost()).toBe(false);
  button.remove();
  expect(focusIsLost()).toBe(true);
});

test("moves lost focus to the container's main heading", () => {
  const { container, heading } = page();
  expect(focusHeadingIfLost(container)).toBe(true);
  expect(document.activeElement).toBe(heading);
  expect(heading.tabIndex).toBe(-1);
});

test("leaves focus alone when something still holds it", () => {
  const { container, heading, button } = page();
  button.focus();
  expect(focusHeadingIfLost(container)).toBe(true);
  expect(document.activeElement).toBe(button);
  expect(heading.hasAttribute("tabindex")).toBe(false);
});

test("says focus is still lost without a container or a heading", () => {
  const { container, heading } = page();
  heading.remove();
  expect(focusHeadingIfLost(container)).toBe(false);
  expect(focusHeadingIfLost(null)).toBe(false);
  expect(focusHeadingIfLost(undefined)).toBe(false);
  expect(document.activeElement).toBe(document.body);
});

test("finds the heading of the page an element is in, or of the document once it has left", () => {
  document.body.innerHTML = `<header><h1>Asymmetric</h1></header><main><h1>Partners</h1><section><p>Row</p></section></main>`;
  const row = document.querySelector("p");
  assert.isNotNull(row);
  expect(pageHeading(row)?.textContent).toBe("Partners");

  // A view whose container was replaced has no page left to search.
  const section = row.closest("section");
  assert.isNotNull(section);
  section.remove();
  expect(pageHeading(row)?.textContent).toBe("Asymmetric");
  expect(pageHeading(null)?.textContent).toBe("Asymmetric");
});
