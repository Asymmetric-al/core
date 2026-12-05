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
    success: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

import PaymentAccountsPage from "../../../../../../../apps/admin/app/(app)/settings/payments/page-client";

const UNREAD =
  "Payment accounts couldn’t be read. Reload the page to try again.";

const entity = {
  id: "00000000-0000-0000-0000-000000000010",
  name: "GiveHope Organization",
  legal_name: "GiveHope Organization",
  country_code: "US",
  currency: "usd",
  tax_id: null,
  currentBinding: null,
  bindings: [],
};

const accounts = (legalEntities: unknown[]) => ({
  tenantId: "00000000-0000-0000-0000-000000000001",
  livemode: false,
  configured: true,
  liveModeRefused: false,
  legalEntities,
  requestId: "request-1",
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.ownApiFetch.mockReset();
  window.history.replaceState({}, "", "/settings/payments");
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: (query: string) => ({
      matches: false,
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
afterEach(() => cleanup());

async function startOnboarding() {
  await screen.findByText("GiveHope Organization");
  fireEvent.change(screen.getByLabelText("Audit reason"), {
    target: { value: "Connect the account" },
  });
  fireEvent.click(
    screen.getByRole("button", { name: /start stripe onboarding/i }),
  );
}

describe("The payment accounts screen reads each answer through the route's schema (review of pull request 2993, the same class)", () => {
  it("says an answer of the wrong shape couldn't be read", async () => {
    mocks.ownApiFetch.mockResolvedValueOnce(json({ legalEntities: "x" }));
    render(<PaymentAccountsPage />);
    expect(await screen.findByText(UNREAD)).toBeTruthy();
  });

  it("says the same of an account status this screen does not know, never a blank badge", async () => {
    mocks.ownApiFetch.mockResolvedValueOnce(
      json(
        accounts([
          {
            ...entity,
            currentBinding: {
              id: "binding-1",
              version: 1,
              status: "suspended",
              provider_account_ref: "acct_1",
              livemode: false,
              activated_at: null,
              restricted_at: null,
              disconnected_at: null,
              created_at: "2026-12-05T00:00:00.000Z",
              updated_at: "2026-12-05T00:00:00.000Z",
            },
          },
        ]),
      ),
    );
    render(<PaymentAccountsPage />);
    expect(await screen.findByText(UNREAD)).toBeTruthy();
  });

  it("says onboarding may have started when its answer cannot be read", async () => {
    mocks.ownApiFetch
      .mockResolvedValueOnce(json(accounts([entity])))
      .mockResolvedValueOnce(json({ onboarding: "elsewhere" }, 201));
    render(<PaymentAccountsPage />);
    await startOnboarding();
    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith(
        "Unable to start Stripe onboarding",
        {
          description:
            "Stripe onboarding may have started, but its answer couldn’t be read. Reload the page before you try again.",
        },
      ),
    );
    expect(mocks.loadDocument).not.toHaveBeenCalled();
  });

  it("shows a refusal in the route's words only when they are text", async () => {
    mocks.ownApiFetch
      .mockResolvedValueOnce(json(accounts([entity])))
      .mockResolvedValueOnce(json({ error: { message: "not text" } }, 400));
    render(<PaymentAccountsPage />);
    await startOnboarding();
    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith(
        "Unable to start Stripe onboarding",
        { description: "Request failed." },
      ),
    );
  });
});
