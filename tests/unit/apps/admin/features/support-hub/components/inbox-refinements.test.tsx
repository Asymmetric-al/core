// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// eslint-disable-next-line no-restricted-imports -- TODO(admin-ui-boundary-regression) App regression test for timestamp semantics.
import { RelativeTime } from "../../../../../../../apps/admin/features/support-hub/components/RelativeTime";
// eslint-disable-next-line no-restricted-imports -- TODO(admin-ui-boundary-regression) App regression test for the inbox controls.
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
vi.mock("../../../../../../../apps/admin/features/support-hub/lib/now", () => ({
  useSupportNow: () => "2026-11-11T12:00:00.000Z",
}));
vi.mock(
  "../../../../../../../apps/admin/features/support-hub/components/toolbar/AssigneeFilter",
  () => ({ AssigneeFilter: () => null }),
);
vi.mock(
  "../../../../../../../apps/admin/features/support-hub/components/toolbar/LabelFilter",
  () => ({ LabelFilter: () => null }),
);
vi.mock(
  "../../../../../../../apps/admin/features/support-hub/components/toolbar/StatusFilter",
  () => ({ StatusFilter: () => null }),
);
vi.mock(
  "../../../../../../../apps/admin/features/support-hub/components/toolbar/LayoutToggle",
  () => ({ LayoutToggle: () => null }),
);
afterEach(() => {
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
    const slot = screen.getByText("Reset filters");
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
    expect(mocks.setState).toHaveBeenCalledWith({
      q: "",
      status: "all",
      labelSlugs: [],
      assignee: "",
    });
    expect(mocks.setState).toHaveBeenCalledTimes(1);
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
