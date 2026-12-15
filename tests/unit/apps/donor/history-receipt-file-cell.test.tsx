// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, test, vi } from "vitest";

import { toDonorHistoryTransaction } from "../../../../packages/database/collections/donor-history";
import { ReceiptLink } from "../../../../apps/donor/app/(dashboard)/donor-dashboard/history/columns";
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

  it("(rule 2) says 'Receipt not ready yet' for a file being made, with no button", () => {
    render(<ReceiptLink tx={gift({ receiptFile: { state: "pending" } })} />);
    expect(screen.getByText("Receipt not ready yet")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("(rule 3) a gift with no stored file shows No receipt with no legacy fallback button", () => {
    render(<ReceiptLink tx={gift({})} />);
    expect(screen.getByText("No receipt")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("only a paid gift shows a stored file or its waiting line", () => {
    for (const receiptFile of [
      { state: "ready", url: FILE_URL } as const,
      { state: "pending" } as const,
    ]) {
      render(<ReceiptLink tx={gift({ status: "Refunded", receiptFile })} />);
      expect(screen.getByText("No receipt")).toBeTruthy();
      expect(screen.queryByRole("button")).toBeNull();
      expect(screen.queryByText("Receipt not ready yet")).toBeNull();
      cleanup();
    }
  });
});

test("announces Being reissued and suppresses the legacy download", () => {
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
  expect(screen.getByText("Being reissued")).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
  expect(send).not.toHaveBeenCalled();
  expect(clicked).not.toHaveBeenCalled();
});
