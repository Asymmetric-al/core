// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import path from "node:path";

import { afterEach, assert, expect, test, vi } from "vitest";

import { shieldPageWhile } from "../../../../packages/ui/lib/page-shield";

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

test("the cover does not take the focus back once the page is shown again", async () => {
  vi.useFakeTimers();
  document.body.innerHTML =
    '<span></span><input /><div class="staff-session-status-portal"><button></button></div>';

  const marker = document.querySelector("span");
  const field = document.querySelector("input");
  const control = document.querySelector("button");
  assert.isNotNull(marker);
  assert.isNotNull(field);
  assert.isNotNull(control);

  const dropShield = shieldPageWhile(marker, "data-concealed");
  marker.toggleAttribute("data-concealed", true);
  await Promise.resolve();
  control.focus();
  document.body.dispatchEvent(new Event("mousemove", { bubbles: true }));
  marker.toggleAttribute("data-concealed", false);
  await Promise.resolve();
  field.focus();
  await vi.advanceTimersByTimeAsync(0);
  dropShield();

  expect(document.activeElement).toBe(field);
});

test("Back is kept from the page while it is covered, and reaches it again afterwards", async () => {
  document.body.innerHTML = "<span></span>";
  const marker = document.querySelector("span");
  assert.isNotNull(marker);

  const dropShield = shieldPageWhile(marker, "data-concealed");
  const heard: string[] = [];

  const router = (event: Event) => {
    heard.push(event.type);
  };

  window.addEventListener("popstate", router);
  marker.toggleAttribute("data-concealed", true);
  await Promise.resolve();
  window.dispatchEvent(new PopStateEvent("popstate"));
  expect(heard).toEqual([]);
  marker.toggleAttribute("data-concealed", false);
  await Promise.resolve();
  window.dispatchEvent(new PopStateEvent("popstate"));
  window.removeEventListener("popstate", router);
  dropShield();

  expect(heard).toEqual(["popstate"]);
});

test.each(["admin", "donor", "missionary"])(
  "the %s app hears Back before its router does, from the entry that runs before hydration",
  (app) => {
    const source = readFileSync(
      path.join(process.cwd(), "apps", app, "instrumentation-client.ts"),
      "utf-8",
    );

    expect(source).toMatch(/^hearTraversalsFirst\(\);$/m);
  },
);
