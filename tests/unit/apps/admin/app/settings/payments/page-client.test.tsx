/** @vitest-environment jsdom */

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  ownApiFetch: vi.fn(),
  loadDocument: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}));

vi.mock("@asym/database/own-api", () => ({
  ownApiFetch: mocks.ownApiFetch,
}));

vi.mock("@asym/database/document-reload", () => ({
  loadDocument: mocks.loadDocument,
}));

vi.mock("sonner", () => ({
  toast: {
    error: mocks.toastError,
    success: mocks.toastSuccess,
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

import PaymentAccountsPage from "../../../../../../../apps/admin/app/(app)/settings/payments/page-client";
import { forgetUnconfirmedWrites } from "../../../../../../../apps/admin/features/mission-control/use-reread-after-unknown";

const entityA = {
  id: "00000000-0000-0000-0000-000000000010",
  name: "GiveHope Organization",
  legal_name: "GiveHope Organization",
  country_code: "US",
  currency: "usd",
  tax_id: null,
  currentBinding: null,
  bindings: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.ownApiFetch.mockReset();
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
  cleanup();
  forgetUnconfirmedWrites();
});

describe("Mission Control payment accounts screen", () => {
  it("loads legal entities, validates reason, starts onboarding, and redirects via loadDocument", async () => {
    mocks.ownApiFetch
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            tenantId: "00000000-0000-0000-0000-000000000001",
            livemode: false,
            liveModeRefused: false,
            requestId: "req-accounts",
            configured: true,
            legalEntities: [entityA],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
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
          }),
          { status: 201, headers: { "content-type": "application/json" } },
        ),
      );

    render(<PaymentAccountsPage />);

    await screen.findByText("GiveHope Organization");
    expect(screen.getByText("Not connected")).toBeTruthy();
    expect(screen.getByText("Test mode")).toBeTruthy();

    fireEvent.click(
      screen.getByRole("button", { name: /start stripe onboarding/i }),
    );
    expect(mocks.toastError).toHaveBeenCalledWith(
      "Reason required",
      expect.anything(),
    );
    expect(mocks.ownApiFetch).toHaveBeenCalledTimes(1);

    const input = screen.getByLabelText("Audit reason");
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
    expect(mocks.ownApiFetch).toHaveBeenLastCalledWith(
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

  it("reads an onboarding answer for another legal entity as an answer it cannot read: it opens no link, says onboarding may have started, and reads again", async () => {
    const accounts = () =>
      new Response(
        JSON.stringify({
          tenantId: "00000000-0000-0000-0000-000000000001",
          livemode: false,
          liveModeRefused: false,
          requestId: "req-accounts",
          configured: true,
          legalEntities: [entityA],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );

    mocks.ownApiFetch
      .mockResolvedValueOnce(accounts())
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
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
          }),
          { status: 201, headers: { "content-type": "application/json" } },
        ),
      )
      .mockImplementation(async () => accounts());

    render(<PaymentAccountsPage />);
    await screen.findByText("GiveHope Organization");
    fireEvent.change(screen.getByLabelText("Audit reason"), {
      target: { value: "Initial US Stripe Connect setup" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: /start stripe onboarding/i }),
    );

    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith(
        "Stripe onboarding may have started",
        expect.anything(),
      ),
    );
    expect(mocks.loadDocument).not.toHaveBeenCalled();
    await waitFor(() => expect(mocks.ownApiFetch).toHaveBeenCalledTimes(3));
  });

  it("displays onboarding return notice and active binding summary without an onboarding button", async () => {
    window.history.replaceState({}, "", "/settings/payments?onboarding=return");
    mocks.ownApiFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          tenantId: "00000000-0000-0000-0000-000000000001",
          livemode: false,
          liveModeRefused: false,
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
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    render(<PaymentAccountsPage />);

    await screen.findByText("Returned from Stripe onboarding");
    expect(screen.getByText("Active (v1)")).toBeTruthy();
    expect(screen.getByText("acct_live123")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /onboarding/i })).toBeNull();
  });

  it("shows unconfigured warning when STRIPE_SECRET_KEY is not set", async () => {
    mocks.ownApiFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          tenantId: "00000000-0000-0000-0000-000000000001",
          livemode: false,
          liveModeRefused: false,
          requestId: "req-accounts",
          configured: false,
          legalEntities: [entityA],
        }),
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
    mocks.ownApiFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          tenantId: "00000000-0000-0000-0000-000000000001",
          livemode: false,
          liveModeRefused: false,
          requestId: "req-accounts",
          configured: true,
          legalEntities: [entityA],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    render(<PaymentAccountsPage />);

    const note = await screen.findByText(/Radar/);
    expect(note.textContent).toMatch(/connected Stripe account/);
    expect(note.textContent).toMatch(/direct charges/);
  });

  it("validates and saves a legal entity tax identifier via PATCH /api/admin/payment-accounts/tax-id", async () => {
    mocks.ownApiFetch
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            tenantId: "00000000-0000-0000-0000-000000000001",
            livemode: false,
            liveModeRefused: false,
            requestId: "req-accounts",
            configured: false,
            legalEntities: [{ ...entityA, tax_id: "11-1111111" }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            result: {
              tenant_id: "00000000-0000-0000-0000-000000000001",
              legal_entity_id: entityA.id,
              country_code: "US",
              has_tax_id: true,
              changed: true,
            },
            requestId: "req-tax-id",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            tenantId: "00000000-0000-0000-0000-000000000001",
            livemode: false,
            liveModeRefused: false,
            requestId: "req-accounts-2",
            configured: false,
            legalEntities: [{ ...entityA, tax_id: "12-3456789" }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );

    render(<PaymentAccountsPage />);

    await screen.findByText("GiveHope Organization");

    const taxIdInput = screen.getByLabelText(
      "Tax identifier",
    ) as HTMLInputElement;

    const taxReasonInput = screen.getByLabelText(
      "Tax ID audit reason",
    ) as HTMLInputElement;

    const saveButton = screen.getByRole("button", { name: "Save tax ID" });

    expect(taxIdInput.value).toBe("11-1111111");

    fireEvent.change(taxIdInput, { target: { value: "   " } });
    fireEvent.click(saveButton);
    expect(
      screen.getByText(/enter a tax identifier before saving/i),
    ).toBeTruthy();
    expect(mocks.ownApiFetch).toHaveBeenCalledTimes(1);

    fireEvent.change(taxIdInput, { target: { value: " 12-3456789 " } });
    fireEvent.change(taxReasonInput, { target: { value: "no" } });
    fireEvent.click(saveButton);
    expect(
      screen.getByText(/enter an audit reason of at least 3 characters/i),
    ).toBeTruthy();
    expect(mocks.ownApiFetch).toHaveBeenCalledTimes(1);

    fireEvent.change(taxReasonInput, {
      target: { value: "Updated IRS EIN from determination letter" },
    });
    fireEvent.click(saveButton);

    await waitFor(() => {
      expect(mocks.ownApiFetch).toHaveBeenCalledWith(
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
      expect(mocks.toastSuccess).toHaveBeenCalledWith(
        "Tax identifier saved",
        expect.anything(),
      );
    });
    expect(taxIdInput.value).toBe("12-3456789");
    expect(taxReasonInput.value).toBe("");
  });

  it("surfaces server errors when saving a legal entity tax identifier fails", async () => {
    mocks.ownApiFetch
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            tenantId: "00000000-0000-0000-0000-000000000001",
            livemode: false,
            liveModeRefused: false,
            requestId: "req-accounts",
            configured: true,
            legalEntities: [entityA],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: "Forbidden: missing payments.manage_account",
          }),
          { status: 403, headers: { "content-type": "application/json" } },
        ),
      );

    render(<PaymentAccountsPage />);

    await screen.findByText("GiveHope Organization");
    fireEvent.change(screen.getByLabelText("Tax identifier"), {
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
    expect(mocks.toastError).toHaveBeenCalledWith(
      "Unable to save tax identifier",
      expect.objectContaining({
        description: "Forbidden: missing payments.manage_account",
      }),
    );
  });
});
