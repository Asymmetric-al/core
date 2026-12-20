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
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";

import { toDonorHistoryTransaction } from "../../../../packages/database/collections/donor-history";
import {
  columns,
  ReceiptLink,
} from "../../../../apps/donor/app/(dashboard)/donor-dashboard/history/columns";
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
  expect(send).toHaveBeenCalledExactlyOnceWith(FILE_URL, {
    cache: "no-store",
    credentials: "same-origin",
    headers: new Headers(),
    signal: undefined,
  });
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

const FILE_URL =
  "/api/donor/receipt-files/00000000-0000-4000-8000-000000000201";

function gift(over: Partial<Transaction>): Transaction {
  return {
    id: "gift-1",
    date: "2026-05-01T15:00:00.000Z",
    amount: 50,
    amountCents: 5000,
    currency: "USD",
    recipient: "Nairobi Water Wells",
    fund: null,
    type: "One-Time",
    method: "Card",
    status: "Paid",
    ...over,
  };
}

describe("AL-2681 P4b the giving history's receipt cell", () => {
  it("downloads a paid gift's ready stored file from the donor route, with today's label", async () => {
    render(
      <ReceiptLink
        tx={gift({
          receiptFile: { state: "ready", url: FILE_URL },
        })}
      />,
    );

    const button = screen.getByRole("button", {
      name: /^Download receipt for Nairobi Water Wells, May 1, 2026, \$50\.00$/,
    });

    expect(button.textContent).toBe("Receipt");
    await downloadReceipt(button);
    expect(clicked).toHaveBeenCalledExactlyOnceWith(
      "blob:download",
      "download",
    );
  });

  it("prefers the stored file to the old text receipt when both exist", async () => {
    render(
      <ReceiptLink
        tx={gift({ receiptFile: { state: "ready", url: FILE_URL } })}
      />,
    );
    await downloadReceipt(
      screen.getByRole("button", { name: /Download receipt/ }),
    );
    expect(clicked).toHaveBeenCalledExactlyOnceWith(
      "blob:download",
      "download",
    );
  });

  it("(rule 2, D-18 AL-2681: donor history copy updated to Preparing receipt) says 'Preparing receipt' for a file being made, with no button", () => {
    render(<ReceiptLink tx={gift({ receiptFile: { state: "pending" } })} />);
    expect(screen.getByText("Preparing receipt")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("(rule 3, D-18 AL-2681: donor history copy updated to No receipt due) a gift with no stored file shows No receipt due with no legacy fallback button", () => {
    render(<ReceiptLink tx={gift({})} />);
    expect(screen.getByText("No receipt due")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("only a paid gift shows a stored file or its waiting line (D-18 AL-2681: updated donor history copy)", () => {
    for (const receiptFile of [
      { state: "ready", url: FILE_URL } as const,
      { state: "pending" } as const,
    ]) {
      render(<ReceiptLink tx={gift({ status: "Refunded", receiptFile })} />);
      expect(screen.getByText("No receipt due")).toBeTruthy();
      expect(screen.queryByRole("button")).toBeNull();
      expect(screen.queryByText("Preparing receipt")).toBeNull();
      cleanup();
    }
  });
});

test("announces Receipt being updated and suppresses the legacy download (D-18 AL-2681: donor history copy updated)", () => {
  const original = gift({ receiptFile: { state: "reissuing" } });

  const tx = toDonorHistoryTransaction({
    ...original,
    designation: { name: original.recipient, type: "fund", avatarUrl: null },
    missionary: null,
    fund: null,
  });

  expect(tx.receiptFile).toEqual({ state: "reissuing" });
  expect("receiptUrl" in tx).toBe(false);
  render(<ReceiptLink tx={tx} />);
  expect(screen.getByText("Receipt being updated")).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
  expect(send).not.toHaveBeenCalled();
  expect(clicked).not.toHaveBeenCalled();
});

describe("AL-2681 RC1-7 donor history net receipt label, separated amounts, and receipt states", () => {
  function AmountCell({ tx }: { tx: Transaction }) {
    const table = useTable({
      features: dataTableFeatures,
      data: [tx],
      columns,
    });

    const cell = table
      .getRowModel()
      .rows[0]?.getAllCells()
      .find((candidate) => candidate.column.id === "amount");

    assert.isDefined(cell);

    return flexRender(cell.column.columnDef.cell, cell.getContext());
  }

  it("names the net document in both action text and accessible label for a partially refunded or reversed gift", () => {
    render(
      <ReceiptLink
        tx={gift({
          amount: 100,
          amountCents: 10_000,
          refundedAmount: 30,
          refundedAmountCents: 3000,
          receiptFile: { state: "ready", url: FILE_URL },
        })}
      />,
    );

    const refundedBtn = screen.getByRole("button", {
      name: /^Download net receipt for Nairobi Water Wells, May 1, 2026, \$70\.00$/,
    });

    expect(refundedBtn.textContent).toBe("Net receipt");
    cleanup();

    render(
      <ReceiptLink
        tx={gift({
          amount: 100,
          amountCents: 10_000,
          reversedAmountCents: 2500,
          receiptFile: { state: "ready", url: FILE_URL },
        })}
      />,
    );

    const reversedBtn = screen.getByRole("button", {
      name: /^Download net receipt for Nairobi Water Wells, May 1, 2026, \$75\.00$/,
    });

    expect(reversedBtn.textContent).toBe("Net receipt");
  });

  it("keeps original, returned, and net amounts separate in the amount cell", () => {
    render(
      <AmountCell
        tx={gift({
          amount: 100,
          amountCents: 10_000,
          refundedAmount: 30,
          refundedAmountCents: 3000,
          reversedAmountCents: 2000,
        })}
      />,
    );

    expect(screen.getByText("$100.00")).toBeTruthy();
    expect(screen.getByText("$20.00 reversed")).toBeTruthy();
    expect(screen.getByText("$30.00 refunded")).toBeTruthy();
    expect(screen.getByText("$50.00 net")).toBeTruthy();
  });

  it("shows Received · awaiting review, Preparing receipt, Receipt being updated, and No receipt due", () => {
    render(<ReceiptLink tx={gift({ status: "Received" })} />);
    expect(screen.getByText("Received · awaiting review")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    cleanup();

    render(<ReceiptLink tx={gift({ receiptFile: { state: "pending" } })} />);
    expect(screen.getByText("Preparing receipt")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    cleanup();

    render(<ReceiptLink tx={gift({ receiptFile: { state: "reissuing" } })} />);
    expect(screen.getByText("Receipt being updated")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    cleanup();

    render(<ReceiptLink tx={gift({ status: "Refunded" })} />);
    expect(screen.getByText("No receipt due")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    cleanup();

    const unavailableTx = toDonorHistoryTransaction({
      ...gift({ receiptFile: { state: "unavailable" } }),
      designation: {
        name: "Nairobi Water Wells",
        type: "fund",
        avatarUrl: null,
      },
      missionary: null,
      fund: null,
    });

    expect(unavailableTx.receiptFile).toEqual({ state: "unavailable" });
    render(<ReceiptLink tx={unavailableTx} />);
    expect(
      screen.getByText("Receipt unavailable · contact the organization"),
    ).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    cleanup();

    const notDueTx = toDonorHistoryTransaction({
      ...gift({ receiptFile: { state: "not_due" } }),
      designation: {
        name: "Nairobi Water Wells",
        type: "fund",
        avatarUrl: null,
      },
      missionary: null,
      fund: null,
    });

    expect(notDueTx.receiptFile).toEqual({ state: "not_due" });
    render(<ReceiptLink tx={notDueTx} />);
    expect(screen.getByText("No receipt due")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
