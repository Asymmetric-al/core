// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, assert, describe, expect, it, vi } from "vitest";

import { LabelForm } from "../../../../../../../apps/admin/features/support-hub/components/labels/LabelForm";
import { LayoutToggle } from "../../../../../../../apps/admin/features/support-hub/components/toolbar/LayoutToggle";

import { supportQueries, supportWriteBody } from "../support-fixture";

afterEach(cleanup);

describe("Support Hub choice controls", () => {
  it("uses one tab stop and arrow navigation for the selected inbox layout", async () => {
    function Layout() {
      const [value, setValue] = useState<"board" | "table">("board");

      return <LayoutToggle value={value} onValueChange={setValue} />;
    }

    render(<Layout />);
    const board = screen.getByRole("button", { name: "Board" });
    const table = screen.getByRole("button", { name: "Table" });
    expect(board.tabIndex).toBe(0);
    expect(table.tabIndex).toBe(-1);
    board.focus();
    fireEvent.keyDown(board, { key: "ArrowRight" });
    await waitFor(() => expect(document.activeElement).toBe(table));
    fireEvent.click(table);
    expect(table.getAttribute("aria-pressed")).toBe("true");
    expect(board.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(table);
    expect(table.getAttribute("aria-pressed")).toBe("true");
  });

  it("navigates label tones by keyboard and saves the selected value", async () => {
    const { wrapper, fetchSupport } = supportQueries();
    const saved = vi.fn<() => void>();
    fetchSupport.mockImplementationOnce(async (_path, init) =>
      Response.json({
        label: {
          id: "label-1",
          tenantId: "tenant-1",
          ...supportWriteBody(init),
        },
      }),
    );
    render(<LabelForm onSaved={saved} onCancel={() => undefined} />, {
      wrapper,
    });
    const zinc = screen.getByRole("button", { name: "Use Neutral tone" });
    const blue = screen.getByRole("button", { name: "Use Blue tone" });
    expect(blue.tabIndex).toBe(-1);
    zinc.focus();
    fireEvent.keyDown(zinc, { key: "ArrowRight" });
    await waitFor(() => expect(document.activeElement).toBe(blue));
    fireEvent.click(blue);
    expect(blue.getAttribute("aria-pressed")).toBe("true");
    expect(zinc.getAttribute("aria-pressed")).toBe("false");
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Finance" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create label" }));
    await waitFor(() => expect(saved).toHaveBeenCalledOnce());
    expect(fetchSupport).toHaveBeenCalledExactlyOnceWith(
      "/api/admin/support/labels",
      expect.objectContaining({ method: "POST" }),
    );
    const request = fetchSupport.mock.lastCall;

    assert.isDefined(request);
    expect(supportWriteBody(request[1])).toMatchObject({
      name: "Finance",
      tone: "blue",
    });
  });
});
