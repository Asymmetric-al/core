// @vitest-environment jsdom
import { randomUUID } from "node:crypto";
import {
  cleanup,
  render,
  screen,
  waitFor,
  fireEvent,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const send = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal("fetch", send.mockReset());
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("focuses the retry instructions without resending a refused work request", async () => {
  const { StaffProofPrompt } =
    await import("../../../../apps/admin/app/staff-proof-prompt");

  send.mockImplementation(async (path) => {
    if (path === "/api/admin/staff-session/factors") {
      return Response.json({ factors: [] });
    }

    if (path !== "/api/admin/staff-session/password") {
      throw new Error("Unexpected staff proof request");
    }

    return Response.json({ ok: true });
  });
  render(<StaffProofPrompt />);
  fireEvent(window, new Event("asym-staff-proof-required"));
  const password = await screen.findByLabelText("Current password");
  fireEvent.change(password, { target: { value: randomUUID() } });
  expect(screen.getByText(/Forgot password/)).toBeTruthy();
  const confirm = screen.getByRole("button", { name: "Confirm identity" });
  confirm.focus();
  fireEvent.click(confirm);
  await waitFor(() =>
    expect(send.mock.calls.map((c) => c[0])).toContain(
      "/api/admin/staff-session/password",
    ),
  );

  const confirmed = await screen.findByRole("dialog", {
    name: "Identity confirmed",
    description: /try your action again/i,
  });

  expect(document.activeElement).toBe(confirmed);
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(send).toHaveBeenCalledExactlyOnceWith(
    "/api/admin/staff-session/password",
    expect.objectContaining({
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
    }),
  );
});

test.each([
  ["an answer of another shape", {}],
  ["an answer whose ok the screen does not know", { ok: "yes" }],
  ["an answer that says it was not proved", { ok: false }],
])(
  "AL-2674: never says the identity is confirmed after %s, and asks again",
  async (_case, body) => {
    const { StaffProofPrompt } =
      await import("../../../../apps/admin/app/staff-proof-prompt");

    send.mockResolvedValueOnce(Response.json(body));
    render(<StaffProofPrompt />);
    fireEvent(window, new Event("asym-staff-proof-required"));
    const password = await screen.findByLabelText("Current password");
    fireEvent.change(password, { target: { value: randomUUID() } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm identity" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Could not verify your password. Try again.",
    );
    expect(screen.queryByText("Identity confirmed")).toBeNull();
    expect(screen.queryByText(/try your action again/i)).toBeNull();
    expect(screen.getByLabelText("Current password")).toBeTruthy();
  },
);
