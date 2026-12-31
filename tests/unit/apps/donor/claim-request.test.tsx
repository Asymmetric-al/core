// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { ClaimRequest } from "../../../../apps/donor/app/auth/claim/claim-request";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("announces a pending claim, blocks a second press and announces receipt", async () => {
  const request = Promise.withResolvers<Response>();
  const send = vi.fn<typeof fetch>().mockReturnValue(request.promise);
  vi.stubGlobal("fetch", send);
  render(<ClaimRequest organization={null} />);
  const button = screen.getByRole("button", { name: "Email me a link" });

  const status = screen.getByRole("status");
  expect(status.textContent).toBe("");
  fireEvent.click(button);
  expect(status.textContent).toContain("Sending your request");
  expect(button).toHaveProperty("disabled", true);
  fireEvent.click(button);
  expect(send).toHaveBeenCalledExactlyOnceWith(
    "/api/account/claim",
    expect.objectContaining({
      method: "POST",
      body: "{}",
      credentials: "same-origin",
      cache: "no-store",
    }),
  );
  expect(
    new Headers(send.mock.calls[0]?.[1]?.headers).get("content-type"),
  ).toBe("application/json");

  await act(async () => request.resolve(new Response(null, { status: 200 })));
  expect(status.textContent).toBe(
    "Request received. If we can send a link, it arrives within a few minutes. Check your spam folder too.",
  );
  expect(button).toHaveProperty("disabled", true);
});

test("promises a link only if there is a match, and says whom to ask if none arrives", () => {
  render(<ClaimRequest organization={null} />);

  expect(
    screen.getByText(
      "If this organization can match your account’s email address to its giving records, we’ll send a one-time link there. Open it in this browser within one hour while signed in to this account.",
    ),
  ).toBeTruthy();
  expect(
    screen.getByText(
      "No email? Ask the organization to check the email on your record. They can also tell you if your giving is under another address.",
    ),
  ).toBeTruthy();
});
