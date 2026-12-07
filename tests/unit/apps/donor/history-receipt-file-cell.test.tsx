// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { toDonorHistoryTransaction } from "../../../../packages/database/collections/donor-history";
import { ReceiptLink } from "../../../../apps/donor/app/(dashboard)/donor-dashboard/history/columns";
import type { Transaction } from "../../../../apps/donor/app/(dashboard)/donor-dashboard/history/types";

const { ownApiDownloadMock } = vi.hoisted(() => ({
  ownApiDownloadMock: vi.fn(async () => undefined),
}));
vi.mock("@asym/database/own-api", () => ({
  ownApiDownload: ownApiDownloadMock,
  ownApiFetch: vi.fn(),
}));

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
    receiptUrl: "/api/donor/receipts/gift-1",
    ...over,
  };
}

afterEach(() => {
  cleanup();
  ownApiDownloadMock.mockClear();
});

describe("AL-2681 P4b the giving history's receipt cell", () => {
  it("downloads a paid gift's ready stored file from the donor route, with today's label", () => {
    render(
      <ReceiptLink
        tx={gift({
          receiptUrl: null,
          receiptFile: { state: "ready", url: FILE_URL },
        })}
      />,
    );
    const button = screen.getByRole("button", {
      name: /^Download receipt for Nairobi Water Wells, May 1, 2026, \$50\.00$/,
    });
    expect(button.textContent).toBe("Receipt");
    fireEvent.click(button);
    expect(ownApiDownloadMock).toHaveBeenCalledWith(FILE_URL, {});
  });

  it("prefers the stored file to the old text receipt when both exist", () => {
    render(
      <ReceiptLink
        tx={gift({ receiptFile: { state: "ready", url: FILE_URL } })}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Download receipt/ }));
    expect(ownApiDownloadMock).toHaveBeenCalledWith(FILE_URL, {});
  });

  it("(rule 2) says 'Receipt not ready yet' for a file being made, with no button", () => {
    render(<ReceiptLink tx={gift({ receiptFile: { state: "pending" } })} />);
    expect(screen.getByText("Receipt not ready yet")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("(rule 3) a gift with no stored file keeps today's cell: the old receipt, or none", () => {
    render(<ReceiptLink tx={gift({})} />);
    fireEvent.click(screen.getByRole("button", { name: /Download receipt/ }));
    expect(ownApiDownloadMock).toHaveBeenCalledWith(
      "/api/donor/receipts/gift-1",
      {},
    );
    cleanup();

    render(<ReceiptLink tx={gift({ receiptUrl: null })} />);
    expect(screen.getByText("No receipt")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("only a paid gift shows a stored file or its waiting line", () => {
    for (const receiptFile of [
      { state: "ready", url: FILE_URL } as const,
      { state: "pending" } as const,
    ]) {
      render(
        <ReceiptLink
          tx={gift({ status: "Refunded", receiptUrl: null, receiptFile })}
        />,
      );
      expect(screen.getByText("No receipt")).toBeTruthy();
      expect(screen.queryByRole("button")).toBeNull();
      expect(screen.queryByText("Receipt not ready yet")).toBeNull();
      cleanup();
    }
  });
});

it("announces Being reissued and suppresses the legacy download", () => {
  const original = gift({ receiptFile: { state: "reissuing" } });
  const tx = toDonorHistoryTransaction({
    ...original,
    designation: { name: original.recipient, type: "fund", avatarUrl: null },
    missionary: null,
    fund: null,
  });
  expect(tx.receiptFile).toEqual({ state: "reissuing" });
  expect(tx.receiptUrl).toBeNull();
  render(<ReceiptLink tx={tx} />);
  expect(screen.getByText("Being reissued")).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
  expect(ownApiDownloadMock).not.toHaveBeenCalled();
});
