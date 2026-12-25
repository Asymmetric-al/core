// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  givingLastYear,
  metricsPath,
} from "../../../../../fixtures/missionary-metrics";

const unexpected: string[] = [];

function offlineRequest(path: string, init?: RequestInit) {
  const request = `${init?.method ?? "GET"} ${path}`;

  if (request === "GET /api/auth/session?profile=1") {
    return Response.json({
      user: { id: "user-fixture", email: null },
      profile: {
        id: "auth-fixture",
        user_id: "user-fixture",
        email: null,
        first_name: null,
        last_name: null,
        display_name: null,
        avatar_url: null,
      },
    });
  }

  if (request === `GET ${metricsPath("auth-fixture")}`) {
    return metrics();
  }

  unexpected.push(request);
  throw new Error(request);
}

const metrics = vi.fn<() => Promise<Response>>();

const { default: AnalyticsPage } =
  await import("../../../../../../apps/missionary/app/analytics/page-client");

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();

  if (unexpected.length > 0) {
    throw new Error(`Unexpected requests: ${unexpected.splice(0).join(", ")}`);
  }
});

async function failedPage() {
  const pending = Promise.withResolvers<Response>();
  const retry = vi.fn(() => pending.promise);
  metrics
    .mockReset()
    .mockRejectedValueOnce(new Error("Local fixture failure"))
    .mockImplementation(retry);
  vi.stubGlobal(
    "fetch",
    async (path: string, init?: RequestInit) =>
      await offlineRequest(path, init),
  );
  render(<AnalyticsPage />);
  await screen.findByRole("button", { name: "Try again" });

  return { retry, pending };
}

/** Focuses Try again and presses it, as a keyboard user would. */
function pressTryAgain() {
  const button = screen.getByRole("button", { name: "Try again" });
  button.focus();
  fireEvent.click(button);

  return button;
}

describe("analytics Try again", () => {
  it("offers Try again in an announced error instead of asking for a refresh", async () => {
    await failedPage();
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("We couldn’t load your giving history");
    expect(alert.textContent).not.toMatch(/refresh/i);
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("keeps focus on the button while retrying, then lands on the page heading", async () => {
    const { retry, pending } = await failedPage();
    const button = pressTryAgain();

    await waitFor(() => expect(retry).toHaveBeenCalledOnce());
    expect(button.isConnected).toBe(true);
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.textContent).toBe("Trying again…");
    expect(screen.queryByLabelText("Loading analytics")).toBeNull();

    pending.resolve(
      Response.json({
        currency: "USD",
        donations: [],
        lastYear: givingLastYear([], new Date()),
      }),
    );
    await waitFor(() => expect(button.isConnected).toBe(false));
    expect(button.isConnected).toBe(false);
    expect(
      screen.getByText("No completed gifts in the last 12 months."),
    ).toBeTruthy();
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { level: 1, name: "Analytics" }),
    );
  });

  it("leaves focus on the button and announces again when the retry fails again", async () => {
    const { retry, pending } = await failedPage();
    const firstAlert = screen.getByRole("alert");
    const button = pressTryAgain();
    await waitFor(() => expect(retry).toHaveBeenCalledOnce());
    pending.reject(new Error("Still failing"));
    await waitFor(() => expect(button.textContent).toBe("Try again"));
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute("aria-disabled")).not.toBe("true");
    expect(button.textContent).toBe("Try again");
    // A new alert node, so the unchanged message is read out again.
    expect(screen.getByRole("alert")).not.toBe(firstAlert);
  });
});
