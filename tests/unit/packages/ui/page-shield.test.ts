// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import path from "node:path";

import { afterEach, assert, expect, test, vi } from "vitest";

import { shieldPageWhile } from "../../../../packages/ui/lib/page-shield";

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

test("a styled sibling stays hidden even if the theme goes away, until the page is released", async () => {
  const theme = document.createElement("style");
  theme.textContent = "main { display: none !important; }";
  document.head.append(theme);
  document.body.innerHTML =
    '<main data-concealed></main><aside style="display: flex"></aside><div class="staff-session-status-portal"></div>';

  const page = document.querySelector("main");
  const aside = document.querySelector("aside");
  assert.isNotNull(page);
  assert.isNotNull(aside);
  const stop = shieldPageWhile(page, "data-concealed");

  try {
    theme.remove();
    expect(getComputedStyle(page).display).toBe("none");
    expect(getComputedStyle(aside).display).toBe("none");
    aside.style.display = "grid";
    expect(getComputedStyle(aside).display).toBe("none");
    page.removeAttribute("data-concealed");
    await Promise.resolve();
    expect(getComputedStyle(page).display).toBe("block");
    expect(getComputedStyle(aside).display).toBe("grid");
  } finally {
    theme.remove();
    stop();
  }
});

test("a late draft is hidden without CSS and only the shield's changes are undone", async () => {
  document.body.innerHTML =
    '<main data-concealed></main><aside hidden></aside><div class="staff-session-status-portal"></div>';

  const stop = shieldPageWhile(
    document.querySelector("main"),
    "data-concealed",
  );

  const draft = document.createElement("textarea");
  document.body.append(draft);
  await Promise.resolve();
  expect(document.querySelector("main")?.hidden).toBe(true);
  expect(draft.hidden).toBe(true);
  expect(document.querySelectorAll("div[hidden]")).toHaveLength(0);
  stop();
  expect(draft.hidden).toBe(false);
  expect(document.querySelector("main")?.hidden).toBe(false);
  expect(document.querySelector("aside")?.hidden).toBe(true);
});

test("nothing beside the cover stays in view, whatever it is marked as", async () => {
  document.body.innerHTML =
    '<main data-concealed></main><div class="staff-session-status-portal"></div><div data-staff-session-status>a notice</div>';

  const stop = shieldPageWhile(
    document.querySelector("main"),
    "data-concealed",
  );

  const late = document.createElement("div");
  late.dataset.staffSessionStatus = "";
  document.body.append(late);
  await Promise.resolve();

  const inView = [...document.body.children].filter(
    (child) => !child.hasAttribute("hidden"),
  );

  stop();
  expect(inView.map((child) => child.className)).toEqual([
    "staff-session-status-portal",
  ]);
  expect(late.hidden).toBe(false);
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

test("a page that is covered already when the shield is set up is shielded at once", () => {
  document.body.innerHTML = "<span data-concealed></span><input />";

  const dropShield = shieldPageWhile(
    document.querySelector("span"),
    "data-concealed",
  );

  const field = document.querySelector("input");
  assert.isNotNull(field);

  const heard = vi.fn<(event: Event) => void>();
  field.addEventListener("keydown", heard);

  const press = () =>
    field.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true }));

  press();
  expect(heard).not.toHaveBeenCalled();
  dropShield();
  press();
  expect(heard).toHaveBeenCalledOnce();
});

test.each(["admin", "donor", "missionary"])(
  "the %s app hears Back before its router does, from the entry that runs before hydration",
  (app) => {
    const source = readFileSync(
      path.join(process.cwd(), "apps", app, "instrumentation-client.ts"),
      "utf-8",
    );

    expect(source).toMatch(/^hearTraversalsFirst\(\);$/m);
    expect(source).not.toMatch(/^listenForBack\(\);[^]*^hearTraversals/m);
  },
);
