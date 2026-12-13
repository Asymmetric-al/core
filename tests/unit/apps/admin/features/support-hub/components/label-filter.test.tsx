// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState } from "react";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

vi.mock(
  "../../../../../../../apps/admin/features/support-hub/hooks/use-support-labels",
  () => ({
    useSupportLabels: () => ({
      data: [
        { id: "label-a", slug: "urgent", name: "Urgent" },
        { id: "label-b", slug: "follow-up", name: "Follow Up" },
      ],
    }),
  }),
);

vi.mock(
  "../../../../../../../apps/admin/features/support-hub/components/labels/LabelManagerDialog",
  () => ({
    LabelManagerDialog: ({ open }: { open: boolean }) =>
      open ? <div role="dialog" aria-label="Manage labels" /> : null,
  }),
);

import { LabelFilter } from "../../../../../../../apps/admin/features/support-hub/components/toolbar/LabelFilter";

function Harness() {
  const [value, onValueChange] = useState(["urgent"]);

  return (
    <>
      <LabelFilter value={value} onValueChange={onValueChange} />
      <output aria-label="Labels value">{JSON.stringify(value)}</output>
    </>
  );
}

const scrollIntoViewDescriptor = Object.getOwnPropertyDescriptor(
  Element.prototype,
  "scrollIntoView",
);

beforeAll(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
});

afterEach(cleanup);

afterAll(() => {
  vi.unstubAllGlobals();

  if (scrollIntoViewDescriptor) {
    Object.defineProperty(
      Element.prototype,
      "scrollIntoView",
      scrollIntoViewDescriptor,
    );
  } else {
    Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  }
});

describe("support label filter", () => {
  it("exposes multiple selected labels, searches display names and preserves slug callbacks", async () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole("combobox", { name: /^Labels/ }));
    const listbox = await screen.findByRole("listbox");
    expect(listbox.getAttribute("aria-multiselectable")).toBe("true");
    expect(
      screen
        .getByRole("option", { name: "Urgent" })
        .getAttribute("aria-selected"),
    ).toBe("true");
    const search = screen.getByRole("combobox", { name: "Search labels" });
    fireEvent.change(search, { target: { value: "Follow Up" } });
    const option = await screen.findByRole("option", { name: "Follow Up" });
    fireEvent.keyDown(search, { key: "ArrowDown" });
    await waitFor(() =>
      expect(search.getAttribute("aria-activedescendant")).toBe(option.id),
    );
    fireEvent.keyDown(search, { key: "Enter" });
    expect(screen.getByLabelText("Labels value").textContent).toBe(
      '["urgent","follow-up"]',
    );
    expect(option.getAttribute("aria-selected")).toBe("true");
    expect(search).toHaveProperty("value", "Follow Up");
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(screen.getByLabelText("Labels value").textContent).toBe("[]");
  });

  it("closes the filter before opening label management", async () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole("combobox", { name: /^Labels/ }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Manage labels" }),
    );
    expect(screen.getByRole("dialog", { name: "Manage labels" })).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
  });

  it("returns focus to search when clearing removes the focused button", async () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole("combobox", { name: /^Labels/ }));

    const search = await screen.findByRole("combobox", {
      name: "Search labels",
    });

    const clear = screen.getByRole("button", { name: "Clear filters" });
    act(() => clear.focus());
    expect(document.activeElement).toBe(clear);

    fireEvent.click(clear);

    expect(screen.getByLabelText("Labels value").textContent).toBe("[]");
    await waitFor(() => expect(document.activeElement).toBe(search));
    expect(screen.getByRole("listbox")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull();
    fireEvent.change(search, { target: { value: "Urgent" } });
    fireEvent.keyDown(search, { key: "ArrowDown" });
    fireEvent.keyDown(search, { key: "Enter" });
    expect(screen.getByLabelText("Labels value").textContent).toBe(
      '["urgent"]',
    );
  });
});

describe("support label filter trigger", () => {
  it("matches the toolbar's other controls: default size, no local overrides", () => {
    render(<Harness />);
    const trigger = screen.getByRole("combobox", { name: /Labels/ });
    // Same height and type size as the Status and Assignee selects beside it.
    expect(trigger.getAttribute("data-size")).toBe("default");
    expect(trigger.className).not.toMatch(/\bh-10\b|\btext-xs\b|rounded-xl/);
    // The count reads as part of the name, not only as a coloured chip.
    expect(trigger.getAttribute("aria-label")).toBe("Labels, 1 selected");
  });
});
