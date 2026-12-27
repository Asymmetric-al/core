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
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { LabelFilter } from "../../../../../../../apps/admin/features/support-hub/components/toolbar/LabelFilter";

import { supportQueries } from "../support-fixture";
import { supportHubQueryKeys as keys } from "@asym/database/query-keys";

function Harness() {
  const [value, onValueChange] = useState(["urgent"]);

  return (
    <>
      <LabelFilter value={value} onValueChange={onValueChange} />
      <output aria-label="Labels value">{JSON.stringify(value)}</output>
    </>
  );
}

function renderFilter() {
  const { client, wrapper } = supportQueries();
  client.setQueryData(keys.labels, [
    {
      id: "label-a",
      slug: "urgent",
      name: "Urgent",
      tenantId: "tenant-1",
      description: null,
      tone: "rose",
    },
    {
      id: "label-b",
      slug: "follow-up",
      name: "Follow Up",
      tenantId: "tenant-1",
      description: null,
      tone: "blue",
    },
  ]);
  render(<Harness />, { wrapper });
}

const scrollIntoViewDescriptor = Object.getOwnPropertyDescriptor(
  Element.prototype,
  "scrollIntoView",
);

beforeAll(() => {
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
});

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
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
    renderFilter();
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
    fireEvent.click(
      screen.getByRole("button", { name: "Clear label filters" }),
    );
    expect(screen.getByLabelText("Labels value").textContent).toBe("[]");
  });

  it("closes the filter and explains what the team uses labels for", async () => {
    renderFilter();
    fireEvent.click(screen.getByRole("combobox", { name: /^Labels/ }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Manage labels" }),
    );
    expect(
      screen.getByRole("dialog", {
        name: "Manage labels",
        description:
          "Create and maintain the labels your team uses to organize Support conversations.",
      }),
    ).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
  });

  it("returns focus to search when clearing removes the focused button", async () => {
    renderFilter();
    fireEvent.click(screen.getByRole("combobox", { name: /^Labels/ }));

    const search = await screen.findByRole("combobox", {
      name: "Search labels",
    });

    const clear = screen.getByRole("button", { name: "Clear label filters" });
    act(() => clear.focus());
    expect(document.activeElement).toBe(clear);

    fireEvent.click(clear);

    expect(screen.getByLabelText("Labels value").textContent).toBe("[]");
    await waitFor(() => expect(document.activeElement).toBe(search));
    expect(screen.getByRole("listbox")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Clear label filters" }),
    ).toBeNull();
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
    renderFilter();
    const trigger = screen.getByRole("combobox", { name: /Labels/ });
    // Same height and type size as the Status and Assignee selects beside it.
    expect(trigger.getAttribute("data-size")).toBe("default");
    expect(trigger.className).not.toMatch(/\bh-10\b|\btext-xs\b|rounded-xl/);
    // The count reads as part of the name, not only as a coloured chip.
    expect(trigger.getAttribute("aria-label")).toBe("Labels, 1 selected");
  });
});
