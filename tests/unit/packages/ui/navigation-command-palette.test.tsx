// @vitest-environment jsdom

import { NavigationCommandPalette } from "@asym/ui/components/primitives/navigation-command-palette";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@asym/ui/components/shadcn/dialog";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import { setPlatform } from "@ui-sdk/core/testing";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { assert, afterEach, beforeEach, expect, test, vi } from "vitest";

import { touchTargetSizes } from "../../helpers/coarse-touch-target";

const scrollDescriptor = Object.getOwnPropertyDescriptor(
  HTMLElement.prototype,
  "scrollIntoView",
);

/** A real key press goes to the focused element. */
function pressOn(target: HTMLElement, init: KeyboardEventInit) {
  target.focus();

  return fireEvent.keyDown(target, init);
}

beforeEach(() => {
  setPlatform("other");
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  setPlatform("other");
  vi.unstubAllGlobals();

  if (scrollDescriptor) {
    Object.defineProperty(
      HTMLElement.prototype,
      "scrollIntoView",
      scrollDescriptor,
    );
  } else {
    Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  }
});

test("filters supplied workspace destinations and navigates with Enter", async () => {
  const navigate = vi.fn<() => void>();

  const view = render(
    <NavigationCommandPalette
      title="Workspace navigation"
      triggerLabel="Open workspace navigation search"
      items={[
        { label: "Overview", href: "/workspace" },
        {
          label: "Settings",
          href: "/workspace/settings",
          keywords: ["preferences"],
        },
      ]}
      onNavigate={navigate}
    />,
  );

  fireEvent.click(
    view.getByRole("button", { name: "Open workspace navigation search" }),
  );
  await view.findByRole("dialog", { name: "Workspace navigation" });

  const search = view.getByRole("combobox", {
    name: "Search workspace navigation",
  });

  await waitFor(() => expect(document.activeElement).toBe(search));
  fireEvent.change(search, { target: { value: "preferences" } });
  await view.findByRole("option", { name: "Settings" });
  expect(view.queryByRole("option", { name: "Overview" })).toBeNull();
  fireEvent.keyDown(search, { key: "Enter" });
  expect(navigate).toHaveBeenCalledExactlyOnceWith("/workspace/settings");
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
});

test("keeps the same visual shortcut slot from the server through hydration", async () => {
  const element = (
    <NavigationCommandPalette
      title="Workspace navigation"
      triggerLabel="Open workspace navigation search"
      items={[]}
      onNavigate={vi.fn<() => void>()}
    />
  );

  const container = document.createElement("div");
  container.innerHTML = renderToString(element);
  const hint = container.querySelector("kbd");
  expect(hint?.parentElement?.classList.contains("invisible")).toBe(true);

  document.body.append(container);
  let root: ReturnType<typeof hydrateRoot> | undefined;

  try {
    await act(async () => {
      root = hydrateRoot(container, element);
    });
    expect(container.querySelector("kbd")).toBe(hint);
    expect(hint?.parentElement?.classList.contains("invisible")).toBe(false);
    expect(hint?.textContent?.replaceAll(/[\u2066\u2069]/g, "")).toBe("Ctrl+K");
  } finally {
    await act(async () => root?.unmount());
    container.remove();
  }
});

test("restores the opening control and starts a fresh search after Escape", async () => {
  const view = render(
    <NavigationCommandPalette
      title="Workspace navigation"
      triggerLabel="Open workspace navigation search"
      items={[{ label: "Overview", href: "/workspace" }]}
      onNavigate={vi.fn<() => void>()}
    />,
  );

  const trigger = view.getByRole("button", {
    name: "Open workspace navigation search",
  });

  trigger.focus();
  fireEvent.click(trigger);

  const search = await view.findByRole("combobox", {
    name: "Search workspace navigation",
  });

  fireEvent.change(search, { target: { value: "nothing matches" } });
  expect(
    view.getByText("No matching pages. Try another page name."),
  ).toBeTruthy();
  fireEvent.keyDown(search, { key: "Escape" });
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(trigger));
  fireEvent.click(trigger);

  const reopened = await view.findByRole("combobox", {
    name: "Search workspace navigation",
  });

  assert.instanceOf(reopened, HTMLInputElement);
  expect(reopened.value).toBe("");
  expect(view.getByRole("option", { name: "Overview" })).toBeTruthy();
});

test.each([
  ["other", "Control"],
  ["apple", "Meta"],
] as const)(
  "on an %s platform opens with %s+K and restores the focused workspace control",
  async (platform, modifier) => {
    setPlatform(platform);

    const view = render(
      <>
        <button type="button">Workspace action</button>
        <NavigationCommandPalette
          title="Workspace navigation"
          triggerLabel="Open workspace navigation search"
          items={[{ label: "Overview", href: "/workspace" }]}
          onNavigate={vi.fn<() => void>()}
        />
      </>,
    );

    const origin = view.getByRole("button", { name: "Workspace action" });

    const trigger = view.getByRole("button", {
      name: "Open workspace navigation search",
    });

    // The other platform's modifier is not this platform's shortcut.
    pressOn(origin, {
      key: "k",
      ctrlKey: modifier !== "Control",
      metaKey: modifier !== "Meta",
    });
    expect(view.queryByRole("dialog")).toBeNull();
    pressOn(origin, {
      key: "k",
      ctrlKey: modifier === "Control",
      metaKey: modifier === "Meta",
    });

    const search = await view.findByRole("combobox", {
      name: "Search workspace navigation",
    });

    await waitFor(() => expect(document.activeElement).toBe(search));
    expect(trigger.getAttribute("aria-keyshortcuts")).toBe(`${modifier}+K`);
    fireEvent.keyDown(search, { key: "Escape" });
    await waitFor(() => expect(document.activeElement).toBe(origin));
  },
);

test("preserves editing, composition, modifier and locally handled keyboard ownership", () => {
  const view = render(
    <>
      <input aria-label="Workspace note" />
      <textarea aria-label="Workspace details" />
      <div contentEditable aria-label="Workspace editor" />
      <button type="button" onKeyDown={(event) => event.preventDefault()}>
        Local shortcut
      </button>
      <NavigationCommandPalette
        title="Workspace navigation"
        triggerLabel="Open workspace navigation search"
        items={[{ label: "Overview", href: "/workspace" }]}
        onNavigate={vi.fn<() => void>()}
      />
    </>,
  );

  for (const target of [
    view.getByRole("textbox", { name: "Workspace note" }),
    view.getByRole("textbox", { name: "Workspace details" }),
    view.getByLabelText("Workspace editor"),
    view.getByRole("button", { name: "Local shortcut" }),
  ]) {
    pressOn(target, { key: "k", ctrlKey: true });
  }

  for (const extra of [
    { isComposing: true },
    { repeat: true },
    { altKey: true },
    { shiftKey: true },
    { ctrlKey: false },
    { key: "l" },
  ]) {
    fireEvent.keyDown(document.body, { key: "k", ctrlKey: true, ...extra });
  }

  expect(view.queryByRole("dialog")).toBeNull();
});

test("leaves another dialog's shortcut and focused control alone", async () => {
  const view = render(
    <>
      <NavigationCommandPalette
        title="Workspace navigation"
        triggerLabel="Open workspace navigation search"
        items={[{ label: "Overview", href: "/workspace" }]}
        onNavigate={vi.fn<() => void>()}
      />
      <Dialog open>
        <DialogContent>
          <DialogTitle>Edit workspace note</DialogTitle>
          <DialogDescription>Review before saving.</DialogDescription>
          <button type="button">Save note</button>
        </DialogContent>
      </Dialog>
    </>,
  );

  const save = await view.findByRole("button", { name: "Save note" });
  save.focus();
  fireEvent.keyDown(save, { key: "k", ctrlKey: true });
  expect(
    view.queryByRole("dialog", { name: "Workspace navigation" }),
  ).toBeNull();
  expect(document.activeElement).toBe(save);
});

test("removes the global shortcut when its workspace unmounts", () => {
  const view = render(
    <NavigationCommandPalette
      title="Workspace navigation"
      triggerLabel="Open workspace navigation search"
      items={[{ label: "Overview", href: "/workspace" }]}
      onNavigate={vi.fn<() => void>()}
    />,
  );

  view.unmount();

  const event = new KeyboardEvent("keydown", {
    key: "k",
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  });

  document.body.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(false);
});

test("closes with the same shortcut while focus is in its search box", async () => {
  const view = render(
    <NavigationCommandPalette
      title="Workspace navigation"
      triggerLabel="Open workspace navigation search"
      items={[{ label: "Overview", href: "/workspace" }]}
      onNavigate={vi.fn<() => void>()}
    />,
  );

  fireEvent.click(
    view.getByRole("button", { name: "Open workspace navigation search" }),
  );

  const search = await view.findByRole("combobox", {
    name: "Search workspace navigation",
  });

  await waitFor(() => expect(document.activeElement).toBe(search));
  expect(pressOn(search, { key: "k", ctrlKey: true })).toBe(false);
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
});

// On phones the trigger is icon-only (the word Search is hidden), so its
// width has to come from the coarse-pointer touch-target rule.
test("keeps its name and shortcut and gives touch users a 44px target", async () => {
  const view = render(
    <NavigationCommandPalette
      title="Workspace navigation"
      triggerLabel="Open workspace navigation search"
      items={[{ label: "Overview", href: "/workspace" }]}
      onNavigate={vi.fn<() => void>()}
    />,
  );

  const trigger = view.getByRole("button", {
    name: "Open workspace navigation search",
  });

  expect(trigger.getAttribute("aria-keyshortcuts")).toBe("Control+K");
  expect(trigger.getAttribute("data-size")).toBe("sm");
  const sizes = await touchTargetSizes(trigger, view.container);
  expect(sizes.coarse.minWidth).toBeGreaterThanOrEqual(44);
  expect(sizes.coarse.minHeight).toBeGreaterThanOrEqual(44);
  // Fine pointers keep the small ghost button.
  expect(sizes.fine.minWidth).toBe(0);
});

test("names the button by its own text, so the visible word belongs to the name", () => {
  const view = render(
    <NavigationCommandPalette
      title="Workspace navigation"
      triggerLabel="Search workspace pages"
      items={[]}
      onNavigate={vi.fn<() => void>()}
    />,
  );

  const trigger = view.getByRole("button", { name: "Search workspace pages" });
  expect(trigger.hasAttribute("aria-label")).toBe(false);
  expect(trigger.getAttribute("aria-keyshortcuts")).not.toBeNull();
});
