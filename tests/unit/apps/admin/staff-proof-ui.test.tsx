// @vitest-environment jsdom
import { randomUUID } from "node:crypto";
import {
  cleanup,
  render,
  screen,
  waitFor,
  fireEvent,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

const ownApiFetch = vi.hoisted(() => vi.fn());

vi.mock("@asym/database/own-api", () => ({
  ownApiFetch,
  STAFF_PROOF_EVENT: "asym-staff-proof-required",
}));

const credentialsModule = "../../../../apps/admin/app/staff-proof-prompt";

afterEach(() => {
  cleanup();
  ownApiFetch.mockReset();
});

test("offers proof without resending a refused work request", async () => {
  const { StaffProofPrompt } = await import(credentialsModule);
  ownApiFetch.mockImplementation(async (path: string) =>
    Response.json(path.endsWith("factors") ? { factors: [] } : { ok: true }),
  );
  render(<StaffProofPrompt />);
  fireEvent(window, new Event("asym-staff-proof-required"));
  const password = await screen.findByLabelText("Current password");
  fireEvent.change(password, { target: { value: randomUUID() } });
  expect(screen.getByText(/Forgot password/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Confirm identity" }));
  await waitFor(() =>
    expect(ownApiFetch.mock.calls.map((c) => c[0])).toContain(
      "/api/admin/staff-session/password",
    ),
  );
  await screen.findByText(/try your action again/i);
  expect(
    ownApiFetch.mock.calls.every((c) =>
      c[0].startsWith("/api/admin/staff-session/"),
    ),
  ).toBe(true);
});

test.each([
  ["an answer of another shape", {}],
  ["an answer whose ok the screen does not know", { ok: "yes" }],
  ["an answer that says it was not proved", { ok: false }],
])(
  "AL-2674: never says the identity is confirmed after %s, and asks again",
  async (_case, body) => {
    const { StaffProofPrompt } = await import(credentialsModule);
    ownApiFetch.mockImplementation(async () => Response.json(body));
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
