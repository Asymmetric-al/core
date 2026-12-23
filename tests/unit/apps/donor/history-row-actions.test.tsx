// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import {
  dataTableFeatures,
  flexRender,
  useTable,
} from "@asym/ui/components/shadcn/data-table/tanstack";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { columns } from "../../../../apps/donor/app/(dashboard)/donor-dashboard/history/columns";
import type { Transaction } from "../../../../apps/donor/app/(dashboard)/donor-dashboard/history/types";

const send = vi.fn<typeof fetch>();
const clicked = vi.fn<(href: string, filename: string) => void>();

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    send.mockReset().mockResolvedValueOnce(new Response("file")),
  );
});

async function downloadReceipt(button: HTMLElement) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.stubGlobal(
    "URL",
    class extends URL {
      static override createObjectURL() {
        return "blob:download";
      }
      static override revokeObjectURL = vi.fn();
    },
  );
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
    function captureDownload(this: HTMLAnchorElement) {
      clicked(this.href, this.download);
    },
  );
  await act(async () => {
    fireEvent.click(button);
  });
  expect(send).toHaveBeenCalledExactlyOnceWith(
    "/api/donor/receipt-files/gift-1",
    {
      cache: "no-store",
      credentials: "same-origin",
      headers: new Headers(),
      signal: undefined,
    },
  );
  expect(clicked).toHaveBeenCalledExactlyOnceWith("blob:download", "download");
}

afterEach(() => {
  cleanup();

  if (vi.isFakeTimers()) {
    vi.advanceTimersByTime(60_000);
    vi.useRealTimers();
  }

  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const monthlyGift: Transaction = {
  id: "gift-1",
  date: "2026-02-05T12:00:00Z",
  amount: 30,
  recipient: "Jordan Hale",
  fund: null,
  type: "Recurring",
  method: "Card",
  status: "Paid",
  receiptFile: { state: "ready", url: "/api/donor/receipt-files/gift-1" },
};

function renderCell(columnId: string, transaction: Transaction) {
  function HistoryCell() {
    const table = useTable({
      features: dataTableFeatures,
      columns,
      data: [transaction],
    });

    const cell = table
      .getRowModel()
      .rows[0]?.getAllCells()
      .find((candidate) => candidate.column.id === columnId);

    if (!cell) {
      throw new Error(`Missing history cell: ${columnId}`);
    }

    return flexRender(cell.column.columnDef.cell, cell.getContext());
  }

  return render(<HistoryCell />);
}

describe("donor history rows", () => {
  it("links a monthly gift to Recurring gifts and leaves one-time gifts as text", () => {
    renderCell("recipient", monthlyGift);
    expect(
      screen.getByRole("link", { name: "Monthly gift" }).getAttribute("href"),
    ).toBe("/donor-dashboard/pledges");
    cleanup();

    renderCell("recipient", { ...monthlyGift, type: "One-Time" });
    expect(screen.getByText("One-time gift")).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
  });

  // WP2b, AL-2675: the receipt route is the app's own API, so the control
  // downloads it through the own-API wrapper (a link would be a page load
  // with no tenant header). Where this read the link's href and `download`
  // attribute, it now clicks the control and reads the address downloaded.
  it("offers a receipt only for paid gifts", async () => {
    renderCell("receipt", monthlyGift);

    const receipt = screen.getByRole("button", {
      // Each gift's own date and amount, so ten receipts for one partner
      // don't all read the same.
      name: "Download receipt for Jordan Hale, Feb 5, 2026, $30.00",
    });

    await downloadReceipt(receipt);

    for (const status of ["Processing", "Failed", "Refunded"] as const) {
      cleanup();
      renderCell("receipt", { ...monthlyGift, status });
      expect(screen.queryByRole("link")).toBeNull();
      expect(screen.queryByRole("button")).toBeNull();
    }
  });

  it("names a receipt without a date when the gift has none", () => {
    renderCell("receipt", { ...monthlyGift, date: "" });
    expect(
      screen.getByRole("button", {
        name: "Download receipt for Jordan Hale, $30.00",
      }),
    ).toBeTruthy();
  });

  it("names the fund, or says a gift to a worker has none", () => {
    renderCell("fund", { ...monthlyGift, fund: "Nairobi Water Wells" });
    expect(screen.getByText("Nairobi Water Wells")).toBeTruthy();
    cleanup();
    renderCell("fund", monthlyGift);
    expect(screen.getByText("—").getAttribute("aria-hidden")).toBe("true");
    expect(screen.getByText("No fund").className).toBe("sr-only");
  });
});
