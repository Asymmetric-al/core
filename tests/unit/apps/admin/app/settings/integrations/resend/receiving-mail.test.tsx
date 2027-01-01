// @vitest-environment jsdom

import { RECEIVING_EVENTS } from "@asym/api/email/receiving/answers";
import type { ReceivingStatus } from "@asym/api/email/receiving/answers";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import ResendSettingsPage from "../../../../../../../../apps/admin/app/(app)/settings/integrations/resend/page-client";
import type { RouteBody } from "../../../../../../../../apps/admin/features/mission-control/route-answer";
import { forgetUnconfirmedWrites } from "../../../../../../../../apps/admin/features/mission-control/use-reread-after-unknown";
import { isString } from "../../../../../../../../apps/admin/lib/value-guards";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { Toaster } from "../../../../../../../../packages/ui/components/shadcn/sonner";
import { RECEIVING_NOT_SET_UP } from "../../../../../../../fixtures/receiving-status";

const KEY = "re_receiving_key_wxyz";

const ADDRESS =
  "https://admin.example.test/api/email/webhooks/resend/connection?id=00000000-0000-4000-8000-000000000001";

const CHECKED_AT = "2026-12-30T09:00:00.000Z";
const FRESH_PROOF = "Confirm your password to continue.";

const RECORD = {
  type: "MX",
  name: "help.example.org",
  value: "inbound.example.test",
  priority: 10,
  status: "pending",
};

type Domains = NonNullable<ReceivingStatus["domains"]>;

type Domain = Domains["items"][number];

const domain = (changes: Partial<Domain>): Domain => ({
  name: "help.example.org",
  state: "ready",
  checkedAt: CHECKED_AT,
  isOnSharedPath: false,
  records: [RECORD],
  ...changes,
});

const domains = (...items: Domain[]): Domains => ({
  checkedAt: CHECKED_AT,
  isComplete: true,
  items,
});

const PROVED: ReceivingStatus = {
  ...RECEIVING_NOT_SET_UP,
  revision: 3,
  reason: "no_signed_address",
  keyHint: "wxyz",
  account: { outcome: "same", checkedAt: CHECKED_AT },
  signedAddress: ADDRESS,
  address: { outcome: "missing", checkedAt: CHECKED_AT, missingEvents: [] },
  domains: domains(),
};

const READY: ReceivingStatus = {
  ...PROVED,
  revision: 5,
  state: "ready",
  reason: null,
  address: { outcome: "ready", checkedAt: CHECKED_AT, missingEvents: [] },
  domains: domains(domain({})),
  movedDomains: ["help.example.org"],
  lastMessageAt: CHECKED_AT,
};

const PAUSED: ReceivingStatus = {
  ...READY,
  revision: 6,
  state: "paused",
  reason: "paused",
  pausedReason: "administrator",
};

const STOPPED: ReceivingStatus = {
  ...PAUSED,
  pausedReason: "compromised",
  keyHint: null,
  account: null,
};

const CONNECTED = {
  success: true,
  connected: true,
  sendReady: true,
  persisted: true,
  apiKeyHint: "abcd",
  validatedAt: CHECKED_AT,
  defaultFromEmail: "giving@help.example.org",
  defaultFromName: "Giving",
  replyToEmail: null,
  inboundProof: {
    status: "proved",
    domain: "help.example.org",
    provedAt: CHECKED_AT,
  },
  senderIdentities: [],
  domainAuthentication: [],
  deliverabilityScore: 100,
  warnings: [],
};

type Reply = () => Response | Promise<Response>;

const answer =
  (body: RouteBody, status = 200): Reply =>
  () =>
    Response.json(body, { status });

const lost: Reply = () => {
  throw new TypeError("Failed to fetch");
};

const askForPassword: Reply = () =>
  Response.json(
    { error: FRESH_PROOF, code: "FRESH_PROOF_REQUIRED" },
    { status: 403, headers: { "x-asym-fresh-proof": "required" } },
  );

const replies = new Map<string, Reply[]>();
const calls: { request: string; body: unknown }[] = [];
const copied = vi.fn<(text: string) => Promise<void>>();

function serve(request: string, ...queue: Reply[]) {
  replies.set(request, queue);
}

const serveStatus = (...statuses: ReceivingStatus[]) =>
  serve("GET /api/email/receiving", ...statuses.map((each) => answer(each)));

const sent = (request: string) =>
  calls.flatMap((call) => (call.request === request ? [call.body] : []));

async function openPage() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ResendSettingsPage />
      <Toaster />
    </QueryClientProvider>,
  );

  return await screen.findByRole("heading", {
    level: 2,
    name: "Receiving mail",
  });
}

const receivingCard = (heading: HTMLElement) => {
  const card = heading.closest<HTMLElement>('[data-slot="card"]');

  if (card === null) {
    throw new Error("The heading stands in no card");
  }

  return within(card);
};

const keyField = () =>
  screen.queryByLabelText("Receiving key", { selector: "input" });

const press = (name: string | RegExp) =>
  fireEvent.click(screen.getByRole("button", { name }));

async function saveKey(key: string) {
  fireEvent.change(await screen.findByLabelText("Receiving key"), {
    target: { value: key },
  });
  press("Save and check");
}

beforeEach(() => {
  replies.clear();
  calls.length = 0;
  copied.mockReset();
  copied.mockResolvedValue();
  serve("GET /api/email/connect", answer(CONNECTED));

  const request: typeof fetch = async (path, init) => {
    const target = path instanceof Request ? path.url : path.toString();
    const name = `${init?.method ?? "GET"} ${target}`;
    const queue = replies.get(name) ?? [];
    const reply = queue.length > 1 ? queue.shift() : queue[0];

    const body: unknown = isString(init?.body) ? JSON.parse(init.body) : null;

    calls.push({ request: name, body });

    if (!reply) {
      throw new Error(`Unexpected request: ${name}`);
    }

    return await reply();
  };

  vi.stubGlobal("fetch", request);

  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));

  vi.stubGlobal("navigator", {
    onLine: true,
    clipboard: { writeText: copied },
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  forgetUnconfirmedWrites();
});

describe("Receiving mail while it is switched off", () => {
  it("says that it isn't available and offers nothing to fill in", async () => {
    serveStatus({ ...RECEIVING_NOT_SET_UP, isOn: false });
    await openPage();

    await expect(
      screen.findByText("Not available here yet"),
    ).resolves.toBeTruthy();
    expect(keyField()).toBeNull();
    expect(screen.queryByRole("button", { name: "Check again" })).toBeNull();
  });

  it("still lets an administrator pause, stop and remove what is there", async () => {
    serveStatus({ ...READY, isOn: false });
    await openPage();

    await expect(
      screen.findByText("Receiving is switched off in this installation"),
    ).resolves.toBeTruthy();
    expect(screen.getByRole("button", { name: "Pause" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Stop key now" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Remove receiving" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Check again" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Replace key" })).toBeNull();
  });
});

describe("The receiving key", () => {
  it("is saved for the state on the screen, checked at once, and gone from the page", async () => {
    serveStatus(RECEIVING_NOT_SET_UP, PROVED);
    serve(
      "POST /api/email/receiving/key",
      answer({ outcome: "saved", revision: 1 }),
    );
    serve("POST /api/email/receiving/check", answer({ outcome: "checked" }));
    await openPage();
    await saveKey(` ${KEY} `);

    await expect(
      screen.findByText("Add your address at Resend"),
    ).resolves.toBeTruthy();
    expect(sent("POST /api/email/receiving/key")).toEqual([
      { revision: 0, key: KEY },
    ]);
    expect(sent("POST /api/email/receiving/check")).toHaveLength(1);
    expect(keyField()).toBeNull();
    expect(document.body.innerHTML).not.toContain(KEY);
    expect(screen.getByText("********wxyz")).toBeTruthy();
  });

  it("is hidden while it is typed", async () => {
    serveStatus(RECEIVING_NOT_SET_UP);
    await openPage();
    const field = await screen.findByLabelText("Receiving key");
    expect(field.getAttribute("type")).toBe("password");
    press("Show receiving key");
    expect(field.getAttribute("type")).toBe("text");
  });

  it("isn't sent when it can't be a whole key", async () => {
    serveStatus(RECEIVING_NOT_SET_UP);
    const card = receivingCard(await openPage());
    await saveKey("re_x");

    const field = screen.getByLabelText("Receiving key");
    const error = await card.findByRole("alert");
    expect(error.textContent).toBe(
      "Enter the whole key. Resend API keys start with re_.",
    );
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(field.getAttribute("aria-describedby")?.split(" ")).toContain(
      error.id,
    );
    expect(sent("POST /api/email/receiving/key")).toEqual([]);
  });

  it("stays in the field with the reason when it wasn't saved", async () => {
    serveStatus(RECEIVING_NOT_SET_UP);
    serve("POST /api/email/receiving/key", answer({ outcome: "same_key" }));
    const card = receivingCard(await openPage());
    await saveKey(KEY);

    await expect(card.findByRole("alert")).resolves.toHaveProperty(
      "textContent",
      "This is your sending key. Create a second key at Resend with Full access.",
    );
    expect(screen.getByLabelText("Receiving key")).toHaveProperty("value", KEY);
    expect(sent("POST /api/email/receiving/check")).toEqual([]);
  });

  it("can be saved after the password was asked for", async () => {
    serveStatus(RECEIVING_NOT_SET_UP, RECEIVING_NOT_SET_UP, PROVED);
    serve(
      "POST /api/email/receiving/key",
      askForPassword,
      answer({ outcome: "saved", revision: 1 }),
    );
    serve("POST /api/email/receiving/check", answer({ outcome: "checked" }));
    await openPage();
    await saveKey(KEY);
    await expect(screen.findByText(FRESH_PROOF)).resolves.toBeTruthy();
    press("Save and check");

    await expect(
      screen.findByText("Add your address at Resend"),
    ).resolves.toBeTruthy();
    expect(sent("POST /api/email/receiving/key")).toHaveLength(2);
  });

  it.each([
    ["key_refused", "Resend refused this key", "Replace key"],
    [
      "other_account",
      "This key belongs to another Resend account",
      "Replace key",
    ],
    ["unavailable", "Resend gave no clear answer", "Check again"],
  ] as const)(
    "says why a new one isn't used yet, and what comes next: %s",
    async (outcome, title, next) => {
      serveStatus({
        ...READY,
        waitingKeyHint: "efgh",
        account: { outcome, checkedAt: CHECKED_AT },
      });
      const card = receivingCard(await openPage());

      await expect(card.findByText(title)).resolves.toBeTruthy();
      expect(
        card.getByText(/about the new key that ends in efgh/),
      ).toBeTruthy();
      expect(card.getAllByText("Receiving")).toHaveLength(2);

      const highlighted = card
        .getAllByRole("button")
        .filter((button) => button.dataset.variant === "default");

      expect(highlighted.map((button) => button.textContent)).toEqual([next]);
    },
  );

  it("asks for a check when a new one was saved but not checked", async () => {
    serveStatus({ ...READY, waitingKeyHint: "efgh", account: null });
    const card = receivingCard(await openPage());

    await expect(card.findByText("Check this key")).resolves.toBeTruthy();
    expect(card.getByText(/about the new key that ends in efgh/)).toBeTruthy();
  });

  it("goes on while a new one waits, and the new one can be dropped", async () => {
    serveStatus({ ...READY, waitingKeyHint: "efgh" }, READY);
    serve("POST /api/email/receiving/change", answer({ outcome: "done" }));
    await openPage();
    await expect(screen.findByText("********efgh")).resolves.toBeTruthy();
    expect(screen.getByText("********wxyz")).toBeTruthy();
    press("Drop new key");

    await waitFor(() => expect(screen.queryByText("********efgh")).toBeNull());
    expect(sent("POST /api/email/receiving/change")).toEqual([
      { revision: 5, change: "cancel_key" },
    ]);
  });
});

describe("What a check found", () => {
  it.each([
    ["same_key", "This is your sending key"],
    ["other_account", "This key belongs to another Resend account"],
    [
      "account_in_use",
      "Another organization already receives with this Resend account",
    ],
    ["key_sends_only", "This key can only send"],
    ["key_refused", "Resend refused this key"],
    ["no_recent_message", "Send a test email first"],
    ["too_early", "Check again in a minute"],
    ["unavailable", "Resend gave no clear answer"],
  ] as const)("%s reads “%s”", async (outcome, title) => {
    serveStatus({
      ...PROVED,
      reason: "key_unproved",
      account: { outcome, checkedAt: CHECKED_AT },
      signedAddress: null,
      address: null,
      domains: null,
    });
    await openPage();

    await expect(screen.findByText(title)).resolves.toBeTruthy();
    expect(screen.getByText("Setup not finished")).toBeTruthy();
  });

  it("asks for another check once a test email has left", async () => {
    serveStatus({
      ...PROVED,
      reason: "key_unproved",
      hasRecentMessage: true,
      account: { outcome: "no_recent_message", checkedAt: CHECKED_AT },
    });
    await openPage();

    await expect(
      screen.findByText("Your test email is on its way"),
    ).resolves.toBeTruthy();
  });

  it.each([
    ["missing", "Add your address at Resend"],
    ["several", "Your address is registered more than once"],
    ["disabled", "The webhook is switched off at Resend"],
    ["secret_stopped", "Change the signing secret at Resend"],
  ] as const)("the address is %s: “%s”", async (outcome, title) => {
    serveStatus({
      ...PROVED,
      address: { outcome, checkedAt: CHECKED_AT, missingEvents: [] },
    });
    await openPage();

    await expect(screen.findByText(title)).resolves.toBeTruthy();
  });

  it("says when this version of Asym can't receive yet, without an address", async () => {
    serveStatus({
      ...PROVED,
      reason: "source_unqualified",
      signedAddress: null,
      address: null,
    });
    await openPage();

    await expect(
      screen.findByText("Your key is confirmed"),
    ).resolves.toBeTruthy();
    expect(
      screen.queryByRole("heading", { name: "Address for Resend" }),
    ).toBeNull();
  });

  it("says when this installation has no public address", async () => {
    serveStatus({ ...PROVED, signedAddress: null, address: null });
    await openPage();

    await expect(
      screen.findByText("This installation has no public address"),
    ).resolves.toBeTruthy();
  });

  it("shows why a check didn't run, and reads the state again", async () => {
    serveStatus(PROVED);
    serve("POST /api/email/receiving/check", answer({ outcome: "wait" }));
    await openPage();
    fireEvent.click(await screen.findByRole("button", { name: "Check again" }));

    await expect(
      screen.findByText(
        "The last check was a moment ago. Try again in ten seconds.",
      ),
    ).resolves.toBeTruthy();
    expect(sent("GET /api/email/receiving")).toHaveLength(2);
  });

  it("doesn't show the server's own words when a check fails", async () => {
    serveStatus(PROVED);
    serve(
      "POST /api/email/receiving/check",
      answer({ error: "Internal error" }, 500),
    );
    await openPage();
    fireEvent.click(await screen.findByRole("button", { name: "Check again" }));

    await expect(
      screen.findByText("The check failed. Try again in a few minutes."),
    ).resolves.toBeTruthy();
    expect(screen.queryByText("Internal error")).toBeNull();
  });
});

describe("The address for Resend", () => {
  it("can be copied and names every event to choose", async () => {
    serveStatus(PROVED);
    await openPage();
    await expect(screen.findByText(ADDRESS)).resolves.toBeTruthy();

    for (const event of RECEIVING_EVENTS) {
      expect(screen.getByText(event)).toBeTruthy();
    }

    press("Copy address");
    await expect(screen.findByText("Copied")).resolves.toBeTruthy();
    expect(copied).toHaveBeenCalledExactlyOnceWith(ADDRESS);
    await expect(screen.findByText("Address copied")).resolves.toBeTruthy();
  });

  it("says when the browser doesn't let it copy", async () => {
    vi.stubGlobal("navigator", { onLine: true });
    serveStatus(PROVED);
    await openPage();
    await expect(screen.findByText(ADDRESS)).resolves.toBeTruthy();
    press("Copy address");

    await expect(
      screen.findByText("Could not copy address."),
    ).resolves.toBeTruthy();
    expect(screen.queryByText("Copied")).toBeNull();
  });

  it("names only the events that are missing", async () => {
    serveStatus({
      ...PROVED,
      reason: "events_missing",
      address: {
        outcome: "events_missing",
        checkedAt: CHECKED_AT,
        missingEvents: ["email.failed"],
      },
    });
    await openPage();

    await expect(
      screen.findByText("Some events are missing"),
    ).resolves.toBeTruthy();
    expect(screen.getByText("email.failed")).toBeTruthy();
    expect(screen.queryByText("email.received")).toBeNull();
  });
});

describe("Domains", () => {
  it.each([
    [
      "receives, and was checked days ago",
      "Receiving",
      null,
      { domains: domains(domain({ state: "unknown" })) },
    ],
    [
      "is ready to move",
      "Ready for a domain",
      "A domain is ready to move",
      {
        movedDomains: [],
        domains: domains(domain({ state: "not_moved", isOnSharedPath: true })),
      },
    ],
    [
      "needs its DNS records",
      "Ready for a domain",
      "Add the DNS records below",
      { movedDomains: [], domains: domains(domain({ state: "pending" })) },
    ],
    [
      "was checked days ago and never received",
      "Ready for a domain",
      "Check your domains again",
      { movedDomains: [], domains: domains(domain({ state: "unknown" })) },
    ],
    [
      "isn't there",
      "Ready for a domain",
      "No domain receives mail yet",
      { movedDomains: [], domains: domains() },
    ],
    [
      "receives and has lost its DNS records",
      "Domain not ready",
      "Mail for help.example.org may not come in",
      { domains: domains(domain({ state: "failed" })) },
    ],
    [
      "receives and is gone at Resend",
      "Domain not ready",
      "Mail for help.example.org may not come in",
      { domains: domains() },
    ],
    [
      "receives while another one is gone at Resend",
      "Receiving",
      "Mail for old.example.org may not come in",
      { movedDomains: ["help.example.org", "old.example.org"] },
    ],
    [
      "receives, and the list isn't complete",
      "Receiving",
      null,
      {
        movedDomains: ["help.example.org", "old.example.org"],
        domains: { ...domains(domain({})), isComplete: false },
      },
    ],
  ] satisfies [string, string, string | null, Partial<ReceivingStatus>][])(
    "a domain %s: %s, %s",
    async (_, badge, notice, changes) => {
      serveStatus({ ...READY, ...changes });
      const card = receivingCard(await openPage());
      await expect(card.findByText(ADDRESS)).resolves.toBeTruthy();

      expect(card.getAllByText(badge).length).toBeGreaterThan(0);

      const notices = card.getByRole("status");
      expect(notices.children).toHaveLength(notice === null ? 0 : 1);
      expect(notices.textContent).toContain(notice ?? "");
    },
  );

  it.each([
    [
      "the key was stopped",
      "Its mail comes in again once the steps above are finished.",
      STOPPED,
    ],
    [
      "receiving is paused",
      "Mail arrives and waits until you resume reading.",
      PAUSED,
    ],
    [
      "the webhook is off",
      "Its mail comes in again once the steps above are finished.",
      {
        ...READY,
        state: "unproved",
        reason: "no_signed_address",
        address: {
          outcome: "disabled",
          checkedAt: CHECKED_AT,
          missingEvents: [],
        },
      },
    ],
    [
      "Resend doesn't tell about new mail",
      "Its mail comes in again once the steps above are finished.",
      {
        ...READY,
        state: "unproved",
        reason: "events_missing",
        address: {
          outcome: "events_missing",
          checkedAt: CHECKED_AT,
          missingEvents: ["email.received"],
        },
      },
    ],
    [
      "only another event is missing",
      "Mail to this domain comes in through your own Resend account.",
      {
        ...READY,
        state: "unproved",
        reason: "events_missing",
        address: {
          outcome: "events_missing",
          checkedAt: CHECKED_AT,
          missingEvents: ["email.failed"],
        },
      },
    ],
    [
      "the sending key was saved again",
      "Mail to this domain comes in through your own Resend account.",
      { ...READY, state: "unproved", reason: "account_changed" },
    ],
  ] satisfies [string, string, ReceivingStatus][])(
    "the row of a domain while %s: %s",
    async (_, text, status) => {
      serveStatus(status);
      const card = receivingCard(await openPage());

      await expect(card.findByText(text)).resolves.toBeTruthy();
    },
  );

  it("says why a domain can't be moved right now", async () => {
    serveStatus({
      ...READY,
      movedDomains: [],
      domains: domains(domain({ state: "not_moved", isOnSharedPath: true })),
    });
    serve("POST /api/email/receiving/change", answer({ outcome: "not_ready" }));
    await openPage();
    fireEvent.click(
      await screen.findByRole("button", { name: "Move help.example.org" }),
    );
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Move mail" }));

    await expect(
      within(dialog).findByText(
        "This domain isn’t ready to move right now. Cancel and check it again.",
      ),
    ).resolves.toBeTruthy();
  });

  it("shows the DNS records only once the mail would arrive", async () => {
    const pending = domain({ state: "pending" });

    serveStatus(
      { ...PROVED, domains: domains(pending) },
      { ...READY, domains: domains(pending) },
    );

    serve("POST /api/email/receiving/check", answer({ outcome: "checked" }));
    await openPage();
    await expect(
      screen.findByText(/before you add DNS records/),
    ).resolves.toBeTruthy();
    expect(screen.queryByText("inbound.example.test")).toBeNull();
    press("Check again");

    const records = await screen.findByRole("list", {
      name: "DNS records for help.example.org",
    });

    expect(within(records).getByText("inbound.example.test")).toBeTruthy();
    expect(within(records).getByText("MX record, priority 10")).toBeTruthy();
  });

  it("checks one domain and says what is missing at Resend", async () => {
    serveStatus(READY);
    serve(
      "POST /api/email/receiving/domains/check",
      answer({ outcome: "not_receiving" }),
    );
    await openPage();
    fireEvent.click(
      await screen.findByRole("button", { name: "Check help.example.org" }),
    );

    await expect(
      screen.findByText(
        "Receiving is off for this domain at Resend. Turn it on there, then check again.",
      ),
    ).resolves.toBeTruthy();
    expect(sent("POST /api/email/receiving/domains/check")).toEqual([
      { domain: "help.example.org" },
    ]);
  });

  it("lets a domain be checked by name when the list isn't complete", async () => {
    serveStatus({
      ...READY,
      domains: { ...domains(domain({})), isComplete: false },
    });
    serve(
      "POST /api/email/receiving/domains/check",
      answer({
        outcome: "checked",
        domain: {
          name: "far.example.org",
          state: "ready",
          checkedAt: CHECKED_AT,
        },
      }),
    );
    await openPage();
    fireEvent.change(await screen.findByLabelText("Another domain"), {
      target: { value: "far.example.org" },
    });
    press("Check domain");

    await waitFor(() =>
      expect(sent("POST /api/email/receiving/domains/check")).toEqual([
        { domain: "far.example.org" },
      ]),
    );
    expect(sent("GET /api/email/receiving")).toHaveLength(2);
  });

  it("moves a domain only after the consequence was read", async () => {
    const waiting: ReceivingStatus = {
      ...READY,
      movedDomains: [],
      domains: domains(domain({ state: "not_moved", isOnSharedPath: true })),
    };

    serveStatus(waiting, waiting, READY);
    serve(
      "POST /api/email/receiving/change",
      askForPassword,
      answer({ outcome: "done" }),
    );
    const heading = await openPage();
    fireEvent.click(
      await screen.findByRole("button", { name: "Move help.example.org" }),
    );

    const dialog = await screen.findByRole("alertdialog", {
      name: "Move mail for help.example.org?",
    });

    expect(dialog.textContent).toContain("You can’t move it back.");
    expect(sent("POST /api/email/receiving/change")).toEqual([]);

    fireEvent.click(within(dialog).getByRole("button", { name: "Move mail" }));
    await expect(within(dialog).findByText(FRESH_PROOF)).resolves.toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Move mail" }));

    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(sent("POST /api/email/receiving/change")).toEqual([
      { revision: 5, change: "move_domain", domain: "help.example.org" },
      { revision: 5, change: "move_domain", domain: "help.example.org" },
    ]);
    expect(
      screen.queryByRole("button", { name: "Move help.example.org" }),
    ).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(heading));
  });
});

describe("Pausing and ending", () => {
  it("pauses, and offers to go on", async () => {
    serveStatus(READY, { ...PAUSED, waitingMessages: 2 }, READY);
    serve("POST /api/email/receiving/change", answer({ outcome: "done" }));
    await openPage();
    fireEvent.click(await screen.findByRole("button", { name: "Pause" }));
    await expect(
      screen.findByText("Receiving is paused"),
    ).resolves.toBeTruthy();
    expect(screen.getByText("2 messages")).toBeTruthy();
    press("Resume");

    await expect(
      screen.findByRole("button", { name: "Pause" }),
    ).resolves.toBeTruthy();
    expect(sent("POST /api/email/receiving/change")).toEqual([
      { revision: 5, change: "pause" },
      { revision: 6, change: "resume" },
    ]);
  });

  it("says what is still missing after a key was stopped", async () => {
    serveStatus({
      ...PROVED,
      state: "paused",
      reason: "paused",
      pausedReason: "compromised",
      address: {
        outcome: "secret_stopped",
        checkedAt: CHECKED_AT,
        missingEvents: [],
      },
    });
    serve("POST /api/email/receiving/change", answer({ outcome: "not_ready" }));
    await openPage();
    await expect(
      screen.findByText("The receiving key was stopped"),
    ).resolves.toBeTruthy();
    expect(
      screen.getByText("Change the signing secret at Resend"),
    ).toBeTruthy();
    press("Resume");

    await expect(
      screen.findByText(
        "Receiving isn’t ready yet. Finish the steps above first.",
      ),
    ).resolves.toBeTruthy();
  });

  it("names what stops before a key is stopped", async () => {
    serveStatus(READY, STOPPED);
    serve("POST /api/email/receiving/change", answer({ outcome: "done" }));
    await openPage();
    fireEvent.click(
      await screen.findByRole("button", { name: "Stop key now" }),
    );

    const dialog = await screen.findByRole("alertdialog", {
      name: "Stop all receiving keys now?",
    });

    expect(dialog.textContent).toContain("Revoke the keys at Resend");
    fireEvent.click(within(dialog).getByRole("button", { name: "Stop key" }));

    await expect(
      screen.findByText("The receiving key was stopped"),
    ).resolves.toBeTruthy();
    expect(sent("POST /api/email/receiving/change")).toEqual([
      {
        revision: 5,
        change: "stop_secrets",
        impact: {
          revision: 5,
          movedDomains: READY.movedDomains,
          waitingMessages: 0,
          lookupSince: null,
        },
      },
    ]);
  });

  it("offers a new key or the end once a key was stopped, and says what is lost meanwhile", async () => {
    serveStatus(STOPPED);
    await openPage();

    await expect(
      screen.findByText(/No mail comes in for help.example.org meanwhile/),
    ).resolves.toBeTruthy();
    expect(keyField()).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Remove receiving" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Stop key now" })).toBeNull();
  });

  it("names the domains and messages that lose their way before it removes", async () => {
    serveStatus({ ...READY, waitingMessages: 1 });
    await openPage();
    fireEvent.click(
      await screen.findByRole("button", { name: "Remove receiving" }),
    );

    const dialog = await screen.findByRole("alertdialog", {
      name: "Remove receiving?",
    });

    expect(dialog.textContent).toContain(
      "Mail to help.example.org no longer comes in.",
    );
    expect(dialog.textContent).toContain(
      "1 message that still waits can’t be read any more.",
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(sent("POST /api/email/receiving/change")).toEqual([]);
  });

  it("warns about moved domains while nothing receives for them", async () => {
    serveStatus({
      ...RECEIVING_NOT_SET_UP,
      movedDomains: ["help.example.org"],
    });
    await openPage();

    await expect(
      screen.findByText("No mail comes in for help.example.org"),
    ).resolves.toBeTruthy();
  });
});

describe("When something goes wrong", () => {
  it("reads the state again when the answer to a change was lost", async () => {
    serve("POST /api/email/receiving/change", lost);

    serve(
      "GET /api/email/receiving",
      answer(READY),
      answer({ error: "Internal error" }, 500),
    );
    await openPage();
    fireEvent.click(await screen.findByRole("button", { name: "Pause" }));

    await expect(
      screen.findByText("This change isn’t confirmed"),
    ).resolves.toBeTruthy();
    await expect(
      screen.findByRole("button", { name: "Read receiving again" }),
    ).resolves.toBeTruthy();
  });

  it("says that somebody else changed it meanwhile", async () => {
    serveStatus(READY);
    serve("POST /api/email/receiving/change", answer({ outcome: "changed" }));
    await openPage();
    fireEvent.click(await screen.findByRole("button", { name: "Pause" }));

    await expect(
      screen.findByText(
        "Somebody changed receiving meanwhile. Review the details before trying again.",
      ),
    ).resolves.toBeTruthy();
    expect(sent("GET /api/email/receiving")).toHaveLength(2);
  });

  it("says when the state can't be read, and reads it again on request", async () => {
    serve("GET /api/email/receiving", answer({ isOn: "yes" }), answer(READY));
    await openPage();
    await expect(
      screen.findByText(/Receiving mail couldn’t be read/),
    ).resolves.toBeTruthy();
    press("Read receiving again");

    await expect(screen.findByText(ADDRESS)).resolves.toBeTruthy();
  });
});

describe("Next to the sending connection", () => {
  it("doesn't promise replies the earlier way for a moved domain", async () => {
    serveStatus(READY);
    await openPage();
    await expect(screen.findByText(ADDRESS)).resolves.toBeTruthy();

    expect(screen.queryByText(/Replies to help.example.org/)).toBeNull();
    expect(
      screen.getByText(
        /Only your own Resend account can receive mail for help.example.org/,
      ),
    ).toBeTruthy();
  });

  it("says before disconnecting that receiving ends too, and reads the state again", async () => {
    serveStatus(READY, {
      ...RECEIVING_NOT_SET_UP,
      isConnected: false,
      reason: "disconnected",
      movedDomains: ["help.example.org"],
    });
    serve(
      "DELETE /api/email/connect",
      answer({ success: true, persisted: true }),
    );
    await openPage();
    await expect(screen.findByText(ADDRESS)).resolves.toBeTruthy();
    press("Disconnect");

    const dialog = await screen.findByRole("alertdialog", {
      name: "Disconnect Resend?",
    });

    expect(dialog.textContent).toContain(
      "Mail to help.example.org no longer comes in.",
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Disconnect" }));

    await expect(
      screen.findByText("Connect Resend for sending first"),
    ).resolves.toBeTruthy();
  });
});

const DISCONNECTED = {
  success: true,
  connected: false,
  sendReady: false,
  persisted: true,
};

const review = async (name: string) => {
  fireEvent.click(await screen.findByRole("button", { name }));

  return within(await screen.findByRole("alertdialog"));
};

const impact = {
  revision: 6,
  movedDomains: ["help.example.org"],
  waitingMessages: 1000,
  lookupSince: CHECKED_AT,
};

describe("Reviewing the consequences for arriving mail", () => {
  it("promises no replies until receiving was read", async () => {
    const delay = Promise.withResolvers<Response>();
    serve("GET /api/email/receiving", () => delay.promise);
    await openPage();
    expect(screen.queryByText(/Replies to .* are enabled/)).toBeNull();
    delay.resolve(Response.json(PROVED));
    await expect(
      screen.findByText(/Replies to help.example.org are enabled/),
    ).resolves.toBeTruthy();
  });

  it("keeps the last answer about replies, and Disconnect, while receiving is read again", async () => {
    const delay = Promise.withResolvers<Response>();
    serve("GET /api/email/receiving", answer(PROVED), () => delay.promise);
    await openPage();
    await screen.findByText(/Replies to help.example.org are enabled/);
    fireEvent(globalThis.window, new Event("visibilitychange"));
    await waitFor(() =>
      expect(sent("GET /api/email/receiving")).toHaveLength(2),
    );

    expect(
      screen.getByText(/Replies to help.example.org are enabled/),
    ).toBeTruthy();
    expect(screen.queryByText(/hasn’t been confirmed/)).toBeNull();
    const dialog = await review("Disconnect");
    expect(dialog.getByText(/all receiving keys/)).toBeTruthy();
    expect(dialog.getByRole("button", { name: "Disconnect" })).toHaveProperty(
      "disabled",
      false,
    );
    delay.resolve(Response.json(PROVED));
  });

  it.each([
    ["fails", answer({}, 500)],
    ["gives no answer", () => Promise.withResolvers<Response>().promise],
  ] as const)(
    "can disconnect while reading receiving %s, and says that all of it ends",
    async (_name, reply) => {
      serve("GET /api/email/receiving", reply);
      serve("DELETE /api/email/connect", answer(DISCONNECTED));
      await openPage();
      const dialog = await review("Disconnect");
      expect(dialog.getByText(/couldn’t read what is set up/)).toBeTruthy();
      expect(
        dialog.getByText(/erases all receiving keys and signing secrets/),
      ).toBeTruthy();
      expect(dialog.getByText(/messages that still wait/)).toBeTruthy();
      fireEvent.click(dialog.getByRole("button", { name: "Disconnect" }));
      await waitFor(() =>
        expect(sent("DELETE /api/email/connect")).toEqual([
          { unreviewed: true },
        ]),
      );
      await expect(
        screen.findByRole("button", { name: /Connect/ }),
      ).resolves.toBeTruthy();
    },
  );

  it("asks for the password before it disconnects, and goes on with the same decision", async () => {
    serveStatus(READY);
    serve("DELETE /api/email/connect", askForPassword, answer(DISCONNECTED));
    await openPage();
    await screen.findByText(ADDRESS);
    const dialog = await review("Disconnect");
    fireEvent.click(dialog.getByRole("button", { name: "Disconnect" }));
    await expect(dialog.findByText(FRESH_PROOF)).resolves.toBeTruthy();
    fireEvent.click(dialog.getByRole("button", { name: "Disconnect" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    const [first, second] = sent("DELETE /api/email/connect");
    expect(second).toEqual(first);
  });

  it("includes waiting mail, lookups and moved domains even after Stop, and sends that review", async () => {
    serveStatus({ ...STOPPED, ...impact });
    serve(
      "DELETE /api/email/connect",
      answer({ success: true, persisted: true }),
    );
    await openPage();
    await screen.findByText("The receiving key was stopped");
    const dialog = await review("Disconnect");
    expect(dialog.getByText(/Mail to help.example.org/)).toBeTruthy();
    expect(dialog.getByText(/At least 1,000 messages/)).toBeTruthy();
    expect(dialog.getByText(/stop looking for missed mail/)).toBeTruthy();
    fireEvent.click(dialog.getByRole("button", { name: "Disconnect" }));
    await waitFor(() =>
      expect(sent("DELETE /api/email/connect")).toEqual([impact]),
    );
  });

  it.each(["Disconnect", "Remove receiving"])(
    "keeps %s cancellable offline without sending it",
    async (action) => {
      serveStatus(READY);
      await openPage();
      await screen.findByText(ADDRESS);
      const dialog = await review(action);
      vi.stubGlobal("navigator", { onLine: false });
      fireEvent.click(dialog.getByRole("button", { name: action }));
      await dialog.findByText(/Nothing was sent/);
      fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
      expect(sent("DELETE /api/email/connect")).toEqual([]);
      expect(sent("POST /api/email/receiving/change")).toEqual([]);
    },
  );

  it("requires a new decision after a stale disconnect", async () => {
    serveStatus(READY, { ...PAUSED, ...impact });
    serve(
      "DELETE /api/email/connect",
      answer({ error: "Receiving changed. Review it again." }, 409),
    );
    await openPage();
    await screen.findByText(ADDRESS);
    const dialog = await review("Disconnect");
    fireEvent.click(dialog.getByRole("button", { name: "Disconnect" }));
    await expect(
      dialog.findByText(/At least 1,000 messages/),
    ).resolves.toBeTruthy();
    expect(dialog.getByRole("button", { name: "Disconnect" })).toHaveProperty(
      "disabled",
      true,
    );
    fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    const again = await review("Disconnect");
    expect(again.getByRole("button", { name: "Disconnect" })).toHaveProperty(
      "disabled",
      false,
    );
  });

  it.each([
    [
      "a new key",
      askForPassword,
      { ...READY, revision: 6, waitingKeyHint: "new1" },
    ],
    [
      "another moved domain",
      answer({ outcome: "changed" }),
      { ...READY, movedDomains: ["other.example.org"] },
    ],
    ["more waiting mail", askForPassword, { ...READY, waitingMessages: 3 }],
  ] as const)(
    "invalidates an open Stop after %s",
    async (_reason, reply, changed) => {
      serveStatus(READY, {
        ...changed,
        movedDomains: [...changed.movedDomains],
      });
      serve("POST /api/email/receiving/change", reply);
      await openPage();
      const dialog = await review("Stop key now");
      fireEvent.click(dialog.getByRole("button", { name: "Stop key" }));
      await expect(
        dialog.findByText(/Review the new details/),
      ).resolves.toBeTruthy();
      expect(dialog.getByRole("button", { name: "Stop key" })).toHaveProperty(
        "ariaDisabled",
        "true",
      );
      fireEvent.click(dialog.getByRole("button", { name: "Stop key" }));
      expect(sent("POST /api/email/receiving/change")).toHaveLength(1);
    },
  );

  it("shows the new impact when Remove is refused before submission and keeps the old decision closed", async () => {
    serveStatus(READY, {
      ...READY,
      movedDomains: ["new.example.org"],
      waitingMessages: 2,
    });
    serve("POST /api/email/receiving/change", answer({ outcome: "changed" }));
    await openPage();
    const dialog = await review("Remove receiving");
    fireEvent.click(dialog.getByRole("button", { name: "Remove receiving" }));
    await dialog.findByText(/Review the new details/);
    expect(dialog.getByText(/new.example.org/)).toBeTruthy();
    expect(dialog.getByText(/2 messages/)).toBeTruthy();
    expect(
      dialog.getByRole("button", { name: "Remove receiving" }),
    ).toHaveProperty("ariaDisabled", "true");
    expect(sent("POST /api/email/receiving/change")).toEqual([
      {
        revision: 5,
        change: "remove",
        impact: {
          revision: 5,
          movedDomains: READY.movedDomains,
          waitingMessages: 0,
          lookupSince: null,
        },
      },
    ]);
  });

  it("names every affected key and the moved domains before Stop", async () => {
    serveStatus({ ...READY, waitingKeyHint: "new1" });
    await openPage();
    const dialog = await review("Stop key now");
    expect(
      dialog.getByText(/Asym blocks all receiving keys/i).textContent,
    ).toContain("signing secrets");
    expect(dialog.getByText(/wxyz/).textContent).toContain("new1");
    expect(dialog.getByText(/help.example.org/)).toBeTruthy();
  });
});

describe("Current status after a write", () => {
  it.each([
    ["done", 500, "Receiving key stopped"],
    ["changed", 500, "Somebody changed receiving meanwhile."],
    ["done", 403, "Receiving key stopped"],
  ] as const)(
    "withdraws stale controls after %s and a %i read",
    async (outcome, code, known) => {
      serve(
        "GET /api/email/receiving",
        answer(READY),
        answer({}, code),
        answer(STOPPED),
      );
      serve("POST /api/email/receiving/change", answer({ outcome }));
      const card = receivingCard(await openPage());
      const dialog = await review("Stop key now");
      fireEvent.click(dialog.getByRole("button", { name: "Stop key" }));
      await card.findByText(/couldn’t be loaded|Only administrators/);
      expect(card.queryByText(ADDRESS)).toBeNull();
      expect(card.queryByRole("button", { name: "Stop key now" })).toBeNull();
      expect(card.queryByText(/latest state/)).toBeNull();
      expect(card.getByText(known, { exact: false })).toBeTruthy();
      expect(screen.queryByText(/Replies to .* are enabled/)).toBeNull();
      expect(screen.queryByRole("alertdialog")).toBeNull();
    },
  );

  it("restores only the new state after a successful retry", async () => {
    serve(
      "GET /api/email/receiving",
      answer(READY),
      answer({}, 500),
      answer(STOPPED),
    );
    serve("POST /api/email/receiving/change", answer({ outcome: "done" }));
    const card = receivingCard(await openPage());
    const dialog = await review("Stop key now");
    fireEvent.click(dialog.getByRole("button", { name: "Stop key" }));
    fireEvent.click(
      await card.findByRole("button", { name: "Read receiving again" }),
    );
    await expect(
      card.findByText("The receiving key was stopped"),
    ).resolves.toBeTruthy();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it.each([0, 1])(
    "keeps the named problem and focus after a row vanishes with %i others",
    async (others) => {
      const other = domain({ name: "another.example.org" });
      const kept = others === 0 ? [] : [other];
      serveStatus(
        { ...READY, domains: domains(domain({}), ...kept), movedDomains: [] },
        { ...READY, domains: domains(...kept), movedDomains: [] },
      );
      serve(
        "POST /api/email/receiving/domains/check",
        answer({ outcome: "missing" }),
      );
      const card = receivingCard(await openPage());

      const check = await card.findByRole("button", {
        name: "Check help.example.org",
      });

      check.focus();
      fireEvent.click(check);

      const outcome = await card.findByText(
        /This Resend account has no domain/,
      );

      expect(outcome.textContent).toContain("help.example.org");
      expect(outcome.textContent).toContain("Add it there");
      const announcement = outcome.closest('[role="alert"]');
      expect(announcement).toBeTruthy();
      await waitFor(() => expect(document.activeElement).toBe(announcement));
    },
  );
});

describe("Delivery and recovery", () => {
  it.each([
    STOPPED,
    { ...RECEIVING_NOT_SET_UP, movedDomains: READY.movedDomains },
    {
      ...RECEIVING_NOT_SET_UP,
      isConnected: false,
      reason: "disconnected" as const,
      movedDomains: READY.movedDomains,
    },
  ])("describes moved domains while off after $reason", async (status) => {
    serveStatus({ ...status, isOn: false });
    const card = receivingCard(await openPage());
    await expect(
      card.findByText(/No mail comes in for help.example.org/),
    ).resolves.toBeTruthy();
    expect(
      screen.queryByText(
        /Replies come in the way|comes in only through|are enabled/,
      ),
    ).toBeNull();
  });

  it("keeps shared replies distinct from a disabled, unproved key", async () => {
    serveStatus({ ...PROVED, isOn: false, reason: "key_unproved" });
    await openPage();
    await screen.findByText(/Replies to help.example.org are enabled/);
    expect(
      screen.queryByText(/No new mail comes in|already arrived is still read/),
    ).toBeNull();
  });

  it("separates paused reading, arrival and lookup while switched off", async () => {
    serveStatus({ ...PAUSED, isOn: false, lookupSince: CHECKED_AT });
    const card = receivingCard(await openPage());
    await card.findByText("Paused");
    expect(card.getByText(/Reading is paused/)).toBeTruthy();
    expect(card.getByText(/Missed mail awaiting lookup/)).toBeTruthy();
    expect(card.queryByText(/is still read|Looking for missed/)).toBeNull();
  });

  it("does not promise arrivals during a pause with a missing webhook", async () => {
    serveStatus({ ...PAUSED, address: PROVED.address });
    const card = receivingCard(await openPage());
    await card.findByText("Add your address at Resend");
    expect(card.queryByText(/Mail still arrives|once you resume/)).toBeNull();
    expect(card.getByText(/Reading is paused/)).toBeTruthy();
  });

  it("asks only for Resume when the stopped secrets have been replaced", async () => {
    serveStatus({ ...PAUSED, pausedReason: "compromised" });
    const card = receivingCard(await openPage());
    await card.findByText("Paused");
    expect(card.getByText(/Resume to read/)).toBeTruthy();
    expect(card.queryByText(/Save a new key|No mail comes in/)).toBeNull();
  });

  it.each([null, READY.address, PROVED.address])(
    "distinguishes an inconclusive webhook check from prior evidence (%j)",
    async (address) => {
      const newer = "2026-12-30T10:00:00.000Z";
      const status = address?.outcome === "ready" ? READY : PROVED;
      serveStatus({
        ...status,
        address,
        account: { outcome: "same", checkedAt: newer },
        domains: {
          ...domains(domain({})),
          checkedAt: newer,
          isComplete: false,
        },
      });
      const card = receivingCard(await openPage());
      await card.findByText("The webhook couldn’t be checked");
      expect(
        card.queryByText(
          /Create a webhook|Add your address at Resend|more domains than one/,
        ),
      ).toBeNull();
      expect(card.getByText(/Some domains couldn’t be checked/)).toBeTruthy();
      expect(
        card.queryByText(/Last confirmed webhook result/)?.querySelector("time")
          ?.dateTime,
      ).toBe(address?.checkedAt);
    },
  );

  it("guides a changed sender from a check through one saved test send and a recheck", async () => {
    const reconnect: ReceivingStatus = {
      ...READY,
      state: "unproved",
      reason: "account_changed",
    };

    const needsTest: ReceivingStatus = {
      ...reconnect,
      account: { outcome: "no_recent_message", checkedAt: CHECKED_AT },
    };

    serveStatus(
      reconnect,
      needsTest,
      { ...needsTest, hasRecentMessage: true },
      READY,
    );
    serve("POST /api/email/receiving/check", answer({ outcome: "checked" }));
    serve(
      "POST /api/email/test-send",
      answer({ success: true, messageId: "m-1", auditLogged: true }),
    );
    const card = receivingCard(await openPage());
    fireEvent.click(await card.findByRole("button", { name: "Check again" }));
    await card.findByText("Send a test email first");
    press("Send test email");
    const dialog = within(await screen.findByRole("dialog"));
    fireEvent.change(dialog.getByLabelText("Recipient email"), {
      target: { value: "test@example.org" },
    });
    fireEvent.click(dialog.getByRole("button", { name: "Send test" }));
    await card.findByText("Your test email is on its way");
    fireEvent.click(dialog.getByText("Close", { selector: "button" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    press("Check again");
    await waitFor(() =>
      expect(card.queryByText("Your test email is on its way")).toBeNull(),
    );
    expect(sent("POST /api/email/test-send")).toEqual([
      {
        toEmail: "test@example.org",
      },
    ]);
    expect(sent("POST /api/email/receiving/check")).toHaveLength(2);
  });

  it("binds the automatic check to the saved key even when another save wins before the reread", async () => {
    serveStatus(RECEIVING_NOT_SET_UP, {
      ...PROVED,
      revision: 2,
      waitingKeyHint: "new1",
      keyHint: null,
    });
    serve(
      "POST /api/email/receiving/key",
      answer({ outcome: "saved", revision: 1 }),
    );
    serve("POST /api/email/receiving/check", answer({ outcome: "changed" }));
    const card = receivingCard(await openPage());
    await saveKey(KEY);
    await card.findByText("********new1");
    await waitFor(() =>
      expect(sent("POST /api/email/receiving/check")).toEqual([
        { revision: 1 },
      ]),
    );
    await expect(
      card.findByText(/Somebody changed receiving/),
    ).resolves.toBeTruthy();
  });
});
