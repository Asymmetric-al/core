// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { jsx } from "react/jsx-runtime";
import { afterEach, describe, expect, it, vi } from "vitest";

import { getColumnResizingTableOptions } from "../../../../packages/ui/components/shadcn/data-table/hooks/column-resizing-options";
import {
  ColumnResizeHandle,
  useColumnResizing,
} from "../../../../packages/ui/components/shadcn/data-table/hooks/use-column-resizing";
import {
  dataTableFeatures,
  useTable,
} from "../../../../packages/ui/components/shadcn/data-table/tanstack";

afterEach(() => {
  cleanup();
});

function ResizableColumn({ enabled = true }: { enabled?: boolean }) {
  const sizing = useColumnResizing({ enabled });

  const table = useTable({
    features: dataTableFeatures,
    columns: [{ accessorKey: "name", size: 186, minSize: 90, maxSize: 250 }],
    data: [{ name: "Alice" }],
    ...getColumnResizingTableOptions(),
    state: { columnSizing: sizing.columnSizing },
  });

  return table.getFlatHeaders().map((header) => (
    <div key={header.id} style={{ width: header.getSize() }}>
      <ColumnResizeHandle {...sizing.getResizeHandleProps(header)} />
    </div>
  ));
}

describe("ColumnResizeHandle keyboard access", () => {
  it("keeps legacy pointer-only props inert for untyped callers", () => {
    const onResize = vi.fn<() => void>();
    render(jsx(ColumnResizeHandle, { onResize }));

    const handle = screen.getByRole("separator");
    fireEvent.mouseDown(handle, { clientX: 100 });
    fireEvent.touchStart(handle, { touches: [{ clientX: 100 }] });
    expect(onResize).not.toHaveBeenCalled();
    expect(handle.hasAttribute("aria-label")).toBe(false);
    expect(handle.tabIndex).toBe(-1);
    expect(handle.hasAttribute("tabindex")).toBe(false);
    expect(handle.hasAttribute("aria-valuenow")).toBe(false);
    expect(handle.hasAttribute("aria-valuemin")).toBe(false);
    expect(handle.hasAttribute("aria-valuemax")).toBe(false);
    handle.focus();
    expect(document.activeElement).not.toBe(handle);
  });

  it("is keyboard-focusable and resizes when a handler is provided", () => {
    const onKeyboardResize = vi.fn<() => void>();

    render(
      <ColumnResizeHandle
        onResize={vi.fn<() => void>()}
        onKeyboardResize={onKeyboardResize}
        width={186}
        minWidth={90}
        maxWidth={310}
      />,
    );

    const handle = screen.getByRole("separator", { name: "Resize column" });
    expect(handle.getAttribute("tabindex")).toBe("0");
    expect(handle.getAttribute("aria-orientation")).toBe("vertical");
    expect(handle.getAttribute("aria-valuenow")).toBe("186");
    expect(handle.getAttribute("aria-valuemin")).toBe("90");
    expect(handle.getAttribute("aria-valuemax")).toBe("310");

    fireEvent.keyDown(handle, { key: "ArrowRight" });
    fireEvent.keyDown(handle, { key: "ArrowLeft", shiftKey: true });
    fireEvent.keyDown(handle, { key: "ArrowUp" });

    expect(onKeyboardResize).toHaveBeenNthCalledWith(1, 10);
    expect(onKeyboardResize).toHaveBeenNthCalledWith(2, -50);
    expect(onKeyboardResize).toHaveBeenCalledTimes(2);
  });

  it("tracks touch and keyboard changes within the column's own limits", () => {
    render(<ResizableColumn />);
    const handle = screen.getByRole("separator", { name: "Resize column" });
    expect(handle.getAttribute("aria-valuemin")).toBe("90");
    expect(handle.getAttribute("aria-valuemax")).toBe("250");
    fireEvent.touchStart(handle, { touches: [{ clientX: 210 }] });
    fireEvent.touchMove(document, { touches: [{ clientX: 230 }] });
    expect(handle.getAttribute("aria-valuenow")).toBe("206");
    fireEvent.touchMove(document, { touches: [{ clientX: 400 }] });
    expect(handle.getAttribute("aria-valuenow")).toBe("250");
    fireEvent.touchEnd(document);
    fireEvent.keyDown(handle, { key: "ArrowLeft", shiftKey: true });
    expect(handle.getAttribute("aria-valuenow")).toBe("200");
    expect(handle.getAttribute("aria-valuetext")).toBe("200 pixels");
    expect(handle.parentElement?.style.width).toBe("200px");
  });

  it("does not expose an adjustable separator before a usable width is measured", () => {
    const onKeyboardResize = vi.fn<() => void>();

    render(
      <ColumnResizeHandle
        onKeyboardResize={onKeyboardResize}
        width={Number.NaN}
        minWidth={90}
        maxWidth={310}
      />,
    );

    const handle = screen.getByRole("separator");
    fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(onKeyboardResize).not.toHaveBeenCalled();
    expect(handle.tabIndex).toBe(-1);
    expect(handle.hasAttribute("aria-valuenow")).toBe(false);
  });

  it("leaves a disabled column unchanged and outside the tab sequence", () => {
    render(<ResizableColumn enabled={false} />);
    const handle = screen.getByRole("separator");
    fireEvent.keyDown(handle, { key: "ArrowRight" });
    fireEvent.mouseDown(handle, { clientX: 100 });
    fireEvent.mouseMove(document, { clientX: 150 });
    fireEvent.mouseUp(document);
    expect(handle.tabIndex).toBe(-1);
    expect(handle.hasAttribute("aria-valuenow")).toBe(false);
    expect(handle.hasAttribute("aria-label")).toBe(false);
    expect(handle.parentElement?.style.width).toBe("186px");
  });
});
