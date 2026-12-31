// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import PaymentAccountsPage from "../../../../../../../apps/admin/app/(app)/settings/payments/page-client";
import { forgetUnconfirmedWrites } from "../../../../../../../apps/admin/features/mission-control/use-reread-after-unknown";

import { toast } from "../../../../../../../packages/ui/node_modules/sonner/dist/index.js";

let historyStart = 0;

const mocks = {
  fetch: vi.fn<typeof fetch>(),
  loadDocument: vi.fn(),
};

const entityA = {
  id: "00000000-0000-0000-0000-000000000010",
  name: "GiveHope Organization",
  legal_name: "GiveHope Organization",
  country_code: "US",
  currency: "usd",
  tax_id: null,
  tax_time_zone: null,
  missionary_statement: null,
  missionary_statement_version: 0,
  currentBinding: null,
  bindings: [],
  openIntent: null,
};

const readAccounts = "GET /api/admin/payment-accounts";
const onboard = "POST /api/admin/payment-accounts";
const taxId = "PATCH /api/admin/payment-accounts/tax-id";
const taxTimeZone = "PATCH /api/admin/payment-accounts/tax-time-zone";
const requests: string[] = [];
const unexpected: string[] = [];

beforeEach(() => {
  historyStart = toast.getHistory().length;
  unexpected.length = 0;
  requests.length = 0;
  requests.push(readAccounts);
  vi.stubGlobal("location", {
    protocol: document.location.protocol,
    host: document.location.host,
    get search() {
      return document.location.search;
    },
    assign: mocks.loadDocument,
  });
  vi.stubGlobal("fetch", (path: string, init?: RequestInit) => {
    const expected = requests.shift();
    const request = `${init?.method ?? "GET"} ${path}`;

    if (request !== expected) {
      unexpected.push(request);
      throw new Error(`Unexpected payment request: ${request}`);
    }

    return mocks.fetch(path, init);
  });
  vi.clearAllMocks();
  mocks.fetch.mockReset();
  window.history.replaceState({}, "", "/settings/payments");
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: (query: string) => ({
      matches: query.includes("prefers-reduced-motion"),
      media: query,
      onchange: null,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent: () => false,
    }),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  cleanup();
  forgetUnconfirmedWrites();

  if (unexpected.length || requests.length) {
    throw new Error(
      `Unexpected payment requests [${unexpected.join(", ")}], missing [${requests.join(", ")}]`,
    );
  }
});

describe("Mission Control payment accounts screen", () => {
  it("keeps both audit errors on their own fields and legal entity until corrected", async () => {
    mocks.fetch.mockResolvedValueOnce(
      Response.json({
        tenantId: "00000000-0000-0000-0000-000000000001",
        livemode: false,
        liveModeRefused: false,
        cardFee: { choice: "optional_opt_out", rateBps: 290, revision: 0 },
        configured: true,
        requestId: "req-accounts",
        legalEntities: [
          { ...entityA, tax_id: "11-1111111" },
          {
            ...entityA,
            id: "00000000-0000-0000-0000-000000000011",
            legal_name: "Second organization",
          },
        ],
      }),
    );

    render(<PaymentAccountsPage />);
    await screen.findByText("Second organization");
    const [save] = screen.getAllByRole("button", { name: "Save tax ID" });

    const [start] = screen.getAllByRole("button", {
      name: "Start Stripe onboarding",
    });

    assert.isDefined(save);
    assert.isDefined(start);
    fireEvent.click(save);
    fireEvent.click(start);

    expect(screen.getAllByRole("alert")).toHaveLength(2);

    const taxReason = screen.getByRole("textbox", {
      name: "Tax ID audit reason",
      description: "Enter a tax ID audit reason of 3 to 500 characters.",
    });

    const onboardingReason = screen.getByRole("textbox", {
      name: "Stripe onboarding audit reason",
      description: "Enter a reason for Stripe onboarding.",
    });

    const invalidFields = () =>
      screen
        .getAllByRole("textbox")
        .filter((field) => field.getAttribute("aria-invalid") === "true");

    expect(screen.getAllByLabelText("Tax ID audit reason")[0]).toBe(taxReason);
    expect(screen.getAllByLabelText("Stripe onboarding audit reason")[0]).toBe(
      onboardingReason,
    );
    expect(invalidFields()).toEqual([taxReason, onboardingReason]);
    expect(toast.getHistory().slice(historyStart)).toHaveLength(0);
    fireEvent.change(onboardingReason, { target: { value: "x" } });
    expect(invalidFields()).toEqual([taxReason]);
    fireEvent.change(taxReason, { target: { value: "Updated receipts" } });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(invalidFields()).toHaveLength(0);
    expect(mocks.fetch).toHaveBeenCalledOnce();
  });

  it("loads legal entities, validates reason, starts onboarding, and redirects via loadDocument", async () => {
    requests.push(onboard);
    mocks.fetch
      .mockResolvedValueOnce(
        Response.json(
          {
            tenantId: "00000000-0000-0000-0000-000000000001",
            livemode: false,
            liveModeRefused: false,
            cardFee: { choice: "optional_opt_out", rateBps: 290, revision: 0 },
            requestId: "req-accounts",
            configured: true,
            legalEntities: [entityA],
          },
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        Response.json(
          {
            intent: {
              intent_id: "00000000-0000-0000-0000-000000000099",
              tenant_id: "00000000-0000-0000-0000-000000000001",
              legal_entity_id: entityA.id,
              livemode: false,
              version: 1,
              status: "open",
              provider_account_id: null,
              binding_id: null,
              binding_status: null,
              created_at: "2026-12-05T00:00:00.000Z",
              replayed: false,
            },
            providerAccountId: "acct_test123",
            onboardingUrl: "https://connect.stripe.com/setup/test-link",
            expiresAt: "2030-01-01T00:00:00.000Z",
            requestId: "req-onboarding",
          },
          { status: 201, headers: { "content-type": "application/json" } },
        ),
      );

    render(<PaymentAccountsPage />);

    await screen.findByText("GiveHope Organization");
    expect(screen.getByText("Not connected")).toBeTruthy();
    expect(screen.queryByText(/no Stripe connected account/i)).toBeNull();
    expect(screen.getByText("Stripe")).toBeTruthy();
    expect(screen.getByText("Test mode")).toBeTruthy();

    const input = screen.getByLabelText("Stripe onboarding audit reason");
    assert.instanceOf(input, HTMLInputElement);
    expect(input.maxLength).toBe(500);
    fireEvent.change(input, { target: { value: "   " } });
    fireEvent.click(
      screen.getByRole("button", { name: /start stripe onboarding/i }),
    );
    expect(screen.getByRole("alert").textContent).toBe(
      "Enter a reason for Stripe onboarding.",
    );
    expect(mocks.fetch).toHaveBeenCalledOnce();

    fireEvent.change(input, {
      target: { value: "Initial US Stripe Connect setup" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: /start stripe onboarding/i }),
    );

    await waitFor(() => {
      expect(mocks.loadDocument).toHaveBeenCalledWith(
        "https://connect.stripe.com/setup/test-link",
      );
    });
    expect(mocks.fetch).toHaveBeenLastCalledWith(
      "/api/admin/payment-accounts",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          legal_entity_id: entityA.id,
          reason: "Initial US Stripe Connect setup",
        }),
      }),
    );
  });

  it("FR-75 (a): says No access, with a way out, to a person the server refuses for want of the capability, never the raw refusal or a Refresh that cannot help", async () => {
    mocks.fetch.mockResolvedValueOnce(
      Response.json(
        { error: "Forbidden: requires payments.manage_account" },
        { status: 403 },
      ),
    );

    render(<PaymentAccountsPage />);

    const note = await screen.findByRole("note");
    expect(note.textContent).toContain("No access to payment accounts");
    expect(note.textContent).toContain("Ask an administrator");
    expect(within(note).getByRole("link", { name: "Go to home" })).toBeTruthy();
    expect(
      screen.getByRole("heading", { level: 1, name: "Payment accounts" }),
    ).toBeTruthy();
    expect(document.body.textContent).not.toContain("payments.manage_account");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Refresh" })).toBeNull();
  });

  it("FR-75 (a): keeps the failure and Refresh for a load that broke, which trying again can mend", async () => {
    requests.push(readAccounts);
    mocks.fetch
      .mockResolvedValueOnce(
        Response.json(
          { error: "Failed to load payment accounts." },
          { status: 500 },
        ),
      )
      .mockResolvedValueOnce(
        Response.json(
          { error: "Forbidden: requires payments.manage_account" },
          { status: 403 },
        ),
      );

    render(<PaymentAccountsPage />);

    expect((await screen.findByRole("alert")).textContent).toContain(
      "Failed to load payment accounts.",
    );
    expect(screen.queryByText("No access to payment accounts")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await expect(
      screen.findByText("No access to payment accounts"),
    ).resolves.toBeTruthy();
  });

  it("reads an onboarding answer for another legal entity as an answer it cannot read: it opens no link, says onboarding may have started, and reads again", async () => {
    const accounts = () =>
      Response.json(
        {
          tenantId: "00000000-0000-0000-0000-000000000001",
          livemode: false,
          liveModeRefused: false,
          cardFee: { choice: "optional_opt_out", rateBps: 290, revision: 0 },
          requestId: "req-accounts",
          configured: true,
          legalEntities: [entityA],
        },
        { status: 200, headers: { "content-type": "application/json" } },
      );

    requests.push(onboard, readAccounts);
    mocks.fetch
      .mockResolvedValueOnce(accounts())
      .mockResolvedValueOnce(
        Response.json(
          {
            intent: {
              intent_id: "00000000-0000-0000-0000-000000000099",
              tenant_id: "00000000-0000-0000-0000-000000000001",
              legal_entity_id: "00000000-0000-0000-0000-000000000011",
              livemode: false,
              version: 1,
              status: "open",
              provider_account_id: null,
              binding_id: null,
              binding_status: null,
              created_at: "2026-12-05T00:00:00.000Z",
              replayed: false,
            },
            providerAccountId: "acct_other",
            onboardingUrl: "https://connect.stripe.com/setup/other-link",
            expiresAt: "2030-01-01T00:00:00.000Z",
            requestId: "req-onboarding",
          },
          { status: 201, headers: { "content-type": "application/json" } },
        ),
      )
      .mockImplementation(async () => accounts());

    render(<PaymentAccountsPage />);
    await screen.findByText("GiveHope Organization");
    fireEvent.change(screen.getByLabelText("Stripe onboarding audit reason"), {
      target: { value: "Initial US Stripe Connect setup" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: /start stripe onboarding/i }),
    );

    await waitFor(() =>
      expect(toast.getHistory().slice(historyStart)).toContainEqual(
        expect.objectContaining({
          type: "error",
          title: "Stripe onboarding may have started",
          description:
            "Stripe onboarding may have started, but its answer couldn’t be read. What is stored is being read again: check it before you try again.",
        }),
      ),
    );
    expect(mocks.loadDocument).not.toHaveBeenCalled();
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledTimes(3));
  });

  it("displays onboarding return notice and active binding summary without an onboarding button", async () => {
    window.history.replaceState({}, "", "/settings/payments?onboarding=return");
    mocks.fetch.mockResolvedValueOnce(
      Response.json(
        {
          tenantId: "00000000-0000-0000-0000-000000000001",
          livemode: false,
          liveModeRefused: false,
          cardFee: { choice: "optional_opt_out", rateBps: 290, revision: 0 },
          requestId: "req-accounts",
          configured: true,
          legalEntities: [
            {
              ...entityA,
              currentBinding: {
                id: "00000000-0000-0000-0000-000000000099",
                version: 1,
                status: "active",
                provider_account_ref: "acct_live123",
                livemode: false,
                activated_at: "2026-11-23T01:00:00Z",
                restricted_at: null,
                disconnected_at: null,
                created_at: "2026-11-23T00:00:00Z",
                updated_at: "2026-11-23T01:00:00Z",
              },
            },
          ],
        },
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    render(<PaymentAccountsPage />);

    await screen.findByText("Returned from Stripe onboarding");
    expect(screen.getByText("Active (v1)")).toBeTruthy();
    expect(screen.getByText("acct_live123")).toBeTruthy();
    expect(screen.getByText("Connection version")).toBeTruthy();
    expect(screen.queryByText(/binding (version|status)/i)).toBeNull();
    expect(screen.queryByRole("button", { name: /onboarding/i })).toBeNull();
  });

  const restricted = {
    id: "00000000-0000-0000-0000-000000000099",
    version: 1,
    status: "restricted",
    provider_account_ref: "acct_restricted1",
    livemode: false,
    activated_at: "2026-11-23T01:00:00Z",
    restricted_at: "2026-12-01T00:00:00Z",
    disconnected_at: null,
    created_at: "2026-11-23T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
  };

  function mockRemediation(bindingId: string, accountId: string) {
    requests.push(onboard);
    mocks.fetch
      .mockResolvedValueOnce(
        Response.json({
          tenantId: "00000000-0000-0000-0000-000000000001",
          livemode: false,
          liveModeRefused: false,
          cardFee: { choice: "optional_opt_out", rateBps: 290, revision: 0 },
          requestId: "req-accounts",
          configured: true,
          legalEntities: [
            { ...entityA, currentBinding: restricted, bindings: [restricted] },
          ],
        }),
      )
      .mockResolvedValueOnce(
        Response.json(
          {
            intent: {
              intent_id: "00000000-0000-0000-0000-000000000098",
              tenant_id: "00000000-0000-0000-0000-000000000001",
              legal_entity_id: entityA.id,
              livemode: false,
              version: 1,
              status: "confirmed",
              provider_account_id: "acct_restricted1",
              binding_id: bindingId,
              binding_status: "restricted",
              created_at: null,
              replayed: true,
            },
            providerAccountId: accountId,
            onboardingUrl: "https://connect.stripe.com/setup/restricted-link",
            expiresAt: "2030-01-01T00:00:00.000Z",
            requestId: "req-onboarding",
          },
          { status: 200 },
        ),
      );
  }

  async function renderRestrictedAccount() {
    render(<PaymentAccountsPage />);
    await screen.findByText("Restricted (v1)");

    const reason = screen.getByRole("textbox", {
      name: "Reason for requesting a Stripe link",
      description:
        "Only the original onboarding reason is saved in the audit log.",
    });

    const resolve = screen.getByRole("button", {
      name: "Resolve Stripe requirements",
    });

    return { reason, resolve };
  }

  it("ISM-21: requires a reason and offers a restricted binding a hosted Stripe link to resolve its requirements", async () => {
    mockRemediation(restricted.id, restricted.provider_account_ref);
    const { reason, resolve } = await renderRestrictedAccount();

    fireEvent.click(resolve);
    expect(mocks.fetch).toHaveBeenCalledOnce();
    expect(
      screen.getByRole("textbox", {
        name: "Reason for requesting a Stripe link",
        description:
          "Only the original onboarding reason is saved in the audit log. Enter a reason to request a Stripe link.",
      }),
    ).toBe(reason);
    expect(reason.getAttribute("aria-invalid")).toBe("true");

    fireEvent.change(reason, {
      target: { value: "Stripe restricted card payments" },
    });
    expect(
      screen.queryByText("Enter a reason to request a Stripe link."),
    ).toBeNull();
    fireEvent.click(resolve);
    await waitFor(() => {
      expect(mocks.loadDocument).toHaveBeenCalledWith(
        "https://connect.stripe.com/setup/restricted-link",
      );
    });
    expect(mocks.fetch).toHaveBeenLastCalledWith(
      "/api/admin/payment-accounts",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          restricted_binding: {
            id: restricted.id,
            legal_entity_id: entityA.id,
          },
          reason: "Stripe restricted card payments",
        }),
      }),
    );
  });

  it.each([
    ["another-binding", restricted.provider_account_ref],
    [restricted.id, "acct_another"],
  ])(
    "does not redirect to a different binding or Stripe account (%s, %s)",
    async (bindingId, accountId) => {
      mockRemediation(bindingId, accountId);
      requests.push(readAccounts);
      mocks.fetch.mockResolvedValueOnce(
        Response.json({ error: "Unavailable" }, { status: 503 }),
      );
      const { reason, resolve } = await renderRestrictedAccount();
      fireEvent.change(reason, {
        target: { value: "Stripe restricted card payments" },
      });
      fireEvent.click(resolve);
      await waitFor(() => expect(mocks.fetch).toHaveBeenCalledTimes(3));
      expect(mocks.loadDocument).not.toHaveBeenCalled();
    },
  );

  it("ISM-21: says onboarding started when Stripe has not yet confirmed the account, never Not connected", async () => {
    mocks.fetch.mockResolvedValueOnce(
      Response.json({
        tenantId: "00000000-0000-0000-0000-000000000001",
        livemode: false,
        liveModeRefused: false,
        cardFee: { choice: "optional_opt_out", rateBps: 290, revision: 0 },
        requestId: "req-accounts",
        configured: true,
        legalEntities: [
          {
            ...entityA,
            openIntent: {
              id: "00000000-0000-0000-0000-000000000097",
              legal_entity_id: entityA.id,
              livemode: false,
              version: 1,
              status: "open",
              created_at: "2026-12-05T00:00:00.000Z",
            },
          },
        ],
      }),
    );

    render(<PaymentAccountsPage />);

    await screen.findByText("Onboarding started (v1)");
    expect(screen.queryByText("Not connected")).toBeNull();
    expect(
      screen.getByText(
        /Stripe has not yet confirmed the connected account for onboarding version 1/,
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Continue Stripe onboarding" }),
    ).toBeTruthy();
  });

  const openIntent = {
    id: "00000000-0000-0000-0000-000000000097",
    legal_entity_id: entityA.id,
    livemode: false,
    version: 2,
    status: "open",
    created_at: "2026-12-05T00:00:00.000Z",
  };

  const disconnected = { ...restricted, status: "disconnected" };
  const pending = { ...restricted, status: "pending" };

  function readAccount(
    currentBinding: typeof restricted,
    intent: typeof openIntent | null = null,
  ) {
    return Response.json({
      tenantId: "00000000-0000-0000-0000-000000000001",
      livemode: false,
      liveModeRefused: false,
      cardFee: { choice: "optional_opt_out", rateBps: 290, revision: 0 },
      requestId: "req-accounts",
      configured: true,
      legalEntities: [
        {
          ...entityA,
          currentBinding,
          bindings: [currentBinding],
          openIntent: intent,
        },
      ],
    });
  }

  it.each([
    ["open_intent", "matching"],
    ["pending_binding", "matching"],
    ["open_intent", "different ID"],
    ["pending_binding", "different ID"],
    ["open_intent", "successor"],
    ["pending_binding", "successor"],
  ] as const)(
    "continues the displayed %s only with a matching receipt (%s)",
    async (kind, receipt) => {
      const open = kind === "open_intent";
      const target = open ? openIntent : pending;
      const successor = receipt === "successor";
      const otherId = "00000000-0000-0000-0000-000000000096";
      const bindingId = receipt === "different ID" ? otherId : pending.id;
      const intentId = receipt === "matching" ? openIntent.id : otherId;
      const unconfirmed = successor || open;
      const url = "https://connect.stripe.com/setup/continue";
      requests.push(onboard);
      mocks.fetch
        .mockResolvedValueOnce(
          open ? readAccount(disconnected, openIntent) : readAccount(pending),
        )
        .mockResolvedValueOnce(
          Response.json(
            {
              intent: {
                intent_id: intentId,
                tenant_id: "00000000-0000-0000-0000-000000000001",
                legal_entity_id: entityA.id,
                livemode: false,
                version: successor ? target.version + 1 : target.version,
                status: unconfirmed ? "open" : "confirmed",
                provider_account_id: unconfirmed
                  ? null
                  : pending.provider_account_ref,
                binding_id: unconfirmed ? null : bindingId,
                binding_status: unconfirmed ? null : "pending",
                created_at: unconfirmed ? openIntent.created_at : null,
                replayed: !successor,
              },
              providerAccountId: successor
                ? "acct_replacement"
                : pending.provider_account_ref,
              onboardingUrl: url,
              expiresAt: "2030-01-01T00:00:00.000Z",
              requestId: "req-onboarding",
            },
            { status: successor ? 201 : 200 },
          ),
        );

      if (receipt !== "matching") {
        requests.push(readAccounts);
        mocks.fetch.mockResolvedValueOnce(readAccount(disconnected));
      }

      render(<PaymentAccountsPage />);

      const action = await screen.findByRole("button", {
        name: "Continue Stripe onboarding",
      });

      fireEvent.change(
        screen.getByLabelText("Reason for requesting a Stripe link"),
        { target: { value: "Finish verification" } },
      );
      fireEvent.click(action);
      expect(mocks.fetch).toHaveBeenNthCalledWith(
        2,
        "/api/admin/payment-accounts",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            [kind]: { id: target.id, legal_entity_id: entityA.id },
            reason: "Finish verification",
          }),
        }),
      );

      const expectedCalls = receipt === "matching" ? 2 : 3;
      const redirects = receipt === "matching" ? [[url]] : [];

      await waitFor(() => {
        expect(mocks.fetch).toHaveBeenCalledTimes(expectedCalls);
        expect(mocks.loadDocument.mock.calls).toEqual(redirects);
      });
    },
  );

  it("does not treat a later pending version as the target of an expired link", async () => {
    window.history.replaceState(
      {},
      "",
      "/settings/payments?onboarding=refresh",
    );
    mocks.fetch.mockResolvedValueOnce(readAccount({ ...pending, version: 2 }));
    render(<PaymentAccountsPage />);

    await screen.findByText("Onboarding pending (v2)");
    expect(
      screen.getByText(
        /The expired link does not identify an account here. Check the legal entity and version first/,
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/fresh link to the same account/i)).toBeNull();
    expect(mocks.fetch).toHaveBeenCalledOnce();
    expect(mocks.loadDocument).not.toHaveBeenCalled();
  });

  it("retires an expired link and distinguishes an explicit new onboarding after disconnection", async () => {
    window.history.replaceState(
      {},
      "",
      "/settings/payments?onboarding=refresh",
    );
    requests.push(onboard);
    mocks.fetch
      .mockResolvedValueOnce(readAccount(disconnected))
      .mockResolvedValueOnce(
        Response.json({ error: "Unavailable" }, { status: 409 }),
      );
    render(<PaymentAccountsPage />);

    const action = await screen.findByRole("button", {
      name: "Reconnect Stripe (v2)",
    });

    expect(
      screen.getByText(
        /Starting a new version creates a separate Stripe account/,
      ),
    ).toBeTruthy();
    expect(mocks.fetch).toHaveBeenCalledOnce();
    fireEvent.change(screen.getByLabelText("Stripe onboarding audit reason"), {
      target: { value: "Reconnect" },
    });
    fireEvent.click(action);
    expect(mocks.fetch).toHaveBeenLastCalledWith(
      "/api/admin/payment-accounts",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          legal_entity_id: entityA.id,
          reason: "Reconnect",
        }),
      }),
    );
  });

  it("shows unconfigured warning when STRIPE_SECRET_KEY is not set", async () => {
    mocks.fetch.mockResolvedValueOnce(
      Response.json(
        {
          tenantId: "00000000-0000-0000-0000-000000000001",
          livemode: false,
          liveModeRefused: false,
          cardFee: { choice: "optional_opt_out", rateBps: 290, revision: 0 },
          requestId: "req-accounts",
          configured: false,
          legalEntities: [entityA],
        },
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    render(<PaymentAccountsPage />);

    await screen.findByText("Stripe Connect not configured");
    expect(
      screen.queryByRole("button", { name: /start stripe onboarding/i }),
    ).toBeNull();
  });

  it("AL-2681 WP8c pull request 1, issue 2857 item 22 part 5: tells the ministry that its connected account's Radar governs direct charges", async () => {
    mocks.fetch.mockResolvedValueOnce(
      Response.json(
        {
          tenantId: "00000000-0000-0000-0000-000000000001",
          livemode: false,
          liveModeRefused: false,
          cardFee: { choice: "optional_opt_out", rateBps: 290, revision: 0 },
          requestId: "req-accounts",
          configured: true,
          legalEntities: [entityA],
        },
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    render(<PaymentAccountsPage />);

    const note = await screen.findByText(/Radar/);
    expect(note.textContent).toMatch(/connected Stripe account/);
    expect(note.textContent).toMatch(/direct charges/);
    expect(note.textContent).toMatch(/fraud/);
    expect(note.textContent).toMatch(/screened or blocked/);
  });

  it("validates and saves a legal entity tax ID via PATCH /api/admin/payment-accounts/tax-id", async () => {
    requests.push(taxId, readAccounts);
    mocks.fetch
      .mockResolvedValueOnce(
        Response.json(
          {
            tenantId: "00000000-0000-0000-0000-000000000001",
            livemode: false,
            liveModeRefused: false,
            cardFee: { choice: "optional_opt_out", rateBps: 290, revision: 0 },
            requestId: "req-accounts",
            configured: false,
            legalEntities: [{ ...entityA, tax_id: "11-1111111" }],
          },
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        Response.json(
          {
            result: {
              tenant_id: "00000000-0000-0000-0000-000000000001",
              legal_entity_id: entityA.id,
              country_code: "US",
              has_tax_id: true,
              changed: true,
            },
            requestId: "req-tax-id",
          },
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        Response.json(
          {
            tenantId: "00000000-0000-0000-0000-000000000001",
            livemode: false,
            liveModeRefused: false,
            cardFee: { choice: "optional_opt_out", rateBps: 290, revision: 0 },
            requestId: "req-accounts-2",
            configured: false,
            legalEntities: [{ ...entityA, tax_id: "12-3456789" }],
          },
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );

    render(<PaymentAccountsPage />);

    await screen.findByText("GiveHope Organization");

    const taxIdInput = screen.getByLabelText("Tax ID");
    assert.instanceOf(taxIdInput, HTMLInputElement);

    const taxReasonInput = screen.getByLabelText("Tax ID audit reason");
    assert.instanceOf(taxReasonInput, HTMLInputElement);

    const saveButton = screen.getByRole("button", { name: "Save tax ID" });

    expect(taxIdInput.value).toBe("11-1111111");
    expect(taxReasonInput.maxLength).toBe(500);

    fireEvent.change(taxIdInput, { target: { value: "   " } });
    fireEvent.click(saveButton);
    expect(screen.getByText(/enter a tax ID before saving/i)).toBeTruthy();
    expect(mocks.fetch).toHaveBeenCalledOnce();

    expect(taxIdInput.getAttribute("aria-invalid")).toBe("true");
    expect(taxReasonInput.hasAttribute("aria-invalid")).toBe(false);
    fireEvent.change(taxIdInput, { target: { value: " 12-3456789 " } });
    fireEvent.change(taxReasonInput, { target: { value: "no" } });
    fireEvent.click(saveButton);
    expect(
      screen.getByText("Enter a tax ID audit reason of 3 to 500 characters."),
    ).toBeTruthy();
    expect(mocks.fetch).toHaveBeenCalledOnce();

    fireEvent.change(taxReasonInput, {
      target: { value: "Updated IRS EIN from determination letter" },
    });
    fireEvent.click(saveButton);

    await waitFor(() => {
      expect(mocks.fetch).toHaveBeenCalledWith(
        "/api/admin/payment-accounts/tax-id",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({
            legalEntityId: entityA.id,
            taxId: "12-3456789",
            reason: "Updated IRS EIN from determination letter",
          }),
        }),
      );
    });
    await waitFor(() => {
      expect(toast.getHistory().slice(historyStart)).toContainEqual(
        expect.objectContaining({
          type: "success",
          title: "Tax ID saved",
          description: "Updated receipt tax ID for GiveHope Organization.",
        }),
      );
    });
    expect(taxIdInput.value).toBe("12-3456789");
    expect(taxReasonInput.value).toBe("");
  });

  it("surfaces server errors when saving a legal entity tax ID fails", async () => {
    requests.push(taxId);
    mocks.fetch
      .mockResolvedValueOnce(
        Response.json(
          {
            tenantId: "00000000-0000-0000-0000-000000000001",
            livemode: false,
            liveModeRefused: false,
            cardFee: { choice: "optional_opt_out", rateBps: 290, revision: 0 },
            requestId: "req-accounts",
            configured: true,
            legalEntities: [entityA],
          },
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        Response.json(
          {
            error: "Forbidden: missing payments.manage_account",
          },
          { status: 403, headers: { "content-type": "application/json" } },
        ),
      );

    render(<PaymentAccountsPage />);

    await screen.findByText("GiveHope Organization");
    fireEvent.change(screen.getByLabelText("Tax ID"), {
      target: { value: "98-7654321" },
    });
    fireEvent.change(screen.getByLabelText("Tax ID audit reason"), {
      target: { value: "Initial tax ID entry" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save tax ID" }));

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain(
        "Forbidden: missing payments.manage_account",
      );
    });
    expect(toast.getHistory().slice(historyStart)).toContainEqual(
      expect.objectContaining({
        type: "error",
        title: "Unable to save tax ID",
        description: "Forbidden: missing payments.manage_account",
      }),
    );
  });

  describe("tax time zone (AL-2671 FR-01)", () => {
    const accounts = (taxTimeZoneValue: string | null) =>
      Response.json(
        {
          tenantId: "00000000-0000-0000-0000-000000000001",
          livemode: false,
          liveModeRefused: false,
          cardFee: { choice: "optional_opt_out", rateBps: 290, revision: 0 },
          requestId: "req-accounts",
          configured: true,
          legalEntities: [{ ...entityA, tax_time_zone: taxTimeZoneValue }],
        },
        { status: 200, headers: { "content-type": "application/json" } },
      );

    async function chooseZone(name: string) {
      fireEvent.click(screen.getByRole("combobox", { name: "Tax time zone" }));

      const search = await screen.findByRole("combobox", {
        name: "Search time zones",
      });

      fireEvent.change(search, { target: { value: name } });
      await screen.findByRole("option", { name });
      fireEvent.keyDown(search, { key: "ArrowDown" });
      fireEvent.keyDown(search, { key: "Enter" });
      await waitFor(() => {
        expect(
          screen.getByRole("combobox", { name: "Tax time zone" }).textContent,
        ).toContain(name);
      });
    }

    it("shows an unset zone, refuses to save without a zone or a reason, then saves the chosen IANA zone and reads the accounts again", async () => {
      requests.push(taxTimeZone, readAccounts);
      mocks.fetch
        .mockResolvedValueOnce(accounts(null))
        .mockResolvedValueOnce(
          Response.json(
            {
              result: {
                tenant_id: "00000000-0000-0000-0000-000000000001",
                legal_entity_id: entityA.id,
                tax_time_zone: "America/Los_Angeles",
                changed: true,
              },
              requestId: "req-tax-time-zone",
            },
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        )
        .mockResolvedValueOnce(accounts("America/Los_Angeles"));

      render(<PaymentAccountsPage />);

      await screen.findByText("GiveHope Organization");

      const trigger = screen.getByRole("combobox", { name: "Tax time zone" });
      expect(trigger.textContent).toContain("Not set");

      const saveButton = screen.getByRole("button", {
        name: "Save time zone",
      });

      fireEvent.click(saveButton);
      expect(
        screen.getByText(
          /choose the legal entity's tax time zone before saving/i,
        ),
      ).toBeTruthy();
      expect(mocks.fetch).toHaveBeenCalledOnce();

      await chooseZone("America/Los_Angeles");

      const reasonInput = screen.getByLabelText("Time zone audit reason");
      fireEvent.change(reasonInput, { target: { value: "no" } });
      fireEvent.click(saveButton);
      expect(
        screen.getByText(/enter an audit reason of at least 3 characters/i),
      ).toBeTruthy();
      expect(mocks.fetch).toHaveBeenCalledOnce();

      fireEvent.change(reasonInput, {
        target: { value: "The ministry files its taxes in California" },
      });
      fireEvent.click(saveButton);

      await waitFor(() => {
        expect(mocks.fetch).toHaveBeenCalledWith(
          "/api/admin/payment-accounts/tax-time-zone",
          expect.objectContaining({
            method: "PATCH",
            body: JSON.stringify({
              legalEntityId: entityA.id,
              timeZone: "America/Los_Angeles",
              reason: "The ministry files its taxes in California",
            }),
          }),
        );
      });
      await waitFor(() => {
        expect(toast.getHistory().slice(historyStart)).toContainEqual(
          expect.objectContaining({
            type: "success",
            title: "Tax time zone saved",
            description:
              "GiveHope Organization now dates gifts in America/Los_Angeles.",
          }),
        );
      });
      await waitFor(() => expect(mocks.fetch).toHaveBeenCalledTimes(3));
      expect(
        screen.getByLabelText<HTMLInputElement>("Time zone audit reason").value,
      ).toBe("");
    });

    it("locks the zone form while the accounts are read again", async () => {
      requests.push(readAccounts);
      const reread = Promise.withResolvers<Response>();
      mocks.fetch
        .mockResolvedValueOnce(accounts("America/Chicago"))
        .mockReturnValueOnce(reread.promise);

      render(<PaymentAccountsPage />);
      await screen.findByText("GiveHope Organization");
      fireEvent.click(screen.getByRole("button", { name: /refresh/i }));

      const reason = () =>
        screen.getByLabelText<HTMLInputElement>("Time zone audit reason");

      const save = () =>
        screen.getByRole<HTMLButtonElement>("button", {
          name: "Save time zone",
        });

      await screen.findByText(/Refreshing payment accounts/);
      expect(reason().disabled).toBe(true);
      expect(save().disabled).toBe(true);

      reread.resolve(accounts("America/Chicago"));
      await waitFor(() => expect(save().disabled).toBe(false));
      expect(reason().disabled).toBe(false);
    });

    it("withdraws the accounts when a zone save is refused for lost access", async () => {
      requests.push(taxTimeZone);
      mocks.fetch
        .mockResolvedValueOnce(accounts("America/Chicago"))
        .mockResolvedValueOnce(
          Response.json(
            { error: "You no longer have access to payment accounts." },
            { status: 403, headers: { "content-type": "application/json" } },
          ),
        );

      render(<PaymentAccountsPage />);
      await screen.findByText("GiveHope Organization");
      fireEvent.change(screen.getByLabelText("Time zone audit reason"), {
        target: { value: "Moved the filing office" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Save time zone" }));

      await screen.findByText("Unable to load payment accounts");
      expect(screen.queryByText("GiveHope Organization")).toBeNull();
    });

    it("shows the saved zone and the server's refusal in plain words", async () => {
      requests.push(taxTimeZone);
      mocks.fetch
        .mockResolvedValueOnce(accounts("America/Chicago"))
        .mockResolvedValueOnce(
          Response.json(
            {
              error:
                "That is not a time zone the database knows. Choose one from the list.",
            },
            { status: 400, headers: { "content-type": "application/json" } },
          ),
        );

      render(<PaymentAccountsPage />);

      await screen.findByText("GiveHope Organization");
      expect(
        screen.getByRole("combobox", { name: "Tax time zone" }).textContent,
      ).toContain("America/Chicago");

      await chooseZone("Pacific/Kiritimati");
      fireEvent.change(screen.getByLabelText("Time zone audit reason"), {
        target: { value: "Moved the filing office" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Save time zone" }));

      await waitFor(() => {
        expect(screen.getByRole("alert").textContent).toContain(
          "That is not a time zone the database knows. Choose one from the list.",
        );
      });
      expect(toast.getHistory().slice(historyStart)).toContainEqual(
        expect.objectContaining({
          type: "error",
          title: "Unable to save tax time zone",
        }),
      );
    });
  });
});
