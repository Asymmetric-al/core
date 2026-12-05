/** @vitest-environment jsdom */

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ ownApiFetch: vi.fn() }));

vi.mock("@asym/database/own-api", () => ({
  ownApiFetch: mocks.ownApiFetch,
}));
vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

import ResendSettingsPage from "../../../../../../apps/admin/app/(app)/settings/integrations/resend/page-client";

const UNREAD =
  "Email delivery settings couldn’t be read. Reload the page to try again.";

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

beforeEach(() => {
  mocks.ownApiFetch.mockReset();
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

describe("The email delivery screen reads the connection route's answer through the route's schema (review of pull request 2993, the same class)", () => {
  it("says an answer of the wrong shape couldn't be read", async () => {
    mocks.ownApiFetch.mockResolvedValueOnce(
      json({ success: true, connected: "yes", sendReady: true }),
    );
    render(<ResendSettingsPage />);
    expect(await screen.findByText(UNREAD)).toBeTruthy();
  });

  it("says the same of a warning severity this screen does not know", async () => {
    mocks.ownApiFetch.mockResolvedValueOnce(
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
    expect(await screen.findByText(UNREAD)).toBeTruthy();
  });
});
