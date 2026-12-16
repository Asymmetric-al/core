// @vitest-environment jsdom
import { supportQueries } from "../support-fixture";
import { SupportNowProvider } from "../../../../../../../apps/admin/features/support-hub/lib/now";
import {
  cleanup,
  fireEvent,
  render as renderBase,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RelativeTime } from "../../../../../../../apps/admin/features/support-hub/components/RelativeTime";
import { InboxToolbar } from "../../../../../../../apps/admin/features/support-hub/components/toolbar/InboxToolbar";

const mocks = vi.hoisted(() => ({
  setState: vi.fn(),
  state: {
    q: "donor",
    status: "open",
    labelSlugs: ["care"],
    assignee: "me",
    view: "mine",
    layout: "table",
  },
}));

const initialState = mocks.state;

vi.mock(
  "../../../../../../../apps/admin/features/support-hub/lib/route-state",
  () => ({ useSupportInboxState: () => mocks }),
);

function render(ui: React.ReactElement) {
  vi.setSystemTime(new Date("2026-11-11T12:00:00.000Z"));

  const { wrapper: Queries, fetchSupport } = supportQueries();

  fetchSupport.mockImplementation(async (path) => {
    if (path === "/api/admin/support/agents") {
      return Response.json({ agents: [] });
    }

    if (path === "/api/admin/support/labels") {
      return Response.json({ labels: [] });
    }

    throw new Error(`Unexpected request: ${path}`);
  });

  return renderBase(ui, {
    wrapper: ({ children }) => (
      <Queries>
        <SupportNowProvider>{children}</SupportNowProvider>
      </Queries>
    ),
  });
}

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.clearAllMocks();
  mocks.state = initialState;
});

describe("Inbox refinements", () => {
  it("keeps the reset action in its slot without exposing it before filtering", () => {
    mocks.state = {
      ...initialState,
      q: "",
      status: "all",
      assignee: "",
      labelSlugs: [],
    };
    const { rerender } = render(<InboxToolbar />);
    const slot = screen.getByText("Reset filters").closest("button");
    expect(slot).toHaveProperty("disabled", true);
    expect(screen.queryByRole("button", { name: "Reset filters" })).toBeNull();

    mocks.state = { ...mocks.state, status: "open" };
    rerender(<InboxToolbar />);

    expect(screen.getByRole("button", { name: "Reset filters" })).toBe(slot);
    expect(slot).toHaveProperty("disabled", false);
  });

  it("clears every facet in one update without changing layout or view", () => {
    render(<InboxToolbar />);
    fireEvent.click(screen.getByRole("button", { name: "Reset filters" }));
    expect(mocks.setState).toHaveBeenCalledExactlyOnceWith({
      q: "",
      status: "all",
      labelSlugs: [],
      assignee: "",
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
