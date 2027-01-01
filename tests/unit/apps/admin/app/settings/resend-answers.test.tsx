// @vitest-environment jsdom

import { toast } from "sonner";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import ResendPage from "../../../../../../apps/admin/app/(app)/settings/integrations/resend/page-client";
import { forgetUnconfirmedWrites } from "../../../../../../apps/admin/features/mission-control/use-reread-after-unknown";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { RECEIVING_NOT_SET_UP } from "../../../../../fixtures/receiving-status";

const mocks = {
  fetch: vi.fn<(path: string, init: RequestInit) => Promise<Response>>(),
};

const UNREAD =
  "Email delivery settings couldn’t be read. Reload the page to try again.";

const json = (body: unknown) =>
  Response.json(body, {
    status: 200,
    headers: { "content-type": "application/json" },
  });

const notificationId: unknown = expect.any(Number);
let toastStart = 0;
let queryClient = new QueryClient();

const ResendSettingsPage = () => (
  <QueryClientProvider client={queryClient}>
    <ResendPage />
  </QueryClientProvider>
);

beforeEach(() => {
  queryClient = new QueryClient();
  toastStart = toast.getHistory().length;
  vi.clearAllMocks();
  mocks.fetch.mockReset();

  const request: typeof fetch = async (path, init) => {
    if (path === "/api/email/receiving") {
      return Response.json({ ...RECEIVING_NOT_SET_UP, isOn: false });
    }

    if (
      (path !== "/api/email/connect" && path !== "/api/email/test-send") ||
      init?.cache !== "no-store"
    ) {
      throw new Error("Unexpected email settings request");
    }

    return await mocks.fetch(path, init);
  };

  vi.stubGlobal("fetch", request);
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => false,
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  forgetUnconfirmedWrites();
});

describe("The email delivery screen reads the connection route's answer through the route's schema (review of pull request 2993, the same class)", () => {
  it("says an answer of the wrong shape couldn't be read", async () => {
    mocks.fetch.mockResolvedValueOnce(
      json({ success: true, connected: "yes", sendReady: true }),
    );
    render(<ResendSettingsPage />);
    await expect(screen.findByText(UNREAD)).resolves.toBeTruthy();
  });

  it("says the same of a warning severity this screen does not know", async () => {
    mocks.fetch.mockResolvedValueOnce(
      json({
        success: true,
        connected: false,
        sendReady: false,
        warnings: [
          { code: "dns", message: "Check the records.", severity: "critical" },
        ],
      }),
    );
    render(<ResendSettingsPage />);
    await expect(screen.findByText(UNREAD)).resolves.toBeTruthy();
  });

  it("says the same of a connection read that does not say it succeeded", async () => {
    mocks.fetch.mockResolvedValueOnce(
      json({ success: false, connected: false, sendReady: false }),
    );
    render(<ResendSettingsPage />);
    await expect(screen.findByText(UNREAD)).resolves.toBeTruthy();
  });
});

const UNKNOWN_CONNECT =
  "Resend may have been connected, but its answer couldn’t be read. What is stored is being read again: check it before you try again.";

const UNKNOWN_DISCONNECT =
  "Resend may have been disconnected, but its answer couldn’t be read. What is stored is being read again: check it before you try again.";

const UNKNOWN_TEST_SEND =
  "The test email may have been sent, but its answer couldn’t be read. Check the inbox before you send another.";

const answerOf = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "content-type": "application/json" },
  });

const cutOff = (raw: string, status = 200) =>
  new Response(raw, {
    status,
    headers: { "content-type": "application/json" },
  });

type Answer = () => Promise<Response>;

const throwsAfterSending: Answer = async () => {
  throw new TypeError("Failed to fetch");
};

function heldRead() {
  const { promise, resolve: answer } = Promise.withResolvers<Response>();

  return { promise, answer };
}

function serve(replies: Record<string, Answer[]>) {
  const calls: string[] = [];
  mocks.fetch.mockImplementation((path: string, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${path}`;
    calls.push(key);
    const queue = replies[key] ?? [];
    const next = queue.length > 1 ? queue.shift() : queue[0];

    if (!next) {
      throw new Error(`Unexpected request: ${key}`);
    }

    return next();
  });

  return calls;
}

const READ = "GET /api/email/connect";

function unavailable(element: HTMLElement) {
  return (
    ("disabled" in element && element.disabled === true) ||
    element.getAttribute("aria-disabled") === "true"
  );
}

const disconnectedState = {
  success: true,
  connected: false,
  sendReady: false,
  persisted: true,
  defaultFromEmail: "giving@example.org",
  defaultFromName: "Giving",
  replyToEmail: null,
};

const connectedState = {
  success: true,
  connected: true,
  sendReady: true,
  persisted: true,
  apiKeyHint: "abcd",
  validatedAt: "2026-12-05T00:00:00.000Z",
  defaultFromEmail: "giving@example.org",
  defaultFromName: "Giving",
  replyToEmail: null,
  senderIdentities: [],
  domainAuthentication: [
    { id: 1, domain: "example.org", subdomain: null, valid: true },
  ],
  deliverabilityScore: 100,
  warnings: [],
};

const connectReceipt = {
  success: true,
  sendReady: true,
  connectionId: "tenant-1:resend",
  apiKeyHint: "abcd",
  validatedAt: "2026-12-05T00:00:00.000Z",
  senderIdentities: [],
  domainAuthentication: [
    { id: 1, domain: "example.org", subdomain: null, valid: true },
  ],
  deliverabilityScore: 100,
  warnings: [],
  persisted: true,
};

async function connect() {
  const key = await screen.findByLabelText(/Resend API key/);
  fireEvent.change(key, { target: { value: "re_test_key_abcd" } });
  fireEvent.change(screen.getByLabelText(/From email/), {
    target: { value: "giving@example.org" },
  });
  fireEvent.change(screen.getByLabelText(/From name/), {
    target: { value: "Giving" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Connect Resend" }));
}

async function disconnect() {
  fireEvent.click(await screen.findByRole("button", { name: "Disconnect" }));
  const dialog = await screen.findByRole("alertdialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Disconnect" }));

  return dialog;
}

async function sendTest() {
  fireEvent.click(
    await screen.findByRole("button", { name: "Send test email" }),
  );
  const dialog = await screen.findByRole("dialog");
  fireEvent.change(within(dialog).getByLabelText("Recipient email"), {
    target: { value: "me@example.org" },
  });
  fireEvent.click(within(dialog).getByRole("button", { name: "Send test" }));

  return dialog;
}

describe("an email delivery write whose outcome is unknown is never offered again until what is stored has been read (rule A)", () => {
  const connectUnknown: [string, Answer][] = [
    ["an answer cut off", async () => cutOff('{"success":true,')],
    ["a request that threw after it was sent", throwsAfterSending],
    [
      "a server failure that is not the route's refusal",
      async () => answerOf({ error: "Internal Server Error" }, 500),
    ],
    [
      "a success status whose answer is not the route's receipt",
      async () =>
        answerOf({ success: false, sendReady: false, error: "Not stored." }),
    ],
  ];

  it.each(connectUnknown)(
    "after %s, says Resend may have been connected, reads the connection again at once, and keeps Connect unavailable until that read succeeds",
    async (_, answer) => {
      const reread = heldRead();

      const calls = serve({
        [READ]: [async () => answerOf(disconnectedState), () => reread.promise],
        "POST /api/email/connect": [answer],
      });

      render(<ResendSettingsPage />);
      await connect();

      await waitFor(() =>
        expect(calls.filter((call) => call === READ)).toHaveLength(2),
      );
      expect(
        unavailable(screen.getByRole("button", { name: "Connect Resend" })),
      ).toBe(true);
      expect(toast.getHistory().slice(toastStart)).toContainEqual({
        type: "error",
        title: "Resend may have been connected",
        description: UNKNOWN_CONNECT,
        dismissible: true,
        id: notificationId,
      });
      expect(screen.getByText(UNKNOWN_CONNECT)).toBeTruthy();
      expect(screen.queryAllByText(/failed|Not stored|Internal/i)).toHaveLength(
        0,
      );

      reread.answer(answerOf(disconnectedState));

      await waitFor(() =>
        expect(
          unavailable(screen.getByRole("button", { name: "Connect Resend" })),
        ).toBe(false),
      );
    },
  );

  it("shows the stored connection once the read after an unknown connect succeeds", async () => {
    serve({
      [READ]: [
        async () => answerOf(disconnectedState),
        async () => answerOf(connectedState),
      ],
      "POST /api/email/connect": [async () => cutOff('{"success":')],
    });
    render(<ResendSettingsPage />);
    await connect();

    await expect(screen.findByText("Connection active")).resolves.toBeTruthy();
  });

  it("once the read after an unknown connect shows a stored connection, a test send uses what is stored, never the key and sender typed before (claim 6)", async () => {
    const sending = heldRead();
    serve({
      "POST /api/email/test-send": [() => sending.promise],
      [READ]: [
        async () => answerOf(disconnectedState),
        async () =>
          answerOf({
            ...connectedState,
            defaultFromEmail: "stored@example.org",
            defaultFromName: "Stored sender",
          }),
      ],
      "POST /api/email/connect": [async () => cutOff('{"success":')],
    });
    render(<ResendSettingsPage />);
    await connect();
    await expect(screen.findByText("Connection active")).resolves.toBeTruthy();

    await sendTest();

    const sent = () =>
      mocks.fetch.mock.calls
        .filter(
          ([path, init]) =>
            path === "/api/email/test-send" && init?.method === "POST",
        )
        .map(([, init]) => {
          const body: unknown = JSON.parse(z.string().parse(init.body));

          return body;
        });

    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]).toMatchObject({ toEmail: "me@example.org" });
    expect(sent()[0]).not.toHaveProperty("apiKey");
    expect(sent()[0]).not.toHaveProperty("fromEmail", "giving@example.org");
    expect(sent()[0]).not.toHaveProperty("fromName", "Giving");
  });

  it("keeps Connect unavailable when the read after an unknown connect fails, and never says the connection failed", async () => {
    const calls = serve({
      [READ]: [
        async () => answerOf(disconnectedState),
        async () => answerOf({ error: "Read unavailable" }, 500),
      ],
      "POST /api/email/connect": [async () => cutOff('{"success":')],
    });

    render(<ResendSettingsPage />);
    await connect();

    await waitFor(() =>
      expect(calls.filter((call) => call === READ)).toHaveLength(2),
    );
    await expect(screen.findByText("Read unavailable")).resolves.toBeTruthy();
    expect(
      unavailable(screen.getByRole("button", { name: "Connect Resend" })),
    ).toBe(true);
    expect(screen.queryByText("Connection failed")).toBeNull();
  });

  it("leaves Connect available after a refusal the route sent, even at a 5xx, and says it in the route's words", async () => {
    const calls = serve({
      [READ]: [async () => answerOf(disconnectedState)],
      "POST /api/email/connect": [
        async () =>
          answerOf(
            {
              success: false,
              sendReady: false,
              error: "Resend could not check the key.",
            },
            502,
          ),
      ],
    });

    render(<ResendSettingsPage />);
    await connect();

    await expect(
      screen.findByText("Resend could not check the key."),
    ).resolves.toBeTruthy();
    expect(screen.getByText("Connection failed")).toBeTruthy();
    expect(calls.filter((call) => call === READ)).toHaveLength(1);
    expect(
      unavailable(screen.getByRole("button", { name: "Connect Resend" })),
    ).toBe(false);
  });

  it("gives a refusal whose words are blank the screen's own words", async () => {
    serve({
      [READ]: [async () => answerOf(disconnectedState)],
      "POST /api/email/connect": [
        async () =>
          answerOf({ success: false, sendReady: false, error: "   " }, 400),
      ],
    });
    render(<ResendSettingsPage />);
    await connect();

    await expect(screen.findByText("Failed to connect")).resolves.toBeTruthy();
  });

  it("never says connected after a refusal status whose body says success", async () => {
    serve({
      [READ]: [async () => answerOf(disconnectedState)],
      "POST /api/email/connect": [async () => answerOf(connectReceipt, 400)],
    });
    render(<ResendSettingsPage />);
    await connect();

    await expect(screen.findByText("Failed to connect")).resolves.toBeTruthy();
    expect(toast.getHistory().slice(toastStart)).not.toContainEqual(
      expect.objectContaining({ type: "success" }),
    );
    expect(screen.queryByText("Connection active")).toBeNull();
  });

  const disconnectUnknown: [string, Answer][] = [
    ["an answer cut off", async () => cutOff('{"success":true,')],
    ["a request that threw after it was sent", throwsAfterSending],
    [
      "a server failure",
      async () => answerOf({ error: "Internal Server Error" }, 500),
    ],
    [
      "an answer that says the account is still connected",
      async () =>
        answerOf({
          success: true,
          connected: true,
          sendReady: true,
          persisted: true,
        }),
    ],
  ];

  it.each(disconnectUnknown)(
    "after %s, says Resend may have been disconnected, reads the connection again at once, and keeps Disconnect unavailable until that read succeeds",
    async (_, answer) => {
      const reread = heldRead();

      const calls = serve({
        [READ]: [async () => answerOf(connectedState), () => reread.promise],
        "DELETE /api/email/connect": [answer],
      });

      render(<ResendSettingsPage />);
      const dialog = await disconnect();

      await waitFor(() =>
        expect(calls.filter((call) => call === READ)).toHaveLength(2),
      );
      expect(
        unavailable(within(dialog).getByRole("button", { name: "Disconnect" })),
      ).toBe(true);
      expect(within(dialog).getByRole("alert").textContent).toBe(
        UNKNOWN_DISCONNECT,
      );
      expect(toast.getHistory().slice(toastStart)).toContainEqual({
        type: "error",
        title: "Resend may have been disconnected",
        description: UNKNOWN_DISCONNECT,
        dismissible: true,
        id: notificationId,
      });
      expect(toast.getHistory().slice(toastStart)).not.toContainEqual(
        expect.objectContaining({ type: "info" }),
      );

      reread.answer(answerOf(disconnectedState));

      await expect(
        screen.findByRole("button", { name: "Connect Resend" }),
      ).resolves.toBeTruthy();
    },
  );

  it("leaves Disconnect available after a refusal the route sent", async () => {
    const calls = serve({
      [READ]: [async () => answerOf(connectedState)],
      "DELETE /api/email/connect": [
        async () =>
          answerOf({ error: "Only an administrator can disconnect." }, 403),
      ],
    });

    render(<ResendSettingsPage />);
    const dialog = await disconnect();

    await waitFor(() =>
      expect(within(dialog).getByRole("alert").textContent).toBe(
        "Only an administrator can disconnect.",
      ),
    );
    expect(
      unavailable(within(dialog).getByRole("button", { name: "Disconnect" })),
    ).toBe(false);
    expect(calls.filter((call) => call === READ)).toHaveLength(1);
  });

  const testSendUnknown: [string, Answer][] = [
    ["an answer cut off", async () => cutOff('{"success":true,')],
    ["a request that threw after it was sent", throwsAfterSending],
    [
      "the route's own answer that the provider did not answer",
      async () =>
        answerOf(
          {
            success: false,
            error:
              "The mail provider did not answer. The test email may still arrive; if it does not, send another test.",
            code: "provider_unanswered",
            auditLogged: true,
          },
          502,
        ),
    ],
    [
      "a server failure that is not the route's refusal",
      async () => cutOff("<html>Bad gateway</html>", 502),
    ],
  ];

  it.each(testSendUnknown)(
    "after %s, says the test email may have been sent and keeps Send test unavailable",
    async (_, answer) => {
      serve({
        [READ]: [async () => answerOf(connectedState)],
        "POST /api/email/test-send": [answer],
      });
      render(<ResendSettingsPage />);
      const dialog = await sendTest();

      await expect(
        within(dialog).findByText("The test email may have been sent"),
      ).resolves.toBeTruthy();
      expect(within(dialog).getByText(UNKNOWN_TEST_SEND)).toBeTruthy();
      expect(within(dialog).queryByText("Failed to Send")).toBeNull();
      expect(
        unavailable(within(dialog).getByRole("button", { name: "Send test" })),
      ).toBe(true);
      expect(toast.getHistory().slice(toastStart)).not.toContainEqual(
        expect.objectContaining({ type: "success" }),
      );
    },
  );

  it("leaves Send test available after a refusal the route sent, even at a 5xx", async () => {
    serve({
      [READ]: [async () => answerOf(connectedState)],
      "POST /api/email/test-send": [
        async () =>
          answerOf(
            {
              success: false,
              error:
                "Test emails cannot be sent here because their delivery record cannot be kept.",
              code: "delivery_records_unavailable",
              auditLogged: false,
            },
            503,
          ),
      ],
    });
    render(<ResendSettingsPage />);
    const dialog = await sendTest();

    await expect(
      within(dialog).findByText(
        "Test emails cannot be sent here because their delivery record cannot be kept.",
      ),
    ).resolves.toBeTruthy();
    expect(within(dialog).getByText("Failed to Send")).toBeTruthy();
    expect(
      unavailable(within(dialog).getByRole("button", { name: "Send test" })),
    ).toBe(false);
  });

  it("gives a test-send refusal whose words are blank the screen's own words", async () => {
    serve({
      [READ]: [async () => answerOf(connectedState)],
      "POST /api/email/test-send": [
        async () =>
          answerOf(
            {
              success: false,
              error: "  ",
              code: "consent_withdrawn",
              auditLogged: true,
            },
            422,
          ),
      ],
    });
    render(<ResendSettingsPage />);
    const dialog = await sendTest();

    await expect(
      within(dialog).findByText("Failed to send test email"),
    ).resolves.toBeTruthy();
  });

  it("never says sent after a refusal status whose body says success", async () => {
    serve({
      [READ]: [async () => answerOf(connectedState)],
      "POST /api/email/test-send": [
        async () =>
          answerOf({ success: true, messageId: "m-1", auditLogged: true }, 400),
      ],
    });
    render(<ResendSettingsPage />);
    const dialog = await sendTest();

    await expect(
      within(dialog).findByText("Failed to send test email"),
    ).resolves.toBeTruthy();
    expect(toast.getHistory().slice(toastStart)).not.toContainEqual(
      expect.objectContaining({ type: "success" }),
    );
  });

  it("after an unknown test send, opening the dialog again still says the first may arrive, and sends again only when the person chooses to (note 7)", async () => {
    const calls = serve({
      [READ]: [async () => answerOf(connectedState)],
      "POST /api/email/test-send": [
        async () => cutOff('{"success":true,'),
        async () =>
          answerOf({ success: true, messageId: "m-2", auditLogged: true }),
      ],
    });

    render(<ResendSettingsPage />);
    const dialog = await sendTest();
    await within(dialog).findByText("The test email may have been sent");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    fireEvent.click(screen.getByRole("button", { name: "Send test email" }));
    const again = await screen.findByRole("dialog");

    expect(
      within(again).getByText("The test email may have been sent"),
    ).toBeTruthy();
    expect(within(again).getByText(UNKNOWN_TEST_SEND)).toBeTruthy();
    expect(
      unavailable(within(again).getByRole("button", { name: "Send test" })),
    ).toBe(true);

    fireEvent.click(
      within(again).getByRole("button", { name: "Send another anyway" }),
    );
    fireEvent.change(within(again).getByLabelText("Recipient email"), {
      target: { value: "me@example.org" },
    });
    fireEvent.click(within(again).getByRole("button", { name: "Send test" }));

    await waitFor(() =>
      expect(
        calls.filter((call) => call === "POST /api/email/test-send"),
      ).toHaveLength(2),
    );
  });

  it("after an unknown test send, leaving the screen and coming back still says the first may arrive (item 27)", async () => {
    const calls = serve({
      [READ]: [async () => answerOf(connectedState)],
      "POST /api/email/test-send": [async () => cutOff('{"success":true,')],
    });

    const first = render(<ResendSettingsPage />);
    const dialog = await sendTest();
    await within(dialog).findByText("The test email may have been sent");
    first.unmount();

    render(<ResendSettingsPage />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Send test email" }),
    );
    const again = await screen.findByRole("dialog");

    expect(
      within(again).getByText("The test email may have been sent"),
    ).toBeTruthy();
    expect(within(again).getByText(UNKNOWN_TEST_SEND)).toBeTruthy();
    expect(
      unavailable(within(again).getByRole("button", { name: "Send test" })),
    ).toBe(true);
    expect(
      calls.filter((call) => call === "POST /api/email/test-send"),
    ).toHaveLength(1);
  });

  it("never says the connection is active, nor offers a test send, while a disconnect is unconfirmed (note 6)", async () => {
    const reread = heldRead();
    serve({
      [READ]: [async () => answerOf(connectedState), () => reread.promise],
      "DELETE /api/email/connect": [async () => cutOff('{"success":true,')],
    });
    render(<ResendSettingsPage />);
    const dialog = await disconnect();
    await within(dialog).findByRole("alert");

    expect(screen.queryByText("Connection active")).toBeNull();
    expect(screen.getByText("Connection not confirmed")).toBeTruthy();
    expect(
      unavailable(
        screen.getByRole("button", { name: "Send test email", hidden: true }),
      ),
    ).toBe(true);

    reread.answer(answerOf(connectedState));

    await expect(screen.findByText("Connection active")).resolves.toBeTruthy();
    await waitFor(() =>
      expect(
        unavailable(
          screen.getByRole("button", { name: "Send test email", hidden: true }),
        ),
      ).toBe(false),
    );
  });

  it("offers to read the connection again when the read after an unknown disconnect fails (note 18)", async () => {
    const calls = serve({
      [READ]: [
        async () => answerOf(connectedState),
        async () => answerOf({ error: "Read unavailable" }, 500),
        async () => answerOf(disconnectedState),
      ],
      "DELETE /api/email/connect": [async () => cutOff('{"success":true,')],
    });

    render(<ResendSettingsPage />);
    const dialog = await disconnect();
    await waitFor(() =>
      expect(calls.filter((call) => call === READ)).toHaveLength(2),
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

    await expect(screen.findByText(UNKNOWN_DISCONNECT)).resolves.toBeTruthy();
    fireEvent.click(
      await screen.findByRole("button", { name: "Reload Resend status" }),
    );

    await expect(
      screen.findByRole("button", { name: "Connect Resend" }),
    ).resolves.toBeTruthy();
    expect(calls.filter((call) => call === READ)).toHaveLength(3);
  });

  it("keeps a disconnect unconfirmed when a read that succeeds arrives after a newer one that failed, since the screen shows the newer", async () => {
    const older = heldRead();

    const calls = serve({
      [READ]: [
        async () => answerOf(connectedState),
        async () => answerOf({ error: "Read unavailable" }, 500),
        () => older.promise,
        async () => answerOf({ error: "Still unavailable" }, 500),
      ],
      "DELETE /api/email/connect": [async () => cutOff('{"success":true,')],
    });

    render(<ResendSettingsPage />);
    const dialog = await disconnect();
    await waitFor(() =>
      expect(calls.filter((call) => call === READ)).toHaveLength(2),
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Reload Resend status" }),
    );
    await waitFor(() =>
      expect(calls.filter((call) => call === READ)).toHaveLength(3),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Reload Resend status" }),
    );
    await expect(screen.findByText("Still unavailable")).resolves.toBeTruthy();

    await act(async () => {
      older.answer(answerOf(disconnectedState));
      await new Promise((resolve) => {
        setTimeout(resolve, 20);
      });
    });

    expect(screen.getByText(UNKNOWN_DISCONNECT)).toBeTruthy();
    expect(screen.getByText("Still unavailable")).toBeTruthy();
  });

  it("a remount during a hold releases it by whichever read the screen applied: the mount's own read, applied before the hold's, is enough (section 8, note 4)", async () => {
    const holdsRead = heldRead();
    serve({
      [READ]: [
        async () => answerOf(disconnectedState),
        async () => answerOf({ error: "Read unavailable" }, 500),
        () => holdsRead.promise,
        async () => answerOf(disconnectedState),
      ],
      "POST /api/email/connect": [async () => cutOff('{"success":')],
    });
    const first = render(<ResendSettingsPage />);
    await connect();
    await expect(screen.findByText("Read unavailable")).resolves.toBeTruthy();
    first.unmount();

    render(<ResendSettingsPage />);
    await expect(
      screen.findByRole("button", { name: "Connect Resend" }),
    ).resolves.toBeTruthy();
    await act(async () => {
      holdsRead.answer(answerOf(disconnectedState));
      await new Promise((resolve) => {
        setTimeout(resolve, 20);
      });
    });

    expect(screen.queryByText(UNKNOWN_CONNECT)).toBeNull();
    expect(
      unavailable(screen.getByRole("button", { name: "Connect Resend" })),
    ).toBe(false);
  });
});

describe("a warning code is looked up by the screen's own keys only (item 14)", () => {
  it("names a warning whose code is an inherited key as a general notice", async () => {
    mocks.fetch.mockResolvedValueOnce(
      json({
        ...connectedState,
        warnings: [
          {
            code: "constructor",
            message: "Check the sending setup.",
            severity: "info",
          },
        ],
      }),
    );
    render(<ResendSettingsPage />);

    await expect(
      screen.findByText("Delivery setup notice"),
    ).resolves.toBeTruthy();
    expect(screen.getByText("Check the sending setup.")).toBeTruthy();
  });
});
