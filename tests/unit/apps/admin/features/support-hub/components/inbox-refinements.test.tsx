// @vitest-environment jsdom
import { NuqsTestingAdapter } from "../../../../../../../apps/admin/node_modules/nuqs/dist/adapters/testing.js";
import { supportQueries } from "../support-fixture";
import { SupportNowProvider } from "../../../../../../../apps/admin/features/support-hub/lib/now";
import {
  cleanup,
  fireEvent,
  render as renderBase,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RelativeTime } from "../../../../../../../apps/admin/features/support-hub/components/RelativeTime";
import { InboxToolbar } from "../../../../../../../apps/admin/features/support-hub/components/toolbar/InboxToolbar";

const updated = vi.fn<(event: { searchParams: URLSearchParams }) => void>();

const initialState = {
  q: "donor",
  status: "open",
  label: "care",
  assignee: "me",
  view: "mine",
  layout: "table",
};

let params = initialState;
let unexpected: Error | undefined;

function render(ui: React.ReactElement) {
  vi.setSystemTime(new Date("2026-11-11T12:00:00.000Z"));

  const { wrapper: Queries, fetchSupport } = supportQueries();

  fetchSupport.mockImplementation(async (path, init) => {
    if (
      path === "/api/admin/support/agents" &&
      (init.method ?? "GET") === "GET"
    ) {
      return Response.json({ agents: [] });
    }

    if (
      path === "/api/admin/support/labels" &&
      (init.method ?? "GET") === "GET"
    ) {
      return Response.json({ labels: [] });
    }

    unexpected = new Error(`Unexpected request: ${path}`);

    throw unexpected;
  });

  return renderBase(ui, {
    wrapper: ({ children }) => (
      <Queries>
        <NuqsTestingAdapter
          searchParams={params}
          hasMemory
          onUrlUpdate={updated}
        >
          <SupportNowProvider>{children}</SupportNowProvider>
        </NuqsTestingAdapter>
      </Queries>
    ),
  });
}

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  params = initialState;
  const failure = unexpected;
  unexpected = undefined;

  if (failure) {
    throw failure;
  }
});

describe("Inbox refinements", () => {
  it("keeps the reset action in its slot without exposing it before filtering", () => {
    params = {
      ...initialState,
      q: "",
      status: "all",
      assignee: "",
      label: "",
    };
    const { rerender } = render(<InboxToolbar />);
    const slot = screen.getByText("Reset filters").closest("button");
    expect(slot).toHaveProperty("disabled", true);
    expect(screen.queryByRole("button", { name: "Reset filters" })).toBeNull();

    params = { ...params, status: "open" };
    rerender(<InboxToolbar />);

    expect(screen.getByRole("button", { name: "Reset filters" })).toBe(slot);
    expect(slot).toHaveProperty("disabled", false);
  });

  it("clears every facet in one update without changing layout or view", async () => {
    render(<InboxToolbar />);
    fireEvent.click(screen.getByRole("button", { name: "Reset filters" }));
    await waitFor(() => expect(updated).toHaveBeenCalledOnce());
    const [event] = updated.mock.calls[0] ?? [];
    expect(event?.searchParams.toString()).toBe("view=mine&layout=table");
  });

  it("clears only label filters while keeping the other inbox refinements", async () => {
    render(<InboxToolbar />);
    fireEvent.click(
      screen.getByRole("combobox", { name: "Labels, 1 selected" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Clear label filters" }),
    );

    await waitFor(() => expect(updated).toHaveBeenCalledOnce());
    const [event] = updated.mock.calls[0] ?? [];
    expect(Object.fromEntries(event?.searchParams ?? [])).toEqual({
      q: "donor",
      status: "open",
      assignee: "me",
      view: "mine",
      layout: "table",
    });
  });

  it("hands focus to the search box when Reset filters or Clear search removes itself", () => {
    render(<InboxToolbar />);

    const search = screen.getByRole("textbox", {
      name: "Search conversations",
    });

    const reset = screen.getByRole("button", { name: "Reset filters" });
    reset.focus();
    fireEvent.click(reset);
    expect(document.activeElement).toBe(search);

    fireEvent.change(search, { target: { value: "receipt" } });
    const clear = screen.getByRole("button", { name: "Clear search" });
    clear.focus();
    fireEvent.click(clear);
    expect(screen.queryByRole("button", { name: "Clear search" })).toBeNull();
    expect(document.activeElement).toBe(search);
  });

  it("keeps native time semantics, an exact date tooltip and directional context", () => {
    const { container, rerender } = render(
      <RelativeTime value="2026-11-11T09:00:00.000Z" />,
    );

    expect(container.querySelector("time")?.textContent).toBe("3h ago");
    expect(container.querySelector("time")?.dateTime).toBe(
      "2026-11-11T09:00:00.000Z",
    );
    expect(
      container.querySelector("time")?.getAttribute("aria-label"),
    ).toBeNull();
    expect(container.querySelector("time")?.title).toContain("2026");
    rerender(<RelativeTime value="2026-11-13T12:00:00.000Z" compact />);
    expect(container.querySelector("time")?.textContent).toBe("2d");
    expect(container.querySelector("time")?.title).toContain("2026");
  });
});
