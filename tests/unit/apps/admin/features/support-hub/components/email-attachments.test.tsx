// @vitest-environment jsdom
import { markRouteRefusal } from "@asym/database/request-scope-headers";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { ConversationTimeline } from "../../../../../../../apps/admin/features/support-hub/components/detail/ConversationTimeline";
import { EmailMessage } from "../../../../../../../apps/admin/features/support-hub/components/detail/timeline/EmailMessage";
import { SupportNowProvider } from "../../../../../../../apps/admin/features/support-hub/lib/now";
import { supportHubQueryKeys } from "../../../../../../../apps/admin/features/support-hub/lib/query-keys";
import type { SupportMessage } from "../../../../../../../apps/admin/features/support-hub/types";
import { pendingSupportResponse, supportQueries } from "../support-fixture";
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

test.each([
  [1, "1 attachment found"],
  [3, "3 attachments found"],
  [null, "Attachments found"],
])(
  "says that a received message has no text and how many files came: %s",
  (inboundAttachmentCount, found) => {
    render(
      <EmailMessage
        message={message({
          body: { json: null, html: "<div>&nbsp;<br></div>", text: " " },
          inboundEmailId: "inbound-1",
          inboundAttachmentStatus: "available",
          inboundAttachmentCount,
        })}
      />,
      { wrapper: supportQueries().staffWrapper },
    );

    expect(screen.getByText("This message has no text.")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe(found);
  },
);

test.each([
  [
    "words only in its HTML",
    { body: { json: null, html: "<p>See the photo</p>", text: "" } },
  ],
  [
    "words only in its plain text",
    { body: { json: null, html: "<p></p>", text: "See the photo" } },
  ],
  ["been written here", { direction: "outbound" as const }],
])("does not say so of a message that has %s", (_case, overrides) => {
  showMessage(<EmailMessage message={message(overrides)} />);

  expect(screen.queryByText("This message has no text.")).toBeNull();
});

function threadWith(status: SupportMessage["inboundAttachmentStatus"]) {
  return Response.json({
    messages: [
      message({ inboundEmailId: "inbound-1", inboundAttachmentStatus: status }),
    ],
  });
}

function showThread(...answers: (Response | Promise<Response> | Error)[]) {
  const { fetchSupport, staffWrapper, client } = supportQueries();

  for (const answer of answers) {
    if (answer instanceof Error) {
      fetchSupport.mockRejectedValueOnce(answer);
    } else if (answer instanceof Response) {
      fetchSupport.mockResolvedValueOnce(answer);
    } else {
      fetchSupport.mockReturnValueOnce(answer);
    }
  }

  render(<ConversationTimeline conversationId="conversation-1" />, {
    wrapper: staffWrapper,
  });

  return { fetchSupport, client };
}

function dispatched() {
  return Response.json({ status: "retry_dispatched", dispatch: "dispatched" });
}

const messagesPath = "/api/admin/support/conversations/conversation-1/messages";

function checkStatus() {
  fireEvent.click(
    screen.getByRole("button", { name: "Check attachment status" }),
  );
}

test("rereads the conversation and restores Retry when the worker failed again before the POST returned", async () => {
  const { fetchSupport } = showThread(
    threadWith("failed"),
    dispatched(),
    threadWith("failed"),
  );

  fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
  await waitFor(() =>
    expect(fetchSupport).toHaveBeenNthCalledWith(
      3,
      messagesPath,
      expect.anything(),
    ),
  );
  await expect(
    screen.findByRole("button", { name: "Retry" }),
  ).resolves.toBeTruthy();
  expect(screen.getByRole("status").textContent).toBe(
    "Attachments unavailable",
  );
});

test("checks a requested retry without dispatching again and offers Retry after a later failure", async () => {
  const { fetchSupport } = showThread(
    threadWith("retrying"),
    threadWith("failed"),
  );

  await screen.findByText("Attachment retry requested");
  checkStatus();
  await expect(
    screen.findByRole("button", { name: "Retry" }),
  ).resolves.toBeTruthy();
  expect(fetchSupport.mock.calls.map(([path]) => path)).toEqual([
    messagesPath,
    messagesPath,
  ]);
});

test.each(["failed", "retrying"] as const)(
  "shows operator guidance for a parked handoff when the row still says %s",
  async (status) => {
    const { fetchSupport } = showThread(
      threadWith("failed"),
      markRouteRefusal(
        Response.json(
          {
            status: "dead_letter",
            dispatch: "dead_letter",
            error: "Operator intervention required.",
          },
          { status: 409 },
        ),
      ),
      threadWith(status),
      threadWith(status),
      threadWith("none"),
    );

    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
    await screen.findByText("Attachment retry needs operator attention");
    expect(screen.queryByRole("button", { name: /Retry/ })).toBeNull();
    checkStatus();
    await waitFor(() => expect(fetchSupport).toHaveBeenCalledTimes(4));
    await screen.findByText("Attachment retry needs operator attention");
    checkStatus();
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
    expect(
      fetchSupport.mock.calls.filter(([, init]) => init.method === "POST"),
    ).toHaveLength(1);
  },
);

test.each(["accepted", "unknown"])(
  "checks again without another POST when the messages read fails after an %s handoff",
  async (outcome) => {
    const { fetchSupport } = showThread(
      threadWith("failed"),
      outcome === "accepted" ? dispatched() : new TypeError("Connection lost"),
      new Response(null, { status: 503 }),
      threadWith("retrying"),
    );

    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
    await screen.findByText("Couldn’t check attachment status");
    expect(screen.queryByRole("button", { name: /Retry/ })).toBeNull();
    checkStatus();
    await screen.findByText("Attachment retry requested");
    expect(
      fetchSupport.mock.calls.filter(([, init]) => init.method === "POST"),
    ).toHaveLength(1);
  },
);

test("a fresh read replaces the warning when an earlier retry could not be confirmed", async () => {
  const { client } = showThread(
    threadWith("failed"),
    Response.json({ status: "active_retry_in_progress", dispatch: null }),
    new Response(null, { status: 503 }),
    threadWith("retrying"),
  );

  fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
  await screen.findByText("Couldn’t check attachment status");
  await act(() =>
    client.invalidateQueries({
      queryKey: supportHubQueryKeys.messages("conversation-1"),
    }),
  );
  await expect(
    screen.findByText("Attachment retry requested"),
  ).resolves.toBeTruthy();
});

test("shows an already successful listing on not_needed without offering any file link", async () => {
  showThread(
    threadWith("failed"),
    Response.json({ status: "not_needed", dispatch: null }),
    threadWith("available"),
  );

  fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
  await screen.findByText("Attachments found");
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.queryByRole("link")).toBeNull();
});

test("preserves tenant-server recovery for failed inbound attachments", async () => {
  const { fetchSupport } = showThread(
    threadWith("failed"),
    dispatched(),
    threadWith("retrying"),
  );

  const retry = await screen.findByRole("button", { name: "Retry" });
  expect(screen.getByText("Attachments unavailable")).toBeTruthy();
  fireEvent.click(retry);
  await screen.findByText("Attachment retry requested");
  expect(fetchSupport).toHaveBeenCalledWith(
    "/api/admin/support-hub/inbound/retry",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({
        inboundEmailRowId: "inbound-1",
        kind: "attachments",
      }),
    }),
  );
});

test("announces the retry and moves focus to the message when Retry goes away", async () => {
  const post = pendingSupportResponse();
  showThread(threadWith("failed"), post.promise, threadWith("retrying"));
  const status = await screen.findByRole("status");
  expect(status.textContent).toBe("Attachments unavailable");
  // The badge itself is the live region, so no wrapper line box resizes the row.
  expect(status.getAttribute("data-slot")).toBe("badge");
  const retry = screen.getByRole("button", { name: "Retry" });
  retry.focus();
  fireEvent.click(retry);
  expect(document.activeElement).toBe(retry);
  await act(async () =>
    post.resolve(
      Response.json({
        status: "retry_dispatched",
        dispatch: "queued_for_recovery",
      }),
    ),
  );

  await screen.findByText("Attachment retry requested");
  expect(screen.queryByRole("button", { name: /Retry/ })).toBeNull();
  expect(screen.getByRole("status")).toBe(status);
  expect(status.textContent).toBe("Attachment retry requested");
  expect(document.activeElement).toBe(
    screen.getByRole("article", { name: "Inbound email" }),
  );
});

test("keeps focus on Retry when the retry fails", async () => {
  showThread(
    threadWith("failed"),
    markRouteRefusal(
      Response.json({ error: "Invalid retry request." }, { status: 400 }),
    ),
  );

  const retry = await screen.findByRole("button", { name: "Retry" });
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

test.each([
  ["queued", "Queued", "waiting to be sent"],
  ["sending", "Not confirmed yet", "may already have left"],
  ["delayed", "Delayed", "still being tried"],
  ["not_sent", "Not sent", "never left"],
  ["unknown", "Not known", "may have left"],
  ["suppressed", "Blocked", "is blocked"],
] as const)(
  "says what became of a reply by email that is %s",
  (deliveryState, label, meaning) => {
    showMessage(
      <EmailMessage
        message={message({
          direction: "outbound",
          deliveryState,
          outboundSendLogId: "mail-1",
        })}
      />,
    );

    const badge = screen.getByText(label);
    expect(badge.getAttribute("title")).toContain(meaning);
    expect(badge.getAttribute("aria-label")).toContain(label);
    expect(screen.queryByText("Stored only")).toBeNull();
    expect(
      screen.queryByRole("article", {
        name: "Stored reply (not sent by email)",
      }),
    ).toBeNull();
  },
);
