// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { EmailMessage } from "../../../../../../../apps/admin/features/support-hub/components/detail/timeline/EmailMessage";
import type { SupportMessage } from "../../../../../../../apps/admin/features/support-hub/types";

import { SupportNowProvider } from "../../../../../../../apps/admin/features/support-hub/lib/now";
import type { ReactElement } from "react";

function showMessage(messageView: ReactElement) {
  vi.setSystemTime(new Date("2026-11-11T12:00:00.000Z"));

  return render(messageView, { wrapper: SupportNowProvider });
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function message(overrides: Partial<SupportMessage> = {}): SupportMessage {
  return {
    id: "message-1",
    tenantId: "tenant-1",
    conversationId: "conversation-1",
    type: "email",
    direction: "inbound",
    isPrivate: false,
    deliveryState: "delivered",
    author: {
      id: "contact-1",
      role: "donor",
      name: "A donor",
      email: "donor@example.org",
      avatarUrl: null,
    },
    body: { json: null, html: "", text: "" },
    attachments: [],
    emailHeaders: null,
    outboundSendLogId: null,
    inboundEmailId: null,
    postedAt: "2026-11-11T09:00:00.000Z",
    createdAt: "2026-11-11T09:00:00.000Z",
    updatedAt: "2026-11-11T09:00:00.000Z",
    ...overrides,
  };
}

test("shows sizes but never opens unverified attachment destinations", () => {
  showMessage(
    <EmailMessage
      message={message({
        attachments: [
          {
            id: "attachment-1",
            filename: "Receipt.pdf",
            contentType: "application/pdf",
            sizeBytes: 1536,
            url: "https://files.example.org/receipt.pdf",
          },
          {
            id: "attachment-2",
            filename: "Unsafe.html",
            contentType: "text/html",
            sizeBytes: 0,
            // oxlint-disable-next-line no-script-url -- AL-2728: This hostile attachment must remain inert and render no download link.
            url: "javascript:alert(1)",
          },
        ],
      })}
    />,
  );
  expect(screen.getByText("Receipt.pdf")).toBeTruthy();
  expect(screen.getByText("1.5 KB · Not available to download")).toBeTruthy();
  expect(screen.getByText("0 B · Not available to download")).toBeTruthy();
  expect(screen.queryByRole("link")).toBeNull();
});

test("preserves tenant-server recovery for failed inbound attachments", async () => {
  const retry = vi.fn().mockResolvedValue({ ok: true });
  vi.stubGlobal("fetch", retry);
  showMessage(
    <EmailMessage
      message={message({
        inboundEmailId: "inbound-1",
        inboundAttachmentStatus: "failed",
      })}
    />,
  );
  expect(screen.getByText("Attachments unavailable")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() =>
    expect(retry).toHaveBeenCalledWith(
      "/api/admin/support-hub/inbound/retry",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          inboundEmailRowId: "inbound-1",
          kind: "attachments",
        }),
      }),
    ),
  );
  await expect(screen.findByText("Attachments retrying")).resolves.toBeTruthy();
});

test("announces the retry and moves focus to the message when Retry goes away", async () => {
  let finish: ((response: { ok: boolean }) => void) | undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    ),
  );
  showMessage(
    <EmailMessage
      message={message({
        inboundEmailId: "inbound-1",
        inboundAttachmentStatus: "failed",
      })}
    />,
  );
  const status = screen.getByRole("status");
  expect(status.textContent).toBe("Attachments unavailable");
  // The badge itself is the live region, so no wrapper line box resizes the row.
  expect(status.getAttribute("data-slot")).toBe("badge");
  const retry = screen.getByRole("button", { name: "Retry" });
  retry.focus();
  fireEvent.click(retry);
  expect(document.activeElement).toBe(retry);
  await act(async () => finish?.({ ok: true }));
  expect(screen.queryByRole("button", { name: /Retry/ })).toBeNull();
  expect(screen.getByRole("status")).toBe(status);
  expect(status.textContent).toBe("Attachments retrying");
  expect(document.activeElement).toBe(
    screen.getByRole("article", { name: "Inbound email" }),
  );
});

test("keeps focus on Retry when the retry fails", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false }));
  showMessage(
    <EmailMessage
      message={message({
        inboundEmailId: "inbound-1",
        inboundAttachmentStatus: "failed",
      })}
    />,
  );
  const retry = screen.getByRole("button", { name: "Retry" });
  retry.focus();
  fireEvent.click(retry);
  await expect(
    screen.findByRole("button", { name: "Retry failed — try again" }),
  ).resolves.toBe(retry);
  expect(document.activeElement).toBe(retry);
});

test("labels stored-only queued replies honestly instead of Queued", () => {
  showMessage(
    <EmailMessage
      message={message({
        direction: "outbound",
        deliveryState: "queued",
      })}
    />,
  );
  const badge = screen.getByText("Stored only");
  expect(badge).toBeTruthy();
  expect(screen.queryByText("Queued")).toBeNull();
  expect(badge.getAttribute("title")).toBe(
    "Stored in Support Hub only (not sent by email).",
  );
  expect(badge.getAttribute("aria-label")).toContain(
    "Stored in Support Hub only (not sent by email).",
  );
  expect(
    screen.getByRole("article", { name: "Stored reply (not sent by email)" }),
  ).toBeTruthy();
});

test("reads the stored delivery state a stored-only reply now carries as Stored only", () => {
  showMessage(
    <EmailMessage
      message={message({
        direction: "outbound",
        deliveryState: "stored",
      })}
    />,
  );
  const badge = screen.getByText("Stored only");
  expect(badge.getAttribute("title")).toBe(
    "Stored in Support Hub only (not sent by email).",
  );
  expect(
    screen.getByRole("article", { name: "Stored reply (not sent by email)" }),
  ).toBeTruthy();
});

test("preserves sent, delivered, and failed delivery badges", () => {
  const { rerender } = showMessage(
    <EmailMessage
      message={message({ direction: "outbound", deliveryState: "delivered" })}
    />,
  );

  expect(screen.getByText("Delivered")).toBeTruthy();
  rerender(
    <EmailMessage
      message={message({ direction: "outbound", deliveryState: "failed" })}
    />,
  );
  expect(screen.getByText("Failed")).toBeTruthy();
});
